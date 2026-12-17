import { StrKey } from "@stellar/stellar-sdk";
import { prisma } from "../../config/db.js";
import {
  resolveSep24Config,
  type Sep24Config,
  type Sep24TransactionKind,
} from "../../config/sep24.js";

export type { Sep24TransactionKind } from "../../config/sep24.js";

export type Sep24ErrorCode =
  | "SEP24_DISABLED"
  | "SEP24_NOT_CONFIGURED"
  | "SEP24_INVALID_CONFIG"
  | "SEP24_VALIDATION"
  | "SEP24_NOT_FOUND"
  | "SEP24_FORBIDDEN"
  | "SEP24_CONFLICT"
  | "SEP24_UNSUPPORTED_ASSET"
  | "SEP24_AUTH_REQUIRED"
  | "SEP24_ANCHOR_REJECTED"
  | "SEP24_ANCHOR_NOT_FOUND"
  | "SEP24_ANCHOR_RATE_LIMITED"
  | "SEP24_ANCHOR_UNAVAILABLE"
  | "SEP24_ANCHOR_TIMEOUT"
  | "SEP24_INVALID_RESPONSE"
  | "SEP24_INVALID_URL";

export class Sep24Error extends Error {
  constructor(
    public readonly code: Sep24ErrorCode,
    message: string,
    public readonly statusCode: number = 502,
    public readonly retryable: boolean = false
  ) {
    super(message);
    this.name = "Sep24Error";
  }
}

export interface Sep24AssetInfo {
  code: string;
  issuer: string;
  enabled: boolean;
  authenticationRequired: boolean;
  minAmount: number | null;
  maxAmount: number | null;
  feeFixed: number | null;
  feePercent: number | null;
  fields: Record<string, unknown>;
}

export interface Sep24Info {
  anchorUrl: string;
  homeDomain: string | null;
  assetCode: string;
  assetIssuer: string;
  deposit: Sep24AssetInfo | null;
  withdraw: Sep24AssetInfo | null;
  pollIntervalMs: number;
}

export interface Sep24SessionView {
  id: string;
  anchorTransactionId: string;
  kind: Sep24TransactionKind;
  assetCode: string;
  assetIssuer: string;
  amount: string;
  account: string;
  interactiveUrl: string;
  moreInfoUrl: string | null;
  status: string;
  stellarTransactionId: string | null;
  externalTransactionId: string | null;
  message: string | null;
  lastPolledAt: string | null;
  completedAt: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSep24SessionInput {
  userId: string;
  kind: Sep24TransactionKind;
  amount: string | number;
  account?: string;
  assetCode?: string;
  assetIssuer?: string;
  lang?: string;
}

export interface Sep24ServiceOptions {
  config?: Partial<Sep24Config>;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

interface RuntimeSep24Config extends Sep24Config {
  anchorBaseUrl: string;
  allowedOriginSet: Set<string>;
  allowInsecureLocalhost: boolean;
}

interface AnchorRequestResult {
  ok: boolean;
  status: number;
  payload: unknown;
  parseFailed: boolean;
}

const TERMINAL_STATUSES = new Set(["completed", "refunded", "expired", "error"]);
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const STELLAR_PUBLIC_KEY_PATTERN = /^G[A-Z2-7]{55}$/;
const STELLAR_TX_HASH_PATTERN = /^[0-9a-fA-F]{64}$/;
const ANCHOR_STATUS_PATTERN = /^[a-z][a-z0-9_]{0,49}$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finiteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function sanitizeMessage(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, maxLength);
}

function toIso(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

async function parseJsonBody(response: Response): Promise<unknown> {
  if (typeof response.text === "function") {
    const text = await response.text();
    if (!text.trim()) return null;
    return JSON.parse(text);
  }
  return response.json();
}

function isLocalhostUrl(url: URL): boolean {
  return LOCAL_HOSTNAMES.has(url.hostname.toLowerCase());
}

function validateProtocol(url: URL, allowInsecureLocalhost: boolean): boolean {
  return url.protocol === "https:" || (allowInsecureLocalhost && url.protocol === "http:" && isLocalhostUrl(url));
}

/**
 * Validates a positive Stellar amount, normalises it to at most seven decimal
 * places, and returns both the canonical string and numeric value.
 */
export function normalizeSep24Amount(
  input: string | number | null | undefined,
  maxAmount: number = 1_000_000_000
): { amount: string; value: number } {
  let raw = "";
  if (typeof input === "number") {
    if (!Number.isFinite(input) || input <= 0) {
      throw new Sep24Error(
        "SEP24_VALIDATION",
        "amount must be a positive number with at most 7 decimal places.",
        400
      );
    }
    const fixed = input.toFixed(7);
    if (Math.abs(Number(fixed) - input) > 1e-9) {
      throw new Sep24Error(
        "SEP24_VALIDATION",
        "amount must be a positive number with at most 7 decimal places.",
        400
      );
    }
    raw = fixed.replace(/0+$/, "").replace(/\.$/, "");
  } else if (typeof input === "string") {
    raw = input.trim();
  }

  if (!/^\d+(\.\d{1,7})?$/.test(raw)) {
    throw new Sep24Error(
      "SEP24_VALIDATION",
      "amount must be a positive number with at most 7 decimal places.",
      400
    );
  }

  const [wholePart, fractionPart = ""] = raw.split(".");
  const whole = wholePart.replace(/^0+(?=\d)/, "");
  const fraction = fractionPart.replace(/0+$/, "");
  const amount = fraction ? `${whole}.${fraction}` : whole;
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Sep24Error("SEP24_VALIDATION", "amount must be greater than zero.", 400);
  }
  if (value > maxAmount) {
    throw new Sep24Error(
      "SEP24_VALIDATION",
      `amount cannot exceed ${maxAmount}.`,
      400
    );
  }

  return { amount, value };
}

export class Sep24Service {
  private infoCache: { key: string; info: Sep24Info; expiresAt: number } | null = null;
  private infoInFlight: { key: string; promise: Promise<Sep24Info> } | null = null;
  private readonly inFlightPolls = new Map<string, Promise<Sep24SessionView>>();

