import { realtimeMiddleware } from "@inngest/realtime/middleware";
import { Inngest } from "inngest";

export const inngest = new Inngest({ id: "flow", middleware: [realtimeMiddleware()] });
