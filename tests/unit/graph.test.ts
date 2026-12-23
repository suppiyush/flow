import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ancestorsOf,
  decide,
  type Graph,
  hasCycle,
  type Outcome,
  reachableFrom,
  runGraph,
  topologicalOrder,
  wouldCreateCycle,
} from "@/engine/graph";

/** "a>b" is a normal edge, "a>b:true" uses a condition output. */
const graph = (ids: string, ...edges: string[]): Graph => ({
  nodes: ids.split(" ").map((id) => ({ id, type: "HTTP_REQUEST" })),
  edges: edges.map((e) => {
    const [from, to, output = "source-1"] = e.split(/[>:]/);
    return { from, to, output };
  }),
});

const ok: Outcome = { status: "succeeded" };

async function run(g: Graph, special: Record<string, Outcome> = {}, settled?: Map<string, Outcome>) {
  const ran: string[] = [];
  const outcomes = await runGraph(
    g,
    async ({ id }) => {
      ran.push(id);
      return special[id] ?? ok;
    },
    settled,
  );
  return { ran, status: Object.fromEntries([...outcomes].map(([id, o]) => [id, o.status])) };
}

describe("choosing nodes", () => {
  it("ignores nodes the trigger cannot reach, including loose ones and other triggers", () => {
    const g = reachableFrom(graph("t a loose t2 b", "t>a", "t2>b", "t2>a"), "t");
    expect(g.nodes.map((n) => n.id)).toEqual(["t", "a"]);
    expect(g.edges).toHaveLength(1);
  });

  it("finds ancestors but not siblings", () => {
    expect(ancestorsOf(graph("t a b c", "t>a", "t>b", "a>c"), "c")).toEqual(new Set(["t", "a"]));
  });
});

describe("cycles", () => {
  it("detects loops and leaves loose nodes alone", () => {
    expect(hasCycle(graph("a b c", "a>b", "b>c", "c>a"))).toBe(true);
    expect(hasCycle(graph("a b loose", "a>b"))).toBe(false);
    expect(() => topologicalOrder(graph("a", "a>a"))).toThrow("cycle");
  });

  it("predicts loops before an edge is added", () => {
    const g = graph("a b c", "a>b", "b>c");
    expect(wouldCreateCycle(g, "c", "a")).toBe(true);
    expect(wouldCreateCycle(g, "a", "c")).toBe(false);
    expect(wouldCreateCycle(g, "a", "a")).toBe(true);
  });
});

describe("branches and joins", () => {
  const diamond = graph("if yes no join", "if>yes:true", "if>no:false", "yes>join", "no>join");

  it("skips the other branch and still runs the join", async () => {
    const r = await run(diamond, { if: { status: "succeeded", branch: "true" } });
    expect(r.ran).toEqual(["if", "yes", "join"]);
    expect(r.status).toEqual({ if: "succeeded", yes: "succeeded", no: "skipped", join: "succeeded" });
  });

  it("passes a skip down a whole branch", async () => {
    const g = graph("if a b c", "if>a:true", "a>b", "b>c");
    const r = await run(g, { if: { status: "succeeded", branch: "false" } });
    expect(r.ran).toEqual(["if"]);
    expect(r.status.c).toBe("skipped");
  });

  it("runs a node connected to both outputs", async () => {
    const r = await run(graph("if x", "if>x:true", "if>x:false"), { if: { status: "succeeded", branch: "false" } });
    expect(r.ran).toEqual(["if", "x"]);
  });

  it("waits until every parent is settled", () => {
    const { edges } = graph("a b c", "a>c", "b>c");
    expect(decide(edges, new Map([["a", ok]]))).toBe("wait");
    expect(
      decide(
        edges,
        new Map<string, Outcome>([
          ["a", ok],
          ["b", { status: "skipped" }],
        ]),
      ),
    ).toBe("run");
  });
});

describe("failures", () => {
  const g = graph("t a b join other", "t>a", "t>b", "a>join", "b>join", "t>other");

  it("blocks nodes below a failure but finishes independent branches", async () => {
    const r = await run(g, { a: { status: "failed" } });
    expect(r.status).toEqual({ t: "succeeded", a: "failed", b: "succeeded", join: "blocked", other: "succeeded" });
  });

  it("resumes with only the failed and blocked nodes", async () => {
    const done = new Map([
      ["t", ok],
      ["b", ok],
      ["other", ok],
    ]);
    const r = await run(g, {}, done);
    expect(r.ran).toEqual(["a", "join"]);
  });
});

it("starts a node when its own parents finish, not level by level", async () => {
  const log: string[] = [];
  const delays: Record<string, number> = { fast: 0, slow: 60, next: 0 };
  await runGraph(graph("t fast slow next", "t>fast", "t>slow", "fast>next"), async ({ id }) => {
    log.push(`start ${id}`);
    await new Promise((r) => setTimeout(r, delays[id] ?? 0));
    log.push(`end ${id}`);
    return ok;
  });
  expect(log.indexOf("start next")).toBeLessThan(log.indexOf("end slow"));
});

