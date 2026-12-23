// Shared helpers: starts the app, Inngest's dev server and a mock API, and drives Flow over HTTP.
import { spawn, spawnSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import pg from "pg";

export const APP_PORT = 3100;
export const INNGEST_PORT = 8288;
export const MOCK_PORT = 4010;
export const APP = `http://127.0.0.1:${APP_PORT}`;
export const MOCK = `http://127.0.0.1:${MOCK_PORT}`;
const ORIGIN = `http://localhost:${APP_PORT}`;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const median = (xs) => percentile(xs, 50);
export const percentile = (xs, p) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  if (p === 50 && s.length % 2 === 0) return (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};

export function machine() {
  return {
    cpu: os.cpus()[0].model.trim(),
    threads: os.cpus().length,
    memoryGB: Math.round(os.totalmem() / 2 ** 30),
    os: `${os.platform()} ${os.release()}`,
    node: process.version,
  };
}

function killTree(child) {
  if (!child?.pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"]);
  else process.kill(child.pid, "SIGKILL");
}

async function portFree(port) {
  return new Promise((resolve) => {
    const s = http.createServer().once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });
}

/**
 * Mock API. Every path waits `ms`. It logs each hit so we can count side effects and overlap.
 * @returns {Promise<any>}
 */
export function startMock() {
  const state = { hits: [], active: 0, maxActive: 0, failNext: new Map() };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, MOCK);
    const hit = {
      node: url.searchParams.get("node"),
      run: url.searchParams.get("run"),
      key: req.headers["idempotency-key"] ?? null,
      at: Date.now(),
    };
    state.hits.push(hit);
    state.active++;
    state.maxActive = Math.max(state.maxActive, state.active);
    req.resume();
    setTimeout(
      () => {
        state.active--;
        const failures = state.failNext.get(hit.node) ?? 0;
        if (failures > 0) {
          state.failNext.set(hit.node, failures - 1);
          res.writeHead(400, { "content-type": "application/json" }).end('{"error":"planned failure"}');
          return;
        }
        res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
      },
      Number(url.searchParams.get("ms") ?? 0),
    );
  });
  state.reset = () => {
    state.hits.length = 0;
    state.maxActive = 0;
    state.failNext.clear();
  };
  state.close = () => server.close();
  return new Promise((r) => server.listen(MOCK_PORT, "127.0.0.1", () => r(state)));
}

export class Stack {
  /** @type {pg.Pool} */
  db;
  constructor(appDir, { tick } = {}) {
    this.tick = tick;
    this.appDir = path.resolve(appDir);
    this.logDir = path.resolve("bench/logs");
    mkdirSync(this.logDir, { recursive: true });
    if (!existsSync(path.join(this.appDir, ".next/BUILD_ID"))) throw new Error(`No production build in ${this.appDir}`);
  }

  async prepareDatabase(name) {
    const base = process.env.BENCH_PG ?? "postgresql://flow:flow@127.0.0.1:5544/flow";
    const admin = new pg.Client({ connectionString: base });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${name}"`);
    await admin.end();
    const url = new URL(base);
    url.pathname = `/${name}`;
    this.databaseUrl = url.toString();
    const out = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
      cwd: this.appDir,
      env: { ...process.env, DATABASE_URL: this.databaseUrl },
      encoding: "utf8",
    });
    if (out.status !== 0) throw new Error(out.stdout + out.stderr);
    this.db = new pg.Pool({ connectionString: this.databaseUrl, max: 4 });
    // Prisma stores UTC in `timestamp` columns, so read them back as UTC.
    pg.types.setTypeParser(1114, (v) => new Date(`${v.replace(" ", "T")}Z`));
  }

  async start() {
    for (const p of [APP_PORT, INNGEST_PORT]) if (!(await portFree(p))) throw new Error(`Port ${p} is in use`);
    this.startApp();
    this.startInngest();
    await this.waitForApp();
    await this.waitForSync();
  }

  startInngest() {
    const bin = path.resolve("node_modules/inngest-cli/bin", process.platform === "win32" ? "inngest.exe" : "inngest");
    const log = openSync(path.join(this.logDir, "inngest.log"), "a");
    this.inngest = spawn(
      bin,
      [
        "dev",
        "--no-discovery",
        "-p",
        String(INNGEST_PORT),
        "-u",
        `${APP}/api/inngest`,
        ...(this.tick ? ["--tick", this.tick] : []),
      ],
      { cwd: os.tmpdir(), stdio: ["ignore", log, log] },
    );
  }

  startApp() {
    const log = openSync(path.join(this.logDir, "app.log"), "a");
    this.app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(APP_PORT)], {
      cwd: this.appDir,
      env: {
        ...process.env,
        NODE_ENV: "production",
        DATABASE_URL: this.databaseUrl,
        BETTER_AUTH_URL: ORIGIN,
        BETTER_AUTH_SECRET: "benchmark-only-secret-benchmark-only",
        ENCRYPTION_KEY: "benchmark-only-encryption-key",
        INNGEST_DEV: `http://127.0.0.1:${INNGEST_PORT}`,
        OUTBOUND_ALLOWLIST: `127.0.0.1:${MOCK_PORT}`,
        POLAR_ACCESS_TOKEN: "",
        NEXT_PUBLIC_SENTRY_DSN: "",
      },
      stdio: ["ignore", log, log],
    });
  }

  killInngest() {
    killTree(this.inngest);
  }

  killApp() {
    killTree(this.app);
  }

  async waitForApp() {
    for (let i = 0; i < 120; i++) {
      const ok = await fetch(`${APP}/login`).then(
        (r) => r.ok,
        () => false,
      );
      if (ok) return;
      await sleep(250);
    }
    throw new Error("App did not start; see bench/logs/app.log");
  }

  async waitForSync() {
    for (let i = 0; i < 80; i++) {
      const n = await fetch(`http://127.0.0.1:${INNGEST_PORT}/v0/gql`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "{ functions { id } }" }),
      }).then(
        async (r) => (await r.json()).data?.functions?.length ?? 0,
        () => 0,
      );
      if (n > 0) return;
      await sleep(250);
    }
    throw new Error("Inngest did not register the app; see bench/logs/inngest.log");
  }

  async stop() {
    killTree(this.app);
    killTree(this.inngest);
    await this.db?.end();
  }
}

