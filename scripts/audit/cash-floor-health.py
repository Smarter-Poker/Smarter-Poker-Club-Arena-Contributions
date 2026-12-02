#!/usr/bin/env python3
"""Read-only Cash Floor Health Audit (Club Arena).

Checks five live operational KPIs with zero writes and bounded statement_timeout:
  1. Human departure wait compliance (30-60 min dwell, zero live breaks < 30m)
  2. 30-minute settle compliance (hourly closures >= 30m, excluding cap step-downs)
  3. Lightning pool packing efficiency (occupied_tables == ceil(seated / 6) per pool)
  4. Floor lifecycle & depth hygiene (zero stuck 'opening' tables in lightning pools;
     no Horse-only game monopolizing 4+ tables while played games sit dormant)
  5. Hourly cap vs. Stable Hand body/seat ceiling alignment

Uses ~/.smarter-poker/ops/db.sh by default (read-only), or --psql-cmd / --dsn.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import subprocess
import sys
from typing import Any


HEALTH_SQL = r"""
SET statement_timeout = '5s';
WITH
now_info AS (
  SELECT
    now() AT TIME ZONE 'America/Chicago' AS cdt_now,
    r.local_hour,
    r.target_min,
    r.table_cap
  FROM public.fn_cash_hourly_table_range() r
),
human_wait_breaks AS (
  SELECT
    left(t.id::text, 8) AS tid,
    t.name,
    round(extract(epoch FROM (t.updated_at - t.last_human_seen_at)) / 60.0, 2) AS mins_after_human,
    (SELECT count(*) FROM public.hand_history hh WHERE hh.table_id = t.id) AS hands_dealt
  FROM public.tables t
  WHERE t.tournament_id IS NULL
    AND t.status = 'closed'
    AND t.updated_at >= now() - interval '24 hours'
    AND t.last_human_seen_at IS NOT NULL
    AND (t.updated_at - t.last_human_seen_at) < interval '30 minutes'
    AND t.name NOT LIKE 'Cert %'
),
hourly_closures_24h AS (
  SELECT
    count(*) AS total_24h,
    count(*) FILTER (WHERE c.created_at - t.created_at < interval '30 minutes') AS under_30m_24h,
    coalesce(round(min(extract(epoch FROM (c.created_at - t.created_at)) / 60.0), 1), 0) AS min_life_min
  FROM public.cash_hourly_table_closures c
  JOIN public.tables t ON t.id = c.table_id
  WHERE c.created_at >= now() - interval '24 hours'
),
live_tables AS (
  SELECT
    t.id,
    t.name,
    t.cluster_id,
    cg.name AS game_name,
    cg.cluster_mode,
    t.lifecycle,
    t.status,
    count(ts.id) FILTER (WHERE ts.left_at IS NULL) AS seated,
    count(ts.id) FILTER (WHERE ts.left_at IS NULL AND p.is_horse IS NOT TRUE) AS humans
  FROM public.tables t
  LEFT JOIN public.cash_games cg ON cg.id = t.cluster_id
  LEFT JOIN public.table_seats ts ON ts.table_id = t.id AND ts.left_at IS NULL
  LEFT JOIN public.profiles p ON p.id = ts.user_id
  WHERE t.tournament_id IS NULL
    AND coalesce(t.is_spins, false) = false
    AND coalesce(t.is_deleted, false) = false
    AND t.status IN ('waiting', 'running', 'active', 'opening')
    AND coalesce(t.lifecycle, '') <> 'closed'
  GROUP BY t.id, cg.name, cg.cluster_mode
),
lightning_pools AS (
  SELECT
    coalesce(game_name, min(name)) AS game_name,
    count(*) FILTER (WHERE seated > 0) AS occupied_tables,
    coalesce(sum(seated), 0) AS seated_players,
    ceil(coalesce(sum(seated), 0)::numeric / 6.0)::integer AS min_tables_needed
  FROM live_tables
  WHERE cluster_mode = 'lightning'
  GROUP BY cluster_id, game_name
  HAVING coalesce(sum(seated), 0) > 0
),
stuck_lightning_opening AS (
  SELECT left(id::text, 8) AS tid, name, seated
  FROM live_tables
  WHERE cluster_mode = 'lightning' AND lifecycle = 'opening'
),
floor_depth AS (
  SELECT
    coalesce(game_name, min(name)) AS game_name,
    count(*) FILTER (WHERE seated > 0) AS occ_tables,
    coalesce(sum(seated), 0) AS seated_players,
    coalesce(sum(humans), 0) AS humans
  FROM live_tables
  WHERE cluster_id IS NOT NULL
  GROUP BY cluster_id, game_name
  HAVING count(*) FILTER (WHERE seated > 0) > 0
),
latest_sh AS (
  SELECT eligible_bodies, cap_max, unique_live, live_seats
  FROM public.stable_hand_beats
  ORDER BY beat_at DESC
  LIMIT 1
),
errors_24h AS (
  SELECT count(*) AS cnt
  FROM public.horse_error_log
  WHERE created_at >= now() - interval '24 hours'
)
SELECT jsonb_build_object(
  'checked_at_cst', (SELECT to_char(cdt_now, 'YYYY-MM-DD HH24:MI:SS') FROM now_info),
  'policy', (SELECT jsonb_build_object('local_hour', local_hour, 'target_min', target_min, 'table_cap', table_cap) FROM now_info),
  'human_wait_24h', jsonb_build_object(
    'live_breaks_under_30m', (SELECT count(*) FROM human_wait_breaks WHERE hands_dealt > 0),
    'zero_hand_opening_breaks', (SELECT count(*) FROM human_wait_breaks WHERE hands_dealt = 0),
    'rows', coalesce((SELECT jsonb_agg(to_jsonb(h)) FROM human_wait_breaks h), '[]'::jsonb)
  ),
  'hourly_closures_24h', (SELECT to_jsonb(c) FROM hourly_closures_24h c),
  'lightning_pools', coalesce((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.seated_players DESC) FROM lightning_pools l), '[]'::jsonb),
  'stuck_lightning_opening', coalesce((SELECT jsonb_agg(to_jsonb(s)) FROM stuck_lightning_opening s), '[]'::jsonb),
  'floor_depth', coalesce((SELECT jsonb_agg(to_jsonb(f) ORDER BY f.occ_tables DESC, f.seated_players DESC) FROM floor_depth f), '[]'::jsonb),
  'stable_hand', coalesce((SELECT to_jsonb(sh) FROM latest_sh sh), '{}'::jsonb),
  'horse_errors_24h', (SELECT cnt FROM errors_24h)
)::text;
"""


def evaluate_report(data: dict[str, Any]) -> dict[str, Any]:
    """Classify the 5 live floor KPIs into PASS / WARN / FAIL checks."""
    checks: list[dict[str, Any]] = []

    hw = data.get("human_wait_24h", {})
    live_breaks = int(hw.get("live_breaks_under_30m", 0) or 0)
    checks.append({
        "kpi": "human_departure_wait_24h",
        "status": "PASS" if live_breaks == 0 else "FAIL",
        "detail": f"{live_breaks} live dealt-hand table break(s) < 30m in last 24h",
    })

    hc = data.get("hourly_closures_24h", {})
    under_30m = int(hc.get("under_30m_24h", 0) or 0)
    total_hc = int(hc.get("total_24h", 0) or 0)
    checks.append({
        "kpi": "settle_rule_30m_24h",
        "status": "PASS" if under_30m == 0 else "WARN",
        "detail": f"{total_hc} hourly closures (24h), {under_30m} under 30m (min {hc.get('min_life_min', 0)}m)",
    })

    pools = data.get("lightning_pools", []) or []
    suboptimal_pools = [
        p for p in pools
        if int(p.get("occupied_tables", 0)) > int(p.get("min_tables_needed", 0))
    ]
    checks.append({
        "kpi": "lightning_pool_packing",
        "status": "PASS" if not suboptimal_pools else "FAIL",
        "detail": f"{len(pools) - len(suboptimal_pools)}/{len(pools)} active pools at minimum table count",
    })

    stuck = data.get("stuck_lightning_opening", []) or []
    depth = data.get("floor_depth", []) or []
    over_deep_horse = [
        d for d in depth
        if int(d.get("occ_tables", 0)) > 3 and int(d.get("humans", 0)) == 0
    ]
    checks.append({
        "kpi": "lifecycle_and_depth_hygiene",
        "status": "FAIL" if stuck else ("WARN" if over_deep_horse else "PASS"),
        "detail": (
            f"{len(stuck)} stuck lightning opening table(s); "
            f"{len(over_deep_horse)} Horse-only game(s) > 3 tables across {len(depth)} active games"
        ),
    })

    policy = data.get("policy", {}) or {}
    sh = data.get("stable_hand", {}) or {}
    cap = int(policy.get("table_cap", 0) or 0)
    body_cap = int(sh.get("cap_max", 0) or 0)
    local_hour = int(policy.get("local_hour", 12) or 12)
    seats_per_body = 1.3 if 3 <= local_hour < 8 else 2.2
    max_seats = math.floor(body_cap * seats_per_body) if body_cap > 0 else 0
    # Require at least 4 seated horses per capped table at full utilization.
    cap_ok = (body_cap == 0) or (max_seats >= cap * 4)
    checks.append({
        "kpi": "cap_vs_stable_hand_capacity",
        "status": "PASS" if cap_ok else "WARN",
        "detail": f"hour={local_hour:02d} table_cap={cap}, stable_hand_body_cap={body_cap} (~{max_seats} seat ceiling)",
    })

    overall = "PASS"
    if any(c["status"] == "FAIL" for c in checks):
        overall = "FAIL"
    elif any(c["status"] == "WARN" for c in checks):
        overall = "WARN"

    return {
        "overall": overall,
        "checked_at_cst": data.get("checked_at_cst"),
        "horse_errors_24h": data.get("horse_errors_24h", 0),
        "checks": checks,
        "raw": data,
    }


def query_db(db_sh: str, dsn: str | None) -> dict[str, Any]:
    if dsn:
        cmd = ["psql", dsn, "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-c", HEALTH_SQL]
    else:
        cmd = [db_sh, "-c", HEALTH_SQL]
    proc = subprocess.run(cmd, text=True, capture_output=True, timeout=20)
    if proc.returncode != 0:
        raise RuntimeError(f"DB query failed ({proc.returncode}): {proc.stderr.strip() or proc.stdout.strip()}")
    lines = [line.strip() for line in proc.stdout.splitlines() if line.strip() and line.strip() != "SET"]
    if not lines:
        raise RuntimeError("DB query returned no JSON output")
    return json.loads(lines[-1])


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Read-only Club Arena Cash Floor Health Audit")
    parser.add_argument("--db-sh", default=os.path.expanduser("~/.smarter-poker/ops/db.sh"))
    parser.add_argument("--dsn", default=None, help="Optional PostgreSQL DSN instead of db.sh")
    parser.add_argument("--json", action="store_true", help="Emit full JSON report")
    parser.add_argument("--fail-on-warn", action="store_true", help="Exit non-zero on WARN too")
    args = parser.parse_args(argv)

    data = query_db(args.db_sh, args.dsn)
    report = evaluate_report(data)

    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print(f"Cash Floor Health Audit @ {report['checked_at_cst']} CST -> {report['overall']}")
        print(f"Horse errors (24h): {report['horse_errors_24h']}")
        for chk in report["checks"]:
            print(f"  [{chk['status']:4s}] {chk['kpi']}: {chk['detail']}")

    if report["overall"] == "FAIL":
        return 1
    if args.fail_on_warn and report["overall"] == "WARN":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
