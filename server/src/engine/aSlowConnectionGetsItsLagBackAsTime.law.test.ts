/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  A SLOW CONNECTION GETS ITS LAG BACK AS TIME (2026-12-06, BINDING)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Coachtim68's phone drew the table 3 to 7 seconds behind the engine for an
 * entire satellite. The clock started on the server, so he saw each decision
 * late and his taps arrived late: 25 of his 54 decisions after the 13:00
 * break were acted for by the engine, and his pocket-kings all-in landed 7.5 s
 * after the flop clock had already checked for him.
 *
 * The rule: a seat's server-measured one-way delay (capped at 5 s) is added
 * to the clock it is shown, and twice that delay to the grace its tap travels
 * back in: a phone that learns its clock from one-way samples draws its ring
 * up to one lag late, and the tap then travels back one lag. Only the
 * server's own PING send and PONG arrival times count. The rule reads no seat
 * identity: a horse has no socket, so no samples, so no extra time, which is
 * exactly what a human on a perfect connection gets (CLAUDE.md 10.5).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  SeatLatencyLedger,
  MAX_LAG_COMPENSATION_MS,
  LAG_SAMPLE_TTL_MS,
  LAG_NOISE_FLOOR_MS,
} from './seatLatency.js';
import { sliceMethod, sliceEnclosingBlock } from '../testHelpers/sourceWindow.js';

const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

describe('the lag ledger', () => {
  it('no samples, no extra time', () => {
    expect(new SeatLatencyLedger().oneWayLagMs('p', 1_000)).toBe(0);
  });

  it('a 6 s round trip is 3 s of one-way lag', () => {
    const l = new SeatLatencyLedger();
    l.record('p', 6_000, 1_000);
    expect(l.oneWayLagMs('p', 1_000)).toBe(3_000);
  });

  it('reads the median of the last three, so one spike does not buy time', () => {
    const l = new SeatLatencyLedger();
    l.record('p', 400, 0);
    l.record('p', 30_000, 10);
    l.record('p', 600, 20);
    expect(l.oneWayLagMs('p', 30)).toBe(300);
  });

  it('is capped at 5 s however slow the connection', () => {
    const l = new SeatLatencyLedger();
    l.record('p', 40_000, 0);
    expect(l.oneWayLagMs('p', 0)).toBe(MAX_LAG_COMPENSATION_MS);
    expect(MAX_LAG_COMPENSATION_MS).toBe(5_000);
  });

  it('ordinary network jitter earns nothing', () => {
    const l = new SeatLatencyLedger();
    l.record('p', LAG_NOISE_FLOOR_MS - 1, 0);
    expect(l.oneWayLagMs('p', 0)).toBe(0);
  });

  it('old samples stop counting', () => {
    const l = new SeatLatencyLedger();
    l.record('p', 8_000, 0);
    expect(l.oneWayLagMs('p', LAG_SAMPLE_TTL_MS + 1)).toBe(0);
  });

  it('rejects nonsense samples', () => {
    const l = new SeatLatencyLedger();
    l.record('p', -5, 0);
    l.record('p', Number.NaN, 0);
    l.record('p', 120_000, 0);
    expect(l.oneWayLagMs('p', 0)).toBe(0);
  });
});

describe('the engine applies it to every turn clock', () => {
  const turns = read('src/engine/ServerTableEngineTurns.ts');
  const live = code(turns);

  it('the ordinary turn arm adds the measured lag to the clock and to the grace', () => {
    expect(live).toMatch(
      /this\.turnLagMs = this\.seatLatency\.oneWayLagMs\(player\.user_id\);\s*this\.startTurnTimer\(\s*player\.user_id,\s*seat,\s*effectiveActionTime \+ this\.turnLagMs \/ 1000,\s*'primary',\s*2000 \+ 2 \* this\.turnLagMs\s*\)/
    );
  });

  it('the grace carries the lag on both legs (2 s plus twice the cap), never more', () => {
    expect(live).toContain('Math.min(2000 + 2 * MAX_LAG_COMPENSATION_MS, graceMs)');
  });

  it('a refused action restores the same lag grace it had, never a fresh one', () => {
    expect(live).toContain('Math.max(0, 2000 + 2 * this.turnLagMs + displayRemainingMs)');
  });

  it('a new turn starts from zero and measures its own seat', () => {
    expect(live).toMatch(/this\.timeBankActivatedThisTurn = false;[^\n]*\n\s*this\.turnLagMs = 0;/);
  });

  it('each measurement is told to that player alone, so the ring can show the true time', () => {
    const record = sliceMethod(turns, 'public recordSeatLatency(');
    expect(record).toMatch(
      /this\.hub\?\.sendToUser\(this\.tableId, userId, \{\s*type: 'seat_lag',[\s\S]*one_way_lag_ms: this\.seatLatency\.oneWayLagMs\(userId\)/
    );
  });

  it('the rule never reads seat identity', () => {
    const ledger = code(read('src/engine/seatLatency.ts'));
    expect(ledger).not.toMatch(/is_horse|isHorse|horse/i);
    const arm = sliceEnclosingBlock(turns, 'this.turnLagMs = this.seatLatency.oneWayLagMs');
    expect(arm).toContain('this.startTurnTimer(');
    expect(arm).not.toMatch(/is_horse|isHorse/);
  });
});
