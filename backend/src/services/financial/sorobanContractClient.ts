/**
 * Soroban Contract Client for FantasyXI Escrow & Token SAC
 *
 * Provides typed methods to interact with:
 * 1. FantasyXI Escrow Contract (initialize, create_league, deposit, settle, refund, upgrade, get_league, get_deposit)
 * 2. Testnet USDC SAC (balance)
 *
 * Pure TypeScript implementation on top of @stellar/stellar-sdk's rpc.Server:
 * build invokeHostFunction -> simulate -> (restore footprint if needed) ->
 * assemble with Soroban data -> sign -> send -> poll until final.
 *
 * Analogous in Laravel to a dedicated SmartContractGateway or BlockchainRpcService.
 */

import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import {
  Account,
  Address,
  authorizeEntry,
  BASE_FEE,
  Contract,
  inspectAuthEntry,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  StrKey,
  xdr,
  Transaction,
  SorobanDataBuilder,
} from "@stellar/stellar-sdk";
import {
  SorobanTransactionReplayQueue,
  type SorobanReplayStore,
} from "./sorobanTransactionReplayQueue.js";
import { PrizeService } from "../league/prizeService.js";
import {
  LocalSecretTransactionSigner,
  type StellarTransactionSigner,
  type StellarTransaction,
} from "./transactionSigner.js";
import { SorobanFeeOracle } from "./sorobanFeeOracle.js";

// Load testnet deployment configuration
const envTestnetPath = path.resolve(process.cwd(), ".env.testnet.local");
if (fs.existsSync(envTestnetPath)) {
  dotenv.config({ path: envTestnetPath });
}

/** Well-known empty account used as the source of read-only simulations. */
const SIMULATION_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

import {
  parseSorobanError,
  executeWithRetry,
  executeWithRollback,
  EscrowContractErrorCode,
  ESCROW_ERROR_CATALOG,
  type ParsedSorobanError,
} from "./sorobanErrorRecovery.js";
import { toContractLeagueId } from "./contractLeagueId.js";

export {
  parseSorobanError,
  executeWithRetry,
  executeWithRollback,
  EscrowContractErrorCode,
  ESCROW_ERROR_CATALOG,
  type ParsedSorobanError,
};

export interface OnChainLeagueState {
  creator: string;
  entry_fee: bigint;
  participant_count: number;
  status: number; // 0 = Upcoming, 1 = Active, 2 = Settled, 3 = Cancelled
  total_deposited: bigint;
  token_address?: string;
  asset?: string;
}

export interface WinnerPayoutParam {
  winner: string;
  amount: string; // stroops as string e.g. "171000000"
}

export const MAX_BATCH_CLAIM_LEAGUES = 50;
export const MAX_YIELD_RESERVE_BPS = 10_000;

export interface OnChainYieldAdapterConfig {
  enabled: boolean;
  vault: string | null;
  reserve_bps: number;
}

export interface OnChainYieldSeasonState {
  asset: string;
  total_principal: bigint;
  idle_principal: bigint;
  deployed_principal: bigint;
  realized_yield: bigint;
  closed: boolean;
  opened_at: number;
}

export interface InvocationResult {
  success: boolean;
  txHash?: string;
  ledgerSeq?: number;
  returnValue?: unknown;
  error?: string;
  contractErrorCode?: number;
  submissionStatus?: string;
  sequence?: string;
  pendingVerification?: boolean;
  dropped?: boolean;
  humanError?: string;
  isRetryable?: boolean;
  uncertain?: boolean;
  gasConsumed?: string;
}

export interface UpgradeGovernanceState {
  wasm_hash: string;
  proposer: string;
  proposed_ledger: number;
  unlock_ledger: number;
  approvals: string[];
  cancelled: boolean;
  executed: boolean;
  executed_ledger: number;
}

export interface UpgradeExecutionState {
  wasm_hash: string;
  proposer: string;
  approvals: string[];
  executed_ledger: number;
}

export interface TreasuryConfigState {
  epoch_duration_ledgers: number;
  max_withdrawal_bps: number;
}

export interface TreasuryWithdrawalState {
  id: bigint;
  proposer: string;
  destination: string;
  asset: string;
  amount: bigint;
  created_ledger: number;
  unlock_ledger: number;
  approvals: string[];
  cancelled: boolean;
  executed: boolean;
}

export type DepositSimulationResult =
  | {
      success: true;
      minResourceFee: string;
      needsRestoration: boolean;
      estimatedFeeXlm: string;
    }
  | { success: false; error: string };

export class SorobanContractClient {
  private static configuredSigner?: StellarTransactionSigner;
  private server: rpc.Server;
  private networkPassphrase: string;
  private escrowContractId: string;
  private usdcContractId: string;
  private pollIntervalMs: number;
  private maxPollAttempts: number;
  private replayQueue?: SorobanTransactionReplayQueue;
  private signer: StellarTransactionSigner;
  private feeBumpFeeSource?: string;
  private feeOracle: SorobanFeeOracle;

