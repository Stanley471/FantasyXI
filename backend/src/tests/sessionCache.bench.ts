/**
 * Issue #439 — benchmark for the L1 session cache.
 *
 * Run with: npm run bench:session
 * Measures hit throughput, mixed hit/miss/set throughput, tombstone writes and
 * verifies the cache stays within its configured memory bound.
 */
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import {
  l1Clear,
  l1Get,
  l1MaxSize,
  l1Revoke,
  l1Set,
  l1Size,
} from "../services/auth/sessionL1Cache.js";
import { applySessionEvent } from "../services/auth/sessionStreamSync.js";

function bench(name: string, iterations: number, fn: (i: number) => void): number {
  const start = performance.now();
  for (let i = 0; i < iterations; i++) fn(i);
  const ms = performance.now() - start;
  const opsPerSec = Math.round((iterations / ms) * 1000);
  console.log(`${name.padEnd(34)} ${iterations.toLocaleString()} ops  ${ms.toFixed(1)} ms  ${opsPerSec.toLocaleString()} ops/s`);
  return opsPerSec;
}

const expiresAt = new Date(Date.now() + 30 * 60_000);
const hotSet = 1_000;
l1Clear();
for (let i = 0; i < hotSet; i++) l1Set(`hot-${i}`, `user-${i}`, expiresAt);

const hitRate = bench("L1 hit (hot working set)", 1_000_000, (i) => {
  l1Get(`hot-${i % hotSet}`);
});

bench("L1 mixed 90% hit / 10% miss", 1_000_000, (i) => {
  l1Get(i % 10 === 0 ? `cold-${i}` : `hot-${i % hotSet}`);
});

bench("L1 set (churn beyond max size)", 200_000, (i) => {
  l1Set(`churn-${i}`, "user", expiresAt);
});

bench("Stream REVOKED -> tombstone", 100_000, (i) => {
  applySessionEvent({
    type: "SESSION_REVOKED",
    sessionId: `rev-${i}`,
    userId: "user",
    expiresAt: Date.now(),
    publishedAt: Date.now(),
  });
});

bench("Direct tombstone write", 100_000, (i) => l1Revoke(`tomb-${i}`));

// Revocation propagation latency (in-process apply path)
const t0 = performance.now();
l1Set("latency-sid", "user", expiresAt);
applySessionEvent({
  type: "SESSION_REVOKED",
  sessionId: "latency-sid",
  userId: "user",
  expiresAt: Date.now(),
  publishedAt: Date.now(),
});
const latencyMs = performance.now() - t0;
console.log(`Revocation apply latency: ${latencyMs.toFixed(3)} ms`);

assert.ok(l1Size() <= l1MaxSize(), "cache must respect its memory bound");
assert.equal(l1Get("latency-sid")?.valid, false, "revoked session must read invalid");
assert.ok(latencyMs < 50, "revocation must apply within the 50 ms target");
assert.ok(hitRate > 100_000, "L1 hits must exceed 100k ops/s");
console.log(`Cache size ${l1Size()} / ${l1MaxSize()} (bounded)`);
