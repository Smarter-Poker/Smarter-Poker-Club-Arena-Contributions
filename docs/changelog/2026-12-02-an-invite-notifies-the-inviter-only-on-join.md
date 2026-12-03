# An Invite Notifies The Inviter Only On Join (2026-12-02)

Dan, 16:12 Chicago, with a screenshot of three notices for one invited player:
"I DON'T NEED THE FIRST 2 NOTIFICATIONS THAT WERE SENT, ONLY THE ONE THAT TELL
ME WHEN A PLAYER JOINED KINGS CLUB."

## What was wrong

One invited player wrote three rows to the inviter's feed:

1. "Created An Account From Your Invite" (`fn_club_invite_claim`)
2. "Verified Their Phone And Is Ready To Join" (`fn_club_invite_mark_verified`)
3. "Joined KINGS CLUB From Your Invite" (`fn_redeem_club_invite_code`)

Only the third is wanted.

## What it is now

`20261202221439_club_invite_notifies_the_inviter_only_on_join.sql`:

- `fn_club_invite_claim` and `fn_club_invite_mark_verified` no longer call the
  notifier. Everything else in them (attribution, first link wins, referral
  credit, same-device and same-phone blocks) is the installed body unchanged.
- `fn_club_invite_notify` refuses every type except `club_invite_joined`, so no
  other or later caller can bring the two notices back.
- The join notice, "Requested To Join" for a member the owner must approve, and
  its push are unchanged. Invite stats still count signups and verifications.

Notices already delivered stay in history.

## Proof

- `scripts/ci/club-invite-attribution/run.sh`: 60 scenarios, including "one
  invited player is exactly one notice: the join" and the notifier refusing the
  retired types.
- `tests/an-invite-notifies-the-inviter-only-on-join.law.test.ts`.
