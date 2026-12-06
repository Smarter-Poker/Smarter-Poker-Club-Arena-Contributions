#!/usr/bin/env python3
"""Read-only rolling cutover health scorecard for Club Arena engine releases.

Reads GitHub Actions run history for `auto-deploy-hetzner.yml` (engine cutovers)
and `backup-engine.yml` (Backup Engine certifications) either from a local JSON
file (`--runs-json`) or read-only via `gh api` (`--repo`), and emits a rolling
N-day health scorecard (default: 7 days) as Markdown or JSON (`--json`).

Strictly read-only: no writes, no mutations, no cron, no background watcher.
"""
from __future__ import annotations

import argparse
import json
import math
import re
import subprocess
import sys
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

CUTOVER_WORKFLOW = "auto-deploy-hetzner.yml"
BACKUP_WORKFLOW = "backup-engine.yml"
REPO_PATTERN = re.compile(r"^[\w.-]+/[\w.-]+$")

NON_CUTOVER_TITLE_PREFIXES = (
    "Private Horse Fleet Observation",
    "Engine Withdrawal",
)

SKIPPED_CONCLUSIONS = frozenset({"skipped", "neutral"})
FAILED_CONCLUSIONS = frozenset({
    "failure",
    "timed_out",
    "cancelled",
    "action_required",
    "startup_failure",
    "stale",
})
SKIPPED_OUTCOMES = frozenset({"skipped", "deferred", "kept_serving", "no_op"})


def parse_timestamp(value: Any) -> datetime | None:
    """Parse an ISO-8601 timestamp with timezone into UTC; return None if malformed."""
    if not isinstance(value, str):
        return None
    raw = value.strip()
    if not raw:
        return None
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.utcoffset() is None:
        return None
    return parsed.astimezone(timezone.utc)


def percentile(values: list[float], p: float) -> float | None:
    """Linear-interpolated percentile (0 <= p <= 100); None when empty."""
    if not values:
        return None
    ordered = sorted(values)
    if len(ordered) == 1:
        return float(ordered[0])
    rank = (p / 100.0) * (len(ordered) - 1)
    low = math.floor(rank)
    high = math.ceil(rank)
    if low == high:
        return float(ordered[low])
    weight = rank - low
    return float(ordered[low] + (ordered[high] - ordered[low]) * weight)


def summarize_durations(durations_seconds: list[float]) -> dict[str, Any]:
    """Compute count, median, and p90 duration in seconds and minutes."""
    med = percentile(durations_seconds, 50.0)
    p90 = percentile(durations_seconds, 90.0)
    return {
        "count": len(durations_seconds),
        "median_seconds": round(med, 1) if med is not None else None,
        "median_minutes": round(med / 60.0, 2) if med is not None else None,
        "p90_seconds": round(p90, 1) if p90 is not None else None,
        "p90_minutes": round(p90 / 60.0, 2) if p90 is not None else None,
    }


def _extract_duration_seconds(run: dict[str, Any]) -> tuple[float | None, bool]:
    """Return (duration_seconds, malformed_flag) for a run.

    Uses explicit `duration_seconds` when provided as a non-negative number;
    otherwise computes `(completed_at|updated_at) - (run_started_at|started_at|created_at)`.
    """
    explicit = run.get("duration_seconds")
    if explicit is not None:
        if isinstance(explicit, (int, float)) and not isinstance(explicit, bool) and math.isfinite(explicit) and explicit >= 0:
            return float(explicit), False
        return None, True

    start_raw = run.get("run_started_at") or run.get("started_at") or run.get("created_at")
    end_raw = run.get("completed_at") or run.get("updated_at")
    if start_raw is None or end_raw is None:
        return None, True

    start = parse_timestamp(start_raw)
    end = parse_timestamp(end_raw)
    if start is None or end is None:
        return None, True

    delta = (end - start).total_seconds()
    if delta < 0:
        return None, True
    return delta, False


