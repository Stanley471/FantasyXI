import { NodeSDK } from "@opentelemetry/sdk-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { ExpressInstrumentation } from "@opentelemetry/instrumentation-express";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import type { Instrumentation } from "@opentelemetry/instrumentation";

/**
 * Distributed OpenTelemetry tracing for FantasyXI (Issue #642).
 *
 * Covers the three hot paths named in the issue:
 *  - Express: inbound HTTP/request spans and server spans.
 *  - Prisma: query spans through the `pg` driver Prisma uses.
 *  - pg-boss: job/queue work spans through the same `pg` driver.
 *
 * Initialization is opt-in (`OTEL_ENABLED=true`) so it is inert in unit tests
 * and local development unless explicitly configured. Export spans to an OTLP
 * endpoint (`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` or
 * `OTEL_EXPORTER_OTLP_ENDPOINT` + `/v1/traces`).
 */

let sdk: NodeSDK | undefined;
let started = false;

export function isTelemetryEnabled(): boolean {
  if (process.env.OTEL_SDK_DISABLED === "true") return false;
  return process.env.OTEL_ENABLED === "true";
}

export function isTelemetryStarted(): boolean {
  return started;
}

export function buildInstrumentations(): Instrumentation[] {
  return [
    // Outbound/incoming HTTP (including fetch/undici used by Stellar RPC).
    new HttpInstrumentation(),
    new UndiciInstrumentation(),
    // Express inbound server spans.
    new ExpressInstrumentation(),
    // Prisma and pg-boss both run on `pg`; this instruments both.
    new PgInstrumentation(),
  ];
}

export function initializeOpenTelemetry(): void {
  if (!isTelemetryEnabled() || started) return;

  const endpoint =
    process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ??
    `${process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "http://localhost:4318"}/v1/traces`;

  sdk = new NodeSDK({
    serviceName: process.env.OTEL_SERVICE_NAME ?? "fantasyxi-backend",
    traceExporter: new OTLPTraceExporter({ url: endpoint }),
    instrumentations: buildInstrumentations(),
  });

  sdk.start();
  started = true;

  const shutdown = (): void => {
    void sdk?.shutdown().catch(() => {
      // Shutdown failures must not mask the original signal handling.
    });
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

export async function shutdownOpenTelemetry(): Promise<void> {
  if (!sdk) return;
  await sdk.shutdown();
  sdk = undefined;
  started = false;
}