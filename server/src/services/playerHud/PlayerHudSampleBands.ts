/**
 * THE SMARTER HUD: SAMPLE BANDS (2026-12-06, wave 3 lane A). Contract rule 6 (PlayerHudContract.ts).
 *
 * The one place an opponent's count leaves the engine. Every packet /hud/table and /hud/player send passes through
 * playerHudShownTablePacket or playerHudShownPlayerPacket just before it is written (handlers/playerHud.ts), and they
 * clamp:
 *   - every `hands` to PLAYER_HUD_HANDS_SHOWN_CAP (500);
 *   - every statistic's `n` to PLAYER_HUD_SAMPLE_SHOWN_CAP (200);
 *   - and the same in the wave 3 blocks of the popup: By Position (every rate's `n`) and Today (its `hands` and every
 *     rate's `n`).
 * The same formula for every seat: nothing here can tell one account from another, and there is no input that could.
 * /hud/me (the viewer's own profile) is not banded: his own counts tell him nothing about another seat, and his own
 * leak rules need the true numbers. Everything else is copied unchanged, so a rate, a tone, a trend and the
 * confidence meter (all made from the full sample by the builders, before this runs) say exactly what they said.
 *
 * Why at the edge and not in the builders: the builders read their own counts back (a format figure taking over
 * from the lifetime one keeps the larger sample, a popup group keeps only statistics with evidence), so a band
 * applied inside them would change what they compute. Applied here it changes only what is printed.
 */
import {
  PLAYER_HUD_HANDS_SHOWN_CAP,
  PLAYER_HUD_SAMPLE_SHOWN_CAP,
  type PlayerHudGroup,
  type PlayerHudPlayerPacket,
  type PlayerHudPositionRow,
  type PlayerHudRate,
  type PlayerHudToday,
  type PlayerHudSeat,
  type PlayerHudStat,
  type PlayerHudTablePacket,
} from './PlayerHudContract.js';

const band = (value: number, cap: number): number =>
  Number.isFinite(value) ? Math.min(cap, Math.max(0, Math.round(value))) : 0;

/** A lifetime hand count as a client may see it. */
export function playerHudShownHands(hands: number): number {
  return band(hands, PLAYER_HUD_HANDS_SHOWN_CAP);
}

/** A statistic's sample as a client may see it. */
export function playerHudShownSample(n: number): number {
  return band(n, PLAYER_HUD_SAMPLE_SHOWN_CAP);
}

export function playerHudShownStat(stat: PlayerHudStat): PlayerHudStat {
  // Empty optional population comparisons carry no information in a shared-hand packet.
  return { ...stat, n: playerHudShownSample(stat.n), mid: stat.mid ?? undefined };
}

export function playerHudShownSeat(seat: PlayerHudSeat): PlayerHudSeat {
  return {
    ...seat,
    hands: playerHudShownHands(seat.hands),
    plate: seat.plate.map(playerHudShownStat),
  };
}

export function playerHudShownGroup(group: PlayerHudGroup): PlayerHudGroup {
  return { ...group, stats: group.stats.map(playerHudShownStat) };
}

export function playerHudShownTablePacket(packet: PlayerHudTablePacket): PlayerHudTablePacket {
  const seats: Record<string, PlayerHudSeat> = {};
  for (const [key, seat] of Object.entries(packet.seats)) seats[key] = playerHudShownSeat(seat);
  return { ...packet, seats };
}

export function playerHudShownRate(rate: PlayerHudRate): PlayerHudRate {
  return { ...rate, n: playerHudShownSample(rate.n) };
}

export function playerHudShownPositionRow(row: PlayerHudPositionRow): PlayerHudPositionRow {
  return {
    ...row,
    vpip: playerHudShownRate(row.vpip),
    pfr: playerHudShownRate(row.pfr),
    threeBet: playerHudShownRate(row.threeBet),
  };
}

export function playerHudShownToday(today: PlayerHudToday): PlayerHudToday {
  return {
    ...today,
    hands: playerHudShownHands(today.hands),
    vpip: playerHudShownRate(today.vpip),
    pfr: playerHudShownRate(today.pfr),
    threeBet: playerHudShownRate(today.threeBet),
    wtsd: playerHudShownRate(today.wtsd),
  };
}

export function playerHudShownPlayerPacket(packet: PlayerHudPlayerPacket): PlayerHudPlayerPacket {
  const shown: PlayerHudPlayerPacket = {
    ...packet,
    hands: playerHudShownHands(packet.hands),
    groups: packet.groups.map(playerHudShownGroup),
  };
  if (packet.byPosition) shown.byPosition = packet.byPosition.map(playerHudShownPositionRow);
  if (packet.today) shown.today = playerHudShownToday(packet.today);
  return shown;
}
