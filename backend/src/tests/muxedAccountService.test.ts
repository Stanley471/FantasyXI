import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@stellar/stellar-sdk";
import {
  createMuxedDepositAddress,
  createUserMuxedDepositAddress,
  deriveUserMuxedId,
  isValidBaseAddress,
  isValidMuxedAddress,
  normalizeMuxedId,
  parseMuxedDepositAddress,
  resolveDepositDestination,
} from "../services/financial/muxedAccountService.js";

describe("Stellar muxed account (M-address) support (issue #634)", () => {
  const poolBase = Keypair.random().publicKey();

  it("creates and parses valid M-addresses round-trip", () => {
    const muxedAddress = createMuxedDepositAddress(poolBase, "9876543210");
    assert.ok(muxedAddress.startsWith("M"));
    assert.equal(isValidMuxedAddress(muxedAddress), true);
    assert.equal(isValidBaseAddress(muxedAddress), false);
    assert.equal(isValidBaseAddress(poolBase), true);

    const parsed = parseMuxedDepositAddress(muxedAddress);
    assert.equal(parsed.baseAddress, poolBase);
    assert.equal(parsed.accountId, "9876543210");
    assert.equal(parsed.muxedAddress, muxedAddress);
  });

  it("deterministically derives unique M-addresses per user on a pooled custodial account", () => {
    const idA1 = deriveUserMuxedId("user-alice");
    const idA2 = deriveUserMuxedId("user-alice");
    const idB = deriveUserMuxedId("user-bob");

    assert.equal(idA1, idA2);
    assert.notEqual(idA1, idB);

    const depA = createUserMuxedDepositAddress(poolBase, "user-alice");
    const depB = createUserMuxedDepositAddress(poolBase, "user-bob");
    assert.equal(depA.baseAddress, poolBase);
    assert.equal(depB.baseAddress, poolBase);
    assert.notEqual(depA.muxedAddress, depB.muxedAddress);
  });

  it("resolves both G-addresses and M-addresses uniformly", () => {
    const muxed = createMuxedDepositAddress(poolBase, 42n);
    const resolvedMuxed = resolveDepositDestination(muxed);
    assert.deepEqual(resolvedMuxed, {
      rawAddress: muxed,
      baseAddress: poolBase,
      muxedId: "42",
      isMuxed: true,
    });

    const resolvedBase = resolveDepositDestination(poolBase);
    assert.deepEqual(resolvedBase, {
      rawAddress: poolBase,
      baseAddress: poolBase,
      muxedId: null,
      isMuxed: false,
    });
  });

  it("rejects invalid addresses, negative IDs, and uint64 overflows", () => {
    assert.throws(() => normalizeMuxedId(-1), /Invalid muxed sub-account ID/);
    assert.throws(() => normalizeMuxedId("abc"), /unsigned integer/);
    assert.throws(() => normalizeMuxedId(1n << 64n), /out of uint64 range/);
    assert.throws(() => createMuxedDepositAddress("NOT_A_KEY", 1), /Invalid Stellar pool base/);
    assert.throws(() => parseMuxedDepositAddress(poolBase), /Invalid Stellar muxed address/);
    assert.throws(() => resolveDepositDestination("INVALID"), /Invalid Stellar deposit destination/);
    assert.throws(() => deriveUserMuxedId("   "), /userId is required/);
  });
});
