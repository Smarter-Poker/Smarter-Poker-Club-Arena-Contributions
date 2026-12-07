/**
 * THE SMARTER HUD: one plain sentence per statistic, keyed by the stable stat id (2026-12-06, wave 3).
 *
 * The ONE place these sentences live. Three readers share it: the chrome "?" in the player sheet
 * (playerHudText.hudExplain), tap-to-explain on a number, and the help page "What Is The Smarter HUD".
 * Change a sentence here and every one of them changes with it.
 *
 * Rates only, never advice: each sentence says what a player HAS DONE, never what the reader should do.
 * Title Case, no em dash (CLAUDE.md section 5 rule 7), no dollar sign.
 */
export const HUD_STAT_EXPLANATIONS: Readonly<Record<string, string>> = {
  vpip: 'How Often This Player Chooses To Put Chips In The Pot Before The Flop.',
  pfr: 'How Often This Player Raises Before The Flop.',
  threeBet:
    'How Often This Player Raises Again After Someone Else Has Already Raised Before The Flop.',
  foldTo3Bet: 'How Often This Player Folds After Their Raise Is Raised Again Before The Flop.',
  fourBet: 'How Often This Player Raises Once More After Facing A Second Raise Before The Flop.',
  open: 'How Often This Player Makes The First Raise When Nobody Has Entered The Pot.',
  limp: 'How Often This Player Just Calls The Big Blind To Enter The Pot.',
  coldCall: 'How Often This Player Calls A Raise Without Having Put Chips In Yet.',
  blindFoldToRaise: 'How Often This Player Folds A Blind When Someone Raises.',
  af: 'The Share Of Moves After The Flop That Are Bets Or Raises Instead Of Calls.',
  cbetFlop: 'How Often This Player Bets The Flop After Being The Last To Raise Before It.',
  barrelTurn: 'How Often This Player Bets The Turn After Also Betting The Flop.',
  barrelRiver: 'How Often This Player Bets The River After Also Betting The Turn.',
  foldToCbetFlop: 'How Often This Player Folds When The Raiser Bets The Flop.',
  callCbetFlop: 'How Often This Player Calls When The Raiser Bets The Flop.',
  raiseCbetFlop: 'How Often This Player Raises When The Raiser Bets The Flop.',
  wtsd: 'How Often This Player Reaches A Showdown After Seeing The Flop.',
  wsd: 'How Often This Player Wins When The Hand Reaches A Showdown.',
  shove: 'How Often This Player Moves All In As The First Raise Before The Flop.',
  callShove: 'How Often This Player Calls When Someone Else Has Moved All In Before The Flop.',
  restealShove: "How Often This Player Moves All In Over Someone Else's Raise Before The Flop.",
  foldBbToRaise: 'How Often This Player Folds The Big Blind When Someone Raises.',
  vsHands: 'How Many Hands You And This Player Have Been Dealt Into Together.',
  vsThreeBet: 'How Often This Player Raises Again After You Make The First Raise.',
  vsFoldTo3Bet: 'How Often This Player Folds When You Raise Their Raise Before The Flop.',
  vsCbet: 'How Often This Player Bets The Flop Into You After Raising Before It.',
  vsFoldToCbet: 'How Often This Player Folds The Flop When You Bet After Raising Before It.',
  vsShowdownWon: 'How Often This Player Won When The Two Of You Reached A Showdown.',
  vsShowdownLost: 'How Often This Player Lost When The Two Of You Reached A Showdown.',
};

/** The sentence for one stat id, or null when this map has not met it. */
export function hudStatExplanation(id: string): string | null {
  return Object.prototype.hasOwnProperty.call(HUD_STAT_EXPLANATIONS, id) ? HUD_STAT_EXPLANATIONS[id] : null;
}
