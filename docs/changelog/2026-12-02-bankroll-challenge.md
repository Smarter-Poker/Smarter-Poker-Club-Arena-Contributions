# 25 To 1K Bankroll Challenge (2026-12-02)

Dan, 19:02 America/Chicago: the 25 KingFish signup chips start a challenge.
Turn them into 1,000 and receive a 2,500 chip bonus. A deposit, any transfer
or a diamond purchase ends it; when the chips are gone they are gone; only
organically earned chips count; track it stand-alone, not hand by hand; post
the rules.

## What Shipped

- Migration `20261203051228`: `ca_bankroll_challenge_entries` (one row per
  player), `fn_ca_bankroll_challenge_on_ledger` (AFTER INSERT on chip_ledger
  WHEN to_type = 'player_wallet'), `fn_ca_bankroll_challenge_on_diamonds`
  (AFTER INSERT on diamond_transactions for positive purchase or gift rows),
  `fn_ca_bankroll_challenge_end`, `fn_bankroll_challenge_my_status`, and the
  KingFish signup door redefined with one enrollment insert after its receipt.
- Rules page `/hub/club-arena/bankroll-challenge` (#SmarterDesign), rules list
  `src/config/bankrollChallengeRules.ts`, written rules
  `docs/BANKROLL-CHALLENGE-RULES.md`.
- Law `tests/bankroll-challenge.law.test.ts`.

## Decisions

- Inflow sources were read from the live ledger (30 days). Organic: table
  cashouts, tournament prizes, bounties, refunds, Diamond game prizes,
  leaderboard payouts. Everything else ends the challenge, and so does any
  category added later.
- Rakeback is a payment from an agent or club wallet, so it ends the
  challenge; the rules say so in words.
- Busted is judged at the next counted inflow: an organic inflow that arrives
  with the wallet already empty and no chips on a table or in a tournament
  ends the entry. A wallet outflow is never judged, so a buy-in that moves all
  25 chips to a table is never read as busted.
- The bonus is paid once through `fn_promo_disburse` with op id
  `md5('bankroll-challenge-bonus:' || user)`. The entry is marked completed in
  the same subtransaction before paying, so the bonus leg never judges itself;
  a refused payment rolls the completion back and the next counted inflow pays.

## Proof

One self-aborting DO block on production (functions in pg_temp, a temp copy of
the table, real accounts, all rolled back): grant `granted` and entry `active`;
a 900 table cashout completed it, union promo wallet 2,525 lower (25 grant plus
2,500 bonus), wallet 100.00 to 2,625.00; a further cashout paid nothing more;
an agent_send ended a second player `transfer`; a diamond purchase ended a
third `diamond_purchase`; a wheel prize to an empty wallet with no seat ended a
fourth `busted`. Afterwards no receipt, bonus or wallet change remained.

## Signup bonus for everyone for 30 days (Dan, 2026-12-02 23:30 Chicago)

Dan: "for the next 30 days, EVERY SINGLE PERSON who signs up for the club
arena, gets the 25 promo chip bonus, no mater what agent the sign up under,
make sure its funded from the union promo wallet and given to all players who
verify there phone number."

- One door, `fn_ca_signup_bonus`, replaces the KingFish-only body;
  `fn_ca_kingfish_signup_bonus` is now a service-only wrapper (the World Hub
  email route calls that name). Accounts created 2026-12-03 05:30 UTC to
  2027-01-02 05:30 UTC qualify under any agent once the phone is verified.
  Outside that window the KingFish law stands (signed up under KingFish since
  00:55 UTC, phone and email). Same lifetime receipt, identity claim, 25 from
  the union promo wallet, notification and op id for both laws.
- The chips land in the player's Midway Union club (joined invite first, else
  the latest active union membership). A pending invite waits for its join; a
  player with no club and no invite is joined to KINGS CLUB like the campaign
  door and paid there. The challenge entry records the paid club, and the
  ledger trigger, the player status and the owner board all read that club's
  wallet.
