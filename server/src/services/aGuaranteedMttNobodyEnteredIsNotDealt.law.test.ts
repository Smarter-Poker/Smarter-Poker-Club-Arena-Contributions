/**
 * LAW: A GUARANTEED MTT NOBODY HAS ENTERED IS NOT DEALT, AND THE RULE SHIPS SWITCHED OFF (2026-12-07).
 *
 * Owner order 2026-12-06: far fewer horse-only hands. Measured over seven Chicago days (2026-11-29 to 12-05): 185
 * of 205 ordinary paid MTTs never dealt a person in and played 142,069 hands. Rule C of humanDemandHorseSupply.ts
 * cancels such an event at its start through the platform's one cancellation authority, which refunds every entry
 * in full. It is built behind one live setting whose compiled default is OFF. This law pins:
 *   - the setting, its range and its compiled default of 0, and that off means the rule is unreachable;
 *   - that the exemptions are rule B's own (free entry, Nightly 20K, 40 Chip Freezeouts, Sunday events, pinned
 *     events, satellites, Spins and Sit & Gos) and that only a guarantee that was read applies;
 *   - that every "could not tell" starts the event as today (CLAUDE.md 10.86);
 *   - that the only money path is atomic_cancel_tournament, asked after one fresh read: no wallet write, no
 *     horse-specific refund, no repair job, sweep, timer or monitor (10.5, 10.9, 10.12);
 *   - that the rule cannot leave an event waiting long enough to page.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GUARANTEED_MTT_CANCEL_GIVE_UP_MS,
  GUARANTEED_MTT_WAITS_FOR_HUMAN_COMPILED,
  GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING,
  HUMAN_DEMAND_SUPPLY_OFF,
  guaranteedMttStartVerdict,
  guaranteedMttWaitApplies,
  humanDemandSupplySettingsFrom,
} from './humanDemandHorseSupply.js';
import {
  COMPILED_RUNTIME_SETTINGS,
  RUNTIME_SETTINGS_REGISTRY,
} from '../engine/runtimeSettings/index.js';

const SERVER_SRC = fileURLToPath(new URL('..', import.meta.url));
const read = (rel: string) => readFileSync(join(SERVER_SRC, rel), 'utf8');
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const ON = { ...HUMAN_DEMAND_SUPPLY_OFF, guaranteedMttWaitsForHuman: true };
const START = Date.parse('2026-12-07T18:30:00Z');
const ordinary = {
  format_contract: 'mtt-v2',
  name: 'Night Owl Special (NLH)',
  buy_in_amount: 18,
  buy_in_fee: 2,
  guaranteed_prize: 500,
};
const verdict = (change: object = {}, nowMs = START + 1_000) =>
  guaranteedMttStartVerdict({
    settings: ON,
    event: ordinary,
    rosterCount: 40,
    humanEntered: false,
    ticketPending: false,
    poolFinalized: false,
    gaveUp: false,
    startTimeMs: START,
    nowMs,
    ...change,
  });

describe('a guaranteed MTT nobody has entered is not dealt', () => {
  it('one live setting, 0, 1 or 2 (2 holds through late registration, 2026-12-07), compiled OFF', () => {
    expect(GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING).toBe(
      'tournamentSupply.guaranteedMttWaitsForHuman'
    );
    expect(GUARANTEED_MTT_WAITS_FOR_HUMAN_COMPILED).toBe(0);
    const spec = RUNTIME_SETTINGS_REGISTRY.find(
      (s) => s.key === GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING
    );
    expect(spec).toMatchObject({
      kind: 'integer',
      min: 0,
      max: 2,
      compiledDefault: 0,
      consumer: 'tournament_horse_supply',
    });
    expect(COMPILED_RUNTIME_SETTINGS.values[GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING]).toBe(0);
    expect(
      humanDemandSupplySettingsFrom(COMPILED_RUNTIME_SETTINGS).guaranteedMttWaitsForHuman
    ).toBe(false);
    expect(HUMAN_DEMAND_SUPPLY_OFF.guaranteedMttWaitsForHuman).toBe(false);
  });

  it('switched off the rule is unreachable: the verdict is "start" and the start gate does not enter it', () => {
    const off = humanDemandSupplySettingsFrom(COMPILED_RUNTIME_SETTINGS);
    for (const nowMs of [START - 30_000, START, START + 60_000])
      expect(verdict({ settings: off }, nowMs)).toBe('start');
    // the first condition of the block in the start gate is the switch itself
    expect(code(read('GameServer.ts'))).toMatch(
      /if \(\s*demandSettings\.guaranteedMttWaitsForHuman &&\s*!isSngOrSpin &&\s*!poolFinalized &&\s*guaranteedMttWaitApplies\(demandSettings, tournament\) &&\s*scheduledPreparationAt\(startTime, fieldCount\) <= now\s*\)/
    );
  });

  it('switched on: hold before the start, cancel at the start, a person or a ticket starts it', () => {
    expect(verdict({}, START - 30_000)).toBe('hold');
    expect(verdict()).toBe('cancel');
    expect(verdict({ humanEntered: true })).toBe('start');
    expect(verdict({ ticketPending: true })).toBe('start');
  });

  it('owner exemptions and events with no read guarantee are never held or cancelled', () => {
    for (const change of [
      { free_buy: true },
      { buy_in_amount: 0, buy_in_fee: 0 },
      { name: 'Nightly 20K (NLH)' },
      { name: 'Daily 40 Chip Freezeout' },
      { name: 'Sunday Special' },
      { is_pinned: true },
      { satellite_target_id: '22222222-2222-4222-8222-222222222222' },
      { format_contract: 'spin-v1' },
      { format_contract: 'sng-v1' },
      { guaranteed_prize: 0 },
      { guaranteed_prize: null },
    ]) {
      const event = { ...ordinary, ...change };
      expect(guaranteedMttWaitApplies(ON, event), JSON.stringify(change)).toBe(false);
      for (const nowMs of [START - 30_000, START + 1_000])
        expect(verdict({ event }, nowMs), JSON.stringify(change)).toBe('start');
    }
    // one exemption list: rule C calls rule B's function
    expect(code(read('services/humanDemandHorseSupply.ts'))).toMatch(
      /export function guaranteedMttWaitApplies\([\s\S]{0,260}smallerFieldExemption\(event\) !== null\) return false;/
    );
  });

  it('"could not tell" is today\'s behaviour, and the rule cannot wait long enough to page', () => {
    for (const change of [
      { humanEntered: null },
      { ticketPending: null },
      { rosterCount: undefined },
      { rosterCount: 0 },
      { poolFinalized: true },
      { gaveUp: true },
    ])
      expect(verdict(change), JSON.stringify(change)).toBe('start');
    expect(verdict({}, START + GUARANTEED_MTT_CANCEL_GIVE_UP_MS + 1)).toBe('start');
    // fn_tournament_metrics counts an entered MTT as overdue from start + 10 minutes (TournamentNeverStarted)
    expect(GUARANTEED_MTT_CANCEL_GIVE_UP_MS).toBeLessThanOrEqual(9 * 60_000);
  });

  it('the only money path is the cancellation authority, asked after one fresh read (10.5, 10.9, 10.12)', () => {
    const step = code(read('tournament/guaranteedMttWaitsForPerson.ts'));
    // it holds no database client of its own: the read and the ask are handed to it
    expect(step).not.toMatch(
      /supabase|\.rpc\(|\.from\(|\.insert\(|\.update\(|\.upsert\(|\.delete\(/
    );
    expect(step).not.toMatch(/setInterval|setTimeout|is_horse|wallet/i);
    expect(step.indexOf('deps.readDemand(')).toBeGreaterThan(-1);
    expect(step.indexOf('deps.readDemand(')).toBeLessThan(
      step.indexOf('throughCancellationLane(deps.cancel')
    );

    const server = code(read('GameServer.ts'));
    const block = server.slice(
      server.indexOf('demandSettings.guaranteedMttWaitsForHuman &&'),
      server.indexOf('if (shouldStart && !needsPastStartTopUp) {')
    );
    expect(block.length).toBeGreaterThan(500);
    // one money RPC, the same authority the empty-event rule uses, through its single-flight lane; the other
    // two record and release the hold of value 2 (aGuaranteedMttNobodyEnteredIsHeld.law.test.ts) and move nothing
    expect(block.match(/\.rpc\('[a-z_]+'/g)?.sort()).toEqual([
      ".rpc('atomic_cancel_tournament'",
      ".rpc('fn_ca_tournament_demand_hold_record'",
      ".rpc('fn_ca_tournament_demand_hold_release'",
    ]);
    expect(block.match(/\.rpc\(/g)).toHaveLength(3);
    expect(block).toMatch(
      /supabase\.rpc\('atomic_cancel_tournament', \{\s*p_tournament_id: tournamentId,\s*p_admin_id: null,\s*\}\)/
    );
    expect(block).toContain('this.launchEmptyEventCancel(tournamentId, generation');
    expect(block).toContain('readDemand: readTournamentDemandNow');
    expect(block).not.toMatch(
      /\.from\(|\.insert\(|\.update\(|\.upsert\(|\.delete\(|setInterval|setTimeout|is_horse/
    );

    // the fresh read only reads
    expect(code(read('services/tournamentHumanEntry.ts'))).not.toMatch(
      /setInterval|setTimeout|\.insert\(|\.update\(|\.upsert\(|\.rpc\(/
    );
  });
});
