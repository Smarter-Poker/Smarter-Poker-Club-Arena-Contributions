/**
 * THE WEEK IN YOUR LEAKS (2026-12-06, Smarter HUD wave 3).
 *
 * Pure. Input is the player's OWN packet (POST /hud/me), the same one the Leaks section reads. Each
 * statistic carries `trend`: whether the last seven days sit meaningfully above ('up') or below ('down')
 * the lifetime rate (server/src/services/playerHud/PlayerHudBuilder.ts, the recency layer), or null when
 * they do not differ by a meaningful margin. This file reads that seven-day signal for each leak
 * detectLeaks found and says which way the week moved it:
 *
 *   closer   this week the rate moved back towards typical (a high leak trending down, a low one up)
 *   further  this week the rate moved further from typical
 *   steady   this week looks like the lifetime rate
 *
 * The leaks themselves, their titles and their training links are detectLeaks' and leakTraining's own;
 * nothing new is judged here. Describes, never advises.
 */
import type { PlayerHudPlayerPacket, PlayerHudStat } from '../playerHudTypes';
import { detectLeaks, type Leak, type LeakReport } from './detectLeaks';

export type WeeklyLeakMove = 'closer' | 'further' | 'steady';

export interface WeeklyLeakRow {
  leak: Leak;
  move: WeeklyLeakMove;
}

export interface WeeklyLeakSummary {
  status: LeakReport['status'];
  hands: number;
  rows: WeeklyLeakRow[];
  closer: number;
  further: number;
  steady: number;
}

export const WEEKLY_MOVE_WORDS: Record<WeeklyLeakMove, string> = {
  closer: 'Closer To Typical This Week',
  further: 'Further From Typical This Week',
  steady: 'Steady This Week',
};

function trendOf(packet: PlayerHudPlayerPacket, statId: string): PlayerHudStat['trend'] {
  for (const group of packet.groups) {
    for (const stat of group.stats) if (stat.id === statId) return stat.trend ?? null;
  }
  return null;
}

export function weeklyLeakMove(
  direction: Leak['direction'],
  trend: PlayerHudStat['trend']
): WeeklyLeakMove {
  if (!trend) return 'steady';
  return (direction === 'high') === (trend === 'down') ? 'closer' : 'further';
}

export function weeklyLeakSummary(packet: PlayerHudPlayerPacket): WeeklyLeakSummary {
  const report = detectLeaks(packet);
  const rows = report.leaks.map((leak) => ({
    leak,
    move: weeklyLeakMove(leak.direction, trendOf(packet, leak.statId)),
  }));
  const count = (move: WeeklyLeakMove) => rows.filter((row) => row.move === move).length;
  return {
    status: report.status,
    hands: report.hands,
    rows,
    closer: count('closer'),
    further: count('further'),
    steady: count('steady'),
  };
}
