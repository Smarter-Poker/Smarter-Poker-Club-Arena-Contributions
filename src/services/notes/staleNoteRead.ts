/**
 * A NOTE'S READ AGAINST THE NUMBERS (2026-12-05).
 *
 * Owner list, "make notes smarter": flag a stale read. If a note is tagged Tight and the player's play
 * no longer matches, the note is marked as worth a second look.
 *
 * Source of the numbers: the Smarter HUD's in-depth packet for the opponent (the engine's lifetime
 * profile, one formula for every seat). Each stat already carries a tone, judged by the engine against
 * the population of the same game family and format. This file sets no thresholds of its own: a tag
 * disagrees with the numbers only when the stat it names sits at the OPPOSITE end of that range
 * (a "Tight" player whose VPIP tone is high). A rate in the middle never flags.
 *
 * It flags only on evidence: the sheet's sample confidence must be fair or better, the stat must have a
 * printed rate and at least PLAYER_HUD_RAW_RATE_MIN_N opportunities behind it. Nothing is written; the
 * player decides whether to change the note.
 *
 * Rule 3 of the HUD contract (no advice) holds: this describes what the player has done, never what to do.
 */
import type { PlayerHudGroup, PlayerHudStat, PlayerHudTone } from '../playerHud/playerHudTypes';

/** the engine prints a raw rate from 20 opportunities (PLAYER_HUD_RAW_RATE_MIN_N); a read is judged no sooner */
export const STALE_READ_MIN_OPPORTUNITIES = 20;
/** confidence 2 is "fair" on the HUD sample meter */
export const STALE_READ_MIN_CONFIDENCE = 2;

type Expectation = { stats: readonly string[]; expected: Exclude<PlayerHudTone, 'mid'> };

/**
 * What each tag says about the numbers. A tag with no line here (Shark, Bluffs, Value Heavy, Tilts Easy,
 * Tricky) is not a claim about a rate the HUD measures, so it is never judged.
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
  Station: [
    { stats: ['vpip'], expected: 'high' },
    { stats: ['af', 'pfr'], expected: 'low' },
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
const GENERAL_GROUPS = new Set(['preflop', 'postflop']);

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
      if (!(stat.n >= STALE_READ_MIN_OPPORTUNITIES)) continue;
      if (stat.tone !== 'low' && stat.tone !== 'high') continue;
      if (stat.tone === expectation.expected) continue;
      out.push({
        tag,
        statId,
        label: stat.label,
        pct: stat.pct,
        n: stat.n,
        expected: expectation.expected,
        tone: stat.tone,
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
  return `Tagged ${read.tag}, But ${read.label} Reads ${level} At ${pct}% Over ${read.n.toLocaleString()} Chances`;
}
