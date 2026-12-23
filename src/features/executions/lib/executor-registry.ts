import type { NodeType } from "@prisma/client";
import { anthropicExecutor } from "../components/anthropic/executor";
import { conditionExecutor } from "../components/condition/executor";
import { discordExecutor } from "../components/discord/executor";
import { geminiExecutor } from "../components/gemini/executor";
import { httpRequestExecutor } from "../components/http-request/executor";
import { openAiExecutor } from "../components/openai/executor";
import { slackExecutor } from "../components/slack/executor";
import type { NodeExecutor } from "../types";

/** A trigger has already happened by the time the run starts, so its node has nothing left to do. */
const triggerExecutor: NodeExecutor = async () => ({});

const executorRegistry: Record<NodeType, NodeExecutor> = {
  INITIAL: triggerExecutor,
  MANUAL_TRIGGER: triggerExecutor,
  GOOGLE_FORM_TRIGGER: triggerExecutor,
  STRIPE_TRIGGER: triggerExecutor,
  HTTP_REQUEST: httpRequestExecutor,
  CONDITION: conditionExecutor,
  GEMINI: geminiExecutor,
  OPENAI: openAiExecutor,
  ANTHROPIC: anthropicExecutor,
  DISCORD: discordExecutor,
  SLACK: slackExecutor,
};

export const getExecutor = (type: NodeType): NodeExecutor => executorRegistry[type];
