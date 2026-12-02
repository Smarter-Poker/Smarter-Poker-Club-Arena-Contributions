#!/usr/bin/env python3
"""Pure-logic and formatting helpers for `.github/workflows/backup-engine.yml`.

Extracted from the `refresh:due` and `certify` inline steps so every workflow
run step stays comfortably below GitHub's 21,000-char hard limit (and <= 14,000
chars headroom target) while preserving identical fail-closed/fail-open
semantics and exact log/summary output.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import runpy
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

sys.dont_write_bytecode = True

SHA40_RE = re.compile(r"^[0-9a-f]{40}$")
SHA64_RE = re.compile(r"^[0-9a-f]{64}$")

LEASE_RELEASE_REMOTE_PY = """\
import fcntl, json, os, sys
run_id, attempt = sys.argv[1], sys.argv[2]
lease_path = '/var/lib/club-arena-standby/run-lease.json'
os.makedirs('/var/lock', exist_ok=True)
with open('/var/lock/club-arena-standby-lease.lock', 'w') as lf:
    fcntl.flock(lf, fcntl.LOCK_EX)
    if os.path.exists(lease_path):
        try:
            cur = json.load(open(lease_path))
        except Exception:
            cur = None
        if cur and str(cur.get('runId')) == run_id and str(cur.get('attempt')) == attempt:
            os.unlink(lease_path)
