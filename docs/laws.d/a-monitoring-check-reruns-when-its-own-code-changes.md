# tests/a-monitoring-check-reruns-when-its-own-code-changes.law.test.ts

Incident 83b9f2a0 (2026-12-03): `deploy-monitoring.yml` ran `check-runbook-links.mjs` without listing it in its push `paths`, so the checker's own fix merged and the check never ran; every repo script the workflow runs, and every local module those scripts import, must be in its push `paths`.
