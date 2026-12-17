import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response, NextFunction } from "express";
import { Asset, Keypair } from "@stellar/stellar-sdk";
import {
  estimateLeagueEntryPathPayment,
  PathPaymentEstimateError,
  type LeagueEntryRecord,
} from "../services/financial/pathPaymentEstimator.js";
import {
  PATH_PAYMENT_QUOTE_TTL_SECONDS,
  PathPaymentError,
  StellarService,
  type PathPaymentQuote,
} from "../services/financial/stellarService.js";
import { estimateLeagueEntryPathPaymentHandler } from "../controllers/financial.controller.js";

const NOW = 1_800_000_000;
const USDC = new Asset("USDC", Keypair.random().publicKey());
const EURC = new Asset("EURC", Keypair.random().publicKey());
const XLM = Asset.native();

const LEAGUE: LeagueEntryRecord = {
  id: "league-1",
  name: "Premier League",
  entryFee: { toString: () => "25" },
  status: "UPCOMING",
};

const QUOTE: PathPaymentQuote = {
  sendAsset: XLM,
  destAsset: USDC,
  destAmount: "25.0000000",
  sourceAmount: "125.0000000",
  sendMax: "125.6250000",
  path: [EURC],
  slippageBps: 50,
  expiresAt: NOW + PATH_PAYMENT_QUOTE_TTL_SECONDS,
};

function mockStellar(
  quote: PathPaymentQuote = QUOTE,
  failure?: Error
): { calls: any[]; stellar: Pick<StellarService, "quoteEntryFeePathPayment"> } {
  const calls: any[] = [];
  const stellar = {
    quoteEntryFeePathPayment: async (params: any) => {
      calls.push(params);
      if (failure) throw failure;
      return quote;
    },
  } as unknown as Pick<StellarService, "quoteEntryFeePathPayment">;
  return { calls, stellar };
}

