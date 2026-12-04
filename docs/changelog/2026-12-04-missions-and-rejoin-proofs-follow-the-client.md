# Missions and rejoin proofs follow the client (2026-12-04)

Post-Deploy E2E run 47247083652 ran the specs of 63c7977d against production.
Three failures were in this group.

## Daily Missions cold load (production-daily-missions.spec.ts:323)

The spec forbade `daily-missions-casino-v2.webp` on first paint, a rule from
2026-10-17 when the hero's vault scene was removed. #12659 (63c7977d, the same
commit the run tested) put Challenges on the #SmarterDesign workspace (Dan,
2026-11-27): an `ArenaWorkspaceHeader` mast whose `challenges` panorama is that
raster. The page was right and the spec pinned a retired rule. The spec now
allows exactly the diamond mark and the mast panorama (the retired phone hero
stays out) and keeps the 180,000-byte budget: 101,642 + 2,640 bytes.

## Table Studio realtime rejoin (production-customization-realtime.spec.ts:618)

After an interrupted socket the spec required a new `fn_player_spendable_balance`
read. Since 2026-11-29 (background-events-never-tear-down-club-pages) a rejoin
reads the account's club_members rows once and announces `BALANCE_UPDATED` only
when a balance moved; the run saw that row read (membershipReads rose) and,
with an unchanged balance, correctly no re-read. The spec now proves the
outcome: the persisted wallet must equal the authorized rows, and the balance
re-read and a newer `_balancesAt` are required only when the rows moved while
the channel was down.

## Hero celebration (gameplay-customization-runtime.spec.ts:1371)

Production advanced to c0f2dcf1 mid-run. `run_suite` already classified it:
`classify-superseded-failure.mjs` exited 3, the suite went to
`superseded-non-verdicts.txt` and the release window stays `certified=false`.
That is a non-verdict, not a pass and not a defect, and it is pinned by
`tests/a-superseded-post-deploy-failure-is-a-non-verdict.law.test.ts`. No change.

Pins: `tests/unit/missionsAndRejoinProofsMatchTheClient.test.ts`.
