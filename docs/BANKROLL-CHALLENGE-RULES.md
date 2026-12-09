# Signup Bonus And 25 To 1K Bankroll Challenge Rules

Owner orders: Dan, 2026-12-02. Posted for players at
`https://smarter.poker/hub/club-arena/bankroll-challenge`. Enforced by
migrations `20261203051228_bankroll_challenge_25_to_1k_stand_alone_tracker.sql`
and `20261203054231_signup_bonus_asks_the_door_on_a_union_club_join.sql`. The
page prints the same lists from `src/config/bankrollChallengeRules.ts`.

## Hard Law: Signup Bonus

Through January 1, 2027, eligible new players under any agent or without an agent receive 25 free chips from the Midway Union promo wallet after phone verification and Midway Union club membership are complete. After that, eligible new players must also sign up under KingFish. Verifying the phone earns the chips; the email is not a condition (Dan, 2026-12-08).

Dan, 2026-12-02 23:30 America/Chicago: "for the next 30 days, EVERY SINGLE
PERSON who signs up for the club arena, gets the 25 promo chip bonus, no mater
what agent the sign up under, make sure its funded from the union promo wallet
and given to all players who verify there phone number." The KingFish law (Dan,
18:55 and 18:56) stands outside that window.

1. **New Players, Through January 1, 2027.** Eligible new accounts created from 23:30 Chicago on
   December 2, 2026 until 23:30 Chicago on January 1, 2027 qualify under any
   agent, or none, once the phone number is verified and club membership is active.
2. **After That, KingFish Signups.** Eligible new accounts created under KingFish since 18:55
   Chicago on December 2, 2026 qualify once the phone number is verified and club
   membership is active. The email is not a condition (Dan, 2026-12-08).
3. **Paid From The Union.** Exactly 25 chips from the Midway Union promo wallet,
   into the Midway Union club the player belongs to (the club of the invite they
   joined, else their latest active union club). A player with an invite still
   pending is paid when the invited club's join completes. A player with no club
   and no invite is joined to KINGS CLUB and paid there. A club outside the
   Midway Union is never paid.
4. **Once Per Person.** One award per player for life, one per verified phone
   number and device, and one payment id per player for both laws, so nobody is
   paid by both.
