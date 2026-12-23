import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExecution, dispatchExecution, resendPending, resumeExecution } from "@/engine/executions";
import { claimExecution, runNode } from "@/engine/run";
import { inngest } from "@/inngest/client";
import { prisma } from "@/lib/db";
import { createUser, createWorkflow, type Hit, http_, runToEnd, startServer } from "./helpers";

vi.mock("@/inngest/client", () => ({ inngest: { send: vi.fn(async () => ({ ids: [] })) } }));

let server: Awaited<ReturnType<typeof startServer>>;
let respond: (hit: Hit) => { status?: number; body?: string; delayMs?: number };

beforeEach(async () => {
  respond = () => ({});
  server = await startServer((hit) => respond(hit));
  vi.stubEnv("OUTBOUND_ALLOWLIST", server.host);
  vi.mocked(inngest.send).mockClear();
});
afterEach(() => server.close());

const start = async (
  nodes: Parameters<typeof createWorkflow>[1],
  edges: Parameters<typeof createWorkflow>[2],
  input = {},
) => {
  const user = await createUser();
  const workflow = await createWorkflow(user.id, [["t", "MANUAL_TRIGGER"], ...nodes], edges);
  const execution = await createExecution(prisma, {
    workflowId: workflow.id,
    triggerNodeId: workflow.nodeId("t"),
    input,
  });
  return { user, workflow, execution };
};

const paths = () => server.hits.map((h) => h.path).sort();

describe("running a graph", () => {
  it("runs connected nodes and ignores loose ones", async () => {
    const { execution } = await start(
      [
        ["a", "HTTP_REQUEST", http_(`${server.url}/a`, "a")],
        ["loose", "HTTP_REQUEST", http_(`${server.url}/loose`, "loose")],
      ],
      [["t", "a"]],
    );
    const run = await runToEnd(execution.id);
    expect(run?.execution.status).toBe("SUCCESS");
    expect(run?.execution.completedAt).not.toBeNull();
    expect(paths()).toEqual(["/a"]);
  });

  it("skips the branch not taken and still runs the join", async () => {
    respond = ({ path }) => ({ body: path === "/start" ? '{"total":150}' : '{"from":"yes & \\"no\\""}' });
    const { execution } = await start(
      [
        ["start", "HTTP_REQUEST", http_(`${server.url}/start`, "start")],
        ["if", "CONDITION", { left: "{{start.httpResponse.data.total}}", operator: "greater_than", right: "100" }],
        ["yes", "HTTP_REQUEST", http_(`${server.url}/yes`, "yes")],
        ["no", "HTTP_REQUEST", http_(`${server.url}/no`, "no")],
        [
          "join",
          "HTTP_REQUEST",
          http_(`${server.url}/join`, "join", {
            method: "POST",
            body: '{"y":"{{yes.httpResponse.data.from}}","n":"{{no.httpResponse.data.from}}"}',
          }),
        ],
      ],
      [
        ["t", "start"],
        ["start", "if"],
        ["if", "yes", "true"],
        ["if", "no", "false"],
        ["yes", "join"],
        ["no", "join"],
      ],
    );
    const run = await runToEnd(execution.id);
    expect(run?.statuses).toEqual({
      t: "SUCCESS",
      start: "SUCCESS",
      if: "SUCCESS",
      yes: "SUCCESS",
      no: "SKIPPED",
      join: "SUCCESS",
    });
    expect(run?.node("if")?.branch).toBe("true");
    expect(JSON.parse(server.hits.find((h) => h.path === "/join")?.body ?? "")).toEqual({ y: 'yes & "no"', n: "" });
    expect(run?.updates).toContainEqual(expect.objectContaining({ status: "skipped" }));
  });

  it("does not show one parallel branch the other's output", async () => {
    const { execution } = await start(
      [
        ["a", "HTTP_REQUEST", http_(`${server.url}/a`, "a")],
        ["b", "HTTP_REQUEST", http_(`${server.url}/b`, "b")],
        ["c", "HTTP_REQUEST", http_(`${server.url}/c?a={{a.httpResponse.status}}&b={{b.httpResponse.status}}`, "c")],
      ],
      [
        ["t", "a"],
        ["t", "b"],
        ["a", "c"],
      ],
    );
    await runToEnd(execution.id);
    expect(paths()).toContain("/c?a=200&b=");
  });

  it("uses the graph as it was when the run was created", async () => {
    const { execution, workflow } = await start([["a", "HTTP_REQUEST", http_(`${server.url}/old`, "a")]], [["t", "a"]]);
    await prisma.node.update({ where: { id: workflow.nodeId("a") }, data: { data: http_(`${server.url}/new`, "a") } });
    await runToEnd(execution.id);
    expect(paths()).toEqual(["/old"]);
  });

  it("stores a run of an invalid workflow as failed, with the reason", async () => {
    const { execution } = await start([["a", "HTTP_REQUEST", { variableName: "a" }]], [["t", "a"]]);
    expect(execution).toMatchObject({ status: "FAILED", error: expect.stringContaining("URL is required") });
    expect(await dispatchExecution(execution.id)).toBe(false);
  });
});

