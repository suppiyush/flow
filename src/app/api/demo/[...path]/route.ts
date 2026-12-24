import { setTimeout as sleep } from "node:timers/promises";

/** A tiny API with fixed answers for the example workflow, so it needs no keys. Off unless DEMO_API_URL is set. */
const replies: Record<string, object> = {
  "GET orders/42": { id: 42, total: 150, currency: "usd" },
  "GET customers/7": { id: 7, name: 'Tom & "Jerry"' },
  "POST reviews": { id: "review-1", status: "open" },
  "POST approvals": { id: "approval-1", status: "approved" },
  "POST receipts": { id: "receipt-1", status: "sent" },
};

async function handle(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const reply = replies[`${request.method} ${(await params).path.join("/")}`];
  if (!process.env.DEMO_API_URL || !reply) return Response.json({ error: "Not found" }, { status: 404 });
  // Slow enough to see parallel nodes running in the editor.
  await sleep(800);
  return Response.json(reply);
}

export { handle as GET, handle as POST };
