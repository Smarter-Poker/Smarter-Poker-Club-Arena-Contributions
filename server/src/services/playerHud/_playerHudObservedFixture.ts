/** Synthetic directed-pair evidence for tests that exercise every field of a served packet. */
import type { PlayerHudDeps } from '../../handlers/playerHud.js';
import type { OpponentHudProfile } from '../../engine/opponentHud/OpponentHudProfile.js';
import { emptyObservedProfile } from './PlayerHudObserved.js';
import { playerHudFormatGroup, playerHudFormatCounterKeys } from './PlayerHudFormatProfile.js';
import {
  playerHudChicagoDay,
  PLAYER_HUD_POSITION_KEYS,
  PLAYER_HUD_TODAY_STATS,
} from './PlayerHudPositionToday.js';
import { PLAYER_HUD_VERSUS_KEYS } from './PlayerHudVersusProfile.js';

export function observedPacketFixture(
  hands: number,
  at: number,
  sample: (user: string) => OpponentHudProfile
): NonNullable<PlayerHudDeps['formats']['observedProfile']> {
  return (viewer, opponent, family, format) => {
    const p = emptyObservedProfile({
      viewer,
      opponent,
      family,
      format: playerHudFormatGroup(format),
    });
    p.hands = hands;
    const base = sample(opponent);
    for (const [id, count] of Object.entries(base.life)) p.c['s:' + id] = count;
    for (const [id, count] of Object.entries(base.xc ?? {})) p.c['x:' + id] = [count, count];
    for (const id of playerHudFormatCounterKeys(p.format))
      p.c['f:' + id] = [hands, Math.round(hands * 0.4)];
    for (const id of PLAYER_HUD_VERSUS_KEYS) p.c['v:' + id] = [hands, Math.round(hands * 0.4)];
    for (const id of PLAYER_HUD_POSITION_KEYS) p.c['p:' + id] = [hands, Math.round(hands * 0.3)];
    const day = 'd:' + playerHudChicagoDay(at) + ':';
    p.c[day + 'hands'] = [hands, hands];
    for (const id of PLAYER_HUD_TODAY_STATS) p.c[day + id] = [hands, Math.round(hands * 0.3)];
    return p;
  };
}
