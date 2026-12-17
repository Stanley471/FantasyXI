import { Networks, StrKey, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import type { WalletTransactionSigner } from "./sorobanDeposit";

export const SEP7_SCHEME = "web+stellar:";
export const SEP7_TX_OPERATION = "tx";
export const SEP7_MAX_MESSAGE_LENGTH = 300;
const SEP7_MAX_URI_LENGTH = 100_000;
const DEFAULT_RPC_URL =
  process.env.NEXT_PUBLIC_STELLAR_SOROBAN_RPC_URL || "https://soroban-testnet.stellar.org";
const FQDN_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const ALLOWED_TX_PARAMS = new Set([
  "xdr",
  "msg",
  "callback",
  "pubkey",
  "network_passphrase",
  "origin_domain",
  "signature",
  "replace",
  "chain",
]);

export type Sep7ErrorCode =
  | "invalid_uri"
  | "invalid_scheme"
  | "unsupported_operation"
  | "unsupported_parameter"
  | "missing_xdr"
  | "invalid_xdr"
  | "invalid_network"
  | "invalid_callback"
  | "nested_callback"
  | "invalid_origin"
  | "invalid_pubkey"
  | "public_key_mismatch"
  | "invalid_message"
  | "invalid_signature"
  | "invalid_replace"
  | "not_yet_valid"
  | "expired"
  | "signing_failed"
  | "invalid_signed_xdr"
  | "submission_failed";

export class Sep7Error extends Error {
  readonly code: Sep7ErrorCode;

  constructor(code: Sep7ErrorCode, message: string) {
    super(message);
    this.name = "Sep7Error";
    this.code = code;
  }
}

export interface Sep7OperationSummary {
  index: number;
  type: string;
  description: string;
}

export interface Sep7TransactionSummary {
  sourceAccount: string;
  fee: string;
  operationCount: number;
  operations: Sep7OperationSummary[];
  minTime: string | null;
  maxTime: string | null;
  expiresAtUnix: number | null;
  expired: boolean;
}

export interface Sep7TransactionRequestInput {
  xdr: string;
  message?: string;
  callbackUrl?: string;
  networkPassphrase?: string;
  originDomain?: string;
  publicKey?: string;
  signature?: string;
  replaceXdr?: string;
  chain?: string;
}

export interface ParseSep7Options {
  expectedNetworkPassphrase?: string;
  nowSeconds?: number;
  allowInsecureLocalhost?: boolean;
}

export interface ParsedSep7TransactionRequest {
  uri: string;
  xdr: string;
  message: string | null;
  callbackUrl: string | null;
  networkPassphrase: string;
  originDomain: string | null;
  publicKey: string | null;
  signature: string | null;
  replaceXdr: string | null;
  chain: string | null;
  summary: Sep7TransactionSummary;
}

export interface Sep7SubmissionResult {
  submittedVia: "callback" | "rpc";
  txHash: string;
  ledger?: number;
  callbackResponse?: unknown;
}

export interface SubmitSignedSep7Options {
  request: ParsedSep7TransactionRequest;
  signedXdr: string;
  rpcUrl?: string;
  server?: Pick<rpc.Server, "sendTransaction" | "getTransaction">;
  fetchImpl?: typeof fetch;
  pollAttempts?: number;
  pollIntervalMs?: number;
  nowSeconds?: number;
}

export interface SignAndSubmitSep7Options {
  request: ParsedSep7TransactionRequest;
  signerPublicKey: string;
  signTransaction: WalletTransactionSigner;
  rpcUrl?: string;
  server?: Pick<rpc.Server, "sendTransaction" | "getTransaction">;
  fetchImpl?: typeof fetch;
  pollAttempts?: number;
  pollIntervalMs?: number;
  nowSeconds?: number;
}

type DecodedEnvelope = ReturnType<typeof TransactionBuilder.fromXDR>;

interface TransactionShape {
  source?: string;
  fee?: string | number;
  operations?: unknown[];
  timeBounds?: {
    minTime?: string | number;
    maxTime?: string | number;
  } | null;
  innerTransaction?: TransactionShape;
  hash?: () => { toString: (encoding?: string) => string };
}

export function getSep7DefaultNetworkPassphrase(): string {
  return process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;
}

function normalizeBase64Xdr(value: string): string {
  return value.trim().replace(/ /g, "+").replace(/\n/g, "").replace(/\r/g, "");
}

function bytesToHex(bytes: Uint8Array): string {
  let result = "";
  for (const byte of bytes) {
    result += byte.toString(16).padStart(2, "0");
  }
  return result;
}

function decodeEnvelope(
  xdr: string,
  networkPassphrase: string,
  code: Sep7ErrorCode
): DecodedEnvelope {
  const normalized = normalizeBase64Xdr(xdr);
  if (!normalized || normalized.length % 4 !== 0 || !BASE64_PATTERN.test(normalized)) {
    throw new Sep7Error(code, "Transaction envelope XDR is not valid base64.");
  }
  try {
    return TransactionBuilder.fromXDR(normalized, networkPassphrase);
  } catch {
    throw new Sep7Error(code, "Transaction envelope XDR could not be decoded.");
  }
}

function unwrapTransaction(envelope: DecodedEnvelope): TransactionShape {
  const candidate = envelope as unknown as TransactionShape;
  return candidate.innerTransaction ?? candidate;
}

function envelopeSignatureCount(envelope: DecodedEnvelope): number {
  const candidate = envelope as unknown as { signatures?: unknown[] };
  return Array.isArray(candidate.signatures) ? candidate.signatures.length : 0;
}

function parseTimeBound(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function describeOperation(operation: unknown, index: number): Sep7OperationSummary {
  const record =
    operation && typeof operation === "object"
      ? (operation as Record<string, unknown>)
      : {};
  const type = typeof record.type === "string" ? record.type : "unknown";
  let description = type;

  if (type === "payment") {
    const destination =
      typeof record.destination === "string" ? record.destination : "recipient";
    const amount =
      typeof record.amount === "string" || typeof record.amount === "number"
        ? String(record.amount)
        : "";
    const asset =
      record.asset && typeof record.asset === "object"
        ? (record.asset as Record<string, unknown>)
        : null;
    const assetCode =
      asset && typeof asset.code === "string" ? asset.code : null;
    description = assetCode
      ? `Send ${amount} ${assetCode} to ${destination}`
      : `Send ${amount} to ${destination}`;
  } else if (type === "invokeHostFunction") {
    description = "Invoke a Soroban smart contract function";
  } else if (type === "createAccount") {
    const destination =
      typeof record.destination === "string" ? record.destination : "new account";
    description = `Create Stellar account ${destination}`;
  } else if (type === "changeTrust") {
    description = "Update a Stellar asset trustline";
  } else if (type === "manageData") {
    description = "Write Stellar account data";
  } else if (type === "setOptions") {
    description = "Update Stellar account options";
  }

  return { index, type, description };
}

function summarizeTransaction(
  envelope: DecodedEnvelope,
  nowSeconds: number
): Sep7TransactionSummary {
  const inner = unwrapTransaction(envelope);
  const operations = Array.isArray(inner.operations)
    ? inner.operations.map((operation, index) => describeOperation(operation, index))
    : [];
  const minBound = parseTimeBound(inner.timeBounds?.minTime);
  const maxBound = parseTimeBound(inner.timeBounds?.maxTime);
  const expiresAtUnix = maxBound !== null && maxBound > 0 ? maxBound : null;

  return {
    sourceAccount: typeof inner.source === "string" ? inner.source : "",
    fee: inner.fee !== undefined && inner.fee !== null ? String(inner.fee) : "",
    operationCount: operations.length,
    operations,
    minTime: minBound !== null ? String(minBound) : null,
    maxTime: maxBound !== null ? String(maxBound) : null,
    expiresAtUnix,
    expired: expiresAtUnix !== null && nowSeconds > expiresAtUnix,
  };
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function containsNestedSep7Scheme(value: string): boolean {
  const lower = value.toLowerCase();
  const decoded = safeDecode(lower);
  return (
    lower.includes("web+stellar:") ||
    decoded.includes("web+stellar:") ||
    lower.startsWith("url:") ||
    decoded.startsWith("url:")
  );
}

export function normalizeSep7CallbackUrl(
  raw: string,
  options?: { allowInsecureLocalhost?: boolean }
): string {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Sep7Error("invalid_callback", "Callback URL is required.");
  }
  let candidate = raw.trim();
  if (candidate.toLowerCase().startsWith("url:")) {
    candidate = candidate.slice(4).trim();
  }
  if (!candidate || containsNestedSep7Scheme(candidate)) {
    throw new Sep7Error(
      "nested_callback",
      "Callback URL cannot contain another SEP-0007 or url: redirect."
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Sep7Error("invalid_callback", "Callback URL is not a valid URL.");
  }
  if (parsed.username || parsed.password) {
    throw new Sep7Error("invalid_callback", "Callback URL cannot contain credentials.");
  }
  const localHost =
    parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  const insecureLocal =
    parsed.protocol === "http:" && localHost && options?.allowInsecureLocalhost === true;
  if (parsed.protocol !== "https:" && !insecureLocal) {
    throw new Sep7Error("invalid_callback", "Callback URL must use HTTPS.");
  }
  return parsed.toString();
}

export function validateSep7OriginDomain(raw: string): string {
  const candidate = raw.trim().toLowerCase().replace(/\.$/, "");
  if (
    !candidate ||
    candidate.length > 253 ||
    candidate.includes("://") ||
    candidate.includes("/") ||
    candidate.includes("?") ||
    candidate.includes("#") ||
    candidate.includes("@") ||
    candidate.includes(":")
  ) {
    throw new Sep7Error("invalid_origin", "Origin domain must be a bare FQDN.");
  }
  if (candidate !== "localhost" && candidate !== "127.0.0.1" && !FQDN_PATTERN.test(candidate)) {
    throw new Sep7Error("invalid_origin", "Origin domain must be a valid FQDN.");
  }
  return candidate;
}

function validateMessage(message: string): string {
  if (typeof message !== "string") {
    throw new Sep7Error("invalid_message", "SEP-0007 message must be text.");
  }
  if (message.includes("\u0000")) {
    throw new Sep7Error("invalid_message", "SEP-0007 message contains a null byte.");
  }
  if (Array.from(message).length > SEP7_MAX_MESSAGE_LENGTH) {
    throw new Sep7Error(
      "invalid_message",
      `SEP-0007 message cannot exceed ${SEP7_MAX_MESSAGE_LENGTH} characters.`
    );
  }
  return message;
}

function validateSignature(signature: string): string {
  const value = signature.trim();
  if (!value || value.length > 1024 || /\s/.test(value)) {
    throw new Sep7Error("invalid_signature", "SEP-0007 signature parameter is malformed.");
  }
  return value;
}

function validateNetworkPassphrase(passphrase: string): string {
  const value = passphrase.trim();
  if (!value || value.length > 256 || /[\u0000-\u001f]/.test(value)) {
    throw new Sep7Error("invalid_network", "Network passphrase is malformed.");
  }
  return value;
}

function encodeQuery(entries: Array<[string, string | undefined]>): string {
  return entries
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
}

export function buildSep7TransactionUri(
  input: Sep7TransactionRequestInput,
  options?: { allowInsecureLocalhost?: boolean }
): string {
  const networkPassphrase = validateNetworkPassphrase(
    input.networkPassphrase || getSep7DefaultNetworkPassphrase()
  );
  const xdr = normalizeBase64Xdr(input.xdr);
  if (!xdr) {
    throw new Sep7Error("missing_xdr", "A transaction XDR is required to build a SEP-0007 URI.");
  }
  decodeEnvelope(xdr, networkPassphrase, "invalid_xdr");

  const message =
    input.message !== undefined ? validateMessage(input.message) : undefined;
  const callbackUrl =
    input.callbackUrl !== undefined
      ? normalizeSep7CallbackUrl(input.callbackUrl, options)
      : undefined;
  const originDomain =
    input.originDomain !== undefined
      ? validateSep7OriginDomain(input.originDomain)
      : typeof window !== "undefined"
        ? validateSep7OriginDomain(window.location.hostname)
        : undefined;
  let publicKey: string | undefined;
  if (input.publicKey !== undefined) {
    if (!StrKey.isValidEd25519PublicKey(input.publicKey)) {
      throw new Sep7Error("invalid_pubkey", "Signer public key is not a valid Stellar address.");
    }
    publicKey = input.publicKey;
  }
  const signature =
    input.signature !== undefined ? validateSignature(input.signature) : undefined;
  if (signature && !originDomain) {
    throw new Sep7Error(
      "invalid_origin",
      "Signed SEP-0007 requests must include origin_domain."
    );
  }
  let replaceXdr: string | undefined;
  if (input.replaceXdr !== undefined) {
    replaceXdr = normalizeBase64Xdr(input.replaceXdr);
    decodeEnvelope(replaceXdr, networkPassphrase, "invalid_replace");
  }
  const chain =
    input.chain !== undefined && input.chain.trim()
      ? input.chain.trim().slice(0, 128)
      : undefined;

  const query = encodeQuery([
    ["xdr", xdr],
    ["msg", message],
    ["callback", callbackUrl ? `url:${callbackUrl}` : undefined],
    ["network_passphrase", networkPassphrase],
    ["origin_domain", originDomain],
    ["pubkey", publicKey],
    ["signature", signature],
    ["replace", replaceXdr],
    ["chain", chain],
  ]);
  return `${SEP7_SCHEME}${SEP7_TX_OPERATION}?${query}`;
}

export function parseSep7Uri(
  uri: string,
  options?: ParseSep7Options
): ParsedSep7TransactionRequest {
  if (typeof uri !== "string" || !uri.trim() || uri.length > SEP7_MAX_URI_LENGTH) {
    throw new Sep7Error("invalid_uri", "SEP-0007 URI is empty or too large.");
  }

  let parsed: URL;
  try {
    parsed = new URL(uri.trim());
  } catch {
    throw new Sep7Error("invalid_uri", "SEP-0007 URI is not a valid URL.");
  }
  if (parsed.protocol.toLowerCase() !== SEP7_SCHEME) {
    throw new Sep7Error(
      "invalid_scheme",
      "URI must use the web+stellar: scheme."
    );
  }
  const operation = `${parsed.hostname}${parsed.pathname}`
    .replace(/^\/+/, "")
    .split("/")
    .filter(Boolean)[0]
    ?.toLowerCase();
  if (operation !== SEP7_TX_OPERATION) {
    throw new Sep7Error(
      "unsupported_operation",
      "Only web+stellar:tx signing requests are supported."
    );
  }

  const params = new Map<string, string>();
  for (const [rawKey, value] of parsed.searchParams.entries()) {
    const key = rawKey.toLowerCase();
    if (!ALLOWED_TX_PARAMS.has(key)) {
      throw new Sep7Error(
        "unsupported_parameter",
        `Unsupported SEP-0007 parameter: ${rawKey}`
      );
    }
    if (params.has(key)) {
      throw new Sep7Error(
        "invalid_uri",
        `Duplicate SEP-0007 parameter: ${rawKey}`
      );
    }
    params.set(key, value);
  }

  const xdrParam = params.get("xdr");
  if (!xdrParam) {
    throw new Sep7Error("missing_xdr", "SEP-0007 transaction request is missing xdr.");
  }
  const xdr = normalizeBase64Xdr(xdrParam);
  const uriNetwork = params.get("network_passphrase");
  const expectedNetwork = options?.expectedNetworkPassphrase
    ? validateNetworkPassphrase(options.expectedNetworkPassphrase)
    : undefined;
  const networkPassphrase = uriNetwork
    ? validateNetworkPassphrase(uriNetwork)
    : expectedNetwork || getSep7DefaultNetworkPassphrase();
  if (expectedNetwork && networkPassphrase !== expectedNetwork) {
    throw new Sep7Error(
      "invalid_network",
      "SEP-0007 network passphrase does not match this application's network."
    );
  }

  const envelope = decodeEnvelope(xdr, networkPassphrase, "invalid_xdr");
  const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const summary = summarizeTransaction(envelope, nowSeconds);

  const callbackParam = params.get("callback");
  const callbackUrl = callbackParam
    ? normalizeSep7CallbackUrl(callbackParam, {
        allowInsecureLocalhost: options?.allowInsecureLocalhost,
      })
    : null;

  const originParam = params.get("origin_domain");
  const originDomain = originParam ? validateSep7OriginDomain(originParam) : null;

  const messageParam = params.get("msg");
  const message = messageParam !== undefined ? validateMessage(messageParam) : null;

  const pubKeyParam = params.get("pubkey");
  if (pubKeyParam !== undefined && !StrKey.isValidEd25519PublicKey(pubKeyParam)) {
    throw new Sep7Error("invalid_pubkey", "SEP-0007 pubkey is not a valid Stellar address.");
  }

  const signatureParam = params.get("signature");
  const signature = signatureParam !== undefined ? validateSignature(signatureParam) : null;
  if (signature && !originDomain) {
    throw new Sep7Error(
      "invalid_origin",
      "Signed SEP-0007 requests must include origin_domain."
    );
  }

  const replaceParam = params.get("replace");
  let replaceXdr: string | null = null;
  if (replaceParam) {
    replaceXdr = normalizeBase64Xdr(replaceParam);
    decodeEnvelope(replaceXdr, networkPassphrase, "invalid_replace");
  }

  return {
    uri: uri.trim(),
    xdr,
    message,
    callbackUrl,
    networkPassphrase,
    originDomain,
    publicKey: pubKeyParam ?? null,
    signature,
    replaceXdr,
    chain: params.get("chain") ?? null,
    summary,
  };
}

export function assertSep7RequestSignable(
  request: ParsedSep7TransactionRequest,
  nowSeconds: number = Math.floor(Date.now() / 1000)
): void {
  if (request.summary.expiresAtUnix !== null && nowSeconds > request.summary.expiresAtUnix) {
    throw new Sep7Error(
      "expired",
      "This signing request has expired. Generate a fresh transaction and link."
    );
  }
  if (request.summary.minTime) {
    const minTime = parseTimeBound(request.summary.minTime);
    if (minTime !== null && minTime > 0 && nowSeconds < minTime) {
      throw new Sep7Error(
        "not_yet_valid",
        "This transaction is not valid yet. Wait for its minimum time bound."
      );
    }
  }
}

export function submitSignedSep7Xdr(
  options: SubmitSignedSep7Options
): Promise<Sep7SubmissionResult> {
  return submitSignedSep7XdrInternal(options);
}

async function submitSignedSep7XdrInternal(
  options: SubmitSignedSep7Options
): Promise<Sep7SubmissionResult> {
  const { request, signedXdr } = options;
  assertSep7RequestSignable(request, options.nowSeconds);

  const originalEnvelope = decodeEnvelope(
    request.xdr,
    request.networkPassphrase,
    "invalid_xdr"
  );
  const signedEnvelope = decodeEnvelope(
    signedXdr,
    request.networkPassphrase,
    "invalid_signed_xdr"
  );
  const originalHash = bytesToHex(originalEnvelope.hash());
  const signedHash = bytesToHex(signedEnvelope.hash());
  if (originalHash !== signedHash) {
    throw new Sep7Error(
      "invalid_signed_xdr",
      "Signed transaction does not match the requested transaction."
    );
  }
  if (envelopeSignatureCount(signedEnvelope) === 0) {
    throw new Sep7Error(
      "invalid_signed_xdr",
      "The submitted transaction does not contain a wallet signature."
    );
  }

  if (request.callbackUrl) {
    const fetchFn =
      options.fetchImpl ?? (typeof fetch === "function" ? fetch.bind(globalThis) : undefined);
    if (!fetchFn) {
      throw new Sep7Error(
        "submission_failed",
        "No fetch implementation is available for callback submission."
      );
    }
    const body = new URLSearchParams({ xdr: normalizeBase64Xdr(signedXdr) });
    let response: Response;
    try {
      response = await fetchFn(request.callbackUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json, text/plain",
        },
        body: body.toString(),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Sep7Error(
        "submission_failed",
        `Could not submit signed transaction to callback: ${message}`
      );
    }
    if (!response.ok) {
      throw new Sep7Error(
        "submission_failed",
        `SEP-0007 callback rejected the signed transaction with status ${response.status}.`
      );
    }
    const text = await response.text();
    let callbackResponse: unknown = text || null;
    if (text) {
      try {
        callbackResponse = JSON.parse(text) as unknown;
      } catch {
        // A plain-text acknowledgement is valid for SEP-0007 callbacks.
      }
    }
    return {
      submittedVia: "callback",
      txHash: signedHash,
      callbackResponse,
    };
  }

  const rpcUrl =
    options.rpcUrl ||
    process.env.NEXT_PUBLIC_STELLAR_SOROBAN_RPC_URL ||
    DEFAULT_RPC_URL;
  const server =
    options.server ??
    new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });
  let sendResult: Awaited<ReturnType<rpc.Server["sendTransaction"]>>;
  try {
    sendResult = await server.sendTransaction(signedEnvelope);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Sep7Error(
      "submission_failed",
      `Could not submit the signed transaction to Stellar RPC: ${message}`
    );
  }
  if (sendResult.status === "ERROR") {
    throw new Sep7Error(
      "submission_failed",
      `Stellar RPC rejected the signed transaction: ${JSON.stringify(
        sendResult.errorResult ?? sendResult
      )}`
    );
  }

  const txHash = sendResult.hash || signedHash;
  const attempts = options.pollAttempts ?? 12;
  const interval = options.pollIntervalMs ?? 1000;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, interval));
    }
    try {
      const status = await server.getTransaction(txHash);
      if (String(status.status) === "SUCCESS") {
        const ledger = (status as unknown as { ledger?: unknown }).ledger;
        return {
          submittedVia: "rpc",
          txHash,
          ledger: typeof ledger === "number" ? ledger : undefined,
        };
      }
      if (String(status.status) === "FAILED") {
        throw new Sep7Error(
          "submission_failed",
          "Signed transaction failed during ledger execution."
        );
      }
    } catch (error) {
      if (error instanceof Sep7Error) throw error;
    }
  }

  return { submittedVia: "rpc", txHash };
}

