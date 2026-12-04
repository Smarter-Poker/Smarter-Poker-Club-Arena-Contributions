# The Owner Reviews A Refused Signup (2026-12-03)

Dan, 16:23 America/Chicago: "FINISH UP ANY AND ALL UNFINISHED WORK, AND THEN GO
AHEAD AND FULLY BUILD, FIX AND ENHANCE ALL OF THESE AND MAKE SURE THEY ARE
FULLY WIRED IN AND TESTED BEFORE CLAIMING SUCCESS."

Two of the items left open by the new-players-only law (20261203201340):

- Two real people who share one phone or tablet: the newer account was refused
  as an existing player and nobody could put it right.
- An existing player on a fresh browser with another phone number looks new,
  and nothing told the owner.

## What Shipped

- `ca_signup_bonus_reviews`: the owner's rulings, service role only.
- `fn_bankroll_challenge_review(user, decision, note)`: the KINGS CLUB owner or
  the Midway Union owner approves or denies a held signup. Approved asks the
  signup door at once and returns its answer. It never moves chips itself.
- `fn_ca_signup_bonus` and `fn_sp_grant_promo_signup_chips`: an approved ruling
  skips the existing-player check and nothing else; a denied ruling is refused
  by name. The account-age law runs first and no ruling reaches it.
- `fn_ca_signup_bonus_same_network`: a board flag only.
- `fn_bankroll_challenge_board`: reason, ruling, network flag, and whether the
  caller may rule.
- Law `tests/owner-reviews-a-refused-signup.law.test.ts`.

## Decisions

- The network match is not a refusal. Measured on production: it names 7 of the
  47 real signups since November 20 (15 percent, 19 percent of those with an
  address on record), 6 of them with no device match, and one address carries
  13 accounts. Mobile carriers share addresses, so refusing on it would turn
  away real new players.
- Co-owners and admins cannot rule. An approval pays chips from the union promo
  wallet.
- A ruling can be reversed until the chips are paid; after that the review
  answers `already_paid`.
- The board shows the door's real blocker before "Approved By Owner", so an
  approved player still waiting on a club join reads as waiting for the join.
