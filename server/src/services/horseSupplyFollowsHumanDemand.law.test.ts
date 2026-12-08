/**
 * LAW: HORSE SUPPLY FOLLOWS HUMAN DEMAND IN TOURNAMENTS (2026-12-06, owner order: far fewer horse-only hands).
 *
 * Measured over seven Chicago days (2026-11-29 to 2026-12-05): 139 satellites dealt 61,570 hands with no person in
 * any of them. A scheduled satellite now gets no horse until a person is entered, and an ordinary paid MTT with
 * nobody in it runs a smaller field. Both are decisions about how many horses the fleet SENDS, made in one place
 * (humanDemandHorseSupply.ts) and switchable live. This law pins:
 *   - the rule and its three live settings, with their compiled defaults;
 *   - every owner exemption (free entry, Nightly 20K, 40 Chip Freezeouts, Sunday events, pinned events, Spins and
 *     Sit & Gos, the fixed Sit & Go feeders);
 *   - that a guaranteed event is never planned below its guarantee cover;
 *   - that "could not tell" supplies the normal field;
 *   - that the rule sits only at the supply decision and is never read by payout, refund or stat code
 *     (CLAUDE.md 10.5), and adds no repair job, sweep or monitor (10.12).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MTT_NO_HUMAN_FIELD_FRACTION_SETTING,
  MTT_NO_HUMAN_FIELD_SCOPE_SETTING,
  SATELLITE_WAITS_FOR_HUMAN_SETTING,
  fieldGoalForDemand,
  humanDemandSupplySettingsFrom,
  satelliteWaitsForHuman,
  smallerFieldApplies,
} from './humanDemandHorseSupply.js';
import {
  COMPILED_RUNTIME_SETTINGS,
  RUNTIME_SETTINGS_REGISTRY,
} from '../engine/runtimeSettings/index.js';
import {
  FREE_ENTRY_FIELD_MAX,
  FREE_ENTRY_FIELD_MIN,
  mttPrestartPlan,
} from './mttHorseArrivalPlan.js';
import {
  EMPTY_PAST_START_CANCEL_AFTER_MS,
  shouldCancelEmptyPastStartEvent,
} from '../tournament/emptyPastStartEvent.js';

const SERVER_SRC = fileURLToPath(new URL('..', import.meta.url));
const read = (rel: string) => readFileSync(join(SERVER_SRC, rel), 'utf8');

const all = {
  satelliteWaitsForHuman: true,
  mttNoHumanFieldScope: 2 as const,
  mttNoHumanFieldFraction: 0.5,
  guaranteedMttWaitsForHuman: false,
  spinWaitsForHuman: false,
  guaranteedMttHoldsThroughLateRegistration: false,
};
const satellite = {
  format_contract: 'mtt-v2',
  name: 'Satellite Into Nightly 20K (NLH)',
  buy_in_amount: 4.5,
  guaranteed_prize: 0,
  satellite_target_id: '22222222-2222-4222-8222-222222222222',
};
const ordinary = { format_contract: 'mtt-v2', name: 'Night Owl Special (NLH)', buy_in_amount: 18 };

describe('horse supply follows human demand in tournaments', () => {
  it('the three settings are registered, live, and compiled OFF per owner directive (2026-12-07)', () => {
    const spec = (key: string) => RUNTIME_SETTINGS_REGISTRY.find((s) => s.key === key);
    expect(spec(SATELLITE_WAITS_FOR_HUMAN_SETTING)).toMatchObject({
      min: 0,
      max: 1,
      compiledDefault: 0,
    });
    expect(spec(MTT_NO_HUMAN_FIELD_SCOPE_SETTING)).toMatchObject({
      min: 0,
      max: 2,
      compiledDefault: 0,
    });
    expect(spec(MTT_NO_HUMAN_FIELD_FRACTION_SETTING)).toMatchObject({
      kind: 'number',
      max: 1,
      compiledDefault: 0.5,
    });
    expect(humanDemandSupplySettingsFrom(COMPILED_RUNTIME_SETTINGS)).toEqual({
      satelliteWaitsForHuman: false,
      mttNoHumanFieldScope: 0,
      mttNoHumanFieldFraction: 0.5,
      // rule C (2026-12-07) is built and compiled OFF; aGuaranteedMttNobodyEnteredIsNotDealt.law.test.ts pins it
      guaranteedMttWaitsForHuman: false,
      // rule D (2026-12-07) is built and compiled OFF; aSpinNobodySatAtWaitsForAPerson.law.test.ts pins it
      spinWaitsForHuman: false,
      guaranteedMttHoldsThroughLateRegistration: false,
    });
  });

  it('a scheduled satellite gets no horse until a person is entered, and unknown is not "nobody"', () => {
    expect(satelliteWaitsForHuman(all, satellite, false, true)).toBe(true);
    expect(satelliteWaitsForHuman(all, satellite, true, false)).toBe(false);
    expect(satelliteWaitsForHuman(all, satellite, null, null)).toBe(false);
    // entrants already in it (the person left, or horses registered before the rule): filled and played, never
    // left below a starting field in an event the empty-event cancel can no longer end
    expect(satelliteWaitsForHuman(all, satellite, false, false)).toBe(false);
    expect(
      satelliteWaitsForHuman(all, { ...satellite, format_contract: 'sng-v1' }, false, true)
    ).toBe(false);
  });

  it('a satellite nobody entered ends through the existing empty-event cancel: a minute past start while the fleet holds its horses out, thirty otherwise', () => {
    const start = Date.parse('2026-12-06T20:00:00Z');
    const empty = {
      seatFirst: false,
      poolFinalized: false,
      rosterCount: 0,
      currentPlayers: 0,
      startTimeMs: start,
      nowMs: start + EMPTY_PAST_START_CANCEL_AFTER_MS,
      // the past-start top-up asked and, with nobody entered, added nobody
      emptyTopUps: 1,
    };
    expect(shouldCancelEmptyPastStartEvent(empty)).toBe(true);
    expect(shouldCancelEmptyPastStartEvent({ ...empty, nowMs: start + 60_000 })).toBe(false);
    // the fleet's own answer "no horse enters before a person" ends it at one minute (2026-12-07):
    // thirty minutes left every empty satellite counted as a late start
    const held = { ...empty, emptyTopUps: 0, heldForDemand: true };
    expect(shouldCancelEmptyPastStartEvent({ ...held, nowMs: start + 60_000 })).toBe(true);
    expect(shouldCancelEmptyPastStartEvent({ ...held, nowMs: start + 59_999 })).toBe(false);
    // a person who is entered keeps it alive and the fleet fills it
    expect(shouldCancelEmptyPastStartEvent({ ...empty, rosterCount: 1, currentPlayers: 1 })).toBe(
      false
    );
    expect(
      shouldCancelEmptyPastStartEvent({
        ...held,
        nowMs: start + 60_000,
        rosterCount: 1,
        currentPlayers: 1,
      })
    ).toBe(false);
  });

  it('a guaranteed event is never planned below its guarantee cover, at any fraction', () => {
    const guaranteed = { ...ordinary, guaranteed_prize: 750 };
    for (const fraction of [0.1, 0.25, 0.5, 0.9])
      for (const cover of [28, 42, 56, 70, 200])
        for (let normal = cover + 1; normal <= cover + 80; normal += 7) {
          const goal = fieldGoalForDemand({
            settings: { ...all, mttNoHumanFieldFraction: fraction },
            event: guaranteed,
            humanEntered: false,
            normalGoal: normal,
            coveringEntries: cover,
          });
          expect(goal).toBeGreaterThan(cover);
          expect(goal).toBeLessThanOrEqual(normal);
        }
    // and at the compiled scope a guaranteed event is not touched at all
    expect(smallerFieldApplies({ ...all, mttNoHumanFieldScope: 1 }, guaranteed)).toBe(false);
  });

  it('every owner exemption keeps its normal field', () => {
    const exempt = [
      { ...ordinary, free_buy: true, buy_in_amount: 0, name: 'Prime Time Free Buy (NLH)' },
      { ...ordinary, buy_in_amount: 0, buy_in_fee: 0, name: 'Coffee Break Freeroll' },
      { ...ordinary, name: 'Nightly 20K (NLH)', guaranteed_prize: 20000 },
      { ...ordinary, name: '40 Chip Freezeout - 1.5K GTD (NLH)', guaranteed_prize: 1500 },
      { ...ordinary, name: '40 Chip Bounty Freezeout - 2.5K GTD (NLH)', guaranteed_prize: 2500 },
      { ...ordinary, name: 'Sunday Funday Prime Time', guaranteed_prize: 5000 },
      { ...ordinary, is_pinned: true },
      { ...ordinary, format_contract: 'spin-v1' },
      { ...ordinary, format_contract: 'sng-v1' },
      { ...ordinary, format_contract: 'seat-first-satellite-v1' },
    ];
    for (const event of exempt) {
      expect(smallerFieldApplies(all, event), String(event.name)).toBe(false);
      expect(
        fieldGoalForDemand({ settings: all, event, humanEntered: false, normalGoal: 500 }),
        String(event.name)
      ).toBe(500);
      expect(satelliteWaitsForHuman(all, event, false, true), String(event.name)).toBe(false);
    }
    // the free-entry field itself is still the owner's 400 to 600
    expect(FREE_ENTRY_FIELD_MIN).toBe(400);
    expect(FREE_ENTRY_FIELD_MAX).toBe(600);
    const free = mttPrestartPlan(0, null, '7b0f2b0e-5a55-4b9e-9d57-0d0e6d5a1c11', true);
    expect(free).toBeGreaterThanOrEqual(400);
    expect(free).toBeLessThanOrEqual(600);
  });

  it('the decision sits at the registration source: every horse entry into an MTT passes it', () => {
    const recurring = read('services/TournamentRecurringService.ts');
    const door = recurring.slice(recurring.indexOf('private async registerHorses('));
    const gate = door.indexOf(
      'if (satelliteWaitsForHuman(demand, entryEvent, humanEntered, rosterEmpty)) {'
    );
    const firstEntry = door.indexOf("supabase.rpc('fn_register_horse_for_tournament");
    expect(gate).toBeGreaterThan(0);
    expect(firstEntry).toBeGreaterThan(gate);
    // unknown never withholds: the roster answer is null unless the rule can apply
    expect(door).toMatch(
      /isMtt && humanDemandMatters\(demand, entryEvent\)\s*\?\s*await tournamentEntryState\(tournamentId\)\s*:\s*null/
    );
    // the opening field and the late plan both go through the one pure function
    expect(door).toContain('fieldGoalForDemand({');
    const guard = read('services/HorseOverlayGuard.ts');
    expect(guard).toMatch(
      /plannedField: fieldGoalForDemand\(\{[\s\S]{0,200}coveringEntries: guaranteeCoveringEntries\(t\.guaranteed_prize, entryAmount\)/
    );
    // overlay cover still reads net funding, untouched by the rule
    expect(guard).toContain(
      'missing = horseOverlayRescueEntries(funding, mttGuaranteeEntryAmount(t));'
    );
    expect(guard).toContain('if (closing) want = Math.max(want, missing);');
  });

  it('nothing but the fleet supply path reads the rule (CLAUDE.md 10.5), and it adds no job (10.12)', () => {
    const allowed = new Set([
      'services/humanDemandHorseSupply.ts',
      'services/tournamentHumanEntry.ts',
      'services/TournamentRecurringService.ts',
      'services/HorseOverlayGuard.ts',
      /* Rule C (2026-12-07): the start gate reads the verdict and offers an unattended guaranteed MTT to the
         cancellation authority. Still no payout, refund or stat code: the refund is atomic_cancel_tournament's own,
         identical for every entrant. Pinned by aGuaranteedMttNobodyEnteredIsNotDealt.law.test.ts. */
      'GameServer.ts',
      'tournament/guaranteedMttWaitsForPerson.ts',
    ]);
    const readers: string[] = [];
    const walk = (dir: string, rel: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules') continue;
        const next = join(dir, entry.name);
        const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(next, nextRel);
        else if (/\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) {
          const text = readFileSync(next, 'utf8');
          if (/humanDemandHorseSupply\.js|tournamentHumanEntry\.js/.test(text))
            readers.push(nextRel);
        }
      }
    };
    walk(SERVER_SRC, '');
    expect(readers.filter((r) => !allowed.has(r))).toEqual([]);
    for (const file of ['services/humanDemandHorseSupply.ts', 'services/tournamentHumanEntry.ts']) {
      const text = read(file);
      expect(text, file).not.toMatch(
        /setInterval|setTimeout|\.insert\(|\.update\(|\.upsert\(|\.rpc\(/
      );
    }
  });
});