def _workflow_kind(run: dict[str, Any], default_kind: str | None = None) -> str | None:
    if default_kind in ("cutover", "backup"):
        return default_kind
    path = str(run.get("path") or run.get("workflow_path") or run.get("workflow") or "")
    if CUTOVER_WORKFLOW in path:
        return "cutover"
    if BACKUP_WORKFLOW in path:
        return "backup"
    name = str(run.get("name") or "")
    if "Auto-Deploy Hetzner" in name or "Engine Release" in name:
        return "cutover"
    if "Backup Engine" in name:
        return "backup"
    return None


def _is_non_cutover_dispatch(run: dict[str, Any]) -> bool:
    title = str(run.get("display_title") or run.get("name") or "").strip()
    return any(title.startswith(prefix) for prefix in NON_CUTOVER_TITLE_PREFIXES)


def _failure_cause(run: dict[str, Any]) -> str:
    explicit = run.get("failure_cause")
    if isinstance(explicit, str) and explicit.strip():
        return explicit.strip()
    stage = str(run.get("exit_stage") or "").strip()
    error = str(run.get("exit_error") or run.get("error") or "").strip()
    if stage and error:
        return f"{stage}: {error}"
    if error:
        return error
    if stage:
        return stage
    conclusion = str(run.get("conclusion") or "unknown").strip().lower()
    return conclusion or "unknown"


def _classify_run_outcome(run: dict[str, Any]) -> str:
    """Classify a completed run as 'success', 'skipped', or 'failed'."""
    explicit_outcome = str(run.get("outcome") or run.get("exit_outcome") or "").strip().lower()
    if explicit_outcome in SKIPPED_OUTCOMES:
        return "skipped"
    if explicit_outcome in ("sealed", "certified", "success"):
        return "success"
    if explicit_outcome in ("failed", "failure", "error", "rolled_back", "aborted"):
        return "failed"

    conclusion = str(run.get("conclusion") or "").strip().lower()
    if conclusion == "success":
        return "success"
    if conclusion in SKIPPED_CONCLUSIONS:
        return "skipped"
    if conclusion in FAILED_CONCLUSIONS:
        return "failed"
    return "failed"


def normalize_runs_payload(payload: Any) -> list[tuple[dict[str, Any], str | None]]:
    """Accept a list of runs, a GitHub API {workflow_runs: [...]} envelope, or {cutover_runs, backup_runs}."""
    tagged: list[tuple[dict[str, Any], str | None]] = []
    if isinstance(payload, list):
        for item in payload:
            if isinstance(item, dict):
                tagged.append((item, None))
        return tagged

    if not isinstance(payload, dict):
        raise ValueError("runs JSON payload must be a list or an object")

    if isinstance(payload.get("workflow_runs"), list):
        for item in payload["workflow_runs"]:
            if isinstance(item, dict):
                tagged.append((item, None))
    if isinstance(payload.get("cutover_runs"), list):
        for item in payload["cutover_runs"]:
            if isinstance(item, dict):
                tagged.append((item, "cutover"))
    if isinstance(payload.get("backup_runs"), list):
        for item in payload["backup_runs"]:
            if isinstance(item, dict):
                tagged.append((item, "backup"))
    return tagged


