import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const dashboardsDir = join(here, "grafana/dashboards");

const KNOWN_METRICS = [
  "http_requests_total",
  "http_errors_total",
  "http_request_duration_ms",
  "db_query_duration_ms",
  "db_slow_queries_total",
  "db_connection_pool_size",
  "db_connection_pool_capacity",
  "db_queries_total",
  "app_uptime_seconds",
  "app_version_info",
  "redis_connections_active",
  "bull_queue_depth",
  "bull_queue_processing",
  "bull_job_duration_ms",
  "stellar_ledger_capacity_usage",
  "stellar_ledger_telemetry_errors_total",
];

function readJson(name) {
  const path = join(dashboardsDir, name);
  assert.ok(existsSync(path), `${name} exists`);
  return JSON.parse(readFileSync(path, "utf8"));
}

function metricNamesIn(expr) {
  return KNOWN_METRICS.filter((metric) => expr.includes(metric));
}

test("API dashboard is valid and references known metrics", () => {
  const dashboard = readJson("fantasyxi-api.json");
  assert.equal(dashboard.uid, "fantasyxi-api");
  assert.ok(dashboard.panels.length >= 6, "has multiple panels");
  const exprs = dashboard.panels.flatMap((panel) => (panel.targets ?? []).map((target) => target.expr ?? ""));
  assert.ok(exprs.some((expr) => expr.includes("http_request_duration_ms")), "has latency panel");
  assert.ok(exprs.some((expr) => expr.includes("http_requests_total")), "has request rate panel");
  for (const expr of exprs) {
    assert.ok(metricNamesIn(expr).length > 0, `panel references a known metric: ${expr}`);
  }
});

test("queue dashboard is valid and references known metrics", () => {
  const dashboard = readJson("fantasyxi-queues.json");
  assert.equal(dashboard.uid, "fantasyxi-queues");
  assert.ok(dashboard.panels.length >= 4, "has multiple panels");
  const exprs = dashboard.panels.flatMap((panel) => (panel.targets ?? []).map((target) => target.expr ?? ""));
  assert.ok(exprs.some((expr) => expr.includes("bull_queue_depth")), "has queue depth panel");
  assert.ok(exprs.some((expr) => expr.includes("bull_job_duration_ms")), "has job duration panel");
  for (const expr of exprs) {
    assert.ok(metricNamesIn(expr).length > 0, `panel references a known metric: ${expr}`);
  }
});

test("provisioning and Prometheus scrape config reference the dashboards and metrics endpoint", () => {
  const provisioning = readFileSync(join(here, "grafana/provisioning/dashboards/fantasyxi.yaml"), "utf8");
  assert.match(provisioning, /type: file/);
  assert.match(provisioning, /path: \/var\/lib\/grafana\/dashboards/);
  assert.ok(existsSync(join(dashboardsDir, "fantasyxi-api.json")));
  assert.ok(existsSync(join(dashboardsDir, "fantasyxi-queues.json")));
  const datasources = readFileSync(join(here, "grafana/provisioning/datasources/prometheus.yaml"), "utf8");
  assert.match(datasources, /uid: prometheus/);
  const prometheus = readFileSync(join(here, "prometheus/prometheus.yml"), "utf8");
  assert.match(prometheus, /job_name: fantasyxi-api/);
  assert.match(prometheus, /metrics_path: \/metrics/);
});