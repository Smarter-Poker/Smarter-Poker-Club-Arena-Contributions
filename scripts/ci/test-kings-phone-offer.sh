#!/usr/bin/env bash
# Native PostgreSQL proof for the owner instruction of 2026-12-08: an
# unverified Kings Club member is sent the phone verification offer from
# KingFish on their second login, once, and only when verifying would pay all
# three rewards. Disposable database only.
set -euo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
pgbin="${PG_BIN:-${PG17_BINDIR:-/opt/homebrew/opt/postgresql@17/bin}}"
parent="${RUNNER_TEMP:-${TMPDIR:-}}"
[ -n "$parent" ] && [ -d "$parent" ] || { echo 'Owned scratch parent required'; exit 1; }
work="$(mktemp -d "$parent/kpo.XXXXXX")"
cleanup() { "$pgbin/pg_ctl" -D "$work/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT
mkdir "$work/socket"
"$pgbin/initdb" -D "$work/data" -U fixture_admin --auth-local=trust --auth-host=reject --no-locale -E UTF8 >/dev/null
"$pgbin/pg_ctl" -D "$work/data" -l "$work/postgres.log" -o "-h '' -k '$work/socket' -p 57681" -w start >/dev/null
psql=("$pgbin/psql" -X -q -v ON_ERROR_STOP=1 -h "$work/socket" -p 57681 -U fixture_admin -d postgres)
fixtures="$repo/tests/fixtures/kings-phone-offer"
"${psql[@]}" -f "$fixtures/bootstrap.sql"
"${psql[@]}" -f "$fixtures/seed.sql"
# The defect, reproduced: before the migration a second login sends nothing.
"${psql[@]}" -At -c "UPDATE auth.users SET last_sign_in_at = '2026-12-08 13:00+00' WHERE id = '00000000-0000-4000-8000-000000000015'; SELECT count(*) FROM public.social_messages" | grep -qx 0
"${psql[@]}" -c "UPDATE auth.users SET last_sign_in_at = '2026-12-05 10:00+00' WHERE id = '00000000-0000-4000-8000-000000000015'"
migration="$(ls "$repo"/supabase/migrations/*_kings_club_phone_offer_on_the_second_login.sql)"
"${psql[@]}" -f "$migration"
"${psql[@]}" -f "$migration"
"${psql[@]}" -f "$fixtures/assertions.sql" 2>&1 | tee "$work/after.log"
grep -q KINGS_PHONE_OFFER_OK "$work/after.log"
echo 'KINGS_PHONE_OFFER PASS: counted from the auth stamp; one sitting is one login; older accounts start from their earlier login; second login only; sent from KingFish in the one-to-one thread with one Messenger push; every refusal recorded; hand-sent offer not repeated; a fault never blocks the sign-in; replay-safe; no client access'
