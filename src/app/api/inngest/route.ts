import { serve } from "inngest/next";
import { inngest } from "@/inngest/client";
import { executeWorkflow, resendPendingExecutions } from "@/inngest/functions";

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [executeWorkflow, resendPendingExecutions],
});
