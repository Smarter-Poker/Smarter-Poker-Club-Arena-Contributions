# LAWS.md — the single registry of binding laws

Created 2026-09-01 after the hamburger-menu revert war (#2321 -> #2401 ->
#2429 -> #2432): two law tests demanding OPPOSITE artwork coexisted in
different worktrees, and every agent that read one re-reverted the other's
work. Two laws fighting is not a stricter repo, it is a coin flip decided by
whichever test the next agent notices first.

## The rules of this registry

1. **Every `*.law.test.*` file must be listed here.** Enforced by
   `tests/law-registry.law.test.ts` — an unregistered law test fails CI with
   instructions to add it below, in the same commit that writes it.
2. **Laws are read from `origin/main`, never from your local tree.** Worktrees
   go stale by hundreds of commits; a stale tree carrying a retired law is how
   the revert war sustained itself. Before enforcing any law, confirm it still
   exists on current `origin/main`.
3. **Never resolve a conflict between two laws by writing a third.** If you
   find two entries (or two tests) demanding opposite things, STOP and ask
   Dan. Record his answer here and delete the loser in the same PR.
4. **Retiring a law** requires deleting BOTH the test file and its row here in
   the same PR, with the reason in the PR body. A row without a file (or a
   file without a row) fails CI.

## Resolved conflicts — do not reopen

- **Where union promo to a club lands (resolved 2026-09-05, Dan):** in the
  club's **PROMO WALLET** (`clubs.promo_balance`), not the Club Bank. The
  2026-09-03 promo model (`promo-is-disbursed-by-the-owner.law.test.ts`) had it
  land in `chip_treasury` "never a promo_balance" and refused a union club its
  own promo wallet. On 2026-09-05 Dan sent promo from the Midway Union to two
  clubs, opened each club's Promo Wallet, found 0.00, and reported the chips
  missing. Put to him as a choice between the two rules he chose the club
  Promo Wallet. So: `fn_union_promo_send(destination => 'club')` and
  `fn_promo_disburse(target => 'club')` both credit `clubs.promo_balance`; a
  club inside a union spends its own promo wallet through
  `fn_club_promo_wallet_send` (into a player wallet as cash, or an agent promo
  float); "promo chips are treated exactly like regular chips" holds at the
  point they reach a PLAYER. Every promo wallet carries a ledger
  (`fn_promo_wallet_ledger`). The union modal routes a club send by the wallet
  that is open: `union-promo-goes-to-the-promo-wallet.law.test.ts`.
- **The rake treasury has no club route (ruled 2026-09-05, chip standard under
  CLAUDE.md 10.9, handed back by Dan):** the union rake wallet is held IN TRUST
  for the member clubs and leaves ONLY through the weekly union close
  (`20260820b_rake_only_to_treasury`,
  `20260903161443_the_weekly_union_close_pays_from_the_rake_treasury_and_only_from_it`;
  `fn_union_move_rake_to_chips_atomic` retired). A manual rake-to-club send
  would spend money that belongs to the clubs on a basis nobody attributed, so
  it is not built: the union modal refuses it with a sentence and points at the
  Union Bank (`clubSendRoute`, `union-promo-goes-to-the-promo-wallet.law.test.ts`).
  Do not add a route.
- **A satellite seat is ordinary money in the target's escrow (ruled
  2026-09-05, chip standard under CLAUDE.md 10.9, handed back by Dan; Phase
  5.3):** the seat's value moves from the satellite's own pool into the
  target's escrow on the `tourney:<satellite>:seat:<user>:pool_transfer` leg.
  A qualifier who unregisters is refunded it in cash like any entry; a
  cancelled target refunds every qualifier in cash like every other entrant
  (`20260905200041_a_cancelled_target_refunds_the_satellite_seat_it_holds`);
  a winner who already holds the target seat, bought with their own chips or
  won in a different satellite, is paid the seat's value in cash
  (`20260905195011_a_cash_entrant_who_wins_a_seat_is_paid_the_seat_in_cash`).
  There is no ticket and no separate ticket liability: the escrow already
  holds it.