  // Dependency injection mirrors LeagueService and StellarService test patterns.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(private readonly db: any = prisma, private readonly options: Sep24ServiceOptions = {}) {}

  private get fetchImpl(): typeof fetch {
    return this.options.fetchImpl ?? fetch;
  }

  private nowDate(): Date {
    return this.options.now ? this.options.now() : new Date();
  }

  private nowMs(): number {
    return this.nowDate().getTime();
  }

  private getRuntimeConfig(): RuntimeSep24Config {
    const config = resolveSep24Config(this.options.config);
    if (!config.enabled) {
      throw new Sep24Error(
        "SEP24_DISABLED",
        "SEP-24 fiat on and off ramp is not enabled on this deployment.",
        503
      );
    }
    if (!config.anchorUrl) {
      throw new Sep24Error(
        "SEP24_NOT_CONFIGURED",
        "No SEP-24 anchor URL is configured.",
        503
      );
    }

    let anchorUrl: URL;
    try {
      anchorUrl = new URL(config.anchorUrl);
    } catch {
      throw new Sep24Error("SEP24_INVALID_CONFIG", "SEP24_ANCHOR_URL is not a valid URL.", 503);
    }

    const allowInsecureLocalhost = process.env.NODE_ENV !== "production";
    if (!validateProtocol(anchorUrl, allowInsecureLocalhost)) {
      throw new Sep24Error(
        "SEP24_INVALID_CONFIG",
        "SEP24_ANCHOR_URL must use HTTPS outside local development.",
        503
      );
    }
    if (anchorUrl.username || anchorUrl.password) {
      throw new Sep24Error(
        "SEP24_INVALID_CONFIG",
        "SEP24_ANCHOR_URL must not contain embedded credentials.",
        503
      );
    }

    if (config.assetCode !== "XLM" && !StrKey.isValidEd25519PublicKey(config.assetIssuer)) {
      throw new Sep24Error(
        "SEP24_INVALID_CONFIG",
        "The configured SEP-24 asset issuer is not a valid Stellar public key.",
        503
      );
    }

    const anchorBaseUrl = `${anchorUrl.origin}${anchorUrl.pathname.replace(/\/+$/, "")}`;
    const allowedOriginSet = new Set<string>([anchorUrl.origin]);

    if (config.homeDomain) {
      const homeDomain = config.homeDomain.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
      const homeScheme = allowInsecureLocalhost && LOCAL_HOSTNAMES.has(homeDomain.split(":")[0].toLowerCase())
        ? "http"
        : "https";
      try {
        const homeUrl = new URL(`${homeScheme}://${homeDomain}`);
        if (!validateProtocol(homeUrl, allowInsecureLocalhost)) {
          throw new Error("Unsupported home domain protocol");
        }
        allowedOriginSet.add(homeUrl.origin);
      } catch {
        throw new Sep24Error(
          "SEP24_INVALID_CONFIG",
          "SEP24_HOME_DOMAIN is not a valid domain.",
          503
        );
      }
    }

    for (const configuredOrigin of config.allowedOrigins) {
      try {
        const candidate = configuredOrigin.includes("://")
          ? new URL(configuredOrigin)
          : new URL(`https://${configuredOrigin}`);
        if (!validateProtocol(candidate, allowInsecureLocalhost)) {
          throw new Error("Unsupported origin protocol");
        }
        allowedOriginSet.add(candidate.origin);
      } catch {
        throw new Sep24Error(
          "SEP24_INVALID_CONFIG",
          `SEP24_ALLOWED_ORIGINS contains an invalid origin: ${configuredOrigin}`,
          503
        );
      }
    }

    return {
      ...config,
      anchorBaseUrl,
      allowedOriginSet,
      allowInsecureLocalhost,
    };
  }

