#!/usr/bin/env python3
"""Tell a Backup push run where its commit stands against a booked owner window.

THE BOOKED CANDIDATE GOES FIRST (2026-11-14). The Backup host certifies one
commit at a time and a certificate takes about 55 minutes. On the November 14
off-cycle cutover the booked release candidate waited behind an unrelated push,
and the release owner dispatched a manual run of the booking commit as insurance
because a later ordinary push would have SUPERSEDED its own push run.

This reader only READS (GitHub GETs and the public engine /health) and prints
one verdict for the `plan` job of .github/workflows/backup-engine.yml:

  priority=none             no owner engine window is booked on main, or it has
                            closed, or its release is already serving (consumed)
  priority=booking          the window is live and this commit is the first main
                            commit carrying main's release controls (the booking)
  priority=booking_pending  the window is live, this commit carries main's release
                            controls after the booking commit, and the booking
                            commit does not yet carry backup-engine/certified =
                            success; yield the Backup host until it does
  priority=candidate        the window is live, this commit carries main's release
                            controls after the booking commit, and the booking
                            commit already carries backup-engine/certified = success
  priority=predates         the window is live and this commit's release controls
                            differ from main's, so Stage can never select it while
                            the window is open ("control owner authorization differs")
  priority=unknown          could not tell; the plan job behaves exactly as before

The rules are the ones the release route already applies, not new ones:
  open/closed  scripts/ci/owner-window-ready.py decide(): the floor's
               ownerWindowId names exactly one entry of "windows", and the
               window closes at min(window.notAfter, floor.expiresAt);
  consumed     the same function: the serving release contains window.contains;
  controls     server/scripts/engine-release-activation-floor.py policy(): the
               target's activation-floor.json and owner-maintenance-windows.json
               must equal the control's byte for byte.
An equal pair is necessary for selection, not sufficient; a commit this reader
calls a candidate is simply certified as before.

CLAUDE.md 10.86: every unreadable or malformed answer is `unknown`, never
`none` and never `predates`.
"""
import argparse
from datetime import datetime
import json
import re
import subprocess
import sys
import time

