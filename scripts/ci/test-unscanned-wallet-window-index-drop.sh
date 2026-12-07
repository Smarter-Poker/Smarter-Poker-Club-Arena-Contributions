#!/usr/bin/env bash
# Native proof for 20261207180246 (the unscanned tournament wallet window index).
#
# Builds public.wallet_transactions with the two production index definitions
# (byte-exact pg_get_indexdef, read 2026-12-07), fills it with every category
# the two predicates distinguish, then proves:
#   1. the tournament-window queries return identical rows before and after the
#      drop, both with the planner free and with sequential scans disabled;
#   2. after the drop those queries are served by idx_wallet_tx_club_data_player_window
#      (the replacement covers the predicate, keys and INCLUDE payload), and an
#      index-only scan is still available for the payload columns;
#   3. the file refuses, dropping nothing, when the replacement is missing,
#      when the replacement's definition changed, and when the target has been
#      read since it was measured;
#   4. the file is a no-op when the target is already gone (re-install safe).
#
# Usage: PG_BIN=/usr/lib/postgresql/16/bin bash scripts/ci/test-unscanned-wallet-window-index-drop.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PG_BIN="${PG_BIN:-/usr/lib/postgresql/16/bin}"
WORK="${IDXDROP_WORK:-/var/tmp/pg-wallet-window-drop}"
PORT="${IDXDROP_PORT:-55483}"
MIGRATION="$ROOT/supabase/migrations/20261207180246_unscanned_tournament_wallet_window_index_leaves_wallet_trans.sql"

as_pg() {
  if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"; else "$@"; fi
}

rm -rf "$WORK"
mkdir -p "$WORK"
[ "$(id -u)" = 0 ] && chown postgres "$WORK"
DATA="$WORK/data"
as_pg "$PG_BIN/initdb" -D "$DATA" -U postgres --auth=trust >/dev/null
as_pg "$PG_BIN/pg_ctl" -D "$DATA" -o "-p $PORT -k $WORK -c listen_addresses=''" -l "$WORK/log" -w start >/dev/null
trap 'as_pg "$PG_BIN/pg_ctl" -D "$DATA" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

cp "$MIGRATION" "$WORK/migration.sql"
[ "$(id -u)" = 0 ] && chown postgres "$WORK/migration.sql"

psql_db() { as_pg "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$WORK" -p "$PORT" -U postgres -d "$1" -At "${@:2}"; }

fail() { echo "FAIL: $*" >&2; exit 1; }

build() {
  local db="$1"
  as_pg "$PG_BIN/createdb" -h "$WORK" -p "$PORT" -U postgres "$db"
  psql_db "$db" <<'SQL'
CREATE TABLE public.wallet_transactions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  type text NOT NULL,
  category text,
  amount numeric NOT NULL,
  table_id uuid,
  related_entity_id uuid,
  description text,
  created_at timestamptz NOT NULL
);
CREATE INDEX idx_wallet_tx_club_data_player_window
  ON public.wallet_transactions (user_id, created_at)
  INCLUDE (category, type, amount, table_id, related_entity_id)
  WHERE (category IN ('buyin', 'cashout') AND table_id IS NOT NULL)
     OR (category IN ('tournament_buyin', 'prize', 'bounty') AND related_entity_id IS NOT NULL);
CREATE INDEX idx_wallet_tx_club_data_tournament_user_window
  ON public.wallet_transactions (user_id, created_at)
  INCLUDE (category, amount, related_entity_id)
  WHERE category IN ('tournament_buyin', 'prize', 'bounty')
    AND related_entity_id IS NOT NULL;
-- 41 users (coprime with the 8 categories), every category, with and without the entity/table ids.
INSERT INTO public.wallet_transactions
SELECT md5('r' || g)::uuid,
       md5('u' || (g % 41))::uuid,
       CASE WHEN g % 3 = 0 THEN 'debit' ELSE 'credit' END,
       (ARRAY['buyin','cashout','tournament_buyin','prize','bounty','refund','rebuy',NULL])[1 + g % 8],
       (g % 997) / 7.0,
       CASE WHEN g % 5 <> 0 THEN md5('t' || (g % 13))::uuid END,
       CASE WHEN g % 4 <> 0 THEN md5('e' || (g % 17))::uuid END,
       'row ' || g,
       timestamptz '2026-10-01 00:00+00' + (g || ' minutes')::interval
  FROM generate_series(1, 60000) g;
VACUUM ANALYZE public.wallet_transactions;
SQL
}

QUERIES=(
"SELECT user_id, created_at, category, amount, related_entity_id FROM public.wallet_transactions WHERE user_id = md5('u7')::uuid AND category IN ('tournament_buyin','prize','bounty') AND related_entity_id IS NOT NULL AND created_at >= '2026-10-10' AND created_at < '2026-10-20' ORDER BY created_at, related_entity_id, amount"
"SELECT user_id, category, sum(amount), count(*) FROM public.wallet_transactions WHERE user_id = ANY (ARRAY[md5('u1')::uuid, md5('u2')::uuid, md5('u39')::uuid]) AND category IN ('tournament_buyin','prize','bounty') AND related_entity_id IS NOT NULL AND created_at >= '2026-10-01' GROUP BY 1,2 ORDER BY 1,2"
"SELECT related_entity_id, sum(amount) FILTER (WHERE category = 'prize'), sum(amount) FILTER (WHERE category = 'tournament_buyin') FROM public.wallet_transactions WHERE user_id = md5('u12')::uuid AND category IN ('tournament_buyin','prize','bounty') AND related_entity_id IS NOT NULL GROUP BY 1 ORDER BY 1"
"SELECT created_at, amount FROM public.wallet_transactions WHERE user_id = md5('u3')::uuid AND category = 'bounty' AND related_entity_id IS NOT NULL ORDER BY created_at DESC LIMIT 25"
)

