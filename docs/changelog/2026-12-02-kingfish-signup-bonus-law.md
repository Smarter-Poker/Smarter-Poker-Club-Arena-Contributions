# KingFish Signup Bonus Law (2026-12-02)

Dan, 18:55 and 18:56 America/Chicago: "anytime a player signs up under kingfish
every new player gets 25 chips when they sign up under kingfish automatically,
and its paid for out of the union promo wallet. make this a new hard law, and
fully implement it for players who sign up under me only." and "they have to
verify there phone number and email to qualify."

## What Shipped

Migration `20261203010144_kingfish_signup_bonus_25_chips_from_union_promo_wallet.sql`.

- `public.fn_ca_kingfish_signup_bonus(uuid)` pays exactly 25 chips from the
  Midway Union promo wallet into the player's KINGS CLUB wallet through
  `fn_promo_disburse`, once per player for life.
- Qualifying is read from rows: account created at or after the order
  (2026-12-03 00:55 UTC), `profiles.referred_by` is the KINGS CLUB owner,
  phone verified, email verified, active KINGS CLUB member.
- It is asked automatically when the phone is verified, when the invited
  player joins the club, and by the World Hub email verification route.
- `sp_signup_welcome_back_awards` remains the one lifetime guard for signup
  chips, shared with the promotional campaign door, so no player is paid by
  both. The verified phone and device identity claim still applies.
- The op id is `md5('kingfish-signup-bonus:' || user)`. The campaign id is not
  reused because `zz_welcome_back_never_funded_guard` refuses that id once a
  player has received chips, and this law pays every new KingFish signup.

## Decisions

- "Signed up under KingFish" is `profiles.referred_by` = KingFish. A player who
  signed up with no referral, or under another agent, is not paid by this law.
- Accounts created before the order are not paid retroactively.
- Email: `profiles.email_verified`, or an address verified by Google or Apple
  sign-in. The auth email of a password signup is auto-confirmed since
  2026-10-22 and does not count.

## Proof

Rolled-back production probe of the function body (one self-aborting DO block,
CLAUDE.md 11.5): results recorded in the pull request.

Law: `tests/kingfish-signup-bonus.law.test.ts`.
