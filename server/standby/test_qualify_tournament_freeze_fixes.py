"""Qualification admission tests; no Docker, network or database is contacted."""
import importlib.util
import io
import json
from pathlib import Path
import unittest
import tempfile
import subprocess
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    'qualification', Path(__file__).with_name('qualify-tournament-freeze-fixes.py'))
qualification = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qualification)


class QualificationAdmission(unittest.TestCase):
    def test_funded_proof_selection_distinguishes_history_from_unreadable_history(self):
        merged = 'a' * 40
        with patch.object(qualification, 'run', side_effect=[merged, '', '']):
            self.assertTrue(qualification.needs_funded_satellite_proof('/repo', merged))
        for sequence in ([merged, subprocess.CalledProcessError(1, 'git')],
                         [merged, '', subprocess.CalledProcessError(1, 'git')]):
            with patch.object(qualification, 'run', side_effect=sequence):
                self.assertFalse(qualification.needs_funded_satellite_proof('/repo', merged))
        with patch.object(qualification, 'run', return_value=''), self.assertRaises(RuntimeError):
            qualification.needs_funded_satellite_proof('/repo', merged)
        with patch.object(qualification, 'run', side_effect=[merged, subprocess.CalledProcessError(128, 'git')]):
            with self.assertRaises(subprocess.CalledProcessError):
                qualification.needs_funded_satellite_proof('/repo', merged)

    def test_funded_thaw_requires_four_usable_awards_on_one_target(self):
        sources = [dict(sourceId=str(i), targetId='shared', escrowClosed=True, qualifiers=i + 1,
                        awards=2, usableAwards=2, elapsedSeconds=1.2,
                        beganAt='2026-11-07T19:00:00+00:00', committedAt='2026-11-07T19:00:01+00:00') for i in range(2)]
        races = [dict(case=c, unrelated_funded_settlement=True, original_funded_recovery=True,
                      database_removed=True) for c in ('hold_row', 'hold_hand_key')]
        result = {'status': 'passed', 'cleanup': {'stopped': True, 'removed': True}, 'races': races, 'peak_thaw': {
            'events': 10, 'tables': 59, 'postcommits': 59, 'slowestSeconds': 2.56,
            'concurrentResult': {'targetId': 'shared', 'sources': sources, 'overlapWitness': {
                'handId': 'hand', 'committedAt': '2026-11-07T19:00:00.5+00:00'}}}}
        self.assertEqual(qualification.verified_satellite_thaw(result), result['peak_thaw'])
        for field, wrong in [('targetId', 'different'), ('escrowClosed', False), ('usableAwards', 1),
                             ('elapsedSeconds', 149), ('sourceId', '0'), ('qualifiers', 1),
                             ('beganAt', '2026-11-07T19:00:00.9+00:00')]:
            with self.subTest(field=field), patch.dict(sources[1], {field: wrong}):
                with self.assertRaises(RuntimeError):
                    qualification.verified_satellite_thaw(result)
        with patch.dict(result['peak_thaw'], {'postcommits': 58}), self.assertRaises(RuntimeError):
            qualification.verified_satellite_thaw(result)

    def test_postgres_build_resolves_the_running_image_by_repository_digest_and_platform(self):
        image = 'sha256:' + 'a' * 64
        reference = 'public.ecr.aws/supabase/postgres@sha256:' + 'b' * 64
        with patch.object(qualification, 'run', side_effect=[
                f'{image} linux/amd64 {json.dumps([reference])}', f'{image} linux/amd64']) as inspect:
            self.assertEqual(qualification.postgres_build_base(image), (reference, 'linux/amd64'))
            self.assertEqual(inspect.call_args.args[0][-1], reference)
        for digests, resolved in [([image], None), (['postgres:17'], None), ([], None),
                                  ([reference], f'{image} linux/arm64'),
                                  ([reference], 'sha256:' + 'c' * 64 + ' linux/amd64')]:
            responses = [f'{image} linux/amd64 {json.dumps(digests)}']
            if resolved:
                responses.append(resolved)
            with self.subTest(digests=digests, resolved=resolved), patch.object(
                    qualification, 'run', side_effect=responses):
                with self.assertRaisesRegex(RuntimeError, 'no immutable repository digest'):
                    qualification.postgres_build_base(image)

    def test_running_label_cannot_substitute_for_health_identity(self):
        sha = 'a' * 40
        with patch.object(qualification, 'run', side_effect=['', '10.1.0.0/16', '', json.dumps([{'Config': {'Labels': {'com.smarterpoker.standby.sha': sha}}}])]), \
             patch.object(qualification.urllib.request, 'urlopen',
                          return_value=io.BytesIO(json.dumps({'releaseSha': 'b' * 40}).encode())):
            with self.assertRaisesRegex(RuntimeError, 'running SHA differs'):
                qualification.identity(sha)

    def test_health_cannot_substitute_for_container_label(self):
        sha = 'a' * 40
        with patch.object(qualification, 'run', side_effect=['', '10.1.0.0/16', '', json.dumps([{'Config': {'Labels': {'com.smarterpoker.standby.sha': 'b' * 40}}}])]), \
             patch.object(qualification.urllib.request, 'urlopen',
                          return_value=io.BytesIO(json.dumps({'releaseSha': sha}).encode())):
            with self.assertRaisesRegex(RuntimeError, 'running SHA differs'):
                qualification.identity(sha)

    def test_readback_requires_exact_definition_and_authority(self):
        expected = {'definitionMd5': '77139e22bafa9d6d2d47f54ae25be663',
                    'bodyMd5': '00230601eeb8de97fafcbed4074a782d',
                    'owner': 'postgres', 'acl': '{postgres=X/postgres}',
                    'securityDefiner': True,
                    'config': ['search_path=pg_catalog, public, smarter_private']}
        with patch.object(qualification, 'run', return_value=json.dumps(expected)):
            self.assertEqual(qualification.readback(), expected)
        for field, replacement in [('definitionMd5', 'wrong'), ('owner', 'service_role'),
                                   ('acl', None), ('securityDefiner', False), ('config', [])]:
            with self.subTest(field=field), patch.object(
                    qualification, 'run', return_value=json.dumps({**expected, field: replacement})):
                with self.assertRaisesRegex(RuntimeError, 'definition or authority differs'):
                    qualification.readback()

    def test_missing_instance_or_unhealthy_container_is_refused(self):
        sha = 'a' * 40
        for state, health in [({'Running': False}, {'instanceId': 'one', 'liveness': 'ok'}),
                              ({'Running': True}, {'liveness': 'ok'}),
                              ({'Running': True, 'Health': {'Status': 'unhealthy'}},
                               {'instanceId': 'one', 'liveness': 'ok'})]:
            container = {'Config': {'Labels': {'com.smarterpoker.standby.sha': sha}}, 'State': state}
            with self.subTest(state=state, health=health), patch.object(
                    qualification, 'run', side_effect=['', '10.1.0.0/16', '', json.dumps([container])]), \
                 patch.object(qualification.urllib.request, 'urlopen',
                              return_value=io.BytesIO(json.dumps({'releaseSha': sha, **health}).encode())):
                with self.assertRaisesRegex(RuntimeError, 'healthy instance identity'):
                    qualification.identity(sha)


