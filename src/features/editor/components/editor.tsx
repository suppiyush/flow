"use client";

import {
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  Background,
  type Connection,
  Controls,
  type Edge,
  type EdgeChange,
  MiniMap,
  type Node,
  type NodeChange,
  Panel,
  ReactFlow,
} from "@xyflow/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ErrorView, LoadingView } from "@/components/entity-components";
import { useSuspenseWorkflow } from "@/features/workflows/hooks/use-workflows";
import "@xyflow/react/dist/style.css";
import { NodeType } from "@prisma/client";
import { useAtom, useSetAtom } from "jotai";
import { nodeComponents } from "@/config/node-components";
import { wouldCreateCycle } from "@/engine/graph";
import { isTrigger, PLACEHOLDER_TYPE } from "@/engine/node-config";
import { NodeStatusProvider } from "@/features/executions/hooks/use-node-status";
import { editorAtom, hasUnsavedChangesAtom, savedGraphAtom, serializeGraph } from "../store/atoms";
import { AddNodeButton } from "./add-node-button";
import { ExecuteWorkflowButton } from "./execute-workflow-button";

export const EditorLoading = () => {
  return <LoadingView message="Loading editor..." />;
};

export const EditorError = () => {
  return <ErrorView message="Error loading editor" />;
};

export const Editor = ({ workflowId }: { workflowId: string }) => {
  const { data: workflow } = useSuspenseWorkflow(workflowId);

  const setEditor = useSetAtom(editorAtom);

  const [nodes, setNodes] = useState<Node[]>(workflow.nodes);
  const [edges, setEdges] = useState<Edge[]>(workflow.edges);

  const [savedGraph, setSavedGraph] = useAtom(savedGraphAtom);
  const setHasUnsavedChanges = useSetAtom(hasUnsavedChangesAtom);
  const currentGraph = useMemo(() => serializeGraph({ nodes, edges }), [nodes, edges]);

  // Loading a workflow counts as saved. Runs once per workflow.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refetching after a save must not reset the editor
  useEffect(() => {
    setSavedGraph(serializeGraph({ nodes: workflow.nodes, edges: workflow.edges }));
    return () => setHasUnsavedChanges(false);
  }, [workflowId]);

  const isDirty = savedGraph !== "" && currentGraph !== savedGraph;
  useEffect(() => {
    setHasUnsavedChanges(isDirty);
    if (!isDirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isDirty, setHasUnsavedChanges]);

  const nodeKey = nodes.map((n) => n.id).join();
  const nodeIds = useMemo(() => new Set(nodeKey.split(",")), [nodeKey]);

  /** Refuses connections the server would reject, while the user is still dragging. */
  const isValidConnection = useCallback(
    ({ source, target }: Connection | Edge) => {
      const type = (id: string) => nodes.find((n) => n.id === id)?.type ?? PLACEHOLDER_TYPE;
      if (isTrigger(type(target)) || [type(source), type(target)].includes(PLACEHOLDER_TYPE)) return false;
      const graph = {
        nodes: nodes.map((n) => ({ id: n.id, type: n.type ?? "" })),
        edges: edges.map((e) => ({ from: e.source, to: e.target, output: "" })),
      };
      return !wouldCreateCycle(graph, source, target);
    },
    [nodes, edges],
  );

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => setNodes((nodesSnapshot) => applyNodeChanges(changes, nodesSnapshot)),
    [],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => setEdges((edgesSnapshot) => applyEdgeChanges(changes, edgesSnapshot)),
    [],
  );

  const onConnect = useCallback(
    (params: Connection) => setEdges((edgesSnapshot) => addEdge(params, edgesSnapshot)),
    [],
  );

  const hasManualTrigger = useMemo(() => {
    return nodes.some((node) => node.type === NodeType.MANUAL_TRIGGER);
  }, [nodes]);

  return (
    <NodeStatusProvider nodeIds={nodeIds}>
      <div className="size-full">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          isValidConnection={isValidConnection}
          nodeTypes={nodeComponents}
          onInit={setEditor}
          fitView
          fitViewOptions={{ padding: 0.25 }}
          snapGrid={[10, 10]}
          snapToGrid
          panOnScroll
          panOnDrag={false}
          selectionOnDrag
          proOptions={{
            hideAttribution: true,
          }}
        >
          <Background />
          <Controls />
          <MiniMap />
          <Panel position="top-right">
            <AddNodeButton />
          </Panel>
          {hasManualTrigger && (
            <Panel position="bottom-center">
              <ExecuteWorkflowButton workflowId={workflowId} />
            </Panel>
          )}
        </ReactFlow>
      </div>
    </NodeStatusProvider>
  );
};
