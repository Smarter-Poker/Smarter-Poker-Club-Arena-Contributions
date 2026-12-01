#!/usr/bin/env python3
"""Is this Backup copy fit to rehearse a build on?

Called twice by backup-engine.yml's `due` step. Each call prints the `due`
value to use; it can only turn `false` into `true`. A freeze baseline keeps its
frozen copy, anything unreadable changes nothing (CLAUDE.md 10.86), and the
step keeps its own value if this script cannot run. It reads the checkout's
git history and nothing else; it writes only the job summary.

    copy-age.py rig <due> <restoredAt> <freeze> <control> <workflow_sha> <restored_by>

A RIG CHANGE IS CERTIFIED ON A FRESH COPY (2026-11-29, 2026-12-01). Called
ABOVE the standing-success hand-back: a certificate earned on the old rig does
not prove the new one. #12405 changed what a restore does at 10:12 Chicago on
2026-11-29; its own certification reused the copy restored at 04:26, and the
changed restore first ran at 14:42 on the only build that could ship at 16:00.
Rule 1 (time): the newest commit under `control` that touches server/standby
or the Backup workflow is newer than the copy. Rule 2 (identity, 2026-12-01):
twice that day (10:22Z after #12450, 13:17Z after #12462) a run on the PARENT
commit restored the copy minutes after the rig change merged, so the copy's
time was newer than the change although the changed export step had never
run; #12450's lock was first exercised 83 minutes later by a hand-dispatched
run. The restore now records the commit whose run performed it
(/var/lib/club-arena-standby/restored-by), and the copy is restored again when
the newest commit touching the Backup workflow is not an ancestor of it. A
run on an older commit therefore never undoes a newer restore.

    copy-age.py age <due> <restoredAt> <freeze>

A STALE COPY IS NEVER REHEARSED (2026-12-01). Called BELOW the hand-back, so
a run that certifies nothing never exports production. Backup runs
46305666542 and 46598193842 each refused a healthy build with
from_never_dealt after reusing a copy about 4 h and 15 h old; every
certification on a copy under 90 minutes old dealt in 1 to 72 s.
"""
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timezone

MAX_AGE_SECONDS = 5400
RIG_PATHS = ("server/standby", ".github/workflows/backup-engine.yml")
WORKFLOW = ".github/workflows/backup-engine.yml"
SHA = re.compile(r"[0-9a-f]{40}")


def restored_epoch(stamp):
    try:
        value = datetime.strptime(stamp, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp()
    except (TypeError, ValueError):
        return None
    return value if value > 0 else None


def git(*args):
    return subprocess.run(["git", "--no-replace-objects", *args], capture_output=True, text=True, timeout=30)


def iso(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def decide_age(due, stamp, freeze, now):
    """Return (due, message, summary); message is None when nothing changed."""
    restored = restored_epoch(stamp)
    if due != "false" or freeze == "1" or restored is None or now - restored <= MAX_AGE_SECONDS:
        return due, None, None
    return "true", (
        f"STALE COPY: this copy of production was restored at {stamp}, {int((now - restored) // 60)} minutes ago "
        f"(limit {MAX_AGE_SECONDS // 60}); restoring a fresh copy so the build is rehearsed against "
        "the room production holds now."
    ), f"STALE COPY (restored {stamp}): fresh restore forced before certifying."


def decide_rig(due, stamp, freeze, control, workflow_sha, restored_by):
    restored = restored_epoch(stamp)
    if due != "false" or freeze == "1" or restored is None:
        return due, None, None
    if SHA.fullmatch(control or ""):
        changed = git("log", "-1", "--format=%ct", control, "--", *RIG_PATHS)
        if changed.returncode == 0 and changed.stdout.strip().isdigit() and int(changed.stdout.strip()) > restored:
            return "true", (
                f"RIG CHANGED: the Backup rig (server/standby or backup-engine.yml) changed at "
                f"{iso(int(changed.stdout.strip()))}, after this copy was restored ({stamp}); restoring a fresh copy "
                "so the changed rig is proven before it judges a build."
            ), f"RIG CHANGED after the copy was restored ({stamp}): fresh restore forced."
    if SHA.fullmatch(workflow_sha or "") and SHA.fullmatch(restored_by or ""):
        newest = git("log", "-1", "--format=%H", workflow_sha, "--", WORKFLOW)
        change = newest.stdout.strip()
        if newest.returncode == 0 and SHA.fullmatch(change):
            ancestor = git("merge-base", "--is-ancestor", change, restored_by)
            if ancestor.returncode == 1:
                return "true", (
                    f"RIG CHANGED: this copy was restored by a run of {restored_by[:12]}, which does not carry the "
                    f"Backup workflow change {change[:12]}; restoring a fresh copy so the changed export is proven "
                    "before it judges a build."
                ), f"RIG CHANGED: the copy was restored by `{restored_by[:12]}`, before workflow change `{change[:12]}`: fresh restore forced."
    return due, None, None


def main(argv):
    mode = argv[1] if len(argv) > 1 else ""
    due = argv[2] if len(argv) > 2 else ""
    args = (argv[3:] + [""] * 5)[:5]
    try:
        if mode == "age":
            result, message, summary = decide_age(due, args[0], args[1], time.time())
        elif mode == "rig":
            result, message, summary = decide_rig(due, *args)
        else:
            raise ValueError(f"unknown mode {mode!r}")
        if message:
            print(message, file=sys.stderr)
            path = os.environ.get("GITHUB_STEP_SUMMARY")
            if path:
                with open(path, "a", encoding="utf-8") as handle:
                    handle.write(f"### Backup Engine\n\n- {summary}\n")
        print(result)
    except Exception as error:  # the step's own value stands on any doubt
        print(f"copy-age could not decide ({error}); the copy decision is unchanged", file=sys.stderr)
        print(due)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
