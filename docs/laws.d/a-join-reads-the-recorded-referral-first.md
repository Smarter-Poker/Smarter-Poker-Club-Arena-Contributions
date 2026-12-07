# tests/a-join-reads-the-recorded-referral-first.law.test.ts

Dan, 2026-12-07: "WHY WOULD THEY BE UNDER ME IF THEY SIGNED UP WITH THE AGENTS PROMO CODE?!" The law pins that every database function that makes a club member asks `fn_club_recorded_upline` (the claimed club invite, else the recorded referrer) before falling back to the club owner, that a join with no code redeems the invite the player already claimed, and that the claim and the join take the same per-player lock. A later migration that adds a member-creating function or redefines one of these without asking fails.