- **Hamburger menu artwork (resolved 2026-09-01, PR #2432):** the hamburger
  STAYS on every drawer trigger. "Em bars" in Dan's 2026-08-20 instruction
  means EM DASHES (U+2014) in player-facing copy — a punctuation rule, not an
  artwork rule. The law is `approvedHamburgerGearGuard.law.test.ts`. The
  retired counter-law (`noThreeBarArtwork.law.test.ts`) must not come back.
- **Unpaid hands (resolved 2026-09-01, Dan, PR #2554):** Dan's rule is
  "MUCKED HANDS SHOULDN'T BE RECORDED AND TRACKED, ONLY HANDS WHERE THE HERO
  PUTS CHIPS IN POT." Applied to `ca_hand_facts`, which stored `hole_cards` on
  every dealt hand including hands folded for free (640 of 2,265 rows, 28%).
  **The exact holding is gone** and is stripped at the database by
  `trg_ca_hand_facts_strip_unpaid_holding`. **The 169-bucket `hand_class` label
  STAYS, and Dan chose this explicitly when the question was put to him.**
  Do not "finish the job" by stripping it too: it is not decoration, it is the
  DENOMINATOR of two things. `fn_nit_check` judges NIT Game eviction on
  `avg(vpip)` across every row a player has, and `ca_player_hand_grid`'s default
  view is `hands_vpip / hands` per class. Remove the label and the chart reads
  100% everywhere while nit eviction quietly stops evicting - a rule that fails
  OPEN, which nobody notices. The law is
  `noCardsForHandsNobodyPaidInto.law.test.ts`.
- **Horses are players (2026-08-27):** no `is_horse` exclusion anywhere except
  identification and the horse's input device. See CLAUDE.md 10.5.
- **A VIP-gated, per-user squeeze does not break Animation Law 10.6 (resolved
  2026-09-05, Dan):** 10.6 forbids "a toggle that disables an animation
  outright". The VIP all-in squeeze (`user_table_settings.all_in_squeeze`,
  the perk that lets an all-in VIP drag or touch a run-out card open) is a
  DIFFERENT PROFILE for one viewer, not the absence of one: with it off, or
  for a non-VIP, or for every other seat at the table, the card still lands,
  still animates its full ordinary reveal for its full duration, and still
  makes its sound. That is the same mechanism `resolveCardAnimationProfile`
  already uses for spectator, background and mobile, and 10.6 has never
  objected to those. What 10.6 WOULD forbid is a setting under which the card
  appears with no animation at all, and no such setting exists (`off` is
  still never a user choice). Pinned by `tests/unit/vipAllInSqueeze.test.ts`
  ("Animation Law 10.6 is intact"). Do not read the perk toggle as a 10.6
  violation and remove it; do not read 10.6 as a reason to give the squeeze
  to seats Dan excluded.

- **Owner update 2026-11-29 (November 29, 2026; synced to Club Arena 2026-12-02): approved
  quilted leather & chrome global header with one 1px chrome rim around the
  live profile photo.** Supersedes the September/October 2026 whole-header PNGs
  (`global-header-desktop-black-v2.png` / `global-header-mobile-v1.png`),
  baked-ring masking disc, and 1px black rim. Club Arena's `GlobalHeader.tsx`
  and `GlobalHeader.module.css` match World Hub's `ApprovedHeaderSurface` and
  `approvedHeaderSkin.js` (PRs #3443, #3466, #3467, #3472): single-row CSS Grid
  frame (`clamp(58px, 10.2vw, 168px)`), six immutable AVIF/WebP assets
  SHA-256-identical to World Hub, centered wordmark blue shine, zero icon
  captions, conditional VIP (5-slot) vs standard (4-slot) right actions, and
  `.profileAvatarSlot` declaring `border: 1px solid #c6cbd0` once with
  `aspect-ratio: 1` on both slot and photo. Pinned by
  `tests/the-header-portrait-frame-is-a-hairline.law.test.ts` and
  `tests/e2e/header-portrait-frame.spec.ts`. Historical September context:
  the retired whole-header artwork baked a silver ring and blue glow ("thick
  broken frame"), which previously required an opaque `#000` masking disc and
  invisible hairline; never restore either the retired whole-header PNGs or
  the baked ring from historical notes.

- **The next hand deals two seconds after completion (ruled 2026-09-07,
  Dan):** "LOTS OF HANDS ARE NOT STARTING THE NEXT HAND 2 SECONDS AFTER THE
  HAND IS COMPLETED ... SOME UP TO 10 SECONDS+." "Completed" keeps its
  2026-08-21 meaning (winning hand shown, pot pushed with its total, cards
  mucked - the end of `handCompletionHoldMs`); from there to the next deal is
  `HAND_COMPLETION.NEXT_HAND_REST_MS`, 2000ms, and it is the whole gap. The
  2026-09-05 ruling that the hand rests 1.75s for the Rabbit Hunt button is
  not reversed but absorbed: the button's window IS the rest
  (`RABBIT_HUNT_WINDOW_MS` is the same number), and a purchase "displays and
  moves on" - it never touches the schedule. The loser is the shape in which
  the engine slept the board clear and the window and only then went to wait
  for settlement, reload the roster, sweep the leavers and allocate a hand
  number, each a PostgREST round trip at 250-700ms from the engine box:
  measured p50 11.2s / p90 20.6s between hands on 2026-09-07. All of that now
  runs under the rest. The five-second rebuy pause (2026-08-24) is untouched
  and remains its own beat. Pinned by
  `the-next-hand-deals-two-seconds-after-completion.law.test.ts`; measured by
  `/health.nextHandGap`.

- **Page heroes are gone; the ? explains the page (ruled 2026-10-17, Dan):**
  "PAGES DON'T NEED TITLES LIKE THIS... REMOVE ALL DESCRIPTIONS THAT EXIST
  LIKE THIS ON ANY AND ALL PAGES. ADD A ? MARK ICON INSTEAD IN THE UPPER RIGHT
  CORNER OF THE PAGES THAT CAN EXPLAIN ANYTHING AND ALSO LAUNCH A TUTORIAL AT
  THE BOTTOM WHEN CLICKED." This retires the #SmarterCasinoRealism and
  #ClubArenaConsole contracts that pinned page-hero eyebrows, giant titles,
  description paragraphs and hero artwork (account, community, workspace,
  integrity, union, cashier, legal, stats, daily challenges and members
  heroes): those tests were rewritten to the new shape in the same change, and
  the artwork files stay in the append-only asset pool. Painted consoles that
  carry a page's own content keep their painted title; their eyebrows,
  descriptive subtitles and intro copy went. The replacement is
  `src/components/help/PageBar.tsx` + `PageHelp.tsx`, pinned by
  `pages-carry-a-question-mark-not-a-hero.law.test.ts`. Do not restore a
  hero to a page to satisfy an older contract.

- **Must-move auto moves are allowed (ruled 2026-10-19, Dan):** "MUST-MOVE
  AUTO MOVES ARE ALLOWED." In a must-move cash game (the format approved
  2026-09-05), the engine's own seat moves for reasons `must_move`, `break`
  and `balance` (`server/src/services/supabase/seatMoves.ts`) move a player
  between that game's tables without a gesture, because that is the format
  the player chose to join. This is a narrow, written exception to CLAUDE.md
  10.6 #2 ("NEVER AUTO-CHANGE TABLES"), and it covers exactly those
  engine-initiated moves inside a game the player joined. It does NOT permit
  the client to change which table or tab the player is looking at:
  `MultiTablePage` moving `activeIndex` without a user gesture stays
  forbidden under every setting, and
  `tests/no-auto-table-switch.law.test.ts` is unchanged. Do not "fix"
  must-move, break or balance moves as a 10.6 violation, and do not cite this
  ruling to add any client-side auto-switch.

- **A moved player never posts to enter (ruled 2026-11-15, Dan):** "WHEN A
  PLAYER IS MOVED ON A MUST MOVE GAME TO A NEW TABLE, THEY NEVER NEED TO POST
  TO RECEIVE A HAND, IF THEY ARE COMING FROM A PREVIOUS TABLE. THEY ONLY POST
  IF THEY ARE IN THE BB OR IF THEY ARE SITTING OUT AND MISS THE BLINDS." This
  replaces the 2026-09-05 rule "SEAT CHANGE ALWAYS RE POSTS THE BB WHEN GETTING
  TO A NEW TABLE". Every seat move (`must_move`, `break`, `balance` and
  `seat_change`, swaps included) arrives `entry_hold = 'moved'`, not agreed
  (`20261115170236_a_moved_player_never_posts_to_enter_a_new_table.sql`),
  pinned by `tests/a-moved-player-never-posts-to-enter.law.test.ts`. The
  seat-change assertions in `TheTablesOpenAndCloseThemselves.law.test.ts` and
  `PresenceFollowsTheMove.test.ts` read the immutable 2026-09-05 migration
  files and describe history only. Do not restore a post for a moved player.

- **An entry post is one obligation (2026-11-15, hand 59634000):** a new cash
  seat waits for the big blind or posts ONE live big blind (Dan 2026-08-26).
  The dead small blind plus live big blind belongs only to a seat that was
  dealt a hand here, sat out and came back. From 2026-11-07 to 2026-11-15, 24
  new players were billed both, or the missed-blind charge alone, because I'm
  Back marked a never-dealt seat as returning from sit-out. Three things hold
  it: `owesMissedBlindsOnReturn` (Seating) marks a return only for a seat in
  `dealtInUserIds`, never one still entering; `entryChargeSeats` (Dealing)
  puts a seat on one charge list or neither, the entry post winning; and
  `HandController.postBlinds` bills a seat one entry charge, the entry post
  when a caller names it on both lists. Pinned by `AnEntryPostIsOneObligation.test.ts`, which
  drives the real requests in every order. A moved arrival is unchanged (the
  ruling above). Do not mark a return on I'm Back without that oracle, and do
  not build either list anywhere else. Record and per-case ledger:
  `docs/changelog/2026-11-15-an-entry-post-is-one-obligation.md`.

- **Lightning is six-seat Action and Madness only (ruled 2026-10-19, Dan):**
  "classic games never get lightning games, only action and madness, make all
  lightning games 6 handed." (19:44 Central). Classic never gets Lightning
  (`lightning-action-madness-only.law.test.ts`, 2026-10-16), and every
  Lightning game is six-handed: a game of any other size keeps ordinary entry
  and lobby actions and is never offered, enabled, converted, formed or counted
  as Lightning. The database refuses it by name (`LIGHTNING_TABLE_SIZE_NOT_ALLOWED`,
  constraint `cash_games_lightning_six_seat_only`, migration `20261020005222`),
  the engine forms nothing for it, the lobby never offers Join Lightning for it,
  and the pilot tooling never accepts a nine-seat target. This retires the 9-max
  Lightning requirements (R06, the 27/18 thresholds, "both table sizes"
  coverage, gates L07/L08); they are marked superseded, not open. Pinned by
  `tests/lightning/lightning-six-seat-only.law.test.ts` and
  `scripts/dev/test-lightning-six-seat-boundary.sh`. Do not reintroduce a
  nine-seat Lightning target to satisfy an older coverage document.

- **Short Deck, Omaha Hi-Lo and Pineapple never run Lightning (ruled 2026-10-25, Dan):**
  "SHORT DESK AND OMAHA HI LOW SHOULD NOT BE RUNNING LIGHTNING AT THIS POINT,
  JUST FEEDER GAMES." and "AND PINNEAPPLE AS WELL, SHOULD ONLY BE FEEDER GAME,
  NOT LIGHTNING" (16:55 Central). Short Deck, PLO8, FLO8 and Pineapple run only
  as ordinary must-move feeder games. The four that were live in Lightning were
  drained through the operator door at 21:57 UTC that day (every hand settled,
  every chip accounted for) and renamed for their own template. The database
  refuses Lightning for them by name (`LIGHTNING_VARIANT_NOT_ALLOWED`, constraint
  `cash_games_lightning_variant_allowed`, migration `20261026015255`) at the
  operator door, readiness, hand formation, the hand guard, the thresholds
  reader and game creation; the create screen offers them only as Classic, the
  lobby never offers Join Lightning or the Lightning mark for them. Pinned by
  `tests/lightning/lightning-never-short-deck-hi-lo-pineapple.law.test.ts`.
  "At this point" makes this the current ruling, not a permanent one: lifting
  it is Dan's call, made by changing `fn_lightning_variant_allowed` and
  `LIGHTNING_EXCLUDED_VARIANTS` together.

- **Real figures are never rounded or abbreviated (ruled 2026-11-13, Dan):**
  "IN THE PLAYER MANAGEMENT OR ANYWHERE REAL DATA IS STORED. I DON'T WANT
  ROUNDED UP NUMBERS LIKE 393 OR 1.5K OR 1K USE WHOLE NUMBERS AND DECIMALS
  ALWAYS ... FIX THIS LOGIC GLOBALLY FOR THE POKER ARENA." This retires the
  2026-09-09 forward-facing compact rule everywhere (the jackpot ruling below
  was its first narrower exception). Every figure prints through `exactChips`
  (`compactChips` and `fmtChips` are aliases): separators, cents kept, never a
  K/M/B suffix; Player Management win / loss is `winLossChips`, always two
  decimals. Pinned by `tests/real-figures-are-never-abbreviated.law.test.ts`.

- **The Bad Beat Jackpot is printed to the cent (ruled 2026-11-09, Dan):** "for
  the bbj display the full amount down to the decimal and the exact amounts for
  the payouts... no rounded numbers. use exact numbers 100% of the time." This
  later, narrower instruction takes every jackpot chip figure out of the
  2026-09-09 forward-facing compact rule ("NEVER USE DECIMAL POINTS ... ONCE
  SOMETHING HITS OVER 1,000 USE 1K"), which still governs the surfaces it was
  written for. The pool, the mini, each recorded payout and each share print
  through `jackpotChips` (`src/utils/jackpotExact.ts`): separators, both
  decimals, never a K/M suffix, never rounded or truncated. Do not restore
  `compactChips`, `Math.trunc` or `Math.round` on a jackpot surface when
  applying #ClubArenaConsole. Diamond jackpots are whole by custody and
  unchanged. Pinned by `tests/the-jackpot-is-printed-to-the-cent.law.test.ts`.

- **The Charles Rule after a +250 BB win (owner direction 2026-11-11):**
  even after a player has finished every hand the hit-and-run countdown asked
  of them, a hand that NETS them 250 big blinds or more owes ten subsequent
  hands before they may leave. Humans and Horses alike, Classic and Lightning
  chip cash games, wherever the club's hit-and-run switch is on (tournaments
  and Diamond tables stay outside it, as before). The win is the settled
  hand's own net (Classic `poker_delta`, Lightning `net_result`) against that
  hand's recorded big blind, never the displayed pot or a wallet movement;
  exactly +250 BB applies; the triggering hand is not counted; another
  qualifying win resets what is left to ten, never adding ten. The leave door
  holds the larger of this and the countdown, and finishing one never clears
  the other. A voluntary leave requested at or before the win's settlement
  stamp is honoured (the existing pre-existing-leave exemption); a request
  after it is held. System exits (closure, admin and forced removal, VPIP
  eviction, a bust) never wait on it, and the responsible-gaming waive
  finishes it. Prospective only from the installation of
  `20261111174148_charles_rule_big_win_and_durable_bank_the_win_state.sql`
  (daily-maintenance window) and the engine release that reads it. Pinned by
  `tests/unit/charlesRuleBigWin.pg.test.ts` (native PostgreSQL) and
  `server/src/engine/ChipContinuityBigWin.test.ts`; record in
  `docs/changelog/2026-11-11-charles-rule-after-a-big-win.md`.

## Registry

**The registry is the directory `docs/laws.d/` - one file per law.** This
table used to live here, and every law appended to its last line, so any two
law-bearing pull requests conflicted with each other on this file. Measured
on 2026-09-04: one PR went merge-dirty FOUR times in an afternoon on nothing
but this table. That is the same failure `MIGRATION-CHANGELOG.md` had
(CLAUDE.md 10.9), fixed the same way: two files written independently cannot
conflict.

Each file is `docs/laws.d/<slug>.md` and reads:

    # tests/<the-law-test-file>.law.test.ts

    <one line: what it guards>

`tests/law-registry.law.test.ts` enforces both directions: a law test with
no file here fails CI with the exact file to create; a file here whose test
no longer exists is a ghost and fails CI too. Rules 1-4 above are unchanged;
"its row here" now means "its file in `docs/laws.d/`".

To read the whole registry as one table:

    node scripts/laws-registry.mjs
