import { type NodeType, Prisma } from "@prisma/client";
import { getExecutor } from "@/features/executions/lib/executor-registry";
import { prisma } from "@/lib/db";
import { NodeError } from "./errors";
import { ancestorsOf, type Graph, type Outcome } from "./graph";
import type { ConfiguredGraph } from "./validate";

/** Database side of a run: claim it, run one node, and record how it ended. */

export type NodeUpdate = { executionId: string; nodeId: string; status: "loading" | "success" | "error" | "skipped" };
export type Notify = (update: NodeUpdate) => Promise<unknown>;

/** Live updates are a convenience. A run must not fail because one could not be sent. */
const quietly = async (promise: Promise<unknown>) => {
  await promise.catch(() => undefined);
};

/**
 * Marks the run as started by this Inngest run. Returns null when another one already has it.
 * Only IDs and connections are returned, because Inngest stores what a step returns.
 */
export async function claimExecution(executionId: string, inngestRunId: string) {
  const claimed = await prisma.execution.updateMany({
    where: {
      id: executionId,
      OR: [
        { status: "PENDING", inngestRunId: null },
        { status: "RUNNING", inngestRunId },
      ],
    },
    data: { status: "RUNNING", inngestRunId },
  });
  if (claimed.count === 0) return null;
  await prisma.execution.updateMany({ where: { id: executionId, startedAt: null }, data: { startedAt: new Date() } });

  const execution = await prisma.execution.findUniqueOrThrow({
    where: { id: executionId },
    select: { graph: true, nodeRuns: { where: { status: "SUCCESS" }, select: { nodeId: true, branch: true } } },
  });
  const { nodes, edges } = execution.graph as unknown as ConfiguredGraph;
  const graph: Graph = { nodes: nodes.map(({ id, type }) => ({ id, type })), edges };
  const finished = execution.nodeRuns.map((n): [string, Outcome] => [n.nodeId, succeeded(n.branch)]);
  return { graph, finished };
}

const succeeded = (branch: string | null | undefined): Outcome =>
  branch ? { status: "succeeded", branch } : { status: "succeeded" };

/** Runs one node, once. Throws NodeError when it fails; the caller decides about retries. */
export async function runNode(executionId: string, nodeId: string, notify: Notify): Promise<Outcome> {
  const key = { executionId_nodeId: { executionId, nodeId } };

  // The result was saved but the process died before Inngest heard. Don't repeat the side effect.
  const previous = await prisma.nodeRun.findUnique({ where: key, select: { status: true, branch: true } });
  if (previous?.status === "SUCCESS") return succeeded(previous.branch);

  const execution = await prisma.execution.findUniqueOrThrow({
    where: { id: executionId },
    select: { graph: true, input: true, rootId: true, workflow: { select: { userId: true } } },
  });
  const graph = execution.graph as unknown as ConfiguredGraph;
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) throw new NodeError("The node is missing from the run's graph");
  const nodeType = node.type as NodeType;

  await prisma.nodeRun.upsert({
    where: key,
    create: { executionId, nodeId, nodeType, status: "RUNNING", attempts: 1, startedAt: new Date() },
    update: { status: "RUNNING", attempts: { increment: 1 }, error: null },
  });
  await quietly(notify({ executionId, nodeId, status: "loading" }));

  try {
    const { output, branch } = await getExecutor(nodeType)({
      data: node.data,
      context: await buildContext(executionId, graph, nodeId, execution.input),
      userId: execution.workflow.userId,
      idempotencyKey: `${execution.rootId ?? executionId}:${nodeId}`,
    });
    // Saving comes straight after the side effect to keep the unsafe window short.
    await prisma.nodeRun.update({
      where: key,
      data: {
        status: "SUCCESS",
        completedAt: new Date(),
        output: output === undefined ? Prisma.DbNull : (output as Prisma.InputJsonValue),
        branch,
      },
    });
    await quietly(notify({ executionId, nodeId, status: "success" }));
    return succeeded(branch);
  } catch (error) {
    const retryable = !(error instanceof NodeError) || error.retryable;
    await prisma.nodeRun.updateMany({
      where: { executionId, nodeId, status: "RUNNING" },
      data: {
        status: retryable ? "RETRYING" : "FAILED",
        error: error instanceof Error ? error.message : String(error),
        completedAt: retryable ? null : new Date(),
      },
    });
    if (!retryable) await quietly(notify({ executionId, nodeId, status: "error" }));
    throw error;
  }
}

