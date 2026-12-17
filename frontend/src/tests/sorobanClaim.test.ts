import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Account, Keypair, xdr, SorobanDataBuilder } from "@stellar/stellar-sdk";
import {
  claimPrizeFromSorobanEscrow,
  claimPrizesFromSorobanEscrow,
  mapClaimError,
  parseContractLeagueId,
} from "../lib/stellar/sorobanClaim";
import type { SimulationServer } from "../lib/stellar/sorobanDeposit";

const ESCROW = "CB4KIK42P32SZHKG4JBDCJUV4A4KGCDN6RHOOTIFSBGZHS2IF653VOEA";
const WINNER = Keypair.random().publicKey();

function successSim(minResourceFee = "250000") {
  return {
    id: "1",
    latestLedger: 1,
    events: [],
    _parsed: true,
    transactionData: new SorobanDataBuilder(),
    minResourceFee,
    result: { auth: [], retval: xdr.ScVal.scvVoid() },
  };
}

function mockServer(
  simulate: (tx?: unknown) => Promise<unknown>,
  extra: Partial<SimulationServer> = {}
): SimulationServer {
  return {
    getAccount: async () => new Account(WINNER, "1"),
    simulateTransaction: simulate as SimulationServer["simulateTransaction"],
    sendTransaction: async () => ({ status: "PENDING", hash: "test-claim-tx-hash" }),
    getTransaction: async () => ({ status: "SUCCESS", ledger: 12345 }),
    ...extra,
  };
}

describe("parseContractLeagueId", () => {
  it("parses numeric league IDs", () => {
    assert.equal(parseContractLeagueId(42), 42n);
    assert.equal(parseContractLeagueId("100"), 100n);
  });

  it("parses UUID league IDs", () => {
    const uuid = "550e8400-e29b-41d4-a716-446655440000";
    const parsed = parseContractLeagueId(uuid);
    assert.equal(typeof parsed, "bigint");
    assert.ok(parsed > 0n);
  });
});

describe("mapClaimError", () => {
  it("maps contract error codes correctly", () => {
    assert.equal(
      mapClaimError("HostError: Error(Contract, #13)"),
      "No claimable prize found for this address in this competition."
    );
    assert.equal(
      mapClaimError("HostError: Error(Contract, #24)"),
      "Prize has already been claimed for this address."
    );
    assert.equal(
      mapClaimError("HostError: Error(Contract, #14)"),
      "Claim operations are temporarily halted while the escrow contract is paused."
    );
    assert.equal(
      mapClaimError("HostError: Error(Contract, #44)"),
      "The batch claim request is invalid. League IDs must be unique and include at most 50 leagues."
    );
  });
});

describe("claimPrizeFromSorobanEscrow", () => {
  it("executes claim successfully when authorized", async () => {
    let signCalls = 0;
    const server = mockServer(async () => successSim());

    const result = await claimPrizeFromSorobanEscrow({
      escrowContractId: ESCROW,
      leagueId: 99,
      winnerPublicKey: WINNER,
      server,
      signTransaction: async (xdrString) => {
        signCalls++;
        return { signedTxXdr: xdrString };
      },
    });

    assert.equal(result.txHash, "test-claim-tx-hash");
    assert.equal(result.ledger, 12345);
    assert.equal(signCalls, 1);
  });

  it("rejects when simulation errors with NoClaimablePrize", async () => {
    const server = mockServer(async () => ({
      error: "HostError: Error(Contract, #13)",
    }));

    await assert.rejects(
      async () => {
        await claimPrizeFromSorobanEscrow({
          escrowContractId: ESCROW,
          leagueId: 99,
          winnerPublicKey: WINNER,
          server,
          signTransaction: async (xdrString) => ({ signedTxXdr: xdrString }),
        });
      },
      {
        message: "No claimable prize found for this address in this competition.",
      }
    );
  });
});

describe("claimPrizesFromSorobanEscrow", () => {
  it("claims multiple leagues in a single transaction", async () => {
    let capturedTx: any;
    let signCalls = 0;
    const server = mockServer(
      async (tx: any) => {
        capturedTx = tx;
        return successSim();
      }
    );

    const result = await claimPrizesFromSorobanEscrow({
      escrowContractId: ESCROW,
      leagueIds: [99, 100],
      winnerPublicKey: WINNER,
      server,
      signTransaction: async (xdrString) => {
        signCalls++;
        return { signedTxXdr: xdrString };
      },
    });

    assert.equal(result.txHash, "test-claim-tx-hash");
    assert.equal(result.ledger, 12345);
    assert.equal(result.claimedCount, 2);
    assert.equal(signCalls, 1);

    const invocation = capturedTx.operations[0].func.invokeContract();
    assert.equal(invocation.functionName().toString(), "claim_prizes");
    assert.equal(invocation.args().length, 2);
  });

  it("rejects empty, duplicate, and oversized league lists before signing", async () => {
    let simulateCalls = 0;
    const server = mockServer(async () => {
      simulateCalls++;
      return successSim();
    });
    const tooMany = Array.from({ length: 51 }, (_, index) => index + 1);

    for (const leagueIds of [[], [99, 99], tooMany]) {
      await assert.rejects(
        () =>
          claimPrizesFromSorobanEscrow({
            escrowContractId: ESCROW,
            leagueIds,
            winnerPublicKey: WINNER,
            server,
            signTransaction: async (xdrString) => ({ signedTxXdr: xdrString }),
          })
      );
    }
    assert.equal(simulateCalls, 0);
  });
});
