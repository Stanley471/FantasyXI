"use client";

import React, { useEffect, useRef, useState } from "react";
import { copyToClipboard } from "@/lib/clipboard";
import { IconCheck, IconCopy, IconWallet } from "@/components/ui/Icons";
import { emitToast } from "@/context/ToastContext";

export const WALLET_COPY_FEEDBACK_MS = 2000;

/**
 * Formats a Stellar public key (e.g. 56-char G... address) into a compact
 * truncated display like `GAAZI4...F44F` while keeping short strings intact.
 */
export function truncatePublicKey(
  publicKey: string,
  prefixChars = 6,
  suffixChars = 4
): string {
  const normalized = publicKey.trim();
  if (!normalized) return "";
  const safePrefix = Math.max(1, Math.floor(prefixChars));
  const safeSuffix = Math.max(1, Math.floor(suffixChars));
  if (normalized.length <= safePrefix + safeSuffix + 3) {
    return normalized;
  }
  return `${normalized.slice(0, safePrefix)}...${normalized.slice(-safeSuffix)}`;
}

export interface WalletAddressCopyButtonProps {
  publicKey: string;
  prefixChars?: number;
  suffixChars?: number;
  variant?: "dark" | "light" | "header";
  showWalletIcon?: boolean;
  className?: string;
  onAddressClick?: () => void;
  onCopied?: (ok: boolean) => void;
}

/**
 * Displays a truncated Stellar wallet public key paired with an accessible
 * copy-to-clipboard button that copies the full public key and provides
 * transient visual, toast, and screen-reader confirmation.
 */
export const WalletAddressCopyButton: React.FC<WalletAddressCopyButtonProps> = ({
  publicKey,
  prefixChars = 6,
  suffixChars = 4,
  variant = "dark",
  showWalletIcon = false,
  className = "",
  onAddressClick,
  onCopied,
}) => {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const normalizedKey = publicKey.trim();
  if (!normalizedKey) return null;

  const truncated = truncatePublicKey(normalizedKey, prefixChars, suffixChars);

  const handleCopy = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const ok = await copyToClipboard(normalizedKey);
    setStatus(ok ? "copied" : "failed");
    if (ok) {
      emitToast.success("Wallet address copied to clipboard");
    } else {
      emitToast.error("Could not copy wallet address");
    }
    onCopied?.(ok);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setStatus("idle");
    }, WALLET_COPY_FEEDBACK_MS);
  };

  const containerClasses =
    variant === "header"
      ? "inline-flex items-center rounded-xl bg-[#37003c] text-white shadow-sm overflow-visible"
      : variant === "light"
        ? "inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-slate-700"
        : "inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900/70 px-2.5 py-1 text-slate-200";

  const copyButtonClasses =
    variant === "header"
      ? "inline-flex items-center justify-center px-2.5 py-2 rounded-r-xl border-l border-white/15 text-slate-200 hover:bg-[#28002c] hover:text-[#00ff87] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#00ff87]/70 transition-colors cursor-pointer"
      : variant === "light"
        ? "inline-flex items-center justify-center p-1 rounded-md text-slate-500 hover:text-emerald-700 hover:bg-emerald-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 transition-colors cursor-pointer"
        : "inline-flex items-center justify-center p-1 rounded-md text-slate-400 hover:text-emerald-300 hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/50 transition-colors cursor-pointer";

  const addressContent = (
    <>
      {showWalletIcon && (
        <IconWallet
          className={
            variant === "header"
              ? "w-3.5 h-3.5 text-[#00ff87] shrink-0"
              : "w-3.5 h-3.5 text-emerald-500 shrink-0"
          }
        />
      )}
      <span
        data-testid="wallet-address-display"
        title={normalizedKey}
        className={
          variant === "header"
            ? "font-mono text-xs font-bold tracking-tight"
            : "font-mono text-[11px] font-medium truncate"
        }
      >
        {truncated}
      </span>
    </>
  );

  return (
    <div
      data-testid="wallet-address-copy"
      className={`relative ${containerClasses} ${className}`}
    >
      {onAddressClick ? (
        <button
          type="button"
          onClick={onAddressClick}
          aria-label={`Manage connected wallet ${truncated}`}
          data-testid="wallet-address-manage-button"
          className={
            variant === "header"
              ? "inline-flex items-center gap-2 pl-3.5 pr-2.5 py-2 rounded-l-xl hover:bg-[#28002c] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#00ff87]/70 transition-colors cursor-pointer"
              : "inline-flex items-center gap-1.5 min-w-0 hover:opacity-90 focus:outline-none focus-visible:underline cursor-pointer"
          }
        >
          {addressContent}
        </button>
      ) : (
        <span className="inline-flex items-center gap-1.5 min-w-0">
          {addressContent}
        </span>
      )}

      <button
        type="button"
        onClick={handleCopy}
        aria-label={
          status === "copied"
            ? "Wallet address copied"
            : "Copy full wallet address"
        }
        title={
          status === "copied"
            ? "Copied full wallet address"
            : `Copy full address (${normalizedKey})`
        }
        data-testid="wallet-address-copy-button"
        className={copyButtonClasses}
      >
        {status === "copied" ? (
          <IconCheck className="w-3.5 h-3.5 text-emerald-400" />
        ) : (
          <IconCopy className="w-3.5 h-3.5" />
        )}
      </button>

      {status !== "idle" && (
        <span
          aria-hidden="true"
          data-testid="wallet-copy-tooltip"
          className={`absolute -top-8 right-0 whitespace-nowrap px-2 py-1 rounded-md bg-slate-950 border border-slate-700 text-[11px] font-semibold shadow-lg ${
            status === "copied" ? "text-emerald-300" : "text-rose-300"
          }`}
        >
          {status === "copied" ? "Copied!" : "Copy failed"}
        </span>
      )}

      <span
        role="status"
        aria-live="polite"
        className="sr-only"
        data-testid="wallet-copy-status"
      >
        {status === "copied"
          ? "Wallet address copied to clipboard"
          : status === "failed"
            ? "Could not copy wallet address"
            : ""}
      </span>
    </div>
  );
};
