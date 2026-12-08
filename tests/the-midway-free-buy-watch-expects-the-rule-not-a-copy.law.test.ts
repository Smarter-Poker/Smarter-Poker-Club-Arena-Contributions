/**
 * THE MIDWAY FREE BUY WATCH EXPECTS THE RULE, NOT A COPY OF IT.
 *
 * 2026-12-08: Needs Your Attention listed six Midway Free Buys (Midday,
 * Afternoon and Midnight for December 9 and 10) as having "the wrong
 * settings". All six were correct. On 2026-12-07 the owner ruled that every
 * rebuy tournament includes an add-on; 20261208055653 turned add-ons on for
 * those three schedules and their posted, unregistered events, and the engine
 * policy says the same. The watch (fn_sp_midway_free_buy_watch) still held its
 * own per-slot add-on expectation from 2026-11-05, false for the pko and aiof
 * slots, so it reported every event the rule had just fixed.
 *
 * The same watch projected a one-time 25,000 owner allocation into a club's
 * promo wallet (2026-12-02) as 3,571 a day of recurring spend, which is where
 * most of "about 18 days of recurring spend" came from.
 *
 * 20261208134440 removes the per-slot copy (the expectation is the rule: a
 * Free Buy is a rebuy event, so its add-on is on), leaves an event that
 * already has entries on the add-on terms it was posted with, and reports a
 * club promo allocation instead of projecting it. These pins read the NEWEST
 * definition of the watch, so a later migration that redefines it is held to
 * the same rules.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const DIR = join(ROOT, 'supabase/migrations');
const FIX = '20261208134440_the_midway_free_buy_watch_expects_the_addon_rule_and_project.sql';
const DEFINES = /CREATE OR REPLACE FUNCTION public\.fn_sp_midway_free_buy_watch\(/;

function newestWatch(): { file: string; body: string } {
  const files = readdirSync(DIR)
    .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f >= FIX)
    .sort();
  let file = FIX;
  for (const f of files) if (DEFINES.test(readFileSync(join(DIR, f), 'utf8'))) file = f;
  const sql = readFileSync(join(DIR, file), 'utf8');
  const start = sql.search(DEFINES);
  const open = sql.indexOf('$function$', start);
  const close = sql.indexOf('$function$', open + 10);
  expect(start).toBeGreaterThan(-1);
  expect(open).toBeGreaterThan(start);
  expect(close).toBeGreaterThan(open);
  return { file, body: sql.slice(open + 10, close) };
}

const code = (s: string) => s.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ');

describe('the Midway Free Buy watch expects the rule, not a copy of it', () => {
  const { body } = newestWatch();
  const flat = code(body);

  it('the daily slots carry no add-on expectation of their own', () => {
    const slots = flat.match(/WITH slots\(([^)]*)\) AS \( VALUES (.*?)\), days AS/);
    expect(slots).not.toBeNull();
    expect(slots![1].replace(/\s/g, '')).toBe('name,local_time,fmt,guarantee');
    // Five slots, four values each: no trailing boolean per slot.
    const rows = slots![2].match(/\('[^']+',\s*time '[0-9:]+',\s*'[a-z]+',\s*[0-9]+::numeric\)/g);
    expect(rows).toHaveLength(5);
    expect(flat).not.toMatch(/\bdue\.addon\b|\br\.addon\b|\bs\.addon\b/);
    // Owner rule 2026-11-05 still holds: no event is named by id.
    const ids = (
      flat.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? []
    ).filter((u) => u !== 'fade0000-0000-0000-0000-000000000001');
    expect(ids).toEqual([]);
  });

  it('an add-on is expected on every Free Buy, and standing entries keep their terms', () => {
    expect(flat).toContain('(r.add_on_available IS DISTINCT FROM true AND r.players = 0)');
    expect(flat).toContain("'expected_add_ons', true");
    expect(flat).not.toMatch(/'expected_add_ons',\s*false/);
  });

  it('the other money settings are still checked for every event', () => {
    for (const check of [
      'r.guaranteed_prize IS DISTINCT FROM r.guarantee',
      'r.is_rebuy IS DISTINCT FROM true',
      'r.rebuy_cost IS DISTINCT FROM 1',
      'COALESCE(r.buy_in_fee, 0) <> 0',
    ])
      expect(flat).toContain(check);
  });

  it('a club promo allocation is reported, never projected as recurring spend', () => {
    const sums = flat.slice(
      flat.indexOf('SELECT COALESCE(sum(CASE WHEN l.from_label'),
      flat.indexOf('FROM public.chip_ledger l')
    );
    const [spend, disbursed, allocated] = sums.split('COALESCE(sum(').slice(1);
    expect(spend).toContain("l.category <> 'promo'");
    expect(spend).toContain("l.to_label IS DISTINCT FROM 'clubs.promo_balance'");
    expect(disbursed).toContain("l.category = 'promo'");
    expect(allocated).toContain("l.to_label = 'clubs.promo_balance'");
    expect(sums).toContain('INTO v_spend7, v_disbursed7, v_club_alloc7, v_income7');
    expect(flat).toContain('v_rate := (v_spend7 - v_income7) / 7;');
    expect(flat).toContain("'club_promo_allocations_7d', v_club_alloc7");
  });

  it('the engine policy gives all four Free Buy formats the add-on the watch expects', () => {
    const policy = readFileSync(join(ROOT, 'server/src/tournament/midwayFreeBuyPolicy.ts'), 'utf8');
    const addOn = policy.slice(
      policy.indexOf('const ADD_ON = {'),
      policy.indexOf('} as const', policy.indexOf('const ADD_ON = {'))
    );
    expect(addOn).toContain('addOnAvailable: true');
    const formats = policy.slice(policy.indexOf('export const MIDWAY_FREE_BUY_FORMATS'));
    for (const key of ['regular', 'aiof', 'mystery']) {
      const at = formats.indexOf(`${key}: {`);
      expect(at).toBeGreaterThan(-1);
      expect(formats.slice(at, formats.indexOf('},', at))).toContain('...ADD_ON');
    }
    const pko = policy.slice(
      policy.indexOf('export const MIDWAY_FREE_BUY_SCHEDULE_POLICY'),
      policy.indexOf('export const MIDWAY_FREE_BUY_FORMATS')
    );
    expect(pko).toContain('...ADD_ON');
    expect(formats).toContain('pko: MIDWAY_FREE_BUY_SCHEDULE_POLICY');
  });

  it('the fix proves itself before commit and pins its pre and post image', () => {
    const sql = readFileSync(join(DIR, FIX), 'utf8');
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).toMatch(/^-- @live-proof: /m);
    expect(sql).toMatch(/^-- @probe-for: public\.fn_sp_midway_free_buy_watch$/m);
    expect(sql).toContain('8fa551cca52e2053857ac1bab99ed942');
    expect(sql).toContain('MIDWAY_WATCH_POSTIMAGE_MISMATCH');
  });
});
