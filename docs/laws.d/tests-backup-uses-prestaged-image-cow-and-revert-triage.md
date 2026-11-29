# tests/backup-uses-prestaged-image-cow-and-revert-triage.law.test.ts

Pins `.github/workflows/backup-engine.yml` release-control wirings for (1) fail-open GHCR pre-staged image digest pass-through (`PRESTAGED_IMAGE_REF`) validated against exact candidate `$SHA`, (2) `BACKUP_COW_SNAPSHOT=1` propagation to `standby-engine restore`/`seed` and `standby-engine certify`, and (3) bounded, strictly read-only `scripts/release/draft-revert-bad-commit.py --min-failures 2 --dry-run` culprit triage into `$GITHUB_STEP_SUMMARY` exclusively on deterministic `failure` verdicts.
