/**
 * Stellar Testnet vs Mainnet environment detection for Dev mode (Issue #691).
 *
 * Pure, dependency-injected helpers so both runtime rendering and unit tests
 * can reliably classify the active Stellar environment without touching global state.
 */

import { Networks } from "@stellar/stellar-sdk";

export type StellarEnvironment = "testnet" | "mainnet";

export interface StellarEnvironmentInput {
  nodeEnv?: string;
  network?: string;
  networkPassphrase?: string;
  horizonUrl?: string;
  sorobanRpcUrl?: string;
  forceShowBadge?: string | boolean;
}

export interface StellarEnvironmentInfo {
  /** Resolved Stellar network ("testnet" or "mainnet"). */
  network: StellarEnvironment;
  /** Human-friendly network label ("Testnet" or "Mainnet"). */
  label: "Testnet" | "Mainnet";
  /** Full display label ("Stellar Testnet" or "Stellar Mainnet"). */
  fullLabel: "Stellar Testnet" | "Stellar Mainnet";
  /** True when running in development mode (or explicitly opted in). */
  isDevMode: boolean;
  /** True when network name, passphrase, and/or RPC URL disagree on Testnet vs Mainnet. */
  hasConfigMismatch: boolean;
  /** Human-readable explanation when hasConfigMismatch is true. */
  mismatchDetails: string | null;
  /** Active public Horizon URL (safe to display). */
  horizonUrl: string;
  /** Active public Soroban RPC URL (safe to display). */
  sorobanRpcUrl: string;
  /** Active Stellar network passphrase (public constant). */
  networkPassphrase: string;
}

const DEFAULT_TESTNET_HORIZON = "https://horizon-testnet.stellar.org";
const DEFAULT_MAINNET_HORIZON = "https://horizon.stellar.org";
const DEFAULT_TESTNET_SOROBAN = "https://soroban-testnet.stellar.org";
const DEFAULT_MAINNET_SOROBAN = "https://mainnet.sorobanrpc.com";

function parseExplicitNetwork(value?: string): StellarEnvironment | null {
  if (!value) return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "mainnet" || normalized === "public" || normalized === "pubnet") {
    return "mainnet";
  }
  if (normalized === "testnet" || normalized === "test") {
    return "testnet";
  }
  return null;
}

function parsePassphraseNetwork(passphrase?: string): StellarEnvironment | null {
  if (!passphrase) return null;
  const trimmed = passphrase.trim();
  if (trimmed === Networks.PUBLIC) return "mainnet";
  if (trimmed === Networks.TESTNET) return "testnet";
  return null;
}

function inferNetworkFromUrl(url?: string): StellarEnvironment | null {
  if (!url) return null;
  try {
    const host = new URL(url.trim()).hostname.toLowerCase();
    if (host.includes("testnet") || host.includes("futurenet") || host === "localhost" || host === "127.0.0.1") {
      return "testnet";
    }
    if (host === "horizon.stellar.org" || host.includes("mainnet")) {
      return "mainnet";
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Returns true when the Dev mode environment indicator badge should be shown.
 * Shown in NODE_ENV=development by default; hidden in production unless
 * explicitly enabled via NEXT_PUBLIC_SHOW_DEV_NETWORK_BADGE=true.
 */
export function isDevModeEnvironment(input: Pick<StellarEnvironmentInput, "nodeEnv" | "forceShowBadge"> = {}): boolean {
  const force = input.forceShowBadge ?? process.env.NEXT_PUBLIC_SHOW_DEV_NETWORK_BADGE;
  if (force === true || String(force).toLowerCase() === "true") {
    return true;
  }
  if (force === false || String(force).toLowerCase() === "false") {
    return false;
  }
  const nodeEnv = input.nodeEnv ?? process.env.NODE_ENV;
  return nodeEnv === "development";
}

/**
 * Resolves the active Stellar Testnet vs Mainnet environment and detects
 * conflicting public configuration values.
 */
export function resolveStellarEnvironment(
  input: StellarEnvironmentInput = {}
): StellarEnvironmentInfo {
  const rawNetwork = input.network ?? process.env.NEXT_PUBLIC_STELLAR_NETWORK;
  const rawPassphrase =
    input.networkPassphrase ?? process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE;
  const rawHorizon =
    input.horizonUrl ?? process.env.NEXT_PUBLIC_STELLAR_HORIZON_URL;
  const rawSoroban =
    input.sorobanRpcUrl ?? process.env.NEXT_PUBLIC_STELLAR_SOROBAN_RPC_URL;

  const explicitNetwork = parseExplicitNetwork(rawNetwork);
  const passphraseNetwork = parsePassphraseNetwork(rawPassphrase);
  const horizonNetwork = inferNetworkFromUrl(rawHorizon);
  const sorobanNetwork = inferNetworkFromUrl(rawSoroban);

  // Precedence: explicit NEXT_PUBLIC_STELLAR_NETWORK -> passphrase -> URLs -> safe Testnet default.
  // If ANY configured signal points to mainnet while another says testnet, flag mismatch
  // and err on the side of safety (treat as mainnet if passphrase is PUBLIC).
  const signals: Array<{ source: string; network: StellarEnvironment }> = [];
  if (explicitNetwork) signals.push({ source: "NEXT_PUBLIC_STELLAR_NETWORK", network: explicitNetwork });
  if (passphraseNetwork) signals.push({ source: "NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE", network: passphraseNetwork });
  if (horizonNetwork) signals.push({ source: "NEXT_PUBLIC_STELLAR_HORIZON_URL", network: horizonNetwork });
  if (sorobanNetwork) signals.push({ source: "NEXT_PUBLIC_STELLAR_SOROBAN_RPC_URL", network: sorobanNetwork });

  const distinct = new Set(signals.map((s) => s.network));
  const hasConfigMismatch = distinct.size > 1;

  let network: StellarEnvironment;
  if (passphraseNetwork === "mainnet") {
    // Passphrase governs transaction signing; if it is Mainnet, warn as Mainnet!
    network = "mainnet";
  } else {
    network = explicitNetwork ?? passphraseNetwork ?? horizonNetwork ?? sorobanNetwork ?? "testnet";
  }

  const mismatchDetails = hasConfigMismatch
    ? `Conflicting Stellar env settings: ${signals.map((s) => `${s.source}=${s.network}`).join(", ")}`
    : null;

  const isMainnet = network === "mainnet";

  return {
    network,
    label: isMainnet ? "Mainnet" : "Testnet",
    fullLabel: isMainnet ? "Stellar Mainnet" : "Stellar Testnet",
    isDevMode: isDevModeEnvironment(input),
    hasConfigMismatch,
    mismatchDetails,
    horizonUrl: rawHorizon || (isMainnet ? DEFAULT_MAINNET_HORIZON : DEFAULT_TESTNET_HORIZON),
    sorobanRpcUrl: rawSoroban || (isMainnet ? DEFAULT_MAINNET_SOROBAN : DEFAULT_TESTNET_SOROBAN),
    networkPassphrase: rawPassphrase || (isMainnet ? Networks.PUBLIC : Networks.TESTNET),
  };
}