/** Trigger data plus the outputs of this node's ancestors. Parallel branches never see each other. */
async function buildContext(executionId: string, graph: ConfiguredGraph, nodeId: string, input: Prisma.JsonValue) {
  const ancestors = ancestorsOf(graph, nodeId);
  const names = new Map(graph.nodes.map((n) => [n.id, n.data.variableName]));
  const runs = await prisma.nodeRun.findMany({
    where: { executionId, status: "SUCCESS", nodeId: { in: [...ancestors] } },
    select: { nodeId: true, output: true },
  });
  const outputs = runs.flatMap(({ nodeId: id, output }) => {
    const name = names.get(id);
    return typeof name === "string" && name ? [[name, output] as const] : [];
  });
  return { ...(input as object | null), ...Object.fromEntries(outputs) };
}

/** Records skipped, blocked and failed nodes, then closes the run. Safe to repeat. */
export async function finishExecution(executionId: string, outcomes: [string, Outcome][], notify: Notify) {
  const execution = await prisma.execution.findUniqueOrThrow({
    where: { id: executionId },
    select: { graph: true, startedAt: true },
  });
  const types = new Map((execution.graph as unknown as ConfiguredGraph).nodes.map((n) => [n.id, n.type as NodeType]));
  const ids = (status: Outcome["status"]) => outcomes.filter(([, o]) => o.status === status).map(([id]) => id);
  const failed = ids("failed");
  const now = new Date();

  await prisma.$transaction([
    prisma.nodeRun.createMany({
      data: [
        ...ids("skipped").map((nodeId) => ({ nodeId, status: "SKIPPED" as const })),
        ...ids("blocked").map((nodeId) => ({ nodeId, status: "BLOCKED" as const })),
      ].map((row) => ({ ...row, executionId, nodeType: types.get(row.nodeId) as NodeType })),
      skipDuplicates: true,
    }),
    prisma.nodeRun.updateMany({
      where: { executionId, nodeId: { in: failed }, status: { in: ["RUNNING", "RETRYING"] } },
      data: { status: "FAILED", completedAt: now },
    }),
  ]);

  const firstError = await prisma.nodeRun.findFirst({
    where: { executionId, status: "FAILED" },
    orderBy: { completedAt: "asc" },
    select: { error: true, nodeType: true },
  });
  await prisma.execution.updateMany({
    where: { id: executionId, status: "RUNNING" },
    data: {
      status: failed.length > 0 ? "FAILED" : "SUCCESS",
      completedAt: now,
      error: failed.length > 0 ? (firstError?.error ?? "The node stopped without reporting an error") : null,
    },
  });
  await Promise.all([
    ...failed.map((nodeId) => quietly(notify({ executionId, nodeId, status: "error" }))),
    ...[...ids("skipped"), ...ids("blocked")].map((nodeId) =>
      quietly(notify({ executionId, nodeId, status: "skipped" })),
    ),
  ]);
}

/** Last resort when the run itself broke, not one of its nodes. */
export async function abandonExecution(executionId: string, error: { message?: string; stack?: string }) {
  const now = new Date();
  await prisma.nodeRun.updateMany({
    where: { executionId, status: { in: ["RUNNING", "RETRYING"] } },
    data: { status: "FAILED", completedAt: now },
  });
  await prisma.execution.updateMany({
    where: { id: executionId, status: { in: ["PENDING", "RUNNING"] } },
    data: { status: "FAILED", completedAt: now, error: error.message ?? "Unknown error", errorStack: error.stack },
  });
}
