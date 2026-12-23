import { errorForStatus, NodeError } from "@/engine/errors";
import { httpRequestConfig } from "@/engine/node-config";
import { outboundRequest } from "@/engine/outbound";
import { renderTemplate } from "@/engine/template";
import { parseConfig } from "@/features/executions/lib/parse-config";
import type { NodeExecutor } from "@/features/executions/types";

export const httpRequestExecutor: NodeExecutor = async ({ data, context, idempotencyKey }) => {
  const config = parseConfig(httpRequestConfig, data);
  const url = renderTemplate(config.endpoint, context);
  const headers: Record<string, string> = { "idempotency-key": idempotencyKey };
  let body: string | undefined;

  if (["POST", "PUT", "PATCH"].includes(config.method)) {
    body = renderTemplate(config.body || "{}", context, "json");
    try {
      JSON.parse(body);
    } catch {
      throw new NodeError("The request body is not valid JSON after filling in the template");
    }
    headers["content-type"] = "application/json";
  }

  const response = await outboundRequest({ url, method: config.method, headers, body });
  if (response.status < 200 || response.status > 299)
    throw errorForStatus(new URL(url.trim()).host, response.status, response.headers["retry-after"]);

  return {
    output: {
      httpResponse: { status: response.status, statusText: response.statusText, data: parseBody(response) },
    },
  };
};

function parseBody({ headers, body }: { headers: { "content-type"?: string }; body: string }): unknown {
  if (!headers["content-type"]?.includes("json") || body === "") return body;
  try {
    return JSON.parse(body);
  } catch {
    throw new NodeError("The response says it is JSON but could not be read");
  }
}
