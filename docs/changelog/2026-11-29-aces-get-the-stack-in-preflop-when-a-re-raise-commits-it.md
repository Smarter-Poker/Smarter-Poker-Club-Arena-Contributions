# Aces Get The Stack In Preflop When A Re-Raise Commits It (omahaAcesReraiseWhenCommitted, Default Off)

## What was found

Owner order 2026-11-28 6:50 PM Chicago: "if horses can get there entire stack in pre flop with aces they should be, I've seen them just calling 3 bets (even in position) instead of getting it all in pre."

Public data only (a Horse's cards read only where it showed them at showdown), 14 days to 2026-11-29: where the pot-size re-raise would have put the effective stack all in, Horses holding aces CALLED 67.3% +/- 3.0 of the time in PLO4 (n 251) and 61.0% +/- 3.0 in PLO5 (n 259); facing a 4-bet or more 72-76% in position and 58-76% out of position. In NLH no call was found (0 of 355 shown AA decisions facing a 3-bet or more). The call comes from the V38 preflop all-in price, which jams only to isolate another live player and so calls heads-up however few chips stay behind. The existing omahaAcesReraiseIsMeasured covers only a 3-bet at 250 bb or less, never a 4-bet or more.

## What changed

- `omahaAcesReraiseWhenCommitted` (default OFF, read `=== true`), PLO4/PLO5 cash, preflop (`HorseOmahaAcesCommittedReraise.ts`): a final call of aces facing a 3-bet or more becomes the pot-size re-raise (the all-in when it is the whole stack) where that re-raise commits the stack, priced on the shove that would follow: the chips left after it is called are at most the pot then, so calling a shove costs at most 1/3 of the final pot. In and out of position. Deeper, the call stands.
- No identity key, no named player, no unshown card, no opponent memory, no random draw. Off: byte-identical. PLO6, hold'em and tournaments untouched.
