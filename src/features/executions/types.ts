export type WorkflowContext = Record<string, unknown>;

export interface NodeExecutorParams {
  /** The node's settings from the run's snapshot. Executors check them again before acting. */
  data: unknown;
  /** Trigger data plus the outputs of this node's ancestors, keyed by variable name. */
  context: WorkflowContext;
  userId: string;
  /** Stays the same across retries and resumed runs of this node. */
  idempotencyKey: string;
}

export interface NodeResult {
  /** Saved for later nodes under the node's variable name. */
  output?: unknown;
  /** The output a condition node chose. */
  branch?: string;
}

export type NodeExecutor = (params: NodeExecutorParams) => Promise<NodeResult>;
