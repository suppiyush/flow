// Usage: node bench/run.mjs --app <dir> --label <name> --scenario <name[,name]>
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  APP,
  httpNode,
  machine,
  median,
  percentile,
  pool,
  Stack,
  sleep,
  startMock,
  stripeEvent,
  stripeSignature,
  User,
  waitForRuns,
} from "./lib.mjs";

const { values: args } = parseArgs({
  options: {
    app: { type: "string", default: "." },
    label: { type: "string", default: "current" },
    scenario: { type: "string", default: "parallel,mixed,overhead,throughput,webhooks,resume,crash" },
    // How often Inngest's dev server polls its queue, in ms. Its default is 150.
    tick: { type: "string" },
    out: { type: "string", default: "bench/results" },
  },
});

const trigger = ["t", "MANUAL_TRIGGER"];

/** Runs one workflow `reps` times, one after another, after `warmup` unrecorded runs. */
async function timeWorkflow({ stack, mock, user }, nodes, edges, { reps = 7, warmup = 1 } = {}) {
  const wf = await user.createWorkflow([trigger, ...nodes], edges);
  const samples = [];
  const overlap = [];
  for (let i = 0; i < warmup + reps; i++) {
    mock.reset();
    const t0 = Date.now();
    await user.mutate("workflows.execute", { id: wf.id });
    const { rows, timedOut } = await waitForRuns(stack.db, [wf.id], i + 1, 60_000);
    if (timedOut) throw new Error("run did not finish");
    const last = rows.sort((a, b) => b.completedAt - a.completedAt)[0];
    if (rows.some((r) => r.status !== "SUCCESS")) throw new Error(`run failed: ${last.error}`);
    if (mock.hits.length !== nodes.length) throw new Error(`expected ${nodes.length} calls, saw ${mock.hits.length}`);
    if (i >= warmup) {
      samples.push(last.completedAt.getTime() - t0);
      overlap.push(mock.maxActive);
    }
  }
  return {
    reps,
    medianMs: median(samples),
    minMs: Math.min(...samples),
    maxMs: Math.max(...samples),
    maxRequestsAtOnce: Math.max(...overlap),
    samples,
  };
}

