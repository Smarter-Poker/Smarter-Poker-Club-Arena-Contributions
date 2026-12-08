/**
 * THE GAME MODES AN OPTION'S EVIDENCE IS MET FOR (PLO lead-16 worker holdem-regrade, 2026-12-08).
 *
 * WHY. An option switch row is global: a Hold'em option that is on is on in cash games and in tournaments alike.
 * Two options were switched on with one verdict ("Evidence MET for NLH") although their grade had read one mode
 * only, or had pooled both (docs/horse-root-causes.d/an-option-was-regraded-by-nobody-after-its-code-changed.md).
 * This table is the one place a Hold'em option's verdict is recorded PER MODE in source, and the option's own read
 * site asks it: in a mode that is not MET the option decides exactly as if it were off.
 *
 * THE LAW (anOptionActsOnlyInAModeItsEvidenceIsMetFor.law.test.ts) holds every row equal to the option's authority
 * doc: `docs/horse-option-authority.d/<option>.md` must carry the line
 *   `- Mode evidence: NLH cash <MET|NOT MET>; NLH tournament <MET|NOT MET>`
 * with the same two verdicts, and the engine's own HorseLogic.decide must give the option-off decision in a mode
 * that is NOT MET. A verdict is changed here only together with a grade recorded in that doc.
 *
 * Nothing here is a strategy rule, a threshold or a runtime setting. It only narrows where an option is on. An
 * option with no row is not limited by this table.
 */
export type HorseOptionMode = 'cash' | 'tournament';
export type HorseOptionModeVerdict = 'MET' | 'NOT MET';

export const HORSE_OPTION_MODE_EVIDENCE: Readonly<
  Record<string, Readonly<Record<HorseOptionMode, HorseOptionModeVerdict>>>
> = Object.freeze({
  // Re-graded 2026-12-08 (BARS-REGRADE.md sha256 8b851e8d...): cash 79 in-scope real nodes (bar 100), tournament
  // fails its determinism bar as written and has 77 nodes at the option's depth. Neither mode is met.
  holdemPremiumFourBetIsOneSize: Object.freeze({ cash: 'NOT MET', tournament: 'NOT MET' }),
  // Re-graded 2026-12-08 on main 8e754ed18220: people-only changed decisions cash 6, tournament 17 (bar 20 per
  // mode). Neither mode is met alone; pooled n 23 is reported in the doc and is not a per-mode verdict.
  horseSlowplayIsPriced: Object.freeze({ cash: 'NOT MET', tournament: 'NOT MET' }),
});

/** True when `option` may act in this mode: it has no row here, or its evidence for the mode is MET. */
export function horseOptionActsInMode(option: string, tournament: boolean): boolean {
  const row = HORSE_OPTION_MODE_EVIDENCE[option];
  if (!row) return true;
  return row[tournament ? 'tournament' : 'cash'] === 'MET';
}
