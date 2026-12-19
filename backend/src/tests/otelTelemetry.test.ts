import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildInstrumentations,
  initializeOpenTelemetry,
  isTelemetryEnabled,
  isTelemetryStarted,
} from "../telemetry/otel.js";

const originalEnabled = process.env.OTEL_ENABLED;
const originalDisabled = process.env.OTEL_SDK_DISABLED;

afterEach(() => {
  if (originalEnabled === undefined) delete process.env.OTEL_ENABLED;
  else process.env.OTEL_ENABLED = originalEnabled;
  if (originalDisabled === undefined) delete process.env.OTEL_SDK_DISABLED;
  else process.env.OTEL_SDK_DISABLED = originalDisabled;
});

describe("OpenTelemetry bootstrap (Issue #642)", () => {
  it("is disabled unless OTEL_ENABLED=true", () => {
    delete process.env.OTEL_ENABLED;
    delete process.env.OTEL_SDK_DISABLED;
    assert.equal(isTelemetryEnabled(), false);
  });

  it("respects OTEL_SDK_DISABLED even when enabled", () => {
    process.env.OTEL_ENABLED = "true";
    process.env.OTEL_SDK_DISABLED = "true";
    assert.equal(isTelemetryEnabled(), false);
  });

  it("is a no-op when disabled and idempotent when started once", () => {
    delete process.env.OTEL_ENABLED;
    delete process.env.OTEL_SDK_DISABLED;
    initializeOpenTelemetry();
    initializeOpenTelemetry();
    assert.equal(isTelemetryStarted(), false);
  });

  it("builds instrumentations for Express, pg (Prisma/pg-boss), HTTP and undici", () => {
    const instrumentations = buildInstrumentations();
    assert.ok(instrumentations.length >= 4);
    for (const instrumentation of instrumentations) {
      assert.ok(instrumentation);
    }
  });
});