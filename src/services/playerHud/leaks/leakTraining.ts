/**
 * LEAK TO TRAINING (2026-12-03, lane STUDY of the Smarter HUD build).
 *
 * Each leak opens the best training page that EXISTS. Training lives in the World Hub (a different
 * application from this one), so a destination here is a `/hub/...` path, and the only paths allowed are ones
 * this repository already links to from shipped code. tests/unit/playerHudLeaks.test.ts reads the `witness`
 * file of every destination and fails if the path is no longer in it, so a link cannot be invented or rot.
 *
 * A second kind of destination is a World Hub training GAME, `/hub/training/play/<gameId>`. No file in this
 * repository links to a game, so a game carries the World Hub source that defines its id instead of a witness
 * here (`TRAINING_LIBRARY.js`); each was read from World Hub main and opened live on 2026-12-05 (LEAKS.md).
 * Where no drill matches a leak the link goes to the closest verified page; gaps are listed in LEAKS.md.
 */
import type { LeakId } from './detectLeaks';

export interface TrainingDestination {
  /** World Hub path. Never Club Arena itself. */
  path: string;
  /** The page's name, for the key's accessible label. */
  label: string;
  /** A shipped source file in this repository that already links to `path`. */
  witness?: string;
  /** A World Hub training game: its id in the World Hub's `src/data/TRAINING_LIBRARY.js`. */
  worldHubGameId?: string;
}

/** The World Hub file that defines every training game id (Smarter-Poker-World-Hub). */
export const WORLD_HUB_GAME_SOURCE = 'src/data/TRAINING_LIBRARY.js';

function worldHubGame(gameId: string, label: string): TrainingDestination {
  return { path: `/hub/training/play/${gameId}`, label, worldHubGameId: gameId };
}

/** Facing bets across streets (World Hub "Defense Matrix"). */
export const TRAINING_DEFENSE_MATRIX = worldHubGame('cash-003', 'Defense Matrix');
/** How often a range must defend (World Hub "MDF Defender"). */
export const TRAINING_MDF_DEFENDER = worldHubGame('adv-012', 'MDF Defender');
/** Which river calls are good ones (World Hub "Bluff Catcher"). */
export const TRAINING_BLUFF_CATCHER = worldHubGame('bluff-catcher', 'Bluff Catcher');
/** Shove or fold with a short stack (World Hub "Push/Fold Mastery"). */
export const TRAINING_PUSH_FOLD = worldHubGame('mtt-001', 'Push/Fold Mastery');
/** Playing pots that were reraised before the flop (World Hub "3-Bet Pots", 2026-12-05). */
export const TRAINING_THREE_BET_POTS = worldHubGame('cash-007', '3-Bet Pots');

export const TRAINING_HUB: TrainingDestination = {
  path: '/hub/training',
  label: 'Training',
  witness: 'src/pages/DiamondEarnPage.tsx',
};

export const TRAINING_PREFLOP_CHARTS: TrainingDestination = {
  path: '/hub/training/preflop-charts',
  label: 'Preflop Charts',
  witness: 'src/pages/DiamondEarnPage.tsx',
};

/** Every destination a leak may open. */
export const TRAINING_DESTINATIONS: readonly TrainingDestination[] = [
  TRAINING_HUB,
  TRAINING_PREFLOP_CHARTS,
  TRAINING_DEFENSE_MATRIX,
  TRAINING_MDF_DEFENDER,
  TRAINING_BLUFF_CATCHER,
  TRAINING_PUSH_FOLD,
  TRAINING_THREE_BET_POTS,
];

export const LEAK_TRAINING: Readonly<Record<LeakId, TrainingDestination>> = {
  vpipHigh: TRAINING_PREFLOP_CHARTS,
  passivePreflop: TRAINING_PREFLOP_CHARTS,
  foldToThreeBetHigh: TRAINING_THREE_BET_POTS,
  threeBetLow: TRAINING_THREE_BET_POTS,
  foldToCbetHigh: TRAINING_DEFENSE_MATRIX,
  showdownHigh: TRAINING_BLUFF_CATCHER,
  showdownLow: TRAINING_MDF_DEFENDER,
  shortShoveLow: TRAINING_PUSH_FOLD,
};

/** The path a leak's key opens, tagged with where the player came from. */
export function trainingPathForLeak(id: LeakId): string {
  const destination = LEAK_TRAINING[id] ?? TRAINING_HUB;
  return `${destination.path}?source=club-arena-leaks&leak=${encodeURIComponent(id)}`;
}
