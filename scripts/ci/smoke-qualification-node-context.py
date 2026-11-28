#!/usr/bin/env python3
"""Pre-merge smoke verifier for Backup Qualification.node Docker build context.

Reconstructs the exact `Qualification.node` + `Qualification.node.dockerignore`
build context produced by `server/standby/qualify-tournament-freeze-fixes.py`,
builds the image with BuildKit, and runs an offline (`--network=none`) container
verification proving:
  1. `server/Dockerfile` pins an immutable `node:22...@sha256:...` base image.
  2. `Qualification.node.dockerignore` excludes `/scripts`, `/supabase`, `/tests`,
     `/src`, `/docs`, and `/.github` while retaining `/server` and all inputs.
  3. The compiled native kernel (`native/build/public_hist215_wtl.node`) and
     every focused Vitest file listed in `qualify-tournament-freeze-fixes.py`
     exist inside `/source/server` with zero missing imports.
  4. The focused Vitest suites execute cleanly offline (`--network=none`) inside
     the built `Qualification.node` container.

No live engine, Backup host, or production credential is touched.
"""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

ARCHIVE_ROOTS = (
    'server',
    'src',
    'scripts',
    'supabase',
    'tests',
    'docs',
    '.github',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
)

EXPECTED_NODE_EXCLUDED_DIRS = (
    '/source/scripts',
    '/source/supabase',
    '/source/tests',
    '/source/src',
    '/source/docs',
    '/source/.github',
)


def load_qualification_module(repo_root: Path):
    qual_path = repo_root / 'server' / 'standby' / 'qualify-tournament-freeze-fixes.py'
    spec = importlib.util.spec_from_file_location('qualification_smoke_target', qual_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f'unable to load {qual_path}')
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod, qual_path.read_text(encoding='utf-8')


def collect_qualification_vitest_paths(mod, qual_src: str) -> list[str]:
    tests = list(mod.TESTS)
    ext_match = re.search(r'tests\.extend\(\[(.*?)\]\)', qual_src, re.S)
    if not ext_match:
        raise RuntimeError('expected tests.extend([...]) block in qualify-tournament-freeze-fixes.py')
    tests.extend(re.findall(r"""['"](src/[^'"]+\.test\.ts)['"]""", ext_match.group(1)))
    if len(tests) < len(mod.TESTS) + 10:
        raise RuntimeError(f'unexpectedly small qualification test list: {len(tests)}')
    return tests


def build_qualification_node_dockerfile(base_image: str) -> str:
    return (
        f'FROM {base_image}\n'
        'RUN apt-get update && apt-get install -y --no-install-recommends g++'
        ' && rm -rf /var/lib/apt/lists/*\n'
        'WORKDIR /source/server\n'
        'COPY server/package.json server/package-lock.json ./\n'
        'RUN npm ci --include=dev --no-audit --no-fund\n'
        'COPY server/native/public_hist215_wtl.cc ./native/public_hist215_wtl.cc\n'
        'COPY server/scripts/build-public-hist215-native.mjs ./scripts/build-public-hist215-native.mjs\n'
        'RUN node scripts/build-public-hist215-native.mjs\n'
        'COPY . /source\n'
    )


