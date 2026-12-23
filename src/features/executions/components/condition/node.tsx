"use client";

import { type Node, type NodeProps, Position, useReactFlow } from "@xyflow/react";
import { GitBranchIcon } from "lucide-react";
import { memo, useState } from "react";
import { BaseHandle } from "@/components/react-flow/base-handle";
import { BaseNode, BaseNodeContent } from "@/components/react-flow/base-node";
import { NodeStatusIndicator } from "@/components/react-flow/node-status-indicator";
import { WorkflowNode } from "@/components/workflow-node";
import { CONDITION_OPERATORS } from "@/engine/node-config";
import { useNodeStatus } from "../../hooks/use-node-status";
import { ConditionDialog, type ConditionFormValues } from "./dialog";

export const ConditionNode = memo(({ id, data }: NodeProps<Node<Partial<ConditionFormValues>>>) => {
  const [open, setOpen] = useState(false);
  const { updateNodeData, deleteElements } = useReactFlow();
  const status = useNodeStatus(id);
  const description =
    data.left && data.operator
      ? `${data.left} ${CONDITION_OPERATORS[data.operator]} ${data.right ?? ""}`.slice(0, 60)
      : "Not configured";

  return (
    <>
      <ConditionDialog
        open={open}
        onOpenChange={setOpen}
        defaultValues={data}
        onSubmit={(values) => updateNodeData(id, values)}
      />
      <WorkflowNode
        name="Condition"
        description={description}
        onDelete={() => deleteElements({ nodes: [{ id }] })}
        onSettings={() => setOpen(true)}
      >
        <NodeStatusIndicator status={status} variant="border">
          <BaseNode status={status} onDoubleClick={() => setOpen(true)}>
            <BaseNodeContent>
              <GitBranchIcon className="size-4 text-muted-foreground" />
              <BaseHandle id="target-1" type="target" position={Position.Left} />
              <BaseHandle id="true" type="source" position={Position.Right} style={{ top: "25%" }}>
                <span className="absolute left-3 -top-2 text-[10px] text-muted-foreground">true</span>
              </BaseHandle>
              <BaseHandle id="false" type="source" position={Position.Right} style={{ top: "75%" }}>
                <span className="absolute left-3 -top-1 text-[10px] text-muted-foreground">false</span>
              </BaseHandle>
            </BaseNodeContent>
          </BaseNode>
        </NodeStatusIndicator>
      </WorkflowNode>
    </>
  );
});

ConditionNode.displayName = "ConditionNode";
