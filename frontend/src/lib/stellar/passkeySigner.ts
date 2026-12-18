import {
  Networks,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
  authorizeEntry,
  inspectAuthEntry,
  rpc,
  scvSortedMap,
  xdr,
} from "@stellar/stellar-sdk";

const DEFAULT_SOROBAN_RPC =
  process.env.NEXT_PUBLIC_STELLAR_SOROBAN_RPC_URL ||
  "https://soroban-testnet.stellar.org";
const DEFAULT_NETWORK_PASSPHRASE =
  process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;
const DEFAULT_AUTHORIZATION_LIFETIME_LEDGERS = 100;
const DEFAULT_MAX_POLL_ATTEMPTS = 20;
const DEFAULT_POLL_INTERVAL_MS = 1500;
const MAX_CREDENTIAL_ID_LENGTH = 1024;
const MAX_CLIENT_DATA_LENGTH = 4096;

const SECP256R1_ORDER = BigInt(
  "0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551"
);
const SECP256R1_HALF_ORDER = SECP256R1_ORDER >> BigInt(1);
const ZERO = BigInt(0);
const EIGHT = BigInt(8);
const LOW_BYTE = BigInt(0xff);

const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const CREDENTIAL_FLAG_USER_PRESENT = 0x01;
const CREDENTIAL_FLAG_USER_VERIFIED = 0x04;
const CREDENTIAL_FLAG_ATTESTED_DATA = 0x40;

export type PasskeySignerErrorCode =
  | "UNSUPPORTED"
  | "USER_CANCELLED"
  | "CREDENTIAL_NOT_FOUND"
  | "RP_ID_MISMATCH"
  | "INVALID_CONFIGURATION"
  | "INVALID_CREDENTIAL_ID"
  | "INVALID_ASSERTION"
  | "INVALID_SIGNATURE"
  | "INVALID_TRANSACTION"
  | "AUTHORIZATION_NOT_FOUND"
  | "SIMULATION_FAILED"
  | "RESTORE_REQUIRED"
  | "SIGNING_FAILED"
  | "SUBMISSION_FAILED"
  | "TRANSACTION_FAILED"
  | "CONFIRMATION_TIMEOUT";

export class PasskeySignerError extends Error {
  readonly code: PasskeySignerErrorCode;
  readonly cause?: unknown;

  constructor(code: PasskeySignerErrorCode, message: string, cause?: unknown) {
    super(message);
    this.name = "PasskeySignerError";
    this.code = code;
    this.cause = cause;
  }
}

export class PasskeyTransactionTimeoutError extends PasskeySignerError {
  readonly txHash: string;

  constructor(txHash: string) {
    super(
      "CONFIRMATION_TIMEOUT",
      "The passkey transaction was submitted but could not be confirmed before polling timed out. Check the transaction hash before retrying."
    );
    this.name = "PasskeyTransactionTimeoutError";
    this.txHash = txHash;
  }
}

export type PasskeyBinary = ArrayBuffer | ArrayBufferView | string;

export interface PasskeyAssertionResponseLike {
  authenticatorData: PasskeyBinary;
  clientDataJSON: PasskeyBinary;
  signature: PasskeyBinary;
  userHandle?: PasskeyBinary | null;
}

export interface PasskeyAssertionLike {
  id?: string;
  rawId?: PasskeyBinary;
  response: PasskeyAssertionResponseLike;
}

export interface PasskeyAssertionRequest {
  challenge: Uint8Array;
  credentialId: Uint8Array;
  rpId: string;
  userVerification: "required";
  timeoutMs?: number;
}

export type PasskeyAssertionProvider = (
  request: PasskeyAssertionRequest
) => Promise<PasskeyAssertionLike>;

export interface PasskeySorobanServer {
  getLatestLedger: rpc.Server["getLatestLedger"];
  simulateTransaction: rpc.Server["simulateTransaction"];
  sendTransaction: rpc.Server["sendTransaction"];
  getTransaction: rpc.Server["getTransaction"];
}

export type PasskeyEnvelopeSigner = (
  transactionXdr: string,
  options: { networkPassphrase: string; address: string }
) => Promise<{ signedTxXdr: string } | string>;

