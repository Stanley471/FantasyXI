"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useWallet } from "@/context/WalletContext";
import { Button } from "@/components/ui/Button";
import {
  IconAlertCircle,
  IconCheck,
  IconChevronLeft,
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

function shorten(value: string): string {
  return value.length > 20 ? `${value.slice(0, 10)}...${value.slice(-10)}` : value;
}

function formatNetwork(passphrase: string): string {
  if (passphrase.includes("Test SDF Network")) return "Stellar Testnet";
  if (passphrase.includes("Public Global Stellar Network")) return "Stellar Public";
  if (passphrase.includes("Future Network")) return "Stellar Futurenet";
  return passphrase;
}

function formatTime(timestamp: number | null): string {
  if (!timestamp) return "No expiry";
  return new Date(timestamp * 1000).toLocaleString();
}

function errorMessage(error: unknown): string {
  if (error instanceof Sep7Error || error instanceof Error) return error.message;
  return "Unable to process this SEP-0007 request.";
}

function Sep7PageContent() {
  const searchParams = useSearchParams();
  const initialUri = searchParams.get("uri") ?? "";
  const { publicKey, openConnectModal, signTransaction } = useWallet();

  const [inputUri, setInputUri] = useState(initialUri);
  const [request, setRequest] = useState<ParsedSep7TransactionRequest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const [manualXdr, setManualXdr] = useState("");
  const [result, setResult] = useState<Sep7SubmissionResult | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [copied, setCopied] = useState(false);

  const parseRequest = useCallback((value: string) => {
    setError(null);
    setStatus("");
    setResult(null);
    if (!value.trim()) {
      setRequest(null);
      setError("Paste a web+stellar:tx URI or open a signing link first.");
      return;
    }
    try {
      const parsed = parseSep7Uri(value.trim(), {
        expectedNetworkPassphrase: getSep7DefaultNetworkPassphrase(),
        allowInsecureLocalhost: process.env.NODE_ENV !== "production",
      });
      setRequest(parsed);
    } catch (parseError) {
      setRequest(null);
      setError(errorMessage(parseError));
    }
  }, []);

  useEffect(() => {
    if (initialUri) {
      setInputUri(initialUri);
      parseRequest(initialUri);
    }
  }, [initialUri, parseRequest]);

  const handleCopyUri = async () => {
    if (!request?.uri) return;
    try {
      await navigator.clipboard.writeText(request.uri);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("Could not copy the URI from this browser.");
    }
  };

  const handleSign = async () => {
    if (!request) return;
    if (!publicKey) {
      openConnectModal();
      return;
    }
    setIsBusy(true);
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
    } catch (signError) {
      setError(errorMessage(signError));
      setStatus("");
    } finally {
      setIsBusy(false);
    }
  };

  const handleManualSubmit = async () => {
    if (!request) return;
    if (!manualXdr.trim()) {
      setError("Paste a signed transaction XDR before submitting.");
      return;
    }
    setIsBusy(true);
    setError(null);
    setStatus("Submitting signed transaction...");
    try {
      const submission = await submitSignedSep7Xdr({
        request,
        signedXdr: manualXdr.trim(),
      });
      setResult(submission);
      setStatus("Signed transaction accepted.");
    } catch (submitError) {
      setError(errorMessage(submitError));
      setStatus("");
    } finally {
      setIsBusy(false);
    }
  };

  const summary = request?.summary ?? null;
  const connectedMismatch =
    Boolean(request?.publicKey) && Boolean(publicKey) && request?.publicKey !== publicKey;

  return (
    <div className="mx-auto max-w-4xl space-y-6 pb-12">
      <div>
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-[#37003c] transition-colors"
        >
          <IconChevronLeft className="w-4 h-4" />
          Back to dashboard
        </Link>
      </div>

      <header className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full bg-purple-50 px-3 py-1 text-[10px] font-black uppercase tracking-wider text-[#37003c]">
              <IconShield className="w-3.5 h-3.5" />
              SEP-0007 mobile signing
            </div>
            <h1 className="mt-3 text-2xl font-black uppercase tracking-tight text-slate-900">
              Review signing request
            </h1>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-500 sm:text-sm">
              Verify the Stellar network, source account, operations and expiry before signing. A
              SEP-0007 request never asks for your secret key.
            </p>
          </div>
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-[11px] text-emerald-800 max-w-xs">
            <p className="font-bold">Security reminder</p>
            <p className="mt-1 leading-relaxed">
              Only sign transactions you initiated in a trusted FantasyXI tab. Check every operation
              before approving.
            </p>
          </div>
        </div>
      </header>

      <section className="rounded-3xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm space-y-4">
        <div>
          <label htmlFor="sep7-uri-input" className="block text-xs font-bold text-slate-700">
            SEP-0007 URI
          </label>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Paste a <code className="font-mono text-emerald-700">web+stellar:tx</code> link or open
            one from your mobile wallet.
          </p>
        </div>
        <textarea
          id="sep7-uri-input"
          value={inputUri}
          onChange={(event) => setInputUri(event.target.value)}
          rows={4}
          placeholder="web+stellar:tx?xdr=...&msg=...&network_passphrase=..."
          className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-[11px] font-mono text-slate-700 outline-none focus:border-[#37003c] focus:bg-white"
        />
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="primary"
            onClick={() => parseRequest(inputUri)}
            disabled={!inputUri.trim() || isBusy}
          >
            Inspect request
          </Button>
          {request?.uri && (
            <Button
              type="button"
              variant="secondary"
              onClick={handleCopyUri}
              leftIcon={<IconCopy className="w-3.5 h-3.5" />}
            >
              {copied ? "Copied" : "Copy URI"}
            </Button>
          )}
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs font-medium text-rose-900"
        >
          <IconAlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-rose-500" />
          <span>{error}</span>
        </div>
      )}

      {result && (
        <section className="rounded-3xl border border-emerald-200 bg-emerald-50 p-6 text-center space-y-2">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-emerald-300 bg-emerald-100 text-emerald-700">
            <IconCheck className="w-6 h-6" />
          </div>
          <h2 className="text-base font-black text-emerald-950">
            {result.submittedVia === "callback"
              ? "Signed transaction delivered to callback"
              : "Transaction submitted to Stellar"}
          </h2>
          <p className="break-all font-mono text-[11px] text-emerald-800">{result.txHash}</p>
        </section>
      )}

      {request && summary && !result && (
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-[1.35fr_1fr]">
          <div className="rounded-3xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-sm font-black uppercase tracking-wider text-slate-900">
                Transaction summary
              </h2>
              <span
                className={`rounded-full px-2.5 py-1 text-[10px] font-black uppercase tracking-wider ${
                  summary.expired
                    ? "bg-rose-100 text-rose-700"
                    : "bg-emerald-100 text-emerald-700"
                }`}
              >
                {summary.expired ? "Expired" : "Active"}
              </span>
            </div>

            {summary.expired && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                This request expired on {formatTime(summary.expiresAtUnix)}. Return to the
                originating app and generate a fresh transaction.
              </div>
            )}

            <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Network
                </dt>
                <dd className="mt-1 font-mono font-bold text-slate-900">
                  {formatNetwork(request.networkPassphrase)}
                </dd>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Operations
                </dt>
                <dd className="mt-1 font-mono font-bold text-slate-900">
                  {summary.operationCount}
                </dd>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Expiry
                </dt>
                <dd className="mt-1 font-mono font-bold text-slate-900">
                  {formatTime(summary.expiresAtUnix)}
                </dd>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Callback
                </dt>
                <dd className="mt-1 font-mono font-bold text-slate-900">
                  {request.callbackUrl ? "Configured" : "Direct RPC submit"}
                </dd>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 sm:col-span-2">
                <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Source account
                </dt>
                <dd className="mt-1 break-all font-mono text-[11px] text-slate-800">
                  {summary.sourceAccount || "Unknown"}
                </dd>
              </div>
              {request.originDomain && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 sm:col-span-2">
                  <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    Origin domain
                  </dt>
                  <dd className="mt-1 font-mono text-[11px] text-slate-800">
                    {request.originDomain}
                  </dd>
                </div>
              )}
            </dl>

            {request.message && (
              <div className="rounded-xl border border-purple-200 bg-purple-50 p-3">
                <div className="text-[10px] font-bold uppercase tracking-wider text-purple-700">
                  Request message
                </div>
                <p className="mt-1 whitespace-pre-wrap text-xs text-slate-800">
                  {request.message}
                </p>
              </div>
            )}

            <div className="space-y-2">
              <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-700">
                Operations
              </h3>
              {summary.operations.length === 0 ? (
                <p className="text-xs text-slate-500">No operations in this envelope.</p>
              ) : (
                <ul className="space-y-2">
                  {summary.operations.map((operation) => (
                    <li
                      key={`${operation.index}-${operation.type}`}
                      className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700"
                    >
                      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#37003c] font-mono text-[10px] font-bold text-white">
                        {operation.index + 1}
                      </span>
                      <span>
                        <span className="block font-bold text-slate-900">
                          {operation.type}
                        </span>
                        <span className="block text-[11px] text-slate-500">
                          {operation.description}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="space-y-4">
            <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
              <h2 className="text-sm font-black uppercase tracking-wider text-slate-900">
                Sign and submit
              </h2>
              {request.publicKey && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-600">
                  <span className="block font-bold uppercase tracking-wider text-[10px] text-slate-500">
                    Bound signer
                  </span>
                  <span className="mt-1 block break-all font-mono text-slate-800">
                    {shorten(request.publicKey)}
                  </span>
                </div>
              )}

              {connectedMismatch && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  This request is bound to a different Stellar account. Switch wallets before
                  signing.
                </div>
              )}

              {publicKey ? (
                <Button
                  type="button"
                  variant="primary"
                  size="lg"
                  onClick={handleSign}
                  isLoading={isBusy}
                  disabled={isBusy || summary.expired || connectedMismatch}
                  className="w-full justify-center"
                  leftIcon={<IconWallet className="w-4 h-4" />}
                >
                  Sign request with wallet
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  size="lg"
                  onClick={openConnectModal}
                  disabled={isBusy || summary.expired}
                  className="w-full justify-center"
                  leftIcon={<IconWallet className="w-4 h-4" />}
                >
                  Connect wallet to sign
                </Button>
              )}

              <button
                type="button"
                onClick={() => setShowDetails((current) => !current)}
                className="w-full text-center text-[11px] font-semibold text-slate-500 hover:text-[#37003c] underline"
              >
                {showDetails ? "Hide signed XDR submission" : "I signed in another wallet"}
              </button>

              {showDetails && (
                <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <label
                    htmlFor="sep7-page-signed-xdr"
                    className="block text-[10px] font-bold uppercase tracking-wider text-slate-500"
                  >
                    Signed transaction XDR
                  </label>
                  <textarea
                    id="sep7-page-signed-xdr"
                    value={manualXdr}
                    onChange={(event) => setManualXdr(event.target.value)}
                    rows={4}
                    placeholder="Paste signed XDR..."
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px] font-mono text-slate-700 outline-none focus:border-[#37003c]"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={handleManualSubmit}
                    isLoading={isBusy}
                    disabled={isBusy || summary.expired || !manualXdr.trim()}
                    className="w-full justify-center"
                  >
                    Submit signed XDR
                  </Button>
                </div>
              )}

              {status && !error && (
                <p role="status" className="text-center text-xs text-slate-500">
                  {status}
                </p>
              )}
            </div>

            <div className="rounded-3xl border border-slate-200 bg-slate-50 p-5 text-[11px] leading-relaxed text-slate-600 space-y-2">
              <h3 className="text-xs font-black uppercase tracking-wider text-slate-800">
                How SEP-0007 works
              </h3>
              <p>
                A SEP-0007 link carries a prepared Stellar transaction. The wallet signs it and
                either posts the signed envelope to the request callback URL or submits it directly
                to Stellar RPC.
              </p>
              <p>
                This handler validates the custom URI scheme, transaction XDR, network passphrase,
                callback URL, expiry and signer binding before enabling signature.
              </p>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

export default function Sep7Page() {
  return (
    <Suspense
      fallback={
        <div className="py-24 text-center text-slate-400" role="status">
          <div className="mb-3 inline-block h-8 w-8 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent" />
          <p className="text-xs">Loading SEP-0007 signing request...</p>
        </div>
      }
    >
      <Sep7PageContent />
    </Suspense>
  );
}
