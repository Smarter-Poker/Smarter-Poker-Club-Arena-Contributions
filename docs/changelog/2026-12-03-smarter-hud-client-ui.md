# The Smarter HUD: table client (lane CLIENT-UI), 2026-12-03

Owner order, December 3, 2026 (`docs/player-hud/BRIEF.md`): a built-in HUD for VIP card holders, mobile
first, simple, nothing that marks a seat as a Horse, and nothing published until he has seen it. This is the
table client. It is DEFAULT OFF: every piece renders nothing until the engine answers a viewer with access
`vip` or `trial`, and the engine answers 404 while its option `playerVipHud` is off.

## What was added

- `src/services/playerHud/PlayerHudService.ts`: the reader for `POST /hud/table`, `/hud/player` and
  `/hud/me` (same engine base URL and token source as `GameServerAPI.ts`), three outcomes (`ok`,
  `unavailable`, `unknown`), an in-memory store per viewer and table, a minimum gap between table reads, a
  per-table pause after a 404 (one minute, doubling to ten; the engine's 404 does not say whether the option
  is off or the table is not held yet), and the viewer's own on/off switch under its own storage key
  (`club_arena_smarter_hud_on`). The retired `showHUD` setting is untouched and still forced off.
- `src/services/playerHud/playerHudText.ts`: every word and figure, one plain sentence per statistic, the
  three tones (low: ice blue and a down triangle; typical: silver and a diamond; high: gold and an up
  triangle).
- `src/hooks/usePlayerHud.ts`: one request per table on mount, on a seat change and when a new hand begins;
  never a timer, never a realtime subscription.
- `src/components/hud/`: `PlayerHudProvider`, `HudSeatPlate`, `HudTableKey`, `HudPlayerSheet`,
  `HudStatBoard`, `HudNotesTab`, `HudMyStats`, `HudSheetFrame`, `PlayerHudDock`, `PlayerHud.css`.
- Integration: `SeatSlot.tsx` mounts `<HudSeatPlate playerId playerName />` for a seat that is not the hero;
  `TablePage.tsx` wraps its tree in `<PlayerHudProvider>` and mounts `<PlayerHudDock />` once.

## Decisions

