import {
  Account,
  Asset,
  BASE_FEE,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { getHorizonServer, stellarConfig } from "../../config/stellar.js";
import {
  LocalSecretTransactionSigner,
  type StellarTransactionSigner,
} from "./transactionSigner.js";

const STROOPS_PER_UNIT = 10_000_000n;
const MAX_TRANSACTION_OPERATIONS = 100;
const DEFAULT_TIMEOUT_SECONDS = 60;
const EXPIRY_DATA_KEYS = ["escrow_expires_at", "expires_at"] as const;

export type EscrowRecoveryErrorCode =
  | "INVALID_SOURCE_ACCOUNT"
  | "INVALID_DESTINATION_ACCOUNT"
  | "SAME_ACCOUNT"
  | "SOURCE_NOT_FOUND"
  | "DESTINATION_NOT_FOUND"
  | "EXPIRY_MISSING"
  | "INVALID_EXPIRY"
  | "ACCOUNT_NOT_EXPIRED"
  | "RECOVERY_BLOCKED"
  | "SIGNER_NOT_CONFIGURED"
  | "SIGNER_MISMATCH"
  | "SUBMISSION_FAILED"
  | "HORIZON_ERROR";

export type EscrowRecoveryBlockerCode =
  | "ACCOUNT_NOT_EXPIRED"
  | "INVALID_BALANCE"
  | "UNSUPPORTED_BALANCE"
  | "UNSUPPORTED_LIQUIDITY_POOL_SHARE"
  | "DESTINATION_TRUSTLINE_MISSING"
  | "DESTINATION_TRUSTLINE_UNAUTHORIZED"
  | "DESTINATION_TRUSTLINE_LIMIT_EXCEEDED"
  | "INVALID_OFFER"
  | "SOURCE_SPONSORING_ENTRIES"
  | "SOURCE_AUTH_IMMUTABLE"
  | "TOO_MANY_OPERATIONS"
  | "INSUFFICIENT_XLM_FOR_FEE";

export interface RecoveryBlocker {
  code: EscrowRecoveryBlockerCode;
  message: string;
  asset?: SerializedRecoveryAsset;
  offerId?: string;
}

export interface SerializedRecoveryAsset {
  type: "native" | "credit_alphanum4" | "credit_alphanum12";
  code: string;
  issuer?: string;
}

export interface RecoveryAssetAmount {
  asset: SerializedRecoveryAsset;
  amount: string;
}

export interface RecoveryTrustlineRemoval {
  asset: SerializedRecoveryAsset;
  limit: "0";
}

export interface RecoveryOfferCancellation {
  offerId: string;
  selling: SerializedRecoveryAsset;
  buying: SerializedRecoveryAsset;
  amount: string;
  price: { n: number; d: number };
}

export interface RecoveryAccountBalance {
  asset_type?: string;
  asset_code?: string;
  asset_issuer?: string;
  balance?: string;
  limit?: string;
  is_authorized?: boolean;
  liquidity_pool_id?: string;
}

export interface RecoveryAccountSigner {
  key: string;
  weight: number;
  type?: string;
}

export interface RecoveryOfferRecord {
  id: string | number;
  selling?: RecoveryAccountBalance;
  buying?: RecoveryAccountBalance;
  amount?: string;
  price_r?: { n: number; d: number };
  price?: string;
}

export interface RecoveryAccountFlags {
  auth_required?: boolean;
  auth_revocable?: boolean;
  auth_immutable?: boolean;
  auth_clawback_enabled?: boolean;
}

export interface RecoveryAccountSnapshot {
  accountId: string;
  sequence: string;
  balances: RecoveryAccountBalance[];
  data: Record<string, string>;
  signers: RecoveryAccountSigner[];
  offers: RecoveryOfferRecord[];
  numSponsoring: number;
  flags?: RecoveryAccountFlags;
}

export interface EscrowRecoveryHorizon {
  loadAccount(address: string): Promise<any>;
  submitTransaction(tx: Transaction): Promise<{ hash?: string; ledger?: number }>;
}

export interface EscrowAccountRecoveryOptions {
  horizon?: () => EscrowRecoveryHorizon;
  networkPassphrase?: string;
  signer?: StellarTransactionSigner;
  resolveKeyReference?: (sourceAccount: string) => string | Promise<string | undefined>;
  now?: () => number;
  fee?: string;
  timeoutSeconds?: number;
}

export interface InspectEscrowAccountParams {
  sourceAccount: string;
  destinationAccount: string;
  expiresAt?: Date | string | number;
}

export interface RecoverEscrowAccountParams extends InspectEscrowAccountParams {
  keyReference?: string;
}

export interface EscrowAccountRecoveryPlan {
  sourceAccount: string;
  destinationAccount: string;
  expiresAt: string;
  expiresAtUnix: number;
  nowUnix: number;
  expired: boolean;
  summary: {
    nativeBalanceXlm: string;
    sweepPaymentCount: number;
    trustlineRemovalCount: number;
    dataEntryRemovalCount: number;
    offerCancellationCount: number;
    operationCount: number;
    estimatedFeeXlm: string;
  };
  sweepPayments: RecoveryAssetAmount[];
  trustlinesToRemove: RecoveryTrustlineRemoval[];
  dataEntriesToRemove: string[];
  offersToCancel: RecoveryOfferCancellation[];
  blockers: RecoveryBlocker[];
  executable: boolean;
}

export interface EscrowAccountRecoveryResult {
  success: true;
  sourceAccount: string;
  destinationAccount: string;
  txHash: string;
  ledger?: number;
  merged: true;
  expiresAt: string;
  sweptBalances: RecoveryAssetAmount[];
  removedTrustlines: number;
  removedDataEntries: string[];
  cancelledOffers: string[];
  operationCount: number;
  estimatedFeeXlm: string;
}

export class EscrowRecoveryError extends Error {
  constructor(
    public readonly code: EscrowRecoveryErrorCode,
    message: string,
    public readonly status = 400,
    public readonly blockers?: RecoveryBlocker[],
    public readonly resultCodes?: Record<string, unknown>
  ) {
    super(message);
    this.name = "EscrowRecoveryError";
  }
}

function isNotFoundError(error: unknown): boolean {
  const candidate = error as {
    status?: number;
    name?: string;
    response?: { status?: number };
  };
  return (
    candidate?.status === 404 ||
    candidate?.response?.status === 404 ||
    candidate?.name === "NotFoundError"
  );
}

function normalizeAmount(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const [, fraction = ""] = trimmed.split(".");
  if (fraction.length > 7) return null;
  return trimmed;
}

function decimalToStroops(value: string): bigint | null {
  const normalized = normalizeAmount(value);
  if (!normalized) return null;
  const [whole, fraction = ""] = normalized.split(".");
  return BigInt(whole) * STROOPS_PER_UNIT + BigInt(fraction.padEnd(7, "0"));
}

function stroopsToAmount(stroops: bigint): string {
  const whole = stroops / STROOPS_PER_UNIT;
  const fraction = (stroops % STROOPS_PER_UNIT).toString().padStart(7, "0");
  return `${whole}.${fraction}`;
}

function parseExpiry(value: Date | string | number): number | null {
  if (value instanceof Date) {
    const milliseconds = value.getTime();
    return Number.isFinite(milliseconds) ? Math.floor(milliseconds / 1000) : null;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    return value > 10_000_000_000 ? Math.floor(value / 1000) : Math.floor(value);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const numeric = Number(trimmed);
    if (!Number.isSafeInteger(numeric) || numeric <= 0) return null;
    return numeric > 10_000_000_000 ? Math.floor(numeric / 1000) : numeric;
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : Math.floor(parsed / 1000);
}

function decodeDataValue(raw: string): string {
  const decoded = Buffer.from(raw, "base64").toString("utf8");
  return /^[\x20-\x7e]+$/.test(decoded) ? decoded : raw;
}

function accountData(raw: any): Record<string, string> {
  const source = raw?.data_attr ?? (raw?.data && typeof raw.data === "object" ? raw.data : {});
  return Object.fromEntries(
    Object.entries(source as Record<string, unknown>).map(([key, value]) => [key, String(value)])
  );
}

function accountIdOf(raw: any): string {
  if (typeof raw?.accountId === "function") return String(raw.accountId());
  return String(raw?.account_id ?? raw?.id ?? "");
}

function sequenceOf(raw: any): string {
  if (typeof raw?.sequenceNumber === "function") return String(raw.sequenceNumber());
  return String(raw?.sequence ?? "0");
}

async function loadOffers(raw: any): Promise<RecoveryOfferRecord[]> {
  if (Array.isArray(raw?.offers)) return raw.offers;
  if (typeof raw?.offers !== "function") return [];

  const offers: RecoveryOfferRecord[] = [];
  let page = await raw.offers({ limit: 200, order: "asc" });
  offers.push(...(page?.records ?? []));
  for (let guard = 0; guard < 100; guard++) {
    if (typeof page?.next !== "function") break;
    const nextPage = await page.next();
    if (!nextPage?.records?.length) break;
    offers.push(...nextPage.records);
    page = nextPage;
  }
  return offers;
}

function toAsset(assetType: string | undefined, code?: string, issuer?: string): Asset | null {
  if (assetType === "native") return Asset.native();
  if ((assetType === "credit_alphanum4" || assetType === "credit_alphanum12") && code && issuer) {
    return new Asset(code, issuer);
  }
  return null;
}

function serializeAsset(asset: Asset): SerializedRecoveryAsset {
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

function offerPrice(offer: RecoveryOfferRecord): { n: number; d: number } | null {
  if (offer.price_r) {
    const n = Number(offer.price_r.n);
    const d = Number(offer.price_r.d);
    if (Number.isInteger(n) && Number.isInteger(d) && n > 0 && d > 0) return { n, d };
  }
  const price = String(offer.price ?? "").trim();
  if (!/^\d+(\.\d+)?$/.test(price)) return null;
  const [whole, fraction = ""] = price.split(".");
  let numerator = BigInt(`${whole}${fraction}`);
  let denominator = 10n ** BigInt(fraction.length);
  while (denominator > 1n && numerator % 2n === 0n && denominator % 2n === 0n) {
    numerator /= 2n;
    denominator /= 2n;
  }
  while (denominator > 1n && numerator % 5n === 0n && denominator % 5n === 0n) {
    numerator /= 5n;
    denominator /= 5n;
  }
  if (
    numerator <= 0n ||
    numerator > 2_147_483_647n ||
    denominator > 2_147_483_647n
  ) {
    return null;
  }
  return { n: Number(numerator), d: Number(denominator) };
}

export class EscrowAccountRecoveryService {
  private readonly horizon: () => EscrowRecoveryHorizon;
  private readonly networkPassphrase: string;
  private readonly signer: StellarTransactionSigner;
  private readonly resolveKeyReference?: (sourceAccount: string) => string | Promise<string | undefined>;
  private readonly now: () => number;
  private readonly fee: string;
  private readonly feePerOperationStroops: bigint;
  private readonly timeoutSeconds: number;

  constructor(options: EscrowAccountRecoveryOptions = {}) {
    this.horizon = options.horizon ?? (() => getHorizonServer());
    this.networkPassphrase = options.networkPassphrase ?? stellarConfig.networkPassphrase;
    this.signer = options.signer ?? new LocalSecretTransactionSigner();
    this.resolveKeyReference = options.resolveKeyReference;
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
    this.fee = options.fee ?? BASE_FEE;
    if (!/^\d+$/.test(this.fee) || BigInt(this.fee) <= 0n) {
      throw new Error("Recovery transaction fee must be a positive integer in stroops");
    }
    this.feePerOperationStroops = BigInt(this.fee);
    this.timeoutSeconds = options.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
  }

  public async inspect(params: InspectEscrowAccountParams): Promise<EscrowAccountRecoveryPlan> {
    const sourceAccount = this.validateAccountPair(params.sourceAccount, params.destinationAccount);
    const source = await this.loadAccount(sourceAccount, "SOURCE_NOT_FOUND");
    const destination = await this.loadAccount(
      params.destinationAccount,
      "DESTINATION_NOT_FOUND"
    );
    return this.buildPlan(source, destination, params.expiresAt);
  }

  public async recover(params: RecoverEscrowAccountParams): Promise<EscrowAccountRecoveryResult> {
    const sourceAccount = this.validateAccountPair(params.sourceAccount, params.destinationAccount);
    const source = await this.loadAccount(sourceAccount, "SOURCE_NOT_FOUND");
    const destination = await this.loadAccount(
      params.destinationAccount,
      "DESTINATION_NOT_FOUND"
    );
    const plan = this.buildPlan(source, destination, params.expiresAt);

    if (!plan.expired) {
      throw new EscrowRecoveryError(
        "ACCOUNT_NOT_EXPIRED",
        `Escrow account ${sourceAccount} cannot be recovered before ${plan.expiresAt}`,
        409,
        plan.blockers
      );
    }
    if (plan.blockers.length > 0) {
      throw new EscrowRecoveryError(
        "RECOVERY_BLOCKED",
        "Recovery transaction cannot be built until all blockers are resolved",
        409,
        plan.blockers
      );
    }

    const keyReference = (
      params.keyReference ??
      (await this.resolveKeyReference?.(sourceAccount)) ??
      process.env.ESCROW_RECOVERY_SIGNER_SECRET ??
      process.env.ESCROW_RECOVERY_SIGNER_REFERENCE
    )?.trim();
    if (!keyReference) {
      throw new EscrowRecoveryError(
        "SIGNER_NOT_CONFIGURED",
        "A recovery signer key reference is required to submit the merge transaction",
        503
      );
    }

    const signerPublicKey = await this.signer.publicKey(keyReference);
    if (
      signerPublicKey !== sourceAccount &&
      !source.signers.some((signer) => signer.key === signerPublicKey && signer.weight > 0)
    ) {
      throw new EscrowRecoveryError(
        "SIGNER_MISMATCH",
        "The configured recovery signer is not an authorized signer for the source account",
        403
      );
    }

    const transaction = this.buildTransaction(source, plan, destination.accountId);
    await this.signer.sign(transaction, keyReference);

    try {
      const response = await this.horizon().submitTransaction(transaction);
      return {
        success: true,
        sourceAccount,
        destinationAccount: destination.accountId,
        txHash: response.hash ?? Buffer.from(transaction.hash()).toString("hex"),
        ledger: response.ledger,
        merged: true,
        expiresAt: plan.expiresAt,
        sweptBalances: plan.sweepPayments,
        removedTrustlines: plan.trustlinesToRemove.length,
        removedDataEntries: plan.dataEntriesToRemove,
        cancelledOffers: plan.offersToCancel.map((offer) => offer.offerId),
        operationCount: transaction.operations.length,
        estimatedFeeXlm: plan.summary.estimatedFeeXlm,
      };
    } catch (error) {
      const resultCodes = (error as {
        response?: {
          data?: {
            extras?: { result_codes?: Record<string, unknown> };
          };
        };
      })?.response?.data?.extras?.result_codes;
      throw new EscrowRecoveryError(
        "SUBMISSION_FAILED",
        `Recovery transaction was rejected: ${(error as Error).message}`,
        502,
        undefined,
        resultCodes
      );
    }
  }

  private validateAccountPair(sourceAccount: string, destinationAccount: string): string {
    if (typeof sourceAccount !== "string" || !StrKey.isValidEd25519PublicKey(sourceAccount)) {
      throw new EscrowRecoveryError(
        "INVALID_SOURCE_ACCOUNT",
        "sourceAccount must be a valid Stellar public key",
        400
      );
    }
    if (
      typeof destinationAccount !== "string" ||
      !StrKey.isValidEd25519PublicKey(destinationAccount)
    ) {
      throw new EscrowRecoveryError(
        "INVALID_DESTINATION_ACCOUNT",
        "destinationAccount must be a valid Stellar public key",
        400
      );
    }
    if (sourceAccount === destinationAccount) {
      throw new EscrowRecoveryError(
        "SAME_ACCOUNT",
        "sourceAccount and destinationAccount must be different accounts",
        400
      );
    }
    return sourceAccount;
  }

  private async loadAccount(
    address: string,
    notFoundCode: "SOURCE_NOT_FOUND" | "DESTINATION_NOT_FOUND"
  ): Promise<RecoveryAccountSnapshot> {
    try {
      const raw = await this.horizon().loadAccount(address);
      return {
        accountId: accountIdOf(raw) || address,
        sequence: sequenceOf(raw),
        balances: Array.isArray(raw?.balances) ? raw.balances : [],
        data: accountData(raw),
        signers: Array.isArray(raw?.signers) ? raw.signers : [],
        offers: await loadOffers(raw),
        numSponsoring: Number(raw?.num_sponsoring ?? 0),
        flags: raw?.flags && typeof raw.flags === "object"
          ? {
              auth_required: Boolean(raw.flags.auth_required),
              auth_revocable: Boolean(raw.flags.auth_revocable),
              auth_immutable: Boolean(raw.flags.auth_immutable),
              auth_clawback_enabled: Boolean(raw.flags.auth_clawback_enabled),
            }
          : undefined,
      };
    } catch (error) {
      if (isNotFoundError(error)) {
        throw new EscrowRecoveryError(
          notFoundCode,
          `Stellar account ${address} was not found on Horizon`,
          404
        );
      }
      throw new EscrowRecoveryError(
        "HORIZON_ERROR",
        `Unable to load Stellar account ${address}: ${(error as Error).message}`,
        502
      );
    }
  }

  private resolveExpiry(
    source: RecoveryAccountSnapshot,
    explicit?: Date | string | number
  ): number {
    if (explicit !== undefined) {
      const parsed = parseExpiry(explicit);
      if (parsed === null) {
        throw new EscrowRecoveryError(
          "INVALID_EXPIRY",
          "expiresAt must be a valid ISO timestamp or Unix timestamp",
          400
        );
      }
      return parsed;
    }

    for (const key of EXPIRY_DATA_KEYS) {
      if (!(key in source.data)) continue;
      const parsed = parseExpiry(decodeDataValue(source.data[key]));
      if (parsed === null) {
        throw new EscrowRecoveryError(
          "INVALID_EXPIRY",
          `Account data entry ${key} does not contain a valid expiry timestamp`,
          400
        );
      }
      return parsed;
    }

    throw new EscrowRecoveryError(
      "EXPIRY_MISSING",
      "No expiresAt value was provided and the source account has no escrow expiry data entry",
      400
    );
  }

  private buildPlan(
    source: RecoveryAccountSnapshot,
    destination: RecoveryAccountSnapshot,
    explicitExpiry?: Date | string | number
  ): EscrowAccountRecoveryPlan {
    const expiresAtUnix = this.resolveExpiry(source, explicitExpiry);
    const nowUnix = Math.floor(this.now());
    const expired = nowUnix >= expiresAtUnix;
    const blockers: RecoveryBlocker[] = [];
    const sweepPayments: RecoveryAssetAmount[] = [];
    const trustlinesToRemove: RecoveryTrustlineRemoval[] = [];
    const dataEntriesToRemove = Object.keys(source.data);
    const offersToCancel: RecoveryOfferCancellation[] = [];
    let nativeBalanceStroops = 0n;

    if (!expired) {
      blockers.push({
        code: "ACCOUNT_NOT_EXPIRED",
        message: `Escrow account does not expire until ${new Date(expiresAtUnix * 1000).toISOString()}`,
      });
    }

    for (const balance of source.balances) {
      if (balance.asset_type === "native") {
        const parsed = decimalToStroops(balance.balance ?? "0");
        if (parsed === null) {
          blockers.push({
            code: "INVALID_BALANCE",
            message: "Native XLM balance is not a valid Stellar amount",
          });
        } else {
          nativeBalanceStroops = parsed;
        }
        continue;
      }

      if (balance.asset_type === "liquidity_pool_shares") {
        const amount = decimalToStroops(balance.balance ?? "0");
        const poolLabel = balance.liquidity_pool_id ? ` (${balance.liquidity_pool_id})` : "";
        blockers.push({
          code: "UNSUPPORTED_LIQUIDITY_POOL_SHARE",
          message:
            amount === null || amount > 0n
              ? `Account holds liquidity pool shares${poolLabel} that must be redeemed before merge`
              : `Account has a zero balance liquidity pool share trustline${poolLabel} that must be removed before merge`,
          asset: {
            type: "credit_alphanum4",
            code: "LP",
            issuer: balance.liquidity_pool_id,
          },
        });
        continue;
      }

      if (balance.asset_type !== "credit_alphanum4" && balance.asset_type !== "credit_alphanum12") {
        const amount = decimalToStroops(balance.balance ?? "0") ?? 1n;
        if (amount > 0n) {
          blockers.push({
            code: "UNSUPPORTED_BALANCE",
            message: `Unsupported balance type ${balance.asset_type ?? "unknown"} cannot be swept safely`,
          });
        }
        continue;
      }

      if (!balance.asset_code || !balance.asset_issuer) {
        blockers.push({
          code: "INVALID_BALANCE",
          message: "Credit asset balance is missing its asset code or issuer",
        });
        continue;
      }

      const asset = new Asset(balance.asset_code, balance.asset_issuer);
      const serialized = serializeAsset(asset);
      const amount = decimalToStroops(balance.balance ?? "0");
      if (amount === null) {
        blockers.push({
          code: "INVALID_BALANCE",
          message: `Balance for ${balance.asset_code} is not a valid Stellar amount`,
          asset: serialized,
        });
        continue;
      }

      if (amount > 0n) {
        const destinationLine = destination.balances.find(
          (line) =>
            line.asset_type !== "native" &&
            line.asset_code === asset.getCode() &&
            line.asset_issuer === asset.getIssuer()
        );
        if (!destinationLine) {
          blockers.push({
            code: "DESTINATION_TRUSTLINE_MISSING",
            message: `Destination account has no trustline for ${asset.getCode()}`,
            asset: serialized,
          });
        } else {
          if (destinationLine.is_authorized === false) {
            blockers.push({
              code: "DESTINATION_TRUSTLINE_UNAUTHORIZED",
              message: `Destination trustline for ${asset.getCode()} is not authorized`,
              asset: serialized,
            });
          }
          const limit = decimalToStroops(destinationLine.limit ?? "");
          const destinationBalance = decimalToStroops(destinationLine.balance ?? "0");
          if (limit !== null && destinationBalance !== null && destinationBalance + amount > limit) {
            blockers.push({
              code: "DESTINATION_TRUSTLINE_LIMIT_EXCEEDED",
              message: `Destination trustline limit for ${asset.getCode()} cannot hold the swept balance`,
              asset: serialized,
            });
          }
        }
        sweepPayments.push({
          asset: serialized,
          amount: normalizeAmount(balance.balance) ?? balance.balance ?? "0",
        });
      }

      trustlinesToRemove.push({ asset: serialized, limit: "0" });
    }

    if (source.numSponsoring > 0) {
      blockers.push({
        code: "SOURCE_SPONSORING_ENTRIES",
        message: "Source account is sponsoring reserves that must be ended before merge",
      });
    }
    if (source.flags?.auth_immutable) {
      blockers.push({
        code: "SOURCE_AUTH_IMMUTABLE",
        message: "Source account has the AUTH_IMMUTABLE flag set and cannot be merged",
      });
    }

    for (const offer of source.offers) {
      const selling = toAsset(
        offer.selling?.asset_type,
        offer.selling?.asset_code,
        offer.selling?.asset_issuer
      );
      const buying = toAsset(
        offer.buying?.asset_type,
        offer.buying?.asset_code,
        offer.buying?.asset_issuer
      );
      const price = offerPrice(offer);
      const offerId = String(offer.id);
      if (!/^\d+$/.test(offerId) || !selling || !buying || !price) {
        blockers.push({
          code: "INVALID_OFFER",
          message: `Offer ${offerId} has malformed asset or price data`,
          offerId,
        });
        continue;
      }
      offersToCancel.push({
        offerId,
        selling: serializeAsset(selling),
        buying: serializeAsset(buying),
        amount: String(offer.amount ?? "0"),
        price,
      });
    }

    const operationCount =
      sweepPayments.length +
      trustlinesToRemove.length +
      dataEntriesToRemove.length +
      offersToCancel.length +
      1;
    if (operationCount > MAX_TRANSACTION_OPERATIONS) {
      blockers.push({
        code: "TOO_MANY_OPERATIONS",
        message: `Recovery requires ${operationCount} operations but Stellar allows at most ${MAX_TRANSACTION_OPERATIONS} per transaction`,
      });
    }

    const estimatedFeeStroops = this.feePerOperationStroops * BigInt(operationCount);
    if (nativeBalanceStroops < estimatedFeeStroops) {
      blockers.push({
        code: "INSUFFICIENT_XLM_FOR_FEE",
        message: "Source account does not hold enough XLM to pay the recovery transaction fee",
      });
    }

    return {
      sourceAccount: source.accountId,
      destinationAccount: destination.accountId,
      expiresAt: new Date(expiresAtUnix * 1000).toISOString(),
      expiresAtUnix,
      nowUnix,
      expired,
      summary: {
        nativeBalanceXlm: stroopsToAmount(nativeBalanceStroops),
        sweepPaymentCount: sweepPayments.length,
        trustlineRemovalCount: trustlinesToRemove.length,
        dataEntryRemovalCount: dataEntriesToRemove.length,
        offerCancellationCount: offersToCancel.length,
        operationCount,
        estimatedFeeXlm: stroopsToAmount(estimatedFeeStroops),
      },
      sweepPayments,
      trustlinesToRemove,
      dataEntriesToRemove,
      offersToCancel,
      blockers,
      executable: expired && blockers.length === 0,
    };
  }

  private buildTransaction(
    source: RecoveryAccountSnapshot,
    plan: EscrowAccountRecoveryPlan,
    destinationAccount: string
  ): Transaction {
    const builder = new TransactionBuilder(new Account(source.accountId, source.sequence), {
      fee: this.fee,
      networkPassphrase: this.networkPassphrase,
    });

    for (const payment of plan.sweepPayments) {
      builder.addOperation(
        Operation.payment({
          destination: destinationAccount,
          asset: toAsset(payment.asset.type, payment.asset.code, payment.asset.issuer)!,
          amount: payment.amount,
        })
      );
    }

    for (const trustline of plan.trustlinesToRemove) {
      builder.addOperation(
        Operation.changeTrust({
          asset: toAsset(trustline.asset.type, trustline.asset.code, trustline.asset.issuer)!,
          limit: "0",
        })
      );
    }

    for (const name of plan.dataEntriesToRemove) {
      builder.addOperation(Operation.manageData({ name, value: null }));
    }

    for (const offer of plan.offersToCancel) {
      builder.addOperation(
        Operation.manageSellOffer({
          selling: toAsset(offer.selling.type, offer.selling.code, offer.selling.issuer)!,
          buying: toAsset(offer.buying.type, offer.buying.code, offer.buying.issuer)!,
          amount: "0",
          price: offer.price,
          offerId: offer.offerId,
        })
      );
    }

    builder.addOperation(Operation.accountMerge({ destination: destinationAccount }));
    return builder.setTimeout(this.timeoutSeconds).build();
  }
}

export const escrowAccountRecoveryService = new EscrowAccountRecoveryService();
