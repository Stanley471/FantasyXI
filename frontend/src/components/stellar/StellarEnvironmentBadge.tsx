"use client";

import React, { useMemo, useState } from "react";
import {
  resolveStellarEnvironment,
  type StellarEnvironmentInfo,
  type StellarEnvironmentInput,
} from "@/lib/stellar/networkEnvironment";
import { IconAlertTriangle } from "@/components/ui/Icons";

export interface StellarEnvironmentBadgeProps {
  /** Optional overrides for testing or previewing specific environments. */
  environment?: StellarEnvironmentInput;
  /** Optional pre-resolved environment info. */
  resolved?: StellarEnvironmentInfo;
  className?: string;
}

/**
 * Dev-mode Stellar Testnet vs Mainnet environment indicator badge (Issue #691).
 *
 * Renders only in development mode (or when explicitly opted in), giving
 * developers an unmistakable visual indicator of whether the frontend is
 * pointed at Stellar Testnet (sandbox) or Mainnet (real funds), along with
 * configuration mismatch detection and a toggleable endpoint details panel.
 */
export const StellarEnvironmentBadge: React.FC<StellarEnvironmentBadgeProps> = ({
  environment,
  resolved,
  className = "",
}) => {
  const [showDetails, setShowDetails] = useState(false);

  const env = useMemo(
    () => resolved ?? resolveStellarEnvironment(environment),
    [resolved, environment]
  );

  if (!env.isDevMode) {
    return null;
  }

  const isMainnet = env.network === "mainnet";

  const pillClasses = isMainnet
    ? "border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100/90 focus-visible:ring-rose-500"
    : "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100/90 focus-visible:ring-amber-500";

  const devTagClasses = isMainnet
    ? "bg-rose-600 text-white"
    : "bg-amber-500 text-slate-950";

  const dotClasses = isMainnet ? "bg-rose-500 animate-pulse" : "bg-amber-500";

  const ariaLabel = env.hasConfigMismatch
    ? `Development mode: ${env.fullLabel} with configuration mismatch`
    : isMainnet
      ? "Development mode warning: connected to Stellar Mainnet (real funds)"
      : "Development mode: connected to Stellar Testnet";

  const tooltip = [
    `${env.fullLabel} (Dev Mode)`,
    isMainnet
      ? "WARNING: Real funds network — verify before signing transactions."
      : "Sandbox network — safe for local development and testing.",
    `Horizon: ${env.horizonUrl}`,
    `Soroban RPC: ${env.sorobanRpcUrl}`,
    env.mismatchDetails,
  ]
    .filter(Boolean)
    .join("\n");

  return (
    <div className={`relative inline-flex items-center ${className}`}>
      <button
        type="button"
        role="status"
        aria-label={ariaLabel}
        aria-expanded={showDetails}
        title={tooltip}
        data-testid="stellar-env-badge"
        data-stellar-network={env.network}
        data-dev-mode="true"
        data-config-mismatch={env.hasConfigMismatch ? "true" : "false"}
        onClick={() => setShowDetails((prev) => !prev)}
        className={`inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-full border text-[11px] font-bold tracking-tight transition-colors focus-visible:outline-none focus-visible:ring-2 cursor-pointer ${pillClasses}`}
      >
        <span
          className={`px-1.5 py-0.5 rounded-full text-[9px] font-black uppercase leading-none tracking-wider ${devTagClasses}`}
        >
          DEV
        </span>
        {isMainnet || env.hasConfigMismatch ? (
          <IconAlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
        ) : (
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClasses}`} aria-hidden="true" />
        )}
        <span className="uppercase tracking-wide">
          <span className="hidden sm:inline">Stellar </span>
          {env.label}
        </span>
        {env.hasConfigMismatch && (
          <span className="sr-only">(configuration mismatch detected)</span>
        )}
      </button>

      {showDetails && (
        <div
          role="dialog"
          aria-label="Stellar environment configuration details"
          data-testid="stellar-env-details"
          className="absolute right-0 top-full mt-2 z-40 w-72 sm:w-80 rounded-xl border border-slate-200 bg-white p-3.5 text-left shadow-xl text-xs text-slate-700 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
            <span className="font-bold text-slate-900">
              {env.fullLabel}
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                isMainnet
                  ? "bg-rose-100 text-rose-800"
                  : "bg-amber-100 text-amber-900"
              }`}
            >
              {isMainnet ? "Real Funds" : "Test Funds"}
            </span>
          </div>

          {isMainnet && (
            <p
              data-testid="stellar-env-mainnet-warning"
              className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] font-semibold text-rose-800"
            >
              You are running in Dev mode against Stellar Mainnet. Double-check before signing transactions.
            </p>
          )}

          {env.hasConfigMismatch && env.mismatchDetails && (
            <p
              data-testid="stellar-env-mismatch-warning"
              className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 text-[11px] font-semibold text-amber-900"
            >
              {env.mismatchDetails}
            </p>
          )}

          <dl className="space-y-1.5 text-[11px]">
            <div>
              <dt className="font-semibold text-slate-500">Horizon URL</dt>
              <dd className="font-mono text-slate-800 break-all">{env.horizonUrl}</dd>
            </div>
            <div>
              <dt className="font-semibold text-slate-500">Soroban RPC</dt>
              <dd className="font-mono text-slate-800 break-all">{env.sorobanRpcUrl}</dd>
            </div>
            <div>
              <dt className="font-semibold text-slate-500">Passphrase</dt>
              <dd className="font-mono text-slate-800 break-all">{env.networkPassphrase}</dd>
            </div>
          </dl>
        </div>
      )}
    </div>
  );
};

export default StellarEnvironmentBadge;
