# A Changed Export Step Is Proven On Its First Run

Date: 2026-12-01. Lane: release-custody. Source `scripts/release/copy-age.py` (mode `rig`) and `.github/workflows/backup-engine.yml` (job `refresh`, steps `due` and "Ship to the standby host and restore"); law `tests/a-held-migration-does-not-block-the-commit-below-it.law.test.ts`.

## What Happened

The rule from 2026-11-29 restores the Backup copy when the rig (server/standby or the Backup workflow) changed after the copy was restored. It compared two times. Twice on 2026-12-01 a run on the parent commit restored the copy minutes after a rig change merged:

| Rig change | Merged (UTC) | Copy restored by a parent-commit run | Result                                                               |
| ---------- | ------------ | ------------------------------------ | -------------------------------------------------------------------- |
| `#12450`   | 10:15        | 10:22                                | The new export lock did not run until a hand-dispatched run at 11:38 |
| `#12462`   | 13:10        | 13:17                                | The copy read as newer than the change                               |

A restore always installs main's standby script, so only the workflow's own export step can go unproven this way. That is the step `#12450` changed.

## The Fix

- The restore step records the commit whose run restored the copy (`/var/lib/club-arena-standby/restored-by`), after the restore and seed succeed.
- `copy-age.py rig` keeps the time rule and adds an identity rule: the copy is restored again when the newest commit that touches the Backup workflow is not an ancestor of the recorded commit. A run on an older commit therefore never undoes a newer restore. No record, a malformed record or an unknown commit changes nothing.
- The time rule moved out of the `due` step into the same script, which takes that step from 18,873 to about 17,860 of its 18,900 characters.

## Hardening

The law runs the real `due` step: restored by the parent commit is restored again; restored by the change or anything after it is reused; an older run never undoes a newer restore; an empty, malformed or unknown record is left alone; the call sits above the standing-success hand-back and appears once; the restore step is the only writer of the record and writes it after the seed.

## Limit

The first run after this change merges finds no record on the host, so it falls back to the time rule. The identity rule takes effect from the first restore that writes the record.

## Method For The Next Agent

Follow `docs/ops/cutover-fix-verification-and-hardening.md`: audit the wiring line by line, prove the failure first on unmodified main, run the affected laws and operations tests, push through `scripts/agent-push.sh`, prove it on the first live run, and record the result. Keep implemented, tested, merged and live-verified apart.
