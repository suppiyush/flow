import { z } from "zod";
import { templateProblem } from "./template";

/** Settings each node type needs. Shared by the server, the engine and the editor. */

export const PLACEHOLDER_TYPE = "INITIAL";
export const DEFAULT_OUTPUT = "source-1";
export const TRIGGER_TYPES = ["MANUAL_TRIGGER", "GOOGLE_FORM_TRIGGER", "STRIPE_TRIGGER"] as const;

export const isTrigger = (type: string) => (TRIGGER_TYPES as readonly string[]).includes(type);

export const NODE_OUTPUTS = (type: string) => (type === "CONDITION" ? ["true", "false"] : [DEFAULT_OUTPUT]);

/** Names used by trigger data, or unsafe as object keys. */
export const RESERVED_NAMES = new Set(["googleForm", "stripe", "constructor", "prototype", "__proto__"]);

const variableName = z
  .string("Variable name is required")
  .regex(/^[A-Za-z_$][A-Za-z0-9_$]*$/, "Variable name must start with a letter and use only letters, numbers and _");

const required = (label: string) => z.string(`${label} is required`).trim().min(1, `${label} is required`);

/** Reports a broken template when the node is saved instead of when it runs. */
const template = <T extends z.ZodType<string>>(schema: T) =>
  schema.check((ctx) => {
    const problem = templateProblem(ctx.value);
    if (problem) ctx.issues.push({ code: "custom", message: problem, input: ctx.value });
  });

export const httpRequestConfig = z.object({
  variableName,
  endpoint: template(required("URL")),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"], "Method is required"),
  body: template(z.string()).optional(),
});

export const DEFAULT_MODELS = {
  OPENAI: "gpt-4.1",
  ANTHROPIC: "claude-sonnet-4-5",
  GEMINI: "gemini-2.5-flash",
} as const;

export const aiConfig = z.object({
  variableName,
  credentialId: required("Credential"),
  model: z.string().trim().optional(),
  systemPrompt: template(z.string()).optional(),
  userPrompt: template(required("User prompt")),
});

/** Only the providers' own webhook hosts are accepted. */
const webhookUrl = (label: string, hosts: string[], path: string) =>
  required("Webhook URL").refine((value) => {
    const url = URL.parse(value);
    return (
      url?.protocol === "https:" &&
      hosts.includes(url.hostname) &&
      url.port === "" &&
      !url.username &&
      url.pathname.startsWith(path)
    );
  }, `Enter a ${label} webhook URL, starting with https://${hosts[0]}${path}`);

export const slackConfig = z.object({
  variableName,
  webhookUrl: webhookUrl("Slack", ["hooks.slack.com"], "/"),
  content: template(required("Message")),
});

export const discordConfig = z.object({
  variableName,
  webhookUrl: webhookUrl("Discord", ["discord.com", "discordapp.com"], "/api/webhooks/"),
  content: template(required("Message")),
  username: template(z.string()).optional(),
});

export const CONDITION_OPERATORS = {
  equals: "equals",
  not_equals: "does not equal",
  contains: "contains",
  greater_than: "is greater than",
  less_than: "is less than",
  is_empty: "is empty",
  is_not_empty: "is not empty",
} as const;

export type ConditionOperator = keyof typeof CONDITION_OPERATORS;

export const conditionConfig = z.object({
  left: template(required("Value")),
  operator: z.enum(Object.keys(CONDITION_OPERATORS) as [ConditionOperator, ...ConditionOperator[]]),
  right: template(z.string()).optional(),
});

const anything = z.object({});

export const NODE_CONFIG: Record<string, z.ZodType> = {
  INITIAL: anything,
  MANUAL_TRIGGER: anything,
  GOOGLE_FORM_TRIGGER: anything,
  STRIPE_TRIGGER: anything,
  HTTP_REQUEST: httpRequestConfig,
  OPENAI: aiConfig,
  ANTHROPIC: aiConfig,
  GEMINI: aiConfig,
  SLACK: slackConfig,
  DISCORD: discordConfig,
  CONDITION: conditionConfig,
};

export function nodeConfigIssues(type: string, data: unknown): string[] {
  const schema = Object.hasOwn(NODE_CONFIG, type) ? NODE_CONFIG[type] : undefined;
  if (!schema) return [`Unknown node type "${type}"`];
  const result = schema.safeParse(data);
  return result.success ? [] : result.error.issues.map((i) => i.message);
}
