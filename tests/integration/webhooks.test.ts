import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { inngest } from "@/inngest/client";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/encryption";
import { googleForm, MAX_BODY_BYTES, receiveWebhook, stripe } from "@/webhooks/receive";
import { sign } from "@/webhooks/signature";
import { createUser, createWorkflow } from "./helpers";

vi.mock("@/inngest/client", () => ({ inngest: { send: vi.fn(async () => ({ ids: [] })) } }));

const SECRET = "whsec_test_only";
const now = () => Math.floor(Date.now() / 1000);
const event = (id: string) =>
  JSON.stringify({
    id,
    type: "payment_intent.succeeded",
    created: now(),
    data: { object: { amount: 500, currency: "usd" } },
  });

async function createTrigger(type = "STRIPE_TRIGGER") {
  const user = await createUser();
  const workflow = await createWorkflow(user.id, [["t", type]], []);
  const { publicId } = await prisma.webhookTrigger.create({
    data: { nodeId: workflow.nodeId("t"), publicId: randomBytes(12).toString("hex"), secret: encrypt(SECRET) },
  });
  return { workflow, publicId };
}

const post = (publicId: string, body: string, header: string | null, provider = stripe) =>
  receiveWebhook(
    new Request("http://localhost/hook", {
      method: "POST",
      body,
      headers: header ? { [provider.signatureHeader]: header } : {},
    }),
    publicId,
    provider,
  );
const signed = (body: string, t = now(), secret = SECRET) => `t=${t},v1=${sign(body, secret, t)}`;
const runs = (workflowId: string) => prisma.execution.findMany({ where: { workflowId } });

beforeEach(() => vi.mocked(inngest.send).mockClear());

describe("signatures", () => {
  it("accepts a signed event and saves its data", async () => {
    const { workflow, publicId } = await createTrigger();
    const body = event("evt_1");
    expect((await post(publicId, body, signed(body))).status).toBe(200);
    const [run] = await runs(workflow.id);
    expect(run.input).toMatchObject({ stripe: { eventId: "evt_1", amount: 500, currency: "usd" } });
    expect(inngest.send).toHaveBeenCalledOnce();
  });

  it("rejects bad requests, answering the same as for an address that does not exist", async () => {
    const { workflow, publicId } = await createTrigger();
    const body = event("evt_1");
    const responses = await Promise.all([
      post(publicId, body, null),
      post(publicId, body, "nonsense"),
      post(publicId, body, signed(body, now(), "wrong")),
      post(publicId, `${body} `, signed(body)),
      post(publicId, body, signed(body, now() - 330)),
      post(publicId, body, signed(body, now() + 330)),
      post(publicId, body, `t=${now()},v1=`),
      post(publicId, body, signed(body), { ...googleForm, signatureHeader: "stripe-signature" }),
      post("no-such-trigger", body, signed(body)),
      post(workflow.id, body, signed(body)),
    ]);
    const seen = await Promise.all(responses.map(async (r) => `${r.status} ${await r.text()}`));
    expect(new Set(seen)).toEqual(new Set(['401 {"error":"Invalid signature"}']));
    expect(await runs(workflow.id)).toHaveLength(0);
  });

  it("accepts any matching v1 while a secret is being replaced", async () => {
    const { publicId } = await createTrigger();
    const body = event("evt_1");
    const t = now();
    const header = `t=${t},v1=${sign(body, "old", t)},v1=${sign(body, SECRET, t)},v0=x`;
    expect((await post(publicId, body, header)).status).toBe(200);
  });

  it("rejects oversized and unreadable bodies", async () => {
    const { publicId } = await createTrigger();
    const large = "x".repeat(MAX_BODY_BYTES + 1);
    expect((await post(publicId, large, signed(large))).status).toBe(413);
    for (const body of ["not json", "null", "{}", '{"id":5}'])
      expect((await post(publicId, body, signed(body))).status).toBe(400);
  });
});

describe("duplicates", () => {
  it("runs once when the same event arrives 50 times at once", async () => {
    const { workflow, publicId } = await createTrigger();
    const body = event("evt_same");
    const responses = await Promise.all(Array.from({ length: 50 }, () => post(publicId, body, signed(body))));
    expect(responses.every((r) => r.status === 200)).toBe(true);
    expect(await runs(workflow.id)).toHaveLength(1);
  });

  it("treats the same event ID on another trigger as a different event", async () => {
    const [a, b] = await Promise.all([createTrigger(), createTrigger()]);
    const body = event("evt_shared");
    await post(a.publicId, body, signed(body));
    await post(b.publicId, body, signed(body));
    expect(await runs(a.workflow.id)).toHaveLength(1);
    expect(await runs(b.workflow.id)).toHaveLength(1);
  });

  it("still answers 200 and keeps the run when Inngest is down", async () => {
    const { workflow, publicId } = await createTrigger();
    vi.mocked(inngest.send).mockRejectedValueOnce(new Error("down"));
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const body = event("evt_1");
    expect((await post(publicId, body, signed(body))).status).toBe(200);
    expect(await runs(workflow.id)).toMatchObject([{ status: "PENDING", dispatchedAt: null }]);
  });
});

it("Google Forms: the generated script's signature is accepted and an edited response runs again", async () => {
  const { generateGoogleFormScript } = await import("@/features/triggers/components/google-form-trigger/utils");
  const { createHmac } = await import("node:crypto");
  const { workflow, publicId } = await createTrigger("GOOGLE_FORM_TRIGGER");
  const sent: { body: string; header: string }[] = [];

  // Runs the real script with stand-ins for the parts Google provides.
  const run = new Function(
    "UrlFetchApp",
    "Utilities",
    "event",
    `${generateGoogleFormScript("http://localhost/hook", SECRET)}; onFormSubmit(event);`,
  );
  const submit = (timestamp: string) =>
    run(
      {
        fetch: (_url: string, o: { payload: string; headers: Record<string, string> }) => {
          sent.push({ body: o.payload, header: o.headers["x-flow-signature"] });
          return { getResponseCode: () => 200 };
        },
      },
      {
        Charset: { UTF_8: "utf8" },
        sleep: () => {},
        // Apps Script returns signed bytes, from -128 to 127.
        computeHmacSha256Signature: (value: string, key: string) => [
          ...new Int8Array(createHmac("sha256", key).update(value).digest()),
        ],
      },
      {
        source: { getId: () => "form", getTitle: () => "Form" },
        response: {
          getId: () => "response-1",
          getTimestamp: () => timestamp,
          getRespondentEmail: () => "",
          getItemResponses: () => [{ getItem: () => ({ getTitle: () => "Näme" }), getResponse: () => "é ✓" }],
        },
      },
    );

  submit("2026-01-01");
  submit("2026-01-01");
  submit("2026-01-02");
  for (const { body, header } of sent) expect((await post(publicId, body, header, googleForm)).status).toBe(200);
  expect(await runs(workflow.id)).toHaveLength(2);
});
