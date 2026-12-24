import { NonRetriableError, RetryAfterError } from "inngest";
import { NodeError } from "@/engine/errors";
import { EXECUTE_EVENT, resendPending } from "@/engine/executions";
import { type Outcome, runGraph } from "@/engine/graph";
import { abandonExecution, claimExecution, finishExecution, type NodeUpdate, runNode } from "@/engine/run";
import { userChannel } from "./channels";
import { inngest } from "./client";

/** Turns our error type into the one Inngest uses to decide about retries. */
const toInngestError = (error: unknown) => {
  if (!(error instanceof NodeError)) return error;
  if (!error.retryable) return new NonRetriableError(error.message, { cause: error });
  if (error.retryAfterMs !== undefined) return new RetryAfterError(error.message, error.retryAfterMs, { cause: error });
  return error;
};

/**
 * Inngest stores each step's result, retries it and limits concurrency.
 * The planner (`runGraph`) decides which step comes next.
 */
export const executeWorkflow = inngest.createFunction(
  {
    id: "execute-workflow",
    retries: 3,
    // Counts running steps, not runs, so one user's wide workflow can't take every slot.
    concurrency: { key: "event.data.userId", limit: Number(process.env.MAX_STEPS_PER_USER || 10) },
    onFailure: async ({ event, error }) => {
      const { executionId } = event.data.event.data;
      if (typeof executionId === "string") await abandonExecution(executionId, error);
    },
  },
  { event: EXECUTE_EVENT },
  async ({ event, step, runId, publish }) => {
    const { executionId, userId } = event.data as { executionId?: string; userId?: string };
    if (!executionId || !userId) throw new NonRetriableError("The event has no execution or user ID");
    const notify = (update: NodeUpdate) => publish(userChannel(userId).node(update));

    const run = await step.run("start-run", () => claimExecution(executionId, runId));
    if (!run) return { executionId, result: "already handled" };

    const outcomes = await runGraph(
      run.graph,
      (node) =>
        step
          .run(`node:${node.id}`, () =>
            runNode(executionId, node.id, notify).catch((error) => {
              throw toInngestError(error);
            }),
          )
          // Reached only after the last retry. Other branches carry on.
          .catch((): Outcome => ({ status: "failed" })),
      new Map(run.finished as [string, Outcome][]),
    );

    await step.run("finish-run", () => finishExecution(executionId, [...outcomes], notify));
    return { executionId };
  },
);

export const resendPendingExecutions = inngest.createFunction(
  { id: "resend-pending-executions", retries: 0, concurrency: 1 },
  { cron: process.env.RESEND_CRON || "* * * * *" },
  ({ step }) => step.run("resend", () => resendPending()),
);