export class User {
  static async signUp() {
    const u = new User();
    const signUp = () =>
      fetch(`${APP}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({
          name: "bench",
          email: `bench-${randomBytes(6).toString("hex")}@example.test`,
          password: randomBytes(12).toString("hex"),
        }),
      });
    let res = await signUp();
    // Better Auth limits sign-ups in production mode. Wait instead of switching the limit off.
    for (let i = 0; res.status === 429 && i < 20; i++) {
      await sleep(2000);
      res = await signUp();
    }
    if (!res.ok) throw new Error(`sign-up failed: ${res.status} ${await res.text()}`);
    u.cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    return u;
  }

  async mutate(name, input) {
    const res = await fetch(`${APP}/api/trpc/${name}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: this.cookie, origin: ORIGIN },
      body: JSON.stringify({ json: input ?? null }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(`${name}: ${JSON.stringify(body).slice(0, 500)}`);
    return body.result.data.json;
  }

  /** `edges` is a list of [from, to] or [from, to, sourceHandle] using the short node names. */
  async createWorkflow(nodes, edges) {
    const wf = await this.mutate("workflows.create");
    const id = (n) => `${n}_${wf.id}`;
    await this.mutate("workflows.update", {
      id: wf.id,
      nodes: nodes.map(([name, type, data], i) => ({
        id: id(name),
        type,
        position: { x: i * 50, y: 0 },
        data: data ?? {},
      })),
      edges: edges.map(([a, b, handle]) => ({
        source: id(a),
        target: id(b),
        sourceHandle: handle ?? "source-1",
        targetHandle: "target-1",
      })),
    });
    return { ...wf, nodeId: id };
  }
}

/** An HTTP node that calls the mock API. `run` may be a template. */
export const httpNode = (name, ms, run = "x") => [
  name,
  "HTTP_REQUEST",
  { variableName: name, method: "GET", endpoint: `${MOCK}/?node=${name}&ms=${ms}&run=${run}` },
];

export const stripeEvent = (id) => ({
  id,
  object: "event",
  type: "payment_intent.succeeded",
  created: Math.floor(Date.now() / 1000),
  livemode: false,
  data: { object: { id: `pi_${id}`, amount: 100, currency: "usd" } },
});

export const stripeSignature = (body, secret, t = Math.floor(Date.now() / 1000)) =>
  `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;

export async function pool(items, size, fn) {
  const queue = [...items.entries()];
  const out = new Array(items.length);
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) out[next[0]] = await fn(next[1], next[0]);
    }),
  );
  return out;
}

/** Wait until `expected` executions exist and none is unfinished, or until the deadline. */
export async function waitForRuns(db, workflowIds, expected, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { rows } = await db.query(
      `SELECT id, "workflowId", status::text, "startedAt", "completedAt", error FROM "Execution" WHERE "workflowId" = ANY($1)`,
      [workflowIds],
    );
    const open = rows.filter((r) => !["SUCCESS", "FAILED"].includes(r.status));
    if (rows.length >= expected && open.length === 0) return { rows, timedOut: false };
    if (Date.now() > deadline) return { rows, timedOut: true };
    await sleep(25);
  }
}

export const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