export interface PasskeySorobanAuthorizationParams {
  transaction: string | Transaction;
  walletAddress: string;
  credentialId: string | Uint8Array;
  rpId: string;
  networkPassphrase?: string;
  rpcUrl?: string;
  server?: PasskeySorobanServer;
  assertionProvider?: PasskeyAssertionProvider;
  validUntilLedgerSeq?: number;
  authorizationLifetimeLedgers?: number;
  expectedOrigin?: string;
  timeoutMs?: number;
  onProgress?: (status: string) => void;
}

export interface PreparedPasskeyTransaction {
  transaction: Transaction;
  xdr: string;
  authEntries: xdr.SorobanAuthorizationEntry[];
  passkeyAuthorizationCount: number;
  validUntilLedgerSeq: number;
}

export interface SignAndSubmitPasskeyTransactionParams
  extends PasskeySorobanAuthorizationParams {
  signEnvelope: PasskeyEnvelopeSigner;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
}

export interface PasskeyTransactionResult {
  txHash: string;
  ledger: number;
  signedXdr: string;
  prepared: PreparedPasskeyTransaction;
}

export interface PasskeySignatureInput {
  credentialId: Uint8Array;
  authenticatorData: Uint8Array;
  clientDataJson: Uint8Array;
  compactSignature: Uint8Array;
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let value = ZERO;
  for (const byte of bytes) {
    value = (value << EIGHT) | BigInt(byte);
  }
  return value;
}

function bigIntToBytes(value: bigint, length: number): Uint8Array {
  const output = new Uint8Array(length);
  let remaining = value;
  for (let index = length - 1; index >= 0; index--) {
    output[index] = Number(remaining & LOW_BYTE);
    remaining >>= EIGHT;
  }
  if (remaining !== ZERO) {
    throw new PasskeySignerError(
      "INVALID_SIGNATURE",
      "ECDSA signature integer does not fit in 32 bytes."
    );
  }
  return output;
}

function readDerLength(
  bytes: Uint8Array,
  offset: number
): { length: number; next: number } {
  if (offset >= bytes.length) {
    throw invalidDerSignature();
  }
  const first = bytes[offset];
  if (first < 0x80) {
    return { length: first, next: offset + 1 };
  }
  const lengthBytes = first & 0x7f;
  if (lengthBytes === 0 || lengthBytes > 2 || offset + 1 + lengthBytes > bytes.length) {
    throw invalidDerSignature();
  }
  let length = 0;
  for (let index = 0; index < lengthBytes; index++) {
    length = (length << 8) | bytes[offset + 1 + index];
  }
  if (length < 0x80) {
    throw invalidDerSignature();
  }
  return { length, next: offset + 1 + lengthBytes };
}

function readDerInteger(
  bytes: Uint8Array,
  offset: number
): { value: bigint; next: number } {
  if (offset >= bytes.length || bytes[offset] !== 0x02) {
    throw invalidDerSignature();
  }
  const lengthInfo = readDerLength(bytes, offset + 1);
  if (lengthInfo.length === 0 || lengthInfo.length > 33) {
    throw invalidDerSignature();
  }
  const end = lengthInfo.next + lengthInfo.length;
  if (end > bytes.length) {
    throw invalidDerSignature();
  }
  const raw = bytes.subarray(lengthInfo.next, end);
  if ((raw[0] & 0x80) !== 0) {
    throw invalidDerSignature();
  }
  if (raw.length > 1 && raw[0] === 0 && (raw[1] & 0x80) === 0) {
    throw invalidDerSignature();
  }
  return { value: bytesToBigInt(raw), next: end };
}

function invalidDerSignature(): PasskeySignerError {
  return new PasskeySignerError(
    "INVALID_SIGNATURE",
    "The WebAuthn signature is not a valid DER encoded ES256 signature."
  );
}

function finalizeCompactSignature(r: bigint, s: bigint): Uint8Array {
  if (r <= ZERO || r >= SECP256R1_ORDER || s <= ZERO || s >= SECP256R1_ORDER) {
    throw new PasskeySignerError(
      "INVALID_SIGNATURE",
      "The ES256 signature contains an out of range scalar."
    );
  }
  const normalizedS = s > SECP256R1_HALF_ORDER ? SECP256R1_ORDER - s : s;
  const compact = new Uint8Array(64);
  compact.set(bigIntToBytes(r, 32), 0);
  compact.set(bigIntToBytes(normalizedS, 32), 32);
  return compact;
}

