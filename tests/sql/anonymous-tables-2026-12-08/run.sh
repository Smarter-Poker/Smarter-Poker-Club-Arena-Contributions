#!/usr/bin/env bash
# Native proof of the 2026-12-08 anonymous-table, session-liveness and
# tournament-stats migrations against a real PostgreSQL. Every case runs as
# the browser role PostgREST would use, BEFORE and AFTER the migrations.
#
#   PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/anonymous-tables-2026-12-08/run.sh
#
# Exit 0 only when every case passes after the fix and every RESTRICTED case
# failed before it. Production's own definitions of the functions replaced are
# taken from the repository's schema capture, and each migration's preimage
# pin must accept them. Needs initdb/pg_ctl/psql and python3.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
WORK=$(mktemp -d /tmp/anonymous-tables-proof.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U postgres >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
P=(psql -h "$WORK" -U postgres -d proof -v ON_ERROR_STOP=1 -q)
MIG="$ROOT/supabase/migrations"
DUMP="$ROOT/supabase/bootstrap/pokeriq-20261203.sql"
psql -h "$WORK" -U postgres -d postgres -q -c "CREATE DATABASE proof"

"${P[@]}" -f "$HERE/fixture.sql"
# hand_history exactly as captured.
awk '/^CREATE TABLE public.hand_history \(/{p=1} p{print} p&&/^\)/{exit}' "$DUMP" | sed 's/^)$/);/' | "${P[@]}" -f -
python3 -I "$HERE/tools/extract_fn.py" "$DUMP" fn_caller_is_engine fn_ca_is_club_staff fn_union_oversees_club \
  ca_table_review_hands ca_own_hand_history_by_club fn_ca_player_session_live fn_club_tournament_stats > "$WORK/prod_fns.sql"
( echo "SET check_function_bodies = off;"; cat "$WORK/prod_fns.sql" ) | "${P[@]}" -f -
"${P[@]}" -f "$HERE/helpers.sql"
"${P[@]}" -f "$HERE/seed.sql"

"${P[@]}" -o /dev/null -v phase=before -f "$HERE/cases.sql"
for m in 20261208201041_anonymous_hands_are_read_through_an_aliasing_reader.sql \
         20261208201147_anonymous_seats_and_hands_close_their_direct_reads.sql \
         20261208201517_a_signed_out_session_is_not_alive.sql \
         20261208201521_club_tournament_stats_need_a_sign_in.sql \
         20261208204131_table_voice_and_club_presence_are_private_channels.sql; do
  echo "applying $m"
  "${P[@]}" -f "$MIG/$m"
  # Production's event trigger trg_new_view_respects_the_caller makes every new
  # public view security_invoker unless it says otherwise; do the same here so
  # the copy reads the view with the caller's rights, as production does.
  if [ "$m" = 20261208201041_anonymous_hands_are_read_through_an_aliasing_reader.sql ]; then
    "${P[@]}" -c "ALTER VIEW public.hand_history_for_viewer SET (security_invoker = true)"
  fi
done
"${P[@]}" -o /dev/null -v phase=after -f "$HERE/cases.sql"

psql -h "$WORK" -U postgres -d proof -c "SELECT b.name, b.got AS before_fix, a.got AS after_fix, CASE WHEN a.ok THEN 'pass' ELSE 'FAIL' END AS after FROM t.results a JOIN t.results b USING (name) WHERE a.phase='after' AND b.phase='before' ORDER BY name"
bad=$(psql -h "$WORK" -U postgres -d proof -Atc "SELECT count(*) FROM t.results WHERE phase='after' AND NOT ok")
open=$(psql -h "$WORK" -U postgres -d proof -Atc "SELECT count(*) FILTER (WHERE ok) FROM t.results WHERE phase='before' AND name LIKE '%RESTRICTED%'")
total=$(psql -h "$WORK" -U postgres -d proof -Atc "SELECT count(*) FROM t.results WHERE phase='before' AND name LIKE '%RESTRICTED%'")
echo "failures after the fix: $bad; restricted cases already closed before the fix: $open of $total"
[ "$bad" = 0 ] && [ "$open" = 0 ]