OWNER_SCHEMA = 'engine-release-activation-floor/v2-owner-window'
RELEASE_DIR = 'server/release'
CONTROLS = ('activation-floor.json', 'owner-maintenance-windows.json')
STATUS_CONTEXT = 'backup-engine/certified'
VALID_STATUS_STATES = ('success', 'pending', 'failure', 'error')
STALE_PENDING_RECLAIMABLE_CONCLUSIONS = frozenset({'cancelled', 'failure', 'timed_out', 'skipped'})
RUN_URL_RE = re.compile(r'/actions/runs/(\d+)(?:$|[/?#])')
MAX_BOOKING_WALK = 50
ENGINE_HEALTH = 'https://engine.smarter.poker/health'
SHA = re.compile(r'[0-9a-f]{40}')
STAMP = re.compile(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z')


class Unknown(Exception):
    """The state could not be read; never folded into a decision."""


def epoch(value):
    if not isinstance(value, str) or not STAMP.fullmatch(value):
        raise Unknown('a window timestamp is not an exact UTC second')
    return int(datetime.fromisoformat(value.replace('Z', '+00:00')).timestamp())


def gh(path, raw=False):
    """One GitHub GET. Any failure is Unknown."""
    accept = 'application/vnd.github.raw' if raw else 'application/vnd.github+json'
    try:
        out = subprocess.run(['gh', 'api', '-H', 'Accept: ' + accept, path], check=True,
                             capture_output=True, timeout=30).stdout
        return json.loads(out)
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        raise Unknown(f'GitHub read failed for {path.split("?")[0]}') from error


def health():
    try:
        out = subprocess.run(['curl', '-fsS', '--max-time', '15', ENGINE_HEALTH], check=True,
                             capture_output=True, timeout=30).stdout
        return json.loads(out)
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        raise Unknown('the live engine release is unreadable') from error


def controls(repo, sha, api):
    """Blob identities of the two release-control files at one commit."""
    listing = api(f'repos/{repo}/contents/{RELEASE_DIR}?ref={sha}')
    if not isinstance(listing, list):
        raise Unknown('the release-control listing is not a directory')
    blobs = {row.get('name'): row.get('sha') for row in listing
             if isinstance(row, dict) and row.get('type') == 'file'}
    pair = tuple(blobs.get(name) for name in CONTROLS)
    if not all(isinstance(blob, str) and SHA.fullmatch(blob) for blob in pair):
        raise Unknown('a release-control file is missing')
    return pair


def first_parent(repo, sha, api):
    """Exact first parent SHA of `sha`, or Unknown."""
    commit = api(f'repos/{repo}/commits/{sha}')
    parents = commit.get('parents') if isinstance(commit, dict) else None
    if not isinstance(parents, list) or not parents or not isinstance(parents[0], dict):
        raise Unknown('the commit has no readable first parent')
    parent = parents[0].get('sha')
    if not isinstance(parent, str) or not SHA.fullmatch(parent):
        raise Unknown('the commit has no readable first parent')
    return parent


def find_booking_commit(repo, start_sha, wanted, api):
    """Walk first-parent history from `start_sha` (known to carry `wanted`) to
    the booking commit (first commit carrying `wanted` whose first parent does
    not). Unreadable history or exceeding the bounded walk raises Unknown."""
    cur = start_sha
    for _ in range(MAX_BOOKING_WALK):
        parent = first_parent(repo, cur, api)
        if controls(repo, parent, api) != wanted:
            return cur
        cur = parent
    raise Unknown('booking commit was not found within bounded first-parent walk')


def certified_state(repo, sha, api):
    """Newest backup-engine/certified commit status on `sha`, or 'missing'.
    Any unreadable or malformed status response raises Unknown (CLAUDE.md 10.86)."""
    rows = api(f'repos/{repo}/commits/{sha}/statuses?per_page=100')
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        raise Unknown('booking commit statuses are unreadable')
    for row in rows:
        if row.get('context') != STATUS_CONTEXT:
            continue
        state = row.get('state')
        if state not in VALID_STATUS_STATES:
            raise Unknown('booking commit certification state is malformed')
        return state
    return 'missing'


def decide(repo, sha, now, api=gh, serving=health):
    """Return (priority, window id or '', reason). Raises nothing."""
    try:
        if not SHA.fullmatch(sha or ''):
            raise Unknown('not an exact commit')
        main = api(f'repos/{repo}/commits/main')
        main = main.get('sha') if isinstance(main, dict) else None
        if not isinstance(main, str) or not SHA.fullmatch(main):
            raise Unknown('main is unreadable')
        floor = api(f'repos/{repo}/contents/{RELEASE_DIR}/{CONTROLS[0]}?ref={main}', raw=True)
        if not isinstance(floor, dict):
            raise Unknown('the activation floor is not an object')
        owner = floor.get('ownerWindowId')
        if floor.get('schema') != OWNER_SCHEMA or not owner:
            return 'none', '', 'no owner engine window is booked on main'
        if not isinstance(owner, str) or not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,63}', owner):
            raise Unknown('owner window identity is invalid')
        expires = epoch(floor.get('expiresAt'))
        if now >= expires:
            return 'none', owner, 'the owner window has closed'
        orders = api(f'repos/{repo}/contents/{RELEASE_DIR}/{CONTROLS[1]}?ref={main}', raw=True)
        windows = orders.get('windows') if isinstance(orders, dict) else None
        if not isinstance(windows, list):
            raise Unknown('the owner orders are unreadable')
        matches = [w for w in windows if isinstance(w, dict) and w.get('id') == owner]
        if len(matches) != 1:
            raise Unknown('the owner order for this window is unavailable')
        window = matches[0]
        if now >= min(epoch(window.get('notAfter')), expires):
            return 'none', owner, 'the owner window has closed'
        contains = window.get('contains')
        if not isinstance(contains, str) or not SHA.fullmatch(contains):
            raise Unknown('the owner order names no content commit')
        live = serving()
        live = live.get('releaseSha') if isinstance(live, dict) else None
        if not isinstance(live, str) or not SHA.fullmatch(live):
            raise Unknown('the live engine release is unreadable')
        relation = api(f'repos/{repo}/compare/{contains}...{live}')
        relation = relation.get('status') if isinstance(relation, dict) else None
        if relation in ('identical', 'ahead'):
            return 'none', owner, 'this window already has its release serving'
        if relation not in ('behind', 'diverged'):
            raise Unknown('cannot compare the serving release with the owner order')
        wanted = controls(repo, main, api)
        if controls(repo, sha, api) != wanted:
            return 'predates', owner, 'release controls differ from main'
        parent = first_parent(repo, sha, api)
        if controls(repo, parent, api) != wanted:
            return 'booking', owner, 'first main commit carrying the booked release controls'
        booking_sha = find_booking_commit(repo, parent, wanted, api)
        booking_state = certified_state(repo, booking_sha, api)
        if booking_state != 'success':
            return 'booking_pending', owner, f'booking commit {booking_sha[:12]} is not yet certified ({booking_state})'
        return 'candidate', owner, 'carries the booked release controls after the certified booking commit'
    except Unknown as error:
        return 'unknown', '', str(error)
    except (KeyError, TypeError, ValueError, AttributeError) as error:
        return 'unknown', '', f'owner window state is unreadable: {error}'


def is_stale_pending_reclaimable(status_obj, run_obj):
    """Return True only when a commit's backup-engine/certified status is
    `pending` and its referenced workflow run has already finished (`status ==
    'completed'` or terminal conclusion in cancelled/failure/timed_out/skipped).

    Fail-closed (CLAUDE.md 10.86): a `success` certificate is NEVER reclaimable,
    non-pending statuses are not stale-pending, active/in-progress/queued runs
    are NOT reclaimable, and unreadable/missing/mismatched run payloads return
    False.
    """
    if not isinstance(status_obj, dict) or not isinstance(run_obj, dict):
        return False
    context = status_obj.get('context')
    if context is not None and context != STATUS_CONTEXT:
        return False
    state = str(status_obj.get('state') or '').strip().lower()
    if state != 'pending':
        return False
    target_url = status_obj.get('target_url') or status_obj.get('targetUrl') or ''
    if isinstance(target_url, str) and target_url:
        match = RUN_URL_RE.search(target_url)
        run_id = run_obj.get('id')
        if match and run_id is not None and str(run_id) != match.group(1):
            return False
    run_status = str(run_obj.get('status') or '').strip().lower()
    conclusion = str(run_obj.get('conclusion') or '').strip().lower()
    if run_status == 'completed':
        return True
    return conclusion in STALE_PENDING_RECLAIMABLE_CONCLUSIONS


