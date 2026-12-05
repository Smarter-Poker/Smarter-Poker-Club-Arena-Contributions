#!/usr/bin/env python3
"""Native proof: a hand's settlement transitions stay on their page.

Runs against a throwaway PostgreSQL 16 cluster, never production.

1. Builds public.ca_settlements as production holds it on 2026-12-05 (columns,
   defaults, the five indexes, fn_ca_settlement_transition_guard) and the
   pre-change sp_prune_ca_settlements.
2. Settles hands with production's seven-state chain in one transaction and
   shows that none of the six updates is HOT while
   idx_ca_settlements_final_updated_at exists.
3. Installs 20261205145715 (the prune reads by cursor) and proves the prune:
   deletes every old final hand_stacks row, keeps failed rows, other
   settlement types and rows inside the retention window, reads each row once
   (the failed head is not walked again) and stops at the cutoff.
4. Installs 20261205145717 (drop the partial index, fillfactor 50) and shows
   the same chain is HOT on every update.

Exit 0 on proof, 1 on any failed assertion.
"""
import argparse
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIG = ROOT / "supabase" / "migrations"
PRUNE_CURSOR = MIG / "20261205145715_settlement_prune_reads_each_row_once.sql"
CHAIN_HOT = MIG / "20261205145717_settlement_transitions_stay_on_their_page.sql"

SCHEMA = r"""
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA smarter_private;
CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE TABLE public.ca_settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  settlement_type text NOT NULL,
  external_ref text NOT NULL,
  state text NOT NULL DEFAULT 'open',
  club_id uuid, union_id uuid, table_id uuid, tournament_id uuid, hand_id uuid,
  idempotency_key text, correlation_id uuid, epoch_id integer,
  totals jsonb DEFAULT '{}'::jsonb, error_detail text,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
  UNIQUE (settlement_type, external_ref)
);
CREATE INDEX idx_ca_settlements_table_hand ON public.ca_settlements (table_id, hand_id);
CREATE INDEX idx_ca_settlements_updated_at ON public.ca_settlements (updated_at);
CREATE INDEX idx_ca_settlements_final_updated_at ON public.ca_settlements (updated_at) WHERE state = 'final';

CREATE FUNCTION public.fn_ca_settlement_transition_guard() RETURNS trigger LANGUAGE plpgsql AS $g$
DECLARE
  ord_old int; ord_new int;
BEGIN
  IF NEW.state = OLD.state THEN RETURN NEW; END IF;
  ord_old := array_position(ARRAY['open','locked_for_calculation','calculated',
              'validated','ledger_posted','post_commit_verified','final'], OLD.state);
  ord_new := array_position(ARRAY['open','locked_for_calculation','calculated',
              'validated','ledger_posted','post_commit_verified','final'], NEW.state);
  IF OLD.state = 'final' THEN
    RAISE EXCEPTION 'settlement % is final and cannot change state', OLD.id;
  END IF;
  IF NEW.state = 'failed' THEN
    NEW.updated_at := now(); RETURN NEW;
  END IF;
  IF OLD.state = 'failed' THEN
    IF ord_new IS NULL OR ord_new > 5 THEN
      RAISE EXCEPTION 'failed settlement % may only resume at or before ledger_posted', OLD.id;
    END IF;
    NEW.updated_at := now(); RETURN NEW;
  END IF;
  IF ord_old IS NULL OR ord_new IS NULL OR ord_new <> ord_old + 1 THEN
    RAISE EXCEPTION 'invalid settlement transition % -> % for %', OLD.state, NEW.state, OLD.id;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $g$;
CREATE TRIGGER trg_ca_settlement_guard BEFORE UPDATE ON public.ca_settlements
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_settlement_transition_guard();

-- The production prune before 20261205145715 (md5 8c896538...).
CREATE OR REPLACE FUNCTION public.sp_prune_ca_settlements(p_batch integer DEFAULT 5000, p_retain_days integer DEFAULT 30)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
  DECLARE
    v_deleted integer := 0;
    v_cutoff  timestamptz;
  BEGIN
    IF public.fn_platform_frozen() THEN RETURN 0; END IF;
    v_cutoff := now() - make_interval(days => p_retain_days);
    WITH doomed AS (
      SELECT ctid FROM public.ca_settlements
      WHERE settlement_type = 'hand_stacks' AND state = 'final' AND updated_at < v_cutoff
      ORDER BY updated_at LIMIT p_batch
    )
    DELETE FROM public.ca_settlements s USING doomed d WHERE s.ctid = d.ctid;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    RETURN v_deleted;
  END;
  $function$;

-- Production's per-hand chain (fn_ca_settle_hand_stacks_absolute), one transaction.
CREATE FUNCTION pg_temp_settle_one(p_ref text) RETURNS void LANGUAGE plpgsql AS $s$
DECLARE v uuid;
BEGIN
  INSERT INTO public.ca_settlements (settlement_type, external_ref, state, table_id, hand_id, idempotency_key)
  VALUES ('hand_stacks', p_ref, 'open', gen_random_uuid(), gen_random_uuid(), 'hand:' || p_ref)
  RETURNING id INTO v;
  UPDATE public.ca_settlements SET state='locked_for_calculation' WHERE id = v AND state='open';
  UPDATE public.ca_settlements SET state='calculated', totals = jsonb_build_object('players', 6, 'net_deltas', 0, 'rake', 1.5, 'bbj', 0, 'inflow', 0, 'mode', 'absolute', 'ref', p_ref, 'rebased', 0, 'departed', '[]'::jsonb, 'written', 6) WHERE id = v AND state='locked_for_calculation';
  UPDATE public.ca_settlements SET state='validated' WHERE id = v AND state='calculated';
  UPDATE public.ca_settlements SET state='ledger_posted' WHERE id = v AND state='validated';
  UPDATE public.ca_settlements SET state='post_commit_verified' WHERE id = v AND state='ledger_posted';
  UPDATE public.ca_settlements SET state='final' WHERE id = v AND state='post_commit_verified';
END $s$;
"""


