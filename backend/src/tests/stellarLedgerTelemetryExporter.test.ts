import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { StellarLedgerTelemetryExporter } from "../services/financial/stellarLedgerTelemetryExporter.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("StellarLedgerTelemetryExporter (#631)", () => {
  it("exports ledger close time, base fee, and fee percentiles", async () => {
    const requests: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      requests.push(url);
      if (url.endsWith("/ledgers?order=desc&limit=2")) {
        return jsonResponse({
          _embedded: {
            records: [
              { sequence: 2002, closed_at: "2026-12-17T12:00:05Z", base_fee_in_stroops: 150 },
              { sequence: 2001, closed_at: "2026-12-17T12:00:00Z", base_fee_in_stroops: 100 },
            ],
          },
        });
      }
      if (url.endsWith("/fee_stats")) {
        return jsonResponse({
          last_ledger: "2002",
          last_ledger_base_fee: "100",
          ledger_capacity_usage: "0.42",
          fee_charged: { p50: "120", p90: "450" },
        });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    const exporter = new StellarLedgerTelemetryExporter({
      horizonUrls: ["https://horizon.example"],
      network: "TESTNET",
      fetchImpl,
      now: () => Date.parse("2026-12-17T12:00:06Z"),
      logger: { debug: () => {}, info: () => {}, warn: () => {} },
    });

    const snapshot = await exporter.sampleOnce();
    assert.equal(snapshot.healthy, true);
    assert.equal(snapshot.ledgerSequence, 2002);
    assert.equal(snapshot.closeTimeSeconds, 5);
    assert.equal(snapshot.baseFeeStroops, 150);
    assert.equal(snapshot.baseReserveStroops, null);
    assert.equal(snapshot.feeP50Stroops, 120);
    assert.equal(snapshot.feeP90Stroops, 450);
    assert.equal(snapshot.ledgerCapacityUsage, 0.42);
    assert.equal(snapshot.consecutiveFailures, 0);
    assert.equal(requests.length, 2);
  });

  it("fails over to the next Horizon URL and preserves the last good values on total failure", async () => {
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("https://primary.example")) {
        return jsonResponse({ message: "unavailable" }, 503);
      }
      if (url.endsWith("/ledgers?order=desc&limit=2")) {
        return jsonResponse({
          _embedded: {
            records: [
              { sequence: 11, closed_at: "2026-12-17T12:00:05Z" },
              { sequence: 10, closed_at: "2026-12-17T12:00:00Z" },
            ],
          },
        });
      }
      return jsonResponse({
        last_ledger_base_fee: "100",
        ledger_capacity_usage: "0.1",
        fee_charged: { p50: "100", p90: "200" },
      });
    }) as typeof fetch;

    const exporter = new StellarLedgerTelemetryExporter({
      horizonUrls: ["https://primary.example", "https://backup.example/"],
      network: "TESTNET",
      fetchImpl,
      logger: { debug: () => {}, info: () => {}, warn: () => {} },
    });

    const good = await exporter.sampleOnce();
    assert.equal(good.healthy, true);
    assert.equal(good.horizonUrl, "https://backup.example");
    assert.equal(good.baseFeeStroops, 100);

    const failingExporter = new StellarLedgerTelemetryExporter({
      horizonUrls: ["https://down.example"],
      network: "TESTNET",
      fetchImpl: (async () => jsonResponse({ message: "down" }, 502)) as typeof fetch,
      logger: { debug: () => {}, info: () => {}, warn: () => {} },
    });
    const failed = await failingExporter.sampleOnce();
    assert.equal(failed.healthy, false);
    assert.equal(failed.consecutiveFailures, 1);
    assert.match(failed.error ?? "", /HTTP 502/);
    assert.equal(failed.ledgerSequence, null);

    const backupExporter = new StellarLedgerTelemetryExporter({
      horizonUrls: ["https://primary.example", "https://backup.example"],
      network: "TESTNET",
      fetchImpl: (async (input: RequestInfo | URL) =>
        String(input).includes("primary")
          ? jsonResponse({}, 503)
          : jsonResponse({}, 404)) as typeof fetch,
      logger: { debug: () => {}, info: () => {}, warn: () => {} },
    });
    const noData = await backupExporter.sampleOnce();
    assert.equal(noData.healthy, false);
    assert.equal(noData.consecutiveFailures, 1);
  });
});
