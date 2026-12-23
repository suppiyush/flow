import { beforeEach, describe, expect, it, vi } from "vitest";
import { createExecution } from "@/engine/executions";
import { prisma } from "@/lib/db";
import { createCallerFactory } from "@/trpc/init";
import { appRouter } from "@/trpc/routers/_app";
import { createUser, createWorkflow } from "./helpers";

let signedInAs: string | null = null;
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: async () => (signedInAs ? { user: { id: signedInAs }, session: {} } : null) } },
}));
vi.mock("@/inngest/client", () => ({ inngest: { send: vi.fn(async () => ({ ids: [] })) } }));

const api = createCallerFactory(appRouter)({});
let owner: string;
let stranger: string;
let workflow: Awaited<ReturnType<typeof createWorkflow>>;

beforeEach(async () => {
  [owner, stranger] = [(await createUser()).id, (await createUser()).id];
  workflow = await createWorkflow(
    owner,
    [
      ["t", "MANUAL_TRIGGER"],
      ["s", "STRIPE_TRIGGER"],
    ],
    [],
  );
  signedInAs = owner;
});

describe("one user cannot reach another's data", () => {
  it("refuses every operation on someone else's workflow, run, credential and trigger", async () => {
    const execution = await createExecution(prisma, { workflowId: workflow.id, triggerNodeId: workflow.nodeId("t") });
    const credential = await api.credentials.create({ name: "key", type: "OPENAI", value: "sk-test" });
    const trigger = { workflowId: workflow.id, nodeId: workflow.nodeId("s") };
    const calls = [
      () => api.workflows.getOne({ id: workflow.id }),
      () => api.workflows.execute({ id: workflow.id }),
      () => api.workflows.update({ id: workflow.id, nodes: [], edges: [] }),
      () => api.workflows.updateName({ id: workflow.id, name: "x" }),
      () => api.workflows.remove({ id: workflow.id }),
      () => api.executions.getOne({ id: execution.id }),
      () => api.executions.resume({ id: execution.id }),
      () => api.credentials.getOne({ id: credential.id }),
      () => api.credentials.update({ id: credential.id, name: "x", type: "OPENAI" }),
      () => api.credentials.remove({ id: credential.id }),
      () => api.webhooks.get(trigger),
      () => api.webhooks.prepare(trigger),
      () => api.webhooks.configure({ ...trigger, secret: "whsec_x" }),
    ];
    for (const who of [stranger, null]) {
      signedInAs = who;
      for (const call of calls) await expect(call(), call.toString()).rejects.toThrow();
    }
    signedInAs = stranger;
    expect((await api.executions.getMany({})).items).toEqual([]);
    expect(await prisma.workflow.count({ where: { id: workflow.id, name: "test" } })).toBe(1);
  });

  it("does not let a save take over another workflow's node", async () => {
    signedInAs = stranger;
    const mine = await api.workflows.create();
    const stolen = { id: workflow.nodeId("t"), type: "MANUAL_TRIGGER" as const, position: { x: 0, y: 0 }, data: {} };
    await expect(api.workflows.update({ id: mine.id, nodes: [stolen], edges: [] })).rejects.toThrow("another workflow");
    expect((await prisma.node.findUnique({ where: { id: stolen.id } }))?.workflowId).toBe(workflow.id);
  });
});

it("never returns a credential's value, encrypted or not", async () => {
  const created = await api.credentials.create({ name: "key", type: "OPENAI", value: "sk-test" });
  const all = [
    created,
    await api.credentials.getOne({ id: created.id }),
    await api.credentials.getMany({}),
    await api.credentials.getByType({ type: "OPENAI" }),
  ];
  expect(JSON.stringify(all)).not.toContain('"value"');

  const before = await prisma.credential.findUnique({ where: { id: created.id } });
  await api.credentials.update({ id: created.id, name: "renamed", type: "OPENAI", value: "" });
  const after = await prisma.credential.findUnique({ where: { id: created.id } });
  expect(after).toMatchObject({ name: "renamed", value: before?.value });
});

describe("saving a workflow", () => {
  const node = (id: string, data: object = {}, type = "HTTP_REQUEST") => ({
    id: workflow.nodeId(id),
    type: type as "HTTP_REQUEST",
    position: { x: 1, y: 2 },
    data:
      type === "HTTP_REQUEST" ? { variableName: id, method: "GET", endpoint: "https://example.com", ...data } : data,
  });
  const edge = (from: string, to: string) => ({ source: workflow.nodeId(from), target: workflow.nodeId(to) });

  it("rejects loops, incomplete nodes and repeated names, and keeps the old version", async () => {
    const save = (nodes: ReturnType<typeof node>[], edges: ReturnType<typeof edge>[] = []) =>
      api.workflows.update({ id: workflow.id, nodes, edges });
    await expect(save([node("a"), node("b")], [edge("a", "b"), edge("b", "a")])).rejects.toThrow("loop");
    await expect(save([node("a", { endpoint: "" })])).rejects.toThrow("URL is required");
    await expect(save([node("a"), node("b", { variableName: "a" })])).rejects.toThrow("Two nodes use");
    expect(await prisma.node.count({ where: { workflowId: workflow.id } })).toBe(2);
  });

  it("keeps a webhook trigger's address when the workflow is saved again", async () => {
    const ref = { workflowId: workflow.id, nodeId: workflow.nodeId("s") };
    const { path } = await api.webhooks.configure({ ...ref, secret: "whsec_x" });
    await api.workflows.update({
      id: workflow.id,
      nodes: [node("s", {}, "STRIPE_TRIGGER"), node("a")],
      edges: [edge("s", "a")],
    });
    expect(await api.webhooks.get(ref)).toEqual({ path });
    expect((await api.workflows.getOne({ id: workflow.id })).nodes).toHaveLength(2);
  });
});

it("gives live-status tokens only to signed-in users", async () => {
  const { fetchNodeStatusToken } = await import("@/inngest/actions");
  signedInAs = null;
  await expect(fetchNodeStatusToken()).rejects.toThrow("Unauthorized");
});
