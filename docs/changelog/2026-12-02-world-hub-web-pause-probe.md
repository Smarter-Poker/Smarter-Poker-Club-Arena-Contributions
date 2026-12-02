# 2026-12-02: Add independent World Hub HTTP 402 pause probe and PagerDeliveryFailing hardening

## Root cause (incident `e00ab6af` `PagerDeliveryFailing`)

On 2026-12-02 from 09:01 to 16:51 UTC (03:01 to 10:51 America/Chicago), Vercel soft-blocked `smarter.poker` with HTTP 402 (`x-vercel-error: DEPLOYMENT_DISABLED`) for an unpaid invoice. Because Alertmanager's `codex-inbox` webhook posts to `https://smarter.poker/api/internal/alertmanager-page`, every webhook delivery failed with HTTP 402 (71 failures in 15 minutes), raising `PagerDeliveryFailing` with no direct signal explaining that `smarter.poker` itself was paused by Vercel billing.

## Hard-coded fix and hardening (PR 1 of 2: collector producer)

- `server/scripts/collect-monitoring-health.sh`: added a bounded (10s), fail-closed probe of `${WORLD_HUB_HEALTH_URL:-https://smarter.poker/api/health}` executed independently into `$TEXTFILE_DIR/smarter_poker_web_health.prom` before the Supabase DB snapshot, emitting:
  - `smarter_poker_web_http_status`
  - `smarter_poker_web_deployment_paused` (`1` on HTTP 402 or `x-vercel-error: DEPLOYMENT_DISABLED|DEPLOYMENT_PAUSED`, `0` otherwise)
  - `smarter_poker_web_health_collect_ok` (`0` on curl transport failure, never silently fabricating `0` paused)
  - `smarter_poker_web_health_collected_timestamp_seconds`
- `infra/monitoring/alert-rules.yml`: updated `PagerDeliveryFailing` description to explicitly document HTTP 402 (`x-vercel-error: DEPLOYMENT_DISABLED`, Vercel billing pause at `https://vercel.com/smarter-poker/~/settings/invoices`) alongside 401/403 and 503.
- `tests/world-hub-web-pause-probe.law.test.ts` and `docs/laws.d/tests-world-hub-web-pause-probe.md`: execute `collect-monitoring-health.sh` against real local HTTP fixtures (HTTP 200 healthy, HTTP 402 `DEPLOYMENT_DISABLED`, HTTP 503 `DEPLOYMENT_PAUSED`, and connection refused) to verify all metrics and fail-closed behavior.

Follow-up PR 2 adds the `WorldHubDeploymentPaused` critical alert rule once `deploy-monitoring.yml` installs this collector on `engine-01` and Prometheus scrapes live `smarter_poker_web_deployment_paused` series (preserving `check-alert-rules-match.mjs` live-series validation).
