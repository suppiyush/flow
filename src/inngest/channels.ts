import { channel, topic } from "@inngest/realtime";
import type { NodeUpdate } from "@/engine/run";

/** One private channel per user. Tokens for it are only issued to that user. */
export const userChannel = channel((userId: string) => `user:${userId}`).addTopic(topic("node").type<NodeUpdate>());