- The event trigger now asks the door for window accounts too. A new trigger
  on `club_members` (window migration `20261203054231`, DDL only, installed in
  the daily 04:00 break because club_members is held by every hand) asks it
  when a union club membership is created or activated.
- The install settles once: every account created since 05:30 UTC that is
  phone verified, and every KingFish signup since his law, with no award yet,
  is asked once (LIMIT 500, count in a NOTICE).
- The owner board lists window signups (any agent) and KingFish signups, with
  the agent and club each signed up under, the law that applies, and the new
  `waiting_for_club_join` reason.

Proof, one self-aborting DO block each on production (pg_temp copies with the
window moved earlier so existing accounts qualify, a temp challenge table, all
rolled back and checked afterwards): a signup under SaVaGe (Club Savage owner,
not KingFish) with a Club Savage membership was `granted` 25 in Club Savage
(wallet 0.00 to 25.00, entry club Club Savage) and a second call answered
`already_claimed`; a signup with no referral, club or invite was joined to
KINGS CLUB (`active`) and `granted` 25 there; sleedogg19, created 22:43 UTC on
Dec 2 under Burls, was refused `not_signed_up_under_kingfish` by the real
window; the union promo wallet fell by exactly 25 per grant; the owner board
read as KingFish answered `allowed` and listed the paid signup with club,
agent, law and `paid`.

## Review fixes (2026-12-03, before install)

An independent money review and a render check of the page, all applied:

- Promo chips end it: the ledger trigger now also watches `promo_wallet`
  inflows (agent and club promo sends) and ends the entry `transfer`.
- Starts from the 25 alone: if the wallet held chips when the 25 arrived
  (`recipient_after` above 25), the player holds promo chips, or any earlier
  non-organic inflow exists, the entry is written already ended (`transfer`,
  `chips_before_signup_bonus`). The 25 stay paid. The backfill applies the
  same test. The signup row is recognised by `chip_ledger.correlation_id`,
  where `fn_promo_disburse` writes its op id (measured: `metadata.op_id` is
  empty on those rows).
- Diamonds: an allowlist of earned types replaces the purchase/gift list; any
  other positive diamond row ends it (`diamond_purchase` for a purchase,
  `diamond_transfer` for anything else).
- Weekly rakeback (`agent_wallet` or `club_treasury`, category `rakeback`) is
  earned from the player's own play: it counts and does not end it.
- A wallet outflow that empties the club wallet with nothing on a table or in
  a tournament ends it `busted` at once; buy-ins, registrations and escrow
  holds are not judged.
- A signup the door could not pay (a freeze, a refused payment) is asked again
  when the player opens Club Arena: `fn_bankroll_challenge_my_status` asks the
  door for the signed-in player, and the client calls it once per load for
  accounts created since the KingFish law (`src/lib/signupBonusAsk.ts`).
- Neither bonus is tracked hand by hand: `fn_ca_promo_play_through_on_ledger`
  returns before recording a play-through grant for either op id.
- Completion notice names the paid club. Owner rows are one short line;
  progress rounds down; the signal column no longer wraps word by word.
- Accepted: deferred constraints are checked at commit.

Probe (self-aborting, production, rolled back): a clean signup's 25 came
back `recipient_after 25`, clean, and its ledger row carried the op id in
`correlation_id` (exempt from play-through); after an earlier 1,000 the same
test read `recipient_after 1025`, not clean. Weekly rakeback left an entry
active; a promo wallet agent_send ended it `transfer`; an outflow that emptied
the wallet ended it `busted`, a buy-in did not; the player-triggered ask paid
and enrolled a never-asked qualifying player in KINGS CLUB with the caller's
role restored; the diamond allowlist ended purchase, transfer, mint,
adjustment and gifts and kept daily, reaction, referral, trivia, wheel and
Arena withdrawals.
