"""The booked candidate goes first: the read-only verdict a Backup push run asks for."""
import importlib.util
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('priority', ROOT / 'scripts/ci/backup-candidate-priority.py')
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

REPO = 'o/r'
OLD, BOOKING, LATER, MAIN = 'a' * 40, 'b' * 40, 'c' * 40, 'd' * 40
SERVING, CONTENT = 'e' * 40, 'f' * 40
OWNER = '2026-11-14-owner-offcycle-engine-0506z'
OPEN, CLOSE = 1794632760, 1794641400  # 2026-11-14T05:06:00Z, 07:30:00Z
BOOKED = ('1' * 40, '2' * 40)
BEFORE = ('3' * 40, '4' * 40)


class World:
    """A fake GitHub and engine: OLD <- BOOKING <- LATER <- MAIN on main."""

    def __init__(self):
        self.floor = {'schema': mod.OWNER_SCHEMA, 'ownerWindowId': OWNER,
                      'activationAt': '2026-11-14T05:06:00Z', 'expiresAt': '2026-11-14T07:30:00Z'}
        self.windows = [{'id': 'older', 'contains': OLD, 'notAfter': '2026-11-13T09:00:00Z'},
                        {'id': OWNER, 'contains': CONTENT, 'notBefore': '2026-11-14T05:06:00Z',
                         'notAfter': '2026-11-14T07:30:00Z'}]
        self.blobs = {OLD: BEFORE, BOOKING: BOOKED, LATER: BOOKED, MAIN: BOOKED}
        self.parents = {BOOKING: OLD, LATER: BOOKING, MAIN: LATER, OLD: '9' * 40}
        self.blobs['9' * 40] = BEFORE
        self.statuses = {
            BOOKING: [{'context': mod.STATUS_CONTEXT, 'state': 'success'}],
            LATER: [{'context': mod.STATUS_CONTEXT, 'state': 'success'}],
        }
        self.serving = {'releaseSha': SERVING}
        self.relation = 'behind'
        self.broken = None
        self.calls = []

    def api(self, path, raw=False):
        self.calls.append(path)
        if self.broken and re.search(self.broken, path):
            raise mod.Unknown('GitHub read failed')
        if path == f'repos/{REPO}/commits/main':
            return {'sha': MAIN}
        if path == f'repos/{REPO}/contents/server/release/activation-floor.json?ref={MAIN}':
            return self.floor
        if path == f'repos/{REPO}/contents/server/release/owner-maintenance-windows.json?ref={MAIN}':
            return {'version': 1, 'windows': self.windows}
        if path == f'repos/{REPO}/compare/{CONTENT}...{SERVING}':
            return {'status': self.relation}
        match = re.fullmatch(rf'repos/{REPO}/contents/server/release\?ref=([0-9a-f]{{40}})', path)
        if match:
            pair = self.blobs[match[1]]
            return [{'name': 'activation-floor.json', 'type': 'file', 'sha': pair[0]},
                    {'name': 'owner-maintenance-windows.json', 'type': 'file', 'sha': pair[1]},
                    {'name': 'other.json', 'type': 'file', 'sha': '7' * 40}]
        match = re.fullmatch(rf'repos/{REPO}/commits/([0-9a-f]{{40}})', path)
        if match:
            return {'sha': match[1], 'parents': [{'sha': self.parents[match[1]]}]}
        match = re.fullmatch(rf'repos/{REPO}/commits/([0-9a-f]{{40}})/statuses\?per_page=100', path)
        if match:
            return self.statuses.get(match[1], [])
        raise AssertionError('unexpected read ' + path)

    def health(self):
        if isinstance(self.serving, Exception):
            raise self.serving
        return self.serving

    def decide(self, sha, now=OPEN - 600):
        return mod.decide(REPO, sha, now, api=self.api, serving=self.health)[0]


