# tests/a-table-only-the-engine-read-is-not-published.law.test.ts

`cash_cluster_events` stays out of the `supabase_realtime` publication (its only reader is the engine, over the `engine:change-feed` broadcast), no browser code subscribes to it, and the engine's `postgres_changes` fallback opens only behind the runtime setting `lightning.operatorEventsDatabaseFallback`, compiled off.
