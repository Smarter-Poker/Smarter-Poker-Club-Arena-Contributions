#!/usr/bin/env python3
"""Unit tests for scripts/release/resolve-prestaged-image.py."""
from __future__ import annotations

import hashlib
import importlib.util
import io
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "release" / "resolve-prestaged-image.py"
REPO = "Smarter-Software-PIQ/Smarter-Poker-Club-Arena"
SHA = "a" * 40
OTHER_SHA = "b" * 40
DIGEST = "sha256:" + ("c" * 64)
VALID_REF = f"ghcr.io/smarter-software-piq/club-arena-engine@{DIGEST}"


def load_module():
    spec = importlib.util.spec_from_file_location("resolve_prestaged_image", SCRIPT)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Could not load {SCRIPT}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def make_zip(entries: dict[str, bytes]) -> tuple[bytes, str]:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    raw = buf.getvalue()
    return raw, "sha256:" + hashlib.sha256(raw).hexdigest()


def sample_run(
    *,
    rid: int = 9001,
    attempt: int = 1,
    sha: str = SHA,
    status: str = "in_progress",
    conclusion: str | None = None,
    event: str = "push",
    branch: str = "main",
    repo: str = REPO,
) -> dict:
    return {
        "id": rid,
        "run_attempt": attempt,
        "head_sha": sha,
        "head_branch": branch,
        "event": event,
        "path": ".github/workflows/engine-release-prequalification.yml",
        "status": status,
        "conclusion": conclusion,
        "repository": {"full_name": repo},
        "head_repository": {"full_name": repo},
    }


def sample_jobs(
    *,
    rid: int = 9001,
    attempt: int = 1,
    sha: str = SHA,
    prestage_status: str = "completed",
    prestage_conclusion: str | None = "success",
    steps: list[dict] | None = None,
) -> dict:
    return {
        "total_count": 2,
        "jobs": [
            {
                "id": 101,
                "run_id": rid,
                "run_attempt": attempt,
                "head_sha": sha,
                "name": "Qualify exact engine (1/8)",
                "status": "in_progress",
                "conclusion": None,
                "steps": [],
            },
            {
                "id": 202,
                "run_id": rid,
                "run_attempt": attempt,
                "head_sha": sha,
                "name": "Stage immutable candidate and rollback images",
                "status": prestage_status,
                "conclusion": prestage_conclusion,
                "steps": steps or [],
            },
        ],
    }


