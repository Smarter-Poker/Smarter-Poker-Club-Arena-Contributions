# 2026-12-02: the public repository's credential exposure, closed at the root

No value appears in this note. Everything here was checked without using a
leaked value against a live service.

## What was exposed

The repository is public, and git history keeps every value ever pushed.

| Shape in history | Where | Status on 2026-12-02 |
| --- | --- | --- |
| Production Postgres password (inline URI) | `.github/workflows/run-sql.yml`, 2026-08-22 to 08-26 (added, removed, re-added by a rescue, removed) | **Dead.** Verified offline: the value's SCRAM-SHA-256 server key matches none of the 17 login roles in `pg_authid`. |
| Five more Postgres URIs on Supabase hosts | scripts and notes in history | **Dead.** Same offline check, 0 of 17 roles match. |
| Legacy `service_role` JWT | `TOURNAMENT_STATUS.md`, `CLAUDE_AUDIT_LOG.md`, `supabase/*.mjs`, horse-name scripts | **Open.** Legacy API keys are disabled on the project, but the legacy JWT secret has not been rotated (the current legacy anon key equals one in history), so a bearer token signed with it may still be accepted. |
| `sb_secret_` key | `hammer_deploy.sh`, `test-storage.js`, 2026-09-03 | **Unknown.** Rotate if it is the current secret key. |
| Five `ghp_` personal access tokens | `.memory/SUMMARY.md` (Sept 3), `TOURNAMENT_STATUS.md` (Mar 24) | **Unverified.** GitHub usually revokes leaked PATs on its own; revoke in GitHub settings to be sure. |
| Committed `.env.check` | history | Held anon JWTs (public by design) and a short-lived Vercel OIDC token (expired). |
| Legacy anon JWTs, built `dist-fix*/` bundles | history | Public by design; no action. |

The current tree holds no live credential (`node scripts/ci/live-credential-scan.mjs --tree`).

## Why the repository stays public

- The engine host fetches the canonical public repository to release
  (`docs/changelog/2026-11-04-host-fetches-canonical-public-engine-source.md`).
  Making it private breaks engine releases.
- CI runs about 3,400 workflow runs a day. On 2026-09-18 the private
  repository hit its Actions spending limit and CI stopped.
- Every value above is already in forks and clones. Hiding the repository
  or rewriting history (also refused by the "main: no rewinds" ruleset)
  would not un-publish anything. Rotation is the only real fix.

## What changed

- `scripts/ci/live-credential-scan.mjs`: scans what a change adds for
  credential shapes (Postgres URI with an inline password, privileged
  Supabase JWT, `sb_secret_`, Supabase management token, GitHub, AWS, Stripe
  live, Resend, Anthropic/OpenAI, Slack, private key blocks) and refuses a
  committed env file other than an example, sample or template. It never
  prints a value.
- `.husky/pre-commit`: runs it on the staged change.
- `.github/workflows/ci.yml`: job `credential_gate` runs it on the pull
  request or merge group diff; the required TypeScript Check refuses unless
  that job succeeded.
- `tests/a-live-credential-never-lands-in-a-tracked-file.law.test.ts`: one
  refusing case per rule, synthetic passthroughs, the August diff, the clean
  tree, the CLI, and the wiring.

## What only the owner can do (account security)

1. Supabase, legacy JWT secret: in the dashboard, move to a JWT signing key,
   wait at least one hour (the access-token lifetime), then revoke the
   legacy secret. The engine uses `auth.getUser`, so it does not verify
   HS256 locally and keeps working.
2. Supabase secret key: if the current `sb_secret_` key is the one from
   2026-09-03, create a new one, put it in the GitHub Actions secret, Vercel
   and the engine host `.env`, then delete the old one. Do the engine part
   in the maintenance window (4 to 6 AM Chicago), since the engine reads the
   key at start.
3. GitHub: revoke any personal access token created before 2026-09-04.
