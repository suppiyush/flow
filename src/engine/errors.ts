/** An error from a node. `retryable` says whether trying again could help. */
export class NodeError extends Error {
  readonly retryable: boolean;
  readonly retryAfterMs?: number;

  constructor(message: string, options: { retryable?: boolean; retryAfterMs?: number; cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.name = "NodeError";
    this.retryable = options.retryable ?? false;
    this.retryAfterMs = options.retryAfterMs;
  }
}

/** We follow Retry-After up to this long. Past it, the node fails and the user can resume later. */
export const MAX_RETRY_AFTER_MS = 60 * 60 * 1000;

export const isRetryableStatus = (status: number) => status === 408 || status === 429 || status >= 500;

/** Retry-After is either a number of seconds or a date. */
export function parseRetryAfter(value: string | undefined | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  if (/^\s*\d+\s*$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

export function errorForStatus(label: string, status: number, retryAfter?: string | null): NodeError {
  const message = `${label} answered with status ${status}`;
  if (!isRetryableStatus(status)) return new NodeError(message);
  const retryAfterMs = parseRetryAfter(retryAfter);
  if (retryAfterMs !== undefined && retryAfterMs > MAX_RETRY_AFTER_MS)
    return new NodeError(`${message} and asked to wait more than an hour. Resume the run later.`);
  return new NodeError(message, { retryable: true, retryAfterMs });
}
