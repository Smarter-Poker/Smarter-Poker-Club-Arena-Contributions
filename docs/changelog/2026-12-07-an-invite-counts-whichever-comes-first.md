# An invite counts whichever comes first, the join or the phone (2026-12-07)

Follow-up to `2026-12-07-every-club-join-reads-the-recorded-referral-first.md`.

**What was wrong.** `fn_club_invite_mark_verified` read only invites still at `signed_up`. A player who joined the club first and verified a phone afterwards was skipped: the inviter's Verified figure missed them and the same-phone self-referral check never ran. Since 2026-12-03 every signup joins KINGS CLUB first, so this became the ordinary order.

**Fix.** Verification also reads a joined invite that was never verified. It records the verification and leaves the invite `joined`. The same-phone check blocks it the same way. It never changes a member's upline.

**Counts corrected.** 18 members whose invite still read `signed_up` or `verified` read `joined` from when they joined. 8 members who verified after joining are counted as verified. Nobody is moved, notified or paid; the migration refuses itself if a signup bonus award changes.

**Proof.** `scripts/ci/test-recorded-referral-placement.py` reproduces both faults on the installed function bodies, then installs the migration.
