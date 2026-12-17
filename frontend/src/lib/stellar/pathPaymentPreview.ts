export interface PathPaymentAssetSummary {
  code: string;
  issuer?: string | null;
}

export interface PathPaymentQuotePreview {
  leagueId: string;
  leagueName: string;
  sendAsset: PathPaymentAssetSummary;
  destAsset: PathPaymentAssetSummary;
  destAmount: string;
  sourceAmount: string;
  sendMax: string;
  exchangeRate?: string | null;
  path: PathPaymentAssetSummary[];
  slippageBps: number;
  expiresAt: number;
}

function trimTrailingZeros(value: string): string {
  if (!value.includes(".")) return value;
  return value.replace(/0+$/, "").replace(/\.$/, "");
}

export function formatStellarAmount(value: string): string {
  if (!/^\d+(\.\d+)?$/.test(value)) return value;
  const [whole, rawFraction = ""] = value.split(".");
  const trimmed = rawFraction.replace(/0+$/, "");
  const fraction = trimmed.padEnd(2, "0");
  const groupedWhole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fraction ? `${groupedWhole}.${fraction}` : groupedWhole;
}

export function formatSlippageBps(slippageBps: number): string {
  if (!Number.isFinite(slippageBps) || slippageBps < 0) return "--";
  return `${trimTrailingZeros((slippageBps / 100).toFixed(2))}%`;
}

export function formatExchangeRate(
  sourceAmount: string,
  destAmount: string,
  destCode = "USDC"
): string {
  const source = Number(sourceAmount);
  const dest = Number(destAmount);
  if (!Number.isFinite(source) || !Number.isFinite(dest) || dest <= 0) return "--";
  return `${trimTrailingZeros((source / dest).toFixed(4))} XLM per ${destCode}`;
}

export function formatSwapRoute(
  sendAsset: PathPaymentAssetSummary,
  path: PathPaymentAssetSummary[],
  destAsset: PathPaymentAssetSummary
): string {
  return [sendAsset, ...path, destAsset]
    .map((asset) => asset.code || "?")
    .join(" -> ");
}

export function getQuoteSecondsRemaining(expiresAt: number, nowSeconds: number): number {
  return Math.max(0, Math.floor(expiresAt - nowSeconds));
}

export function formatQuoteCountdown(secondsRemaining: number | null): string {
  if (secondsRemaining === null) return "Checking quote expiry";
  if (secondsRemaining <= 0) return "Quote expired";
  if (secondsRemaining < 60) return `Quote valid for ${secondsRemaining}s`;
  const minutes = Math.floor(secondsRemaining / 60);
  const seconds = String(secondsRemaining % 60).padStart(2, "0");
  return `Quote valid for ${minutes}m ${seconds}s`;
}
