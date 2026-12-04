# The Smarter HUD: engine integration (lane ENGINE-INTEGRATE, 2026-12-03)

Owner order December 3, 2026: a built-in HUD for VIP card holders. Brief: `docs/player-hud/BRIEF.md`.
Nothing here is published, deployed, applied or switched on. Default OFF (engine option `playerVipHud`).

The earlier lanes built the read path, the format and versus profiles and the Leaks section separately. This
lane makes them one thing on the engine side.

## What changed

- **Contract: `mid`.** `PlayerHudStat` gained `mid?: number | null` in BOTH
  `server/src/services/playerHud/PlayerHudContract.ts` and `src/services/playerHud/playerHudTypes.ts`
  (identical shape): the population middle in percent to one decimal, the prior the rate was shrunk toward and
  the tone was judged against; null when the population has none. The builder fills it on every statistic.
- **Leaks use it.** `src/services/playerHud/leaks/detectLeaks.ts` measures from, and prints as "Typical", a
  middle the caller passes, then the packet's `mid`, then the written reference figure (fallback only). Each
  leak carries `midSource` (`caller`, `packet`, `reference`). `docs/player-hud/LEAKS.md` is updated.
- **Format and versus numbers in the packet.** New pure adapter
  `server/src/services/playerHud/PlayerHudFormatBuilder.ts`. Cash plates and cash popups are unchanged. On
  tournament, sit and go, satellite and spin tables the plate is VPIP, PFR, 3-Bet and the open-shove rate
  (id `shove`); VPIP, PFR, 3-Bet and Fold To 3-Bet come from the format profile when it has at least one
  opportunity for that statistic and from the lifetime profile otherwise (one source or the other, never the
  sum); the popup gains `shortStack` (open shove, call shove, resteal shove, fold big blind to raise: each
  total, plus each stack band he has had an opportunity in); a spin reads the three-handed or heads-up split
  matching the number of players at the table. The popup of another player gains `versusYou` for a viewer
  with access when the two have hands together.
- **One shrinkage rule.** Format and versus rows are raw counts. `buildPlayerHudCountStat` (in the builder)
  applies `(hits + k * p0) / (n + k)` and the tone where the game family's population has a prior; where it
  has none the raw rate is printed beside its sample with tone and mid null.
- **Handler wiring** (`server/src/handlers/playerHud.ts`): a viewer served with access `vip` or `trial` is
  noted as entitled (`notePlayerHudEntitledViewer`) and the table's profiles are asked for
  (`warmPlayerHudSeats`) before building.
- **`/hud/me` bodies.** `{ tableId }`, or `{ format, family? }` (format one of the five; family default
  `nlh`), which is what the Player Stats page sends. A format that is not one of the five is a 400. The
  caller's real `access` is returned with his groups in full. For a non-cash format it waits up to 8 x 50 ms
  for his own format profile to load, because the page asks once.
- **Lightning.** One guarded, unawaited `playerHudOnAcceptedHand(a.handRow, id)` in
  `server/src/lightning/LightningHandBackend.ts` after the settlement answers. The Lightning row has no
  `created_at`; it carries `ended_at`, which the public hand record reads first, so the recorder's time
  argument became optional (adapted in the recorder, not in Lightning).
- **Graceful stop.** `await persistPlayerHudBeforeExit();` beside `persistOpponentHudBeforeExit()` in
  `server/src/index.ts`.
- **Usage metering and a trial that survives a restart, with no write per hand.** New
  `server/src/services/playerHud/PlayerHudUsageMeter.ts`. A served hand adds one in engine memory under
  `player_hud` (VIP and trial) and a trial hand spent adds one under `player_hud_trial_hands`; both are
  written in batches of at most 200 rows on the format store's 30-minute save timer and at the graceful
  stop, into `vip_feature_usage_monthly`. The trial total is the sum across months and is read once per
  viewer per engine process. While the stored count cannot be read the viewer is `locked`, not on trial.
