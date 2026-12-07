/**
 * LAW: THE LOBBY COUNTS ONE PAUSE PER CUTOVER HOUR, ON THE ENGINE'S CLOCK
 * (2026-12-06, Coachtim68 programme, hardening of PR #12821)
 *
 * #12821 made a cutover hour's tournament break start with the engine's own
 * last-hand call (two minutes before the cycle) and end with the maintenance
 * window, so players sit one pause instead of two. The lobby's late
 * registration countdown kept assuming a ten-minute stop at :55 in every hour,
 * so after that fix it overstated the time left in the eight cutover hours.
 * The two clocks lived in two files with nothing tying them together; this
 * law does.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { synchronizedBreakFor } from '../src/components/lobby/lateRegCountdown';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const minutesOf = (src: string, name: string): number => {
  const m = src.match(new RegExp(`${name} = (\\d+) \\* 60 \\* 1000;`));
  if (!m) throw new Error(`could not read ${name}`);
  return Number(m[1]);
};

const maintenance = read('server/src/maintenance/MaintenanceBreak.ts');
const leadMinutes = minutesOf(maintenance, 'static readonly LAST_HAND_LEAD_MS');
const breakMinutes = minutesOf(maintenance, 'static readonly BREAK_DURATION_MS');
const HOUR = 3_600_000;
const at = (iso: string) => Date.parse(iso);

describe('the lobby counts one pause per cutover hour', () => {
  it('a cutover hour breaks at the engine last-hand call and resumes with the maintenance end', () => {
    // 13:00 CST = 19:00 UTC, the cycle Coachtim68 sat through twice.
    const hour = at('2026-12-06T18:00:00Z');
    const b = synchronizedBreakFor(hour);
    expect(b.startMs).toBe(hour + HOUR - leadMinutes * 60_000);
    expect(b.startMs + b.pauseMs).toBe(hour + HOUR + breakMinutes * 60_000);
  });

  it('all eight Chicago cycles get the one-pause break, and no other hour does', () => {
    const day = at('2026-12-06T06:00:00Z'); // 00:00 CST
    const cutoverHoursUtc: number[] = [];
    for (let h = 0; h < 24; h++) {
      const b = synchronizedBreakFor(day + h * HOUR);
      if (b.startMs !== day + h * HOUR + 55 * 60_000) cutoverHoursUtc.push(h);
    }
    // The hour BEFORE each of 01,04,07,10,13,16,19,22 CST.
    expect(cutoverHoursUtc).toEqual([0, 3, 6, 9, 12, 15, 18, 21]);
  });

  it('the engine still calls the cutover-hour break through cutoverHourBreak', () => {
    expect(read('server/src/GameServer.ts')).toMatch(/cutoverHourBreak/);
  });
});
