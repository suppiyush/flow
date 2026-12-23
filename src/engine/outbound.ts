import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { NodeError } from "./errors";

/**
 * The only way nodes with user-chosen URLs reach the network.
 *
 * The address check happens inside the socket's own DNS lookup, so the address we check is the
 * address we connect to. A DNS answer that changes between check and connect cannot get past it.
 * Every redirect is a new request, so it goes through the same check.
 */

const blockedV4 = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier NAT, also Alibaba metadata
  ["127.0.0.0", 8],
  ["168.63.129.16", 32], // Azure platform address
  ["169.254.0.0", 16], // link-local, also AWS, GCP and Azure metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  blockedV4.addSubnet(address, prefix, "ipv4");

// IPv6 works the other way round: only public unicast is allowed. That already rules out loopback,
// private, link-local and IPv4-mapped addresses. These are special ranges inside public unicast.
const publicV6 = new net.BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
const blockedV6 = new net.BlockList();
for (const [address, prefix] of [
  ["2001::", 23], // includes Teredo tunnels
  ["2001:db8::", 32],
  ["2002::", 16], // 6to4 tunnels can wrap a private IPv4 address
  ["3fff::", 20],
] as const)
  blockedV6.addSubnet(address, prefix, "ipv6");

export function isPublicAddress(address: string): boolean {
  const ip = address.split("%")[0];
  if (net.isIPv4(ip)) return !blockedV4.check(ip, "ipv4");
  if (net.isIPv6(ip)) return publicV6.check(ip, "ipv6") && !blockedV6.check(ip, "ipv6");
  return false;
}

/** Exact `host:port` pairs that skip the address check. Empty by default; meant for tests. */
const allowlist = () =>
  new Set(
    (process.env.OUTBOUND_ALLOWLIST ?? "")
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
  );

const blocked = (host: string) => new NodeError(`Requests to "${host}" are not allowed: it is not a public address`);

/** DNS lookup for the socket. Refuses the host when any of its addresses is not public. */
const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 0);
    if (addresses.length === 0 || addresses.some(({ address }) => !isPublicAddress(address)))
      return callback(blocked(hostname) as NodeJS.ErrnoException, "", 0);
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
};

export type OutboundRequest = {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
};

export type OutboundResponse = {
  status: number;
  statusText: string;
  headers: http.IncomingHttpHeaders;
  body: string;
};

export async function outboundRequest(request: OutboundRequest): Promise<OutboundResponse> {
  const { timeoutMs = 30_000, maxBytes = 1024 * 1024, maxRedirects = 5 } = request;
  const signal = AbortSignal.timeout(timeoutMs);
  let url = parseUrl(request.url);
  let method = request.method ?? "GET";
  let body = request.body;
  let headers = { ...request.headers };

  try {
    for (let redirects = 0; ; redirects++) {
      const response = await send(url, { method, headers, body, signal, maxBytes });
      const location = response.headers.location;
      if (![301, 302, 303, 307, 308].includes(response.status) || !location) return response;
      if (redirects >= maxRedirects) throw new NodeError(`More than ${maxRedirects} redirects`);

      const next = parseUrl(location, url);
      if (url.protocol === "https:" && next.protocol === "http:")
        throw new NodeError("Refused a redirect from https to http");
      if (response.status === 303 || (response.status <= 302 && method === "POST")) {
        method = "GET";
        body = undefined;
        headers = withoutHeaders(headers, ["content-type"]);
      }
      if (next.origin !== url.origin) headers = withoutHeaders(headers, ["idempotency-key", "authorization"]);
      url = next;
    }
  } catch (error) {
    if (error instanceof NodeError) throw error;
    if (signal.aborted)
      throw new NodeError(`No complete answer within ${timeoutMs / 1000} seconds`, { retryable: true });
    const reason = (error as NodeJS.ErrnoException).code ?? (error as Error).message;
    throw new NodeError(`Request to ${url.host} failed: ${reason}`, { retryable: true, cause: error });
  }
}

function parseUrl(value: string, base?: URL): URL {
  const url = URL.parse(value.trim(), base);
  if (!url) throw new NodeError("The URL is not valid");
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new NodeError("Only http and https URLs are allowed");
  return url;
}

const withoutHeaders = (headers: Record<string, string>, names: string[]) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !names.includes(name.toLowerCase())));

type SendOptions = {
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
  maxBytes: number;
};

function send(url: URL, { method, headers, body, signal, maxBytes }: SendOptions): Promise<OutboundResponse> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const trusted = allowlist().has(`${url.hostname}:${port}`.toLowerCase());
  // Node skips the lookup for literal addresses, so check those here.
  if (!trusted && net.isIP(host) && !isPublicAddress(host)) throw blocked(host);

  return new Promise((resolve, reject) => {
    const request = (url.protocol === "https:" ? https : http).request(url, {
      method,
      headers: {
        "user-agent": "Flow",
        "accept-encoding": "identity",
        ...headers,
        ...(body === undefined ? {} : { "content-length": String(Buffer.byteLength(body)) }),
      },
      signal,
      agent: false, // never reuse a connection that was checked for another request
      lookup: trusted ? undefined : guardedLookup,
    });
    request.on("error", reject);
    request.on("response", (response) => {
      const tooLarge = () => {
        reject(new NodeError(`The response is larger than ${Math.round(maxBytes / 1024)} KB`));
        response.destroy();
      };
      response.on("error", reject);
      const encoding = response.headers["content-encoding"];
      if (encoding && encoding !== "identity") {
        reject(new NodeError("The server sent a compressed response although none was requested"));
        response.destroy();
        return;
      }
      if (Number(response.headers["content-length"] ?? 0) > maxBytes) return tooLarge();
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) return tooLarge();
        chunks.push(chunk);
      });
      response.on("end", () =>
        resolve({
          status: response.statusCode ?? 0,
          statusText: response.statusMessage ?? "",
          headers: response.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
    request.end(body);
  });
}
