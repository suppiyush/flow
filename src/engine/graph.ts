/**
 * The planner. Pure functions only: no database, no Inngest, no clock.
 *
 * A node runs when every parent is settled and at least one incoming edge is live.
 * An edge is live when its parent succeeded and, for a condition node, chose that output.
 */

export type GraphNode = { id: string; type: string };
export type GraphEdge = { from: string; to: string; output: string };
export type Graph = { nodes: GraphNode[]; edges: GraphEdge[] };

/** `branch` is set only by condition nodes. Without it, every outgoing edge is live. */
export type Outcome = { status: "succeeded"; branch?: string } | { status: "failed" | "skipped" | "blocked" };
export type Outcomes = ReadonlyMap<string, Outcome>;

export type Decision = "wait" | "run" | "skip" | "block";

const groupBy = (edges: GraphEdge[], key: "from" | "to") => {
  const groups = new Map<string, GraphEdge[]>();
  for (const edge of edges) {
    const group = groups.get(edge[key]);
    if (group) group.push(edge);
    else groups.set(edge[key], [edge]);
  }
  return groups;
};

const walk = (start: string, next: (id: string) => string[]) => {
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...next(id));
  }
  return seen;
};

/** The part of the graph the fired trigger can reach. Everything else is left out of the run. */
export function reachableFrom(graph: Graph, triggerId: string): Graph {
  const outgoing = groupBy(graph.edges, "from");
  const reached = walk(triggerId, (id) => (outgoing.get(id) ?? []).map((e) => e.to));
  return {
    nodes: graph.nodes.filter((n) => reached.has(n.id)),
    edges: graph.edges.filter((e) => reached.has(e.from) && reached.has(e.to)),
  };
}

/** Every node upstream of `nodeId`. A node can only read outputs from these. */
export function ancestorsOf(graph: Graph, nodeId: string): Set<string> {
  const incoming = groupBy(graph.edges, "to");
  const found = walk(nodeId, (id) => (incoming.get(id) ?? []).map((e) => e.from));
  found.delete(nodeId);
  return found;
}

/** What to do with one node, given its incoming edges and what has settled so far. */
export function decide(incoming: GraphEdge[], outcomes: Outcomes): Decision {
  if (incoming.length === 0) return "run";

  const parents = incoming.map((edge) => ({ edge, outcome: outcomes.get(edge.from) }));
  if (parents.some(({ outcome }) => !outcome)) return "wait";
  if (parents.some(({ outcome }) => outcome?.status === "failed" || outcome?.status === "blocked")) return "block";

  const live = parents.some(
    ({ edge, outcome }) =>
      outcome?.status === "succeeded" && (outcome.branch === undefined || outcome.branch === edge.output),
  );
  return live ? "run" : "skip";
}

/**
 * Walks the graph, starting each node as soon as its own parents settle.
 * `runNode` does the work and must not throw. Independent branches continue after a failure.
 * `settled` holds outcomes known in advance, which is how a resumed run reuses finished nodes.
 */
export async function runGraph(
  graph: Graph,
  runNode: (node: GraphNode) => Promise<Outcome>,
  settled: Outcomes = new Map(),
): Promise<Map<string, Outcome>> {
  const incoming = groupBy(graph.edges, "to");
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const outcomes = new Map<string, Outcome>();
  const visits = new Map<string, Promise<void>>();

  const visit = (id: string): Promise<void> => {
    let visiting = visits.get(id);
    if (!visiting) {
      visiting = settle(id);
      visits.set(id, visiting);
    }
    return visiting;
  };

  const settle = async (id: string) => {
    const known = settled.get(id);
    if (known) {
      outcomes.set(id, known);
      return;
    }
    const edges = incoming.get(id) ?? [];
    await Promise.all(edges.map((e) => visit(e.from)));
    const decision = decide(edges, outcomes);
    if (decision === "run") outcomes.set(id, await runNode(nodes.get(id) as GraphNode));
    else outcomes.set(id, { status: decision === "skip" ? "skipped" : "blocked" });
  };

  // Parents first, so a long chain never recurses deeply.
  for (const id of topologicalOrder(graph)) visit(id);
  await Promise.all(visits.values());
  return outcomes;
}

/** Kahn's algorithm. Throws when the graph has a cycle. */
export function topologicalOrder(graph: Graph): string[] {
  const { order, stuck } = sortNodes(graph);
  if (stuck.length > 0) throw new Error("Workflow contains a cycle");
  return order;
}

function sortNodes(graph: Graph) {
  const outgoing = groupBy(graph.edges, "from");
  const waitingFor = new Map(graph.nodes.map((n) => [n.id, 0]));
  for (const e of graph.edges) waitingFor.set(e.to, (waitingFor.get(e.to) ?? 0) + 1);

  const order = graph.nodes.filter((n) => waitingFor.get(n.id) === 0).map((n) => n.id);
  for (let i = 0; i < order.length; i++) {
    for (const e of outgoing.get(order[i]) ?? []) {
      const left = (waitingFor.get(e.to) as number) - 1;
      waitingFor.set(e.to, left);
      if (left === 0) order.push(e.to);
    }
  }
  const sorted = new Set(order);
  return { order, stuck: graph.nodes.filter((n) => !sorted.has(n.id)).map((n) => n.id) };
}

/** True when adding `from -> to` would create a loop. Used by the editor while connecting nodes. */
export function wouldCreateCycle(graph: Graph, from: string, to: string): boolean {
  if (from === to) return true;
  return ancestorsOf(graph, from).has(to);
}

export function hasCycle(graph: Graph): boolean {
  return sortNodes(graph).stuck.length > 0;
}
