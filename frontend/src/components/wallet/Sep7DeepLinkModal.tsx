"use client";

import React, { useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { useWallet } from "@/context/WalletContext";
import { Button } from "@/components/ui/Button";
import {
  IconAlertCircle,
  IconCheck,
  IconClose,
  IconCopy,
  IconShield,
  IconWallet,
} from "@/components/ui/Icons";
import {
  Sep7Error,
  getSep7DefaultNetworkPassphrase,
  parseSep7Uri,
  signAndSubmitSep7Request,
  submitSignedSep7Xdr,
  type ParsedSep7TransactionRequest,
  type Sep7SubmissionResult,
} from "@/lib/stellar/sep7";

export interface Sep7DeepLinkModalProps {
  isOpen: boolean;
  onClose: () => void;
  uri: string | null;
  title?: string;
  description?: string;
  onSubmitted?: (result: Sep7SubmissionResult) => void;
}

function formatNetwork(passphrase: string): string {
  if (passphrase.includes("Test SDF Network")) return "Stellar Testnet";
  if (passphrase.includes("Public Global Stellar Network")) return "Stellar Public";
  if (passphrase.includes("Future Network")) return "Stellar Futurenet";
  return passphrase;
}

function formatUnixTime(timestamp: number | null): string {
  if (!timestamp) return "No expiry";
  return new Date(timestamp * 1000).toLocaleString();
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Sep7Error) return error.message;
  if (error instanceof Error) return error.message;
  return "Could not process the SEP-0007 signing request.";
}

