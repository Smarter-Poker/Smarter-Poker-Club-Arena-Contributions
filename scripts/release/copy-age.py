#!/usr/bin/env python3
"""A STALE COPY IS NEVER REHEARSED (2026-12-01).

Backup runs 46305666542 (2026-11-29 20:19Z) and 46598193842 (2026-12-01
07:26Z) each refused a healthy build with from_never_dealt: the engine came up
live on the Backup copy in about 35 s and then committed no hand in the 300 s
it is allowed. Both reused a copy of production taken hours earlier (about 4 h
and 15 h). Every certification on a copy under 90 minutes old dealt in 1 to
72 s (29 swap trials), and each refused build passed on the fresh copy the next
run restored. A room copied hours ago is not the room production hands over.

Called by backup-engine.yml's `due` step AFTER the standing-success hand-back,
so a run that certifies nothing never exports production:

    copy-age.py <due> <restoredAt> <freeze_baseline>

Prints the `due` value to use. It turns `false` into `true` only when the copy
is older than MAX_AGE_SECONDS; a freeze baseline keeps its frozen copy, and an
unreadable or future restore time changes nothing (CLAUDE.md 10.86). It reads
no network, writes nothing but the job summary, and never fails the step.
"""
import os
import sys
import time
from datetime import datetime, timezone

MAX_AGE_SECONDS = 5400


def decide(due, stamp, freeze, now):
    """Return (due, message). message is None when nothing changed."""
    if due != "false" or freeze == "1":
        return due, None
    try:
        restored = datetime.strptime(stamp, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp()
    except (TypeError, ValueError):
        return due, None
    age = now - restored
    if restored <= 0 or age <= MAX_AGE_SECONDS:
        return due, None
    return "true", (
        f"STALE COPY: this copy of production was restored at {stamp}, {int(age // 60)} minutes ago "
        f"(limit {MAX_AGE_SECONDS // 60}); restoring a fresh copy so the build is rehearsed against "
        "the room production holds now."
    )


def main(argv):
    due = argv[1] if len(argv) > 1 else ""
    try:
        result, message = decide(due, argv[2] if len(argv) > 2 else "", argv[3] if len(argv) > 3 else "", time.time())
        if message:
            print(message, file=sys.stderr)
            summary = os.environ.get("GITHUB_STEP_SUMMARY")
            if summary:
                with open(summary, "a", encoding="utf-8") as handle:
                    handle.write(f"### Backup Engine\n\n- STALE COPY (restored {argv[2]}): fresh restore forced before certifying.\n")
        print(result)
    except Exception as error:  # the step's own value stands on any doubt
        print(f"copy-age could not decide ({error}); the copy decision is unchanged", file=sys.stderr)
        print(due)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
