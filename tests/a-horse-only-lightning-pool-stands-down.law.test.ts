/**
 * LAW - A HORSE-ONLY LIGHTNING POOL STANDS DOWN TO MUST-MOVE (20261203195013).
 *
 * Dan, 2026-12-03: "SIGNIFICANTLY REDUCE THE AMOUNT OF TABLES RUNNING WHEN
 * HUMANS ARE NOT ONLINE... NOTHING SHOULD CHANGE FOR TOURNAMENTS, JUST CASH
 * GAMES."
 *
 * Production 2026-12-03: NLH 1/2 and PLO4 .25/.50 Lightning dealt ~13K
 * hands a day on two or three tables each, 1-2% with a person, and stayed in
 * Lightning for 16 hours after the last person left. The cause was the
 * verdict in fn_cash_cluster_lightning_state: ON (`v_live >= v_on`) and OFF
 * (`v_live <= v_off`) read only the population, and the horse fleet alone
 * keeps it far above OFF (live 18 against OFF 4) and above ON (it re-entered
 * Lightning with 5-8 horses and no person four times that day).
 *
 * The verdict now uses human presence as the pool's DEMAND signal, as the
 * hourly census does for every cash door: ON also needs a person present;
 * OFF also fires once nobody has been seated, pooled or within the departure
 * dwell. The rest of the lifecycle (dwells, drain, reversion) is unchanged,
 * and nothing denies a horse a seat, a chip or a rule (CLAUDE.md 10.5).
 * Behaviour is proved natively, red on production's captured bodies, by
 * scripts/ci/test-a-horse-only-lightning-pool-stands-down-postgres.py.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const MIGRATION = read(
  'supabase/migrations/20261203195013_a_horse_only_lightning_pool_stands_down_to_must_move.sql'
);
const CODE = MIGRATION.split('\n')
  .filter((l) => !l.trimStart().startsWith('--'))
  .join('\n');

function between(text: string, start: string, end: string): string {
  const a = text.indexOf(start);
  expect(a, `missing: ${start}`).toBeGreaterThan(-1);
  const b = text.indexOf(end, a + start.length);
  expect(b, `missing end after: ${start}`).toBeGreaterThan(a);
  return text.slice(a, b + end.length);
}

const DEMAND = between(CODE, 'CREATE FUNCTION public.fn_cash_cluster_human_demand(', '$function$;');
const STATE = between(MIGRATION, 'DO $state$', 'END $state$;');

describe('a horse-only Lightning pool stands down to must-move', () => {
  it('reads presence from seats, pool sessions and cash sessions, and the dwell from the human seat stamp', () => {
    expect(DEMAND).toContain('FROM public.table_seats s');
    expect(DEMAND).toContain('FROM public.lightning_pool_session ps');
    expect(DEMAND).toContain('FROM public.cash_player_session cs');
    expect(DEMAND).toContain('max(t.last_human_seen_at)');
    expect(DEMAND).toContain('public.fn_cash_human_departure_dwell(p_game_id)');
    // An unknown profile is a person, exactly as in the hourly census.
    expect(DEMAND.split('p.is_horse IS DISTINCT FROM true').length - 1).toBe(3);
    expect(DEMAND).not.toMatch(/is_horse\s*=\s*true|is_horse IS TRUE|NOT\s+coalesce\(p\.is_horse/);
    // A reader: no write anywhere in it.
    expect(DEMAND).toContain('STABLE');
    expect(DEMAND).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/);
  });

  it('ON needs a person present and OFF fires with no demand; both thresholds keep their comparison', () => {
    expect(STATE).toContain(
      "AND v_live >= v_on\n        -- 20261203195013: horses alone never convert a game into Lightning;\n        -- a person at the game does, at the same threshold as before.\n        AND coalesce((v_demand ->> 'present')::boolean, false),"
    );
    expect(STATE).toContain('AND (v_live <= v_off');
    expect(STATE).toContain("OR NOT coalesce((v_demand ->> 'demand')::boolean, true)),");
    expect(STATE).toContain("'human_demand', coalesce((v_demand ->> 'demand')::boolean, true),");
  });

  it('a reversion is cancelled by population only while a person is in demand, at both re-asks', () => {
    const drive = between(CODE, 'DO $drive$', 'END $drive$;');
    expect(drive).toContain(
      "OR (v_live > v_off AND coalesce((v_state -> 'verdict' ->> 'human_demand')::boolean, true))) THEN"
    );
    const commit = between(CODE, 'DO $commit_off$', 'END $commit_off$;');
    expect(commit).toContain(
      "AND coalesce((v_state -> 'verdict' ->> 'human_demand')::boolean, true) THEN"
    );
  });

  it('the OFF trigger names its reason and keeps the pending_off dwell', () => {
    const off = between(CODE, 'DO $begin_off$', 'END $begin_off$;');
    expect(off).toContain("THEN 'no_human_in_the_game'");
    expect(off).toContain(
      "IF v_why IN ('population_at_or_below_off_threshold', 'no_human_in_the_game') AND coalesce("
    );
  });

  it('touches no money path and no tournament', () => {
    expect(CODE).not.toMatch(/fn_credit|chip_ledger|chip_balance|fn_add_chips|tournament/i);
    expect(CODE).not.toMatch(/\b(INSERT INTO|DELETE FROM|UPDATE public\.)/);
  });

  it('pins every predecessor against its captured production body, and the fixtures are those bodies', () => {
    const pins: Record<string, string> = {
      fn_cash_cluster_lightning_state: 'a0a699c92231fba5acd1ea260dfb9e8f',
      fn_cash_cluster_lightning_drive: 'fd793a38b67a7e4dd5f930b5e3409d93',
      fn_cash_cluster_begin_pending_off: '88c7931ea5b600c81c29e4b379d110dd',
      fn_cash_cluster_commit_must_move: '1451cf6a299e4a18ef273741306c50ba',
    };
    for (const [fn, md5] of Object.entries(pins)) {
      expect(MIGRATION).toContain(`'${md5}'`);
      const fixture = read(`scripts/ci/fixtures/lightning-horse-only-pool/${fn}.sql`);
      expect(createHash('md5').update(fixture).digest('hex'), fn).toBe(md5);
    }
  });

  it('is private, probed before commit, and its native proof runs in CI', () => {
    expect(MIGRATION).toContain(
      'REVOKE ALL ON FUNCTION public.fn_cash_cluster_human_demand(uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;'
    );
    for (const fn of [
      'fn_cash_cluster_human_demand',
      'fn_cash_cluster_lightning_state',
      'fn_cash_cluster_lightning_drive',
      'fn_cash_cluster_begin_pending_off',
      'fn_cash_cluster_commit_must_move',
    ]) {
      expect(MIGRATION).toContain(`-- @probe-for: public.${fn}\nDO $probe$`);
    }
    // Chained from the cash floor proof, which test-hourly-cash-caps-postgres.py
    // (CI server shard 2) runs.
    expect(read('scripts/ci/test-hourly-cash-caps-postgres.py')).toContain(
      'scripts/ci/test-cash-floor-round2-postinstall-hardening-postgres.py'
    );
    expect(read('scripts/ci/test-cash-floor-round2-postinstall-hardening-postgres.py')).toContain(
      "'scripts/ci/test-a-horse-only-lightning-pool-stands-down-postgres.py'"
    );
  });
});
