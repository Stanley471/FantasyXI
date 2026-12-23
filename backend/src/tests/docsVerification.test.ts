import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

describe("CONTRIBUTING.md local setup documentation (#693)", () => {
  const contributingPath = path.join(repoRoot, "CONTRIBUTING.md");
  const backendEnvExamplePath = path.join(repoRoot, "backend/.env.example");

  it("exists and documents PostgreSQL, Redis, and Stellar Testnet setup", () => {
    assert.ok(fs.existsSync(contributingPath), "CONTRIBUTING.md must exist at repo root");
    const content = fs.readFileSync(contributingPath, "utf8");

    // PostgreSQL setup
    assert.match(content, /PostgreSQL/i);
    assert.match(content, /DATABASE_URL/);
    assert.match(content, /npm run db:generate/);
    assert.match(content, /npm run db:migrate/);
    assert.match(content, /npm run db:format:check/);

    // Redis setup (including optional fallback)
    assert.match(content, /Redis/i);
    assert.match(content, /REDIS_URL/);
    assert.match(content, /REDIS_ENABLED/);
    assert.match(content, /redis-cli ping/);
    assert.match(content, /in-memory/i);

    // Stellar Testnet setup
    assert.match(content, /Stellar Testnet/i);
    assert.match(content, /https:\/\/horizon-testnet\.stellar\.org/);
    assert.match(content, /https:\/\/soroban-testnet\.stellar\.org/);
    assert.match(content, /Test SDF Network ; September 2015/);
    assert.match(content, /friendbot\.stellar\.org/);
    assert.match(content, /\/api\/dev\/fund-stellar-account/);
  });

  it("references environment variables that match backend/.env.example", () => {
    const contributing = fs.readFileSync(contributingPath, "utf8");
    const envExample = fs.readFileSync(backendEnvExamplePath, "utf8");

    const requiredVars = [
      "DATABASE_URL",
      "JWT_SECRET",
      "REDIS_URL",
      "REDIS_ENABLED",
      "FPL_CACHE_TTL_SECONDS",
      "STELLAR_NETWORK",
      "STELLAR_HORIZON_URL",
      "STELLAR_SOROBAN_RPC_URL",
      "STELLAR_NETWORK_PASSPHRASE",
      "STELLAR_USDC_ASSET_CODE",
      "STELLAR_USDC_ISSUER",
      "STELLAR_TREASURY_ADDRESS",
      "STELLAR_ESCROW_CONTRACT_ID",
      "STELLAR_FRIENDBOT_URL",
    ];

    for (const envVar of requiredVars) {
      assert.ok(
        contributing.includes(envVar),
        `CONTRIBUTING.md should document ${envVar}`
      );
      assert.ok(
        envExample.includes(envVar),
        `backend/.env.example should contain ${envVar}`
      );
    }
  });
});

