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

| State         | Evidence                                                                      |
| ------------- | ----------------------------------------------------------------------------- |
| Implemented   | see `docs/changelog/2026-12-08-kings-club-phone-offer-on-the-second-login.md` |
| Tested        | `scripts/ci/test-kings-phone-offer.sh` PASS locally on PostgreSQL 17.11       |
| Merged        | pending                                                                       |
| Installed     | pending                                                                       |
| Verified live | pending                                                                       |