  constructor(options?: {
    rpcUrl?: string;
    networkPassphrase?: string;
    escrowContractId?: string;
    usdcContractId?: string;
    server?: rpc.Server;
    pollIntervalMs?: number;
    maxPollAttempts?: number;
    replayQueue?: SorobanTransactionReplayQueue;
    replayStore?: SorobanReplayStore;
    signer?: StellarTransactionSigner;
    feeBumpFeeSource?: string;
    feeOracle?: SorobanFeeOracle;
  }) {
    const rpcUrl =
      options?.rpcUrl ||
      process.env.STELLAR_SOROBAN_RPC_URL ||
      "https://soroban-testnet.stellar.org";
    this.server =
      options?.server ||
      new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });
    this.networkPassphrase =
      options?.networkPassphrase ||
      process.env.STELLAR_NETWORK_PASSPHRASE ||
      Networks.TESTNET;
    this.escrowContractId =
      options?.escrowContractId || process.env.STELLAR_ESCROW_CONTRACT_ID || "";
    this.usdcContractId =
      options?.usdcContractId ||
      process.env.STELLAR_USDC_TOKEN_CONTRACT_ID ||
      "";
    this.pollIntervalMs = options?.pollIntervalMs ?? 1000;
    this.maxPollAttempts = options?.maxPollAttempts ?? 5;
    this.maxPollAttempts = options?.maxPollAttempts ?? 30;
    // Durable replay is opt-in: callers pass a queue or a store to enable it.
    this.replayQueue =
      options?.replayQueue ??
      (options?.replayStore
        ? new SorobanTransactionReplayQueue({
            server: this.server,
            store: options.replayStore,
            networkPassphrase: this.networkPassphrase,
            pollIntervalMs: this.pollIntervalMs,
            maxPollAttempts: this.maxPollAttempts,
          })
        : undefined);
    this.signer = options?.signer || SorobanContractClient.configuredSigner || new LocalSecretTransactionSigner();
    this.feeBumpFeeSource = options?.feeBumpFeeSource || process.env.STELLAR_FEE_BUMP_SOURCE;
    this.feeOracle = options?.feeOracle || new SorobanFeeOracle(this.server);

    if (!this.escrowContractId) {
      throw new Error("STELLAR_ESCROW_CONTRACT_ID not provided or set in environment.");
    }
  }

  public static configureSigner(signer: StellarTransactionSigner): void {
    SorobanContractClient.configuredSigner = signer;
  }

  public getEscrowContractId(): string {
    return this.escrowContractId;
  }

  public getUsdcContractId(): string {
    return this.usdcContractId;
  }

  /**
   * Extracts the numeric code from a contract error such as "Error(Contract, #7)".
   */
  public static parseContractErrorCode(message: string): number | undefined {
    const match = message.match(/Error\(Contract,\s*#(\d+)\)/);
    return match ? parseInt(match[1], 10) : undefined;
  }

  private failure(error: string, txHash?: string): InvocationResult {
    const parsed = parseSorobanError(error);
    return {
      success: false,
      txHash,
      error,
      contractErrorCode: parsed.errorCode ?? SorobanContractClient.parseContractErrorCode(error),
      humanError: parsed.humanMessage,
      isRetryable: parsed.isRetryable,
    };
  }

  private buildInvocation(
    source: Account,
    contractId: string,
    method: string,
    args: xdr.ScVal[],
    fee: string = BASE_FEE
  ): Transaction {
    return new TransactionBuilder(source, {
      fee,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(30)
      .build();
  }

  /**
   * Submits a signed transaction and polls until it is final.
   */
  private async sendViaReplayQueue(
    queue: SorobanTransactionReplayQueue,
    tx: Transaction
  ): Promise<InvocationResult> {
    const result = await queue.submit(tx);
    return {
      success: result.success,
      txHash: result.txHash,
      returnValue: result.returnValue,
      error: result.error,
      contractErrorCode: result.error
        ? SorobanContractClient.parseContractErrorCode(result.error)
        : undefined,
      submissionStatus: result.status,
      sequence: result.sequence,
      pendingVerification: result.pendingVerification,
      dropped: result.dropped,
    };
  }

  private async sendAndPoll(tx: StellarTransaction, beforeSubmit?: (hash: string, envelope: string) => Promise<void>): Promise<InvocationResult> {
    if (this.replayQueue && !this.feeBumpFeeSource && tx instanceof Transaction) {
      await beforeSubmit?.(Buffer.from(tx.hash()).toString("hex"), tx.toXDR());
      return this.sendViaReplayQueue(this.replayQueue, tx);
    }
    let submitted: StellarTransaction = tx;
    if (this.feeBumpFeeSource && tx instanceof Transaction) {
      const feeBump = TransactionBuilder.buildFeeBumpTransaction(
        await this.signer.publicKey(this.feeBumpFeeSource),
        Math.max(Number(BASE_FEE), Number(tx.fee)).toString(),
        tx,
        this.networkPassphrase
      );
      await this.signer.sign(feeBump, this.feeBumpFeeSource);
      submitted = feeBump;
    }
    const hash = Buffer.from(submitted.hash()).toString("hex");
    // Persist the exact signed hash before any bytes can reach the RPC server.
    // A journal failure prevents submission; a response loss must never rebuild a new tx.
    await beforeSubmit?.(hash, submitted.toXDR());
    try {
      const sent = await this.server.sendTransaction(submitted);
      if (sent.status === "ERROR") {
        return this.failure(
          `Transaction rejected (${sent.status}): ${sent.errorResult?.toXDR("base64") ?? "unknown"}`,
          hash
        );
      }

      for (let attempt = 0; attempt < this.maxPollAttempts; attempt++) {
        const result = await this.server.getTransaction(hash);
        if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) {
          return {
            success: true,
            txHash: hash,
            ledgerSeq: result.ledger,
            returnValue: result.returnValue ? scValToNative(result.returnValue) : undefined,
          };
        }
        if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
          return this.failure(
            `Transaction failed: ${result.resultXdr.toXDR("base64")}`,
            hash
          );
        }
        await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
      }

      return { ...this.failure(`Transaction ${hash} not confirmed in time`, hash), uncertain: true, isRetryable: false };
    } catch (error) {
      return { ...this.failure(`Submission outcome unknown: ${(error as Error).message}`, hash), isRetryable: false, uncertain: true };
    }
  }

  /**
   * Restores archived ledger entries reported by a simulation (Operation.restoreFootprint).
   */
  private async restoreFootprint(
    sourceKey: string,
    restorePreamble: { minResourceFee: string; transactionData: { build(): xdr.SorobanTransactionData } }
  ): Promise<InvocationResult> {
    const account = await this.server.getAccount(await this.signer.publicKey(sourceKey));
    const inclusionFee = await this.feeOracle.estimateInclusionFee();
    const restoreTx = new TransactionBuilder(account, {
      fee: (Number(inclusionFee) + Number(restorePreamble.minResourceFee)).toString(),
      networkPassphrase: this.networkPassphrase,
    })
      .setSorobanData(restorePreamble.transactionData.build())
      .addOperation(Operation.restoreFootprint({}))
      .setTimeout(30)
      .build();
    await this.signer.sign(restoreTx, sourceKey);
    return this.sendAndPoll(restoreTx);
  }

  /**
   * Full RPC pipeline for a state-changing contract call.
   */
  /** Replay only the durable envelope: its hash/time bounds/sequence remain unchanged. */
  public async resumeEnvelope(envelope: string): Promise<InvocationResult> {
    const tx = TransactionBuilder.fromXDR(envelope, this.networkPassphrase);
    return this.sendAndPoll(tx);
  }

  public async invoke(
    sourceSecret: string,
    contractId: string,
    method: string,
    args: xdr.ScVal[],
    beforeSubmit?: (hash: string, envelope: string) => Promise<void>
  ): Promise<InvocationResult> {
    return executeWithRetry(
      async () => {
        try {
          const keypair = Keypair.fromSecret(sourceSecret);
          const fee = await this.feeOracle.estimateInclusionFee();

          let account = await this.server.getAccount(keypair.publicKey());
          let tx = this.buildInvocation(account, contractId, method, args, fee);
          let simulation = await this.server.simulateTransaction(tx);

          if (rpc.Api.isSimulationError(simulation)) {
            return this.failure(`Simulation failed: ${simulation.error}`);
          }

      if (rpc.Api.isSimulationRestore(simulation)) {
        const restored = await this.restoreFootprint(sourceSecret, simulation.restorePreamble);
        if (!restored.success) {
          return {
            ...this.failure(
              `Footprint restoration failed: ${restored.error}`,
              restored.txHash
            ),
            submissionStatus: restored.submissionStatus,
            sequence: restored.sequence,
            pendingVerification: restored.pendingVerification,
            dropped: restored.dropped,
          };
        }
        account = await this.server.getAccount(keypair.publicKey());
        tx = this.buildInvocation(account, contractId, method, args);
        simulation = await this.server.simulateTransaction(tx);
        if (rpc.Api.isSimulationError(simulation)) {
          return this.failure(`Simulation failed: ${simulation.error}`);
        }
      }
          if (rpc.Api.isSimulationRestore(simulation)) {
            const restored = await this.restoreFootprint(sourceSecret, simulation.restorePreamble);
            if (!restored.success) {
              return this.failure(`Footprint restoration failed: ${restored.error}`, restored.txHash);
            }
            account = await this.server.getAccount(keypair.publicKey());
            tx = this.buildInvocation(account, contractId, method, args, fee);
            simulation = await this.server.simulateTransaction(tx);
            if (rpc.Api.isSimulationError(simulation)) {
              return this.failure(`Simulation failed: ${simulation.error}`);
            }
          }

          const prepared = rpc.assembleTransaction(tx, simulation).build();
          prepared.sign(keypair);
          const pollRes = await this.sendAndPoll(prepared, beforeSubmit);
          if (!pollRes.success && pollRes.isRetryable && !pollRes.txHash) {
            throw new Error(pollRes.error || "Retryable transaction failure");
          }
          return pollRes;
        } catch (error) {
          const errorMsg = (error as Error).message;
          const parsed = parseSorobanError(errorMsg);
          if (parsed.isRetryable) {
            throw error;
          }
          return this.failure(errorMsg);
        }
      },
      { maxRetries: 2, initialDelayMs: 250 }
    );
  }

  /**
   * Read-only contract call: simulation only, nothing is submitted.
   */
  public async simulateView(
    contractId: string,
    method: string,
    args: xdr.ScVal[]
  ): Promise<InvocationResult> {
    try {
      const tx = this.buildInvocation(new Account(SIMULATION_SOURCE, "0"), contractId, method, args);
      const simulation = await this.server.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(simulation)) {
        return this.failure(`Simulation failed: ${simulation.error}`);
      }
      const retval = (simulation as rpc.Api.SimulateTransactionSuccessResponse).result?.retval;
      return { success: true, returnValue: retval ? scValToNative(retval) : undefined };
    } catch (error) {
      return this.failure((error as Error).message);
    }
  }

  private static u64(value: number | bigint): xdr.ScVal {
    return nativeToScVal(BigInt(value), { type: "u64" });
  }

  private static u32(value: number): xdr.ScVal {
    return nativeToScVal(value, { type: "u32" });
  }

  private static i128(value: bigint | string | number): xdr.ScVal {
    return nativeToScVal(BigInt(value), { type: "i128" });
  }

  private static bytesToHex(value: unknown): string {
    if (value instanceof Uint8Array) {
      return Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("");
    }
    return typeof value === "string" ? value : "";
  }

  private static toBigInt(value: unknown, fallback = 0n): bigint {
    if (typeof value === "bigint") return value;
    if (typeof value === "number" || typeof value === "string") {
      try {
        return BigInt(value);
      } catch {
        return fallback;
      }
    }
    return fallback;
  }

  private static address(value: string): xdr.ScVal {
    return new Address(value).toScVal();
  }

  private static optionalAddress(value?: string | null): xdr.ScVal {
    return value ? SorobanContractClient.address(value) : xdr.ScVal.scvVoid();
  }

  private static isSorobanAddress(value: string): boolean {
    return StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value);
  }

  /** WinnerPayout struct -> ScMap with keys in lexicographic order. */
  private static winnersScVal(winners: WinnerPayoutParam[]): xdr.ScVal {
    return xdr.ScVal.scvVec(
      winners.map((w) =>
        xdr.ScVal.scvMap([
          new xdr.ScMapEntry({
            key: xdr.ScVal.scvSymbol("amount"),
            val: SorobanContractClient.i128(w.amount),
          }),
          new xdr.ScMapEntry({
            key: xdr.ScVal.scvSymbol("winner"),
            val: SorobanContractClient.address(w.winner),
          }),
        ])
      )
    );
  }

  /**
   * One-time contract initialization with admin and USDC token.
   */
  public async initialize(
    adminSecret: string,
    adminPublic: string,
    usdcTokenContractId: string
  ): Promise<InvocationResult> {
    return this.invoke(adminSecret, this.escrowContractId, "initialize", [
      SorobanContractClient.address(adminPublic),
      SorobanContractClient.address(usdcTokenContractId),
    ]);
  }

  /**
   * Create competition partition identified by `league_id`.
   */
  public async createLeague(
    creatorSecret: string,
    creatorPublic: string,
    leagueId: number | bigint,
    entryFeeStroops: bigint
  ): Promise<InvocationResult> {
    return this.invoke(creatorSecret, this.escrowContractId, "create_league", [
      SorobanContractClient.address(creatorPublic),
      SorobanContractClient.u64(leagueId),
      SorobanContractClient.i128(entryFeeStroops),
    ]);
  }

  /**
   * Deposit entry fee into league partition.
   */
  public async deposit(
    participantSecret: string,
    participantPublic: string,
    leagueId: number | bigint
  ): Promise<InvocationResult> {
    return this.invoke(participantSecret, this.escrowContractId, "deposit", [
      SorobanContractClient.address(participantPublic),
      SorobanContractClient.u64(leagueId),
    ]);
  }

  /** Simulates a user's deposit without signing or submitting a transaction. */
  public async simulateDepositTransaction(
    participantPublic: string,
    leagueId: number | bigint | string
  ): Promise<DepositSimulationResult> {
    if (!StrKey.isValidEd25519PublicKey(participantPublic)) {
      return { success: false, error: "A valid Stellar public key is required." };
    }

    let contractLeagueId: bigint;
    try {
      contractLeagueId =
        typeof leagueId === "string" && !/^\d+$/.test(leagueId)
          ? toContractLeagueId(leagueId)
          : BigInt(leagueId);
    } catch {
      return { success: false, error: "A valid league ID is required." };
    }

    try {
      const account = await this.server.getAccount(participantPublic);
      const transaction = this.buildInvocation(account, this.escrowContractId, "deposit", [
        SorobanContractClient.address(participantPublic),
        SorobanContractClient.u64(contractLeagueId),
      ]);
      const simulation = await this.server.simulateTransaction(transaction);
      if (rpc.Api.isSimulationError(simulation)) {
        return { success: false, error: `Simulation failed: ${simulation.error}` };
      }

      const needsRestoration = rpc.Api.isSimulationRestore(simulation);
      const minResourceFee = BigInt(simulation.minResourceFee ?? "0");
      const restorationResourceFee = needsRestoration
        ? BigInt(simulation.restorePreamble.minResourceFee ?? "0")
        : 0n;
      const baseFees = BigInt(BASE_FEE) * (needsRestoration ? 2n : 1n);
      const totalFeeStroops = baseFees + minResourceFee + restorationResourceFee;
      const wholeXlm = totalFeeStroops / 10_000_000n;
      const fractionalXlm = (totalFeeStroops % 10_000_000n)
        .toString()
        .padStart(7, "0")
        .replace(/0+$/, "");

      return {
        success: true,
        minResourceFee: minResourceFee.toString(),
        needsRestoration,
        estimatedFeeXlm: fractionalXlm ? `${wholeXlm}.${fractionalXlm}` : wholeXlm.toString(),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown Soroban RPC error";
      return { success: false, error: `Unable to simulate deposit: ${message}` };
    }
  }

  /** Publishes a commitment to a finalized gameweek's score set on Soroban. */
  public async publishGameweekResult(
    adminKey: string,
    gameweekId: number | bigint,
    proofHash: string
  ): Promise<InvocationResult> {
    if (!/^[0-9a-f]{64}$/i.test(proofHash)) {
      return this.failure("Gameweek result proof must be a 32-byte hexadecimal hash");
    }
    return this.invoke(adminKey, this.escrowContractId, "publish_gameweek_result", [
      SorobanContractClient.address(await this.signer.publicKey(adminKey)),
      SorobanContractClient.u64(gameweekId),
      nativeToScVal(Buffer.from(proofHash, "hex"), { type: "bytes" }),
    ]);
  }

  /**
   * Admin settles the league with winner payouts and platform treasury fee.
   */
  public async settle(
    adminSecret: string,
    adminPublic: string,
    leagueId: number | bigint,
    winners: WinnerPayoutParam[],
    platformTreasury: string,
    platformFeeStroops: bigint,
    distributionBpsOrBeforeSubmit?: number[] | ((hash: string, envelope: string) => Promise<void>),
    beforeSubmitArg?: (hash: string, envelope: string) => Promise<void>
  ): Promise<InvocationResult> {
    const winnersScVal = SorobanContractClient.winnersScVal(winners);
    const distributionBps = Array.isArray(distributionBpsOrBeforeSubmit)
      ? distributionBpsOrBeforeSubmit
      : undefined;
    const beforeSubmit =
      typeof distributionBpsOrBeforeSubmit === "function"
        ? distributionBpsOrBeforeSubmit
        : beforeSubmitArg;

    if (distributionBps) {
      PrizeService.encodeSorobanDistribution(distributionBps);
      return this.invoke(adminSecret, this.escrowContractId, "settle_with_distribution", [
        SorobanContractClient.address(adminPublic),
        SorobanContractClient.u64(leagueId),
        winnersScVal,
        SorobanContractClient.address(platformTreasury),
        SorobanContractClient.i128(platformFeeStroops),
        xdr.ScVal.scvVec(distributionBps.map((value) => nativeToScVal(value, { type: "u32" }))),
      ], beforeSubmit);
    }

    return this.invoke(adminSecret, this.escrowContractId, "settle", [
      SorobanContractClient.address(adminPublic),
      SorobanContractClient.u64(leagueId),
      winnersScVal,
      SorobanContractClient.address(platformTreasury),
      SorobanContractClient.i128(platformFeeStroops),
    ], beforeSubmit);
  }

  /** Settles with a required 32-byte commitment to the off-chain calculation. */
  public async settleWithProof(
    adminSecret: string,
    adminPublic: string,
    leagueId: number | bigint,
    winners: WinnerPayoutParam[],
    platformTreasury: string,
    platformFeeStroops: bigint,
    proofHash: string
  ): Promise<InvocationResult> {
    if (!/^[0-9a-f]{64}$/i.test(proofHash)) {
      return this.failure("Settlement proof must be a 32-byte hexadecimal hash");
    }
    const winnersScVal = SorobanContractClient.winnersScVal(winners);
    return this.invoke(adminSecret, this.escrowContractId, "settle_with_proof", [
      SorobanContractClient.address(adminPublic),
      SorobanContractClient.u64(leagueId),
      winnersScVal,
      SorobanContractClient.address(platformTreasury),
      SorobanContractClient.i128(platformFeeStroops),
      nativeToScVal(Buffer.from(proofHash, "hex"), { type: "bytes" }),
    ]);
  }

  /**
   * Settles a league and routes the platform fee to the treasury through the
   * contract's M-of-N multi-sig gate (`settle_with_multisig`), instead of the
   * single-admin-secret `settle` path.
   *
   * Every address in `approverSecrets` is required to authorize the invocation
   * (the contract itself calls `require_auth()` per approved signer, see
   * `authorize_signers` in contracts/src/lib.rs), so this method collects a
   * signed Soroban authorization entry per configured signer before the
   * transaction is assembled and submitted. `requiredThreshold` mirrors the
   * on-chain `AdminConfig.threshold` and is checked locally first so an
   * under-signed withdrawal never reaches the network - the contract enforces
   * the same rule independently as the source of truth.
   *
   * The first entry in `approverSecrets` also pays the transaction fee and
   * submits it (one of the M signers proposes the withdrawal once every
   * required approval has been collected out of band).
   */
  public async settleWithMultisig(
    approverSecrets: string[],
    leagueId: number | bigint,
    winners: WinnerPayoutParam[],
    platformTreasury: string,
    platformFeeStroops: bigint,
    requiredThreshold: number
  ): Promise<InvocationResult> {
    if (requiredThreshold < 1) {
      return this.failure("Treasury multisig threshold must be at least 1");
    }
    if (approverSecrets.length < requiredThreshold) {
      return this.failure(
        `Insufficient signatures for treasury withdrawal: ${approverSecrets.length} of ${requiredThreshold} required signer(s) provided`
      );
    }

    return this.invokeWithMultisig(approverSecrets, "settle_with_multisig", (approvals) => [
      approvals,
      SorobanContractClient.u64(leagueId),
      SorobanContractClient.winnersScVal(winners),
      SorobanContractClient.address(platformTreasury),
      SorobanContractClient.i128(platformFeeStroops),
    ]);
  }

  /**
   * Starts the on-chain upgrade timelock for `wasmHashHex` (emits `upgrade_proposed`).
   * The proposer must be one of the contract's configured admin signers.
   */
  public async proposeUpgrade(proposerSecret: string, wasmHashHex: string): Promise<InvocationResult> {
    if (!/^[0-9a-f]{64}$/i.test(wasmHashHex)) {
      return this.failure("WASM hash must be a 32-byte hexadecimal hash");
    }
    return this.invoke(proposerSecret, this.escrowContractId, "propose_upgrade", [
      SorobanContractClient.address(Keypair.fromSecret(proposerSecret).publicKey()),
      nativeToScVal(Buffer.from(wasmHashHex, "hex"), { type: "bytes" }),
    ]);
  }

  /**
   * Executes a proposed WASM upgrade once its timelock has elapsed. Every
   * approver co-signs the invocation; the contract rejects any approval set
   * short of its M-of-N threshold (`InvalidMultisig`), so `requiredThreshold`
   * is only a local pre-check that keeps under-signed upgrades off the network.
   */
  public async upgradeWithMultisig(
    approverSecrets: string[],
    wasmHashHex: string,
    requiredThreshold: number
  ): Promise<InvocationResult> {
    if (!/^[0-9a-f]{64}$/i.test(wasmHashHex)) {
      return this.failure("WASM hash must be a 32-byte hexadecimal hash");
    }
    if (requiredThreshold < 1) {
      return this.failure("Upgrade multisig threshold must be at least 1");
    }
    const distinctApprovers = new Set(approverSecrets).size;
    if (distinctApprovers < requiredThreshold) {
      return this.failure(
        `Insufficient signatures for contract upgrade: ${distinctApprovers} of ${requiredThreshold} required signer(s) provided`
      );
    }
    return this.invokeWithMultisig(approverSecrets, "upgrade", (approvals) => [
      approvals,
      nativeToScVal(Buffer.from(wasmHashHex, "hex"), { type: "bytes" }),
    ]);
  }

  /** Records an approving signer for a pending timelocked upgrade. */
  public async approveUpgrade(
    approverSecret: string,
    wasmHashHex: string
  ): Promise<InvocationResult> {
    if (!/^[0-9a-f]{64}$/i.test(wasmHashHex)) {
      return this.failure("WASM hash must be a 32-byte hexadecimal hash");
    }
    return this.invoke(approverSecret, this.escrowContractId, "approve_upgrade", [
      SorobanContractClient.address(Keypair.fromSecret(approverSecret).publicKey()),
      nativeToScVal(Buffer.from(wasmHashHex, "hex"), { type: "bytes" }),
    ]);
  }

  /** Cancels a pending timelocked upgrade before it can execute. */
  public async cancelUpgrade(
    signerSecret: string,
    wasmHashHex: string
  ): Promise<InvocationResult> {
    if (!/^[0-9a-f]{64}$/i.test(wasmHashHex)) {
      return this.failure("WASM hash must be a 32-byte hexadecimal hash");
    }
    return this.invoke(signerSecret, this.escrowContractId, "cancel_upgrade", [
      SorobanContractClient.address(Keypair.fromSecret(signerSecret).publicKey()),
      nativeToScVal(Buffer.from(wasmHashHex, "hex"), { type: "bytes" }),
    ]);
  }

  /** Reads the explicit lifecycle state of the active or most recent upgrade. */
  public async getUpgradeGovernance(): Promise<UpgradeGovernanceState | null> {
    const result = await this.simulateView(this.escrowContractId, "get_upgrade_governance", []);
    if (!result.success || !result.returnValue || typeof result.returnValue !== "object") {
      return null;
    }
    const raw = result.returnValue as Record<string, unknown>;
    return {
      wasm_hash: SorobanContractClient.bytesToHex(raw.wasm_hash),
      proposer: String(raw.proposer ?? ""),
      proposed_ledger: Number(raw.proposed_ledger ?? 0),
      unlock_ledger: Number(raw.unlock_ledger ?? 0),
      approvals: Array.isArray(raw.approvals) ? raw.approvals.map(String) : [],
      cancelled: Boolean(raw.cancelled),
      executed: Boolean(raw.executed),
      executed_ledger: Number(raw.executed_ledger ?? 0),
    };
  }

  /** Reads the immutable timelock applied to contract upgrades. */
  public async getUpgradeTimelockLedgers(): Promise<number> {
    const result = await this.simulateView(
      this.escrowContractId,
      "get_upgrade_timelock_ledgers",
      []
    );
    if (!result.success) {
      throw new Error(`get_upgrade_timelock_ledgers read failed: ${result.error}`);
    }
    return Number((result.returnValue as number | bigint | undefined) ?? 0);
  }

  /** Reads the number of upgrades executed by the contract. */
  public async getUpgradeExecutionCount(): Promise<number> {
    const result = await this.simulateView(
      this.escrowContractId,
      "get_upgrade_execution_count",
      []
    );
    if (!result.success) {
      throw new Error(`get_upgrade_execution_count read failed: ${result.error}`);
    }
    return Number((result.returnValue as number | bigint | undefined) ?? 0);
  }

  /** Reads a 1-indexed upgrade execution history record. */
  public async getUpgradeExecution(index: number): Promise<UpgradeExecutionState | null> {
    if (!Number.isInteger(index) || index < 1) return null;
    const result = await this.simulateView(this.escrowContractId, "get_upgrade_execution", [
      SorobanContractClient.u32(index),
    ]);
    if (!result.success || !result.returnValue || typeof result.returnValue !== "object") {
      return null;
    }
    const raw = result.returnValue as Record<string, unknown>;
    return {
      wasm_hash: SorobanContractClient.bytesToHex(raw.wasm_hash),
      proposer: String(raw.proposer ?? ""),
      approvals: Array.isArray(raw.approvals) ? raw.approvals.map(String) : [],
      executed_ledger: Number(raw.executed_ledger ?? 0),
    };
  }

  /** Configures treasury epoch length and per-epoch withdrawal cap in basis points. */
  public async setTreasuryConfig(
    approverSecrets: string[],
    epochDurationLedgers: number,
    maxWithdrawalBps: number,
    requiredThreshold: number
  ): Promise<InvocationResult> {
    if (!Number.isInteger(epochDurationLedgers) || epochDurationLedgers <= 0) {
      return this.failure("Treasury epoch duration must be a positive integer");
    }
    if (!Number.isInteger(maxWithdrawalBps) || maxWithdrawalBps < 0 || maxWithdrawalBps > 10_000) {
      return this.failure("Treasury withdrawal cap must be between 0 and 10000 basis points");
    }
    if (requiredThreshold < 1) {
      return this.failure("Treasury multisig threshold must be at least 1");
    }
    const distinctApprovers = new Set(approverSecrets).size;
    if (distinctApprovers < requiredThreshold) {
      return this.failure(
        `Insufficient signatures for treasury config: ${distinctApprovers} of ${requiredThreshold} required signer(s) provided`
      );
    }
    return this.invokeWithMultisig(approverSecrets, "set_treasury_config", (approvals) => [
      approvals,
      SorobanContractClient.u32(epochDurationLedgers),
      SorobanContractClient.u32(maxWithdrawalBps),
    ]);
  }

  /** Sets an absolute per-epoch withdrawal cap for a treasury asset. */
  public async setTreasuryEpochLimit(
    approverSecrets: string[],
    asset: string,
    limitStroops: bigint,
    requiredThreshold: number
  ): Promise<InvocationResult> {
    if (limitStroops <= 0n) {
      return this.failure("Treasury epoch limit must be greater than zero");
    }
    if (requiredThreshold < 1) {
      return this.failure("Treasury multisig threshold must be at least 1");
    }
    const distinctApprovers = new Set(approverSecrets).size;
    if (distinctApprovers < requiredThreshold) {
      return this.failure(
        `Insufficient signatures for treasury limit: ${distinctApprovers} of ${requiredThreshold} required signer(s) provided`
      );
    }
    return this.invokeWithMultisig(approverSecrets, "set_treasury_epoch_limit", (approvals) => [
      approvals,
      SorobanContractClient.address(asset),
      SorobanContractClient.i128(limitStroops),
    ]);
  }

  /** Removes a previously configured absolute treasury epoch limit. */
  public async clearTreasuryEpochLimit(
    approverSecrets: string[],
    asset: string,
    requiredThreshold: number
  ): Promise<InvocationResult> {
    if (requiredThreshold < 1) {
      return this.failure("Treasury multisig threshold must be at least 1");
    }
    const distinctApprovers = new Set(approverSecrets).size;
    if (distinctApprovers < requiredThreshold) {
      return this.failure(
        `Insufficient signatures for treasury limit: ${distinctApprovers} of ${requiredThreshold} required signer(s) provided`
      );
    }
    return this.invokeWithMultisig(approverSecrets, "clear_treasury_epoch_limit", (approvals) => [
      approvals,
      SorobanContractClient.address(asset),
    ]);
  }

  /** Proposes a timelocked withdrawal from the tracked platform fee reserve. */
  public async proposeTreasuryWithdrawal(
    proposerSecret: string,
    proposalId: number | bigint,
    destination: string,
    asset: string,
    amountStroops: bigint
  ): Promise<InvocationResult> {
    if (amountStroops <= 0n) {
      return this.failure("Treasury withdrawal amount must be greater than zero");
    }
    return this.invoke(proposerSecret, this.escrowContractId, "propose_treasury_withdrawal", [
      SorobanContractClient.address(Keypair.fromSecret(proposerSecret).publicKey()),
      SorobanContractClient.u64(proposalId),
      SorobanContractClient.address(destination),
      SorobanContractClient.address(asset),
      SorobanContractClient.i128(amountStroops),
    ]);
  }

  /** Approves a pending treasury withdrawal as a configured signer. */
  public async approveTreasuryWithdrawal(
    approverSecret: string,
    proposalId: number | bigint
  ): Promise<InvocationResult> {
    return this.invoke(approverSecret, this.escrowContractId, "approve_treasury_withdrawal", [
      SorobanContractClient.address(Keypair.fromSecret(approverSecret).publicKey()),
      SorobanContractClient.u64(proposalId),
    ]);
  }

  /** Cancels a pending treasury withdrawal and releases its encumbrance. */
  public async cancelTreasuryWithdrawal(
    signerSecret: string,
    proposalId: number | bigint
  ): Promise<InvocationResult> {
    return this.invoke(signerSecret, this.escrowContractId, "cancel_treasury_withdrawal", [
      SorobanContractClient.address(Keypair.fromSecret(signerSecret).publicKey()),
      SorobanContractClient.u64(proposalId),
    ]);
  }

  /** Executes a multisig approved treasury withdrawal after its timelock. */
  public async executeTreasuryWithdrawal(
    signerSecret: string,
    proposalId: number | bigint
  ): Promise<InvocationResult> {
    return this.invoke(signerSecret, this.escrowContractId, "execute_treasury_withdrawal", [
      SorobanContractClient.address(Keypair.fromSecret(signerSecret).publicKey()),
      SorobanContractClient.u64(proposalId),
    ]);
  }

  /** Reads the tracked platform fee reserve for an asset. */
  public async getTreasuryReserve(asset: string): Promise<bigint> {
    return this.simulateI128OrThrow(this.escrowContractId, "get_treasury_reserve", [
      SorobanContractClient.address(asset),
    ]);
  }

  /** Reads the amount encumbered by pending treasury withdrawal proposals. */
  public async getTreasuryEncumbered(asset: string): Promise<bigint> {
    return this.simulateI128OrThrow(this.escrowContractId, "get_treasury_encumbered", [
      SorobanContractClient.address(asset),
    ]);
  }

  /** Reads the amount already withdrawn during the current treasury epoch. */
  public async getTreasuryEpochSpent(asset: string): Promise<bigint> {
    return this.simulateI128OrThrow(this.escrowContractId, "get_treasury_epoch_spent", [
      SorobanContractClient.address(asset),
    ]);
  }

  /** Reads the current treasury epoch derived from the configured epoch length. */
  public async getTreasuryEpoch(): Promise<bigint> {
    const result = await this.simulateView(this.escrowContractId, "get_treasury_epoch", []);
    if (!result.success) {
      throw new Error(`get_treasury_epoch read failed: ${result.error}`);
    }
    return SorobanContractClient.toBigInt(result.returnValue);
  }

  /** Reads the optional absolute per-epoch withdrawal cap for an asset. */
  public async getTreasuryEpochLimit(asset: string): Promise<bigint | null> {
    const result = await this.simulateView(this.escrowContractId, "get_treasury_epoch_limit", [
      SorobanContractClient.address(asset),
    ]);
    if (!result.success) {
      throw new Error(`get_treasury_epoch_limit read failed: ${result.error}`);
    }
    if (result.returnValue === undefined || result.returnValue === null) {
      return null;
    }
    return SorobanContractClient.toBigInt(result.returnValue);
  }

  /** Reads the effective treasury configuration. */
  public async getTreasuryConfig(): Promise<TreasuryConfigState | null> {
    const result = await this.simulateView(this.escrowContractId, "get_treasury_config", []);
    if (!result.success || !result.returnValue || typeof result.returnValue !== "object") {
      return null;
    }
    const raw = result.returnValue as Record<string, unknown>;
    return {
      epoch_duration_ledgers: Number(raw.epoch_duration_ledgers ?? 0),
      max_withdrawal_bps: Number(raw.max_withdrawal_bps ?? 0),
    };
  }

  /** Reads a treasury withdrawal proposal by id. */
  public async getTreasuryWithdrawal(
    proposalId: number | bigint
  ): Promise<TreasuryWithdrawalState | null> {
    const result = await this.simulateView(this.escrowContractId, "get_treasury_withdrawal", [
      SorobanContractClient.u64(proposalId),
    ]);
    if (!result.success || !result.returnValue || typeof result.returnValue !== "object") {
      return null;
    }
    const raw = result.returnValue as Record<string, unknown>;
    return {
      id: SorobanContractClient.toBigInt(raw.id),
      proposer: String(raw.proposer ?? ""),
      destination: String(raw.destination ?? ""),
      asset: String(raw.asset ?? ""),
      amount: SorobanContractClient.toBigInt(raw.amount),
      created_ledger: Number(raw.created_ledger ?? 0),
      unlock_ledger: Number(raw.unlock_ledger ?? 0),
      approvals: Array.isArray(raw.approvals) ? raw.approvals.map(String) : [],
      cancelled: Boolean(raw.cancelled),
      executed: Boolean(raw.executed),
    };
  }

  /**
   * Invokes an escrow method whose first argument is a list of approving
   * signers, collecting a signed Soroban authorization entry from each one.
   * The first approver pays the fee and submits the transaction.
   */
  private async invokeWithMultisig(
    approverSecrets: string[],
    method: string,
    buildArgs: (approvals: xdr.ScVal) => xdr.ScVal[]
  ): Promise<InvocationResult> {
    try {
      const approverKeypairs = approverSecrets.map((secret) => Keypair.fromSecret(secret));
      const submitterKeypair = approverKeypairs[0];
      const args = buildArgs(
        xdr.ScVal.scvVec(approverKeypairs.map((kp) => SorobanContractClient.address(kp.publicKey())))
      );
      const fee = await this.feeOracle.estimateInclusionFee();

      let account = await this.server.getAccount(submitterKeypair.publicKey());
      let tx = this.buildInvocation(account, this.escrowContractId, method, args, fee);
      let simulation = await this.server.simulateTransaction(tx);

      if (rpc.Api.isSimulationError(simulation)) {
        return this.failure(`Simulation failed: ${simulation.error}`);
      }

      if (rpc.Api.isSimulationRestore(simulation)) {
        const restored = await this.restoreFootprint(approverSecrets[0], simulation.restorePreamble);
        if (!restored.success) {
          return this.failure(`Footprint restoration failed: ${restored.error}`, restored.txHash);
        }
        account = await this.server.getAccount(submitterKeypair.publicKey());
        tx = this.buildInvocation(account, this.escrowContractId, method, args, fee);
        simulation = await this.server.simulateTransaction(tx);
        if (rpc.Api.isSimulationError(simulation)) {
          return this.failure(`Simulation failed: ${simulation.error}`);
        }
      }

      const successSim = simulation as rpc.Api.SimulateTransactionSuccessResponse;
      const rawAuthEntries = successSim.result?.auth ?? [];
      const latestLedger = await this.server.getLatestLedger();
      const validUntilLedgerSeq = latestLedger.sequence + 100;

      const signedAuthEntries = await Promise.all(
        rawAuthEntries.map(async (entry) => {
          const info = inspectAuthEntry(entry);
          if (!info.address) {
            // Source-account credentials carry no separate signature.
            return entry;
          }
          const keypair = approverKeypairs.find((kp) => kp.publicKey() === info.address);
          if (!keypair) {
            throw new Error(
              `No approving signer secret was supplied for required signer ${info.address}`
            );
          }
          return authorizeEntry(entry, keypair, validUntilLedgerSeq, this.networkPassphrase);
        })
      );

      const invokeOp = tx.operations[0] as Operation.InvokeHostFunction;
      const freshAccount = await this.server.getAccount(submitterKeypair.publicKey());
      const rebuiltTx = new TransactionBuilder(freshAccount, {
        fee: tx.fee,
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(
          Operation.invokeHostFunction({
            func: invokeOp.func,
            auth: signedAuthEntries,
          })
        )
        .setTimeout(30)
        .build();

      const resimulated = await this.server.simulateTransaction(rebuiltTx);
      if (rpc.Api.isSimulationError(resimulated)) {
        return this.failure(`Simulation failed after attaching signatures: ${resimulated.error}`);
      }

      const prepared = rpc.assembleTransaction(rebuiltTx, resimulated).build();
      prepared.sign(submitterKeypair);
      return await this.sendAndPoll(prepared);
    } catch (error) {
      return this.failure((error as Error).message);
    }
  }

  /**
   * Executes a multi-signature authorized refund (e.g. 2-of-3) across participants.
   * Rejects locally before broadcasting to Soroban RPC if fewer than `requiredThreshold`
   * distinct signers are provided.
   */
  public async refundWithMultisig(
    approverSecrets: string[],
    leagueId: number | bigint,
    participants: string[],
    requiredThreshold: number
  ): Promise<InvocationResult> {
    if (requiredThreshold < 1) {
      return this.failure("Refund multisig threshold must be at least 1");
    }
    const distinctApprovers = new Set(approverSecrets).size;
    if (distinctApprovers < requiredThreshold) {
      return this.failure(
        `Insufficient signatures for multisig refund: ${distinctApprovers} of ${requiredThreshold} required signer(s) provided`
      );
    }
    return this.invokeWithMultisig(approverSecrets, "execute_multisig_refund", (approvals) => [
      approvals,
      SorobanContractClient.u64(leagueId),
      xdr.ScVal.scvVec(participants.map((p) => SorobanContractClient.address(p))),
    ]);
  }

  /**
   * Executes an automated timeout proportional refund once the dispute lock window elapses.
   */
  public async executeTimeoutProportionalRefund(
    callerSecret: string,
    callerPublic: string,
    leagueId: number | bigint,
    proposalId: number | bigint
  ): Promise<InvocationResult> {
    return this.invoke(callerSecret, this.escrowContractId, "execute_timeout_refund", [
      SorobanContractClient.address(callerPublic),
      SorobanContractClient.u64(leagueId),
      SorobanContractClient.u64(proposalId),
    ]);
  }

  /**
   * Admin refunds deposits for cancelled league.
   */
  public async refund(
    adminSecret: string,
    adminPublic: string,
    leagueId: number | bigint,
    participants: string[]
  ): Promise<InvocationResult> {
    return this.invoke(adminSecret, this.escrowContractId, "refund", [
      SorobanContractClient.address(adminPublic),
      SorobanContractClient.u64(leagueId),
      xdr.ScVal.scvVec(participants.map((p) => SorobanContractClient.address(p))),
    ]);
  }

  /** Refund a single verified deposit without cancelling the rest of its league. */
  public async refundDeposit(
    adminSecret: string,
    adminPublic: string,
    leagueId: number | bigint,
    participant: string
  ): Promise<InvocationResult> {
    return this.invoke(adminSecret, this.escrowContractId, "refund_deposit", [
      SorobanContractClient.address(adminPublic),
      SorobanContractClient.u64(leagueId),
      SorobanContractClient.address(participant),
    ]);
  }

  /**
   * Query on-chain league state.
   */
  public async getLeague(
    leagueId: number | bigint
  ): Promise<OnChainLeagueState | null> {
    const result = await this.simulateView(this.escrowContractId, "get_league", [
      SorobanContractClient.u64(leagueId),
    ]);
    if (!result.success || !result.returnValue) {
      return null;
    }

    const state = result.returnValue as Record<string, unknown>;
    return {
      creator: String(state.creator),
      entry_fee: BigInt(state.entry_fee as bigint),
      participant_count: Number(state.participant_count),
      status: Number(state.status),
      total_deposited: BigInt(state.total_deposited as bigint),
      token_address: state.token_address ? String(state.token_address) : (state.asset ? String(state.asset) : undefined),
      asset: state.asset ? String(state.asset) : (state.token_address ? String(state.token_address) : undefined),
    };
  }

  /**
   * Audit reads must distinguish an RPC failure from a genuine zero balance.
   */
  public async getLeagueForAudit(
    leagueId: number | bigint
  ): Promise<OnChainLeagueState | null> {
    const result = await this.simulateView(this.escrowContractId, "get_league", [
      SorobanContractClient.u64(leagueId),
    ]);
    if (!result.success) {
      throw new Error(`Unable to audit escrow league ${leagueId}: ${result.error ?? "unknown RPC error"}`);
    }
    if (!result.returnValue) return null;

    const state = result.returnValue as Record<string, unknown>;
    return {
      creator: String(state.creator),
      entry_fee: BigInt(state.entry_fee as bigint),
      participant_count: Number(state.participant_count),
      status: Number(state.status),
      total_deposited: BigInt(state.total_deposited as bigint),
    };
  }

  /**
   * Query on-chain participant deposit amount.
   */
  public async getDeposit(
    leagueId: number | bigint,
    participantPublic: string
  ): Promise<bigint> {
    const result = await this.simulateView(this.escrowContractId, "get_deposit", [
      SorobanContractClient.u64(leagueId),
      SorobanContractClient.address(participantPublic),
    ]);
    return result.success ? BigInt((result.returnValue as bigint) ?? 0) : 0n;
  }

  private async simulateI128OrThrow(
    contractId: string,
    method: string,
    args: xdr.ScVal[]
  ): Promise<bigint> {
    const result = await this.simulateView(contractId, method, args);
    if (!result.success) {
      throw new Error(`${method} read failed: ${result.error}`);
    }
    return BigInt((result.returnValue as bigint) ?? 0);
  }

  public async getDepositForAudit(
    leagueId: number | bigint,
    participantPublic: string
  ): Promise<bigint> {
    const result = await this.simulateView(this.escrowContractId, "get_deposit", [
      SorobanContractClient.u64(leagueId),
      SorobanContractClient.address(participantPublic),
    ]);
    if (!result.success) {
      throw new Error(`Unable to audit deposit for league ${leagueId}: ${result.error ?? "unknown RPC error"}`);
    }
    if (result.returnValue === undefined || result.returnValue === null) {
      throw new Error(`Soroban returned no deposit value for league ${leagueId}`);
    }
    return BigInt((result.returnValue as bigint) ?? 0);
  }

  /**
   * Like `getDeposit`, but throws on RPC failure instead of reading 0, so an
   * outage can never be mistaken for a missing deposit (proof-of-reserve).
   */
  public async getDepositStrict(leagueId: number | bigint, participantPublic: string): Promise<bigint> {
    return this.simulateI128OrThrow(this.escrowContractId, "get_deposit", [
      SorobanContractClient.u64(leagueId),
      SorobanContractClient.address(participantPublic),
    ]);
  }

  /** Token reserve held by the escrow contract in the USDC SAC; throws on RPC failure. */
  public async getEscrowReserveBalance(): Promise<bigint> {
    return this.simulateI128OrThrow(this.usdcContractId, "balance", [
      SorobanContractClient.address(this.escrowContractId),
    ]);
  }
  /**
   * Query USDC SAC balance for any account (or contract ID).
   */
  public async getTokenBalance(addressOrContractId: string): Promise<bigint> {
    const result = await this.simulateView(this.usdcContractId, "balance", [
      SorobanContractClient.address(addressOrContractId),
    ]);
    return result.success ? BigInt((result.returnValue as bigint) ?? 0) : 0n;
  }

  public async getTokenBalanceForAudit(addressOrContractId: string): Promise<bigint> {
    const result = await this.simulateView(this.usdcContractId, "balance", [
      SorobanContractClient.address(addressOrContractId),
    ]);
    if (!result.success) {
      throw new Error(`Unable to audit token balance: ${result.error ?? "unknown RPC error"}`);
    }
    if (result.returnValue === undefined || result.returnValue === null) {
      throw new Error("Soroban returned no token balance value");
    }
    return BigInt((result.returnValue as bigint) ?? 0);
  }

  /**
   * Settle a league with a Merkle root commitment for scaling to large participant counts.
   */
  public async settleWithMerkleRoot(
    adminSecret: string,
    adminPublic: string,
    leagueId: number | bigint,
    merkleRoot: string,
    totalPrizeStroops: bigint,
    platformTreasury: string,
    platformFeeStroops: bigint,
    beforeSubmit?: (hash: string, envelope: string) => Promise<void>
  ): Promise<InvocationResult> {
    if (!/^[0-9a-f]{64}$/i.test(merkleRoot)) {
      return this.failure("Merkle root must be a 32-byte hexadecimal hash");
    }
    return this.invoke(
      adminSecret,
      this.escrowContractId,
      "settle_with_merkle_root",
      [
        SorobanContractClient.address(adminPublic),
        SorobanContractClient.u64(leagueId),
        nativeToScVal(Buffer.from(merkleRoot, "hex"), { type: "bytes" }),
        SorobanContractClient.i128(totalPrizeStroops),
        SorobanContractClient.address(platformTreasury),
        SorobanContractClient.i128(platformFeeStroops),
      ],
      beforeSubmit
    );
  }

  /**
   * Claim individual prize using a Merkle tree proof.
   */
  public async claimPrizeMerkle(
    claimantSecret: string,
    claimantPublic: string,
    leagueId: number | bigint,
    amountStroops: bigint,
    proof: string[],
    beforeSubmit?: (hash: string, envelope: string) => Promise<void>
  ): Promise<InvocationResult> {
    for (const p of proof) {
      if (!/^[0-9a-f]{64}$/i.test(p)) {
        return this.failure("All proof elements must be 32-byte hexadecimal hashes");
      }
    }
    const proofScVal = xdr.ScVal.scvVec(
      proof.map((p) => nativeToScVal(Buffer.from(p, "hex"), { type: "bytes" }))
    );
    return this.invoke(
      claimantSecret,
      this.escrowContractId,
      "claim_prize_merkle",
      [
        SorobanContractClient.address(claimantPublic),
        SorobanContractClient.u64(leagueId),
        SorobanContractClient.i128(amountStroops),
        proofScVal,
      ],
      beforeSubmit
    );
  }

  /**
   * Claim prizes from multiple settled leagues in one Soroban transaction.
   * Mirrors the contract's atomic `claim_prizes(winner, league_ids)` entrypoint.
   */
  public async claimPrizes(
    claimantSecret: string,
    claimantPublic: string,
    leagueIds: Array<number | bigint>,
    beforeSubmit?: (hash: string, envelope: string) => Promise<void>
  ): Promise<InvocationResult> {
    if (leagueIds.length === 0) {
      return this.failure("At least one league ID is required for a batch claim");
    }
    if (leagueIds.length > MAX_BATCH_CLAIM_LEAGUES) {
      return this.failure(`Batch claim supports at most ${MAX_BATCH_CLAIM_LEAGUES} leagues`);
    }
    const normalized: bigint[] = [];
    for (const leagueId of leagueIds) {
      if (typeof leagueId === "number" && (!Number.isSafeInteger(leagueId) || leagueId < 0)) {
        return this.failure("League IDs must be non-negative integers");
      }
      const normalizedId = BigInt(leagueId);
      if (normalizedId < 0n) {
        return this.failure("League IDs must be non-negative");
      }
      normalized.push(normalizedId);
    }
    if (new Set(normalized.map((leagueId) => leagueId.toString())).size !== normalized.length) {
      return this.failure("League IDs must be unique within a batch claim");
    }

    const leagueIdsScVal = xdr.ScVal.scvVec(
      normalized.map((leagueId) => SorobanContractClient.u64(leagueId))
    );
    return this.invoke(
      claimantSecret,
      this.escrowContractId,
      "claim_prizes",
      [SorobanContractClient.address(claimantPublic), leagueIdsScVal],
      beforeSubmit
    );
  }

  /**
   * Configure the optional yield adapter. Passing `enabled=false` keeps season
   * escrow funds idle, while enabling requires a valid vault address.
   */
  public async configureYieldAdapter(
    adminSecret: string,
    adminPublic: string,
    vault: string | null,
    reserveBps: number,
    enabled: boolean
  ): Promise<InvocationResult> {
    if (!Number.isInteger(reserveBps) || reserveBps < 0 || reserveBps > MAX_YIELD_RESERVE_BPS) {
      return this.failure(`reserveBps must be an integer between 0 and ${MAX_YIELD_RESERVE_BPS}`);
    }
    if (vault !== null && !SorobanContractClient.isSorobanAddress(vault)) {
      return this.failure("A valid Stellar vault account or contract address is required");
    }
    if (enabled && !vault) {
      return this.failure("A vault address is required when enabling the yield adapter");
    }

    return this.invoke(adminSecret, this.escrowContractId, "configure_yield_adapter", [
      SorobanContractClient.address(adminPublic),
      SorobanContractClient.optionalAddress(vault),
      nativeToScVal(reserveBps, { type: "u32" }),
      nativeToScVal(enabled, { type: "bool" }),
    ]);
  }

  public async getYieldAdapterConfig(): Promise<OnChainYieldAdapterConfig | null> {
    const result = await this.simulateView(
      this.escrowContractId,
      "get_yield_adapter_config",
      []
    );
    if (!result.success || !result.returnValue) {
      return null;
    }
    const config = result.returnValue as Record<string, unknown>;
    return {
      enabled: Boolean(config.enabled),
      vault: config.vault ? String(config.vault) : null,
      reserve_bps: Number(config.reserve_bps),
    };
  }

  public async openYieldSeason(
    adminSecret: string,
    adminPublic: string,
    seasonId: number | bigint,
    asset: string
  ): Promise<InvocationResult> {
    if (!SorobanContractClient.isSorobanAddress(asset)) {
      return this.failure("A valid Stellar asset account or contract address is required");
    }
    return this.invoke(adminSecret, this.escrowContractId, "open_yield_season", [
      SorobanContractClient.address(adminPublic),
      SorobanContractClient.u64(seasonId),
      SorobanContractClient.address(asset),
    ]);
  }

  public async fundYieldSeason(
    adminSecret: string,
    adminPublic: string,
    seasonId: number | bigint,
    amount: bigint | string | number
  ): Promise<InvocationResult> {
    return this.invoke(adminSecret, this.escrowContractId, "fund_yield_season", [
      SorobanContractClient.address(adminPublic),
      SorobanContractClient.u64(seasonId),
      SorobanContractClient.i128(amount),
    ]);
  }

  public async rebalanceYieldSeason(
    adminSecret: string,
    adminPublic: string,
    seasonId: number | bigint
  ): Promise<InvocationResult> {
    return this.invoke(adminSecret, this.escrowContractId, "rebalance_yield_season", [
      SorobanContractClient.address(adminPublic),
      SorobanContractClient.u64(seasonId),
    ]);
  }

  public async recallYieldSeason(
    adminSecret: string,
    adminPublic: string,
    seasonId: number | bigint,
    amount: bigint | string | number
  ): Promise<InvocationResult> {
    return this.invoke(adminSecret, this.escrowContractId, "recall_yield_season", [
      SorobanContractClient.address(adminPublic),
      SorobanContractClient.u64(seasonId),
      SorobanContractClient.i128(amount),
    ]);
  }

  public async sweepYieldSeason(
    adminSecret: string,
    adminPublic: string,
    seasonId: number | bigint,
    destination: string
  ): Promise<InvocationResult> {
    if (!SorobanContractClient.isSorobanAddress(destination)) {
      return this.failure("A valid Stellar destination account or contract address is required");
    }
    return this.invoke(adminSecret, this.escrowContractId, "sweep_yield_season", [
      SorobanContractClient.address(adminPublic),
      SorobanContractClient.u64(seasonId),
      SorobanContractClient.address(destination),
    ]);
  }

  public async closeYieldSeason(
    adminSecret: string,
    adminPublic: string,
    seasonId: number | bigint,
    destination: string
  ): Promise<InvocationResult> {
    if (!SorobanContractClient.isSorobanAddress(destination)) {
      return this.failure("A valid Stellar destination account or contract address is required");
    }
    return this.invoke(adminSecret, this.escrowContractId, "close_yield_season", [
      SorobanContractClient.address(adminPublic),
      SorobanContractClient.u64(seasonId),
      SorobanContractClient.address(destination),
    ]);
  }

  public async getYieldSeason(
    seasonId: number | bigint
  ): Promise<OnChainYieldSeasonState | null> {
    const result = await this.simulateView(this.escrowContractId, "get_yield_season", [
      SorobanContractClient.u64(seasonId),
    ]);
    if (!result.success || !result.returnValue) {
      return null;
    }
    const season = result.returnValue as Record<string, unknown>;
    return {
      asset: String(season.asset),
      total_principal: BigInt((season.total_principal as bigint) ?? 0n),
      idle_principal: BigInt((season.idle_principal as bigint) ?? 0n),
      deployed_principal: BigInt((season.deployed_principal as bigint) ?? 0n),
      realized_yield: BigInt((season.realized_yield as bigint) ?? 0n),
      closed: Boolean(season.closed),
      opened_at: Number(season.opened_at ?? 0),
    };
  }

  public async getYieldPositionValue(seasonId: number | bigint): Promise<bigint> {
    const result = await this.simulateView(
      this.escrowContractId,
      "get_yield_position_value",
      [SorobanContractClient.u64(seasonId)]
    );
    if (!result.success) {
      throw new Error(`Unable to read yield position value: ${result.error ?? "unknown RPC error"}`);
    }
    return BigInt((result.returnValue as bigint) ?? 0n);
  }

  /**
   * Query the stored on-chain Merkle root for a settled league.
   */
  public async getMerkleRoot(leagueId: number | bigint): Promise<string | null> {
    const result = await this.simulateView(this.escrowContractId, "get_merkle_root", [
      SorobanContractClient.u64(leagueId),
    ]);
    if (!result.success || !result.returnValue) {
      return null;
    }
    if (Buffer.isBuffer(result.returnValue)) {
      return result.returnValue.toString("hex");
    }
    if (result.returnValue instanceof Uint8Array) {
      return Buffer.from(result.returnValue).toString("hex");
    }
    return String(result.returnValue);
  }

  /**
   * Check if a claimant has already claimed their prize in a league.
   */
  public async isPrizeClaimed(
    leagueId: number | bigint,
    claimantAddress: string
  ): Promise<boolean> {
    const result = await this.simulateView(this.escrowContractId, "is_prize_claimed", [
      SorobanContractClient.u64(leagueId),
      SorobanContractClient.address(claimantAddress),
    ]);
    return result.success ? Boolean(result.returnValue) : false;
  }

  /**
   * Emergency freeze a league during a dispute to halt settlements, claims, and refunds.
   */
  public async freezeLeague(
    adminSecret: string,
    adminPublic: string,
    leagueId: number | bigint,
    reasonHash: string
  ): Promise<InvocationResult> {
    if (!/^[0-9a-f]{64}$/i.test(reasonHash)) {
      return this.failure("Dispute reason hash must be a 32-byte hexadecimal hash");
    }
    return this.invoke(adminSecret, this.escrowContractId, "freeze_league", [
      SorobanContractClient.address(adminPublic),
      SorobanContractClient.u64(leagueId),
      nativeToScVal(Buffer.from(reasonHash, "hex"), { type: "bytes" }),
    ]);
  }

  /**
   * Unfreeze a league after a dispute review or rejection.
   */
  public async unfreezeLeague(
    adminSecret: string,
    adminPublic: string,
    leagueId: number | bigint
  ): Promise<InvocationResult> {
    return this.invoke(adminSecret, this.escrowContractId, "unfreeze_league", [
      SorobanContractClient.address(adminPublic),
      SorobanContractClient.u64(leagueId),
    ]);
  }

  /**
   * Check if a league is currently frozen under dispute.
   */
  public async isLeagueFrozen(leagueId: number | bigint): Promise<boolean> {
    const result = await this.simulateView(this.escrowContractId, "is_league_frozen", [
      SorobanContractClient.u64(leagueId),
    ]);
    return result.success ? Boolean(result.returnValue) : false;
  }

  /**
   * Resolve a dispute by executing payout settlements to winners.
   */
  public async resolveDisputePayout(
    adminSecret: string,
    adminPublic: string,
    leagueId: number | bigint,
    winners: WinnerPayoutParam[],
    platformTreasury: string,
    platformFeeStroops: bigint
  ): Promise<InvocationResult> {
    const winnersScVal = SorobanContractClient.winnersScVal(winners);
    return this.invoke(adminSecret, this.escrowContractId, "resolve_dispute_payout", [
      SorobanContractClient.address(adminPublic),
      SorobanContractClient.u64(leagueId),
      winnersScVal,
      SorobanContractClient.address(platformTreasury),
      SorobanContractClient.i128(platformFeeStroops),
    ]);
  }

  /**
   * Resolve a dispute by refunding all participants.
   */
  public async resolveDisputeRefund(
    adminSecret: string,
    adminPublic: string,
    leagueId: number | bigint,
    participants: string[]
  ): Promise<InvocationResult> {
    return this.invoke(adminSecret, this.escrowContractId, "resolve_dispute_refund", [
      SorobanContractClient.address(adminPublic),
      SorobanContractClient.u64(leagueId),
      xdr.ScVal.scvVec(participants.map((p) => SorobanContractClient.address(p))),
    ]);
  }

  /**
   * Inspect TTL expiration for contract instance.
   */
  public async getContractInstanceTtl(): Promise<{
    liveUntilLedgerSeq: number;
    remainingLedgers: number;
    currentLedgerSeq: number;
  } | null> {
    try {
      const contractScAddress = new Address(this.escrowContractId).toScAddress();
      const instanceKey = xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: contractScAddress,
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: typeof (xdr.ContractDataDurability as any).persistent === "function" ? (xdr.ContractDataDurability as any).persistent() : xdr.ContractDataDurability.persistent,
        })
      );
      const [res, latest] = await Promise.all([
        this.server.getLedgerEntries(instanceKey),
        this.server.getLatestLedger(),
      ]);
      const entry = res.entries?.[0];
      if (!entry || entry.liveUntilLedgerSeq === undefined) {
        return null;
      }
      return {
        liveUntilLedgerSeq: entry.liveUntilLedgerSeq,
        remainingLedgers: entry.liveUntilLedgerSeq - latest.sequence,
        currentLedgerSeq: latest.sequence,
      };
    } catch {
      return null;
    }
  }

  /**
   * Inspect TTL expiration for a specific league entry.
   */
  public async getLeagueEntryTtl(
    leagueId: number | bigint
  ): Promise<{
    liveUntilLedgerSeq: number;
    remainingLedgers: number;
    currentLedgerSeq: number;
  } | null> {
    try {
      const contractScAddress = new Address(this.escrowContractId).toScAddress();
      const leagueKey = xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: contractScAddress,
          key: xdr.ScVal.scvVec([
            xdr.ScVal.scvSymbol("League"),
            SorobanContractClient.u64(leagueId),
          ]),
          durability: typeof (xdr.ContractDataDurability as any).persistent === "function" ? (xdr.ContractDataDurability as any).persistent() : xdr.ContractDataDurability.persistent,
        })
      );
      const [res, latest] = await Promise.all([
        this.server.getLedgerEntries(leagueKey),
        this.server.getLatestLedger(),
      ]);
      const entry = res.entries?.[0];
      if (!entry || entry.liveUntilLedgerSeq === undefined) {
        return null;
      }
      return {
        liveUntilLedgerSeq: entry.liveUntilLedgerSeq,
        remainingLedgers: entry.liveUntilLedgerSeq - latest.sequence,
        currentLedgerSeq: latest.sequence,
      };
    } catch {
      return null;
    }
  }

  /**
   * Extend contract instance TTL and league TTL on-chain.
   * Default threshold: 14 days (241,920 ledgers), extend_to: 30 days (518,400 ledgers).
   */
  public async extendLeagueTtl(
    adminSecret: string,
    leagueId: number | bigint,
    thresholdLedgers: number = 241920,
    extendToLedgers: number = 518400
  ): Promise<InvocationResult> {
    return this.invoke(adminSecret, this.escrowContractId, "extend_league_ttl", [
      SorobanContractClient.u64(leagueId),
      nativeToScVal(thresholdLedgers, { type: "u32" }),
      nativeToScVal(extendToLedgers, { type: "u32" }),
    ]);
  }

  /**
   * Extends the TTL for one or more ledger keys using Operation.extendFootprintTtl (issue #548).
   */
  public async extendFootprintTtl(
    sourceSecret: string,
    keys: xdr.LedgerKey[],
    extendToLedgers: number = 518400
  ): Promise<InvocationResult> {
    return executeWithRetry(
      async () => {
        try {
          const keypair = Keypair.fromSecret(sourceSecret);
          const fee = await this.feeOracle.estimateInclusionFee();
          const account = await this.server.getAccount(keypair.publicKey());

          const builder = new SorobanDataBuilder();
          builder.setReadOnly(keys);

          const tx = new TransactionBuilder(account, {
            fee,
            networkPassphrase: this.networkPassphrase,
          })
            .setSorobanData(builder.build())
            .addOperation(Operation.extendFootprintTtl({ extendTo: extendToLedgers }))
            .setTimeout(30)
            .build();

          const simulation = await this.server.simulateTransaction(tx);
          if (rpc.Api.isSimulationError(simulation)) {
            return this.failure(`Simulation failed: ${simulation.error}`);
          }

          const prepared = rpc.assembleTransaction(tx, simulation).build();
          await this.signer.sign(prepared, sourceSecret);
          const pollRes = await this.sendAndPoll(prepared);
          return {
            ...pollRes,
            gasConsumed: simulation.minResourceFee || "0",
          };
        } catch (error) {
          const errorMsg = (error as Error).message;
          const parsed = parseSorobanError(errorMsg);
          if (parsed.isRetryable) {
            throw error;
          }
          return this.failure(errorMsg);
        }
      },
      { maxRetries: 2, initialDelayMs: 250 }
    );
  }

  /**
   * Extend contract instance TTL on-chain using Operation.extendFootprintTtl (issue #548).
   */
  public async extendContractInstanceTtl(
    adminSecret: string,
    extendToLedgers: number = 518400
  ): Promise<InvocationResult> {
    const contractScAddress = new Address(this.escrowContractId).toScAddress();
    const instanceKey = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: contractScAddress,
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: typeof (xdr.ContractDataDurability as any).persistent === "function"
          ? (xdr.ContractDataDurability as any).persistent()
          : xdr.ContractDataDurability.persistent,
      })
    );
    return this.extendFootprintTtl(adminSecret, [instanceKey], extendToLedgers);
  }

  /**
   * Extend contract persistent data storage TTL on-chain for a league using Operation.extendFootprintTtl (issue #548).
   */
  public async extendContractDataTtl(
    adminSecret: string,
    leagueId: number | bigint,
    extendToLedgers: number = 518400
  ): Promise<InvocationResult> {
    const contractScAddress = new Address(this.escrowContractId).toScAddress();
    const leagueKey = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: contractScAddress,
        key: xdr.ScVal.scvVec([
          xdr.ScVal.scvSymbol("League"),
          SorobanContractClient.u64(leagueId),
        ]),
        durability: typeof (xdr.ContractDataDurability as any).persistent === "function"
          ? (xdr.ContractDataDurability as any).persistent()
          : xdr.ContractDataDurability.persistent,
      })
    );
    return this.extendFootprintTtl(adminSecret, [leagueKey], extendToLedgers);
  }
}