snapshot() {
  local db="$1" out="$2" mode
  : > "$out"
  for mode in free noseq; do
    for q in "${QUERIES[@]}"; do
      if [ "$mode" = noseq ]; then
        psql_db "$db" -c "SET enable_seqscan = off; SET enable_bitmapscan = off; $q" >> "$out"
      else
        psql_db "$db" -c "$q" >> "$out"
      fi
      echo '--' >> "$out"
    done
  done
}

plans() {
  local db="$1"
  for q in "${QUERIES[@]}"; do
    psql_db "$db" -c "SET enable_seqscan = off; SET enable_bitmapscan = off; EXPLAIN (COSTS OFF) $q"
  done
}

apply() { psql_db "$1" -f "$WORK/migration.sql" 2>&1; }

# 1 + 2: identical answers, replacement serves the plan.
build proof
snapshot proof "$WORK/before.txt"
[ "$(wc -l < "$WORK/before.txt")" -gt 40 ] || fail "fixture returned too few rows to compare"
# In this small fixture the planner may read the narrower target while it
# exists (that is the point of the comparison: the answers it gave are the
# answers the replacement must give). Production recorded zero reads in 64
# days, so clear this fixture's counters to stand for that measurement.
psql_db proof -c "SELECT pg_stat_reset()" >/dev/null
out="$(apply proof)" || fail "install refused: $out"
[ "$(psql_db proof -c "SELECT to_regclass('public.idx_wallet_tx_club_data_tournament_user_window') IS NULL")" = t ] || fail "target not dropped"
snapshot proof "$WORK/after.txt"
cmp -s "$WORK/before.txt" "$WORK/after.txt" || { diff "$WORK/before.txt" "$WORK/after.txt" | head; fail "query results changed"; }
plans proof > "$WORK/plans.txt"
[ "$(grep -c 'idx_wallet_tx_club_data_player_window' "$WORK/plans.txt")" -ge 4 ] || { cat "$WORK/plans.txt"; fail "replacement does not serve every query"; }
grep -q 'Index Only Scan using idx_wallet_tx_club_data_player_window' "$WORK/plans.txt" || { cat "$WORK/plans.txt"; fail "replacement lost the index-only scan"; }
echo "ok 1 identical results before/after ($(grep -vc '^--$' "$WORK/before.txt") rows across 8 runs)"
echo "ok 2 every query planned on idx_wallet_tx_club_data_player_window, index-only available"

# 4: re-install is a no-op.
apply proof >/dev/null || fail "re-install of an already-applied file failed"
echo "ok 3 re-install with the target gone is a no-op"

# 3a: replacement missing.
build nocover
psql_db nocover -c "DROP INDEX public.idx_wallet_tx_club_data_player_window"
out="$(apply nocover || true)"
echo "$out" | grep -q 'tournament_wallet_window_replacement_missing' || fail "missing replacement not refused: $out"
[ "$(psql_db nocover -c "SELECT to_regclass('public.idx_wallet_tx_club_data_tournament_user_window') IS NOT NULL")" = t ] || fail "target dropped despite refusal"
echo "ok 4 refuses when the replacement is missing (target kept)"

# 3b: replacement changed.
build changed
psql_db changed <<'SQL'
DROP INDEX public.idx_wallet_tx_club_data_player_window;
CREATE INDEX idx_wallet_tx_club_data_player_window ON public.wallet_transactions (user_id, created_at)
  INCLUDE (category, type, amount, table_id)
  WHERE category IN ('buyin','cashout') AND table_id IS NOT NULL;
SQL
out="$(apply changed || true)"
echo "$out" | grep -q 'tournament_wallet_window_replacement_changed' || fail "altered replacement not refused: $out"
[ "$(psql_db changed -c "SELECT to_regclass('public.idx_wallet_tx_club_data_tournament_user_window') IS NOT NULL")" = t ] || fail "target dropped despite refusal"
echo "ok 5 refuses when the replacement's definition changed (target kept)"

# 3c: target read since measured.
build used
(psql_db used <<'SQL'
DROP INDEX public.idx_wallet_tx_club_data_player_window;
SET enable_seqscan = off; SET enable_bitmapscan = off;
SELECT count(*) FROM public.wallet_transactions WHERE user_id = md5('u7')::uuid AND category = 'prize' AND related_entity_id IS NOT NULL;
SELECT pg_stat_force_next_flush();
SQL
) >/dev/null
sleep 1
psql_db used <<'SQL'
CREATE INDEX idx_wallet_tx_club_data_player_window
  ON public.wallet_transactions (user_id, created_at)
  INCLUDE (category, type, amount, table_id, related_entity_id)
  WHERE (category IN ('buyin', 'cashout') AND table_id IS NOT NULL)
     OR (category IN ('tournament_buyin', 'prize', 'bounty') AND related_entity_id IS NOT NULL);
SQL
[ "$(psql_db used -c "SELECT idx_scan > 0 FROM pg_stat_all_indexes WHERE indexrelname = 'idx_wallet_tx_club_data_tournament_user_window'")" = t ] || fail "fixture could not record a scan"
out="$(apply used || true)"
echo "$out" | grep -q 'tournament_wallet_window_index_now_used' || fail "used index not refused: $out"
[ "$(psql_db used -c "SELECT to_regclass('public.idx_wallet_tx_club_data_tournament_user_window') IS NOT NULL")" = t ] || fail "target dropped despite refusal"
echo "ok 6 refuses when the target has been read since it was measured (target kept)"

echo "PASS unscanned wallet window index drop"
