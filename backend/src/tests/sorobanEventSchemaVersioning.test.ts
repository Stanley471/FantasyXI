import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Contract, Keypair, StrKey, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import {
  decodeSorobanContractEvent,
  SOROBAN_EVENT_SCHEMA_VERSION_CURRENT,
  SOROBAN_EVENT_SCHEMA_VERSION_LEGACY,
  SOROBAN_EVENT_SCHEMA_VERSION_TOPIC,
} from "../services/financial/sorobanEventIngestionService.js";

const CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 9));
const PLAYER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 3)).publicKey();

const sym = (name: string) => xdr.ScVal.scvSymbol(name);
const u64 = (n: bigint | number) => nativeToScVal(BigInt(n), { type: "u64" });
const u32 = (n: number) => nativeToScVal(n, { type: "u32" });
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const addr = (value: string) => nativeToScVal(value, { type: "address" });
const tuple = (...vals: xdr.ScVal[]) => xdr.ScVal.scvVec(vals);

let sequence = 0;
function rpcEvent(topic: xdr.ScVal[], value: xdr.ScVal): rpc.Api.EventResponse {
  sequence += 1;
  return {
    id: `event-${sequence}`,
    type: "contract",
    ledger: 1000 + sequence,
    ledgerClosedAt: "2026-12-17T12:00:00Z",
    transactionIndex: 1,
    operationIndex: 0,
    inSuccessfulContractCall: true,
    txHash: "cd".repeat(32),
    contractId: new Contract(CONTRACT_ID),
    topic,
    value,
  } as rpc.Api.EventResponse;
}

describe("Soroban event schema versioning (#630)", () => {
  it("decodes legacy unversioned events as schema version 1", () => {
    const decoded = decodeSorobanContractEvent(
      rpcEvent(
        [sym("deposit"), u64(42)],
        tuple(addr(PLAYER), i128(100_000_000n))
      )
    );

    assert.equal(decoded.schemaVersion, SOROBAN_EVENT_SCHEMA_VERSION_LEGACY);
    assert.equal(decoded.category, "LeagueDeposit");
    assert.equal(decoded.leagueId, "42");
    assert.deepEqual(decoded.payload, {
      leagueId: "42",
      participant: PLAYER,
      amount: "100000000",
    });
  });

  it("decodes explicit v1 and v2 envelopes without leaking the version topics into payloads", () => {
    for (const version of [
      SOROBAN_EVENT_SCHEMA_VERSION_LEGACY,
      SOROBAN_EVENT_SCHEMA_VERSION_CURRENT,
    ]) {
      const decoded = decodeSorobanContractEvent(
        rpcEvent(
          [sym("deposit"), u64(7), sym(SOROBAN_EVENT_SCHEMA_VERSION_TOPIC), u32(version)],
          tuple(addr(PLAYER), i128(5_000_000n))
        )
      );

      assert.equal(decoded.schemaVersion, version);
      assert.equal(decoded.category, "LeagueDeposit");
      assert.deepEqual(decoded.payload, {
        leagueId: "7",
        participant: PLAYER,
        amount: "5000000",
      });
      assert.deepEqual(decoded.topics.slice(-2), [
        SOROBAN_EVENT_SCHEMA_VERSION_TOPIC,
        version,
      ]);
    }
  });

  it("preserves extra topics when a versioned envelope is present", () => {
    const decoded = decodeSorobanContractEvent(
      rpcEvent(
        [
          sym("PauseActionProposed"),
          u64(11),
          u32(2),
          sym(SOROBAN_EVENT_SCHEMA_VERSION_TOPIC),
          u32(SOROBAN_EVENT_SCHEMA_VERSION_CURRENT),
        ],
        tuple(addr(PLAYER), xdr.ScVal.scvBytes(Buffer.from("01", "hex")))
      )
    );

    assert.equal(decoded.schemaVersion, SOROBAN_EVENT_SCHEMA_VERSION_CURRENT);
    assert.equal(decoded.category, "Governance");
    assert.deepEqual(decoded.payload, {
      proposalId: "11",
      action: 2,
      caller: PLAYER,
      reasonHash: "01",
    });
  });

  it("flags unsupported future versions while retaining raw topics and data", () => {
    const decoded = decodeSorobanContractEvent(
      rpcEvent(
        [sym("deposit"), u64(9), sym(SOROBAN_EVENT_SCHEMA_VERSION_TOPIC), u32(99)],
        tuple(addr(PLAYER), i128(1_000n))
      )
    );

    assert.equal(decoded.schemaVersion, 99);
    assert.equal(decoded.category, "Other");
    assert.deepEqual(decoded.payload, {
      topics: ["9"],
      data: [PLAYER, "1000"],
      schemaVersion: 99,
      schemaStatus: "unsupported_version",
    });
  });

  it("flags malformed version markers instead of throwing", () => {
    const decoded = decodeSorobanContractEvent(
      rpcEvent(
        [sym("deposit"), u64(9), sym(SOROBAN_EVENT_SCHEMA_VERSION_TOPIC), sym("v2")],
        tuple(addr(PLAYER), i128(1_000n))
      )
    );

    assert.equal(decoded.schemaVersion, 0);
    assert.equal(decoded.category, "Other");
    assert.deepEqual(decoded.payload, {
      topics: ["9"],
      data: [PLAYER, "1000"],
      schemaVersion: 0,
      schemaStatus: "invalid_version",
    });
  });
});
