# tests/world-hub-web-pause-probe.law.test.ts

`server/scripts/collect-monitoring-health.sh` must probe `https://smarter.poker/api/health` independently into `smarter_poker_web_health.prom` before the database snapshot, flagging HTTP 402 / `x-vercel-error: DEPLOYMENT_DISABLED` via `smarter_poker_web_deployment_paused 1` and failing closed (`collect_ok 0`, no fake `0`) on network failure, while `PagerDeliveryFailing` explicitly documents HTTP 402 Vercel billing pauses (2026-12-02, incident `e00ab6af`).
