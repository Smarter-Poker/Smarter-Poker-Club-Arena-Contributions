/**
 * LAW: THE "ARE YOU STILL HERE" PROMPT COMES EXACTLY ONE MISSED CLOCK BEFORE
 * THE ENGINE SITS THE PLAYER OUT (2026-12-06, Coachtim68 programme hardening)
 *
 * Coachtim68 was sat out after his second missed clock in a row while the
 * table setting he could see said three. The engine's real limit is
 * DisconnectEngine.DEFAULT_CONFIG.maxConsecutiveTimeouts (2, by owner
 * directive; table rows do not override it). The client's warning
 * (#12819) was written against that number by hand. If either side changes
 * alone the warning arrives too late (after the sit-out) or too early, so
 * the two are tied here: warning at limit - 1.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { STILL_HERE_AFTER_TIMEOUTS } from '../src/lib/tablePresenceNotices';

const ROOT = resolve(__dirname, '..');
const disconnect = readFileSync(join(ROOT, 'server/src/engine/DisconnectEngine.ts'), 'utf8');

function engineStrikeLimit(): number {
  const block = disconnect.slice(disconnect.indexOf('private readonly DEFAULT_CONFIG'));
  const m = block.match(/maxConsecutiveTimeouts:\s*(\d+)/);
  if (!m) throw new Error('could not read DisconnectEngine.DEFAULT_CONFIG.maxConsecutiveTimeouts');
  return Number(m[1]);
}

describe('the still-here prompt comes one miss before the sit-out', () => {
  it('warns at the engine limit minus one', () => {
    const limit = engineStrikeLimit();
    expect(limit).toBeGreaterThanOrEqual(2);
    expect(STILL_HERE_AFTER_TIMEOUTS).toBe(limit - 1);
  });
});
