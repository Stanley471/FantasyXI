# Contributing to FantasyXI

Thank you for contributing to **FantasyXI**! This guide covers everything you need to set up a local development environment—including **PostgreSQL**, **Redis**, and **Stellar Testnet**—run the full test suite, and submit clean, secure Pull Requests.

---

## Table of Contents

1. [Prerequisites](#1-prerequisites)
2. [Repository Structure](#2-repository-structure)
3. [Fork & Clone](#3-fork--clone)
4. [Local PostgreSQL Setup](#4-local-postgresql-setup)
5. [Local Redis Setup (Optional)](#5-local-redis-setup-optional)
6. [Local Stellar Testnet Setup](#6-local-stellar-testnet-setup)
7. [Running the Backend & Frontend](#7-running-the-backend--frontend)
8. [Testing, Linting & CI Checks](#8-testing-linting--ci-checks)
9. [Security & Pull Request Guidelines](#9-security--pull-request-guidelines)
10. [Related Documentation](#10-related-documentation)

---

## 1. Prerequisites

| Tool | Required Version | Used For |
| --- | --- | --- |
| **Node.js & npm** | Node.js 20+ (CI runs Node 20 for `backend/`, Node 22 for `frontend/`) | Express backend, Next.js frontend, root health canary |
| **PostgreSQL** | 16+ | Primary relational database, Prisma migrations, pg-boss job queue |
| **Redis** | 7+ *(optional)* | FPL API cache, distributed sliding-window rate limits, session revocation streams, league chat pub/sub, idempotency |
| **Docker** | Latest *(optional)* | Fastest way to run local PostgreSQL, Redis, chaos tests, or a standalone Stellar node |
| **Rust & Stellar CLI** | Rust stable + `wasm32-unknown-unknown` *(optional)* | Building and testing Soroban contracts in `contracts/` |

---

## 2. Repository Structure

| Path | Description |
| --- | --- |
| `backend/` | Express 5 REST API, Apollo GraphQL server, Prisma ORM, WebSocket servers, and background workers |
| `frontend/` | Next.js 16 (App Router, React 19, Tailwind CSS 4) web application |
| `contracts/` | Soroban smart contracts (`FantasyXIEscrow`, Rust) |
| `docs/` | Architecture, operations, Stellar/Soroban, and [REST API error reference](docs/API_ERRORS.md) |
| `src/` | Root FPL API health canary and backup scraper |

---

## 3. Fork & Clone

1. Fork `Stanley471/FantasyXI` on GitHub.
2. Clone your fork and add the upstream remote:

```bash
git clone https://github.com/<your-username>/FantasyXI.git
cd FantasyXI
git remote add upstream https://github.com/Stanley471/FantasyXI.git
git fetch upstream main
git checkout -b feat/<short-description> upstream/main
```

---

## 4. Local PostgreSQL Setup

PostgreSQL is required for the backend API, Prisma schema migrations, and `pg-boss` background jobs.

### Option A: Docker (Recommended)

Start a local PostgreSQL 16 container matching the default connection string in `backend/.env.example`:

```bash
docker run -d \
  --name fantasyxi-postgres \
  -e POSTGRES_USER=postgres \
  -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=fantasyxi \
  -p 5432:5432 \
  postgres:16-alpine
```

Create a separate database for integration tests if you plan to run them locally:

```bash
docker exec -it fantasyxi-postgres createdb -U postgres fantasyxi_test
```

Verify PostgreSQL is accepting connections:

```bash
docker exec -it fantasyxi-postgres pg_isready -U postgres
```

### Option B: Native Installation

- **macOS (Homebrew)**:
  ```bash
  brew install postgresql@16
  brew services start postgresql@16
  createdb fantasyxi
  createdb fantasyxi_test
  ```
- **Ubuntu / Debian**:
  ```bash
  sudo apt-get update && sudo apt-get install -y postgresql postgresql-contrib
  sudo systemctl enable --now postgresql
  sudo -u postgres psql -c "ALTER USER postgres WITH PASSWORD 'postgres';"
  sudo -u postgres createdb fantasyxi
  sudo -u postgres createdb fantasyxi_test
  ```
- **Windows**:
  Install PostgreSQL 16 via the official installer or WSL2, then create the `fantasyxi` database using `pgAdmin` or `psql -U postgres -c "CREATE DATABASE fantasyxi;"`.

### Configure Backend Environment & Run Migrations

```bash
cd backend
cp .env.example .env
```

Ensure `DATABASE_URL` and `JWT_SECRET` are set in `backend/.env`:

```env
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/fantasyxi?schema=public"
JWT_SECRET="replace-with-a-strong-local-random-secret-at-least-32-chars"
```

Generate the Prisma client and apply migrations:

```bash
npm install
npm run db:generate
npm run db:migrate
```

Useful database commands (run from `backend/`):

| Command | Purpose |
| --- | --- |
| `npm run db:generate` | Regenerate `@prisma/client` after schema updates |
| `npm run db:migrate` | Create/apply local Prisma migrations (`prisma migrate dev`) |
| `npm run db:push` | Push schema directly without creating a migration (prototyping only) |
| `npm run db:format` | Format `prisma/schema.prisma` |
| `npm run db:format:check` | Verify Prisma schema formatting (enforced in Backend CI) |
| `npm run db:studio` | Open Prisma Studio in your browser to inspect tables |

> **Optional — Read Replicas & Chaos Testing:** Leave `DATABASE_READ_REPLICAS=""` empty for standard local development to route all reads and writes to the primary database. For resilience/chaos tests, see `docker-compose.chaos.yml` and `docs/multi-region-read-replicas.md`.

---

## 5. Local Redis Setup (Optional)

Redis powers the external FPL API cache, distributed sliding-window rate limiting, cross-node session revocation streams, league chat pub/sub, API signing nonce replay protection, and idempotency storage.

> **Redis is optional for local development.** If `REDIS_ENABLED=false` or Redis is unreachable at startup, `backend/src/config/redis.ts` (`warnIfRedisUnavailable`) logs a clear warning and automatically falls back to bounded in-memory stores with circuit-breaker protection.

### Option A: Docker (Recommended)

```bash
docker run -d \
  --name fantasyxi-redis \
  -p 6379:6379 \
  redis:7-alpine
```

Verify connectivity:

```bash
docker exec -it fantasyxi-redis redis-cli ping
# Expected output: PONG
```

### Option B: Native Installation

- **macOS (Homebrew)**:
  ```bash
  brew install redis
  brew services start redis
  redis-cli ping
  ```
- **Ubuntu / Debian**:
  ```bash
  sudo apt-get update && sudo apt-get install -y redis-server
  sudo systemctl enable --now redis-server
  redis-cli ping
  ```
- **Windows**:
  Run Redis via Docker Desktop or inside WSL2 (`sudo apt-get install -y redis-server && sudo service redis-server start`).

### Configure Redis Environment Variables

In `backend/.env`, configure either `REDIS_URL` or discrete host/port settings:

```env
# Primary connection URL (takes precedence when set)
REDIS_URL="redis://localhost:6379"

# Alternative host/port/password configuration
# REDIS_HOST="127.0.0.1"
# REDIS_PORT=6379
# REDIS_PASSWORD=""

# Set to "false" to run entirely with in-memory fallbacks
REDIS_ENABLED="true"

# External FPL API cache TTL in seconds (default: 600)
FPL_CACHE_TTL_SECONDS=600
```

To verify graceful degradation without Redis, set `REDIS_ENABLED="false"` in `backend/.env` and confirm the backend starts cleanly with a single startup warning.

---

## 6. Local Stellar Testnet Setup

FantasyXI settles paid league escrows and prizes on Stellar/Soroban using Testnet during local development.

> **Safety Rule:** Always use `TESTNET` locally. **Never** place Mainnet secret keys in `.env` files, and never commit `.env` files or private keys to Git. In `NODE_ENV=development`, the frontend header displays a **DEV · STELLAR TESTNET** (amber) or **DEV · STELLAR MAINNET** (red warning) environment badge so you can verify your active network at a glance.

### Testnet Endpoints & Network Passphrase

| Parameter | Testnet Value |
| --- | --- |
| Network | `TESTNET` |
| Horizon API | `https://horizon-testnet.stellar.org` |
| Soroban RPC | `https://soroban-testnet.stellar.org` |
| Network Passphrase | `Test SDF Network ; September 2015` |
| Friendbot Faucet | `https://friendbot.stellar.org` |
| Block Explorer | `https://stellar.expert/explorer/testnet` |

### Backend Stellar Environment Variables (`backend/.env`)

Copy the Stellar block from `backend/.env.example`:

```env
STELLAR_NETWORK="TESTNET"
STELLAR_HORIZON_URL="https://horizon-testnet.stellar.org"
STELLAR_HORIZON_FALLBACK_URLS=""
STELLAR_SOROBAN_RPC_URL="https://soroban-testnet.stellar.org"
STELLAR_NETWORK_PASSPHRASE="Test SDF Network ; September 2015"
STELLAR_USDC_ASSET_CODE="USDC"
STELLAR_USDC_ISSUER="CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWUIPWIO2LEOWOHR67K"
STELLAR_TREASURY_ADDRESS="GDWZ67PEXB3P4XJ5A6M6Q7T8U9V0W1X2Y3Z4A5B6C7D8E9F0G1H2I3J4"
STELLAR_ESCROW_CONTRACT_ID="CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
STELLAR_FRIENDBOT_URL="https://friendbot.stellar.org"
```

Optional Testnet keys for specific features (leave empty if not working on those flows):

- `SEP10_SERVER_SIGNING_KEY` — Dedicated Testnet secret key for SEP-0010 wallet sign-in challenges.
- `STELLAR_TEST_USDC_ISSUER_SECRET` — Optional Testnet issuer secret (must match `STELLAR_USDC_ISSUER`) if minting test USDC via the dev faucet.
- `STELLAR_AUDIT_ANCHOR_SECRET` — Funded Testnet account secret for gameweek audit anchoring.
- `SEP24_ENABLED="false"` — Enable and point `SEP24_ANCHOR_URL` at `https://testanchor.stellar.org/sep24` when testing interactive fiat on/off-ramps.

### Frontend Stellar Environment Variables (`frontend/.env.local`)

```bash
cd frontend
cp .env.example .env.local
```

```env
NEXT_PUBLIC_API_URL=http://localhost:5000
NEXT_PUBLIC_STELLAR_NETWORK=testnet
NEXT_PUBLIC_STELLAR_HORIZON_URL=https://horizon-testnet.stellar.org
NEXT_PUBLIC_STELLAR_SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE="Test SDF Network ; September 2015"
```

### Creating & Funding a Testnet Account

1. **Generate a keypair** using [Stellar Laboratory](https://laboratory.stellar.org/#account-creator?network=test), Freighter Wallet (switched to **Testnet**), or Stellar CLI:
   ```bash
   stellar keys generate --global dev-user --network testnet
   stellar keys address dev-user
   ```
2. **Fund the account with Testnet XLM via Friendbot**:
   ```bash
   curl "https://friendbot.stellar.org/?addr=<YOUR_TESTNET_PUBLIC_KEY>"
   ```
3. **Or use FantasyXI's built-in development faucet** (requires an authenticated JWT and returns `404` automatically in production):
   ```bash
   curl -X POST http://localhost:5000/api/dev/fund-stellar-account \
     -H "Authorization: Bearer <YOUR_JWT_TOKEN>" \
     -H "Content-Type: application/json" \
     -d '{"address":"<YOUR_TESTNET_PUBLIC_KEY>"}'
   ```
   Pass `{"generate": true}` instead of `address` to generate and fund a fresh Testnet keypair in one call.
4. **Add a USDC trustline** in Freighter or Stellar Laboratory using the `STELLAR_USDC_ASSET_CODE` (`USDC`) and `STELLAR_USDC_ISSUER` configured in your `.env`, then fund with test USDC (or deploy your own local contract/SAC by following [docs/STELLAR_SOROBAN_GUIDE.md](docs/STELLAR_SOROBAN_GUIDE.md)).

### Optional: Local Standalone Stellar/Soroban Network

For offline contract development without hitting public Testnet rate limits, follow [Section 5 of the Stellar & Soroban Guide](docs/STELLAR_SOROBAN_GUIDE.md#5-run-a-local-standalone-network) using the official `stellar/quickstart` Docker image.

---

## 7. Running the Backend & Frontend

Open two terminal sessions:

**Terminal 1 — Backend API (`http://localhost:5000`)**

```bash
cd backend
npm run dev
```

Verify the backend is healthy:

```bash
curl http://localhost:5000/api/health
```

In development mode, interactive Swagger UI documentation is available at `http://localhost:5000/api/docs` (raw OpenAPI JSON at `http://localhost:5000/api/docs/docs.json`).

**Terminal 2 — Frontend Web App (`http://localhost:3000`)**

```bash
cd frontend
npm run dev
```

Open `http://localhost:3000` in your browser. Confirm the header shows the `DEV · STELLAR TESTNET` indicator badge.

---

## 8. Testing, Linting & CI Checks

Always run the relevant checks before opening a Pull Request:

### Backend (`backend/`)

```bash
cd backend
npm run db:format:check   # Prisma schema formatting check (required by CI)
npm run db:generate       # Generate Prisma client
npm run build             # TypeScript compilation check
npm test                  # Unit & mock test suite
```

Additional targeted backend suites:

```bash
npm run test:resilience   # Resilience & circuit-breaker suite
npm run test:tenants      # Multi-tenant isolation suite
npm run test:integration  # Integration tests (requires PostgreSQL)
npm run test:testnet      # Stellar Testnet E2E tests (requires Testnet access)
```

### Frontend (`frontend/`)

```bash
cd frontend
npm run lint              # ESLint
npm run typecheck         # TypeScript type-check (tsc --noEmit)
npm test                  # Unit & component tests
npm run build             # Production Next.js build verification
```

### Soroban Smart Contracts (`contracts/`)

```bash
cd contracts
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

---

## 9. Security & Pull Request Guidelines

- **Never commit secrets**: `.env`, `.env.local`, private keys, JWT secrets, or API tokens must never be committed.
- **No dynamic regex from user input**: Avoid constructing `RegExp` from untrusted query parameters or user strings to prevent ReDoS.
- **Keep error responses safe**: Never expose stack traces, secrets, or unredacted PII in API error responses (see `backend/src/middleware/error.middleware.ts` and [docs/API_ERRORS.md](docs/API_ERRORS.md)).
- **Branching & PR conventions**:
  - Branch from the latest `upstream/main`.
  - Keep changes focused on the assigned issue(s) and preserve existing code style.
  - Add targeted unit or component tests covering new features and edge cases.
  - Link your Pull Request to the relevant issue(s) using GitHub closing keywords (`Closes #<issue-number>`).
  - Verify all local checks and GitHub Actions CI workflows pass.

---

## 10. Related Documentation

- [README.md](README.md) — Project overview and architecture
- [docs/API_ERRORS.md](docs/API_ERRORS.md) — Complete REST API error codes and response envelopes
- [docs/STELLAR_SOROBAN_GUIDE.md](docs/STELLAR_SOROBAN_GUIDE.md) — Soroban smart contract architecture, local standalone network, and Testnet deployment
- [docs/multi-region-read-replicas.md](docs/multi-region-read-replicas.md) — Read replica topology and lag routing
- [docs/zero-downtime-migrations.md](docs/zero-downtime-migrations.md) — Production Prisma migration safety guidelines
