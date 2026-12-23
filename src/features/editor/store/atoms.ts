import type { ReactFlowInstance } from "@xyflow/react";
import { atom } from "jotai";

export type SavedGraph = {
  nodes: { id: string; type?: string; position: { x: number; y: number }; data: Record<string, unknown> }[];
  edges: { source: string; target: string; sourceHandle?: string | null; targetHandle?: string | null }[];
};

/** Only what gets saved, so selecting or measuring a node doesn't count as a change. */
export const serializeGraph = ({ nodes, edges }: SavedGraph) =>
  JSON.stringify([
    nodes.map(({ id, type, position, data }) => [id, type, position.x, position.y, data]).sort(byText),
    edges.map((e) => [e.source, e.target, e.sourceHandle ?? "", e.targetHandle ?? ""]).sort(byText),
  ]);
const byText = (a: unknown, b: unknown) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);

/** The graph as it was last loaded or saved. */
export const savedGraphAtom = atom<string>("");
export const hasUnsavedChangesAtom = atom(false);

export const editorAtom = atom<ReactFlowInstance | null>(null);
