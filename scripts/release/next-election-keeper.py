#!/usr/bin/env python3
"""A quiet cycle still starts the next one (2026-12-07).

A cycle is prepared only by the Stage run that claims it inside its election
window, and a Stage run exists only when something creates one there: a push
to main, a delivered schedule, the completion of a Backup a person or the
estate App started, or the operator's dispatch from the owner's Mac.

After a cycle, the Backup that is meant to be that event ends too early when
there is nothing to certify:

  next election window   = [next start - 130m, next start - 30m)
                         = [start + 50m, start + 150m) on an ordinary day
  "Backup after seal"    with nothing ahead of the sealed build ends near
                         start + 7m
  "Backup after keep-serving" that plans nothing ends near start + 26m

Both end before the window opens, so they elect nothing
(docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md, "What is still open", 2026-11-27).
GitHub delivers about four of this workflow's 96 scheduled runs a day, so a
stretch with no push relied on one machine: the cron on the owner's Mac.

On 2026-12-07 that Mac was off from 00:41 to 10:09 Chicago. Nothing merged
between 04:26 and the 10:00 cutoff, the 07:00 cycle's post-seal Backup had
ended before 07:50, no schedule was delivered, and the 10:00 cycle had no
owner.

The cycle's own Stage run therefore holds ONCE, until two minutes after the
next election window opens, and looks. When no Stage run can own the next
cycle yet, and no Backup whose completion would elect is still running, it
starts ONE Backup of main as the estate App, titled
"Backup after keep-serving <cycle>". That run plans nothing and ends in about
a minute (or certifies main's newest build if one is waiting), and its
completion is the event the election already admits, under the run title
"Automatic Backup daily reservation". No trigger, timer, election rule or
reader changes: every cycle that has an owner now gives the next cycle one.

The estate App is trusted like a person when it cites no intent
(.github/workflows/backup-engine.yml, refresh and certify), so no intent is
recorded. Without an App token nothing is sent: a job-token run raises no
workflow_run event, so it could not elect, and the Mac cron stays in place.

This script only decides. It never dispatches anything itself.

  plan    --cycle YYYY-MM-DD[THH] --policy maintenanceSchedulePolicy.json [--now EPOCH]
          prints wait=<seconds> target=<epoch> next=<cycle> open=<epoch>
          cutoff=<epoch>, or hold=false reason=<text> when the next window
          does not open within MAX_WAIT_MINUTES (the daily policy) or is
          already closing
  decide  --cycle C --policy P --stage-runs FILE --backup-runs FILE [--now EPOCH]
          FILE is GitHub's run list JSON ({"workflow_runs": [...]}); a file
          that is missing, empty or malformed is "could not tell"
          prints send=true|false and reason=<text>
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
import time
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent


def _load(name: str, filename: str):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# One schedule and one election rule: the look-back's own
# (scripts/release/cycle-without-outcome.py), not a second copy.
ELECTION = _load('cycle_without_outcome', 'cycle-without-outcome.py')

CYCLE = re.compile(r'^(\d{4}-\d{2}-\d{2})(?:T(\d{2}))?$')
# Two minutes after the window opens: a run this hold creates is created
# inside the window by GitHub's own clock, never in its first second.
KEEP_AFTER_OPEN_SECONDS = 120
# The owner's detect job ends at the cutoff (start - 30m) and an ordinary
# day's window opens at start + 50m, so the real wait is about 82 minutes.
MAX_WAIT_MINUTES = 100
# A quiet Backup ends about a minute after it starts. Later than this before
# the next cutoff, its completion could land after the window has closed.
LATEST_BEFORE_CUTOFF_SECONDS = 600
ELECTING_BACKUP_TITLES = ('Backup after seal ', 'Backup after keep-serving ')
JOB_TOKEN = 'github-actions[bot]'
ACTIVE = ('queued', 'in_progress', 'waiting', 'pending', 'requested')


def cycle_start(cycle: str) -> int:
    match = CYCLE.fullmatch(cycle or '')
    if not match:
        raise ValueError(f'cycle must be YYYY-MM-DD or YYYY-MM-DDTHH, got {cycle!r}')
    from datetime import datetime
    day, hour = match.group(1), match.group(2)
    local = datetime.strptime(f'{day} {hour or "04"}:00', '%Y-%m-%d %H:%M').replace(tzinfo=ELECTION.CHICAGO)
    return int(local.timestamp())


def three_hourly(policy_path: str) -> bool:
    policy = json.loads(Path(policy_path).read_text(encoding='utf-8'))
    return policy.get('frequency') == 'three-hourly'


def next_window(cycle: str, is_three_hourly: bool) -> dict:
    """The cycle after `cycle` and its election window, real epochs."""
    start = cycle_start(cycle)
    starts = ELECTION.cycle_starts(start + 1, start + 30 * 3600, ELECTION.hours_for(is_three_hourly))
    if not starts:
        raise ValueError(f'no scheduled cycle follows {cycle}')
    following = starts[0]
    low, high, cutoff = ELECTION.election_window(following, is_three_hourly)
    return {'start': following, 'identity': ELECTION.identity(following), 'open': low, 'close': high, 'cutoff': cutoff}


def plan(cycle: str, is_three_hourly: bool, now: int) -> dict:
    window = next_window(cycle, is_three_hourly)
    target = window['open'] + KEEP_AFTER_OPEN_SECONDS
    wait = target - now
    if wait > MAX_WAIT_MINUTES * 60:
        return {'hold': False, 'window': window,
                'reason': f'the election of {window["identity"]} opens {wait // 60} minutes from now, '
                          f'more than {MAX_WAIT_MINUTES}; this run does not hold for it'}
    if now >= window['cutoff'] - LATEST_BEFORE_CUTOFF_SECONDS:
        return {'hold': False, 'window': window,
                'reason': f'the election of {window["identity"]} is closing; a Backup started now could end after it'}
    return {'hold': True, 'window': window, 'wait': max(wait, 0), 'target': target}


def _runs(path: str | None):
    """GitHub's run list, or None when it cannot be trusted."""
    if not path:
        return None
    try:
        document = json.loads(Path(path).read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None
    runs = document.get('workflow_runs') if isinstance(document, dict) else None
    if not isinstance(runs, list) or any(not isinstance(run, dict) for run in runs):
        return None
    return runs


def owner_of(window: dict, stage_runs) -> str | None:
    """The id of a Stage run that can own the next cycle, '' when none can,
    None when the list cannot be read."""
    if stage_runs is None:
        return None
    try:
        for run in stage_runs:
            if ELECTION.eligible(run, window['open'], window['close'], window['cutoff']):
                return str(run.get('id') or 'unknown')
    except ELECTION.CouldNotTell:
        return None
    return ''


def electing_backup(backup_runs) -> str | None:
    """The id of a running Backup whose completion starts an election, ''
    when none is running, None when the list cannot be read. The admission
    is Stage's own: a first-attempt push, post-seal or keep-serving Backup
    on main. A run the job token started raises no workflow_run event."""
    if backup_runs is None:
        return None
    for run in backup_runs:
        if run.get('head_branch') != 'main' or run.get('status') not in ACTIVE or run.get('run_attempt') != 1:
            continue
        starter = ((run.get('triggering_actor') or run.get('actor') or {}).get('login')) or ''
        if starter == JOB_TOKEN:
            continue
        event, title = run.get('event'), str(run.get('display_title') or '')
        if (event == 'push'
                or (event == 'repository_dispatch' and title.startswith(ELECTING_BACKUP_TITLES[0]))
                or (event == 'workflow_dispatch' and title.startswith(ELECTING_BACKUP_TITLES[1]))):
            return str(run.get('id') or 'unknown')
    return ''


def decide(cycle: str, is_three_hourly: bool, now: int, stage_runs, backup_runs) -> tuple[bool, str]:
    window = next_window(cycle, is_three_hourly)
    name = window['identity']
    if now < window['open']:
        return False, f'the election of {name} has not opened; a Backup ending now would elect nothing'
    if now >= window['cutoff'] - LATEST_BEFORE_CUTOFF_SECONDS:
        return False, f'the election of {name} is closing; a Backup started now could end after it'
    owner = owner_of(window, stage_runs)
    if owner:
        return False, f'Stage run {owner} can already own {name}'
    backup = electing_backup(backup_runs)
    if backup:
        return False, f'Backup run {backup} is still running and its completion starts the election of {name}'
    if owner is None or backup is None:
        # "Could not tell" is not "the cycle has an owner" (CLAUDE.md 10.86).
        # One more quiet Backup costs a minute; a cycle with no owner costs
        # the cycle.
        unread = 'Stage' if owner is None else 'Backup'
        return True, f'could not read the {unread} run list; {name} is given an event anyway'
    return True, f'nothing has started the election of {name}'


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest='command', required=True)
    for command in ('plan', 'decide'):
        child = sub.add_parser(command)
        child.add_argument('--cycle', required=True)
        child.add_argument('--policy', required=True)
        child.add_argument('--now', type=int, default=None)
        if command == 'decide':
            child.add_argument('--stage-runs', default='')
            child.add_argument('--backup-runs', default='')
    args = parser.parse_args(argv)
    now = int(time.time()) if args.now is None else args.now
    try:
        is_three_hourly = three_hourly(args.policy)
        if args.command == 'plan':
            result = plan(args.cycle, is_three_hourly, now)
            window = result['window']
            if not result['hold']:
                print('hold=false')
                print(f'reason={result["reason"]}')
                return 0
            print('hold=true')
            print(f'wait={result["wait"]}')
            print(f'target={result["target"]}')
            print(f'next={window["identity"]}')
            print(f'open={window["open"]}')
            print(f'cutoff={window["cutoff"]}')
            return 0
        send, reason = decide(args.cycle, is_three_hourly, now, _runs(args.stage_runs), _runs(args.backup_runs))
        print(f'send={"true" if send else "false"}')
        print(f'reason={reason}')
        return 0
    except (OSError, ValueError) as exc:
        print(f'next-election-keeper: {exc}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
