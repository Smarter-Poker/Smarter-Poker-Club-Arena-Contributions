/**
 * The words of the help page "What Is The Smarter HUD" (2026-12-06, wave 3 lane B). The stat sentences
 * come from the ONE shared map (hudStatExplanations.ts); this file only orders them and holds the page's
 * own paragraphs.
 */
import { HUD_STAT_EXPLANATIONS } from './hudStatExplanations';
import { hudStatLabel } from './playerHudText';

/** The order the page reads them in: the preflop numbers first, then after the flop, then Versus You. */
export const HUD_HELP_STAT_ORDER: readonly string[] = [
  'vpip',
  'pfr',
  'threeBet',
  'foldTo3Bet',
  'fourBet',
  'open',
  'limp',
  'coldCall',
  'blindFoldToRaise',
  'foldBbToRaise',
  'shove',
  'callShove',
  'restealShove',
  'af',
  'cbetFlop',
  'barrelTurn',
  'barrelRiver',
  'foldToCbetFlop',
  'callCbetFlop',
  'raiseCbetFlop',
  'wtsd',
  'wsd',
  'vsHands',
  'vsThreeBet',
  'vsFoldTo3Bet',
  'vsCbet',
  'vsFoldToCbet',
  'vsShowdownWon',
  'vsShowdownLost',
];

/** Every stat the map explains, in page order; a stat added to the map later still appears, at the end. */
export function hudHelpStats(): Array<{ id: string; label: string; line: string }> {
  const ids = [
    ...HUD_HELP_STAT_ORDER.filter((id) => id in HUD_STAT_EXPLANATIONS),
    ...Object.keys(HUD_STAT_EXPLANATIONS).filter((id) => !HUD_HELP_STAT_ORDER.includes(id)),
  ];
  return ids.map((id) => ({
    id,
    label: hudStatLabel({ id, label: id }),
    line: HUD_STAT_EXPLANATIONS[id],
  }));
}

export const HUD_HELP_SECTIONS = {
  what: 'Each Opponent’s Hand Count And Stats Come From Completed Hands The HUD Recorded While You Were Both Dealt Into This Game. Folding Still Counts. Sitting Out Or Watching Does Not. NEW Means You Have Fewer Than 100 Recorded Hands Together Or Too Little Evidence To Classify This Opponent. A Dash Means There Are Too Few Recorded Opportunities To Show That Percentage.',
  who: 'Your Numbers Are Shown Only To Players Seated With You At The Same Table Who Have The HUD. Spectators, Observers, Replays And Pages Away From The Table Never Show Anyone Else Your Numbers.',
  mine: 'Your Own Stats Are Always Free For Everyone, With Or Without VIP. Open My Stats From The HUD Key, Or Player Stats From The Menu.',
  notes:
    'Notes And Tags You Write On A Player Are Private. Only You Can See Them, And The Player Is Never Told.',
  hide: 'Tap Hide HUD Above The HUD Key To Hide Every Seat Number In One Tap, And Show HUD To Bring Them Back. When A Hand Is Shown, Every HUD Box Disappears Until The Shown Cards Clear. While You Are Live On Smarter.Poker The HUD Hides Itself, So Your Viewers Never See It. A Club Can Also Switch The HUD Off For Its Tables And Tournaments.',
} as const;
