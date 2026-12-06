/**
 * THE SMARTER HUD: every word and figure a player reads (2026-12-03).
 *
 * Rates only, never advice (brief rule 3): each line below says what a player HAS DONE, never what the
 * reader should do about it. One plain sentence per statistic, for the chrome "?" in the sheet.
 * Popup text is Title Case and carries no em dash (CLAUDE.md section 5 rule 7).
 */
import type { PlayerHudGroup, PlayerHudStat, PlayerHudTone } from './playerHudTypes';

/** A rate keeps one decimal (owner ruling 2026-09-13); no evidence and no prior prints two hyphens. */
export function hudRate(pct: number | null | undefined): string {
  return typeof pct === 'number' && Number.isFinite(pct) ? pct.toFixed(1) : '--';
}

/**
 * The seat plate prints a rate as a whole number, so it reads at arm's length on a phone (owner order
 * 2026-12-03: "keep the UI as simple and easy to use and follow as possible"). The sheet the plate opens
 * keeps the decimal; the plate is the glance, the sheet is the figure.
 */
export function hudWhole(pct: number | null | undefined): string {
  return typeof pct === 'number' && Number.isFinite(pct) ? String(Math.round(pct)) : '--';
}

/** Whole counts with separators, never abbreviated. */
export function hudCount(n: number | null | undefined): string {
  return typeof n === 'number' && Number.isFinite(n)
    ? Math.max(0, Math.round(n)).toLocaleString('en-US')
    : '0';
}

export const HUD_SAMPLE_WORDS = [
  'No Hands Yet',
  'Thin Sample',
  'Fair Sample',
  'Solid Sample',
] as const;

export function hudSampleWord(confidence: number): string {
  return HUD_SAMPLE_WORDS[Math.min(3, Math.max(0, Math.round(confidence)))] ?? HUD_SAMPLE_WORDS[0];
}

/**
 * THE THREE TONES. The colour of a printed number is decided by hudStatRanges.ts (2026-12-05): a fixed range
 * for the main statistics, the engine's tone against players of the same game for the rest, and no colour
 * for a thin sample. Colour is never the only signal: each tone also has its own shape, weight and word.
 *
 *   low   blue    #5cc8ff   a triangle pointing down   "Low" (or the range's word, e.g. "Tight")
 *   mid   silver  #e4edf7   a diamond                  "Typical" (or e.g. "Normal")
 *   high  orange  #ff9d3c   a triangle pointing up     "High" (or e.g. "Loose")
 *
 * Blue against orange stays apart under every common colour vision deficiency, and neither is red or green,
 * because a tone is a position and never a verdict. These words are for stats outside the range table.
 */
export const HUD_TONE_WORDS: Record<PlayerHudTone, string> = {
  low: 'Low',
  mid: 'Typical',
  high: 'High',
};

export function hudToneWord(tone: PlayerHudTone | null | undefined): string {
  return tone ? HUD_TONE_WORDS[tone] : '';
}

export function hudTrendWord(trend: PlayerHudStat['trend']): string {
  return trend === 'up' ? 'Up This Week' : trend === 'down' ? 'Down This Week' : '';
}

/**
 * THE CLIENT OWNS ITS WORDING. Every statistic this file knows is named here by its stable id, whatever
 * label the engine sent with it: Title Case, no em dash, and never a dollar sign (the repo forbids the
 * sign in anything a player reads, scripts/ci/check-ui-text.mjs, and one engine label carried it).
 * A statistic this file has not met prints the engine's own label.
 */
const STAT_LABEL: Record<string, string> = {
  vpip: 'VPIP',
  pfr: 'PFR',
  threeBet: '3-Bet',
  foldTo3Bet: 'Fold To 3-Bet',
  fourBet: '4-Bet',
  open: 'Open Raise',
  limp: 'Limp',
  coldCall: 'Cold Call',
  blindFoldToRaise: 'Blind Fold To Raise',
  af: 'Aggression',
  cbetFlop: 'Flop C-Bet',
  barrelTurn: 'Turn Barrel',
  barrelRiver: 'River Barrel',
  foldToCbetFlop: 'Fold To C-Bet',
  callCbetFlop: 'Call C-Bet',
  raiseCbetFlop: 'Raise C-Bet',
  wtsd: 'Went To Showdown',
  wsd: 'Won At SD',
  shove: 'Open Shove',
  callShove: 'Call A Shove',
  restealShove: 'Resteal Shove',
  foldBbToRaise: 'Big Blind Fold To Raise',
  vsHands: 'Hands Together',
  vsThreeBet: '3-Bet Your Open',
  vsFoldTo3Bet: 'Fold To Your 3-Bet',
  vsCbet: 'C-Bet Into You',
  vsFoldToCbet: 'Fold To Your C-Bet',
  vsShowdownWon: 'Showdowns Won Against You',
  vsShowdownLost: 'Showdowns Lost Against You',
};

