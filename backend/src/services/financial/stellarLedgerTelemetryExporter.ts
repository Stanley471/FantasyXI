/**
 * Real-time Stellar ledger close time and base fee telemetry exporter.
 *
 * Continuously samples Horizon's newest ledgers and fee statistics, converts
 * them into a stable snapshot for health endpoints, and records Prometheus
 * metrics for alerting and capacity dashboards.
 */

import { logger } from "../../config/logger.js";
import {
  stellarLedgerBaseFeeStroops,
  stellarLedgerCapacityUsage,
  stellarLedgerCloseTimeSeconds,
  stellarLedgerFeeP50Stroops,
  stellarLedgerFeeP90Stroops,
  stellarLedgerSequence,
  stellarLedgerTelemetryErrorsTotal,
  stellarLedgerTelemetryLastSuccess,
} from "../../config/metrics.js";
import { stellarConfig } from "../../config/stellar.js";

const DEFAULT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 8_000;
const DEFAULT_STELLAR_BASE_FEE_STROOPS = 100;

export interface StellarLedgerTelemetrySnapshot {
  network: string;
  horizonUrl: string | null;
  healthy: boolean;
  ledgerSequence: number | null;
  ledgerClosedAt: string | null;
  closeTimeSeconds: number | null;
  baseFeeStroops: number | null;
  baseReserveStroops: number | null;
  feeP50Stroops: number | null;
  feeP90Stroops: number | null;
  ledgerCapacityUsage: number | null;
  sampledAt: string;
  lastSuccessAt: string | null;
  consecutiveFailures: number;
  error: string | null;
}

export interface StellarLedgerTelemetryLogger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
}

export interface StellarLedgerTelemetryExporterOptions {
  horizonUrls?: string[];
  network?: string;
  pollIntervalMs?: number;
  requestTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  logger?: StellarLedgerTelemetryLogger;
}

interface HorizonLedgerRecord {
  sequence: number;
  closedAt: string;
  baseFeeStroops: number | null;
  baseReserveStroops: number | null;
}

interface HorizonFeeStatsResponse {
  last_ledger?: string;
  last_ledger_base_fee?: string;
  ledger_capacity_usage?: string;
  fee_charged?: Record<string, string>;
  max_fee?: Record<string, string>;
}

class InvalidTelemetryPayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidTelemetryPayloadError";
  }
}