describe("docs/API_ERRORS.md REST error codes and envelopes (#694)", () => {
  const apiErrorsPath = path.join(repoRoot, "docs/API_ERRORS.md");

  it("exists and documents all REST error response envelopes and HTTP status codes", () => {
    assert.ok(fs.existsSync(apiErrorsPath), "docs/API_ERRORS.md must exist");
    const content = fs.readFileSync(apiErrorsPath, "utf8");

    // Envelopes & security guarantees
    assert.match(content, /error\.middleware\.ts/);
    assert.match(content, /"success": false/);
    assert.match(content, /"code":/);
    assert.match(content, /"retryable":/);
    assert.match(content, /"retryAfter":/);
    assert.match(content, /"retryAfterMs":/);
    assert.match(content, /"staleAgeMs":/);
    assert.match(content, /"blockers":/);
    assert.match(content, /"errors": \{ "squad":/);
    assert.match(content, /"deadline":/);
    assert.match(content, /"missingIds":/);
    assert.match(content, /"tamperedIndex":/);
    assert.match(content, /Retry-After/);
    assert.match(content, /Idempotent-Replayed/);
    assert.match(content, /X-Data-Stale/);

    // HTTP status codes
    for (const status of ["400", "401", "403", "404", "409", "422", "429", "500", "502", "503", "504"]) {
      assert.match(content, new RegExp(`\`${status}\``), `docs/API_ERRORS.md should document HTTP ${status}`);
    }
  });

  it("documents all machine-readable error codes emitted by backend middleware and services", () => {
    const content = fs.readFileSync(apiErrorsPath, "utf8");

    const requiredErrorCodes = [
      // Routing & security canary
      "NOT_FOUND",
      "SECURITY_LOCKOUT",
      // Request signing
      "API_SIGNING_MISSING_HEADERS",
      "API_SIGNING_INVALID_TIMESTAMP",
      "API_SIGNING_TIMESTAMP_EXPIRED",
      "API_SIGNING_INVALID_NONCE",
      "API_SIGNING_INVALID_SIGNATURE",
      "API_SIGNING_NONCE_REPLAYED",
      "API_SIGNING_NOT_CONFIGURED",
      "API_SIGNING_UNAVAILABLE",
      // Idempotency
      "IDEMPOTENCY_KEY_REQUIRED",
      "IDEMPOTENCY_KEY_INVALID",
      "IDEMPOTENCY_REQUEST_IN_PROGRESS",
      "IDEMPOTENCY_KEY_REUSED",
      "IDEMPOTENCY_UNAVAILABLE",
      // Auth
      "REFRESH_TOKEN_INVALID",
      "google_denied",
      "oauth_state_invalid",
      "google_account_conflict",
      "google_email_unverified",
      // Multi-chain wallet linking
      "INVALID_ADDRESS",
      "INVALID_CHAIN",
      "ADDRESS_ALREADY_CLAIMED",
      "CHALLENGE_MISMATCH",
      "CHALLENGE_REPLAYED",
      "CHALLENGE_NOT_FOUND",
      "CHALLENGE_EXPIRED",
      "WALLET_NOT_FOUND",
      // Draft & waivers
      "LEAGUE_NOT_FOUND",
      "DRAFT_MEMBER_NOT_FOUND",
      "PLAYER_ALREADY_OWNED",
      "PLAYER_NOT_IN_WAIVER_POOL",
      "ROSTER_FULL",
      "INSUFFICIENT_WAIVER_BUDGET",
      "DUPLICATE_CLAIM",
      "CLAIM_NOT_FOUND",
      "CLAIM_NOT_PENDING",
      // Path payments
      "INVALID_LEAGUE",
      "INVALID_LEAGUE_ID",
      "LEAGUE_NOT_ACCEPTING_ENTRY",
      "INVALID_ENTRY_FEE",
      "INVALID_AMOUNT",
      "INVALID_SLIPPAGE",
      "NO_PATH",
      "QUOTE_EXPIRED",
      // FX Oracle
      "FX_RATE_STALE_INVALID",
      "FX_VOLATILITY_LOCKED",
      // SEP-24 (all 16 codes)
      "SEP24_DISABLED",
      "SEP24_NOT_CONFIGURED",
      "SEP24_INVALID_CONFIG",
      "SEP24_VALIDATION",
      "SEP24_NOT_FOUND",
      "SEP24_FORBIDDEN",
      "SEP24_CONFLICT",
      "SEP24_UNSUPPORTED_ASSET",
      "SEP24_AUTH_REQUIRED",
      "SEP24_ANCHOR_REJECTED",
      "SEP24_ANCHOR_NOT_FOUND",
      "SEP24_ANCHOR_RATE_LIMITED",
      "SEP24_ANCHOR_UNAVAILABLE",
      "SEP24_ANCHOR_TIMEOUT",
      "SEP24_INVALID_RESPONSE",
      "SEP24_INVALID_URL",
      // Micropayment channels
      "INVALID_DEPOSIT",
      "INVALID_INCREMENT",
      "CHANNEL_ALREADY_EXISTS",
      "CHANNEL_NOT_FOUND",
      "CHANNEL_NOT_OPEN",
      "STALE_SEQUENCE_REPLAY",
      "NON_MONOTONIC_SEQUENCE",
      "DISPUTE_REJECTED",
      "SETTLEMENT_FAILED",
      // Escrow account recovery (all 13 codes)
      "INVALID_SOURCE_ACCOUNT",
      "INVALID_DESTINATION_ACCOUNT",
      "SAME_ACCOUNT",
      "SOURCE_NOT_FOUND",
      "DESTINATION_NOT_FOUND",
      "EXPIRY_MISSING",
      "INVALID_EXPIRY",
      "ACCOUNT_NOT_EXPIRED",
      "RECOVERY_BLOCKED",
      "SIGNER_NOT_CONFIGURED",
      "SIGNER_MISMATCH",
      "SUBMISSION_FAILED",
      "HORIZON_ERROR",
    ];

    for (const code of requiredErrorCodes) {
      assert.ok(
        content.includes(`\`${code}\``),
        `docs/API_ERRORS.md must document error code ${code}`
      );
    }
  });
});