export function derSignatureToCompact(detachedSignature: Uint8Array): Uint8Array {
  if (detachedSignature.length === 64) {
    return finalizeCompactSignature(
      bytesToBigInt(detachedSignature.subarray(0, 32)),
      bytesToBigInt(detachedSignature.subarray(32))
    );
  }
  if (detachedSignature.length < 8 || detachedSignature[0] !== 0x30) {
    throw invalidDerSignature();
  }
  const sequence = readDerLength(detachedSignature, 1);
  if (sequence.next + sequence.length !== detachedSignature.length) {
    throw invalidDerSignature();
  }
  const r = readDerInteger(detachedSignature, sequence.next);
  const s = readDerInteger(detachedSignature, r.next);
  if (s.next !== detachedSignature.length) {
    throw invalidDerSignature();
  }
  return finalizeCompactSignature(r.value, s.value);
}

export function encodeBase64Url(bytes: Uint8Array): string {
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index];
    const hasSecond = index + 1 < bytes.length;
    const hasThird = index + 2 < bytes.length;
    const second = hasSecond ? bytes[index + 1] : 0;
    const third = hasThird ? bytes[index + 2] : 0;
    output += BASE64URL_ALPHABET[first >> 2];
    output += BASE64URL_ALPHABET[((first & 0x03) << 4) | (second >> 4)];
    if (hasSecond) {
      output += BASE64URL_ALPHABET[((second & 0x0f) << 2) | (third >> 6)];
    }
    if (hasThird) {
      output += BASE64URL_ALPHABET[third & 0x3f];
    }
  }
  return output;
}

export function decodeBase64Url(value: string): Uint8Array {
  const unpadded = value.trim().replace(/=+$/, "");
  if (!/^[A-Za-z0-9_-]*$/.test(unpadded) || unpadded.length % 4 === 1) {
    throw new PasskeySignerError(
      "INVALID_CREDENTIAL_ID",
      "Credential data is not valid base64url."
    );
  }
  const output = new Uint8Array(Math.floor((unpadded.length * 6) / 8));
  let buffer = 0;
  let bits = 0;
  let outputIndex = 0;
  for (const character of unpadded) {
    const sextet = BASE64URL_ALPHABET.indexOf(character);
    if (sextet < 0) {
      throw new PasskeySignerError(
        "INVALID_CREDENTIAL_ID",
        "Credential data is not valid base64url."
      );
    }
    buffer = (buffer << 6) | sextet;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output[outputIndex++] = (buffer >> bits) & 0xff;
      buffer &= bits === 0 ? 0 : (1 << bits) - 1;
    }
  }
  if (bits > 0 && (buffer & ((1 << bits) - 1)) !== 0) {
    throw new PasskeySignerError(
      "INVALID_CREDENTIAL_ID",
      "Credential data contains non-zero base64url padding bits."
    );
  }
  return output;
}

function binaryToBytes(value: PasskeyBinary, label: string): Uint8Array {
  if (value instanceof Uint8Array) {
    return Uint8Array.from(value);
  }
  if (typeof value === "string") {
    try {
      return decodeBase64Url(value);
    } catch (error) {
      throw new PasskeySignerError(
        "INVALID_ASSERTION",
        `${label} is not valid base64url.`,
        error
      );
    }
  }
  if (value instanceof ArrayBuffer) {
    return Uint8Array.from(new Uint8Array(value));
  }
  if (ArrayBuffer.isView(value)) {
    return Uint8Array.from(
      new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    );
  }
  throw new PasskeySignerError(
    "INVALID_ASSERTION",
    `${label} must be binary data or base64url.`
  );
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++) {
    difference |= left[index] ^ right[index];
  }
  return difference === 0;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new PasskeySignerError(
      "INVALID_CONFIGURATION",
      "Web Crypto is unavailable. Passkey signing requires a secure browser context."
    );
  }
  const digest = await subtle.digest("SHA-256", toArrayBuffer(bytes));
  return new Uint8Array(digest);
}

