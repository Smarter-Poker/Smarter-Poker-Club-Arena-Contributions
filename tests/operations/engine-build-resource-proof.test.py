"""Original build evidence parsing; real Linux containment remains a separate gate."""
import importlib.util
import json
from pathlib import Path
import re
import unittest

spec = importlib.util.spec_from_file_location(
    'engine_resource_proof', Path(__file__).with_name('engine-build-resource-proof.py'))
proof = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proof)


class OriginalBuildResourceEvidenceTests(unittest.TestCase):
    boundary = f'ENGINE_BUILD_RESOURCE_BOUNDARY=memory:{proof.LIMIT},swap:0,cpu:100000 100000'

    def test_real_calculator_qualification_and_refusal_guard_run_in_existing_gate(self):
        root = Path(__file__).resolve().parents[2]
        workflow = (root / '.github/workflows/engine-build-resource-proof.yml').read_text()
        for command in ('node --test scripts/qualify-equity-memory.test.mjs',
                        'node scripts/qualify-equity-memory.mjs 1200 > ../work/engine-build-resource-proof/equity-memory-linux.json'):
            self.assertIn(command, workflow)
        self.assertIn('      - server/scripts/qualify-equity-memory.mjs', workflow)
        self.assertIn('      - server/scripts/qualify-equity-memory.test.mjs', workflow)
        self.assertIn('          path: work/engine-build-resource-proof/', workflow)
        self.assertIn('          NODE_OPTIONS: --max-old-space-size=6144', workflow)

    def test_controlled_native_clock_is_only_a_disposable_fixture(self):
        import tempfile
        import hashlib
        root = Path(__file__).resolve().parents[2]
        source = root / 'tests/operations/legacy-census-clock.cc'
        with tempfile.TemporaryDirectory(prefix='census-clock-') as directory:
            library, receipt = proof.prepare_census_clock(Path(directory))
            self.assertEqual(receipt['source_sha256'], hashlib.sha256(source.read_bytes()).hexdigest())
            self.assertEqual(receipt['library_sha256'], hashlib.sha256(library.read_bytes()).hexdigest())
            self.assertIn('not-latency', receipt['scope'])
            self.assertEqual(proof.census_clock_args('scan-deadline', library), [
                '--mount', f'type=bind,src={library},dst=/qualification-clock.so,readonly',
                '--env', 'LD_PRELOAD=/qualification-clock.so',
                '--env', 'CENSUS_QUALIFICATION_CLOCK_IMAGE=/app/native/legacy-census/legacy-census.node'])
            for scenario in ['bounded', 'near-limit', 'at-cap', 'overflow', 'eed-profile',
                             'profile-refusal', 'process-refusal', 'deadline-refusal',
                             'headroom-refusal', 'cache-saturation', 'cache-depth-boundaries']:
                self.assertEqual(proof.census_clock_args(scenario, library), [])
        workflow = (root / '.github/workflows/engine-build-resource-proof.yml').read_text()
        self.assertIn('      - tests/operations/legacy-census-clock.cc', workflow)
        fixture = (root / 'tests/operations/legacy-census-native.mjs').read_text()
        for assertion in ['diag.validPredicateVisits,98', 'diag.deadlineRefused,true',
                          'diag.arrayAllocated,false', 'Object.hasOwn(globalThis,key),false']:
            self.assertIn(assertion, fixture)

    def test_no_resolve_emitter_selects_actual_imported_runtime_json(self):
        root = Path(__file__).resolve().parents[2] / 'server'
        config = json.loads((root / 'tsconfig.emit.json').read_text())
        self.assertTrue(config['compilerOptions']['noResolve'])
        selected = {(root / name).resolve() for name in config.get('files', [])}
        runtime_cfg = json.loads((root / 'tsconfig.runtime.json').read_text())
        src_excludes = [p for p in runtime_cfg.get('exclude', []) if p.startswith('src/')]
        docker_rules = {
            line.strip()
            for line in (root / '.dockerignore').read_text().splitlines()
            if line.strip() and not line.strip().startswith('#')
        }
        # Two-way symmetry: every src/ exclude in tsconfig.runtime.json must exist in .dockerignore.
        self.assertLessEqual(set(src_excludes), docker_rules)

        def compile_glob(rule: str) -> re.Pattern:
            norm = re.sub(r'/+', '/', rule.strip().lstrip('./').strip('/'))
            segs = norm.split('/')
            parts = []
            for idx, seg in enumerate(segs):
                if seg == '**':
                    if idx == len(segs) - 1:
                        parts.append('(?:/.*)?' if parts else '.*')
                    else:
                        parts.append('/(?:.+/)?' if parts else '(?:.+/)?')
                else:
                    if parts and not parts[-1].endswith('/)?'):
                        parts.append('/')
                    escaped = re.escape(seg).replace(r'\*', '[^/]*').replace(r'\?', '[^/]')
                    parts.append(escaped)
            return re.compile('^' + ''.join(parts) + '$')

        compiled_excludes = [compile_glob(rule) for rule in src_excludes]

        def is_excluded(server_rel: str) -> bool:
            segs = server_rel.split('/')
            for end in range(1, len(segs) + 1):
                prefix = '/'.join(segs[:end])
                if any(rx.match(prefix) for rx in compiled_excludes):
                    return True
            return False

        json_import_re = re.compile(
            r'''(?:\bfrom\s+|(?:^|[;\n])\s*import\s+|\bimport\s*\(|\brequire\s*\()\s*['"]([^'"]+\.json)['"]''',
            re.MULTILINE,
        )
        imported = set()
        for source in (root / 'src').rglob('*.ts'):
            if source.name.endswith('.d.ts'):
                continue
            server_rel = source.relative_to(root).as_posix()
            if is_excluded(server_rel):
                continue
            for name in json_import_re.findall(source.read_text()):
                if name.startswith('.'):
                    dependency = (source.parent / name).resolve()
                    self.assertTrue(dependency.is_file(), str(dependency))
                    imported.add(dependency)
        self.assertTrue(imported, 'the runtime JSON import census must not disappear')
        self.assertLessEqual(imported, selected, 'noResolve cannot discover imported JSON outside its explicit roots')

    def output(self, peak, boundary=None):
        return f'{boundary if boundary is not None else self.boundary}\nENGINE_BUILD_MEMORY_PEAK_BYTES={peak}\n'

    def test_fault_retains_live_cgroup_evidence(self):
        from unittest.mock import patch
        with patch.object(proof, 'inspect', return_value={'State': {'Running': True}}), patch.object(proof, 'counter', side_effect=[{'oom_kill': 2}, '2048']):
            receipt = proof.verified_oom_fault(1, {'oom_kill': 1})
        self.assertEqual(receipt['oom_evidence_source'], 'cgroup_memory_events')
        self.assertEqual(receipt['events_after'], {'oom_kill': 2})

    def test_fault_accepts_only_proved_container_oom_and_keeps_missing_counters_unknown(self):
        from unittest.mock import patch
        state = {'Running': False, 'OOMKilled': True, 'ExitCode': 137}
        with patch.object(proof, 'inspect', return_value={'State': state}), patch.object(proof, 'counter') as counter:
            receipt = proof.verified_oom_fault(1, {'oom_kill': 0})
            counter.assert_not_called()
        self.assertEqual(receipt['fault_builder_state'], state)
        self.assertIsNone(receipt['events_after'])
        self.assertIsNone(receipt['memory_peak'])

    def test_fault_handles_daemon_exit_between_inspect_and_exec(self):
        from unittest.mock import patch
        states = [{'State': {'Running': True}}, {'State': {'Running': False, 'OOMKilled': True, 'ExitCode': 137}}]
        with patch.object(proof, 'inspect', side_effect=states), patch.object(proof, 'counter', side_effect=RuntimeError('cannot exec in a stopped state')):
            receipt = proof.verified_oom_fault(1, {'oom_kill': 0})
        self.assertEqual(receipt['oom_evidence_source'], 'docker_container_oom_state')

    def test_fault_refuses_success_unexplained_stop_and_unreadable_live_counters(self):
        from unittest.mock import patch
        with self.assertRaisesRegex(RuntimeError, 'OOM kill'):
            proof.verified_oom_fault(0, {'oom_kill': 0})
        for state in ({'Running': False}, {'Running': False, 'OOMKilled': False, 'ExitCode': 137}, {'Running': False, 'OOMKilled': True, 'ExitCode': 1}):
            with patch.object(proof, 'inspect', return_value={'State': state}), self.assertRaisesRegex(RuntimeError, 'authoritative OOM'):
                proof.verified_oom_fault(1, {'oom_kill': 0})
        with patch.object(proof, 'inspect', return_value={'State': {'Running': True}}), patch.object(proof, 'counter', side_effect=RuntimeError('unreadable')), self.assertRaisesRegex(RuntimeError, 'unreadable'):
            proof.verified_oom_fault(1, {'oom_kill': 0})

    def test_live_fault_requires_an_increased_kill_counter(self):
        from unittest.mock import patch
        with patch.object(proof, 'inspect', return_value={'State': {'Running': True}}), patch.object(proof, 'counter', side_effect=[{'oom_kill': 1}, '2048']), self.assertRaisesRegex(RuntimeError, 'OOM kill'):
            proof.verified_oom_fault(1, {'oom_kill': 1})

    def test_disposable_builder_retains_limits_and_source_refs(self):
        from unittest.mock import patch
        import tempfile
        with tempfile.TemporaryDirectory() as temp, patch.object(proof, 'run') as run:
            proof.prepare_cached_builder(Path(temp) / 'buildkitd.toml')
            config = (Path(temp) / 'buildkitd.toml').read_text()
            self.assertIn('[registry."docker.io"]\n  mirrors = ["mirror.gcr.io"]', config)
            self.assertIn('max-parallelism = 1', config)
            args = run.call_args_list[-1].args[0]
            for value in (f'memory={proof.LIMIT}', f'memory-swap={proof.LIMIT}',
                          'cpu-period=100000', 'cpu-quota=100000', 'restart-policy=no'):
                self.assertIn(value, args)
            self.assertIn('image=moby/buildkit@sha256:28a898719c18a33f4e8000685287fa36fd0dd9560c6440227d3a732d79bb41d8', args)
            self.assertEqual(proof.NODE, 'mirror.gcr.io/library/node:22-slim@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5')

    def test_daemon_route_refuses_local_execution(self):
        from unittest.mock import patch
        with patch.object(proof.sys, 'platform', 'darwin'), patch.object(proof, 'run') as run:
            with self.assertRaisesRegex(RuntimeError, 'disposable Linux Actions'):
                proof.route_disposable_daemon(Path('/unused'))
            run.assert_not_called()

    def test_daemon_route_preserves_and_restores_original_fields(self):
        from unittest.mock import patch
        from types import SimpleNamespace
        import tempfile
        original = '{"log-driver":"json-file", "registry-mirrors":["https://original"]}'
        def response(args, **kwargs):
            return SimpleNamespace(returncode=0, stdout=original if 'cat' in args else '')
        with tempfile.TemporaryDirectory() as temp, patch.object(proof.sys, 'platform', 'linux'), patch.dict(proof.os.environ, {'GITHUB_ACTIONS':'true'}), patch.object(proof, 'run', side_effect=response):
            out = Path(temp)
            proof.route_disposable_daemon(out)
            self.assertEqual(proof.json.loads((out / 'daemon-cache.json').read_text())['log-driver'], 'json-file')
            proof.restore_disposable_daemon(out)
            self.assertEqual((out / 'daemon-restore.json').read_text(), original)

    def test_retains_raw_peak_including_documented_transient_excess(self):
        for peak in (proof.LIMIT - 4096, proof.LIMIT, proof.LIMIT + 4096):
            with self.subTest(peak=peak):
                receipt = proof.verified_build_resources(self.output(peak))
                self.assertEqual(receipt['engine_build_memory_peak'], peak)
                self.assertEqual(receipt['engine_build_memory_peak_over_limit_bytes'],
                                 max(0, peak - proof.LIMIT))
                self.assertEqual(receipt['engine_build_resource_boundary'],
                                 self.boundary.split('=', 1)[1])

    def test_refuses_changed_memory_limit_even_with_a_small_peak(self):
        for limit in ('max', proof.LIMIT + 4096, proof.LIMIT - 4096, 'unreadable'):
            with self.subTest(limit=limit), self.assertRaisesRegex(RuntimeError, 'exact enforced cgroup limits'):
                proof.verified_build_resources(self.output(1024, self.boundary.replace(
                    f'memory:{proof.LIMIT}', f'memory:{limit}')))

    def test_refuses_swap_or_cpu_drift(self):
        for before, after in [('swap:0', 'swap:4096'), ('swap:0', 'swap:max'),
                              ('cpu:100000 100000', 'cpu:max 100000'),
                              ('cpu:100000 100000', 'cpu:200000 100000')]:
            with self.subTest(after=after), self.assertRaisesRegex(RuntimeError, 'exact enforced cgroup limits'):
                proof.verified_build_resources(self.output(proof.LIMIT, self.boundary.replace(before, after)))

    def test_requires_boundary_from_original_build_output(self):
        for boundary in ('', self.boundary + '\n' + self.boundary,
                         'ENGINE_BUILD_RESOURCE_BOUNDARY=unreadable'):
            with self.subTest(boundary=boundary), self.assertRaisesRegex(RuntimeError, 'exact enforced cgroup limits'):
                proof.verified_build_resources(self.output(proof.LIMIT, boundary))

    def test_refuses_missing_duplicate_or_unreadable_peak(self):
        for peak in ('', '-1', '0', 'NaN', f'{proof.LIMIT + 4096}.0',
                     f'{proof.LIMIT}\nENGINE_BUILD_MEMORY_PEAK_BYTES={proof.LIMIT}'):
            with self.subTest(peak=peak), self.assertRaisesRegex(RuntimeError, 'memory peak'):
                proof.verified_build_resources(self.output(peak))
        with self.assertRaisesRegex(RuntimeError, 'memory peak'):
            proof.verified_build_resources(self.boundary + '\n')


if __name__ == '__main__':
    unittest.main()
