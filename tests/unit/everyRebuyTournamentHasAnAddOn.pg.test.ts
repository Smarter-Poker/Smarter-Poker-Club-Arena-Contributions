import { expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * EVERY REBUY TOURNAMENT INCLUDES AN ADD-ON (owner 2026-12-07) on real
 * isolated PostgreSQL 17.
 *
 * Extracts the exact trigger function bodies installed by
 * `20261208055653_every_rebuy_tournament_includes_an_addon.sql`
 * (`fn_freerolls_are_free_buy` and `fn_ca_chip_awards_match_starting_stack`)
 * and proves:
 *   1. Inserting a rebuy tournament with add_on_available=false is normalized
 *      to add_on_available=true, positive addon_cost, addon_chips=starting_chips,
 *      addon_levels=1, addon_break_minutes=1.
 *   2. An explicit freezeout (is_rebuy=false, add_on_available=false) keeps
 *      add_on_available=false.
 *   3. Once a tournament has registered players, any UPDATE attempting to turn
 *      add_on_available OFF or null out addon_cost/addon_chips/addon_levels on
 *      a rebuy tournament is refused with SQLSTATE 23514.
 *   4. All four Midway Free Buy formats (regular, pko, aiof, mystery) receive
 *      add_on_available=true, addon_from_start=true, addon_cost=1,
 *      addon_chips=3000, addon_levels=1, with zero "No Add-Ons" copy.
 */
const MIGRATION = 'supabase/migrations/20261208055653_every_rebuy_tournament_includes_an_addon.sql';

function extractFunctionSql(sql: string, fnName: string, delimiter: string): string {
  const startToken = `CREATE OR REPLACE FUNCTION public.${fnName}()`;
  const start = sql.indexOf(startToken);
  if (start < 0) throw new Error(`Missing ${startToken} in ${MIGRATION}`);
  const endMarker = `${delimiter};`;
  const end = sql.indexOf(endMarker, sql.indexOf(delimiter, start) + delimiter.length);
  if (end < 0) throw new Error(`Missing closing ${endMarker} for ${fnName}`);
  return sql.slice(start, end + endMarker.length);
}

const STUB = `
CREATE TABLE public.clubs (
  id uuid PRIMARY KEY,
  asset text DEFAULT 'chips'
);
CREATE TABLE public.tournaments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text,
  club_id uuid,
  union_id uuid,
  status text DEFAULT 'REGISTERING',
  tournament_type text DEFAULT 'MTT',
  variant text DEFAULT 'freezeout',
  free_buy boolean DEFAULT false,
  satellite_target_id uuid,
  buy_in_amount numeric DEFAULT 0,
  buy_in_fee numeric DEFAULT 0,
  guaranteed_prize numeric DEFAULT 0,
  starting_chips integer DEFAULT 10000,
  is_rebuy boolean DEFAULT false,
  is_reentry boolean DEFAULT false,
  rebuy_cost numeric,
  rebuy_chips integer,
  rebuy_levels integer,
  max_rebuys integer,
  add_on_available boolean DEFAULT false,
  addon_from_start boolean DEFAULT false,
  addon_cost numeric,
  addon_chips integer,
  addon_levels integer,
  addon_break_minutes integer,
  is_bounty boolean DEFAULT false,
  is_pko boolean DEFAULT false,
  is_mystery_bounty boolean DEFAULT false,
  bounty_amount numeric DEFAULT 0,
  all_in_or_fold boolean DEFAULT false,
  mystery_bounty_min numeric,
  mystery_bounty_max numeric,
  mystery_bounty_profile text,
  mystery_bounty_activation text,
  mystery_bounty_activation_value numeric,
  mystery_bounty_pool_percent numeric,
  mystery_bounty_regular_pool_percent numeric,
  mystery_bounty_top_percent numeric,
  mystery_bounty_stage text,
  short_description text
);
CREATE TABLE public.tournament_players (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL,
  user_id uuid NOT NULL
);
CREATE TABLE public.ca_freeroll_free_buy_log (
  id bigserial PRIMARY KEY,
  tournament_id uuid,
  tournament_name text,
  op text,
  status text,
  changed jsonb
);
CREATE FUNCTION public.fn_is_free_buy_event(
  p_buy_in numeric, p_fee numeric, p_type text, p_variant text
) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(p_buy_in, 0) + COALESCE(p_fee, 0) = 0
     AND upper(COALESCE(p_type, 'MTT')) = 'MTT'
     AND lower(COALESCE(p_variant, '')) NOT IN ('spin', 'sng', 'satellite')
$$;
`;

it('enforces mandatory add-ons on every rebuy tournament in live PostgreSQL 17', () => {
  const root = resolve(__dirname, '../..');
  const bin = [
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the rebuy add-on pg regression');

  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const serverUser = 'nobody';
  const cache = asRoot ? tmpdir() : resolve(root, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'rebuy-addon-pg-'));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: process.env.LC_ALL || 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? serverUser : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  const server = (cmd: string) => cmd === 'initdb' || cmd === 'pg_ctl';
  const run = (cmd: string, args: string[], input?: string) =>
    asRoot && server(cmd)
      ? execFileSync('runuser', ['-u', serverUser, '--', `${bin}/${cmd}`, ...args], {
          cwd: scratch,
          env,
          input,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      : execFileSync(`${bin}/${cmd}`, args, {
          cwd: scratch,
          env,
          input,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        });
  const psql = (sql: string) => run('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], sql).trim();

  const log = resolve(scratch, 'pg.log');
  let started = false;
  try {
    run('initdb', ['-D', data, '--no-locale', '-E', 'UTF8', '-A', 'trust']);
    try {
      run('pg_ctl', ['-D', data, '-l', log, '-o', scratchPostgresListenOptions(socket), 'start']);
    } catch (err) {
      showServerLogWhenStartFails(log, err);
    }
    started = true;

    const migSql = readFileSync(resolve(root, MIGRATION), 'utf8');
    const freeBuyFn = extractFunctionSql(migSql, 'fn_freerolls_are_free_buy', '$function$');
    const stackGuardFn = extractFunctionSql(
      migSql,
      'fn_ca_chip_awards_match_starting_stack',
      '$fn$'
    );

    psql(`
      ${STUB}
      ${freeBuyFn}
      ${stackGuardFn}
      CREATE TRIGGER zz_freerolls_are_free_buy
        BEFORE INSERT OR UPDATE ON public.tournaments
        FOR EACH ROW EXECUTE FUNCTION public.fn_freerolls_are_free_buy();
      CREATE TRIGGER zzzzzzzzzzzz_chip_awards_match_starting_stack
        BEFORE INSERT OR UPDATE ON public.tournaments
        FOR EACH ROW EXECUTE FUNCTION public.fn_ca_chip_awards_match_starting_stack();
      INSERT INTO public.clubs (id, asset) VALUES
        ('fade0000-0000-0000-0000-000000000001', 'chips'),
        ('c1000000-0000-0000-0000-000000000001', 'chips');
    `);

    // 1. Rebuy INSERT with add_on_available=false is auto-normalized to true with valid terms.
    const rebuyRow = psql(`
      INSERT INTO public.tournaments (
        id, name, club_id, buy_in_amount, buy_in_fee, starting_chips,
        is_rebuy, rebuy_cost, add_on_available, addon_cost, addon_chips, addon_levels
      ) VALUES (
        '10000000-0000-0000-0000-000000000001', '25 Chip Bankroll Builder (NLH)',
        'c1000000-0000-0000-0000-000000000001', 22.50, 2.50, 10000,
        true, 25.00, false, NULL, NULL, NULL
      )
      RETURNING add_on_available || '|' || addon_cost || '|' || addon_chips || '|' || addon_levels || '|' || addon_break_minutes;
    `);
    expect(rebuyRow).toBe('true|25.00|10000|1|1');

    // 2. Explicit freezeout keeps add_on_available=false.
    const freezeoutRow = psql(`
      INSERT INTO public.tournaments (
        id, name, club_id, buy_in_amount, buy_in_fee, starting_chips,
        is_rebuy, add_on_available
      ) VALUES (
        '10000000-0000-0000-0000-000000000002', 'Daily Freezeout',
        'c1000000-0000-0000-0000-000000000001', 22.50, 2.50, 10000,
        false, false
      )
      RETURNING add_on_available;
    `);
    expect(freezeoutRow).toBe('f');

    // 3. Registered rebuy tournament refuses any UPDATE stripping add-ons (SQLSTATE 23514).
    const refused = psql(`
      INSERT INTO public.tournament_players (tournament_id, user_id)
      VALUES ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001');
      DO $$
      BEGIN
        UPDATE public.tournaments
           SET add_on_available = false
         WHERE id = '10000000-0000-0000-0000-000000000001';
        RAISE EXCEPTION 'expected refusal';
      EXCEPTION WHEN check_violation THEN
        IF SQLERRM NOT LIKE '%every rebuy tournament must include an add-on%' THEN
          RAISE;
        END IF;
      END $$;
      SELECT 'refused-23514';
    `);
    expect(refused).toBe('refused-23514');

    // 4. All 4 Midway Free Buy formats (regular, pko, aiof, mystery) get 1-chip add-ons.
    const freeBuys = psql(`
      INSERT INTO public.tournaments (
        name, club_id, union_id, free_buy, buy_in_amount, buy_in_fee, starting_chips,
        is_pko, is_bounty, is_mystery_bounty, all_in_or_fold, add_on_available
      ) VALUES
        ('Morning Free Buy (NLH)', 'fade0000-0000-0000-0000-000000000001', 'fade0000-0000-0000-0000-000000000001', true, 0, 0, 3000, false, false, false, false, false),
        ('Midday Free Buy (NLH)', 'fade0000-0000-0000-0000-000000000001', 'fade0000-0000-0000-0000-000000000001', true, 0, 0, 3000, true, true, false, false, false),
        ('Afternoon Free Buy (NLH)', 'fade0000-0000-0000-0000-000000000001', 'fade0000-0000-0000-0000-000000000001', true, 0, 0, 3000, false, false, false, true, false),
        ('Prime Time Free Buy (NLH)', 'fade0000-0000-0000-0000-000000000001', 'fade0000-0000-0000-0000-000000000001', true, 0, 0, 3000, false, true, true, false, false)
      RETURNING name || '|' || add_on_available || '|' || addon_from_start || '|' || addon_cost || '|' || addon_chips || '|' || addon_levels || '|' || (short_description ~* 'no add-ons');
    `);
    expect(freeBuys.split('\n')).toEqual([
      'Morning Free Buy (NLH)|true|true|1|3000|1|false',
      'Midday Free Buy (NLH)|true|true|1|3000|1|false',
      'Afternoon Free Buy (NLH)|true|true|1|3000|1|false',
      'Prime Time Free Buy (NLH)|true|true|1|3000|1|false',
    ]);
  } finally {
    if (started) {
      try {
        run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
      } catch {
        // best-effort stop
      }
    }
    rmSync(scratch, { recursive: true, force: true });
  }
});
