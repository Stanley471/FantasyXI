import { Asset } from "@stellar/stellar-sdk";
import type { NextFunction, Request, Response } from "express";
import {
  FinancialNotFoundError,
  financialService,
} from "../services/financial/financialService.js";
import {
  PathPaymentError,
  stellarService,
  type PathPaymentQuote,
  type StellarService,
} from "../services/financial/stellarService.js";

export interface SerializedPathPaymentAsset {
  code: string;
  issuer: string | null;
}

export interface SerializedPathPaymentQuote {
  leagueId: string;
  leagueName: string;
  sendAsset: SerializedPathPaymentAsset;
  destAsset: SerializedPathPaymentAsset;
  destAmount: string;
  sourceAmount: string;
  sendMax: string;
  exchangeRate: string | null;
  path: SerializedPathPaymentAsset[];
  slippageBps: number;
  expiresAt: number;
}

export interface PathPaymentQuoteLeague {
  leagueId: string;
  leagueName: string;
  entryFee: number;
}

export interface PathPaymentQuoteHandlerDependencies {
  getLeagueEntryFee(leagueId: string): Promise<PathPaymentQuoteLeague>;
  quoteEntryFeePathPayment(
    params: Parameters<StellarService["quoteEntryFeePathPayment"]>[0]
  ): Promise<PathPaymentQuote>;
}

export function serializePathPaymentAsset(asset: Asset): SerializedPathPaymentAsset {
  if (asset.isNative()) {
    return { code: "XLM", issuer: null };
  }
  return { code: asset.getCode(), issuer: asset.getIssuer() };
}

export function serializePathPaymentQuote(
  quote: PathPaymentQuote,
  league: Pick<PathPaymentQuoteLeague, "leagueId" | "leagueName">
): SerializedPathPaymentQuote {
  const sourceAmount = Number(quote.sourceAmount);
  const destAmount = Number(quote.destAmount);
  const exchangeRate =
    Number.isFinite(sourceAmount) && Number.isFinite(destAmount) && destAmount > 0
      ? (sourceAmount / destAmount).toFixed(7)
      : null;

  return {
    leagueId: league.leagueId,
    leagueName: league.leagueName,
    sendAsset: serializePathPaymentAsset(quote.sendAsset),
    destAsset: serializePathPaymentAsset(quote.destAsset),
    destAmount: quote.destAmount,
    sourceAmount: quote.sourceAmount,
    sendMax: quote.sendMax,
    exchangeRate,
    path: quote.path.map(serializePathPaymentAsset),
    slippageBps: quote.slippageBps,
    expiresAt: quote.expiresAt,
  };
}

function singleQueryValue(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === "string" ? value : null;
}

export function createPathPaymentQuoteHandler(deps: PathPaymentQuoteHandlerDependencies) {
  return async function quotePathPayment(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    const leagueId = String(req.params.leagueId ?? req.params.id ?? "").trim();
    if (!leagueId) {
      res.status(400).json({
        success: false,
        code: "INVALID_LEAGUE",
        message: "A valid league ID is required to quote an entry-fee swap.",
      });
      return;
    }

    const destAmountQuery = singleQueryValue(req.query.destAmount);
    if (destAmountQuery === null) {
      res.status(400).json({
        success: false,
        code: "INVALID_AMOUNT",
        message: "destAmount must be a single decimal amount.",
      });
      return;
    }

    const slippageQuery = singleQueryValue(req.query.slippageBps);
    if (
      slippageQuery === null ||
      (slippageQuery !== undefined && slippageQuery.trim() === "")
    ) {
      res.status(400).json({
        success: false,
        code: "INVALID_SLIPPAGE",
        message: "slippageBps must be an integer between 0 and 500.",
      });
      return;
    }

    const slippageBps =
      slippageQuery === undefined ? undefined : Number(slippageQuery);
    if (slippageBps !== undefined && !Number.isInteger(slippageBps)) {
      res.status(400).json({
        success: false,
        code: "INVALID_SLIPPAGE",
        message: "slippageBps must be an integer between 0 and 500.",
      });
      return;
    }

    try {
      const league = await deps.getLeagueEntryFee(leagueId);
      const destAmount =
        destAmountQuery === undefined ? String(league.entryFee) : destAmountQuery;
      const quote = await deps.quoteEntryFeePathPayment({
        sendAsset: Asset.native(),
        destAmount,
        slippageBps,
      });

      res.status(200).json({
        success: true,
        data: serializePathPaymentQuote(quote, league),
      });
    } catch (error) {
      if (error instanceof PathPaymentError) {
        const status =
          error.code === "NO_PATH" || error.code === "QUOTE_EXPIRED" ? 422 : 400;
        res.status(status).json({
          success: false,
          code: error.code,
          message: error.message,
        });
        return;
      }
      if (error instanceof FinancialNotFoundError) {
        res.status(404).json({ success: false, message: error.message });
        return;
      }
      next(error);
    }
  };
}

export const quotePathPayment = createPathPaymentQuoteHandler({
  getLeagueEntryFee: (leagueId) => financialService.getLeagueEntryFee(leagueId),
  quoteEntryFeePathPayment: (params) => stellarService.quoteEntryFeePathPayment(params),
});