- The plate hangs in the lane under the name and stack plate and never sizes or covers a portrait. Where
  that lane is taken (a top chair's action tag on a phone, the pot, a bet, a card, the dealer button,
  another seat's bust) it steps under the tag or beside the name plate, chosen by measuring the seat's own
  elements. On a wide screen it stands outside the ring first. At a showdown it stands down for the hand
  name.
- The plate prints numbers only (two on a phone, four from 600px), with the hand count and a three-light
  sample meter. A rate keeps one decimal; a count is never abbreviated.
- The sheet is one SpadeConsole (the table's #SmarterDesign skin) with the approved painted chrome "?"
  beside the close X. The Notes tab reads and writes through `PlayerNotesService`; nothing is stored twice.
- A locked viewer sees one key that opens the existing `VIPCardsModal`, which carries its own price line
  from the server. No price is written in the HUD.

## Known limits

- On a 375x667 phone at a full nine-handed ring there is not a free lane for every seat while action tags
  are up: the harness measures one plate under a neighbour's tag there.
- My Stats is reachable from the sheet, which a locked viewer cannot open. A second entry point for
  everyone belongs on a page outside this lane.

## Laws and tests

- New: `tests/the-opponent-hud-renders-only-for-an-entitled-viewer.law.test.tsx`.
- Rewritten: `tests/opponent-hud-is-never-rendered.law.test.ts` (the October 28 bans stay; the MiniHUD
  boundary is now also executed).
- `tests/unit/playerHud.test.tsx`, `tests/helpers/playerHudTestKit.ts`, `tests/helpers/PlayerHudTestHarness.tsx`.
- Render harness: `tests/harness/player-hud/`.

---

# Second pass (lane CLIENT-POLISH), 2026-12-03

The lead's review of the first screenshots: the sheet is good, the seat plate is not. Three unlabeled 9px
numbers ("41.6 9.4 912") are cryptic and too small for an ordinary player on a phone. Owner standard:
"MOBILE FIRST", "KEEP THE UI AS SIMPLE AND EASY TO USE AND FOLLOW AS POSSIBLE". Nothing here is published;
everything still renders nothing until the engine answers `vip` or `trial`.

## The seat plate

- A phone plate prints exactly two statistics, each WITH its short name, as whole numbers: `VPIP 42  PFR 9`.
  Numbers are 12.5px and names 8px (they were 9px and absent). Tone is the number's colour plus the small
  shape beside it. The hand count is off the phone plate; the three-light sample meter stays. The sheet keeps
  one decimal and the hand count.
- From 600px the plate is a block of two rows of two (four named whole numbers, 13px) with the meter and
  "N Hands" under them.
- The plate is clipped onto the name plate: its first 4px are tucked behind it (under its z-index), so the
  name plate's rounded corners sit on the plate and the two read as one unit. On a phone the strip is 16px
  tall below the name plate, which is the lane a full ring leaves on a 375x667 phone, and exactly as wide as
  the name plate.
- Places, tried in this order and measured on every pass: under the name plate; under this chair's own
  action tag (a top chair on a phone); a tab beside the name plate, towards the felt, then away from it; the
  same tab one step up beside the portrait; above the portrait. A plate stays where it settled and moves
  only when something lands on it, and it returns to the lane under its name plate after that lane has
  stayed free for 2.5 seconds, so a tag that comes and goes moves a plate out once and back once.
- If every place is taken by something in play, the plate STANDS DOWN (hidden, not tappable) until one is
  free. It never covers a card, a stack, a bet, the dealer button, a blind tag, an action tag, a portrait
  (its own included), the pot, the board, a corner tile or the top bar.
- Root causes of the collisions the first harness still measured: (1) the plate was wider than its name
  plate, so it reached a neighbour's tag and the pot; (2) placement ran once per DOM change, before a bet or
  the dealer button had finished sliding, and it could not see a move made by a style on a chair's wrapper
  (only added and removed elements were watched). It now also watches the style of the table's direct
  children, runs again when a movement ends and once more 0.9s after the last change, and a plate that
  changes place tells its neighbours, so one waiting for that place takes it. A pass that finds nothing
  moved is one measurement and no write.

## The table key

- Found while adding the 360px view: the key stood beside the hero's cards, and a five-card Omaha hand ran
  underneath it (the first pass only rendered two hole cards). On a phone the chat tile lives in the upper
  right corner, so the lower right corner of the corner-tile line is free: the key now stands ON that line,
  level with the time bank tile and below the hero's cards. Wide tables keep it on the chat tile's top edge.
- The key is 44px on a phone. The trial count no longer makes the key taller; it is a short line beside it.
- First-time hint: "Tap A Player's Numbers For More", one small line, once per device
  (`club_arena_smarter_hud_hint_seen`, recorded the moment it is shown), dismissed by a tap or by opening any
  plate. It stands BESIDE the key on a phone, because the action bar is directly under the key and the
  hero's cards are above it; above the key from 600px. While it shows, the trial count waits behind it.
- A locked viewer's key opens a short panel instead of going straight to the membership sheet: one sentence
  on what the HUD is, "My Stats" (the viewer's own numbers, free for everyone, from `POST /hud/me`), and
  "See VIP Membership", which opens the existing `VIPCardsModal`. The panel prints no figure and no price.

## The sheet

- The client owns its wording: `playerHudText.ts` names every statistic it knows by id (Title Case, no em
  dash, no dollar sign) whatever label the engine sends, on the plate (`hudPlateLabel`), in the sheet and in
  the "?" panel (`hudStatLabel`). `wsd` is "Won At SD" (third pass; was "Won At Showdown"). An id it has not met prints the engine's label
  with the sign and the dash removed.
- `mid` (the population middle): a tile prints "Typical 24.0%" beside the tone word when it is present, and
  nothing when it is absent. A rate that IS typical says the word once ("Typical 51.0%"). One decimal, as
  every rate in the sheet.
- Groups: still at most four tabs. `shortStack` is a titled section under Preflop (before Position).
  `versusYou` is a titled section at the top of Showdown, and the tab keeps the name "Showdown" ("Showdown
  And You" does not fit a four-key row at 375px without shrinking every key). A group id the client has not
  met is a titled section under the last stat tab, so nothing is dropped. "Hands Together" is a count, not a
  rate, and prints as one.
- The "Showdown" key no longer touches its rim at 375px.

## VIP benefits copy

- `VIPCardsModal` lists one more row, "Smarter HUD", "Free" for VIP and "Included" for Lifetime, with no
  Diamond price (it is not sold per use). Prices are untouched. NOTE FOR THE OWNER'S SWITCH-ON: this row is
  a promise the moment the client ships, and the engine option is off by default. Ship the row with, or
  after, turning `playerVipHud` on.

## Harness

- `shoot.mjs` now FAILS (exit 1) on any overlap of a plate, the key, the hint or the trial line with
  anything it must keep clear of, on a broken image, on a portrait that changes size with the HUD on, and on
  any HUD element while the engine answers 404. It measures every view through a whole betting round on the
  live page: no tags, tags at every other chair, tags and bets at every chair, with the dealer button at
  each chair in turn (18 states six-handed, 27 at a full ring).
- New views: 360x740 and 390x844 (six-max and full ring), a watched six-max table, a five-card Omaha hand at
  375x812 and 360x740, a tournament table (Short Stack under Preflop), the one-time hint, and the locked
  panel, My Stats from it, and the membership sheet.
- A plate standing down is counted. It fails the run everywhere except the views marked `tight` (a full
  ring on a phone), where some moments of a hand leave a plate no free place.
- Fixture: the bottom-left time bank tile was a broken image (`BASE_URL` was undefined in the bundle); the
  fixture players' numbers now hang together (a seven-hand seat sits at the field's numbers, a tight player
  is low on both VPIP and PFR), every statistic carries `mid`, and the engine label for `wsd` is sent WITH
  the dollar sign so the pictures prove the client never prints it.
- `walkthrough.py` builds three phone-size review sheets from the screenshots.

## Known limits

- A full ring on a phone, in the moments when a lower neighbour has both an action tag over its portrait
  and a bet beside it, leaves the chair above it no free place, and that plate stands down until the tag or
  the bet clears. The harness prints each such state.
- The one-time hint hides the trial count until it is dismissed.

---

# Third pass (lane CLIENT-POLISH, resumed), 2026-12-03

- `wsd` now reads "Won At SD" (sheet and "?" panel), as on the Profile page; the plate keeps "WSD".
- The numbers-only "slim" tab is gone. It printed two unnamed numbers (for example "33 12") beside a
  name plate on a full ring at 360x740, which is exactly the cryptic plate the second pass set out to
  remove. Every place a plate can take now prints each number WITH its short name; where no named place
  is free on a phone, the plate stands down (views marked `tight` only). The harness now FAILS on any
  showing plate number whose name is missing or not drawn.
- Wide tables (600px and up): a top chair on a short screen (1440x900, tag above the portrait, its own
  bet, the button and a neighbour's block about it) had no place for the four-number block and stood
  down in 10 of 27 measured states; the place above it is the top bar. Before standing down the plate
  now tries every place again as the phone's two named numbers and the meter (`data-compact`), and goes
  back to the full block as soon as one is free. 1440x900: 0 of 216 placements standing down.
- Trial: the engine may answer access `trial` with `trialHandsLeft: 0` (the trial still covers the hand
  in play). The key line reads "Trial: Last Hand" instead of "Trial: 0 Hands Left"; the plates still draw.
- The engine's per-table 404 bodies ("This Game Has No HUD Yet", "HUD Is Off At This Table") are covered
  by a unit test: no HUD at that table, no toast, that table alone backs off.
- Walkthrough sheets renamed: `walkthrough-1-table.png`, `walkthrough-2-sheet.png`,
  `walkthrough-3-locked.png`.

## Plate choice (lead addition, third pass)

- The engine accepts an optional `plate: string[]` in the `/hud/table` body. The client mirrors its
  allow-list (`playerHudPlateAllowed`: plo4/plo5/nlh cash fourteen ids; plo6/plo8/flh/flo8/pineapple/
  short_deck cash vpip, pfr, threeBet, foldTo3Bet; every tournament format adds shove, callShove,
  restealShove, foldBbToRaise; an unknown family has no list and sends nothing).
- The choice is device-local (`club_arena_smarter_hud_plate`, one list for cash and one for tournament
  formats, at most four, in the order picked). A read sends it trimmed to the table's game, and only
  once the first packet has named the game; an empty list sends nothing (the default plate). On a 400
  the stored choice for that group is forgotten and the default is asked for once.
- "Choose Plate Stats" (`HudPlatePicker`, one compact SpadeConsole sheet): the table's game's statistics
  as chrome keys, lit with their place (1 to 4) when picked; a fifth waits until one is let go; "Use
  Standard" clears the choice. The table is asked again 0.7s after the last tap.
- The entitled HUD key now opens a short panel (as the locked key does): the plate on/off switch
  ("Seat Numbers On/Off", the same switch and spoken name as before), "Choose Plate Stats" and "My
  Stats". So My Stats is reachable without opening a player.
- 403 bodies "Only Seated Players Can See This" and "HUD Is Off At This Table" are "no HUD at this table":
  quiet, and that table backs off like a 404. Any other 403 is could-not-tell.
- The HUD key is lit by `data-on` (it is no longer itself a switch; the switch is in its panel).
- Harness: the nine-handed 375x812 views with a jackpot banner and a watched table are now marked
  `tight` like the other phone full rings: with the unnamed tab gone, in some moments of a hand a plate
  there stands down (21 of 216 and 4 of 243 placements). Zero overlaps in every view; stand-downs are
  printed. New shots: `<view>-11-key-panel`, `<view>-12-plate-picker`.
