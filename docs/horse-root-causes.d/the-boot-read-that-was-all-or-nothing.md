---
group: Process Defects
options: []
guards: [server/src/services/HorsePooledPublicBootstrapByEvidence.test.ts]
kind: process
---

### The Boot Read That Was All Or Nothing (lane SEATJOIN, 2026-12-05)

- Symptom: 4 of the last 72 decision-worker boots kept no saved opponent profile (`horse_pooled_public_bootstrap_unavailable`: Dec 1 10 of 32, Dec 2 3 of 24, Dec 3 4 of 48; 0 before Nov 19). On those workers every known player was a stranger until his next accepted hand.
- Why: `readHorsePooledPublicBootstrap` read the whole saved table (34,423 rows, ~64 MB of JSON) in ~35 serial pages under one 30 s budget. Any failure (the budget running out while eight workers boot at once, one HTTP error) returned null, and an empty catch swallowed the reason. Every row was valid and a page costs 32 ms in the database, so the time is the growing serial transfer.
- Fix: `readHorsePooledPublicBootstrapByEvidence` reads most-evidence first (keyset on `fn_horse_exact_profiles_boot_page`). It keeps every page read, skips one malformed row instead of all of them, and counts why it stopped (`horse_pooled_public_bootstrap_unavailable_<reason>`, `_partial_<reason>`). The legacy read answers until the function is installed. No retry loop.
- Guard: `server/src/services/HorsePooledPublicBootstrapByEvidence.test.ts` (the old read returns nothing where the new one keeps the 2,000 most-observed rows).
- Gap (open): the transfer is still the whole table when nothing fails; with the record on, a worker no longer needs it for the record's reads.
