# Backup Export DDL Guard: PR #12450 Handoff And Verification

Date: 2026-11-30; closed 2026-12-01. Merged, installed and live-verified (see the Closed section at the end).

## Scope And Source

PR #12450 protects a confirmed Backup export lock with database event triggers.
The follow-up adds isolated functional proof and enforces it in the existing
`manual-ddl-guard-proof.yml` workflow. The original public PR head is
`067546ccfc1724339e4063c0f3c806f207da661c`. Public main
`f1fad4df114c2eb9c2f60082d6a11e607280694f` was integrated normally, preserving
the weekly-payout change and all original PR changes. Ordinary pre-commit
guards, ESLint and Prettier passed on the functional work.

Acceptance: confirm the actual export lock with a separate PostgreSQL session;
prove before-install exposure and after-install DDL/drop rejection, atomic
rollback, temporary-object behavior and release on all tested exit paths;
enforce the retained proof for every shared input; complete applicable local
and hosted checks; protected-merge the same PR in its control-input window;
verify exact migration installation and first real export evidence. No source
SQL correction is justified by the present proof. No production DDL probe,
installed-migration replay, new timer or substitute release route is in scope.

## Fresh Required Reading

The direct policy reader was rerun for the documentation privacy pass at
`2026-11-30T23:39:32.885Z`, policy version 2.9. All four policies were read in
full. Manifest SHA256:
`e7a6cd0c84780e5cc1a6b98450af8fc7387bef94320f8bbe0ea7bf1816a3fb96`.

| Policy             | SHA256                                                             |
| ------------------ | ------------------------------------------------------------------ |
| OWNER-POLICY.md    | `785331f6f437d66efd8654ba05dcd3ee7356c31dca88133dabd73d4fa3aa953f` |
| OPERATING-LAW.md   | `a8bc3c04dce3354ebdd51a89c0b7d715af3344edcc794d33f6b3ad64506961d5` |
| HARDENING.md       | `d5fc451ce5caf6d6b5e64597a13883e1246581678fe53c962339d0a66136993e` |
| REFERENCE-INDEX.md | `adce89c3f838f2f373cd504a00329d53906404d1dd42a647f672af6c16f95555` |

The four policies are under `docs/agent-policy/`. The implementation review
also read `AGENTS.md`, `AGENT-PLAYBOOK.md`,
`.agent/architecture/deploy-paths.md`, full `PUBLISHING.md`, full
`docs/ENGINE-RELEASE-RUNBOOK.md`, full
`docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md`, applicable `CLAUDE.md` deployment,
DDL, incident-ownership and maintenance sections, and the release closeout
instructions. The privacy pass reread the policies, repository entrypoints,
applicable delivery instructions and this checkpoint.

## Cause, Proof And Retained Safeguard

The original incident is recorded in
`docs/changelog/2026-11-30-a-backup-export-is-never-invalidated-by-out-of-band-ddl.md`:
the Club Arena applier waited for an export, but direct governed database
sessions did not. PR #12450 adds a session lock and two database event triggers.
The review found its original proof was a source contract, without an enforced
native two-session test. The follow-up repairs that verification gap in the
existing `manual-ddl-guard-proof.yml` workflow.

Independent review covered the original guard/workflow diff and the three
proof/CI files line by line, and requested a before-install control. The revised
harness now observes the actual holder through `pg_locks` before installing
the guard, proves governed CREATE/ALTER/DROP commits in that state, and then
loads the unchanged production migration before all refusal tests. The revised
29-case proof and CI wiring were reviewed with no remaining issue.

Native PostgreSQL 17.12: **29/29 assertions passed**. The earlier unchanged-PR
execution remains retained as **25/25 passed**; the four added assertions are
the before-install control and its clean exit. The actual workflow shell block
is extracted and executed, including FIFO ownership, bounded confirmation and
EXIT cleanup. The holder is verified idle with no transaction or snapshot.
Refused DDL returns SQLSTATE 55000 and rolls back prior DML in the transaction.
CREATE/ALTER/DROP/COMMENT, postgres membership and a misleading public
`pg_temp_decoy` are covered. Real temporary CREATE/ALTER/index/DROP, GRANT/REVOKE,
ordinary DML, the existing outage reason, internal roles and pg_cron retain
their intended behavior. Success, exit 23 and connection exit release the
lock. The owned cluster stopped successfully.

Reproduction command, with an installed PostgreSQL 17 binary directory and
caller-owned temporary and evidence directories:

```sh
TMPDIR="$PROOF_TMP" python3 -B scripts/ci/test-backup-export-ddl-guard-postgres.py \
  --pg-bin "$PG_BIN" \
  --out "$PROOF_DIR/backup-export-ddl-guard.json"
```

Both retained native reports name these unchanged source SHA256 values:

| Input                                 | SHA256                                                             |
| ------------------------------------- | ------------------------------------------------------------------ |
| Guard migration `20261130132934`      | `5c93abef412d231df6abc210dd15bee964d335022493fc313becf4719d4f38b7` |
| Governance migration `20260910154446` | `1d335a44077a69ecccbd210d280b044a07ff2dda80034c6c4167ca03fdeca7c0` |
| `.github/workflows/backup-engine.yml` | `7a6f5e6ca870eeca649c550539d7429b1ec2941f6fa8bd7b2ecea2843117059d` |

