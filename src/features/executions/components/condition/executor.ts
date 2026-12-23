import { evaluateCondition } from "@/engine/condition";
import { NodeError } from "@/engine/errors";
import { conditionConfig } from "@/engine/node-config";
import { renderTemplate } from "@/engine/template";
import { parseConfig } from "@/features/executions/lib/parse-config";
import type { NodeExecutor } from "@/features/executions/types";

export const conditionExecutor: NodeExecutor = async ({ data, context }) => {
  const config = parseConfig(conditionConfig, data);
  const left = renderTemplate(config.left, context);
  const right = renderTemplate(config.right ?? "", context);
  try {
    return { branch: String(evaluateCondition(left, config.operator, right)) };
  } catch (error) {
    throw new NodeError((error as Error).message);
  }
};
