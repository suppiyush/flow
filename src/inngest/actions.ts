"use server";

import { getSubscriptionToken } from "@inngest/realtime";
import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { userChannel } from "./channels";
import { inngest } from "./client";

/** A token for the signed-in user's own channel. The user ID comes from the session, never the browser. */
export async function fetchNodeStatusToken() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) throw new Error("Unauthorized");
  return getSubscriptionToken(inngest, { channel: userChannel(session.user.id), topics: ["node"] });
}
