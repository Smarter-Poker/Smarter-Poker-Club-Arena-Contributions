/**
 * LAW (behaviour, real nodes) theOmahaPeopleTablesPerPlayerChangeRealDecisions (option omahaPeopleTablesArePerPlayer,
 * default OFF; PLO lead-16 2026-12-08; ported from lead-15's thePeopleCellsPerBettorChangeRealDecisions, fe52c2e6). On
 * real PLO4/PLO5 cash decisions recorded by earlier lanes (re-raised turn, river bluff, raise-fold, tail-cost and
 * facing-bet fixtures, tables and Lightning) the engine's own decide, with the live people-priced options on, changes
 * actions when the option is on, in more than one direction, every change carries its per-hand receipt, the second look
 * changes too, and the option absent decides exactly as the option off. Bypass the frame in HorseLogic.decide (the
 * option never opens it) and the change count falls to zero: this law fails.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { turnPotDecide } from './HorseOmahaTurnPotPrior.test-support.js';
import { PEOPLE_TABLES_LIVE_BASE } from './HorseOmahaPeopleTables.test-support.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';

const OPTION = 'omahaPeopleTablesArePerPlayer';
const RECEIPT = 'omaha_people_tables_per_player_changed';
const BASE = PEOPLE_TABLES_LIVE_BASE;
const ON = Object.freeze({ ...BASE, [OPTION]: true });
type Node = { gs: any; player: any; lightning?: boolean };
const load = (f: string, every = 1): Node[] =>
  gunzipSync(readFileSync(join(__dirname, `${f}.states.ndjson.gz`)))
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Node)
    .filter((_, i) => i % every === 0);
const NODES: Node[] = [
  ...load('HorseOmahaTurnPotPrior'),
  ...load('HorseOmahaBluffRollIsPriced'),
  ...load('HorseOmahaPeopleRaiseFold'),
  ...load('HorseOptionTailCost'),
  ...load('HorseOmahaFacingBetPriced', 4),
].filter((n) => ['plo4', 'plo5'].includes(String(n.gs.gameVariant ?? '').toLowerCase()));

describe('LAW theOmahaPeopleTablesPerPlayerChangeRealDecisions', () => {
  it('ships dark: release default off', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPTION);
  });

  it('fast look: the option changes real decisions in more than one direction, each with its receipt', () => {
    const kinds = new Map<string, number>();
    let unreceipted = 0;
    for (const n of NODES) {
      const off = turnPotDecide(n, BASE);
      const on = turnPotDecide(n, ON);
      expect(off.fired.has(RECEIPT)).toBe(false);
      if (off.decision.action === on.decision.action) {
        expect(on.fired.has(RECEIPT)).toBe(false);
        continue;
      }
      const k = `${off.decision.action}>${on.decision.action}`;
      kinds.set(k, (kinds.get(k) ?? 0) + 1);
      if (!on.fired.has(RECEIPT)) unreceipted++;
    }
    console.info(`[${OPTION}] ${NODES.length} nodes, changes ${JSON.stringify([...kinds])}`);
    const total = [...kinds.values()].reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThanOrEqual(10);
    expect(unreceipted).toBe(0);
    expect(kinds.size).toBeGreaterThanOrEqual(2);
  }, 600_000);

  it('second look: the option changes real decisions there too', () => {
    let changed = 0;
    for (const n of NODES)
      if (
        turnPotDecide(n, BASE, true).decision.action !== turnPotDecide(n, ON, true).decision.action
      )
        changed++;
    expect(changed).toBeGreaterThanOrEqual(3);
  }, 600_000);

  it('absent decides exactly as off', () => {
    for (const n of NODES.filter((_, i) => i < 150)) {
      const off = turnPotDecide(n, { ...BASE, [OPTION]: false });
      const absent = turnPotDecide(n, BASE);
      expect([absent.decision.action, absent.decision.amount ?? null]).toEqual([
        off.decision.action,
        off.decision.amount ?? null,
      ]);
    }
  }, 300_000);
});
