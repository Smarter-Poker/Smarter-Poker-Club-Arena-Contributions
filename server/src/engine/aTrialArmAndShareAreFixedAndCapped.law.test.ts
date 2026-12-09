/**
 * THE TRIAL'S ARM IS FIXED BEFORE THE HAND AND SHARED BY EVERY HORSE; ITS SHARE CANNOT EXCEED THE CAP
 * (2026-12-03, PLO-OWNER lead-14 worker TRIAL; HorseOptionTrial.ts, migration 20261203205750).
 *  - the arm is a pure function of (trial id, hand key): the same for every seat, lease, turn and call; the module
 *    draws nothing (no Math.random, no shared RNG);
 *  - share_bp over 2000 is refused by the engine's parser and never yields ON; at 2000 the ON share is 20% (3 SE);
 *  - the database holds the same caps (CHECKs in the migration: share 1..2000, 21 days, one running trial);
 *  - OPTION_TRIAL_REFUSED covers every registered option the main thread's response validation or read view reads,
 *    and equals the database's own list.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  OPTION_TRIAL_MAX_MS,
  OPTION_TRIAL_REFUSED,
  OPTION_TRIAL_SHARE_BP_MAX,
  optionTrialArmOf,
  optionTrialHandKeyOf,
  optionTrialScreen,
  optionTrialSideOf,
  parseOptionTrialConfig,
} from './HorseOptionTrial.js';
import { OPTION_SWITCH_PLAIN_NAMES } from './HorseOptionSwitch.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.join(here, rel), 'utf8');
const MIGRATIONS = path.join(here, '../../../supabase/migrations');
const MIGRATION = readdirSync(MIGRATIONS).find((f) =>
  f.endsWith('_horse_option_trial_instrument_ships_dark.sql')
)!;
const SQL = readFileSync(path.join(MIGRATIONS, MIGRATION), 'utf8');

const TABLE = '7a1e0000-0000-4000-8000-00000000c0de';
const ID = '11111111-2222-4333-8444-555555555555';
const entry = (over: Record<string, unknown> = {}) => ({
  trial_id: ID,
  option: OPTION_SWITCH_PLAIN_NAMES.find((n) => n === 'omahaOpenerFacingThreeBetRealisedPrice')!,
  game: 'plo5',
  share_bp: 2000,
  starts_at: '2026-12-03T00:00:00.000Z',
  expires_at: '2026-12-17T00:00:00.000Z',
  declared_changes: [],
  ...over,
});
const NOW = Date.parse('2026-12-04T00:00:00Z');

describe('the arm is fixed before the hand and the same for every Horse in it', () => {
  it('every seat, lease and turn of one hand reads one hand key', () => {
    const keys = new Set<string | null>();
    for (const seat of [1, 2, 5, 9])
      for (const tail of ['unverified:tok1', 'a1b2c3:tok9', '7']) {
        keys.add(
          optionTrialHandKeyOf({ fence: `${TABLE}:1000042:${seat}:${tail}`, player: { seat } })
        );
      }
    expect([...keys]).toEqual([`${TABLE}:1000042`]);
  });
  it('the arm is the same at every call and for every key of the hand, and differs between hands and trials', () => {
    const arms = new Set<string>();
    for (let i = 0; i < 50; i++) arms.add(optionTrialArmOf(ID, `${TABLE}:1000042`, 1000));
    expect(arms.size).toBe(1);
    let differ = 0;
    for (let h = 0; h < 2000; h++)
      if (
        optionTrialArmOf(ID, `${TABLE}:${1_000_000 + h}`, 1000) !==
        optionTrialArmOf('22222222-2222-4333-8444-555555555555', `${TABLE}:${1_000_000 + h}`, 1000)
      )
        differ++;
    // two trials' arms are independent: about 2 * 0.1 * 0.9 = 18% of hands differ
    expect(differ).toBeGreaterThan(250);
    expect(differ).toBeLessThan(470);
  });
  it('nothing in the trial module draws at decision time', () => {
    const src = read('HorseOptionTrial.ts');
    expect(src).not.toMatch(/Math\.random|fastRandom|crypto\.random|randomUUID|randomInt/);
  });
  it('an early look and a fence without a readable table or hand have no key (no trial)', () => {
    expect(
      optionTrialHandKeyOf({ fence: `${TABLE}:1000042:3:7:early`, player: { seat: 3 } })
    ).toBeNull();
    expect(optionTrialHandKeyOf({ fence: `nope:1000042:3:7`, player: { seat: 3 } })).toBeNull();
    expect(optionTrialHandKeyOf({ fence: `${TABLE}:1000042:4:7`, player: { seat: 3 } })).toBeNull();
  });
});

describe('the share cannot exceed the cap', () => {
  it('the engine refuses a share over 2000 bp and a horizon over 21 days', () => {
    expect(OPTION_TRIAL_SHARE_BP_MAX).toBe(2000);
    expect(OPTION_TRIAL_MAX_MS).toBe(21 * 86_400_000);
    for (const share_bp of [2001, 5000, 10000, 0, -1, 1.5, '2000'])
      expect(
        parseOptionTrialConfig({ version: 1, trials: [entry({ share_bp })] }, NOW).trial
      ).toBeNull();
    expect(parseOptionTrialConfig({ version: 1, trials: [entry()] }, NOW).trial?.shareBp).toBe(
      2000
    );
    expect(
      parseOptionTrialConfig(
        { version: 1, trials: [entry({ expires_at: '2026-12-24T00:00:00.001Z' })] },
        NOW
      ).trial
    ).toBeNull();
  });
  it('an arm over the cap is never ON, and at the cap the ON share is 20% within 3 SE', () => {
    let on = 0;
    const n = 20_000;
    for (let h = 0; h < n; h++) {
      expect(optionTrialArmOf(ID, `${TABLE}:${2_000_000 + h}`, 2001)).toBe('off');
      expect(optionTrialArmOf(ID, `${TABLE}:${2_000_000 + h}`, 10000)).toBe('off');
      if (optionTrialArmOf(ID, `${TABLE}:${2_000_000 + h}`, 2000) === 'on') on++;
    }
    const se = Math.sqrt(n * 0.2 * 0.8);
    expect(Math.abs(on - n * 0.2)).toBeLessThan(3 * se);
  });
  it('the database holds the same caps (the migration CHECKs and the set function)', () => {
    expect(SQL).toMatch(/share_bp\s+integer\s+NOT NULL CHECK \(share_bp BETWEEN 1 AND 2000\)/);
    expect(SQL).toMatch(/expires_at <= starts_at \+ interval '21 days'/);
    expect(SQL).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS ca_horse_option_trial_one_running\s+ON public\.ca_horse_option_trial \(\(true\)\) WHERE status = 'running'/
    );
    expect(SQL).toMatch(/p_share_bp NOT BETWEEN 1 AND 2000/);
    expect(SQL).toMatch(/p_days NOT BETWEEN 1 AND 21/);
  });
  it('the trial never touches the switch: the migration redefines no switch function and writes no switch row', () => {
    expect(SQL).not.toMatch(/fn_ca_horse_option_switch_(set|effective|record_authority)\s*\(/i);
    expect(SQL).not.toMatch(/(INSERT INTO|UPDATE)\s+public\.ca_horse_style_switch/i);
    // the only INSERT into the trial table is the set function's (no row is created by the migration itself)
    expect(SQL.match(/INSERT INTO public\.ca_horse_option_trial\n/g)?.length).toBe(1);
  });
});

describe('the options a trial can never take', () => {
  it('every registered option the main thread or the read view reads from the switch is refused', () => {
    const sources = [
      'horseDecision/responseValidation.ts',
      'horseDecision/lane.ts',
      'horseDecision/client.ts',
      'HorseRunItTwiceSwitch.ts',
    ].map(read);
    const runtime = read('horseDecision/workerRuntime.ts');
    const readView = runtime.slice(
      runtime.indexOf('private readViewOpts('),
      runtime.indexOf('private get optionSwitch()')
    );
    const named = new Set<string>();
    for (const text of [...sources, readView])
      for (const name of OPTION_SWITCH_PLAIN_NAMES)
        // read as an option value: a quoted name, `<...>opts?.<name>`, or `optionSwitchDecisionOpts(...).<name>`
        if (new RegExp(`['"]${name}['"]|[Oo]pts\\??\\.${name}\\b|\\)\\.${name}\\b`).test(text))
          named.add(name);
    const missing = [...named].filter((n) => !OPTION_TRIAL_REFUSED.includes(n));
    expect(missing).toEqual([]);
  });
  it('the engine list equals the database list', () => {
    // the latest migration that redefines the refused list (an option added later redefines it in its own file)
    const latest = readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .map((f) => readFileSync(path.join(MIGRATIONS, f), 'utf8'))
      .filter((t) =>
        t.includes('FUNCTION public.fn_ca_horse_option_trial_refused()\nRETURNS text[]')
      )
      .pop()!;
    const body = latest.slice(latest.indexOf('fn_ca_horse_option_trial_refused()\nRETURNS text[]'));
    const sqlList = [...body.slice(0, body.indexOf(']::text[]')).matchAll(/'([A-Za-z0-9]+)'/g)].map(
      (m) => m[1]
    );
    expect([...sqlList].sort()).toEqual([...OPTION_TRIAL_REFUSED].sort());
  });
});

describe('side-scoped trial screen prevents IP/OOP cross-side leaks', () => {
  it('parses side-scoped ip:/oop: declarations and blocks cross-side or unreadable-side changes', () => {
    const parsed = parseOptionTrialConfig(
      {
        version: 1,
        trials: [entry({ declared_changes: ['ip:call>fold', 'oop:fold>call'] })],
      },
      NOW
    );
    expect(parsed.invalid).toBe(false);
    expect(parsed.trial).not.toBeNull();
    const trial = parsed.trial!;
    const call = { action: 'call', amount: 10 };
    const fold = { action: 'fold' };
    // Matching side passes
    expect(optionTrialScreen(trial, call, fold, 200, 'ip')).toBeNull();
    expect(optionTrialScreen(trial, fold, call, 200, 'oop')).toBeNull();
    // Cross-side leaks trip undeclared (the FIRST-TRIAL-PLAN.md side-guard gap)
    expect(optionTrialScreen(trial, fold, call, 200, 'ip')).toBe('undeclared');
    expect(optionTrialScreen(trial, call, fold, 200, 'oop')).toBe('undeclared');
    // Unreadable side fails closed
    expect(optionTrialScreen(trial, call, fold, 200, null)).toBe('undeclared');
    expect(optionTrialScreen(trial, call, fold, 200, undefined)).toBe('undeclared');
    // Unchanged verdict always passes regardless of side
    expect(optionTrialScreen(trial, call, call, 200, null)).toBeNull();
  });

  it('derives IP/OOP deterministically from public seat, dealerSeat and current-street aggressor', () => {
    // Dealer at seat 5: seat 5 acts last (IP) vs seat 2 (SB/OOP)
    const gsFacing = {
      stage: 'preflop',
      dealerSeat: 5,
      players: [
        { seat: 2, is_folded: false, is_sitting_out: false, is_all_in: false },
        { seat: 5, is_folded: false, is_sitting_out: false, is_all_in: false },
      ],
      actionHistory: [
        { stage: 'preflop', seat: 5, action: 'raise' },
        { stage: 'preflop', seat: 2, action: 'raise' },
      ],
    };
    expect(optionTrialSideOf({ seat: 5 }, gsFacing)).toBe('ip');
    expect(optionTrialSideOf({ seat: 2 }, gsFacing)).toBe('oop');
    // Unreadable dealerSeat fails closed (null)
    expect(optionTrialSideOf({ seat: 5 }, { ...gsFacing, dealerSeat: undefined })).toBeNull();
  });
});
