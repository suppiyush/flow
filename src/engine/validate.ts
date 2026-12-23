import { type GraphEdge, hasCycle } from "./graph";
import { isTrigger, NODE_OUTPUTS, nodeConfigIssues, PLACEHOLDER_TYPE, RESERVED_NAMES } from "./node-config";

/** Inngest allows 1,000 steps per run. We use one per node and a few of our own. */
export const MAX_NODES = 200;

export type ConfiguredNode = { id: string; type: string; data: Record<string, unknown> };
export type ConfiguredGraph = { nodes: ConfiguredNode[]; edges: GraphEdge[] };
export type Issue = { nodeId?: string; message: string };

/** Everything that must hold before a graph may be saved. Runs on the server and in the editor. */
export function validateGraph(graph: ConfiguredGraph): Issue[] {
  const issues: Issue[] = [];
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));

  if (graph.nodes.length > MAX_NODES) issues.push({ message: `A workflow can have at most ${MAX_NODES} nodes` });
  if (nodes.size !== graph.nodes.length) issues.push({ message: "Two nodes have the same ID" });

  const seenEdges = new Set<string>();
  for (const { from, to, output } of graph.edges) {
    const source = nodes.get(from);
    const target = nodes.get(to);
    if (!source || !target) {
      issues.push({ message: "A connection points to a node that is not in this workflow" });
      continue;
    }
    if (isTrigger(target.type)) issues.push({ nodeId: to, message: "A trigger cannot have an incoming connection" });
    if (source.type === PLACEHOLDER_TYPE || target.type === PLACEHOLDER_TYPE)
      issues.push({ message: "Replace the placeholder node before connecting it" });
    if (!NODE_OUTPUTS(source.type).includes(output))
      issues.push({ nodeId: from, message: `This node has no output called "${output}"` });

    const key = JSON.stringify([from, to, output]);
    if (seenEdges.has(key)) issues.push({ nodeId: from, message: "Two connections are identical" });
    seenEdges.add(key);
  }

  if (hasCycle({ nodes: graph.nodes, edges: graph.edges.filter((e) => nodes.has(e.from) && nodes.has(e.to)) }))
    issues.push({ message: "The connections form a loop" });

  const names = new Set<string>();
  for (const node of graph.nodes) {
    for (const message of nodeConfigIssues(node.type, node.data)) issues.push({ nodeId: node.id, message });

    const name = node.data.variableName;
    if (typeof name !== "string" || name === "") continue;
    if (RESERVED_NAMES.has(name)) issues.push({ nodeId: node.id, message: `"${name}" is a reserved variable name` });
    if (names.has(name)) issues.push({ nodeId: node.id, message: `Two nodes use the variable name "${name}"` });
    names.add(name);
  }

  return issues;
}
