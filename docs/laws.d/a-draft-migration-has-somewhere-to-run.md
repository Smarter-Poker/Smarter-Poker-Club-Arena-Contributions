# tests/a-draft-migration-has-somewhere-to-run.law.test.ts

The window rehearsal workflow keeps a manual door (workflow_dispatch with ref and optional verify_sql_path) sent from main by scripts/dev/rehearse-migration.sh; only the two default-branch captures hold an environment or a secret, no secret-holding job reads the dispatched branch, the branch's migrations and verify query are data sent only to the throwaway schema-only copy, the caller keeps exit codes 0 installed, 1 refused, 3 could not tell, and CLAUDE.md DDL rule 7 names the command.
