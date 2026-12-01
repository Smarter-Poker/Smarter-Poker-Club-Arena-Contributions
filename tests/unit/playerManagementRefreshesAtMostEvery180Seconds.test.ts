/**
 * Dan, 2026-10-25: "STOP AUTO REFRESHING THE PLAYER MANAGEMENT PAGE. ONCE
 * EVERY 180 SECONDS IS FINE, NOTHING SOONER."
 *
 * Every automatic roster re-read (live record signals, membership events,
 * window focus, tab return) is scheduled through scheduleStructuralRefresh,
 * which waits until liveRosterRefreshPolicy.minIntervalMs after the last read.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../../src/hooks/useProfilePresence', () => ({
  useOnlineNow: (_id: string, loaded: boolean) => loaded,
}));

import { liveRosterRefreshPolicy } from '../../src/pages/ClubMembersPage';

const PAGE = readFileSync(resolve(__dirname, '../../src/pages/ClubMembersPage.tsx'), 'utf8');
// The floor itself is its own unit since 2026-12-01 (behaviour:
// tests/unit/rosterRefreshFloor.test.ts).
const FLOOR = readFileSync(resolve(__dirname, '../../src/lib/rosterRefreshFloor.ts'), 'utf8');

describe('Player Management refreshes itself at most once every 180 seconds', () => {
  it('sets the automatic refresh floor to 180 seconds', () => {
    expect(liveRosterRefreshPolicy.minIntervalMs).toBe(180_000);
  });

  it('routes every automatic re-read through the floor', () => {
    expect(PAGE).toMatch(/createRosterRefreshFloor\(\{\s*policy: liveRosterRefreshPolicy,/);
    expect(PAGE).toContain('refreshFloor.readStarted();');
    expect(FLOOR).toContain('policy.minIntervalMs - (now() - lastReadStartedAt)');
    // The floor is checked again when the timer fires (2026-12-01): a read
    // the operator started while it waited restarts it.
    expect(FLOOR).toMatch(
      /const remaining = untilFloor\(\);\s*if \(remaining > 0\) \{\s*timer = setTimeout\(fire, remaining\);/
    );
    // No polling timer re-reads the roster on its own clock.
    expect(PAGE).not.toMatch(/setInterval\(/);
    expect(FLOOR).not.toMatch(/setInterval\(/);
  });

  /* Dan 2026-11-29, "KEEPS RESETTING": a club-wide balance signal, the
     network return, a channel rejoin, a finished read and a day-boundary timer
     each found their own way around the floor. The whole class, by source:
     the roster is read directly from exactly three places, and every other
     path asks scheduleStructuralRefresh. Behaviour:
     tests/player-management-background-signals-wait-for-the-floor.law.test.tsx. */
  const block = (start: string, end: string) => {
    const from = PAGE.indexOf(start);
    expect(from, `block ${start}`).toBeGreaterThan(-1);
    const to = PAGE.indexOf(end, from);
    expect(to, `end of block ${start}`).toBeGreaterThan(from);
    return [from, to] as const;
  };
  const callsOf = (pattern: RegExp) => [...PAGE.matchAll(pattern)].map((match) => match.index!);

  it('reads the roster directly only from Refresh, the floored timer, a cut-short network read and a declined query change', () => {
    const allowed = [
      // The operator's Refresh / Retry Live Sync.
      block(
        'const refresh = useCallback(async () => {',
        '}, [resolvedClubId, searchSettlingRef]);'
      ),
      // What the one floored, coalesced, visible-only timer runs when due.
      block('refreshDueRef.current = () => {', '\n  };'),
      // A network return re-reads at once only what the offline event cut short.
      block('if (interrupted || !directoryAvailableRef.current) {', '} else {'),
      // The operator's own query change that the settling search declined
      // (2026-12-01): the read the filter or sort they chose owes, not an
      // automatic one.
      block(
        'if (searchQuery !== debouncedSearch || !settlingDeclinedReadRef.current) return;',
        '}, [debouncedSearch, searchQuery]);'
      ),
    ];
    const direct = callsOf(/latestLoadRef\.current\(/g);
    expect(direct).toHaveLength(allowed.length);
    for (const at of direct) {
      expect(
        allowed.some(([from, to]) => at > from && at < to),
        `latestLoadRef.current( at offset ${at} is outside the allowed paths`
      ).toBe(true);
    }
    // loadFirstPage itself runs once per query (the query-change read).
    const first = callsOf(/\bloadFirstPage\(/g);
    expect(first).toHaveLength(1);
    expect(PAGE).toMatch(
      /useEffect\(\(\) => \{\s*if \(!resolvedClubId\) return;\s*void loadFirstPage\(\);[\s\S]{0,80}\}, \[loadFirstPage, resolvedClubId\]\);/
    );
  });

  it('never reads a wallet for a signal that names no player', () => {
    const refreshes = [...PAGE.matchAll(/wallets\.refresh\(([^)]*)\)/g)];
    expect(refreshes.length).toBeGreaterThan(0);
    for (const [call, argument] of refreshes) expect(argument.trim(), call).not.toBe('');
    const HOOK = readFileSync(
      resolve(__dirname, '../../src/hooks/useRosterWalletUpdates.ts'),
      'utf8'
    );
    // The id is required, and an absent or empty one reads nothing.
    expect(HOOK).toContain('const refresh = (userId: string | null | undefined) => {');
    expect(HOOK).toMatch(/if \(!clubId \|\| !current\(\) \|\| !userId\) return;/);
    expect(HOOK).not.toMatch(/userId && member\.user_id !== userId/);
  });

  it('reads nothing from a hidden tab and runs no day-boundary timer of its own', () => {
    // Every automatic re-read asks the floor, and only the floor.
    const [from, to] = block(
      'const scheduleStructuralRefresh = useCallback(() => {',
      '}, [refreshFloor, resolvedClubId]);'
    );
    expect(PAGE.slice(from, to)).toMatch(/refreshFloor\.request\(\);/);
    // Neither scheduled while hidden nor read when the timer comes due hidden.
    expect(FLOOR).toMatch(/if \(timer !== null \|\| isHidden\(\)\) return;/);
    expect(FLOOR).toMatch(/timer = null;[\s\S]{0,240}if \(isHidden\(\)\) return;/);
    // The club's day is 12 AM America/Chicago; useRosterWinLoss rotates it.
    expect(PAGE).not.toMatch(/Date\.UTC\(|getUTCDate\(/);
  });
});
