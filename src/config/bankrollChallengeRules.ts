/**
 * THE 25 TO 1K BANKROLL CHALLENGE RULES (Dan, 2026-12-02).
 *
 * One list, printed by the rules page (/hub/club-arena/bankroll-challenge)
 * and written out in docs/BANKROLL-CHALLENGE-RULES.md. The database enforces
 * every rule: migration 20261203051228 (ca_bankroll_challenge_entries, the
 * chip_ledger and diamond_transactions triggers) and the signup door
 * (fn_ca_signup_bonus).
 */
export const BANKROLL_CHALLENGE = {
  startAmount: 25,
  targetAmount: 1000,
  bonusAmount: 2500,
} as const;

export const BANKROLL_CHALLENGE_RULES: readonly { title: string; line: string }[] = [
  {
    title: 'Sign Up And Verify',
    line: 'Sign Up For Club Arena And Verify Your Phone Number To Get Your 25 Free Signup Chips, Through January 1, 2027. After That, Sign Up Under KingFish And Verify Your Phone And Email.',
  },
  {
    title: '25 Free Chips, Added Automatically',
    line: 'Your 25 Free Chips Are Added To Your Club Wallet The Moment You Qualify, And Your Challenge Starts There.',
  },
  {
    title: 'Starts From Your 25 Alone',
    line: 'Your Challenge Starts From Your 25 Free Chips Only. If Chips Were Added To Your Account Before Your 25 Free Chips, From Anyone, The Challenge Does Not Apply.',
  },
  {
    title: 'Turn 25 Into 1,000',
    line: 'Reach 1,000 Chips In That Club Wallet To Receive A 2,500 Chip Bonus, Paid Once.',
  },
  {
    title: 'Only Earned Chips Count',
    line: 'Chips You Win At The Tables, Tournament Prizes, Diamond Game Prizes, Weekly Rakeback Earned From Your Own Play And Chips From Diamonds You Earned Count.',
  },
  {
    title: 'No Transfers Or Deposits',
    line: 'Any Chip Transfer From An Agent, Club, Union Or Player, Any Deposit And Any Promo Chips End Your Challenge.',
  },
  {
    title: 'No Diamond Purchases Or Gifts',
    line: 'Buying Diamonds, Or Receiving Diamonds Or Chips From Anyone, Ends Your Challenge.',
  },
  {
    title: 'When They Are Gone, They Are Gone',
    line: 'If Your Chips Run Out, With Nothing In Your Wallet, On A Table Or In A Tournament, Your Challenge Is Over.',
  },
  {
    title: 'Table Chips Count When Cashed Out',
    line: 'Chips On A Table Count Toward 1,000 When You Leave The Table And They Return To Your Wallet.',
  },
  {
    title: 'One Entry Per Person',
    line: 'One Challenge Per Person, Phone Number And Device.',
  },
];

/**
 * HARD LAW, Signup Bonus (Dan, 2026-12-02 23:30, and the KingFish law of
 * 18:55 and 18:56). In words: through January 1, 2027, everyone who signs up
 * for Club Arena and verifies their phone number gets 25 free chips
 * automatically, paid from the Midway Union promo wallet, under any agent.
 * After that, players who sign up under KingFish and verify their phone and
 * email get 25 free chips.
 */
export const KINGFISH_SIGNUP_BONUS_RULES: readonly { title: string; line: string }[] = [
  {
    title: 'Everyone, Through January 1, 2027',
    line: 'Through January 1, 2027, Everyone Who Signs Up For Club Arena And Verifies Their Phone Number Gets 25 Free Chips Automatically, Under Any Agent.',
  },
  {
    title: 'After That, KingFish Signups',
    line: 'After That, Players Who Sign Up Under KingFish And Verify Their Phone And Email Get 25 Free Chips.',
  },
  {
    title: 'Paid From The Union',
    line: 'The 25 Chips Are Paid From The Midway Union Promo Wallet Into Your Midway Union Club Wallet, Or Into KINGS CLUB If You Have No Club Yet.',
  },
  {
    title: 'Once Per Person',
    line: 'Paid Once Per Person, Phone Number And Device.',
  },
  {
    title: 'New Players Only',
    line: 'For New Players Only. An Account Created Before The Promotion, Or A New Account On A Phone Number Or Device That Already Has An Older Account, Does Not Qualify.',
  },
];

/** Why a signup has not been paid yet, as the owner board reads it. */
export const KINGFISH_SIGNUP_BONUS_STATE: Record<string, string> = {
  paid: 'Paid',
  paid_by_signup_campaign: 'Paid By Signup Campaign',
  phone_not_verified: 'Phone Not Verified',
  email_not_verified: 'Email Not Verified',
  waiting_for_club_join: 'Waiting For Club Join',
  not_a_member_yet: 'Not In A Union Club Yet',
  ineligible_account: 'Ineligible Account',
  existing_player: 'Existing Player, New Players Only',
  refused: 'Refused',
  waiting: 'Waiting',
};

/** The reason a challenge ended, as the player reads it. */
export const BANKROLL_CHALLENGE_ENDED_REASON: Record<string, string> = {
  transfer: 'Chips Were Transferred Into Your Wallet',
  diamond_purchase: 'Diamonds Were Purchased On Your Account',
  diamond_transfer: 'Diamonds Were Received That You Did Not Earn',
  busted: 'Your 25 Starting Chips Are Gone',
};
