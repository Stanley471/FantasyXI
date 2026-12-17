/**
 * Soroban client for the Champion Trophy soulbound token contract (issue #618).
 *
 * The settlement worker signs `mint(minter, recipient, token_id, league_id,
 * season, metadata_hash)` with a dedicated minter key configured via
 * STELLAR_TROPHY_CONTRACT_ID and STELLAR_TROPHY_MINTER_SECRET. The existing
 * SorobanContractClient owns the simulate/assemble/sign/submit/poll pipeline,
 * so this adapter only encodes trophy-specific arguments and read calls.
 */

import {
  Address,
  Keypair,
  nativeToScVal,
  rpc,
  StrKey,
} from "@stellar/stellar-sdk";
import {
  SorobanContractClient,
  type InvocationResult,
} from "./sorobanContractClient.js";

export interface TrophyMintRequest {
  recipient: string;
  tokenId: bigint;
  leagueId: bigint;
  season: string;
  metadataHash: string;
}

export interface TrophyMintResult {
  success: boolean;
  txHash?: string;
  ledgerSeq?: number;
  error?: string;
  humanError?: string;
  contractErrorCode?: number;
  uncertain?: boolean;
  isRetryable?: boolean;
}

export interface ChampionTrophyClientLike {
  isConfigured(): boolean;
  hasTrophy(leagueId: bigint, season: string): Promise<boolean>;
  mint(request: TrophyMintRequest): Promise<TrophyMintResult>;
}

export interface ChampionTrophyClientOptions {
  contractId?: string;
  minterSecret?: string;
  rpcUrl?: string;
  networkPassphrase?: string;
  server?: rpc.Server;
  contractClient?: SorobanContractClient;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
}

function derivePublicKey(secret: string | undefined): string | null {
  if (!secret) return null;
  try {
    return Keypair.fromSecret(secret).publicKey();
  } catch {
    return null;
  }
}

export class ChampionTrophyOnChainClient implements ChampionTrophyClientLike {
  private readonly contractId: string;
  private readonly minterSecret: string;
  private readonly minterPublicKey: string | null;
  private readonly options: ChampionTrophyClientOptions;
  private contractClient?: SorobanContractClient;

  constructor(options: ChampionTrophyClientOptions = {}) {
    this.options = options;
    this.contractId =
      options.contractId ?? process.env.STELLAR_TROPHY_CONTRACT_ID ?? "";
    this.minterSecret =
      options.minterSecret ?? process.env.STELLAR_TROPHY_MINTER_SECRET ?? "";
    this.minterPublicKey = derivePublicKey(this.minterSecret);
    this.contractClient = options.contractClient;
  }

  public isConfigured(): boolean {
    return Boolean(
      StrKey.isValidContract(this.contractId) &&
        this.minterSecret &&
        this.minterPublicKey &&
        this.resolveContractClient()
    );
  }

  private resolveContractClient(): SorobanContractClient | null {
    if (this.contractClient) return this.contractClient;
    if (!this.contractId || !this.minterSecret) return null;
    try {
      this.contractClient = new SorobanContractClient({
        escrowContractId: this.contractId,
        rpcUrl: this.options.rpcUrl,
        networkPassphrase: this.options.networkPassphrase,
        server: this.options.server,
        pollIntervalMs: this.options.pollIntervalMs,
        maxPollAttempts: this.options.maxPollAttempts,
      });
      return this.contractClient;
    } catch {
      return null;
    }
  }

  public async hasTrophy(leagueId: bigint, season: string): Promise<boolean> {
    const client = this.resolveContractClient();
    if (!client || !this.contractId) {
      throw new Error("Champion trophy contract is not configured");
    }
    const result = await client.simulateView(this.contractId, "has_trophy", [
      nativeToScVal(leagueId, { type: "u64" }),
      nativeToScVal(season, { type: "string" }),
    ]);
    if (!result.success) {
      throw new Error(`Trophy lookup failed: ${result.error ?? "unknown RPC error"}`);
    }
    return result.returnValue === true;
  }

  public async mint(request: TrophyMintRequest): Promise<TrophyMintResult> {
    const client = this.resolveContractClient();
    if (!client || !this.contractId || !this.minterSecret || !this.minterPublicKey) {
      return {
        success: false,
        error: "Champion trophy contract or minter secret is not configured",
        isRetryable: false,
      };
    }
    if (!StrKey.isValidEd25519PublicKey(request.recipient)) {
      return {
        success: false,
        error: `Invalid champion Stellar address: ${request.recipient}`,
        isRetryable: false,
      };
    }
    if (request.season.length === 0 || request.season.length > 64) {
      return {
        success: false,
        error: "Trophy season label must be between 1 and 64 characters",
        isRetryable: false,
      };
    }
    if (!/^[0-9a-f]{64}$/i.test(request.metadataHash)) {
      return {
        success: false,
        error: "Trophy metadata hash must be a 32-byte hexadecimal digest",
        isRetryable: false,
      };
    }

    const args = [
      new Address(this.minterPublicKey).toScVal(),
      new Address(request.recipient).toScVal(),
      nativeToScVal(request.tokenId, { type: "u64" }),
      nativeToScVal(request.leagueId, { type: "u64" }),
      nativeToScVal(request.season, { type: "string" }),
      nativeToScVal(Buffer.from(request.metadataHash, "hex"), { type: "bytes" }),
    ];
    const result: InvocationResult = await client.invoke(
      this.minterSecret,
      this.contractId,
      "mint",
      args
    );
    return {
      success: result.success,
      txHash: result.txHash,
      ledgerSeq: result.ledgerSeq,
      error: result.error,
      humanError: result.humanError,
      contractErrorCode: result.contractErrorCode,
      uncertain: result.uncertain,
      isRetryable: result.isRetryable,
    };
  }
}
