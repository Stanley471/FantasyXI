import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Asset, Keypair } from "@stellar/stellar-sdk";
import type { NextFunction, Request, Response } from "express";
import {
  createPathPaymentQuoteHandler,
  serializePathPaymentQuote,
  type PathPaymentQuoteHandlerDependencies,
} from "../controllers/pathPayment.controller.js";
import { FinancialNotFoundError } from "../services/financial/financialService.js";
import {
  PathPaymentError,
  type PathPaymentQuote,
} from "../services/financial/stellarService.js";

const USDC = new Asset("USDC", Keypair.random().publicKey());
const EURC = new Asset("EURC", Keypair.random().publicKey());

function sampleQuote(overrides: Partial<PathPaymentQuote> = {}): PathPaymentQuote {
  return {
    sendAsset: Asset.native(),
    destAsset: USDC,
    destAmount: "25.0000000",
    sourceAmount: "125.0000000",
    sendMax: "125.6250000",
    path: [EURC],
    slippageBps: 50,
    expiresAt: 1_800_000_060,
    ...overrides,
  };
}

async function invoke(
  handler: ReturnType<typeof createPathPaymentQuoteHandler>,
  request: Partial<Request>
): Promise<{ statusCode: number; body: Record<string, unknown> | null; nextError: unknown }> {
  let statusCode = 200;
  let body: Record<string, unknown> | null = null;
  let nextError: unknown = null;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: Record<string, unknown>) {
      body = payload;
      return res;
    },
  } as unknown as Response;
  const next = ((error?: unknown) => {
    nextError = error ?? null;
  }) as NextFunction;

  await handler(request as Request, res, next);
  return { statusCode, body, nextError };
}

describe("Path payment quote controller (#627)", () => {
  it("serializes XLM to USDC quotes with route and exchange rate", () => {
    const serialized = serializePathPaymentQuote(sampleQuote(), {
      leagueId: "lg_1",
      leagueName: "Premier League",
    });

    assert.equal(serialized.leagueId, "lg_1");
    assert.equal(serialized.leagueName, "Premier League");
    assert.deepEqual(serialized.sendAsset, { code: "XLM", issuer: null });
    assert.deepEqual(serialized.destAsset, { code: "USDC", issuer: USDC.getIssuer() });
    assert.deepEqual(serialized.path, [{ code: "EURC", issuer: EURC.getIssuer() }]);
    assert.equal(serialized.sourceAmount, "125.0000000");
    assert.equal(serialized.sendMax, "125.6250000");
    assert.equal(serialized.exchangeRate, "5.0000000");
    assert.equal(serialized.slippageBps, 50);
  });

  it("quotes the league entry fee in XLM and returns JSON-safe asset details", async () => {
    const captured: Array<Parameters<PathPaymentQuoteHandlerDependencies["quoteEntryFeePathPayment"]>[0]> = [];
    const handler = createPathPaymentQuoteHandler({
      getLeagueEntryFee: async () => ({
        leagueId: "lg_1",
        leagueName: "Premier League",
        entryFee: 25,
      }),
      quoteEntryFeePathPayment: async (params) => {
        captured.push(params);
        return sampleQuote();
      },
    });

    const result = await invoke(handler, {
      params: { leagueId: "lg_1" },
      query: {},
    } as Partial<Request>);

    assert.equal(result.statusCode, 200);
    assert.equal(result.nextError, null);
    assert.equal(captured[0]?.destAmount, "25");
    assert.ok(captured[0]?.sendAsset.isNative());
    assert.equal((result.body?.data as { leagueName?: string }).leagueName, "Premier League");
  });

  it("honours destAmount and slippage query overrides", async () => {
    const captured: Array<Parameters<PathPaymentQuoteHandlerDependencies["quoteEntryFeePathPayment"]>[0]> = [];
    const handler = createPathPaymentQuoteHandler({
      getLeagueEntryFee: async () => ({
        leagueId: "lg_1",
        leagueName: "Premier League",
        entryFee: 25,
      }),
      quoteEntryFeePathPayment: async (params) => {
        captured.push(params);
        return sampleQuote({ destAmount: "30.0000000", slippageBps: 100 });
      },
    });

    const result = await invoke(handler, {
      params: { leagueId: "lg_1" },
      query: { destAmount: "30", slippageBps: "100" },
    } as Partial<Request>);

    assert.equal(result.statusCode, 200);
    assert.equal(captured[0]?.destAmount, "30");
    assert.equal(captured[0]?.slippageBps, 100);
  });

  it("returns structured errors for bad slippage, missing paths, and missing leagues", async () => {
    const invalidHandler = createPathPaymentQuoteHandler({
      getLeagueEntryFee: async () => {
        throw new Error("should not be called");
      },
      quoteEntryFeePathPayment: async () => sampleQuote(),
    });
    const invalid = await invoke(invalidHandler, {
      params: { leagueId: "lg_1" },
      query: { slippageBps: "1.5" },
    } as Partial<Request>);
    assert.equal(invalid.statusCode, 400);
    assert.equal(invalid.body?.code, "INVALID_SLIPPAGE");

    const noPathHandler = createPathPaymentQuoteHandler({
      getLeagueEntryFee: async () => ({
        leagueId: "lg_1",
        leagueName: "Premier League",
        entryFee: 25,
      }),
      quoteEntryFeePathPayment: async () => {
        throw new PathPaymentError("NO_PATH", "No DEX liquidity path delivers the entry fee from this asset");
      },
    });
    const noPath = await invoke(noPathHandler, {
      params: { leagueId: "lg_1" },
      query: {},
    } as Partial<Request>);
    assert.equal(noPath.statusCode, 422);
    assert.equal(noPath.body?.code, "NO_PATH");

    const missingLeagueHandler = createPathPaymentQuoteHandler({
      getLeagueEntryFee: async () => {
        throw new FinancialNotFoundError("League with ID lg_missing was not found");
      },
      quoteEntryFeePathPayment: async () => sampleQuote(),
    });
    const missingLeague = await invoke(missingLeagueHandler, {
      params: { leagueId: "lg_missing" },
      query: {},
    } as Partial<Request>);
    assert.equal(missingLeague.statusCode, 404);
  });
});
