#!/usr/bin/env python3
"""Control-only zero-server-diff soak sizing helper for Backup Engine certification.

Inspects `git diff --no-renames --name-only -z <base>..<head>` to determine
whether `<head>` changed any server runtime, native kernel, Dockerfile,
dependency, TypeScript build config, embedded release-evidence, or database
migration file relative to the currently serving `<base>` commit.

Fail-closed contract:
  - Returns `--control-only-seconds` (default 300) with
    `reason=zero_server_runtime_diff` ONLY when:
      * `<base>` and `<head>` are valid 40-hex commits present in `--repo`,
      * `<base>` is an ancestor of `<head>`, AND
      * ZERO changed files match the runtime/build/migration path set.
  - Returns `--full-seconds` (default 900) on ANY runtime/build/migration diff
    (`reason=server_runtime_changed`) OR on any invalid SHA, missing commit,
    non-ancestor range, or git error (`reason=fail_closed_...`).
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

sys.dont_write_bytecode = True

SHA_RE = re.compile(r"^[0-9a-f]{40}$")

# Shared lockstep runtime/build/migration path set (must match select-daily-engine.py).
RUNTIME_PATH_PREFIXES = (
    "server/src/",
    "server/native/",
    "server/scripts/native/",
    "server/scripts/legacy-",
    "server/release-evidence/",
    "server/tsconfig",
    "supabase/migrations/",
)

RUNTIME_PATH_EXACT = frozenset(
    {
        "server/Dockerfile",
        "server/.dockerignore",
        "server/package.json",
        "server/package-lock.json",
        "server/scripts/build-public-hist215-native.mjs",
    }
)


def is_runtime_build_or_migration_path(path: str) -> bool:
    norm = path
    while norm.startswith("./"):
        norm = norm[2:]
    if norm in RUNTIME_PATH_EXACT:
        return True
    return any(norm.startswith(prefix) for prefix in RUNTIME_PATH_PREFIXES)


def _fail_closed(
    full_seconds: int, reason: str, base: str, head: str
) -> dict[str, Any]:
    return {
        "seconds": full_seconds,
        "reason": reason,
        "base": base,
        "head": head,
        "runtime_files": [],
        "total_changed_files": None,
    }


def _git(repo: Path, *args: str, binary: bool = False) -> subprocess.CompletedProcess[Any]:
    return subprocess.run(
        ["git", "-C", str(repo), "--no-replace-objects", *args],
        capture_output=True,
        text=not binary,
        timeout=30,
    )


def compute_soak_duration(
    repo: str | Path,
    base: str,
    head: str,
    *,
    full_seconds: int = 900,
    control_only_seconds: int = 300,
) -> dict[str, Any]:
    safe_full = full_seconds if isinstance(full_seconds, int) and full_seconds > 0 else 900
    if not isinstance(control_only_seconds, int) or control_only_seconds <= 0 or control_only_seconds > safe_full:
        return _fail_closed(safe_full, "fail_closed_invalid_duration", str(base), str(head))

    if not isinstance(base, str) or not isinstance(head, str):
        return _fail_closed(safe_full, "fail_closed_invalid_sha", str(base), str(head))
    if not SHA_RE.fullmatch(base) or not SHA_RE.fullmatch(head):
        return _fail_closed(safe_full, "fail_closed_invalid_sha", base, head)

    repo_path = Path(repo)
    if not repo_path.exists():
        return _fail_closed(safe_full, "fail_closed_repo_missing", base, head)

    try:
        for label, sha in (("base", base), ("head", head)):
            check = _git(repo_path, "cat-file", "-e", f"{sha}^{{commit}}")
            if check.returncode != 0:
                return _fail_closed(safe_full, f"fail_closed_missing_{label}_commit", base, head)

        anc = _git(repo_path, "merge-base", "--is-ancestor", base, head)
        if anc.returncode != 0:
            return _fail_closed(safe_full, "fail_closed_not_ancestor", base, head)

        diff = _git(repo_path, "diff", "--no-renames", "--name-only", "-z", f"{base}..{head}", binary=True)
        if diff.returncode != 0:
            return _fail_closed(safe_full, "fail_closed_git_diff_error", base, head)
    except (OSError, subprocess.SubprocessError):
        return _fail_closed(safe_full, "fail_closed_git_exception", base, head)

    raw_bytes: bytes = diff.stdout or b""
    changed_files = [
        entry.decode("utf-8", "surrogateescape")
        for entry in raw_bytes.split(b"\x00")
        if entry
    ]
    runtime_files = [p for p in changed_files if is_runtime_build_or_migration_path(p)]

    if runtime_files:
        return {
            "seconds": safe_full,
            "reason": "server_runtime_changed",
            "base": base,
            "head": head,
            "runtime_files": runtime_files,
            "total_changed_files": len(changed_files),
        }

    return {
        "seconds": control_only_seconds,
        "reason": "zero_server_runtime_diff",
        "base": base,
        "head": head,
        "runtime_files": [],
        "total_changed_files": len(changed_files),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=".", help="Path to git repository")
    parser.add_argument("--base", required=True, help="Serving base 40-hex commit SHA")
    parser.add_argument("--head", required=True, help="Candidate target 40-hex commit SHA")
    parser.add_argument("--full-seconds", type=int, default=900, help="Full soak duration (default: 900)")
    parser.add_argument(
        "--control-only-seconds",
        type=int,
        default=300,
        help="Control-only zero-runtime-diff soak duration (default: 300)",
    )
    parser.add_argument(
        "--format",
        choices=("seconds", "json", "env"),
        default="seconds",
        help="Output format: seconds (default bare int), json, or env",
    )
    args = parser.parse_args(argv)
    res = compute_soak_duration(
        args.repo,
        args.base,
        args.head,
        full_seconds=args.full_seconds,
        control_only_seconds=args.control_only_seconds,
    )
    if args.format == "seconds":
        print(res["seconds"])
    elif args.format == "env":
        print(f"soak_seconds={res['seconds']}")
        print(f"reason={res['reason']}")
    else:
        print(json.dumps(res))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
