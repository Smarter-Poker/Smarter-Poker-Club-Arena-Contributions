# tests/waitlist-lifecycle-hardening.law.test.ts

Hardens the cash game waitlist lifecycle: 10-minute non-horse ghost waiter pruning via `last_heartbeat_at` and `fn_cash_waitlist_heartbeat`, instant seat release and waiter #2 promotion via `fn_decline_cash_seat_offer`, First Seat Wins cancellation of other waitlists in `fn_seat_insert_cancel_waitlist` with `keep_other_waitlists` opt-out, consecutive-timeout `waitlist_cooldown` in `fn_cash_game_join`, and funnel telemetry stages (`buyin_opened`, `seated`, `declined`, `insufficient_chips`) in `cash_seat_receipts` and `fn_cash_seat_receipt`.
