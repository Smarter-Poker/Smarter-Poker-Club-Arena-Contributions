# Diamond Spins Client Reads Contract 6 And Crash Version 7

The browser can now read and verify paid wheel contract 6 and Crash payout version 7 before the database switches to them (owner ruling, December 8, 2026: keep the 150% earned-game guarantee and trim the wheel only enough that it can never return more than 100%). Until the server advertises contract 6, every page keeps playing contract 5 exactly as before.

## What Changes

- **Wheel Contract 6.** The paid wheel weights mirror the trimmed table, the paid spin calls the contract 6 door when the quote names it, and receipts verify against the contract they were sealed under.
- **Crash Version 7.** The fairness verifier, odds, earliest crash and designed return follow the guarantee-plus-5% rule from the round's own stake, minimum and wheel guarantee.
- **Rounding.** A contract 6 guarantee and half Diamonds card are checked rounded down; earlier receipts keep their own rule.
- **Laws.** The Plinko calibration tests that covered retired boards 4 and 6 now say so, and a live-board test proves board 7 under the guarantee.
