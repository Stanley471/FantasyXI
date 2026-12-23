# Load testing: gameweek deadline spikes (Issue #641)

This directory contains a k6 load-test suite that reproduces the read-heavy
traffic surge when a FantasyXI gameweek deadline approaches. It targets the
public API read endpoints and is safe to run repeatedly because it avoids
state-changing requests.

## Tools

- [k6](https://k6.io/) — the load generator. Install it locally (e.g. `brew
  install k6` or the Docker image `grafana/k6`). It is not an npm dependency.

## Running

Smoke run (single VU, 30s) against a local or staging instance:

```bash
k6 run --env STAGE=smoke \
  --env BASE_URL=https://api.fantasyxi.test \
  --env TOKEN="$TOKEN" \
  --env LEAGUE_ID=12 \
  --env SQUAD_ID=34 \
  loadtests/gameweek-deadline.js
```

Full deadline profile (steady background traffic plus a ramping deadline spike):

```bash
k6 run \
  --env BASE_URL=https://api.fantasyxi.test \
  --env TOKEN="$TOKEN" \
  --env LEAGUE_ID=12 \
  --env SQUAD_ID=34 \
  --env SPIKE_RATE=300 \
  loadtests/gameweek-deadline.js
```

Environment variables:

| Variable | Default | Description |
| --- | --- | --- |
| `BASE_URL` | `http://localhost:5000` | API base URL (no `/api/v1` suffix) |
| `TOKEN` | empty | Bearer JWT for authenticated endpoints (`activity`) |
| `LEAGUE_ID` | `1` | League fixture id used by standings/detail/activity |
| `SQUAD_ID` | `1` | Squad fixture id used by valuation |
| `STAGE` | `full` | `smoke` or `full` |
| `SPIKE_RATE` | `200` | Peak arrival rate (requests/s) for the deadline spike |
| `STEADY_RATE` | `20` | Steady arrival rate (requests/s) |
| `P99_BUDGET_MS` | `3000` | p99 latency budget for the full profile |

## What it measures

- `http_errors` — 4xx/5xx/connection-error rate (threshold: < 1%).
- `api_latency_ms` — per-endpoint latency (thresholds: p95 < 1200ms, p99 < 3000ms
  in the full profile; a looser smoke budget for the smoke stage).
- Per-endpoint checks ensure the expected JSON responses are returned.

The script targets read-only endpoints:

- `GET /api/v1/leagues/:id`
- `GET /api/v1/leagues/:id/standings`
- `GET /api/v1/leagues/:leagueId/activity` (authenticated)
- `GET /api/v1/squads/:id/value`

## Continuous load testing

The suite is wired to a manual/scheduled GitHub Actions workflow
(`.github/workflows/load-tests.yml`) that runs the smoke profile against a
configured `BASE_URL` and secrets. Store `LOAD_TEST_BASE_URL`, `LOAD_TEST_TOKEN`,
`LOAD_TEST_LEAGUE_ID` and `LOAD_TEST_SQUAD_ID` as repository/environment
secrets or variables before enabling the schedule.

## Validating the script

The load script is meta-tested so accidental edits cannot silently remove the
scenarios, thresholds or checks:

```bash
node --test loadtests/gameweek-deadline.test.js
```

When `k6` is on `PATH` the test also runs `k6 inspect` and asserts the
scenarios and thresholds survive parsing.