describe("estimateLeagueEntryPathPayment", () => {
  it("estimates the cheapest XLM to USDC route for a league entry fee", async () => {
    const { calls, stellar } = mockStellar();
    const estimate = await estimateLeagueEntryPathPayment(
      { leagueId: "league-1", slippageBps: 50, now: NOW },
      { stellar, findLeague: async () => LEAGUE }
    );

    assert.equal(calls.length, 1);
    assert.equal(calls[0].sendAsset.isNative(), true);
    assert.ok(calls[0].destAsset.equals(USDC));
    assert.equal(calls[0].destAmount, "25.0000000");
    assert.equal(calls[0].slippageBps, 50);
    assert.equal(calls[0].now, NOW);

    assert.equal(estimate.leagueId, "league-1");
    assert.equal(estimate.leagueName, "Premier League");
    assert.equal(estimate.leagueStatus, "UPCOMING");
    assert.equal(estimate.entryFeeUsdc, "25.0000000");
    assert.deepEqual(estimate.sendAsset, { type: "native", code: "XLM" });
    assert.deepEqual(estimate.destAsset, {
      type: "credit_alphanum4",
      code: "USDC",
      issuer: USDC.getIssuer(),
    });
    assert.equal(estimate.sourceAmountXlm, "125.0000000");
    assert.equal(estimate.sendMaxXlm, "125.6250000");
    assert.equal(estimate.destAmountUsdc, "25.0000000");
    assert.equal(estimate.effectiveRate.xlmPerUsdc, "5.0000000");
    assert.equal(estimate.effectiveRate.usdcPerXlm, "0.2000000");
    assert.deepEqual(estimate.path, [
      { type: "credit_alphanum4", code: "EURC", issuer: EURC.getIssuer() },
    ]);
    assert.equal(estimate.quoteExpiresAt, NOW + PATH_PAYMENT_QUOTE_TTL_SECONDS);
    assert.equal(estimate.expiresAtIso, new Date((NOW + PATH_PAYMENT_QUOTE_TTL_SECONDS) * 1000).toISOString());
    assert.equal(estimate.quoteTtlSeconds, PATH_PAYMENT_QUOTE_TTL_SECONDS);
  });

  it("normalizes decimal entry fees and omits status when not provided", async () => {
    const { calls, stellar } = mockStellar();
    const estimate = await estimateLeagueEntryPathPayment(
      { leagueId: "league-2", now: NOW },
      {
        stellar,
        findLeague: async () => ({ id: "league-2", name: null, entryFee: "25.5" }),
      }
    );

    assert.equal(calls[0].destAmount, "25.5000000");
    assert.equal(estimate.leagueStatus, null);
    assert.equal(estimate.leagueName, null);
  });

  it("maps Horizon and validation failures to estimator error codes", async () => {
    const { stellar } = mockStellar(
      QUOTE,
      new PathPaymentError("NO_PATH", "No DEX liquidity path delivers the entry fee")
    );
    await assert.rejects(
      estimateLeagueEntryPathPayment(
        { leagueId: "league-1", now: NOW },
        { stellar, findLeague: async () => LEAGUE }
      ),
      (error: unknown) =>
        error instanceof PathPaymentEstimateError && error.code === "NO_PATH"
    );

    const cases: Array<[string, LeagueEntryRecord | null, string]> = [
      ["league-1", null, "LEAGUE_NOT_FOUND"],
      ["", LEAGUE, "INVALID_LEAGUE_ID"],
      ["league-1", { ...LEAGUE, entryFee: "0" }, "INVALID_ENTRY_FEE"],
      ["league-1", { ...LEAGUE, entryFee: "abc" }, "INVALID_ENTRY_FEE"],
      ["league-1", { ...LEAGUE, status: "SETTLED" }, "LEAGUE_NOT_ACCEPTING_ENTRY"],
    ];
    const ok = mockStellar();
    for (const [leagueId, league, code] of cases) {
      await assert.rejects(
        estimateLeagueEntryPathPayment(
          { leagueId, now: NOW },
          { stellar: ok.stellar, findLeague: async () => league }
        ),
        (error: unknown) =>
          error instanceof PathPaymentEstimateError && error.code === code
      );
    }
    assert.equal(ok.calls.length, 0);
  });
});

function createMockReqRes(options: {
  user?: { id: string; email: string; username: string };
  query?: Record<string, unknown>;
}) {
  let statusCode = 200;
  let jsonResponse: any = null;
  let nextError: any = null;
  const req = {
    user: options.user,
    params: {},
    query: options.query ?? {},
    body: {},
  } as unknown as Request;
  const res = {
    status: (code: number) => {
      statusCode = code;
      return res;
    },
    json: (payload: any) => {
      jsonResponse = payload;
      return res;
    },
  } as unknown as Response;
  const next: NextFunction = (error?: any) => {
    nextError = error;
  };
  return {
    req,
    res,
    next,
    getStatusCode: () => statusCode,
    getJsonResponse: () => jsonResponse,
    getNextError: () => nextError,
  };
}

describe("estimateLeagueEntryPathPaymentHandler", () => {
  it("rejects unauthenticated requests", async () => {
    const { req, res, next, getStatusCode } = createMockReqRes({ user: undefined });
    await estimateLeagueEntryPathPaymentHandler(req, res, next);
    assert.equal(getStatusCode(), 401);
  });

  it("validates leagueId and slippageBps query parameters", async () => {
    const user = { id: "user-1", email: "user@example.com", username: "user" };
    const missing = createMockReqRes({ user, query: {} });
    await estimateLeagueEntryPathPaymentHandler(missing.req, missing.res, missing.next);
    assert.equal(missing.getStatusCode(), 400);

    for (const slippageBps of ["abc", "1.5", ""]) {
      const invalid = createMockReqRes({ user, query: { leagueId: "league-1", slippageBps } });
      await estimateLeagueEntryPathPaymentHandler(invalid.req, invalid.res, invalid.next);
      assert.equal(invalid.getStatusCode(), 400);
    }
  });
});
