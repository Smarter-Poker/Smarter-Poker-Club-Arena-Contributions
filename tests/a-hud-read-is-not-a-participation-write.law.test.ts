/**
 * A HUD READ IS NOT A PARTICIPATION WRITE (2026-12-05, release custody)
 *
 * The spectator proofs (seat-move notices, the natural board reveal) refuse
 * every request that could seat a player or move a chip. Both read "a non-GET
 * to the engine host that is not /heartbeat" as one. The Smarter HUD reads its
 * packets with POST, so from the first deploy carrying the HUD client the
 * table page's own POST /hud/table was counted as a refused participation
 * write, `expect(writes).toEqual([])` failed, and the "Live-table and engine
 * verification" job of Post-Deploy E2E was red on every push to main from
 * 2026-12-04 (runs 47274283388 to 47421470707).
 *
 * Laws:
 *  1. The doors the proofs excuse are exactly the routes the HUD handler
 *     serves. A route added to server/src/handlers/playerHud.ts without its
 *     door fails here, not in production after a deploy.
 *  2. A HUD door is a read and nothing else: matched exactly, never by suffix,
 *     and no seat, chip or action path is excused with it.
 *  3. No spectator proof decides the engine exception for itself: the two
 *     proofs import the one helper, and no e2e spec spells the old rule.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ENGINE_HUD_READ_DOORS,
  isEngineDoorThatIsNotParticipation,
  isEngineHudRead,
} from './e2e/support/engineDoorsThatAreNotParticipation';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');

describe('a HUD read is not a participation write', () => {
  it('excuses exactly the routes the HUD handler serves', () => {
    const handler = read('server/src/handlers/playerHud.ts');
    const router = handler.slice(handler.indexOf('export async function routePlayerHud'));
    const served = [...router.matchAll(/url === '(\/hud\/[a-z-]+)'/g)].map((match) => match[1]);
    expect(served.length).toBeGreaterThanOrEqual(3);
    expect([...served].sort()).toEqual([...ENGINE_HUD_READ_DOORS].sort());
    // the handler still calls them reads; a door that stores something is not excused by this law
    expect(handler).toMatch(/the engine's read endpoints/);
  });

  it('matches a HUD door exactly and excuses no participation path', () => {
    for (const door of ENGINE_HUD_READ_DOORS) {
      expect(isEngineHudRead(door)).toBe(true);
      expect(isEngineHudRead(`${door}/`)).toBe(true);
      expect(isEngineHudRead(door.toUpperCase())).toBe(true);
      expect(isEngineHudRead(`${door}/action`)).toBe(false);
      expect(isEngineHudRead(`/tables/1${door}`)).toBe(false);
    }
    for (const path of [
      '/action',
      '/buyin',
      '/cashout',
      '/addchips',
      '/rebuy',
      '/leave',
      '/seat-move',
      '/hud',
      '/hud/table/action',
      '/hud/settings',
      '/',
    ])
      expect(isEngineDoorThatIsNotParticipation(path)).toBe(false);
    expect(isEngineDoorThatIsNotParticipation('/heartbeat')).toBe(true);
    expect(isEngineDoorThatIsNotParticipation('/tables/abc/heartbeat')).toBe(true);
  });

  it('is the one place a spectator proof reads the engine exception from', () => {
    const helper = "from './support/engineDoorsThatAreNotParticipation'";
    for (const spec of [
      'tests/e2e/production-seat-move-announcement.spec.ts',
      'tests/e2e/production-natural-board-reveal.spec.ts',
    ]) {
      const source = read(spec);
      expect(source, spec).toContain(helper);
      expect(source, spec).toContain('isEngineDoorThatIsNotParticipation(');
      // a HUD read is aborted, never forwarded and never counted
      expect(source, spec).toMatch(
        /isEngineHudRead\(url\.pathname\)\) \{\s*await route\.abort\('blockedbyclient'\);/
      );
    }
    const offenders = readdirSync(resolve(ROOT, 'tests/e2e'))
      .filter((name) => name.endsWith('.spec.ts'))
      .filter((name) =>
        /!\s*[\w.]*path(?:name)?\.endsWith\('\/heartbeat'\)/.test(read(`tests/e2e/${name}`))
      );
    expect(offenders).toEqual([]);
  });
});
