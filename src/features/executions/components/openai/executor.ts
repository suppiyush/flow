import { createOpenAI } from "@ai-sdk/openai";
import { createAiExecutor } from "@/features/executions/lib/ai-executor";

export const openAiExecutor = createAiExecutor("OPENAI", (apiKey, model) => createOpenAI({ apiKey })(model));
