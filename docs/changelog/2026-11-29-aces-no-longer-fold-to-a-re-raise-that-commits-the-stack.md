# Aces No Longer Fold To A Re-Raise That Commits The Stack (omahaAcesFoldReraisesWhenCommitted, Default Off)

## What was found

The replay of 2,488 public aces decisions for omahaAcesReraiseWhenCommitted showed the serving engine FOLDS aces in 33 of them where a pot-size re-raise would put the stack in or commit it (PLO4 17, PLO5 16; 30 facing a 4-bet or more, 28 heads-up). 30 come from the preflop strength bar facing a 4-bet ("jam or fold on true premiums only": ragged aces that 3-bet are under the bar) and 2 from the V38 price refusal.

## What changed

- `omahaAcesFoldReraisesWhenCommitted` (default OFF, read `=== true`), PLO4/PLO5 cash, preflop, heads-up: such a fold becomes the pot-size re-raise (the all-in when it is the whole stack) where the re-raise commits the stack and the share of the final pot still to put in is at most 0.470, the lowest equity measured for a shown Horse aces hand against people's shown re-raising ranges, so the re-raise is worth more than the fold even if he always calls.
- Multiway folds are not changed (aces against two or three strong ranges measured 0.33-0.49, too few nodes for a floor). A VPIP-floor limp is never touched. Off: byte-identical.
