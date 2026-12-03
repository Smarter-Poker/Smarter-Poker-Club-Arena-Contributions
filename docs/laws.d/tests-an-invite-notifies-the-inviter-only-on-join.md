# tests/an-invite-notifies-the-inviter-only-on-join.law.test.ts

An invited player produces exactly one notice for the inviter, when the player joins (or asks to join) the club: fn_club_invite_claim and fn_club_invite_mark_verified never call the notifier, and fn_club_invite_notify refuses every type except club_invite_joined, so the signup and phone-verified notices cannot return.
