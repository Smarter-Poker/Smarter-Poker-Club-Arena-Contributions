# The Smarter HUD: how the owner sees it before any player does (2026-12-03)

Nothing was merged, applied, deployed, published or switched to write this. Every claim about how the
repository works carries a file and line; lines are as read on branch `wip/smarter-hud-vip` on 2026-12-03.

**Updated 2026-12-03 by lane ENGINE-FIX:** the narrow rollout this document recommended is now BUILT on
the branch (section 4). Sections 1, 2, 3(d) and 4 describe the code as it is; section 4 carries the exact,
checked text that sets it. Nothing has been published: the setting is still its compiled default, 0 (off).

Owner order (`docs/player-hud/BRIEF.md:5-7`): "DO NOT PUBLISH THIS UNTIL I CAN SEE AND VERIFY EVERYTHING
MYSELF."

**Updated 2026-12-03 by lane BETA-LIST:** rollout 1 is no longer "platform staff" (three accounts). Owner order,
the same day: "ONLY ACTIVATE FOR ME AT THE MOMENT, I'LL BETA TEST EVERYTHING ... THEN WE WILL LAUNCH IT TO A FEW
MORE PLAYERS, BEFORE OPENING IT UP TO EVERYONE." Rollout 1 now serves an explicit **beta list**, the table
`public.player_hud_beta_users`, created by the HUD's migration with exactly one row: the owner's playing account
(KingFish, `47965354-0e56-43ef-931c-ddaab82af765`). No `profiles.role` is read anywhere in the engine's HUD
path. Adding a player later is a staff action (section 4, "Adding a player to the beta list").

**Updated 2026-12-06 by wave 3 lane A:** platform staff (`fn_is_platform_admin()`: profiles.role admin,
superadmin or god) add and remove beta players, and revoke or restore one account's HUD, through the staff
functions of `supabase/migrations/20261207014051_player_hud_staff_tools_revocation_reports_and_preferences.sql`;
every change is written to `public.player_hud_staff_audit`. A revoked account is answered exactly like an account
with no HUD access (`server/src/services/playerHud/PlayerHudRevokedList.ts`).

## 1. The answer

There is no staging site, no preview origin and no reachable test engine in this repository. The only place a
phone can use the real HUD against real tables is production. So the order can be met in two steps and no
fewer:

1. **Before anything merges:** screenshots and a recorded walkthrough from the existing render harness
   (fixture data), shown to the owner in the chat. This is the only evidence that needs no merge.
2. **Then, on his go:** merge dark, and switch **rollout 1, the beta list** on (section 4): the HUD answers
   only the accounts on the beta list (today the owner alone) and is the same 404 as "off" for every other
   account, platform staff included. The owner uses it on his phone at real tables. A few more players are
   added to the list later by platform staff (section 4); opening it to everyone is a later, separate switch.

The switch is one number, the engine runtime setting `playerHud.rollout`: 0 off (the compiled default),
1 beta list only, 2 every entitled seated player (`server/src/services/playerHud/PlayerHudRollout.ts`;
`server/src/engine/runtimeSettings/registry.ts`, key `playerHud.rollout`). The engine reads it every 30
seconds, so step 2 needs no engine cutover of its own and no edit of the engine host's environment file. The
old on/off environment variable no longer turns anything on.

## 2. Facts every option rests on