const scenarios = {
  // 8 independent 200 ms requests. Ideal is about 200 ms, one by one is at least 1600 ms.
  async parallel(ctx) {
    const names = Array.from({ length: 8 }, (_, i) => `n${i}`);
    return timeWorkflow(
      ctx,
      names.map((n) => httpNode(n, 200)),
      names.map((n) => ["t", n]),
    );
  },

  // a -> (b, c, d); b -> e -> g; c, d -> f -> g. Longest path is 4 of the 7 nodes.
  async mixed(ctx) {
    const nodes = ["a", "b", "c", "d", "e", "f", "g"].map((n) => httpNode(n, 200));
    const edges = [
      ["t", "a"],
      ["a", "b"],
      ["a", "c"],
      ["a", "d"],
      ["b", "e"],
      ["c", "f"],
      ["d", "f"],
      ["e", "g"],
      ["f", "g"],
    ];
    return { ...(await timeWorkflow(ctx, nodes, edges)), nodes: 7, longestPath: 4 };
  },

  // A chain of 10 requests that return at once, so nearly all the time is engine and queue overhead.
  async overhead(ctx) {
    const names = Array.from({ length: 10 }, (_, i) => `n${i}`);
    const r = await timeWorkflow(
      ctx,
      names.map((n) => httpNode(n, 0)),
      names.map((n, i) => [i ? names[i - 1] : "t", n]),
    );
    return { ...r, perNodeMs: r.medianMs / names.length };
  },

  // 100 runs at once from 10 users. Each run is a chain of three 50 ms requests.
  async throughput({ stack }) {
    const users = await pool(Array(10).fill(0), 5, () => User.signUp());
    const nodes = ["a", "b", "c"].map((n) => httpNode(n, 50));
    const wfs = await pool(users, 5, (u) =>
      u
        .createWorkflow(
          [trigger, ...nodes],
          [
            ["t", "a"],
            ["a", "b"],
            ["b", "c"],
          ],
        )
        .then((wf) => ({ u, wf })),
    );
    const rounds = [];
    for (let round = 0; round < 4; round++) {
      const jobs = wfs.flatMap((w) => Array(10).fill(w));
      const before = new Set((await stack.db.query(`SELECT id FROM "Execution"`)).rows.map((r) => r.id));
      const t0 = Date.now();
      await Promise.all(jobs.map(({ u, wf }) => u.mutate("workflows.execute", { id: wf.id })));
      const { rows, timedOut } = await waitForRuns(
        stack.db,
        wfs.map((w) => w.wf.id),
        (round + 1) * 100,
        120_000,
      );
      const mine = rows.filter((r) => !before.has(r.id));
      const lat = mine.filter((r) => r.completedAt).map((r) => r.completedAt - t0);
      const seconds = Math.max(...lat) / 1000;
      if (round > 0)
        rounds.push({
          runs: mine.length,
          succeeded: mine.filter((r) => r.status === "SUCCESS").length,
          failed: mine.filter((r) => r.status === "FAILED").length,
          timedOut,
          runsPerSecond: mine.length / seconds,
          p50Ms: percentile(lat, 50),
          p99Ms: percentile(lat, 99),
        });
    }
    return {
      note: "Latency is from the moment the batch of 100 was sent to the end of each run.",
      medianRunsPerSecond: median(rounds.map((r) => r.runsPerSecond)),
      medianP50Ms: median(rounds.map((r) => r.p50Ms)),
      medianP99Ms: median(rounds.map((r) => r.p99Ms)),
      failed: rounds.reduce((n, r) => n + r.failed, 0),
      rounds,
    };
  },

  // 1000 deliveries: 100 different events, each sent 10 times, shuffled, 100 at a time.
  async webhooks({ stack, mock, user }) {
    const hook = await stripeWorkflow(user, [httpNode("a", 0, "{{stripe.eventId}}")], [["t", "a"]]);
    mock.reset();
    const deliveries = Array.from({ length: 1000 }, (_, i) => `evt_${i % 100}`).sort(() => Math.random() - 0.5);
    const t0 = Date.now();
    const statuses = await pool(deliveries, 100, (id) => hook.send(stripeEvent(id)));
    const acceptMs = Date.now() - t0;
    await sleep(3000);
    const { rows, timedOut } = await waitForRuns(stack.db, [hook.workflowId], 100, 120_000);
    await sleep(3000); // allow late duplicates to appear
    const total = (
      await stack.db.query(`SELECT count(*)::int n FROM "Execution" WHERE "workflowId"=$1`, [hook.workflowId])
    ).rows[0].n;
    return {
      deliveries: 1000,
      uniqueEvents: 100,
      runs: total,
      sideEffects: mock.hits.length,
      eventsHandled: new Set(mock.hits.map((h) => h.run)).size,
      responses: Object.fromEntries([...new Set(statuses)].map((s) => [s, statuses.filter((x) => x === s).length])),
      acceptMs,
      timedOut: timedOut || rows.length < 100,
    };
  },

  // Kill the app with SIGKILL while 20 five-step runs are in flight, restart it, and see what survives.
  async crash({ stack, mock, user }) {
    const names = ["a", "b", "c", "d", "e"];
    const hook = await stripeWorkflow(
      user,
      names.map((n) => httpNode(n, 200, "{{stripe.eventId}}")),
      names.map((n, i) => [i ? names[i - 1] : "t", n]),
    );
    const trials = [];
    for (let trial = 0; trial < 3; trial++) {
      mock.reset();
      const ids = Array.from({ length: 20 }, (_, i) => `evt_crash${trial}_${i}`);
      const accepted = (await Promise.all(ids.map((id) => hook.send(stripeEvent(id))))).filter(
        (s) => s === 200 || s === 500,
      ).length;
      while (mock.hits.length < 30) await sleep(5); // well into the runs
      stack.killApp();
      const callsBeforeKill = mock.hits.length;
      await sleep(1000);
      stack.startApp();
      await stack.waitForApp();
      const { rows, timedOut } = await waitForRuns(stack.db, [hook.workflowId], (trial + 1) * 20, 150_000);
      const calls = new Map();
      for (const h of mock.hits) calls.set(`${h.run}/${h.node}`, (calls.get(`${h.run}/${h.node}`) ?? 0) + 1);
      const finished = new Set(mock.hits.filter((h) => h.node === "e").map((h) => h.run)).size;
      trials.push({
        runsStarted: 20,
        accepted,
        callsBeforeKill,
        reachedLastNode: finished,
        succeededTotal: rows.filter((r) => r.status === "SUCCESS").length,
        failedTotal: rows.filter((r) => r.status === "FAILED").length,
        unfinishedTotal: rows.filter((r) => !["SUCCESS", "FAILED"].includes(r.status)).length,
        rowsTotal: rows.length,
        distinctNodeCalls: calls.size,
        repeatedNodeCalls: [...calls.values()].reduce((n, c) => n + c - 1, 0),
        timedOut,
      });
    }
    return { note: "Totals are cumulative over trials. Each finished run makes 5 distinct calls.", trials };
  },

  // A chain of 5 where the last node keeps failing with a 400 until the run has failed. Then get to success the cheapest way the version offers.
  async resume({ stack, mock, user }) {
    const names = ["a", "b", "c", "d", "e"];
    const wf = await user.createWorkflow(
      [trigger, ...names.map((n) => httpNode(n, 200))],
      names.map((n, i) => [i ? names[i - 1] : "t", n]),
    );
    const samples = [];
    const calls = [];
    let method = "";
    for (let i = 0; i < 3; i++) {
      mock.reset();
      mock.failNext.set("e", Number.POSITIVE_INFINITY);
      await user.mutate("workflows.execute", { id: wf.id });
      const first = await waitForRuns(stack.db, [wf.id], i * 2 + 1, 400_000);
      if (first.timedOut) throw new Error("first run did not finish");
      const failed = first.rows.filter((r) => r.status === "FAILED").sort((a, b) => b.startedAt - a.startedAt)[0];
      if (!failed) throw new Error("expected a failed run");
      mock.failNext.clear();
      const before = mock.hits.length;
      const t0 = Date.now();
      try {
        await user.mutate("executions.resume", { id: failed.id });
        method = "resume from failed node";
      } catch (e) {
        if (!/No procedure found|NOT_FOUND/.test(String(e))) throw e;
        await user.mutate("workflows.execute", { id: wf.id });
        method = "run again from the start (no resume available)";
      }
      const second = await waitForRuns(stack.db, [wf.id], i * 2 + 2, 120_000);
      const last = second.rows.sort((a, b) => b.completedAt - a.completedAt)[0];
      if (last.status !== "SUCCESS") throw new Error("second run failed");
      samples.push(last.completedAt - t0);
      calls.push(mock.hits.length - before);
    }
    return { method, reps: samples.length, medianMs: median(samples), nodeCallsToRecover: median(calls), samples };
  },
};