/** Random acyclic graphs: edges only go from a lower to a higher number. Some nodes are conditions. */
const randomGraph = fc.integer({ min: 1, max: 14 }).chain((n) =>
  fc
    .record({
      kinds: fc.array(fc.constantFrom("step", "step", "condition"), { minLength: n, maxLength: n }),
      results: fc.array(fc.constantFrom("ok", "ok", "ok", "fail"), { minLength: n, maxLength: n }),
      picks: fc.array(fc.boolean(), { minLength: n, maxLength: n }),
      delays: fc.array(fc.integer({ min: 0, max: 3 }), { minLength: n, maxLength: n }),
      pairs: fc.uniqueArray(fc.tuple(fc.nat(n - 1), fc.nat(n - 1), fc.boolean()), { maxLength: 30, selector: String }),
    })
    .map(({ kinds, results, picks, delays, pairs }) => {
      const nodes = kinds.map((type, i) => ({ id: `n${i}`, type }));
      const edges = pairs
        .filter(([a, b]) => a < b)
        .map(([a, b, side]) => ({
          from: `n${a}`,
          to: `n${b}`,
          output: kinds[a] === "condition" ? String(side) : "source-1",
        }));
      const outcome = (i: number): Outcome =>
        results[i] === "fail"
          ? { status: "failed" }
          : kinds[i] === "condition"
            ? { status: "succeeded", branch: String(picks[i]) }
            : ok;
      return { graph: { nodes, edges }, outcome, delays };
    }),
);

describe("random graphs", () => {
  it("settles every node once, in order, with outcomes that match the rules", async () => {
    await fc.assert(
      fc.asyncProperty(randomGraph, async ({ graph: g, outcome, delays }) => {
        const index = (id: string) => Number(id.slice(1));
        const finished = new Set<string>();
        const ran: string[] = [];
        const outcomes = await runGraph(g, async ({ id }) => {
          ran.push(id);
          for (const e of g.edges.filter((x) => x.to === id && ran.includes(x.from)))
            expect(finished).toContain(e.from);
          for (let i = 0; i < delays[index(id)]; i++) await Promise.resolve();
          finished.add(id);
          return outcome(index(id));
        });

        expect(outcomes.size).toBe(g.nodes.length);
        expect(new Set(ran).size).toBe(ran.length);

        // Written separately from decide(), so a mistake there cannot hide here.
        for (const { id } of g.nodes) {
          const incoming = g.edges.filter((e) => e.to === id);
          const parent = (e: { from: string }) => outcomes.get(e.from) as Outcome;
          const broken = incoming.some((e) => ["failed", "blocked"].includes(parent(e).status));
          const live = incoming.filter((e) => {
            const p = parent(e);
            return p.status === "succeeded" && (!p.branch || p.branch === e.output);
          });
          const status = outcomes.get(id)?.status;
          if (broken) expect(status).toBe("blocked");
          else if (incoming.length > 0 && live.length === 0) expect(status).toBe("skipped");
          else expect(ran).toContain(id);
        }
      }),
      { numRuns: 500 },
    );
  });

  it("a resumed run ends the same as one that never failed, without repeating finished nodes", async () => {
    await fc.assert(
      fc.asyncProperty(randomGraph, async ({ graph: g, outcome }) => {
        const index = (id: string) => Number(id.slice(1));
        const healed = (id: string): Outcome => {
          const o = outcome(index(id));
          return o.status === "failed" ? ok : o;
        };
        const first = await runGraph(g, async ({ id }) => outcome(index(id)));
        const done = new Map([...first].filter(([, o]) => o.status === "succeeded"));
        const again: string[] = [];
        const second = await runGraph(
          g,
          async ({ id }) => {
            again.push(id);
            return healed(id);
          },
          done,
        );
        const clean = await runGraph(g, async ({ id }) => healed(id));

        expect(again.filter((id) => done.has(id))).toEqual([]);
        expect(Object.fromEntries(second)).toEqual(Object.fromEntries(clean));
      }),
      { numRuns: 500 },
    );
  });

  it("adding an edge that wouldCreateCycle rejects always makes a cycle, and never otherwise", () => {
    fc.assert(
      fc.property(randomGraph, fc.nat(13), fc.nat(13), ({ graph: g }, a, b) => {
        const [from, to] = [`n${a % g.nodes.length}`, `n${b % g.nodes.length}`];
        const next = { nodes: g.nodes, edges: [...g.edges, { from, to, output: "source-1" }] };
        expect(hasCycle(next)).toBe(wouldCreateCycle(g, from, to));
      }),
    );
  });
});
