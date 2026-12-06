# 2026-12-05: Smarter HUD session recap, conversion funnel and fairness baseline (lane 3)

## Session recap with the VIP offer

- `src/services/playerHud/hudSessionRecap.ts`: an in-memory record per viewer and table, fed by the table's
  HUD provider (`src/components/hud/PlayerHudContext.tsx`). Only a view the engine answered with `vip` or
  `trial`, with the viewer's switch on, is counted: distinct opponents the packets carried and distinct hand
  numbers while the plates showed. A 30-minute gap starts a new record. No timer, no storage.
- `src/components/session/HudSessionRecap.tsx`: a short block on the cash Session Complete card (both the
  short card and the full card in `SessionSummaryHost.tsx`, which reuse the existing session summary
  handoff). It shows nothing without a record. A trial viewer also sees trial hands left and the VIP offer
  with the server's first-month price line (`useVipIntroEligibility`, no answer means no price) and a Go VIP
  button to `VIP_MEMBERSHIP_PURCHASE_PATH`, the one purchase flow. Title Case, no em dashes, no dollar sign.
- Not added to the tournament ranking card (`TournamentRankingHost`), which is a separate lazily loaded
  painted card; a follow-up can mount the same component there.

## Conversion funnel

- Migration `20261205234135_player_hud_funnel_events.sql`: append-only `player_hud_funnel_events`, insert-own
  row level security, unique `(user_id, dedupe_key)` (one "trial started" per account), no foreign keys, no
  cron. Events: trial_started, first_sheet_opened, trial_completed, vip_access_seen, vip_sheet_open.
- `src/services/playerHud/hudFunnel.ts`: the client recorder; never throws, never toasts, 23505 counts as
  recorded. "VIP purchased after trial" is derived by the read-only summary in
  `docs/player-hud/MEASUREMENT.md` from the purchase tables, not sent by the client.

## Fairness baseline

- `docs/player-hud/MEASUREMENT.md`, "Baseline": query (a) rewritten to be index-driven (loose index scan of
  the primary key, then a per-player capped range read of `(user_id, is_cash, created_at DESC, hand_id)`),
  run once read-only over 2026-11-28 to 2026-12-05 with a 30 s statement timeout. Aggregate numbers only,
  cohorts under 5 players suppressed. No HUD usage existed on the day, so it is a true before-picture.

## Tests

`tests/unit/hudSessionRecapAndFunnel.test.tsx`: when the recap shows and when it does not (no access,
locked, switched off, guest, another table), the VIP and trial variants, the purchase-flow navigation, the
funnel's step mapping and once-per-account deduplication, and the provider recording real steps.