  private validateAnchorUrl(rawUrl: unknown, runtime: RuntimeSep24Config): string {
    if (typeof rawUrl !== "string" || !rawUrl.trim() || rawUrl.length > 2_048) {
      throw new Sep24Error(
        "SEP24_INVALID_URL",
        "The anchor returned an invalid interactive session URL.",
        502
      );
    }

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Sep24Error(
        "SEP24_INVALID_URL",
        "The anchor returned an invalid interactive session URL.",
        502
      );
    }

    if (
      parsed.username ||
      parsed.password ||
      !validateProtocol(parsed, runtime.allowInsecureLocalhost) ||
      !runtime.allowedOriginSet.has(parsed.origin)
    ) {
      throw new Sep24Error(
        "SEP24_INVALID_URL",
        "The anchor returned an interactive URL from an untrusted origin.",
        502
      );
    }

    return parsed.toString();
  }

  private tryValidateAnchorUrl(rawUrl: unknown, runtime: RuntimeSep24Config): string | null {
    if (rawUrl === undefined || rawUrl === null || rawUrl === "") return null;
    try {
      return this.validateAnchorUrl(rawUrl, runtime);
    } catch {
      return null;
    }
  }

  private async requestJson(
    url: string,
    init: RequestInit,
    runtime: RuntimeSep24Config
  ): Promise<AnchorRequestResult> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), runtime.requestTimeoutMs);
    try {
      const response = await this.fetchImpl(url, { ...init, signal: controller.signal });
      const status = Number(response.status ?? 0);
      const ok = typeof response.ok === "boolean"
        ? response.ok
        : status >= 200 && status < 300;
      let parseFailed = false;
      let payload: unknown = null;
      try {
        payload = await parseJsonBody(response);
      } catch {
        parseFailed = true;
      }
      return { ok, status, payload, parseFailed };
    } catch {
      if (controller.signal.aborted) {
        throw new Sep24Error(
          "SEP24_ANCHOR_TIMEOUT",
          "The Stellar anchor did not respond in time. Please try again.",
          504,
          true
        );
      }
      throw new Sep24Error(
        "SEP24_ANCHOR_UNAVAILABLE",
        "Could not reach the Stellar anchor. Please try again.",
        502,
        true
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  private mapHttpError(
    status: number,
    payload: unknown,
    fallbackMessage: string
  ): Sep24Error {
    const record = asRecord(payload);
    const anchorMessage = sanitizeMessage(record?.error ?? record?.message, 300);

    if (status === 400 || status === 422) {
      return new Sep24Error(
        "SEP24_ANCHOR_REJECTED",
        anchorMessage ?? fallbackMessage,
        400
      );
    }
    if (status === 404) {
      return new Sep24Error(
        "SEP24_ANCHOR_NOT_FOUND",
        anchorMessage ?? "The anchor transaction was not found.",
        404
      );
    }
    if (status === 429) {
      return new Sep24Error(
        "SEP24_ANCHOR_RATE_LIMITED",
        anchorMessage ?? "The Stellar anchor is rate limiting requests. Please try again shortly.",
        503,
        true
      );
    }
    if (status === 401 || status === 403) {
      return new Sep24Error(
        "SEP24_AUTH_REQUIRED",
        anchorMessage ?? "The Stellar anchor requires additional authorization for this transfer.",
        502
      );
    }
    return new Sep24Error(
      "SEP24_ANCHOR_UNAVAILABLE",
      anchorMessage ?? fallbackMessage,
      502,
      status >= 500 || status === 408
    );
  }

  private parseAssetInfo(
    rawSection: unknown,
    assetCode: string,
    configuredIssuer: string
  ): Sep24AssetInfo | null {
    const section = asRecord(rawSection);
    const sectionArray = Array.isArray(rawSection) ? rawSection : null;
    if (!section && !sectionArray) return null;

    let entry = section ? asRecord(section[assetCode]) : null;
    if (!entry) {
      const candidates = sectionArray ?? (section ? Object.values(section) : []);
      for (const candidate of candidates) {
        const candidateRecord = asRecord(candidate);
        if (
          candidateRecord &&
          typeof candidateRecord.asset_code === "string" &&
          candidateRecord.asset_code.toUpperCase() === assetCode
        ) {
          entry = candidateRecord;
          break;
        }
      }
    }
    if (!entry && section && typeof section.asset_code === "string" && section.asset_code.toUpperCase() === assetCode) {
      entry = section;
    }
    if (!entry) return null;

    const fields = asRecord(entry.fields);
    const issuer = typeof entry.issuer === "string"
      ? entry.issuer
      : typeof entry.asset_issuer === "string"
        ? entry.asset_issuer
        : configuredIssuer;

    return {
      code: assetCode,
      issuer,
      enabled: entry.enabled === true,
      authenticationRequired: entry.authentication_required === true,
      minAmount: finiteNumber(entry.min_amount),
      maxAmount: finiteNumber(entry.max_amount),
      feeFixed: finiteNumber(entry.fee_fixed),
      feePercent: finiteNumber(entry.fee_percent),
      fields: fields ?? {},
    };
  }

  private async fetchAnchorInfo(runtime: RuntimeSep24Config): Promise<Sep24Info> {
    const result = await this.requestJson(
      `${runtime.anchorBaseUrl}/info`,
      { method: "GET", headers: { Accept: "application/json" } },
      runtime
    );
    if (!result.ok) {
      throw this.mapHttpError(result.status, result.payload, "The anchor info endpoint failed.");
    }
    const payload = asRecord(result.payload);
    if (result.parseFailed || !payload) {
      throw new Sep24Error(
        "SEP24_INVALID_RESPONSE",
        "The Stellar anchor returned invalid info metadata.",
        502
      );
    }

    return {
      anchorUrl: runtime.anchorBaseUrl,
      homeDomain: runtime.homeDomain || null,
      assetCode: runtime.assetCode,
      assetIssuer: runtime.assetIssuer,
      deposit: this.parseAssetInfo(payload.deposit, runtime.assetCode, runtime.assetIssuer),
      withdraw: this.parseAssetInfo(payload.withdraw, runtime.assetCode, runtime.assetIssuer),
      pollIntervalMs: runtime.pollIntervalMs,
    };
  }

  public async getInfo(forceRefresh: boolean = false): Promise<Sep24Info> {
    const runtime = this.getRuntimeConfig();
    const cacheKey = `${runtime.anchorBaseUrl}|${runtime.assetCode}|${runtime.assetIssuer}`;
    const currentTime = this.nowMs();

    if (
      !forceRefresh &&
      this.infoCache?.key === cacheKey &&
      this.infoCache.expiresAt > currentTime
    ) {
      return this.infoCache.info;
    }

    if (this.infoInFlight?.key === cacheKey) {
      return this.infoInFlight.promise;
    }

    const promise = (async () => {
      try {
        const info = await this.fetchAnchorInfo(runtime);
        this.infoCache = {
          key: cacheKey,
          info,
          expiresAt: this.nowMs() + runtime.infoCacheTtlMs,
        };
        return info;
      } finally {
        if (this.infoInFlight?.key === cacheKey) {
          this.infoInFlight = null;
        }
      }
    })();

    this.infoInFlight = { key: cacheKey, promise };
    return promise;
  }

  private async resolveAccount(userId: string, suppliedAccount?: string): Promise<string> {
    let account = typeof suppliedAccount === "string" ? suppliedAccount.trim() : "";
    if (!account) {
      const findUser = this.db?.user?.findUnique;
      if (typeof findUser === "function") {
        const user = asRecord(await this.db.user.findUnique({
          where: { id: userId },
          select: { wallet: { select: { stellarAddress: true } } },
        }));
        const savedAddress = readString(asRecord(user?.wallet)?.stellarAddress);
        if (savedAddress) account = savedAddress;
      }
    }

    if (!account) {
      throw new Sep24Error(
        "SEP24_VALIDATION",
        "A Stellar account address is required for this transfer.",
        400
      );
    }
    if (!STELLAR_PUBLIC_KEY_PATTERN.test(account) || !StrKey.isValidEd25519PublicKey(account)) {
      throw new Sep24Error(
        "SEP24_VALIDATION",
        "account must be a valid Stellar public key.",
        400
      );
    }
    return account;
  }

  public async createInteractiveSession(input: CreateSep24SessionInput): Promise<Sep24SessionView> {
    const runtime = this.getRuntimeConfig();

    if (typeof input.userId !== "string" || !input.userId.trim()) {
      throw new Sep24Error("SEP24_VALIDATION", "A signed-in user is required.", 400);
    }
    if (input.kind !== "deposit" && input.kind !== "withdraw") {
      throw new Sep24Error("SEP24_VALIDATION", "kind must be deposit or withdraw.", 400);
    }
    if (input.lang !== undefined && (typeof input.lang !== "string" || !/^[a-zA-Z-]{2,10}$/.test(input.lang))) {
      throw new Sep24Error("SEP24_VALIDATION", "lang must be a short language code.", 400);
    }

    const assetCode = (input.assetCode ?? runtime.assetCode).trim().toUpperCase();
    const assetIssuer = (input.assetIssuer ?? runtime.assetIssuer).trim();
    if (assetCode !== runtime.assetCode || assetIssuer !== runtime.assetIssuer) {
      throw new Sep24Error(
        "SEP24_UNSUPPORTED_ASSET",
        `This anchor integration only supports ${runtime.assetCode}.`,
        400
      );
    }

    const normalizedAmount = normalizeSep24Amount(input.amount, runtime.maxAmount);
    if (normalizedAmount.value < runtime.minAmount) {
      throw new Sep24Error(
        "SEP24_VALIDATION",
        `amount must be at least ${runtime.minAmount} ${assetCode}.`,
        400
      );
    }

    const account = await this.resolveAccount(input.userId, input.account);
    const info = await this.getInfo();
    const assetInfo = input.kind === "deposit" ? info.deposit : info.withdraw;
    if (!assetInfo || !assetInfo.enabled) {
      throw new Sep24Error(
        "SEP24_UNSUPPORTED_ASSET",
        `${input.kind === "deposit" ? "Deposits" : "Withdrawals"} are not enabled for ${assetCode} at this anchor.`,
        400
      );
    }
    if (assetInfo.authenticationRequired) {
      throw new Sep24Error(
        "SEP24_AUTH_REQUIRED",
        "This anchor requires SEP-10 authentication before interactive transfers can start.",
        503
      );
    }
    if (assetInfo.minAmount !== null && normalizedAmount.value < assetInfo.minAmount) {
      throw new Sep24Error(
        "SEP24_VALIDATION",
        `amount must be at least ${assetInfo.minAmount} ${assetCode} at this anchor.`,
        400
      );
    }
    if (assetInfo.maxAmount !== null && normalizedAmount.value > assetInfo.maxAmount) {
      throw new Sep24Error(
        "SEP24_VALIDATION",
        `amount cannot exceed ${assetInfo.maxAmount} ${assetCode} at this anchor.`,
        400
      );
    }

    const body = new URLSearchParams({
      asset_code: assetCode,
      account,
      amount: normalizedAmount.amount,
      lang: input.lang || runtime.lang,
    });
    if (assetCode !== "XLM") body.set("asset_issuer", assetIssuer);
    if (runtime.callbackUrl) body.set("callback", runtime.callbackUrl);

    const result = await this.requestJson(
      `${runtime.anchorBaseUrl}/transactions/${input.kind}/interactive`,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
      },
      runtime
    );
    if (!result.ok) {
      throw this.mapHttpError(
        result.status,
        result.payload,
        "The anchor could not start the interactive transfer."
      );
    }

    const payload = asRecord(result.payload);
    if (
      result.parseFailed ||
      !payload ||
      payload.type !== "interactive_customer_info_needed"
    ) {
      throw new Sep24Error(
        "SEP24_INVALID_RESPONSE",
        "The anchor returned an unexpected interactive transfer response.",
        502
      );
    }

    const anchorTransactionId = readString(payload.id);
    if (!anchorTransactionId || anchorTransactionId.length > 128) {
      throw new Sep24Error(
        "SEP24_INVALID_RESPONSE",
        "The anchor response did not include a valid transaction id.",
        502
      );
    }
    const interactiveUrl = this.validateAnchorUrl(payload.url, runtime);
    const moreInfoUrl = this.tryValidateAnchorUrl(payload.more_info_url, runtime);
    const now = this.nowDate();
    const expiresAt = new Date(now.getTime() + runtime.sessionTimeoutMs);

    try {
      const saved = await this.db.sep24Session.create({
        data: {
          userId: input.userId,
          anchorTransactionId,
          kind: input.kind,
          assetCode,
          assetIssuer,
          amount: normalizedAmount.amount,
          account,
          interactiveUrl,
          moreInfoUrl,
          status: "incomplete",
          expiresAt,
        },
      });
      return this.serializeSession(saved);
    } catch (error) {
      if (asRecord(error)?.code === "P2002") {
        throw new Sep24Error(
          "SEP24_CONFLICT",
          "The anchor returned a transaction id that is already being tracked.",
          409
        );
      }
      throw error;
    }
  }

  private serializeSession(raw: unknown): Sep24SessionView {
    const session = asRecord(raw) ?? {};
    const amountValue = session.amount;
    const amount = typeof amountValue === "string"
      ? amountValue
      : amountValue !== null && amountValue !== undefined
        ? String(amountValue)
        : "0";
    const kind = session.kind === "withdraw" ? "withdraw" : "deposit";
    const now = this.nowDate();

    return {
      id: readString(session.id) ?? "",
      anchorTransactionId: readString(session.anchorTransactionId) ?? "",
      kind,
      assetCode: readString(session.assetCode) ?? "",
      assetIssuer: readString(session.assetIssuer) ?? "",
      amount,
      account: readString(session.account) ?? "",
      interactiveUrl: readString(session.interactiveUrl) ?? "",
      moreInfoUrl: readString(session.moreInfoUrl),
      status: readString(session.status)?.toLowerCase() ?? "incomplete",
      stellarTransactionId: readString(session.stellarTransactionId),
      externalTransactionId: readString(session.externalTransactionId),
      message: readString(session.message),
      lastPolledAt: toIso(session.lastPolledAt),
      completedAt: toIso(session.completedAt),
      expiresAt: toIso(session.expiresAt) ?? now.toISOString(),
      createdAt: toIso(session.createdAt) ?? now.toISOString(),
      updatedAt: toIso(session.updatedAt) ?? now.toISOString(),
    };
  }

  private async markSessionExpired(session: Record<string, unknown>): Promise<Sep24SessionView> {
    const now = this.nowDate();
    const updateData = {
      status: "expired",
      lastPolledAt: now,
      completedAt: now,
    };
    const updated = await this.db.sep24Session.update({
      where: { id: session.id },
      data: updateData,
    });
    return this.serializeSession({ ...session, ...updateData, ...(asRecord(updated) ?? {}) });
  }

  private async refreshSession(session: Record<string, unknown>): Promise<Sep24SessionView> {
    const runtime = this.getRuntimeConfig();
    const anchorTransactionId = readString(session.anchorTransactionId);
    if (!anchorTransactionId) {
      throw new Sep24Error(
        "SEP24_INVALID_RESPONSE",
        "The stored session is missing its anchor transaction id.",
        500
      );
    }

    const result = await this.requestJson(
      `${runtime.anchorBaseUrl}/transaction?id=${encodeURIComponent(anchorTransactionId)}`,
      { method: "GET", headers: { Accept: "application/json" } },
      runtime
    );
    if (!result.ok) {
      throw this.mapHttpError(
        result.status,
        result.payload,
        "The anchor could not return the transaction status."
      );
    }

    const root = asRecord(result.payload);
    if (result.parseFailed || !root) {
      throw new Sep24Error(
        "SEP24_INVALID_RESPONSE",
        "The anchor returned invalid transaction status data.",
        502
      );
    }
    const transaction = asRecord(root.transaction) ?? root;
    if (typeof transaction.id === "string" && transaction.id !== anchorTransactionId) {
      throw new Sep24Error(
        "SEP24_INVALID_RESPONSE",
        "The anchor returned a transaction for a different session.",
        502
      );
    }

    const rawStatus = readString(transaction.status);
    if (!rawStatus || !ANCHOR_STATUS_PATTERN.test(rawStatus.toLowerCase())) {
      throw new Sep24Error(
        "SEP24_INVALID_RESPONSE",
        "The anchor returned an invalid transaction status.",
        502
      );
    }

    let status = rawStatus.toLowerCase();
    if (transaction.refunded === true && !TERMINAL_STATUSES.has(status)) {
      status = "refunded";
    }

    const now = this.nowDate();
    const terminal = TERMINAL_STATUSES.has(status);
    let completedAt: Date | null = null;
    if (terminal) {
      const anchorCompletedAt = toIso(transaction.completed_at);
      completedAt = anchorCompletedAt ? new Date(anchorCompletedAt) : now;
    }

    const updateData: Record<string, unknown> = {
      status,
      lastPolledAt: now,
      completedAt,
    };

    const stellarTransactionId = readString(transaction.stellar_transaction_id);
    if (stellarTransactionId && STELLAR_TX_HASH_PATTERN.test(stellarTransactionId)) {
      updateData.stellarTransactionId = stellarTransactionId;
    }

    const externalTransactionId = readString(transaction.external_transaction_id);
    if (externalTransactionId && externalTransactionId.length <= 160) {
      updateData.externalTransactionId = externalTransactionId;
    }

    const message = sanitizeMessage(transaction.message, 500);
    if (message) updateData.message = message;

    const moreInfoUrl = this.tryValidateAnchorUrl(transaction.more_info_url, runtime);
    if (moreInfoUrl) updateData.moreInfoUrl = moreInfoUrl;

    const updated = await this.db.sep24Session.update({
      where: { id: session.id },
      data: updateData,
    });
    return this.serializeSession({ ...session, ...updateData, ...(asRecord(updated) ?? {}) });
  }

  public async getSession(userId: string, sessionId: string): Promise<Sep24SessionView> {
    if (!userId) {
      throw new Sep24Error("SEP24_VALIDATION", "A signed-in user is required.", 400);
    }
    if (typeof sessionId !== "string" || !sessionId.trim() || sessionId.length > 128) {
      throw new Sep24Error("SEP24_VALIDATION", "A valid transaction id is required.", 400);
    }

    const session = await this.db.sep24Session.findUnique({ where: { id: sessionId } });
    if (!session) {
      throw new Sep24Error("SEP24_NOT_FOUND", "SEP-24 transaction was not found.", 404);
    }
    if (session.userId !== userId) {
      throw new Sep24Error(
        "SEP24_FORBIDDEN",
        "You do not have permission to view this SEP-24 transaction.",
        403
      );
    }

    const currentStatus = readString(session.status)?.toLowerCase() ?? "incomplete";
    if (TERMINAL_STATUSES.has(currentStatus)) {
      return this.serializeSession(session);
    }

    const expiresAt = toIso(session.expiresAt);
    if (expiresAt && new Date(expiresAt).getTime() <= this.nowMs()) {
      return this.markSessionExpired(session);
    }

    const existingPoll = this.inFlightPolls.get(session.id);
    if (existingPoll) return existingPoll;

    const poll = this.refreshSession(session).finally(() => {
      this.inFlightPolls.delete(session.id);
    });
    this.inFlightPolls.set(session.id, poll);
    return poll;
  }
}

export const sep24Service = new Sep24Service();
