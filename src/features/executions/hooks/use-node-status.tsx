"use client";

import { useInngestSubscription } from "@inngest/realtime/hooks";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import type { NodeStatus } from "@/components/react-flow/node-status-indicator";
import { fetchNodeStatusToken } from "@/inngest/actions";

const StatusContext = createContext<ReadonlyMap<string, NodeStatus>>(new Map());

/** One subscription for the whole editor. Shows the newest run of the nodes on screen. */
export function NodeStatusProvider({ nodeIds, children }: { nodeIds: ReadonlySet<string>; children: ReactNode }) {
  const { data } = useInngestSubscription({ refreshToken: fetchNodeStatusToken });

  const statuses = useMemo(() => {
    const seenRuns = new Set<string>();
    let latestRun = "";
    let latest = new Map<string, NodeStatus>();
    for (const message of data) {
      if (message.kind !== "data" || !nodeIds.has(message.data.nodeId)) continue;
      const { executionId, nodeId, status } = message.data;
      if (!seenRuns.has(executionId)) {
        seenRuns.add(executionId);
        latestRun = executionId;
        latest = new Map();
      }
      if (executionId === latestRun) latest.set(nodeId, status);
    }
    return latest;
  }, [data, nodeIds]);

  return <StatusContext.Provider value={statuses}>{children}</StatusContext.Provider>;
}

export const useNodeStatus = (nodeId: string): NodeStatus => useContext(StatusContext).get(nodeId) ?? "initial";