class BackupCandidatePriority(unittest.TestCase):
    def test_fixture_clock_matches_the_booked_window(self):
        self.assertEqual(mod.epoch('2026-11-14T05:06:00Z'), OPEN)
        self.assertEqual(mod.epoch('2026-11-14T07:30:00Z'), CLOSE)

    def test_booking_candidate_and_predating_commits_while_the_window_is_upcoming_or_open(self):
        for now in (OPEN - 3000, OPEN, CLOSE - 1):
            world = World()
            self.assertEqual(world.decide(BOOKING, now), 'booking')
            self.assertEqual(world.decide(LATER, now), 'candidate')
            self.assertEqual(world.decide(MAIN, now), 'candidate')
            self.assertEqual(world.decide(OLD, now), 'predates')

    def test_post_booking_push_yields_while_booking_commit_is_uncertified_or_pending(self):
        # T7 (2026-11-21): while the booking commit does not yet carry
        # backup-engine/certified = success, post-booking pushes return
        # booking_pending so they yield the Backup host instead of starving it.
        unready = [
            [],
            [{'context': 'ci/tests', 'state': 'success'}],
            [{'context': mod.STATUS_CONTEXT, 'state': 'pending'}],
            [{'context': mod.STATUS_CONTEXT, 'state': 'error'}],
            [{'context': mod.STATUS_CONTEXT, 'state': 'failure'}],
            [{'context': mod.STATUS_CONTEXT, 'state': 'pending'},
             {'context': mod.STATUS_CONTEXT, 'state': 'success'}],
        ]
        for statuses in unready:
            with self.subTest(statuses=statuses):
                world = World()
                world.statuses[BOOKING] = statuses
                self.assertEqual(world.decide(BOOKING, OPEN), 'booking')
                self.assertEqual(world.decide(OLD, OPEN), 'predates')
                for sha in (LATER, MAIN):
                    priority, win, reason = mod.decide(REPO, sha, OPEN, api=world.api, serving=world.health)
                    self.assertEqual(priority, 'booking_pending')
                    self.assertEqual(win, OWNER)
                    self.assertIn(BOOKING[:12], reason)

    def test_post_booking_push_proceeds_once_booking_commit_is_certified_or_window_closes(self):
        world = World()
        world.statuses[BOOKING] = [
            {'context': mod.STATUS_CONTEXT, 'state': 'success'},
            {'context': mod.STATUS_CONTEXT, 'state': 'pending'},
        ]
        self.assertEqual(world.decide(LATER, OPEN), 'candidate')
        self.assertEqual(world.decide(MAIN, OPEN), 'candidate')
        # Once the window closes or seals, post-booking pushes return none even if uncertified.
        world.statuses[BOOKING] = []
        self.assertEqual(world.decide(LATER, CLOSE), 'none')
        world.relation = 'identical'
        self.assertEqual(world.decide(LATER, OPEN), 'none')

    def test_unreadable_booking_status_or_walk_is_unknown(self):
        # CLAUDE.md 10.86: unreadable or malformed booking status stays unknown.
        world = World()
        world.broken = rf'/commits/{BOOKING}/statuses'
        self.assertEqual(world.decide(LATER, OPEN), 'unknown')
        self.assertEqual(world.decide(MAIN, OPEN), 'unknown')
        for bad in ({'state': 'success'}, ['not-a-dict'], [{'context': mod.STATUS_CONTEXT, 'state': 'bogus'}]):
            world = World()
            world.statuses[BOOKING] = bad
            self.assertEqual(world.decide(LATER, OPEN), 'unknown', bad)
        # Unreadable parent commit during the booking walk is unknown.
        world = World()
        world.broken = rf'/commits/{BOOKING}$'
        self.assertEqual(world.decide(LATER, OPEN), 'unknown')
        # Exceeding bounded first-parent walk without finding the booking commit is unknown.
        world = World()
        world.parents[BOOKING] = BOOKING
        self.assertEqual(world.decide(LATER, OPEN), 'unknown')

    def test_verdict_names_the_window(self):
        self.assertEqual(mod.decide(REPO, BOOKING, OPEN, api=World().api, serving=World().health)[1], OWNER)

    def test_a_later_control_change_moves_the_booking(self):
        # Another lane edits the owner orders after the booking: main's controls
        # are now LATER's, the old booking commit can no longer be selected.
        world = World()
        changed = ('1' * 40, '8' * 40)
        world.blobs.update({LATER: changed, MAIN: changed})
        self.assertEqual(world.decide(BOOKING), 'predates')
        self.assertEqual(world.decide(LATER), 'booking')
        self.assertEqual(world.decide(MAIN), 'candidate')

    def test_expired_window_is_none_and_reads_nothing_more(self):
        for now in (CLOSE, CLOSE + 86400):
            world = World()
            self.assertEqual(world.decide(OLD, now), 'none')
            self.assertEqual(len(world.calls), 2)  # main, then the floor
        world = World()
        world.windows[1]['notAfter'] = '2026-11-14T06:00:00Z'  # closes at the earlier bound
        self.assertEqual(world.decide(OLD, mod.epoch('2026-11-14T06:00:00Z')), 'none')

    def test_no_owner_floor_is_none(self):
        world = World()
        world.floor = {'schema': 'engine-release-activation-floor/v1', 'expiresAt': '2026-11-14T09:05:00Z'}
        self.assertEqual(world.decide(OLD), 'none')

    def test_consumed_window_is_none(self):
        for relation in ('identical', 'ahead'):
            world = World()
            world.relation = relation
            for sha in (OLD, BOOKING, LATER):
                self.assertEqual(world.decide(sha), 'none')

    def test_unreadable_state_is_unknown_never_none_or_predates(self):
        cases = [r'commits/main$', r'activation-floor\.json', r'owner-maintenance-windows\.json',
                 r'/compare/', r'contents/server/release\?ref=' + MAIN, r'contents/server/release\?ref=' + OLD]
        for broken in cases:
            world = World()
            world.broken = broken
            self.assertEqual(world.decide(OLD), 'unknown', broken)
        world = World()
        world.broken = r'/commits/' + BOOKING
        self.assertEqual(world.decide(BOOKING), 'unknown')
        world = World()
        world.broken = r'contents/server/release\?ref=' + OLD
        self.assertEqual(world.decide(BOOKING), 'unknown')  # parent unreadable

    def test_unreadable_engine_or_relation_is_unknown(self):
        for serving in (mod.Unknown('down'), {}, {'releaseSha': 'short'}, ['x']):
            world = World()
            world.serving = serving
            self.assertEqual(world.decide(OLD), 'unknown')
        for relation in (None, '', 'unreadable'):
            world = World()
            world.relation = relation
            self.assertEqual(world.decide(OLD), 'unknown')

    def test_malformed_orders_are_unknown(self):
        world = World()
        world.windows.append(dict(world.windows[1]))  # two entries with the id
        self.assertEqual(world.decide(OLD), 'unknown')
        world = World()
        world.windows.pop()
        self.assertEqual(world.decide(OLD), 'unknown')
        world = World()
        world.floor['expiresAt'] = 'soon'
        self.assertEqual(world.decide(OLD), 'unknown')
        world = World()
        world.windows[1]['contains'] = 'main'
        self.assertEqual(world.decide(OLD), 'unknown')
        world = World()
        world.blobs[MAIN] = ('1' * 40, None)
        self.assertEqual(world.decide(OLD), 'unknown')
        self.assertEqual(mod.decide(REPO, 'main', OPEN, api=World().api, serving=World().health)[0], 'unknown')

    def test_reader_only_reads(self):
        source = (ROOT / 'scripts/ci/backup-candidate-priority.py').read_text()
        self.assertNotRegex(source, r"""--method|'-X'|'-f'|'-F'|--input|dispatches|statuses/""")
        # The rules are the release route's own.
        ready = (ROOT / 'scripts/ci/owner-window-ready.py').read_text()
        self.assertIn("closes = min(epoch(window['notAfter']), epoch(floor['expiresAt']))", ready)
        self.assertIn("if contains(window['contains'], serving):", ready)
        floor = (ROOT / 'server/scripts/engine-release-activation-floor.py').read_text()
        self.assertIn("raise ValueError('control owner authorization differs')", floor)
        self.assertIn("raise ValueError('control and target activation policies differ')", floor)


