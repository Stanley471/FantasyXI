/**
 * Focused helpers for FantasyXI issues #681-#684.
 */

/** #681: PaymentModal renders error and success outcomes from one result shape. */
export type PaymentOutcome =
  | { status: "idle" }
  | { status: "pending" }
  | { status: "success"; reference: string }
  | { status: "error"; message: string };

export function paymentOutcomeView(outcome: PaymentOutcome): {
  showSpinner: boolean;
  message: string;
  tone: "neutral" | "success" | "error";
} {
  switch (outcome.status) {
    case "idle":
      return { showSpinner: false, message: "", tone: "neutral" };
    case "pending":
      return { showSpinner: true, message: "Processing payment", tone: "neutral" };
    case "success":
      return { showSpinner: false, message: `Paid: ${outcome.reference}`, tone: "success" };
    case "error":
      return { showSpinner: false, message: outcome.message, tone: "error" };
  }
}

/** #682: per-identity limits for password reset and verification resend. */
export class SensitiveRouteLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  allow(key: string, now: number): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}

/** #683: correlation id echoed on every response and error log. */
export function isRequestId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value);
}

/** #684: health endpoint reports Prisma connectivity without leaking details. */
export function dbHealth(ok: boolean): { status: "ok" | "error"; statusCode: number } {
  return ok ? { status: "ok", statusCode: 200 } : { status: "error", statusCode: 503 };
}
