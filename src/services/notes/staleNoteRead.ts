/**
 * A NOTE'S READ AGAINST THE NUMBERS (2026-12-05).
 *
 * Owner list, "make notes smarter": flag a stale read. If a note is tagged Tight and the player's play
 * no longer matches, the note is marked as worth a second look.
 *
 * Source of the numbers: the Smarter HUD's in-depth packet for the opponent (the engine's lifetime
 * profile, one formula for every seat), banded by the ONE shared range table in hudStatRanges.ts so a
 * stat tile and this banner can never disagree at a boundary or on a format-only packet where the
 * engine carries no population tone. A tag disagrees with the numbers only when the stat it names sits
 * at the OPPOSITE end of that band (a "Tight" player whose VPIP band is high). A rate in the middle or
 * with a thin sample never flags. Nothing is written; the player decides whether to change the note.
 *
 * Rule 3 of the HUD contract (no advice) holds: this describes what the player has done, never what to do.
 */
import type { PlayerHudGroup, PlayerHudStat, PlayerHudTone } from '../playerHud/playerHudTypes';
import { HUD_RANGE_DEFAULT_MIN_N, hudStatBand } from '../playerHud/hudStatRanges';
import { hudStatLabel } from '../playerHud/playerHudText';

/** Minimum opportunities for statistics outside HUD_STAT_RANGES (ranged statistics use their own minN). */
export const STALE_READ_MIN_OPPORTUNITIES = HUD_RANGE_DEFAULT_MIN_N;
/** confidence 2 is "fair" on the HUD sample meter */
export const STALE_READ_MIN_CONFIDENCE = 2;

type Expectation = { stats: readonly string[]; expected: Exclude<PlayerHudTone, 'mid'> };

/**
 * What each tag says about the numbers. A tag with no line here (Shark, Bluffs, Bluffs Rivers, Value Heavy, Tilts Easy,
 * Tilts, Tricky) is not a claim about a rate the HUD measures, so it is never judged.
 * `stats` lists the stat ids in order of preference: the first one the packet carries is used.
 */
export const TAG_EXPECTATIONS: Readonly<Record<string, readonly Expectation[]>> = {
  Tight: [{ stats: ['vpip'], expected: 'low' }],
  Nit: [{ stats: ['vpip'], expected: 'low' }],
  Rock: [{ stats: ['vpip'], expected: 'low' }],
  Loose: [{ stats: ['vpip'], expected: 'high' }],
  Fish: [{ stats: ['vpip'], expected: 'high' }],
  Whale: [{ stats: ['vpip'], expected: 'high' }],
  Gambler: [{ stats: ['vpip'], expected: 'high' }],
  // The Smarter HUD quick tag (hudNoteTags.ts): the same read as Station.
  'Calls Too Much': [
    { stats: ['vpip'], expected: 'high' },
    { stats: ['af', 'pfr'], expected: 'low' },
    { stats: ['foldToCbetFlop'], expected: 'low' },
    { stats: ['wtsd'], expected: 'high' },
  ],
  Station: [
    { stats: ['vpip'], expected: 'high' },
    { stats: ['af', 'pfr'], expected: 'low' },
    { stats: ['foldToCbetFlop'], expected: 'low' },
    { stats: ['wtsd'], expected: 'high' },
  ],
  Aggressive: [{ stats: ['af', 'pfr'], expected: 'high' }],
  Passive: [{ stats: ['af', 'pfr'], expected: 'low' }],
  Maniac: [
    { stats: ['vpip'], expected: 'high' },
    { stats: ['af', 'pfr'], expected: 'high' },
  ],
  LAG: [
    { stats: ['vpip'], expected: 'high' },
    { stats: ['af', 'pfr'], expected: 'high' },
  ],
  TAG: [
    { stats: ['vpip'], expected: 'low' },
    { stats: ['af', 'pfr'], expected: 'high' },
  ],
};

/** groups whose stats describe the player in general (not one position, not only against the viewer) */
const GENERAL_GROUPS = new Set(['preflop', 'postflop', 'showdown']);

export interface StaleNoteRead {
  tag: string;
  statId: string;
  label: string;
  pct: number;
  n: number;
  expected: 'low' | 'high';
  tone: 'low' | 'high';
}

/** the first stat with each id across the general groups, in packet order */
export function generalStatsById(groups: readonly PlayerHudGroup[]): Map<string, PlayerHudStat> {
  const byId = new Map<string, PlayerHudStat>();
  for (const group of groups) {
    if (!GENERAL_GROUPS.has(group.id)) continue;
    for (const stat of group.stats) {
      if (!byId.has(stat.id)) byId.set(stat.id, stat);
    }
  }
  return byId;
}

/**
 * Every tag on the note that the numbers now contradict, one entry per tag (its first contradicted
 * expectation). Empty when the sample is too thin or nothing disagrees.
 */
export function staleNoteReads(
  tags: readonly string[],
  groups: readonly PlayerHudGroup[],
  confidence: number
): StaleNoteRead[] {
  if (!Number.isFinite(confidence) || confidence < STALE_READ_MIN_CONFIDENCE) return [];
  const stats = generalStatsById(groups);
  const out: StaleNoteRead[] = [];
  const seen = new Set<string>();
  for (const tag of tags) {
    if (seen.has(tag)) continue;
    seen.add(tag);
    for (const expectation of TAG_EXPECTATIONS[tag] ?? []) {
      const statId = expectation.stats.find((id) => stats.has(id));
      if (!statId) continue;
      const stat = stats.get(statId)!;
      if (stat.pct === null || !Number.isFinite(stat.pct)) continue;
      const band = hudStatBand(stat);
      if (band.tone !== 'low' && band.tone !== 'high') continue;
      if (band.tone === expectation.expected) continue;
      out.push({
        tag,
        statId,
        label: hudStatLabel(stat),
        pct: stat.pct,
        n: stat.n,
        expected: expectation.expected,
        tone: band.tone,
      });
      break;
    }
  }
  return out;
}

/** one plain line per contradicted tag, e.g. "Tagged Tight, But VPIP Reads High At 41% Over 230 Chances" */
export function staleNoteReadLine(read: StaleNoteRead): string {
  const pct = Number.isInteger(read.pct) ? String(read.pct) : read.pct.toFixed(1);
  const level = read.tone === 'high' ? 'High' : 'Low';
  return `Tagged ${read.tag}, But ${read.label} Reads ${level} At ${pct}% Over ${read.n.toLocaleString('en-US')} Chances`;
}
