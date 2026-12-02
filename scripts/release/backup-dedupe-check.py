#!/usr/bin/env python3
"""Backup `after_cycle` vs active `push` deduplication helper.

Prevents concurrent double-queuing of the single Backup host when a
`workflow_dispatch` (`after_cycle`) run is triggered for the exact same commit
SHA that an in-progress `push` run of `backup-engine.yml` on `main` is already
actively holding or certifying.

Scope & safety guarantees:
  - ONLY applies when `event == "workflow_dispatch"` AND `after_cycle` is
    non-empty AND `freeze_baseline` is not truthy.
  - NEVER dedupes explicit manual `workflow_dispatch` runs (empty `after_cycle`),
    NEVER dedupes `push`, `schedule`, `repository_dispatch`, or `freeze_baseline`.
  - ONLY treats another `push` run (`id != current_run_id`) with exact
    `head_sha == --sha`, `head_branch == "main"`, and `status == "in_progress"`
    as an active duplicate (never a merely queued run).
  - Strictly fail-open: always exits 0 and emits `duplicate=false` on any
    unreadable API, timeout, or invalid argument.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
from typing import Any, Callable

sys.dont_write_bytecode = True

WORKFLOW = "backup-engine.yml"
WORKFLOW_PATH = ".github/workflows/" + WORKFLOW

REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
GH_TRANSIENT_RE = re.compile(
    r"HTTP 5\d\d|time[d ]?out|connection (?:reset|refused)|unexpected EOF|TLS handshake|"
    r"temporary failure|no such host|network is unreachable",
    re.IGNORECASE,
)
DEFAULT_RETRY_SECONDS = (1.0, 3.0)
DEFAULT_TIMEOUT_SECONDS = 15.0


def _retry_schedule() -> tuple[float, ...]:
    raw = os.environ.get("BACKUP_DEDUPE_RETRY_SECONDS", "").strip()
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


def gh_api_json(path: str, *, timeout: float = DEFAULT_TIMEOUT_SECONDS) -> Any:
    schedule = _retry_schedule()
    for attempt in range(len(schedule) + 1):
        last = attempt == len(schedule)
        try:
            proc = subprocess.run(
                ["gh", "api", path],
                capture_output=True,
                text=True,
                timeout=timeout,
                check=True,
            )
            return json.loads(proc.stdout)
        except subprocess.TimeoutExpired:
            if last:
                raise
        except subprocess.CalledProcessError as error:
            stderr = error.stderr or ""
            if last or not GH_TRANSIENT_RE.search(stderr):
                raise
        delay = schedule[attempt]
        if delay > 0:
            time.sleep(delay)
    raise RuntimeError("unreachable")


def _result(
    *,
    duplicate: bool,
    active_run_id: int | None,
    reason: str,
    sha: str,
    event: str,
    after_cycle: str,
) -> dict[str, Any]:
    return {
        "duplicate": duplicate,
        "active_run_id": active_run_id,
        "reason": reason,
        "sha": sha,
        "event": event,
        "after_cycle": after_cycle,
    }


def check_backup_dedupe(
    *,
    repo: str,
    sha: str,
    event: str,
    after_cycle: str,
    current_run_id: int | str,
    freeze_baseline: str = "",
    api_call: Callable[[str], Any] = gh_api_json,
) -> dict[str, Any]:
    ev = (event or "").strip()
    cycle = (after_cycle or "").strip()
    fb = (freeze_baseline or "").strip().lower()

    if ev != "workflow_dispatch":
        return _result(
            duplicate=False,
            active_run_id=None,
            reason="event_not_workflow_dispatch",
            sha=sha,
            event=ev,
            after_cycle=cycle,
        )
    if not cycle:
        return _result(
            duplicate=False,
            active_run_id=None,
            reason="manual_dispatch_without_after_cycle",
            sha=sha,
            event=ev,
            after_cycle=cycle,
        )
    if fb in ("1", "true", "yes"):
        return _result(
            duplicate=False,
            active_run_id=None,
            reason="freeze_baseline_protected",
            sha=sha,
            event=ev,
            after_cycle=cycle,
        )

    try:
        cur_id = int(current_run_id)
    except (TypeError, ValueError):
        cur_id = -1

    if not REPO_RE.fullmatch(repo or "") or not SHA_RE.fullmatch(sha or "") or cur_id <= 0:
        return _result(
            duplicate=False,
            active_run_id=None,
            reason="invalid_args",
            sha=sha,
            event=ev,
            after_cycle=cycle,
        )

    try:
        payload = api_call(
            f"repos/{repo}/actions/workflows/{WORKFLOW}/runs?branch=main&status=in_progress&per_page=50"
        )
    except Exception:
        return _result(
            duplicate=False,
            active_run_id=None,
            reason="api_unavailable",
            sha=sha,
            event=ev,
            after_cycle=cycle,
        )

    if not isinstance(payload, dict) or not isinstance(payload.get("workflow_runs"), list):
        return _result(
            duplicate=False,
            active_run_id=None,
            reason="api_unavailable",
            sha=sha,
            event=ev,
            after_cycle=cycle,
        )

    repo_lower = repo.lower()
    matches: list[int] = []
    for run in payload["workflow_runs"]:
        if not isinstance(run, dict):
            continue
        rid = run.get("id")
        if type(rid) is not int or rid <= 0 or rid == cur_id:
            continue
        if run.get("event") != "push":
            continue
        if run.get("status") != "in_progress":
            continue
        if run.get("head_branch") != "main":
            continue
        if run.get("head_sha") != sha:
            continue
        wf_path = run.get("path")
        if wf_path is not None and wf_path != WORKFLOW_PATH:
            continue
        run_repo = (run.get("repository") or {}).get("full_name")
        if isinstance(run_repo, str) and run_repo and run_repo.lower() != repo_lower:
            continue
        matches.append(rid)

    if matches:
        matches.sort(reverse=True)
        saw_plan_only = False
        saw_waiting_turn = False
        saw_jobs_unavailable = False
        for rid in matches:
            try:
                jobs_payload = api_call(f"repos/{repo}/actions/runs/{rid}/jobs?per_page=100")
            except Exception:
                saw_jobs_unavailable = True
                continue
            if not isinstance(jobs_payload, dict) or not isinstance(jobs_payload.get("jobs"), list):
                saw_jobs_unavailable = True
                continue
            active_host_job = False
            run_waiting_turn = False
            for job in jobs_payload["jobs"]:
                if not isinstance(job, dict) or job.get("status") != "in_progress":
                    continue
                job_name = job.get("name")
                if job_name == "certify":
                    # `certify` only runs after `refresh` acquired the exclusive Backup host turn.
                    active_host_job = True
                    break
                if job_name == "refresh":
                    steps = job.get("steps")
                    passed_turn = isinstance(steps, list) and any(
                        isinstance(step, dict)
                        and step.get("name") == "Acquire exclusive Backup host turn"
                        and step.get("status") == "completed"
                        and step.get("conclusion") == "success"
                        for step in steps
                    )
                    if passed_turn:
                        active_host_job = True
                        break
                    run_waiting_turn = True
            if active_host_job:
                return _result(
                    duplicate=True,
                    active_run_id=rid,
                    reason="active_push_in_progress",
                    sha=sha,
                    event=ev,
                    after_cycle=cycle,
                )
            if run_waiting_turn:
                saw_waiting_turn = True
            else:
                saw_plan_only = True
        if saw_waiting_turn:
            reason = "push_waiting_for_host_turn"
        elif saw_jobs_unavailable and not saw_plan_only:
            reason = "jobs_unavailable"
        else:
            reason = "push_not_in_refresh_or_certify"
        return _result(
            duplicate=False,
            active_run_id=None,
            reason=reason,
            sha=sha,
            event=ev,
            after_cycle=cycle,
        )

    return _result(
        duplicate=False,
        active_run_id=None,
        reason="no_active_push_for_sha",
        sha=sha,
        event=ev,
        after_cycle=cycle,
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, help="GitHub owner/repo")
    parser.add_argument("--sha", required=True, help="Target 40-hex commit SHA")
    parser.add_argument("--event", required=True, help="GitHub event_name")
    parser.add_argument("--after-cycle", default="", help="inputs.after_cycle value")
    parser.add_argument("--current-run-id", required=True, help="Current GitHub Actions run ID")
    parser.add_argument("--freeze-baseline", default="", help="Optional freeze_baseline flag")
    parser.add_argument(
        "--format",
        choices=("json", "env"),
        default="json",
        help="Output format: json (default) or KEY=VALUE env lines",
    )
    args = parser.parse_args(argv)
    res = check_backup_dedupe(
        repo=args.repo,
        sha=args.sha,
        event=args.event,
        after_cycle=args.after_cycle,
        current_run_id=args.current_run_id,
        freeze_baseline=args.freeze_baseline,
    )
    if args.format == "env":
        print(f"duplicate={'true' if res['duplicate'] else 'false'}")
        print(f"active_run_id={res['active_run_id'] if res['active_run_id'] is not None else ''}")
        print(f"reason={res['reason']}")
    else:
        print(json.dumps(res))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
