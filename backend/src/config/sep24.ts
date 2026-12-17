import { StrKey } from "@stellar/stellar-sdk";

export type Sep24TransactionKind = "deposit" | "withdraw";

export interface Sep24Config {
  enabled: boolean;
  anchorUrl: string;
  homeDomain: string;
  assetCode: string;
  assetIssuer: string;
  callbackUrl: string;
  allowedOrigins: string[];
  requestTimeoutMs: number;
  infoCacheTtlMs: number;
  pollIntervalMs: number;
  sessionTimeoutMs: number;
  minAmount: number;
  maxAmount: number;
  lang: string;
}

const TESTNET_USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWTTCJMMA2OSLTAUUWHGHUSVNCRJCVEP2ZDI";
const PUBLIC_USDC_ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function parsePositiveNumber(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parsePositiveInteger(value: string | undefined, fallback: number): number {
  const parsed = parsePositiveNumber(value, fallback);
  return Math.trunc(parsed);
}

function parseCsv(value: string | undefined): string[] {
  return (value || "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function defaultUsdcIssuer(env: NodeJS.ProcessEnv): string {
  const explicit = (env.SEP24_USDC_ASSET_ISSUER || "").trim();
  if (explicit) return explicit;

  const legacy = (env.STELLAR_USDC_ISSUER || "").trim();
  if (legacy && StrKey.isValidEd25519PublicKey(legacy)) return legacy;

  return (env.STELLAR_NETWORK || "TESTNET").toUpperCase() === "PUBLIC"
    ? PUBLIC_USDC_ISSUER
    : TESTNET_USDC_ISSUER;
}

/**
 * Resolves SEP-24 settings at call time so values loaded by dotenv after module
 * import are honoured. Tests can pass partial overrides without touching env.
 */
export function resolveSep24Config(
  overrides: Partial<Sep24Config> = {},
  env: NodeJS.ProcessEnv = process.env
): Sep24Config {
  const anchorUrl = (overrides.anchorUrl ?? env.SEP24_ANCHOR_URL ?? "").trim().replace(/\/+$/, "");
  const enabled = overrides.enabled
    ?? (env.SEP24_ENABLED === undefined || env.SEP24_ENABLED.trim() === ""
      ? Boolean(anchorUrl)
      : parseBoolean(env.SEP24_ENABLED, Boolean(anchorUrl)));

  let inferredHomeDomain = "";
  if (anchorUrl) {
    try {
      inferredHomeDomain = new URL(anchorUrl).hostname;
    } catch {
      inferredHomeDomain = "";
    }
  }
  const configuredHomeDomain = (overrides.homeDomain ?? env.SEP24_HOME_DOMAIN ?? "").trim();
  const assetCode = (overrides.assetCode ?? env.SEP24_USDC_ASSET_CODE ?? "USDC").trim().toUpperCase();

  const minAmount = overrides.minAmount ?? parsePositiveNumber(env.SEP24_MIN_AMOUNT, 1);
  const maxAmount = Math.max(
    minAmount,
    overrides.maxAmount ?? parsePositiveNumber(env.SEP24_MAX_AMOUNT, 1_000_000_000)
  );
  const pollIntervalMs = Math.min(
    60_000,
    Math.max(
      1_000,
      overrides.pollIntervalMs ?? parsePositiveInteger(env.SEP24_POLL_INTERVAL_MS, 5_000)
    )
  );
  const sessionTimeoutMinutes = parsePositiveInteger(env.SEP24_SESSION_TIMEOUT_MINUTES, 1_440);

  return {
    enabled,
    anchorUrl,
    homeDomain: configuredHomeDomain || inferredHomeDomain,
    assetCode: assetCode || "USDC",
    assetIssuer: (overrides.assetIssuer ?? defaultUsdcIssuer(env)).trim(),
    callbackUrl: (overrides.callbackUrl ?? env.SEP24_CALLBACK_URL ?? "").trim(),
    allowedOrigins: overrides.allowedOrigins ?? parseCsv(env.SEP24_ALLOWED_ORIGINS),
    requestTimeoutMs: overrides.requestTimeoutMs
      ?? parsePositiveInteger(env.SEP24_REQUEST_TIMEOUT_MS, 10_000),
    infoCacheTtlMs: overrides.infoCacheTtlMs
      ?? parsePositiveInteger(env.SEP24_INFO_CACHE_TTL_MS, 300_000),
    pollIntervalMs,
    sessionTimeoutMs: overrides.sessionTimeoutMs ?? sessionTimeoutMinutes * 60_000,
    minAmount,
    maxAmount,
    lang: (overrides.lang ?? env.SEP24_LANG ?? "en").trim() || "en",
  };
}

export function getSep24Config(overrides: Partial<Sep24Config> = {}): Sep24Config {
  return resolveSep24Config(overrides);
}