class StalePendingReclaim(unittest.TestCase):
    def test_active_runs_are_never_reclaimable(self):
        status = {
            'context': mod.STATUS_CONTEXT,
            'state': 'pending',
            'target_url': 'https://github.com/o/r/actions/runs/5001',
        }
        for run_status in ('in_progress', 'queued', 'waiting', 'requested', 'pending'):
            with self.subTest(run_status=run_status):
                self.assertFalse(
                    mod.is_stale_pending_reclaimable(
                        status, {'id': 5001, 'status': run_status, 'conclusion': None}
                    )
                )

    def test_completed_or_terminated_runs_make_pending_reclaimable(self):
        status = {
            'context': mod.STATUS_CONTEXT,
            'state': 'pending',
            'target_url': 'https://github.com/o/r/actions/runs/5002',
        }
        for conclusion in ('cancelled', 'failure', 'timed_out', 'skipped', 'success', None):
            with self.subTest(conclusion=conclusion):
                self.assertTrue(
                    mod.is_stale_pending_reclaimable(
                        status, {'id': 5002, 'status': 'completed', 'conclusion': conclusion}
                    )
                )
        for conclusion in ('cancelled', 'failure', 'timed_out', 'skipped'):
            with self.subTest(terminal_conclusion_without_status=conclusion):
                self.assertTrue(
                    mod.is_stale_pending_reclaimable(
                        {'state': 'PENDING'}, {'conclusion': conclusion}
                    )
                )

    def test_success_and_non_pending_statuses_are_never_reclaimable(self):
        for state in ('success', 'SUCCESS', 'failure', 'error', '', None):
            with self.subTest(state=state):
                self.assertFalse(
                    mod.is_stale_pending_reclaimable(
                        {'context': mod.STATUS_CONTEXT, 'state': state},
                        {'id': 5003, 'status': 'completed', 'conclusion': 'cancelled'},
                    )
                )

    def test_unreadable_mismatched_or_wrong_context_fails_closed(self):
        self.assertFalse(mod.is_stale_pending_reclaimable(None, {'status': 'completed'}))
        self.assertFalse(mod.is_stale_pending_reclaimable({'state': 'pending'}, None))
        self.assertFalse(mod.is_stale_pending_reclaimable({'state': 'pending'}, {}))
        self.assertFalse(
            mod.is_stale_pending_reclaimable(
                {'context': 'ci/other', 'state': 'pending'},
                {'status': 'completed', 'conclusion': 'cancelled'},
            )
        )
        self.assertFalse(
            mod.is_stale_pending_reclaimable(
                {
                    'context': mod.STATUS_CONTEXT,
                    'state': 'pending',
                    'target_url': 'https://github.com/o/r/actions/runs/5001',
                },
                {'id': 9999, 'status': 'completed', 'conclusion': 'cancelled'},
            )
        )

    def test_cli_reclaimable_subcommand(self):
        import io
        from contextlib import redirect_stdout

        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = mod.main([
                'reclaimable',
                '--status-json', '{"state": "pending"}',
                '--run-json', '{"status": "completed", "conclusion": "cancelled"}',
            ])
        self.assertEqual(rc, 0)
        self.assertEqual(buf.getvalue().strip(), 'reclaimable=true')

        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = mod.main([
                'reclaimable',
                '--status-json', '{"state": "success"}',
                '--run-json', '{"status": "completed", "conclusion": "cancelled"}',
            ])
        self.assertEqual(rc, 0)
        self.assertEqual(buf.getvalue().strip(), 'reclaimable=false')

        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = mod.main([
                '--check-stale-pending',
                '--status-json', '{"state": "pending"}',
                '--run-json', '{"status": "completed", "conclusion": "timed_out"}',
            ])
        self.assertEqual(rc, 0)
        self.assertEqual(buf.getvalue().strip(), 'reclaimable=true')