function errorName(error: unknown): string {
  if (error && typeof error === "object" && "name" in error) {
    return String((error as { name?: unknown }).name ?? "");
  }
  return "";
}

function mapAssertionProviderError(error: unknown): PasskeySignerError {
  if (error instanceof PasskeySignerError) return error;
  const name = errorName(error);
  const message = error instanceof Error ? error.message : String(error);
  if (name === "NotAllowedError" || name === "AbortError") {
    return new PasskeySignerError(
      "USER_CANCELLED",
      "The passkey request was cancelled or timed out.",
      error
    );
  }
  if (name === "SecurityError") {
    return new PasskeySignerError(
      "RP_ID_MISMATCH",
      "The passkey relying party ID does not match the wallet configuration.",
      error
    );
  }
  if (name === "NotSupportedError" || name === "InvalidStateError") {
    return new PasskeySignerError(
      "CREDENTIAL_NOT_FOUND",
      "The selected passkey credential is not available on this device.",
      error
    );
  }
  return new PasskeySignerError(
    "INVALID_ASSERTION",
    message || "The browser could not produce a WebAuthn assertion.",
    error
  );
}

export async function requestBrowserPasskeyAssertion(
  request: PasskeyAssertionRequest
): Promise<PasskeyAssertionLike> {
  if (
    typeof navigator === "undefined" ||
    !navigator.credentials ||
    typeof navigator.credentials.get !== "function"
  ) {
    throw new PasskeySignerError(
      "UNSUPPORTED",
      "This browser does not support WebAuthn passkeys."
    );
  }
  const publicKeyOptions: PublicKeyCredentialRequestOptions = {
    challenge: toArrayBuffer(request.challenge),
    allowCredentials: [
      {
        id: toArrayBuffer(request.credentialId),
        type: "public-key",
      },
    ],
    rpId: request.rpId,
    userVerification: request.userVerification,
  };
  if (request.timeoutMs && request.timeoutMs > 0) {
    publicKeyOptions.timeout = request.timeoutMs;
  }
  let credential: Credential | null;
  try {
    credential = await navigator.credentials.get({ publicKey: publicKeyOptions });
  } catch (error) {
    throw mapAssertionProviderError(error);
  }
  if (!credential || credential.type !== "public-key") {
    throw new PasskeySignerError(
      "CREDENTIAL_NOT_FOUND",
      "No passkey assertion was returned by the browser."
    );
  }
  const publicKeyCredential = credential as PublicKeyCredential;
  const response = publicKeyCredential.response as AuthenticatorAssertionResponse;
  return {
    id: publicKeyCredential.id,
    rawId: publicKeyCredential.rawId,
    response: {
      authenticatorData: response.authenticatorData,
      clientDataJSON: response.clientDataJSON,
      signature: response.signature,
      userHandle: response.userHandle,
    },
  };
}

export function buildPasskeySignatureScVal(input: PasskeySignatureInput): xdr.ScVal {
  if (input.compactSignature.length !== 64) {
    throw new PasskeySignerError(
      "INVALID_SIGNATURE",
      "The compact ES256 signature must be exactly 64 bytes."
    );
  }
  return scvSortedMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("authenticator_data"),
      val: xdr.ScVal.scvBytes(input.authenticatorData),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("client_data_json"),
      val: xdr.ScVal.scvBytes(input.clientDataJson),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("credential_id"),
      val: xdr.ScVal.scvBytes(input.credentialId),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("signature"),
      val: xdr.ScVal.scvBytes(input.compactSignature),
    }),
  ]);
}