class Fail(Exception):
    pass


def check(cond, msg, evidence):
    evidence.append({"check": msg, "ok": bool(cond)})
    if not cond:
        raise Fail(msg)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pg-bin", default=os.environ.get("PG_BIN", "/usr/lib/postgresql/16/bin"))
    ap.add_argument("--output", default=None)
    args = ap.parse_args()
    pg_bin = pathlib.Path(args.pg_bin)
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="settle-hot-"))
    data, sock = tmp / "data", tmp / "sock"
    sock.mkdir()
    evidence = []
    port = "54391"
    started = False
    try:
        subprocess.run([str(pg_bin / "initdb"), "-D", str(data), "-U", "postgres", "-A", "trust"],
                       check=True, stdout=subprocess.DEVNULL)
        subprocess.run([str(pg_bin / "pg_ctl"), "start", "-D", str(data), "-w", "-l", str(tmp / "log"), "-o",
                        f"-k {sock} -p {port} -c listen_addresses=''"], check=True,
                       stdout=subprocess.DEVNULL)
        started = True

        def psql(sql, single=True):
            cmd = [str(pg_bin / "psql"), "-h", str(sock), "-p", port, "-U", "postgres", "-d", "postgres",
                   "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1"]
            if single:
                cmd.append("-1")
            r = subprocess.run(cmd, input=sql, text=True, capture_output=True)
            if r.returncode != 0:
                raise Fail(f"psql failed: {r.stderr.strip()[:2000]}")
            return r.stdout.strip()

        def run_file(path):
            r = subprocess.run([str(pg_bin / "psql"), "-h", str(sock), "-p", port, "-U", "postgres",
                                "-d", "postgres", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", str(path)],
                               text=True, capture_output=True)
            if r.returncode != 0:
                raise Fail(f"{path.name} failed: {r.stderr.strip()[:2000]}")

        psql(SCHEMA.replace("pg_temp_settle_one", "public.zz_settle_one"))

        def hot_counts(n, tag):
            # One transaction per hand, as production; read this backend's
            # own counters before the transaction ends.
            total_upd = total_hot = 0
            lsn0 = psql("SELECT pg_current_wal_lsn()")
            for i in range(n):
                out = psql(
                    f"SELECT public.zz_settle_one('{tag}:{i}');"
                    "SELECT pg_stat_get_xact_tuples_updated('public.ca_settlements'::regclass) || ',' ||"
                    " pg_stat_get_xact_tuples_hot_updated('public.ca_settlements'::regclass);")
                u, h = out.splitlines()[-1].split(",")
                total_upd += int(u)
                total_hot += int(h)
            wal = int(psql(f"SELECT pg_wal_lsn_diff(pg_current_wal_lsn(), '{lsn0}')::bigint"))
            return total_upd, total_hot, wal

        upd, hot, wal_before = hot_counts(40, "before")
        evidence.append({"before": {"hands": 40, "updates": upd, "hot": hot, "wal_bytes": wal_before}})
        check(upd == 240, "the chain updates its row six times per hand", evidence)
        check(hot == 0, "with the state-predicate index no transition is HOT", evidence)

        # Seed the retention shapes: an old failed head, old finals behind and
        # among it, an old weekly close (never pruned), recent finals.
        psql("""
          INSERT INTO public.ca_settlements (settlement_type, external_ref, state, error_detail, updated_at, created_at)
          SELECT 'hand_stacks', 'old-failed:' || g, 'failed', 'boom', now() - interval '60 days' + g * interval '1 second', now() - interval '60 days'
            FROM generate_series(1, 300) g;
          INSERT INTO public.ca_settlements (settlement_type, external_ref, state, updated_at, created_at)
          SELECT 'hand_stacks', 'old-final:' || g, 'final', now() - interval '59 days' + g * interval '1 second', now() - interval '59 days'
            FROM generate_series(1, 120) g;
          INSERT INTO public.ca_settlements (settlement_type, external_ref, state, updated_at, created_at)
          SELECT 'hand_stacks', 'tie-final:' || g, 'final', now() - interval '45 days', now() - interval '45 days'
            FROM generate_series(1, 30) g;
          INSERT INTO public.ca_settlements (settlement_type, external_ref, state, error_detail, updated_at, created_at)
          SELECT 'hand_stacks', 'mid-failed:' || g, 'failed', 'boom', now() - interval '40 days' + g * interval '1 second', now() - interval '40 days'
            FROM generate_series(1, 25) g;
          INSERT INTO public.ca_settlements (settlement_type, external_ref, state, updated_at, created_at)
          VALUES ('union_rakeback_close', 'week-1', 'final', now() - interval '50 days', now() - interval '50 days');
          INSERT INTO public.ca_settlements (settlement_type, external_ref, state, updated_at, created_at)
          SELECT 'hand_stacks', 'recent-final:' || g, 'final', now() - interval '29 days' + g * interval '1 second', now() - interval '29 days'
            FROM generate_series(1, 50) g;
        """)

        run_file(PRUNE_CURSOR)
        check(psql("SELECT to_regclass('smarter_private.ca_settlements_prune_cursor') IS NOT NULL") == "t",
              "20261205145715 installs the cursor", evidence)

        runs = []
        for _ in range(20):
            n = int(psql("SELECT public.sp_prune_ca_settlements(60, 30);"))
            cur = psql("SELECT coalesce(scanned_through_at::text,'') FROM smarter_private.ca_settlements_prune_cursor")
            runs.append({"deleted": n, "cursor": cur})
            if n == 0 and len(runs) > 1 and runs[-2]["cursor"] == cur:
                break
        evidence.append({"prune_runs": runs})
        state = json.loads(psql("""
          SELECT json_build_object(
            'old_final_left', (SELECT count(*) FROM public.ca_settlements WHERE external_ref LIKE 'old-final:%' OR external_ref LIKE 'tie-final:%'),
            'failed_left', (SELECT count(*) FROM public.ca_settlements WHERE state = 'failed'),
            'weekly_close_left', (SELECT count(*) FROM public.ca_settlements WHERE settlement_type = 'union_rakeback_close'),
            'recent_left', (SELECT count(*) FROM public.ca_settlements WHERE external_ref LIKE 'recent-final:%'),
            'chain_rows_left', (SELECT count(*) FROM public.ca_settlements WHERE external_ref LIKE 'before:%'),
            'cursor_before_cutoff', (SELECT scanned_through_at < now() - interval '30 days' FROM smarter_private.ca_settlements_prune_cursor))
        """))
        evidence.append({"after_prune": state})
        check(state["old_final_left"] == 0, "every old final hand_stacks row is pruned, ties included", evidence)
        check(state["failed_left"] == 325, "failed rows are kept", evidence)
        check(state["weekly_close_left"] == 1, "a weekly close is evidence and is never pruned", evidence)
        check(state["recent_left"] == 50 and state["chain_rows_left"] == 40,
              "rows inside the retention window are kept", evidence)
        check(state["cursor_before_cutoff"] is True, "the cursor never passes the cutoff", evidence)
        scanned_rows = 300 + 120 + 30 + 25 + 1
        check(len(runs) <= scanned_rows // 60 + 3,
              "the failed head is read once, not on every run", evidence)
        last = int(psql("SELECT public.sp_prune_ca_settlements(60, 30);"))
        check(last == 0, "a caught-up prune deletes nothing more", evidence)

        # A failed row resumed and settled later is pruned once it ages out.
        psql("""
          UPDATE public.ca_settlements SET state = 'open', error_detail = NULL WHERE external_ref = 'old-failed:1';
          UPDATE public.ca_settlements SET state = 'locked_for_calculation' WHERE external_ref = 'old-failed:1';
        """)
        resumed_at = psql("SELECT updated_at > now() - interval '1 minute' FROM public.ca_settlements WHERE external_ref = 'old-failed:1'")
        check(resumed_at == "t", "a resumed row is stamped ahead of the cursor", evidence)

        run_file(CHAIN_HOT)
        check(psql("SELECT to_regclass('public.idx_ca_settlements_final_updated_at') IS NULL") == "t",
              "20261205145717 drops the state-predicate index", evidence)
        upd, hot, wal_after = hot_counts(40, "after")
        evidence.append({"after": {"hands": 40, "updates": upd, "hot": hot, "wal_bytes": wal_after}})
        check(upd == 240, "the chain still updates its row six times per hand", evidence)
        check(hot == 240, "every transition is HOT once no index names state", evidence)
        check(wal_after < wal_before, "the HOT chain writes less WAL per hand", evidence)
        n = int(psql("SELECT count(*) FROM public.ca_settlements WHERE external_ref LIKE 'after:%' AND state = 'final'"))
        check(n == 40, "every hand still settles to final", evidence)

        print(json.dumps({"ok": True, "evidence": evidence}, indent=1))
        rc = 0
    except Fail as e:
        print(json.dumps({"ok": False, "failed": str(e), "evidence": evidence}, indent=1))
        rc = 1
    finally:
        if args.output:
            out = pathlib.Path(args.output)
            out.mkdir(parents=True, exist_ok=True)
            (out / "settlement-chain-proof.json").write_text(json.dumps(evidence, indent=1))
        if started:
            subprocess.run([str(pg_bin / "pg_ctl"), "-D", str(data), "-m", "immediate", "stop"],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        shutil.rmtree(tmp, ignore_errors=True)
    return rc


if __name__ == "__main__":
    sys.exit(main())
