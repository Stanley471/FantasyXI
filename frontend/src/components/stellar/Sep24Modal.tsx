"use client";

import React, { useContext, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { WalletContext } from "@/context/WalletContext";
import { Button } from "@/components/ui/Button";
import {
  IconAlertCircle,
  IconArrowRightLeft,
  IconCheck,
  IconClose,
  IconInfo,
  IconRefresh,
  IconShield,
  IconWallet,
} from "@/components/ui/Icons";
import type {
  Sep24AssetInfo,
  Sep24Info,
  Sep24Session,
  Sep24TransactionKind,
} from "@/types";

export interface Sep24ModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialMode?: Sep24TransactionKind;
  initialAccount?: string | null;
  onCompleted?: (session: Sep24Session) => void;
}

const DEFAULT_POLL_INTERVAL_MS = 5_000;
const POLL_TIMEOUT_MS = 15 * 60 * 1_000;
const STELLAR_PUBLIC_KEY_PATTERN = /^G[A-Z2-7]{55}$/;
const TERMINAL_STATUSES = new Set(["completed", "refunded", "expired", "error"]);

const STATUS_LABELS: Record<string, string> = {
  incomplete: "Waiting for anchor",
  pending_user: "Action needed",
  pending_user_transfer_start: "Waiting for transfer",
  pending_user_transfer_complete: "Transfer received",
  pending_anchor: "Anchor processing",
  pending_external: "Waiting for external network",
  pending_trust: "Trustline required",
  pending_asset: "Preparing asset",
  on_hold: "Transfer on hold",
  completed: "Completed",
  refunded: "Refunded",
  expired: "Expired",
  error: "Transfer failed",
};

function isTerminalStatus(status: string): boolean {
  return TERMINAL_STATUSES.has(status.toLowerCase());
}

function formatStatus(status: string): string {
  const normalized = status.trim().toLowerCase();
  if (STATUS_LABELS[normalized]) return STATUS_LABELS[normalized];
  return normalized
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function statusTone(status: string): string {
  switch (status.toLowerCase()) {
    case "completed":
      return "border-emerald-500/30 bg-emerald-950/30 text-emerald-300";
    case "refunded":
      return "border-amber-500/30 bg-amber-950/30 text-amber-300";
    case "expired":
    case "error":
      return "border-rose-500/30 bg-rose-950/30 text-rose-300";
    default:
      return "border-sky-500/30 bg-sky-950/30 text-sky-300";
  }
}

function urlHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "anchor";
  }
}

