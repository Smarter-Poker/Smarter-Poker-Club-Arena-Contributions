# The Midway Free Buy Watch Expects The Rule, Not A Copy Of It (2026-12-08)

Needs Your Attention on 2026-12-08 carried seven Midway items. Two source
defects in `public.fn_sp_midway_free_buy_watch` produced them; migration
`20261208134440_the_midway_free_buy_watch_expects_the_addon_rule_and_project.sql`
fixes both. No balance moved and no tournament row was changed.

## Six "wrong settings" items that were not wrong

Midday, Afternoon and Midnight Free Buy for December 9 and 10 were listed as
"wrong settings (... add-ons t ...)". Read from `tournaments`: all six had
the right guarantee, rebuy, rebuy cost and fee, and add-ons ON.

- **What was true.** Owner 2026-12-07: every rebuy tournament includes an
  add-on. `20261208055653` turned add-ons on for those three schedules and
  for their posted events with no entries. The engine policy
  (`server/src/tournament/midwayFreeBuyPolicy.ts`) gives all four formats the
  same add-on.
- **Why it broke.** The watch held its own per-slot add-on expectation
  (written 2026-11-05: false for the pko and aiof slots). Nothing connected
  that copy to the rule, so when the rule changed the copy stayed, and the
  watch reported every event the rule had just corrected.
- **Fix.** The slot table has no add-on column. The expectation is the rule:
  a Free Buy is a rebuy event, so its add-on is on. An event that already has
  entries keeps the terms it was posted with (the December 8 Midday,
  Afternoon and December 9 Midnight events have 300+ entries and add-ons off;
  `20261208055653` deliberately left them alone), so a missing add-on is
  reported only while an event has no entries.

## A promo runway number inflated by a one-time transfer

"Midway promo funds cover about 18 days of recurring spend (22,313 chips left,
1,273 a day net)."

- **What the ledger says.** Recurring spend from the promo wallet is about
  1,550 to 1,800 a day (Free Buy promo heads about 1,250, entries at cutoff
  about 250, game and leaderboard prizes the rest). The 7-day window also held
  one owner allocation of 25,000 into KINGS CLUB's promo wallet on 2026-12-02
  (the only transfer to a club promo wallet in sixty days). The formula
  projected it as 3,571 a day of recurring spend.
- **Fix.** A transfer into a club promo wallet (`to_label =
'clubs.promo_balance'`) is classified with the weekly disbursement:
  reported (`club_promo_allocations_7d`), not projected. The read's WHERE
  clause is unchanged, so `idx_chip_ledger_union_promo_runway_legs` still
  serves it.
- **What is still real, and is the owner's to rule on.** The Bad Beat Jackpot
  promo share that feeds this wallet fell from 6,500 to 8,100 a day (through
  2026-12-02) to 1,200 to 1,700 a day from 2026-12-04, after
  `20261203194215` (owner 2026-12-03, cash tables follow human play) cut
  horse-only cash tables from 477 to 112 table-hours a weekday. Income is now
  roughly level with, or a little under, recurring spend, and the weekly
  horse promo still pays out half the wallet each Monday. Nothing here changes
  a payout, a price or the disbursement.

## Hardening

`tests/the-midway-free-buy-watch-expects-the-rule-not-a-copy.law.test.ts`
reads the newest definition of the watch and fails if a per-slot add-on
expectation returns, if the add-on check stops honouring standing entries, if
a club promo allocation is projected as recurring spend, or if the engine
policy takes the add-on off any of the four formats. The migration refuses a
changed pre-image, executes the new body before commit and asserts its
post-image. `tests/the-critical-pager-can-finish-its-scan.law.test.ts` now
reads the runway's leg shapes from the newest definition.

## The method, for the next agent

1. Read the reported rows before touching anything. Here the "wrong" events
   were right and the reporter was stale.
2. When a detector and a rule disagree, find which one is written down as the
   owner's ruling. The other one is the defect.
3. Remove the second copy of the expectation instead of updating it; a copy
   that has to be edited whenever the rule changes will be missed again.
4. Pin the rule and its reader in one law test that reads the newest
   definition, so a later rewrite is held to it.