export async function signAndSubmitSep7Request(
  options: SignAndSubmitSep7Options
): Promise<Sep7SubmissionResult> {
  const { request, signerPublicKey, signTransaction } = options;
  assertSep7RequestSignable(request, options.nowSeconds);
  if (!StrKey.isValidEd25519PublicKey(signerPublicKey)) {
    throw new Sep7Error("invalid_pubkey", "Connected wallet has an invalid Stellar address.");
  }
  if (request.publicKey && request.publicKey !== signerPublicKey) {
    throw new Sep7Error(
      "public_key_mismatch",
      "This signing request is bound to a different Stellar account."
    );
  }

  let signedTxXdr: string;
  try {
    const signed = await signTransaction(request.xdr, {
      networkPassphrase: request.networkPassphrase,
      address: signerPublicKey,
    });
    signedTxXdr = signed.signedTxXdr;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Sep7Error(
      "signing_failed",
      message || "The wallet declined the signing request."
    );
  }
  if (!signedTxXdr) {
    throw new Sep7Error("signing_failed", "The wallet did not return a signed transaction.");
  }

  return submitSignedSep7Xdr({
    request,
    signedXdr: signedTxXdr,
    rpcUrl: options.rpcUrl,
    server: options.server,
    fetchImpl: options.fetchImpl,
    pollAttempts: options.pollAttempts,
    pollIntervalMs: options.pollIntervalMs,
    nowSeconds: options.nowSeconds,
  });
}
