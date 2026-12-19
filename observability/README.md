# Observability: Grafana dashboards and Prometheus scrapes (Issue #643)

The backend already exposes Prometheus text metrics on `GET /metrics` (protected
by a service key). This directory ships Grafana dashboards, provisioning, and a
Prometheus scrape configuration for the API and queue/worker metrics.

## Layout

```
observability/
  grafana/
    dashboards/
      fantasyxi-api.json      # request rate/error ratio, latency, DB pool/queries, uptime
      fantasyxi-queues.json   # Bull queue depth/in-flight, job duration, ledger health
    provisioning/
      dashboards/fantasyxi.yaml
      datasources/prometheus.yaml
  prometheus/prometheus.yml
  dashboards.test.js
```

## Metrics used

The dashboards reference the metric names registered by the backend:

- HTTP: `http_requests_total`, `http_errors_total`,
  `http_request_duration_ms` (histogram; use `_bucket`/`_sum`/`_count`).
- Database: `db_query_duration_ms`, `db_slow_queries_total`,
  `db_connection_pool_size`, `db_connection_pool_capacity`, `db_queries_total`.
- Queue (Bull/pg-boss): `bull_queue_depth`, `bull_queue_processing`,
  `bull_job_duration_ms` (histogram).
- Process: `app_uptime_seconds`, `app_version_info`, `redis_connections_active`.
- Stellar ledger: `stellar_ledger_capacity_usage`,
  `stellar_ledger_telemetry_errors_total`.

## Grafana provisioning

Place the Grafana root at this directory's `grafana/` folder (or point the
provider `path` at it) so the dashboards and the Prometheus datasource are
provisioned on start. The datasource uid `prometheus` matches the dashboards.

## Prometheus scrape

`prometheus/prometheus.yml` scrapes the API and worker `/metrics` endpoints with
a Bearer service key loaded from
`/etc/prometheus/secrets/fantasyxi_metrics_key`. If your deployment uses a raw
`X-Service-Key` header instead, front the endpoint with a tiny reverse proxy that
adds it, or set the header via your scrape proxy — Prometheus's static
`authorization` only sends a Bearer credential.

## Testing

The dashboards are meta-tested so panel expressions keep referencing real metric
names and the provisioning/scrape config stays wired up:

```bash
npm --prefix observability test
# or: node --test observability/dashboards.test.js
```

When `k6`/Prometheus/Grafana are available, the usual next step is to run the
load tests (see `loadtests/`) against a staging environment and confirm the
dashboards show the expected latency/depth shifts during the deadline spike.