The final proof and enforcement inputs are also unchanged by the documentation
privacy pass:

| Input                                                                       | SHA256                                                             |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `scripts/ci/test-backup-export-ddl-guard-postgres.py`                       | `3c2ead9ab7941f445deb40974f6c346e67e7d78ff43fc28bbb204d143c00fd46` |
| `.github/workflows/manual-ddl-guard-proof.yml`                              | `5ba65fc61c1f9c3f0fe5b6fcfb027faf8ea6b113670732646bdc55233b67370d` |
| `tests/a-backup-export-is-never-invalidated-by-out-of-band-ddl.law.test.ts` | `bbcffaf6e4294600da9ade8352dba77ec1058f8c5186aa1fb47bf52f4e7b58ff` |

The new CI-enforcement law failed first: **1 failed / 4 passed**, because the
existing workflow omitted the guard migration from its path filters. The
original workflow blob is exactly
`3abdf8b3eba6aebec33ded1e4ab158753e2692f2` at the integrated public main and original
PR head; the changed source used for that failing-first run was therefore the
unmodified main workflow. The workflow now names every proof input in both
pull-request and push paths, runs the PG17 proof without a conditional or
continue-on-error, and retains its JSON/logs in the existing artifact.

The six initial release law files passed **346/346** after wiring. The expanded
affected local selection passed **14 files / 3,262 tests** on the final proof
and workflow: the Backup guard, manual-DDL guard, export-wait, runbook,
guard-reader, control-window, no-new-timer, job-token trust, main-only
environment, concurrency, workflow-step budget, superseded-CI, law-registry
and fixed-source-window contracts. The selection used `npx vitest run` with
those fourteen files and an owned temporary directory. Root `npm run typecheck`
passed. Source-binding verification passed all 1,856 pins across 54 binding
files. The guard migration passed `check-migration-n-minus-1-compat.mjs --file`
with zero violations against 3,347 serving source files. Its documented
`--base` form is not accepted by this revision's CLI; the supported `--file`
invocation performed the actual check. Python source compiles. Both root and
server dependency sets now satisfy their lockfiles. The ordinary pre-push
receipt is a separate failed access gate below.

Limit: an unconfirmed export lock still warns and continues, and an undecidable
database guard still allows the command. The existing two schema captures
reject a drifted export. This is proof of confirmed-lock protection under the
tested governance contract; it does not claim universal DDL exclusion, a live
installation, or a production export result.

## Delivery And Remaining Evidence

No remote update, protected merge, workflow dispatch, migration install or
live verification is established by this checkpoint. The full ordinary
pre-push gate remains incomplete: policy verification and 18 policy tests,
10 explicit-access tests, the migration access scan and source bindings
passed, then the maintained trusted-destination check refused the candidate.
Later hook stages did not run. Separately passed checks are not a full gate
pass, and the gate remains unchanged.

The publication candidate must exclude private intermediate documentation from
its ancestry while preserving the original public PR and integrated main
changes. The documentation privacy pass changes only this newly added
checkpoint; the original public PR text, source, test and workflow inputs
remain intact. The PR retains `Lane: release-custody`.

Pending: authenticated normal push and full pre-push; same-PR publication;
exact-head hosted checks; protected merge through the current admitted
release-control route; dispatch/readback of migration `20261130132934` through the existing
merged-migration route, without replay; first real Backup run log confirming
the export lock and its schema evidence; production guard definition/trigger
readback. No production DDL probe is needed.

## Mandatory Closeout Method For Every Handoff

Repeat these six steps and point to
`docs/ops/cutover-fix-verification-and-hardening.md`: (1) independent
line-by-line source and wiring audit; (2) failing-first proof on unmodified
main inputs; (3) all applicable laws/operations tests, including the runbook,
guard-reader, control-window and no-new-timer laws; (4) normal commit and full
pre-push through `scripts/agent-push.sh`; (5) direct first-live-run proof;
(6) record the result in both release hardening documents and this checkpoint.
Keep implemented, tested, merged, installed and live-verified states distinct.

## Closed 2026-12-01

- Merged in the 04:15 Chicago control window as `2a93be5b48f0`.
- Apply Merged Migration run 46624811570 installed `20261130132934` without replay.
- Production readback: `ca_backup_export_refuses_ddl` and `ca_backup_export_refuses_drops` enabled; `smarter_private.fn_ca_backup_export_in_progress()` false when idle; the ledger holds the version once.
- First real export under the lock: Backup run 46628060459, `export lock held: production refuses out-of-band DDL until this step ends` at 11:38:48Z, both schema captures matched, fresh restore at 11:45:28Z, certificate success for `ee91a05a21b5` at 12:22:15Z.
- Not exercised live: a refused out-of-band statement. No production DDL probe was run, by design.
- The first Backup run after the merge (46624797773) did not export: a run on the parent commit had restored the copy at 10:22Z, after the merge time, so the rig-change rule did not fire. The export was proven by a manual `refresh=true` run instead. This gap is recorded under Open Items in `docs/ops/cutover-fix-verification-and-hardening.md`.
