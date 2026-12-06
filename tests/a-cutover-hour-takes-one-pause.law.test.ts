/**
 * A CUTOVER HOUR TAKES ONE PAUSE, NOT TWO (2026-12-06).
 *
 * Since the owner order of 2026-11-21 the engine takes a scheduled five-minute
 * maintenance break at 01, 04, 07, 10, 13, 16, 19 and 22 America/Chicago. The
 * tournament break was still called at :55 and, because
 * MaintenanceBreak.tournamentBreakEndsAt() ends a break that overlaps the
 * coming maintenance break WITH it, ran from :55 to :05. Measured 2026-12-06:
 * every running MTT dealt its last hand by 12:58 Chicago and dealt again at
 * 13:05:01. A player (Coachtim68, Satellite Into Sunday Funday Mini Main Event)
 * reported the "delays"; it was ten minutes of pause, eight times a day.
 *
 * The fix: when the maintenance last hand falls inside the tournament break
 * that :55 would start, the tournament's last hand is called with it, so the
 * tournament's break IS the maintenance window. Every other hour keeps :55.
 * Every tournament still starts its own break only when its own last hand is
 * finished (each-tournament-starts-its-own-break.law.test.ts).
 *
 * The behaviour is exercised in server/src/SynchronizedBreakUtcCadence.test.ts
 * and server/src/tournament/cutoverHourBreak.test.ts.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { synchronizedBreakCallAt } from '../server/src/tournament/cutoverHourBreak';

const ROOT = resolve(__dirname, '..');
const GAME_SERVER = readFileSync(resolve(ROOT, 'server/src/GameServer.ts'), 'utf8');

function method(source: string, signature: string): string {
  const start = source.indexOf(signature);
  expect(start, signature).toBeGreaterThan(-1);
  const open = source.indexOf('{', source.indexOf(')', start));
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unterminated ${signature}`);
}

describe('a cutover hour takes one pause, not two', () => {
  it('the :55 timer and the boot catch-up both call the break through the cutover rule', () => {
    const schedule = method(GAME_SERVER, 'private scheduleSynchronizedBreaks(): void');
    expect(schedule).toContain(
      "this.callSynchronizedBreak('GameServer.synchronized_break_failed')"
    );
    expect(schedule).not.toContain('this.triggerSynchronizedBreak()');
    const boot = method(GAME_SERVER, 'private catchUpSynchronizedBreakAtBoot(): void');
    expect(boot).toContain('this.callSynchronizedBreak(');
    expect(boot).not.toContain('this.triggerSynchronizedBreak()');
  });

  it('the call reads the armed maintenance last hand and defers to it', () => {
    const call = method(GAME_SERVER, 'private callSynchronizedBreak(errorLabel: string): void');
    expect(call).toContain('synchronizedBreakCallAt(');
    expect(call).toContain('this.maintenanceBreak.msUntilNextLastHand()');
    expect(call).toContain('GameServer.BREAK_DURATION_MS');
  });

  it('a shutdown drops a deferred call', () => {
    expect(GAME_SERVER).toMatch(
      /if \(this\.cutoverHourBreakTimer\) \{\s*clearTimeout\(this\.cutoverHourBreakTimer\);\s*this\.cutoverHourBreakTimer = null;/
    );
  });

  it('defers only into the maintenance last hand of this break', () => {
    const now = Date.parse('2026-12-06T18:55:00.000Z');
    const breakMs = 5 * 60_000;
    expect(synchronizedBreakCallAt(now, 3 * 60_000, breakMs)).toBe(now + 3 * 60_000);
    expect(synchronizedBreakCallAt(now, Number.POSITIVE_INFINITY, breakMs)).toBe(now);
    expect(synchronizedBreakCallAt(now, 63 * 60_000, breakMs)).toBe(now);
  });
});
