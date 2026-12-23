import { randomBytes } from "node:crypto";
import { NodeType } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import z from "zod";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/encryption";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init";

const nodeInput = z.object({ workflowId: z.string(), nodeId: z.string() });

const pathFor = (type: NodeType, publicId: string) =>
  `/api/webhooks/${type === NodeType.STRIPE_TRIGGER ? "stripe" : "google-form"}/${publicId}`;

async function findTriggerNode(userId: string, { workflowId, nodeId }: z.infer<typeof nodeInput>, type?: NodeType) {
  const node = await prisma.node.findFirst({
    where: {
      id: nodeId,
      type: type ?? { in: [NodeType.STRIPE_TRIGGER, NodeType.GOOGLE_FORM_TRIGGER] },
      workflow: { id: workflowId, userId },
    },
    include: { webhookTrigger: { select: { publicId: true } } },
  });
  if (!node) throw new TRPCError({ code: "BAD_REQUEST", message: "Save the workflow before setting up this trigger" });
  return node;
}

const saveSecret = (nodeId: string, secret: string) =>
  prisma.webhookTrigger.upsert({
    where: { nodeId },
    create: { nodeId, publicId: randomBytes(24).toString("base64url"), secret: encrypt(secret) },
    update: { secret: encrypt(secret) },
    select: { publicId: true },
  });

export const webhooksRouter = createTRPCRouter({
  /** Never returns the secret, only whether one is stored. */
  get: protectedProcedure.input(nodeInput).query(async ({ ctx, input }) => {
    const node = await findTriggerNode(ctx.auth.user.id, input);
    return { path: node.webhookTrigger ? pathFor(node.type, node.webhookTrigger.publicId) : null };
  }),

  /** Stripe creates the signing secret only after it knows the URL, so the URL can exist first. */
  prepare: protectedProcedure.input(nodeInput).mutation(async ({ ctx, input }) => {
    const node = await findTriggerNode(ctx.auth.user.id, input, NodeType.STRIPE_TRIGGER);
    // Until the real secret is saved, a random one makes every delivery fail verification.
    const { publicId } = node.webhookTrigger ?? (await saveSecret(node.id, randomBytes(32).toString("hex")));
    return { path: pathFor(node.type, publicId) };
  }),

  configure: protectedProcedure
    .input(
      nodeInput.extend({
        secret: z.string().trim().startsWith("whsec_", "A Stripe signing secret starts with whsec_"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const node = await findTriggerNode(ctx.auth.user.id, input, NodeType.STRIPE_TRIGGER);
      const { publicId } = await saveSecret(node.id, input.secret);
      return { path: pathFor(node.type, publicId) };
    }),

  /** Makes a new secret and returns it once, for the generated script. The old one stops working. */
  createGoogleFormSecret: protectedProcedure.input(nodeInput).mutation(async ({ ctx, input }) => {
    const node = await findTriggerNode(ctx.auth.user.id, input, NodeType.GOOGLE_FORM_TRIGGER);
    const secret = randomBytes(32).toString("hex");
    const { publicId } = await saveSecret(node.id, secret);
    return { path: pathFor(node.type, publicId), secret };
  }),
});
