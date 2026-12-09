# Kings Club: Phone Verification Offer On The Second Login

**Owner instruction (Dan, 2026-12-08):** "create a function that auto sends a direct message to all users inside the kings club, the 2nd time they log in (if they haven't verified their number and received the bonus) verify your phone number and you will receive 25 chips, one month vip and 500 diamonds." Follow-up: "Send it from the KingFish Account".

## What Changed

Migration `supabase/migrations/20261208210500_kings_club_phone_offer_on_the_second_login.sql` (database only; no client, engine or World Hub change).

- **Login count.** `smarter_private.player_login_counts`, written by triggers on `auth.users.last_sign_in_at`. The auth server stamps it once per new session (password, Google, Apple, email link) and never on a token refresh. Sign-ins under 30 minutes apart count as one login, because one signup can issue several sessions (server signup, confirmation link, second device). An account that signed in before the migration starts from one earlier login.
- **Decision on the second login, once.** `smarter_private.kings_phone_offer_deliveries` holds one receipt per account: `sent`, `skipped` with a reason, or `failed` with the error.
- **Who is sent it.** An active, non-owner Kings Club member who is a real player (not a Horse, not anonymous), has not verified a phone and has not received the signup bonus, and for whom verifying would actually pay all three rewards: the `fn_ca_signup_bonus` law for the 25 chips (open signup window or a KingFish referral, no denied review, no older account on the same device unless approved, no chip dumping), the welcome package not already paid (500 Diamonds), and no lifetime VIP or VIP already running past 30 days (one month VIP). A player KingFish already sent the offer by hand is not sent it again.
- **How.** One direct message from KingFish (`clubs.owner_id` of Kings Club) in their existing one-to-one thread, created if absent, and one `push_outbox` row shaped like every other Messenger push (`event = new_message`, opens `/hub/messenger?c=<thread>`). The message reads: "Verify your phone number and you will receive 25 chips, one month VIP and 500 Diamonds. Verify here: https://smarter.poker/hub/verify-phone".
- **Faults.** The send runs in its own subtransaction inside the trigger. A fault rolls back the message and push together, records `failed` with the error on the receipt, and never blocks the sign-in. No retry loop, watcher or cron.

## Why This Design

- Every login route ends in the auth server's `last_sign_in_at` stamp; a client event (`SIGNED_IN`) fires on every page load and can be skipped or forged.
- The message promises three rewards, so its audience is exactly the players those rewards would reach. Production on 2026-12-08: 7 Kings Club members eligible; the rest refused as not players (658), already verified (90), bonus already received (87), outside the signup-chip law (21), chip dumping (2), existing player (1).

## Verification

- `scripts/ci/test-kings-phone-offer.sh` (native PostgreSQL 17, run by `.github/workflows/kings-phone-offer-proof.yml`): reproduces the defect (a second login sent nothing), applies the migration twice, and proves counting, one sitting as one login, older accounts, every refusal reason, the KingFish thread reuse, no repeat after a hand-sent offer, the push shape, a fault that never blocks a sign-in, later logins sending nothing, and no client access.
- `tests/kings-club-phone-offer-on-the-second-login.law.test.ts` pins the trigger, the second-login rule, the sender, the message, the grants, the CI wiring, and the signup-window constants against the newest `fn_ca_signup_bonus` definition, so a change to that law fails the build until this offer follows it.

## Known Limits

- World Hub withholds the welcome package from disposable email domains (`isDisposableEmail`, JavaScript only). The database cannot see that list, so such an account could be sent the offer and verify for the chips and VIP card but not the 500 Diamonds.

## The Phone Earns The Rewards, Not The Email

Owner ruling (Dan, 2026-12-08 16:31 Chicago): "they get the chips and diamonds and vip for verifying there phone, not the email." The 30-day VIP card and the 500 Diamond welcome package were already paid on phone verification alone. The 25 chips were not, for a KingFish signup outside the open window: `fn_ca_signup_bonus` refused it with `email_not_verified` until the email was verified (the 2026-12-02 condition).

Migration `20261208223000_the_signup_bonus_is_earned_by_the_phone_not_the_email.sql`:

- Rewrites `public.fn_ca_signup_bonus` from production's exact body (preimage `md5(prosrc) = 840fc3c13eb5412c0bfe92145f41a5b0`, rebuilt from the repository and matched byte for byte) without the email gate. Every other rule is unchanged.
- Rewrites `public.fn_bankroll_challenge_board` (preimage `47473a03b499ac84f7febf894ebffee8`) so the owner board no longer shows `email_not_verified` and counts a signup as verified on the phone.
- Asks the same idempotent door, once, for every KingFish signup outside the open window whose phone is verified and who holds no award (on 2026-12-08: MaxxHTX).
- Club Arena rules copy, `docs/BANKROLL-CHALLENGE-RULES.md` and the owner review screen no longer name the email. The older laws that pinned the email condition now point to this ruling.
- The Kings Club phone offer's eligibility follows the same rule.
