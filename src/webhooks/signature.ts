import { createHmac, timingSafeEqual } from "node:crypto";

export const TOLERANCE_SECONDS = 300;

/** Signs `timestamp.body`, the way Stripe does. Google Form scripts use the same format. */
export const sign = (body: string, secret: string, timestamp: number) =>
  createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");

/**
 * Checks a header such as `t=1700000000,v1=abc,v1=def`. There can be several v1 values while a
 * secret is being replaced. Must be given the raw body, because parsing and re-printing JSON changes it.
 */
export function verifySignature(
  body: string,
  header: string | null,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  const parts = (header ?? "").split(",").map((part) => {
    const at = part.indexOf("=");
    return [part.slice(0, at).trim(), part.slice(at + 1).trim()];
  });
  const timestamp = parts.find(([name]) => name === "t")?.[1] ?? "";
  const expected = Buffer.from(sign(body, secret, Number(timestamp)), "hex");
  const matches = parts
    .filter(([name, value]) => name === "v1" && /^[0-9a-f]{64}$/i.test(value))
    .some(([, value]) => timingSafeEqual(Buffer.from(value, "hex"), expected));
  return matches && /^\d+$/.test(timestamp) && Math.abs(nowSeconds - Number(timestamp)) <= TOLERANCE_SECONDS;
}