def compute_scorecard(
    payload: Any,
    *,
    days: int = 7,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Compute the rolling cutover and Backup Engine health scorecard."""
    if days < 1:
        raise ValueError("days must be >= 1")
    anchor = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    window_start = anchor - timedelta(days=days)

    tagged_runs = normalize_runs_payload(payload)

    cutover_sealed = 0
    cutover_skipped = 0
    cutover_failed = 0
    cutover_in_progress = 0
    cutover_non_cutover = 0
    cutover_durations: list[float] = []
    failure_causes: Counter[str] = Counter()

    backup_succeeded = 0
    backup_skipped = 0
    backup_failed = 0
    backup_in_progress = 0
    backup_durations: list[float] = []

    malformed_timestamps = 0

    for run, default_kind in tagged_runs:
        kind = _workflow_kind(run, default_kind)
        if kind is None:
            continue

        anchor_ts_raw = run.get("created_at") or run.get("run_started_at") or run.get("started_at")
        anchor_ts = parse_timestamp(anchor_ts_raw)
        if anchor_ts is None:
            malformed_timestamps += 1
            continue

        if anchor_ts < window_start or anchor_ts > anchor:
            continue

        status = str(run.get("status") or "completed").strip().lower()

        if kind == "cutover":
            if _is_non_cutover_dispatch(run):
                cutover_non_cutover += 1
                continue
            if status != "completed":
                cutover_in_progress += 1
                continue

            outcome = _classify_run_outcome(run)
            if outcome == "success":
                cutover_sealed += 1
                dur, bad = _extract_duration_seconds(run)
                if bad:
                    malformed_timestamps += 1
                elif dur is not None:
                    cutover_durations.append(dur)
            elif outcome == "skipped":
                cutover_skipped += 1
            else:
                cutover_failed += 1
                failure_causes[_failure_cause(run)] += 1
                dur, bad = _extract_duration_seconds(run)
                if bad:
                    malformed_timestamps += 1
                elif dur is not None:
                    cutover_durations.append(dur)

        elif kind == "backup":
            if status != "completed":
                backup_in_progress += 1
                continue

            outcome = _classify_run_outcome(run)
            if outcome == "success":
                backup_succeeded += 1
                dur, bad = _extract_duration_seconds(run)
                if bad:
                    malformed_timestamps += 1
                elif dur is not None:
                    backup_durations.append(dur)
            elif outcome == "skipped":
                backup_skipped += 1
            else:
                backup_failed += 1

    cutover_total = cutover_sealed + cutover_skipped + cutover_failed
    cutover_attempted = cutover_sealed + cutover_failed
    backup_total = backup_succeeded + backup_skipped + backup_failed

    seal_rate = round(cutover_sealed / cutover_total, 4) if cutover_total > 0 else None
    seal_rate_attempted = (
        round(cutover_sealed / cutover_attempted, 4) if cutover_attempted > 0 else None
    )

    return {
        "window": {
            "days": days,
            "start_utc": window_start.isoformat().replace("+00:00", "Z"),
            "end_utc": anchor.isoformat().replace("+00:00", "Z"),
        },
        "cutover": {
            "workflow": CUTOVER_WORKFLOW,
            "sealed": cutover_sealed,
            "skipped": cutover_skipped,
            "failed": cutover_failed,
            "total": cutover_total,
            "in_progress": cutover_in_progress,
            "non_cutover_excluded": cutover_non_cutover,
            "seal_rate": seal_rate,
            "seal_rate_excluding_skipped": seal_rate_attempted,
            "failure_causes": dict(sorted(failure_causes.items(), key=lambda kv: (-kv[1], kv[0]))),
            "duration": summarize_durations(cutover_durations),
        },
        "backup": {
            "workflow": BACKUP_WORKFLOW,
            "succeeded": backup_succeeded,
            "skipped": backup_skipped,
            "failed": backup_failed,
            "total": backup_total,
            "in_progress": backup_in_progress,
            "duration": summarize_durations(backup_durations),
        },
        "malformed_timestamps": malformed_timestamps,
    }


def _fmt_rate(rate: float | None) -> str:
    if rate is None:
        return "N/A"
    return f"{rate * 100:.1f}%"


def _fmt_duration(seconds: float | None, minutes: float | None) -> str:
    if seconds is None or minutes is None:
        return "N/A"
    return f"{seconds:.1f}s ({minutes:.2f}m)"


def render_markdown(scorecard: dict[str, Any]) -> str:
    """Render a concise human-readable Markdown scorecard."""
    win = scorecard["window"]
    cut = scorecard["cutover"]
    bak = scorecard["backup"]

    lines = [
        f"# Rolling {win['days']}-Day Cutover Health Scorecard",
        "",
        f"- **Window (UTC):** `{win['start_utc']}` -> `{win['end_utc']}`",
        f"- **Cutover Seal Rate (`sealed / total`):** **{_fmt_rate(cut['seal_rate'])}** ({cut['sealed']}/{cut['total']}; excluding skipped: {_fmt_rate(cut['seal_rate_excluding_skipped'])})",
        f"- **Cutover Counts:** sealed={cut['sealed']}, skipped={cut['skipped']}, failed={cut['failed']}, in_progress={cut['in_progress']}",
        f"- **Cutover Duration (`{cut['workflow']}`):** median {_fmt_duration(cut['duration']['median_seconds'], cut['duration']['median_minutes'])}, p90 {_fmt_duration(cut['duration']['p90_seconds'], cut['duration']['p90_minutes'])} (n={cut['duration']['count']})",
        f"- **Backup Certification (`{bak['workflow']}`):** succeeded={bak['succeeded']}, skipped={bak['skipped']}, failed={bak['failed']}, in_progress={bak['in_progress']}",
        f"- **Backup Certification Duration:** median {_fmt_duration(bak['duration']['median_seconds'], bak['duration']['median_minutes'])}, p90 {_fmt_duration(bak['duration']['p90_seconds'], bak['duration']['p90_minutes'])} (n={bak['duration']['count']})",
    ]

    if scorecard["malformed_timestamps"] > 0:
        lines.append(f"- **Malformed/Invalid Timestamps Skipped:** {scorecard['malformed_timestamps']}")

    lines.append("")
    lines.append("## Cutover Failure Causes")
    if cut["failure_causes"]:
        for cause, count in cut["failure_causes"].items():
            lines.append(f"- `{cause}`: {count}")
    else:
        lines.append("- None")

    return "\n".join(lines) + "\n"


def fetch_github_runs(repo: str, workflow_file: str, days: int, now: datetime) -> list[dict[str, Any]]:
    """Read-only fetch of recent workflow runs via `gh api`."""
    if not REPO_PATTERN.fullmatch(repo):
        raise ValueError(f"invalid repository identifier: {repo!r}")
    since_date = (now - timedelta(days=days + 1)).strftime("%Y-%m-%d")
    runs: list[dict[str, Any]] = []
    for page in range(1, 6):
        endpoint = (
            f"repos/{repo}/actions/workflows/{workflow_file}/runs"
            f"?per_page=100&page={page}&created=%3E%3D{since_date}"
        )
        raw = subprocess.check_output(
            ["gh", "api", "--method", "GET", endpoint],
            timeout=30,
            text=True,
        )
        data = json.loads(raw)
        batch = data.get("workflow_runs") or []
        runs.extend(batch)
        if len(batch) < 100:
            break
    return runs


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Read-only rolling cutover & backup certification health scorecard."
    )
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument(
        "--runs-json",
        type=Path,
        help="Path to a local JSON file containing workflow run records.",
    )
    source.add_argument(
        "--repo",
        type=str,
        help="GitHub repository (owner/repo) to query read-only via `gh api`.",
    )
    parser.add_argument(
        "--days",
        type=int,
        default=7,
        help="Rolling lookback window in days (default: 7).",
    )
    parser.add_argument(
        "--now",
        type=str,
        default=None,
        help="Optional ISO-8601 UTC anchor timestamp (defaults to current UTC time).",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        dest="as_json",
        help="Emit structured JSON instead of Markdown.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.days < 1:
        parser.error("--days must be >= 1")

    if args.now is not None:
        anchor = parse_timestamp(args.now)
        if anchor is None:
            parser.error(f"invalid --now timestamp: {args.now!r}")
    else:
        anchor = datetime.now(timezone.utc)

    if args.runs_json is not None:
        payload = json.loads(args.runs_json.read_text(encoding="utf-8"))
    else:
        payload = {
            "cutover_runs": fetch_github_runs(args.repo, CUTOVER_WORKFLOW, args.days, anchor),
            "backup_runs": fetch_github_runs(args.repo, BACKUP_WORKFLOW, args.days, anchor),
        }

    scorecard = compute_scorecard(payload, days=args.days, now=anchor)
    if args.as_json:
        sys.stdout.write(json.dumps(scorecard, indent=2, sort_keys=True) + "\n")
    else:
        sys.stdout.write(render_markdown(scorecard))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
