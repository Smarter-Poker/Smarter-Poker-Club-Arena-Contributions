## Historical Agent Commission Receipts

Weekly club statements recognize a settled agent commission correction that identifies its original closed settlement period. During the first day after closing, the prior report and the following report may both inspect the same payment. Each can verify the original period, the authorized adjustment, the exact amount and both wallet movements. Incomplete or inconsistent evidence still requires reconciliation. The separately issued correction receipt records the adjustment.

The correction decision note uses `prior-period-agent-commission:<settlement-period-uuid>:<64-character-lowercase-source-sha256>`. The approved adjustment and the ledger must identify the same club and agent. The receipt must post after the source period closes.

The native regression test replays the November 24 migration from its captured predecessor in a disposable PostgreSQL database and verifies the resulting weekly reader definition. The static migration checker uses that result only for the exact source digest and function overload. The test then installs the new reader and exercises the original and following periods, legacy corrections, malformed records and migration replay.

A separate one-time migration reconciles the previously proposed referral correction to its original earning records and checks for competing credits. The existing treasury-to-agent transfer records the paid invoice. The migration verifies both balance changes, replay of the same receipt, and the original issued statement before committing.
