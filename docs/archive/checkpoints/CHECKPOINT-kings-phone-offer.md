# Checkpoint: Kings Club phone verification offer on the second login

Owner: this Claude session (session_01BNteGY1ANB5BpdUcYfr5BH). Branch `agent/claude/kings-phone-nudge-20261208`; owned SSD tree `/Volumes/SmarterWork/agent-work/extreme-capacity/kings-phone-nudge-20261208/tree`.

Owner instruction 2026-12-08 14:47 Chicago: "create a function that auto sends a direct message to all users inside the kings club, the 2nd time they log in (if they haven't verified their number and received the bonus) verify your phone number and you will receive 25 chips, one month vip and 500 diamonds." 14:48: "Send it from the KingFish Account".

Policy reader 2026-12-08T20:52:45Z, version 2.9; canonical AGENTS.md, AGENT-OPERATING-LAW.md and AGENT-HARDENING-STANDARD.md read in full; PUBLISHING.md delivery sections read.

## Scope and acceptance

- Database only: login count on the auth sign-in stamp, second-login decision, KingFish direct message and Messenger push, one receipt per account.
- 16:31 owner ruling: the phone, not the email, earns the chips, Diamonds and VIP. Added: signup bonus door and owner board without the email gate (migration 20261208223000), one door ask for KingFish signups held only by the email, Club Arena rules copy, docs, owner review screen; World Hub verification email copy in a World Hub PR.
- Excludes engine changes, reward amounts, and any backfill of the offer to players past their second login.
- Acceptance: native PostgreSQL proof and law test pass; protected merge; migration installed by the merged-migration dispatcher and read back; production triggers enabled; eligible-count readback.

## States

| State         | Evidence                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Implemented   | `20261208210500_kings_club_phone_offer_on_the_second_login.sql`, `20261208223000_the_signup_bonus_is_earned_by_the_phone_not_the_email.sql`, rules copy, docs, review screen; changelog `docs/changelog/2026-12-08-kings-club-phone-offer-on-the-second-login.md`                                                                                                                          |
| Tested        | `scripts/ci/test-kings-phone-offer.sh` PASS locally (PostgreSQL 17.11) and in CI (`kings-phone-offer-proof.yml`); law test 9/9, fails without the phone-not-email migration; local pre-push full suites passed; every required PR check green on head `01601810e9a5`                                                                                                                       |
| Merged        | PR #12970, squash `63c493af41e33db4822222f6815c5767cffba076`, 2026-12-09 01:11 UTC inside the 19:10 Chicago install window                                                                                                                                                                                                                                                                 |
| Installed     | Apply Merged Migration runs 48202644164 and 48202647107 success; `schema_migrations` holds 20261208210500 and 20261208223000; triggers `zz_count_player_login_on_sign_in` and `zz_count_player_login_on_signup` enabled; `md5(prosrc)` fn_ca_signup_bonus `47b1ab55467ed1a6dfdce1c328d8aae5`, board `d579f978e1335d71dbdd1fde29cf1d8a` (exactly the built bodies, no `email_not_verified`) |
| Published     | publish-club-arena run 48202541995 success at `63c493af`; both `ca-static.smarter.poker/build-info.json` and `smarter.poker/hub/club-arena/build-info.json` report `63c493af`; live `BankrollChallengePage` chunk carries the phone-only copy and no email wording                                                                                                                         |
| World Hub     | PR #3804 squash `a6502ca574c122ba9a3eb3486cc10408d8ebeac7`: verification email says the chips, VIP card and Diamonds come from the phone; also documents three Academy catalog rows whose missing config was failing every Hub PR's drift check. Production `/api/health` reports `a6502ca5`, deployment `dpl_CXpNEuHkohP3P2jHsfyAcijkpKf1`. Coordination note left on #3805               |
| Verified live | 2026-12-09 ~02:00 UTC: 12 accounts counted from real sign-ins; first second-login decided once (`skipped:not_a_player`, a PostDeploy test account not in `sp_real_humans`); MaxxHTX (held only by the email gate) paid 25 chips by the install at 01:12:17 UTC                                                                                                                             |

## Remaining

- No eligible Kings Club member had reached a second login at verification time, so a real sent offer (message, push dispatch) is not yet observed live; the send path is proved by the native PostgreSQL proof.
- World Hub `pages/api/sms/verify-otp.js` still carries a comment quoting the retired 2026-12-02 email condition (comment only, no behavior).
- World Hub withholds the 500 Diamonds from disposable email domains (JavaScript list); the database offer cannot see that list.