function positiveIntegerFromEnv(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function uniqueUrls(urls: Array<string | undefined>): string[] {
  return [...new Set(urls.map((url) => (url ? normalizeUrl(url) : "")).filter(Boolean))];
}

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseLedgerRecord(record: unknown): HorizonLedgerRecord {
  if (!record || typeof record !== "object") {
    throw new InvalidTelemetryPayloadError("Horizon returned an invalid ledger record");
  }
  const candidate = record as Record<string, unknown>;
  const sequence = toFiniteNumber(candidate.sequence);
  const closedAt = typeof candidate.closed_at === "string" ? candidate.closed_at : "";
  if (
    sequence === null ||
    !Number.isInteger(sequence) ||
    sequence < 0 ||
    !Number.isFinite(Date.parse(closedAt))
  ) {
    throw new InvalidTelemetryPayloadError("Horizon ledger record is missing sequence or closed_at");
  }
  return {
    sequence,
    closedAt,
    baseFeeStroops: toFiniteNumber(candidate.base_fee_in_stroops),
    baseReserveStroops: toFiniteNumber(candidate.base_reserve_in_stroops),
  };
}

function extractLedgerRecords(payload: unknown): unknown[] {
  if (!payload || typeof payload !== "object") return [];
  const candidate = payload as {
    _embedded?: { records?: unknown };
    records?: unknown;
  };
  const records = candidate._embedded?.records ?? candidate.records;
  return Array.isArray(records) ? records : [];
}

function feePercentile(
  feeStats: HorizonFeeStatsResponse,
  percentile: "p50" | "p90"
): number | null {
  return (
    toFiniteNumber(feeStats.fee_charged?.[percentile]) ??
    toFiniteNumber(feeStats.max_fee?.[percentile])
  );
}

function failureReason(error: unknown): "http" | "invalid_payload" | "network" {
  if (error instanceof InvalidTelemetryPayloadError) return "invalid_payload";
  const status = (error as { status?: unknown })?.status;
  return typeof status === "number" ? "http" : "network";
}

export class StellarLedgerTelemetryExporter {
  private readonly configuredHorizonUrls?: string[];
  private readonly network: string;
  private readonly pollIntervalMs: number;
  private readonly requestTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly log: StellarLedgerTelemetryLogger;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<StellarLedgerTelemetrySnapshot> | null = null;
  private consecutiveFailures = 0;
  private lastSuccessAtMs: number | null = null;
  private lastSuccessfulLedger: HorizonLedgerRecord | null = null;
  private lastSnapshot: StellarLedgerTelemetrySnapshot | null = null;

  constructor(options: StellarLedgerTelemetryExporterOptions = {}) {
    this.configuredHorizonUrls = options.horizonUrls;
    this.network = options.network ?? process.env.STELLAR_NETWORK ?? stellarConfig.network;
    this.pollIntervalMs =
      options.pollIntervalMs ??
      positiveIntegerFromEnv("STELLAR_LEDGER_TELEMETRY_POLL_MS", DEFAULT_POLL_INTERVAL_MS);
    this.requestTimeoutMs =
      options.requestTimeoutMs ??
      positiveIntegerFromEnv("STELLAR_LEDGER_TELEMETRY_TIMEOUT_MS", DEFAULT_REQUEST_TIMEOUT_MS);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.log = options.logger ?? logger;
  }

  public start(): void {
    if (this.timer) return;
    void this.sampleOnce();
    this.timer = setInterval(() => {
      void this.sampleOnce();
    }, this.pollIntervalMs);
    this.timer.unref?.();
    this.log.info(
      `[stellar-telemetry] Exporting ledger close time and base fee every ${this.pollIntervalMs}ms`
    );
  }

  public stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  public isRunning(): boolean {
    return this.timer !== null;
  }

  public getSnapshot(): StellarLedgerTelemetrySnapshot | null {
    return this.lastSnapshot ? { ...this.lastSnapshot } : null;
  }

  public sampleOnce(): Promise<StellarLedgerTelemetrySnapshot> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.performSample().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private resolveHorizonUrls(): string[] {
    if (this.configuredHorizonUrls) return uniqueUrls(this.configuredHorizonUrls);
    const fallbacks = (process.env.STELLAR_HORIZON_FALLBACK_URLS ?? "").split(",");
    return uniqueUrls([
      process.env.STELLAR_HORIZON_URL,
      stellarConfig.horizonUrl,
      ...fallbacks,
      ...stellarConfig.horizonUrls,
    ]);
  }

  private async fetchJson<T>(url: string): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    try {
      const response = await this.fetchImpl(url, {
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw Object.assign(new Error(`Horizon returned HTTP ${response.status}`), {
          status: response.status,
        });
      }
      return (await response.json()) as T;
    } finally {
      clearTimeout(timeout);
    }
  }

  private computeCloseTime(
    current: HorizonLedgerRecord,
    previousFromHorizon: HorizonLedgerRecord | null
  ): number | null {
    const reference =
      previousFromHorizon && previousFromHorizon.sequence < current.sequence
        ? previousFromHorizon
        : this.lastSuccessfulLedger && this.lastSuccessfulLedger.sequence < current.sequence
          ? this.lastSuccessfulLedger
          : null;
    if (!reference) return null;

    const deltaMs = Date.parse(current.closedAt) - Date.parse(reference.closedAt);
    if (!Number.isFinite(deltaMs) || deltaMs < 0) return null;
    return Math.round(deltaMs) / 1000;
  }

  private async performSample(): Promise<StellarLedgerTelemetrySnapshot> {
    const urls = this.resolveHorizonUrls();
    let lastError: unknown;

    for (const baseUrl of urls) {
      try {
        const [ledgerPayload, feeStats] = await Promise.all([
          this.fetchJson<unknown>(`${baseUrl}/ledgers?order=desc&limit=2`),
          this.fetchJson<HorizonFeeStatsResponse>(`${baseUrl}/fee_stats`),
        ]);
        const records = extractLedgerRecords(ledgerPayload);
        if (records.length === 0) {
          throw new InvalidTelemetryPayloadError("Horizon returned no ledgers");
        }

        const current = parseLedgerRecord(records[0]);
        const previous = records[1] ? parseLedgerRecord(records[1]) : null;
        const sampledAtMs = this.now();
        const baseFeeStroops =
          current.baseFeeStroops ??
          toFiniteNumber(feeStats.last_ledger_base_fee) ??
          DEFAULT_STELLAR_BASE_FEE_STROOPS;
        const closeTimeSeconds = this.computeCloseTime(current, previous);
        const feeP50Stroops = feePercentile(feeStats, "p50");
        const feeP90Stroops = feePercentile(feeStats, "p90");
        const capacityUsage = toFiniteNumber(feeStats.ledger_capacity_usage);

        const snapshot: StellarLedgerTelemetrySnapshot = {
          network: this.network,
          horizonUrl: baseUrl,
          healthy: true,
          ledgerSequence: current.sequence,
          ledgerClosedAt: current.closedAt,
          closeTimeSeconds,
          baseFeeStroops,
          baseReserveStroops: current.baseReserveStroops,
          feeP50Stroops,
          feeP90Stroops,
          ledgerCapacityUsage: capacityUsage,
          sampledAt: new Date(sampledAtMs).toISOString(),
          lastSuccessAt: new Date(sampledAtMs).toISOString(),
          consecutiveFailures: 0,
          error: null,
        };

        this.lastSuccessfulLedger = current;
        this.lastSuccessAtMs = sampledAtMs;
        this.consecutiveFailures = 0;
        this.lastSnapshot = snapshot;
        this.recordSuccessMetrics(snapshot, sampledAtMs);
        this.log.debug(
          `[stellar-telemetry] ledger=${current.sequence} close=${closeTimeSeconds ?? "unknown"}s baseFee=${baseFeeStroops}stroops`
        );
        return snapshot;
      } catch (error) {
        lastError = error;
      }
    }

    const sampledAtMs = this.now();
    this.consecutiveFailures += 1;
    const reason = failureReason(lastError);
    stellarLedgerTelemetryErrorsTotal.inc({ network: this.network, reason });
    const errorMessage = lastError instanceof Error ? lastError.message : "Unknown Horizon telemetry error";
    const previous = this.lastSnapshot;
    const snapshot: StellarLedgerTelemetrySnapshot = {
      network: this.network,
      horizonUrl: null,
      healthy: false,
      ledgerSequence: previous?.ledgerSequence ?? null,
      ledgerClosedAt: previous?.ledgerClosedAt ?? null,
      closeTimeSeconds: previous?.closeTimeSeconds ?? null,
      baseFeeStroops: previous?.baseFeeStroops ?? null,
      baseReserveStroops: previous?.baseReserveStroops ?? null,
      feeP50Stroops: previous?.feeP50Stroops ?? null,
      feeP90Stroops: previous?.feeP90Stroops ?? null,
      ledgerCapacityUsage: previous?.ledgerCapacityUsage ?? null,
      sampledAt: new Date(sampledAtMs).toISOString(),
      lastSuccessAt: this.lastSuccessAtMs !== null
        ? new Date(this.lastSuccessAtMs).toISOString()
        : null,
      consecutiveFailures: this.consecutiveFailures,
      error: errorMessage,
    };
    this.lastSnapshot = snapshot;
    this.log.warn(
      `[stellar-telemetry] sample failed (${reason}): ${errorMessage}`
    );
    return snapshot;
  }

  private recordSuccessMetrics(
    snapshot: StellarLedgerTelemetrySnapshot,
    sampledAtMs: number
  ): void {
    const labels = { network: this.network };
    stellarLedgerBaseFeeStroops.set(labels, snapshot.baseFeeStroops ?? 0);
    stellarLedgerSequence.set(labels, snapshot.ledgerSequence ?? 0);
    stellarLedgerTelemetryLastSuccess.set(labels, Math.floor(sampledAtMs / 1000));
    if (snapshot.closeTimeSeconds !== null) {
      stellarLedgerCloseTimeSeconds.observe(labels, snapshot.closeTimeSeconds);
    }
    if (snapshot.feeP50Stroops !== null) stellarLedgerFeeP50Stroops.set(labels, snapshot.feeP50Stroops);
    if (snapshot.feeP90Stroops !== null) stellarLedgerFeeP90Stroops.set(labels, snapshot.feeP90Stroops);
    if (snapshot.ledgerCapacityUsage !== null) {
      stellarLedgerCapacityUsage.set(labels, snapshot.ledgerCapacityUsage);
    }
  }
}

export function createStellarLedgerTelemetryExporter(): StellarLedgerTelemetryExporter {
  return new StellarLedgerTelemetryExporter();
}
