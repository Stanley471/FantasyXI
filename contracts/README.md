# FantasyXI Escrow Contract

The Soroban smart contract that holds league entry fees in escrow and pays out
prizes or refunds. It lives in [`src/lib.rs`](src/lib.rs) and is written in Rust
against `soroban-sdk` 22.0.8.

This guide walks a new contributor from a clean machine to a compiled, tested
contract and a deployment on Stellar Testnet. The commands mirror the CI
pipeline in [`.github/workflows/rust.yml`](../.github/workflows/rust.yml); if
the two ever disagree, CI is the source of truth.

- [Layout](#layout)
- [Prerequisites](#prerequisites)
- [Build](#build)
- [Test and lint](#test-and-lint)
- [Run the full CI pipeline locally](#run-the-full-ci-pipeline-locally)
- [Deploy to Stellar Testnet](#deploy-to-stellar-testnet)
- [Contract interface](#contract-interface)
- [Troubleshooting](#troubleshooting)

## Layout

```text
contracts/
├── .cargo/config.toml   # wasm32 rustflags (disables reference-types / bulk-memory)
├── Cargo.toml           # crate "fantasyxi-escrow", release profile tuned for size
├── src/lib.rs           # contract implementation + unit tests (mod test)
├── tests/               # integration, invariant and proptest suites
└── test_snapshots/      # snapshots written by soroban-sdk test environments
```

The crate is named `fantasyxi-escrow`, so the compiled artifact is
`target/wasm32-unknown-unknown/release/fantasyxi_escrow.wasm`.

## Prerequisites

| Tool | Version | Purpose |
| :--- | :--- | :--- |
| Rust (via `rustup`) | stable, 1.75+ | Compiler and Cargo |
| `wasm32-unknown-unknown` target | matches toolchain | Builds the contract Wasm |
| `rustfmt`, `clippy` | matches toolchain | Formatting and lint checks run in CI |
| `wasm-opt` (binaryen) | any recent | Post-processes the Wasm (required before tests, see below) |
| `stellar` CLI | 22+ | Key management, deployment and invocation on Testnet |

### 1. Rust toolchain and Wasm target

```bash
# Install rustup if you do not have it: https://rustup.rs
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh

rustup toolchain install stable
rustup target add wasm32-unknown-unknown
rustup component add rustfmt clippy
```

### 2. Binaryen (`wasm-opt`)

```bash
# Debian / Ubuntu (what CI uses)
sudo apt-get install -y binaryen

# macOS
brew install binaryen

# Any platform with Node.js, without a system install
npm install -g binaryen
```

### 3. Stellar CLI

The Stellar CLI (`stellar`) replaces the older `soroban-cli`; its commands are
the same under the `stellar` name.

```bash
# macOS / Linux with Homebrew
brew install stellar-cli

# Or build from source with Cargo
cargo install --locked stellar-cli

stellar --version
```

## Build

All commands below are run from the `contracts/` directory.

```bash
cd contracts

# Host build (used by unit tests and clippy)
cargo build

# Contract Wasm, exactly as CI builds it
RUSTFLAGS="-C target-feature=-reference-types" \
  cargo build --target wasm32-unknown-unknown --release
```

Then post-process the Wasm with the same flags as CI:

```bash
WASM=target/wasm32-unknown-unknown/release/fantasyxi_escrow.wasm
wasm-opt -O --strip-producers \
  --enable-bulk-memory \
  --enable-sign-ext \
  --disable-reference-types \
  "$WASM" -o "$WASM"
```

> **Why the extra step?** Rust 1.82+ ships a `wasm32-unknown-unknown` standard
> library compiled with the `reference-types` feature, which the Soroban host
> in `soroban-sdk` 22 rejects. `wasm-opt --disable-reference-types` lowers it
> back out. Skipping this step makes the upgrade tests fail with
> `reference-types not enabled: zero byte expected`.

## Test and lint

Some unit tests (the `upgrade` tests) load the release Wasm from
`target/wasm32-unknown-unknown/release/fantasyxi_escrow.wasm`, so **build and
post-process the Wasm first** (see [Build](#build)), then:

```bash
# Formatting (CI fails on any diff; run `cargo fmt` to fix)
cargo fmt --check

# Lints, warnings treated as errors
cargo clippy --all-targets -- -D warnings

# Unit tests in src/lib.rs plus the suites in tests/
cargo test
```

Useful variations:

```bash
# Run a single test by name
cargo test test_deposit_and_single_settlement

# Run only one integration suite
cargo test --test invariant_tests

# Show println!/debug output from tests
cargo test -- --nocapture
```

Tests run inside the Soroban sandbox (`soroban-sdk` `testutils`): an in-memory
ledger with mock token contracts and mocked auth. They need no network access,
no Stellar account and no running node.

## Run the full CI pipeline locally

This is the exact sequence `rust.yml` runs, in order:

```bash
cd contracts
cargo fmt --check
cargo build
RUSTFLAGS="-C target-feature=-reference-types" cargo build --target wasm32-unknown-unknown --release
WASM=target/wasm32-unknown-unknown/release/fantasyxi_escrow.wasm
wasm-opt -O --strip-producers --enable-bulk-memory --enable-sign-ext --disable-reference-types "$WASM" -o "$WASM"
cargo clippy --all-targets -- -D warnings
cargo test
```

## Deploy to Stellar Testnet

The steps below deploy your own copy of the escrow to Testnet. The `testnet`
network (RPC `https://soroban-testnet.stellar.org`, passphrase
`Test SDF Network ; September 2015`) is built into the Stellar CLI.

### 1. Create and fund an admin identity

```bash
# Generates a keypair stored by the CLI and funds it with Friendbot
stellar keys generate admin --network testnet --fund

stellar keys address admin   # prints the admin G... public key
```

Never commit secret keys. `stellar keys show admin` prints the secret if you
need it for `backend/.env`.

### 2. Build the Wasm

Follow [Build](#build) (including the `wasm-opt` step).

### 3. Deploy

```bash
stellar contract deploy \
  --wasm target/wasm32-unknown-unknown/release/fantasyxi_escrow.wasm \
  --source-account admin \
  --network testnet \
  --alias fantasyxi_escrow
```

The command prints the new contract ID (`C...`). The `--alias` lets later
commands use `--id fantasyxi_escrow` in place of the full ID.

### 4. Initialize

`initialize` takes a single argument, the admin address, and can only be called
once. The admin must sign the transaction.

```bash
stellar contract invoke \
  --id fantasyxi_escrow \
  --source-account admin \
  --network testnet \
  -- initialize \
  --admin "$(stellar keys address admin)"
```

For an M-of-N admin set, call `initialize_multisig` instead (every signer must
authorize, `threshold` must be between 1 and the number of signers, max 32):

```bash
stellar contract invoke --id fantasyxi_escrow --source-account admin --network testnet \
  -- initialize_multisig \
  --signers '["GA...SIGNER1", "GB...SIGNER2", "GC...SIGNER3"]' \
  --threshold 2
```

### 5. Create a league and verify

Leagues are created per escrow partition. `asset` is the token contract the
entry fee is paid in, e.g. the USDC Stellar Asset Contract. Look up the SAC ID
for a classic asset with:

```bash
stellar contract id asset \
  --asset USDC:GC43IGCUMQYECKMRKGSJE2RPQPJ2QNHFB6VAHNNBO4NONKK3PVHEXN25 \
  --network testnet
```

Amounts are `i128` in the token's smallest unit (USDC uses 7 decimals, so
`10 USDC = 100000000`). The backend derives `league_id` from the first 16 hex
digits of the league UUID (`backend/src/services/financial/contractLeagueId.ts`).

```bash
stellar contract invoke --id fantasyxi_escrow --source-account admin --network testnet \
  -- create_league \
  --creator "$(stellar keys address admin)" \
  --league_id 1 \
  --entry_fee 100000000 \
  --asset <USDC_SAC_CONTRACT_ID>

# Read-only views (simulated, no fee)
stellar contract invoke --id fantasyxi_escrow --source-account admin --network testnet \
  -- get_league --league_id 1
stellar contract invoke --id fantasyxi_escrow --source-account admin --network testnet \
  -- is_paused_view
```

### 6. Point the apps at your contract

| File | Variable |
| :--- | :--- |
| `backend/.env` | `STELLAR_ESCROW_CONTRACT_ID`, `STELLAR_USDC_TOKEN_CONTRACT_ID` |
| `frontend/.env.local` | `NEXT_PUBLIC_STELLAR_ESCROW_CONTRACT_ID` |

The shared Testnet deployment used by the project is listed in the
[root README](../README.md#on-chain-infrastructure-stellar-testnet).

### Upgrading an existing deployment

Soroban upgrades replace the executable at the existing contract address, so
all league, deposit, prize and treasury state is preserved. The contract wraps
that operation in a 48 hour governance timelock plus the configured M-of-N
signer quorum:

```bash
# Upload the new Wasm and get its hash (does not create a new contract)
stellar contract upload \
  --wasm target/wasm32-unknown-unknown/release/fantasyxi_escrow.wasm \
  --source-account admin --network testnet

# 1. A configured signer opens the timelocked proposal.
WASM_HASH=<WASM_HASH>
stellar contract invoke --id fantasyxi_escrow --source-account admin --network testnet \
  -- propose_upgrade \
  --proposer "$(stellar keys address admin)" \
  --new_wasm_hash "$WASM_HASH"

# 2. Additional signers record their approval before execution (optional
#    bookkeeping; execution still requires an authorized M-of-N quorum).
stellar contract invoke --id fantasyxi_escrow --source-account signer2 --network testnet \
  -- approve_upgrade \
  --caller "$(stellar keys address signer2)" \
  --wasm_hash "$WASM_HASH"

# 3. Wait at least 34,560 ledgers (48 hours), then execute with quorum.
stellar contract invoke --id fantasyxi_escrow --source-account admin --network testnet \
  -- upgrade \
  --approvals '["GA...ADMIN", "GB...SIGNER2"]' \
  --new_wasm_hash "$WASM_HASH"

# A pending proposal can be cancelled by any configured signer before execution.
stellar contract invoke --id fantasyxi_escrow --source-account signer2 --network testnet \
  -- cancel_upgrade \
  --caller "$(stellar keys address signer2)" \
  --wasm_hash "$WASM_HASH"
```

`propose_upgrade` rejects an all-zero WASM hash and replaces any older pending
proposal, restarting the timelock. `get_upgrade_governance` exposes the
proposal lifecycle (status, approvals, proposed and executed ledgers), while
`get_upgrade_execution(index)` returns the append-only execution history.

### Treasury fee reserve and withdrawals

The platform fee remains hard-capped at 5% (`MAX_FEE_BPS = 500`). When
`platform_treasury` passed to `settle` (or `settle_with_merkle_root`) equals
the escrow contract address, the net fee is retained and tracked per asset in
`TreasuryReserve`. Fees sent to any external treasury address continue to be
transferred immediately for backward compatibility.

Retained fees can only leave through the multisig treasury workflow:

1. `set_treasury_config(approvals, epoch_duration_ledgers, max_withdrawal_bps)`
   sets the epoch length (default 30 days, capped at 365 days) and the
   percentage of the reserve withdrawable per epoch (default 100%, capped at
   10,000 bps). `set_treasury_epoch_limit` optionally tightens this with an
   absolute per-asset cap.
2. A configured signer calls
   `propose_treasury_withdrawal(caller, proposal_id, destination, asset, amount)`.
   The amount is checked against the tracked reserve, already-encumbered
   proposals and the current epoch cap, then encumbered for 48 hours.
3. Additional configured signers call `approve_treasury_withdrawal(caller, proposal_id)`.
4. Once the timelock has elapsed and the M-of-N threshold is met, a configured
   signer calls `execute_treasury_withdrawal(caller, proposal_id)`. The reserve
   and epoch spend are updated before the token transfer and the proposal is
   marked executed. `cancel_treasury_withdrawal` releases an unexecuted
   proposal's encumbrance.

Views: `get_treasury_config`, `get_treasury_reserve`,
`get_treasury_encumbered`, `get_treasury_epoch`, `get_treasury_epoch_spent`,
`get_treasury_epoch_limit`, and `get_treasury_withdrawal`.

The legacy `propose_fee_withdrawal` / `execute_fee_withdrawal` path remains
available for assets without a tracked reserve, but rejects assets with a
tracked `TreasuryReserve` entry so retained platform fees cannot bypass the
treasury epoch caps or encumbrance accounting.

## Contract interface

`src/lib.rs` is authoritative; this is a summary of the main entry points.

| Function | Who signs | Purpose |
| :--- | :--- | :--- |
| `initialize(admin)` | admin | One-time setup with a single admin |
| `initialize_multisig(signers, threshold)` | every signer | One-time setup with an M-of-N admin set |
| `create_league(creator, league_id, entry_fee, asset)` | creator | Opens an escrow partition for a league |
| `deposit(participant, league_id)` | participant | Transfers the entry fee into escrow |
| `settle(admin, league_id, winners, platform_treasury, platform_fee)` | admin | Pays winners and the platform fee, marks the league `Settled` |
| `refund(admin, league_id, participants)` | admin | Returns entry fees for a cancelled league |
| `cancel_league(caller, league_id)` | admin or league creator | Marks an unsettled league `Cancelled` |
| `claim_refund(participant, league_id)` | participant | Pulls a full refund from a cancelled league |
| `claim_prize(winner, league_id)` | winner | Pulls an allocated prize |
| `pause(admin)` / `unpause(admin)` | admin | Emergency stop for deposits and settlement |
| `propose_upgrade(proposer, new_wasm_hash)` | signer | Opens a 48 hour timelocked upgrade proposal |
| `approve_upgrade(caller, wasm_hash)` | signer | Records an additional upgrade approval |
| `cancel_upgrade(caller, wasm_hash)` | signer | Cancels a pending upgrade before execution |
| `upgrade(approvals, new_wasm_hash)` | M-of-N signers | Replaces contract code after quorum and timelock |
| `set_treasury_config(approvals, epoch_duration_ledgers, max_withdrawal_bps)` | M-of-N signers | Configures treasury epoch and withdrawal cap |
| `set_treasury_epoch_limit(approvals, asset, limit)` / `clear_treasury_epoch_limit` | M-of-N signers | Sets or clears an absolute per-epoch cap |
| `propose_treasury_withdrawal(caller, proposal_id, destination, asset, amount)` | signer | Opens a timelocked fee-reserve withdrawal |
| `approve_treasury_withdrawal(caller, proposal_id)` | signer | Approves a treasury withdrawal |
| `cancel_treasury_withdrawal(caller, proposal_id)` | signer | Cancels a treasury withdrawal and releases its encumbrance |
| `execute_treasury_withdrawal(caller, proposal_id)` | signer with quorum | Transfers an approved treasury withdrawal after 48 hours |
| `get_league`, `get_deposit`, `get_prize_pool`, `is_paused_view`, `get_upgrade_governance`, `get_upgrade_execution`, `get_treasury_reserve`, `get_treasury_withdrawal` | none | Read-only views |

`winners` is a list of `{ winner: Address, amount: i128 }`, passed to the CLI
as JSON:

```bash
--winners '[{"winner":"GA...","amount":"570000000"},{"winner":"GB...","amount":"285000000"}]'
```

Errors are returned as `EscrowError` codes (for example `AlreadyDeposited = 6`,
`PayoutExceedsDeposits = 9`, `NotAuthorized = 10`); see the enum at the top of
`src/lib.rs` for the full list.

## Troubleshooting

| Symptom | Fix |
| :--- | :--- |
| ``error[E0463]: can't find crate for `core` `` when building Wasm | `rustup target add wasm32-unknown-unknown` |
| `couldn't read .../fantasyxi_escrow.wasm` during `cargo test` / `clippy` | Build the release Wasm first (see [Build](#build)) |
| `reference-types not enabled: zero byte expected` in upgrade tests | Run the `wasm-opt --disable-reference-types` step on the Wasm |
| `cargo fmt --check` fails in CI | Run `cargo fmt` and commit the result |
| `stellar: command not found` | Install the Stellar CLI (see [Prerequisites](#prerequisites)) |
| Deploy fails with insufficient balance | Re-fund the account: `stellar keys fund admin --network testnet` |
