# A sandboxed release unit writes only inside its sandbox (incident b5780288)

**Date:** 2026-12-03
**Incident:** `b5780288-25f5-402c-aff5-b28be1993753`, `EngineReleaseFailed` (critical), inbox event 452729
**Run:** `auto-deploy-hetzner.yml` 47174687783 attempt 1 (run key `47174687783-1`), target `12a4d95e`, the 13:00 America/Chicago cycle

## What happened

At 18:34:42 UTC the durable intake for the 13:00 Chicago cutover died before it handed off to the release unit:

```
install: cannot change permissions of '/etc/systemd/journald.conf.d': No such file or directory
[engine-release-intake] FATAL: control-generation installation failed permanently (status 1)
[observe-engine-release] FATAL: durable release intake failed (result=exit-code status=1)
```

The workflow recorded `release_result=failed:observe` and raised `EngineReleaseFailed`. The directory was created on engine-01 by hand at 12:37 Chicago and the failed job re-run: attempt 2 sealed at 19:01 UTC and the episode resolved at 19:04.

## Root cause

#12620 (merged 07:12 Chicago the same day) added `install -d -m 0755 /etc/systemd/journald.conf.d` to `server/scripts/install-engine-supervisor.sh`. That installer does not run as plain root. It runs inside the frozen `club-arena-engine-intake-v1@.service` unit, which sets `ProtectSystem=full` with `ReadWritePaths=/var/lib/club-arena /var/lock /usr/local/lib/club-arena /etc/systemd/system /run`. Under `full`, `/etc` is read-only except those paths, so `mkdir` was refused and coreutils reported the follow-up `chmod` failing with ENOENT. The 13:00 cycle was the first release whose control generation carried that line.

Two things kept CI green:

1. Every test that covered the change asserted the line was **present** in the installer (`cutover-release-controls-hardening.law.test.ts` Bug 1A, `frozen-host-protocol-boundaries.test.py`). None of them knew which sandbox the line runs in.
2. The release v1 hygiene drop-in binds the directory as `-/etc/systemd/journald.conf.d`. systemd silently skips a `-` path that does not exist, so on a host without it `retain-engine-images.sh` has only ever logged a WARN and the 1 GB journald cap was never installed.

## The fix (two changes, both on main)

1. **#12632 (another lane, merged 19:20 UTC)** made the installer's attempt best-effort. An existing directory is left alone, one it can create is created, and one the sandbox refuses is reported with a WARN and skipped. That stops the release failing.
2. **This change** closes what #12632 leaves open. On a host without the directory, the sandboxed installer can never create it, and the release v1 bind is `-`-prefixed, so `retain-engine-images.sh` would WARN-skip the 1 GB journald cap on that host for good, with the warning going to a stderr nobody reads. `server/scripts/install-engine-intake.sh` now provisions `/etc/systemd/journald.conf.d`. It is the step that runs as root over SSH, outside every sandbox, before the intake unit can start, and the line sits after the frozen unit text, so the intake v1 unit bytes are unchanged. With it, #12632's guard always takes its "already exists" branch.
3. `docs/ENGINE-RELEASE-RUNBOOK.md` says which script provisions the directory.

## Hardening

`tests/a-sandboxed-release-unit-writes-only-inside-its-sandbox.law.test.ts`, with `tests/helpers/sandboxWriteScan.mjs`:

- reads `ProtectSystem` and `ReadWritePaths` from the real intake v1 unit text and the release v1 unit plus its hygiene drop-in;
- resolves every write (`install`, `mkdir`, `mv`, `ln`, `cp`, `touch`, `chmod`, `chown`, `rm`, `tee`, redirections) in every script each unit runs, including variable targets with their defaults, and refuses any write onto a read-only path;
- counts a `-` path as writable only when `install-engine-intake.sh` provisions it before the request is written;
- treats a write that is an `if` condition or is followed by `||` as best-effort (it cannot abort a `set -e` script), and pins that rule with six probe cases, so #12632's guarded attempt passes and the bare line from #12620 does not;
- checks the scan is not vacuous (it must resolve the installer's known writes and refuse the exact line from run 47174687783-1).

Measured: on #12620's source the law refuses `install-engine-supervisor.sh: /etc/systemd/journald.conf.d`; on #12632 alone it fails the provisioning check (the `-` bind is never provisioned); with this change it is clean across all seven scripts (intake: installer, intake, launcher; release: wrapper, transaction, recover, retention).

## Sweep for similar issues

- Every other unguarded write in the seven release-path scripts lands on a writable path in its unit. The scan found no second offender.
- Coordination: this incident was claimed (19:13 UTC, this session) before #12632 merged; #12632's lane did not hold a claim. The two changes are complementary, and nothing in #12632 is reverted.
- The legacy sealed reconciliation unit (`ProtectSystem=strict`) writes only through its Python installer, which runs unsandboxed.
- The only other `EngineReleaseFailed` in the last ten days (2026-11-25, a prepare-stage Docker error) was already closed. The 2026-12-02 15:31 UTC run sealed and then failed spectator observation and certification. #12548 and #12620 fixed that, and it passed in the five cycles since.
