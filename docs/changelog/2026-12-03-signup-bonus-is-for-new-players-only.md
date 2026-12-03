# The 25 Signup Chips Are For New Players Only (2026-12-03)

Dan, 14:02 America/Chicago: "MAKE SURE THIS GETS FULLY FINISHED UP, AND INSURE
THAT NO OLD PLAYERS GET THIS 25 CREDITED TO THEM, ONLY NEW PLAYERS".

## What Was Found

Production, 20:05 UTC: the door had paid four players, all accounts created on
December 2 and 3. Nobody old was paid. Three ways an old player still could be:

- The door dated an account by `profiles.created_at` alone, and a signed-in
  player may update that column on their own row.
- An existing player could open a second account in the window with another
  phone number on the device their old account uses. The one-per-phone-and-
  device claim only knows accounts that were already paid.
- The promotional signup door of 2026-11-23 (`fn_sp_grant_promo_signup_chips`)
  pays any phone-verified account that never played and never received chips,
  whatever its age, when it arrives with a promo link.

## What Shipped

Migration `20261203201340`, function bodies only:

- `fn_ca_signup_bonus_existing_player(uuid)`: read only; names an account whose
  phone number or device belongs to an older account. Horses and anonymous
  sessions are not accounts.
- `fn_ca_signup_bonus`: both the profile stamp and the `auth.users` stamp must
  sit inside the law; an existing player is refused before any membership or
  chip write.
- `fn_sp_grant_promo_signup_chips`: refuses an account older than that
  promotion and an existing player.
- `fn_bankroll_challenge_board`: prints `existing_player` as the reason.
- Rules page list and `docs/BANKROLL-CHALLENGE-RULES.md`: New Players Only.
- Law `tests/signup-bonus-is-for-new-players-only.law.test.ts`.

## Decisions

- An old player is an account that existed before the promotion it claims
  under: December 2, 2026 18:55 Chicago for the KingFish law, 23:30 for the
  open 30 days, November 23 for the promotional signup door.
- A shared device counts. Two people on one phone or tablet were already
  limited to one award; now the newer account is refused when the older one
  predates it, paid or not. The board shows the reason.
- Only a verified number on the older account counts as the same phone: a
  number merely typed into an older profile proves nothing about who holds it.
- The promotional signup door asks the existing-player question after it
  records the request's device, because verify-phone runs before the player
  has opened Club Arena; the account-age refusal still comes before any write.
- Nobody already paid is touched: none of the four is an existing player by
  this test.