async function assertionToPasskeySignatureScVal(params: {
  assertion: PasskeyAssertionLike;
  payload: Uint8Array;
  credentialId: Uint8Array;
  rpId: string;
  expectedOrigin?: string;
}): Promise<xdr.ScVal> {
  const { assertion, payload, credentialId, rpId, expectedOrigin } = params;
  const response = assertion.response;
  if (!response) {
    throw new PasskeySignerError(
      "INVALID_ASSERTION",
      "The WebAuthn assertion did not include a response."
    );
  }

  if (assertion.rawId !== undefined) {
    const rawId = binaryToBytes(assertion.rawId, "rawId");
    if (!bytesEqual(rawId, credentialId)) {
      throw new PasskeySignerError(
        "INVALID_ASSERTION",
        "The authenticator returned a different passkey credential than requested."
      );
    }
  } else if (assertion.id !== undefined) {
    const id = binaryToBytes(assertion.id, "id");
    if (!bytesEqual(id, credentialId)) {
      throw new PasskeySignerError(
        "INVALID_ASSERTION",
        "The authenticator returned a different passkey credential than requested."
      );
    }
  }

  const authenticatorData = binaryToBytes(
    response.authenticatorData,
    "authenticatorData"
  );
  const clientDataJson = binaryToBytes(response.clientDataJSON, "clientDataJSON");
  const derSignature = binaryToBytes(response.signature, "signature");

  if (clientDataJson.length === 0 || clientDataJson.length > MAX_CLIENT_DATA_LENGTH) {
    throw new PasskeySignerError(
      "INVALID_ASSERTION",
      "The WebAuthn client data is empty or too large."
    );
  }
  if (authenticatorData.length < 37) {
    throw new PasskeySignerError(
      "INVALID_ASSERTION",
      "The WebAuthn authenticator data is too short."
    );
  }

  let clientData: unknown;
  try {
    clientData = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(clientDataJson));
  } catch (error) {
    throw new PasskeySignerError(
      "INVALID_ASSERTION",
      "The WebAuthn client data is not valid UTF-8 JSON.",
      error
    );
  }
  if (!clientData || typeof clientData !== "object" || Array.isArray(clientData)) {
    throw new PasskeySignerError(
      "INVALID_ASSERTION",
      "The WebAuthn client data must be a JSON object."
    );
  }
  const parsed = clientData as Record<string, unknown>;
  if (parsed.type !== "webauthn.get") {
    throw new PasskeySignerError(
      "INVALID_ASSERTION",
      "The WebAuthn assertion type must be webauthn.get."
    );
  }
  if (typeof parsed.challenge !== "string" || parsed.challenge !== encodeBase64Url(payload)) {
    throw new PasskeySignerError(
      "INVALID_ASSERTION",
      "The WebAuthn challenge does not match the Soroban authorization payload."
    );
  }
  if (typeof parsed.origin !== "string" || parsed.origin.length === 0) {
    throw new PasskeySignerError(
      "INVALID_ASSERTION",
      "The WebAuthn client data does not include an origin."
    );
  }
  if (expectedOrigin && parsed.origin !== expectedOrigin) {
    throw new PasskeySignerError(
      "INVALID_ASSERTION",
      "The WebAuthn assertion origin does not match the expected origin."
    );
  }

  const expectedRpIdHash = await sha256(new TextEncoder().encode(rpId));
  if (!bytesEqual(expectedRpIdHash, authenticatorData.subarray(0, 32))) {
    throw new PasskeySignerError(
      "RP_ID_MISMATCH",
      "The WebAuthn authenticator data was not issued for the configured RP ID."
    );
  }
  const flags = authenticatorData[32];
  if ((flags & CREDENTIAL_FLAG_USER_PRESENT) === 0) {
    throw new PasskeySignerError(
      "INVALID_ASSERTION",
      "The passkey assertion did not confirm user presence."
    );
  }
  if ((flags & CREDENTIAL_FLAG_USER_VERIFIED) === 0) {
    throw new PasskeySignerError(
      "INVALID_ASSERTION",
      "The passkey assertion did not confirm user verification."
    );
  }
  if ((flags & CREDENTIAL_FLAG_ATTESTED_DATA) !== 0) {
    throw new PasskeySignerError(
      "INVALID_ASSERTION",
      "Unexpected attested credential data was present in the assertion."
    );
  }

  const compactSignature = derSignatureToCompact(derSignature);
  return buildPasskeySignatureScVal({
    credentialId,
    authenticatorData,
    clientDataJson,
    compactSignature,
  });
}

function normalizeCredentialId(credentialId: string | Uint8Array): Uint8Array {
  const bytes =
    typeof credentialId === "string"
      ? (() => {
          try {
            return decodeBase64Url(credentialId);
          } catch (error) {
            throw new PasskeySignerError(
              "INVALID_CREDENTIAL_ID",
              "The passkey credential ID is not valid base64url.",
              error
            );
          }
        })()
      : Uint8Array.from(credentialId);
  if (bytes.length === 0 || bytes.length > MAX_CREDENTIAL_ID_LENGTH) {
    throw new PasskeySignerError(
      "INVALID_CREDENTIAL_ID",
      "The passkey credential ID must be between 1 and 1024 bytes."
    );
  }
  return bytes;
}

