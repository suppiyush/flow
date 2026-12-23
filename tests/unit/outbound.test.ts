import dns from "node:dns";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { errorForStatus, parseRetryAfter } from "@/engine/errors";
import { isPublicAddress, outboundRequest } from "@/engine/outbound";

let server: http.Server;
let host: string;
let handler: http.RequestListener;
const requests: http.IncomingMessage[] = [];

beforeEach(async () => {
  requests.length = 0;
  handler = (_req, res) => res.end("ok");
  server = http.createServer((req, res) => {
    requests.push(req);
    handler(req, res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  server.closeAllConnections();
  server.close();
});

const allow = () => vi.stubEnv("OUTBOUND_ALLOWLIST", host);

describe("addresses", () => {
  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.100.100.200",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "168.63.129.16",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "64:ff9b::7f00:1",
    "fc00::1",
    "fd00:ec2::254",
    "fe80::1",
    "fe80::1%eth0",
    "ff02::1",
    "2001:db8::1",
    "2002:7f00:1::",
    "not-an-ip",
  ])("blocks %s", (ip) => expect(isPublicAddress(ip)).toBe(false));

  it.each(["1.1.1.1", "8.8.8.8", "172.32.0.1", "2606:4700:4700::1111"])("allows %s", (ip) =>
    expect(isPublicAddress(ip)).toBe(true),
  );

  it("blocks every way of writing a local address", async () => {
    const port = host.split(":")[1];
    for (const name of [
      "127.0.0.1",
      "localhost",
      "2130706433",
      "0x7f.1",
      "0177.0.0.1",
      "[::1]",
      "[::ffff:127.0.0.1]",
      "0",
    ])
      await expect(outboundRequest({ url: `http://${name}:${port}/` }), name).rejects.toThrow("not a public address");
    await expect(outboundRequest({ url: "file:///etc/passwd" })).rejects.toThrow("Only http and https");
    expect(requests).toHaveLength(0);
  });
});

/** Makes `rebind.test` resolve to each answer in turn. */
const fakeDns = (...answers: string[][]) =>
  vi.spyOn(dns, "lookup").mockImplementation(((
    _host: string,
    _options: unknown,
    done: (...args: unknown[]) => void,
  ) => {
    const answer = answers.length > 1 ? (answers.shift() as string[]) : answers[0];
    done(
      null,
      answer.map((address) => ({ address, family: 4 })),
    );
  }) as never);

describe("DNS", () => {
  it("resolves once per connection, so there is no second answer to switch to", async () => {
    const lookup = fakeDns(["127.0.0.1"], ["1.1.1.1"]);
    await expect(outboundRequest({ url: `http://rebind.test:${host.split(":")[1]}/` })).rejects.toThrow(
      "not a public address",
    );
    expect(lookup).toHaveBeenCalledOnce();
    expect(requests).toHaveLength(0);
  });

  it("refuses a name when any of its addresses is private", async () => {
    fakeDns(["1.1.1.1", "10.0.0.1"]);
    await expect(outboundRequest({ url: "http://mixed.test/" })).rejects.toThrow("not a public address");
  });
});

describe("redirects", () => {
  it("checks every hop", async () => {
    allow();
    for (const location of ["http://169.254.169.254/latest/meta-data", "http://127.0.0.1:1/", "http://[::1]/"]) {
      handler = (_req, res) => res.writeHead(302, { location }).end();
      await expect(outboundRequest({ url: `http://${host}/` })).rejects.toThrow("not a public address");
    }
  });

  it("follows allowed ones, turns POST into GET, and stops loops", async () => {
    allow();
    handler = (req, res) => (req.url === "/a" ? res.writeHead(302, { location: "/b" }).end() : res.end("done"));
    const response = await outboundRequest({ url: `http://${host}/a`, method: "POST", body: "{}" });
    expect(response.body).toBe("done");
    expect(requests.map((r) => r.method)).toEqual(["POST", "GET"]);

    handler = (_req, res) => res.writeHead(302, { location: "/a" }).end();
    await expect(outboundRequest({ url: `http://${host}/a` })).rejects.toThrow("redirects");
  });
});

describe("limits", () => {
  it("stops large responses, with or without a content-length", async () => {
    allow();
    handler = (_req, res) => res.writeHead(200, { "content-length": "5000" }).end("x".repeat(5000));
    await expect(outboundRequest({ url: `http://${host}/`, maxBytes: 1000 })).rejects.toThrow("larger than");
    handler = (_req, res) => {
      const timer = setInterval(() => res.write("x".repeat(500)), 1);
      res.on("close", () => clearInterval(timer));
    };
    await expect(outboundRequest({ url: `http://${host}/`, maxBytes: 1000 })).rejects.toThrow("larger than");
  });

  it("times out silent servers and ones that never finish, and marks that as worth retrying", async () => {
    allow();
    for (const slow of [
      () => {},
      (_req: unknown, res: http.ServerResponse) => res.write("x"),
    ] as http.RequestListener[]) {
      handler = slow;
      await expect(outboundRequest({ url: `http://${host}/`, timeoutMs: 100 })).rejects.toMatchObject({
        message: expect.stringContaining("No complete answer"),
        retryable: true,
      });
    }
  });

  it("refuses compressed answers it did not ask for instead of returning unreadable text", async () => {
    allow();
    handler = (_req, res) => res.writeHead(200, { "content-encoding": "gzip" }).end(gzipSync("hello"));
    await expect(outboundRequest({ url: `http://${host}/` })).rejects.toThrow("compressed");
  });
});

describe("retry rules", () => {
  it("retries 408, 429 and 5xx only", () => {
    expect([408, 429, 500, 503].map((s) => errorForStatus("x", s).retryable)).toEqual([true, true, true, true]);
    expect([400, 401, 404, 422].map((s) => errorForStatus("x", s).retryable)).toEqual([false, false, false, false]);
  });

  it("reads Retry-After as seconds or a date, and gives up on very long waits", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(parseRetryAfter("120", now)).toBe(120_000);
    expect(parseRetryAfter("Thu, 01 Jan 2026 00:01:00 GMT", now)).toBe(60_000);
    expect(parseRetryAfter("soon", now)).toBeUndefined();
    expect(errorForStatus("x", 429, "7200").retryable).toBe(false);
  });
});
