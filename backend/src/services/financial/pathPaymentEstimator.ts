import { Asset } from "@stellar/stellar-sdk";
import { prisma } from "../../config/db.js";
import {
  PATH_PAYMENT_QUOTE_TTL_SECONDS,
  PathPaymentError,
  StellarService,
  stellarService,
  type PathPaymentErrorCode,
  type PathPaymentQuote,
} from "./stellarService.js";

const STROOPS_PER_UNIT = 10_000_000n;

export type PathPaymentEstimateErrorCode =
  | "INVALID_LEAGUE_ID"
  | "LEAGUE_NOT_FOUND"
  | "LEAGUE_NOT_ACCEPTING_ENTRY"
  | "INVALID_ENTRY_FEE"
  | PathPaymentErrorCode;

export class PathPaymentEstimateError extends Error {
  constructor(
    public readonly code: PathPaymentEstimateErrorCode,
    message: string
  ) {
    super(message);
    this.name = "PathPaymentEstimateError";
  }
}

export interface LeagueEntryRecord {
  id: string;
  name?: string | null;
  entryFee: unknown;
  status?: string | null;
}

export type LeagueEntryLookup = (leagueId: string) => Promise<LeagueEntryRecord | null>;

export interface EstimateLeagueEntryPathPaymentParams {
  leagueId: string;
  /** Slippage tolerance in basis points. Defaults to the StellarService policy. */
  slippageBps?: number;
  /** Unix seconds, injectable for deterministic tests. */
  now?: number;
}

export interface PathPaymentEstimatorDeps {
  stellar?: Pick<StellarService, "quoteEntryFeePathPayment">;
  findLeague?: LeagueEntryLookup;
}

export interface SerializedStellarAsset {
  type: "native" | "credit_alphanum4" | "credit_alphanum12";
  code: string;
  issuer?: string;
}

export interface LeagueEntryPathPaymentEstimate {
  leagueId: string;
  leagueName: string | null;
  leagueStatus: string | null;
  entryFeeUsdc: string;
  sendAsset: SerializedStellarAsset;
  destAsset: SerializedStellarAsset;
  /** XLM required by the cheapest Horizon strict-receive path at quote time. */
  sourceAmountXlm: string;
  /** Hard XLM cap after applying slippage; pass as sendMax when building the envelope. */
  sendMaxXlm: string;
  /** Exact USDC amount delivered to the league entry destination. */
  destAmountUsdc: string;
  slippageBps: number;
  effectiveRate: {
    xlmPerUsdc: string;
    usdcPerXlm: string;
  };
  path: SerializedStellarAsset[];
  quoteExpiresAt: number;
  expiresAtIso: string;
  quoteTtlSeconds: number;
}

function normalizeDecimalAmount(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const raw = String(value);
  const trimmed = raw.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const [whole, fraction = ""] = trimmed.split(".");
  if (fraction.length > 7) return null;
  return `${whole}.${fraction.padEnd(7, "0")}`;
}

function amountToStroops(amount: string): bigint {
  const normalized = normalizeDecimalAmount(amount);
  if (!normalized) {
    throw new PathPaymentEstimateError("INVALID_AMOUNT", `Invalid amount: ${amount}`);
  }
  const [whole, fraction] = normalized.split(".");
  return BigInt(whole) * STROOPS_PER_UNIT + BigInt(fraction);
}

function stroopsToAmount(stroops: bigint): string {
  const fraction = (stroops % STROOPS_PER_UNIT).toString().padStart(7, "0");
  return `${stroops / STROOPS_PER_UNIT}.${fraction}`;
}

function formatRate(numeratorStroops: bigint, denominatorStroops: bigint): string {
  if (denominatorStroops <= 0n) {
    throw new PathPaymentEstimateError("INVALID_AMOUNT", "Path payment rate has a zero denominator");
  }
  return stroopsToAmount((numeratorStroops * STROOPS_PER_UNIT) / denominatorStroops);
}

function serializeAsset(asset: Asset): SerializedStellarAsset {
  if (asset.isNative()) {
    return { type: "native", code: "XLM" };
  }
  const code = asset.getCode();
  return {
    type: code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12",
    code,
    issuer: asset.getIssuer(),
  };
}