function resolveServer(
  server: PasskeySorobanServer | undefined,
  rpcUrl: string | undefined
): PasskeySorobanServer {
  if (server) return server;
  const url = rpcUrl || DEFAULT_SOROBAN_RPC;
  return new rpc.Server(url, { allowHttp: url.startsWith("http://") });
}

function parseTransaction(
  transaction: string | Transaction,
  networkPassphrase: string
): Transaction {
  if (typeof transaction === "string") {
    try {
      const parsed = TransactionBuilder.fromXDR(transaction, networkPassphrase);
      if (!(parsed instanceof Transaction)) {
        throw new PasskeySignerError(
          "INVALID_TRANSACTION",
          "Fee bump transactions cannot be passkey authorized directly."
        );
      }
      return parsed;
    } catch (error) {
      if (error instanceof PasskeySignerError) throw error;
      throw new PasskeySignerError(
        "INVALID_TRANSACTION",
        "The Soroban transaction XDR could not be parsed.",
        error
      );
    }
  }
  if (!(transaction instanceof Transaction)) {
    throw new PasskeySignerError(
      "INVALID_TRANSACTION",
      "Provide a Soroban Transaction or transaction XDR string."
    );
  }
  if (transaction.networkPassphrase && transaction.networkPassphrase !== networkPassphrase) {
    throw new PasskeySignerError(
      "INVALID_TRANSACTION",
      "The transaction network passphrase does not match the configured Stellar network."
    );
  }
  return transaction;
}

function getInvokeOperation(transaction: Transaction): Operation.InvokeHostFunction {
  if (transaction.operations.length !== 1) {
    throw new PasskeySignerError(
      "INVALID_TRANSACTION",
      "Passkey authorization expects a transaction with exactly one invokeHostFunction operation."
    );
  }
  const operation = transaction.operations[0];
  if (operation.type !== "invokeHostFunction") {
    throw new PasskeySignerError(
      "INVALID_TRANSACTION",
      "Passkey authorization can only sign invokeHostFunction transactions."
    );
  }
  return operation;
}

