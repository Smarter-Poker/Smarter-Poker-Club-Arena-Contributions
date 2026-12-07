/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  A SERVER-MADE ACTION SAYS WHY (2026-12-06, BINDING)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Coachtim68's hand history showed `origin: "forced"` on 25 folds and checks
 * in one satellite, the same word a blind post carries, and nothing else. The
 * player saw his kings fold with no explanation and the support audit had to
 * reconstruct from timestamps whether his clock ran out, he was sitting out or
 * his connection was gone.
 *
 * Every fold or check the engine makes FOR a seat now carries `autoReason`:
 *   timeout       - the seat's clock or time bank ran out
 *   disconnected  - the seat was gone and its reconnect allowance ran out
 *   sat_out       - the seat was sitting out
 *   recovery      - the engine resolved a stuck turn
 * and a tap that arrives after the engine acted is answered with how late it
 * was (`hint.lateByMs` on the refusal, and a private `late_action_refused`
 * event), so the table can say it in plain words.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { HandController } from './HandController.js';
import { serverAutoReasonFor } from './ServerTableEngineTurns.js';
import type { HandConfig, SeatPlayer } from '../types.js';
import { sliceMethod } from '../testHelpers/sourceWindow.js';

const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8');

function seats(n: number): SeatPlayer[] {
  return Array.from(
    { length: n },
    (_, i) =>
      ({
        seat: i + 1,
        user_id: `p${i + 1}`,
        username: `P${i + 1}`,
        stack: 1_000,
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
        is_horse: false,
      }) as unknown as SeatPlayer
  );
}

function hand(): HandController {
  const config = {
    tableId: 'why',
    handNumber: 62_128_648,
    gameVariant: 'nlh',
    smallBlind: 250,
    bigBlind: 500,
    rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
  } as unknown as HandConfig;
  const hc = new HandController(config, seats(3), 1);
  hc.start();
  return hc;
}

describe('a server-made action says why', () => {
  it('a forced fold carries the reason it was given', () => {
    const hc = hand();
    const events: Array<Record<string, unknown>> = [];
    hc.onEvent((e) => events.push(e as unknown as Record<string, unknown>));
    const actor = hc.getState().currentPlayerSeat;
    expect(hc.performAction(actor, 'fold', undefined, 'forced', undefined, 'timeout')).toBe(true);
    // The persisted hand history is built from this event.
    const ev = events.find((e) => e.type === 'PLAYER_ACTION' && e.seat === actor);
    expect(ev?.autoReason).toBe('timeout');
    const row = hc
      .getState({ includeActionOrigins: true })
      .actionHistory.filter((r) => r.seat === actor && r.action === 'fold')
      .at(-1) as unknown as Record<string, unknown>;
    expect(row.origin).toBe('forced');
    expect(row.autoReason).toBe('timeout');
  });

  it("a player's own fold carries no reason (only the engine's acts are explained)", () => {
    const hc = hand();
    const events: Array<Record<string, unknown>> = [];
    hc.onEvent((e) => events.push(e as unknown as Record<string, unknown>));
    const actor = hc.getState().currentPlayerSeat;
    expect(hc.performAction(actor, 'fold', undefined, 'player', undefined, 'timeout')).toBe(true);
    const ev = events.find((e) => e.type === 'PLAYER_ACTION' && e.seat === actor);
    expect(ev).not.toHaveProperty('autoReason');
    const row = hc
      .getState({ includeActionOrigins: true })
      .actionHistory.filter((r) => r.seat === actor && r.action === 'fold')
      .at(-1) as unknown as Record<string, unknown>;
    expect(row.origin).toBe('player');
    expect(row).not.toHaveProperty('autoReason');
  });

  it('every forced-turn reason maps to one plain reason', () => {
    expect(serverAutoReasonFor('timer_expired')).toBe('timeout');
    expect(serverAutoReasonFor('timebank_expired')).toBe('timeout');
    expect(serverAutoReasonFor('manual_timebank_expired')).toBe('timeout');
    expect(serverAutoReasonFor('published_timebank_expired')).toBe('timeout');
    expect(serverAutoReasonFor('recovered_timebank_expired')).toBe('timeout');
    expect(serverAutoReasonFor('reconnect_protection_expired')).toBe('disconnected');
    expect(serverAutoReasonFor('disconnect_auto_action')).toBe('disconnected');
    expect(serverAutoReasonFor('watchdog_forced')).toBe('recovery');
    expect(serverAutoReasonFor('unspecified')).toBe('recovery');
  });

  it('the persisted hand history carries it from the event, on forced rows only', () => {
    const events = read('src/engine/ServerTableEngineHandEvents.ts');
    expect(events).toMatch(
      /\.\.\.\(event\.origin === 'forced' && event\.autoReason\s*\?\s*\{ autoReason: event\.autoReason \}\s*:\s*\{\}\)/
    );
  });

  it('every door that acts for a seat passes its reason', () => {
    const turns = read('src/engine/ServerTableEngineTurns.ts');
    const dealing = read('src/engine/ServerTableEngineDealing.ts');
    // forceResolveSeat hands the reason to the controller and remembers the turn.
    const force = sliceMethod(turns, 'protected forceResolveSeat(');
    expect(force).toMatch(/autoReason: ServerAutoReason = serverAutoReasonFor\(reason\)/);
    expect(force).toMatch(/reason\s*\),\s*autoReason\s*\)/);
    expect(force).toContain('this.noteServerResolvedTurn(seatPlayerId, autoReason)');
    // The sit-out / disconnect door says which of the two it was.
    expect(dealing).toContain(
      "const autoReason = disconnectAction.reason === 'sitting_out' ? 'sat_out' : 'disconnected';"
    );
    expect(dealing).toMatch(/'forced',\s*undefined,\s*autoReason\s*\)/);
    expect(dealing).toContain('this.noteServerResolvedTurn(dcPlayer.user_id, autoReason)');
  });

  it('a late tap is told how late it was', () => {
    const turns = read('src/engine/ServerTableEngineTurns.ts');
    const note = sliceMethod(turns, 'protected noteLateActionFromSeat(');
    expect(note).toContain("type: 'late_action_refused'");
    expect(note).toContain('late_by_ms: late.lateByMs');
    expect(note).toContain('Date.now() - resolved.displayDeadlineMs');
    expect(turns).toContain('...(late ? { hint: late } : {})');
  });
});
