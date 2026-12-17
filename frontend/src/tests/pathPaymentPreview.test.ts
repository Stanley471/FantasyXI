import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  formatExchangeRate,
  formatQuoteCountdown,
  formatSlippageBps,
  formatStellarAmount,
  formatSwapRoute,
  getQuoteSecondsRemaining,
} from "../lib/stellar/pathPaymentPreview";

describe("XLM to USDC path-payment preview helpers (#627)", () => {
  it("formats Stellar amounts with two to seven decimal places", () => {
    assert.equal(formatStellarAmount("25.0000000"), "25.00");
    assert.equal(formatStellarAmount("125.0000001"), "125.0000001");
    assert.equal(formatStellarAmount("1234.5"), "1,234.50");
  });

  it("formats slippage, rate, and multi-hop route labels", () => {
    assert.equal(formatSlippageBps(50), "0.5%");
    assert.equal(formatSlippageBps(100), "1%");
    assert.equal(formatExchangeRate("125.0000000", "25.0000000"), "5 XLM per USDC");
    assert.equal(
      formatSwapRoute(
        { code: "XLM", issuer: null },
        [{ code: "EURC", issuer: "GEURCISSUER" }],
        { code: "USDC", issuer: "GUSDCISSUER" }
      ),
      "XLM -> EURC -> USDC"
    );
  });

  it("tracks and formats quote expiry for stale quote handling", () => {
    assert.equal(getQuoteSecondsRemaining(1060, 1000), 60);
    assert.equal(getQuoteSecondsRemaining(1000, 1005), 0);
    assert.equal(formatQuoteCountdown(null), "Checking quote expiry");
    assert.equal(formatQuoteCountdown(45), "Quote valid for 45s");
    assert.equal(formatQuoteCountdown(60), "Quote valid for 1m 00s");
    assert.equal(formatQuoteCountdown(0), "Quote expired");
  });
});
