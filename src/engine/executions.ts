import { Prisma, type PrismaClient } from "@prisma/client";
import { inngest } from "@/inngest/client";
import { prisma } from "@/lib/db";
import { reachableFrom } from "./graph";
import { DEFAULT_OUTPUT } from "./node-config";
import { type ConfiguredGraph, validateGraph } from "./validate";

/** Creating runs, handing them to Inngest, and resuming them. */

type Tx = Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">;

export const EXECUTE_EVENT = "workflows/execute.workflow";

/** Reads the saved graph in the shape the planner uses. */
export async function loadGraph(tx: Tx, workflowId: string): Promise<ConfiguredGraph> {
  const [nodes, connections] = await Promise.all([
    tx.node.findMany({ where: { workflowId }, select: { id: true, type: true, data: true } }),
    tx.connection.findMany({ where: { workflowId } }),
  ]);
  return {
    nodes: nodes.map((n) => ({ ...n, data: n.data as Record<string, unknown> })),
    edges: connections.map((c) => ({
      from: c.fromNodeId,
      to: c.toNodeId,
      output: c.fromOutput === "main" ? DEFAULT_OUTPUT : c.fromOutput,
    })),
  };
}

/**
 * Saves a run together with a snapshot of the graph. Nothing is sent yet.
 * If the saved workflow is not valid, the run is stored as failed so the user can see why.
 */
export async function createExecution(
  tx: Tx,
  { workflowId, triggerNodeId, input = {} }: { workflowId: string; triggerNodeId: string; input?: object },
) {
  const graph = reachableFrom(await loadGraph(tx, workflowId), triggerNodeId) as ConfiguredGraph;
  const issues = validateGraph(graph);
  return tx.execution.create({
    data: {
      workflowId,
      triggerNodeId,
      graph: graph as unknown as Prisma.InputJsonValue,
      input: input as Prisma.InputJsonValue,
      ...(issues.length > 0 && {
        status: "FAILED",
        completedAt: new Date(),
        error: `The saved workflow is not valid: ${[...new Set(issues.map((i) => i.message))].join(". ")}`,
      }),
    },
  });
}

/**
 * Hands a saved run to Inngest. If this fails or the process dies here, the run stays PENDING and
 * `resendPending` tries again. The event ID never changes, so Inngest drops a repeat within 24 hours,
 * and `inngestRunId` stops one after that.
 */
export async function dispatchExecution(executionId: string): Promise<boolean> {
  const execution = await prisma.execution.findUnique({
    where: { id: executionId },
    select: { status: true, dispatchedAt: true, workflow: { select: { userId: true } } },
  });
  if (execution?.status !== "PENDING" || execution.dispatchedAt) return false;

  const eventId = `execution-${executionId}`;
  try {
    await inngest.send({
      id: eventId,
      name: EXECUTE_EVENT,
      data: { executionId, userId: execution.workflow.userId },
    });
  } catch (error) {
    console.error(`Could not queue execution ${executionId}. It will be sent again.`, error);
    return false;
  }
  await prisma.execution.updateMany({
    where: { id: executionId },
    data: { dispatchedAt: new Date(), inngestEventId: eventId },
  });
  return true;
}

/** Sends runs that were saved but never reached Inngest. Runs every minute unless RESEND_CRON says otherwise. */
export async function resendPending(olderThanMs = 30_000): Promise<number> {
  const stranded = await prisma.execution.findMany({
    where: { status: "PENDING", dispatchedAt: null, createdAt: { lt: new Date(Date.now() - olderThanMs) } },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: 500,
  });
  let sent = 0;
  for (const { id } of stranded) if (await dispatchExecution(id)) sent++;
  return sent;
}

export class ResumeError extends Error {}

/**
 * Continues a failed run as a new run with the same graph and input. Finished nodes are copied, so
 * only failed and blocked nodes run again. Clicking twice returns the same new run.
 */
export async function resumeExecution(executionId: string, userId: string) {
  const failed = await prisma.execution.findFirst({
    where: { id: executionId, workflow: { userId } },
    include: { resumedBy: true },
  });
  if (!failed) throw new ResumeError("Run not found");
  if (failed.resumedBy) return failed.resumedBy;
  if (failed.status !== "FAILED") throw new ResumeError("Only a failed run can be resumed");
  if (!failed.graph || !failed.triggerNodeId || !failed.startedAt)
    throw new ResumeError("This run has no saved progress. Run the workflow again instead");

  try {
    return await prisma.$transaction(async (tx) => {
      const next = await tx.execution.create({
        data: {
          workflowId: failed.workflowId,
          triggerNodeId: failed.triggerNodeId,
          graph: failed.graph as Prisma.InputJsonValue,
          input: (failed.input ?? {}) as Prisma.InputJsonValue,
          resumedFromId: failed.id,
          rootId: failed.rootId ?? failed.id,
        },
      });
      // Copied inside the database, so large outputs never pass through the app.
      await tx.$executeRaw`
        INSERT INTO "NodeRun" ("id", "executionId", "nodeId", "nodeType", "status", "attempts",
                               "startedAt", "completedAt", "output", "branch", "reused")
        SELECT gen_random_uuid()::text, ${next.id}, "nodeId", "nodeType", "status", "attempts",
               "startedAt", "completedAt", "output", "branch", true
        FROM "NodeRun" WHERE "executionId" = ${failed.id} AND "status" = 'SUCCESS'`;
      return next;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const existing = await prisma.execution.findUnique({ where: { resumedFromId: failed.id } });
      if (existing) return existing;
    }
    throw error;
  }
}
