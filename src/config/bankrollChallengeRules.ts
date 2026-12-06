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
  timeLimitDays: 45,
} as const;

export const BANKROLL_CHALLENGE_RULES: readonly { title: string; line: string }[] = [
  {
    title: 'Sign Up And Verify',
    line: 'Eligible New Players Can Start With 25 Free Chips. Verify Your Phone And Complete Your Midway Union Club Membership. After January 1, 2027, You Must Also Sign Up Under KingFish And Verify Your Email.',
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
    line: 'Reach 1,000 Chips In That Club Wallet Within 45 Days To Receive A 2,500 Chip Bonus, Paid Once.',
  },
  {
    title: '45-Day Time Limit',
    line: 'The Challenge Is Capped At 45 Days From When Your 25 Free Chips Are Paid. If You Do Not Reach 1,000 Chips Within 45 Days, Your Challenge Ends And You Are Not Eligible For The 2,500 Chip Bonus.',
  },
  {
    title: 'No Chip Dumping',
    line: 'Chip Dumping Is Strictly Prohibited. If A Player Is Caught Dumping Chips Or Receiving Dumped Chips, Their Challenge Ends Immediately, They Will Not Receive The 2,500 Chip Bonus, And They Are Not Eligible For The Promotion.',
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
 * 18:55 and 18:56). In words: through January 1, 2027, eligible new players
 * who verify their phone and complete club membership receive 25 free chips
 * automatically, paid from the Midway Union promo wallet, under any agent.
 * After that, players who sign up under KingFish and verify their phone and
 * email get 25 free chips.
 */
export const KINGFISH_SIGNUP_BONUS_RULES: readonly { title: string; line: string }[] = [
  {
    title: 'New Players, Through January 1, 2027',
    line: 'Through January 1, 2027, Eligible New Players Under Any Agent Or Without An Agent Receive 25 Free Chips Automatically After Phone Verification And Midway Union Club Membership Are Complete.',
  },
  {
    title: 'After That, KingFish Signups',
    line: 'After That, Eligible New Players Must Sign Up Under KingFish, Verify Their Phone And Email, And Complete Their Midway Union Club Membership To Receive 25 Free Chips.',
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
    line: 'Accounts Created Before The Promotion Cannot Qualify. A New Signup That Shares A Verified Phone Number Or Device With An Older Account Is Held For Owner Review.',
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
  review_denied: 'Denied By Owner',
  approved_by_owner: 'Approved By Owner',
  chip_dumping_disqualified: 'Disqualified For Chip Dumping',
  refused: 'Refused',
  waiting: 'Waiting',
};

/** The reason a challenge ended, as the player reads it. */
export const BANKROLL_CHALLENGE_ENDED_REASON: Record<string, string> = {
  transfer: 'Chips Were Transferred Into Your Wallet',
  diamond_purchase: 'Diamonds Were Purchased On Your Account',
  diamond_transfer: 'Diamonds Were Received That You Did Not Earn',
  busted: 'Your 25 Starting Chips Are Gone',
  expired: 'The 45-Day Challenge Time Limit Expired Before Reaching 1,000 Chips',
  chip_dumping:
    'Chip Dumping Or Receiving Dumped Chips Was Detected, Disqualifying The Account From The Promotion And Bonus',
};

/**
 * The short status a held signup shows in its row on the owner board, so it
 * never wraps on a phone. The full reason is printed on the reason line inside
 * the same plate; KINGFISH_SIGNUP_BONUS_STATE keeps the long label.
 */
export const SIGNUP_BONUS_HELD_SIGNAL: Record<string, string> = {
  existing_player: 'Held',
  review_denied: 'Denied',
  approved_by_owner: 'Approved',
};

/** Why the signup bonus holds a new account as an existing player (owner board). */
export const SIGNUP_BONUS_EXISTING_REASON: Record<string, string> = {
  older_account_on_this_device: 'Same Device As An Older Account',
  older_account_on_this_phone: 'Same Phone Number As An Older Account',
  same_network_as_older_account: 'Same Network As An Older Account',
};

/**
 * What the owner reads after ruling on a held signup: the review's own refusals,
 * and the signup door's answer after an approval.
 */
export const SIGNUP_BONUS_REVIEW_ANSWER: Record<string, string> = {
  not_allowed: 'Only The Club Owner Or The Union Owner Can Review A Signup.',
  invalid_request: 'The Review Could Not Be Saved. Try Again.',
  invalid_user: 'This Player Could Not Be Found.',
  frozen: 'The Platform Is In A Maintenance Break. Try Again In A Few Minutes.',
  outside_the_law: 'This Account Is Older Than The Promotion And Cannot Be Approved.',
  already_paid: 'This Player Has Already Been Paid.',
  not_held: 'This Signup Is Not Held For Review.',
  granted: 'Approved. 25 Chips Paid.',
  already_claimed: 'Approved. This Player Has Already Been Paid.',
  waiting_for_club_join: 'Approved. The 25 Chips Pay When The Club Join Completes.',
  not_a_member_yet: 'Approved. The 25 Chips Pay When The Player Joins A Union Club.',
  phone_not_verified: 'Approved. The 25 Chips Pay When The Phone Number Is Verified.',
  email_not_verified: 'Approved. The 25 Chips Pay When The Email Is Verified.',
  signup_promo_device_required: 'Approved. The 25 Chips Pay When The Player Opens Club Arena.',
  signup_promo_phone_required: 'Approved. The 25 Chips Pay When The Phone Number Is Verified.',
  signup_promo_identity_used:
    'Approved, But This Phone Or Device Has Already Received Signup Chips On Another Account.',
  disburse_refused:
    'Approved, But The Payment Was Refused. It Is Asked Again When The Player Opens Club Arena.',
  door_failed:
    'Approved, But The Payment Could Not Be Asked. It Is Asked Again When The Player Opens Club Arena.',
};