| Fact                                                                                                                                                                                                                            | Where                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The switch is the runtime setting `playerHud.rollout` (0, 1, 2; compiled default 0), read from the settings store's current snapshot on every request and every accepted hand; the store reads the database every 30 seconds    | `server/src/services/playerHud/PlayerHudRollout.ts` (`playerHudRollout`); `server/src/engine/runtimeSettings/registry.ts` (key `playerHud.rollout`); `server/src/engine/runtimeSettings/store.ts:33`             |
| `PLAYER_VIP_HUD` turns nothing on. Its one meaning is a hard off: the exact value `off` forces rollout 0 whatever is published                                                                                                  | `server/src/services/playerHud/PlayerHudRollout.ts` (`PLAYER_HUD_ENV_HARD_OFF`)                                                                                                                                  |
| Rollout 0: all three routes answer 404 before authentication                                                                                                                                                                    | `server/src/handlers/playerHud.ts` (`admit`, `routePlayerHud`); `server/src/router.ts:690-696`                                                                                                                   |
| Rollout 1: a caller whose user id (from his own token) is on the beta list `player_hud_beta_users` is served, by his entitlement; every other caller, platform staff included, gets the bytes of rollout 0                      | `server/src/handlers/playerHud.ts` (`admit`); `server/src/services/playerHud/PlayerHudBetaList.ts`; `fn_player_hud_beta_users` in `supabase/migrations/20261203195942_player_hud_format_and_versus_profiles.sql` |
| Served: member is `vip`; an account that never held a membership is `trial` until 100 hands are spent (one per accepted hand he is dealt into while the HUD is being served to him), then `locked`; a lapsed member is `locked` | `server/src/services/playerHud/PlayerHudEntitlement.ts` (header)                                                                                                                                                 |
| Hand counting returns at its first line while the HUD is not recording (rollout 0, and rollout 1 with no beta viewer in the last 15 minutes)                                                                                    | `server/src/services/playerHud/PlayerHudFormatStore.ts` (`recorderOn`, `playerHudOnAcceptedHand`); `PlayerHudRollout.ts` (`playerHudRecording`)                                                                  |
| Client is already mounted in the table page and Player Stats                                                                                                                                                                    | `src/pages/TablePage.tsx:35220`, `:35238`; `src/pages/PlayerStatsPage.tsx:74`, `:1950`                                                                                                                           |
| Client draws only for access `vip` or `trial`; a 404 is silent and stops all HUD requests for ten minutes                                                                                                                       | `src/services/playerHud/PlayerHudService.ts:12-14`, `:22-25`, `:55`, `:58-60`                                                                                                                                    |
| Client engine address: `VITE_GAME_SERVER_URL`, else production engine in a production build, else `http://localhost:8080`                                                                                                       | `src/services/playerHud/PlayerHudService.ts:62-67`; `src/services/GameServerAPI.ts:29-31`                                                                                                                        |
| The production build sets no `VITE_GAME_SERVER_URL`                                                                                                                                                                             | `.github/workflows/publish-club-arena-transaction.yml:194-201`                                                                                                                                                   |
| A `wip/` branch gets no proposal signal, no pull request, and is held by the merge guard                                                                                                                                        | `.github/workflows/agent-branch-proposal.yml:11-15`; `.github/workflows/agent-open-pr.yml:37`; `.github/workflows/agent-autopilot.yml:44-48`                                                                     |
| A push to `main` publishes the client at once; there is one publisher and it publishes only current main                                                                                                                        | `.github/workflows/publish-club-arena.yml:35-42`, `:89-93`, `:108-113`; `PUBLISHING.md:132`                                                                                                                      |
| Engine changes reach production only at a scheduled cycle: 01, 04, 07, 10, 13, 16, 19, 22 Chicago                                                                                                                               | `server/src/maintenance/maintenanceSchedulePolicy.json:5-6`; `docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md:13-27`; `CLAUDE.md:1786`                                                                                  |
| The break happens every cycle whether or not a release rides it                                                                                                                                                                 | `docs/ENGINE-RELEASE-RUNBOOK.md:589-592`; `docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md:25`                                                                                                                          |
| The engine's environment is one file on the host, not in the repository, never written by a deploy                                                                                                                              | `docs/voice-turn-relay.md:298-308`; `server/scripts/engine-up.sh:49`, `:485`; `.github/workflows/auto-deploy-hetzner.yml:675`                                                                                    |
| Agents never edit that file by hand                                                                                                                                                                                             | `docs/ENGINE-RELEASE-RUNBOOK.md:148`                                                                                                                                                                             |
| An engine that calls a new database function cannot release until its migration is installed from main                                                                                                                          | `docs/ENGINE-RELEASE-RUNBOOK.md:227-234`; `CLAUDE.md:382-389`                                                                                                                                                    |

## 3. The options

### (a) Screenshots and a recorded walkthrough from the render harness

- **Exists today.** `tests/harness/player-hud/` renders the real seat, board, pot and corner components
  with the real stylesheets inside the real `PlayerHudProvider`; the engine is replaced by fixtures
  (`tests/harness/player-hud/scene.tsx:1-4`, `entry.tsx:1-4`, `:26-45`). `shoot.mjs` writes PNGs of the
  plates, the player sheet on each tab, the "?" panel, the locked key, the trial key, My Stats and the
  unavailable state, at 375x812 and 375x667, six-max and nine-max
  (`tests/harness/player-hud/shoot.mjs:1-18`, `:116`, `:229-230`, `:283-287`), and answers every network
  request locally (`:127`). The Leaks section has its own harness
  (`docs/player-hud/harness/README.md:1-13`, `:24-28`).
- **Merged or deployed:** nothing.
- **Players see:** nothing.
- **Cutovers:** none.
- **Off:** nothing to turn off.
- **Gaps and risks:** made-up players and numbers, not his tables. The owner looks; he does not touch. The
  harness writes stills only: a recording needs Playwright video capture added to `shoot.mjs` (not built).
  Fonts must be installed or the plate widths are wrong (`shoot.mjs:15-17`).
- **A variant that puts fixtures on his phone:** the repository already ships one standalone fixture page
  to the production origin, `diamond-test.html` ("no account, no wallet", `noindex`), built by `build:ci`
  (`diamond-test.html:6`; `vite.config.ts:40-66`; `package.json:10`). A `hud-preview.html` built the same
  way would let him tap the fixture HUD on his own phone after one client merge and no cutover. It is a
  public address anyone could open, so it is itself a publication of the design. Not recommended without
  his say-so.

### (b) Local Vite dev server against a locally run engine

