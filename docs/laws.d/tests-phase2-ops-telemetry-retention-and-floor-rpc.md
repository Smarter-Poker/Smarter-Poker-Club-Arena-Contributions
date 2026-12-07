# tests/phase2-ops-telemetry-retention-and-floor-rpc.law.test.ts

Guards bounded operational telemetry retention (`cron.job_run_details` >= 7 days, `ca_horse_fleet_heartbeat` >= 30 days), hot-table fillfactor/autovacuum reloptions, and Law-10.5-safe `fn_ops_cash_floor_telemetry` operator gating.
