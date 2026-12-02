# 2026-12-02: Drain stranded newer migrations after a head-of-queue fix

## Root cause (incidents `13ba4d28` and `c1b92486`)

On 2026-12-02, ordinary migration `20261202013927` (#12519) merged at 04:11 UTC (94 minutes before the 23:45 America/Chicago nightly freeze) and failed behind head-of-queue migration `20261202003500`. When PR #12528 fixed and installed `20261202003500`, `20261202003510`, and `20261202003520` by 05:06 UTC (39 minutes before the nightly freeze), nothing drained the stranded newer migration `20261202013927` behind them. It crossed into the nightly freeze, was refused at 07:12 UTC, and forced Backup certification to defer the cutover candidate.

## Hard-coded fix and hardening

- `scripts/ci/install-older-merged-first.mjs`: added `utcVersionAt`, `pendingNewerDrainFiles`, `drainNewerBlocked`, and the `--drain-newer` CLI mode to drain stranded newer ordinary migrations in ascending version order after an earlier migration installs cleanly.
  - Never drains inside the 23:45-04:15 America/Chicago nightly schema freeze without an explicit `--release-freeze-override`.
  - Inside a three-hourly deferral window, drains only pre-deferral stranded ordinary migrations (`version < deferralStartVersion`).
  - Respects `MAX_OLDER`, `declaresMaintenanceWindow`, `supersededBy`, and stops immediately on the first refusal or unknown outcome.
- `.github/workflows/apply-merged-migration.yml`: invokes `node scripts/ci/install-older-merged-first.mjs --drain-newer` right after `apply-recorded-migration.mjs` exits `0` on non-dry-run ordinary installs (`${#recovery_args[@]} -eq 0`), propagating any non-zero exit code.
- `scripts/ci/fixtures/cash-link-union-proof-index/source-binding.json`: restamped the `.github/workflows/apply-merged-migration.yml` pin with an audit record (`drainNewerAfterHeadOfQueueFix20261202`).
- `scripts/guard-merged-branch.sh`: when `gh api graphql` returns empty behind an HTTPS proxy injecting `NODE_EXTRA_CA_CERTS` (macOS Go `crypto/x509` ignores `SSL_CERT_FILE`), queries the exact same GraphQL endpoint through the proxy via `node` `fetch` using `gh auth token` over stdin, preserving fail-closed repository identity and merged/closed branch checks.
- `tests/an-older-merged-migration-installs-first.law.test.ts`: added Dec 2 incident replay, nightly freeze refusal, three-hourly deferral boundary, and workflow wiring regression tests.
