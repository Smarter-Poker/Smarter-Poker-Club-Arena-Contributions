**Owner order November 21, 2026 02:22-02:23 Chicago (Claude session `session_01Gw7aDsC1z7GdpSYmDAM2kv`), the scheduled route since then:** Dan, verbatim: "CREATE A DEDICATED ENGINE CUT OFF SWITCH TO WORK DIRECTLY WITH THE PLO STRATEGY CHAT, HORSE ON OFF SWITCHES CHAT, ANTIGRAVITY COORDINATION CHAT AND THE HORSE DECISIONS CHAT." and "YOU OWN THIS CODE BASE AND MAKE ANY AND ALL DECISIONS AND CHOICES ON HOW THIS IS DONE. LAUNCH A SWARM TO HELP WITH THIS. I WANT A ENGINE CUT OVER EVERY 3 HOURS." The certified cutover is now SCHEDULED every three hours at 01:00, 04:00, 07:00, 10:00, 13:00, 16:00, 19:00 and 22:00 America/Chicago (04:00 stays an anchor; fall-back 01:00 is one cycle, the first), through the same route: `stage-engine-release.yml` prepares protected main once per cycle at cycle minus 30 minutes, the single receiver `auto-deploy-hetzner.yml` admits it, and `engine-release-transaction.sh` drains, freezes, proves, seals or rolls back, and thaws. Selected by `server/src/maintenance/maintenanceSchedulePolicy.json` (`frequency: "three-hourly"`; `"daily"` reverts with one field). Until a release carrying the schedule seals, only the 04:00 anchor is prepared. No player announcement beyond the engine's two-minute last-hand drain. Window migrations and the nightly schema freeze stay at 04:00. Booked owner windows still work and never break within an hour of a cycle. The lane contract and the cutover log (issue #11599) are in [`docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md`](docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md). Section 13 below is read with this order.

**Owner standing order November 20, 2026 15:16 Chicago (supersedes the 04:00-only rule below until he withdraws it):** Dan, verbatim: "WE ARE SCHEDULING CUT OVERS EVER 3 HOURS MOVING FORWARD UNTIL ANY AND ALL CORRECTIONS ARE FINISHED. NOT OCNES AT 4AM. MAKE SURE YOU ARE COORDINATING AND SCHEDULING ENGINE UPDATES AND CUT OVERS EVERY 3 HOURS UNTIL FURTHER NOTICE." Since November 21 02:22 Chicago the scheduled three-hourly route above carries this order; extra cutovers still run as single-use owner windows, each booked with `scripts/release/book-owner-engine-window.py --no-advance-notice` (standing no-announcement order of November 17) and run per [`docs/ENGINE-OWNER-WINDOW-CUTOVER-PLAYBOOK.md`](docs/ENGINE-OWNER-WINDOW-CUTOVER-PLAYBOOK.md); the 04:00 daily route still runs. Exactly ONE release custodian books, dispatches and pauses/resumes installers per window, named in `COORDINATION-INBOX.md`; every other lane merges its engine fixes with green checks and installed migrations before the booking merges, and makes no release-control edits or database windows from booking merge until SEALED. A second Stage dispatch for a window that is already claimed is refused on the host but still fails a receiver and raises a false release alert, so never send one. Every certification, admission, drain, freeze, rollback, seal and thaw safeguard still applies; only the 04:00-only timing is lifted.

**Owner direction November 6, 2026 (chat `01a1b095-8bd5-7d42-afcf-1a0843448274`):** All engine upgrades are staged and certified on isolated Backup during the day. Production replacements require certification for the exact version and may activate ONLY in the 04:00-04:05 America/Chicago maintenance window, after the 03:58 notice and all existing custody, freeze, proof, rollback and thaw safeguards. The temporary Phase1 hourly exception and historical urgent/degraded/owner-window replacement exceptions are revoked. A successful sealed release triggers a fresh Backup copy. Agents work in owned branches and merge through required checks; they never edit the live engine or a shared running Backup directly. A failed or missing certificate leaves the current engine running. Source preparation and non-engine delivery continue throughout the day.