- **Client half is documented.** `npm run dev` is the local preview (`CLAUDE.md:137-143`); the dev server
  listens on all interfaces at port 5173 (`vite.config.ts:194-196`), so a phone on the same network could
  open it, and a development build looks for the engine at `http://localhost:8080`
  (`src/services/playerHud/PlayerHudService.ts:62-67`), which on a phone is the phone itself unless
  `VITE_GAME_SERVER_URL` is set.
- **Engine half is not.** There is no `server/README`. The engine's start scripts read `server/.env`
  (`server/package.json:9-10`), whose keys include the production service-role key (`.env.example:32`);
  agents may not source an env file or copy a key (`CLAUDE.md:168`). No document describes a local
  database stack for the engine. `server/sim` is an in-process harness with "no Supabase round-trip" and
  no HTTP server (`server/sim/README.md:1-4`; `server/package.json:13`); it cannot answer `/hud/table`.
- **Merged or deployed:** nothing. **Players see:** nothing if a local database were used. **Cutovers:**
  none.
- **Risks:** the only engine that could be started locally today is one holding production credentials,
  which would be a second engine writing to the production database. Do not do this. A safe version needs a
  local database, auth and seed that nobody has documented; it is a project, not a step.

### (c) The isolated Backup engine

- **Not reachable from a phone, by design.** Backup is SSH-only on its own host, runs against a schema
  copy with a horse-only seed, holds no production credential and can reach private addresses only
  (`docs/ENGINE-RELEASE-RUNBOOK.md:321-329`). Its engine port is bound to the host's loopback
  (`server/standby/standby-engine.sh:44`, `:1268`) and the script refuses to run if the network can reach
  the internet (`:284-290`). The runbook says Backup cannot "exercise a human browser session"
  (`docs/ENGINE-RELEASE-RUNBOOK.md:583-585`).
- **No URL or flag exists** to point a client build at it; the production build names no engine override
  (`.github/workflows/publish-club-arena-transaction.yml:194-201`).
- **Who may deploy to it:** only Git. A push to main touching `server/**`, the nightly schedule, a
  post-seal dispatch, or a manual dispatch of one exact SHA (`docs/ENGINE-RELEASE-RUNBOOK.md:335-338`,
  `:460-461`; `.github/workflows/backup-engine.yml:165-176`). "Nobody edits the running clone"
  (`docs/ENGINE-RELEASE-RUNBOOK.md:578-579`).
- **The HUD is off there.** Backup runs on a schema copy with a horse-only seed; unless a settings version
  naming `playerHud.rollout` is in that copy the rollout is the compiled 0, so the HUD routes are 404
  there too. Whether the copy carries production's settings rows was not checked. (`write_env` writes a
  fixed list without `PLAYER_VIP_HUD`, `server/standby/standby-engine.sh:1195-1220`; that variable no
  longer turns anything on in any case.)
- **What Backup does give:** certification that an engine build carrying the HUD code boots, swaps, soaks
  and rolls back with the option off. That is a safety proof for option (d), not something the owner can
  look at.

### (d) Merge dark to production, then enable for one account

- **Merged and deployed:** everything on the branch through one protected pull request from a branch that
  is not `wip/`. The migration installs into production at merge (`CLAUDE.md:382-389`). The client
  publishes at once (`.github/workflows/publish-club-arena.yml:35-37`). The engine rides the next cycle
  whose preparation opens after the migration is installed and Backup has certified the commit
  (`docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md:66`).
- **What players see while it is dark:** nothing. Each open table tab sends one `POST /hud/table`, gets
  404 and stays quiet for ten minutes (`src/services/playerHud/PlayerHudService.ts:22-25`, `:55`). The HUD
  code and its labels are in the public bundle for anyone who reads it.
- **Cutovers:** no extra break; the code rides a break that happens anyway
  (`docs/ENGINE-RELEASE-RUNBOOK.md:589-592`).
- **Enabling for a named list only: built (section 4; first as platform staff, replaced the same day by the beta list).** When this document was first written no rollout narrower
  than "everyone" existed: no per-account or per-club allowlist for any engine feature, and the option was
  one global environment variable. What exists that the build uses:
  - (as first built, replaced by the beta list the same day and no longer read) the platform staff role:
    `profiles.role` in `admin`, `superadmin`, `god`, which the engine already
    reads for arena table admin (`server/src/handlers/admin.ts:47-51`, `:73-81`) and the client mirrors
    (`src/utils/platformRoles.ts:8-11`, `:62`; `src/components/auth/PlatformStaffGuard.tsx:14-18`). That
    file recorded three such accounts in production, one `admin` and two `god`
    (`src/utils/platformRoles.ts:16-21`);
  - engine runtime settings, live within 30 seconds with no cutover, integers and numbers only
    (`docs/ENGINE-RELEASE-RUNBOOK.md:273-315`; `server/src/engine/runtimeSettings/registry.ts:5-8`, `:50`;
    `server/src/engine/runtimeSettings/store.ts:33`).
    The Horse option switch table was not used (it accepts only names the decision ledger registers, and
    every registered name is passed to the decision workers).
