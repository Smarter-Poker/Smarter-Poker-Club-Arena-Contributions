# Owner returns of original promo principal

Run the qualification with PostgreSQL 17 installed. The script creates a temporary data directory and uses single-user mode. The public owner functions run against synthetic members, operating grants, funding accounts, and ledger rows.

```sh
python3 scripts/ci/test-owner-promo-principal-returns.py --pg-bin /path/to/postgresql/17/bin
```

The fixture executes the captured production principal-return function, shared fee state, original fee-event reader, journal declaration, player and agent wallet triggers, and cashier intent functions. Source definitions and the journal vocabulary were captured from the production catalog on December 6, 2026. The candidate and its prerequisite owner-claim migration come directly from the checkout. Fee-event history and game positions are synthetic. The schema contains the columns the functions read, the relevant ledger constraints, and unique keys for synthetic operations. The test runs the install probes and performs real wallet, custody, receipt, journal, and claim updates inside its temporary database.

Each source and holder pairing exercises a five-chip installment and exact replay, a refusal for a changed replay, and a twenty-chip installment. A separate Union grant is returned in full. Other cases exercise a distinct issuing agent, Union and club ownership, wrong-club and wrong-Union requests, and direct calls by the authenticated browser role. Assertions check source and destination balances, recorded actor, journal and transaction count, and grant closure. A pending claim collects the original chips when they return from a table. A second pending claim becomes unrecoverable when an attributed fee satisfies the grant’s release requirement.
