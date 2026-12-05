import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  horseRunItTwiceRuns,
  HORSE_RIT_LOPSIDED_LOW,
  HORSE_RIT_LOPSIDED_HIGH,
} from './HorseRunItTwice.js';
import {
  horseRunItTwiceAnswer,
  horseRunItTwicePricedReceipt,
  horseRunItTwiceRank,
  horseRunItTwiceRunsPriced,
  readRunItTwiceCurve,
  runItTwiceVarianceShare,
  RUN_IT_TWICE_EV_GAP_BB,
  type RunItTwiceRole,
} from './HorseRunItTwicePriced.js';
import { HORSE_RIT_RANK_SAMPLE_IDS } from './HorseRunItTwiceRankSample.test-support.js';
import { indifferenceStyleSeedsFor } from './HorsePersona.js';
import {
  RUN_IT_TWICE_PEOPLE_CURVE,
  type RunItTwicePeopleCurve,
} from './HorseRunItTwicePeople.data.js';
import { drawsIn } from './HorseDecisionRollCensus.test-support.js';
import {
  compileRunItTwicePeopleCurve,
  renderRunItTwicePeopleCurveFile,
  RIT_CURVE_MAX_PERSON_SHARE,
  runItTwicePersonCap,
} from './compileRunItTwicePeopleCurve.js';
import * as HorseRunItTwiceSwitch from './HorseRunItTwiceSwitch.js';
import {
  horseRunItTwiceIsPricedOn,
  receiveHorseRunItTwiceSwitchMessage,
  resetHorseRunItTwiceSwitchForTest,
} from './HorseRunItTwiceSwitch.js';
import {
  OPTION_SWITCH_NAMES,
  OPTION_SWITCH_PLAIN_NAMES,
  OPTION_SWITCH_REFUSED,
  optionSwitchRefusal,
} from './HorseOptionSwitch.js';
import { HORSE_DATA_LEDGER, ledgerReceiptFor } from './HorseDataLedger.js';
import { STYLE_SWITCH_STALE_MS } from './HorseStyleSwitch.js';
import { disarmBrainTelemetryForTest, drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { ServerTableEngine } from './ServerTableEngine.js';
import { LiveHorseDecisionWorkerPool } from './horseDecision/lane.js';

const horses = Array.from(
  { length: 40 },
  (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
);
const equities = [
  null,
  0,
  0.02,
  0.1,
  0.25,
  0.2501,
  0.3,
  0.42,
  0.5,
  0.58,
  0.7,
  0.7499,
  0.75,
  0.9,
  1,
];
const pots = [0, 10, 39.9, 40, 100, 200, 800];
const roles: RunItTwiceRole[] = ['chooser', 'responder'];

describe('horseRunItTwiceIsPriced (default OFF)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    disarmBrainTelemetryForTest();
    drainFires();
    resetHorseRunItTwiceSwitchForTest();
  });

  it('main thread reads OFF with nothing delivered, re-reads immediately on delivery, and fails safe on unregistered, unreadable, malformed or stale messages', () => {
    let now = 1_000_000;
    let wall = 1_760_000_000_000;
    resetHorseRunItTwiceSwitchForTest(
      () => now,
      () => wall
    );
    expect(horseRunItTwiceIsPricedOn(now)).toBe(false);
    const validOn = {
      type: 'STYLE_SWITCH_STATE',
      seq: 1,
      status: 'ok',
      readAtEpochMs: wall,
      config: {
        version: 2,
        style: { version: 1, options: {} },
        options: { horseRunItTwiceIsPriced: 'on' },
      },
    };
    receiveHorseRunItTwiceSwitchMessage(validOn);
    // Zero poll lag: 1 ms later the holder parses the delivered message rather than waiting 60s.
    now += 1;
    expect(OPTION_SWITCH_PLAIN_NAMES.includes('horseRunItTwiceIsPriced')).toBe(false);
    expect(horseRunItTwiceIsPricedOn(now)).toBe(false);
    // Unreadable delivery fails safe to OFF without throwing.
    receiveHorseRunItTwiceSwitchMessage({
      type: 'STYLE_SWITCH_STATE',
      seq: 2,
      status: 'unreadable',
      readAtEpochMs: wall + 1,
      config: null,
    });
    expect(horseRunItTwiceIsPricedOn(now + 1)).toBe(false);
    // Stale wall-clock reading (aged past STYLE_SWITCH_STALE_MS) fails safe to OFF.
    receiveHorseRunItTwiceSwitchMessage({
      ...validOn,
      seq: 3,
      readAtEpochMs: wall - STYLE_SWITCH_STALE_MS - 1_000,
    });
    expect(horseRunItTwiceIsPricedOn(now + 2)).toBe(false);
    // Malformed payloads never throw and leave the switch OFF.
    receiveHorseRunItTwiceSwitchMessage({ junk: true });
    receiveHorseRunItTwiceSwitchMessage(null);
    expect(horseRunItTwiceIsPricedOn(now + STYLE_SWITCH_STALE_MS + 10_000)).toBe(false);
  });

  it('lane.broadcastStyleSwitch delivers STYLE_SWITCH_STATE to the main-thread RIT switch holder', () => {
    const postStyleSwitch = vi.fn();
    const receiveSpy = vi.spyOn(HorseRunItTwiceSwitch, 'receiveHorseRunItTwiceSwitchMessage');
    const poolStandIn = {
      lastStyleSwitch: null,
      clients: [{ postStyleSwitch }],
    };
    const msg = {
      type: 'STYLE_SWITCH_STATE' as const,
      seq: 7,
      status: 'ok' as const,
      readAtEpochMs: Date.now(),
      config: {
        version: 2,
        style: { version: 1, options: {} },
        options: { horseRunItTwiceIsPriced: 'on' },
      },
    };
    LiveHorseDecisionWorkerPool.prototype.broadcastStyleSwitch.call(poolStandIn as never, msg);
    expect(receiveSpy).toHaveBeenCalledTimes(1);
    expect(receiveSpy).toHaveBeenCalledWith(msg);
    expect(postStyleSwitch).toHaveBeenCalledWith(msg);
    expect(horseRunItTwiceIsPricedOn()).toBe(false);
  });

  it('ServerTableEngineRunout.horseRitRuns and horseRitVerdict: default OFF is byte-identical to horseRunItTwiceRuns with zero priced receipts', () => {
    enableBrainTelemetry();
    drainFires();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const proto = ServerTableEngine.prototype as any;
    const makeEngine = (
      handCount: number,
      equityMap: Record<string, number>,
      potBB: number,
      maxRuns: 1 | 2 | 3
    ) => ({
      handCount,
      horseRitOfferEquity: new Map([[handCount, { equity: equityMap, potBB, maxRuns }]]),
      horseRitRuns: proto.horseRitRuns,
      horseRitVerdict: proto.horseRitVerdict,
    });

    for (const horseId of horses.slice(0, 10)) {
      for (const handNumber of [1, 2, 3, 7, 11]) {
        for (const equity of [0.1, 0.5, 0.9] as const) {
          for (const maxRuns of [1, 2, 3] as const) {
            const eng = makeEngine(
              handNumber,
              { [horseId]: equity, opponent: 1 - equity },
              120,
              maxRuns
            );
            const expected = horseRunItTwiceRuns({
              horseId,
              handNumber,
              potBB: 120,
              equity,
              maxRuns,
            });
            expect(eng.horseRitRuns(horseId, 'chooser')).toBe(expected);
            expect(eng.horseRitRuns(horseId, 'responder')).toBe(expected);
            expect(eng.horseRitVerdict(horseId)).toBe(expected === 1 ? 'once' : 'multi');
          }
        }
      }
    }
    const pricedFires = drainFires().filter((f) => f.feature.startsWith('horse_rit_priced_'));
    expect(pricedFires).toEqual([]);
  });

  it('ServerTableEngineRunout.horseRitRuns and horseRitVerdict: when ON, passes role and playersAllIn, returns horseRunItTwiceAnswer, and emits all five receipts', () => {
    enableBrainTelemetry();
    drainFires();
    vi.spyOn(HorseRunItTwiceSwitch, 'horseRunItTwiceIsPricedOn').mockReturnValue(true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const proto = ServerTableEngine.prototype as any;
    const callRuns = (
      horseId: string,
      handCount: number,
      equityMap: Record<string, number> | null,
      potBB: number,
      maxRuns: 1 | 2 | 3,
      role: RunItTwiceRole
    ) => {
      const eng = {
        handCount,
        horseRitOfferEquity: equityMap
          ? new Map([[handCount, { equity: equityMap, potBB, maxRuns }]])
          : new Map(),
        horseRitRuns: proto.horseRitRuns,
        horseRitVerdict: proto.horseRitVerdict,
      };
      return {
        runs: eng.horseRitRuns(horseId, role) as 1 | 2 | 3,
        verdict: eng.horseRitVerdict(horseId) as 'once' | 'multi',
      };
    };

    // Unknown equity -> 1 run + horse_rit_priced_equity_unknown
    const unknown = callRuns(horses[0], 1, null, 120, 3, 'chooser');
    expect(unknown.runs).toBe(1);
    expect(unknown.verdict).toBe('once');

    // Lopsided equity -> 1 run + horse_rit_priced_owner_cut (owner order 2026-11-13)
    const lopsided = callRuns(
      horses[0],
      2,
      { [horses[0]]: 0.05, opponent: 0.95 },
      200,
      3,
      'chooser'
    );
    expect(lopsided.runs).toBe(1);
    expect(lopsided.verdict).toBe('once');

    // 3-way all-in inside the band: verify parity with horseRunItTwiceAnswer across roles and collect
    // the measured_once, measured_multi and measured_three receipts (the answer depends on who the
    // Horse is, so the three answers come from different Horses, never from different hands).
    const seenReasons = new Set<string>();
    for (const horseId of horses) {
      for (let handNumber = 1; handNumber <= 3; handNumber++) {
        const eqMap = { [horseId]: 0.34, opp1: 0.33, opp2: 0.33 };
        for (const role of roles) {
          const expected = horseRunItTwiceAnswer(
            {
              horseId,
              handNumber,
              potBB: 180,
              equity: 0.34,
              maxRuns: 3,
              role,
              playersAllIn: 3,
            },
            true
          );
          const actual = callRuns(horseId, handNumber, eqMap, 180, 3, role);
          expect(actual.runs).toBe(expected.runs);
          if (role === 'responder') {
            expect(actual.runs).not.toBe(3);
            expect(actual.verdict).toBe(expected.runs === 1 ? 'once' : 'multi');
          }
          if (expected.priced) seenReasons.add(horseRunItTwicePricedReceipt(expected.priced));
        }
      }
    }
    const firedFeatures = new Set(drainFires().map((f) => f.feature));
    for (const receipt of [
      'horse_rit_priced_equity_unknown',
      'horse_rit_priced_owner_cut',
      'horse_rit_priced_once',
      'horse_rit_priced_multi',
      'horse_rit_priced_three',
    ]) {
      expect(firedFeatures.has(receipt), receipt).toBe(true);
    }
    expect(seenReasons.has('horse_rit_priced_three')).toBe(true);
  });

  it('off: answers exactly as horseRunItTwiceRuns on every input of the grid', () => {
    let n = 0;
    for (const horseId of horses)
      for (let handNumber = 1; handNumber <= 12; handNumber++)
        for (const equity of equities)
          for (const potBB of pots)
            for (const maxRuns of [1, 2, 3] as const)
              for (const role of roles) {
                const base = horseRunItTwiceRuns({ horseId, handNumber, potBB, equity, maxRuns });
                const a = horseRunItTwiceAnswer(
                  { horseId, handNumber, potBB, equity, maxRuns, role, playersAllIn: 2 },
                  false
                );
                expect(a.runs).toBe(base);
                expect(a.priced).toBeNull();
                n++;
              }
    expect(n).toBeGreaterThan(100000);
  });

  it('chip EV of k runs equals one run: rake and BBJ are taken once (money test still asserts it)', () => {
    expect(RUN_IT_TWICE_EV_GAP_BB).toBe(0);
    const money = readFileSync(join(__dirname, 'RunItTwice.money.test.ts'), 'utf8');
    expect(money).toMatch(/rake and the BBJ fee are deducted exactly ONCE/);
  });

  it('on: never a multi-run at a lopsided equity (owner cut 2026-11-13), never 3 runs from a responder or at maxRuns 2', () => {
    for (const horseId of horses)
      for (let handNumber = 1; handNumber <= 200; handNumber++)
        for (const equity of [
          0,
          0.05,
          0.1,
          0.2,
          HORSE_RIT_LOPSIDED_LOW,
          HORSE_RIT_LOPSIDED_HIGH,
          0.8,
          0.95,
          1,
        ])
          for (const role of roles) {
            const a = horseRunItTwiceRunsPriced({
              horseId,
              handNumber,
              potBB: 300,
              equity,
              maxRuns: 3,
              role,
              playersAllIn: 2,
            });
            expect(a.runs).toBe(1);
            expect(a.reason).toBe('owner_cut_lopsided');
          }
    for (const horseId of horses)
      for (let handNumber = 1; handNumber <= 200; handNumber++) {
        expect(
          horseRunItTwiceRunsPriced({
            horseId,
            handNumber,
            potBB: 300,
            equity: 0.5,
            maxRuns: 3,
            role: 'responder',
            playersAllIn: 2,
          }).runs
        ).not.toBe(3);
        expect(
          horseRunItTwiceRunsPriced({
            horseId,
            handNumber,
            potBB: 300,
            equity: 0.5,
            maxRuns: 2,
            role: 'chooser',
            playersAllIn: 2,
          }).runs
        ).not.toBe(3);
      }
  });

  it('on: unknown equity and maxRuns 1 run once', () => {
    expect(
      horseRunItTwiceRunsPriced({
        horseId: horses[0],
        handNumber: 1,
        potBB: 100,
        equity: null,
        maxRuns: 3,
        role: 'chooser',
        playersAllIn: 2,
      }).reason
    ).toBe('equity_unknown');
    expect(
      horseRunItTwiceRunsPriced({
        horseId: horses[0],
        handNumber: 1,
        potBB: 100,
        equity: 0.5,
        maxRuns: 1,
        role: 'chooser',
        playersAllIn: 2,
      }).reason
    ).toBe('no_multi_allowed');
  });

  // Owner, 2026-12-03: "there are never to be random coin flips in Horse decisions; everything is
  // always decided by math." A measured rate is a statement about a population, so the Horses carry
  // it as a population: each Horse has one fixed rank and answers yes exactly when its rank is below
  // the cell's rate. (The first roll-free version cut every Horse at one half and failed its declared
  // replay: it turned a population rate into a single answer.)
  const cells = (() => {
    const out: {
      role: RunItTwiceRole;
      equity: number;
      potBB: number;
      playersAllIn: number;
    }[] = [];
    for (const role of roles)
      for (const equity of [0.3, 0.42, 0.5, 0.58, 0.7])
        for (const potBB of [10, 40, 100, 200, 800])
          for (const playersAllIn of [2, 3]) out.push({ role, equity, potBB, playersAllIn });
    return out;
  })();
  const rateOf = (c: (typeof cells)[number], field: 'pMulti' | 'pThree') =>
    readRunItTwiceCurve(
      RUN_IT_TWICE_PEOPLE_CURVE,
      field === 'pThree' ? 'chooser' : c.role,
      runItTwiceVarianceShare(c.equity, c.playersAllIn),
      c.potBB,
      field
    );
  /** sup | share of ranks below x - x |: how far the sample's ranks are from uniform */
  const rankGap = (ids: readonly string[]) => {
    const ranks = ids.map(horseRunItTwiceRank).sort((a, b) => a - b);
    let d = 0;
    ranks.forEach((r, i) => {
      d = Math.max(d, Math.abs((i + 1) / ranks.length - r), Math.abs(i / ranks.length - r));
    });
    return d;
  };

  it('on: no coin flip: one Horse in one public cell gives one answer on every hand, and it is its rank against the measured rate', () => {
    for (const c of cells)
      for (const horseId of horses) {
        const at = (handNumber: number) =>
          horseRunItTwiceRunsPriced({ horseId, handNumber, maxRuns: 3, ...c });
        const first = at(1);
        const rank = horseRunItTwiceRank(horseId);
        const pMulti = rateOf(c, 'pMulti');
        const pThree = c.role === 'chooser' ? rateOf(c, 'pThree') : 0;
        expect(first.pMulti).toBe(pMulti);
        expect(first.runs).toBe(rank < pMulti * pThree ? 3 : rank < pMulti ? 2 : 1);
        for (const handNumber of [0, 2, 3, 7, 40, 1000, 123456789])
          expect(at(handNumber)).toEqual(first);
      }
  });

  it('the rank is a fixed number in [0, 1) from the Horse id alone, and uniform over a fixed sample of 400 real Horse ids', () => {
    const ids = HORSE_RIT_RANK_SAMPLE_IDS;
    expect(ids.length).toBe(400);
    expect(new Set(ids).size).toBe(400);
    for (const id of ids) {
      const r = horseRunItTwiceRank(id);
      expect(r).toBeGreaterThanOrEqual(0);
      expect(r).toBeLessThan(1);
      expect(horseRunItTwiceRank(id)).toBe(r);
    }
    // Kolmogorov distance from uniform under the 5% critical value 1.36 / sqrt(n) = 0.068.
    expect(rankGap(ids)).toBeLessThan(1.36 / Math.sqrt(ids.length));
    // Every tenth of the range holds its share of Horses (expected 40; three standard deviations is 18).
    const tenths = new Array<number>(10).fill(0);
    for (const id of ids) tenths[Math.floor(horseRunItTwiceRank(id) * 10)]++;
    for (const n of tenths) {
      expect(n).toBeGreaterThanOrEqual(22);
      expect(n).toBeLessThanOrEqual(58);
    }
    // A Horse that likes running it more (higher persona preference) has the lower rank.
    const byPreference = [...ids].sort(
      (x, y) =>
        indifferenceStyleSeedsFor(x, 'cash').runItTwicePreference -
        indifferenceStyleSeedsFor(y, 'cash').runItTwicePreference
    );
    for (let i = 1; i < byPreference.length; i++)
      expect(horseRunItTwiceRank(byPreference[i])).toBeLessThanOrEqual(
        horseRunItTwiceRank(byPreference[i - 1])
      );
  });

  it('on: the share of Horses that say yes in a cell is the cell rate, and the share that say three is rate x P(3 | multi) (400 real Horse ids)', () => {
    const ids = HORSE_RIT_RANK_SAMPLE_IDS;
    // The share of ranks below p differs from p by at most the sample's distance from uniform.
    const tol = rankGap(ids) + 1e-9;
    let sawOnce = 0;
    let sawMulti = 0;
    let sawThree = 0;
    for (const c of cells) {
      const pMulti = rateOf(c, 'pMulti');
      const pThree = c.role === 'chooser' ? rateOf(c, 'pThree') : 0;
      let multi = 0;
      let three = 0;
      for (const horseId of ids) {
        const runs = horseRunItTwiceRunsPriced({ horseId, handNumber: 1, maxRuns: 3, ...c }).runs;
        if (runs > 1) multi++;
        if (runs === 3) three++;
      }
      expect(Math.abs(multi / ids.length - pMulti)).toBeLessThanOrEqual(tol);
      expect(Math.abs(three / ids.length - pMulti * pThree)).toBeLessThanOrEqual(tol);
      // "Sometimes, not all the time": in every cell some Horses say yes and some say no.
      expect(multi).toBeGreaterThan(0);
      expect(multi).toBeLessThan(ids.length);
      sawOnce += ids.length - multi;
      sawMulti += multi - three;
      sawThree += three;
    }
    expect(sawOnce).toBeGreaterThan(0);
    expect(sawMulti).toBeGreaterThan(0);
    expect(sawThree).toBeGreaterThan(0);
  });

  it('on: nested and ordered: a Horse that says three also says more than once, and a Horse of lower rank never answers less', () => {
    const byRank = [...HORSE_RIT_RANK_SAMPLE_IDS].sort(
      (a, b) => horseRunItTwiceRank(a) - horseRunItTwiceRank(b)
    );
    for (const c of cells) {
      let previous = 3;
      for (const horseId of byRank) {
        const three = horseRunItTwiceRunsPriced({ horseId, handNumber: 1, maxRuns: 3, ...c }).runs;
        const two = horseRunItTwiceRunsPriced({ horseId, handNumber: 1, maxRuns: 2, ...c }).runs;
        if (three === 3) expect(c.role).toBe('chooser');
        // The same Horse, asked with a ceiling of two: three becomes two, and yes stays yes.
        expect(two).toBe(Math.min(2, three));
        expect(three).toBeLessThanOrEqual(previous);
        previous = three;
      }
    }
  });

  it('on: an injected curve is answered by rank: yes below the rate, three below rate x P(3 | multi), never from a responder', () => {
    const flat = (pMulti: number, pThree: number): RunItTwicePeopleCurve => {
      const grid = (v: number) =>
        RUN_IT_TWICE_PEOPLE_CURVE.varianceGrid.map(() =>
          RUN_IT_TWICE_PEOPLE_CURVE.lnPotGrid.map(() => v)
        );
      const role = (base: RunItTwicePeopleCurve['roles']['chooser']) => ({
        ...base,
        pMulti: grid(pMulti),
        pThree: grid(pThree),
      });
      return {
        ...RUN_IT_TWICE_PEOPLE_CURVE,
        roles: {
          chooser: role(RUN_IT_TWICE_PEOPLE_CURVE.roles.chooser),
          responder: role(RUN_IT_TWICE_PEOPLE_CURVE.roles.responder),
        },
      };
    };
    for (const horseId of HORSE_RIT_RANK_SAMPLE_IDS) {
      const rank = horseRunItTwiceRank(horseId);
      const input = { horseId, handNumber: 9, potBB: 150, equity: 0.5, playersAllIn: 2 };
      const run = (role: RunItTwiceRole, maxRuns: 2 | 3, pMulti: number, pThree: number): number =>
        horseRunItTwiceRunsPriced({ ...input, role, maxRuns }, flat(pMulti, pThree)).runs;
      expect(run('chooser', 3, 0.3, 0.5)).toBe(rank < 0.15 ? 3 : rank < 0.3 ? 2 : 1);
      expect(run('chooser', 2, 0.3, 0.5)).toBe(rank < 0.3 ? 2 : 1);
      expect(run('responder', 3, 0.3, 0.5)).toBe(rank < 0.3 ? 2 : 1);
      expect(run('chooser', 3, 1, 1)).toBe(3);
      expect(run('chooser', 3, 0, 1)).toBe(1);
      expect(run('responder', 3, 1, 1)).toBe(2);
    }
  });

  it('the people curve is not one person: nobody carries more than one fifth of a cell (compiler cap), and the committed curve is that curve', () => {
    expect(RIT_CURVE_MAX_PERSON_SHARE).toBe(0.2);
    // The cap itself: nobody above the share afterwards, small weights untouched, nothing when already fine.
    const share = (w: number[], c: number) => {
      const kept = w.map((x) => Math.min(x, c));
      return Math.max(...kept) / kept.reduce((a, b) => a + b, 0);
    };
    for (const w of [
      [300, 40, 30, 20, 10, 5, 5, 3, 2, 1],
      [50, 50, 50, 1, 1, 1, 1, 1],
      [9, 8, 7, 6, 5, 4, 3, 2, 1],
      [100, 1, 1, 1, 1, 1],
    ]) {
      const c = runItTwicePersonCap(w, 0.2);
      expect(share(w, c)).toBeLessThanOrEqual(0.2 + 1e-9);
      expect(c).toBeGreaterThanOrEqual(Math.min(...w));
    }
    expect(runItTwicePersonCap([1, 1, 1, 1, 1, 1], 0.2)).toBe(Infinity);
    // Fewer than five people cannot meet one fifth: the cell carries no weight of its own.
    expect(runItTwicePersonCap([10, 5, 1], 0.2)).toBe(0);
    // One person who answers 300 times and always declines, nine people who mostly accept.
    const rows: Parameters<typeof compileRunItTwicePeopleCurve>[0][number][] = [];
    for (let i = 0; i < 300; i++)
      rows.push({
        role: 'responder' as const,
        runs: 1,
        equity: 0.5,
        potBB: 100,
        playersAllIn: 2,
        person: 'regular',
      });
    for (let p = 0; p < 9; p++)
      for (let i = 0; i < 10; i++)
        rows.push({
          role: 'responder' as const,
          runs: i < 8 ? 2 : 1,
          equity: 0.5,
          potBB: 100,
          playersAllIn: 2,
          person: `visitor${p}`,
        });
    const open = compileRunItTwicePeopleCurve(rows, { source: 's', window: 'w' });
    const capped = compileRunItTwicePeopleCurve(rows, {
      source: 's',
      window: 'w',
      maxPersonShare: 0.2,
    });
    // Uncapped the regular decides it (90 x 0.8 of 390 answers accept: 0.18); capped he is one
    // fifth of the weight (0.8 x 0.8 = 0.64).
    expect(open.version).toBe(1);
    expect(open.roles.responder.pooledMulti).toBeCloseTo(72 / 390, 3);
    expect(capped.version).toBe(2);
    expect(capped.maxPersonShare).toBe(0.2);
    expect(capped.roles.responder.pooledMulti).toBeCloseTo(0.64, 3);
    expect(capped.roles.responder.pMulti[20][3]).toBeGreaterThan(0.55);
    expect(open.roles.responder.pMulti[20][3]).toBeLessThan(0.25);
    expect(JSON.stringify(capped)).not.toMatch(/regular|visitor/);
    expect(() =>
      compileRunItTwicePeopleCurve([{ ...rows[0], person: undefined }], {
        source: 's',
        window: 'w',
        maxPersonShare: 0.2,
      })
    ).toThrow();
    // The committed curve is version 2 with the declared cap, from the same 789 stored rows.
    expect(RUN_IT_TWICE_PEOPLE_CURVE.version).toBe(2);
    expect(RUN_IT_TWICE_PEOPLE_CURVE.maxPersonShare).toBe(RIT_CURVE_MAX_PERSON_SHARE);
    expect(RUN_IT_TWICE_PEOPLE_CURVE.source).toContain(
      '9752793ffeb91f93e38bc209f4cbdf61e0ed172ca517c195f22c60dc126d6291'
    );
  });

  // Guard for all five of this lane's priced Hold'em options (handoff 4.6): the priced modules
  // hold no random draw by the all-games roll census scanner (#12660) and build no hash-to-unit
  // draw of their own under another name (the scanner knows a draw by its name; the run-it-twice
  // roll was a local FNV hash called bucket01, which it could not see).
  it('the five priced modules of this lane draw nothing: no generator, no hand-keyed hash', () => {
    const stripComments = (src: string) =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const file of [
      'HorseSlowplayPriced.ts',
      'HorsePlayersBehindBluffPriced.ts',
      'HorseShortDeckMultiwayPriced.ts',
      'HorseV78CommittingBluffRaisePriced.ts',
      'HorseRunItTwicePriced.ts',
      'HorseRunItTwiceCell.ts',
    ]) {
      const source = readFileSync(join(__dirname, file), 'utf8');
      expect(drawsIn(`engine/${file}`, source), file).toEqual([]);
      if (file === 'HorseRunItTwicePriced.ts') {
        // The priced answer reads nothing of the decision's moment: no hand number, clock or table.
        const priced = source.slice(
          source.indexOf('export function horseRunItTwiceRank'),
          source.indexOf('export function horseRunItTwiceAnswer')
        );
        expect(priced).toContain('export function horseRunItTwiceRunsPriced');
        expect(priced).not.toMatch(/handNumber|Date\.|performance\.|tableId/);
      }
      const code = stripComments(source);
      expect(
        code.match(
          /0x811c9dc5|0x01000193|4294967296|0x100000000|Math\.imul|Math\.random|fastRandom|createHash|handNumber\s*[%^*]/g
        ),
        file
      ).toBeNull();
    }
  });

  it('on: deterministic (a replay answers the same)', () => {
    for (const horseId of horses.slice(0, 5))
      for (let handNumber = 1; handNumber <= 100; handNumber++) {
        const i = {
          horseId,
          handNumber,
          potBB: 120,
          equity: 0.47,
          maxRuns: 3 as const,
          role: 'chooser' as const,
          playersAllIn: 2,
        };
        expect(horseRunItTwiceRunsPriced(i)).toEqual(horseRunItTwiceRunsPriced(i));
      }
  });

  it('variance share is 1 at the fair share and falls toward the extremes, for 2 and 3 players all in', () => {
    expect(runItTwiceVarianceShare(0.5, 2)).toBeCloseTo(1);
    expect(runItTwiceVarianceShare(1 / 3, 3)).toBeCloseTo(1);
    expect(runItTwiceVarianceShare(0.1, 2)).toBeCloseTo(0.36);
  });

  it('the compiler is deterministic and reads no identity; the committed curve has the declared grid', () => {
    const rows = [
      { role: 'chooser' as const, runs: 2, equity: 0.5, potBB: 100, playersAllIn: 2 },
      { role: 'chooser' as const, runs: 1, equity: 0.6, potBB: 50, playersAllIn: 2 },
      { role: 'responder' as const, runs: 1, equity: 0.4, potBB: 200, playersAllIn: 2 },
    ];
    const a = renderRunItTwicePeopleCurveFile(
      compileRunItTwicePeopleCurve(rows, { source: 's', window: 'w' })
    );
    const b = renderRunItTwicePeopleCurveFile(
      compileRunItTwicePeopleCurve(rows, { source: 's', window: 'w' })
    );
    expect(a).toBe(b);
    expect(a).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    const c = RUN_IT_TWICE_PEOPLE_CURVE;
    expect(c.varianceGrid.length).toBe(21);
    expect(c.lnPotGrid.length).toBe(7);
    expect(c.roles.chooser.n).toBe(376);
    expect(c.roles.responder.n).toBe(413);
    expect(JSON.stringify(c)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it('registers horseRunItTwiceIsPriced and all five horse_rit_priced_* receipts in HorseDataLedger while staying strictly in OPTION_SWITCH_REFUSED', () => {
    expect(
      HORSE_DATA_LEDGER.some((e) => e.kind === 'flag' && e.key === 'horseRunItTwiceIsPriced')
    ).toBe(true);
    for (const receipt of [
      'horse_rit_priced_owner_cut',
      'horse_rit_priced_equity_unknown',
      'horse_rit_priced_three',
      'horse_rit_priced_multi',
      'horse_rit_priced_once',
    ]) {
      expect(ledgerReceiptFor(receipt)?.key, receipt).toBe(receipt);
    }
    expect(OPTION_SWITCH_NAMES).not.toContain('horseRunItTwiceIsPriced');
    expect(Object.keys(OPTION_SWITCH_REFUSED)).toContain('horseRunItTwiceIsPriced');
    expect(optionSwitchRefusal('horseRunItTwiceIsPriced')).toBeTruthy();
  });
});
