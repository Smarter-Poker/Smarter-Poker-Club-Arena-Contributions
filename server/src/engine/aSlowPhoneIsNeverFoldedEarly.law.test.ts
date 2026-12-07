/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  A SLOW PHONE IS NEVER FOLDED EARLY (2026-12-06, BINDING)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Coachtim68, Satellite Into Sunday Funday Mini Main Event, table
 * d596b428-747d-4394-8fa9-1c3a09bd64b7, hand 62128648, 2026-12-06 CT. He held
 * pocket kings. His phone drew the table seconds behind the engine.
 *
 *   13:10:17.776  flop: the clock ran out, the engine checked for him (strike 1)
 *   13:10:25      his all-in reached the engine, 7.5 s late: STALE_ACTION,
 *                 refused and forgotten
 *   13:10:36.107  turn: the clock ran out, the engine checked for him
 *                 (strike 2: the two-strike rule sat him out right there)
 *   13:10:38.645  facing a 1,799 bet, sitting out, he was folded on the
 *                 1.25 s sit-out beat; eleven more hands went the same way
 *
 * Nothing counted a strike twice: the platform's limit is two strikes in a
 * row (DEFAULT_CONFIG; an owner directive keeps table settings from changing
 * it). What was wrong is that the press that proved he was there counted for
 * nothing, and that his phone's lag ate the clock (seatLatency.ts).
 *
 * Three rules, each pinned below:
 *   1. A late tap is proof of a person: a refused action from the seat ends
 *      the timeout streak exactly like an accepted one.
 *   2. One missed clock is one strike, and the limit is exactly two.
 *   3. A disconnect can lengthen a turn, never shorten it: a missing seat is
 *      acted for no sooner than a present seat's clock and grace would end
 *      (found in the same audit: an old reconnect allowance could cut a
 *      later decision to the 1.25 s floor).
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DisconnectEngine } from './DisconnectEngine.js';
import { PreciseActionTimer } from './PreciseActionTimer.js';
import { DeadlineScheduler } from './DeadlineScheduler.js';
import { sliceEnclosingBlock, sliceMethod } from '../testHelpers/sourceWindow.js';

function mkAdvancingEngine() {
  let now = 2_000_000_000_000;
  let tick: (() => void) | null = null;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const sched = new DeadlineScheduler({
    tickMs: 100,
    now: () => now,
    setInterval: (cb: () => void) => {
      tick = cb;
      return 1 as never;
    },
    clearInterval: () => {},
  });
  sched.start();
  const timer = new PreciseActionTimer(undefined, sched, () => now);
  const eng = new DisconnectEngine(timer);
  eng.configure('t', { disconnectTimeoutSeconds: 30 });
  eng.registerPlayer('t', 'p1');
  return {
    eng,
    now: () => now,
    advance(ms: number) {
      // Tick in steps so the scheduler sees every deadline in order.
      const end = now + ms;
      while (now < end) {
        now = Math.min(end, now + 100);
        tick?.();
      }
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a slow phone is never folded early', () => {
  it('a seat missing on a later decision still gets the ordinary clock, not the rest of an old allowance', () => {
    const h = mkAdvancingEngine();
    const actions: Array<{ action: string; reason: string }> = [];
    h.eng.onAutoAction('t', (a) => actions.push({ action: a.action, reason: a.reason }));

    // The socket blinks early in the hand: the 30 s allowance is granted now.
    h.eng.markDisconnected('t', 'p1');
    h.eng.heartbeat('t', 'p1'); // back again; the allowance is NOT refunded (2026-09-09)
    h.advance(29_000); // 29 s later the allowance has 1 s left
    h.eng.markDisconnected('t', 'p1'); // blinks again as a bet reaches him

    const ordinaryClockEndsAt = h.now() + 15_000 + 2_000;
    const canAct = h.eng.onPlayerTurn('t', 'p1', /* canCheck */ false, ordinaryClockEndsAt);
    expect(canAct).toBe(false);

    h.advance(1_600); // where the old code folded him (1.25 s floor + jitter)
    expect(actions).toHaveLength(0);
    h.advance(10_000);
    expect(actions).toHaveLength(0);

    h.advance(5_600); // past the ordinary 15 s clock + 2 s grace
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ action: 'fold', reason: 'timeout' });
  });

  it('a long allowance is still honoured in full (the floor only ever lengthens)', () => {
    const h = mkAdvancingEngine();
    const actions: string[] = [];
    h.eng.onAutoAction('t', (a) => actions.push(a.action));
    h.eng.markDisconnected('t', 'p1'); // 30 s allowance starts now
    h.eng.onPlayerTurn('t', 'p1', false, h.now() + 17_000);
    h.advance(25_000);
    expect(actions).toHaveLength(0); // past the floor, still inside the allowance
    h.advance(6_000);
    expect(actions).toEqual(['fold']);
  });

  it('a late tap ends the timeout streak, so the next missed clock does not sit the player out', () => {
    const h = mkAdvancingEngine();
    h.eng.recordConnectedTimeout('t', 'p1'); // flop clock ran out
    h.eng.recordPresenceProof('t', 'p1'); // his all-in arrived late: refused, but he is there
    h.eng.recordConnectedTimeout('t', 'p1'); // turn clock ran out
    expect(h.eng.isSittingOut('t', 'p1')).toBe(false);
  });

  it('a late tap also refunds the reconnect allowance, like any action from the seat', () => {
    const h = mkAdvancingEngine();
    h.eng.markDisconnected('t', 'p1');
    expect(h.eng.getFsmState('t', 'p1')?.reconnectDeadlineMs).toBeGreaterThan(0);
    h.eng.heartbeat('t', 'p1');
    h.eng.recordPresenceProof('t', 'p1');
    expect(h.eng.getFsmState('t', 'p1')?.reconnectDeadlineMs).toBeUndefined();
  });

  it('one missed clock is one strike: the limit of two is reached on the second, not the first', () => {
    const h = mkAdvancingEngine();
    h.eng.recordConnectedTimeout('t', 'p1');
    expect(h.eng.isSittingOut('t', 'p1')).toBe(false);
    h.eng.recordConnectedTimeout('t', 'p1');
    expect(h.eng.isSittingOut('t', 'p1')).toBe(true);
  });

  it('the engine passes the ordinary clock to every missing-seat turn and records presence on a refused tap', () => {
    const turns = readFileSync(
      path.join(process.cwd(), 'src/engine/ServerTableEngineTurns.ts'),
      'utf8'
    );
    // The turn-change door hands DisconnectEngine the instant the ordinary
    // clock and its grace end; without it the floor above is never applied.
    expect(turns).toMatch(
      /this\.disconnectEngine\.onPlayerTurn\(\s*this\.tableId,\s*player\.user_id,\s*canCheckForPreAction,\s*Date\.now\(\) \+ actionTime \* 1000 \+ 2000\s*\)/
    );
    // The refused-context branch proves presence before it answers.
    const refusal = sliceEnclosingBlock(
      turns,
      "code: actionContext === null ? 'ACTION_CONTEXT_REQUIRED' : 'STALE_ACTION'",
      0,
      2
    );
    expect(refusal).toContain('this.noteLateActionFromSeat(userId)');
    expect(sliceMethod(turns, 'protected noteLateActionFromSeat(')).toContain(
      'this.disconnectEngine?.recordPresenceProof(this.tableId, userId)'
    );
  });
});