- **The environment variable is no longer the switch.** As first built, someone had to edit
  `/opt/club-arena/server/.env` on the engine host by hand (agents may not,
  `docs/ENGINE-RELEASE-RUNBOOK.md:148`), and from the next cycle every player had the HUD or its trial.
  That failed the order and is gone: the variable now only forces OFF (section 4).
- **Risks of the dark merge itself:** the migration is permanent once installed (four tables, eleven
  functions, one seeded beta-list row, rows into the existing `vip_feature_usage_monthly`;
  `supabase/migrations/20261203195942_player_hud_format_and_versus_profiles.sql:10-14`). A migration the
  applier refuses blocks every engine release until it is fixed or reverted
  (`docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md:83`), so rehearse first, option (e).

### (e) Rehearsing the draft migration

- **Route:** from the pushed branch, `bash scripts/dev/rehearse-migration.sh [verify.sql] --wait`
  (`scripts/dev/rehearse-migration.sh:4-24`; `CLAUDE.md:289-295`). It dispatches the manual door of
  `window-migrations-install-before-merge.yml` from main with the branch name
  (`scripts/dev/rehearse-migration.sh:66`); the branch's migrations are installed as data into a throwaway
  schema-only copy of production with no rows, through the same rehearsal and DDL-guard jobs a pull
  request gets (`.github/workflows/window-migrations-install-before-merge.yml:37-44`, `:53-63`). Exit 0
  installed, 1 refused, 3 could not tell.
- **Works from `wip/`:** the branch check allows any name but `main` and `HEAD`
  (`scripts/dev/draft-migration-rehearsal.mjs:33-51`). The branch must be pushed and equal to origin
  (`scripts/dev/rehearse-migration.sh:50-55`).
- **Merged or deployed:** nothing. **Players see:** nothing. **Cutovers:** none. **Off:** nothing to turn
  off.
- **Limits:** it proves the SQL installs and passes the guards. It proves nothing about behaviour with
  rows, and nothing the owner can look at. The SQL has never been executed on any PostgreSQL
  (`docs/changelog/2026-12-03-player-hud-format-versus.md:46-47`), so this is required before any merge.
- **Not verified:** whether the manual door is on main yet. Its changelog is dated today and headed
  "Acceptance After Merge" (`docs/changelog/2026-12-03-a-draft-migration-has-somewhere-to-run.md:51-55`),
  and this checkout has no git history to check. If the dispatch is refused, a draft pull request gets the
  same rehearsal (`.github/workflows/window-migrations-install-before-merge.yml:50-52`).

## 4. The route: (a), then (d) behind rollout 1, the beta list

One route, in order: harness evidence in chat, his go, rehearsal, dark merge, the code rides a scheduled
cycle, the beta-list switch, his phone.

### What is built (lane ENGINE-FIX, on the branch, not merged)

1. **One registry key**, `playerHud.rollout`, integer, 0 to 2, compiled default 0, consumer
   `player_hud_rollout` (`server/src/engine/runtimeSettings/registry.ts`). The law
   `server/src/engine/runtimeSettings/compiledDefaultsMatchTheCode.law.test.ts` holds its default equal to
   the code's constant and lists it as a key added after the seed.
2. **`server/src/services/playerHud/PlayerHudRollout.ts`** reads it from the settings store's current
   snapshot. `PlayerHudOption.ts` keeps the old names for the earlier lanes (`playerHudOptionOn()` is
   "rollout above 0").
3. **`admit` in `server/src/handlers/playerHud.ts`:** rollout 0 answers 404 before authentication. Rollout
   1 authenticates the caller and looks up his user id (from his own token, never the body) on the beta list
   (lane BETA-LIST, `server/src/services/playerHud/PlayerHudBetaList.ts`): the engine holds the list in memory,
   reads it through `fn_player_hud_beta_users()` (service role) at most once a minute, one read at a time,
   given up after 2 seconds; a failed read keeps the last good list, and with none ever read the list is
   empty. It answers the SAME status and body as rollout 0 to everyone who is not on the list, a signed-out
   caller, a platform staff account and everyone while no list could be read included, and does nothing more
   for them (not even a membership read). A listed caller is then served by his entitlement exactly as at
   rollout 2 (the owner is a member, so `vip`).
4. **The recorder** follows `playerHudRecording()`: always at rollout 2, never at 0, and at 1 only while a
   beta viewer was served in the last 15 minutes.
5. **The lifetime profiles no longer depend on a Horse strategy switch.** While the HUD records, the lifetime
   profile store is armed under a second reason that loads and maintains profiles and turns on no Horse
   decision consumer (`server/src/services/OpponentHudStore.ts`, `setPlayerHudReason`;
   `server/src/services/OpponentHudPlayerHudReason.test.ts`).

### The truth table

What the engine does, by what it reads:

