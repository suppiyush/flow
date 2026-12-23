import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { NodeError } from "@/engine/errors";
import { type Outcome, runGraph } from "@/engine/graph";
import { claimExecution, finishExecution, type NodeUpdate, runNode } from "@/engine/run";
import { prisma } from "@/lib/db";

type NodeSpec = [id: string, type: string, data?: object];
type EdgeSpec = [from: string, to: string, output?: string];

export async function createUser() {
  const id = randomUUID();
  return prisma.user.create({ data: { id, name: "test", email: `${id}@example.test` } });
}

/** Node IDs are unique across workflows, so short names get the workflow ID added. */
export async function createWorkflow(userId: string, nodes: NodeSpec[], edges: EdgeSpec[]) {
  const workflow = await prisma.workflow.create({ data: { name: "test", userId } });
  const id = (name: string) => `${name}-${workflow.id}`;
  await prisma.node.createMany({
    data: nodes.map(([name, type, data]) => ({
      id: id(name),
      name,
      type: type as never,
      position: { x: 0, y: 0 },
      data: data ?? {},
      workflowId: workflow.id,
    })),
  });
  await prisma.connection.createMany({
    data: edges.map(([from, to, output]) => ({
      workflowId: workflow.id,
      fromNodeId: id(from),
      toNodeId: id(to),
      fromOutput: output ?? "source-1",
    })),
  });
  return { ...workflow, nodeId: id };
}

/** Does what the Inngest function does, without Inngest: same planner, same steps, up to 4 attempts, no waiting. */
export async function runToEnd(executionId: string, inngestRunId: string = randomUUID()) {
  const updates: NodeUpdate[] = [];
  const notify = async (update: NodeUpdate) => updates.push(update);
  const run = await claimExecution(executionId, inngestRunId);
  if (!run) return null;
  const outcomes = await runGraph(
    run.graph,
    async ({ id }): Promise<Outcome> => {
      for (let attempt = 1; ; attempt++) {
        try {
          return await runNode(executionId, id, notify);
        } catch (error) {
          if ((error instanceof NodeError && !error.retryable) || attempt === 4) return { status: "failed" };
        }
      }
    },
    new Map(run.finished),
  );
  await finishExecution(executionId, [...outcomes], notify);
  const execution = await prisma.execution.findUniqueOrThrow({
    where: { id: executionId },
    include: { nodeRuns: true },
  });
  const byName = new Map(execution.nodeRuns.map((r) => [r.nodeId.split("-")[0], r]));
  return {
    execution,
    updates,
    node: (name: string) => byName.get(name),
    statuses: Object.fromEntries([...byName].map(([name, r]) => [name, r.status])),
  };
}

export type Hit = { path: string; method: string; headers: http.IncomingHttpHeaders; body: string };
type Reply = { status?: number; headers?: Record<string, string>; body?: string; delayMs?: number };

/** A real local HTTP server. Its address must be allowlisted before nodes may call it. */
export async function startServer(respond: (hit: Hit) => Reply = () => ({})) {
  const hits: Hit[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const hit = { path: req.url ?? "", method: req.method ?? "", headers: req.headers, body };
      hits.push(hit);
      const reply = respond(hit);
      setTimeout(() => {
        res.writeHead(reply.status ?? 200, { "content-type": "application/json", ...reply.headers });
        res.end(reply.body ?? '{"ok":true}');
      }, reply.delayMs ?? 0);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    host: `127.0.0.1:${port}`,
    port,
    hits,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

export const http_ = (url: string, variableName: string, extra: object = {}) => ({
  variableName,
  method: "GET",
  endpoint: url,
  ...extra,
});
