import { createId } from "@paralleldrive/cuid2";
import { NodeType } from "@prisma/client";
import { DEFAULT_OUTPUT } from "@/engine/node-config";

/**
 * Loads an order and a customer in parallel, branches on the order total, then joins again.
 * Needs only the demo API, no keys.
 */
export function exampleWorkflow(api: string) {
  const suffix = createId();
  const id = (name: string) => `${name}-${suffix}`;
  const http = (name: string, x: number, y: number, data: object) => ({
    id: id(name),
    type: NodeType.HTTP_REQUEST,
    position: { x, y },
    data: { variableName: name, method: "GET", ...data },
  });
  const edge = (from: string, to: string, fromOutput = DEFAULT_OUTPUT) => ({
    fromNodeId: id(from),
    toNodeId: id(to),
    fromOutput,
  });

  return {
    nodes: [
      { id: id("start"), type: NodeType.MANUAL_TRIGGER, position: { x: 0, y: 120 }, data: {} },
      http("order", 220, 20, { endpoint: `${api}/orders/42` }),
      http("customer", 220, 220, { endpoint: `${api}/customers/7` }),
      {
        id: id("isLarge"),
        type: NodeType.CONDITION,
        position: { x: 460, y: 120 },
        data: { left: "{{order.httpResponse.data.total}}", operator: "greater_than", right: "100" },
      },
      http("review", 680, 20, {
        method: "POST",
        endpoint: `${api}/reviews`,
        body: '{"customer": "{{customer.httpResponse.data.name}}", "total": {{order.httpResponse.data.total}} }',
      }),
      http("approve", 680, 220, { method: "POST", endpoint: `${api}/approvals`, body: '{"order": 42}' }),
      http("receipt", 920, 120, {
        method: "POST",
        endpoint: `${api}/receipts`,
        body: '{"review": "{{review.httpResponse.data.id}}", "approval": "{{approve.httpResponse.data.id}}"}',
      }),
    ],
    edges: [
      edge("start", "order"),
      edge("start", "customer"),
      edge("order", "isLarge"),
      edge("customer", "isLarge"),
      edge("isLarge", "review", "true"),
      edge("isLarge", "approve", "false"),
      edge("review", "receipt"),
      edge("approve", "receipt"),
    ],
  };
}