function formatLastChecked(date: Date | null): string | null {
  if (!date) return null;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatLimit(value: number | null): string | null {
  if (value === null) return null;
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

export const Sep24Modal: React.FC<Sep24ModalProps> = ({
  isOpen,
  onClose,
  initialMode = "deposit",
  initialAccount,
  onCompleted,
}) => {
  const wallet = useContext(WalletContext);
  const connectedAccount = wallet?.publicKey ?? null;

  const [mode, setMode] = useState<Sep24TransactionKind>(initialMode);
  const [info, setInfo] = useState<Sep24Info | null>(null);
  const [isLoadingInfo, setIsLoadingInfo] = useState<boolean>(false);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [infoReloadVersion, setInfoReloadVersion] = useState<number>(0);
  const [amount, setAmount] = useState<string>("");
  const [account, setAccount] = useState<string>("");
  const [fieldErrors, setFieldErrors] = useState<{ amount?: string; account?: string }>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [session, setSession] = useState<Sep24Session | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [hasTimedOut, setHasTimedOut] = useState<boolean>(false);
  const [lastCheckedAt, setLastCheckedAt] = useState<Date | null>(null);
  const [pollCycle, setPollCycle] = useState<number>(0);

  const onCompletedRef = useRef(onCompleted);
  const completedSessionRef = useRef<string | null>(null);

  useEffect(() => {
    onCompletedRef.current = onCompleted;
  }, [onCompleted]);

  useEffect(() => {
    if (!isOpen) return;

    setMode(initialMode);
    setInfo(null);
    setInfoError(null);
    setIsLoadingInfo(true);
    setAmount("");
    setAccount(initialAccount ?? connectedAccount ?? "");
    setFieldErrors({});
    setSubmitError(null);
    setSession(null);
    setPollError(null);
    setHasTimedOut(false);
    setLastCheckedAt(null);
    setPollCycle(0);
    completedSessionRef.current = null;

    // Account prefill is kept in sync by the effect below while the modal stays open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialMode]);

  useEffect(() => {
    if (!isOpen) return;

    setInfoError(null);
    setIsLoadingInfo(true);

    let cancelled = false;
    api
      .get<{ success: boolean; data: Sep24Info }>("/api/v1/sep24/info")
      .then((response) => {
        if (cancelled) return;
        if (response?.data) setInfo(response.data);
        else {
          setInfo(null);
          setInfoError("The SEP-24 anchor returned no capability information.");
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setInfo(null);
        setInfoError(
          error instanceof ApiError
            ? error.message || "Fiat on and off ramp is unavailable."
            : "Could not connect to the SEP-24 anchor service."
        );
      })
      .finally(() => {
        if (!cancelled) setIsLoadingInfo(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, infoReloadVersion]);

  useEffect(() => {
    if (!isOpen) return;
    setAccount((current) => current || initialAccount || connectedAccount || "");
  }, [isOpen, initialAccount, connectedAccount]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isSubmitting) onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [isOpen, isSubmitting, onClose]);

  const activeAsset: Sep24AssetInfo | null = useMemo(() => {
    if (!info) return null;
    return mode === "deposit" ? info.deposit : info.withdraw;
  }, [info, mode]);

  const pollIntervalMs = Math.min(
    30_000,
    Math.max(2_000, info?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS)
  );
  const sessionId = session?.id ?? null;
  const sessionIsTerminal = session ? isTerminalStatus(session.status) : true;

  useEffect(() => {
    if (!isOpen || !sessionId || sessionIsTerminal) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const startedAt = Date.now();

    const poll = async () => {
      if (cancelled) return;
      if (Date.now() - startedAt >= POLL_TIMEOUT_MS) {
        setHasTimedOut(true);
        setPollError("Automatic status checks timed out. You can check the transfer again or reopen the anchor.");
        return;
      }

      try {
        const response = await api.get<{ success: boolean; data: Sep24Session }>(
          `/api/v1/sep24/transactions/${encodeURIComponent(sessionId)}`
        );
        if (cancelled) return;
        if (response?.data) {
          setSession(response.data);
          setLastCheckedAt(new Date());
          setPollError(null);
          setHasTimedOut(false);
          if (isTerminalStatus(response.data.status)) {
            if (completedSessionRef.current !== response.data.id) {
              completedSessionRef.current = response.data.id;
              onCompletedRef.current?.(response.data);
            }
            return;
          }
        }
      } catch (error: unknown) {
        if (cancelled) return;
        setPollError(
          error instanceof ApiError
            ? error.message || "Could not check the anchor transaction status."
            : "Could not check the anchor transaction status."
        );
        if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
          return;
        }
      }

      if (!cancelled) timer = setTimeout(poll, pollIntervalMs);
    };

    timer = setTimeout(poll, pollIntervalMs);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [isOpen, sessionId, sessionIsTerminal, pollIntervalMs, pollCycle]);

  if (!isOpen) return null;

  const validateForm = (): boolean => {
    const nextErrors: { amount?: string; account?: string } = {};
    const normalizedAmount = amount.trim();
    const normalizedAccount = account.trim();
    const minAmount = activeAsset?.minAmount ?? null;
    const maxAmount = activeAsset?.maxAmount ?? null;
    const assetCode = info?.assetCode ?? "USDC";

    if (!/^\d+(\.\d{1,7})?$/.test(normalizedAmount)) {
      nextErrors.amount = "Enter a positive USDC amount with up to 7 decimal places.";
    } else {
      const numericAmount = Number(normalizedAmount);
      if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
        nextErrors.amount = "Amount must be greater than zero.";
      } else if (minAmount !== null && numericAmount < minAmount) {
        nextErrors.amount = `The anchor minimum is ${minAmount} ${assetCode}.`;
      } else if (maxAmount !== null && numericAmount > maxAmount) {
        nextErrors.amount = `The anchor maximum is ${maxAmount} ${assetCode}.`;
      }
    }

    if (!normalizedAccount) {
      nextErrors.account = "Enter the Stellar account that should receive or send USDC.";
    } else if (!STELLAR_PUBLIC_KEY_PATTERN.test(normalizedAccount)) {
      nextErrors.account = "Enter a valid Stellar public key starting with G.";
    }

    setFieldErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const handleCreateSession = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitError(null);
    if (!validateForm()) return;

    setIsSubmitting(true);
    setPollError(null);
    setHasTimedOut(false);
    setLastCheckedAt(null);
    completedSessionRef.current = null;

    try {
      const response = await api.post<{ success: boolean; data: Sep24Session }>(
        `/api/v1/sep24/${mode}`,
        { amount: amount.trim(), account: account.trim() }
      );
      if (!response?.data) {
        throw new Error("The anchor session could not be created.");
      }
      setSession(response.data);
      setLastCheckedAt(new Date());
      if (isTerminalStatus(response.data.status)) {
        completedSessionRef.current = response.data.id;
        onCompletedRef.current?.(response.data);
      }
    } catch (error: unknown) {
      setSubmitError(
        error instanceof ApiError
          ? error.message || "Could not start the anchor transfer."
          : error instanceof Error
            ? error.message
            : "Could not start the anchor transfer."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRefreshStatus = async () => {
    if (!session) return;
    setIsRefreshing(true);
    setPollError(null);
    setHasTimedOut(false);
    try {
      const response = await api.get<{ success: boolean; data: Sep24Session }>(
        `/api/v1/sep24/transactions/${encodeURIComponent(session.id)}`
      );
      if (response?.data) {
        setSession(response.data);
        setLastCheckedAt(new Date());
        if (isTerminalStatus(response.data.status)) {
          if (completedSessionRef.current !== response.data.id) {
            completedSessionRef.current = response.data.id;
            onCompletedRef.current?.(response.data);
          }
          return;
        }
      }
      setPollCycle((cycle) => cycle + 1);
    } catch (error: unknown) {
      setPollError(
        error instanceof ApiError
          ? error.message || "Could not check the anchor transaction status."
          : "Could not check the anchor transaction status."
      );
    } finally {
      setIsRefreshing(false);
    }
  };

  const resetTransfer = () => {
    completedSessionRef.current = null;
    setSession(null);
    setAmount("");
    setSubmitError(null);
    setPollError(null);
    setHasTimedOut(false);
    setLastCheckedAt(null);
    setFieldErrors({});
  };

  const assetCode = info?.assetCode ?? "USDC";
  const minLimit = formatLimit(activeAsset?.minAmount ?? null);
  const maxLimit = formatLimit(activeAsset?.maxAmount ?? null);
  const isModeAvailable = Boolean(activeAsset?.enabled && !activeAsset.authenticationRequired);
  const lastChecked = formatLastChecked(lastCheckedAt);
  const sessionHost = session ? urlHost(session.interactiveUrl) : "";

  const renderModeButton = (option: Sep24TransactionKind, label: string) => {
    const active = mode === option;
    return (
      <button
        key={option}
        type="button"
        role="tab"
        aria-selected={active}
        disabled={Boolean(session) || isSubmitting}
        onClick={() => {
          setMode(option);
          setFieldErrors({});
          setSubmitError(null);
        }}
        className={`flex-1 rounded-lg px-3 py-2 text-xs font-bold transition-colors disabled:cursor-not-allowed ${
          active
            ? "bg-emerald-500 text-slate-950"
            : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
        }`}
      >
        {label}
      </button>
    );
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="sep24-modal-title"
        className={`relative flex max-h-[92vh] w-full flex-col overflow-hidden rounded-2xl border border-pitch-border bg-pitch-surface shadow-2xl ${
          session ? "max-w-3xl" : "max-w-lg"
        }`}
      >
        <div className="flex items-center justify-between border-b border-pitch-border bg-slate-950/70 p-5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-500/20 bg-emerald-500/10 text-emerald-400">
              <IconWallet className="h-5 w-5" />
            </div>
            <div>
              <h2 id="sep24-modal-title" className="text-base font-bold uppercase tracking-tight text-white">
                Fiat On-Ramp
              </h2>
              <p className="mt-0.5 text-xs text-slate-400">
                Deposit or withdraw {assetCode} through a Stellar SEP-24 anchor
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Close SEP-24 transfer modal"
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-800 hover:text-white disabled:opacity-50"
          >
            <IconClose className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5 sm:p-6">
          {isLoadingInfo && !info ? (
            <div className="py-12 text-center text-slate-400" role="status">
              <div className="mx-auto mb-3 inline-block h-8 w-8 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent" />
              <p className="text-xs">Checking anchor capabilities...</p>
            </div>
          ) : infoError ? (
            <div
              role="alert"
              className="space-y-3 rounded-xl border border-rose-500/30 bg-rose-950/30 p-4 text-center"
            >
              <IconAlertCircle className="mx-auto h-6 w-6 text-rose-400" />
              <div>
                <p className="text-sm font-bold text-rose-200">Fiat transfer unavailable</p>
                <p className="mt-1 text-xs text-rose-300/80">{infoError}</p>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setInfoReloadVersion((version) => version + 1)}
              >
                <IconRefresh className="h-3.5 w-3.5" />
                Retry
              </Button>
            </div>
          ) : session ? (
            <div className="space-y-4">
              <div className={`flex items-center justify-between rounded-xl border px-4 py-3 ${statusTone(session.status)}`}>
                <div className="flex items-center gap-2">
                  {session.status.toLowerCase() === "completed" ? (
                    <IconCheck className="h-5 w-5" />
                  ) : (
                    <IconArrowRightLeft className="h-5 w-5" />
                  )}
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wide" aria-live="polite">
                      {formatStatus(session.status)}
                    </p>
                    <p className="mt-0.5 text-[11px] opacity-80">
                      {session.kind === "deposit" ? "Deposit" : "Withdraw"} {session.amount} {session.assetCode}
                    </p>
                  </div>
                </div>
                {!sessionIsTerminal && (
                  <span className="text-[10px] font-semibold uppercase tracking-wider opacity-80">
                    Polling every {Math.round(pollIntervalMs / 1_000)}s
                  </span>
                )}
              </div>

              {session.message && (
                <div className="flex items-start gap-2 rounded-lg border border-slate-700 bg-slate-950/60 p-3 text-xs text-slate-300">
                  <IconInfo className="mt-0.5 h-4 w-4 flex-shrink-0 text-sky-400" />
                  <span>{session.message}</span>
                </div>
              )}

              <div className="overflow-hidden rounded-xl border border-slate-700 bg-white">
                <div className="flex items-center justify-between border-b border-slate-200 bg-slate-100 px-3 py-2 text-[11px] text-slate-600">
                  <span className="truncate font-mono">Interactive anchor · {sessionHost}</span>
                  <a
                    href={session.interactiveUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ml-3 flex-shrink-0 font-bold text-[#37003c] underline"
                  >
                    Open in new tab
                  </a>
                </div>
                <iframe
                  key={session.id}
                  src={session.interactiveUrl}
                  title={`SEP-24 ${session.kind} interactive flow`}
                  className="h-[360px] w-full border-0 sm:h-[420px]"
                  sandbox="allow-forms allow-scripts allow-same-origin allow-popups"
                  referrerPolicy="strict-origin-when-cross-origin"
                />
              </div>

              {pollError && (
                <div
                  role="alert"
                  className="flex flex-col gap-2 rounded-lg border border-amber-500/30 bg-amber-950/30 p-3 text-xs text-amber-200 sm:flex-row sm:items-center sm:justify-between"
                >
                  <span>{pollError}</span>
                  {!sessionIsTerminal && (
                    <button
                      type="button"
                      onClick={handleRefreshStatus}
                      disabled={isRefreshing}
                      className="inline-flex flex-shrink-0 items-center justify-center gap-1.5 rounded-md border border-amber-400/30 px-2.5 py-1 font-bold hover:bg-amber-500/10 disabled:opacity-50"
                    >
                      <IconRefresh className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`} />
                      Check now
                    </button>
                  )}
                </div>
              )}

              {hasTimedOut && !pollError && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-950/30 p-3 text-xs text-amber-200">
                  Status polling paused. You can safely close this modal and return later.
                </div>
              )}

              {session.status.toLowerCase() === "completed" && (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-4 text-center">
                  <IconCheck className="mx-auto h-7 w-7 text-emerald-400" />
                  <p className="mt-2 text-sm font-bold text-white">
                    {session.kind === "deposit" ? "USDC deposit completed" : "USDC withdrawal completed"}
                  </p>
                  {session.stellarTransactionId && (
                    <p className="mt-1 break-all font-mono text-[10px] text-slate-400">
                      Stellar transaction: {session.stellarTransactionId}
                    </p>
                  )}
                </div>
              )}

              {session.status.toLowerCase() === "refunded" && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-4 text-xs text-amber-200">
                  The anchor refunded this transfer. Check the anchor details before starting another session.
                </div>
              )}

              {(session.status.toLowerCase() === "expired" || session.status.toLowerCase() === "error") && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-950/20 p-4 text-xs text-rose-200">
                  {session.status.toLowerCase() === "expired"
                    ? "This anchor session expired before it completed."
                    : "The anchor reported an error for this session."}
                </div>
              )}

              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
                <div className="flex items-center gap-2 text-[11px] text-slate-500">
                  {sessionIsTerminal ? (
                    <IconShield className="h-3.5 w-3.5" />
                  ) : (
                    <span className="inline-block h-3 w-3 animate-pulse rounded-full bg-emerald-400" />
                  )}
                  <span>
                    {lastChecked ? `Last checked ${lastChecked}` : "Waiting for the first status check"}
                  </span>
                </div>
                <div className="flex gap-2">
                  {sessionIsTerminal && (
                    <Button type="button" variant="secondary" size="sm" onClick={resetTransfer}>
                      Start another
                    </Button>
                  )}
                  <Button type="button" variant="primary" size="sm" onClick={onClose}>
                    Close
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <form onSubmit={handleCreateSession} className="space-y-4">
              <div
                role="tablist"
                aria-label="SEP-24 transfer direction"
                className="flex rounded-xl border border-slate-700 bg-slate-950/70 p-1"
              >
                {renderModeButton("deposit", "Deposit USDC")}
                {renderModeButton("withdraw", "Withdraw USDC")}
              </div>

              {!isModeAvailable && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-950/30 p-3 text-xs text-amber-200">
                  <IconAlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                  <span>
                    {activeAsset?.authenticationRequired
                      ? "This anchor requires SEP-10 authorization before interactive transfers."
                      : `${mode === "deposit" ? "Deposits" : "Withdrawals"} are not enabled for ${assetCode} at this anchor.`}
                  </span>
                </div>
              )}

              {(minLimit || maxLimit) && (
                <div className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950/50 px-3 py-2 text-[11px] text-slate-400">
                  <IconInfo className="h-3.5 w-3.5 text-sky-400" />
                  <span>
                    Anchor limits:
                    {minLimit ? ` min ${minLimit} ${assetCode}` : ""}
                    {maxLimit ? ` max ${maxLimit} ${assetCode}` : ""}
                  </span>
                </div>
              )}

              {submitError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-950/30 p-3 text-xs text-rose-200"
                >
                  <IconAlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                  <span>{submitError}</span>
                </div>
              )}

              <div>
                <label htmlFor="sep24-amount" className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Amount ({assetCode})
                </label>
                <input
                  id="sep24-amount"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={amount}
                  onChange={(event) => {
                    setAmount(event.target.value);
                    if (fieldErrors.amount) setFieldErrors((current) => ({ ...current, amount: undefined }));
                  }}
                  placeholder={minLimit ?? "25.00"}
                  disabled={isSubmitting || !isModeAvailable}
                  aria-invalid={Boolean(fieldErrors.amount)}
                  aria-describedby={fieldErrors.amount ? "sep24-amount-error" : undefined}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 font-mono text-sm text-white placeholder-slate-600 focus:border-emerald-500 focus:outline-none disabled:opacity-60"
                />
                {fieldErrors.amount && (
                  <p id="sep24-amount-error" className="mt-1 text-[11px] text-rose-300">
                    {fieldErrors.amount}
                  </p>
                )}
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label htmlFor="sep24-account" className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Stellar account
                  </label>
                  {connectedAccount && account !== connectedAccount && (
                    <button
                      type="button"
                      onClick={() => setAccount(connectedAccount)}
                      className="text-[10px] font-bold text-emerald-400 underline"
                    >
                      Use connected wallet
                    </button>
                  )}
                </div>
                <input
                  id="sep24-account"
                  type="text"
                  value={account}
                  onChange={(event) => {
                    setAccount(event.target.value);
                    if (fieldErrors.account) setFieldErrors((current) => ({ ...current, account: undefined }));
                  }}
                  placeholder="G..."
                  autoComplete="off"
                  spellCheck={false}
                  disabled={isSubmitting || !isModeAvailable}
                  aria-invalid={Boolean(fieldErrors.account)}
                  aria-describedby={fieldErrors.account ? "sep24-account-error" : undefined}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 font-mono text-xs text-white placeholder-slate-600 focus:border-emerald-500 focus:outline-none disabled:opacity-60"
                />
                {fieldErrors.account && (
                  <p id="sep24-account-error" className="mt-1 text-[11px] text-rose-300">
                    {fieldErrors.account}
                  </p>
                )}
              </div>

              <Button
                type="submit"
                variant="primary"
                size="lg"
                isLoading={isSubmitting}
                disabled={isSubmitting || !isModeAvailable}
                className="w-full justify-center py-3 text-xs uppercase tracking-wide"
              >
                {mode === "deposit" ? "Continue to deposit" : "Continue to withdraw"}
              </Button>

              <div className="flex items-start gap-2 text-[11px] leading-relaxed text-slate-500">
                <IconShield className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-emerald-500/80" />
                <span>
                  The anchor&apos;s hosted SEP-24 flow opens in a sandboxed frame. FantasyXI never sees your bank credentials.
                </span>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};

export default Sep24Modal;
