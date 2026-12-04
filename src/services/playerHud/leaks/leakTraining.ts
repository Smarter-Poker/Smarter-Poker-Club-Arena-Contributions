/**
 * LEAK TO TRAINING (2026-12-03, lane STUDY of the Smarter HUD build).
 *
 * Each leak opens the best training page that EXISTS. Training lives in the World Hub (a different
 * application from this one), so a destination here is a `/hub/...` path, and the only paths allowed are ones
 * this repository already links to from shipped code. tests/unit/playerHudLeaks.test.ts reads the `witness`
 * file of every destination and fails if the path is no longer in it, so a link cannot be invented or rot.
 *
 * Where no drill matches a leak the link goes to the general training hub. Those gaps are listed in
 * docs/player-hud/LEAKS.md for the owner; they are not papered over with a guessed address.
 */
import type { LeakId } from './detectLeaks';

export interface TrainingDestination {
  /** World Hub path. Never Club Arena itself. */
  path: string;
  /** The page's name, for the key's accessible label. */
  label: string;
  /** A shipped source file in this repository that already links to `path`. */
  witness: string;
}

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
];

export const LEAK_TRAINING: Readonly<Record<LeakId, TrainingDestination>> = {
  vpipHigh: TRAINING_PREFLOP_CHARTS,
  passivePreflop: TRAINING_PREFLOP_CHARTS,
  foldToThreeBetHigh: TRAINING_PREFLOP_CHARTS,
  threeBetLow: TRAINING_PREFLOP_CHARTS,
  // No flop-defence, showdown or short-stack drill is linked from this repository: the general hub.
  foldToCbetHigh: TRAINING_HUB,
  showdownHigh: TRAINING_HUB,
  showdownLow: TRAINING_HUB,
  shortShoveLow: TRAINING_HUB,
};

/** The path a leak's key opens, tagged with where the player came from. */
export function trainingPathForLeak(id: LeakId): string {
  const destination = LEAK_TRAINING[id] ?? TRAINING_HUB;
  return `${destination.path}?source=club-arena-leaks&leak=${encodeURIComponent(id)}`;
}