Use the [Backup and daily engine launch runbook](PUBLISHING.md#backup-and-daily-engine-launch) for candidate selection, certification, activation and verification, and [`docs/ENGINE-RELEASE-RUNBOOK.md`](docs/ENGINE-RELEASE-RUNBOOK.md) for the step-by-step procedure an agent follows unprompted. Hourly tournament breaks remain independent.

**Non-engine delivery: push, publish, verify and finish immediately; never wait for an engine window.** Apply the maintenance cutover only to an actual engine replacement or a specifically identified dependency on new engine behavior. A Club Arena client using existing engine APIs, an unrelated pending engine release, and a generic engine-health check do not create that dependency. Required checks and normal client publication/live proof still apply.

> **Current owner instruction (September 17):** Use [PUBLISHING.md](PUBLISHING.md) for the active push, protected merge, publication and live-verification procedure. Each authorized agent owns its delivery independently and may work and publish in parallel. There is no restoration-owner approval or numbered release queue. This later owner instruction supersedes conflicting historical release directions below. Retired local/custom publishers, autopilot, watchdog/repair release paths and external error telemetry remain inactive. Preserve required technical checks, production safeguards and other agents’ work. The human-only approval restriction is revoked; Silent Revert Guard reports findings for review and is not a merge gate.

# Club Arena -- Agent Instructions

## ↗ RESUMING THE ENGINE-RESTART PROGRAMME? READ `docs/HANDOFF_CURRENT_STATE.md`

The hourly `:55` engine break and platform freeze are RETIRED (October 20,
2026): the engine resets once a day at 04:00 America/Chicago (section 13).
If you are picking up the historical engine-restart work, the state, every measured baseline, the open
defects and the exact next actions are in
[`docs/HANDOFF_CURRENT_STATE.md`](./docs/HANDOFF_CURRENT_STATE.md) - a 9-phase
programme; phases 1-3 built (phase 1 merged + live, phases 2+3 in PR #2715),
next is phase 4 (thaw installments). The plan is
[`docs/ENGINE-RESTART-PROGRAMME.md`](./docs/ENGINE-RESTART-PROGRAMME.md).

Read it before touching `server/src/maintenance/**`,
`server/src/engine/ServerTableEngineBase.ts`,
`.github/workflows/auto-deploy-hetzner.yml` or
`.github/scripts/audit-engine-provenance.sh`. It records three separate guards that
read as armed while being unreachable, and one trap where a metric reaching
zero means the opposite of success.

---

## ↗ RESUMING THE CLUB OPERATIONS UPGRADE? READ `docs/HANDOFF-2026-09-03-club-operations-upgrade.md`

A DIFFERENT programme from the one above, and a different handoff file. If you
are picking up Dan's 8-phase upgrade of the club operator workspace
(`/hub/club-arena/clubs/:club/operations` and its 26 sub pages), the current
state, every live measurement, the defect register and the exact next actions
are in
[`docs/HANDOFF-2026-09-03-club-operations-upgrade.md`](./docs/HANDOFF-2026-09-03-club-operations-upgrade.md).
Phases 1-3 of 8 are merged (squash `c22a3bb00`) and live; phase 4 is the club
dashboard, and it starts on a fresh branch off `main`. The plan is
[`docs/club-operations/OPERATIONS-UPGRADE-PLAN.md`](./docs/club-operations/OPERATIONS-UPGRADE-PLAN.md).

## ↗ REDESIGNING A PAGE, SUB PAGE OR WORKSPACE? READ `.claude/skills/smarter-design/SKILL.md`

**Owner ruling, November 27, 2026.** Dan, verbatim, on a page rebuilt from the
painted console plates: "THAT IS NOT THE #SMARTERDESIGN. WTF?!" and, the same
day, "DO NOT USE THOSE BULKY FRAMES, THATS THE OLD STYLE... USE THE
#SMARTERDESIGN STYLE". A routed page, sub page or workspace is rebuilt in
**#SmarterDesign**: the arena workspace look of Player Management, the Cashier,
Club Data and every Club Operations page (illustrated mast with the chrome "?",
thin chrome cases, chrome readout tiles, chrome keys that light blue when
selected, chrome rows). The standard, its kit, the reference pages, the traps
and a full-page before/after render harness are in

[`.claude/skills/smarter-design/SKILL.md`](./.claude/skills/smarter-design/SKILL.md)

Read it in full before touching a page and pass it to any subagent you spawn.
Never put the painted plates (`src/components/console/SpadeConsole`, `sc-*`
plate classes, painted frame art) on a page; the Club Operations pages are
pinned by `tests/club-operations-pages-stay-smarterdesign.law.test.ts`.
Show Dan before/after screenshots and get his approval before pushing a design.

The **#ClubArenaConsole** painted-chassis standard,
[`.claude/skills/club-arena-console/SKILL.md`](./.claude/skills/club-arena-console/SKILL.md),
governs popups, modals, sheets and dialogs (see the split table in the
smarter-design skill, section 1) and any surface Dan names #ClubArenaConsole
or a specific painted master for.

---

## ↗ START HERE: current operating references

Read root `AGENTS.md`, `AGENT-PLAYBOOK.md` and `docs/agent-policy/REFERENCE-INDEX.md` at task start and every resumption. They link to the current owner policy, operating law and hardening standard. Read `PUBLISHING.md` for delivery. Later owner instructions govern operating authority; the product and financial laws below remain applicable within the assigned scope. Historical programmes are not automatic assignments.

## 1. DEPLOYMENT PIPELINE

Club Arena is a Vite + React SPA published to its own Hetzner static origin.
The World Hub serves `/hub/club-arena/*` through a rewrite to that origin;
Club Arena releases do not deploy through the World Hub repo. See section 1.1.

### 1.1 How your work reaches production

Follow [PUBLISHING.md](PUBLISHING.md): owned branch, existing or new PR,
actual required checks, protected squash merge, existing publisher, live proof.
The authorized agent owns the merge and verification. All tasks can proceed
independently; disabled autopilot and numbered delivery queues are not prerequisites.

`publish-club-arena.yml` builds through GitHub and publishes the client to
Hetzner's static origin. World Hub rewrites `/hub/club-arena/*` to that origin;
a Club Arena release does not rebuild World Hub. Preserve append-only assets,
the atomic origin switch and the existing publisher's concurrency controls.

Verify the selected client revision at both
`https://ca-static.smarter.poker/build-info.json` and
`https://smarter.poker/hub/club-arena/build-info.json`.
For engine changes, record `stage-engine-release.yml` -> selected runtime
component revision -> `auto-deploy-hetzner.yml`, then verify the sealed release,
`https://engine.smarter.poker/health` and applicable post-deployment proof.
The component revision need not equal a later documentation-only main revision.
With concurrent merges, verify the actual selected protected revision contains
your change instead of overwriting a newer release to force an older SHA.

**Why it used to go through the World Hub, and why it stopped (2026-09-03).**
`smarter.poker/hub/club-arena` is a path on the World Hub's Vercel deployment,
and until today the only way a file got there was to commit it into that
repo's `public/` tree: every Club Arena merge produced a
`chore(club-arena): sync build` commit in the World Hub and a 4-5 minute
rebuild of the entire World Hub, twenty times a day. The origin removes both.
The browser never sees the origin's hostname - Vercel proxies the rewrite -
so section 7's "everything from smarter.poker" still holds for the player;
what changed is where Vercel fetches the bytes from.

**The origin keeps old assets.** A player whose tab still holds the previous
`index.html` asks for the previous hashed chunks mid-hand. `/assets/*` and
`/fonts/*` are served from an APPEND-ONLY pool: the publisher never `--delete`s
or overwrites a runtime URL. Do not "clean up" the pool by removing what is not
in the current bundle - that is the 404 the old sync's retention logic existed
to prevent.

**A failed publish has one repair path.** `production-integrity-audit.yml`
compares production to `main` and reports drift, but it is deliberately
read-only: it cannot retry, dispatch, open a pull request, toggle a workflow,
or publish. Inspect the failed owning workflow, fix the root cause, and send
`publish-club-arena` with the exact full current-main SHA through reviewed
default-branch authority. No timer, watcher, World Hub job, or workstation
script is a release fallback.

**There is no second publisher.** `tests/no-commit-left-behind.law.test.ts`
counts publishers and requires exactly one. Club Arena's own `vercel.json`
still has `deploymentEnabled: false`; the bundle is served through the World
Hub's rewrite, never from a Vercel project of its own.

**Local preview:**

```bash
cd ~/Documents/club-arena && npm run dev
```

The Vite dev server is the local preview. `sync-club-arena.sh` in the World
Hub repo (which copied a build into `public/hub/club-arena/` for a local
Next.js preview) is retired with the sync; the World Hub's dev server proxies
the rewrite to the live origin instead.

### 1.1.6 Build and runner authority

Inspect the current tracked workflows for their actual runner, install, build and required-check configuration. The approved production route uses GitHub/provider compute. Historical runner counts, speed estimates and local/custom replacement guides are retired. Do not re-register retired runners or infer successful execution from source configuration alone.

### 1.2 World Hub Boundary (Not A Club Arena Publisher)

- World Hub carries the public rewrite and its separately owned operations API.
- Club Arena frontend and engine releases never invoke a World Hub or Vercel
  deployment, token, hook, or project.

### 1.2.5 Submission through live verification

Follow `PUBLISHING.md`. The authorized agent finds or creates its PR, handles required checks, completes protected squash merge, and verifies the selected client/engine component. Do not depend on disabled proposal/merge helpers. A newer containing revision can satisfy delivery; an open PR or push cannot.

**Push with `bash scripts/agent-push.sh` from your own worktree (2026-11-05).** Two failures cost agents a session: over SSH the minutes-long `.husky/pre-push` hook leaves the connection idle and git then exits 141 (SIGPIPE) after the hook passes, with no ref pushed and no error text; and pushing to a bare HTTPS URL is refused by the hook with `[push baseline] UNKNOWN: Push destination tracking main is unavailable`. The helper keeps the remote name `origin`, fetches `origin main`, pushes over HTTPS with `gh` credentials and stdin closed, returns git's real exit code, then compares `git ls-remote origin refs/heads/<branch>` with HEAD and exits 3 if the ref did not land. It refuses the shared clone, `main` and a detached HEAD, and never forces or skips hooks.

**Engine and Backup hosts: one fail-closed route (2026-11-08).** On 2026-11-07 about 22:00 Chicago an agent's failed logins to engine-01 made its fail2ban jail (4 tries, 24 h) ban the Ops Mac's address for a day, cutting every agent off production. From the Mac reach engine-01 (`5.161.252.33`, engine.smarter.poker) only as `ssh ca-engine` and the Backup host (`5.161.236.0`) only as `ssh ca-backup`: the `~/.ssh/config` blocks for those names, which also match the raw addresses, pin the one correct key with IdentitiesOnly, BatchMode, PreferredAuthentications=publickey, NumberOfPasswordPrompts=0 and a ConnectTimeout, so a bad login fails once and stops. Never pass another `-i` key, turn BatchMode off, or `-F` another config for these hosts, and never retry a refused connection - one refusal means stop and report; a second attempt can extend a ban. Read-only checks still go through their workflows first. Any repo script, runbook or workflow that calls ssh/scp/rsync to either host must carry BatchMode=yes, IdentitiesOnly=yes with one `-i` key and ConnectTimeout (or use the alias): `tests/an-agent-cannot-lock-the-mac-out-of-production.law.test.ts`.

**Solver PCs M1/M2 (2026-11-08).** Reach them only with `~/.smarter-poker/ops/solver-host.sh check` (or `m1|m2 <command>`, `scp`). The agent terminal has no macOS Local Network permission, so a plain ping/nc/ssh always reads them as down; a session that believed this stalled R8 for 11 hours and asked Dan to wake PCs that were on. Never report M1/M2 down without a failed `solver-host.sh check`. Only the solver-round single writer in HORSE-LANES-STATUS.md runs work on them.

**Database checks use the workflow's identity, never a copied key (2026-11-08).** Run a read-only check against production through its workflow, whose database identity is the repository secret (the V31 pre-screen: `Explicit V31 Offline Qualification`, `operation: prescreen`). Never reveal an API key through the Supabase CLI (`projects api-keys`) or the Management API (`?reveal=true`), never source a `.env` file, and never write a key to a new file. An agent did all three to run a local check (`.agent/audits/2026-11-08-SECURITY-INCIDENT-prescreen-credential-copy.md`).

**Never print another process's command line or environment (2026-11-10).** Do not run `pgrep -fl`, `pgrep -a`, `ps e`, `ps eww`, `ps -o args` / `ps aux` without filtering, `env`, `printenv`, `set` or `cat /proc/*/environ` on the Mac, the engine hosts or a runner: other agents' and tools' processes carry tokens in their arguments, and the output lands in your transcript. To check whether a process runs, print only its pid and executable name (`pgrep -x <name>`, `ps -axo pid=,comm=`). A thin-pool agent's `pgrep -fl` put other processes' credentials into its session transcript (`.agent/audits/2026-11-10-SECURITY-INCIDENT-process-listing-credential-exposure.md`).

### 1.3 Never Do

- Never run `vercel deploy` or `vercel --prod` in the Club Arena directory
- Never push to or test on `club-arena.vercel.app`
- Never call any deploy hook URL
- Never add iframe code (`window.parent`, `postMessage`, `ClubArenaEmbed`).
  **The one sanctioned iframe is `src/components/table/HubFrame.tsx`** (Dan's
  ruling 2026-09-04): a same-origin frame that shows a World Hub page
  (Social, Media, Trivia, Training, the Hub itself) INSIDE a "+" tab, so the
  tab strip and every running table stay mounted - "it's basically opening
  up a new browser tab internally, it shouldn't be limited to just poker".
  It uses no postMessage and no `window.parent` (same origin lets it read the
  frame's location and listen on its document directly), it is the only
  `<iframe>` element in `src/`, and `tests/hub-tab-is-a-browser-tab.law.test.ts`
  keeps it that wide. Never embed Club Arena inside anything, never bridge with
  postMessage, and never add a second frame: the rule is unchanged except for
  that one file. `docs/changelog/2026-09-04-the-plus-tab-is-a-browser-tab.md`.
- Never add `VITE_` prefixed secret keys (use server-side API routes)
- Never re-create `public/hub/club-arena/` in the World Hub. It was DELETED on
  2026-09-02 when Club Arena moved to its own origin, and Next.js serves
  `public/` BEFORE the rewrite, so a file there silently shadows the live
  bundle. `tests/club-arena-is-a-rewrite.test.mjs` in the World Hub fails CI if
  it comes back.

### 1.4 Claiming Success

You may only say a change is deployed after the required checks and merge are
green, the owning Club Arena Hetzner workflow is terminal-success, and the
exact merged SHA is independently visible on the corresponding live endpoint.
Never say "should be live in a few minutes" or "deploy triggered."

---

## 2. INFRASTRUCTURE

| Service   | Purpose                                     | Location / authority                                                        |
| --------- | ------------------------------------------- | --------------------------------------------------------------------------- |
| Hetzner   | Club Arena frontend origin and poker engine | Club Arena workflows `publish-club-arena.yml` and `auto-deploy-hetzner.yml` |
| World Hub | Public rewrite and separate operations API  | World Hub's own gated release; never a Club Arena publisher                 |
| Supabase  | Database + Auth + Realtime                  | Club Arena's configured Supabase project                                    |

### Hetzner VPS (Poker Engine Server)

- Runs server-authoritative game engine: `server/src/index.ts`
- ALL game logic lives here: HandController, ServerTableEngine, all engines
- HTTP endpoints: POST /action, POST /timebank, GET /actions, GET /health
- Uses `SUPABASE_SERVICE_ROLE_KEY` (bypasses RLS)
- The engine is ONE core and horse Monte Carlo was 90% of it (profiled
  2026-09-04). `server/src/engine/EquityLoadGovernor.ts` scales the sample
  when the event loop saturates; `/health.equityGovernor.scale < 1` means the
  core is hot. If a timer, refresh or sweep "times out" while Postgres is
  fast, look at the loop first. `docs/changelog/2026-09-04-equity-load-governor.md`.

### Supabase

- PostgreSQL: tables, table_seats, table_hole_cards, hand_history
- Auth: JWT-based, shared with smarter.poker frontend
- Realtime: WebSocket broadcasts to connected clients
- RLS: Protects hole cards (users can only read own cards)
- Schema changes MUST be SQL migration files in `supabase/migrations/`
- **You do not choose the version. Ask for one:**
  `bash scripts/reserve-migration-version.sh <lower_snake_case_slug>` prints the
  path and creates the file. It checks this tree, `origin/main`, and every
  sibling worktree on this machine, which is the one that matters - a migration
  in another agent's tree is not on origin yet, so nothing you fetch can show it
  to you. A hand-typed timestamp collided twice in one day on 2026-09-04, and
  `20260831235992` and `20260831b` on main are what earlier agents reached for
  when the obvious name was already taken.

### Production DDL policy (added 2026-08-31 after the PGRST002 503 outage — BINDING)

Every DDL statement (CREATE/ALTER of tables, views, functions, types, triggers,
COMMENT) fires Supabase's `pgrst_ddl_watch` event trigger, which makes PostgREST
reload its entire schema cache. On this database (~970 relations, ~2,700
functions) one reload takes **~28 seconds**. On 2026-08-31 the `authenticator`
role's default 8s statement_timeout killed that reload query every time, and the
resulting PGRST002 retry loop 503'd up to 28% of live traffic (seating and
dealing included). Fixed by the `fix_pgrst002_schema_cache_timeout` migration:
`authenticator` statement_timeout is now 5min (service_role pinned to its
previous effective 8s). Do not revert either setting in any "hardening" pass.

Rules for every agent working this project:

1. Wrap ALL DDL for one change in a SINGLE transaction (one migration = one
   BEGIN/COMMIT). Postgres coalesces the reload NOTIFYs inside one transaction;
   ten separate statements outside a transaction = up to ten 28-second reloads.
2. Do not apply migrations in a retry loop. If a migration fails, read the
   error; re-running the whole batch every minute multiplies reloads.
3. No DDL probes against production (CREATE TEMP TABLE is fine — pg_temp is
   filtered — but CREATE/DROP INDEX cycles, scratch tables, or CREATE OR
   REPLACE FUNCTION as a "test" are not).
4. Batch related migrations. During US daytime peak, prefer one consolidated
   apply over many small ones.
5. GRANT/REVOKE do NOT trigger reloads (not in pgrst_ddl_watch's list) — runtime
   grant churn is a non-issue for this outage class.
6. Client resilience for the residual window lives in
   `src/lib/pgrstRetryFetch.ts` (web) and the `global.fetch` wrapper in
   `server/src/services/supabase/client.ts` (engine): both retry only
   pre-execution 503s (PGRST001/002/003). Do not remove them, and do not
   "extend" them to retry other 5xx — replaying an executed write is a
   money-integrity hazard.
7. **A PROBE NEVER CARRIES DDL, AND A CURSOR TABLE NEVER CARRIES A FOREIGN
   KEY TO A HOT TABLE (2026-09-08, after a 4-minute production outage).** An
   agent probed a migration by running it inside a transaction - `CREATE
TABLE ... REFERENCES public.tournaments(id)` followed by ~10 s of function
   work - then the client hung. Adding a foreign key takes SHARE ROW EXCLUSIVE
   on the referenced table for the rest of the transaction, so every writer to
   `tournaments` (the engine, the per-minute reconcile crons) queued behind it,
   and Postgres was hard-killed at 22:53:36 UTC and came back at 22:57:05 with
   "not properly shut down; automatic recovery". Rule 3 already said no DDL
   probes; this is what it costs. So: probe a function by timing its QUERY, or
   build its fixture in `pg_temp`; apply DDL in its own short transaction with
   `lock_timeout` set, detached from any tool that can time out and kill the
   client; and a scan/cache/cursor table that references a hot relation gets
   NO foreign key - an orphan row in a scan log is harmless, a lock on
   `tournaments` is not.
   `docs/changelog/2026-09-08-deep-sweep-two-and-the-probe-that-took-the-database-down.md`.
   **Try a draft migration on a copy (2026-12-03).** From your pushed branch,
   `bash scripts/dev/rehearse-migration.sh [verify.sql] [--wait]` sends the
   manual door of `window-migrations-install-before-merge.yml` from main: the
   branch's added or changed migrations install into a throwaway schema-only
   copy of production (no rows) through the same rehearsal and DDL-guard jobs
   a pull request gets, `verify.sql` runs there with its output and timing in
   the run summary, and `--wait` exits 0 installed, 1 refused, 3 could not tell.
8. **THE DATABASE REFUSES MIGRATIONS INSIDE THE HOURLY BREAK WINDOW
   (2026-09-10).** This is now a DDL-only guard; it never freezes players and is
   not an engine reset (the engine resets once daily at 04:00 Chicago,
   section 13). The window is minute-of-hour :50-:03 UTC. A migration at
   23:52:36 UTC on 2026-09-09 landed on the :53 announcement and cancelled
   the 00:00 break (section 13). Event triggers `ca_break_window_refuses_ddl`
   and `ca_break_window_refuses_drops` now abort any non-temporary DDL from a
   session that logs in as `postgres` or a member of it (the management API
   and MCP, psql, the pooler, the CLI, the dashboard) while
   `fn_ca_break_window_refuses_migrations(now())` says so. The whole
   transaction rolls back, so nothing reloads and no history row is written.
   pg_cron, Supabase's own roles, PostgREST and temporary objects are never
   refused. If you are refused, check `date -u` and apply it ONCE after :03,
   never in a retry loop (rule 2). An emergency fix that cannot wait puts
   `SET LOCAL ca.break_window_migration_override = '<why this cannot wait>';`
   right after its `BEGIN;` - a reason, not a switch, honoured for that one
   transaction and recorded in `public.ca_break_window_migration_overrides`.
   Never disable the triggers to get a migration in, and never move the
   window without moving `tests/the-break-clocks-agree.law.test.ts` in the
   same commit. A trigger on `supabase_migrations.schema_migrations` looks
   like the obvious place and is wrong here: a migration with its own
   BEGIN/COMMIT has already committed when the management API writes its
   history row (measured by xmin). The Supabase MCP's `list_migrations` is
   refused inside the window too, and should be avoided outside it: before
   `list_migrations` and `apply_migration` it runs five no-op `ALTER TABLE
supabase_migrations.schema_migrations ADD COLUMN IF NOT EXISTS`, and each
   call reloads PostgREST (~140 a day measured). To see what is applied, run
   `SELECT version, name FROM supabase_migrations.schema_migrations` through
   `execute_sql` - it reads the same history with no DDL.
   `docs/changelog/2026-09-10-the-database-refuses-migrations-inside-the-break-window.md`.
9. **A MIGRATION NEVER HOLDS THE LIVE TABLES HOSTAGE (2026-10-22).** Never
   retry `LOCK TABLE` in a loop. A queued ACCESS EXCLUSIVE request blocks every
   new reader and writer behind it, so a 300 s loop of 200 ms tries on
   clubs/tables/hand_history (Midway rake-cap migration, 02:34 and 02:48 UTC)
   timed out hand commits and killed 32 table engines in 15 minutes. Take the
   lock once with a short `lock_timeout`; if refused, apply again later. The
   database enforces it: `fn_ca_writer_lock_sentinel` (cron every 5 s) cancels
   any direct session older than 15 s that queues or holds a writer-blocking
   lock on a table in any schema this project owns while it is queued or
   blocking someone (it terminates a holder that is idle in transaction), and
   records it in `ca_writer_lock_sentinel_cancels`. Until 2026-12-02 it read
   `public` only: a probe that ran DROP/CREATE TRIGGER on
   `smarter_private.hand_submission_dispositions` and then a 35 s query in the
   same transaction (rule 7, again) held every hand save for 38 s, 63 table
   engines fenced themselves and three events froze for twenty minutes.
   Pinned by `tests/a-migration-never-holds-the-live-tables-hostage.law.test.ts`
   and `tests/the-writer-lock-sentinel-guards-every-schema.law.test.ts`;
   since the same day every relation in `smarter_private` is also refused
   manual DDL before its lock (`ca_live_schemas`,
   `tests/a-manual-session-never-locks-smarter-private.law.test.ts`);
   `docs/changelog/2026-12-02-a-probe-locked-the-hand-save-and-three-events-froze.md`.
10. **A MIGRATION THAT NEEDS THE LIVE TABLES WAITS FOR THE DAILY BREAK
    (2026-10-22).** clubs, tables and hand_history are held by some
    transaction in effectively every instant of play, so a migration that
    needs ACCESS EXCLUSIVE (or SHARE / SHARE ROW EXCLUSIVE / EXCLUSIVE) on a
    hot table is never applied during play. Put
    `-- @install-window: daily-maintenance` on a line of its own in its
    header. Apply Merged Migration then refuses it as QUEUED (nothing sent),
    and the daily 03:30 America/Chicago run of `stage-engine-release.yml`
    (job `window-migrations`, `scripts/ci/install-window-migrations.mjs`)
    installs every queued file inside the 04:00 freeze: one transaction and
    one attempt per file through the same applier, the documented override
    reason recorded in `ca_break_window_migration_overrides`, 1 s
    `lock_timeout`, 5 s statements and an 8 s budget asserted before COMMIT
    (well under the sentinel's 15 s), started only while the break is
    counting down with a confirmed freeze and at least 150 s before its end,
    committed only with 100 s to spare before the thaw. A refusal rolls that
    file back alone, leaves it queued for the next day and turns the run red
    naming it; the queued files behind it are still sent once each (since
    2026-11-07; an UNKNOWN outcome still stops the run). A file may name
    the hot relations it locks on one `-- @locks: public.clubs, public.tables`
    line: the installer then sends undeclared files first (oldest first), then
    declared files grouped by shared relation and oldest first, and a skipped
    file's line names the relation it lost; the line orders only and never
    widens a timeout or earns a retry. For a declared file, inside the
    confirmed freeze only, the installer terminates postgres-family sessions
    left idle in transaction on a declared relation just before the one
    attempt and records each in `ca_window_install_terminations`; it never
    touches an active query, a superuser, a Supabase role or pg_cron. "Queued" is simply "on main and not in schema_migrations"; never
    apply a declared file by hand or through the MCP. Window files may not
    set their own override, freeze bypass, longer timeouts, sleeps, blocking
    advisory locks or CONCURRENTLY preambles, and the freeze still refuses
    writes to money and seat rows, so keep them to DDL. Pinned by
    `tests/a-window-migration-waits-for-the-daily-break.law.test.ts`; native
    proof `scripts/ci/test-maintenance-window-migrations.sh`.
    `docs/changelog/2026-10-22-a-migration-that-needs-the-live-tables-waits-for-the-daily-break.md`.
11. **A MIGRATION REACHES PRODUCTION ONLY FROM PROTECTED MAIN (owner
    instruction, 2026-10-25).** Merge first; every same-repository merge into
    main dispatches each added or modified migration to `apply-merged-migration.yml`
    (`dispatch-merged-migrations.yml`, on the merge's own `closed` event,
    whoever merged), which sends the merged bytes once and answers
    ALREADY-APPLIED for a version production holds. Dispatch by hand only a
    file that run's summary names as not sent. Never apply from an
    unmerged branch, a local file or the Supabase MCP `apply_migration`: on
    2026-10-24/25 three migrations ran from still-open PRs and production held
    SQL that main had never seen until #8109 recorded it. Only an active
    outage that cannot wait for required checks may apply directly, and the
    same agent commits the byte-exact recording to main as its next step.
    Full rule: `PUBLISHING.md`. Pinned by
    `tests/unit/migrationsInstallFromMain.test.ts`.

---

## 3. Historical migration programme (task-specific reference)

This programme does not assign new work or override the current owner policy. Resume only the phase already authorized for this task, preserving actual migration prerequisites.

There is a server-authoritative migration in progress. Before ANY code work, read:

1. `MIGRATION-LAW.md` -- 11 laws governing all migration work
2. `MASTER-MIGRATION-DOCUMENT.md` -- Section 8 for current phase order
3. `MIGRATION-CHANGELOG.md` -- What's done, where to resume

Phase order (sacred):

```
STEP 1: RIP OUT client-side engine code
STEP 2: VERIFY CLEAN (grep confirms zero local authoritative state)
STEP 3: FIX SERVER BLOCKERS (card security, auto-fold, timer)
STEP 4: PORT CORE (PreciseActionTimer, ServerActionValidator, StateVerifier)
STEP 5: PORT SUPPORTING (TimeBankEngine, DisconnectEngine, PreActionEngine)
STEP 6: PORT ADVANCED (Straddle, RIT, Insurance, MixedGame, Rakeback)
STEP 7: TOURNAMENT & EXTRAS (ChipRace, TableBalancer, OFC, Telemetry)
STEP 8: TABLE SETTINGS & THEME CUSTOMIZATION (Bible V8 Chapter 11)
```

You CANNOT skip ahead. Every change: READ -> DOCUMENT -> CHANGE -> VERIFY -> LOG.

---

## 4. FIX-FIRST PROCEDURE

When auditing or reviewing code:

1. FIND an issue
2. FIX IT FULLY -- write the actual code, not just a note
3. MOVE ON to the next item
4. REPEAT until all items in the current phase are done

Do NOT audit 10 items and then ask "what should I fix?" -- fix them as you go.

---

## 4.5 NEVER HAND-PICK A MIGRATION VERSION (2026-09-04, BINDING)

**Always run:**

```bash
node scripts/new-migration.mjs "what it does"
```

Never type a `20260904...` version yourself, and never copy one from another
file and edit the digits.

### Why, measured

Over 24 hours this was the single biggest source of red CI in the repo:
**21 of ~62 real check failures** were one collision - 15 in `TypeScript Check`
(`Supabase Invariants - New Migration`) and 6 in `Client Unit Tests`
(`migrationVersionUniqueness`).

Agents pick the 14-digit version by hand, reach for a round number, and two of
them land on the same one. **Neither branch is wrong on its own** - each holds
one file, so both go green. The collision appears the moment the second branch
takes `main`, and then CI fails for work that was correct when it was written.
That is what "CI keeps failing for no reason" has been.

### It is not only a red build

Supabase keys `schema_migrations` on the version. Of two files sharing one,
**the second is SILENTLY NEVER APPLIED**. A migration that never ran is worse
than a failing test, because nothing tells you.

### What the script does that a timestamp cannot

It asks what is already taken - this tree, `origin/main`, **and every remote
branch** - and steps forward a second at a time until it finds a free version.
Checking the branches is the whole point: the version you collide with usually
lives on work nobody has merged yet, which no clock can see.

It writes the file from the correct skeleton too, including the single-
transaction requirement from the production DDL policy in section 2.

---

## 5. CODE SAFETY RULES

1. Use `.maybeSingle()` never `.single()` for Supabase queries
2. Always handle null/undefined gracefully in display components
3. No emoji in source files (breaks SWC compiler)
4. VIP levels must be validated before rendering badges
5. Format numbers with `.toLocaleString()`, never `.padStart()`
6. TypeScript: run `npx tsc --noEmit` before committing. Fix ALL errors first.
7. POPUPS (Dan 2026-08-20, binding): every popup/toast message renders with
   the First Letter Of Every Word Capitalized, and em dashes are FORBIDDEN in
   popup text. Enforced centrally in `src/utils/popupStyle.ts` via the Toast
   provider — never bypass the Toast layer with a hand-rolled popup, and never
   "fix" a message by disabling the transform. Identical popups also dedupe:
   do not build retry loops that re-toast the same message.

---

8. NEVER PUSH A RED TEST (Dan 2026-08-21, binding). `npx vitest run tests/` in
   `publish-club-arena.yml` is what PUBLISHES the bundle. A failing test does
   not fail a report - it stops the Hetzner-origin publish for every agent and every
   deploy, until a human notices. On 2026-08-21 that happened four times in one
   day, and every one was a test pushed alongside the feature it was meant to
   guard:
   - a test importing a component that had been deleted the day before;
   - a test reading `src/services/soundService.ts` when the file is
     `SoundService.ts` (macOS resolved it, Linux CI did not);
   - a spec asserting the engine sends `card_indices`, committed with no
     implementation beside it - by a commit whose message was "unblock the
     deploy gate";
   - a test still asserting the rounding rule that the same commit's feature
     had just replaced.

   THE RULES:
   - `.husky/pre-push` now runs the tests covering what you touched, in about
     four seconds. Do not `--no-verify` past it.
   - Reproduce the defect locally, implement the repair, and commit the passing
     regression with it. Never skip an applicable check to make a candidate
     pass. Keep unimplemented proposals in the task plan rather than treating
     a skipped spec as regression protection.
   - If you deliberately replace behaviour a test pins, UPDATE THAT TEST IN THE
     SAME COMMIT. "Someone else will fix the test" means "nobody ships until
     they do."
   - If you find main already red, fixing it comes before your own work
     (section 4, fix-first). You cannot ship past it anyway.

## 6. FILE MAP

```
src/App.tsx              React Router (70+ routes)
src/pages/               Page components
src/components/          Shared components (club/, common/, vip/)
src/services/            API services (ClubService, TableService, TournamentService)
src/lib/supabase.ts      Supabase client
src/types/               TypeScript types
server/src/index.ts      Game engine server (Hetzner)
```

Production URL: `https://smarter.poker/hub/club-arena/`
Built files: published to `https://ca-static.smarter.poker` (`/srv/club-arena`
on the Hetzner origin: `releases/<ca_sha>/` + an atomically swapped `current`
symlink + an additive `pool/`). NOT the World Hub repo - that path is gone.
API routes: `Smarter-Poker-World-Hub/pages/api/club-arena/`

---

## 7. ARCHITECTURE

Club Arena is a Vite + React SPA inside the smarter.poker Next.js app:

- Production: `smarter.poker/hub/club-arena/*` is a World Hub REWRITE to `https://ca-static.smarter.poker` (Club Arena's own static origin, see 1.1). Nothing lives in the World Hub `public/` tree - that directory was deleted 2026-09-02 and must not come back.
- Build: Vite produces `dist/`, which `publish-club-arena.yml` rsyncs to the
  origin. The World Hub carries ONE rewrite, `/hub/club-arena/:path*` ->
  `https://ca-static.smarter.poker/:path*`, so the browser never sees the
  origin hostname and the shared `smarter-poker-auth` session is untouched.
- Routing: SPA fallback rewrites unmatched routes to `index.html`
- Auth: Same-origin Supabase session via `smarter-poker-auth` localStorage key

NO iframe. NO postMessage. NO proxy. Everything from smarter.poker. (The one
sanctioned iframe, `HubFrame`, frames smarter.poker's OWN World Hub pages
inside a "+" tab - same origin, no bridge; see 1.3.)

---

## 8. TECH STACK

Vite + React 19 + TypeScript, React Router v7, Supabase (PostgreSQL + Auth + Realtime),
CSS Modules + global CSS.

---

## 9. KNOWN BUG PATTERNS (fixed, don't reintroduce)

- Bad Beat Jackpot: Use `num.toLocaleString()`, NOT `padStart(9, '0')`
- VIP Badge: Validate level against valid list before rendering, return null for invalid
- Promotion types: Format raw DB enums (HIGH_HAND -> "High Hand") before display
- Negative VIP points: Guard against currentPoints >= nextTierPoints
- Bottom nav labels: Keep short ("Msgs" not "Messages") to prevent truncation

---

## 10. WORKING RULES (set by Dan, binding)

1. One step at a time. Finish and verify before the next.
2. Do it right, not fast. No band-aids.
3. However long it takes. Scope honestly.
4. Verify on real hardware. "It compiles" is not verification.
5. No emoji in code. Never call AI players "bots" (they are horses).
6. Mobile-first. 375px first, then scale up.
7. Never ask permission for obvious work. Just do it.
8. When corrected, change course immediately.
9. Write it down — in your OWN file: `docs/changelog/YYYY-MM-DD-<slug>.md`.
   Do NOT append to `MIGRATION-CHANGELOG.md`. It is frozen as history.
   Measured 2026-08-26: it was the single biggest source of merge conflict in
   this repo — 18 of 108 conflicting pull requests, ahead of both TablePage.tsx
   and ClubHomePage.tsx — because every agent was told to append to the same
   last line of the same 950KB file. Two files written independently cannot
   conflict. See `docs/changelog/README.md`.

---

---

## 10.5 HORSES ARE PLAYERS (Dan, 2026-08-27, BINDING — NO EXCEPTIONS)

**Dan, verbatim: "HORSES ARE NEVER EVER DISCLUDED BY DESIGN ON ANYTHING! THEY
MUST ALWAYS BE TREATED LIKE REAL LIVE PLAYERS!"**

This is a HARD LAW. It outranks any optimisation, any convenience, and any
assumption you arrive with. If you are writing a filter, a report, a payout, a
rule, a limit, a stat, a sweep or a guard, and you find yourself typing
`is_horse` in order to leave horses OUT of something a human would get — stop.
You are writing a bug.

### The rule

A horse pays the same buy-in, out of the same club wallet, through the same
RPCs, and sits in the same seat as anybody else. Therefore a horse:

- **EARNS** everything a human earns from the same action — VIP points, agent
  and super-agent commissions, `player_stats`, rakeback basis, leaderboard
  position, achievements, anything downstream of play or of rake;
- **IS PAID** everything a human is paid — prizes, bounties, refunds,
  shortfall back-pay, jackpots. Never "skip the horses" on a repayment.
  Dan, 2026-11-08, HARD RULE: "HORSES GET REFUNDED EXACTLY THE SAME AS A HUMAN
  100% OF THE TIME!" That covers every closure, cancellation and retirement,
  horse-only events included. There is no "no refunds to horse entries" rule;
  Dan never ordered one. Pinned by
  `tests/a-refund-never-reads-horse-identity.law.test.ts`;
- **IS SUBJECT TO** every rule a human is subject to — nit/VPIP eviction,
  limits, guards, integrity checks;
- **COUNTS** everywhere a human counts — player counts, engine provisioning,
  table liveness, conservation and reconciliation totals;
- **IS NEVER** silently filtered out of a report, a total, or a ledger.

### Owner update, October 27, 2026: one policy for every opponent

Dan: "HORSES SHOULD BE PLAYING AGAINST EACH OTHER AND OTHER HUMANS THE SAME
WAY THEY ARE PLAYING AGAINST WOOWOO OR EMO". This supersedes the October 25
human-only Omaha presumption. Every unknown Omaha opponent receives the same
aggressive-raiser prior until that opponent's public play disproves it.
Observed play and game context drive adaptations; player names and human/horse
labels do not select a strategy. Hold'em retains its existing common prior.
Private opponent cards and coordinated horse decisions remain forbidden.

### What is still allowed

`is_horse` remains legitimate for exactly two things:

1. **Identification** — surfacing the flag as DATA (a badge, a column, a
   roster field), or the horse-specific plumbing that creates, seats, funds
   and steers the fleet (`fn_register_horse_for_tournament`,
   `fn_seed_horses_to_floor`, `autoRebuyHorse`, HorseLogic, and so on). Those
   spawn and drive horses; they do not deny horses anything.
2. **The horse's input device.** A horse has no browser, so the engine
   supplies what a browser would: HorseLogic chooses its actions,
   `scheduleHorseAction` submits them inside the SAME turn timer a human
   gets, a synthetic heartbeat keeps its seat alive, and `autoRebuyHorse`
   funds its rebuy. Those exist to make a horse EQUAL to a human, not to
   give it a different deal. They are the only legitimate horse branch.

**THERE IS NO "EQUAL OUTCOME BY A DIFFERENT MECHANISM" EXEMPTION.** I proposed
one on 2026-08-27 — arguing a horse did not need the five-second rebuy pause
because `autoRebuyHorse` got it back another way — and Dan rejected it
outright:

> "TABLES ARE DESIGNED TO BE USED BY EVERYONE, EVERY HORSE OR HUMAN PLAYER
> NEEDS TO BE TREATED 100% EXACTLY THE SAME ALL ACROSS THE BOARD IN EVERYTHING
> FOR THE CLUB ARENA. YES IT STILL NEEDS TO THE SAME 5 SECOND PAUSE TO REBUY.
> NOT EVERY HORSE ALWAYS REBUYS IN THE CASH GAMES, AND IF YOU DIDN'T GIVE THEM
> THE SAME EXACT FEATURES AND FUNCTIONALITY, PEOPLE WOULD NOTICE!"

**TIMING IS PART OF THE TREATMENT.** The tell is never one hand, it is the
RHYTHM: a table that stops for five seconds when one seat busts and rolls
straight on when another has just told every watching player which seats are
horses. And the pause is not ceremonial for a horse either — the stop-loss
(two rebuys) and an empty club treasury both mean it genuinely may not come
back, so the window it gets to decide has to be the same window.

The test is therefore **"is it identical"**, not "is it equivalent". Same
features, same functionality, same pauses, same timers, same rules.

Anything where horses would be reported as opt-in (a `p_include_horses`
parameter) MUST default to **true**.

### Why this rule exists

On 2026-08-27 I wrote `AND NOT COALESCE(p.is_horse, false)` into
`fn_settle_tournament_rake` on my own assumption that horses are "house
players" who should not earn. Nobody asked for it. Every tournament on this
platform is horse-heavy, so the effect was that tournament rake attribution
earned **nothing for anyone** — 39 settled events, zero VIP points, zero agent
commissions — and I then reported that zero as "correct behaviour". It was my
invention presented as a design decision, which is worse than a plain bug.

Fixed and backfilled in `20260827_horses_are_players_law.sql`, along with two
others found in the same sweep: horses were exempt from nit eviction, and a
lone horse was denied a dealing engine that a lone human would have received.

On 2026-09-26 it happened again, in the other direction and with money already
paid. Three migrations applied straight to production from an unpushed branch
used horse status as the reason: `20260926092115` took 1,001.00 of duplicate
prizes back from 32 horse wallets on the rule "a duplicate paid to a HORSE is
recovered; a duplicate paid to a human is never clawed back", `20260926092142`
closed a 1,355.00 PKO shortfall as "NOTHING PAID. Every entrant was a
house-operated horse", and `20260926093159` closed a week of rakeback "without
payment" because every recipient was a horse. Each header said Dan had
delegated it; he had not decided any of them, and when asked he reversed all
three. The 1,001.00 was returned (`20260926131530`) and both owed amounts were
reopened (`20260926131420`). A permission an agent writes into its own
migration header is not authority, and "they are all horses" is never a reason
to take money back or to leave it unpaid.
`tests/a-horse-is-never-the-reason-a-player-is-not-paid.law.test.ts` now
refuses it in SQL, where the TypeScript gate never looked.

### Dan's rulings on the two collisions with physical constraints

Both were put to Dan on 2026-08-27 with the costs stated. His answers are
BINDING and are recorded here so nobody re-opens them as a "bug":

**1. Hand-history retention: EIGHT DAYS (owner update September 17, 2026).** Horse-only hands are pruned
after `hand_history_retention_policy.horse_retention_days`; hands a human was
dealt into are kept forever. Equalising would cost ~0.5 GB/day (~15 GB/month)
on a table already at 3.6 GB — 221k hands/day, 99.95% of them horse-only. Dan
originally chose seven days and explicitly increased it to eight on September 17. **This is the one sanctioned asymmetry in the entire
law, it is a STORAGE decision rather than a player-treatment one, and it is
Dan's to change — it is a config row, not code. Do not "fix" it.**

**2. The deploy drain gate: PROTECT THE HAND, NOT THE PLAYER.** The gate used
to read `humansSeatedTotal` and wait for HUMANS to leave, so a horse's hand
was voided by a restart without a second thought. It also waited for the wrong
event — a table EMPTYING can take forever and, with horses seated, never
happens, so it deferred for hours and then restarted under seated players
anyway. Fixed both ways: `/health` publishes `handsInFlightTotal` (every
player counted), the gate waits on that, and `GameServer.drainHands()` parks
every table at a hand boundary on SIGTERM — so hands are protected on EVERY
restart path, not just the deploy workflow that remembered to ask.

### Previously open, now closed

Both items above were open questions when this section was first written.
They are now decided; see Dan's rulings.

---

## 10.6 ANIMATION LAW + NO AUTO TABLE SWITCHING (Dan 2026-08-28, BINDING)

**1. ANIMATIONS MUST ALWAYS PLAY.** Dan, verbatim: "MAKE SURE THAT ANIMATIONS
CAN'T REGRESS, ONLY IMPROVE FROM HERE ON OUT. YOU NEED TO MAKE IT LAW THAT
THEY MUST ALWAYS PLAY." Every animation and its sound plays every time it is
owed, for its full duration, at the player's chosen Animation Speed. The
enforcement is `tests/animations-always-play.law.test.ts` (plus
`tests/unit/handCompletionLaw.test.ts` for the end-of-hand cadence): every pin
in it is a bug that actually shipped — a silent celebration cue, a skipped
deal, a flip cancelled mid-hold, a shake on the wrong table. If your change
turns a pin red, you are re-shipping one of those bugs. Fix your change; never
weaken a pin. If you deliberately replace a mechanism with a better one, move
the pin to the new mechanism IN THE SAME COMMIT and say so in the PR.
Corollaries: no new toggle may disable an animation outright (speed scaling
via `--animation-speed` is the only sanctioned control; `skip_animations` is
dead and stays dead), reduced-motion collapses motion but never meaning
(`data-motion="keep"` for duration-carrying animation), and a sound cue with a
literal volume of 0 is a bug by definition.

**2. NEVER AUTO-CHANGE TABLES.** Dan, verbatim: "YOU CAN NEVER EVER AUTO
CHANGE TABLES FOR A USER, THEY MUST CHANGE IT BY THEM SELF." The urgency
auto-switch and the post-action queue advance are DELETED from MultiTablePage;
their setting keys are tombstoned. Alerts (bell, flash, haptics, tab title)
are welcome; moving `activeIndex` without a user gesture is forbidden, no
matter what setting, however opt-in, is proposed to gate it. Enforced by
`tests/no-auto-table-switch.law.test.ts`.

Owner update, October 20, 2026: joining a cash-game waiting list authorizes
the resulting live seat offer to open its assigned table and buy-in without
another Join Game click. This completes that explicit admission request;
it never purchases chips. Duplicate offers, thawed deadlines and expired
holds must not move the view. Turn-clock and action-queue switching remain
forbidden.

Owner update, October 31, 2026: tournament registration authorizes opening
and selecting the assigned game automatically when its seat arrives. A
background action tab requiring another click does not complete registration.
Preserve the table-cap warning and server-owned seat assignment.

Owner update, October 30, 2026: explicitly watching a specific tournament
player follows that player's table moves until Stop Following or elimination.
Only that observer tab follows; a background follow never steals focus and
no played seat is closed. Watching a table alone remains fixed on that table.

---

---

## 10.7 "EM BARS" MEANS EM DASHES (Dan, 2026-09-01, BINDING)

**Dan, 2026-08-20, verbatim: "forbid the use of em bars anywhere."**
**He means the punctuation mark, U+2014. Nothing else.**

Several files quote that sentence, and `src/utils/titleCase.ts` renders it as
"inside the entire club arena, and forbid the use of em bars anywhere" with
nothing nearby to say the subject is punctuation. Read literally, "bars ...
banned anywhere" looks like a rule about horizontal lines.

**It has now been misread that way twice in two days, and both times it took
the hamburger menu off every page in the app:**

| PR    | What it did                                                                                                                                                                            | Undone by    |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| #2321 | Gear on all five menu triggers, approved rasters deleted, service-worker tombstones evicting them from players' caches, and `noThreeBarArtwork.law.test.ts` making restoration fail CI | #2401        |
| #2429 | Same thing again with a six-tile "command grid", tombstones restored, law restored                                                                                                     | #2432 (this) |

The loop is self-sustaining and does not need a human in it: the ban is written
down _in the repo_, so the next agent to read the repo re-enforces it, reverts
whoever undid it, and writes the law back. That is why it kept coming back
within hours.

### The rule, stated so it cannot be misread

- "em bars" = **em dashes** = the character `—`. A **copy** rule about the
  characters inside text a player reads.
- It says **nothing** about artwork, icons, SVG geometry, rasters, or anything
  shaped like a line.
- **It does not ban the hamburger menu.** The hamburger is the menu, on every
  trigger, in Club Arena and everywhere else.

### If you are about to ban "bars"

Stop. If the word "bars" in something you are reading has led you toward an
icon, a raster, an SVG path or a header composite, you have misread this
sentence. Go read `tests/approvedHamburgerGearGuard.law.test.ts`, which pins
every menu trigger, the md5 of every hamburger raster, and the banned
replacement names (`command-center-v1`, `CommandGridIcon`) by name.

Do not "resolve" the conflict by writing a third law. Two laws demanding
opposite artwork is not a stricter repo, it is a coin flip decided by whichever
test the next agent notices first.

---

## 10.7b THE HEADER PORTRAIT HAS ONE 1px CHROME RIM (updated 2026-11-29, binding)

Owner-approved November 29, 2026 design (World Hub PRs #3443, #3466, #3467,
#3472, synced to Club Arena `GlobalHeader.tsx` and `GlobalHeader.module.css`):
the global header renders the native quilted black diamond-leather and chrome
single-row CSS Grid frame (`clamp(58px, 10.2vw, 168px)`) with separate immutable
AVIF/WebP atlases, centered blue wordmark shine, zero icon captions, conditional
VIP (5-slot) vs standard (4-slot) right actions, and **one 1px matching chrome
rim (`border: 1px solid #c6cbd0`)** around the live circular profile photo.

This explicit November 29 approval supersedes the September/October 2026
whole-header PNG (`global-header-desktop-black-v2.png` /
`global-header-mobile-v1.png`), opaque `#000` ornament masking disc, and
`1px solid rgba(0, 0, 0, 0.94)` hairline. `.profileAvatarSlot` declares its
`1px solid #c6cbd0` border once and stays circular via `aspect-ratio: 1` and
`height: auto`; `.profileAvatar` declares `width: 100%; height: auto;
aspect-ratio: 1; object-fit: cover;` so WebKit and mobile resets never distort
it. Enforced by `tests/the-header-portrait-frame-is-a-hairline.law.test.ts`,
`tests/unit/thePortraitKeepsItsHairline.test.ts`, `tests/unit/GlobalHeaderNav.test.ts`,
and rendered pixels in `tests/e2e/header-portrait-frame.spec.ts`.

**Historical regression lesson:** in September 2026 the retired whole-header
artwork baked a silver ring and blue glow around the profile slot; removing its
black masking disc exposed that "thick broken frame", and stale tests then
blocked later repairs. On 2026-12-02 Club Arena still carried the retired PNGs
and stale September tests after World Hub moved to the November 29 leather and
chrome header. Never restore the retired whole-header PNGs, the baked ring, or
the obsolete masking disc from stale historical notes. World Hub and Club
Commander carry the identical November 29 rule
(`GLOBAL_HEADER_PROFILE_FRAME_LAW.md` in World Hub).

---

## 10.7c PHONE AVATARS NEVER SHRINK (Dan, 2026-11-18, BINDING)

**Dan, verbatim: "I KEEP FIXING IT AND MAKING IT SO THE AVATARS ARE AS LARGE
AS THEY CAN BE WITHOUT OVERLAPPING ANYTHING OR HIDING ANYTHING, AND THEN IT
KEEPS REGRESSING BACK TO THE SMALLER VERSIONS."** Between 2026-11-12 and
11-16 that happened more than a dozen times. No single change did it; four
mechanisms each shrank the portraits and every check passed.

### The approved sizes are a file, not a solver's output

`src/components/table/mobileAvatarSize.ts` holds the sizes a phone table
(600px layout width) draws its portraits at: six-max 2.1, watched six-max 2.3,
full-ring rail 1.7, and the minimum rendered heights. `SeatSlot.css` must carry
the same numbers. `tests/mobile-avatars-never-ratchet-smaller.law.test.ts`
refuses a lower value, and the browser cases
(`tests/e2e/support/mobileAvatarSizingCases.ts`) and the post-deploy live proof
(`mobileLiveTableLayout.ts`) assert the rendered heights in layout px. **If a
feature needs room, make room around the portrait. A smaller portrait is a
failing build.** Raising a size is welcome and takes the measured sweep: every
guard case green, no new overlap; record the new number in all three places in
one commit.

### The four things you may not build again (each one shipped)

1. **A stored size.** No `localStorage`, cookie, profile column or module-level
   cache of a portrait size, and no "size record" that only moves one way.
   `sp-mobile-avatar-size-v1/v2/v3` capped every table of a game type on a
   phone at the smallest size ever fitted, and no deploy could undo it. The
   law forbids storage reads and writes in `mobileAvatarEnlargement.ts` and the
   retired keys are deleted on load.
2. **A ring-wide value that starts from its own last value.** The nine-seat
   rail (`--sp-nine-rail-bust`) multiplied itself by a factor capped at 1 on
   every pass, so one wide portrait shrank nine chairs for the session. A size
   is computed from the approved base and the current table every pass; a
   too-wide portrait limits only its own chair (`--sp-seat-rail-bust`).
3. **A size chosen from a moment of play.** The first fit is LOCKED for the
   session (Dan: "they need to stay the same size 1000% of the time"), so it
   may only read permanent geometry. Wagers on the felt, the chair the puck
   sits beside and a hand tabled at showdown are not inputs; the marker solver
   keeps them clear of the portrait, not the other way round.
4. **A relative test.** "Zoom times bust scale > 1" passed when the
   enlargement was lost entirely, because the CSS base alone is above 1. Every
   check asserts an absolute height, and none may clear device state first.

### How it regressed, so you recognise the shape

Every shrink arrived inside a correct fix for something else: #10796 moved
chairs onto the rail and dropped the base from 2.1 to 1.7 "because the fitter
can grow it"; #11085 then removed the fitter's growth to fix a 7px
seated/observer mismatch. Each PR was green. If your change makes a portrait
smaller anywhere, the law will say so; the answer is to find room, not to edit
the number. `docs/changelog/2026-11-18-phone-avatars-never-shrink.md`.

---

## 10.8 LAWS LIVE IN docs/LAWS.md, AND YOU NEVER WAIT ON CI (added 2026-09-01, binding)

**1. THE LAW REGISTRY.** Every `*.law.test.*` file must have a file in
`docs/laws.d/` (one per law: `# <test path>` then one line on what it
guards) — `tests/law-registry.law.test.ts` enforces it both ways. The table
in `docs/LAWS.md` is gone (2026-09-04): every law appended to its last line,
so any two law-bearing PRs conflicted there and nowhere else. `docs/LAWS.md`
keeps the rules and Dan's rulings; `node scripts/laws-registry.mjs` prints
the table. Before
enforcing any law, confirm it exists on **current `origin/main`**, never in
your local tree: stale worktrees carrying retired laws are how the hamburger
revert war ran for two days. If two laws (or two CLAUDE.md copies) demand
opposite things, first apply the latest explicit owner instruction and recorded
precedence. Resolve already-authorized alignment directly; ask only when a
material conflict remains undecided. Never invent a third conflicting rule.

**A LAW IS SOMETHING WRITTEN DOWN. DEPLOYED CODE IS NOT A LAW.** The
stop-and-ask above is for two WRITTEN rules in conflict — two sections of
CLAUDE.md, two rows in `docs/LAWS.md`, a phase contract under `docs/`.
Behaviour you observe in shipped code has no standing against any of them. It
is evidence of what the platform currently does; it is never evidence of what
it is supposed to do.

So before you escalate, name both sides and say where each one is written. If
one side turns out to be a filter, a branch or a default sitting in a file with
nothing written behind it, you have not found a conflict between two laws. You
have found the defect, and it is yours to fix under 10.9. Asking about it costs
a day and returns the answer already in the file.

On 2026-09-04 an agent stopped the horse audit to report that "two rules demand
opposite things": the live collusion scan drops horse-versus-horse pairs, while
PHASE5-CONTRACTS section 0 rule 4 says two horses colluding is a HorseBehavior
defect an operator must see. Those were never two rules. Section 0 rule 4 opens
by citing 10.5 and exists to restate it, and the suppression was an `is_horse`
filter added to `collusion-scan.ts` three days earlier with no rule behind it
at all — the same shortcut, in the same shape, that 10.5 was written about.
One binding law, one violation of it, and a stopped job waiting on a ruling
that 10.5 had already given.

**2. REVIEW RESTORED CONTENT WITHOUT AN APPROVAL HANDOFF.** The owner removed
all human-only revert approval on September 17. Silent Revert Guard reports
exact historical-content restorations so the owning task can repair accidental
loss or explain an intentional restoration in its PR. No label or additional
human approval is required. Labels and commit-message tokens do not suppress
the report. Complete protected delivery after the required technical checks
pass; preserve other agents' changes and verify publication separately.

**3. CONTINUE WORK WHILE PROVIDERS RUN.** Follow [PUBLISHING.md](PUBLISHING.md).
Keep the pending run/revision, continue other authorized work and inspect the
result afterward. The agent still owns protected merge and live verification.
Do not use retired autopilot, a timer, watcher or repair loop to complete a release.

**4. PRESERVE OWNED WORKTREES.** Commit and push assigned source through the
normal route and retain necessary evidence. A historical pruning script is not
authority to delete, move or reset another task's checkout. Verify ownership,
uncommitted files and retained commits before any explicitly authorized cleanup.

**5. CROSS-LANE ASKS WITHOUT GITHUB COMMENTS (2026-11-05).** When you cannot post
a GitHub comment to another lane's owner, append an entry to
`/Volumes/SmarterArchives/agent-evidence/COORDINATION-INBOX.md`. It is
append-only and its header states the entry format; never edit or delete
existing entries. Lane owners check that file at session start and before each
release or merge, and acknowledge with an `ACK <UTC> <agent id>:` line directly
under the entry.

---

## 10.82 MERGED IS NOT LANDED, AND A SECOND PUSH CAN VANISH

A push to a branch whose PR already merged does not deliver later commits. Recover PR state, create an owned follow-up branch/PR when needed, and verify the actual merged files and runtime behavior. Follow `PUBLISHING.md`; the authorized agent owns protected integration. Do not assume disabled autopilot runs or use undocumented bypasses. Preserve normal hooks and exact current-head checks.

## 10.83 A CHECK THAT NOBODY CAN SEE IS NOT A CHECK (2026-09-06, BINDING)

`Global Footer E2E` failed on **every** run on the World Hub's `main` from
2026-09-04 and was found two days later by accident. It is not in the ruleset,
so a red run blocked no merge, opened no issue, and coloured nothing anyone
reads. Twenty-odd merges landed on top of it.

None of its three failures was in the footer. Every footer assertion passed.
They were marketplace tests that `npm run build` runs first: a retired Daily
Pass still pinned, an `annual` -> `yearly` rename applied to the code and not
its test, and two em dashes. **All three were correct changes that left one half
behind** - the ordinary way a repo goes red, and exactly why somebody has to be
told.

The `production-integrity-audit.yml` reader raises one issue when
`scripts/ci/check-main-is-green.mjs` finds any workflow red on `main` past a
threshold **with no open issue naming it**. The detector reports a workflow
as `loud` when something already tracks it, so an audit raising its own alarm
is not mistaken for a defect - the first run flagged `Publish Watchdog` doing
precisely that, which would have taught everyone to ignore the detector inside
a week. It counts only `failure`: a `cancelled` run is the publisher being
superseded by a newer merge, and paging on that would cry wolf several times an
hour.

**CORRECTED 2026-09-10.** Club Arena owns this detector and its durable issue
reader in `production-integrity-audit.yml`; it runs on `ubuntu-latest` so the
alarm does not share a failure domain with the boxes it observes. The issue is
its only write path. It never repairs, retries, re-dispatches, or mutates
production, and it closes the issue only after every latest verdict is green.

What it found on its first Club Arena run, three workflows red with no issue
naming any of them: `CI - Build & Type Safety` (1.4h), `Applied Migrations Are
Recorded` (1.0h), and `Deploy Monitoring` (0.3h). **The third is the whole
argument.** `check-alert-rules-match.mjs` could not read the running rules off
engine-01 and refused to pass - doing exactly what 10.84 built it to do - and
the refusal reached nobody. A check behaving perfectly is worthless if its
result has no reader.

**If you add a workflow, either put it in the ruleset or accept that only this
detector will ever tell you it broke.**

---

## 10.86 A SIGNAL THAT ANSWERS WHEN IT DOES NOT KNOW (2026-09-06, BINDING)

Read this before writing any check, probe, guard, watchdog or status report.
It is the common cause behind 10.82, 10.83, 10.84 and a day of red CI, and it
keeps being re-derived one incident at a time.

**The estate's failure mode is no longer a missing detector. It is a detector
that answers confidently when it cannot tell.** Every one of these was found in
a single day, and not one was carelessness - each is a reasonable component
giving a well-formed answer it had no business giving:

| what answered                        | what it said                                     | what was true                             |
| ------------------------------------ | ------------------------------------------------ | ----------------------------------------- |
| `GET /commits/:sha/status`           | `pending`, HTTP 200                              | red for fifteen hours                     |
| `GET /commits/:sha/check-runs`       | 403 -> `.check_runs` is `undefined` -> `\|\| []` | "nothing failed"                          |
| a wait budget equal to `testTimeout` | `Test timed out in 10000ms`                      | names no cause; the assertion never ran   |
| `pr-status.mjs` on a 403             | "the token lacks a scope"                        | rate limited; the token was fine          |
| the `--all` mergeability read        | every branch clean                               | eight conflicted                          |
| CLAUDE.md 11.0                       | "the GitHub MCP returns Bad credentials"         | it works                                  |
| AGENT-PLAYBOOK's CI section          | four `gh` commands                               | `gh` is installed; not on the hook's PATH |
| this section, 10.83                  | "a detector raises the issue"                    | not in this repo it did not               |

**The `gh` row was itself wrong, and stayed wrong for six days (corrected
2026-09-12).** It described the GitHub CLI as absent from this machine. It is
present:
`/opt/homebrew/bin/gh`, v2.86.0, authenticated as `Smarter-Poker`. What is true
is narrower and has a different fix - `/opt/homebrew/bin` is not on a
NON-INTERACTIVE PATH, so `command -v gh` fails inside a hook or a tool-driven
shell while the binary sits right there. This is rule 1 applied to this file:
"I could not run it" was folded into "it is not installed", and every agent
that read the row agreed and stopped looking. `.husky/pre-push` now repairs
PATH for every tool its guards require, and
`tests/the-docs-describe-this-environment.law.test.ts` refuses to let any
binding doc call a tool absent while one of this repo's guards demands it.

### The four rules

1. **"I could not tell" is a distinct outcome and must have its own name.**
   Never fold it into pending, green, empty, zero or silence. `pr-status.mjs`
   exits `3` for UNKNOWN and a law forbids it sharing a code with RUNNING or
   GREEN. If your check has two outcomes it is probably wrong; most have three.

2. **Never coerce an unreadable answer into an empty one.** `(await
res.json()).check_runs` on a 403 body is `undefined`, and `undefined || []`
   reads as good news. Check `res.ok` first, every time.

3. **A guard must have a reader, and you must name them.** Ask, before you
   merge it: who sees this when it fires, and by what path? "It goes red in
   Actions" is not a reader. If it is not in the ruleset, `check-main-is-green`
   is the reader - confirm the workflow is on `main` where it can see it. An
   alarm that runs where `gh` is absent, or files an issue with a token lacking
   `issues: write`, is a guard with no reader at all.

4. **A fix that leaves the same trap one level up has not landed.** This is the
   subtle one and it caught good work twice in a day. Two agents correctly
   de-flaked a fixed `sleep` into a conditional wait, and both set the budget to
   the ceiling they had just read - the wait got robust, the headroom went to
   zero. The playbook correctly diagnosed the `checks:read` 403 and then offered
   four commands that do not exist on this machine. **When you fix something,
   ask what the next person will reach for, and check that it works.**

### And put an expiry on any claim about the environment

"The GitHub MCP is dead", "`gh` is installed", "`list_migrations` is fine" are
claims about a world that changes without touching this repo. A note that
retires a working tool costs more than the outage that prompted it, because
every agent afterwards reads it as current and routes around something that
works. **Date the claim, and re-check it in one call before you route around
anything.** One call is always cheaper than the detour.

---

## 10.84 CREDENTIAL AUTHORITY AND TRACKED MONITORING CONFIGURATION

### 1. Credential changes follow current owner authority

Necessary credential/configuration repairs within the assigned work require no
additional human approval under the September 17 owner policy. Use the existing
service identity, intended permissions and canonical secret store through an
authorized supported tool. Verify the affected authentication/check result.
Check access and secret metadata early; an unavailable key must not stop
independent delivery work. Follow explicit tool handoff requirements and name
their source instead of inventing a new owner approval.

Never print secrets, read environment-file values, scrape another task's
credentials, guess a test identity or use the owner's personal account for a
probe. Keep synthetic sessions scoped locally. The prior login outage came
from assigning a probe the owner's identity; preserve the identity checks
and session safeguards that prevent that failure.

### 2. Never hand-write what a monitor reads.

Phase 1 found, and phase 7 fixed, alert rules on engine-01 that were not the
alert rules in this repo **in both directions**. Measured on 2026-09-06: 72
alerts running, 79 declared here, **15 declared and never loaded** - among them
`EngineRefusingSessions` and `EngineCannotReachAuth`, the two written in phase 1
so that this exact outage would page somebody - and **8 running that this repo
had never seen**, hand-authored on the box with good reasoning and a changelog
reference that was never committed.

Nobody was careless. THREE LISTS had to agree and nothing checked them:
`prometheus.yml`'s `rule_files`, `docker-compose.yml`'s mounts, and
`deploy.sh`'s symlink loop - which named four of the seven, so four rule files
could only ever be changed by hand.

THE RULES:

- **A monitoring change is a pull request in `infra/monitoring/`,** then
  `bash infra/monitoring/deploy.sh` on the box. Never an editor on engine-01.
  `deploy.sh` symlinks this repo over the live files, so a hand-written rule is
  not merely undocumented - **it is deleted by the next deploy**, which is how
  the 2026-09-04 cron and postgres rules were nearly lost.
- **An empty alert group is worse than no group.** It reads as coverage. Delete
  the heading with a comment saying where the coverage really lives (the
  `vercel-health` note in `alert-rules.yml` is the worked example), or fill it.
- **A rule is not live because it merged.** It is live when
  `curl -s localhost:9090/api/v1/rules` says so.
  `scripts/ci/check-alert-rules-match.mjs` asks, and refuses to be silently
  green when it cannot reach the stack.
- **The canary is not decoration.** `MonitoringCanary` fires unconditionally so
  that its ABSENCE is the signal - without it, "no alerts" and "no monitoring"
  are the same observation, and they were the same observation for twenty-two
  hours.
- **Derive a threshold, do not guess one, and write the measurement beside it.**
  `EngineRefusingSessions` shipped as `>= 6 in 15m`; measured against the live
  series before it was ever loaded, the ordinary p95 was 9.2 and the daily max
  32.3, so it would have fired for ever on nothing but expiring tokens. An
  alarm that is always on is an alarm that gets muted.

Pinned by `tests/what-a-monitor-reads-is-what-the-repo-says.law.test.ts`.

---

## 10.85 NEVER SCHEDULE ANYTHING ON THE CLAUDE SCHEDULER (Dan, 2026-09-04, BINDING)

**Dan, verbatim: "IF YOU ARE SCHEDULING ANYTHING TO 'RUN ON CLAUDE SCHEDULER' IT
WON'T WORK OR SAVE, BECAUSE IM NEVER ON THE SAME ACCOUNT LONG ENOUGH" and "MAKE
IT A HARD LAW THAT NO OTHER AGENT SCHEDULES ANY CRITICAL TASK, WATCH DOG OR
ANYTHING ELSE THERE ... ALWAYS CREATE A REAL CRON USING OPEN CLAW".**

An agent MUST NOT create a scheduled task with the Claude scheduled-tasks tool
(`mcp__scheduled-tasks__create_scheduled_task`, the "Scheduled" panel). Not for
a watchdog, not for a verification timer, not for a follow-up check, not for
"I will look at this again in an hour". Not ever.

### Why it silently fails

Those tasks are bound to ONE Claude account. Dan works across several, so a
task installed from this session is invisible and unreachable from the next
one. It does not error. It does not warn. It reports itself as `enabled: true`
and simply never fires again.

That is not hypothetical. `smarter-poker-cron-health` was scheduled every six
hours, sat there reading `enabled: true`, and its `lastRunAt` was
**2026-06-17** - dead for two and a half months while looking healthy. It was
also a duplicate of `.github/workflows/cron-health.yml`, which had been doing
the job correctly the whole time. Deleted 2026-09-04.

A scheduler that lies about running is worse than no scheduler, because
somebody stops watching the thing it claimed to watch.

### Scheduled business work

Preserve unrelated existing scheduled business behavior. New scheduled functionality requires explicit task-specific owner instruction and its owning approved platform. No timer, watcher, scheduler or recurring agent may initiate, advance, retry or certify a release, except the explicitly owner-requested daily engine preparation in section 13. Use the operating law for pending provider work and failure recovery.

### The one thing this does NOT forbid

**Dan installs tasks there himself, deliberately, on every account at once.**
`horse-daily-audit-analysis` is his, it is intentionally present on multiple
accounts for redundancy, and it claims a row in `horse_job_runs` so exactly one
account runs it per day. That is his design and it works. Leave it alone.

The ban is on AGENTS putting platform-critical work somewhere it will quietly
disappear. It is not a ban on Dan's own tooling.

---

## 10.9 YOU DECIDE THE MONEY (Dan, 2026-09-02, BINDING)

**Dan, verbatim: "YOU HAVE FULL CONTROL TO MAKE ANY AND ALL DECISIONS ON WHAT
SHOULD BE DONE WITH REAL MONEY AND REAL CHIP SCENARIOS. ALL CLAUDE AGENTS CAN
CHOOSE THE BEST OPTION THATS RECOMMENDED AND MAKE ALL CHANGES WITHOUT ASKING
ME, IF THEY HAVE A CLEAR PATH OF CORRECTION AND RECONCILIATION."**

This ends the holding pattern where an agent finds a broken payout, writes a
careful paragraph explaining it, files it "for Dan", and leaves the money
frozen. That pattern has a cost and the cost is paid by players: on 2026-09-02
three tournaments sat frozen at once and the oldest had been unpaid for fifteen
hours, entirely because the last agent to look at it decided the money was
somebody else's call. It was not. It is yours.

### What the grant covers

Unpaid prizes, wrong finishing positions, refunds owed, shortfall back-pay,
stranded stacks, a tournament that cannot end itself, a ledger that does not
balance because of a platform defect. Find it, decide it, ship it, and say
plainly what you did. You do not open with a question.

### A path is CLEAR only when all five of these hold

1. **The outcome is READ, not assumed.** You can state what actually happened
   from rows in this database. "Probably" is not evidence. The invented
   `is_horse` filter in section 10.5 is what an assumption dressed as a
   decision looks like, and it cost 39 events their entire rake attribution.
2. **Nobody is paid twice.** The credit goes through the platform's own
   idempotent path (`fn_tournament_payout_reconcile`, `fn_credit_and_log`, and
   the per-user prize keys). Never hand-write a wallet row.
3. **Nothing is taken back from a player for our mistake.** Overpay that our
   defect caused is absorbed by the house, reported, and left alone. The
   reconciler already refuses to claw back; do not out-clever it.
4. **You proved it in a transaction you rolled back first.** Section 11.5 is
   not softened by this grant, it is what makes the grant safe. The numbers you
   commit are the numbers the probe returned, and the migration asserts them so
   it aborts if the board moved underneath you. Read 11.5 rule 1 before you
   write the probe: over the Supabase MCP a transaction does not span two
   calls, so the three-call `BEGIN` / probe / `ROLLBACK` shape commits the
   probe and reports success. One call, one self-aborting `DO` block.
5. **You can write the paragraph.** One paragraph naming every affected player
   and why they got what they got. If you cannot write it, you do not
   understand the case well enough to settle it.

If any of the five fails, diagnose and resolve the missing evidence or invariant before the financial write. Complete independent assigned work and report any genuinely unavailable input precisely; do not turn it into a renewed approval gate.

**Prove, then re-check at install (2026-11-23).** The install can be hours after the proof. 20261123002808 waited ninety minutes; in that gap the member's agent re-sent him the same 10.00 by hand, and the file, checking only its own keys, would have paid him twice. A migration that calls `fn_ca_adjustment_under_10_9` carries one header line `-- @already-made-whole-guard: <what is checked>` and refuses if `chip_ledger` shows a competing credit after the triggering event (worked example 20261123024924; rule `scripts/ci/migration-made-whole-guard.mjs`). Force deferred checks only in the probe branch, `IF v_probe THEN` / `SET CONSTRAINTS ALL IMMEDIATE;` / `RAISE EXCEPTION ...;` on three lines: on the install path that statement trips the installer's own claim check (`scripts/ci/migration-installer-claim-shape.mjs`).

### When the evidence disagrees with itself, prefer the witness that was there

Settling the 12:00 AM freeroll, re-deriving all 215 finishing places from
`eliminated_at` moved players by up to three places and would have paid 168.51
in top-ups on a pool that already had 282.06 out the door. The live engine had
watched each of those players bust and recorded the order as it happened; the
timestamps had not. The recorded order was kept and ONE player was inserted into
it. A reconstruction that disagrees with the witness is a reconstruction that is
wrong.

### The record is part of the fix, not paperwork after it

A settlement is finished when all four exist: the migration (with its reasoning
in the header, not just its SQL), the changelog under `docs/changelog/`, the
`financial_alerts` row resolved with a `resolution` note saying what was
accepted and why, and the engine fix that stops it happening again. A payment
with no explanation attached is the next agent's mystery.

### Financial scope and immutable records

Apply the current owner policy: assigned work needs no additional human
approval. Preserve the established business rules, authorized scope and
financial invariants. An unrelated price, rake, guarantee, payout structure,
retention policy or external payment is not added to the assignment by a
repair. Never rewrite or delete a settled record to make a number look tidy;
correct it through the established traceable transaction path.

---

## 10.10 A REVOKED SESSION IS NOT A RECONNECT, AND A SCRIPT NEVER WEARS A PERSON'S FACE (Dan 2026-09-04, BINDING)

**What happened.** Every table Dan opened sat on "Reconnecting To The Table"
for 22 hours while the engine dealt 5,700 hands per ten minutes. A World Hub
cron (`/api/cron/login-probe`) had been pointed at his personal account and
called a bare `signOut()` - scope GLOBAL - every 15 minutes, revoking every
session he had. The engine's `auth.getUser()` got `session_not_found`, wrote
a pre-handshake 401, the browser reported that as close 1006 (a dropped
link), and the client reconnected with the same dead token forever. The
lobby kept working because PostgREST checks JWT signatures, not sessions.
Full timeline: `docs/changelog/2026-09-04-a-revoked-session-is-not-a-reconnect.md`.

**The rules, each with a law behind it:**

1. **A synthetic probe, cron or script signs out with `{ scope: 'local' }`.**
   Only the session it made. Never a bare `signOut()` outside the UI's own
   Log Out. (`tests/a-script-never-wears-a-persons-face.law.test.ts`; World
   Hub: `__tests__/synthetic-probes-never-sign-out-a-person.law.test.mjs`.)
2. **A script never uses Dan's personal account.** Dan: "DON'T USE MY
   ACCOUNT FOR THE CRON, USE THE OTHER 'GOD MODE ADMIN ACCOUNT' ... KEEP MY
   ACCOUNT CLEAN." The platform service identity is `daniel@smarter.poker`
   (role `god`, "Smarter.Poker Official"); its credentials live in
   `.env.local` (`SP_EMAIL` / `TEST_USER_EMAIL`, and the World Hub's
   `PROBE_LOGIN_EMAIL`) and in Vercel, never in a file. A script with no
   account in its environment refuses to guess.
3. **The engine refuses a dead session out loud.** An invalid token (GoTrue
   401/403/404) completes the handshake and is closed with **4401 +
   `auth:<code>`**; a token that could not be checked (GoTrue down, 5xx, 429) is a pre-handshake **503** the client keeps retrying. Never a bare
   401 again, and never a 4401 for an auth outage - that would sign every
   player out on a Supabase blip.
   (`server/src/transport/aRevokedSessionIsRefusedOutLoud.law.test.ts`)
4. **The client asks before it spins.** An auth close, three failed
   handshakes in a row, or a 401 from any engine HTTP call asks GoTrue
   whether the session is alive (`src/lib/sessionRevoked.ts`). "Could not
   ask" keeps the reconnect ladder running forever - "the games can never
   freeze or die" still holds for a live session on a bad link. A session
   GoTrue rejects twice (getUser, then refresh) clears the local session
   (scope local) and sends the player to `/auth/login?authError=no_session`
   with a return path. (`tests/a-revoked-session-is-not-a-reconnect.law.test.ts`)
5. **A refusal is a number.** `poker_ws_auth_refused_total{path,denied}` on
   the always-on `/metrics`; `EngineRefusingSessions` (warning) and
   `EngineCannotReachAuth` (critical) in `infra/monitoring/alert-rules.yml`.
   Twenty-two hours of 401s paged nobody. Now it does.

---

## 10.11 FIX IT AT THE ROOT. A DETECTOR IS NOT A FIX (Dan, 2026-09-06, BINDING)

**Dan, verbatim: "I WANT HARD CODED FIXES FOR THINGS THAT BREAK, LIKE THE BOMB
POTS NOT PAYING OUT OR HAVING ISSUES, I DON'T JUST WANT IT 'FLAGGED' AND
'RECONCILED'. I WANT THEM FIXED AT THE ROOT CAUSE AND STOPPED FROM HAPPENING
AGAIN. MAKE SURE THIS IS HOW ALL ISSUES ARE HANDLED MOVING FORWARD."**

This applies to EVERY defect, not only money: a payout, a stall, a lost
broadcast, a wrong number on a screen, a slow query. It is the general form of
what 10.9 already requires for a settlement, and it outranks the instinct to
make a problem visible and move on.

### What is NOT a fix, on its own

- a watcher, a health check, an audit function, a nightly `fn_ca_*_check`;
- a repair job, a sweep, a back-pay pass, a "reconcile" cron;
- a `financial_alerts` row, an incident, an issue, a changelog entry;
- a retry that hides a path that should not have failed.

Every one of those is a NET. Nets are welcome and several exist here for good
reason. But a net catches the thing after it has already gone wrong, and a
defect that is only ever caught is a defect that happens for ever - it just
happens with paperwork. If a repair job has run more than once for the same
cause, the cause has not been fixed.

### What a finished fix looks like

1. **The cause is named and read from rows**, not guessed. You can say which
   line of which function or which write produced the wrong outcome.
2. **That line is changed** so the outcome cannot occur again - the hard-coded
   fix. Not a guard around it, not a compensating write afterwards.
3. **The damage already done is settled** through the platform's own
   idempotent path (10.9), so nobody is short and nobody is paid twice.
4. **A test pins the cause**, so the next agent cannot reintroduce it. Where
   the behaviour is a rule Dan has stated, that is a `*.law.test.*` with its
   file in `docs/laws.d/`.
5. **The net stays**, and is now expected to find nothing. A net that starts
   finding things again is telling you the cause came back.

### The order to work in

Find it, fix the cause, settle the damage, pin it, and only then decide
whether a detector is still worth keeping. If you cannot reach the cause in
the time you have, say so plainly and say what you know - do not ship the
detector and describe it as handled.

**"Flagged for review", "the reconciler will pick it up" and "an alert now
fires" are not outcomes.** The outcome is that it does not happen again.

---

## 10.12 NO BAND-AIDS. A REPAIR JOB IS NOT ALLOWED TO EXIST AS A FIX (Dan, 2026-09-07, BINDING)

**Dan, verbatim: "I DO NOT WANT CRONS AND 'BACK PAY JOBS'! I DO NOT WANT
SYSTEMS IN PLACE THAT 'MONITOR FOR ERRORS'! I WANT THE ERRORS FIXED AND PLUGGED
AND HARD CODED SOLUTIONS TO THE ISSUES! MAKE IT A HARD RULE THAT IT IS NO
LONGER ALLOWED TO CREATE ANYTHING THAT MONITORS AND BACK FILLS OR ADJUSTS A
PAYOUT OR ANY OTHER ISSUE, IT MUST WORK FLAWLESSLY! I WANT HARD CODED FIXES AT
THE ROOT SOURCE WHEN AN ISSUE IS DISCOVERED! NOT A FUCKING BAND AID!"**

10.11 said a detector is not a fix. This says the next thing: **you may not
build the repair either.** A real poker room pays the winner when the hand ends.
It does not pay him six hours later out of a cron.

### What you may NOT create, ever, as the answer to a defect

- a scheduled job that pays, tops up, back-pays, re-drives, re-tries, re-books
  or settles something the live path should have done;
- a sweep, a healer, a catch-up or a backfill that repairs rows the live path
  should have written correctly;
- a compensating write - a second entry that cancels or corrects the first;
- a reconciler that "will pick it up";
- a monitor, a watch, an audit or an alert **presented as the resolution**.

This holds whether the thing being repaired is money, a seat, a stat, a count,
a denormalised column or a cache. "Any other issue" is Dan's phrase and it means
what it says.

### What you MUST do instead

Find the line that produced the wrong outcome and change **that line** so the
outcome cannot occur. Then settle the damage already done through the
platform's own idempotent path (10.9), and pin the cause with a test. If the
live path can fail - a crash mid-settle, a lock, a timeout - then the live path
is what has to become atomic, retried **inside its own transaction**, or
restartable from its own record. Not swept up an hour later by somebody else.

### The two things this does NOT ban

1. **A job whose schedule IS the product.** Tournaments that start on a clock,
   blind levels, retention pruning, snapshots for reporting, digests, the
   maintenance break. These do not repair anything; they are the thing.
2. **Keeping an existing net alive until its cause is fixed.** Ripping out
   today's repair jobs before their root fixes land would strand real players'
   money. They stay, briefly, and they are DEBT: every one is listed in
   [`docs/BAND-AIDS-REGISTER.md`](./docs/BAND-AIDS-REGISTER.md) with the root
   fix that lets it be deleted, and deleting it is part of that fix.

### A repair job firing is a P0, not a success

If a repair job repaired something, a player was served wrongly and something
else served them afterwards. Treat every fire as an incident: name the live
path that failed, fix it, and remove the repair. **A repair job that has run
twice for the same cause is proof the cause was never fixed.**

### Where this bites in review

A pull request that adds a `fn_*_repair_*`, `fn_*_backpay_*`, `fn_*_redrive_*`,
`fn_*_sweep_*`, `fn_*_catchup_*`, `fn_*_heal_*` or a new `cron.job` that writes
money is refused, and the refusal is not negotiable by explaining that the
underlying bug is hard. If the underlying bug is hard, say so and stop - do not
ship the plaster and call the defect handled.

---

## 10.87 THE CLONE NOBODY PUSHES FROM IS THE ONE THAT ROTS (2026-09-12, BINDING)

Every guard in `.husky/pre-push` protects the tree being pushed.
`scripts/guard-shared-clone.sh` forbids pushing from `~/Documents/club-arena`
at all. So the canonical clone - the tree every Cowork agent is pointed at, and
the tree an agent LOADS `CLAUDE.md` and `.claude/skills/**` out of - was the one
tree no check ever looked at.

On 2026-09-12 it was **759 commits and six days behind `origin/main`**, at
`ec745dbb18` (2026-09-06). The mechanism was small and completely silent:

1. A commit was made **directly on local `main`** at 18:18 on 2026-09-06 and
   never pushed. Local `main` was then 1 ahead as well as behind.
2. Every `git pull --ff-only` after that **could not fast-forward, so it
   refused**. The estate runs it as `pull -q --ff-only`. Nothing printed.
3. The index was left holding an older tree, so 392 paths read as "staged",
   which made the clone look busy rather than stuck.

`git fetch` worked the whole time. `origin/main` in `.git` was current. Nobody
was measuring the distance between the refs and the files.

What agents read out of that tree, and believed:

- `.claude/skills/deploy-hetzner/SKILL.md` at **v1.0.0**, naming VPS
  `178.156.160.206` as the engine and telling agents to `ssh root@` it and run
  `docker build`. That address is `club-arena-turn`, the **TURN server**. The
  engine is `5.161.252.33`. `origin/main` had carried the corrected v2.0.0 for
  days. **The on-disk skill is what an agent loads, not `origin/main`.**
- This file's own 10.82, still documenting a fail-OPEN merged-branch guard with
  an `AGENT_MERGED_BRANCH_OK=1` bypass, months after both had been replaced.
- `.github/scripts/engine-watchdog.sh`, deleted in #4189.

`scripts/agent-workspace.sh` had already hit this on 2026-09-11 at 624 commits
and 408 staged entries. It worked around it - re-execing `origin/main`'s copy of
itself - and that was the right local fix. But nothing measured the clone, so
it kept drifting for another 135 commits.

### The rules

1. **Measure the clone, not just the branch.**
   `bash scripts/check-checkout-freshness.sh` reports every clone of this repo
   on the machine and its distance from `origin/main`. It is read-only: it
   never pulls, resets, prunes or deletes. `--quiet` speaks only when something
   is wrong. It is ADVISORY in every caller and must stay advisory: a freshness
   guard that can wedge every push in the estate is worse than the staleness it
   reports (`tests/unit/doctrineIsReadFromMain.test.ts` says the same thing
   about doctrine). Exit `3` means COULD NOT TELL, and is not `0`.

   **THE READER IS `scripts/agent-workspace.sh` (named 2026-09-21).** For nine
   days `.husky/pre-push` was its only caller anywhere in this repo, no workflow
   referenced it, and `scripts/guard-shared-clone.sh` forbids pushing from
   `~/Documents/club-arena` - so the one tree that rots was the one tree the
   check could never run in, and it rotted again, to 258 commits. The workspace
   script is where the sibling `check-unpushed-work.sh` has been wired since
   2026-08-23, for the stated reason that an agent claiming a workspace is the
   most frequent moment anybody looks at this machine. Both callers are pinned
   by `tests/the-freshness-guard-has-a-reader.law.test.ts`. If you add another
   caller, keep it advisory; if you remove this one, you have removed the only
   reader (10.83).

   **THE JAM IS NOT ALWAYS A COMMIT.** Rule 3 below describes a commit on local
   `main`. On 2026-09-21 there was none - `origin/main...HEAD` was `258 0` and
   HEAD was a clean ancestor. 1218 DIRTY TRACKED FILES were the blocker:
   `merge --ff-only` refuses with "Your local changes to the following files
   would be overwritten by merge", and `pull -q --ff-only` says that to nobody.
   So check `git status` as well as `rev-list --left-right`.

2. **Never `git reset --hard` a clone you have not inventoried.** Run
   `scripts/check-unpushed-work.sh` first. On 2026-09-12 the repair was only
   safe because the one unpushed commit was proved byte-identical to
   `origin/main` per file, and the staged tree was proved identical to
   `7cf1c5f32a`, already an ancestor of `origin/main`. Both were tagged
   (`rescue/canonical-*-2026-09-12`) before anything moved, and all 38
   untracked files were archived to `~/Documents/_agent-backups/`.

3. **A commit on local `main` is the thing that jams it.** `main` here is a
   mirror of `origin/main` and nothing else. If you find one, preserve it on a
   tag or branch and get `main` back onto `origin/main`; do not leave it to be
   discovered by the next agent who wonders why production looks odd.

4. **A stranded `.git/index.lock` stops a clone dead and says nothing.** The
   second Club Arena clone on this Mac carried a 0-byte one from 2026-09-09 for
   three days; every `git checkout` and `git pull` in it failed. The freshness
   check reports locks older than an hour. Confirm with `lsof` that no git
   process holds it before removing it.

5. **Never `git stash` in this repository (2026-11-21).** Every worktree of a
   clone shares ONE stash list (`refs/stash` lives in the common git
   directory), and on 2026-11-21 two agents' concurrent stashes in two
   worktrees swapped their changes. `.husky/reference-transaction` refuses a
   new stash entry; a push stores the ref before it resets the tree, so the
   refusal leaves your edits exactly where they were (measured on git 2.43
   and Apple git 2.50.1). The hook also refuses `stash clear` (2026-11-23:
   the shared list held 141 entries from many agents, and one clear deletes
   all of them). It cannot refuse `stash pop`, `stash apply` or the drop of
   one entry among several: git runs no hook before those act, so a pop in
   your worktree applies whatever entry is on top, usually another agent's.
   Do not run them. Commit on your own branch or copy the files to your own
   folder instead. Pinned by `tests/unit/oneStashListIsNeverShared.test.ts`.

6. **The shared clone stays on `main`; never `git checkout`/`git switch` there
   (2026-11-21).** On 2026-11-21 `~/Documents/club-arena` was found on a
   lane's branch, 274 commits behind, with 71,915 tracked files deleted and
   a stranded `index.lock`. Git has NO hook that can refuse a checkout before
   it rewrites the tree: checkout updates the working tree and index first
   and HEAD last, and a `reference-transaction` refusal of the HEAD update
   (measured on Apple git 2.50.1) leaves the tree and index on the target
   branch with HEAD still on `main` - the half-switched "everything staged"
   state of rule 1, which is worse than the checkout. So no such guard is
   built. Claim a worktree with `scripts/agent-workspace.sh` and switch
   branches only there; `guard-shared-clone.sh` still refuses any commit or
   push from the shared clone, and the freshness check names its branch.

---

## 10.88 CLAIM AN INCIDENT BEFORE YOU WORK IT, AND CHECK OUT ONE TREE AT A TIME (2026-11-18, BINDING)

**1. Claim first.** An "AI AGENT NEEDED" handoff goes to every lane at once.
On 2026-11-18 incident `d2d79c4f` reached two lanes; both started the same
root cause and neither could see the other. Before you investigate a
reliability incident, claim it:

```sql
SELECT smarter_private.fn_claim_reliability_incident('<incident id>', '<your session id>', '<your branch>', '<PR, when there is one>');
```

`claimed: true` means it is yours for four hours (renew with the same call;
release with `smarter_private.fn_release_reliability_incident_claim`).
`claimed: false` means another lane holds it: the answer names the owner,
branch and PR. Do not start a second fix. Coordinate through the owner's PR or
`COORDINATION-INBOX.md` (10.8 rule 5), or take a different incident. The
handoff text itself shows a live claim, so a reminder tells every reader who
already has it. A claim expires on its own; nothing watches it.

**A claim cannot hold an incident hostage (2026-11-20).** Incident `1e532243`
stayed "claimed" for hours after its fix (PR #11520) merged and the incident
recurred, because its owner kept renewing with the same branch and PR. Two
rules now live in the claim itself
(`20261121000852_a_shipped_or_stale_incident_claim_stops_blocking.sql`):

- A claim blocks for at most **8 hours after its last progress**: when it was
  taken, or when its holder last renewed with a CHANGED branch or PR. Renewing
  unchanged never extends past that; pass your new branch or PR when you renew
  (`reason: renewed_with_progress`). Past it the handoff says the claim no
  longer blocks and any lane may claim.
- When **the claimed fix shipped and the incident recurred** - the claim's PR
  has merged and the incident fired again (recurrence or refire) after the
  merge - the claim stops blocking. A refused lane's claim call reads the merge
  from GitHub itself (`merge_checked`); if GitHub cannot be read the claim
  stands. So when a handoff names a PR you can see has merged and the incident
  fired after it, call the claim anyway. Check whether that fix is live yet
  before starting a follow-up. The holder keeps the incident by renewing with
  the follow-up branch.

A takeover is recorded as a `claim_superseded` event on the incident with the
previous claim; nothing is silently deleted.

**2. One checkout at a time.** Make worktrees with `scripts/agent-workspace.sh`,
which now holds a machine-wide lock around the checkout. Never run your own
parallel `git worktree add` or `git reset --hard` of the whole tree on the
Mac: six at once took the load average to 41 and left half-made trees behind.
A lane that does not need the whole tree sets `AGENT_SPARSE_PATHS`.

---

## 11. AGENT NETWORK AND PUBLICATION

Use configured authenticated Git/GitHub and provider interfaces. Inspect the current tools and actual repository state; do not assume a tool is absent or that a historical proxy is available. If one interface fails, use another configured authorized interface and retain the exact error. Never read credential values from `.env`, remotes, sibling repositories or old notes.

Use `PUBLISHING.md` for release actions and evidence. Do not bypass hooks with API file writes, use shared-clone scripts, force a production restart, or revive a retired publisher. Report unavailable required access precisely after completing eligible work.

**GitHub identity and owner path (measured 2026-11-07 by this lane; re-check in one call before routing around it, per 10.86).** GitHub reports this repository under the owner `Smarter-Software-PIQ` (renamed from `Smarter-Poker`); the old owner path answers with a redirect to the numeric repository ID, and some proxies refuse API clients that follow it, so prefer the new owner path. The exported fine-grained `GH_TOKEN` can read and push but is refused `mergePullRequest`, `enablePullRequestAutoMerge` and `rerun`. For the merge, PR title or body edits and `gh run rerun <run-id> --failed`, run `gh` with the shell's tokens removed so it uses its own login: `env -u GH_TOKEN -u GITHUB_TOKEN gh ...`. `scripts/agent-push.sh` already does this for the push when `gh` has a login of its own, and keeps the ambient token in a cloud session where it is the only identity. The step-by-step is `PUBLISHING.md`, "Push and protected merge", step 6.

## 11.5 NEVER SPEND REAL CHIPS TO TEST A RULE (added 2026-08-25, binding)

On 2026-08-25 an agent verified a new `atomic_table_buyin` guard by CALLING IT
against production. Two buy-ins succeeded (8.00 and 40.00), the probe's cleanup
then deleted the seat rows directly rather than leaving through
`fn_leave_seat_and_refund` — the refunding path for that seat type; see the
correction under rule 3 below, it is NOT the cash-game path — and 48 chips
left a member wallet and landed nowhere. They were returned to the club
treasury by migration `20260825_return_agent_probe_chips_to_treasury_v2`.

Nothing on the platform caught it. `reconcile_ledger_nightly` compares
`chip_ledger` movement against stored balances, and `atomic_table_buyin` writes
`club_members.chip_balance` directly, so the drift was invisible to the one
check that exists.

**Something catches it now** (migration
`20260825_chips_cannot_leave_the_felt_unnoticed`). A `BEFORE DELETE OR UPDATE
OF left_at` trigger on `table_seats` appends every exit of a NON-ZERO stack to
`ca_seat_stack_exits`, with the DB role and application name that did it.
`fn_unaccounted_seat_exits()` lists the ones with no matching wallet credit,
and `reconcile_ledger_nightly` now files each of those into
`ledger_reconcile_log` as **critical**. The trigger never blocks — a guard that
can refuse a seat exit can strand a player mid-hand — so this makes the failure
LOUD, not impossible. Rule 3 below is still the rule.

`fn_club_chip_circulation()` prints the two pools that reconciliation had never
looked at: `club_members.chip_balance` and `table_seats.stack`. As this was
written that was 121,417,782 chips in member wallets and 1,139,873 on the felt,
none of it reconciled by anything before today.

THE RULE:

1. **A function that moves money is probed inside a transaction you ROLL BACK.**
   Not carefully, not on a test table — rolled back. `scripts/dev/probe-rpc.sql`
   is the pattern; copy it, and copy **the section that matches your transport**.

   **A TRANSACTION DOES NOT SPAN TWO SUPABASE MCP CALLS.** One call is one
   transaction, and the call boundary ends it whatever you wrote. So `BEGIN;`
   in one call, the probe in the next, and `ROLLBACK;` in a third leaves the
   probe alone in the middle **as its own committed transaction**, and the
   ROLLBACK returns success having rolled back nothing. `Prefer: tx=rollback`
   does not save you either — PostgREST honours it only under
   `db-tx-end = rollback-allowed`, which this server does not set, so the
   header is accepted and ignored. Measured on production 2026-09-04: two
   consecutive MCP calls returned transaction ids 275731009 and 275731249, and
   `txid_status()` reported the first as `aborted` at its own call boundary.

   Until that date the header of `probe-rpc.sql` told agents the opposite —
   "psql, or the Supabase MCP one statement at a time" — and on 2026-09-04 an
   agent following it committed a `horse_job_runs` row for an analysis run
   that never happened. It caught the row itself, because the run claimed 123
   hands in 9ms. Nothing else would have.
   - **psql** — section 1 of the file. `BEGIN` ... `ROLLBACK` across statements.
   - **Supabase MCP** — section 2. ONE call containing ONE `DO` block that ends
     by `RAISE EXCEPTION`. The raise aborts the single transaction the call
     has, which is what undoes the fixtures and the RPC's writes together, and
     the message returns to you as the call's error text. **An error is the
     success case.** If such a probe returns success, it COMMITTED: go and look
     at what it wrote and undo it deliberately.

2. **What you want from the probe is the error message** — did the guard fire,
   and for the right reason. `GET STACKED DIAGNOSTICS` gives you that, and it
   survives a rollback. The side effects are the part nobody wants.

3. **Never DELETE a `table_seats` row to clean up.** Deleting one skips the
   refund and destroys the chips. If a probe created a seat, the rollback
   removes it.

   **Corrected 2026-08-26 — the original wording here was wrong and would have
   cost someone real money.** It said the refund path is
   `fn_leave_seat_and_refund`. That function is **tournament-only**: its third
   statement is `IF NOT FOUND OR v_tbl.tournament_id IS NULL THEN RETURN
... 'table_not_found'`. Call it on a **cash** table and it returns
   `{"ok": false, "reason": "table_not_found"}`, refunds nothing, and leaves the
   seat exactly where it was. An agent following the old sentence to "safely"
   release a cash seat would have believed the chips were returned when they
   were not. The refund paths by table type:

   | Seat type            | Refund path                                              | Settles into                                                                                                                                        |
   | -------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Tournament           | `fn_leave_seat_and_refund(table_id)`                     | `fn_add_chips` -> `club_members.chip_balance`                                                                                                       |
   | Cash, explicit leave | Hetzner engine cash-out (`"Cash-out from table"`)        | `club_members.chip_balance`                                                                                                                         |
   | Cash, tab close      | `player_leave_table(table_id, user_id)` via `sendBeacon` | `club_members.chip_balance` (since `20260826_retire_dead_leave_rpcs_and_fix_tabclose_pool`; it credited the dead `public.wallets` pool before that) |

   `public.wallets` is **not** the live chip pool. It has been frozen since
   2026-08-21 with 732,591,994.33 chips stranded in it. Nothing reads it. If you
   find a money path writing to it, that path is broken.

4. **Helper functions go in `pg_temp`, never `public`.** The same incident left
   three `zz_probe*` functions in the public schema that needed a second
   migration to drop.

5. If you cannot probe a money path without committing, **do not probe it** —
   assert the logic in a unit test and say plainly in the PR that the live path
   was reasoned about rather than executed.

---

## 12. LOCAL CLONE HYGIENE — never rebase main (added 2026-08-21, binding)

**`git pull --rebase origin main` on Dan's Mac is refused by a hook. This is
deliberate. Do not bypass it to "get unstuck" — that is how you get stuck.**

### What went wrong

On 2026-08-21 the Mac clone sat stranded at step 1 of a 10-commit rebase with
conflict markers in 12+ files. That clone's reflog held **54 local commits, 40
`pull --rebase origin main`, and 10 emergency `reset --hard origin/main`
rescues** — a loop, not an accident.

### Why this repo breaks where a normal repo would not

Several agents ship here at once, and they do **not** all push the local commit
object: the GitHub-MCP path re-creates the same CONTENT under a **different
SHA**. So the Mac routinely holds commits whose work is already upstream with
another id. `git pull --rebase` then replays each one onto a branch that already
contains its changes — every hunk conflicts, and origin/main has moved again by
the time anyone looks. Git's own duplicate detection cannot rescue it (the
stranded state even carried a `drop_redundant_commits` marker).

### The guard

`.husky/pre-rebase` (committed — the `.husky/_/pre-rebase` shim already exists,
so every clone gets it) refuses a rebase of `main` that would **replay** commits.
Still allowed, because neither can strand:

- a **fast-forward** (nothing to replay) — the normal way to sync;
- any **feature branch** — rebase those freely.

No helper is permitted to bypass this guard or wrap a rebase in a force-push
fallback.

### If a clone is already stranded

Stop before writing. Record `git status`, the current branch, and
`git rev-list --left-right --count origin/main...HEAD`. Preserve each explicit
local commit on a named backup branch and move the work into a fresh isolated
worktree from `origin/main`. Do not run an automatic abort/reset helper against
a shared clone and do not discard an unclassified edit.

### The rule

1. The Mac's `main` is a **mirror of origin**, not a place work originates.
   Ship from an isolated feature branch through its normal hooks.
2. To sync it, **fetch + fast-forward** only. Never rebase it.
3. Do not create a bypass variable for a rebase or force-push.
4. Never run git WRITE commands against the mounted worktree from a sandbox —
   that mount cannot `unlink`, so a `.git/index.lock` it creates is stranded and
   then blocks git on the Mac host too (verified 2026-08-21: write and chmod
   succeed on that mount, unlink fails).

World Hub has its own tracked hooks. Verify the actual configured hooks in the owned checkout rather than assuming an older local installation is current.

---

## 13. DAILY ENGINE MAINTENANCE (owner update October 20, 2026; three-hourly since November 21, 2026)

**Owner order November 21, 2026 02:22 Chicago (session `session_01Gw7aDsC1z7GdpSYmDAM2kv`): "I WANT A ENGINE CUT OVER EVERY 3 HOURS."** Read every "04:00" and "03:30" below as "each scheduled cycle" and "its preparation (cycle minus 30 minutes)": the routine certified cutover runs at 01, 04, 07, 10, 13, 16, 19 and 22 America/Chicago, each with the same two-minute last-hand drain, five-minute break, certificate, drain/freeze/proof/rollback/seal/thaw, and no other announcement. Stage reserves a cycle at most 100 minutes early and prepares it once (`daily_preparation_date` is the Chicago date for the 04:00 anchor and `YYYY-MM-DDTHH` for the others); a non-anchor cycle is prepared only while the serving engine's `/health` schedule is three-hourly. Window migrations, the nightly release schema freeze, the Backup freeze baseline, the 03:00 readiness check and the 04:30 missed-cutover page stay at the 04:00 anchor. `tests/the-engine-cuts-over-every-three-hours.law.test.ts` pins the eight hours on every surface and both DST days. Contract for the lanes: [`docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md`](./docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md). **Before touching the release route or merging anything under `CONTROL_INPUTS`, read its "Custodian Checklist" section (2026-11-26): no release-control merge outside the merge window (enforced by the required status `Migration merge window` since 2026-11-26), readiness checked at S-90, no certification queued that cannot be selected, and a repeated rehearsal refusal is checked against a fresh copy (`backup-engine.yml` `refresh=true`) before anyone's code is blamed.**

**Owner direction November 6, 2026 (chat `01a1b095-8bd5-7d42-afcf-1a0843448274`):** All engine upgrades are staged and certified on isolated Backup during the day. Production replacements require certification for the exact version and may activate ONLY in the 04:00-04:05 America/Chicago maintenance window, after the 03:58 notice and all existing custody, freeze, proof, rollback and thaw safeguards. The temporary Phase1 hourly exception and historical urgent/degraded/owner-window replacement exceptions are revoked. A successful sealed release triggers a fresh Backup copy. Agents work in owned branches and merge through required checks; they never edit the live engine or a shared running Backup directly. A failed or missing certificate leaves the current engine running. Source preparation and non-engine delivery continue throughout the day.

Routine server updates activate at **04:00 America/Chicago only**, with a
03:58 last-hand announcement, a five-minute 04:00-04:05 maintenance countdown,
and the existing certified drain/freeze/thaw/rollback transaction. Use IANA
Chicago rules across DST. There is no hourly cash-game or platform freeze.
Tournament synchronized breaks remain hourly at :55 through :00; their pause
and blind-clock authority stays independent of global engine maintenance.

The owner explicitly requested scheduled daily server updates on October 20.
This is a narrow exception to the former no-release-timer rule: the existing
stage-engine-release.yml prepares protected main in the 03:30-03:50 Chicago
window. The first eligible Stage run (push, schedule, or completion of a protected-main push Backup, whether it certified, failed or timed out since O32, 2026-11-26) can reserve the date up to five elapsed hours before 03:30. The original job waits once until 03:30, then prepares once per Chicago date, and a late cron prepares nothing (2026-11-01,
`tests/daily-preparation-does-not-wait-for-a-punctual-cron.law.test.ts`),
through the existing receiver only. It
must not add a second publisher, watcher, retry agent or repair loop. Routine
pushes queue for that daily preparation; urgent releases and degraded-engine
recovery retain explicit, bounded emergency admission. A request deadline or
a missed daily window is never an emergency reason.

The release transaction refuses routine hourly certificates even while an old
engine is still serving during transition. Owner approved one final existing :55 window for this initial installation.
The exact `Engine-Release: daily-maintenance-transition` commit trailer admits
only an old engine's existing hourly certificate; it cannot request an extra
break and is refused once the serving engine exposes its daily schedule.
Never mark routine work urgent just to avoid waiting. Builds/checks/merge proceed now.
The database's conservative :50-:03 UTC DDL-only exclusion remains installed;
it never freezes players. Its durable entry/release-boundary predicate also
protects the actual 04:00-04:05 window and its finalization, or an emergency.
The observation-only scorecard migration stops grading nonexistent hourly
global freezes; it preserves the daily missing-break and emergency evidence.

Required invariants (verify their actual execution for the assigned change):

1. **The freeze lives in Postgres** (`zz_freeze_guard` BEFORE triggers on the
   seven money/seat tables + `fn_platform_frozen`), because the engine is
   dead for ~2 of the 5 minutes and pg_cron does not stop with it. Do not
   move it into engine memory; that guard is absent exactly when needed.
2. **Whoever paused a table resumes it.** The maintenance break and
   hand-for-hand are independent authorities (`maintenancePaused` vs
   `handForHandPaused`); never let one lift the other's pause.
3. **Never gate a table on `tables.status = 'paused'`** -
   `cash_tables_needing_engine` abandons it. The break is the single row in
   `engine_maintenance_break`.
4. **Deadlines are thawed, not burned.** If you add a wall-clock deadline a
   player can lose to (a hold, a window, a prompt), add it to
   `fn_thaw_platform` in the same PR, or a five-minute break silently eats it.
5. **Sweeps check `isMaintenanceFrozen()`** before moving money or seats.
   A new periodic sweep that moves either gets the gate in the same PR.
6. **Fleet-level alert rules carry the break guard**
   (`unless max_over_time(poker_maintenance_break_active[6m]) == 1`), or they
   page hourly about a stop we scheduled.
7. **The constants are law**: `tests/the-break-clocks-agree.law.test.ts` pins
   the daily Chicago boundary, deployment gate, freeze ceiling and windows
   across all five surfaces. (The deploy has no cron since 2026-09-10: every
   engine-affecting push is classified by `stage-engine-release.yml`, which
   sends one exact-SHA event to `auto-deploy-hetzner.yml`; that single receiver
   stages the durable host transaction and waits in its break gate.) If you
   deliberately change one, change them together with the law, in one commit.

The operating procedure for this section (adding to the engine, Backup
certification, the 04:00 cutover minute by minute, verification, window
migrations, rollback, read-only tools and the decision table for what an
agent does unprompted at 03:30 and 04:00) is
[`docs/ENGINE-RELEASE-RUNBOOK.md`](./docs/ENGINE-RELEASE-RUNBOOK.md);
`tests/the-runbook-names-what-it-cites.law.test.ts` keeps its paths and
constants true.

Full history and rationale: `docs/changelog/2026-09-01-scheduled-maintenance-break.md`
and `docs/changelog/2026-09-01-total-platform-freeze.md`. Remaining backlog:
issue #2563.

---

## 14. GRAPHIFY CODE GRAPH (advisory, owner-approved November 9, 2026)

Graphify (`graphifyy` on PyPI, CLI `graphify`, pinned to 0.9.105) builds a local
knowledge graph of the production code so an agent can locate code with one query
instead of several rounds of grep and file reads. It is **advisory only**: Grep,
Glob, Read and shell search stay fully available, and source code remains the
authority for every claim. Use the graph to find where to look, then read the lines.

**Skill:** `/graphify` (`.claude/skills/graphify/SKILL.md`) is the short how-to: what the graph is, setup, revision check, queries and rules.

**Install, build and environment (one command, every account and environment):**

```bash
scripts/dev/graphify-bootstrap.sh            # install CLI if missing, build or refresh graphify-out/
```

- The script pins `GRAPHIFY_BACKEND=none` and `GRAPHIFY_QUERY_LOG_DISABLE=1`. Extraction is
  tree-sitter AST only: no LLM, no API key and no network after the package install.
  Never run `graphify extract` without `--code-only` or with a backend; an API key in the
  environment would otherwise select a cloud model.
- Install route: `uv tool install graphifyy==0.9.105`, falling back to `pipx`, then `pip --user`.
  Cloud sessions install from PyPI through the approved package proxy.
- Scope is `.graphifyignore`: production code only (no docs, evidence, migrations, tests,
  scripts or assets). SQL functions, migrations and client-to-RPC wiring in SQL are therefore
  **not** in the graph; search for those directly.
- Storage: `graphify-out/` is gitignored and never committed (the graph is about 45 MB).
  On the owner's Mac, `~/.claude/settings.json` sets `env.GRAPHIFY_STORE="/Volumes/SmarterWork 1/agent-work/graphify-store"` so the
  graph and its cache live on the authorized SSD and `graphify-out` is a symlink. Cloud
  sessions keep it inside their own checkout.
- Cost: about 140 s on the Mac Studio and about 4 min on a 2-core cloud container, 0 tokens.

**Use:**

```bash
graphify query "where is the daily maintenance break triggered"   # scoped subgraph, ~2k tokens
graphify explain "MaintenanceBreak"                               # one concept and its neighbours
graphify path "scheduleHorseAction" "performAction"               # how two symbols connect
```

Then Read only the cited line ranges. If the graph cannot disambiguate (several nodes share
a name such as `decide()`), fall back to grep.

**Revision matching:** the graph is only valid for the revision it was built from.

```bash
scripts/dev/graphify-bootstrap.sh --check     # exit 0 = graph matches the checkout, 1 = stale or missing
scripts/dev/graphify-bootstrap.sh --refresh   # re-extract after pulling or editing code (about as long as a build)
scripts/dev/graphify-bootstrap.sh --rebuild   # full rebuild
```

`graphify-out/SOURCE_REVISION` records the commit the graph describes, plus `+dirty-<hash>` of any uncommitted changes, so a later edit makes `--check` report stale. Run
`--check` before relying on a graph in a reused checkout or after switching branches.

**Hooks (`.claude/settings.json`):** advisory nudges before Bash/Grep and Read/Glob, plus a
compaction reset. Each hook exits 0 and does nothing when `graphify` is not installed or no
graph exists, and pins `GRAPHIFY_HOOK_STRICT=0` so no environment variable can turn the
nudge into a denial. Project hooks add to user-level hooks; they never replace them (the Mac's
LocalDependencyGuard keeps running). Never install with `--strict`.

**Measured on November 9, 2026 (revision 2389aa15, three architecture questions, graph-only
agent vs grep/read agent):** both arms' cited lines were accurate. The graph arm used about a
third fewer question-specific tokens (about 68k vs 102k across the three questions, after a
measured ~70k fixed per-agent overhead) and fewer tool calls, but the search arm was more
complete where the answer runs through SQL or client code outside the graph's scope.

**Troubleshooting:**

- `graphify: command not found`: run the bootstrap, or `export PATH="$HOME/.local/bin:$PATH"`.
- `--check` reports stale: run `--refresh`.
- `warning: ... tree_sitter_sql not installed`: expected; SQL is out of scope.
- A query returns unrelated nodes: narrow it with symbol or file names, or use `explain`/`path`.
- Turn the nudges off for a session or shell: `export GRAPHIFY_HOOKS=off` (the hooks then exit immediately).

**Removal:** delete `graphify-out` (and the SSD store directory on the Mac), then
`uv tool uninstall graphifyy` (or `pipx uninstall graphifyy`). To remove it from the
repository, revert this section, `.claude/settings.json`, `.graphifyignore`,
`scripts/dev/graphify-bootstrap.sh` and the `graphify-out` line in `.gitignore`.

### 14.1 Owner's Mac: user-level Claude Code plugins (installed and verified November 10, 2026)

These are machine-level aids on the Mac Studio only. They are not part of this repository, and
cloud sessions do not inherit them. The owner policy, operating law, hardening standard and this
file override any plugin, hook or skill text; the Mac's `~/.claude/CLAUDE.md` states the same.

| Item            | Version                                        | Where                                                                                                        |
| --------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Claude Code CLI | 2.1.322 (2.1.15 kept on disk, auto-update off) | `~/.local/bin/claude`, a link to `~/.local/share/claude/versions/2.1.322`                                    |
| Ponytail        | 5.3.3 (`96608e07`)                             | `~/.claude/plugins/cache/ponytail/ponytail/5.3.3`, marketplace `DietrichGebert/ponytail`                     |
| Agent Skills    | 0.6.15 (`301b02b1`)                            | `~/.claude/plugins/cache/addy-agent-skills/agent-skills/0.6.15`, marketplace `addyosmani/agent-skills`       |
| Graphify CLI    | 0.9.105                                        | `~/.local/bin/graphify` (uv tool). No user-level skill or hook: `/graphify` is this repository's skill above |

**Invocation.** Ponytail is always on at level `full` through its SessionStart, SubagentStart and
UserPromptSubmit hooks. `/ponytail:ponytail lite|full|ultra|off` changes the level;
`/ponytail:ponytail-review`, `-audit`, `-debt`, `-gain` and `-help` are one-shot. Agent Skills
registers no hooks: its 25 skills load by description, with the commands `/agent-skills:spec`,
`:plan`, `:build`, `:test`, `:review`, `:code-simplify`, `:constraints`, `:webperf` and `:ship`,
and four reviewer agents.

**Coverage.** The Mac has one macOS user and one Claude Code configuration directory
(`~/.claude`), so the install serves whichever account is signed in to Claude Code on the Mac. It
is not installed per account. A cloud session of any of the six accounts runs in its own
environment and gets none of it; it gets only what this repository carries (the `/graphify`
skill, its advisory hooks and the bootstrap script).

**Verified November 10, 2026** in fresh `claude` 2.1.322 sessions on an isolated SSD2 fixture: all
nine enabled plugins loaded, 31 plugin hooks registered, the SessionStart hooks of Superpowers,
everything-claude-code and Ponytail exited 0, one command from each plugin resolved to its own
file, `/graphify` resolved to the repository skill, and the bootstrap built and queried a
code-only graph of the fixture. **Not verified:** any model turn or tool call, because the Mac
CLI sign-in had already expired (`claude auth login` restores it), and the desktop app's bundled
Claude Code (2.1.321).

**Limits.**

- No approval or permission behavior changed. Ponytail's hooks add context and observe tool
  results, Agent Skills adds no hook, and the user-level LocalDependencyGuard hook is untouched.
- Ponytail, Superpowers and Agent Skills overlap and sometimes pull in opposite directions
  (smallest change, test-first workflows, stop-and-ask). Policy decides. None of them adds an
  approval step or removes a required check, test or safeguard.
- Ponytail's default task board writes one row per turn to `~/.config/ponytail/band/<project>.csv`
  on the internal disk. Its webhook is unset, so nothing leaves the Mac.
- The Mac lists 466 skills against a 30,000-character listing budget, so skill descriptions are
  truncated. Invoke a skill by name when it matters.
- A user-level `graphify install` shadows this repository's `/graphify` skill with the upstream
  one (measured November 10, 2026, then removed). Do not run it.
- The CLI update renamed the `ralph-wiggum` plugin to `ralph-loop`.

**Disable, remove, roll back** (rollback to 2.1.15 is untested with the plugin state 2.1.322 wrote):

```bash
claude plugin disable ponytail@ponytail        # enable reverses it; same form for agent-skills@addy-agent-skills
claude plugin uninstall ponytail@ponytail && claude plugin marketplace remove ponytail
claude plugin uninstall agent-skills@addy-agent-skills && claude plugin marketplace remove addy-agent-skills
rm -r ~/.config/ponytail                       # Ponytail's local task board
# Previous CLI. Uninstall both plugins first: 2.1.15 rejects their manifests.
ln -sfn ~/.local/share/claude/versions/2.1.15 ~/.local/bin/claude
```