class SeedEligibility(unittest.TestCase):
    def test_only_proven_empty_retired_memberships_are_omitted_and_recorded(self):
        seed_spec = importlib.util.spec_from_file_location('seed_extract', Path(__file__).with_name('seed-extract.py'))
        seed = importlib.util.module_from_spec(seed_spec)
        seed_spec.loader.exec_module(seed)
        with patch.object(seed, 'q', return_value=[['club', 'horse', 't']]):
            where, exclusions = seed.playable_memberships('person_is_eligible')
        self.assertIn('person_is_eligible', where)
        self.assertIn("lifecycle_status='retired'", where)
        self.assertIn('coalesce(chip_balance,0)=0', where)
        self.assertIn('s.left_at is null', where)
        self.assertEqual(exclusions, [{'clubId': 'club', 'userId': 'horse', 'reason': 'nonplayable_empty_retired_club_membership'}])
        for eligibility in ['f', '', None]:
            with patch.object(seed, 'q', return_value=[['club', 'horse', eligibility]]):
                with self.assertRaisesRegex(seed.SeedEligibilityError, 'playable, funded, seated, or not retired'):
                    seed.playable_memberships('person_is_eligible')

    def test_membership_query_copy_and_budget_failures_cannot_be_skipped(self):
        seed_spec = importlib.util.spec_from_file_location('seed_extract_failure', Path(__file__).with_name('seed-extract.py'))
        seed = importlib.util.module_from_spec(seed_spec)
        seed_spec.loader.exec_module(seed)
        for failure in ['eligibility', 'budget', 'copy']:
            def query(sql):
                if 'pg_total_relation_size' in sql:
                    return [['public', 'club_members', '1', str(seed.BYTE_CAP + 1 if failure == 'budget' else 20000)]]
                if 'select club_id,user_id' in sql:
                    if failure == 'eligibility':
                        raise RuntimeError('database unreadable')
                    return []
                if 'select count(*)' in sql:
                    return [['1']]
                return []
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as folder, \
                 patch.object(seed, 'OUT', folder), patch.object(seed, 'q', side_effect=query), \
                 patch.object(seed, 'copy_out', side_effect=RuntimeError('copy unreadable')):
                with self.assertRaises(seed.SeedEligibilityError):
                    seed.main()