- **Versus retention.** A (viewer, opponent) pair with no counted hand for 90 days is forgotten: a stored
  pair that old is not read into memory and its next save replaces the row whole, and at save time (at most
  once every six hours per engine process) the store asks the database to delete up to 500 such rows.

## Why the usage counts needed a database function

`vip_feature_usage_monthly` is written today only inside the rabbit hunt and time bank consume functions
(`fn_consume_rabbit_hunt`, the time bank consume of migration 20260928144831): one row inside one purchase.
Neither takes a batch or a feature name, and the engine source writes that table nowhere. So there was no
engine-callable batched path, and the smallest addition was made to the existing DRAFT migration
`supabase/migrations/20261203195942_player_hud_format_and_versus_profiles.sql`, in the same transaction:

- `fn_player_hud_usage_add(jsonb)`: adds up to 200 counts; accepts only the feature names `player_hud` and
  `player_hud_trial_hands`, so it cannot move another feature's allowance.
- `fn_player_hud_trial_hands_used(uuid)`: the sum across months.
- `fn_player_hud_versus_profiles_prune(bigint, integer)`: the retention delete; refuses a cutoff less than 30
  days back.

All three are service-role only, with probes; no table, column, index, constraint or key between tables is
added. The manifest fragment `scripts/ci/schema-manifest.d/player-hud-format-and-versus-profiles.json` lists
them. The migration is NOT applied anywhere.

## Statistic ids

Plate: cash Hold'em `vpip, pfr, threeBet, af`; cash Omaha `vpip, pfr, threeBet, wtsd`; tournament, sit and go,
satellite and spin (every game) `vpip, pfr, threeBet, shove`.

Popup groups, in order: `preflop`, `shortStack` (non-cash only), `postflop`, `showdown`, `position`,
`versusYou` (another player's popup, viewer with access, hands together).

- `shortStack`: `shove`, `callShove`, `restealShove`, `foldBbToRaise`, each followed by its bands with the
  suffixes `Under10`, `10To15`, `15To25`, `25To40`, `40Plus` (for example `shoveUnder10`).
- `versusYou`: `vsHands` (a count: pct null), `vsThreeBet`, `vsFoldTo3Bet`, `vsCbet`, `vsFoldToCbet`,
  `vsShowdownWon`, `vsShowdownLost`.

## Laws

The two laws (`aPlayerHudPacketNeverNamesAHorse`, `thePlayerHudReadsNoCards`) and `PlayerHudFormatVersus` now
also cover the adapter, the usage meter, the Lightning call site, the new groups on every format and the
three added functions. Their `docs/laws.d/` files say so.

## Known limits

- **Not rehearsed on a PostgreSQL.** The migration's statements and all fourteen PL/pgSQL bodies parse
  (pglast) and the repository's migration scans pass, but nothing has executed it. Rehearse with
  `bash scripts/dev/rehearse-migration.sh` before merge.
- **`vip_feature_usage_monthly` was not inspected live.** Its definition is not in `supabase/migrations/`;
  the fixtures show (user_id uuid, feature text, month text, usage_count int) with primary key (user_id,
  feature, month). If production has a CHECK on `feature` or requires `user_id` to exist elsewhere, the
  usage probe fails the install loudly rather than silently. It writes for an existing `profiles.id`.
- **A usage save whose outcome is unknown is sent again**, so a count can be slightly high, never low: a
  trial can end a few hands early. Trial hands spent after the last save are lost only if an engine process
  dies without its graceful stop (at most 30 minutes of them).
- **The open-shove rate has no population prior**, so its tone and mid are null and the Leaks rule
  "Shoves Too Rarely When Short" stays silent.
- **Population priors are per game family, every format together.** Format statistics are shrunk toward the
  family prior; the population keeps none per format.
- **The lifetime profile is still required for a seat.** With the lifetime store not armed
  (`omahaOpponentLifetimeHud` off) every seat is left out, as before.
- **Lightning pool tables are still not served** by `/hud/table` (the engine holds no table engine under a
  pool id); their hands are now counted.
- The format lane's files are not in this repository's prettier style; this lane formatted only the files it
  owns and left theirs as they were.