/** A workflow started by a Stripe trigger. Signs deliveries when the version supports secrets. */
async function stripeWorkflow(user, nodes, edges) {
  const wf = await user.createWorkflow([["t", "STRIPE_TRIGGER"], ...nodes], edges);
  const secret = "whsec_benchmark_only";
  let url = `${APP}/api/webhooks/stripe?workflowId=${wf.id}`;
  let signed = false;
  try {
    const t = await user.mutate("webhooks.configure", { workflowId: wf.id, nodeId: wf.nodeId("t"), secret });
    url = `${APP}${t.path}`;
    signed = true;
  } catch (e) {
    if (!/No procedure found|NOT_FOUND/.test(String(e))) throw e;
  }
  return {
    workflowId: wf.id,
    async send(event) {
      const body = JSON.stringify(event);
      const headers = { "content-type": "application/json" };
      if (signed) headers["stripe-signature"] = stripeSignature(body, secret);
      return fetch(url, { method: "POST", headers, body }).then(
        async (r) => {
          await r.text();
          return r.status;
        },
        () => 0,
      );
    },
  };
}

const wanted = args.scenario.split(",");
for (const s of wanted) if (!scenarios[s]) throw new Error(`Unknown scenario ${s}`);

const commit = execSync("git rev-parse --short HEAD", { cwd: args.app, encoding: "utf8" }).trim();
mkdirSync(args.out, { recursive: true });
const mock = await startMock();
for (const name of wanted) {
  // A fresh database and Inngest server for each scenario, so earlier runs don't affect later ones.
  const stack = new Stack(args.app, { tick: args.tick });
  try {
    await stack.prepareDatabase(`bench_${args.label}`);
    await stack.start();
    mock.reset();
    const user = await User.signUp();
    const startedAt = new Date();
    const result = await scenarios[name]({ stack, mock, user });
    const record = {
      scenario: name,
      label: args.label,
      commit,
      inngestTickMs: Number(args.tick ?? 150),
      environment: "Local machine, Inngest dev server, production Next.js build, local PostgreSQL in Docker",
      machine: machine(),
      startedAt,
      tookSeconds: Math.round((Date.now() - startedAt) / 1000),
      result,
    };
    writeFileSync(`${args.out}/${args.label}-${name}.json`, `${JSON.stringify(record, null, 2)}\n`);
    const short = { ...result, samples: undefined, rounds: undefined };
    console.log(name, `(${record.tookSeconds}s)`, JSON.stringify(short));
  } catch (e) {
    console.error(name, "ERROR", e.message);
    process.exitCode = 1;
  } finally {
    await stack.stop();
    await sleep(500);
  }
}
mock.close();