5. **New Players Only.** The 25 chips are for new players only (Dan, 2026-12-03
   14:02 America/Chicago: "INSURE THAT NO OLD PLAYERS GET THIS 25 CREDITED TO
   THEM, ONLY NEW PLAYERS"). An account created before the law it claims under
   never qualifies, and its age is read from the sign-in record as well as the
   profile, so a profile cannot date itself into the window. A new account on a
   verified phone number or device shared with an older account is held for
   owner review (`existing_player`). The promotional signup
   door of 2026-11-23 (`fn_sp_grant_promo_signup_chips`) refuses the same
   players and any account older than that promotion. Migration
   `20261203201340_signup_bonus_is_for_new_players_only.sql`.

The door is `public.fn_ca_signup_bonus` (`fn_ca_kingfish_signup_bonus` is a
wrapper of it). It is asked when a phone is verified, when an invite join
completes, and when a membership in a Midway Union club is created or activated
for a player in the window. Nothing scheduled pays it.

## Hard Law: 25 To 1K Bankroll Challenge

1. **Sign Up And Verify.** Eligible new players can start with 25 free chips. Verify your phone and complete your Midway Union club membership. After January 1, 2027, you must also sign up under KingFish.
2. **Starts From Your 25 Alone.** Your challenge starts from your 25 free chips only. If chips were added to your account before or after you receive them, from anyone, the challenge does not apply.
3. **25 Free Chips, Added Automatically.** Your 25 free chips are added to your club wallet the moment you qualify, and your challenge starts there.
4. **Turn 25 Into 1,000.** Reach 1,000 chips in that club wallet within 45 days to receive a 2,500 chip bonus, paid once.
5. **45-Day Time Limit.** The challenge is capped at 45 days from when your 25 free chips are paid. If you do not reach 1,000 chips within 45 days, your challenge ends (`expired`) and you are not eligible for the 2,500 chip bonus.
6. **No Chip Dumping.** Chip dumping is strictly prohibited. If a player is caught dumping chips or receiving dumped chips, their challenge ends immediately (`chip_dumping`), they will not receive the 2,500 chip bonus, and they are not eligible for the promotion.
7. **Only Earned Chips Count.** Chips you win at the tables, tournament prizes, Diamond game prizes, weekly rakeback earned from your own play and chips from diamonds you earned count. Weekly rakeback earned from your own play counts and does not end your challenge.
8. **No Transfers Or Deposits.** Any chip transfer from an agent, club, union or player, any deposit and any promo chips end your challenge.
9. **No Diamond Purchases Or Gifts.** Buying diamonds, or receiving diamonds or chips from anyone, ends your challenge.
10. **When They Are Gone, They Are Gone.** If your chips run out, with nothing in your wallet, on a table or in a tournament, your challenge is over.
11. **Table Chips Count When Cashed Out.** Chips on a table count toward 1,000 when you leave the table and they return to your wallet.
12. **One Entry Per Person.** One challenge per person, phone number and device.

Neither the 25 signup chips nor the 2,500 bonus is tracked hand by hand: the
promo play-through grant skips both payment ids.

## How It Is Tracked

One row per player in `public.ca_bankroll_challenge_entries`, judged only at
wallet and diamond events, never hand by hand. The entry records the club the
25 chips landed in, and that club's wallet is the one that counts.

| Event                                                                                                                                                                                                                                                                                                              | Result                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| The signup door pays the 25 chips                                                                                                                                                                                                                                                                                  | Entry starts (`active`) in the paid club                                                                          |
| The 25 chips arrive in a wallet that already held chips or promo chips, or after any earlier non-organic inflow                                                                                                                                                                                                    | Entry is written already ended (`transfer`); the 25 chips stay paid                                               |
| Wallet inflow from `table_stack` (table_cashout, player_funding, bbj_payout), `prize_liability` (tournament_prize, bounty, refund), `union_wallet` Diamond game prizes (wheel, plinko, crossing, mines, crash), `leaderboard_round` (leaderboard_payout), weekly `rakeback` from `agent_wallet` or `club_treasury` | Counts; the club wallet at 1,000 or more completes it                                                             |
| Any promo wallet inflow, and any other wallet inflow (agent_send, club_bank_send, club_bank_claim, promo_send, promo, settlement, transfer, escrow_release, ticket_redeem, any new category)                                                                                                                       | Ends: `transfer`                                                                                                  |
| A counted inflow that arrives with the wallet already empty and no chips on a table or in a tournament                                                                                                                                                                                                             | Ends: `busted`                                                                                                    |
| A wallet outflow (not a buy-in, registration or escrow hold) that leaves the club wallet empty with nothing on a table or in a tournament                                                                                                                                                                          | Ends: `busted`                                                                                                    |
| A positive diamond row that is not an earned type (daily rewards, challenges, reactions, Arena withdrawals, achievements, posts and comments, training, referrals, trivia, wheel, rabbit hunt, refunds)                                                                                                            | Ends: `diamond_purchase` for a purchase, `diamond_transfer` for anything else                                     |
| More than 45 days elapse after `started_at` (or after the 25-chip starter ledger receipt) without reaching 1,000 chips                                                                                                                                                                                             | Ends: `expired`; not eligible for the 2,500 chip bonus                                                            |
| Chip dumping detected or ruled (dumping chips or receiving dumped chips via `collusion_tracking` `CHIP_DUMP`, `anti_cheat_flags` `chip_dump`/`chip_dumping`, unreleased `ca_promo_integrity_cases`, or owner disqualification via `fn_bankroll_challenge_disqualify_chip_dumping`)                                 | Ends: `chip_dumping`; bonus refused and player ineligible for the promotion                                       |
| Completion (within 45 days and free of chip dumping)                                                                                                                                                                                                                                                               | Exactly 2,500 chips from the Midway Union promo wallet into the club wallet, once, with one payment id per player |

A completion whose payment is refused stays active and is paid on the
player's next counted inflow. A signup the door could not pay (a phone verified
during a freeze, a refused payment) is asked again when the player opens Club
Arena: `fn_bankroll_challenge_my_status` asks the door for the signed-in player.
Nothing scheduled pays, ends or repairs an entry.

## Monitoring

The page shows owners and admins a Monitoring section read from
`public.fn_bankroll_challenge_board()`: every signup in the 30-day window
(any agent) and every KingFish signup since his law, with the agent and club
each signed up under, which law applies, phone and email verification, union
club membership, and the bonus paid with amount and time or the exact reason it
is not paid; every challenge entry (club, wallet, table stack, progress toward
1,000, status, ended reason and time, completed time and bonus); and totals
(signups, verified, paid, active, completed, ended by reason, chips paid by each
program, union promo wallet now). Only the KINGS CLUB owner, its co-owners and
admins, and the Midway Union owner may read it. It is read only: it pays
nothing, ends nothing and runs on no schedule.

## Owner Review

Dan, 2026-12-03 16:23 America/Chicago. The signup bonus is for new players
only, so a new account on a phone number or device that already has an older
account is held as an existing player. Two real people can share one phone or
tablet, so a held signup can be ruled on.

- **Who rules.** Only the KINGS CLUB owner and the Midway Union owner. An
  approval leads to a chip payment, so co-owners and admins see the reason on
  the Monitoring board and nothing more. The database decides this in
  `fn_bankroll_challenge_review`; the page only asks.
- **Approve.** The existing-player check is skipped for that one player and the
  signup door is asked at once. Every other rule still applies (verified phone,
  real account, one award for life, one claim per phone and device, a Midway
  Union club), and the board prints the door's own answer: paid, or what the 25
  chips are still waiting for.
- **Deny.** The player is refused by name (`review_denied`) at both signup
  doors. A ruling can be reversed until the chips are paid.
- **What cannot be approved.** An account older than the law it claims under
  cannot be approved by anyone: the review refuses it (`outside_the_law`) and
  both doors apply the account-age test before a ruling is read.
- **Same network.** An account seen on a network address an older account used
  in the 30 days before it was created is flagged on the board. It is a flag
  only and holds nothing: on 2026-12-03 it named 7 of the 47 real signups since
  November 20, and mobile carriers put many unrelated players on one address.

Rulings are kept in `public.ca_signup_bonus_reviews` (who, when, and why the
signup was held). Migration `20261203223337_owner_reviews_a_refused_signup.sql`.
