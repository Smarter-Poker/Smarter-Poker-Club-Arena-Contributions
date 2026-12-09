# Satellite Settlement

How a Club Arena satellite decides places, pays its left over and tells its
winners. Read this before touching `fn_ca_pay_tournament_finishers_now`,
`fn_ca_settle_satellite_cohort`, `fn_settle_satellite_qualifiers` or the
satellite award notices.

## The Plan

When entry closes, `fn_materialize_satellite_entitlements_locked` freezes the
award plan in `tournament_satellite_entitlements`: `N` rows of `seat_or_cash`
(positions 1 to N, each one ticket of the target's buy-in plus fee) and, when
the pool does not divide evenly, one `cash` row at position N + 1 carrying the
left over (`remainder_value`). Example, 414b178c: pool 477, ticket 25, 19 seats
and 2 chips left over to 20th. `fn_ca_satellite_award_plan` is the read-only
view of that plan (Rewards tab, bust card).

## 2026-12-09: Place And Left Over At The Bust

Migration `20261209012814_a_satellite_pays_its_place_and_left_over_at_the_bust`.

### Cause

Ordinary MTTs are paid at the bust (Dan 2026-10-21): the deferred constraint
trigger `zzz_pay_finisher_at_bust` runs `fn_ca_pay_tournament_finishers_now`
at every bust commit and restamps place and prize from the locked ladder. That
function returned `skipped: satellite`, so a satellite bust kept the engine's
provisional place (the finishing ladder in
`server/src/tournament/TournamentManagerEliminations.ts`, see
`finishing_ladder_exhausted`) and prize 0 until the satellite settlement
(`fn_settle_satellite_qualifiers` via `server/src/tournament/satelliteQualifierRpc.ts`)
re-ranked every bust. KingFish (414b178c, 2026-12-08 22:53:48Z) was shown 19th
and 0, and 40 s later 20th and 2 chips.

### Fix

1. **The bust records the true place.** `fn_ca_pay_tournament_finishers_now`
   hands any tournament with a frozen plan to
   `fn_ca_satellite_record_bust_places`. It ranks every eliminated player by
   the settlement's own rule, verbatim: `COALESCE(fn_ca_tournament_bust_at,
eliminated_at) DESC NULLS LAST, elimination_sequence DESC`, place = players
   still holding chips (`status = 'playing' AND chips > 0`) + rank. A later
   bust always ranks above every earlier one, so the settlement stamps the same
   place. It places nobody while a bust of the hand is unrecorded (a `playing`
   row with no chips, a `registered` row or a `pending` knockout candidate);
   each recording commit runs it again.
2. **The left over is paid at the bust, once.** A bust on the plan's `cash`
   row (position seats + 1) is paid `remainder_value` in that commit through
   `fn_ca_satellite_pay_left_over_locked`: the same `satellite_remainder`
   obligation (source `engine.fn_settle_satellite_tournament`), key
   `tourney:<id>:satellite_remainder:place:<n>`, payout row, money path and
   Promo Play Through earning source the settlement used. Chip satellites
   only: a Diamond satellite still pays its left over in the settlement, where
   its Diamond custody opens.
3. **The settlement agrees and never pays twice.** `fn_ca_settle_satellite_cohort`
   calls the same door. If the bust already paid, the door verifies the exact
   finisher, place and amount (else P0404, nothing moves) and returns the same
   obligation and payout; the settlement writes the
   `tournament_satellite_remainders` receipt (it needs the settlement header).
   Its fresh-settlement and escrow checks admit exactly that one prepaid
   obligation, payout and prize cache (`fn_ca_satellite_left_over_paid_at_bust`)
   and nothing else. Payout total still equals the pool; the source escrow
   still closes at zero; `fn_satellite_conservation_audit` reads the same rows.
4. **Zero hands after the seats.** Inside the settlement transaction,
   `fn_ca_satellite_flag_hands_after_seats` takes the moment the field reached
   the seats (the bust ranked seats + 1) and any `hand_history` row of the
   tournament (by `tournament_id` or by its tables) that STARTED after it. The
   settlement still completes; one critical `financial_alerts` row,
   `satellite.hand_dealt_after_seats`, names the tournament and the first such
   hand. A failure of the check itself writes a `warning`
   (`satellite.hand_dealt_after_seats_unchecked`), never a refused settlement.
   No watcher: it runs once, in the settlement.
5. **Winners are told.** The existing route: a `tournament_cash` notification,
   shown in the notification and Messenger surfaces and mirrored to
   `push_outbox` for the phone. `zzz_notify_satellite_seat_award` on
   `tournament_satellite_awards` writes "You Won A Seat Into <Target Event>"
   per seat or ticket award, in the award transaction; the left over notice
   (`trg_ca_notify_tournament_cash`) reads "<n> Chips Left Over Credited From
   <Satellite>". One notice per tournament, player and kind (`notice_key`
   `satellite_seat:<t>:<u>` / `satellite_remainder:<t>:<u>`). A notice runs in
   its own subtransaction and never rolls back the money.

### Hardening

- Every in-place change starts from the current production body
  (`pg_get_functiondef`) and replaces anchors that must each occur exactly
  once; a drifted body refuses the whole migration.
- A left over already paid is never moved: the bust payer returns
  `paid_left_over_out_of_order` (the commit trigger records a warning) and the
  settlement's door refuses a different finisher, place or amount.
- Both new money movers are in `ca_money_rpc_registry` before they exist.

### Tests

- `tests/a-satellite-pays-its-place-and-left-over-at-the-bust.law.test.ts`:
  source contract (ranking identical to the settlement's, wait for unrecorded
  busts, one door, prepaid-evidence admission, late-hand alert, notice copy).
- `scripts/dev/rehearsals/20261209012814_a_satellite_pays_its_place_and_left_over_at_the_bust.verify.sql`,
  run by `bash scripts/dev/rehearse-migration.sh <it> --wait` on a schema-only
  copy of production: a five-player satellite (2 seats, 10 chips left over to
  3rd) busts through the real deferred bust trigger; place 3 and 10 chips are
  recorded and paid once with a notice and a push; the door refuses a second
  finisher; the real `fn_settle_satellite_qualifiers` keeps place 3, pays
  nothing twice, writes the receipt, tells both seat winners and raises one
  critical alert for a hand started after the seats; a settlement replay moves
  nothing. Fail before: run 48223648614 on main without the migration
  (`payer now {"ok": true, "skipped": "satellite"}`, the bust left at place 2
  with prize 0, Dan's 19th and 0). Pass after: run 48222851365 ("VERIFY
  PASSED"). The fixture lifts the replica-write refusal only for its own rows
  and fires the bust payer before the other deferred checks, as COMMIT does;
  the settlement's commit-time fee capture check is not fired because the
  fixture's entries were written directly rather than bought in.
- `scripts/ci/run-rehearsal-verify.sh` refused any verify query longer than
  one pipe write (`grep -v | grep -q` under pipefail); fixed in #13007 with a
  2000-line law case that fails before and passes after.
- Production replay (read-only, 2026-12-09): the settlement's ranking applied
  at each bust of 414b178c (24 busts) and 8c42f15e (21 busts) gives the settled
  place for all 45.

## Method For Future Fixes

After a set of fixes: check every caller and consumer for gaps, stubs and
wiring; confirm each fix is in the owning code or schema (no repair loop); for
each defect work out why it broke, harden it (constraint, gate or a test that
fails the build), prove the regression fails before and passes after, and
record it here.