"""


def _load_prequal_module() -> dict:
    local = Path("scripts/ci/read-engine-prequalification.py")
    if local.is_file():
        return runpy.run_path(str(local))
    fallback = Path(__file__).resolve().parents[1] / "ci/read-engine-prequalification.py"
    return runpy.run_path(str(fallback))


def backup_proj12(sha: str) -> str:
    if not SHA40_RE.fullmatch(sha or ""):
        raise ValueError(f"invalid sha: {sha!r}")
    mod = _load_prequal_module()
    raw = mod["backup_projection"](sha)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]


def cmd_lease_release_script(_args: argparse.Namespace) -> int:
    sys.stdout.write(LEASE_RELEASE_REMOTE_PY)
    return 0


def cmd_backup_proj(args: argparse.Namespace) -> int:
    print(backup_proj12(args.sha))
    return 0


def cmd_match_prior_failure(args: argparse.Namespace) -> int:
    desc = args.desc or ""
    comp = args.comparable or ""
    serving = args.serving or ""
    control = args.control or ""
    sha = args.sha or ""
    if not (SHA64_RE.fullmatch(comp) and SHA40_RE.fullmatch(serving)):
        return 1
    if f"; installed migrations {comp[:12]} serving {serving[:12]}" not in desc:
        return 1
    cur_proj = backup_proj12(control)
    if " proj " in desc:
        return 0 if desc.endswith(f" proj {cur_proj}") else 1
    return 0 if backup_proj12(sha) == cur_proj else 1


def _append_summary(bullet: str) -> None:
    path = os.environ.get("GITHUB_STEP_SUMMARY", "")
    if not path:
        return
    with open(path, "a", encoding="utf-8") as fh:
        fh.write(f"### Backup Engine\n\n- {bullet}\n")


def cmd_emit_stepdown(args: argparse.Namespace) -> int:
    sha = args.sha
    fallback = args.fallback
    pending = args.pending or ""
    prequal_failed = args.prequal_failed == "1"
    prequal_conclusion = args.prequal_conclusion or "failure"
    prequal_run_id = args.prequal_run_id or ""
    already_failed = args.already_failed == "1"
    already_failed_reason = args.already_failed_reason or ""
    run_suffix = f", run {prequal_run_id}" if prequal_run_id else ""

    if fallback == sha:
        print(
            f"NOT HELD: migration(s) ({pending}) held until the dispatcher's window were "
            f"added above {sha}, which carries none of them; certifying it."
        )
        _append_summary(
            f"NOT HELD `{sha}`: held migration(s) `{pending}` were added above it; "
            "certified as planned."
        )
    elif prequal_failed and not pending:
        print(
            f"STEPPED DOWN: {sha} failed Engine release prequalification "
            f"({prequal_conclusion}{run_suffix}); certifying {fallback}, the newest "
            "shippable commit below it."
        )
        _append_summary(
            f"STEPPED DOWN `{sha}` -> `{fallback}`: failed Engine release prequalification "
            f"({prequal_conclusion}{run_suffix}); the newest shippable commit below is "
            f"certified, no status written on `{sha}`."
        )
    elif already_failed:
        print(
            f"STEPPED DOWN: {sha} already failed Backup certification deterministically "
            f"for identical inputs ({already_failed_reason}); certifying {fallback}, the "
            "newest shippable commit below it."
        )
        _append_summary(
            f"STEPPED DOWN `{sha}` -> `{fallback}`: already failed Backup certification "
            "deterministically on identical inputs; the newest shippable commit below is "
            f"certified, no status written on `{sha}`."
        )
    else:
        print(
            f"STEPPED DOWN: {sha} carries held migration(s) ({pending}) not installed until "
            f"the dispatcher's window; certifying {fallback}, the newest shippable commit "
            "below it."
        )
        _append_summary(
            f"STEPPED DOWN `{sha}` -> `{fallback}`: held migration(s) `{pending}`; the "
            f"newest shippable commit below is certified, no status written on `{sha}`."
        )
    return 0


def cmd_secs_to_cutoff(_args: argparse.Namespace) -> int:
    mod = _load_prequal_module()
    hours = mod["THREE_HOURLY_START_HOURS"]
    now = int(os.environ.get("O1_NOW_EPOCH") or time.time())
    zone = ZoneInfo("America/Chicago")
    base_hour = ((now // 3600) + 1) * 3600
    for step in range(48):
        start = base_hour + step * 3600
        cutoff = start - 1800
        if cutoff <= now:
            continue
        chicago = datetime.fromtimestamp(start, zone)
        prev_hour = datetime.fromtimestamp(start - 3600, zone).hour
        if chicago.hour in hours and chicago.minute == 0 and prev_hour != chicago.hour:
            print(cutoff - now)
            return 0
    return 1


def cmd_check_divergence(args: argparse.Namespace) -> int:
    sha, main_sha = args.sha, args.main_sha
    mod = _load_prequal_module()
    proj_sha = mod["projection"](sha)
    proj_main = mod["projection"](main_sha)
    mig_sha = subprocess.check_output(
        ["git", "--no-replace-objects", "ls-tree", "-r", sha, "--", "supabase/migrations"],
        text=True,
        timeout=30,
    ).strip()
    mig_main = subprocess.check_output(
        ["git", "--no-replace-objects", "ls-tree", "-r", main_sha, "--", "supabase/migrations"],
        text=True,
        timeout=30,
    ).strip()
    reasons: list[str] = []
    if proj_sha != proj_main:
        reasons.append("control_projection_diverged")
    if mig_sha != mig_main:
        reasons.append("migrations_tree_diverged")
    print(",".join(reasons))
    return 0


def cmd_cert_field(args: argparse.Namespace) -> int:
    data = json.loads(Path(args.path).read_text(encoding="utf-8"))
    val = data.get(args.field) or args.default
    print(val)
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)

    s1 = sub.add_parser("lease-release-script")
    s1.set_defaults(func=cmd_lease_release_script)

    s3 = sub.add_parser("backup-proj")
    s3.add_argument("sha")
    s3.set_defaults(func=cmd_backup_proj)

    s4 = sub.add_parser("match-prior-failure")
    s4.add_argument("--desc", required=True)
    s4.add_argument("--comparable", required=True)
    s4.add_argument("--serving", required=True)
    s4.add_argument("--control", required=True)
    s4.add_argument("--sha", required=True)
    s4.set_defaults(func=cmd_match_prior_failure)

    s5 = sub.add_parser("emit-stepdown")
    s5.add_argument("--sha", required=True)
    s5.add_argument("--fallback", required=True)
    s5.add_argument("--pending", default="")
    s5.add_argument("--prequal-failed", default="0")
    s5.add_argument("--prequal-conclusion", default="")
    s5.add_argument("--prequal-run-id", default="")
    s5.add_argument("--already-failed", default="0")
    s5.add_argument("--already-failed-reason", default="")
    s5.set_defaults(func=cmd_emit_stepdown)

    s6 = sub.add_parser("secs-to-cutoff")
    s6.set_defaults(func=cmd_secs_to_cutoff)

    s7 = sub.add_parser("check-divergence")
    s7.add_argument("sha")
    s7.add_argument("main_sha")
    s7.set_defaults(func=cmd_check_divergence)

    s8 = sub.add_parser("cert-field")
    s8.add_argument("path")
    s8.add_argument("field")
    s8.add_argument("default", nargs="?", default="")
    s8.set_defaults(func=cmd_cert_field)

    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
