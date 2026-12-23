import { createAnthropic } from "@ai-sdk/anthropic";
import { createAiExecutor } from "@/features/executions/lib/ai-executor";

export const anthropicExecutor = createAiExecutor("ANTHROPIC", (apiKey, model) => createAnthropic({ apiKey })(model));
