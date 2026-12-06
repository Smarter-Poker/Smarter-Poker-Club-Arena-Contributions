/**
 * LAW (2026-12-06): A PLAYER'S OWN DECISION COMES FIRST ON A SLOW PHONE.
 *
 * Coachtim68, older Android phone, satellite of 2026-12-06: his table ran 3
 * to 7 seconds behind the engine, background reads timed out around every
 * turn, his own turn waited in the client queue behind other seats' moments,
 * a tap that died waited before its re-send, his clock ran out 25 times, and
 * his hand history drew the engine's folds and checks as if he had chosen
 * them. Each pin below is one of those, so none can quietly come back.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EngineStateClient } from '../src/services/EngineStateClient';
import { actionCallTimeoutMs, ENGINE_CLOCKED_CALL_TIMEOUT_MS } from '../src/services/GameServerAPI';
import {
  setOwnTurnActive,
  whenActionLaneClear,
  __resetActionLaneForTests,
} from '../src/lib/actionLane';
import { autoActionNote } from '../src/utils/handReplay';
import {
  __resetServerClock,
  noteRoundTrip,
  noteEngineMeasuredOneWayLag,
  oneWayDelayMs,
} from '../src/utils/serverClock';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');

describe('LAW: the viewer decision comes first (behaviour)', () => {
  it('the own-turn backlog bound is one second at most', () => {
    expect(EngineStateClient.INBOX_OWN_TURN_STALE_MS).toBeLessThanOrEqual(1_000);
    expect(EngineStateClient.INBOX_OWN_TURN_STALE_MS).toBeLessThan(
      EngineStateClient.INBOX_STALE_MS
    );
  });

  it('an action send never waits less than the old four seconds', () => {
    expect(actionCallTimeoutMs()).toBeGreaterThanOrEqual(ENGINE_CLOCKED_CALL_TIMEOUT_MS);
  });

  it('a read waits while a decision is up', async () => {
    __resetActionLaneForTests();
    setOwnTurnActive('law', true);
    let done = false;
    const wait = whenActionLaneClear().then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    setOwnTurnActive('law', false);
    await wait;
    expect(done).toBe(true);
  });

  it('a constant delay is corrected by the larger of the two measurements', () => {
    __resetServerClock();
    noteRoundTrip(4_000);
    noteRoundTrip(4_000);
    noteEngineMeasuredOneWayLag(5_000);
    expect(oneWayDelayMs()).toBe(5_000);
    __resetServerClock();
  });

  it('an engine-made fold says why; a player-made one says nothing', () => {
    expect(autoActionNote({ verb: 'fold', origin: 'forced', autoReason: 'sat_out' })).toBe(
      'Sitting Out'
    );
    expect(autoActionNote({ verb: 'fold', origin: 'player' })).toBeNull();
  });
});

describe('LAW: the viewer decision comes first (wiring)', () => {
  it('the client queue cuts a backlog holding the viewer own turn at one second at most', () => {
    const src = read('src/services/EngineStateClient.ts');
    const m = src.match(/INBOX_OWN_TURN_STALE_MS\s*=\s*([\d_]+)/);
    expect(m).not.toBeNull();
    expect(Number(m![1].replace(/_/g, ''))).toBeLessThanOrEqual(1_000);
    expect(src).toMatch(/this\.ownTurnQueued\(\)/);
    // The table tells the client whose turn is the viewer's.
    expect(read('src/pages/TablePage.tsx')).toMatch(/ownUserId:\s*userId/);
    expect(read('src/hooks/useEngineTableState.ts')).toMatch(/setOwnUserId\??\.?\(/);
  });

  it('an undelivered action is re-sent at once, under the same key', () => {
    const src = read('src/services/GameServerAPI.ts');
    const m = src.match(/UNDELIVERED_BACKOFFS_MS\s*=\s*\[([^\]]*)\]/);
    expect(m).not.toBeNull();
    expect(Number(m![1].split(',')[0].trim())).toBe(0);
  });

  it('background reads wait while the viewer owns a decision', () => {
    expect(read('src/pages/TablePage.tsx')).toMatch(
      /setOwnTurnActive\(laneKey, isHeroTurnContext\)/
    );
    for (const hook of [
      'src/hooks/useProfileAccountSync.ts',
      'src/hooks/useSeatedProfileSync.ts',
    ]) {
      expect(read(hook)).toMatch(/await whenActionLaneClear\(\)/);
    }
    // The action itself never waits on the lane.
    expect(read('src/services/GameServerAPI.ts')).not.toMatch(/whenActionLaneClear/);
  });

  it('the ring sees a delay every frame shares, through the heartbeat round trip', () => {
    const clock = read('src/utils/serverClock.ts');
    expect(clock).toMatch(/return now - offsetMs \+ oneWayDelayMs\(now\)/);
    const api = read('src/services/GameServerAPI.ts');
    expect(api).toMatch(/noteRoundTrip\(Date\.now\(\) - beatSentAt\)/);
    // A beat or send abandoned at its deadline is still a (lower-bound) sample:
    // on a link slower than every deadline it is the only one there will be.
    expect(api).toMatch(
      /if \(isDeadlineAbort\(err\)\) \{[\s\S]{0,400}?noteRoundTrip\(Date\.now\(\) - beatSentAt\)/
    );
    expect(api).toMatch(
      /if \(isDeadlineAbort\(err\)\) noteRoundTrip\(Date\.now\(\) - attemptSentAt\)/
    );
    // The engine's own PING measurement feeds the same correction.
    expect(read('src/services/EngineStateClient.ts')).toMatch(/noteEngineMeasuredOneWayLag\(/);
    // And an action send waits as long as this link needs, within its budget.
    expect(api).toMatch(/Math\.min\(actionCallTimeoutMs\(\), Math\.max\(500, budgetLeft\)\)/);
  });

  it('the player is told when the link is slow and before a third missed clock', () => {
    const page = read('src/pages/TablePage.tsx');
    expect(page).toMatch(/toast\.warning\(SLOW_CONNECTION_MESSAGE/);
    expect(page).toMatch(/toast\.warning\(STILL_HERE_MESSAGE/);
    expect(read('src/utils/serverClock.ts')).toMatch(/export function currentFrameLagMs/);
  });

  it('an engine-made fold or check is never drawn as the player choice', () => {
    expect(read('src/utils/handReplay.ts')).toMatch(/autoNote: autoActionNote\(/);
    expect(read('src/components/handdetail/HandDetailView.tsx')).toMatch(/row\.autoNote/);
    expect(read('src/components/table/HandHistoryPanel.tsx')).toMatch(/r\.autoNote/);
  });
});
