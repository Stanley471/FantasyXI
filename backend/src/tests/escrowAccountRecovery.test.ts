import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@stellar/stellar-sdk";
import {
  EscrowAccountRecoveryService,
  EscrowRecoveryError,
  type EscrowRecoveryHorizon,
} from "../services/financial/escrowAccountRecoveryService.js";
import { LocalSecretTransactionSigner } from "../services/financial/transactionSigner.js";

const source = Keypair.random();
const destination = Keypair.random();
const issuer = Keypair.random();
const NOW = 1_800_000_000;
const EXPIRES_AT = 1_700_000_000;

function createHorizon(accounts: Record<string, any>) {
  const submitted: any[] = [];
  const horizon: EscrowRecoveryHorizon = {
    loadAccount: async (address: string) => {
      const account = accounts[address];
      if (!account) {
        const error = new Error("Account not found") as Error & {
          name: string;
          response: { status: number };
        };
        error.name = "NotFoundError";
        error.response = { status: 404 };
        throw error;
      }
      return account;
    },
    submitTransaction: async (transaction) => {
      submitted.push(transaction);
      return { hash: "recovery-tx-hash", ledger: 12345 };
    },
  };
  return { horizon, submitted };
}

function sourceAccount(dataEntries: Record<string, string> = {}) {
  return {
    account_id: source.publicKey(),
    sequence: "123",
    balances: [
      { asset_type: "native", balance: "10.0000000" },
      {
        asset_type: "credit_alphanum4",
        asset_code: "USDC",
        asset_issuer: issuer.publicKey(),
        balance: "12.5000000",
        limit: "1000.0000000",
        is_authorized: true,
      },
      {
        asset_type: "credit_alphanum4",
        asset_code: "EURC",
        asset_issuer: issuer.publicKey(),
        balance: "0.0000000",
        limit: "1000.0000000",
        is_authorized: true,
      },
    ],
    data_attr: {
      escrow_expires_at: Buffer.from(new Date(EXPIRES_AT * 1000).toISOString()).toString("base64"),
      ...dataEntries,
    },
    signers: [{ key: source.publicKey(), weight: 1, type: "ed25519_public_key" }],
    offers: [
      {
        id: 42,
        selling: { asset_type: "native" },
        buying: {
          asset_type: "credit_alphanum4",
          asset_code: "USDC",
          asset_issuer: issuer.publicKey(),
        },
        amount: "1.0000000",
        price_r: { n: 2, d: 1 },
      },
    ],
    num_sponsoring: 0,
    num_sponsored: 0,
  };
}

function destinationAccount(includeUsdcTrustline = true) {
  const balances: any[] = [{ asset_type: "native", balance: "5.0000000" }];
  if (includeUsdcTrustline) {
    balances.push({
      asset_type: "credit_alphanum4",
      asset_code: "USDC",
      asset_issuer: issuer.publicKey(),
      balance: "0.0000000",
      limit: "1000.0000000",
      is_authorized: true,
    });
  }
  return {
    account_id: destination.publicKey(),
    sequence: "50",
    balances,
    data_attr: {},
    signers: [{ key: destination.publicKey(), weight: 1 }],
    offers: [],
    num_sponsoring: 0,
    num_sponsored: 0,
  };
}

function createService(
  accounts: Record<string, any>,
  now = NOW
): { service: EscrowAccountRecoveryService; submitted: any[] } {
  const { horizon, submitted } = createHorizon(accounts);
  return {
    service: new EscrowAccountRecoveryService({
      horizon: () => horizon,
      signer: new LocalSecretTransactionSigner(),
      now: () => now,
    }),
    submitted,
  };
}

function accounts(overrides: { source?: any; destination?: any } = {}) {
  return {
    [source.publicKey()]: overrides.source ?? sourceAccount(),
    [destination.publicKey()]: overrides.destination ?? destinationAccount(),
  };
}

