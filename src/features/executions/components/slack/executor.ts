import { errorForStatus, NodeError } from "@/engine/errors";
import { slackConfig } from "@/engine/node-config";
import { outboundRequest } from "@/engine/outbound";
import { renderTemplate } from "@/engine/template";
import { parseConfig } from "@/features/executions/lib/parse-config";
import type { NodeExecutor } from "@/features/executions/types";

export const slackExecutor: NodeExecutor = async ({ data, context }) => {
  const config = parseConfig(slackConfig, data);
  const text = renderTemplate(config.content, context);
  if (!text.trim()) throw new NodeError("The message is empty after filling in the template");

  // Incoming webhooks read `text`. Workflow Builder webhooks read the variable the user named `content`.
  const isIncomingWebhook = new URL(config.webhookUrl).pathname.startsWith("/services/");
  const response = await outboundRequest({
    url: config.webhookUrl,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(isIncomingWebhook ? { text } : { content: text }),
    maxRedirects: 0,
  });
  if (response.status !== 200) throw errorForStatus("Slack", response.status, response.headers["retry-after"]);

  return { output: { messageContent: text } };
};