class AFailedStepNamesItsCause(unittest.TestCase):
    """2026-11-26: run 45921051609 was refused with only "exit status 1"."""

    def test_a_failed_logged_step_carries_the_tail_of_its_log(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / 'hand-native.log'
            script = 'import sys\nfor i in range(60): print("line", i)\nprint("AssertionError: receipt missing")\nsys.exit(1)\n'
            with patch.object(qualification, 'DEADLINE', qualification.time.monotonic() + 60), \
                 patch.object(qualification, 'COMMANDS', []):
                with self.assertRaises(RuntimeError) as caught:
                    qualification.run(['python3', '-c', script], log=log)
            message = str(caught.exception)
            self.assertIn('returned non-zero exit status 1', message)
            self.assertIn('last lines of hand-native.log', message)
            self.assertIn('AssertionError: receipt missing', message)
            self.assertNotIn('line 0\n', message)
            self.assertIsInstance(caught.exception.__cause__, subprocess.CalledProcessError)

    def test_the_tail_is_bounded(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / 'big.log'
            log.write_text('x' * 20000 + '\n')
            self.assertLessEqual(len(qualification.log_tail(log)), qualification.LOG_TAIL_BYTES)
            self.assertIn('log unreadable', qualification.log_tail(Path(tmp) / 'missing.log'))


class QualificationBuildCachingAndParallelProbes(unittest.TestCase):
    """2026-11-27: speed up certification without weakening any assertion."""

    def test_dockerfiles_install_dependencies_before_copying_full_tree(self):
        src = Path(__file__).with_name('qualify-tournament-freeze-fixes.py').read_text()
        node_idx = src.index("Qualification.node').write_text(")
        node_end = src.index("run(['docker', 'build', '-f', 'Qualification.node'", node_idx)
        node_block = src[node_idx:node_end]
        self.assertLess(
            node_block.index('COPY server/package.json server/package-lock.json ./'),
            node_block.index('RUN npm ci --include=dev --no-audit --no-fund'),
        )
        self.assertLess(
            node_block.index('RUN node scripts/build-public-hist215-native.mjs'),
            node_block.index('COPY . /source'),
        )

        pg_idx = src.index('native_dependencies = (')
        pg_end = src.index("run(['docker', 'build', '--platform', pg_platform", pg_idx)
        pg_block = src[pg_idx:pg_end]
        self.assertIn('COPY --chown=postgres:postgres server/package.json server/package-lock.json /source/server/', pg_block)
        self.assertIn('chown -R postgres:postgres /source/server/node_modules', pg_block)
        self.assertLess(
            pg_block.index('+ native_dependencies'),
            pg_block.index('COPY --chown=postgres:postgres . /source'),
        )

    def test_native_probes_run_bounded_concurrently_with_isolated_tmpdirs(self):
        src = Path(__file__).with_name('qualify-tournament-freeze-fixes.py').read_text()
        self.assertGreaterEqual(qualification.MAX_NATIVE_PROBE_WORKERS, 2)
        self.assertLessEqual(qualification.MAX_NATIVE_PROBE_WORKERS, 4)
        self.assertIn('ThreadPoolExecutor(max_workers=MAX_NATIVE_PROBE_WORKERS)', src)
        self.assertIn('for future in as_completed(futures):', src)
        self.assertIn("subprocess.run(['docker', 'rm', '-f', container], capture_output=True)", src)
        self.assertIn('cancel_futures=True', src)
        self.assertIn('TMPDIR=/evidence/tmp-awards', src)
        self.assertIn('TMPDIR=/evidence/tmp-feeders', src)
        self.assertNotIn('TMPDIR=/evidence\'', src)
        self.assertIn('with COMMANDS_LOCK:', src)

    def test_a_timed_out_logged_step_carries_the_tail_of_its_log(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / 'hung-probe.log'
            script = 'import sys, time\nprint("last progress before hang", flush=True)\ntime.sleep(30)\n'
            with patch.object(qualification, 'DEADLINE', qualification.time.monotonic() + 0.35), \
                 patch.object(qualification, 'COMMANDS', []):
                with self.assertRaises(RuntimeError) as caught:
                    qualification.run(['python3', '-c', script], log=log)
            message = str(caught.exception)
            self.assertIn('last lines of hung-probe.log', message)
            self.assertIn('last progress before hang', message)
            self.assertIsInstance(caught.exception.__cause__, subprocess.TimeoutExpired)

    def test_sigterm_converts_to_system_exit_and_dockerignore_is_root_anchored(self):
        import signal
        with self.assertRaises(SystemExit) as caught:
            qualification._handle_sigterm(signal.SIGTERM, None)
        self.assertEqual(caught.exception.code, 128 + signal.SIGTERM)
        src = Path(__file__).with_name('qualify-tournament-freeze-fixes.py').read_text()
        self.assertIn('signal.signal(signal.SIGTERM, _handle_sigterm)', src)
        self.assertIn('except BaseException as error:', src)
        self.assertIn('shutil.rmtree(scratch, ignore_errors=True)', src)
        self.assertIn(".dockerignore').write_text(", src)
        self.assertIn("Qualification.node.dockerignore').write_text(", src)
        # Every .dockerignore entry MUST be root-anchored ('/...') so '/src' never
        # excludes 'server/src' inside Docker BuildKit.
        for excluded in (
            '/docs',
            '/src',
            '/.github',
            '/scripts/qualification',
            '/public',
            '/art-source',
            '/design',
            '/android',
            '/ios',
            '/dist',
            '/dist-prerender',
            '/dist-native',
            '/graphify-out',
        ):
            self.assertIn(excluded, qualification.DOCKERIGNORE_EXCLUDES)
        for entry in qualification.DOCKERIGNORE_EXCLUDES + qualification.NODE_DOCKERIGNORE_EXTRA_EXCLUDES:
            self.assertTrue(entry.startswith('/'), f'must be root-anchored: {entry}')
            self.assertFalse(entry.endswith('/'), f'no trailing slash: {entry}')
            # NEVER exclude /server or any subdirectory inside /server/ (e.g.
            # /server/src/benchmark is imported at runtime by HorsePhase13Authority.ts
            # and /server/release-evidence is read at runtime by HorseQualifiedAuthority.ts;
            # incident 46135124209, 2026-11-28).
            self.assertFalse(
                entry == '/server' or entry.startswith('/server/'),
                f'must never exclude any path under /server/: {entry}',
            )
        required_pg_paths = (
            '/server',
            '/server/src',
            '/server/package.json',
            '/scripts/ci',
            '/scripts/dev/fixtures/mtt-blind-contract',
            '/supabase',
            '/supabase/migrations',
            '/tests',
            '/tests/unit/fixtureNativeCi.test.ts',
            '/tests/fixtures/satellite-value-awards',
            '/tests/fixtures/satellite-single-value-awards',
            '/tests/fixtures/legacy-engine-checkpoint',
        )
        for required in required_pg_paths:
            for excluded in qualification.DOCKERIGNORE_EXCLUDES:
                self.assertFalse(
                    required == excluded or required.startswith(excluded + '/'),
                    f'required path {required} excluded by {excluded}',
                )
        # Bidirectional protection (incidents 46135124209 & 46148552900, 2026-11-28):
        # NEVER carve sub-exclusions inside /server, /supabase, /scripts/ci, or /tests
        # in DOCKERIGNORE_EXCLUDES because native PG probes dynamically load fixtures.
        for protected_root in ('/server', '/supabase', '/scripts/ci', '/tests'):
            for excluded in qualification.DOCKERIGNORE_EXCLUDES:
                self.assertFalse(
                    excluded == protected_root or excluded.startswith(protected_root + '/'),
                    f'must never exclude any path under {protected_root}: {excluded}',
                )
        for extra in ('/scripts', '/supabase', '/tests'):
            self.assertIn(extra, qualification.NODE_DOCKERIGNORE_EXTRA_EXCLUDES)
        for required_node in ('/server', '/server/src', '/server/package.json', '/server/native'):
            for excluded in qualification.DOCKERIGNORE_EXCLUDES + qualification.NODE_DOCKERIGNORE_EXTRA_EXCLUDES:
                self.assertFalse(
                    required_node == excluded or required_node.startswith(excluded + '/'),
                    f'Qualification.node path {required_node} excluded by {excluded}',
                )

    def test_fail_fast_cancels_queued_probes_before_docker_rm_and_returns_immediately(self):
        import threading
        import time

        self.assertTrue(
            hasattr(qualification, 'run_native_probes'),
            'qualify-tournament-freeze-fixes.py must expose run_native_probes() with shared cancel_event',
        )
        containers = [f'probe-{i}' for i in range(1, 6)]
        probe_jobs = [
            (['docker', 'run', '--rm', '--name', c, 'img', f'job-{i}.py'], Path(f'/tmp/job-{i}.log'))
            for i, c in enumerate(containers, 1)
        ]
        started = []
        started_lock = threading.Lock()
        running_gates = {c: threading.Event() for c in containers[1:]}
        both_siblings_entered = threading.Event()
        removed = []

        def fake_run(argv, *, log=None):
            name = argv[argv.index('--name') + 1]
            with started_lock:
                started.append(name)
                if 'probe-2' in started and 'probe-3' in started:
                    both_siblings_entered.set()
            if name == 'probe-1':
                # Wait briefly so probe-2 and probe-3 occupy the remaining 2 worker slots,
                # leaving probe-4 and probe-5 queued in the ThreadPoolExecutor.
                both_siblings_entered.wait(timeout=2.0)
                raise RuntimeError('probe-1 failed fast')
            # Running sibling blocks until docker rm -f kills it.
            running_gates[name].wait(timeout=5.0)
            raise RuntimeError(f'{name} terminated')

        def fake_subprocess_run(argv, **kwargs):
            if argv[:3] == ['docker', 'rm', '-f']:
                c = argv[3]
                removed.append(c)
                if c in running_gates:
                    running_gates[c].set()
            return subprocess.CompletedProcess(argv, 0, '', '')

        t0 = time.monotonic()
        with patch.object(qualification, 'MAX_NATIVE_PROBE_WORKERS', 3), \
             patch.object(qualification, 'run', side_effect=fake_run), \
             patch.object(qualification.subprocess, 'run', side_effect=fake_subprocess_run):
            with self.assertRaisesRegex(RuntimeError, 'probe-1 failed fast'):
                qualification.run_native_probes(probe_jobs, containers)
        elapsed = time.monotonic() - t0
        self.assertLess(elapsed, 2.5, f'fail-fast shutdown stalled for {elapsed:.2f}s')
        self.assertNotIn('probe-4', started, 'queued probe-4 must never invoke docker run after fail-fast')
        self.assertNotIn('probe-5', started, 'queued probe-5 must never invoke docker run after fail-fast')
        for c in containers:
            self.assertGreaterEqual(
                removed.count(c),
                2,
                f'expected initial + final docker rm -f cleanup pass for {c}, got {removed}',
            )

    def test_fm1_static_guard_no_referenced_qualification_path_is_dockerignored(self):
        import re

        repo_root = Path(__file__).resolve().parents[2]
        qual_src = Path(__file__).with_name('qualify-tournament-freeze-fixes.py').read_text(encoding='utf-8')
        sat_src = (repo_root / 'scripts' / 'ci' / 'test-satellite-qualifiers.py').read_text(encoding='utf-8')

        def is_excluded(repo_rel_path: str, excludes: tuple[str, ...]) -> str | None:
            anchored = '/' + repo_rel_path.lstrip('/')
            for pattern in excludes:
                if anchored == pattern or anchored.startswith(pattern + '/'):
                    return pattern
            return None

        # 1) Every repo-relative path referenced in qualify-tournament-freeze-fixes.py and test-satellite-qualifiers.py
        path_re = re.compile(r"""['"]((?:server|scripts|supabase|tests)/[A-Za-z0-9_./-]+)['"]""")
        pg_referenced = set(path_re.findall(qual_src)) | set(path_re.findall(sat_src))
        # Also explicitly include MIGRATION and award migration string
        pg_referenced.add(qualification.MIGRATION)
        self.assertGreater(len(pg_referenced), 15, 'expected to extract referenced qualification paths')
        for rel in sorted(pg_referenced):
            hit = is_excluded(rel, qualification.DOCKERIGNORE_EXCLUDES)
            self.assertIsNone(
                hit,
                f'FM1 regression: Qualification.pg path {rel!r} is excluded by DOCKERIGNORE_EXCLUDES entry {hit!r}',
            )

        # 2) Every Vitest test file in TESTS and the satellite tests.extend([...]) list (under /server/)
        node_excludes = qualification.DOCKERIGNORE_EXCLUDES + qualification.NODE_DOCKERIGNORE_EXTRA_EXCLUDES
        vitest_paths = list(qualification.TESTS)
        ext_match = re.search(r'tests\.extend\(\[(.*?)\]\)', qual_src, re.S)
        self.assertIsNotNone(ext_match, 'expected tests.extend([...]) block in qualify-tournament-freeze-fixes.py')
        vitest_paths.extend(re.findall(r"""['"](src/[^'"]+\.test\.ts)['"]""", ext_match.group(1)))
        self.assertGreaterEqual(len(vitest_paths), len(qualification.TESTS) + 10)
        for vt in vitest_paths:
            rel = f'server/{vt}'
            self.assertTrue((repo_root / rel).is_file(), f'referenced Vitest file missing from repo: {rel}')
            hit = is_excluded(rel, node_excludes)
            self.assertIsNone(
                hit,
                f'FM1 regression: Qualification.node Vitest path {rel!r} is excluded by {hit!r}',
            )
        for node_input in (
            'server/Dockerfile',
            'server/package.json',
            'server/package-lock.json',
            'server/native/public_hist215_wtl.cc',
            'server/scripts/build-public-hist215-native.mjs',
        ):
            self.assertTrue((repo_root / node_input).is_file(), f'node build input missing: {node_input}')
            hit = is_excluded(node_input, node_excludes)
            self.assertIsNone(
                hit,
                f'FM1 regression: Qualification.node build input {node_input!r} is excluded by {hit!r}',
            )

    def test_node_and_native_qualification_tracks_run_concurrently_with_shared_fail_fast(self):
        import threading
        import time

        self.assertTrue(
            hasattr(qualification, 'run_qualification_tracks'),
            'qualify-tournament-freeze-fixes.py must expose run_qualification_tracks() for parallel Node + Native tracks',
        )
        # 1) Proves genuine concurrency: both tracks wait on each other's entered event.
        node_entered = threading.Event()
        native_entered = threading.Event()
        both_saw_overlap = []

        def node_ok():
            node_entered.set()
            both_saw_overlap.append(native_entered.wait(timeout=2.0))
            return {'nodeQualificationImage': 'sha256:node', 'sourceBranchTests': {'passed': 358, 'failed': 0}}

        def native_ok():
            native_entered.set()
            both_saw_overlap.append(node_entered.wait(timeout=2.0))
            return {'nativeHandAssertions': 54, 'nativeF06Cases': 1731}

        cancel_ok = threading.Event()
        res_node, res_native = qualification.run_qualification_tracks(
            node_ok, native_ok, ['c-node', 'c-hand'], cancel_ok
        )
        self.assertEqual(both_saw_overlap, [True, True], 'Node and Native tracks must overlap concurrently')
        self.assertEqual(res_node['sourceBranchTests']['passed'], 358)
        self.assertEqual(res_native['nativeHandAssertions'], 54)
        self.assertFalse(cancel_ok.is_set())

        # 2) Proves shared fail-fast: when Node fails, cancel_event fires and all containers are force-removed.
        all_containers = ['freeze-node-x', 'freeze-hand-x', 'freeze-f06-x', 'freeze-sat-x']
        cancel_fail = threading.Event()
        native_started = threading.Event()
        native_gate = threading.Event()
        removed = []

        def node_boom():
            native_started.wait(timeout=2.0)
            raise RuntimeError('focused test verdict is not a passing executed result')

        def native_slow():
            native_started.set()
            native_gate.wait(timeout=5.0)
            raise RuntimeError('native terminated by fail-fast')

        def fake_subprocess_run(argv, **kwargs):
            if argv[:3] == ['docker', 'rm', '-f']:
                removed.append(argv[3])
                if argv[3] == 'freeze-hand-x':
                    native_gate.set()
            return subprocess.CompletedProcess(argv, 0, '', '')

        t0 = time.monotonic()
        with patch.object(qualification.subprocess, 'run', side_effect=fake_subprocess_run):
            with self.assertRaisesRegex(RuntimeError, 'focused test verdict'):
                qualification.run_qualification_tracks(node_boom, native_slow, all_containers, cancel_fail)
        elapsed = time.monotonic() - t0
        self.assertLess(elapsed, 2.5, f'parallel track fail-fast stalled for {elapsed:.2f}s')
        self.assertTrue(cancel_fail.is_set(), 'shared cancel_event must be set on track failure')
        for c in all_containers:
            self.assertGreaterEqual(
                removed.count(c),
                2,
                f'expected initial + final docker rm -f cleanup for {c}, got {removed}',
            )

    def test_main_wires_concurrent_qualification_tracks_without_weakening_assertions(self):
        src = Path(__file__).with_name('qualify-tournament-freeze-fixes.py').read_text(encoding='utf-8')
        self.assertIn('run_qualification_tracks(', src)
        self.assertIn('cancel_event=cancel_event', src)
        self.assertIn("report['restoredFunctionBefore'] = readback()", src)
        self.assertIn("report['restoredFunctionAfter'] = readback()", src)
        self.assertIn("report['runningAfter'] = identity(args.sha)", src)

    def test_vcpu_worker_budget_caps_native_probes_for_live_standby_headroom(self):
        # 8-vCPU ca-backup host: Node (--cpus 2) + MAX_NATIVE_PROBE_WORKERS (2 x --cpus 2)
        # = 6 vCPUs peak, preserving 2 full vCPUs headroom for the live standby engine.
        self.assertEqual(
            qualification.MAX_NATIVE_PROBE_WORKERS,
            2,
            'MAX_NATIVE_PROBE_WORKERS must be capped at 2 during Node + Native overlap to keep 2 vCPUs headroom on 8-vCPU ca-backup',
        )
        src = Path(__file__).with_name('qualify-tournament-freeze-fixes.py').read_text(encoding='utf-8')
        self.assertIn("'--cpus', '2'", src)
        peak_vcpus = 2 + (qualification.MAX_NATIVE_PROBE_WORKERS * 2)
        self.assertLessEqual(peak_vcpus, 6, f'peak qualification vCPUs {peak_vcpus} leaves <2 vCPUs headroom on 8-vCPU host')

    def test_fail_fast_terminates_active_popen_subprocesses_immediately(self):
        import threading
        import time

        self.assertTrue(hasattr(qualification, 'ACTIVE_PROCS'))
        self.assertTrue(hasattr(qualification, 'cancel_active_subprocesses'))

        with tempfile.TemporaryDirectory() as tmp:
            build_log = Path(tmp) / 'native-build.log'
            marker_file = Path(tmp) / 'started.marker'
            # Simulate a 30s docker build Popen that would otherwise block pool.shutdown(wait=True).
            build_script = (
                f'from pathlib import Path; import time; '
                f'Path({str(marker_file)!r}).write_text("started"); '
                f'time.sleep(30)'
            )
            cancel_ev = threading.Event()

            def native_long_build():
                qualification.run(['python3', '-c', build_script], log=build_log)

            def node_fast_fail():
                deadline = time.monotonic() + 5.0
                while not marker_file.exists() and time.monotonic() < deadline:
                    time.sleep(0.02)
                self.assertTrue(marker_file.exists(), 'simulated docker build subprocess never started')
                raise RuntimeError('node track failed during sibling build')

            t0 = time.monotonic()
            with patch.object(qualification, 'DEADLINE', time.monotonic() + 60), \
                 patch.object(qualification, 'COMMANDS', []), \
                 patch.object(qualification.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, '', '')):
                with self.assertRaisesRegex(RuntimeError, 'node track failed during sibling build'):
                    qualification.run_qualification_tracks(
                        node_fast_fail,
                        native_long_build,
                        ['freeze-node-z', 'freeze-hand-z'],
                        cancel_ev,
                    )
            elapsed = time.monotonic() - t0
            self.assertLess(
                elapsed,
                3.0,
                f'fail-fast blocked {elapsed:.2f}s waiting on active Popen subprocess instead of terminating it immediately',
            )
            self.assertTrue(cancel_ev.is_set())
            with qualification.ACTIVE_PROCS_LOCK:
                self.assertEqual(len(qualification.ACTIVE_PROCS), 0, 'ACTIVE_PROCS leaked after cancellation')

    def _assert_origin_survives_cancelled_sibling_finishing_first(self, origin_track):
        import signal
        import threading
        import time
        from concurrent.futures import ThreadPoolExecutor

        with tempfile.TemporaryDirectory() as tmp:
            marker = Path(tmp) / 'started.marker'
            build_log = Path(tmp) / 'sibling-build.log'
            origin = RuntimeError(f'{origin_track} originating failure')
            cause = ValueError('original qualification evidence failed')
            origin_thread = []
            cancelled_future_done = threading.Event()
            origin_waits = []
            completed_errors = []
            children = []
            cancel_event = threading.Event()
            real_cancel = qualification.cancel_active_subprocesses
            real_run = qualification.run
            real_popen = subprocess.Popen

            def is_cancelled_child(error):
                return (isinstance(error, RuntimeError)
                        and isinstance(error.__cause__, subprocess.CalledProcessError)
                        and error.__cause__.returncode == -signal.SIGTERM)

            class ObservedPool(ThreadPoolExecutor):
                def submit(self, fn, *args, **kwargs):
                    future = super().submit(fn, *args, **kwargs)

                    def completed(done):
                        if not done.cancelled():
                            error = done.exception()
                            if error is not None:
                                completed_errors.append(error)
                                if is_cancelled_child(error):
                                    cancelled_future_done.set()

                    future.add_done_callback(completed)
                    return future

            def tracked_popen(*args, **kwargs):
                child = real_popen(*args, **kwargs)
                children.append(child)
                return child

            def cancel_then_hold_origin():
                real_cancel()
                if origin_thread == [threading.get_ident()]:
                    # Force the cancelled sibling's Future to finish before the
                    # initiating handler returns, without a scheduling sleep.
                    origin_waits.append(cancelled_future_done.wait(timeout=2.0))

            def fail_origin():
                deadline = time.monotonic() + 5.0
                while not marker.exists() and time.monotonic() < deadline:
                    time.sleep(0.01)
                self.assertTrue(marker.exists(), 'sibling subprocess never started')
                origin_thread.append(threading.get_ident())
                raise origin from cause

            def run_command(argv, **kwargs):
                if argv == ['failing-native-probe']:
                    return fail_origin()
                return real_run(argv, **kwargs)

            def long_build():
                script = (f'from pathlib import Path; import time; '
                          f'Path({str(marker)!r}).write_text("started"); time.sleep(30)')
                return qualification.run([qualification.sys.executable, '-c', script], log=build_log)

            def native_probes():
                return qualification.run_native_probes(
                    [(['failing-native-probe'], Path(tmp) / 'probe.log')],
                    ['native-probe'], cancel_event=cancel_event)

            node = fail_origin if origin_track == 'node' else long_build
            native = long_build if origin_track == 'node' else native_probes
            started = time.monotonic()
            with patch.object(qualification, 'DEADLINE', time.monotonic() + 60), \
                 patch.object(qualification, 'COMMANDS', []), \
                 patch.object(qualification, 'ThreadPoolExecutor', ObservedPool), \
                 patch.object(qualification, 'cancel_active_subprocesses', side_effect=cancel_then_hold_origin), \
                 patch.object(qualification, 'run', side_effect=run_command), \
                 patch.object(subprocess, 'Popen', side_effect=tracked_popen), \
                 patch.object(subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, '', '')):
                with self.assertRaises(RuntimeError) as caught:
                    qualification.run_qualification_tracks(node, native, ['node', 'native'], cancel_event)

            self.assertLess(time.monotonic() - started, 3.0, 'fail-fast waited for the long build')
            self.assertTrue(cancel_event.is_set())
            self.assertEqual(origin_waits, [True], 'cancelled Future did not finish before the origin')
            self.assertTrue(is_cancelled_child(completed_errors[0]))
            self.assertIn(origin, completed_errors)
            self.assertEqual(len(children), 1)
            self.assertIsNotNone(children[0].poll(), 'cancelled child survived qualification')
            with qualification.ACTIVE_PROCS_LOCK:
                self.assertEqual(len(qualification.ACTIVE_PROCS), 0)
            self.assertIs(caught.exception, origin)
            self.assertIs(caught.exception.__cause__, cause)

    def test_node_failure_survives_cancelled_sibling_future_finishing_first(self):
        self._assert_origin_survives_cancelled_sibling_finishing_first('node')

    def test_nested_probe_failure_survives_cancelled_node_future_finishing_first(self):
        self._assert_origin_survives_cancelled_sibling_finishing_first('native probe')

    def test_coordinator_interrupt_is_not_replaced_by_worker_failure(self):
        import threading

        for mode in ('tracks', 'probes'):
            for interrupt in (SystemExit(143), KeyboardInterrupt()):
                with self.subTest(mode=mode, interrupt=type(interrupt).__name__):
                    cancelling = threading.Event()
                    release_worker = threading.Event()
                    cancel_event = threading.Event()
                    removed = []

                    def worker_failure(*_args, **_kwargs):
                        raise RuntimeError('worker failure before coordinator interrupt')

                    def hold_worker_cleanup():
                        if threading.current_thread() is not threading.main_thread():
                            cancelling.set()
                            self.assertTrue(release_worker.wait(timeout=2.0))

                    def interrupt_coordinator(_futures):
                        try:
                            self.assertTrue(cancelling.wait(timeout=2.0))
                            raise interrupt
                        finally:
                            release_worker.set()

                    def remove_container(argv, **_kwargs):
                        removed.append(argv)
                        return subprocess.CompletedProcess(argv, 0, '', '')

                    with patch.object(qualification, 'as_completed', side_effect=interrupt_coordinator), \
                         patch.object(qualification, 'cancel_active_subprocesses', side_effect=hold_worker_cleanup), \
                         patch.object(qualification, 'run', side_effect=worker_failure), \
                         patch.object(subprocess, 'run', side_effect=remove_container):
                        with self.assertRaises(type(interrupt)) as caught:
                            if mode == 'tracks':
                                qualification.run_qualification_tracks(
                                    worker_failure, lambda: cancel_event.wait(1.0), ['worker'], cancel_event)
                            else:
                                qualification.run_native_probes(
                                    [(['worker'], Path('unused.log'))], ['worker'], cancel_event)
                    self.assertIs(caught.exception, interrupt)
                    self.assertEqual(removed, [['docker', 'rm', '-f', 'worker']] * 2)
                    with qualification.ACTIVE_PROCS_LOCK:
                        self.assertEqual(len(qualification.ACTIVE_PROCS), 0)

    def test_sigterm_ignored_during_finally_cleanup_and_archive_omits_dockerignored_dirs(self):
        src = Path(__file__).with_name('qualify-tournament-freeze-fixes.py').read_text()
        main_src = src[src.index('def main():'):]
        finally_idx = main_src.index('\n    finally:\n')
        finally_block = main_src[finally_idx:]
        ign_idx = finally_block.index('signal.signal(signal.SIGTERM, signal.SIG_IGN)')
        rm_idx = finally_block.index("subprocess.run(['docker', 'rm', '-f', container]")
        img_idx = finally_block.index("subprocess.run(['docker', 'image', 'rm', tag]")
        rmtree_idx = finally_block.index('shutil.rmtree(scratch, ignore_errors=True)')
        restore_idx = finally_block.index('signal.signal(signal.SIGTERM, prev_sigterm)')
        self.assertLess(ign_idx, rm_idx)
        self.assertLess(rm_idx, restore_idx)
        self.assertLess(img_idx, restore_idx)
        self.assertLess(rmtree_idx, restore_idx)

        self.assertTrue(
            hasattr(qualification, 'ARCHIVE_PATHS'),
            'qualify-tournament-freeze-fixes.py must declare ARCHIVE_PATHS without dockerignored trees',
        )
        for omitted in ('src', 'docs', '.github'):
            self.assertNotIn(omitted, qualification.ARCHIVE_PATHS)
        for required in ('server', 'scripts', 'supabase', 'tests', 'package.json', 'package-lock.json', 'tsconfig.json'):
            self.assertIn(required, qualification.ARCHIVE_PATHS)


if __name__ == '__main__':
    unittest.main()
