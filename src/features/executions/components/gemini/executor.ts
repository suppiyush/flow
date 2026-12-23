import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createAiExecutor } from "@/features/executions/lib/ai-executor";

export const geminiExecutor = createAiExecutor("GEMINI", (apiKey, model) =>
  createGoogleGenerativeAI({ apiKey })(model),
);
