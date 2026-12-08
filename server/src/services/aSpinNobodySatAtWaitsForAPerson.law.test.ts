/**
 * LAW: A SPIN NOBODY HAS SAT AT CAN WAIT FOR A PERSON, AND THE RULE SHIPS SWITCHED OFF (2026-12-07).
 *
 * Measured on production (read-only, 2026-11-30 .. 2026-12-06): 481 of 504 Spins that dealt had no person in them;
 * since the owner's 2026-12-03 ruling (four horse-seeded Spins at a time) about 36 horse-only Spins and about 1,350
 * Spin hands a day. Rule D of humanDemandHorseSupply.ts lets the owner choose, live, that no horse is the first to
 * sit at a Spin, mirroring rule A for satellites. It is built behind one live setting whose compiled default is OFF.
 * This law pins:
 *   - the setting, its range and its compiled default of 0, and that off changes nothing (the seed budget comes back
 *     unchanged and the top-up gate is never true);
 *   - that with it on only an open-board Spin with a COMPLETE read of zero live seats waits; a Spin holding any seat
 *     (a person, or a horse seated before the switch) is filled as today, and "could not tell" never holds a horse
 *     back (CLAUDE.md 10.86);
 *   - that Heads-Up Sit & Gos and satellite feeders are never touched;
 *   - where the rule is read (the Spin seeding budget and the shared horse top-up) and that it adds no repair job,
 *     sweep, timer, cancellation or money path (10.12);
 *   - the owner's seat-first ladder itself (2026-11-08, sized by the 2026-11-22 and 2026-12-03 rulings) is unchanged.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HUMAN_DEMAND_SUPPLY_OFF,
  SPIN_WAITS_FOR_HUMAN_COMPILED,
  SPIN_WAITS_FOR_HUMAN_SETTING,
  humanDemandSupplySettingsFrom,
  isOpenBoardSpin,
  spinOpeningSeedBudget,
  spinWaitsForHuman,
} from './humanDemandHorseSupply.js';
import {
  COMPILED_RUNTIME_SETTINGS,
  RUNTIME_SETTINGS_REGISTRY,
} from '../engine/runtimeSettings/index.js';
import {
  SNG_BOARD_OPEN_TARGET,
  SNG_LADDER,
  SPIN_BOARD_OPEN_TARGET,
  SPIN_LADDER,
  SEAT_FIRST_OPENING_HORSES,
  HUMAN_ARRIVAL_MAX_MS,
  HUMAN_ARRIVAL_MIN_MS,
} from '../config/seatFirstLadder.js';

const SERVER_SRC = fileURLToPath(new URL('..', import.meta.url));
const read = (rel: string) => readFileSync(join(SERVER_SRC, rel), 'utf8');
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
/** One class method, from its signature to its closing brace at the method's own indent (Prettier-formatted). */
const method = (src: string, signature: string) => {
  const start = src.indexOf(signature);
  if (start < 0) throw new Error(`${signature} not found`);
  const end = src.indexOf('\n  }\n', start);
  return end < 0 ? src.slice(start) : src.slice(start, end + 4);
};

const ON = { ...HUMAN_DEMAND_SUPPLY_OFF, spinWaitsForHuman: true };
const spin = { variant: 'spin' };
const MIN = 60_000;

describe('the switch', () => {
  it('is registered 0..1 with a compiled default of 0, and nothing published reads as off', () => {
    const spec = RUNTIME_SETTINGS_REGISTRY.find((s) => s.key === SPIN_WAITS_FOR_HUMAN_SETTING);
    expect(spec).toBeDefined();
    expect(spec!.kind).toBe('integer');
    expect(spec!.min).toBe(0);
    expect(spec!.max).toBe(1);
    expect(spec!.compiledDefault).toBe(0);
    expect(SPIN_WAITS_FOR_HUMAN_COMPILED).toBe(0);
    expect(humanDemandSupplySettingsFrom(COMPILED_RUNTIME_SETTINGS).spinWaitsForHuman).toBe(false);
    expect(HUMAN_DEMAND_SUPPLY_OFF.spinWaitsForHuman).toBe(false);
  });

  it('only exactly 1 turns it on', () => {
    for (const value of [0, 2, -1, 0.5, Number.NaN])
      expect(
        humanDemandSupplySettingsFrom({
          values: { ...COMPILED_RUNTIME_SETTINGS.values, [SPIN_WAITS_FOR_HUMAN_SETTING]: value },
        }).spinWaitsForHuman,
        String(value)
      ).toBe(false);
    expect(
      humanDemandSupplySettingsFrom({
        values: { ...COMPILED_RUNTIME_SETTINGS.values, [SPIN_WAITS_FOR_HUMAN_SETTING]: 1 },
      }).spinWaitsForHuman
    ).toBe(true);
  });

  it('off is today: every seed budget comes back unchanged and no Spin ever waits', () => {
    const off = humanDemandSupplySettingsFrom(COMPILED_RUNTIME_SETTINGS);
    for (const budget of [0, 1, 2, 3, 4, 12])
      expect(spinOpeningSeedBudget(off, budget)).toBe(budget);
    for (const seats of [0, 1, 2, 3, null]) expect(spinWaitsForHuman(off, spin, seats)).toBe(false);
  });
});

