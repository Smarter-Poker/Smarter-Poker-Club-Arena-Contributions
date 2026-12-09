# Satellite Rewards: What Every Screen Shows

The award plan of a satellite is decided once, when entry closes, by
`fn_materialize_satellite_entitlements_locked`: `seats` tickets at the frozen
ticket value, and whatever the final pool leaves over paid in cash to the next
place. It is read by clients through `fn_ca_satellite_award_plan` (PR #12993).

## Client lane, 2026-12-09: projected seats, next seat, bust now, left over, every screen

### Cause

1. While late registration and rebuys were open there was no plan to read, so
   every screen fell back to the advertised `satellite_seats` ("1 Seat
   Advertised" on satellite 414b178c, which froze 19 seats and 2 left over).
2. Nothing said how far the pool was from the next seat.
3. A live player's "If You Bust Now" priced the stored percentage ladder, which
   a satellite never pays; on a satellite it now prices the frozen plan.
4. A finished satellite printed its left-over recipient as plain "Cash".
5. The lobby panel, the Details tab, the arena tournaments page and the table
   HUD never read the plan at all (the arena page printed the stored ladder).

### Fix (root, one source for each figure)

- `fn_ca_satellite_plan_from_pool(pool, ticket, configured, field)` (migration
  `20261209012118`): the materializer's formula as one pure function, plus
  `next_seat_gap`, the pool still needed for one more seat.
  `fn_ca_satellite_projected_plan(tournament)`: read-only, SECURITY DEFINER,
  same visibility rule as `fn_ca_satellite_award_plan`; the plan the current
  pool would freeze to (`provisional: true`), and once entry closes the plan
  from the receipt's final pool (`provisional: false`), which equals the frozen
  plan. The materializer is settlement code owned by another lane and is not
  edited; its equality with the projection is proven instead (below).
- `useSatelliteAwardPlan(id, enabled, entryOpen)`: the projection while entry
  is open, re-read on every `subscribeTournamentStandings` event (one in
  flight plus one trailing, a failed refresh keeps the last plan, no timer);
  the frozen plan once entry closes, read once. `useSatellitePlanFor(row)`
  derives the phase from the row for screens that hold only the row.
- The same module (`useSatelliteAwardPlan.ts`, one lazy chunk) holds the one wording (`17 Seats At Current Pool`,
  `Left Over 10.50 To 18th Place`, `14.50 More In The Pool Adds Another Seat`,
  `19 Seats · 3 Off The Seats`, bust now `Seat` / `Left Over 2` / `Nothing`)
  and the one unit formatter `satellitePlanMoney` (chips keep cents, Diamond
  events print whole Diamonds through `formatPrizeAtUnit`).
- Rewards: Provisional tiles and plan rows, Next Seat tile, the satellite
  bust-now card from the frozen plan only, and a `Left Over` badge on the
  finished list's left-over row (by the frozen plan's `remainder_position`).
- Lobby panel, Details tab, arena tournaments page and table HUD read the same
  plan through `useSatellitePlanFor` and print it with the same wording.

### Tests (fail before, pass after)

- `tests/unit/aSatelliteRewardsTabShowsSeats.test.tsx`: projection tiles and
  rows labelled Provisional, refresh on a standings event, a failed refresh
  keeps the last plan, frozen plan replaces the projection at close (and the
  subscription ends), Diamond figures, bust now Seat / Left Over / Nothing
  (chips and Diamonds), the finished list's Left Over badge.
- `tests/unit/aSatellitePlanReadsTheSameOnEveryScreen.test.tsx`: the wording
  and unit formatter, the projection parser, the hook's phase selection
  (none before start, cancelled, guests or other events), and pins that every
  surface reads the plan through the hook and that the HUD imports nothing
  heavy.
- `scripts/ci/test-satellite-projection-postgres.py`
  (`.github/workflows/a-satellite-projection-is-the-frozen-plan.yml`, runs on
  any migration change): the LATEST migration source of the materializer and
  `fn_ca_satellite_award_plan`, then the unmodified projection migration, on a
  private PostgreSQL 17, over 592 satellites; the projection (open and closed)
  equals the frozen plan and `next_seat_gap` is exact to the cent. A deliberately
  wrong formula fails it.
- The migration's probe refuses to install unless the shared formula
  reproduces every plan already frozen in production (3,136 on 2026-12-09).

### Method for later agents (from the owner's hardening standard)

After a set of fixes: check every surface that shows the same figure for gaps,
stubs and wiring (here: five screens), confirm each fix is in the source (the
database function or the shared hook, never a per-screen guess), then for each
defect record why it broke and add the guard that fails the build if it
returns (here: the Postgres equality proof that runs on any migration change,
the install-time probe, and the source pins). No cron, watcher or repair loop.

## Satellite identity and the result at elimination

The bubble is the final ticket. A separate cash remainder can pay the next
finisher. For example, a 477-chip pool with 25-chip tickets awards 19 seats
and pays exactly 2 chips to 20th. At 20 remaining, a player still has to
survive one elimination to win a seat.

The game manager, recovery worker and results screens previously recognized
different subsets of the persisted satellite markers. A legacy target could
select the generic cash ladder in one path while the finish path used the
satellite receipt. These paths now call the same dependency-free
`isSatelliteEvent` predicate. The discovery filter retains its title fallback
for incomplete search results. The Horse evaluator can use an advertised seat
count to request entitlement data for a legacy snapshot. Neither fallback
decides which transaction pays a player.

For a running satellite, the result card shows a cash remainder when the frozen
plan, the player's standing and their payout receipt agree on the sole cash
place and amount. The query also matches the receipt's tournament, recipient,
source and idempotency key. When the receipt is missing, the result stays
pending. After settlement, an unread prize stays pending and a recorded zero
displays as zero. This client read cannot credit a wallet.

The finish report belongs to one player and one entry. When a re-entry report
moves to the front of the queue, the ranking host starts a new standings read.
A delayed response can update the card only while its owner, tournament and
finish sequence still match. A report carrying a finish sequence waits for the
same `elimination_sequence` on the player's standing. Historical reports that
predate finish sequences keep their existing lookup by tournament and player.
Deferred-response tests in
`tests/unit/aSatelliteBustCardSettlesFromItsEvent.test.tsx` exercise the real
host and report queue. Tests for current and historical standings live in
`tests/components/aSatelliteBustCardWaitsForTheSettlement.test.tsx`.

Completed results use the payout receipt to distinguish a registered seat, a
reusable ticket and the left over. Amounts use the event currency. For the
Diamond satellite with one 2,000-Diamond seat and a 160-Diamond remainder,
the receipts display as `Registered Seat (2,000 Diamonds)` and
`Left Over 160 Diamonds`. The receipt and rendering regressions run in
`tests/unit/satelliteAwardEvidence.test.ts` and
`tests/unit/aSatelliteRewardsTabShowsSeats.test.tsx`.

When entries cap the seat count, the same place can earn both awards.
Tournament `7704ae4f-81d7-4e5e-ba38-f80f06f967ef` froze a 737-chip pool
with 33 seats worth 10 chips each. The last seat absorbed the 407 chips left
over. The 33rd-place standing therefore recorded 417. Its two payout receipts
identify a registered seat worth 10 and a separate 407-chip remainder. All
33 seats together account for 330 chips, and the remainder accounts for the
other 407.

On a completed event, `recordedSatelliteAward` reconciles the whole prize to
the player's receipts in the event currency. Two components require distinct
receipts at the standing's exact finishing position, one proven seat, reusable
ticket or cash substitute, and one remainder. The completed result displays
each component once. A missing, conflicting or partially readable pair leaves
the standing's recorded value visible with award details unavailable. A
single remainder also covers a pool that buys zero seats. The live plan puts
both components on the same place. Only a frozen plan prices the player's
current bust. On Session Results, the qualification receipt supplies the
primary award. A bounded lookup of that owner's payout receipts and standing
adds the remainder only after event, entry, place and total agree. This also
works on a previously saved card or an exit notification carrying the primary
amount alone. `tests/components/aRankedSatelliteCardShowsItsFoldedAward.test.tsx`
exercises both card views and the receipt checks.

`tests/unit/satelliteAwardEvidence.test.ts` checks the components, cents,
owner, event and place. The real Rewards, Ranking and archive regressions run
in `tests/unit/aSatelliteRewardsTabShowsSeats.test.tsx`,
`tests/unit/finishedTournamentSaysWhatHappened.test.tsx` and
`tests/components/tournamentArchiveReadIdentity.test.tsx`.

The identity cases and routing checks run in
`tests/unit/satelliteEventIdentity.test.ts`. Client and engine tests cover
restart at the seat line, simultaneous eliminations, cash-deal exclusion and
completed or still-running result cards. Production verification should match
the frozen entitlements, payout receipts and target registrations before
counting awards. Compare actual hand start times with the elimination that
left only seat winners. In-app records and push device delivery are separate
observations.