def run_checked(argv: list[str], *, cwd: Path | None = None, env: dict[str, str] | None = None) -> None:
    print(f'+ {" ".join(argv)}', flush=True)
    subprocess.run(argv, cwd=cwd, env=env, check=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        '--repo',
        default=str(Path(__file__).resolve().parents[2]),
        help='Repository root path (defaults to repo containing this script).',
    )
    parser.add_argument(
        '--ref',
        default='HEAD',
        help='Git ref to archive for build context (defaults to HEAD).',
    )
    parser.add_argument(
        '--dry-run-context',
        action='store_true',
        help='Stage archive, .dockerignore, and Qualification.node without running Docker.',
    )
    args = parser.parse_args()

    repo_root = Path(args.repo).resolve()
    mod, qual_src = load_qualification_module(repo_root)
    vitest_paths = collect_qualification_vitest_paths(mod, qual_src)

    tag = f'standby-qualification-node-smoke:{os.getpid()}'
    staging = Path(tempfile.mkdtemp(prefix='standby-qual-node-smoke-'))
    source = staging / 'source'
    evidence = staging / 'evidence'
    source.mkdir()
    evidence.mkdir()
    image_built = False

    try:
        archive = staging / 'source.tar'
        run_checked(
            ['git', '-C', str(repo_root), 'archive', '--format=tar', '-o', str(archive), args.ref, *ARCHIVE_ROOTS]
        )
        run_checked(['tar', '-xf', str(archive), '-C', str(source)])

        # Verify archived PG qualification roots exist before writing dockerignore.
        for required_pg_path in (
            mod.MIGRATION,
            'scripts/ci/test-satellite-qualifiers.py',
            'scripts/ci/fixtures',
            'server/Dockerfile',
        ):
            if not (source / required_pg_path).exists():
                raise RuntimeError(f'archived qualification path missing: {required_pg_path}')

        (source / '.dockerignore').write_text('\n'.join(mod.DOCKERIGNORE_EXCLUDES) + '\n', encoding='utf-8')
        node_excludes = tuple(mod.DOCKERIGNORE_EXCLUDES) + tuple(mod.NODE_DOCKERIGNORE_EXTRA_EXCLUDES)
        (source / 'Qualification.node.dockerignore').write_text(
            '\n'.join(node_excludes) + '\n', encoding='utf-8'
        )

        dockerfile_text = (source / 'server' / 'Dockerfile').read_text(encoding='utf-8')
        base_match = re.search(r'^FROM (node:22[^\s]+@sha256:[0-9a-f]{64})', dockerfile_text, re.M)
        if not base_match:
            raise RuntimeError('server/Dockerfile has no pinned immutable node:22...@sha256:... base image')

        (source / 'Qualification.node').write_text(
            build_qualification_node_dockerfile(base_match.group(1)),
            encoding='utf-8',
        )

        if args.dry_run_context:
            print(
                json.dumps(
                    {
                        'ok': True,
                        'mode': 'dry-run-context',
                        'baseImage': base_match.group(1),
                        'vitestFiles': len(vitest_paths),
                        'nodeIgnoreEntries': len(node_excludes),
                    }
                )
            )
            return 0

        build_env = {**os.environ, 'DOCKER_BUILDKIT': '1'}
        run_checked(
            ['docker', 'build', '--progress=plain', '-f', 'Qualification.node', '-t', tag, '.'],
            cwd=source,
            env=build_env,
        )
        image_built = True

        # 1) Offline context verification: every required file present, excluded trees absent.
        context_probe = (
            'import fs from "node:fs"; '
            'const required = JSON.parse(process.env.REQUIRED_PATHS); '
            'const excluded = JSON.parse(process.env.EXCLUDED_PATHS); '
            'for (const p of required) { '
            '  if (!fs.existsSync(p)) throw new Error("missing required file in Qualification.node image: " + p); '
            '} '
            'for (const p of excluded) { '
            '  if (fs.existsSync(p)) throw new Error("excluded path leaked into Qualification.node image: " + p); '
            '} '
            'console.log(JSON.stringify({ contextOk: true, verifiedRequired: required.length, verifiedExcluded: excluded.length }));'
        )
        required_in_image = [
            '/source/server/package.json',
            '/source/server/native/build/public_hist215_wtl.node',
            *[f'/source/server/{rel}' for rel in vitest_paths],
        ]
        run_checked(
            [
                'docker', 'run', '--rm', '--network', 'none',
                '-e', f'REQUIRED_PATHS={json.dumps(required_in_image)}',
                '-e', f'EXCLUDED_PATHS={json.dumps(list(EXPECTED_NODE_EXCLUDED_DIRS))}',
                tag, 'node', '--input-type=module', '-e', context_probe,
            ]
        )

        # 2) Offline Vitest run over every focused qualification suite.
        run_checked(
            [
                'docker', 'run', '--rm', '--network', 'none', '--cpus', '2', '--memory', '4g',
                '--mount', f'type=bind,source={evidence},target=/evidence',
                '-e', 'VITEST_MAX_THREADS=2',
                tag, 'node', 'node_modules/vitest/vitest.mjs',
                'run', *vitest_paths, '--reporter=json', '--outputFile=/evidence/runtime-tests.json',
            ]
        )
        result = json.loads((evidence / 'runtime-tests.json').read_text(encoding='utf-8'))
        executed = {r['name'].removeprefix('/source/server/') for r in result.get('testResults', [])}
        if (
            not result.get('success')
            or result.get('numFailedTests')
            or result.get('numPendingTests')
            or not result.get('numPassedTests')
            or executed != set(vitest_paths)
        ):
            raise RuntimeError(
                f'Qualification.node offline Vitest verdict failed: '
                f'passed={result.get("numPassedTests")} failed={result.get("numFailedTests")} '
                f'executed={len(executed)} expected={len(vitest_paths)}'
            )
        print(
            json.dumps(
                {
                    'ok': True,
                    'mode': 'docker-smoke',
                    'baseImage': base_match.group(1),
                    'vitestFiles': len(vitest_paths),
                    'passedTests': result['numPassedTests'],
                }
            )
        )
        return 0
    finally:
        if image_built:
            subprocess.run(['docker', 'image', 'rm', '-f', tag], capture_output=True)
        shutil.rmtree(staging, ignore_errors=True)


if __name__ == '__main__':
    sys.exit(main())
