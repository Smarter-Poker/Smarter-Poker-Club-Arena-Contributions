/**
 * THE SMARTER HUD: THE ENGINE OPTION `playerVipHud` (2026-12-03). DEFAULT OFF.
 *
 * Since lane ENGINE-FIX the option is not a yes or no read from the engine's environment: it is the three-position
 * rollout of PlayerHudRollout.ts (0 off, 1 beta list only, 2 every entitled seated player), an engine runtime setting.
 * This file keeps the two names the earlier lanes and their tests use:
 *
 *   playerHudOptionOn()   the rollout is above 0 (someone may be served)
 *   setPlayerHudOptionForTest(true | false | null)   force rollout 2, force rollout 0, or return to the setting
 *
 * The environment variable PLAYER_VIP_HUD no longer turns anything on; its one meaning is the hard off described in
 * PlayerHudRollout.ts.
 */
import { PLAYER_HUD_OPTION } from './PlayerHudContract.js';
import {
  PLAYER_HUD_OPTION_ENV,
  playerHudRollout,
  setPlayerHudRolloutForTest,
} from './PlayerHudRollout.js';

export { PLAYER_HUD_OPTION_ENV };

/** Is the option `playerVipHud` on for anyone in this engine process (rollout 1 or 2). */
export function playerHudOptionOn(): boolean {
  return playerHudRollout() > 0;
}

/** Test hook: true forces rollout 2, false forces rollout 0, null returns to the runtime setting. */
export function setPlayerHudOptionForTest(on: boolean | null): void {
  setPlayerHudRolloutForTest(on === null ? null : on ? 2 : 0);
}

export { PLAYER_HUD_OPTION };