export const Sep7DeepLinkModal: React.FC<Sep7DeepLinkModalProps> = ({
  isOpen,
  onClose,
  uri,
  title = "Sign with a mobile wallet",
  description = "Scan the QR code or open this SEP-0007 link in a Stellar wallet.",
  onSubmitted,
}) => {
  const { publicKey, openConnectModal, signTransaction } = useWallet();
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string>("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showManual, setShowManual] = useState(false);
  const [manualXdr, setManualXdr] = useState("");
  const [copied, setCopied] = useState(false);
  const [result, setResult] = useState<Sep7SubmissionResult | null>(null);

  const { request, parseError } = useMemo<{
    request: ParsedSep7TransactionRequest | null;
    parseError: string | null;
  }>(() => {
    if (!uri) return { request: null, parseError: "No signing request is available." };
    try {
      return {
        request: parseSep7Uri(uri, {
          expectedNetworkPassphrase: getSep7DefaultNetworkPassphrase(),
          allowInsecureLocalhost: process.env.NODE_ENV !== "production",
        }),
        parseError: null,
      };
    } catch (parseErr) {
      return { request: null, parseError: getErrorMessage(parseErr) };
    }
  }, [uri]);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setStatus("");
    setResult(null);
    setManualXdr("");
    setShowManual(false);
    setCopied(false);
  }, [isOpen, uri]);

  useEffect(() => {
    if (!isOpen || !uri || parseError) {
      setQrDataUrl(null);
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(uri, {
      width: 240,
      margin: 1,
      errorCorrectionLevel: "M",
      color: { dark: "#0f172a", light: "#ffffff" },
    })
      .then((dataUrl) => {
        if (!cancelled) setQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, uri, parseError]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isSubmitting) onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isOpen, isSubmitting, onClose]);

  if (!isOpen) return null;

  const handleCopy = async () => {
    if (!uri) return;
    try {
      await navigator.clipboard.writeText(uri);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("Could not copy the link. Select and copy it manually.");
    }
  };

  const handleConnectedSign = async () => {
    if (!request) return;
    if (!publicKey) {
      openConnectModal();
      return;
    }
    if (request.summary.expired) {
      setError("This signing request has expired. Return to the app and create a new request.");
      return;
    }

    setIsSubmitting(true);
    setError(null);
    setStatus("Awaiting signature in your connected wallet...");
    try {
      const submission = await signAndSubmitSep7Request({
        request,
        signerPublicKey: publicKey,
        signTransaction,
      });
      setResult(submission);
      setStatus("Signing request completed.");
      onSubmitted?.(submission);
    } catch (signErr) {
      setError(getErrorMessage(signErr));
      setStatus("");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleManualSubmit = async () => {
    if (!request) return;
    if (!manualXdr.trim()) {
      setError("Paste the signed transaction XDR returned by your mobile wallet.");
      return;
    }
    setIsSubmitting(true);
    setError(null);
    setStatus("Submitting signed transaction...");
    try {
      const submission = await submitSignedSep7Xdr({
        request,
        signedXdr: manualXdr.trim(),
      });
      setResult(submission);
      setStatus("Signed transaction accepted.");
      onSubmitted?.(submission);
    } catch (submitErr) {
      setError(getErrorMessage(submitErr));
      setStatus("");
    } finally {
      setIsSubmitting(false);
    }
  };

  const summary = request?.summary;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isSubmitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="sep7-modal-title"
        className="w-full max-w-xl max-h-[92vh] overflow-y-auto rounded-2xl bg-slate-900 border border-slate-700 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 p-5 border-b border-slate-800">
          <div>
            <h2 id="sep7-modal-title" className="text-base font-black text-white">
              {title}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">{description}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Close SEP-0007 modal"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <IconClose className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {parseError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-200"
            >
              <IconAlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-rose-400" />
              <span>{parseError}</span>
            </div>
          )}

          {request && summary && (
            <>
              {summary.expired && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-950/30 p-3 text-xs text-amber-200"
                >
                  <IconAlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-amber-400" />
                  <span>
                    This request expired on {formatUnixTime(summary.expiresAtUnix)}. Ask the app to
                    generate a fresh transaction.
                  </span>
                </div>
              )}

              {!result && (
                <div className="grid grid-cols-1 sm:grid-cols-[220px_1fr] gap-4">
                  <div className="rounded-2xl bg-white p-3 flex flex-col items-center justify-center min-h-[220px]">
                    {qrDataUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={qrDataUrl}
                        alt="QR code containing the SEP-0007 mobile signing link"
                        className="w-48 h-48"
                      />
                    ) : (
                      <div className="text-center text-[11px] text-slate-500 px-4">
                        {uri ? "Generating QR code..." : "No link available"}
                      </div>
                    )}
                  </div>

                  <div className="space-y-3">
                    <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs text-slate-300 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500">Network</span>
                        <span className="font-mono font-semibold text-emerald-400">
                          {formatNetwork(request.networkPassphrase)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500">Operations</span>
                        <span className="font-mono font-semibold text-white">
                          {summary.operationCount}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500">Fee</span>
                        <span className="font-mono font-semibold text-white">
                          {summary.fee ? `${summary.fee} stroops` : "Network fee"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500">Expiry</span>
                        <span className="font-mono text-slate-300">
                          {formatUnixTime(summary.expiresAtUnix)}
                        </span>
                      </div>
                      {summary.sourceAccount && (
                        <div className="pt-1 border-t border-slate-800">
                          <div className="text-[10px] uppercase tracking-wider text-slate-500">
                            Source account
                          </div>
                          <div
                            className="font-mono text-[11px] text-slate-300 break-all mt-0.5"
                            title={summary.sourceAccount}
                          >
                            {summary.sourceAccount}
                          </div>
                        </div>
                      )}
                    </div>

                    {request.message && (
                      <div className="rounded-xl border border-purple-500/30 bg-purple-950/20 p-3">
                        <div className="text-[10px] uppercase tracking-wider text-purple-300 font-bold">
                          Request message
                        </div>
                        <p className="text-xs text-slate-200 mt-1 whitespace-pre-wrap">
                          {request.message}
                        </p>
                      </div>
                    )}

                    {summary.operations.length > 0 && (
                      <ul className="space-y-1.5 text-[11px] text-slate-300">
                        {summary.operations.slice(0, 4).map((operation) => (
                          <li
                            key={`${operation.index}-${operation.type}`}
                            className="flex items-start gap-2 rounded-lg bg-slate-950/50 border border-slate-800 px-2.5 py-2"
                          >
                            <IconShield className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                            <span>{operation.description}</span>
                          </li>
                        ))}
                        {summary.operations.length > 4 && (
                          <li className="text-slate-500">
                            + {summary.operations.length - 4} more operation(s)
                          </li>
                        )}
                      </ul>
                    )}
                  </div>
                </div>
              )}

              {result && (
                <div className="rounded-2xl border border-emerald-500/40 bg-emerald-950/25 p-5 text-center space-y-2">
                  <div className="w-11 h-11 mx-auto rounded-full bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
                    <IconCheck className="w-6 h-6" />
                  </div>
                  <h3 className="text-sm font-black text-white">
                    {result.submittedVia === "callback"
                      ? "Signed transaction sent to callback"
                      : "Transaction submitted to Stellar"}
                  </h3>
                  <p className="text-[11px] text-slate-400 break-all font-mono">
                    {result.txHash}
                  </p>
                </div>
              )}

              {!result && (
                <div className="space-y-2.5">
                  {uri && !summary.expired && (
                    <div className="flex flex-col sm:flex-row gap-2">
                      <a
                        href={uri}
                        className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black uppercase tracking-wider transition-colors"
                      >
                        <IconWallet className="w-4 h-4" />
                        Open mobile wallet
                      </a>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={handleCopy}
                        className="justify-center bg-slate-800 text-slate-200 border-slate-700 hover:bg-slate-700"
                        leftIcon={<IconCopy className="w-3.5 h-3.5" />}
                      >
                        {copied ? "Copied" : "Copy link"}
                      </Button>
                    </div>
                  )}

                  {uri && (
                    <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2">
                      <textarea
                        readOnly
                        value={uri}
                        aria-label="SEP-0007 URI"
                        rows={2}
                        className="w-full resize-none bg-transparent text-[10px] font-mono text-slate-400 outline-none break-all"
                      />
                    </div>
                  )}

                  {!summary.expired && (
                    <div className="flex flex-col sm:flex-row gap-2">
                      {publicKey ? (
                        <Button
                          type="button"
                          variant="primary"
                          onClick={handleConnectedSign}
                          isLoading={isSubmitting}
                          disabled={isSubmitting}
                          className="flex-1 justify-center"
                          leftIcon={<IconWallet className="w-4 h-4" />}
                        >
                          Sign with connected wallet
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="primary"
                          onClick={openConnectModal}
                          disabled={isSubmitting}
                          className="flex-1 justify-center"
                          leftIcon={<IconWallet className="w-4 h-4" />}
                        >
                          Connect wallet to sign
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => setShowManual((current) => !current)}
                        disabled={isSubmitting}
                        className="justify-center bg-slate-800 text-slate-200 border-slate-700 hover:bg-slate-700"
                      >
                        {showManual ? "Hide manual entry" : "Paste signed XDR"}
                      </Button>
                    </div>
                  )}

                  {showManual && !summary.expired && (
                    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2">
                      <label
                        htmlFor="sep7-signed-xdr"
                        className="block text-[10px] font-bold uppercase tracking-wider text-slate-400"
                      >
                        Signed transaction XDR
                      </label>
                      <textarea
                        id="sep7-signed-xdr"
                        value={manualXdr}
                        onChange={(event) => setManualXdr(event.target.value)}
                        rows={4}
                        placeholder="Paste the signed XDR returned by your mobile wallet..."
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-[11px] font-mono text-slate-200 outline-none focus:border-emerald-500"
                      />
                      <Button
                        type="button"
                        variant="primary"
                        onClick={handleManualSubmit}
                        isLoading={isSubmitting}
                        disabled={isSubmitting || !manualXdr.trim()}
                        className="w-full justify-center"
                      >
                        Submit signed transaction
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {status && !error && (
            <p role="status" className="text-xs text-slate-400 text-center">
              {status}
            </p>
          )}
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-200"
            >
              <IconAlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default Sep7DeepLinkModal;
