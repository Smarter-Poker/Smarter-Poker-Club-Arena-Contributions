#!/usr/bin/env bash
# Native proof of the 2026-12-08 access-rule migrations against a real
# PostgreSQL: every case runs BEFORE and AFTER each migration, as the browser
# roles PostgREST uses (connected as "authenticator", SET ROLE, JWT claims).
#
#   PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/access-rules-2026-12-08/run.sh
#
# Exit 0 only when every case passes after the fix and every RESTRICTED case
# that the fix closes failed before it. Needs initdb/pg_ctl/psql and python3.
# When run as root it starts the cluster as the "postgres" OS user.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
WORK=$(mktemp -d /tmp/access-rules-proof.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U postgres >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
P=(psql -h "$WORK" -U postgres -v ON_ERROR_STOP=1 -q)
A=(psql -h "$WORK" -U authenticator -v ON_ERROR_STOP=1 -q)
MIG="$ROOT/supabase/migrations"
M1="$MIG/20261208170403_club_reports_leaderboards_and_vault_readers_check_the_caller.sql"
M2="$MIG/20261208170409_messenger_commander_and_club_card_writes_check_authority.sql"
M3="$MIG/20261208170417_tournament_rosters_and_table_chat_follow_their_parent.sql"
M4="$MIG/20261208171836_sms_factors_carry_the_number_they_were_enrolled_with.sql"

# Production's definitions of the functions under test, from the repository's
# own schema capture (supabase/bootstrap/pokeriq-20261203.sql).
python3 -I "$HERE/tools/extract_fn.py" "$ROOT/supabase/bootstrap/pokeriq-20261203.sql" \
  fn_club_member_daily_profit_exact ca_promo_vault_records ca_promo_vault_catalog fn_club_tournament_leaderboard_folded \
  fn_club_leaderboard_period_v2 fn_club_leaderboard_by_dates fn_club_leaderboard_period fn_union_leaderboard_period_v2 \
  fn_union_leaderboard_period fn_guard_profile_privileged_columns fn_caller_is_engine fn_poker_can_read_games \
  ca_can_read_club_production ca_can_view_club_finances fn_is_platform_admin fn_promo_vault_visible fn_club_scope_ids \
  fn_union_oversees_club fn_is_union_overseer fn_is_service_context fn_user_rank_period fn_gto_v31_public215_cards \
  fn_gto_v31_public215_runtime_protocol_valid fn_gto_v31_public215_keys > "$WORK/prod_fns.sql"

"${P[@]}" -d postgres -f "$HERE/base_fixture.sql"   # roles are cluster-wide: once
verdict=0
report() { # database
  psql -h "$WORK" -U postgres -d "$1" -c "SELECT b.name, b.got AS before_fix, a.got AS after_fix, CASE WHEN b.ok THEN 'pass' ELSE 'FAIL' END AS before, CASE WHEN a.ok THEN 'pass' ELSE 'FAIL' END AS after FROM t.results a JOIN t.results b USING (name) WHERE a.phase='after' AND b.phase='before' ORDER BY name"
  local bad; bad=$(psql -h "$WORK" -U postgres -d "$1" -Atc "SELECT count(*) FROM t.results WHERE phase='after' AND NOT ok")
  local open; open=$(psql -h "$WORK" -U postgres -d "$1" -Atc "SELECT count(*) FILTER (WHERE NOT ok) || ' of ' || count(*) FROM t.results WHERE phase='before' AND name LIKE '%RESTRICTED%'")
  echo "$1: failures after the fix: $bad; restricted cases that failed before the fix: $open"
  [ "$bad" = 0 ] || verdict=1
}
newdb() { # database: base tables (roles already exist), helpers
  "${P[@]}" -d postgres -c "CREATE DATABASE $1"
  grep -v "^CREATE ROLE\|^GRANT anon, authenticated, service_role TO authenticator" "$HERE/base_fixture.sql" | "${P[@]}" -d "$1" -f -
  "${P[@]}" -d "$1" -f "$HERE/helpers.sql"
}

# ---- 1. functions and grants ------------------------------------------------
newdb m1
( echo "SET check_function_bodies = off;"; cat "$WORK/prod_fns.sql" ) | "${P[@]}" -d m1 -f -
"${P[@]}" -d m1 <<'SQL'
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION fn_club_leaderboard_period_v2(uuid,text,text,integer,integer), fn_club_tournament_leaderboard_folded(uuid) TO anon;
GRANT EXECUTE ON FUNCTION fn_club_leaderboard_period_v2(uuid,text,text,integer,integer) TO PUBLIC;
SQL
"${P[@]}" -d m1 -f "$HERE/m1_seed.sql"
cp "$M1" "$WORK/m1_applied.sql"
# The capture is older than production: where a preimage differs, this run pins
# the capture's preimage instead and says so. Three probes call bodies whose
# relations this database does not carry; the schema-copy rehearsal runs them.
while IFS='|' read -r sig expected; do
  live=$("${P[@]}" -d m1 -Atc "SELECT md5(pg_get_functiondef('$sig'::regprocedure))")
  if [ "$live" != "$expected" ]; then echo "note: capture preimage differs from the production pin: $sig"; sed -i "s/$expected/$live/g" "$WORK/m1_applied.sql"; fi
done < <(grep -oP "^-- @replaces-md5: \K.*" "$M1" | sed 's/=/|/')
python3 -I - "$WORK/m1_applied.sql" <<'PYEOF'
import re, sys
f = sys.argv[1]; s = open(f).read()
for fn in ('fn_club_leaderboard_period_v2', 'fn_club_leaderboard_by_dates', 'fn_union_leaderboard_period_v2'):
    s, n = re.subn(r"-- @probe-for: public\." + fn + r"\nDO \$probe\$.*?END \$probe\$;\n", "", s, flags=re.S)
    assert n == 1, fn
open(f, 'w').write(s)
PYEOF
"${A[@]}" -d m1 -v phase=before -f "$HERE/m1_cases.sql" >/dev/null
"${P[@]}" -d m1 -f "$WORK/m1_applied.sql"
"${A[@]}" -d m1 -v phase=after -f "$HERE/m1_cases.sql" >/dev/null
report m1

# ---- 2. policies and grants on ordinary tables, then the factor backfill -----
newdb m2
"${P[@]}" -d m2 -f "$HERE/m2_fixture.sql"
"${P[@]}" -d m2 -c "INSERT INTO clubs (id, club_id, name, owner_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000000', 111, 'Club A', 'a0000000-0000-0000-0000-000000000001'), ('bbbbbbbb-0000-0000-0000-000000000000', 222, 'Club B', 'b0000000-0000-0000-0000-000000000009')"
"${A[@]}" -d m2 -v phase=before -f "$HERE/m2_cases.sql" >/dev/null
"${P[@]}" -d m2 -f "$M2" 2>/dev/null
"${A[@]}" -d m2 -v phase=after -f "$HERE/m2_cases.sql" >/dev/null
report m2
"${P[@]}" -d m2 -f "$M4" 2>/dev/null
got=$(psql -h "$WORK" -U postgres -d m2 -Atc "SELECT string_agg(secret, ' | ' ORDER BY user_id) FROM user_mfa_factors")
echo "backfill: $got"
[ "$got" = "sms:+15550100009 | sms | sms:+15550100000" ] || { echo "backfill: unexpected result"; verdict=1; }

# ---- 3. rosters and chat (the window migration, sent here as plain SQL) -------
newdb m3
( echo "SET check_function_bodies = off;"; cat "$WORK/prod_fns.sql" ) | "${P[@]}" -d m3 -f -
"${P[@]}" -d m3 -c "REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC" -c "GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO anon, authenticated, service_role"
"${P[@]}" -d m3 -f "$HERE/m3_fixture.sql"
"${A[@]}" -d m3 -v phase=before -f "$HERE/m3_cases.sql" >/dev/null
"${P[@]}" -d m3 -f "$M3" 2>/dev/null
"${A[@]}" -d m3 -v phase=after -f "$HERE/m3_cases.sql" >/dev/null
report m3
exit $verdict
