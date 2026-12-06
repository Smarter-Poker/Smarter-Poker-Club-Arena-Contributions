# tests/a-hand-settlement-is-written-once.law.test.ts

fn_ca_settle_hand_stacks_absolute writes its ca_settlements row twice per hand (open insert, one guarded final update) instead of seven times, and fn_ca_settlement_transition_guard admits that single forward jump only for the row the settlement core names in app.ca_settlement_one_write.
