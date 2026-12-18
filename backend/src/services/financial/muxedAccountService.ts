import { createHash } from "node:crypto";
import { Account, MuxedAccount, StrKey } from "@stellar/stellar-sdk";

const MAX_UINT64 = (1n << 64n) - 1n;

export interface ParsedMuxedAddress {
  muxedAddress: string;
  baseAddress: string;
  accountId: string;
}

export interface ResolvedDepositDestination {
  rawAddress: string;
  baseAddress: string;
  muxedId: string | null;
  isMuxed: boolean;
}

/**
 * Returns true when `address` is a valid Stellar Ed25519 base public key (G...).
 */
export function isValidBaseAddress(address: string): boolean {
  if (typeof address !== "string" || address.length === 0) return false;
  return StrKey.isValidEd25519PublicKey(address.trim());
}

/**
 * Returns true when `address` is a valid Stellar Med25519 muxed address (M...).
 */
export function isValidMuxedAddress(address: string): boolean {
  if (typeof address !== "string" || address.length === 0) return false;
  return StrKey.isValidMed25519PublicKey(address.trim());
}

/**
 * Normalizes a muxed sub-account ID to its canonical decimal uint64 string.
 * Rejects negative values, non-integers, and values >= 2^64.
 */
export function normalizeMuxedId(subAccountId: string | number | bigint): string {
  let parsed: bigint;
  if (typeof subAccountId === "bigint") {
    parsed = subAccountId;
  } else if (typeof subAccountId === "number") {
    if (!Number.isSafeInteger(subAccountId) || subAccountId < 0) {
      throw new Error(`Invalid muxed sub-account ID: ${subAccountId}`);
    }
    parsed = BigInt(subAccountId);
  } else if (typeof subAccountId === "string") {
    const trimmed = subAccountId.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new Error(`Muxed sub-account ID must be an unsigned integer string, got "${subAccountId}"`);
    }
    parsed = BigInt(trimmed);
  } else {
    throw new Error("Unsupported muxed sub-account ID type");
  }

  if (parsed < 0n || parsed > MAX_UINT64) {
    throw new Error(`Muxed sub-account ID out of uint64 range: ${parsed.toString()}`);
  }
  return parsed.toString();
}

/**
 * Deterministically maps an internal user or deposit ID to a uint64 muxed sub-account ID.
 */
export function deriveUserMuxedId(userId: string): string {
  const normalized = typeof userId === "string" ? userId.trim() : "";
  if (!normalized) {
    throw new Error("userId is required to derive a muxed account ID");
  }
  const digest = createHash("sha256").update(`fantasyxi:muxed:${normalized}`).digest();
  // Read first 8 bytes as big-endian unsigned 64-bit integer
  const id = digest.readBigUInt64BE(0);
  return id.toString();
}

/**
 * Derives a Stellar M-address for a pooled custodial base account (G...) and sub-account ID.
 */
export function createMuxedDepositAddress(
  poolBaseAddress: string,
  subAccountId: string | number | bigint
): string {
  const base = typeof poolBaseAddress === "string" ? poolBaseAddress.trim() : "";
  if (!isValidBaseAddress(base)) {
    throw new Error(`Invalid Stellar pool base address (expected G...): "${poolBaseAddress}"`);
  }
  const idStr = normalizeMuxedId(subAccountId);
  const muxed = new MuxedAccount(new Account(base, "0"), idStr);
  return muxed.accountId();
}

/**
 * Convenience helper that derives a deterministic M-address for a user on a pooled custodial account.
 */
export function createUserMuxedDepositAddress(poolBaseAddress: string, userId: string): ParsedMuxedAddress {
  const accountId = deriveUserMuxedId(userId);
  const muxedAddress = createMuxedDepositAddress(poolBaseAddress, accountId);
  return {
    muxedAddress,
    baseAddress: poolBaseAddress.trim(),
    accountId,
  };
}

/**
 * Parses a Stellar M-address into its underlying G-address and uint64 sub-account ID.
 */
export function parseMuxedDepositAddress(muxedAddress: string): ParsedMuxedAddress {
  const trimmed = typeof muxedAddress === "string" ? muxedAddress.trim() : "";
  if (!isValidMuxedAddress(trimmed)) {
    throw new Error(`Invalid Stellar muxed address (expected M...): "${muxedAddress}"`);
  }
  const muxed = MuxedAccount.fromAddress(trimmed, "0");
  return {
    muxedAddress: trimmed,
    baseAddress: muxed.baseAccount().accountId(),
    accountId: muxed.id(),
  };
}

/**
 * Resolves either a standard G-address or a muxed M-address into a normalized deposit destination.
 */
export function resolveDepositDestination(destination: string): ResolvedDepositDestination {
  const trimmed = typeof destination === "string" ? destination.trim() : "";
  if (isValidMuxedAddress(trimmed)) {
    const parsed = parseMuxedDepositAddress(trimmed);
    return {
      rawAddress: parsed.muxedAddress,
      baseAddress: parsed.baseAddress,
      muxedId: parsed.accountId,
      isMuxed: true,
    };
  }
  if (isValidBaseAddress(trimmed)) {
    return {
      rawAddress: trimmed,
      baseAddress: trimmed,
      muxedId: null,
      isMuxed: false,
    };
  }
  throw new Error(`Invalid Stellar deposit destination address: "${destination}"`);
}
