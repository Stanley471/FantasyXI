import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatCurrency } from "../lib/currency";

describe("formatCurrency", () => {
  it("formats cents with a currency symbol and two decimal places", () => {
    assert.equal(formatCurrency(12345, "$"), "$123.45");
    assert.equal(formatCurrency(5, "£"), "£0.05");
  });

  it("supports currencies with different decimal precision", () => {
    assert.equal(formatCurrency(12345678, "XLM ", 7), "XLM 1.2345678");
    assert.equal(formatCurrency(42, "¥", 0), "¥42");
  });

  it("preserves negative values", () => {
    assert.equal(formatCurrency(-250, "$"), "$-2.50");
  });
});
