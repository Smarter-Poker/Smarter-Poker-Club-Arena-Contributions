## Historical Agent Commission Receipts

Weekly club statements recognize a settled agent commission correction that identifies its original closed settlement period. During the first day after closing, the prior report and the following report may both inspect the same payment. Each can verify the original period, the authorized adjustment, the exact amount and both wallet movements. Incomplete or inconsistent evidence still requires reconciliation. The separately issued correction receipt records the adjustment.

The correction decision note uses `prior-period-agent-commission:<settlement-period-uuid>:<64-character-lowercase-source-sha256>`. The approved adjustment and the ledger must identify the same club and agent. The receipt must post after the source period closes.

The native regression test installs the weekly reader in a disposable PostgreSQL database and exercises the original and following periods, legacy corrections, malformed records and migration replay.
