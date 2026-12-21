import { describe, expect, it } from "vitest";
import {
  dbHealth,
  isRequestId,
  paymentOutcomeView,
  SensitiveRouteLimiter,
} from "./paymentAndHealth";

describe("payments, auth limits and health", () => {
  it("maps payment outcomes to UI states (#681)", () => {
    expect(paymentOutcomeView({ status: "pending" }).showSpinner).toBe(true);
    expect(paymentOutcomeView({ status: "success", reference: "r1" }).tone).toBe("success");
    expect(paymentOutcomeView({ status: "error", message: "declined" }).tone).toBe("error");
  });

  it("rate limits sensitive auth routes per identity (#682)", () => {
    const limiter = new SensitiveRouteLimiter(2, 1000);
    expect(limiter.allow("user@example.com", 0)).toBe(true);
    expect(limiter.allow("user@example.com", 10)).toBe(true);
    expect(limiter.allow("user@example.com", 20)).toBe(false);
    expect(limiter.allow("other@example.com", 20)).toBe(true);
  });

  it("validates request ids (#683)", () => {
    expect(isRequestId("550e8400-e29b-41d4-a716-446655440000")).toBe(true);
    expect(isRequestId("bad")).toBe(false);
  });

  it("reports database health without leaking details (#684)", () => {
    expect(dbHealth(true)).toEqual({ status: "ok", statusCode: 200 });
    expect(dbHealth(false)).toEqual({ status: "error", statusCode: 503 });
  });
});
