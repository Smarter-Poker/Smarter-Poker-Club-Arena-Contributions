import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  COMPILED_RUNTIME_SETTINGS,
  RUNTIME_SETTINGS_REGISTRY,
} from '../engine/runtimeSettings/index.js';
import {
  GUARANTEED_MTT_HOLD_GRACE_MS,
  GUARANTEED_MTT_HOLD_MAX_MS,
  GUARANTEED_MTT_WAITS_FOR_HUMAN_COMPILED,
  GUARANTEED_MTT_WAITS_FOR_HUMAN_HOLD,
  GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING,
  HUMAN_DEMAND_SUPPLY_OFF,
  guaranteedMttHoldCloseMs,
  guaranteedMttHoldWindowMs,
  guaranteedMttStartVerdict,
  humanDemandSupplySettingsFrom,
} from './humanDemandHorseSupply.js';
import {
  GUARANTEED_MTT_HOLD_DEMAND_READ_MS,
  startsFreshAfterDemandHold,
} from '../tournament/guaranteedMttWaitsForPerson.js';

/**
 * A GUARANTEED MTT NOBODY HAS ENTERED IS HELD THROUGH ITS LATE REGISTRATION PERIOD, NOT DEALT
 * (owner cost order 2026-12-06; built 2026-12-07 as value 2 of tournamentSupply.guaranteedMttWaitsForHuman,
 * compiled OFF).
 *
 * Value 1 cancels such an event at its start. Measured over 21 days, 44 of the 54 such events a person played
 * were first entered after the start, so value 1 would take about two events a day from real players. Value 2
 * keeps them: the event is not dealt and not cancelled at its start; it stays open for exactly as long as its
 * late registration would have been open; a person who enters starts it at once, fresh; if the period closes
 * with nobody it is cancelled through the one cancellation authority and every entry is refunded.
 *
 * What this file pins (behaviour is in aGuaranteedMttNobodyEnteredIsHeldThroughLateRegistration.test.ts and
 * the native proof scripts/ci/test-demand-hold-launch-health-postgres.py):
 *   1. One setting, three values, compiled 0. 2 is the only value that holds.
 *   2. The hold never outlives late registration, never exceeds the database's bound, and what cannot be told
 *      is never held.
 *   3. Nothing is cancelled before the close, and nothing is cancelled on a read that could not tell.
 *   4. The hold is a recorded state the launch monitors read, not a widened threshold: the migration edits the
 *      three readings to measure from fn_ca_tournament_demand_start and leaves every threshold as it was.
 *   5. A held event starts fresh (the launch stamps its own instant); no other event does.
 *   6. No money, refund, payout or statistic code reads the rule; the only money path is still the cancellation
 *      authority (CLAUDE.md 10.5, 10.9, 10.12): no repair job, sweep, timer or scheduled task is added.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER_SRC = join(HERE, '..');
const REPO = join(SERVER_SRC, '..', '..');
const read = (rel: string) => readFileSync(join(SERVER_SRC, rel), 'utf8');
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const MIGRATION =
  'supabase/migrations/20261207163937_a_guaranteed_mtt_held_for_a_person_is_not_a_late_start.sql';

const HOLD = {
  ...HUMAN_DEMAND_SUPPLY_OFF,
  guaranteedMttWaitsForHuman: true,
  guaranteedMttHoldsThroughLateRegistration: true,
};
const START = Date.parse('2026-12-07T18:30:00Z');
const event = {
  format_contract: 'mtt-v2',
  name: 'Night Owl Special (NLH)',
  buy_in_amount: 18,
  buy_in_fee: 2,
  guaranteed_prize: 500,
  is_pinned: false,
  free_buy: false,
};
const verdict = (
  nowMs: number,
  change: Partial<Parameters<typeof guaranteedMttStartVerdict>[0]> = {}
) =>
  guaranteedMttStartVerdict({
    settings: HOLD,
    event,
    rosterCount: 40,
    humanEntered: false,
    ticketPending: false,
    poolFinalized: false,
    gaveUp: false,
    startTimeMs: START,
    nowMs,
    holdCloseMs: START + 45 * 60_000,
    ...change,
  });

describe('a guaranteed MTT nobody has entered is held through late registration', () => {
  it('one setting, 0 off, 1 cancel at the start, 2 hold; compiled 0; only 2 holds', () => {
    const spec = RUNTIME_SETTINGS_REGISTRY.find(
      (s) => s.key === GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING
    );
    expect(spec).toMatchObject({ kind: 'integer', min: 0, max: 2, compiledDefault: 0 });
    expect(GUARANTEED_MTT_WAITS_FOR_HUMAN_COMPILED).toBe(0);
    expect(GUARANTEED_MTT_WAITS_FOR_HUMAN_HOLD).toBe(2);
    expect(COMPILED_RUNTIME_SETTINGS.values[GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING]).toBe(0);
    // no second, confusable switch
    expect(
      RUNTIME_SETTINGS_REGISTRY.filter((s) => /guaranteedMtt/i.test(s.key)).map((s) => s.key)
    ).toEqual([GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING]);
    for (const value of [0, 1, 3, -1, 2.5, Number.NaN]) {
      expect(
        humanDemandSupplySettingsFrom({
          values: { [GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING]: value },
        }).guaranteedMttHoldsThroughLateRegistration
      ).toBe(false);
    }
    const two = humanDemandSupplySettingsFrom({
      values: { [GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING]: 2 },
    });
    expect(two.guaranteedMttHoldsThroughLateRegistration && two.guaranteedMttWaitsForHuman).toBe(
      true
    );
    expect(humanDemandSupplySettingsFrom(undefined).guaranteedMttHoldsThroughLateRegistration).toBe(
      false
    );
  });

  it('the hold lasts exactly the late registration period, never longer than the bound, and never on a guess', () => {
    const ladder = Array.from({ length: 14 }, () => ({ durationMinutes: 8 }));
    expect(guaranteedMttHoldWindowMs({ late_reg_levels: 9, blind_structure: ladder })).toBe(
      9 * 8 * 60_000
    );
    expect(GUARANTEED_MTT_HOLD_MAX_MS).toBeLessThanOrEqual(3 * 60 * 60_000);
    // the close adds only what keeps a real door open: the :55 breaks, the add-on break and a fixed grace
    const start = Date.parse('2026-12-07T18:00:00Z');
    expect(guaranteedMttHoldCloseMs({ late_reg_levels: 9, blind_structure: ladder }, start)).toBe(
      start + 72 * 60_000 + GUARANTEED_MTT_HOLD_GRACE_MS
    );
    expect(GUARANTEED_MTT_HOLD_GRACE_MS).toBeLessThanOrEqual(10 * 60_000);
    expect(guaranteedMttHoldCloseMs({ late_reg_levels: 0 }, start)).toBe(start);
    expect(guaranteedMttHoldWindowMs({ late_reg_levels: 9, blind_structure: null })).toBeNull();
    expect(guaranteedMttHoldWindowMs({ is_multi_day: true })).toBeNull();
    // the database bound the migration writes is wider than the engine's, never narrower
    const sql = readFileSync(join(REPO, MIGRATION), 'utf8');
    expect(sql).toContain("hold_until <= start_time + interval '4 hours'");
    expect(sql).toContain("p_hold_until > v_t.start_time + interval '4 hours'");
  });

  it('nothing is cancelled before the close, and a person or anything untold starts the event', () => {
    const close = START + 45 * 60_000;
    for (let at = START; at < close; at += 60_000) expect(verdict(at)).toBe('hold_open');
    expect(verdict(close)).toBe('cancel');
    for (const at of [START, START + 20 * 60_000, close - 1, close + 1]) {
      expect(verdict(at, { humanEntered: true })).toBe('start');
      expect(verdict(at, { humanEntered: null })).toBe('start');
      expect(verdict(at, { ticketPending: true })).toBe('start');
      expect(verdict(at, { ticketPending: null })).toBe('start');
      expect(verdict(at, { holdCloseMs: null })).toBe('start');
    }
    // a person is looked for at least four times a minute while the event is held
    expect(GUARANTEED_MTT_HOLD_DEMAND_READ_MS).toBeLessThanOrEqual(15_000);
  });

  it('the hold is a recorded state the monitors read; no threshold is widened', () => {
    const sql = readFileSync(join(REPO, MIGRATION), 'utf8');
    // the three readings are pinned to production's preimages and edited, not rewritten
    for (const digest of [
      'cd6bd6d81b2a5972145523dd91ce73ab',
      '19533b7bf3421c6bbbf2e4b1560564f6',
      '8a0ef4270d9396ef148276482c1346c1',
    ])
      expect(sql).toContain(digest);
    expect(
      sql.match(/fn_ca_tournament_demand_start\((?:t\.)?id, (?:t\.)?start_time\)/g)?.length
    ).toBe(5);
    // each inserted comparison repeats the reading's own threshold
    expect(sql).toContain(
      'public.fn_ca_tournament_demand_start(id, start_time) < now() - make_interval(mins => GREATEST(p_overdue_minutes, 0))'
    );
    expect(sql).toContain(
      "public.fn_ca_tournament_demand_start(t.id, t.start_time) < now() - interval '15 minutes'"
    );
    // never later than the recorded close: a stuck event pages from there
    expect(sql).toContain('LEAST(COALESCE(h.released_at, h.hold_until), h.hold_until)');
    // no foreign key to a hot table, one transaction
    expect(sql).not.toMatch(/REFERENCES\s+public\./i);
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    // the alert rules are untouched: same expressions, same thresholds
    const rules = readFileSync(join(REPO, 'infra/monitoring/tournament-rules.yml'), 'utf8');
    expect(rules).toContain('expr: poker_tournaments_overdue_start > 0');
    expect(rules).toContain('alert: MttStartedLate');
    // and the engine asks the lateness reading with the same seconds it always did
    expect(read('services/TournamentMetrics.ts')).not.toMatch(
      /demand_hold|tournament_demand_holds/
    );
  });

  it('only a released hold starts fresh, and the launch reads it in exactly one place', () => {
    expect(startsFreshAfterDemandHold('never-held')).toBe(false);
    const manager = code(read('tournament/TournamentManagerBase.ts'));
    expect(manager.match(/startsFreshAfterDemandHold\(/g)).toHaveLength(1);
    expect(manager).toMatch(
      /const scheduledStartIsAdvertised =\s*Number\.isFinite\(scheduledStartMs\) &&\s*!startsWhenFull &&\s*!startsFreshAfterDemandHold\(this\.tournamentId\) &&/
    );
    const server = code(read('GameServer.ts'));
    // marked only from the board's own answer that the event was held
    expect(server.match(/markStartsFreshAfterDemandHold\(/g)).toHaveLength(1);
    expect(server).toMatch(
      /if \(wasHeld === true\) \{\s*markStartsFreshAfterDemandHold\(tournamentId\);/
    );
    // the registry is a leaf: the manager does not load the cancellation lane to read it
    expect(code(read('tournament/demandHoldStarts.ts'))).not.toMatch(/^import /m);
  });

  it('value 2 is unreachable while the setting is 0 or 1, and adds no money path, job or timer', () => {
    const server = code(read('GameServer.ts'));
    const block = server.slice(
      server.indexOf('demandSettings.guaranteedMttWaitsForHuman &&'),
      server.indexOf('if (shouldStart && !needsPastStartTopUp) {')
    );
    expect(block).toContain(
      'demandSettings.guaranteedMttHoldsThroughLateRegistration && startTime <= Date.now()'
    );
    // every value 2 effect sits behind holdsOpen or the 'hold_open' verdict
    expect(block).toMatch(
      /undecidable \|\| !holdsOpen\s*\? null\s*: await this\.readGuaranteedMttHoldState\(/
    );
    expect(block).toMatch(
      /if \(verdict === 'hold_open'\) \{[\s\S]*fn_ca_tournament_demand_hold_record/
    );
    expect(block).toMatch(
      /verdict === 'start' &&\s*holdsOpen &&\s*!waits\.get\(String\(tournament\.id\)\)\?\.releaseAsked\s*\) \{[\s\S]*fn_ca_tournament_demand_hold_release/
    );
    expect(block).not.toMatch(
      /setInterval|setTimeout|is_horse|wallet|\.insert\(|\.update\(|\.delete\(/
    );
    const step = code(read('tournament/guaranteedMttWaitsForPerson.ts'));
    expect(step).not.toMatch(/supabase|\.rpc\(|\.from\(|setInterval|setTimeout|is_horse|wallet/i);
    // payout, refund and statistic code never read the rule
    for (const file of ['services/TournamentMetrics.ts', 'services/HorseOverlayGuard.ts']) {
      expect(read(file)).not.toMatch(/guaranteedMttHolds|demandHoldStarts|tournament_demand_holds/);
    }
    const sql = readFileSync(join(REPO, MIGRATION), 'utf8');
    expect(sql).not.toMatch(/cron\.schedule|chip_balance|wallet_transactions|fn_credit_and_log/);
  });
});