describe('rule D, switched on', () => {
  it('no Spin is horse-seeded', () => {
    for (const budget of [0, 1, 2, 4, 12]) expect(spinOpeningSeedBudget(ON, budget)).toBe(0);
  });

  it('a Spin with a complete read of zero live seats waits for a person', () => {
    expect(spinWaitsForHuman(ON, spin, 0)).toBe(true);
  });

  it('a Spin holding any seat is filled exactly as today', () => {
    for (const seats of [1, 2, 3]) expect(spinWaitsForHuman(ON, spin, seats)).toBe(false);
  });

  it('a seat count that could not be read never holds a horse back', () => {
    for (const seats of [null, Number.NaN, undefined as unknown as null])
      expect(spinWaitsForHuman(ON, spin, seats)).toBe(false);
  });

  it('Heads-Up Sit & Gos, satellite feeders and MTTs are never touched', () => {
    expect(spinWaitsForHuman(ON, { variant: 'sng' }, 0)).toBe(false);
    expect(spinWaitsForHuman(ON, { variant: 'mtt' }, 0)).toBe(false);
    expect(spinWaitsForHuman(ON, { variant: undefined }, 0)).toBe(false);
    expect(
      spinWaitsForHuman(
        ON,
        { variant: 'spin', satellite_target_id: '11111111-1111-4111-8111-111111111111' },
        0
      )
    ).toBe(false);
    expect(isOpenBoardSpin({ variant: 'spin', satellite_target: 'x' })).toBe(false);
    expect(isOpenBoardSpin(spin)).toBe(true);
  });
});

describe('where it is read, and what it does not add', () => {
  const service = code(read('services/TournamentRecurringService.ts'));

  it('the Spin seeding budget passes through rule D', () => {
    const spins = method(service, 'private async checkAndLaunchSpins(');
    expect(spins).toMatch(
      /seedBudget\.left = spinOpeningSeedBudget\(\s*humanDemandSupplySettingsFrom\(engineRuntimeSettings\(\)\.current\(\)\),\s*seedBudget\.left\s*\);/
    );
    // applied before the first board spends it
    expect(spins.indexOf('spinOpeningSeedBudget(')).toBeLessThan(
      spins.indexOf('for (const board of')
    );
  });

  it('the Heads-Up board does not read it', () => {
    const sngs = method(service, 'private async checkAndLaunchSNGs(');
    expect(sngs).toContain("this.seatFirstBoardRoom('sng')");
    expect(sngs).not.toContain('spinOpeningSeedBudget');
  });

  it('the shared top-up asks rule D with the complete seat read, before the held-empty gate', () => {
    const top = method(service, 'async topUpWithHorses(');
    const gate = top.indexOf('spinWaitsForHuman(');
    const held = top.indexOf('seatFirstHeldEmpty(');
    expect(gate).toBeGreaterThan(0);
    expect(held).toBeGreaterThan(gate);
    // the call's own arguments, up to the brace that opens the if body
    expect(top.slice(gate, top.indexOf(') {', gate))).toContain(
      'seatFirstSeatsRead ? liveCount : null'
    );
    expect(top).toMatch(/if \(\s*seatFirst &&\s*spinWaitsForHuman\(/);
    // satellite_target_id and satellite_target MUST be selected so satellite feeders stay exempt.
    expect(top).toContain('satellite_target_id, satellite_target');
    // the flag is set only right after the seat rows were read without error
    expect(top).toMatch(/liveCount = liveSeatRows\.length;\s*seatFirstSeatsRead = true;/);
  });

  it('it moves no money and adds no repair job, sweep, timer or cancellation', () => {
    const lib = code(read('services/humanDemandHorseSupply.ts'));
    const ruleD = lib.slice(lib.indexOf('export function isOpenBoardSpin('));
    for (const banned of [
      'supabase',
      'rpc(',
      'setInterval',
      'setTimeout',
      'cancel',
      'refund',
      'is_horse',
    ])
      expect(ruleD, banned).not.toContain(banned);
  });
});

describe("the owner's seat-first ladder is unchanged (2026-11-08, sized 2026-11-22 and 2026-12-03)", () => {
  it('one horse opens; a Spin waits 60-80 then 30-60 minutes, a Heads-Up 3-4 hours; a person brings the field in 3-7', () => {
    expect(SEAT_FIRST_OPENING_HORSES).toBe(1);
    expect(SPIN_LADDER).toEqual([
      { minMs: 60 * MIN, maxMs: 80 * MIN },
      { minMs: 30 * MIN, maxMs: 60 * MIN },
    ]);
    expect(SNG_LADDER).toEqual([{ minMs: 180 * MIN, maxMs: 240 * MIN }]);
    expect(HUMAN_ARRIVAL_MIN_MS).toBe(3 * MIN);
    expect(HUMAN_ARRIVAL_MAX_MS).toBe(7 * MIN);
    expect(SPIN_BOARD_OPEN_TARGET).toBe(4);
    expect(SNG_BOARD_OPEN_TARGET).toBe(1);
  });
});