export async function preparePasskeySorobanTransaction(
  params: PasskeySorobanAuthorizationParams
): Promise<PreparedPasskeyTransaction> {
  const networkPassphrase = params.networkPassphrase ?? DEFAULT_NETWORK_PASSPHRASE;
  const expectedOrigin =
    params.expectedOrigin ??
    (typeof window !== "undefined" ? window.location.origin : undefined);
  const rpId = params.rpId.trim();
  if (!rpId) {
    throw new PasskeySignerError(
      "INVALID_CONFIGURATION",
      "A WebAuthn relying party ID is required."
    );
  }
  if (!StrKey.isValidContract(params.walletAddress)) {
    throw new PasskeySignerError(
      "INVALID_CONFIGURATION",
      "The smart wallet address must be a valid Soroban contract address."
    );
  }

  const credentialId = normalizeCredentialId(params.credentialId);
  const assertionProvider =
    params.assertionProvider ?? requestBrowserPasskeyAssertion;
  const server = resolveServer(params.server, params.rpcUrl);
  const transaction = parseTransaction(params.transaction, networkPassphrase);
  const invoke = getInvokeOperation(transaction);

  params.onProgress?.("Simulating passkey transaction with Soroban RPC...");
  let simulation: rpc.Api.SimulateTransactionResponse;
  try {
    simulation = await server.simulateTransaction(transaction);
  } catch (error) {
    throw new PasskeySignerError(
      "SIMULATION_FAILED",
      `Passkey transaction simulation failed: ${(error as Error).message}`,
      error
    );
  }
  if (rpc.Api.isSimulationError(simulation)) {
    throw new PasskeySignerError(
      "SIMULATION_FAILED",
      `Passkey transaction simulation failed: ${simulation.error}`
    );
  }
  if (rpc.Api.isSimulationRestore(simulation)) {
    throw new PasskeySignerError(
      "RESTORE_REQUIRED",
      "The contract state touched by this transaction has expired and must be restored before passkey signing."
    );
  }
  if (!rpc.Api.isSimulationSuccess(simulation)) {
    throw new PasskeySignerError(
      "SIMULATION_FAILED",
      "Soroban RPC did not return a successful simulation result."
    );
  }

  let validUntilLedgerSeq = params.validUntilLedgerSeq;
  if (!validUntilLedgerSeq) {
    let latestLedger: number;
    try {
      latestLedger = (await server.getLatestLedger()).sequence;
    } catch (error) {
      throw new PasskeySignerError(
        "SIMULATION_FAILED",
        `Unable to load the latest Soroban ledger: ${(error as Error).message}`,
        error
      );
    }
    validUntilLedgerSeq =
      latestLedger +
      (params.authorizationLifetimeLedgers ?? DEFAULT_AUTHORIZATION_LIFETIME_LEDGERS);
  }

  const rawAuthEntries = simulation.result?.auth ?? invoke.auth ?? [];
  const signedAuthEntries: xdr.SorobanAuthorizationEntry[] = [];
  let passkeyAuthorizationCount = 0;

  for (const entry of rawAuthEntries) {
    let address: string | null;
    try {
      address = inspectAuthEntry(entry).address;
    } catch (error) {
      throw new PasskeySignerError(
        "INVALID_TRANSACTION",
        "Soroban RPC returned a malformed authorization entry.",
        error
      );
    }
    if (address !== params.walletAddress) {
      signedAuthEntries.push(entry);
      continue;
    }

    passkeyAuthorizationCount++;
    try {
      signedAuthEntries.push(
        await authorizeEntry(
          entry,
          async (_preimage, payload) => {
            params.onProgress?.("Waiting for passkey verification...");
            let assertion: PasskeyAssertionLike;
            try {
              assertion = await assertionProvider({
                challenge: Uint8Array.from(payload),
                credentialId: Uint8Array.from(credentialId),
                rpId,
                userVerification: "required",
                timeoutMs: params.timeoutMs,
              });
            } catch (error) {
              throw mapAssertionProviderError(error);
            }
            const signatureScVal = await assertionToPasskeySignatureScVal({
              assertion,
              payload,
              credentialId,
              rpId,
              expectedOrigin,
            });
            return { signatureScVal, address: params.walletAddress };
          },
          validUntilLedgerSeq,
          networkPassphrase,
          params.walletAddress
        )
      );
    } catch (error) {
      if (error instanceof PasskeySignerError) throw error;
      throw new PasskeySignerError(
        "SIGNING_FAILED",
        `Unable to attach the passkey authorization: ${(error as Error).message}`,
        error
      );
    }
  }

  if (passkeyAuthorizationCount === 0) {
    throw new PasskeySignerError(
      "AUTHORIZATION_NOT_FOUND",
      "The simulated transaction does not require authorization from the configured passkey wallet."
    );
  }

  params.onProgress?.("Attaching passkey authorization to the transaction...");
  const transactionWithPasskeyAuth = TransactionBuilder.cloneFrom(transaction, {
    networkPassphrase,
  })
    .clearOperations()
    .addOperation(
      Operation.invokeHostFunction({
        source: invoke.source,
        func: invoke.func,
        auth: signedAuthEntries,
      })
    )
    .build();

  params.onProgress?.("Re-simulating transaction with passkey authorization...");
  let finalSimulation: rpc.Api.SimulateTransactionResponse;
  try {
    finalSimulation = await server.simulateTransaction(transactionWithPasskeyAuth);
  } catch (error) {
    throw new PasskeySignerError(
      "SIMULATION_FAILED",
      `Passkey transaction re-simulation failed: ${(error as Error).message}`,
      error
    );
  }
  if (rpc.Api.isSimulationError(finalSimulation)) {
    throw new PasskeySignerError(
      "SIMULATION_FAILED",
      `Passkey transaction re-simulation failed: ${finalSimulation.error}`
    );
  }
  if (rpc.Api.isSimulationRestore(finalSimulation)) {
    throw new PasskeySignerError(
      "RESTORE_REQUIRED",
      "The contract state touched by the signed transaction expired before submission and must be restored."
    );
  }
  if (!rpc.Api.isSimulationSuccess(finalSimulation)) {
    throw new PasskeySignerError(
      "SIMULATION_FAILED",
      "Soroban RPC did not return a successful result while re-simulating the signed transaction."
    );
  }

  const prepared = rpc.assembleTransaction(transactionWithPasskeyAuth, finalSimulation).build();

  return {
    transaction: prepared,
    xdr: prepared.toXDR(),
    authEntries: signedAuthEntries,
    passkeyAuthorizationCount,
    validUntilLedgerSeq,
  };
}

