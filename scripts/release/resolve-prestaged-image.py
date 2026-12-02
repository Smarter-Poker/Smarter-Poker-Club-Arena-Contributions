#!/usr/bin/env python3
"""T+2m pre-staged GHCR engine image resolver for Backup certification.

`Stage immutable candidate and rollback images` in
`engine-release-prequalification.yml` builds and stages the immutable candidate
image in ~2 minutes, while the 8 sharded test jobs finish at ~T+16m.
`scripts/ci/read-engine-prequalification.py` intentionally waits for the entire
workflow run (all 8 shards + prestage) to complete with conclusion=success.

This read-only helper inspects the latest `engine-release-prequalification.yml`
run on `main` for exact `head_sha == --sha` even while the overall run is still
`in_progress`. ONLY when the `Stage immutable candidate and rollback images`
job itself has ALREADY `completed` with `conclusion == "success"` does it
resolve a strictly validated immutable GHCR reference
(`ghcr.io/<owner>/<name>@sha256:<64-hex>`) from:
  1. A prestage artifact on that run (verifying archive sha256 digest when
     present AND verifying the artifact JSON's SHA equals exact `--sha`),
  2. A successful step marker on the prestage job carrying an explicit GHCR
     digest reference, or
  3. The GHCR container package version tagged `sha-<40-hex>` for `--sha`.

Strict fail-open contract:
  - Always exits 0.
  - On any miss, incomplete/failed prestage job, mismatched SHA, invalid ref,
    or GitHub API / network error, outputs empty string (`--format ref`) or
    `{"ref": "", "source": "unavailable", ...}` (`--format json`) so Backup
    seamlessly falls back to local BuildKit build.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import time
import zipfile
from typing import Any, Callable

sys.dont_write_bytecode = True

WORKFLOW = "engine-release-prequalification.yml"
WORKFLOW_PATH = ".github/workflows/" + WORKFLOW
PRESTAGE_JOB_NAME = "Stage immutable candidate and rollback images"
DEFAULT_PACKAGE = "club-arena-engine"

REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
PACKAGE_RE = re.compile(r"^[a-zA-Z0-9._-]+$")
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
DIGEST_RE = re.compile(r"^sha256:[0-9a-f]{64}$")
GHCR_REF_RE = re.compile(r"^ghcr\.io/[a-zA-Z0-9._/-]+@sha256:[0-9a-f]{64}$")
GHCR_REF_SEARCH_RE = re.compile(r"ghcr\.io/[a-zA-Z0-9._/-]+@sha256:[0-9a-f]{64}")

GH_TRANSIENT_RE = re.compile(
    r"HTTP 5\d\d|time[d ]?out|connection (?:reset|refused)|unexpected EOF|TLS handshake|"
    r"temporary failure|no such host|network is unreachable",
    re.IGNORECASE,
)
DEFAULT_RETRY_SECONDS = (1.0, 3.0)
DEFAULT_TIMEOUT_SECONDS = 15.0
MAX_ARTIFACT_BYTES = 1024 * 1024


def _retry_schedule() -> tuple[float, ...]:
    raw = os.environ.get("RESOLVE_PRESTAGED_RETRY_SECONDS", "").strip()
    if not raw:
        return DEFAULT_RETRY_SECONDS
    out: list[float] = []
    for part in raw.split(","):
        part = part.strip()
        if not part:
            continue
        try:
            val = float(part)
            if 0.0 <= val <= 30.0:
                out.append(val)
        except ValueError:
            return DEFAULT_RETRY_SECONDS
    return tuple(out) if out else DEFAULT_RETRY_SECONDS


def validate_ghcr_ref(ref: Any) -> str | None:
    """Strictly validate an immutable GHCR digest reference."""
    if not isinstance(ref, str):
        return None
    if not GHCR_REF_RE.fullmatch(ref):
        return None
    repo_part, _, digest = ref.partition("@")
    if not DIGEST_RE.fullmatch(digest):
        return None
    path = repo_part[len("ghcr.io/"):]
    if path.startswith("/") or path.endswith("/") or "//" in path:
        return None
    segments = path.split("/")
    if len(segments) < 2:
        return None
    if any(seg in ("", ".", "..") for seg in segments):
        return None
    return ref


def gh_api(path: str, *, binary: bool = False, timeout: float = DEFAULT_TIMEOUT_SECONDS) -> Any:
    """Call `gh api` with bounded timeout and 5xx/network retries."""
    schedule = _retry_schedule()
    for attempt in range(len(schedule) + 1):
        last = attempt == len(schedule)
        try:
            proc = subprocess.run(
                ["gh", "api", path],
                capture_output=True,
                text=not binary,
                timeout=timeout,
                check=True,
            )
            if binary:
                return proc.stdout
            return json.loads(proc.stdout)
        except subprocess.TimeoutExpired:
            if last:
                raise
        except subprocess.CalledProcessError as error:
            stderr = error.stderr or ""
            if isinstance(stderr, bytes):
                stderr = stderr.decode("utf-8", "replace")
            if last or not GH_TRANSIENT_RE.search(stderr):
                raise
        delay = schedule[attempt]
        if delay > 0:
            time.sleep(delay)
    raise RuntimeError("unreachable")


def _unavailable(sha: str, reason: str, **extra: Any) -> dict[str, Any]:
    out: dict[str, Any] = {
        "ref": "",
        "source": "unavailable",
        "reason": reason,
        "sha": sha,
    }
    out.update(extra)
    return out


def _select_trusted_run(runs_payload: Any, repo: str, sha: str) -> dict[str, Any] | None:
    if not isinstance(runs_payload, dict):
        return None
    runs = runs_payload.get("workflow_runs")
    if not isinstance(runs, list):
        return None
    repo_lower = repo.lower()
    for run in runs:
        if not isinstance(run, dict):
            continue
        if run.get("head_sha") != sha:
            continue
        if run.get("head_branch") != "main":
            continue
        if run.get("event") not in ("push", "workflow_dispatch"):
            continue
        if run.get("path") != WORKFLOW_PATH:
            continue
        run_repo = (run.get("repository") or {}).get("full_name", "")
        head_repo = (run.get("head_repository") or {}).get("full_name", "")
        if run_repo.lower() != repo_lower or head_repo.lower() != repo_lower:
            continue
        if run.get("status") not in ("in_progress", "completed"):
            continue
        rid = run.get("id")
        if type(rid) is not int or rid <= 0:
            continue
        return run
    return None


def _prestage_ghcr_step_ready(job: dict[str, Any]) -> bool:
    """True when an in_progress prestage job has already completed GHCR publish
    (ahead of the up-to-36m ca-engine prestage-door wait) with no failed steps."""
    steps = job.get("steps")
    if not isinstance(steps, list) or not steps:
        return False
    for step in steps:
        if not isinstance(step, dict):
            continue
        conc = step.get("conclusion")
        if conc in ("failure", "cancelled", "timed_out"):
            return False
    return _resolve_from_step_markers(job) is not None


def _find_succeeded_prestage_job(
    jobs_payload: Any, rid: int, attempt: int, sha: str
) -> dict[str, Any] | None:
    if not isinstance(jobs_payload, dict):
        return None
    jobs = jobs_payload.get("jobs")
    if not isinstance(jobs, list):
        return None
    matches = [
        j
        for j in jobs
        if isinstance(j, dict)
        and j.get("name") == PRESTAGE_JOB_NAME
        and j.get("run_id") == rid
        and j.get("run_attempt", attempt) == attempt
        and j.get("head_sha") == sha
    ]
    if len(matches) != 1:
        return None
    job = matches[0]
    status = job.get("status")
    conclusion = job.get("conclusion")
    if status == "completed" and conclusion == "success":
        return job
    if status == "in_progress" and conclusion is None and _prestage_ghcr_step_ready(job):
        return job
    return None


def _extract_verified_ref_from_payload(
    payload: Any, sha: str, owner: str, package: str
) -> str | None:
    if not isinstance(payload, dict):
        return None
    sha_fields = [
        payload[k]
        for k in ("sha", "targetSha", "headSha", "commitSha", "gitCommitSha")
        if k in payload and payload[k] is not None
    ]
    if not sha_fields:
        return None
    if any(val != sha for val in sha_fields):
        return None

    for key in ("prestagedImageRef", "ghcrImageRef", "imageRef", "ref"):
        cand = validate_ghcr_ref(payload.get(key))
        if cand:
            return cand

    pkg_name = payload.get("package") or payload.get("imageName") or package
    if not isinstance(pkg_name, str) or not PACKAGE_RE.fullmatch(pkg_name):
        pkg_name = package
    for key in ("ghcrImageDigest", "manifestDigest", "imageDigest", "digest"):
        val = payload.get(key)
        if isinstance(val, str) and DIGEST_RE.fullmatch(val):
            cand = validate_ghcr_ref(f"ghcr.io/{owner.lower()}/{pkg_name}@{val}")
            if cand:
                return cand
    return None


def _resolve_from_artifacts(
    api_call: Callable[..., Any],
    repo: str,
    rid: int,
    sha: str,
    owner: str,
    package: str,
) -> str | None:
    listing = api_call(f"repos/{repo}/actions/runs/{rid}/artifacts?per_page=100", binary=False)
    if not isinstance(listing, dict):
        return None
    artifacts = listing.get("artifacts")
    if not isinstance(artifacts, list):
        return None

    preferred_names = (
        f"prestaged-image-{sha}",
        f"prestage-image-{sha}",
        f"engine-prestage-{sha}",
        "prestaged-image",
        "prestage-image",
    )

    def rank(art: dict[str, Any]) -> tuple[int, int]:
        name = str(art.get("name") or "")
        if name in preferred_names:
            return (0, preferred_names.index(name))
        lower = name.lower()
        if "prestage" in lower or "ghcr" in lower:
            return (1, 0)
        return (2, 0)

    candidates = [
        art
        for art in artifacts
        if isinstance(art, dict)
        and not art.get("expired")
        and type(art.get("id")) is int
        and art["id"] > 0
        and isinstance(art.get("size_in_bytes"), int)
        and 0 < art["size_in_bytes"] <= MAX_ARTIFACT_BYTES
        and rank(art)[0] < 2
    ]
    candidates.sort(key=rank)

    for art in candidates:
        raw = api_call(f"repos/{repo}/actions/artifacts/{art['id']}/zip", binary=True)
        if not isinstance(raw, (bytes, bytearray)) or not (0 < len(raw) <= MAX_ARTIFACT_BYTES):
            continue
        expected_digest = art.get("digest")
        if isinstance(expected_digest, str) and expected_digest:
            if not DIGEST_RE.fullmatch(expected_digest):
                continue
            actual_digest = "sha256:" + hashlib.sha256(raw).hexdigest()
            if actual_digest != expected_digest:
                continue
        try:
            with zipfile.ZipFile(io.BytesIO(raw)) as zf:
                json_entries = [
                    info
                    for info in zf.infolist()
                    if not info.is_dir()
                    and info.filename.endswith(".json")
                    and 0 < info.file_size <= MAX_ARTIFACT_BYTES
                ]
                for info in json_entries:
                    try:
                        parsed = json.loads(zf.read(info))
                    except (ValueError, UnicodeDecodeError):
                        continue
                    ref = _extract_verified_ref_from_payload(parsed, sha, owner, package)
                    if ref:
                        return ref
        except zipfile.BadZipFile:
            continue
    return None


def _resolve_from_step_markers(job: dict[str, Any]) -> str | None:
    steps = job.get("steps")
    if not isinstance(steps, list):
        return None
    for step in steps:
        if not isinstance(step, dict):
            continue
        if step.get("conclusion") != "success":
            continue
        name = step.get("name")
        if not isinstance(name, str):
            continue
        for match in GHCR_REF_SEARCH_RE.finditer(name):
            cand = validate_ghcr_ref(match.group(0))
            if cand:
                return cand
    return None


def _resolve_from_ghcr_packages(
    api_call: Callable[..., Any], owner: str, package: str, sha: str
) -> str | None:
    expected_tags = {f"sha-{sha}", sha}
    endpoints = (
        f"orgs/{owner}/packages/container/{package}/versions?per_page=30",
        f"users/{owner}/packages/container/{package}/versions?per_page=30",
    )
    for endpoint in endpoints:
        try:
            versions = api_call(endpoint, binary=False)
        except Exception:
            continue
        if not isinstance(versions, list):
            continue
        for ver in versions:
            if not isinstance(ver, dict):
                continue
            digest = ver.get("name")
            if not isinstance(digest, str) or not DIGEST_RE.fullmatch(digest):
                continue
            tags = ((ver.get("metadata") or {}).get("container") or {}).get("tags")
            if not isinstance(tags, list):
                continue
            if any(isinstance(t, str) and t in expected_tags for t in tags):
                cand = validate_ghcr_ref(f"ghcr.io/{owner.lower()}/{package}@{digest}")
                if cand:
                    return cand
    return None


def resolve_prestaged_image(
    repo: str,
    sha: str,
    *,
    package: str = DEFAULT_PACKAGE,
    api_call: Callable[..., Any] = gh_api,
) -> dict[str, Any]:
    """Resolve an immutable pre-staged GHCR ref for exact `sha` (fail-open)."""
    if not isinstance(repo, str) or not REPO_RE.fullmatch(repo):
        return _unavailable(str(sha), "invalid_repo")
    if not isinstance(sha, str) or not SHA_RE.fullmatch(sha):
        return _unavailable(str(sha), "invalid_sha")
    if not isinstance(package, str) or not PACKAGE_RE.fullmatch(package):
        return _unavailable(sha, "invalid_package")

    owner = repo.split("/", 1)[0]
    try:
        runs_payload = api_call(
            f"repos/{repo}/actions/workflows/{WORKFLOW}/runs?branch=main&head_sha={sha}&per_page=5",
            binary=False,
        )
        run = _select_trusted_run(runs_payload, repo, sha)
        if run is None:
            return _unavailable(sha, "no_prequalification_run")

        rid = int(run["id"])
        attempt = int(run.get("run_attempt") or 1)
        if attempt <= 0:
            attempt = 1

        jobs_payload = api_call(
            f"repos/{repo}/actions/runs/{rid}/attempts/{attempt}/jobs?per_page=100",
            binary=False,
        )
        prestage_job = _find_succeeded_prestage_job(jobs_payload, rid, attempt, sha)
        if prestage_job is None:
            return _unavailable(sha, "prestage_job_not_succeeded", runId=rid, attempt=attempt)

        job_id = prestage_job.get("id")

        # 1. Prestage artifact on the run (exact SHA checked inside JSON + zip digest)
        try:
            ref = _resolve_from_artifacts(api_call, repo, rid, sha, owner, package)
        except Exception:
            ref = None
        if ref:
            return {
                "ref": ref,
                "source": "prestage_artifact",
                "sha": sha,
                "runId": rid,
                "attempt": attempt,
                "jobId": job_id,
            }

        # 2. Successful prestage job step marker carrying an explicit GHCR digest ref
        ref = _resolve_from_step_markers(prestage_job)
        if ref:
            return {
                "ref": ref,
                "source": "prestage_step_marker",
                "sha": sha,
                "runId": rid,
                "attempt": attempt,
                "jobId": job_id,
            }

        # 3. GHCR container package version tagged sha-<40-hex>
        ref = _resolve_from_ghcr_packages(api_call, owner, package, sha)
        if ref:
            return {
                "ref": ref,
                "source": "ghcr_package_version",
                "sha": sha,
                "runId": rid,
                "attempt": attempt,
                "jobId": job_id,
            }

        return _unavailable(sha, "prestaged_ref_not_found", runId=rid, attempt=attempt, jobId=job_id)
    except Exception as exc:
        return _unavailable(sha, f"api_error:{type(exc).__name__}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, help="GitHub owner/repo")
    parser.add_argument("--sha", required=True, help="Target 40-hex commit SHA")
    parser.add_argument("--package", default=DEFAULT_PACKAGE, help="GHCR container package name")
    parser.add_argument(
        "--format",
        choices=("json", "ref"),
        default="json",
        help="Output format: json (default) or bare GHCR ref line (empty on miss)",
    )
    args = parser.parse_args(argv)
    result = resolve_prestaged_image(args.repo, args.sha, package=args.package)
    if args.format == "ref":
        if result["ref"]:
            print(result["ref"])
    else:
        print(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
