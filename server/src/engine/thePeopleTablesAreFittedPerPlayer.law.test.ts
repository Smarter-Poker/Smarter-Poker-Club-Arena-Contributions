/**
 * LAW thePeopleTablesAreFittedPerPlayer (option omahaPeopleTablesArePerPlayer, default OFF; PLO lead-16 worker
 * people-tables 2026-12-08; docs/horse-option-authority.d/omahaPeopleTablesArePerPlayer.md).
 *
 *  1. DOMINANCE: every served row of every per-player Omaha people table names its people, and in none does the top
 *     player hold more than 1/3 of the weight or the top three more than 2/3.
 *  2. THE ESTIMATOR counts each person once: one 300-observation person and twenty 2-observation people give a cell
 *     near the twenty's rate, never his (mutation i, the pooled-by-hands tally, fails this), and the same people with
 *     indistinguishable rates (so the weights follow the observations and he holds most of the weight) give NO served
 *     cell (mutation ii, the dominance check removed, fails this).
 *  3. ONE DOOR: no engine file but HorseOmahaPeopleTables.ts imports a live or per-player Omaha people table.
 *  4. INSIDE THE FRAME no door returns a pooled table, outside it none returns a per-player one; with the option on a
 *     real PLO4/PLO5 cash decision reads the people tables only per player (0 pooled reads), and with it off only pooled.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { OMAHA_FACING_BET_PEOPLE_PRIOR_DATA } from './HorseOmahaFacingBetPeoplePrior.data.js';
import { OMAHA_FACING_BET_PEOPLE_PRIOR_PER_PLAYER } from './HorseOmahaFacingBetPeoplePrior.perPlayer.data.js';
import { OMAHA_MULTIWAY_RIVER_FOLD_PER_PLAYER } from './HorseOmahaMultiwayRiverFold.perPlayer.data.js';
import { OMAHA_PEOPLE_FOLD_PER_PLAYER } from './HorseOmahaPeopleFold.perPlayer.data.js';
import { OMAHA_PEOPLE_PRIOR_HIDDEN_PER_PLAYER } from './HorseOmahaPeoplePriorHidden.perPlayer.data.js';
import {
  OMAHA_PEOPLE_RAISE_FOLD_PER_PLAYER_CELLS,
  OMAHA_PEOPLE_RAISE_FOLD_PER_PLAYER_META,
} from './HorseOmahaPeopleRaiseFold.perPlayer.data.js';
import {
  countOmahaPeopleTableReads,
  omahaFacingBetPeopleTable,
  omahaMultiwayRiverFoldCells,
  omahaPeopleFoldCells,
  omahaPeoplePriorHiddenTable,
  omahaPeopleRaiseFoldCells,
  omahaRiverPotTable,
  omahaTurnLinePeopleTable,
  omahaTurnPotPairedRiverTable,
  omahaTurnPotTable,
  withOmahaPeopleTablesPerPlayer,
} from './HorseOmahaPeopleTables.js';
import { OMAHA_RIVER_POT_PRIOR_PER_PLAYER } from './HorseOmahaRiverPotPrior.perPlayer.data.js';
import { OMAHA_TURN_LINE_PEOPLE_PRIOR_PER_PLAYER } from './HorseOmahaTurnLinePeoplePrior.perPlayer.data.js';
import {
  OMAHA_TURN_POT_PAIRED_RIVER_PER_PLAYER,
  OMAHA_TURN_POT_PRIOR_PER_PLAYER,
} from './HorseOmahaTurnPotPrior.perPlayer.data.js';
import { turnPotDecide } from './HorseOmahaTurnPotPrior.test-support.js';

const LIB = join(__dirname, '../../../scripts/ops/people-per-player-fit-lib.mjs');
type Meta = { bettors?: number; topWeight?: number; top3Weight?: number; merged?: boolean };
/** Every served row of every per-player table: a row with people evidence (n > 0 or a count array). */
function servedRows(): [string, Meta][] {
  const out: [string, Meta][] = [];
  const walk = (name: string, o: unknown): void => {
    if (!o || typeof o !== 'object') return;
    const r = o as Record<string, unknown>;
    const n = (r.n ?? r.shown) as number | undefined;
    if (
      typeof n === 'number' &&
      n > 0 &&
      ('share' in r || 'core' in r || 'fold' in r || 'shown' in r || 'checkDown' in r)
    ) {
      out.push([name, r as Meta]);
      return;
    }
    for (const [k, v] of Object.entries(r))
      if (k !== 'families' && k !== 'perPlayer') walk(`${name}.${k}`, v);
  };
  walk('facingBet', OMAHA_FACING_BET_PEOPLE_PRIOR_PER_PLAYER);
  walk('hidden', OMAHA_PEOPLE_PRIOR_HIDDEN_PER_PLAYER);
  walk('riverPot', OMAHA_RIVER_POT_PRIOR_PER_PLAYER);
  walk('turnPot', OMAHA_TURN_POT_PRIOR_PER_PLAYER);
  walk('pairedRiver', OMAHA_TURN_POT_PAIRED_RIVER_PER_PLAYER);
  walk('turnLine', OMAHA_TURN_LINE_PEOPLE_PRIOR_PER_PLAYER);
  walk('fold', OMAHA_PEOPLE_FOLD_PER_PLAYER.cells);
  walk('multiwayRiverFold', OMAHA_MULTIWAY_RIVER_FOLD_PER_PLAYER.cells);
  for (const k of Object.keys(OMAHA_PEOPLE_RAISE_FOLD_PER_PLAYER_CELLS)) {
    const bare = k.slice(k.indexOf('|') + 1);
    out.push([`raiseFold.${k}`, OMAHA_PEOPLE_RAISE_FOLD_PER_PLAYER_META[bare] as Meta]);
  }
  return out;
}

