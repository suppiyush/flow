import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import Cryptr from "cryptr";

/**
 * AES-256-GCM. The key is derived from ENCRYPTION_KEY once per process, because deriving it is slow
 * on purpose. Cryptr derives it again for every value, which blocked the server on each webhook.
 */
const PREFIX = "v2:";
let cachedKey: Buffer | undefined;

function secretKey(): string {
  const value = process.env.ENCRYPTION_KEY;
  if (!value) throw new Error("ENCRYPTION_KEY is not set");
  return value;
}

function key(): Buffer {
  cachedKey ??= scryptSync(secretKey(), "flow-credentials", 32);
  return cachedKey;
}

export function encrypt(text: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}

export function decrypt(value: string): string {
  // Values saved before this format was introduced
  if (!value.startsWith(PREFIX)) return new Cryptr(secretKey()).decrypt(value);
  const bytes = Buffer.from(value.slice(PREFIX.length), "base64");
  const decipher = createDecipheriv("aes-256-gcm", key(), bytes.subarray(0, 12), { authTagLength: 16 });
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
}
