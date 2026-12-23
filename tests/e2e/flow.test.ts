import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
// The benchmark helpers start the production build, Inngest's dev server and a mock API.
import { httpNode, pool, Stack, startMock, stripeEvent, stripeSignature, User, waitForRuns } from "../../bench/lib.mjs";

const trigger = ["t", "MANUAL_TRIGGER"];
const SECRET = "whsec_e2e_only";
let stack: Stack;
type Row = { id: string; status: string; completedAt: Date; nodeId: string };
let mock: Awaited<ReturnType<typeof startMock>>;
let user: User;

beforeAll(async () => {
  mock = await startMock();
  stack = new Stack(".");
  await stack.prepareDatabase("flow_e2e_test");
  await stack.start();
  user = await User.signUp();
});
afterAll(async () => {
  await stack?.stop();
  mock?.close();
});
beforeEach(() => mock.reset());

const execute = async (id: string) => (await user.mutate("workflows.execute", { id })).executionId as string;

async function finished(workflowId: string, runs = 1, timeoutMs = 60_000) {
  const { rows, timedOut } = await waitForRuns(stack.db, [workflowId], runs, timeoutMs);
  expect(timedOut).toBe(false);
  return rows as Row[];
}

const nodeRuns = async (executionId: string) => {
  const { rows } = await stack.db.query(`SELECT * FROM "NodeRun" WHERE "executionId" = $1`, [executionId]);
  return Object.fromEntries((rows as Row[]).map((r) => [r.nodeId.split("_")[0], r]));
};

async function stripeHook(nodes: unknown[], edges: string[][]) {
  const wf = await user.createWorkflow([["t", "STRIPE_TRIGGER"], ...nodes], edges);
  const { path } = await user.mutate("webhooks.configure", {
    workflowId: wf.id,
    nodeId: wf.nodeId("t"),
    secret: SECRET,
  });
  const send = (id: string, secret = SECRET) => {
    const body = JSON.stringify(stripeEvent(id));
    const headers = { "stripe-signature": stripeSignature(body, secret) };
    return fetch(`http://127.0.0.1:3100${path}`, { method: "POST", body, headers }).then((r) => r.status);
  };
  return { ...wf, send };
}

it("runs branches in parallel, takes one side of a condition and joins again", async () => {
  const wf = await user.createWorkflow(
    [
      trigger,
      httpNode("a", 300),
      httpNode("b", 300),
      ["if", "CONDITION", { left: "{{a.httpResponse.status}}", operator: "equals", right: "200" }],
      httpNode("yes", 0),
      httpNode("no", 0),
      httpNode("join", 0),
    ],
    [
      ["t", "a"],
      ["t", "b"],
      ["a", "if"],
      ["b", "if"],
      ["if", "yes", "true"],
      ["if", "no", "false"],
      ["yes", "join"],
      ["no", "join"],
    ],
  );
  const id = await execute(wf.id);
  const [run] = await finished(wf.id);
  expect(run.status).toBe("SUCCESS");
  expect(mock.maxActive).toBe(2);
  const nodes = await nodeRuns(id);
  expect(Object.fromEntries(Object.entries(nodes).map(([k, v]) => [k, v.status]))).toEqual({
    t: "SUCCESS",
    a: "SUCCESS",
    b: "SUCCESS",
    if: "SUCCESS",
    yes: "SUCCESS",
    no: "SKIPPED",
    join: "SUCCESS",
  });
});

it("starts a node when its own parent finishes, while a slower branch is still running", async () => {
  const wf = await user.createWorkflow(
    [trigger, httpNode("fast", 0), httpNode("slow", 3000), httpNode("next", 0)],
    [
      ["t", "fast"],
      ["t", "slow"],
      ["fast", "next"],
    ],
  );
  const id = await execute(wf.id);
  await finished(wf.id);
  const { next, slow } = await nodeRuns(id);
  expect(next.completedAt.getTime()).toBeLessThan(slow.completedAt.getTime());
});

it("never runs more than 10 steps at once for one user", async () => {
  const names = Array.from({ length: 25 }, (_, i) => `n${i}`);
  const wf = await user.createWorkflow(
    [trigger, ...names.map((n) => httpNode(n, 300))],
    names.map((n) => ["t", n]),
  );
  await execute(wf.id);
  await finished(wf.id);
  expect(mock.hits).toHaveLength(25);
  expect(mock.maxActive).toBeGreaterThan(1);
  expect(mock.maxActive).toBeLessThanOrEqual(10);
});

it("resumes a failed run from the failed node", async () => {
  const wf = await user.createWorkflow(
    [trigger, httpNode("a", 0), httpNode("b", 0), httpNode("c", 0)],
    [
      ["t", "a"],
      ["a", "b"],
      ["b", "c"],
    ],
  );
  mock.failNext.set("b", 1);
  const id = await execute(wf.id);
  expect((await finished(wf.id))[0].status).toBe("FAILED");
  expect(mock.hits.map((h: { node: string; run: string }) => h.node)).toEqual(["a", "b"]);

  mock.reset();
  const next = await user.mutate("executions.resume", { id });
  const runs = await finished(wf.id, 2);
  expect(runs.find((r) => r.id === next.id)?.status).toBe("SUCCESS");
  expect(mock.hits.map((h: { node: string; run: string }) => h.node)).toEqual(["b", "c"]);
});

it("runs once per webhook event and rejects bad signatures", async () => {
  const hook = await stripeHook([httpNode("a", 0, "{{stripe.eventId}}")], [["t", "a"]]);
  expect(await hook.send("evt_x", "whsec_wrong")).toBe(401);
  const ids = Array.from({ length: 60 }, (_, i) => `evt_${i % 6}`);
  expect(new Set(await pool(ids, 30, (id: string) => hook.send(id)))).toEqual(new Set([200]));
  expect(await finished(hook.id, 6)).toHaveLength(6);
  expect(mock.hits).toHaveLength(6);
});

it("keeps events accepted while Inngest is down, across an app crash, and runs them later", async () => {
  const hook = await stripeHook([httpNode("a", 0, "{{stripe.eventId}}")], [["t", "a"]]);
  stack.killInngest();
  expect(await Promise.all(["evt_1", "evt_2", "evt_3"].map((id) => hook.send(id)))).toEqual([200, 200, 200]);
  expect((await stack.db.query(`SELECT status FROM "Execution" WHERE "workflowId"=$1`, [hook.id])).rows).toEqual(
    Array(3).fill({ status: "PENDING" }),
  );
  stack.killApp();
  stack.startApp();
  await stack.waitForApp();
  stack.startInngest();
  // The resend job runs every minute and takes events older than 30 seconds.
  const runs = await finished(hook.id, 3, 150_000);
  expect(runs.map((r) => r.status)).toEqual(["SUCCESS", "SUCCESS", "SUCCESS"]);
  expect(mock.hits.map((h: { node: string; run: string }) => h.run).sort()).toEqual(["evt_1", "evt_2", "evt_3"]);
});
