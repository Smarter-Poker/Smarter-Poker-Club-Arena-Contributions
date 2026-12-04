# The Smarter HUD: build brief (2026-12-03)

Owner order, December 3, 2026 (Dan): launch a built-in heads-up display for VIP card holders in cash games,
tournaments, spins, sit and gos and satellites, "just as good or better" than every other HUD. Follow-up the
same day: "MAKE SURE THAT THERE IS NOTHING THAT SAYS, 'IM A HORSE'. ANYWHERE. DO NOT PUBLISH THIS UNTIL I CAN
SEE AND VERIFY EVERYTHING MYSELF. MAKE THIS A MOBILE FIRST BUILD, AND KEEP THE UI AS SIMPLE AND EASY TO USE AND
FOLLOW AS POSSIBLE."

This reverses the October 28, 2026 removal of the opponent HUD for ONE kind of viewer: an entitled viewer seated at
the table. Everyone else still sees no opponent statistics.

## What already exists (read before writing)

- `server/src/engine/opponentHud/OpponentHudProfile.ts`: the lifetime public profile per player per family
  (`plo4`, `plo5`, `nlh`), built for the Horses. `life[stat]` and `rec[stat]` are `[opportunities, hits]`.
  The registry is `HUD_STATS`; read the doc comments for every statistic id (`pf.vpip`, `pf.pfr`, `pf.3bet`,
  `pf.f3bet`, `sd.wtsd`, `sd.wsd`, `f.cbet`, the `f.cbr.*`, `*.brl.*`, `pf.bvo.*` exact counters, recall cells).
- `server/src/engine/opponentHud/OpponentHud.ts`: `blendedCount`, shrinkage toward population priors (`hudStat`
  shows the formula: `(hits + k * prior) / (n + k)`), `HudPriors`.
- `server/src/services/OpponentHudStore.ts`: the in-engine cache (`warm`, `ready`, `profile(userId, family)`,
  priors per family). It only runs while its option is armed.
- `server/src/handlers/rabbithunt.ts` and `server/src/router.ts`: how an authenticated, VIP-gated engine HTTP
  handler is written and routed.
- Client: `src/services/VIPService.ts`, `src/components/table/rabbitEntitlement.ts` (VIP gating pattern),
  `src/services/PlayerNotesService.ts`, `src/components/gameplay/PlayerNotesPanel.tsx` (notes, colour tags),
  `src/components/table/SeatSlot.tsx` (the seat), `src/components/table/MiniHUD.tsx` (retired stub: leave it a
  stub that returns null), `tests/opponent-hud-is-never-rendered.law.test.ts` (the October 28 law).

## The contract

`server/src/services/playerHud/PlayerHudContract.ts` and its client mirror
`src/services/playerHud/playerHudTypes.ts` are written. Build to them. If you must change the shape, change
BOTH files identically and say so in your report.

## Hard rules (every lane)

1. **Nothing identifies a Horse.** No `is_horse`, `isHorse`, `horse`, `bot`, `ai`, `house`, `sim` field, class
   name, data attribute, label, tooltip, log line sent to a client, or branch in any HUD packet, component or
   style. The builder takes a profile and a format; it has no person/Horse input. Do NOT alter, cap, randomise
   or disguise any player's real numbers either: one formula, real counts, for every seat. Write a test that
   fails if a packet or a HUD component source contains any of those words.
2. **Public information only.** Never read `hand_history.players[].cards` or any hole-card source. Reuse the
   profile; do not parse hands again in the read path.
3. **No advice.** Rates only. No "you should", no suggested action, no ranges to play.
4. **Entitlement is decided on the server.** Locked viewers get an empty `seats` map. The client flag is only
   presentation.
5. **Default OFF.** Everything sits behind the option `playerVipHud` (engine) and a client flag that reads
   false unless the engine answers with access `vip` or `trial`. With the option off the engine endpoint
   answers 404 and no HUD DOM renders. Nothing may change for any player until the owner turns it on.
6. **No new per-action or per-hand database writes in the read path, no new Supabase Realtime publication,
   no `postgres_changes` subscription.** The database's replication is near its ceiling.
7. **Mobile first: 375px wide first, then scale up.** Do not touch `src/components/table/mobileAvatarSize.ts`
   or any portrait size; the plate must fit around the portrait (CLAUDE.md 10.7c). Simple: a phone plate shows
   two numbers and the hand count; tap opens the sheet.
8. Repo rules: no emoji in source; no em dashes in any text a player reads; popup and toast text has The First
   Letter Of Every Word Capitalized; `.maybeSingle()` never `.single()`; never call simulated players "bots".
   Popups, sheets and dialogs follow `.claude/skills/club-arena-console/SKILL.md`; routed page sections follow
   `.claude/skills/smarter-design/SKILL.md`. Read the one that applies IN FULL before building UI.
9. **Do not run git commands that write** (no commit, checkout, stash, reset, push). Do not apply migrations or
   write to any database. Do not deploy or publish anything. Several agents share this checkout: touch ONLY the
   paths your lane owns, plus the single integration lines named in your lane.
10. Every statement in your final report must be something you ran. Run `npx tsc --noEmit` for the side you
    touched (root for client, `cd server` for engine) and `npx vitest run <your test files>`; report exact
    results. If something could not be finished, say exactly what and why. Do not claim done otherwise.
11. Write one changelog file `docs/changelog/2026-12-03-<your-lane-slug>.md` and, for any `*.law.test.*` you
    add, its `docs/laws.d/<name>.md` (see `tests/law-registry.law.test.ts` for the required form).

Dependencies are installed at the repo root and in `server/` (if `server/node_modules` is missing, wait: the
install is running; check `/tmp/npm-server.log`).
