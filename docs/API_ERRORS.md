# FantasyXI REST API Error Codes & Response Envelopes

This document is the authoritative reference for all REST API response envelopes, HTTP status codes, machine-readable error codes, and response headers returned by the FantasyXI Express backend (`backend/src/`).

All REST routes are mounted under **`/api/v1`** (canonical) and aliased under **`/api`**. Development-only utilities are mounted under **`/api/dev`** and always return `404` when `NODE_ENV=production`.

---

## Table of Contents

1. [Security & Redaction Guarantees](#1-security--redaction-guarantees)
2. [Response Envelopes](#2-response-envelopes)
3. [HTTP Status Code Reference](#3-http-status-code-reference)
4. [Error Code Catalog by Domain](#4-error-code-catalog-by-domain)
   - [4.1 Routing & General](#41-routing--general)
   - [4.2 Security Canary & Lockout](#42-security-canary--lockout)
   - [4.3 HMAC Request Signing](#43-hmac-request-signing)
   - [4.4 Idempotency Keys](#44-idempotency-keys)
   - [4.5 Authentication, Sessions & OAuth](#45-authentication-sessions--oauth)
   - [4.6 Multi-Chain Wallet Linking](#46-multi-chain-wallet-linking)
   - [4.7 Draft Leagues & Waiver Wire](#47-draft-leagues--waiver-wire)
   - [4.8 Stellar Path Payments](#48-stellar-path-payments)
   - [4.9 FX Rate Oracle](#49-fx-rate-oracle)
   - [4.10 SEP-24 Interactive Fiat On/Off-Ramp](#410-sep-24-interactive-fiat-onoff-ramp)
   - [4.11 SEP-8 Regulated Assets](#411-sep-8-regulated-assets)
   - [4.12 Micropayment Channels](#412-micropayment-channels)
   - [4.13 Escrow Account Recovery](#413-escrow-account-recovery)
   - [4.14 Rate Limiting](#414-rate-limiting)
   - [4.15 Multi-Tenant Isolation & Security](#415-multi-tenant-isolation--security)
   - [4.16 GraphQL Error Extension Codes (Reference)](#416-graphql-error-extension-codes-reference)
5. [Error & Operational Response Headers](#5-error--operational-response-headers)
6. [Client Handling & Retry Guidelines](#6-client-handling--retry-guidelines)

---

## 1. Security & Redaction Guarantees

Unhandled exceptions and operational `AppError` instances pass through `errorHandler` (`backend/src/middleware/error.middleware.ts`):

- **Secret & PII Redaction**: Every error message and log payload passes through `redactText`/`redactValue` (`services/security/secretScanner.ts`) and `redactPII`/`redactPIIValue` (`services/security/piiRedaction.ts`) so secrets, tokens, emails, and sensitive identifiers never leak into responses or logs.
- **Production 5xx Masking**: When `NODE_ENV=production` and `statusCode >= 500`, the response message is always replaced with `"Internal server error"`.
- **No Stack Traces**: Stack traces are never included in HTTP JSON error responses.

---

## 2. Response Envelopes

### 2.1 Standard Success Envelope

Most REST endpoints return:

```json
{
  "success": true,
  "data": {},
  "message": "Optional human-readable summary"
}
```

List and paginated endpoints may include `count` or `pagination` metadata alongside `data`. Endpoints returning `204 No Content` send an empty response body.

### 2.2 Standard Error Envelope (Default)

Used by `errorHandler`, `authMiddleware`, and the majority of controllers (`auth`, `league`, `squad`, `financial`, `notification`, `tenant`, etc.):

```json
{
  "success": false,
  "message": "Human-readable description of what went wrong"
}
```

### 2.3 Coded Error Envelope

Used whenever clients need deterministic programmatic branching (`idempotency`, `requestSigning`, `securityCanary`, `auth` refresh/OAuth, `draftLeague`, `waiverWire`, `pathPayment`, `micropayment`, `walletLinker`, `fxOracle`, `escrowRecovery`):

```json
{
  "success": false,
  "code": "MACHINE_READABLE_ERROR_CODE",
  "message": "Human-readable description of what went wrong"
}
```

### 2.4 Unknown Route (404 Fallback) Envelope

Returned by the catch-all route handler in `backend/src/app.ts` for any unmatched path:

```json
{
  "success": false,
  "error": {
    "code": "NOT_FOUND",
    "message": "Route not found",
    "path": "/api/v1/does-not-exist"
  }
}
```

### 2.5 Rate Limit (429) Envelopes

Depending on the limiter that rejected the request, `429 Too Many Requests` returns one of three envelopes (all accompanied by a `Retry-After` header in seconds):

1. **Sliding-window API & league invite limiters** (`apiRateLimiter`, `leagueInviteRateLimiter`):
   ```json
   {
     "success": false,
     "message": "Too many API requests. Please retry after the indicated delay."
   }
   ```
2. **Fixed-window & wallet-verification limiters** (`authRateLimiter`, `financialRateLimiter`, `authorizationRateLimiter`, `syncRateLimiter`, `squadRateLimiter`, `createWalletRateLimiter`):
   ```json
   {
     "success": false,
     "message": "Too many authentication requests from this IP. Please try again after 15 minutes.",
     "retryAfter": 900
   }
   ```
3. **League chat rate limiter** (`chat.controller.ts`):
   ```json
   {
     "success": false,
     "message": "Rate limit exceeded",
     "retryAfterMs": 3000
   }
   ```

### 2.6 Domain-Specific Extended Error Envelopes

Certain domain endpoints attach structured context fields to help clients render targeted UI or recover automatically:

| Domain / Source | HTTP Status | Envelope Shape |
| --- | --- | --- |
| **Squad Validation** (`squad.controller.ts`) | `400` | `{ "success": false, "message": "...", "errors": { "squad": ["..."] } }` |
| **Squad Locked** (`squad.controller.ts`) | `403` | `{ "success": false, "message": "...", "deadline": "2026-08-15T11:30:00.000Z" }` |
| **Squad Optimistic Concurrency** (`squad.controller.ts`) | `409` | `{ "success": false, "message": "...", "data": { "revision": "2026-08-15T10:00:00.000Z" } }` |
| **Draft Ownership Conflict** (`squad.controller.ts`) | `409` | `{ "success": false, "message": "...", "conflicts": [...] }` |
| **Deposit Range Proof Rejected** (`depositRangeProof.ts`) | `422` | `{ "success": false, "message": "Deposit range proof verification failed", "reason": "..." }` |
| **SEP-24 Interactive Transfers** (`sep24.controller.ts`) | `400/403/404/409/500/502/503/504` | `{ "success": false, "code": "SEP24_*", "message": "...", "retryable": true }` |
| **SEP-8 Regulated Asset Approval** (`sep8Controller.ts`) | `400/403/500` | `{ "error": "..." }` or `{ "status": "rejected" \| "pending", "error": "...", "pending": 100 }` (per SEP-0008 spec) |
| **FX Oracle Stale Rate** (`fxOracle.controller.ts`) | `503` | `{ "success": false, "code": "FX_RATE_STALE_INVALID", "message": "...", "staleAgeMs": 900000 }` |
| **FX Oracle Volatility Lock** (`fxOracle.controller.ts`) | `409` | `{ "success": false, "code": "FX_VOLATILITY_LOCKED", "message": "...", "data": { ... } }` |
| **Escrow Account Recovery** (`escrowRecovery.controller.ts`) | `400/403/404/409/502/503` | `{ "success": false, "code": "...", "message": "...", "blockers": [...], "resultCodes": {...} }` |
| **Player Comparison Missing IDs** (`player.controller.ts`) | `404` | `{ "success": false, "message": "...", "missingIds": [999] }` |
| **Audit Chain Tamper Detected** (`audit.controller.ts`) | `409` | `{ "success": false, "valid": false, "verifiedBlocks": 12, "tamperedIndex": 12, "corruptRecordId": "...", "error": "..." }` |
| **Internal Webhook Auth** (`internalWebhookAuth.ts`) | `401 / 409` | `{ "error": "Unauthorized" \| "Conflict", "message": "..." }` |
| **Dev Faucet & Audit Anchors** (`dev.routes.ts`, `auditAnchor.routes.ts`) | `400/404/500/502` | `{ "success": false, "error": "..." }` |
| **Fixture Rescheduling** (`fixture-rescheduling.controller.ts`) | `400/404/500` | `{ "error": "..." }` |

---

## 3. HTTP Status Code Reference

| Status | Name | Typical Causes in FantasyXI | Safe to Retry? |
| --- | --- | --- | --- |
| `400` | Bad Request | Validation failure, malformed parameters, invalid Stellar address/XDR, missing/invalid `Idempotency-Key`, schema injection blocked | No (fix input) |
| `401` | Unauthorized | Missing/malformed Bearer token, expired JWT, revoked session, invalid service key, invalid/expired refresh token, invalid HMAC request signature, failed wallet/passkey/SEP-10 challenge | Only after re-authenticating or refreshing token |
| `403` | Forbidden | Missing RBAC role/permission, cross-tenant boundary violation, security canary lockout, squad locked past gameweek deadline, non-member action, SEP-8 KYC pending/rejected | No (unless permission/KYC state changes) |
| `404` | Not Found | Unknown route (`NOT_FOUND`), missing league/squad/player/user/claim/channel/transaction, dev-only route accessed in production | No |
| `409` | Conflict | Duplicate registration/claim/channel, idempotent request currently in progress, squad revision conflict, draft player already owned, stale micropayment sequence replay, FX volatility lock, escrow recovery blocked | Conditionally (after backoff or re-fetching state) |
| `422` | Unprocessable Entity | `Idempotency-Key` reused with a different request payload, deposit range proof invalid, non-monotonic micropayment sequence, cumulative balance mismatch, invalid financial payload semantics | No (generate a new key or fix payload) |
| `429` | Too Many Requests | Global sliding-window limit, auth/financial/squad/sync/chat/invite rate limit, or wallet hash-scanning lockout | Yes, after `Retry-After` seconds |
| `500` | Internal Server Error | Unhandled server exception, database failure, unexpected internal state | Yes, with exponential backoff & `Idempotency-Key` |
| `502` | Bad Gateway | Upstream Horizon, Soroban RPC, Friendbot, or SEP-24 anchor returned an error or malformed response | Yes, with backoff |
| `503` | Service Unavailable | Idempotency store unavailable, request signing secret/store unavailable, SEP-24 disabled/unconfigured, FX rate stale beyond tolerance, security canary store unavailable, degraded queue/ledger health | Yes, after backoff |
| `504` | Gateway Timeout | Upstream SEP-24 anchor timed out | Yes, with backoff |

---

## 4. Error Code Catalog by Domain

### 4.1 Routing & General

Source: `backend/src/app.ts`

| Code | HTTP Status | Description |
| --- | --- | --- |
| `NOT_FOUND` | `404` | No route matched the requested method and URL path. Returned inside `error: { code, message, path }`. |

### 4.2 Security Canary & Lockout

Source: `backend/src/middleware/securityCanary.ts`

| Code | HTTP Status | Description |
| --- | --- | --- |
| `SECURITY_LOCKOUT` | `403` | Client IP triggered a decoy security canary endpoint and is locked out across the cluster for the configured TTL (default 900s). |

### 4.3 HMAC Request Signing

Source: `backend/src/middleware/requestSigning.ts` (enforced on public read endpoints only when `API_REQUEST_SIGNING_ENABLED=true`)

| Code | HTTP Status | Description |
| --- | --- | --- |
| `API_SIGNING_MISSING_HEADERS` | `401` | One or more required headers (`X-Signature`, `X-Timestamp`, `X-Nonce`) are missing. |
| `API_SIGNING_INVALID_TIMESTAMP` | `401` | `X-Timestamp` is malformed or not a valid timestamp. |
| `API_SIGNING_TIMESTAMP_EXPIRED` | `401` | `X-Timestamp` falls outside the allowed clock-skew window (default `±300s`). |
| `API_SIGNING_INVALID_NONCE` | `401` | `X-Nonce` failed format validation. |
| `API_SIGNING_INVALID_SIGNATURE` | `401` | HMAC-SHA256 `X-Signature` did not match the primary or secondary signing secret. |
| `API_SIGNING_NONCE_REPLAYED` | `401` | `X-Nonce` was already consumed within the replay-protection window. |
| `API_SIGNING_NOT_CONFIGURED` | `503` | Signing enforcement is enabled but `API_SIGNING_SECRET` is not configured (fails closed). |
| `API_SIGNING_UNAVAILABLE` | `503` | Nonce store is unreachable; safe for the client to retry. |

### 4.4 Idempotency Keys

Source: `backend/src/middleware/idempotency.ts`

| Code | HTTP Status | Description |
| --- | --- | --- |
| `IDEMPOTENCY_KEY_REQUIRED` | `400` | The `Idempotency-Key` header is required on this mutation endpoint. |
| `IDEMPOTENCY_KEY_INVALID` | `400` | Key does not match `^[A-Za-z0-9_\-:.]{1,255}$`. |
| `IDEMPOTENCY_REQUEST_IN_PROGRESS` | `409` | An identical request with this `Idempotency-Key` is still executing (includes `Retry-After: 1`). |
| `IDEMPOTENCY_KEY_REUSED` | `422` | Key was already used by this user for a different HTTP method, path, or JSON payload. |
| `IDEMPOTENCY_UNAVAILABLE` | `503` | Idempotency backing store is unreachable; fails closed so clients can safely retry with the same key. |

### 4.5 Authentication, Sessions & OAuth

Sources: `backend/src/middleware/authMiddleware.ts`, `backend/src/controllers/auth.controller.ts`

Authentication middleware rejections (`401`/`403`) use the standard `{ success: false, message }` envelope (covering missing/malformed `Authorization: Bearer <token>`, invalid/expired JWT, revoked session, erased account, invalid `X-Service-Key`, and missing RBAC role/permission).

Coded auth responses:

| Code | HTTP Status | Endpoint / Context | Description |
| --- | --- | --- | --- |
| `REFRESH_TOKEN_INVALID` | `401` | `POST /api/v1/auth/refresh` | Refresh token is missing, malformed, expired, revoked, or reused. |
| `google_denied` | `400` (or redirect) | `GET /api/v1/auth/google/callback` | User cancelled or denied Google OAuth consent. |
| `oauth_state_invalid` | `400` (or redirect) | `GET /api/v1/auth/google/callback` | Missing `code`/`state`, or signed OAuth state / browser nonce cookie failed CSRF verification. |
| `google_email_unverified` | `400` (or redirect) | `GET /api/v1/auth/google/callback` | Google account email is not verified. |
| `google_auth_failed` | `400` / `401` (or redirect) | `GET /api/v1/auth/google/callback` | Google token exchange or authentication failed. |
| `account_not_found` | `404` (or redirect) | `GET /api/v1/auth/google/callback` | Target account for Google linking was not found. |
| `google_account_conflict` | `409` (or redirect) | `GET /api/v1/auth/google/callback` | Google identity is already linked to another FantasyXI account. |

### 4.6 Multi-Chain Wallet Linking

Sources: `backend/src/controllers/walletLinker.controller.ts`, `backend/src/services/auth/multiChainAccountLinkerService.ts`

| Code | HTTP Status | Description |
| --- | --- | --- |
| `INVALID_ADDRESS` | `400` | Missing or malformed Stellar, EVM, or Zcash wallet address, or invalid wallet label length (must be 1–64 chars). |
| `INVALID_CHAIN` | `400` | Unsupported blockchain identifier. |
| `CHALLENGE_MISMATCH` | `400` | Signed challenge does not follow EIP-4361 / SEP-0010 format or does not match the issued account/address. |
| `CHALLENGE_EXPIRED` | `401` | Wallet linking challenge TTL has expired. |
| `INVALID_SIGNATURE` | `401` | Cryptographic signature verification failed for the linking challenge. |
| `FORBIDDEN` | `403` | Authenticated user does not own the linked wallet being modified or unlinked. |
| `CHALLENGE_NOT_FOUND` | `404` | Challenge nonce was never issued or no longer exists. |
| `WALLET_NOT_FOUND` | `404` | Linked wallet record does not exist. |
| `ADDRESS_ALREADY_CLAIMED` | `409` | Address on this chain is already linked to another active FantasyXI account. |
| `CHALLENGE_REPLAYED` | `409` | Challenge nonce or signed message was already consumed. |

### 4.7 Draft Leagues & Waiver Wire

Sources: `backend/src/controllers/draftLeague.controller.ts`, `backend/src/services/draft/draftOwnershipService.ts`, `backend/src/services/waiverWireService.ts`

| Code | HTTP Status | Description |
| --- | --- | --- |
| `INVALID_PLAYER` | `400` | `playerId` must be a positive integer. |
| `INVALID_INPUT` | `400` | One or more numeric draft/waiver fields must be positive integers. |
| `INVALID_GAMEWEEK` | `400` | `gameweekId` must be a positive integer. |
| `INVALID_BID` | `400` | `bidAmount` must be a non-negative integer. |
| `INVALID_DROP` | `400` | Player specified to drop is not owned by the submitting squad. |
| `DRAFT_MEMBER_NOT_FOUND` | `403` | Submitting user/squad is not a participant in the draft league. |
| `NOT_LEAGUE_MEMBER` | `403` | Squad is not a member of the target draft league. |
| `LEAGUE_NOT_FOUND` | `404` | Draft league does not exist. |
| `PLAYER_NOT_FOUND` | `404` | Target player to add was not found. |
| `CLAIM_NOT_FOUND` | `404` | Waiver claim does not exist. |
| `SQUAD_NOT_FOUND` | `404` | Winning squad referenced during waiver resolution was not found. |
| `PLAYER_ALREADY_OWNED` | `409` | Player is already drafted/owned in this draft league. |
| `PLAYER_NOT_IN_WAIVER_POOL` | `409` | Requested waiver player is currently owned in this league. |
| `ROSTER_FULL` | `409` | Squad roster is at max capacity; include `playerToDropId`. |
| `INSUFFICIENT_WAIVER_BUDGET` | `409` | Waiver bid exceeds the squad's remaining FAAB budget. |
| `DUPLICATE_CLAIM` | `409` | Squad already has a pending waiver claim for that player in this gameweek. |
| `CLAIM_NOT_PENDING` | `409` | Only `PENDING` waiver claims can be cancelled. |
| `NO_GAMEWEEK` | `409` | No eligible gameweek is available for waiver claims. |

### 4.8 Stellar Path Payments

Sources: `backend/src/controllers/pathPayment.controller.ts`, `backend/src/controllers/financial.controller.ts`, `backend/src/services/financial/pathPaymentEstimator.ts`, `backend/src/services/financial/stellarService.ts`

| Code | HTTP Status | Description |
| --- | --- | --- |
| `INVALID_LEAGUE` | `400` | Missing or invalid league reference for path payment quote. |
| `INVALID_LEAGUE_ID` | `400` | `leagueId` is missing or malformed. |
| `INVALID_ENTRY_FEE` | `400` | League entry fee is not a positive USDC amount (max 7 decimals). |
| `INVALID_AMOUNT` | `400` | Payment amount is non-positive, non-numeric, or yields an invalid quote. |
| `INVALID_SLIPPAGE` | `400` | Slippage tolerance must be an integer within allowed basis-point bounds. |
| `LEAGUE_NOT_FOUND` | `404` | Specified league does not exist. |
| `LEAGUE_NOT_ACCEPTING_ENTRY` | `409` | League is not in an open entry status. |
| `NO_PATH` | `422` | Stellar DEX has no liquidity path bridging the source asset and USDC entry fee. |
| `QUOTE_EXPIRED` | `409` / `422` | Submitted path-payment quote has expired; request a fresh estimate. |

### 4.9 FX Rate Oracle

Sources: `backend/src/controllers/fxOracle.controller.ts`, `backend/src/services/financial/fxRateOracle.ts`

| Code | HTTP Status | Extra Fields | Description |
| --- | --- | --- | --- |
| `FX_VOLATILITY_LOCKED` | `409` | `data` | Asset price moved beyond the checkout volatility threshold; client must confirm the refreshed rate token. |
| `FX_RATE_STALE_INVALID` | `503` | `staleAgeMs` | All FX rate providers failed and cached rates exceeded the maximum staleness window. |

*(When serving a soft-stale cached rate during background refresh, the endpoint returns `200` with header `X-Data-Stale: true`.)*

### 4.10 SEP-24 Interactive Fiat On/Off-Ramp

Sources: `backend/src/controllers/sep24.controller.ts`, `backend/src/services/financial/sep24Service.ts`

All SEP-24 error responses include `"retryable": boolean`.

| Code | HTTP Status | Retryable | Description |
| --- | --- | --- | --- |
| `SEP24_VALIDATION` | `400` | `false` | Invalid amount, decimals (>7), min/max bounds, Stellar public key, `kind`, `lang`, or transaction ID. |
| `SEP24_UNSUPPORTED_ASSET` | `400` | `false` | Requested asset or deposit/withdraw operation is not enabled at the configured anchor. |
| `SEP24_ANCHOR_REJECTED` | `400` | `false` | Anchor rejected the interactive transfer request. |
| `SEP24_FORBIDDEN` | `403` | `false` | Authenticated user does not own the requested SEP-24 transaction session. |
| `SEP24_NOT_FOUND` | `404` | `false` | Local SEP-24 transaction session not found. |
| `SEP24_ANCHOR_NOT_FOUND` | `404` | `false` | Anchor reported the remote transaction was not found. |
| `SEP24_CONFLICT` | `409` | `false` | Anchor returned a transaction ID that is already being tracked. |
| `SEP24_INVALID_RESPONSE` | `500` / `502` | `false` | Anchor returned malformed metadata/status or a mismatched session transaction. |
| `SEP24_INVALID_URL` | `502` | `false` | Anchor returned an invalid interactive URL or one from an untrusted origin. |
| `SEP24_AUTH_REQUIRED` | `502` / `503` | `false` | Anchor requires SEP-10 authorization before starting interactive transfers. |
| `SEP24_ANCHOR_UNAVAILABLE` | `502` | `true` (on 5xx/408/network) | Upstream Stellar anchor could not be reached or returned a server error. |
| `SEP24_DISABLED` | `503` | `false` | `SEP24_ENABLED` is not `"true"` on this deployment. |
| `SEP24_NOT_CONFIGURED` | `503` | `false` | `SEP24_ANCHOR_URL` is not configured. |
| `SEP24_INVALID_CONFIG` | `503` | `false` | Deployment SEP-24 anchor URL, issuer key, home domain, or allowed origins failed validation. |
| `SEP24_ANCHOR_RATE_LIMITED` | `503` | `true` | Upstream Stellar anchor is rate limiting requests. |
| `SEP24_ANCHOR_TIMEOUT` | `504` | `true` | Upstream Stellar anchor did not respond before `SEP24_REQUEST_TIMEOUT_MS`. |

### 4.11 SEP-8 Regulated Assets

Source: `backend/src/controllers/sep8Controller.ts`

Follows the Stellar SEP-0008 approval server specification:

- `400` `{ "error": "Missing tx parameter" }` or `{ "error": "Invalid transaction format" }`
- `403` `{ "status": "rejected", "error": "Unrecognized wallet address. User must register and complete KYC." }`
- `403` `{ "status": "pending", "error": "KYC verification pending or rejected.", "pending": 100 }`
- `500` `{ "error": "..." }`

### 4.12 Micropayment Channels

Sources: `backend/src/controllers/micropayment.controller.ts`, `backend/src/services/financial/micropaymentChannelService.ts`

| Code | HTTP Status | Description |
| --- | --- | --- |
| `INVALID_DEPOSIT` | `400` | Initial on-chain deposit is non-positive, `participantAddress` is invalid, or `depositTxHash` is missing. |
| `INVALID_INCREMENT` | `400` / `422` | Stroop increment is not a positive integer, cumulative balance mismatches expected total, or disputed balance exceeds deposit bounds. |
| `INVALID_SIGNATURE` | `401` | Participant signature or platform counter-signature failed verification. |
| `CHANNEL_NOT_FOUND` | `404` | Micropayment channel ID does not exist. |
| `CHANNEL_ALREADY_EXISTS` | `409` | A micropayment channel with the given ID already exists. |
| `CHANNEL_NOT_OPEN` | `409` | Channel is already settled, disputed, or closed and cannot accept updates/disputes. |
| `STALE_SEQUENCE_REPLAY` | `409` | Submitted state sequence number is less than or equal to the channel's current sequence. |
| `DISPUTE_REJECTED` | `409` | Submitted channel dispute was rejected by state verification. |
| `NON_MONOTONIC_SEQUENCE` | `422` | State sequence must increment by exactly `+1`. |
| `SETTLEMENT_FAILED` | `502` | On-chain smart contract settlement for the channel failed. |

### 4.13 Escrow Account Recovery

Sources: `backend/src/controllers/escrowRecovery.controller.ts`, `backend/src/services/financial/escrowAccountRecoveryService.ts`

| Code | HTTP Status | Extra Fields | Description |
| --- | --- | --- | --- |
| `INVALID_SOURCE_ACCOUNT` | `400` | — | `sourceAccount` is not a valid Stellar `G...` Ed25519 public key. |
| `INVALID_DESTINATION_ACCOUNT` | `400` | — | `destinationAccount` is not a valid Stellar `G...` Ed25519 public key. |
| `SAME_ACCOUNT` | `400` | — | `sourceAccount` and `destinationAccount` must be distinct accounts. |
| `EXPIRY_MISSING` | `400` | — | No `expiresAt` supplied and source account has no escrow expiry data entry. |
| `INVALID_EXPIRY` | `400` | — | Supplied or on-chain `expiresAt` is not a valid ISO or Unix timestamp. |
| `SIGNER_MISMATCH` | `403` | — | Configured recovery signer is not an authorized signer on the source account. |
| `SOURCE_NOT_FOUND` | `404` | — | Source Stellar account was not found on Horizon. |
| `DESTINATION_NOT_FOUND` | `404` | — | Destination Stellar account was not found on Horizon. |
| `ACCOUNT_NOT_EXPIRED` | `409` | `blockers` | Escrow account has not reached its `expiresAt` timestamp yet. |
| `RECOVERY_BLOCKED` | `409` | `blockers` | Merge transaction cannot be built until all account blockers are cleared (e.g. `INVALID_BALANCE`, `UNSUPPORTED_BALANCE`, `UNSUPPORTED_LIQUIDITY_POOL_SHARE`, `DESTINATION_TRUSTLINE_MISSING`, `DESTINATION_TRUSTLINE_UNAUTHORIZED`, `DESTINATION_TRUSTLINE_LIMIT_EXCEEDED`, `SOURCE_SPONSORING_ENTRIES`, `SOURCE_AUTH_IMMUTABLE`, `INVALID_OFFER`, `TOO_MANY_OPERATIONS`, `INSUFFICIENT_XLM_FOR_FEE`). |
| `SUBMISSION_FAILED` | `502` | `resultCodes` | Horizon rejected the recovery merge transaction. |
| `HORIZON_ERROR` | `502` | — | Failed to load account state from Horizon. |
| `SIGNER_NOT_CONFIGURED` | `503` | — | Recovery signer key reference is not configured on this server. |

### 4.14 Rate Limiting

Sources: `backend/src/middleware/rateLimiter.ts`, `backend/src/middleware/leagueInviteRateLimiter.ts`, `backend/src/controllers/chat.controller.ts`

| Limiter | Default Budget | Window | HTTP Status |
| --- | --- | --- | --- |
| `apiRateLimiter` (global sliding window, adaptive penalties on 401/403/404 bursts) | Route-group & tier specific (`config/rateLimit.ts`) | Sliding window | `429` |
| `authorizationRateLimiter` | `120` / IP (`AUTHORIZATION_RATE_LIMIT_MAX`) | 1 minute | `429` |
| `authRateLimiter` | `5` / IP (`AUTH_RATE_LIMIT_MAX`) | 15 minutes | `429` |
| `financialRateLimiter` | `20` / IP (`FINANCIAL_RATE_LIMIT_MAX`) | 5 minutes | `429` |
| `syncRateLimiter` | `10` / IP (`SYNC_RATE_LIMIT_MAX`) | 1 minute | `429` |
| `squadRateLimiter` | `30` / IP (`SQUAD_RATE_LIMIT_MAX`) | 1 minute | `429` |
| `authenticatedRateLimiter` | `60` / IP (`AUTHENTICATED_RATE_LIMIT_MAX`) | 15 minutes | `429` |
| `mutationRateLimiter` | `30` / IP (`MUTATION_RATE_LIMIT_MAX`) | 15 minutes | `429` |
| `createWalletRateLimiter` (deposit verify + anti-scan lockout) | `5` / wallet, `10` / user, `30` / IP; 3 consecutive unknown tx hashes lock wallet for 15 min | 1 minute / 15 min lockout | `429` |
| `leagueInviteRateLimiter` | `20` / user | 1 hour | `429` |

### 4.15 Multi-Tenant Isolation & Security

Sources: `backend/src/middleware/tenantContext.ts`, `backend/src/middleware/tenantBoundary.ts`

Uses the standard `{ success: false, message }` envelope:

- `400` — Tenant context required (`requireTenant`), invalid tenant schema identifier, or potentially malicious SQL/schema injection pattern detected (`detectSchemaInjection`).
- `403` — Cross-tenant access attempt blocked (`TenantBoundaryViolationError`), tenant route parameter mismatch, or endpoint restricted to higher tenant tiers (`ENTERPRISE`, `SPONSORED`).
- `404` — Specified tenant not found or inactive (`TenantNotFoundError`).
- `500` — Internal error during tenant resolution or consistency validation.

### 4.16 GraphQL Error Extension Codes (Reference)

While GraphQL (`POST /graphql`) uses the standard GraphQL `errors[].extensions.code` envelope rather than REST status codes, these governance codes are emitted by FantasyXI's Apollo plugins:

- `QUERY_DEPTH_EXCEEDED` (`graphql/depthValidator.ts`)
- `QUERY_COMPLEXITY_EXCEEDED` (`graphql/complexityPlugin.ts`)
- `QUERY_COMPLEXITY_CALCULATION_TIMEOUT` (`graphql/complexityPlugin.ts`)
- `COMPLEXITY_RATE_LIMIT_EXCEEDED` (`graphql/complexityRateGovernor.ts`)

---

## 5. Error & Operational Response Headers

| Header | Emitted When | Description |
| --- | --- | --- |
| `Retry-After` | `429` or `409` (`IDEMPOTENCY_REQUEST_IN_PROGRESS`) | Minimum seconds to wait before retrying. |
| `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` | Rate-limited routes | Standard draft-ietf-httpapi-ratelimit headers. |
| `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` | Sliding-window & invite limiters | Legacy compatibility rate-limit headers (`X-RateLimit-Reset` is Unix epoch seconds). |
| `RateLimit-Policy` | Adaptive penalty active (`level=1` or `level=2`) | Indicates request quota was reduced due to repeated `401`/`403`/`404` probes. |
| `Idempotent-Replayed` | Replayed idempotent response | Set to `"true"` when returning a cached response for an `Idempotency-Key`. |
| `X-Data-Stale` | Degraded FPL cache or FX soft-stale quote | Set to `"true"` when serving cached fallback data (CORS-exposed). |
| `X-Tenant-ID`, `X-Tenant-Schema`, `X-Tenant-Tier` | Requests with resolved tenant context | Debugging/tracing metadata for multi-tenant isolation. |

---

## 6. Client Handling & Retry Guidelines

1. **Extracting the error message & code**:
   The frontend API client (`frontend/src/lib/api.ts`) wraps non-2xx responses in `ApiError(status, data.message || "An error occurred", data)`. Consumers should inspect:
   - `data.code ?? data.error?.code` for machine-readable branching.
   - `data.message ?? (typeof data.error === "string" ? data.error : data.error?.message)` for user-facing display.
2. **Idempotent Retries**:
   Always send a unique `Idempotency-Key` (e.g., a UUID v4) on financial and squad mutations. If a network error, `408`, `425`, `429`, or `5xx` occurs, retry with the **exact same** `Idempotency-Key` and request body. Never reuse a key for a different payload (`422 IDEMPOTENCY_KEY_REUSED`).
3. **Backoff on `429` and `503`**:
   Honour the `Retry-After` header (or `retryAfter` / `retryAfterMs` body fields) with jitter before retrying. Do not automatically retry `400`, `403`, `404`, or `422` errors without modifying the request.
