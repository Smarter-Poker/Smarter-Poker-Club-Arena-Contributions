#!/usr/bin/env python3
"""Unit tests for scripts/release/backup-dedupe-check.py."""
from __future__ import annotations

import importlib.util
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "release" / "backup-dedupe-check.py"
REPO = "Smarter-Software-PIQ/Smarter-Poker-Club-Arena"
SHA = "623026269f62" + ("a" * 28)
OTHER_SHA = "1" * 40


def load_module():
    spec = importlib.util.spec_from_file_location("backup_dedupe_check", SCRIPT)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Could not load {SCRIPT}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def make_run(
    *,
    rid: int,
    sha: str = SHA,
    event: str = "push",
    status: str = "in_progress",
    branch: str = "main",
    repo: str = REPO,
    path: str = ".github/workflows/backup-engine.yml",
) -> dict:
    return {
        "id": rid,
        "head_sha": sha,
        "head_branch": branch,
        "event": event,
        "status": status,
        "path": path,
        "repository": {"full_name": repo},
    }


class BackupDedupeCheckTests(unittest.TestCase):
    def test_after_cycle_dedupes_when_active_push_in_progress_for_same_sha(self) -> None:
        mod = load_module()

        def fake_api(path: str):
            if "actions/workflows/backup-engine.yml/runs" in path:
                return {
                    "workflow_runs": [
                        make_run(rid=46656130638, event="workflow_dispatch", status="in_progress"),
                        make_run(rid=46653656071, event="push", status="in_progress", sha=SHA),
                    ]
                }
            if path == f"repos/{REPO}/actions/runs/46653656071/jobs?per_page=100":
                return {
                    "jobs": [
                        {"name": "plan", "status": "completed", "conclusion": "success"},
                        {"name": "certify", "status": "in_progress", "conclusion": None},
                    ]
                }
            raise AssertionError(f"Unexpected API path: {path}")

        res = mod.check_backup_dedupe(
            repo=REPO,
            sha=SHA,
            event="workflow_dispatch",
            after_cycle="2026-12-01T13:00:00Z",
            current_run_id=46656130638,
            api_call=fake_api,
        )
        self.assertTrue(res["duplicate"])
        self.assertEqual(res["active_run_id"], 46653656071)
        self.assertEqual(res["reason"], "active_push_in_progress")

    def test_plan_only_push_does_not_dedupe_while_refresh_and_certify_do(self) -> None:
        mod = load_module()

        # 1) Push run still in plan stage -> MUST NOT dedupe (fail open to duplicate=False)
        def plan_only_api(path: str):
            if "actions/workflows/backup-engine.yml/runs" in path:
                return {"workflow_runs": [make_run(rid=46750000001, event="push", status="in_progress", sha=SHA)]}
            if path == f"repos/{REPO}/actions/runs/46750000001/jobs?per_page=100":
                return {"jobs": [{"name": "plan", "status": "in_progress", "conclusion": None}]}
            raise AssertionError(f"Unexpected API path: {path}")

        res_plan = mod.check_backup_dedupe(
            repo=REPO,
            sha=SHA,
            event="workflow_dispatch",
            after_cycle="2026-12-01T13:00:00Z",
            current_run_id=46750000009,
            api_call=plan_only_api,
        )
        self.assertFalse(res_plan["duplicate"])
        self.assertIsNone(res_plan["active_run_id"])
        self.assertEqual(res_plan["reason"], "push_not_in_refresh_or_certify")

        # 2) Push run actively in refresh (past turn step) or certify -> duplicate=True
        for active_job in ("refresh", "certify"):
            with self.subTest(active_job=active_job):
                def active_api(path: str, job_name=active_job):
                    if "actions/workflows/backup-engine.yml/runs" in path:
                        return {"workflow_runs": [make_run(rid=46750000002, event="push", status="in_progress", sha=SHA)]}
                    if path == f"repos/{REPO}/actions/runs/46750000002/jobs?per_page=100":
                        active_job_payload: dict = {"name": job_name, "status": "in_progress", "conclusion": None}
                        if job_name == "refresh":
                            active_job_payload["steps"] = [
                                {"name": "Set up job", "status": "completed", "conclusion": "success"},
                                {"name": "Acquire exclusive Backup host turn", "status": "completed", "conclusion": "success"},
                                {"name": "Ship to the standby host and restore", "status": "in_progress", "conclusion": None},
                            ]
                        return {
                            "jobs": [
                                {"name": "plan", "status": "completed", "conclusion": "success"},
                                active_job_payload,
                            ]
                        }
                    raise AssertionError(f"Unexpected API path: {path}")

                res_active = mod.check_backup_dedupe(
                    repo=REPO,
                    sha=SHA,
                    event="workflow_dispatch",
                    after_cycle="2026-12-01T13:00:00Z",
                    current_run_id=46750000009,
                    api_call=active_api,
                )
                self.assertTrue(res_active["duplicate"])
                self.assertEqual(res_active["active_run_id"], 46750000002)
                self.assertEqual(res_active["reason"], "active_push_in_progress")

        # 2b) Push run in refresh that has NOT passed the turn / lease-wait step MUST NOT dedupe
        for label, steps in (
            (
                "waiting_in_turn_step",
                [
                    {"name": "Set up job", "status": "completed", "conclusion": "success"},
                    {"name": "Acquire exclusive Backup host turn", "status": "in_progress", "conclusion": None},
                ],
            ),
            (
                "before_turn_step",
                [
                    {"name": "Set up job", "status": "completed", "conclusion": "success"},
                    {"name": "Checkout", "status": "in_progress", "conclusion": None},
                ],
            ),
            (
                "turn_step_skipped",
                [
                    {"name": "Acquire exclusive Backup host turn", "status": "completed", "conclusion": "skipped"},
                ],
            ),
            ("missing_steps", None),
        ):
            with self.subTest(refresh_state=label):
                def waiting_turn_api(path: str, job_steps=steps):
                    if "actions/workflows/backup-engine.yml/runs" in path:
                        return {"workflow_runs": [make_run(rid=46750000022, event="push", status="in_progress", sha=SHA)]}
                    if path == f"repos/{REPO}/actions/runs/46750000022/jobs?per_page=100":
                        job_obj: dict = {"name": "refresh", "status": "in_progress", "conclusion": None}
                        if job_steps is not None:
                            job_obj["steps"] = job_steps
                        return {
                            "jobs": [
                                {"name": "plan", "status": "completed", "conclusion": "success"},
                                job_obj,
                            ]
                        }
                    raise AssertionError(f"Unexpected API path: {path}")

                res_wait = mod.check_backup_dedupe(
                    repo=REPO,
                    sha=SHA,
                    event="workflow_dispatch",
                    after_cycle="2026-12-01T13:00:00Z",
                    current_run_id=46750000009,
                    api_call=waiting_turn_api,
                )
                self.assertFalse(res_wait["duplicate"])
                self.assertIsNone(res_wait["active_run_id"])
                self.assertNotEqual(res_wait["reason"], "active_push_in_progress")

        # 3) Jobs endpoint unreadable -> fail open to duplicate=False
        def unreadable_jobs_api(path: str):
            if "actions/workflows/backup-engine.yml/runs" in path:
                return {"workflow_runs": [make_run(rid=46750000003, event="push", status="in_progress", sha=SHA)]}
            raise RuntimeError("HTTP 502 Bad Gateway on jobs")

        res_unreadable = mod.check_backup_dedupe(
            repo=REPO,
            sha=SHA,
            event="workflow_dispatch",
            after_cycle="2026-12-01T13:00:00Z",
            current_run_id=46750000009,
            api_call=unreadable_jobs_api,
        )
        self.assertFalse(res_unreadable["duplicate"])
        self.assertIsNone(res_unreadable["active_run_id"])
        self.assertEqual(res_unreadable["reason"], "jobs_unavailable")

        # 4) Newer push run is only in plan while older push run is actively in certify -> dedupes to the active certify run
        def mixed_runs_api(path: str):
            if "actions/workflows/backup-engine.yml/runs" in path:
                return {
                    "workflow_runs": [
                        make_run(rid=46750000010, event="push", status="in_progress", sha=SHA),
                        make_run(rid=46750000005, event="push", status="in_progress", sha=SHA),
                    ]
                }
            if path == f"repos/{REPO}/actions/runs/46750000010/jobs?per_page=100":
                return {"jobs": [{"name": "plan", "status": "in_progress"}]}
            if path == f"repos/{REPO}/actions/runs/46750000005/jobs?per_page=100":
                return {"jobs": [{"name": "certify", "status": "in_progress"}]}
            raise AssertionError(f"Unexpected API path: {path}")

        res_mixed = mod.check_backup_dedupe(
            repo=REPO,
            sha=SHA,
            event="workflow_dispatch",
            after_cycle="2026-12-01T13:00:00Z",
            current_run_id=46750000099,
            api_call=mixed_runs_api,
        )
        self.assertTrue(res_mixed["duplicate"])
        self.assertEqual(res_mixed["active_run_id"], 46750000005)

    def test_never_dedupes_manual_workflow_dispatch_without_after_cycle(self) -> None:
        mod = load_module()

        def must_not_call(path: str):
            raise AssertionError(f"API must not be called for manual dispatch: {path}")

        res = mod.check_backup_dedupe(
            repo=REPO,
            sha=SHA,
            event="workflow_dispatch",
            after_cycle="",
            current_run_id=46656130638,
            api_call=must_not_call,
        )
        self.assertFalse(res["duplicate"])
        self.assertIsNone(res["active_run_id"])
        self.assertEqual(res["reason"], "manual_dispatch_without_after_cycle")

    def test_never_dedupes_push_or_schedule_or_repository_dispatch(self) -> None:
        mod = load_module()

        def must_not_call(path: str):
            raise AssertionError(f"API must not be called for non-workflow_dispatch: {path}")

        for ev in ("push", "schedule", "repository_dispatch"):
            with self.subTest(event=ev):
                res = mod.check_backup_dedupe(
                    repo=REPO,
                    sha=SHA,
                    event=ev,
                    after_cycle="2026-12-01T13:00:00Z",
                    current_run_id=46653656071,
                    api_call=must_not_call,
                )
                self.assertFalse(res["duplicate"])
                self.assertIsNone(res["active_run_id"])

    def test_never_dedupes_freeze_baseline(self) -> None:
        mod = load_module()

        def must_not_call(path: str):
            raise AssertionError(f"API must not be called for freeze_baseline: {path}")

        res = mod.check_backup_dedupe(
            repo=REPO,
            sha=SHA,
            event="workflow_dispatch",
            after_cycle="2026-12-01T13:00:00Z",
            current_run_id=46656130638,
            freeze_baseline="1",
            api_call=must_not_call,
        )
        self.assertFalse(res["duplicate"])
        self.assertIsNone(res["active_run_id"])
        self.assertEqual(res["reason"], "freeze_baseline_protected")

    def test_ignores_queued_push_different_sha_other_branch_and_self_run(self) -> None:
        mod = load_module()

        def fake_api(path: str):
            return {
                "workflow_runs": [
                    make_run(rid=1001, event="push", status="queued", sha=SHA),
                    make_run(rid=1002, event="push", status="in_progress", sha=OTHER_SHA),
                    make_run(rid=1003, event="push", status="in_progress", sha=SHA, branch="other"),
                    make_run(rid=46656130638, event="push", status="in_progress", sha=SHA),
                    make_run(rid=1004, event="workflow_dispatch", status="in_progress", sha=SHA),
                ]
            }

        res = mod.check_backup_dedupe(
            repo=REPO,
            sha=SHA,
            event="workflow_dispatch",
            after_cycle="2026-12-01T13:00:00Z",
            current_run_id=46656130638,
            api_call=fake_api,
        )
        self.assertFalse(res["duplicate"])
        self.assertIsNone(res["active_run_id"])
        self.assertEqual(res["reason"], "no_active_push_for_sha")

    def test_api_error_fails_open(self) -> None:
        mod = load_module()

        def failing_api(path: str):
            raise RuntimeError("HTTP 502 Bad Gateway")

        res = mod.check_backup_dedupe(
            repo=REPO,
            sha=SHA,
            event="workflow_dispatch",
            after_cycle="2026-12-01T13:00:00Z",
            current_run_id=46656130638,
            api_call=failing_api,
        )
        self.assertFalse(res["duplicate"])
        self.assertIsNone(res["active_run_id"])
        self.assertEqual(res["reason"], "api_unavailable")

    def test_cli_env_and_json_formats_with_5xx_retry_and_fail_open(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            bin_dir = Path(tmp) / "bin"
            bin_dir.mkdir()
            cfile = Path(tmp) / "count"
            cfile.write_text("0", encoding="utf-8")

            runs_file = Path(tmp) / "runs.json"
            runs_file.write_text(
                json.dumps(
                    {"workflow_runs": [make_run(rid=46653656071, event="push", status="in_progress", sha=SHA)]}
                ),
                encoding="utf-8",
            )
            jobs_file = Path(tmp) / "jobs.json"
            jobs_file.write_text(
                json.dumps(
                    {
                        "jobs": [
                            {"name": "plan", "status": "completed", "conclusion": "success"},
                            {
                                "name": "refresh",
                                "status": "in_progress",
                                "conclusion": None,
                                "steps": [
                                    {
                                        "name": "Acquire exclusive Backup host turn",
                                        "status": "completed",
                                        "conclusion": "success",
                                    },
                                    {
                                        "name": "Ship to the standby host and restore",
                                        "status": "in_progress",
                                        "conclusion": None,
                                    },
                                ],
                            },
                        ]
                    }
                ),
                encoding="utf-8",
            )
            gh_stub = bin_dir / "gh"
            gh_stub.write_text(
                f"""#!/bin/sh
set -eu
n=$(cat "{cfile}")
n=$((n + 1))
printf '%s' "$n" > "{cfile}"
if [ "$n" -eq 1 ]; then
  echo "HTTP 503 Service Unavailable" >&2
  exit 1
fi
case "$2" in
  */jobs*) cat "{jobs_file}" ;;
  *) cat "{runs_file}" ;;
esac
""",
                encoding="utf-8",
            )
            gh_stub.chmod(gh_stub.stat().st_mode | stat.S_IEXEC)

            env = dict(os.environ)
            env["PATH"] = f"{bin_dir}:{env.get('PATH', '')}"
            env["BACKUP_DEDUPE_RETRY_SECONDS"] = "0,0"

            p_env = subprocess.run(
                [
                    sys.executable,
                    "-B",
                    str(SCRIPT),
                    "--repo",
                    REPO,
                    "--sha",
                    SHA,
                    "--event",
                    "workflow_dispatch",
                    "--after-cycle",
                    "2026-12-01T13:00:00Z",
                    "--current-run-id",
                    "46656130638",
                    "--format",
                    "env",
                ],
                capture_output=True,
                text=True,
                env=env,
                timeout=45,
            )
            self.assertEqual(p_env.returncode, 0, p_env.stderr)
            lines = dict(line.split("=", 1) for line in p_env.stdout.strip().splitlines())
            self.assertEqual(lines["duplicate"], "true")
            self.assertEqual(lines["active_run_id"], "46653656071")

            p_json = subprocess.run(
                [
                    sys.executable,
                    "-B",
                    str(SCRIPT),
                    "--repo",
                    REPO,
                    "--sha",
                    SHA,
                    "--event",
                    "workflow_dispatch",
                    "--after-cycle",
                    "2026-12-01T13:00:00Z",
                    "--current-run-id",
                    "46656130638",
                    "--format",
                    "json",
                ],
                capture_output=True,
                text=True,
                env=env,
                timeout=45,
            )
            self.assertEqual(p_json.returncode, 0, p_json.stderr)
            parsed = json.loads(p_json.stdout)
            self.assertTrue(parsed["duplicate"])
            self.assertEqual(parsed["active_run_id"], 46653656071)

            # Persistent failure -> fail-open duplicate=false, exit 0
            gh_stub.write_text("#!/bin/sh\necho 'HTTP 500 Internal Server Error' >&2\nexit 1\n", encoding="utf-8")
            p_fail = subprocess.run(
                [
                    sys.executable,
                    "-B",
                    str(SCRIPT),
                    "--repo",
                    REPO,
                    "--sha",
                    SHA,
                    "--event",
                    "workflow_dispatch",
                    "--after-cycle",
                    "2026-12-01T13:00:00Z",
                    "--current-run-id",
                    "46656130638",
                    "--format",
                    "env",
                ],
                capture_output=True,
                text=True,
                env=env,
                timeout=45,
            )
            self.assertEqual(p_fail.returncode, 0, p_fail.stderr)
            fail_lines = dict(line.split("=", 1) for line in p_fail.stdout.strip().splitlines())
            self.assertEqual(fail_lines["duplicate"], "false")
            self.assertEqual(fail_lines["active_run_id"], "")


if __name__ == "__main__":
    unittest.main()