describe('LAW thePeopleTablesAreFittedPerPlayer', () => {
  it('1. every served per-player row: top player <= 1/3, top three <= 2/3 of its weight, people named', () => {
    const rows = servedRows();
    expect(rows.length).toBeGreaterThanOrEqual(300);
    const bad = rows.filter(
      ([, m]) =>
        !m ||
        !(m.bettors! >= 1) ||
        !(m.topWeight! <= 1 / 3 + 1e-9) ||
        !(m.top3Weight! <= 2 / 3 + 1e-9) ||
        typeof m.merged !== 'boolean'
    );
    expect(bad.map(([k]) => k)).toEqual([]);
  });

  it('2. the estimator counts each person once (fails pooled by hands) and never serves a dominated cell (fails without the check)', async () => {
    const lib = (await import(LIB)) as {
      PerPlayerLedger: new () => { add: (k: string, p: string, f: Record<string, number>) => void };
      fitPerPlayerUnit: (
        l: unknown,
        u: (g: { n: number; k: number }) => { n: number; k: number },
        o: { familyOf: (k: string) => string }
      ) => { cells: Record<string, { mu: number; topWeight: number; top3Weight: number }> };
    };
    const fit = (big: (i: number) => number, small: (p: number, i: number) => number) => {
      const L = new lib.PerPlayerLedger();
      for (let i = 0; i < 300; i++) L.add('cell', 'big', { n: 1, k: big(i) });
      for (let p = 0; p < 20; p++)
        for (let i = 0; i < 2; i++) L.add('cell', `p${p}`, { n: 1, k: small(p, i) });
      return lib.fitPerPlayerUnit(L, (g) => ({ n: g.n, k: g.k }), { familyOf: () => 'f' }).cells;
    };
    // heterogeneous: he folds 90%, the twenty about a third: pooled would be ~.83
    const het = fit(
      (i) => (i < 270 ? 1 : 0),
      (p, i) => ((p + i) % 3 === 0 ? 1 : 0)
    );
    expect(het.cell).toBeDefined();
    expect(het.cell.mu).toBeLessThan(0.5);
    expect(het.cell.topWeight).toBeLessThanOrEqual(1 / 3);
    // homogeneous (everyone 30%): no spread between people, so weights follow observations and he holds most of the
    // weight: the cell (and its family) must not be served
    const hom = fit(
      (i) => (i % 10 < 3 ? 1 : 0),
      (p, i) => ((p * 2 + i) % 10 < 3 ? 1 : 0)
    );
    expect(Object.keys(hom)).toEqual([]);
    for (const c of Object.values(hom)) {
      expect(c.topWeight).toBeLessThanOrEqual(1 / 3);
      expect(c.top3Weight).toBeLessThanOrEqual(2 / 3);
    }
  });

  it('3. one door: no engine file but HorseOmahaPeopleTables.ts imports an Omaha people table', () => {
    const TABLES =
      /from '\.\/(HorseOmahaFacingBetPeoplePrior\.data|HorseOmahaPeoplePriorHidden\.data|HorseOmahaRiverPotPrior\.data|HorseOmahaTurnPotPrior\.data|HorseOmahaTurnLinePeoplePrior\.data|HorseOmahaPeopleRaiseFold\.data|HorseOmahaPeopleFoldTables|HorseOmahaMultiwayRiverFoldTables|[A-Za-z]+\.perPlayer\.data)\b/;
    const offenders: string[] = [];
    const dirs = [__dirname, join(__dirname, '..', 'benchmark'), join(__dirname, '..', 'services')];
    for (const dir of dirs)
      for (const f of readdirSync(dir)) {
        if (!f.endsWith('.ts') || /\.test\.ts$|test-support\.ts$|\.data\.ts$/.test(f)) continue;
        if (f === 'HorseOmahaPeopleTables.ts') continue;
        const src = readFileSync(join(dir, f), 'utf8');
        for (const line of src.split('\n'))
          if (/^\s*import\b/.test(line) || /^\s*\} from/.test(line))
            if (TABLES.test(line) && !/^\s*import type\b/.test(line))
              offenders.push(`${f}: ${line.trim()}`);
      }
    expect(offenders).toEqual([]);
  });

  it('4a. inside the frame every door returns the per-player table, outside the pooled one', () => {
    const doors = [
      omahaFacingBetPeopleTable,
      omahaPeoplePriorHiddenTable,
      omahaRiverPotTable,
      omahaTurnPotTable,
      omahaTurnPotPairedRiverTable,
      omahaTurnLinePeopleTable,
      omahaPeopleFoldCells,
      omahaMultiwayRiverFoldCells,
      omahaPeopleRaiseFoldCells,
    ] as (() => unknown)[];
    const per = [
      OMAHA_FACING_BET_PEOPLE_PRIOR_PER_PLAYER,
      OMAHA_PEOPLE_PRIOR_HIDDEN_PER_PLAYER,
      OMAHA_RIVER_POT_PRIOR_PER_PLAYER,
      OMAHA_TURN_POT_PRIOR_PER_PLAYER,
      OMAHA_TURN_POT_PAIRED_RIVER_PER_PLAYER,
      OMAHA_TURN_LINE_PEOPLE_PRIOR_PER_PLAYER,
      OMAHA_PEOPLE_FOLD_PER_PLAYER.cells,
      OMAHA_MULTIWAY_RIVER_FOLD_PER_PLAYER.cells,
      OMAHA_PEOPLE_RAISE_FOLD_PER_PLAYER_CELLS,
    ];
    const inside = countOmahaPeopleTableReads(() =>
      withOmahaPeopleTablesPerPlayer(true, () => doors.map((d) => d()))
    );
    expect(inside.pooled).toBe(0);
    expect(inside.perPlayer).toBe(doors.length);
    inside.result.forEach((t, i) => expect(t).toBe(per[i]));
    const outside = countOmahaPeopleTableReads(() => doors.map((d) => d()));
    expect(outside.perPlayer).toBe(0);
    outside.result.forEach((t, i) => expect(t).not.toBe(per[i]));
    expect(omahaFacingBetPeopleTable()).toBe(OMAHA_FACING_BET_PEOPLE_PRIOR_DATA);
  });

  it('4b. real PLO4/PLO5 cash decisions: option on reads only per-player tables, off only pooled ones', () => {
    const BASE = {
      omahaFacingBetEv: true,
      omahaFacingBetPriorIsPeopleMeasured: true,
      omahaPeoplePriorCountsHiddenBets: true,
      omahaTurnFacingBetPriorIsLineSplit: true,
      omahaRiverBetPriorIsPotTypeSplit: true,
      omahaMultiwayRiverBetPriorIsPeopleMeasured: true,
      omahaRiverBluffIsPricedOnPeopleFolds: true,
      omahaRiverBluffIsPricedOnBlockers: true,
      omahaMultiwayRiverBluffIsPricedOnBlockers: true,
      omahaReraisedPotFoldReraiseIsPriced: true,
      omahaFlopPressureCapIsPriced: true,
      omahaFlopRaiseIsPriced: true,
    };
    const nodes = [
      'HorseOmahaTurnPotPrior',
      'HorseOmahaBluffRollIsPriced',
      'HorseOmahaPeopleRaiseFold',
    ]
      .flatMap((f) =>
        gunzipSync(readFileSync(join(__dirname, `${f}.states.ndjson.gz`)))
          .toString('utf8')
          .split('\n')
          .filter((l) => l.trim())
          .map((l) => JSON.parse(l) as { gs: { gameVariant?: string }; player: unknown })
      )
      .filter((n) => ['plo4', 'plo5'].includes(String(n.gs.gameVariant ?? '').toLowerCase()))
      .filter((_, i) => i < 150);
    expect(nodes.length).toBeGreaterThanOrEqual(100);
    let onReads = 0;
    let offReads = 0;
    for (const n of nodes) {
      const on = countOmahaPeopleTableReads(() =>
        turnPotDecide(n as never, { ...BASE, omahaPeopleTablesArePerPlayer: true }, false, 1, false)
      );
      expect(on.pooled).toBe(0);
      onReads += on.perPlayer;
      const off = countOmahaPeopleTableReads(() =>
        turnPotDecide(n as never, BASE, false, 1, false)
      );
      expect(off.perPlayer).toBe(0);
      offReads += off.pooled;
    }
    expect(onReads).toBeGreaterThan(0);
    expect(offReads).toBeGreaterThan(0);
  }, 300_000);
});
