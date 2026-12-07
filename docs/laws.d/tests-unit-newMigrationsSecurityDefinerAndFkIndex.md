# tests/unit/newMigrationsSecurityDefinerAndFkIndex.law.test.ts

Guards that every new migration from 20261206000000 onward pins `SET search_path` and revokes `PUBLIC`/`anon` execution on every `SECURITY DEFINER` routine, and indexes foreign-key columns on newly created tables unless documented via `-- @fk-index-exempt:`.
