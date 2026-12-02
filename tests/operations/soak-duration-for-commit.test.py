#!/usr/bin/env python3
"""Unit tests for scripts/release/soak-duration-for-commit.py."""
from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "release" / "soak-duration-for-commit.py"


def load_module():
    spec = importlib.util.spec_from_file_location("soak_duration_for_commit", SCRIPT)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Could not load {SCRIPT}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def clean_git_env() -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env["GIT_AUTHOR_NAME"] = "Test"
    env["GIT_AUTHOR_EMAIL"] = "test@example.com"
    env["GIT_COMMITTER_NAME"] = "Test"
    env["GIT_COMMITTER_EMAIL"] = "test@example.com"
    return env


def git_run(repo: Path, *args: str) -> str:
    return subprocess.check_output(
        ["git", "-C", str(repo), *args],
        text=True,
        env=clean_git_env(),
    ).strip()


def commit_files(repo: Path, files: dict[str, str], msg: str) -> str:
    for rel, content in files.items():
        p = repo / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf-8")
    git_run(repo, "add", "-A")
    git_run(repo, "commit", "-q", "-m", msg)
    return git_run(repo, "rev-parse", "HEAD")


class SoakDurationForCommitTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.repo = Path(self._tmp.name) / "repo"
        self.repo.mkdir()
        git_run(self.repo, "init", "-q", "-b", "main")
        self.base_sha = commit_files(
            self.repo,
            {
                "server/src/index.ts": "export const v = 1;\n",
                "server/Dockerfile": "FROM node:22-slim\n",
                "server/package.json": '{"name":"srv"}\n',
                "server/package-lock.json": "{}\n",
                "docs/README.md": "hello\n",
            },
            "base commit",
        )

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_control_only_zero_server_runtime_diff_returns_300(self) -> None:
        mod = load_module()
        head_sha = commit_files(
            self.repo,
            {
                ".github/workflows/backup-engine.yml": "name: backup\n",
                "scripts/release/helper.py": "print('hi')\n",
                "docs/ENGINE-RELEASE-RUNBOOK.md": "updated\n",
                "tests/dr-posture.test.ts": "// test\n",
                "server/standby/standby-engine.sh": "#!/usr/bin/env bash\n",
                "server/scripts/horse-sim.ts": "// research\n",
            },
            "control/docs/tests only",
        )
        res = mod.compute_soak_duration(self.repo, self.base_sha, head_sha)
        self.assertEqual(res["seconds"], 300)
        self.assertEqual(res["reason"], "zero_server_runtime_diff")
        self.assertEqual(res["runtime_files"], [])
        self.assertEqual(res["total_changed_files"], 6)

    def test_identical_base_and_head_returns_300(self) -> None:
        mod = load_module()
        res = mod.compute_soak_duration(self.repo, self.base_sha, self.base_sha)
        self.assertEqual(res["seconds"], 300)
        self.assertEqual(res["reason"], "zero_server_runtime_diff")

    def test_every_runtime_build_and_migration_path_forces_900(self) -> None:
        mod = load_module()
        runtime_paths = [
            "server/src/engine/table.ts",
            "server/native/public_hist215_wtl.cc",
            "server/Dockerfile",
            "server/.dockerignore",
            "server/package.json",
            "server/package-lock.json",
            "server/tsconfig.json",
            "server/tsconfig.emit.json",
            "server/scripts/native/legacy-census.cc",
            "server/scripts/build-public-hist215-native.mjs",
            "server/scripts/legacy-engine-checkpoint.mjs",
            "server/release-evidence/phase14.json",
            "supabase/migrations/20261201000000_test.sql",
        ]
        for rel in runtime_paths:
            with self.subTest(path=rel):
                git_run(self.repo, "checkout", "-q", "-B", "test-branch", self.base_sha)
                head_sha = commit_files(self.repo, {rel: f"// changed {rel}\n"}, f"change {rel}")
                res = mod.compute_soak_duration(self.repo, self.base_sha, head_sha)
                self.assertEqual(res["seconds"], 900, f"{rel} must force 900s soak")
                self.assertEqual(res["reason"], "server_runtime_changed")
                self.assertIn(rel, res["runtime_files"])

    def test_rename_out_of_server_src_still_forces_900(self) -> None:
        mod = load_module()
        git_run(self.repo, "checkout", "-q", "-B", "rename-branch", self.base_sha)
        git_run(self.repo, "mv", "server/src/index.ts", "docs/moved-index.ts")
        git_run(self.repo, "commit", "-q", "-m", "move runtime file out")
        head_sha = git_run(self.repo, "rev-parse", "HEAD")

        res = mod.compute_soak_duration(self.repo, self.base_sha, head_sha)
        self.assertEqual(res["seconds"], 900)
        self.assertEqual(res["reason"], "server_runtime_changed")
        self.assertIn("server/src/index.ts", res["runtime_files"])

    def test_fail_closed_on_invalid_sha_missing_commit_non_ancestor_and_bad_repo(self) -> None:
        mod = load_module()
        # Invalid SHA
        r1 = mod.compute_soak_duration(self.repo, "not-a-sha", self.base_sha)
        self.assertEqual(r1["seconds"], 900)
        self.assertTrue(r1["reason"].startswith("fail_closed_"))

        # Missing commit
        r2 = mod.compute_soak_duration(self.repo, self.base_sha, "f" * 40)
        self.assertEqual(r2["seconds"], 900)
        self.assertTrue(r2["reason"].startswith("fail_closed_"))

        # Non-ancestor (base ahead of head)
        child_sha = commit_files(self.repo, {"docs/a.md": "a\n"}, "child")
        r3 = mod.compute_soak_duration(self.repo, child_sha, self.base_sha)
        self.assertEqual(r3["seconds"], 900)
        self.assertEqual(r3["reason"], "fail_closed_not_ancestor")

        # Non-git directory
        non_git = Path(self._tmp.name) / "not-a-repo"
        non_git.mkdir()
        r4 = mod.compute_soak_duration(non_git, self.base_sha, child_sha)
        self.assertEqual(r4["seconds"], 900)
        self.assertTrue(r4["reason"].startswith("fail_closed_"))

    def test_cli_formats_seconds_json_env_and_fail_closed_exit_zero(self) -> None:
        head_sha = commit_files(self.repo, {"docs/notes.md": "hi\n"}, "docs only")

        # Default format is bare seconds (300)
        p_default = subprocess.run(
            [
                sys.executable,
                "-B",
                str(SCRIPT),
                "--repo",
                str(self.repo),
                "--base",
                self.base_sha,
                "--head",
                head_sha,
            ],
            capture_output=True,
            text=True,
            env=clean_git_env(),
            timeout=15,
        )
        self.assertEqual(p_default.returncode, 0, p_default.stderr)
        self.assertEqual(p_default.stdout.strip(), "300")

        # JSON format
        p_json = subprocess.run(
            [
                sys.executable,
                "-B",
                str(SCRIPT),
                "--repo",
                str(self.repo),
                "--base",
                self.base_sha,
                "--head",
                head_sha,
                "--format",
                "json",
            ],
            capture_output=True,
            text=True,
            env=clean_git_env(),
            timeout=15,
        )
        self.assertEqual(p_json.returncode, 0, p_json.stderr)
        parsed = json.loads(p_json.stdout)
        self.assertEqual(parsed["seconds"], 300)
        self.assertEqual(parsed["reason"], "zero_server_runtime_diff")

        # Env format
        p_env = subprocess.run(
            [
                sys.executable,
                "-B",
                str(SCRIPT),
                "--repo",
                str(self.repo),
                "--base",
                self.base_sha,
                "--head",
                head_sha,
                "--format",
                "env",
            ],
            capture_output=True,
            text=True,
            env=clean_git_env(),
            timeout=15,
        )
        self.assertEqual(p_env.returncode, 0, p_env.stderr)
        env_map = dict(line.split("=", 1) for line in p_env.stdout.strip().splitlines())
        self.assertEqual(env_map["soak_seconds"], "300")
        self.assertEqual(env_map["reason"], "zero_server_runtime_diff")

        # Fail-closed invalid SHA still exits 0 with 900
        p_bad = subprocess.run(
            [
                sys.executable,
                "-B",
                str(SCRIPT),
                "--repo",
                str(self.repo),
                "--base",
                "invalid",
                "--head",
                head_sha,
            ],
            capture_output=True,
            text=True,
            env=clean_git_env(),
            timeout=15,
        )
        self.assertEqual(p_bad.returncode, 0, p_bad.stderr)
        self.assertEqual(p_bad.stdout.strip(), "900")

    def test_is_runtime_path_strips_only_leading_dot_slash_segments(self) -> None:
        mod = load_module()
        self.assertTrue(mod.is_runtime_build_or_migration_path("./server/src/index.ts"))
        self.assertTrue(mod.is_runtime_build_or_migration_path("././server/Dockerfile"))
        # Leading dotfiles must NEVER lose their dot (lstrip("./") bug turned "./.server/src/x" into "server/src/x").
        self.assertFalse(mod.is_runtime_build_or_migration_path("./.server/src/index.ts"))
        self.assertFalse(mod.is_runtime_build_or_migration_path("./..server/Dockerfile"))
        self.assertFalse(mod.is_runtime_build_or_migration_path("./.github/workflows/backup-engine.yml"))


if __name__ == "__main__":
    unittest.main()