it("runs the example workflow offered to new users", async () => {
  const { exampleWorkflow } = await import("@/features/workflows/server/example");
  respond = ({ path }) => ({
    body:
      path === "/orders/42"
        ? '{"total":150}'
        : path === "/customers/7"
          ? '{"name":"Tom & \\"Jerry\\""}'
          : '{"id":"x-1"}',
  });
  const user = await createUser();
  const { nodes, edges } = exampleWorkflow(server.url);
  const { id: workflowId } = await prisma.workflow.create({ data: { name: "example", userId: user.id } });
  await prisma.node.createMany({ data: nodes.map((n) => ({ ...n, name: n.type, workflowId })) });
  await prisma.connection.createMany({ data: edges.map((e) => ({ ...e, workflowId })) });

  const { id } = await createExecution(prisma, { workflowId, triggerNodeId: nodes[0].id });
  const run = await runToEnd(id);
  expect(run?.execution).toMatchObject({ status: "SUCCESS", error: null });
  expect(run?.statuses).toMatchObject({ review: "SUCCESS", approve: "SKIPPED", receipt: "SUCCESS" });
  const review = server.hits.find((h) => h.path === "/reviews");
  expect(JSON.parse(review?.body ?? "")).toEqual({ customer: 'Tom & "Jerry"', total: 150 });
});

describe("retries", () => {
  const single = () => start([["a", "HTTP_REQUEST", http_(`${server.url}/a`, "a")]], [["t", "a"]]);

  it("retries a 503, keeps one row, and sends the same idempotency key", async () => {
    let calls = 0;
    respond = () => (++calls < 3 ? { status: 503 } : {});
    const { execution, workflow } = await single();
    const run = await runToEnd(execution.id);
    expect(run?.node("a")).toMatchObject({ status: "SUCCESS", attempts: 3, error: null });
    expect(new Set(server.hits.map((h) => h.headers["idempotency-key"]))).toEqual(
      new Set([`${execution.id}:${workflow.nodeId("a")}`]),
    );
  });

  it("does not retry a 404", async () => {
    respond = () => ({ status: 404 });
    const run = await runToEnd((await single()).execution.id);
    expect(server.hits).toHaveLength(1);
    expect(run?.node("a")).toMatchObject({ status: "FAILED", attempts: 1, error: expect.stringContaining("404") });
    expect(run?.execution).toMatchObject({ status: "FAILED", completedAt: expect.any(Date) });
  });

  it("does not repeat a request whose result was saved before Inngest heard about it", async () => {
    const { execution, workflow } = await single();
    await claimExecution(execution.id, "run-1");
    await runNode(execution.id, workflow.nodeId("t"), async () => {});
    await runNode(execution.id, workflow.nodeId("a"), async () => {});
    await runNode(execution.id, workflow.nodeId("a"), async () => {});
    expect(server.hits).toHaveLength(1);
  });
});

describe("resume", () => {
  const failing = async () => {
    respond = ({ path }) => (path === "/b" ? { status: 400 } : { body: `{"path":"${path}"}` });
    return start(
      [
        ["a", "HTTP_REQUEST", http_(`${server.url}/a`, "a")],
        ["b", "HTTP_REQUEST", http_(`${server.url}/b`, "b")],
        ["side", "HTTP_REQUEST", http_(`${server.url}/side`, "side")],
        ["end", "HTTP_REQUEST", http_(`${server.url}/end?a={{a.httpResponse.data.path}}`, "end")],
      ],
      [
        ["t", "a"],
        ["a", "b"],
        ["b", "end"],
        ["t", "side"],
      ],
    );
  };

  it("runs only failed and blocked nodes, with the saved outputs and the same idempotency key", async () => {
    const { execution, user } = await failing();
    const first = await runToEnd(execution.id);
    expect(first?.statuses).toEqual({ t: "SUCCESS", a: "SUCCESS", b: "FAILED", end: "BLOCKED", side: "SUCCESS" });

    const keyBefore = server.hits.find((h) => h.path === "/b")?.headers["idempotency-key"];
    server.hits.length = 0;
    respond = () => ({});
    const next = await resumeExecution(execution.id, user.id);
    const second = await runToEnd(next.id);
    expect(second?.execution.status).toBe("SUCCESS");
    expect(paths()).toEqual(["/b", "/end?a=/a"]);
    expect(server.hits[0].headers["idempotency-key"]).toBe(keyBefore);
    expect(second?.node("a")?.reused).toBe(true);
    expect(second?.node("b")?.reused).toBe(false);
  });

  it("creates one new run when resumed several times at once", async () => {
    const { execution, user } = await failing();
    await runToEnd(execution.id);
    const all = await Promise.all(Array.from({ length: 5 }, () => resumeExecution(execution.id, user.id)));
    expect(new Set(all.map((e) => e.id)).size).toBe(1);
  });

  it("refuses runs that did not fail and runs of other users", async () => {
    const { execution, user } = await failing();
    await expect(resumeExecution(execution.id, user.id)).rejects.toThrow("Only a failed run");
    await runToEnd(execution.id);
    await expect(resumeExecution(execution.id, (await createUser()).id)).rejects.toThrow("not found");
  });
});

describe("handing runs to Inngest", () => {
  const pending = () => start([], []);

  it("sends again after a failure, always with the same event ID", async () => {
    const { execution } = await pending();
    vi.mocked(inngest.send).mockRejectedValueOnce(new Error("Inngest is down"));
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    expect(await dispatchExecution(execution.id)).toBe(false);
    expect((await prisma.execution.findUnique({ where: { id: execution.id } }))?.status).toBe("PENDING");

    await resendPending(0);
    expect((await prisma.execution.findUnique({ where: { id: execution.id } }))?.dispatchedAt).not.toBeNull();
    const ids = vi
      .mocked(inngest.send)
      .mock.calls.map(([e]) => (e as { id: string }).id)
      .filter((id) => id.includes(execution.id));
    expect(ids).toEqual([`execution-${execution.id}`, `execution-${execution.id}`]);
  });

  it("lets only one Inngest run own an execution", async () => {
    const { execution } = await pending();
    const claims = await Promise.all(["x", "y", "z"].map((id) => claimExecution(execution.id, id)));
    expect(claims.filter(Boolean)).toHaveLength(1);
  });
});
