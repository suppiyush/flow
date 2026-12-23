import { useAtomValue, useSetAtom } from "jotai";
import { useCallback } from "react";
import { toast } from "sonner";
import { DEFAULT_OUTPUT } from "@/engine/node-config";
import { validateGraph } from "@/engine/validate";
import { useUpdateWorkflow } from "@/features/workflows/hooks/use-workflows";
import { editorAtom, savedGraphAtom, serializeGraph } from "../store/atoms";

/** Checks and saves the graph on screen. Resolves to false when it could not be saved. */
export function useSaveWorkflow(workflowId: string) {
  const editor = useAtomValue(editorAtom);
  const setSavedGraph = useSetAtom(savedGraphAtom);
  const { mutateAsync, isPending } = useUpdateWorkflow();

  const save = useCallback(async () => {
    if (!editor) return false;
    const nodes = editor
      .getNodes()
      .map(({ id, type, position, data }) => ({ id, type: type as never, position, data }));
    const edges = editor
      .getEdges()
      .map(({ source, target, sourceHandle, targetHandle }) => ({ source, target, sourceHandle, targetHandle }));

    const issues = validateGraph({
      nodes: nodes.map(({ id, type, data }) => ({ id, type, data })),
      edges: edges.map((e) => ({ from: e.source, to: e.target, output: e.sourceHandle || DEFAULT_OUTPUT })),
    });
    if (issues.length > 0) {
      const broken = new Set(issues.map((issue) => issue.nodeId));
      editor.setNodes((all) => all.map((node) => ({ ...node, selected: broken.has(node.id) })));
      toast.error("Not saved", { description: [...new Set(issues.map((issue) => issue.message))].join(". ") });
      return false;
    }

    try {
      await mutateAsync({ id: workflowId, nodes, edges });
      setSavedGraph(serializeGraph({ nodes, edges }));
      return true;
    } catch {
      return false; // the mutation already shows the error
    }
  }, [editor, mutateAsync, setSavedGraph, workflowId]);

  return { save, isPending };
}
