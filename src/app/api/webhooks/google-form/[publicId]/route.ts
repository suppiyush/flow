import { googleForm, receiveWebhook } from "@/webhooks/receive";

export async function POST(request: Request, { params }: { params: Promise<{ publicId: string }> }) {
  return receiveWebhook(request, (await params).publicId, googleForm);
}
