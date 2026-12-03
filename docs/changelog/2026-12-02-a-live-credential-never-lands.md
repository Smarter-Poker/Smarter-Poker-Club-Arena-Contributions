# 2026-12-02: a live credential never lands in this public repository

This repository is public, and history keeps every value ever pushed. The
production Postgres password committed in August is dead (verified offline
against every login role), but nothing stopped the next one.

Now three layers refuse a change that adds a credential, without ever
printing its value:

- `.husky/pre-commit` runs `scripts/ci/live-credential-scan.mjs --staged`.
- `ci.yml` job `credential_gate` runs it on the pull request or merge group
  diff, and the required TypeScript Check refuses unless it succeeded.
- `tests/a-live-credential-never-lands-in-a-tracked-file.law.test.ts` pins
  every rule, the synthetic passthroughs, the August shape and the wiring.

A committed `.env` file is refused by path (templates such as
`.env.example` stay allowed). A fixture stays allowed when it is plainly
synthetic: a local or `.invalid`/`.test` host, or a word like fixture,
example or placeholder in the value.

Findings, the reasoning for staying public, and the rotations only the
owner can do: `.agent/audits/2026-12-02-public-repo-credential-exposure-closed.md`.
