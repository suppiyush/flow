import type { CredentialType } from "@prisma/client";
import { APICallError, generateText, type LanguageModel } from "ai";
import { errorForStatus, NodeError } from "@/engine/errors";
import { aiConfig, DEFAULT_MODELS } from "@/engine/node-config";
import { renderTemplate } from "@/engine/template";
import type { NodeExecutor } from "@/features/executions/types";
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/encryption";
import { parseConfig } from "./parse-config";

const TIMEOUT_MS = 120_000;

/** OpenAI, Anthropic and Gemini differ only in how the model is created. */
export const createAiExecutor =
  (type: CredentialType, createModel: (apiKey: string, model: string) => LanguageModel): NodeExecutor =>
  async ({ data, context, userId }) => {
    const config = parseConfig(aiConfig, data);
    const system = config.systemPrompt ? renderTemplate(config.systemPrompt, context) : "You are a helpful assistant.";
    const prompt = renderTemplate(config.userPrompt, context);

    const credential = await prisma.credential.findFirst({ where: { id: config.credentialId, userId, type } });
    if (!credential) throw new NodeError(`Add an ${type} API key under Credentials and select it in this node`);

    try {
      const { text } = await generateText({
        model: createModel(decrypt(credential.value), config.model || DEFAULT_MODELS[type]),
        system,
        prompt,
        maxRetries: 0, // the engine decides what to retry
        abortSignal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return { output: { text } };
    } catch (error) {
      if (APICallError.isInstance(error) && error.statusCode)
        throw errorForStatus(type, error.statusCode, error.responseHeaders?.["retry-after"]);
      if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name))
        throw new NodeError(`${type} did not answer in time`, { retryable: true });
      throw new NodeError(`${type} request failed`, { retryable: APICallError.isInstance(error), cause: error });
    }
  };
