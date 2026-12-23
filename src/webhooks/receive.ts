import { NodeType, Prisma } from "@prisma/client";
import { createExecution, dispatchExecution } from "@/engine/executions";
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/encryption";
import { verifySignature } from "./signature";

export const MAX_BODY_BYTES = 512 * 1024;

type Parsed = { eventId: string; input: object };

export type Provider = {
  nodeType: NodeType;
  signatureHeader: string;
  /** Returns null when the signed body is not an event we understand. */
  parse: (body: unknown) => Parsed | null;
};

const text = (value: unknown) => (typeof value === "string" && value !== "" && value.length <= 255 ? value : null);

export const stripe: Provider = {
  nodeType: NodeType.STRIPE_TRIGGER,
  signatureHeader: "stripe-signature",
  parse: (body) => {
    const event = body as Record<string, unknown> | null;
    const eventId = text(event?.id);
    if (!event || !eventId) return null;
    const object = ((event.data as { object?: unknown } | undefined)?.object ?? {}) as Record<string, unknown>;
    return {
      eventId,
      input: {
        stripe: {
          eventId,
          eventType: event.type,
          timestamp: event.created,
          livemode: event.livemode,
          amount: object.amount ?? object.amount_total ?? null,
          currency: object.currency ?? null,
          customerId: object.customer ?? null,
          raw: object,
        },
      },
    };
  },
};

export const googleForm: Provider = {
  nodeType: NodeType.GOOGLE_FORM_TRIGGER,
  signatureHeader: "x-flow-signature",
  parse: (body) => {
    const form = body as Record<string, unknown> | null;
    const responseId = text(form?.responseId);
    if (!form || !responseId) return null;
    const { formId, formTitle, timestamp, respondentEmail, responses } = form;
    return {
      // An edited response keeps its ID but gets a new timestamp, and should run again.
      eventId: `${responseId}:${timestamp ?? ""}`.slice(0, 300),
      input: { googleForm: { formId, formTitle, responseId, timestamp, respondentEmail, responses, raw: form } },
    };
  },
};

const reply = (status: number, body: object) => Response.json(body, { status });

/** Reads at most `limit` bytes. Returns null when there is more, whatever Content-Length says. */
async function readBody(request: Request, limit: number): Promise<string | null> {
  if (Number(request.headers.get("content-length") ?? 0) > limit) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
    const chunk = part.value;
    size += chunk.byteLength;
    if (size > limit) {
      await reader?.cancel();
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Verify, save, answer. The delivery and its pending run are saved in one transaction, so once we
 * answer 200 the event can't be lost: if queueing fails, `resendPending` does it later.
 */
export async function receiveWebhook(request: Request, publicId: string, provider: Provider): Promise<Response> {
  const body = await readBody(request, MAX_BODY_BYTES);
  if (body === null) return reply(413, { error: "Body too large" });

  const trigger = await prisma.webhookTrigger.findUnique({
    where: { publicId },
    include: { node: { select: { id: true, type: true, workflowId: true } } },
  });
  // An unknown address does the same work and gets the same answer as a bad signature.
  const usable = trigger?.node.type === provider.nodeType;
  const secret = usable ? decrypt(trigger.secret) : "unknown-trigger";
  const verified = verifySignature(body, request.headers.get(provider.signatureHeader), secret);
  if (!trigger || !usable || !verified) return reply(401, { error: "Invalid signature" });

  const event = parseEvent(body, provider);
  if (!event) return reply(400, { error: "Unsupported event" });

  let executionId: string;
  try {
    executionId = await prisma.$transaction(async (tx) => {
      const execution = await createExecution(tx, {
        workflowId: trigger.node.workflowId,
        triggerNodeId: trigger.node.id,
        input: event.input,
      });
      await tx.webhookDelivery.create({
        data: { triggerId: trigger.id, providerEventId: event.eventId, executionId: execution.id },
      });
      return execution.id;
    });
  } catch (error) {
    // The unique key on (trigger, event) decides, so two copies arriving together are safe too.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
      return reply(200, { received: true, duplicate: true });
    console.error("Could not save a webhook delivery", error);
    return reply(500, { error: "Could not save the event" });
  }

  await dispatchExecution(executionId).catch((error) => console.error("Queueing failed; it will be sent again", error));
  return reply(200, { received: true });
}

function parseEvent(body: string, provider: Provider): Parsed | null {
  try {
    return provider.parse(JSON.parse(body));
  } catch {
    return null;
  }
}
