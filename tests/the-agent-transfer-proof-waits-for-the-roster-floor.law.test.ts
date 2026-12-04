/**
 * THE AGENT-TRANSFER PROOF WAITS FOR THE ROSTER'S OWN FLOOR (2026-12-04).
 *
 * Post-Deploy E2E's agent-boundary step transfers a player away from an
 * agent whose Player Management page is open, then requires that page's next
 * server read to drop the player. Since 2026-12-01 that re-read waits on the
 * 180-second automatic-refresh floor (Dan, 2026-10-25), but the proof gave it
 * 45 seconds, so it failed whenever the page had read less than about two
 * minutes before the transfer. Nothing was wrong on production; the proof
 * guessed a deadline instead of reading the page's.
 *
 * This pins the proof's numbers to the page's, so the next change to the
 * floor moves the proof in the same commit.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error untyped CI module
import * as proof from '../scripts/ci/qualify-agent-assignment-browser.mjs';
import { liveRosterRefreshPolicy } from '../src/pages/ClubMembersPage';

const page = readFileSync('src/pages/ClubMembersPage.tsx', 'utf8');
const source = readFileSync('scripts/ci/qualify-agent-assignment-browser.mjs', 'utf8');

describe("the agent-transfer proof waits for the roster's own floor", () => {
  it('uses the page floor, debounce and settle', () => {
    expect(proof.ROSTER_REFRESH_FLOOR_MS).toBe(liveRosterRefreshPolicy.minIntervalMs);
    const settle = Number(/const LIVE_REFRESH_DEBOUNCE_MS = (\d+);/.exec(page)?.[1]);
    const scopeBlock = page.slice(
      page.indexOf("['CLUB_JOINED', 'CLUB_LEFT', 'MEMBER_ROLE_CHANGED', 'GAME_MANAGEMENT_ACCESS_CHANGED']")
    );
    const debounce = Number(/\{ debounce: (\d+) \}/.exec(scopeBlock)?.[1]);
    expect(settle).toBeGreaterThan(0);
    expect(debounce).toBeGreaterThan(0);
    expect(proof.ROSTER_SIGNAL_SETTLE_MS).toBe(settle + debounce);
  });

  it('gives the re-read the floor still left when the scope event arrived', () => {
    const extra = proof.ROSTER_SIGNAL_SETTLE_MS + proof.ROSTER_REREAD_ALLOWANCE_MS;
    expect(proof.rosterRereadBudgetMs(1_000, 1_000)).toBe(proof.ROSTER_REFRESH_FLOOR_MS + extra);
    expect(proof.rosterRereadBudgetMs(0, 60_000)).toBe(120_000 + extra);
    expect(proof.rosterRereadBudgetMs(0, 500_000)).toBe(extra);
    // A clock that reads the event before the read never shortens the wait.
    expect(proof.rosterRereadBudgetMs(10_000, 5_000)).toBe(proof.ROSTER_REFRESH_FLOOR_MS + extra);
  });

  it('applies that budget to the post-event roster wait', () => {
    expect(source).toMatch(
      /rosterChanged\.promise,\s*'[^']*',\s*rosterRereadBudgetMs\(lastRosterReadAt, scopeEventAt\)/
    );
    expect(source).toMatch(/else lastRosterReadAt = Date\.now\(\);/);
  });
});
