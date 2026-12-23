import { APICallError, generateText } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { outboundRequest } from "@/engine/outbound";
import { getExecutor } from "@/features/executions/lib/executor-registry";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/encryption";
import { createUser } from "./helpers";

// Stand-ins for the real services: these tests check what Flow sends and how it reads the answer.
vi.mock("@/engine/outbound", () => ({ outboundRequest: vi.fn() }));
vi.mock("ai", async (original) => ({ ...(await original<typeof import("ai")>()), generateText: vi.fn() }));

const answer = (status: number, headers = {}) =>
  vi.mocked(outboundRequest).mockResolvedValue({ status, statusText: "", headers, body: "ok" });
const run = (type: "SLACK" | "DISCORD" | "OPENAI", data: object, userId = "nobody") =>
  getExecutor(type)({ data, context: { name: 'Tom & "Jerry"' }, userId, idempotencyKey: "key" });
const sentBody = () => JSON.parse(vi.mocked(outboundRequest).mock.calls[0][0].body ?? "");

beforeEach(() => {
  vi.mocked(outboundRequest).mockReset();
  vi.mocked(generateText).mockReset();
});

const slack = { variableName: "s", content: "Hi {{name}}", webhookUrl: "https://hooks.slack.com/services/T/B/x" };
const discord = { variableName: "d", content: "Hi {{name}}", webhookUrl: "https://discord.com/api/webhooks/1/x" };

describe("Slack and Discord", () => {
  it("send the text unchanged, in the field each webhook type reads", async () => {
    answer(200);
    expect(await run("SLACK", slack)).toEqual({ output: { messageContent: 'Hi Tom & "Jerry"' } });
    expect(sentBody()).toEqual({ text: 'Hi Tom & "Jerry"' });

    vi.mocked(outboundRequest).mockClear();
    await run("SLACK", { ...slack, webhookUrl: "https://hooks.slack.com/triggers/T/1/x" });
    expect(sentBody()).toEqual({ content: 'Hi Tom & "Jerry"' });

    vi.mocked(outboundRequest).mockClear();
    answer(204);
    await run("DISCORD", discord);
    expect(sentBody()).toEqual({ content: 'Hi Tom & "Jerry"' });
  });

  it("check every setting before sending anything", async () => {
    answer(200);
    for (const [type, data] of [
      ["SLACK", slack],
      ["DISCORD", discord],
    ] as const) {
      await expect(run(type, { ...data, variableName: undefined })).rejects.toThrow("Variable name");
      await expect(run(type, { ...data, webhookUrl: "https://example.com/x" })).rejects.toThrow("webhook URL");
      await expect(run(type, { ...data, content: "{{missing}}" })).rejects.toThrow("empty");
    }
    expect(outboundRequest).not.toHaveBeenCalled();
  });

  it("follow Retry-After when rate limited", async () => {
    answer(429, { "retry-after": "3" });
    await expect(run("DISCORD", discord)).rejects.toMatchObject({ retryable: true, retryAfterMs: 3000 });
  });
});

describe("AI nodes", () => {
  const setup = async () => {
    const user = await createUser();
    const credential = await prisma.credential.create({
      data: { name: "key", type: "OPENAI", value: encrypt("sk-test"), userId: user.id },
    });
    return { user, data: { variableName: "ai", credentialId: credential.id, userPrompt: "About {{name}}" } };
  };

  it("return the text, use the chosen model, and record no prompts in telemetry", async () => {
    const { user, data } = await setup();
    vi.mocked(generateText).mockResolvedValue({ text: "answer" } as never);
    expect(await run("OPENAI", { ...data, model: "my-model" }, user.id)).toEqual({ output: { text: "answer" } });
    const options = vi.mocked(generateText).mock.calls[0][0];
    expect(options).toMatchObject({ prompt: 'About Tom & "Jerry"', model: { modelId: "my-model" }, maxRetries: 0 });
    expect(options.experimental_telemetry).toBeUndefined();
  });

  it("explain a missing key, and never use another user's", async () => {
    const { data } = await setup();
    await expect(run("OPENAI", { ...data, credentialId: "none" })).rejects.toThrow("Add an OPENAI API key");
    await expect(run("OPENAI", data, (await createUser()).id)).rejects.toThrow("Add an OPENAI API key");
    expect(generateText).not.toHaveBeenCalled();
  });

  it("retry rate limits but not a rejected key", async () => {
    const { user, data } = await setup();
    for (const [statusCode, retryable] of [
      [429, true],
      [401, false],
    ] as const) {
      vi.mocked(generateText).mockRejectedValue(
        new APICallError({ message: "no", url: "https://x", requestBodyValues: {}, statusCode }),
      );
      await expect(run("OPENAI", data, user.id)).rejects.toMatchObject({ retryable });
    }
  });
});