class ResolvePrestagedImageTests(unittest.TestCase):
    def test_in_progress_prequal_with_completed_prestage_artifact_resolves_at_t2m(self) -> None:
        mod = load_module()
        zip_bytes, zip_digest = make_zip(
            {
                "prestaged-image.json": json.dumps(
                    {"sha": SHA, "prestagedImageRef": VALID_REF}
                ).encode("utf-8")
            }
        )

        def fake_api(path: str, *, binary: bool = False):
            if "actions/workflows/engine-release-prequalification.yml/runs" in path:
                return {"workflow_runs": [sample_run(status="in_progress", conclusion=None)]}
            if "actions/runs/9001/attempts/1/jobs" in path:
                return sample_jobs(prestage_status="completed", prestage_conclusion="success")
            if "actions/runs/9001/artifacts" in path:
                return {
                    "total_count": 1,
                    "artifacts": [
                        {
                            "id": 555,
                            "name": f"prestaged-image-{SHA}",
                            "expired": False,
                            "size_in_bytes": len(zip_bytes),
                            "digest": zip_digest,
                        }
                    ],
                }
            if path == f"repos/{REPO}/actions/artifacts/555/zip":
                assert binary is True
                return zip_bytes
            raise AssertionError(f"unexpected api path: {path}")

        res = mod.resolve_prestaged_image(REPO, SHA, api_call=fake_api)
        self.assertEqual(res["ref"], VALID_REF)
        self.assertEqual(res["source"], "prestage_artifact")
        self.assertEqual(res["sha"], SHA)
        self.assertEqual(res["runId"], 9001)

    def test_in_progress_prequal_resolves_via_ghcr_package_version_for_sha_tag(self) -> None:
        mod = load_module()

        def fake_api(path: str, *, binary: bool = False):
            if "actions/workflows/engine-release-prequalification.yml/runs" in path:
                return {"workflow_runs": [sample_run(status="in_progress", conclusion=None)]}
            if "actions/runs/9001/attempts/1/jobs" in path:
                return sample_jobs(prestage_status="completed", prestage_conclusion="success")
            if "actions/runs/9001/artifacts" in path:
                return {"total_count": 0, "artifacts": []}
            if "orgs/Smarter-Software-PIQ/packages/container/club-arena-engine/versions" in path:
                return [
                    {
                        "id": 1,
                        "name": "sha256:" + ("0" * 64),
                        "metadata": {"container": {"tags": [f"sha-{OTHER_SHA}"]}},
                    },
                    {
                        "id": 2,
                        "name": DIGEST,
                        "metadata": {"container": {"tags": [f"sha-{SHA}", "latest"]}},
                    },
                ]
            raise AssertionError(f"unexpected api path: {path}")

        res = mod.resolve_prestaged_image(REPO, SHA, api_call=fake_api)
        self.assertEqual(res["ref"], VALID_REF)
        self.assertEqual(res["source"], "ghcr_package_version")
        self.assertEqual(res["sha"], SHA)

    def test_in_progress_prequal_resolves_via_prestage_step_marker(self) -> None:
        mod = load_module()

        def fake_api(path: str, *, binary: bool = False):
            if "actions/workflows/engine-release-prequalification.yml/runs" in path:
                return {"workflow_runs": [sample_run(status="in_progress", conclusion=None)]}
            if "actions/runs/9001/attempts/1/jobs" in path:
                return sample_jobs(
                    prestage_status="completed",
                    prestage_conclusion="success",
                    steps=[
                        {
                            "name": f"Published GHCR image {VALID_REF}",
                            "status": "completed",
                            "conclusion": "success",
                        }
                    ],
                )
            if "actions/runs/9001/artifacts" in path:
                return {"total_count": 0, "artifacts": []}
            raise AssertionError(f"unexpected api path: {path}")

        res = mod.resolve_prestaged_image(REPO, SHA, api_call=fake_api)
        self.assertEqual(res["ref"], VALID_REF)
        self.assertEqual(res["source"], "prestage_step_marker")

    def test_in_progress_prestage_job_with_completed_ghcr_step_resolves_during_door_wait(self) -> None:
        """While prestage sleeps on the ca-engine prestage door (status=in_progress),
        a completed Published GHCR image step must unlock immediate Backup prepull."""
        mod = load_module()
        zip_bytes, zip_digest = make_zip(
            {
                "prestage.json": json.dumps(
                    {"sha": SHA, "prestagedImageRef": VALID_REF}
                ).encode("utf-8")
            }
        )

        def fake_api(path: str, *, binary: bool = False):
            if "actions/workflows/engine-release-prequalification.yml/runs" in path:
                return {"workflow_runs": [sample_run(status="in_progress", conclusion=None)]}
            if "actions/runs/9001/attempts/1/jobs" in path:
                return sample_jobs(
                    prestage_status="in_progress",
                    prestage_conclusion=None,
                    steps=[
                        {
                            "name": "Build the exact candidate on the isolated runner",
                            "status": "completed",
                            "conclusion": "success",
                        },
                        {
                            "name": "Publish immutable candidate image to GHCR",
                            "status": "completed",
                            "conclusion": "success",
                        },
                        {
                            "name": f"Published GHCR image {VALID_REF}",
                            "status": "completed",
                            "conclusion": "success",
                        },
                        {
                            "name": "Transfer immutable image and prove local rollback",
                            "status": "in_progress",
                            "conclusion": None,
                        },
                    ],
                )
            if "actions/runs/9001/artifacts" in path:
                return {
                    "total_count": 1,
                    "artifacts": [
                        {
                            "id": 556,
                            "name": f"prestaged-image-{SHA}",
                            "expired": False,
                            "size_in_bytes": len(zip_bytes),
                            "digest": zip_digest,
                        }
                    ],
                }
            if path == f"repos/{REPO}/actions/artifacts/556/zip":
                assert binary is True
                return zip_bytes
            raise AssertionError(f"unexpected api path: {path}")

        res = mod.resolve_prestaged_image(REPO, SHA, api_call=fake_api)
        self.assertEqual(res["ref"], VALID_REF)
        self.assertEqual(res["source"], "prestage_artifact")

    def test_failed_or_incomplete_prestage_job_returns_empty(self) -> None:
        mod = load_module()
        for st, conc in [("in_progress", None), ("completed", "failure"), ("completed", "cancelled")]:
            with self.subTest(status=st, conclusion=conc):
                def fake_api(path: str, *, binary: bool = False):
                    if "actions/workflows/engine-release-prequalification.yml/runs" in path:
                        return {"workflow_runs": [sample_run(status="in_progress", conclusion=None)]}
                    if "actions/runs/9001/attempts/1/jobs" in path:
                        return sample_jobs(prestage_status=st, prestage_conclusion=conc)
                    raise AssertionError(f"must not query artifacts/ghcr when prestage not success: {path}")

                res = mod.resolve_prestaged_image(REPO, SHA, api_call=fake_api)
                self.assertEqual(res["ref"], "")
                self.assertEqual(res["source"], "unavailable")

    def test_mismatched_or_missing_sha_in_artifact_rejected(self) -> None:
        mod = load_module()
        for payload in [
            {"sha": OTHER_SHA, "prestagedImageRef": VALID_REF},
            {"prestagedImageRef": VALID_REF},
            {"sha": SHA, "targetSha": OTHER_SHA, "prestagedImageRef": VALID_REF},
        ]:
            zip_bytes, zip_digest = make_zip(
                {"prestaged-image.json": json.dumps(payload).encode("utf-8")}
            )

            def fake_api(path: str, *, binary: bool = False):
                if "actions/workflows/engine-release-prequalification.yml/runs" in path:
                    return {"workflow_runs": [sample_run()]}
                if "actions/runs/9001/attempts/1/jobs" in path:
                    return sample_jobs()
                if "actions/runs/9001/artifacts" in path:
                    return {
                        "total_count": 1,
                        "artifacts": [
                            {
                                "id": 555,
                                "name": f"prestaged-image-{SHA}",
                                "expired": False,
                                "size_in_bytes": len(zip_bytes),
                                "digest": zip_digest,
                            }
                        ],
                    }
                if path == f"repos/{REPO}/actions/artifacts/555/zip":
                    return zip_bytes
                if "packages/container" in path:
                    return []
                raise AssertionError(f"unexpected path: {path}")

            res = mod.resolve_prestaged_image(REPO, SHA, api_call=fake_api)
            self.assertEqual(res["ref"], "")
            self.assertEqual(res["source"], "unavailable")

    def test_invalid_ref_and_path_traversal_rejected(self) -> None:
        mod = load_module()
        bad_refs = [
            f"docker.io/smarter-software-piq/club-arena-engine@{DIGEST}",
            "ghcr.io/smarter-software-piq/club-arena-engine:latest",
            f"ghcr.io/smarter-software-piq/../club-arena-engine@{DIGEST}",
            f"ghcr.io//club-arena-engine@{DIGEST}",
            f"ghcr.io/onlyone@{DIGEST}",
            "ghcr.io/smarter-software-piq/club-arena-engine@sha256:short",
        ]
        for bad in bad_refs:
            with self.subTest(bad=bad):
                self.assertIsNone(mod.validate_ghcr_ref(bad))
        self.assertEqual(mod.validate_ghcr_ref(VALID_REF), VALID_REF)

    def test_artifact_digest_mismatch_rejected(self) -> None:
        mod = load_module()
        zip_bytes, _ = make_zip(
            {"prestaged-image.json": json.dumps({"sha": SHA, "prestagedImageRef": VALID_REF}).encode("utf-8")}
        )

        def fake_api(path: str, *, binary: bool = False):
            if "actions/workflows/engine-release-prequalification.yml/runs" in path:
                return {"workflow_runs": [sample_run()]}
            if "actions/runs/9001/attempts/1/jobs" in path:
                return sample_jobs()
            if "actions/runs/9001/artifacts" in path:
                return {
                    "total_count": 1,
                    "artifacts": [
                        {
                            "id": 555,
                            "name": f"prestaged-image-{SHA}",
                            "expired": False,
                            "size_in_bytes": len(zip_bytes),
                            "digest": "sha256:" + ("f" * 64),
                        }
                    ],
                }
            if path == f"repos/{REPO}/actions/artifacts/555/zip":
                return zip_bytes
            if "packages/container" in path:
                return []
            raise AssertionError(f"unexpected path: {path}")

        res = mod.resolve_prestaged_image(REPO, SHA, api_call=fake_api)
        self.assertEqual(res["ref"], "")
        self.assertEqual(res["source"], "unavailable")

    def test_api_error_fails_open_with_empty_and_exit_zero(self) -> None:
        mod = load_module()

        def failing_api(path: str, *, binary: bool = False):
            raise RuntimeError("HTTP 503 Service Unavailable")

        res = mod.resolve_prestaged_image(REPO, SHA, api_call=failing_api)
        self.assertEqual(res["ref"], "")
        self.assertEqual(res["source"], "unavailable")

    def test_cli_retries_5xx_and_outputs_ref_and_json_cleanly(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            bin_dir = Path(tmp) / "bin"
            bin_dir.mkdir()
            counter_file = Path(tmp) / "count"
            counter_file.write_text("0", encoding="utf-8")
            zip_bytes, zip_digest = make_zip(
                {"prestaged-image.json": json.dumps({"sha": SHA, "prestagedImageRef": VALID_REF}).encode("utf-8")}
            )
            zip_path = Path(tmp) / "artifact.zip"
            zip_path.write_bytes(zip_bytes)

            runs_file = Path(tmp) / "runs.json"
            jobs_file = Path(tmp) / "jobs.json"
            arts_file = Path(tmp) / "arts.json"
            runs_file.write_text(json.dumps({"workflow_runs": [sample_run()]}), encoding="utf-8")
            jobs_file.write_text(json.dumps(sample_jobs()), encoding="utf-8")
            arts_file.write_text(
                json.dumps(
                    {
                        "total_count": 1,
                        "artifacts": [
                            {
                                "id": 555,
                                "name": f"prestaged-image-{SHA}",
                                "expired": False,
                                "size_in_bytes": len(zip_bytes),
                                "digest": zip_digest,
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )

            gh_stub = bin_dir / "gh"
            gh_stub.write_text(
                f"""#!/bin/sh
set -eu
path="$2"
case "$path" in
  *workflows/engine-release-prequalification.yml/runs*)
    n=$(cat "{counter_file}")
    n=$((n + 1))
    printf '%s' "$n" > "{counter_file}"
    if [ "$n" -eq 1 ]; then
      echo "HTTP 503 Service Unavailable" >&2
      exit 1
    fi
    cat "{runs_file}"
    ;;
  *attempts/1/jobs*)
    cat "{jobs_file}"
    ;;
  *runs/9001/artifacts*)
    cat "{arts_file}"
    ;;
  */artifacts/555/zip)
    cat "{zip_path}"
    ;;
  *)
    echo "unexpected: $path" >&2
    exit 1
    ;;
esac
""",
                encoding="utf-8",
            )
            gh_stub.chmod(gh_stub.stat().st_mode | stat.S_IEXEC)

            env = dict(os.environ)
            env["PATH"] = f"{bin_dir}:{env.get('PATH', '')}"
            env["RESOLVE_PRESTAGED_RETRY_SECONDS"] = "0,0"

            p_ref = subprocess.run(
                [sys.executable, "-B", str(SCRIPT), "--repo", REPO, "--sha", SHA, "--format", "ref"],
                capture_output=True,
                text=True,
                env=env,
                timeout=45,
            )
            self.assertEqual(p_ref.returncode, 0, p_ref.stderr)
            self.assertEqual(p_ref.stdout.strip(), VALID_REF)

            p_json = subprocess.run(
                [sys.executable, "-B", str(SCRIPT), "--repo", REPO, "--sha", SHA, "--format", "json"],
                capture_output=True,
                text=True,
                env=env,
                timeout=45,
            )
            self.assertEqual(p_json.returncode, 0, p_json.stderr)
            parsed = json.loads(p_json.stdout)
            self.assertEqual(parsed["ref"], VALID_REF)
            self.assertEqual(parsed["source"], "prestage_artifact")

            # Persistent error -> exit 0, empty stdout for --format ref
            gh_stub.write_text("#!/bin/sh\necho 'HTTP 502 Bad Gateway' >&2\nexit 1\n", encoding="utf-8")
            p_fail = subprocess.run(
                [sys.executable, "-B", str(SCRIPT), "--repo", REPO, "--sha", SHA, "--format", "ref"],
                capture_output=True,
                text=True,
                env=env,
                timeout=45,
            )
            self.assertEqual(p_fail.returncode, 0, p_fail.stderr)
            self.assertEqual(p_fail.stdout, "")


if __name__ == "__main__":
    unittest.main()