describe("EscrowAccountRecoveryService", () => {
  it("builds a complete sweep and merge plan for an expired escrow account", async () => {
    const { service } = createService(accounts());
    const plan = await service.inspect({
      sourceAccount: source.publicKey(),
      destinationAccount: destination.publicKey(),
      expiresAt: EXPIRES_AT,
    });

    assert.equal(plan.expired, true);
    assert.equal(plan.executable, true);
    assert.equal(plan.blockers.length, 0);
    assert.equal(plan.summary.nativeBalanceXlm, "10.0000000");
    assert.equal(plan.summary.sweepPaymentCount, 1);
    assert.equal(plan.summary.trustlineRemovalCount, 2);
    assert.equal(plan.summary.dataEntryRemovalCount, 1);
    assert.equal(plan.summary.offerCancellationCount, 1);
    assert.equal(plan.summary.operationCount, 6);
    assert.deepEqual(plan.sweepPayments, [
      {
        asset: {
          type: "credit_alphanum4",
          code: "USDC",
          issuer: issuer.publicKey(),
        },
        amount: "12.5000000",
      },
    ]);
    assert.deepEqual(plan.offersToCancel[0], {
      offerId: "42",
      selling: { type: "native", code: "XLM" },
      buying: {
        type: "credit_alphanum4",
        code: "USDC",
        issuer: issuer.publicKey(),
      },
      amount: "1.0000000",
      price: { n: 2, d: 1 },
    });
  });

  it("submits one signed transaction with cleanup operations followed by account merge", async () => {
    const { service, submitted } = createService(accounts());
    const result = await service.recover({
      sourceAccount: source.publicKey(),
      destinationAccount: destination.publicKey(),
      expiresAt: EXPIRES_AT,
      keyReference: source.secret(),
    });

    assert.equal(submitted.length, 1);
    const transaction = submitted[0];
    assert.deepEqual(
      transaction.operations.map((operation: any) => operation.type),
      [
        "payment",
        "changeTrust",
        "changeTrust",
        "manageData",
        "manageSellOffer",
        "accountMerge",
      ]
    );
    assert.equal(transaction.operations[0].destination, destination.publicKey());
    assert.equal(transaction.operations[0].amount, "12.5000000");
    assert.equal(transaction.operations.at(-1).destination, destination.publicKey());
    assert.equal(result.success, true);
    assert.equal(result.merged, true);
    assert.equal(result.txHash, "recovery-tx-hash");
    assert.equal(result.operationCount, 6);
  });

  it("uses the escrow expiry data entry when no explicit expiresAt is supplied", async () => {
    const { service } = createService(accounts());
    const plan = await service.inspect({
      sourceAccount: source.publicKey(),
      destinationAccount: destination.publicKey(),
    });
    assert.equal(plan.expiresAtUnix, EXPIRES_AT);
    assert.equal(plan.executable, true);
  });

  it("reports protocol blockers for immutable accounts, sponsorships and pool shares", async () => {
    const blockedSource = {
      ...sourceAccount(),
      flags: { auth_immutable: true },
      num_sponsoring: 1,
      balances: [
        { asset_type: "native", balance: "10.0000000" },
        {
          asset_type: "liquidity_pool_shares",
          balance: "0.0000000",
          liquidity_pool_id: "a".repeat(64),
        },
      ],
    };
    const { service } = createService(accounts({ source: blockedSource }));
    const plan = await service.inspect({
      sourceAccount: source.publicKey(),
      destinationAccount: destination.publicKey(),
      expiresAt: EXPIRES_AT,
    });

    assert.equal(plan.executable, false);
    const blockerCodes = plan.blockers.map((blocker) => blocker.code);
    assert.ok(blockerCodes.includes("SOURCE_AUTH_IMMUTABLE"));
    assert.ok(blockerCodes.includes("SOURCE_SPONSORING_ENTRIES"));
    assert.ok(blockerCodes.includes("UNSUPPORTED_LIQUIDITY_POOL_SHARE"));
  });

  it("rejects recovery before the escrow expires", async () => {
    const { service, submitted } = createService(accounts(), EXPIRES_AT - 1);
    await assert.rejects(
      () =>
        service.recover({
          sourceAccount: source.publicKey(),
          destinationAccount: destination.publicKey(),
          expiresAt: EXPIRES_AT,
          keyReference: source.secret(),
        }),
      (error: unknown) =>
        error instanceof EscrowRecoveryError && error.code === "ACCOUNT_NOT_EXPIRED"
    );
    assert.equal(submitted.length, 0);
  });

  it("blocks recovery when the destination lacks a required trustline", async () => {
    const { service, submitted } = createService(
      accounts({ destination: destinationAccount(false) })
    );
    await assert.rejects(
      () =>
        service.recover({
          sourceAccount: source.publicKey(),
          destinationAccount: destination.publicKey(),
          expiresAt: EXPIRES_AT,
          keyReference: source.secret(),
        }),
      (error: unknown) =>
        error instanceof EscrowRecoveryError &&
        error.code === "RECOVERY_BLOCKED" &&
        error.blockers?.some((blocker) => blocker.code === "DESTINATION_TRUSTLINE_MISSING") === true
    );
    assert.equal(submitted.length, 0);
  });

  it("rejects an unauthorized signer before building or submitting a transaction", async () => {
    const { service, submitted } = createService(accounts());
    const wrongSigner = Keypair.random();
    await assert.rejects(
      () =>
        service.recover({
          sourceAccount: source.publicKey(),
          destinationAccount: destination.publicKey(),
          expiresAt: EXPIRES_AT,
          keyReference: wrongSigner.secret(),
        }),
      (error: unknown) =>
        error instanceof EscrowRecoveryError && error.code === "SIGNER_MISMATCH"
    );
    assert.equal(submitted.length, 0);
  });

  it("validates account addresses, expiry metadata and missing accounts", async () => {
    const { service } = createService({});
    await assert.rejects(
      () =>
        service.inspect({
          sourceAccount: "not-a-stellar-account",
          destinationAccount: destination.publicKey(),
        }),
      (error: unknown) =>
        error instanceof EscrowRecoveryError && error.code === "INVALID_SOURCE_ACCOUNT"
    );
    await assert.rejects(
      () =>
        service.inspect({
          sourceAccount: source.publicKey(),
          destinationAccount: source.publicKey(),
        }),
      (error: unknown) => error instanceof EscrowRecoveryError && error.code === "SAME_ACCOUNT"
    );
    await assert.rejects(
      () =>
        service.inspect({
          sourceAccount: source.publicKey(),
          destinationAccount: destination.publicKey(),
        }),
      (error: unknown) => error instanceof EscrowRecoveryError && error.code === "SOURCE_NOT_FOUND"
    );

    const withoutExpiry = createService({
      [source.publicKey()]: { ...sourceAccount(), data_attr: {} },
      [destination.publicKey()]: destinationAccount(),
    }).service;
    await assert.rejects(
      () =>
        withoutExpiry.inspect({
          sourceAccount: source.publicKey(),
          destinationAccount: destination.publicKey(),
        }),
      (error: unknown) => error instanceof EscrowRecoveryError && error.code === "EXPIRY_MISSING"
    );
  });
});
