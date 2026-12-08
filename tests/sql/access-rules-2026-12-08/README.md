# Access rules of 2026-12-08: native proof

`run.sh` builds a throwaway PostgreSQL cluster, loads production's own
definitions of the functions under test from
`supabase/bootstrap/pokeriq-20261203.sql`, creates the tables and policies the
four migrations touch as they were read from production on 2026-12-08, and runs
every case twice: before the migration and after it. Cases run as the browser
roles do, connected as `authenticator` with `SET ROLE` and JWT claims, so
`session_user` is never `postgres`.

    PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/access-rules-2026-12-08/run.sh

It exits 0 only when every case passes after the fix. A case named RESTRICTED
is a caller the fix refuses; the report shows it failing before the fix.

It is not a hosted check yet. The CI gate for these rules is
`tests/the-access-rules-of-2026-12-08-stay-closed.law.test.ts`; `verify.sql` is
the catalog readback for `scripts/dev/rehearse-migration.sh`.

Limits: the scratch database has no rows of scale, so it says nothing about
cost. Three probes in the first migration call leaderboard bodies whose
relations are not built here; the schema-copy rehearsal runs them.
