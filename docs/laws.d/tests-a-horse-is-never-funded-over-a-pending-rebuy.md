# tests/a-horse-is-never-funded-over-a-pending-rebuy.law.test.ts

Pins migration 20261130134439 and the engine's horse funding answer (incident 59818085, 2026-11-30): `fn_horse_fund_from_treasury` refuses with `rebuy_already_pending`, before any debit and after locking the treasury then the seat, while the seat has an unresolved `table_pending_addons` row, so one bust is never funded twice; the engine maps that answer to `pending`, keeps the seat and asks the ledger sweep to deliver, and the rule never reads `is_horse`.