async function defaultLeagueLookup(leagueId: string): Promise<LeagueEntryRecord | null> {
  const league = await prisma.league.findUnique({
    where: { id: leagueId },
    select: { id: true, name: true, entryFee: true, status: true },
  });
  return (league as LeagueEntryRecord | null) ?? null;
}

function buildEstimate(
  league: LeagueEntryRecord,
  entryFeeUsdc: string,
  quote: PathPaymentQuote
): LeagueEntryPathPaymentEstimate {
  const sourceStroops = amountToStroops(quote.sourceAmount);
  const destStroops = amountToStroops(quote.destAmount);
  if (sourceStroops <= 0n || destStroops <= 0n) {
    throw new PathPaymentEstimateError("INVALID_AMOUNT", "Path payment quote must be positive");
  }

  return {
    leagueId: league.id,
    leagueName: league.name ?? null,
    leagueStatus: league.status ?? null,
    entryFeeUsdc,
    sendAsset: serializeAsset(quote.sendAsset),
    destAsset: serializeAsset(quote.destAsset),
    sourceAmountXlm: quote.sourceAmount,
    sendMaxXlm: quote.sendMax,
    destAmountUsdc: quote.destAmount,
    slippageBps: quote.slippageBps,
    effectiveRate: {
      xlmPerUsdc: formatRate(sourceStroops, destStroops),
      usdcPerXlm: formatRate(destStroops, sourceStroops),
    },
    path: quote.path.map(serializeAsset),
    quoteExpiresAt: quote.expiresAt,
    expiresAtIso: new Date(quote.expiresAt * 1000).toISOString(),
    quoteTtlSeconds: PATH_PAYMENT_QUOTE_TTL_SECONDS,
  };
}

/**
 * Estimates the XLM cost of paying a league's USDC entry fee through Horizon
 * strict-receive path finding. Returns the cheapest path, the slippage-capped
 * send maximum, effective rate, path hops, and quote expiry.
 */
export async function estimateLeagueEntryPathPayment(
  params: EstimateLeagueEntryPathPaymentParams,
  deps: PathPaymentEstimatorDeps = {}
): Promise<LeagueEntryPathPaymentEstimate> {
  const leagueId = typeof params.leagueId === "string" ? params.leagueId.trim() : "";
  if (!leagueId) {
    throw new PathPaymentEstimateError("INVALID_LEAGUE_ID", "A valid leagueId is required");
  }

  const findLeague = deps.findLeague ?? defaultLeagueLookup;
  const league = await findLeague(leagueId);
  if (!league) {
    throw new PathPaymentEstimateError(
      "LEAGUE_NOT_FOUND",
      `League with ID ${leagueId} was not found`
    );
  }
  if (league.status && league.status !== "UPCOMING") {
    throw new PathPaymentEstimateError(
      "LEAGUE_NOT_ACCEPTING_ENTRY",
      `League ${leagueId} is in ${league.status} status and does not accept entry payments`
    );
  }

  const entryFeeUsdc = normalizeDecimalAmount(league.entryFee);
  if (!entryFeeUsdc || amountToStroops(entryFeeUsdc) <= 0n) {
    throw new PathPaymentEstimateError(
      "INVALID_ENTRY_FEE",
      "League entry fee must be a positive USDC amount with at most 7 decimals"
    );
  }

  const stellar = deps.stellar ?? stellarService;
  const now = params.now ?? Math.floor(Date.now() / 1000);
  let quote: PathPaymentQuote;
  try {
    quote = await stellar.quoteEntryFeePathPayment({
      sendAsset: Asset.native(),
      destAmount: entryFeeUsdc,
      destAsset: StellarService.entryFeeAsset(),
      slippageBps: params.slippageBps,
      now,
    });
  } catch (error) {
    if (error instanceof PathPaymentError) {
      throw new PathPaymentEstimateError(error.code, error.message);
    }
    throw error;
  }

  return buildEstimate(league, entryFeeUsdc, quote);
}
