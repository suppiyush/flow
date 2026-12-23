import type { z } from "zod";
import { NodeError } from "@/engine/errors";

/** Checks a node's settings before it does anything, so a bad setting never causes a half-done action. */
export function parseConfig<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) throw new NodeError(result.error.issues.map((i) => i.message).join(". "));
  return result.data;
}