| `PLAYER_VIP_HUD` in the engine environment | `playerHud.rollout` as the engine holds it                                                                                         | Rollout |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ------- |
| exactly `off`                              | anything                                                                                                                           | 0       |
| unset, or any other value (`on` included)  | nothing published, the key left out of the published version, a version the engine refused, or a settings store that never started | 0       |
| unset, or any other value                  | 0                                                                                                                                  | 0       |
| unset, or any other value                  | 1                                                                                                                                  | 1       |
| unset, or any other value                  | 2                                                                                                                                  | 2       |

What each rollout does:

|                                                             | 0 off                                          | 1 beta list only                                                                                 | 2 every entitled seated player                        |
| ----------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Signed-out caller                                           | 404 `{"error":"Not Found"}`, not authenticated | the same 404 bytes                                                                               | 401                                                   |
| Account not on the beta list (staff, member, trial, lapsed) | the same 404, not authenticated                | the same 404 bytes; nothing is built, warmed, noted, read or metered for him                     | served by his entitlement: `vip`, `trial` or `locked` |
| Account on the beta list                                    | the same 404                                   | served by his entitlement, as at 2                                                               | the same                                              |
| Engine work per HUD request                                 | none                                           | authentication, and the beta list from memory (re-read at most once a minute for the process)    | authentication and the caller's `profiles` row        |
| Hand recording (format and versus profiles)                 | none: the hand row is not read                 | only while a beta viewer was served in the last 15 minutes; then exactly as at 2. Otherwise none | every accepted hand                                   |
| Lifetime profile store, armed for the HUD                   | no                                             | only inside that beta session                                                                    | yes                                                   |
| Timers and database writes of the HUD                       | none                                           | only inside that beta session                                                                    | the 30-minute save, the 5-minute usage save           |

