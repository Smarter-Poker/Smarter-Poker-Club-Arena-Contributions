/**
 * The database keeps paired options in order (migration *_the_horse_option_switch_keeps_paired_options_in_order.sql,
 * 2026-12-01, PLO-OWNER lead-12 worker CRON). The repository switch tool has the same rule
 * (checkPairedOptionOrder over PAIRED_OPTION_PARENTS). A pair added to one and not the other would let a writer that
 * calls the database directly (the delivery wrapper) switch a follower on alone, or let the tool and the database
 * disagree about a rollback. This test fails the build when the two pair lists differ, and when the newest set
 * function loses the rule, its lock, or the order of the two checks before any row is written.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PAIRED_OPTION_PARENTS,
  checkPairedOptionOrder,
} from '../../scripts/ops/horse-option-switch-lib.mjs';

const ROOT = resolve(__dirname, '../..');
const DIR = join(ROOT, 'supabase/migrations');
const files = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort();

function newestDefining(fn: string): { file: string; text: string } {
  let found: { file: string; text: string } | null = null;
  for (const f of files) {
    const text = readFileSync(join(DIR, f), 'utf8');
    if (new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\(`).test(text))
      found = { file: f, text };
  }
  if (!found) throw new Error(`no migration defines ${fn}`);
  return found;
}

function pairsOf(sql: string): Array<[string, string]> {
  const start = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_pairs(');
  const body = sql.slice(start, sql.indexOf('$function$;', start));
  return [...body.matchAll(/\('([A-Za-z0-9]+)', '([A-Za-z0-9]+)'\)/g)].map((m) => [m[1]!, m[2]!]);
}

describe('the database pair list is the repository pair list', () => {
  const pairs = newestDefining('fn_ca_horse_option_pairs');

  it('every (follower, leader) row equals PAIRED_OPTION_PARENTS, no more and no less', () => {
    const fromRepo = Object.entries(PAIRED_OPTION_PARENTS as Record<string, readonly string[]>)
      .flatMap(([follower, leaders]) => leaders.map((l) => `${follower} <- ${l}`))
      .sort();
    const fromDb = pairsOf(pairs.text)
      .map(([f, l]) => `${f} <- ${l}`)
      .sort();
    expect(fromDb).toEqual(fromRepo);
    expect(fromDb.length).toBeGreaterThan(0);
  });

  it('the newest set function holds the pair rule under one lock, before the row is written', () => {
    const set = newestDefining('fn_ca_horse_option_switch_set');
    expect(set.file.endsWith('_the_horse_option_switch_keeps_paired_options_in_order.sql')).toBe(
      true
    );
    const s = set.text.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_switch_set(');
    const b = set.text.slice(s, set.text.indexOf('$function$;', s));
    const lock = b.indexOf("pg_advisory_xact_lock(hashtext('ca_horse_option_switch:pairs'))");
    const follower = b.indexOf('paired option % acts only with its leader on');
    const leader = b.indexOf('leader % cannot go % while % still needs it');
    const write = b.indexOf('INSERT INTO public.ca_horse_style_switch AS s');
    expect(lock).toBeGreaterThan(0);
    expect(follower).toBeGreaterThan(lock);
    expect(leader).toBeGreaterThan(follower);
    expect(write).toBeGreaterThan(leader);
    // the same thresholds as checkPairedOptionOrder
    expect(b).toMatch(
      /WHEN p_state IN \('on', 'on_shadow'\) THEN coalesce\(s\.state, 'off'\) IN \('on', 'on_shadow'\)/
    );
    expect(b).toMatch(
      /WHEN p_state = 'shadow' THEN coalesce\(s\.state, 'off'\) IN \('shadow', 'on_shadow', 'on'\)/
    );
    expect(b).toMatch(/WHEN p_state = 'off' THEN s\.state <> 'off'/);
    expect(b).toMatch(/WHEN p_state = 'shadow' THEN s\.state IN \('on', 'on_shadow'\)/);
  });

  it('the repository rule agrees with the database rule on every pair and state', () => {
    const states = ['off', 'shadow', 'on_shadow', 'on'];
    // database rule, written out once more in TypeScript from the SQL thresholds above
    const dbAllows = (option: string, target: string, rows: Record<string, string>): boolean => {
      const of = (o: string) => rows[o] ?? 'off';
      for (const [f, l] of pairsOf(pairs.text)) {
        if (f === option) {
          if (['on', 'on_shadow'].includes(target) && !['on', 'on_shadow'].includes(of(l)))
            return false;
          if (target === 'shadow' && !['shadow', 'on_shadow', 'on'].includes(of(l))) return false;
        }
        if (l === option && rows[f] !== undefined) {
          if (target === 'off' && rows[f] !== 'off') return false;
          if (target === 'shadow' && ['on', 'on_shadow'].includes(rows[f]!)) return false;
        }
      }
      return true;
    };
    for (const [follower, leaders] of Object.entries(
      PAIRED_OPTION_PARENTS as Record<string, readonly string[]>
    ))
      for (const leader of leaders)
        for (const fs of states)
          for (const ls of states)
            for (const target of states)
              for (const who of [follower, leader]) {
                const rows = { [follower]: fs, [leader]: ls };
                const tool = checkPairedOptionOrder(
                  who,
                  target,
                  Object.entries(rows).map(([option, state]) => ({ option, state }))
                ).ok;
                expect(
                  dbAllows(who, target, rows),
                  `${who} -> ${target} with ${JSON.stringify(rows)}`
                ).toBe(tool);
              }
  });
});
