# Deep Stack Society horses get their 70% rakeback back pay (2026-12-03)

**What happened.** The owner's rule is that a horse holds a flat 70% player
rakeback. For the four closed weeks starting Nov 2, 9, 16 and 23, 22 horses in
Deep Stack Society were paid by the weekly round at the volume ladder (5% to
20%) because their member rows fell back to the ladder. The line was fixed by
`20261202231328` (live 2026-12-03 04:12 UTC): every hand after that pays 70%.

**What was paid.** On the owner's order ("PAY THEM", 2026-12-02 23:51
America/Chicago), `20261203060615` credits each of the 22 horses the per-row
difference to 70% over the 88 paid payout rows: 31,781.45 chips in all, from
the Deep Stack Society club bank (the payer the weekly round used) into each
horse's Deep Stack Society wallet. Each credit is one declared `settlement`
journal leg (the `rakeback` category belongs to the weekly accounting round
alone), one settled `ca_manual_adjustments` row, and the whole settlement one
resolved `financial_alerts` row. No paid payout row, period or ledger entry was
rewritten.

The owner's figure, 31,781.41, came from the unrounded weekly calculation; the
0.04 difference is cent rounding per row. Three other horses were short 0.94
together in the week of Nov 2 only and were not in the order.

**Not yet paid.** The current week (Nov 30 to Dec 7) is underpaid only for
hands before 04:12 UTC Dec 3. Their rate is the volume ladder, which reads the
whole week's rake, so the amount is final only after the Monday Dec 7 payout.
