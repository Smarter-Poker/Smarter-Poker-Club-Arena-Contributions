# tests/a-hud-load-budget-runs-alone-before-engine-qualification.law.test.ts

Release qualification and required pull-request CI run the unchanged six-case HUD CPU and payload benchmark once, in its own process before shard 8, retain all eight shared shards, and fail immediately if the isolated benchmark fails.