class CleanFallbackAncestor(unittest.TestCase):
    def setUp(self):
        self.c5 = '5' * 40  # HEAD
        self.c4 = '4' * 40
        self.c3 = '3' * 40
        self.c2 = '2' * 40
        self.c1 = '1' * 40
        self.serving = '0' * 40
        self.older = 'a' * 40
        self.chain = [self.c5, self.c4, self.c3, self.c2, self.c1, self.serving, self.older]

    def test_never_returns_head_or_serving_or_older(self):
        selected = mod.select_clean_fallback_ancestor(
            [self.c5, self.serving, self.older],
            self.serving,
            set(),
            lambda _s: True,
            lambda _s: True,
            lambda _s: True,
        )
        self.assertIsNone(selected)
        self.assertIsNone(
            mod.select_clean_fallback_ancestor(
                [self.serving, self.older],
                self.serving,
                set(),
                lambda _s: True,
                lambda _s: True,
                lambda _s: True,
            )
        )

    def test_skips_commits_at_or_above_blocked_or_uninstalled_migration_sha(self):
        # c3 introduced an uninstalled engine-relevant migration, poisoning c5, c4, c3.
        selected = mod.select_clean_fallback_ancestor(
            self.chain,
            self.serving,
            {self.c3},
            lambda _s: True,
            lambda _s: False,
            lambda _s: True,
        )
        self.assertEqual(selected, self.c2)

    def test_prefers_already_certified_clean_ancestor_else_newest_uncertified(self):
        # c4 is clean & prequalified but uncertified; c2 is clean, prequalified & already certified.
        selected_cert = mod.select_clean_fallback_ancestor(
            self.chain,
            self.serving,
            set(),
            lambda _s: True,
            lambda s: s == self.c2,
            lambda _s: True,
        )
        self.assertEqual(selected_cert, self.c2)

        # When none is certified yet, pick the newest clean prequalified candidate needing certification.
        selected_uncert = mod.select_clean_fallback_ancestor(
            self.chain,
            self.serving,
            {self.c4},
            lambda _s: True,
            lambda _s: False,
            lambda _s: True,
        )
        self.assertEqual(selected_uncert, self.c3)

    def test_respects_candidate_and_prequalified_predicates(self):
        # c4 is not a candidate; c3 failed prequal; c2 is valid and prequalified.
        selected = mod.select_clean_fallback_ancestor(
            self.chain,
            self.serving,
            set(),
            lambda s: s != self.c4,
            lambda _s: False,
            lambda s: s != self.c3,
        )
        self.assertEqual(selected, self.c2)

    def test_works_when_serving_is_omitted_from_rev_list_slice(self):
        slice_without_serving = [self.c5, self.c4, self.c3, self.c2, self.c1]
        selected = mod.select_clean_fallback_ancestor(
            slice_without_serving,
            self.serving,
            {self.c4},
            lambda _s: True,
            lambda _s: False,
            lambda _s: True,
        )
        self.assertEqual(selected, self.c3)

    def test_returns_none_when_every_commit_between_head_and_serving_is_blocked(self):
        selected = mod.select_clean_fallback_ancestor(
            self.chain,
            self.serving,
            {self.c1},
            lambda _s: True,
            lambda _s: True,
            lambda _s: True,
        )
        self.assertIsNone(selected)

    def test_cli_fallback_subcommand(self):
        import io
        from contextlib import redirect_stdout

        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = mod.main([
                'fallback',
                '--commits', ','.join(self.chain),
                '--serving', self.serving,
                '--blocked', self.c4,
                '--certified', self.c2,
                '--prequalified', f'{self.c3},{self.c2},{self.c1}',
            ])
        self.assertEqual(rc, 0)
        lines = dict(line.split('=', 1) for line in buf.getvalue().strip().splitlines())
        self.assertEqual(lines['fallback'], self.c2)
        self.assertEqual(lines['certified'], 'true')


if __name__ == '__main__':
    unittest.main()