Pinned by `server/src/handlers/playerHud.test.ts` ("THE ROLLOUT GATE"),
`server/src/services/playerHud/PlayerHudBetaList.test.ts` and
`server/src/services/playerHud/PlayerHudEngineFix.test.ts` ("THE ROLLOUT and what the recorder does at
each").

### The exact way to set it

**Nothing below has been run. Do not run any of it before the owner says go and the code is serving.**

Order matters:

1. The engine release that registers the key must be SEALED and serving first
   (`https://engine.smarter.poker/health` shows the sealed revision). An engine that does not register
   `playerHud.rollout` refuses the WHOLE settings version that names it and keeps serving its last good
   one (`docs/ENGINE-RELEASE-RUNBOOK.md`, section 2a, "What the engine refuses").
2. The publish is a migration, the reviewed route. Create the file with
   `node scripts/new-migration.mjs "the smarter hud rollout one beta list only"` (never a hand-typed
   version) and give it this body. It has NOT been created in the repository, because a migration file on
   main is installed.

```sql
BEGIN;

SET LOCAL lock_timeout = '2s';

-- the publisher's own lock, taken first, so the active version read below is the one this publish replaces
SELECT pg_advisory_xact_lock(hashtext('ca_engine_runtime_settings_publish'));

SELECT public.fn_ca_engine_runtime_settings_publish(
  coalesce(
    (SELECT v.settings
       FROM public.ca_engine_runtime_settings_active a
       JOIN public.ca_engine_runtime_settings_versions v ON v.version = a.version
      WHERE a.singleton),
    '{}'::jsonb
  ) || jsonb_build_object('playerHud.rollout', 1),
  'The Smarter HUD: rollout 1, beta list only, for owner verification',
  'migration <the version new-migration.mjs printed>'
);

COMMIT;
```

**Why this text and not a settings file.** A publish replaces the whole settings object, and a key left out
returns to its compiled default (`docs/ENGINE-RELEASE-RUNBOOK.md:293`). Publishing `{"playerHud.rollout": 1}`
alone would reset every live Horse setting. The statement above builds the new settings from the ACTIVE
version's own settings with this one key set, inside the database, under the publisher's lock
(`fn_ca_engine_runtime_settings_publish` takes the same advisory lock;
`supabase/migrations/20261119211354_engine_settings_change_at_the_next_hand_without_a_cutover.sql`). Every
key already published is carried by construction and nothing is copied by hand.

What was checked on this text, on this checkout: `migrationCostRisks`, `unboundedInstallTimeFunctionCalls`,
`overBudgetCalls`, `wallClockLatencyGates` and `wideLiveTableScans` of `scripts/ci/migration-cost-shape.mjs`,
`missingProbes` of `scripts/ci/migration-function-probes.mjs`, `migrationTransactionShape` of
`scripts/ci/migration-transaction-shape.mjs` and `installerClaimRisks` of
`scripts/ci/migration-installer-claim-shape.mjs` all answered clean. **Not checked:** it has not been
rehearsed on a PostgreSQL, and no settings change has gone through a migration before (every migration in
the repository that names `fn_ca_engine_runtime_settings_publish` is the one that defines it), so rehearse
it first with `bash scripts/dev/rehearse-migration.sh --wait`.

3. **Everyone:** the same file with `2` in place of `1` and its own note. **Off:** the same with `0`.
4. **Proof it took.** Within 30 seconds of the install the engine logs
   `[EngineRuntimeSettings] version N accepted`; the owner's account at a table then gets plates and every
   other account (staff included) gets none.

### Adding a player to the beta list (lane BETA-LIST; staff route since wave 3, 2026-12-06)

The list is the table `public.player_hud_beta_users` (`user_id uuid` primary key, `added_at`, `note`). No
browser role can read or write the table itself. Since migration
`20261207014051_player_hud_staff_tools_revocation_reports_and_preferences.sql` platform staff change it through
two functions, each callable only by a signed-in account that `public.fn_is_platform_admin()` accepts (the same
role list the client's `src/utils/platformRoles.ts` mirrors), each writing one row to
`public.player_hud_staff_audit` (who, what, whom, when):

- `fn_player_hud_staff_find_player(p_query)`: up to 20 players by username, arena name or pasted id;
- `fn_player_hud_staff_set_beta(p_user_id, p_on)`: `true` adds the player, `false` takes him off;
- `fn_player_hud_staff_overview()`: the beta list and the revoked list as they stand.

No setting changes and no engine cutover: every engine reads the list again within a minute. The id is the
player's `profiles.id` (the same id the engine sees in his token). Rollout 1 must be the published rollout for the
list to matter: at 0 nobody is served, at 2 every entitled seated player is. A reviewed migration that inserts or
deletes a row still works and is the route when no staff session is at hand.

Revoking one account's HUD is the same route: `fn_player_hud_staff_set_revoked(p_user_id, true, p_reason)` and
`false` to restore. The engine reads `fn_player_hud_revoked_users()` (service role) at most once a minute and
answers a revoked account exactly like one with no HUD access, on every rollout (no trial either).

**The direct publisher is NOT the route for this key as it stands.**
`npx tsx scripts/runtime-settings-publish.ts --publish <file>` sends exactly the keys in the file
(`server/scripts/runtime-settings-publish.ts:107-123`), so the file would have to carry every key already
published, copied by hand from a read of production. That is the mistake the warning above is about.

### Release order for `playerHud.rollout` (added by lane ENGINE-GAMES, from the independent Horse-store review)

An engine that does not know a published runtime-settings key REFUSES that settings version and every later
version, and after a restart it serves the COMPILED DEFAULTS FOR ALL SETTINGS, the Horse settings included,
until it reads a version it accepts (`docs/ENGINE-RELEASE-RUNBOOK.md`, section 2a). One early publish of this
key can therefore silently put every Horse setting back to its compiled default on any engine that does not
register it. The order is fixed:

1. **Seal first, everywhere.** Publish a version naming `playerHud.rollout` only after the engine release that
   registers it is SEALED and serving on every engine that can be serving, INCLUDING the rollback target of
   that release. If the rollback target is older than this release, it does not know the key: wait until the
   rollback target is itself a release that registers it (the next sealed cycle after this one), or accept
   that a rollback first needs step 3.
2. **Then publish** (the migration in "The exact way to set it" above) and confirm the engine logged
   `[EngineRuntimeSettings] version N accepted` for that version on every engine.
3. **Before ANY engine rollback below this release:** publish a version WITHOUT the key (the statement above
   with `- 'playerHud.rollout'` in place of the `||` clause), confirm the engine accepted that version (the
   same log line, with the new N), and only then roll back. Never roll back first and fix the settings
   after: the older engine would be serving compiled defaults for every Horse setting in the meantime.

### Before rollout goes above 0 while the Horse option `omahaOpponentLifetimeHud` is off

The plates read the lifetime store (`server/src/services/OpponentHudStore.ts`), which the HUD arms under its own
reason when the Horse option is off. Armed, the store reads its sync point; if there is none, or it is older
than 48 hours (`HUD_ACTIVATION_MAX_CATCHUP_MS`), it raises `OpponentHudSyncHeld` and stays held until the backfill
(`scripts/opponent-hud-build.ts --apply`) writes a fresh one, and the hands before its catch-up are in no
profile. So, before publishing rollout 1 or 2 with that option off, confirm the sync point is under 48 hours
old. Read-only (no write, one indexed table; run through the read-only workflow route, never with a copied key):

```sql
SELECT family,
       user_id,
       wm_ms,
       to_timestamp(wm_ms / 1000.0)                          AS sync_at,
       now() - to_timestamp(wm_ms / 1000.0)                  AS age,
       (now() - to_timestamp(wm_ms / 1000.0)) < interval '48 hours' AS fresh_enough,
       updated_at
  FROM public.opponent_hud_profiles
 WHERE user_id IN ('#sync', '*')
 ORDER BY family, user_id;
```

The store takes the NEWEST `wm_ms` of these rows across the three families (`activate`, the read of `'*'` and
`'#sync'`). If no row is returned, or the newest `age` is 48 hours or more, run the backfill first (or accept the
alert and the gap knowingly). Not run: no database was touched by this lane.

### Cost, off switch, risks

- **Cutovers:** one scheduled cycle carries the code (no extra break). Beta list on, everyone on, and off are
  setting publishes: none.
- **Off:** the migration above with `0`. Through the reviewed route an ordinary migration merged inside a
  cycle's hold waits until ten minutes after that cycle
  (`docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md:53`), so allow up to about three hours. At rollout 1 only
  the accounts on the beta list are exposed, so the slow path is acceptable; decide the fast path before
  rollout 2.
- **The hard off.** `PLAYER_VIP_HUD=off` in the engine host's environment forces rollout 0 whatever is
  published. It is an edit of a host file agents may not make and it takes an engine start
  (`docs/ENGINE-RELEASE-RUNBOOK.md:148`); it exists as a last resort and nothing in the route needs it.
- **ROLLING THE ENGINE BACK BELOW THIS RELEASE.** Once a version naming `playerHud.rollout` is the active
  one, an engine release that does not register the key refuses that version and every later version built
  on it, and after a restart serves the compiled defaults for EVERY setting until it reads a version it
  accepts (`docs/ENGINE-RELEASE-RUNBOOK.md`, 2a: "Before the first good read after a restart the compiled
  defaults serve"). So before any rollback to a release older than this one, publish a version without the
  key (the statement above with `- 'playerHud.rollout'` in place of the `||` clause). This is true of
  every key added to the registry; it is written here because this is the first key whose publish is
  scripted.
- **Players at rollout 1:** no plate, no key, the same 404. Each open table tab sends one request, is
  authenticated, is looked up on the in-memory beta list (no read of his own), gets 404 and then stays quiet
  for one minute, doubling to ten (`src/services/playerHud/PlayerHudService.ts`). Nothing is recorded for
  them and no hand is counted unless a beta viewer is in session.
- **While a beta viewer is in session at rollout 1** the engine counts every accepted hand in memory, as
  it does at rollout 2, and saves in batches on a 30-minute timer; that load is new and the engine is one
  core (`CLAUDE.md:219-223`). The session ends 15 minutes after his last request.
- **The beta list is one account: the owner's playing account, KingFish** (`47965354-0e56-43ef-931c-ddaab82af765`,
  the id the order named). Not checked against production: no database was touched. If the id is not the
  account he plays on, he sees the 404 like everyone else; correct it with the beta-list migration above.
- **Empty or thin plates are still possible with everything correct.** The plates no longer depend on the
  Horse option `omahaOpponentLifetimeHud`. But a profile is only as old as the lifetime store's own data:
  if that store was never armed in production, or its sync point is older than 48 hours, it raises
  `OpponentHudSyncHeld` and the hands before its catch-up are in no profile until the backfill runs
  (`scripts/opponent-hud-build.ts --apply`; `server/src/services/OpponentHudStore.ts`, `activate`). Its
  production state was not checked. The format numbers (tournament, sit and go, satellite, spin) start
  counting when recording first starts, and are shrunk toward each player's own lifetime rate until then.
- **Lightning rooms are served** (the hand the room is being shown); between two hands a room answers
  `Table Not Ready`.
- **He sees one access state.** A member sees `vip`; the trial and locked looks come from the harness, or
  from a second account on the beta list that is not a member. A listed account that never held a membership
  is on the one trial like any other account, and the hands it is dealt while watching spend it.

### What the owner does on his phone

1. In the chat: look at the screenshots and the recording. Say go, or say what to change. Nothing merges
   before this.
2. Wait for the report that the release sealed AND that rollout 1 is live. It will name the sealed
   revision and the settings version the engine accepted.
3. Open `https://smarter.poker/hub/club-arena`, signed in as his own playing account (KingFish, the one
   account on the beta list). Reload once so the phone holds the new client.
4. Sit down at a cash table with at least one other player. Watching is not enough: the engine answers
   only a player who HOLDS A SEAT at that table (lane ENGINE-GAMES, `server/src/services/playerHud/PlayerHudSeated.ts`):
   an observer, a player at another table, a waiting-list player and a busted or moved tournament player
   are refused; a player sitting out still holds his seat and is served. A listed player who is not seated is
   refused too, at every rollout stage.
5. When the next hand starts, look at the other seats: each plate shows two numbers and a hand count
   (`docs/player-hud/BRIEF.md:53-54`). A seat with no plate yet fills in on a later hand. If plates had
   been open on that table before the switch, the tab may wait up to ten minutes before it asks again;
   reloading the page asks at once.
6. Tap a plate. Go through every tab of the sheet and the "?" panel. Switch the HUD off and on with the
   table key.
7. Open My Stats at the table, then the Player Stats page and its Leaks section.
8. Do the same at a tournament or sit and go, and at a spin, for the short-stack numbers, and at a
   Lightning table. Then at a PLO6, PLO8, fixed-limit Hold'em, fixed-limit Omaha hi-lo, pineapple or short
   deck table (lane ENGINE-GAMES): the plate is VPIP, PFR, 3-Bet and Fold To 3-Bet (Shove at a tournament
   table) from that game's own counts, a rate shows only from 20 opportunities, and the sheet has Preflop
   (and Short Stack at a tournament) only. These games start counting when recording starts; nothing is
   read back from before.
   8b. A club can turn the HUD off for the whole club, one tournament, one cash game (every table it opens) or one
   table: "Allow Smarter HUD In This Club" on Club Settings (owner, co-owner and admin), "Allow Smarter HUD In This
   Tournament" when a tournament is created or edited on Game Management, "Allow Smarter HUD At This Table" when a
   cash game is created (Table Config, Regular tab), and the same switch in Edit Table on the club's Game Management
   page for a running table. A whole-club or whole-tournament Off switch overrides every table inside it. Seated
   players there are answered `HUD Is Off At This Table` within a minute; hands are still counted. Only someone who
   may run that club's games can set it (lanes CLUB-SWITCH and HUD-OPS).
9. Read every screen for anything that marks a seat as a Horse (`docs/player-hud/BRIEF.md:37-41`).
10. Sign in as any account not on the list (a VIP one, or a staff account, if he has one), or have someone do
    it beside him, at the same table: no plates, no HUD key, nothing new. That account is being told the HUD
    does not exist.
11. Name the next few beta players (the beta-list migration above, no switch), then say "launch" (rollout 2),
    or list the changes. Until he does, no player but those on the list has it. To stop at any point say
    "off" (rollout 0; full step-by-step rollback and pre-rollback key-withdrawal runbook:
    [`docs/player-hud/ROLLBACK.md`](./ROLLBACK.md)).

### Live spectator gate verification receipt (2026-12-05) and mandatory pre-rollout-2 check

- **2026-12-05 live verification receipt (`2026-12-06T00:36:57.504Z` UTC):** ran read-only
  `node scripts/ops/verify-hud-spectator-gate.mjs` against `https://engine.smarter.poker`. All 6 probes
  (`unauthenticated` and `invalid_bearer` across `POST /hud/table`, `POST /hud/player`, and `POST /hud/me`)
  returned HTTP `404` with `seats=0, groups=0`, exiting `0` (`verdict=PASS`).
- **Mandatory pre-rollout-2 seated-player gate check:** after rollout `1` is enabled and BEFORE advancing
  `playerHud.rollout` to `2`, an operator MUST run:
  `HUD_SPECTATOR_TOKEN=<non-seated-session-jwt> node scripts/ops/verify-hud-spectator-gate.mjs --table-id <live-table-uuid>`
  (never passing or logging raw tokens into transcripts) and confirm exit `0`: `POST /hud/table` and
  `POST /hud/player` refuse the watching-only caller with `403` (`You Must Be Seated At This Table`) or `404`
  and `seats=0, groups=0`.

## 5. Where documents and code disagree

Prefer the workflow or code in each case.

- **Cutover times.** `CLAUDE.md:1788-1793` and `docs/ENGINE-RELEASE-RUNBOOK.md:149` say 04:00 Chicago
  only; `.env.example:27-29` says once a day. The policy file the engine and workflows read says every
  three hours (`server/src/maintenance/maintenanceSchedulePolicy.json:5-6`), as does `CLAUDE.md:1786`.
- **Graceful stop.** `docs/changelog/2026-12-03-player-hud-format-versus.md:44-45` says the engine's stop
  does not save the HUD profiles yet. It does (`server/src/index.ts:697`).
- **Trial count.** `docs/changelog/2026-12-03-smarter-hud-engine-read.md:34-35` says the trial count is
  lost at a restart. The entitlement reads and saves it through the usage meter
  (`server/src/services/playerHud/PlayerHudEntitlement.ts:20-25`).
- **Migration contents.** The same changelog says four functions (`:34-36`); the file holds seven
  (`supabase/migrations/20261203195942_player_hud_format_and_versus_profiles.sql:10-11`).
- **Autopilot.** `PUBLISHING.md:117` says Agent Autopilot is disabled and nothing merges a green pull
  request for you. The workflow file is present and holds `wip/` branches
  (`.github/workflows/agent-autopilot.yml:44-48`). Whether it is enabled in GitHub cannot be read from
  the repository. Either way a `wip/` branch never reaches a pull request by automation.
- **Local preview.** `CLAUDE.md:137-143` presents `npm run dev` as the preview; nothing says a development
  build expects an engine at `localhost:8080` (`src/services/GameServerAPI.ts:29-31`) or how to run one.

## 6. Not verified

- No harness, build or client test was run for this document. The engine tests and type check that pin
  section 4 are listed in `docs/changelog/2026-12-03-smarter-hud-engine-fix.md`.
- The publish statement in section 4 was checked by the repository's static migration guards only. It has
  not been executed anywhere, and no settings version has been published.
- No git, GitHub or database read was made: what is on main, which workflows are enabled, whether the
  seeded beta id is the owner's playing account, whether he is a member and the state of `omahaOpponentLifetimeHud` are all unread.
- The rollout gate in section 4 is built and tested on the branch against fakes of the database and the
  settings store. It has not run against a real engine, a real settings row or a real phone.
