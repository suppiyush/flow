import { errorForStatus, NodeError } from "@/engine/errors";
import { discordConfig } from "@/engine/node-config";
import { outboundRequest } from "@/engine/outbound";
import { renderTemplate } from "@/engine/template";
import { parseConfig } from "@/features/executions/lib/parse-config";
import type { NodeExecutor } from "@/features/executions/types";

const MAX_LENGTH = 2000;

export const discordExecutor: NodeExecutor = async ({ data, context }) => {
  const config = parseConfig(discordConfig, data);
  const content = renderTemplate(config.content, context).slice(0, MAX_LENGTH);
  if (!content.trim()) throw new NodeError("The message is empty after filling in the template");
  const username = config.username ? renderTemplate(config.username, context) : undefined;

  const response = await outboundRequest({
    url: config.webhookUrl,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content, username }),
    maxRedirects: 0,
  });
  if (response.status < 200 || response.status > 299)
    throw errorForStatus("Discord", response.status, response.headers["retry-after"]);

  return { output: { messageContent: content } };
};