function formatTransactionFailure(resultXdr: unknown): string {
  if (resultXdr && typeof resultXdr === "object") {
    const candidate = resultXdr as { toXDR?: (format: string) => string };
    if (typeof candidate.toXDR === "function") {
      return candidate.toXDR("base64");
    }
  }
  return String(resultXdr ?? "unknown result");
}

export async function signAndSubmitPasskeyTransaction(
  params: SignAndSubmitPasskeyTransactionParams
): Promise<PasskeyTransactionResult> {
  const networkPassphrase = params.networkPassphrase ?? DEFAULT_NETWORK_PASSPHRASE;
  const server = resolveServer(params.server, params.rpcUrl);
  const prepared = await preparePasskeySorobanTransaction(params);

  params.onProgress?.("Awaiting transaction fee account signature...");
  let signedXdr: string;
  try {
    const signResult = await params.signEnvelope(prepared.xdr, {
      networkPassphrase,
      address: prepared.transaction.source,
    });
    signedXdr = typeof signResult === "string" ? signResult : signResult.signedTxXdr;
  } catch (error) {
    throw new PasskeySignerError(
      "SIGNING_FAILED",
      error instanceof Error
        ? error.message || "The fee account signature was rejected."
        : "The fee account signature was rejected.",
      error
    );
  }
  if (!signedXdr) {
    throw new PasskeySignerError(
      "SIGNING_FAILED",
      "The wallet did not return a signed Soroban transaction."
    );
  }

  let signedTransaction: Transaction | ReturnType<typeof TransactionBuilder.fromXDR>;
  try {
    signedTransaction = TransactionBuilder.fromXDR(signedXdr, networkPassphrase);
  } catch (error) {
    throw new PasskeySignerError(
      "SIGNING_FAILED",
      "The signed Soroban transaction XDR could not be parsed.",
      error
    );
  }

  params.onProgress?.("Submitting passkey transaction to Soroban RPC...");
  let sendResponse: rpc.Api.SendTransactionResponse;
  try {
    sendResponse = await server.sendTransaction(signedTransaction);
  } catch (error) {
    throw new PasskeySignerError(
      "SUBMISSION_FAILED",
      `Unable to submit the passkey transaction: ${(error as Error).message}`,
      error
    );
  }
  if (sendResponse.status === "ERROR") {
    const detail =
      "errorResult" in sendResponse && sendResponse.errorResult
        ? formatTransactionFailure(sendResponse.errorResult)
        : "Soroban RPC rejected the transaction";
    throw new PasskeySignerError(
      "SUBMISSION_FAILED",
      `Passkey transaction submission failed: ${detail}`
    );
  }

  const txHash = sendResponse.hash;
  const pollIntervalMs = params.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const maxPollAttempts = params.maxPollAttempts ?? DEFAULT_MAX_POLL_ATTEMPTS;
  params.onProgress?.("Confirming passkey transaction on the Stellar ledger...");

  for (let attempt = 0; attempt < maxPollAttempts; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    try {
      const status = await server.getTransaction(txHash);
      if (status.status === "SUCCESS") {
        params.onProgress?.("Passkey transaction confirmed.");
        return {
          txHash,
          ledger: status.ledger ?? 0,
          signedXdr,
          prepared,
        };
      }
      if (status.status === "FAILED") {
        throw new PasskeySignerError(
          "TRANSACTION_FAILED",
          `Passkey transaction failed on the Stellar ledger: ${formatTransactionFailure(status.resultXdr)}`
        );
      }
    } catch (error) {
      if (error instanceof PasskeySignerError) throw error;
    }
  }

  throw new PasskeyTransactionTimeoutError(txHash);
}
