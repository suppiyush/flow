import Cryptr from "cryptr";
import { beforeAll, expect, it, vi } from "vitest";
import { decrypt, encrypt } from "@/lib/encryption";

beforeAll(() => {
  process.env.ENCRYPTION_KEY = "test-only-key";
});

it("reads back what it wrote, and never writes the same thing twice", () => {
  const text = 'sk-"é✓';
  expect(decrypt(encrypt(text))).toBe(text);
  expect(encrypt(text)).not.toBe(encrypt(text));
});

it("rejects a changed value", () => {
  const value = encrypt("secret");
  const bytes = Buffer.from(value.slice(3), "base64");
  bytes[bytes.length - 1] ^= 1;
  expect(() => decrypt(`v2:${bytes.toString("base64")}`)).toThrow();
});

it("still reads values saved in the old format", () => {
  vi.stubEnv("ENCRYPTION_KEY", "test-only-key");
  expect(decrypt(new Cryptr("test-only-key").encrypt("old"))).toBe("old");
});