/** The short name the seat plate prints beside a number: four or five letters at most. */
const PLATE_LABEL: Record<string, string> = {
  vpip: 'VPIP',
  pfr: 'PFR',
  threeBet: '3Bet',
  af: 'Agg',
  wtsd: 'WTSD',
  wsd: 'WSD',
  shove: 'Shove',
  cbetFlop: 'CBet',
  foldTo3Bet: 'F3B',
};

/** A label a player may read: the dollar sign and the em dash never reach the screen. */
function cleanLabel(label: string): string {
  return label
    .replace(/\$/g, '')
    .replace(/\u2014/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The name of a statistic in the sheet and the "?" panel. */
export function hudStatLabel(stat: Pick<PlayerHudStat, 'id' | 'label'>): string {
  return STAT_LABEL[stat.id] ?? cleanLabel(stat.label);
}

/** The short name of a statistic on the seat plate. */
export function hudPlateLabel(stat: Pick<PlayerHudStat, 'id' | 'label'>): string {
  return PLATE_LABEL[stat.id] ?? cleanLabel(stat.label);
}

/** A statistic the engine sends as a count and not a rate (its `pct` is null and its `n` is the count). */
export function hudIsCount(stat: Pick<PlayerHudStat, 'id'>): boolean {
  return stat.id === 'vsHands';
}

const GROUP_LABEL: Record<string, string> = {
  preflop: 'Preflop',
  position: 'Position',
  shortStack: 'Short Stack',
  postflop: 'Postflop',
  showdown: 'Showdown',
  versusYou: 'Versus You',
};

/** The title of a group of statistics in the sheet. */
export function hudGroupLabel(group: Pick<PlayerHudGroup, 'id' | 'label'>): string {
  return GROUP_LABEL[group.id] ?? cleanLabel(group.label);
}

/** "Typical 24.0%": the population middle a rate was judged against; nothing when the engine sent none. */
export function hudTypicalLine(mid: number | null | undefined): string {
  return typeof mid === 'number' && Number.isFinite(mid) ? `Typical ${mid.toFixed(1)}%` : '';
}

const EXPLAIN: Record<string, string> = {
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

/** One plain sentence for a statistic; a statistic this file has not met gets the general sentence. */
export function hudExplain(stat: Pick<PlayerHudStat, 'id' | 'label'>): string {
  return (
    EXPLAIN[stat.id] ??
    `How Often This Player Did This When They Had The Chance: ${hudStatLabel(stat)}.`
  );
}

export const HUD_HELP_INTRO =
  'Every Number Is A Percentage Of The Times This Player Had The Chance. Chances Is How Many Times That Was. More Chances Means A Steadier Number.';

export const HUD_HELP_TONES =
  'A Down Arrow In Blue Is The Low End, A Diamond In Silver Is Normal And An Up Arrow In Orange Is The High End, And Both Ends Print In Bold. VPIP, PFR, 3-Bet, Fold To 3-Bet, Flop C-Bet, Fold To C-Bet And Went To Showdown Use Fixed Ranges, Such As Tight, Normal And Loose; Other Numbers Are Compared With Players Of The Same Game. A Number With Too Few Chances Has No Colour Yet. Where A Typical Figure Is Printed, It Is The Middle For Those Players.';

export const HUD_HELP_PLATE =
  'The Plate On Each Seat Shows The First Numbers From The Preflop Tab As Whole Numbers. The Three Lights Under Them Show How Large The Sample Is.';

/** The one-time line under the table key, the first time an entitled viewer sees plates on this device. */
export const HUD_FIRST_HINT = "Tap A Player's Numbers For More";

/** The panel the locked key opens: what the feature is, with no price (the membership sheet carries it). */
export const HUD_LOCKED_LINE =
  'The Smarter HUD Shows How Each Player At Your Table Has Played, Right On Their Seat. It Is Included With VIP.';
export const HUD_LOCKED_MINE = 'Your Own Numbers Are Free For Everyone.';

/** The entitled key's panel. */
export const HUD_PANEL_LINE = 'Numbers On Each Seat Show How That Player Has Played.';

/** The plate picker's one line: what to do, how many, and what a phone shows. */
export function hudPlatePickerLine(group: 'cash' | 'tournament'): string {
  return `Pick Up To Four For ${group === 'cash' ? 'Cash Games' : 'Tournaments'}. A Phone Shows The First Two, In The Order You Pick.`;
}

/** The words on the table key of a viewer on the first-session trial. */
export function hudTrialLine(handsLeft: number): string {
  // The engine may answer access 'trial' with 0 left: the trial still covers the hand in play.
  if (handsLeft <= 0) return 'Trial: Last Hand';
  return `Trial: ${handsLeft.toLocaleString('en-US')} ${handsLeft === 1 ? 'Hand' : 'Hands'} Left`;
}
