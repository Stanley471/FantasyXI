// k6 load test for FantasyXI gameweek deadline spikes (Issue #641).
//
// Runs a configurable load profile against the read-heavy surfaces that surge
// when a gameweek deadline approaches: league standings, league detail, the
// post-deadline activity feed, and squad valuations. State-changing endpoints
// are intentionally avoided so the load test is safe to run repeatedly.
//
// Usage:
//   k6 run loadtests/gameweek-deadline.js
//   k6 run --env STAGE=smoke --env BASE_URL=https://staging.fantasyxi.test \
//     --env TOKEN=$TOKEN --env LEAGUE_ID=12 --env SQUAD_ID=34 \
//     loadtests/gameweek-deadline.js
//
// Required for authenticated endpoints: TOKEN (bearer JWT). LEAGUE_ID and
// SQUAD_ID default to 1 and should point at fixtures that exist in the target
// environment. BASE_URL defaults to http://localhost:5000.

import http from "k6/http";
import { check, sleep, group } from "k6";
import { Rate, Trend } from "k6/metrics";

const BASE_URL = (__ENV.BASE_URL || "http://localhost:5000").replace(/\/+$/, "");
const TOKEN = __ENV.TOKEN || "";
const LEAGUE_ID = __ENV.LEAGUE_ID || "1";
const SQUAD_ID = __ENV.SQUAD_ID || "1";
const STAGE = __ENV.STAGE || "full";

const httpErrors = new Rate("http_errors");
const apiLatency = new Trend("api_latency_ms", true);
const deadlineWeight = __ENV.DEADLINE_WEIGHT ? Number(__ENV.DEADLINE_WEIGHT) : 1;

const AUTH_HEADERS = TOKEN
  ? { Authorization: `Bearer ${TOKEN}`, Accept: "application/json" }
  : { Accept: "application/json" };

function url(path) {
  return `${BASE_URL}/api/v1${path}`;
}

function track(response, name) {
  apiLatency.add(response.timings.duration, { endpoint: name });
  httpErrors.add(response.status >= 400 || response.status === 0, { endpoint: name });
  return response;
}

export const options = STAGE === "smoke" ? smokeOptions() : fullOptions();

function smokeOptions() {
  return {
    scenarios: {
      smoke: {
        executor: "constant-vus",
        vus: 1,
        duration: "30s",
      },
    },
    thresholds: {
      http_errors: ["rate<0.01"],
      api_latency_ms: ["p(95)<1500"],
    },
  };
}

function fullOptions() {
  return {
    scenarios: {
      // Steady background read traffic across the deadline window.
      steady: {
        executor: "constant-arrival-rate",
        rate: __ENV.STEADY_RATE ? Number(__ENV.STEADY_RATE) : 20,
        timeUnit: "1s",
        duration: __ENV.STEADY_DURATION || "5m",
        preAllocatedVUs: 50,
        maxVUs: 200,
        exec: "steadyRead",
      },
      // Spike that models the deadline rush: ramp up, hold, ramp down.
      deadlineSpike: {
        executor: "ramping-arrival-rate",
        startRate: 10,
        timeUnit: "1s",
        preAllocatedVUs: 100,
        maxVUs: 800,
        stages: [
          { target: __ENV.SPIKE_RATE ? Number(__ENV.SPIKE_RATE) : 200, duration: __ENV.SPIKE_RAMP_UP || "2m" },
          { target: __ENV.SPIKE_RATE ? Number(__ENV.SPIKE_RATE) : 200, duration: __ENV.SPIKE_HOLD || "5m" },
          { target: 0, duration: __ENV.SPIKE_RAMP_DOWN || "2m" },
        ],
        exec: "deadlineRead",
        startTime: "0s",
      },
    },
    thresholds: {
      http_errors: [`rate<${deadlineWeight * 0.01}`],
      api_latency_ms: [
        "p(95)<1200",
        `p(99)<${__ENV.P99_BUDGET_MS || 3000}`,
      ],
      "http_errors{endpoint:standings}": ["rate<0.02"],
    },
    summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max"],
  };
}

export function setup() {
  const health = track(http.get(`${BASE_URL}/health`), "health");
  if (health.status !== 200) {
    throw new Error(`Service health check failed with status ${health.status}`);
  }
  return { baseUrl: BASE_URL };
}

export function steadyRead() {
  group("steady reads", () => {
    readLeagueDetail();
    readStandings();
    sleep(1);
  });
}

export function deadlineRead() {
  group("deadline reads", () => {
    readStandings();
    readLeagueDetail();
    readActivity();
    readSquadValue();
    sleep(0.5);
  });
}

export default function () {
  deadlineRead();
}

function readLeagueDetail() {
  const res = track(http.get(url(`/leagues/${LEAGUE_ID}`), { headers: AUTH_HEADERS }), "league-detail");
  check(res, {
    "league detail 200": (r) => r.status === 200,
    "league detail json": (r) => r.status !== 200 || r.headers["Content-Type"]?.includes("application/json"),
  });
}

function readStandings() {
  const res = track(http.get(url(`/leagues/${LEAGUE_ID}/standings`), { headers: AUTH_HEADERS }), "standings");
  check(res, {
    "standings 200": (r) => r.status === 200,
    "standings json": (r) => r.status !== 200 || r.headers["Content-Type"]?.includes("application/json"),
  });
}

function readActivity() {
  if (!TOKEN) return;
  const res = track(http.get(url(`/leagues/${LEAGUE_ID}/activity`), { headers: AUTH_HEADERS }), "activity");
  check(res, {
    "activity 200": (r) => r.status === 200,
  });
}

function readSquadValue() {
  const res = track(http.get(url(`/squads/${SQUAD_ID}/value`), { headers: AUTH_HEADERS }), "squad-value");
  check(res, {
    "squad value 200": (r) => r.status === 200,
  });
}