#!/usr/bin/env python3
"""Unit and CLI tests for scripts/release/post-cutover-baseline-diff.py."""
from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "release" / "post-cutover-baseline-diff.py"


def load_module():
    spec = importlib.util.spec_from_file_location("post_cutover_baseline_diff", SCRIPT)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


MOD = load_module()


def healthy_snapshot(**overrides):
    snap = {
        "releaseSha": "a" * 40,
        "engineStartedAt": "2026-11-28T09:45:00.000Z",
        "liveness": "ok",
        "stalledTableCount": 0,
        "blockedSettlementCount": 0,
        "tournamentManagersQuarantined": 0,
        "settlementStatus": "ok",
        "wholeFleetStalled": False,
        "memory": {"rssMb": 1200},
        "eventLoopDelay": {"p50Ms": 4.2, "p95Ms": 18.0, "p99Ms": 30.0, "maxMs": 60.0},
        "liveHorseDecision": {"phase": "ready", "lastComputeMs": 20.0},
        "dealRate": {"tablesExpectedDealing": 100, "handsInWindow": 400},
    }
    snap.update(overrides)
    return snap


class PostCutoverBaselineDiffTest(unittest.TestCase):
    def test_healthy_snapshots_exit_zero_and_zero_em_dashes(self):
        pre = healthy_snapshot(releaseSha="a" * 40)
        post = healthy_snapshot(
            releaseSha="b" * 40,
            memory={"rssMb": 1320},  # +10% (<=25%)
            eventLoopDelay={"p99Ms": 36.0},  # +20% (<=30%)
            liveHorseDecision={"phase": "ready", "lastComputeMs": 25.0},  # +25% (<=35%)
            dealRate={"tablesExpectedDealing": 80, "handsInWindow": 300},  # 3.75 vs 4.0 (-6.25%)
        )
        receipt = MOD.compare_snapshots(pre, post)
        self.assertEqual(receipt["exitCode"], 0)
        self.assertEqual(receipt["verdict"], "healthy")
        self.assertEqual(receipt["breaches"], [])
        self.assertEqual(receipt["warnings"], [])
        self.assertNotIn("\u2014", receipt["markdownSummary"])
        self.assertNotIn("\u2013", receipt["markdownSummary"])

    def test_every_hard_slo_breach_returns_exit_one(self):
        cases = [
            {"liveness": "degraded"},
            {"liveness": "dead"},
            {"stalledTableCount": 1},
            {"blockedSettlementCount": 2},
            {"tournamentManagersQuarantined": 1},
            {"settlementStatus": "blocked"},
            {"wholeFleetStalled": True},
        ]
        pre = healthy_snapshot()
        for override in cases:
            with self.subTest(override=override):
                post = healthy_snapshot(**override)
                receipt = MOD.compare_snapshots(pre, post)
                self.assertEqual(receipt["exitCode"], 1)
                self.assertEqual(receipt["verdict"], "breach")
                self.assertEqual(len(receipt["breaches"]), 1)

    def test_relative_regressions_trigger_exit_two_warnings(self):
        pre = healthy_snapshot()

        # RSS growth > 25%
        r_rss = MOD.compare_snapshots(pre, healthy_snapshot(memory={"rssMb": 1600}))
        self.assertEqual(r_rss["exitCode"], 2)
        self.assertEqual(r_rss["verdict"], "warning")
        self.assertTrue(any("memory.rssMb" in w for w in r_rss["warnings"]))

        # Event-loop p99 > 30%
        r_el = MOD.compare_snapshots(pre, healthy_snapshot(eventLoopDelay={"p99Ms": 45.0}))
        self.assertEqual(r_el["exitCode"], 2)
        self.assertTrue(any("eventLoopDelay.p99Ms" in w for w in r_el["warnings"]))

        # liveHorseDecision.lastComputeMs > 35%
        r_hd = MOD.compare_snapshots(
            pre, healthy_snapshot(liveHorseDecision={"phase": "ready", "lastComputeMs": 30.0})
        )
        self.assertEqual(r_hd["exitCode"], 2)
        self.assertTrue(any("liveHorseDecision.lastComputeMs" in w for w in r_hd["warnings"]))

        # Deal-rate adjusted for tablesExpectedDealing drop > 25%
        # pre: 400 / 100 = 4.0 hands/table; post: 200 / 100 = 2.0 hands/table (-50%)
        r_dr = MOD.compare_snapshots(
            pre, healthy_snapshot(dealRate={"tablesExpectedDealing": 100, "handsInWindow": 200})
        )
        self.assertEqual(r_dr["exitCode"], 2)
        self.assertTrue(any("dealRate.handsPerTable" in w for w in r_dr["warnings"]))

    def test_deal_rate_adjusts_for_smaller_fleet_without_false_alarm(self):
        # pre: 400 hands / 100 tables = 4.0 hands/table
        # post: 200 hands / 50 tables = 4.0 hands/table (0% drop despite 50% fewer total hands)
        pre = healthy_snapshot(dealRate={"tablesExpectedDealing": 100, "handsInWindow": 400})
        post = healthy_snapshot(dealRate={"tablesExpectedDealing": 50, "handsInWindow": 200})
        receipt = MOD.compare_snapshots(pre, post)
        self.assertEqual(receipt["exitCode"], 0)

    def test_floors_prevent_noise_on_small_values(self):
        pre = healthy_snapshot(
            memory={"rssMb": 100},
            eventLoopDelay={"p99Ms": 2.0},
            liveHorseDecision={"lastComputeMs": 1.0},
        )
        post = healthy_snapshot(
            memory={"rssMb": 190},  # <= 200MB floor
            eventLoopDelay={"p99Ms": 12.0},  # <= 15ms floor
            liveHorseDecision={"lastComputeMs": 9.0},  # <= 10ms floor
        )
        receipt = MOD.compare_snapshots(pre, post)
        self.assertEqual(receipt["exitCode"], 0)

    def test_hard_slo_breach_takes_precedence_over_warning(self):
        pre = healthy_snapshot()
        post = healthy_snapshot(stalledTableCount=1, memory={"rssMb": 2500})
        receipt = MOD.compare_snapshots(pre, post)
        self.assertEqual(receipt["exitCode"], 1)
        self.assertEqual(receipt["verdict"], "breach")
        self.assertTrue(receipt["breaches"])
        self.assertTrue(receipt["warnings"])

    def test_cli_unreadable_and_malformed_inputs_exit_three(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            good = root / "good.json"
            bad_json = root / "bad.json"
            empty = root / "empty.json"
            missing_slo = root / "missing_slo.json"
            wrong_type = root / "wrong_type.json"
            json_out = root / "receipt.json"
            md_out = root / "summary.md"

            good.write_text(json.dumps(healthy_snapshot()), encoding="utf-8")
            bad_json.write_text('{"liveness": "ok",', encoding="utf-8")
            empty.write_text("", encoding="utf-8")
            incomplete = healthy_snapshot()
            del incomplete["wholeFleetStalled"]
            missing_slo.write_text(json.dumps(incomplete), encoding="utf-8")
            wrong_type.write_text(
                json.dumps(healthy_snapshot(stalledTableCount="0")), encoding="utf-8"
            )

            for bad_path in (root / "does-not-exist.json", bad_json, empty, missing_slo, wrong_type):
                with self.subTest(bad_path=bad_path.name):
                    proc = subprocess.run(
                        [sys.executable, "-B", str(SCRIPT), "--pre", str(good), "--post", str(bad_path)],
                        capture_output=True,
                        text=True,
                    )
                    self.assertEqual(proc.returncode, 3, proc.stdout + proc.stderr)
                    payload = json.loads(proc.stdout)
                    self.assertEqual(payload["verdict"], "unreadable")

            # Verify CLI writes JSON and Markdown output files cleanly on healthy run
            proc = subprocess.run(
                [
                    sys.executable,
                    "-B",
                    str(SCRIPT),
                    "--pre",
                    str(good),
                    "--post",
                    str(good),
                    "--json-out",
                    str(json_out),
                    "--markdown-out",
                    str(md_out),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
            self.assertTrue(json_out.exists())
            self.assertTrue(md_out.exists())
            md_text = md_out.read_text(encoding="utf-8")
            self.assertIn("Post-Cutover Baseline Diff: HEALTHY", md_text)
            self.assertNotIn("\u2014", md_text)

    def test_exit_three_writes_markdown_out_even_under_default_json_format(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            good = root / "good.json"
            bad = root / "bad.json"
            json_out = root / "err.json"
            md_out = root / "err.md"
            good.write_text(json.dumps(healthy_snapshot()), encoding="utf-8")
            bad.write_text("{not-json", encoding="utf-8")

            proc = subprocess.run(
                [
                    sys.executable,
                    "-B",
                    str(SCRIPT),
                    "--pre",
                    str(good),
                    "--post",
                    str(bad),
                    "--json-out",
                    str(json_out),
                    "--markdown-out",
                    str(md_out),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, 3, proc.stdout + proc.stderr)
            self.assertEqual(json.loads(proc.stdout)["verdict"], "unreadable")
            self.assertTrue(json_out.exists())
            self.assertTrue(md_out.exists(), "--markdown-out must be written on exit 3 even with default --format json")
            self.assertIn("UNREADABLE", md_out.read_text(encoding="utf-8"))

    def test_zero_floor_and_zero_baseline_and_invalid_cli_floors_never_crash(self):
        pre = healthy_snapshot(memory={"rssMb": 0}, dealRate={"tablesExpectedDealing": 0, "handsInWindow": 0})
        post = healthy_snapshot(memory={"rssMb": 50}, dealRate={"tablesExpectedDealing": 0, "handsInWindow": 0})
        receipt = MOD.compare_snapshots(pre, post, rss_floor_mb=0.0)
        self.assertEqual(receipt["exitCode"], 2)
        self.assertEqual(receipt["verdict"], "warning")
        rss_reg = next(r for r in receipt["regressions"] if r["name"] == "memory.rssMb")
        self.assertTrue(rss_reg["regressed"])
        self.assertEqual(rss_reg["status"], "regressed")

        # Invalid CLI parameters (min-tables-for-deal-rate <= 0, negative or NaN floor) fail closed with InputError / exit 3
        with self.assertRaises(MOD.InputError):
            MOD.compare_snapshots(pre, post, min_tables_for_deal_rate=0)
        with self.assertRaises(MOD.InputError):
            MOD.compare_snapshots(pre, post, rss_floor_mb=-1.0)
        with self.assertRaises(MOD.InputError):
            MOD.compare_snapshots(pre, post, event_loop_p99_pct=float("nan"))

    def test_null_primary_metric_falls_back_to_secondary_fields(self):
        pre = healthy_snapshot(
            memory={"rssMb": None, "rssBytes": 1_000_000_000},
            eventLoopDelay={"p99Ms": None},
            mainEventLoopGovernor={"p99Ms": 20.0},
        )
        post = healthy_snapshot(
            memory={"rssMb": None, "rssBytes": 1_500_000_000},  # +50% (> 25%)
            eventLoopDelay={"p99Ms": None},
            mainEventLoopGovernor={"p99Ms": 40.0},  # +100% (> 30%)
        )
        receipt = MOD.compare_snapshots(pre, post)
        self.assertEqual(receipt["exitCode"], 2)
        rss_reg = next(r for r in receipt["regressions"] if r["name"] == "memory.rssMb")
        el_reg = next(r for r in receipt["regressions"] if r["name"] == "eventLoopDelay.p99Ms")
        self.assertEqual(rss_reg["pre"], 1000.0)
        self.assertEqual(rss_reg["post"], 1500.0)
        self.assertTrue(rss_reg["regressed"])
        self.assertEqual(el_reg["pre"], 20.0)
        self.assertEqual(el_reg["post"], 40.0)
        self.assertTrue(el_reg["regressed"])

    def test_warmup_mode_defers_jit_and_deal_rate_but_enforces_hard_slos_and_rss(self):
        pre = healthy_snapshot()
        post_cold = healthy_snapshot(
            eventLoopDelay={"p99Ms": 95.0},        # +400% cold JIT spike
            liveHorseDecision={"lastComputeMs": 120.0},  # +566% cold JIT spike
            dealRate={"tablesExpectedDealing": 10, "handsInWindow": 5},  # -97.5% empty window at :03
        )

        # Steady-state (default) MUST flag all 3 and exit 2, recording mode="steady_state".
        steady = MOD.compare_snapshots(pre, post_cold)
        self.assertEqual(steady["mode"], "steady_state")
        self.assertEqual(steady["exitCode"], 2)
        self.assertEqual(steady["verdict"], "warning")
        self.assertIn("- Mode: `steady_state`", steady["markdownSummary"])
        self.assertNotIn("\u2014", steady["markdownSummary"])

        # Warmup mode MUST defer those 3 metrics as warmup_deferred (advisory only) and exit 0.
        warmup = MOD.compare_snapshots(pre, post_cold, warmup_mode=True)
        self.assertEqual(warmup["mode"], "warmup")
        self.assertEqual(warmup["exitCode"], 0)
        self.assertEqual(warmup["verdict"], "healthy")
        self.assertEqual(warmup["warnings"], [])
        self.assertIn("- Mode: `warmup`", warmup["markdownSummary"])
        self.assertNotIn("\u2014", warmup["markdownSummary"])
        by_name = {r["name"]: r for r in warmup["regressions"]}
        for deferred in ("eventLoopDelay.p99Ms", "liveHorseDecision.lastComputeMs", "dealRate.handsPerTable"):
            self.assertEqual(by_name[deferred]["status"], "warmup_deferred")
            self.assertFalse(by_name[deferred]["regressed"])
        self.assertEqual(by_name["memory.rssMb"]["status"], "ok")

        # Warmup mode MUST still enforce memory.rssMb strictly (exit 2 on RSS regression).
        post_rss_bad = healthy_snapshot(
            memory={"rssMb": 1600.0},              # +33.3% (> 25% above 1200MB baseline)
            eventLoopDelay={"p99Ms": 95.0},
            liveHorseDecision={"lastComputeMs": 120.0},
            dealRate={"tablesExpectedDealing": 10, "handsInWindow": 5},
        )
        rss_warmup = MOD.compare_snapshots(pre, post_rss_bad, warmup_mode=True)
        self.assertEqual(rss_warmup["mode"], "warmup")
        self.assertEqual(rss_warmup["exitCode"], 2)
        self.assertEqual(rss_warmup["verdict"], "warning")
        self.assertEqual(len(rss_warmup["warnings"]), 1)
        self.assertIn("memory.rssMb", rss_warmup["warnings"][0])

        # Warmup mode MUST still enforce ALL 6 hard SLOs strictly (exit 1 on any breach).
        for bad_override in (
            {"liveness": "degraded"},
            {"stalledTableCount": 1},
            {"blockedSettlementCount": 1},
            {"tournamentManagersQuarantined": 1},
            {"settlementStatus": "degraded"},
            {"wholeFleetStalled": True},
        ):
            breach = MOD.compare_snapshots(pre, healthy_snapshot(**bad_override), warmup_mode=True)
            self.assertEqual(breach["mode"], "warmup")
            self.assertEqual(breach["exitCode"], 1, f"expected hard SLO breach for {bad_override}")
            self.assertEqual(breach["verdict"], "breach")

        # CLI --warmup-mode flag end-to-end check.
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            pre_path = root / "pre.json"
            post_path = root / "post.json"
            pre_path.write_text(json.dumps(pre), encoding="utf-8")
            post_path.write_text(json.dumps(post_cold), encoding="utf-8")
            proc = subprocess.run(
                [sys.executable, "-B", str(SCRIPT), "--pre", str(pre_path), "--post", str(post_path), "--warmup-mode"],
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
            parsed = json.loads(proc.stdout)
            self.assertEqual(parsed["mode"], "warmup")
            self.assertEqual(parsed["verdict"], "healthy")

    def test_event_db_bulkhead_park_timeouts_delta_flags_spike_and_handles_missing_cleanly(self):
        # Missing in both snapshots -> unavailable, exit 0 in steady-state AND warmup mode.
        missing_steady = MOD.compare_snapshots(healthy_snapshot(), healthy_snapshot())
        self.assertEqual(missing_steady["exitCode"], 0)
        bulkhead_reg = next(
            r for r in missing_steady["regressions"] if r["name"] == "eventDbBulkhead.parkTimeoutsTotal"
        )
        self.assertEqual(bulkhead_reg["status"], "unavailable")
        self.assertFalse(bulkhead_reg["regressed"])

        missing_warmup = MOD.compare_snapshots(healthy_snapshot(), healthy_snapshot(), warmup_mode=True)
        self.assertEqual(missing_warmup["exitCode"], 0)
        bulkhead_warmup = next(
            r for r in missing_warmup["regressions"] if r["name"] == "eventDbBulkhead.parkTimeoutsTotal"
        )
        self.assertEqual(bulkhead_warmup["status"], "unavailable")

        # Within default threshold (delta = +2 <= 2) -> ok, exit 0.
        ok_receipt = MOD.compare_snapshots(
            healthy_snapshot(eventDbBulkhead={"parkTimeoutsTotal": 1}),
            healthy_snapshot(eventDbBulkhead={"parkTimeoutsTotal": 3}),
        )
        self.assertEqual(ok_receipt["exitCode"], 0)
        ok_reg = next(
            r for r in ok_receipt["regressions"] if r["name"] == "eventDbBulkhead.parkTimeoutsTotal"
        )
        self.assertEqual(ok_reg["delta"], 2)
        self.assertEqual(ok_reg["thresholdDelta"], 2)
        self.assertEqual(ok_reg["status"], "ok")
        self.assertFalse(ok_reg["regressed"])

        # Spike above default threshold (delta = +3 > 2) -> warning, exit 2.
        spike_receipt = MOD.compare_snapshots(
            healthy_snapshot(eventDbBulkhead={"parkTimeoutsTotal": 0}),
            healthy_snapshot(eventDbBulkhead={"parkTimeoutsTotal": 3}),
        )
        self.assertEqual(spike_receipt["exitCode"], 2)
        self.assertEqual(spike_receipt["verdict"], "warning")
        self.assertTrue(any("eventDbBulkhead.parkTimeoutsTotal" in w for w in spike_receipt["warnings"]))
        spike_reg = next(
            r for r in spike_receipt["regressions"] if r["name"] == "eventDbBulkhead.parkTimeoutsTotal"
        )
        self.assertEqual(spike_reg["delta"], 3)
        self.assertEqual(spike_reg["status"], "regressed")
        self.assertTrue(spike_reg["regressed"])
        self.assertIn("eventDbBulkhead.parkTimeoutsTotal", spike_receipt["markdownSummary"])
        self.assertNotIn("\u2014", spike_receipt["markdownSummary"])

        # Warmup mode still reports delta cleanly and flags regression on spike.
        warmup_spike = MOD.compare_snapshots(
            healthy_snapshot(eventDbBulkhead={"parkTimeoutsTotal": 0}),
            healthy_snapshot(eventDbBulkhead={"parkTimeoutsTotal": 4}),
            warmup_mode=True,
        )
        self.assertEqual(warmup_spike["exitCode"], 2)
        self.assertTrue(any("eventDbBulkhead.parkTimeoutsTotal" in w for w in warmup_spike["warnings"]))

        # CLI --max-park-timeout-delta override check.
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            pre_path = root / "pre.json"
            post_path = root / "post.json"
            pre_path.write_text(
                json.dumps(healthy_snapshot(eventDbBulkhead={"parkTimeoutsTotal": 1})),
                encoding="utf-8",
            )
            post_path.write_text(
                json.dumps(healthy_snapshot(eventDbBulkhead={"parkTimeoutsTotal": 5})),
                encoding="utf-8",
            )
            proc_ok = subprocess.run(
                [
                    sys.executable,
                    "-B",
                    str(SCRIPT),
                    "--pre",
                    str(pre_path),
                    "--post",
                    str(post_path),
                    "--max-park-timeout-delta",
                    "4",
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc_ok.returncode, 0, proc_ok.stdout + proc_ok.stderr)
            proc_warn = subprocess.run(
                [
                    sys.executable,
                    "-B",
                    str(SCRIPT),
                    "--pre",
                    str(pre_path),
                    "--post",
                    str(post_path),
                    "--max-park-timeout-delta",
                    "3",
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc_warn.returncode, 2, proc_warn.stdout + proc_warn.stderr)

        # Invalid bulkhead values raise InputError.
        with self.assertRaises(MOD.InputError):
            MOD.compare_snapshots(
                healthy_snapshot(),
                healthy_snapshot(eventDbBulkhead={"parkTimeoutsTotal": -1}),
            )
        with self.assertRaises(MOD.InputError):
            MOD.compare_snapshots(healthy_snapshot(), healthy_snapshot(), max_park_timeout_delta=-1)

    def test_player_experience_metrics_optional_unavailable_and_flag_regressions(self):
        # Absent optional fields -> gracefully marked unavailable, never fail closed.
        absent = MOD.compare_snapshots(healthy_snapshot(), healthy_snapshot())
        self.assertEqual(absent["exitCode"], 0)
        self.assertIn("playerExperience", absent)
        pe_by_name = {m["name"]: m for m in absent["playerExperience"]}
        self.assertEqual(
            set(pe_by_name.keys()),
            {
                "playerExperience.reconnectP95Ms",
                "playerExperience.firstHandAfterThawMs",
                "playerExperience.wsDisconnectRatePct",
            },
        )
        for metric in pe_by_name.values():
            self.assertEqual(metric["status"], "unavailable")
            self.assertFalse(metric["regressed"])
        self.assertIn("### Player-Experience Cutover Metrics", absent["markdownSummary"])
        self.assertNotIn("\u2014", absent["markdownSummary"])

        # Fallback field paths (reconnectLatency.p95Ms, maintenance.firstHandAfterThawMs, websocket.disconnectRatePct)
        # healthy values -> exit 0.
        pre_fb = healthy_snapshot(
            reconnectLatency={"p95Ms": 420.0},
            maintenance={"firstHandAfterThawMs": 2200.0},
            websocket={"disconnectRatePct": 0.4},
        )
        post_fb = healthy_snapshot(
            reconnectLatency={"p95Ms": 480.0},
            maintenance={"firstHandAfterThawMs": 2600.0},
            websocket={"disconnectRatePct": 0.6},
        )
        ok_fb = MOD.compare_snapshots(pre_fb, post_fb)
        self.assertEqual(ok_fb["exitCode"], 0)
        self.assertEqual(ok_fb["warnings"], [])
        fb_by_name = {m["name"]: m for m in ok_fb["playerExperience"]}
        self.assertEqual(fb_by_name["playerExperience.reconnectP95Ms"]["post"], 480.0)
        self.assertEqual(fb_by_name["playerExperience.firstHandAfterThawMs"]["post"], 2600.0)
        self.assertEqual(fb_by_name["playerExperience.wsDisconnectRatePct"]["post"], 0.6)

        # Primary playerExperience.* fields regressed -> exit 2 warning!
        pre_pe = healthy_snapshot(
            playerExperience={
                "reconnectP95Ms": 400.0,
                "firstHandAfterThawMs": 2500.0,
                "wsDisconnectRatePct": 0.5,
            }
        )
        post_pe_bad = healthy_snapshot(
            playerExperience={
                "reconnectP95Ms": 1200.0,         # +200% above 250ms floor
                "firstHandAfterThawMs": 14500.0,  # exceeds ceiling & growth
                "wsDisconnectRatePct": 6.5,       # exceeds ceiling & growth
            }
        )
        bad_pe = MOD.compare_snapshots(pre_pe, post_pe_bad)
        self.assertEqual(bad_pe["exitCode"], 2)
        self.assertEqual(bad_pe["verdict"], "warning")
        for expected_name in (
            "playerExperience.reconnectP95Ms",
            "playerExperience.firstHandAfterThawMs",
            "playerExperience.wsDisconnectRatePct",
        ):
            self.assertTrue(
                any(expected_name in w for w in bad_pe["warnings"]),
                f"expected warning for {expected_name}, got {bad_pe['warnings']}",
            )

        # Post-only firstHandAfterThawMs above ceiling when pre is absent -> still flags warning!
        post_only_slow_thaw = MOD.compare_snapshots(
            healthy_snapshot(),
            healthy_snapshot(maintenance={"firstHandAfterThawMs": 15000.0}),
        )
        self.assertEqual(post_only_slow_thaw["exitCode"], 2)
        self.assertTrue(
            any("playerExperience.firstHandAfterThawMs" in w for w in post_only_slow_thaw["warnings"])
        )

        # Malformed playerExperience value raises InputError.
        with self.assertRaises(MOD.InputError):
            MOD.compare_snapshots(
                healthy_snapshot(),
                healthy_snapshot(playerExperience={"reconnectP95Ms": -5}),
            )

    def test_park_timeouts_restart_aware_and_pre_missing_never_hide_post_cutover_regressions(self):
        # Process restarted across cutover (pre=20 on old process, post=5 on new process):
        # Naive subtraction would compute 5 - 20 = -15 <= 2 (false OK!).
        # Restart-aware evaluation MUST evaluate post=5 directly (> 2) -> regressed=True!
        for restart_override in (
            {"instanceId": "new-instance-2"},
            {"pid": 99999},
            {"releaseSha": "b" * 40},
            {"engineStartedAt": "2026-11-28T10:01:00.000Z"},
            {"uptime": 900},
        ):
            with self.subTest(restart_override=restart_override):
                pre = healthy_snapshot(
                    instanceId="old-instance-1",
                    pid=11111,
                    uptime=43200,
                    eventDbBulkhead={"parkTimeoutsTotal": 20},
                )
                post_kwargs = {
                    "instanceId": "old-instance-1",
                    "pid": 11111,
                    "uptime": 43200,
                    "eventDbBulkhead": {"parkTimeoutsTotal": 5},
                }
                post_kwargs.update(restart_override)
                post = healthy_snapshot(**post_kwargs)
                receipt = MOD.compare_snapshots(pre, post)
                self.assertEqual(receipt["exitCode"], 2)
                self.assertEqual(receipt["verdict"], "warning")
                reg = next(
                    r for r in receipt["regressions"] if r["name"] == "eventDbBulkhead.parkTimeoutsTotal"
                )
                self.assertTrue(reg["regressed"])
                self.assertEqual(reg["status"], "regressed")
                self.assertEqual(reg["evaluationMode"], "post_restart_absolute")
                self.assertEqual(reg["delta"], 5)

        # Restart with post=2 (<= default max_delta 2) -> OK!
        restarted_ok = MOD.compare_snapshots(
            healthy_snapshot(instanceId="old-1", eventDbBulkhead={"parkTimeoutsTotal": 20}),
            healthy_snapshot(instanceId="new-2", eventDbBulkhead={"parkTimeoutsTotal": 2}),
        )
        self.assertEqual(restarted_ok["exitCode"], 0)
        ok_reg = next(
            r for r in restarted_ok["regressions"] if r["name"] == "eventDbBulkhead.parkTimeoutsTotal"
        )
        self.assertFalse(ok_reg["regressed"])
        self.assertEqual(ok_reg["evaluationMode"], "post_restart_absolute")
        self.assertEqual(ok_reg["delta"], 2)

        # pre_val is None while post_val=5 -> MUST flag regressed=True (never silently unavailable!)
        pre_none_bad = MOD.compare_snapshots(
            healthy_snapshot(),
            healthy_snapshot(eventDbBulkhead={"parkTimeoutsTotal": 5}),
        )
        self.assertEqual(pre_none_bad["exitCode"], 2)
        pre_none_reg = next(
            r for r in pre_none_bad["regressions"] if r["name"] == "eventDbBulkhead.parkTimeoutsTotal"
        )
        self.assertTrue(pre_none_reg["regressed"])
        self.assertEqual(pre_none_reg["status"], "regressed")
        self.assertEqual(pre_none_reg["evaluationMode"], "post_restart_absolute")

        # pre_val is None while post_val=0 -> healthy!
        pre_none_ok = MOD.compare_snapshots(
            healthy_snapshot(),
            healthy_snapshot(eventDbBulkhead={"parkTimeoutsTotal": 0}),
        )
        self.assertEqual(pre_none_ok["exitCode"], 0)

    def test_cross_contract_gameserver_produces_every_consumed_health_metric_path(self):
        game_server_src = (ROOT / "server" / "src" / "GameServer.ts").read_text(encoding="utf-8")
        pe_src = (
            ROOT / "server" / "src" / "observability" / "PlayerExperienceTelemetry.ts"
        ).read_text(encoding="utf-8")
        for path in MOD.CONSUMED_HEALTH_METRIC_PATHS:
            top = path[0]
            if top in ("blockedSettlementCount", "settlementStatus"):
                self.assertIn("settlementHealthSnapshot(", game_server_src)
            else:
                self.assertIn(top, game_server_src, f"GameServer.ts missing top-level /health producer {top}")
            if top == "playerExperience" and len(path) > 1:
                self.assertIn(path[1], pe_src, f"PlayerExperienceTelemetry.ts missing {path[1]}")

    def test_warmup_mode_defers_reconnect_and_ws_disconnect_and_exposes_pe_thresholds(self):
        pre = healthy_snapshot(
            playerExperience={
                "reconnectP95Ms": 400.0,
                "firstHandAfterThawMs": 2500.0,
                "wsDisconnectRatePct": 0.5,
            }
        )
        post_storm = healthy_snapshot(
            playerExperience={
                "reconnectP95Ms": 6200.0,      # reconnect storm at :00-:03
                "firstHandAfterThawMs": 2800.0,  # healthy
                "wsDisconnectRatePct": 7.5,    # reconnect storm at :00-:03
            }
        )
        # Steady-state flags both reconnectP95Ms and wsDisconnectRatePct.
        steady = MOD.compare_snapshots(pre, post_storm)
        self.assertEqual(steady["exitCode"], 2)
        self.assertEqual(steady["verdict"], "warning")
        self.assertTrue(any("playerExperience.reconnectP95Ms" in w for w in steady["warnings"]))
        self.assertTrue(any("playerExperience.wsDisconnectRatePct" in w for w in steady["warnings"]))

        # Warmup mode defers reconnectP95Ms & wsDisconnectRatePct -> healthy (exit 0).
        warmup = MOD.compare_snapshots(pre, post_storm, warmup_mode=True)
        self.assertEqual(warmup["exitCode"], 0)
        self.assertEqual(warmup["verdict"], "healthy")
        self.assertEqual(warmup["warnings"], [])
        pe_by_name = {m["name"]: m for m in warmup["playerExperience"]}
        self.assertEqual(pe_by_name["playerExperience.reconnectP95Ms"]["status"], "warmup_deferred")
        self.assertEqual(pe_by_name["playerExperience.reconnectP95Ms"]["steadyStateStatus"], "regressed")
        self.assertFalse(pe_by_name["playerExperience.reconnectP95Ms"]["regressed"])
        self.assertEqual(pe_by_name["playerExperience.wsDisconnectRatePct"]["status"], "warmup_deferred")
        self.assertEqual(pe_by_name["playerExperience.wsDisconnectRatePct"]["steadyStateStatus"], "regressed")
        self.assertFalse(pe_by_name["playerExperience.wsDisconnectRatePct"]["regressed"])
        self.assertEqual(pe_by_name["playerExperience.firstHandAfterThawMs"]["status"], "ok")

        # Warmup mode MUST still enforce firstHandAfterThawMs strictly!
        post_slow_thaw = healthy_snapshot(
            playerExperience={
                "reconnectP95Ms": 6200.0,
                "firstHandAfterThawMs": 12500.0,
                "wsDisconnectRatePct": 7.5,
            }
        )
        warmup_slow_thaw = MOD.compare_snapshots(pre, post_slow_thaw, warmup_mode=True)
        self.assertEqual(warmup_slow_thaw["exitCode"], 2)
        self.assertEqual(warmup_slow_thaw["verdict"], "warning")
        self.assertEqual(len(warmup_slow_thaw["warnings"]), 1)
        self.assertIn("playerExperience.firstHandAfterThawMs", warmup_slow_thaw["warnings"][0])

        # receipt["thresholds"] MUST expose playerExperience thresholds.
        pe_thresholds = warmup["thresholds"].get("playerExperience")
        self.assertIsInstance(pe_thresholds, dict)
        self.assertEqual(pe_thresholds["reconnectP95Pct"], MOD.DEFAULT_RECONNECT_P95_PCT)
        self.assertEqual(pe_thresholds["reconnectP95FloorMs"], MOD.DEFAULT_RECONNECT_P95_FLOOR_MS)
        self.assertEqual(pe_thresholds["reconnectP95MaxMs"], MOD.DEFAULT_RECONNECT_P95_MAX_MS)
        self.assertEqual(pe_thresholds["firstHandAfterThawPct"], MOD.DEFAULT_FIRST_HAND_AFTER_THAW_PCT)
        self.assertEqual(pe_thresholds["firstHandAfterThawFloorMs"], MOD.DEFAULT_FIRST_HAND_AFTER_THAW_FLOOR_MS)
        self.assertEqual(pe_thresholds["firstHandAfterThawMaxMs"], MOD.DEFAULT_FIRST_HAND_AFTER_THAW_MAX_MS)
        self.assertEqual(pe_thresholds["wsDisconnectRatePct"], MOD.DEFAULT_WS_DISCONNECT_RATE_PCT)
        self.assertEqual(pe_thresholds["wsDisconnectRateFloorPct"], MOD.DEFAULT_WS_DISCONNECT_RATE_FLOOR_PCT)
        self.assertEqual(pe_thresholds["wsDisconnectRateMaxPct"], MOD.DEFAULT_WS_DISCONNECT_RATE_MAX_PCT)


if __name__ == "__main__":
    unittest.main()
