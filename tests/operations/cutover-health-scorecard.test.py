#!/usr/bin/env python3
"""Unit tests for scripts/ops/cutover-health-scorecard.py."""
from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "ops" / "cutover-health-scorecard.py"

SPEC = importlib.util.spec_from_file_location("cutover_health_scorecard", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
scorecard_mod = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(scorecard_mod)

NOW = datetime(2026, 12, 6, 12, 0, 0, tzinfo=timezone.utc)


def _cutover_run(
    *,
    created_at: str,
    started_at: str | None = None,
    updated_at: str | None = None,
    conclusion: str = "success",
    status: str = "completed",
    title: str = "Engine Release abc123",
    **extra,
) -> dict:
    run = {
        "path": ".github/workflows/auto-deploy-hetzner.yml",
        "name": "Auto-Deploy Hetzner Engine (on server/ changes)",
        "display_title": title,
        "status": status,
        "conclusion": conclusion,
        "created_at": created_at,
        "run_started_at": started_at or created_at,
        "updated_at": updated_at or created_at,
    }
    run.update(extra)
    return run


def _backup_run(
    *,
    created_at: str,
    started_at: str | None = None,
    updated_at: str | None = None,
    conclusion: str = "success",
    status: str = "completed",
    **extra,
) -> dict:
    run = {
        "path": ".github/workflows/backup-engine.yml",
        "name": "Backup Engine (Clone, Stage, Certify)",
        "status": status,
        "conclusion": conclusion,
        "created_at": created_at,
        "run_started_at": started_at or created_at,
        "updated_at": updated_at or created_at,
    }
    run.update(extra)
    return run


class CutoverHealthScorecardTests(unittest.TestCase):
    def test_empty_window_returns_zero_counts_and_none_rates(self) -> None:
        result = scorecard_mod.compute_scorecard({"workflow_runs": []}, days=7, now=NOW)
        self.assertEqual(result["cutover"]["total"], 0)
        self.assertEqual(result["cutover"]["sealed"], 0)
        self.assertEqual(result["cutover"]["skipped"], 0)
        self.assertEqual(result["cutover"]["failed"], 0)
        self.assertIsNone(result["cutover"]["seal_rate"])
        self.assertIsNone(result["cutover"]["seal_rate_excluding_skipped"])
        self.assertEqual(result["cutover"]["failure_causes"], {})
        self.assertEqual(result["cutover"]["duration"]["count"], 0)
        self.assertIsNone(result["cutover"]["duration"]["median_seconds"])
        self.assertIsNone(result["cutover"]["duration"]["p90_seconds"])
        self.assertEqual(result["backup"]["total"], 0)
        self.assertIsNone(result["backup"]["duration"]["median_seconds"])
        self.assertEqual(result["malformed_timestamps"], 0)

        md = scorecard_mod.render_markdown(result)
        self.assertIn("N/A", md)
        self.assertIn("- None", md)

    def test_sealed_skipped_failed_window_filtering_and_failure_causes(self) -> None:
        runs = [
            # Sealed cutovers inside 7-day window
            _cutover_run(
                created_at="2026-12-05T10:00:00Z",
                started_at="2026-12-05T10:00:00Z",
                updated_at="2026-12-05T10:05:00Z",  # 300s
                conclusion="success",
            ),
            _cutover_run(
                created_at="2026-12-04T10:00:00Z",
                started_at="2026-12-04T10:00:00Z",
                updated_at="2026-12-04T10:07:00Z",  # 420s
                conclusion="success",
            ),
            # Skipped cutover (e.g. conclusion=skipped or outcome=kept_serving)
            _cutover_run(
                created_at="2026-12-03T10:00:00Z",
                conclusion="skipped",
            ),
            _cutover_run(
                created_at="2026-12-02T10:00:00Z",
                conclusion="success",
                outcome="kept_serving",
            ),
            # Failed cutovers with structured exit stage/error and fallback conclusion
            _cutover_run(
                created_at="2026-12-01T10:00:00Z",
                started_at="2026-12-01T10:00:00Z",
                updated_at="2026-12-01T10:10:00Z",  # 600s
                conclusion="failure",
                exit_stage="engine-doors",
                exit_error="missing certified image",
            ),
            _cutover_run(
                created_at="2026-12-01T04:00:00Z",
                started_at="2026-12-01T04:00:00Z",
                updated_at="2026-12-01T04:04:00Z",  # 240s
                conclusion="timed_out",
            ),
            # Non-cutover dispatch (must be excluded from seal rate)
            _cutover_run(
                created_at="2026-12-05T08:00:00Z",
                title="Private Horse Fleet Observation deadbeef",
                conclusion="success",
            ),
            # In-progress run (tracked separately, excluded from seal rate)
            _cutover_run(
                created_at="2026-12-06T11:55:00Z",
                status="in_progress",
                conclusion=None,
            ),
            # Outside 7-day window (must be ignored)
            _cutover_run(
                created_at="2026-11-28T10:00:00Z",
                conclusion="failure",
                failure_cause="old failure",
            ),
        ]

        result = scorecard_mod.compute_scorecard(runs, days=7, now=NOW)
        cut = result["cutover"]
        self.assertEqual(cut["sealed"], 2)
        self.assertEqual(cut["skipped"], 2)
        self.assertEqual(cut["failed"], 2)
        self.assertEqual(cut["total"], 6)
        self.assertEqual(cut["in_progress"], 1)
        self.assertEqual(cut["non_cutover_excluded"], 1)
        self.assertAlmostEqual(cut["seal_rate"], 2 / 6, places=4)
        self.assertAlmostEqual(cut["seal_rate_excluding_skipped"], 0.5, places=4)
        self.assertEqual(
            cut["failure_causes"],
            {
                "engine-doors: missing certified image": 1,
                "timed_out": 1,
            },
        )
        # Durations: [240, 300, 420, 600] -> median = 360.0, p90 = 420 + 0.7*(600-420) = 546.0
        self.assertEqual(cut["duration"]["count"], 4)
        self.assertEqual(cut["duration"]["median_seconds"], 360.0)
        self.assertEqual(cut["duration"]["median_minutes"], 6.0)
        self.assertEqual(cut["duration"]["p90_seconds"], 546.0)
        self.assertEqual(cut["duration"]["p90_minutes"], 9.1)

    def test_median_and_p90_math_for_backup_certification_runs(self) -> None:
        # 10 backup runs with durations 1000..1900s (step 100s)
        backup_runs = []
        for idx in range(10):
            dur_s = 1000 + idx * 100
            backup_runs.append(
                _backup_run(
                    created_at=f"2026-12-0{1 + (idx % 5)}T0{idx}:00:00Z",
                    duration_seconds=dur_s,
                    conclusion="success",
                )
            )
        # Add 1 skipped and 1 failed backup run (neither enters certification duration samples)
        backup_runs.append(
            _backup_run(
                created_at="2026-12-05T11:00:00Z",
                duration_seconds=15,
                conclusion="skipped",
            )
        )
        backup_runs.append(
            _backup_run(
                created_at="2026-12-05T11:30:00Z",
                duration_seconds=9999,
                conclusion="failure",
            )
        )

        result = scorecard_mod.compute_scorecard({"backup_runs": backup_runs}, days=7, now=NOW)
        bak = result["backup"]
        self.assertEqual(bak["succeeded"], 10)
        self.assertEqual(bak["skipped"], 1)
        self.assertEqual(bak["failed"], 1)
        self.assertEqual(bak["total"], 12)
        # For [1000, 1100, ..., 1900]: median = 1450.0, p90 at rank 0.9*9 = 8.1 -> 1810.0
        self.assertEqual(bak["duration"]["count"], 10)
        self.assertEqual(bak["duration"]["median_seconds"], 1450.0)
        self.assertEqual(bak["duration"]["median_minutes"], 24.17)
        self.assertEqual(bak["duration"]["p90_seconds"], 1810.0)
        self.assertEqual(bak["duration"]["p90_minutes"], 30.17)

    def test_malformed_and_negative_timestamps_never_crash(self) -> None:
        runs = [
            # Malformed created_at -> skipped and counted
            _cutover_run(created_at="not-a-timestamp", conclusion="success"),
            # Naive timestamp lacking timezone -> skipped and counted
            _cutover_run(created_at="2026-12-05T10:00:00", conclusion="success"),
            # Valid created_at, negative duration (updated_at < started_at)
            _cutover_run(
                created_at="2026-12-05T10:00:00Z",
                started_at="2026-12-05T10:05:00Z",
                updated_at="2026-12-05T10:02:00Z",
                conclusion="success",
            ),
            # Valid created_at, malformed updated_at on backup run
            _backup_run(
                created_at="2026-12-05T10:00:00Z",
                started_at="2026-12-05T10:00:00Z",
                updated_at="invalid-end",
                conclusion="success",
            ),
            # Valid single backup run
            _backup_run(
                created_at="2026-12-05T11:00:00Z",
                started_at="2026-12-05T11:00:00Z",
                updated_at="2026-12-05T11:30:00Z",  # 1800s
                conclusion="success",
            ),
        ]
        result = scorecard_mod.compute_scorecard(runs, days=7, now=NOW)
        self.assertEqual(result["malformed_timestamps"], 4)
        self.assertEqual(result["cutover"]["sealed"], 1)
        self.assertEqual(result["cutover"]["duration"]["count"], 0)
        self.assertEqual(result["backup"]["succeeded"], 2)
        self.assertEqual(result["backup"]["duration"]["count"], 1)
        self.assertEqual(result["backup"]["duration"]["median_seconds"], 1800.0)
        self.assertEqual(result["backup"]["duration"]["p90_seconds"], 1800.0)

    def test_cli_json_and_markdown_output(self) -> None:
        payload = {
            "cutover_runs": [
                _cutover_run(
                    created_at="2026-12-05T09:00:00Z",
                    started_at="2026-12-05T09:00:00Z",
                    updated_at="2026-12-05T09:06:00Z",
                    conclusion="success",
                ),
                _cutover_run(
                    created_at="2026-12-04T09:00:00Z",
                    started_at="2026-12-04T09:00:00Z",
                    updated_at="2026-12-04T09:03:00Z",
                    conclusion="failure",
                    failure_cause="canary health check failed",
                ),
            ],
            "backup_runs": [
                _backup_run(
                    created_at="2026-12-05T01:00:00Z",
                    started_at="2026-12-05T01:00:00Z",
                    updated_at="2026-12-05T01:45:00Z",
                    conclusion="success",
                ),
            ],
        }
        with tempfile.TemporaryDirectory() as tmp:
            fixture = Path(tmp) / "runs.json"
            fixture.write_text(json.dumps(payload), encoding="utf-8")

            json_proc = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "--runs-json",
                    str(fixture),
                    "--days",
                    "7",
                    "--now",
                    "2026-12-06T12:00:00Z",
                    "--json",
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            parsed = json.loads(json_proc.stdout)
            self.assertEqual(parsed["cutover"]["sealed"], 1)
            self.assertEqual(parsed["cutover"]["failed"], 1)
            self.assertEqual(parsed["cutover"]["seal_rate"], 0.5)
            self.assertEqual(parsed["cutover"]["failure_causes"], {"canary health check failed": 1})
            self.assertEqual(parsed["backup"]["duration"]["median_minutes"], 45.0)

            md_proc = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "--runs-json",
                    str(fixture),
                    "--days",
                    "7",
                    "--now",
                    "2026-12-06T12:00:00Z",
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertIn("# Rolling 7-Day Cutover Health Scorecard", md_proc.stdout)
            self.assertIn("50.0%", md_proc.stdout)
            self.assertIn("canary health check failed", md_proc.stdout)
            self.assertIn("45.00m", md_proc.stdout)


if __name__ == "__main__":
    unittest.main()