def select_clean_fallback_ancestor(
    commits,
    serving_sha,
    blocked_shas,
    is_candidate_fn,
    is_certified_fn,
    is_prequalified_fn,
    *,
    uninstalled_migration_shas=None,
):
    """Walk first-parent `commits` (newest-first) strictly between HEAD
    (exclusive) and `serving_sha` (exclusive), skipping every commit at or
    above any uninstalled engine-relevant migration or blocked SHA.

    Returns the newest clean, prequalified candidate SHA — preferring an
    already-certified clean ancestor when one exists so Stage can ship
    immediately, and otherwise returning the newest clean prequalified ancestor
    needing Backup certification. Returns None when no clean fallback exists.
    """
    if not commits or len(commits) < 2:
        return None
    if not isinstance(serving_sha, str) or not serving_sha:
        return None
    if commits[0] == serving_sha:
        return None

    between = []
    for sha in commits[1:]:
        if sha == serving_sha:
            break
        if isinstance(sha, str) and sha:
            between.append(sha)
    if not between:
        return None

    poison = set(blocked_shas or ()) | set(uninstalled_migration_shas or ())
    cutoff_idx = -1
    for idx, sha in enumerate(between):
        if sha in poison:
            cutoff_idx = idx
    eligible = between[cutoff_idx + 1:]
    if not eligible:
        return None

    cand_fn = is_candidate_fn if callable(is_candidate_fn) else (lambda _s: True)
    cert_fn = is_certified_fn if callable(is_certified_fn) else (lambda _s: False)
    preq_fn = is_prequalified_fn if callable(is_prequalified_fn) else (lambda _s: True)

    newest_uncertified = None
    for sha in eligible:
        if not bool(cand_fn(sha)):
            continue
        if not bool(preq_fn(sha)):
            continue
        if bool(cert_fn(sha)):
            return sha
        if newest_uncertified is None:
            newest_uncertified = sha
    return newest_uncertified


def _load_json_arg(raw):
    text = raw.strip()
    if text.startswith('{') or text.startswith('[') or text == 'null':
        return json.loads(text)
    with open(raw, encoding='utf-8') as handle:
        return json.load(handle)


def _split_csv(raw):
    if not raw:
        return []
    return [part.strip() for part in raw.split(',') if part.strip()]


def main(argv=None):
    args_list = list(sys.argv[1:] if argv is None else argv)
    if args_list and args_list[0] in ('reclaimable', '--check-stale-pending'):
        parser = argparse.ArgumentParser(prog='backup-candidate-priority.py reclaimable')
        parser.add_argument('--status-json', required=True)
        parser.add_argument('--run-json', required=True)
        args = parser.parse_args(args_list[1:])
        try:
            status_obj = _load_json_arg(args.status_json)
            run_obj = _load_json_arg(args.run_json)
        except (OSError, ValueError) as error:
            print(f'error={error}', file=sys.stderr)
            return 2
        result = is_stale_pending_reclaimable(status_obj, run_obj)
        print(f'reclaimable={"true" if result else "false"}')
        return 0

    if args_list and args_list[0] == 'fallback':
        parser = argparse.ArgumentParser(prog='backup-candidate-priority.py fallback')
        parser.add_argument('--commits', required=True, help='Comma-separated first-parent SHAs, newest first')
        parser.add_argument('--serving', required=True)
        parser.add_argument('--blocked', default='')
        parser.add_argument('--candidates', default='')
        parser.add_argument('--certified', default='')
        parser.add_argument('--prequalified', default='')
        args = parser.parse_args(args_list[1:])
        commits = _split_csv(args.commits)
        blocked = set(_split_csv(args.blocked))
        candidates = set(_split_csv(args.candidates)) if args.candidates else None
        certified = set(_split_csv(args.certified))
        prequalified = set(_split_csv(args.prequalified)) if args.prequalified else None
        selected = select_clean_fallback_ancestor(
            commits,
            args.serving,
            blocked,
            (lambda s: s in candidates) if candidates is not None else (lambda _s: True),
            lambda s: s in certified,
            (lambda s: s in prequalified) if prequalified is not None else (lambda _s: True),
        )
        print(f'fallback={selected or ""}')
        print(f'certified={"true" if (selected and selected in certified) else "false"}')
        return 0

    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--repo', required=True)
    parser.add_argument('--sha', required=True)
    args = parser.parse_args(args_list)
    priority, window, reason = decide(args.repo, args.sha, int(time.time()))
    print(f'priority={priority}')
    print(f'window={window}')
    print(f'reason={reason}', file=sys.stderr)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
