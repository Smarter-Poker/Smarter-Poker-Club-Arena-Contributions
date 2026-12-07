import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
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
 * THE HORSE OPTION TRIAL IS GATED AND CAPPED IN THE DATABASE (2026-12-03, PLO-OWNER lead-14 worker TRIAL; migration
 * *_horse_option_trial_instrument_ships_dark.sql, engine side server/src/engine/HorseOptionTrial.ts).
 * Installed on a scratch PostgreSQL with the switch's own objects stubbed:
 *  - it ships dark: no row, the effective call answers no trial;
 *  - a trial cannot enrol an option whose safety bars E1..E6 are not all recorded PASS, without a stated reason the
 *    offline bars cannot decide (E7), without the bars it replaces, or from any actor but the PLO-OWNER lead;
 *  - the caps: share 1..2000, 1..21 days, ONE running trial, only while the switch row is off, only on a build that
 *    reads trials; the terms never change after writing and a row is never deleted;
 *  - the automatic stops end a trial with no agent: S4 expiry, S1 harm, S2 broken split, S3 chip cap, S5 trips;
 *    a manual stop needs nothing.
 */
const TRIAL_MIGS = readdirSync(resolve(__dirname, '../../supabase/migrations'))
  .filter(
    (f) =>
      f.endsWith('_horse_option_trial_instrument_ships_dark.sql') ||
      f.endsWith('_horse_option_trial_admission_accepts_side_scoped_declared_ch.sql')
  )
  .sort();
const LEAD = 'PLO-OWNER lead-14 (Claude session_013U37bYtUc8C81tjcZc7MBN)';
const OPT = 'omahaOpenerFacingThreeBetRealisedPrice';
const BARS = 'b'.repeat(64);
const SHA40 = 'c'.repeat(40);

const STUB = `
DO $r$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $r$;
CREATE TABLE public.ca_horse_style_switch (option text PRIMARY KEY, state text NOT NULL, updated_by text, updated_at timestamptz, note text);
CREATE FUNCTION public.fn_ca_horse_option_switch_states(p_option text) RETURNS text[] LANGUAGE sql AS $$
  SELECT CASE p_option
    WHEN '${OPT}' THEN ARRAY['off','shadow','on_shadow','on']
    WHEN 'omahaMathCore' THEN ARRAY['off','shadow','on']
    WHEN 'heldOffOnly' THEN ARRAY['off']
    ELSE NULL END $$;
CREATE TABLE public.horse_brain_flush_receipts (worker_id uuid, source_release text, accepted_at timestamptz, fires jsonb);
INSERT INTO public.ca_horse_style_switch VALUES ('${OPT}', 'off', 'x', now(), null), ('omahaMathCore', 'off', 'x', now(), null);
`;

const doc = (over: Partial<Record<string, string>> = {}) => {
  const bars: Record<string, string> = {
    E1: 'PASS 0 differences / 28,000',
    E1b: 'PASS 0 / 28,000 forced-OFF arm and share 0',
    E2: 'PASS cost 0.81, p95 0.77 ms',
    E3: 'PASS call>fold and call>raise declared',
    E4: 'PASS 0 stack-off changes on 1,778 nodes',
    E5: 'PASS B4 exploit, B5 value-only, B7 mirrors',
    E6: 'PASS behaviour law mutation-checked; root-cause section P30',
    E7: 'B3 fold rate fails by construction in a cell below break-even; B8 the hand audit is not validated (JOB C); B6 realised chips are confounded by selection',
    Replaces: 'B3, B6, B8',
    'Declared changes': 'call>fold, call>raise',
    status: `Evidence NOT MET for PLO5; TRIAL ADMITTED for plo5 bars ${BARS}.`,
    ...over,
  };
  const lines = ['# ' + OPT, '', bars.status!, '', '## Trial admission', ''];
  for (const k of ['E1', 'E1b', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'Replaces', 'Declared changes'])
    if (bars[k] !== undefined) lines.push(`- ${k}: ${bars[k]}`);
  lines.push('', '## Something else', '');
  return lines.join('\n');
};
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

let sql: (text: string) => string;
let one: (text: string) => string;
let fails: (text: string) => string;
let stop: () => void = () => {};

beforeAll(() => {
  const root = resolve(__dirname, '../..');
  const bin = [
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the trial instrument law');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const serverUser = 'nobody';
  const cache = asRoot ? tmpdir() : resolve(root, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'horse-trial-'));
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
          cwd: root,
          env,
          input,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        });
  sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  one = (text: string) => run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();
  fails = (text: string) => {
    try {
      one(text);
    } catch (e) {
      return String((e as { stderr?: string }).stderr ?? e);
    }
    throw new Error(`expected a refusal: ${text}`);
  };
  run('initdb', ['-D', data, '-A', 'trust']);
  showServerLogWhenStartFails(resolve(scratch, 'postgres.log'), () =>
    run('pg_ctl', [
      '-D',
      data,
      '-l',
      resolve(scratch, 'postgres.log'),
      '-o',
      scratchPostgresListenOptions(socket),
      '-w',
      'start',
    ])
  );
  stop = () => {
    try {
      run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    } catch {
      /* already stopped */
    }
    rmSync(scratch, { recursive: true, force: true });
  };
  sql(STUB);
  for (const mig of TRIAL_MIGS) {
    sql(readFileSync(resolve(root, 'supabase/migrations', mig), 'utf8'));
  }
}, 120_000);
afterAll(() => stop());

const admit = (text = doc(), actor = LEAD, game = 'plo5') =>
  `SELECT public.fn_ca_horse_option_trial_record_admission(${q(OPT)}, ${q(game)}, ${q(
    `docs/horse-option-authority.d/${OPT}.md`
  )}, ${q(text)}, ${q(actor)})`;
const set = (
  o: {
    share?: number;
    days?: number;
    actor?: string;
    bars?: string;
    harm?: number;
    cap?: number;
  } = {}
) =>
  `SELECT public.fn_ca_horse_option_trial_set(${q(OPT)}, 'plo5', ${o.share ?? 2000}, ${o.days ?? 14}, ${q(
    o.bars ?? BARS
  )}, ${q(SHA40)}, ${o.harm ?? -2.0}, 40, ${o.cap ?? 3000}, ${q(o.actor ?? LEAD)}) ->> 'trial_id'`;
const capable = () =>
  sql(
    `INSERT INTO public.horse_brain_flush_receipts VALUES (gen_random_uuid(), 'rel1', now(), '[{"fires": 1, "feature": "option_trial_capable_seen"}]');`
  );
const running = () =>
  one(
    `SELECT coalesce(string_agg(trial_id::text, ','), '') FROM public.ca_horse_option_trial WHERE status = 'running'`
  );
const effective = () => JSON.parse(one(`SELECT public.fn_ca_horse_option_trial_effective()::text`));
const stopAll = () =>
  sql(
    `SELECT public.fn_ca_horse_option_trial_stop(trial_id, 'test', 'anyone') FROM public.ca_horse_option_trial WHERE status = 'running';`
  );
const recheck = (id: string) =>
  sql(`UPDATE public.ca_horse_option_trial SET last_checked_at = NULL WHERE trial_id = '${id}';`);
const receipts = (
  id: string,
  arm: 'on' | 'off',
  n: number,
  chips: number,
  changed = true,
  start = 0
) =>
  sql(`INSERT INTO public.ca_horse_trial_receipts
         (hand_id, trial_id, option, arm, action_ordinal, verdict_before, verdict_after, size_changed, applied, unread, from_node_chips, big_blind)
       SELECT gen_random_uuid(), '${id}', '${OPT}', '${arm}', g, 'call', ${changed ? "'fold'" : "'call'"}, false,
              ${arm === 'on' && changed}, false, ${chips} + (g % 2) * 2 - 1, 2
       FROM generate_series(${start}, ${start + n - 1}) g;`);

describe('it ships dark', () => {
  it('no trial row, and the effective call answers no trial', () => {
    expect(one('SELECT count(*) FROM public.ca_horse_option_trial')).toBe('0');
    expect(effective()).toEqual({ version: 1, trials: [] });
  });
});

describe('a trial cannot enrol an option whose safety bars are not recorded passed', () => {
  for (const bar of ['E1', 'E1b', 'E2', 'E3', 'E4', 'E5', 'E6'])
    it(`${bar} not PASS is refused`, () => {
      expect(fails(admit(doc({ [bar]: 'FAIL 3 differences' })))).toMatch(
        `safety bar ${bar} is not recorded PASS`
      );
    });
  it('a missing bar line is refused', () => {
    expect(fails(admit(doc({ E4: undefined as unknown as string })))).toMatch(
      'safety bar E4 is not recorded PASS'
    );
  });
  it('no stated reason the offline bars cannot decide, or a short one, is refused', () => {
    expect(fails(admit(doc({ E7: 'audit unvalidated' })))).toMatch('E7 must state');
  });
  it('no named bars to replace is refused', () => {
    expect(fails(admit(doc({ Replaces: '' })))).toMatch('must name the bars');
  });
  it('no TRIAL ADMITTED line in the status paragraph, or for another game, is refused', () => {
    expect(fails(admit(doc({ status: 'Evidence NOT MET for PLO5.' })))).toMatch('TRIAL ADMITTED');
    expect(fails(admit(doc(), LEAD, 'plo4'))).toMatch('TRIAL ADMITTED for plo4');
  });
  it('a worker, or any actor but the lead, is refused', () => {
    expect(fails(admit(doc(), 'PLO-OWNER lead-14 worker TRIAL (Claude session_x)'))).toMatch(
      'only the PLO-OWNER lead'
    );
    expect(fails(admit(doc(), 'HORSE SWITCH lane session_x'))).toMatch('only the PLO-OWNER lead');
  });
  it('an off-only option or one a main-thread reader gates on is refused', () => {
    expect(fails(admit(doc()).replace(q(OPT), q('heldOffOnly')))).toMatch(
      'not a registered option that takes on'
    );
    expect(
      fails(
        admit(doc()).replace(q(OPT), q('omahaMathCore')).replace(`${OPT}.md`, 'omahaMathCore.md')
      )
    ).toMatch('a main-thread reader gates on it');
  });
  it('a complete admission is recorded with the sha256 the database computed', () => {
    const r = JSON.parse(one(admit()));
    expect(r.bars_sha256).toBe(BARS);
    expect(r.replaces_bars).toEqual(['B3', 'B6', 'B8']);
    expect(r.declared_changes).toEqual(['call>fold', 'call>raise']);
  });
  it('M-C3 (#12698): accepts ip:/oop: side-scoped declared changes and refuses malformed prefixes', () => {
    const sideBars = 'e'.repeat(64);
    const sideDoc = doc({
      status: `Evidence NOT MET for PLO5; TRIAL ADMITTED for plo5 bars ${sideBars}.`,
      'Declared changes': 'ip:fold>call, oop:call>fold, call>raise, stackoff',
    });
    const r = JSON.parse(one(admit(sideDoc)));
    expect(r.bars_sha256).toBe(sideBars);
    expect(r.declared_changes).toEqual(['ip:fold>call', 'oop:call>fold', 'call>raise', 'stackoff']);
    for (const bad of [
      'bad:call>fold',
      'ip:stackoff',
      'oop:call>',
      'IP:call>fold',
      'ip:fold>bogus',
    ]) {
      expect(fails(admit(doc({ 'Declared changes': bad })))).toMatch(
        'not [ip:|oop:]<kind>><kind> or stackoff'
      );
    }
  });
});

describe('the caps and the entry rules of set', () => {
  it('no build that reads trials: refused', () => {
    expect(fails(set())).toMatch('option_trial_capable_seen');
  });
  it('a share over 20%, a horizon over 21 days, a worker actor, unknown bars: refused', () => {
    capable();
    expect(fails(set({ share: 2001 }))).toMatch('1..2000');
    expect(fails(set({ share: 0 }))).toMatch('1..2000');
    expect(fails(set({ days: 22 }))).toMatch('1..21 days');
    expect(fails(set({ actor: 'PLO-OWNER lead-14 worker TRIAL (Claude session_x)' }))).toMatch(
      'only the PLO-OWNER lead'
    );
    expect(fails(set({ bars: 'd'.repeat(64) }))).toMatch('no trial admission');
    expect(fails(set({ harm: -3 }))).toMatch('harm_z');
  });
  it('a switch row that is not off: refused', () => {
    sql(`UPDATE public.ca_horse_style_switch SET state = 'shadow' WHERE option = '${OPT}';`);
    expect(fails(set())).toMatch('only while its switch row is off');
    sql(`UPDATE public.ca_horse_style_switch SET state = 'off' WHERE option = '${OPT}';`);
  });
  it('a release serving without trial capability: refused', () => {
    sql(
      `INSERT INTO public.horse_brain_flush_receipts VALUES (gen_random_uuid(), 'old', now(), '[{"fires": 1, "feature": "x"}]');`
    );
    expect(fails(set())).toMatch('release old serves Horse decisions and does not read trials');
    sql(`DELETE FROM public.horse_brain_flush_receipts WHERE source_release = 'old';`);
  });
  it('a valid trial runs; a second one is refused (one at a time)', () => {
    const id = one(set());
    expect(running()).toBe(id);
    expect(fails(set())).toMatch('one trial at a time');
    const e = effective();
    expect(e.trials).toHaveLength(1);
    expect(Object.keys(e.trials[0]).sort()).toEqual(
      [
        'declared_changes',
        'expires_at',
        'game',
        'option',
        'share_bp',
        'starts_at',
        'trial_id',
      ].sort()
    );
    expect(e.trials[0]).toMatchObject({ trial_id: id, option: OPT, game: 'plo5', share_bp: 2000 });
  });
  it('even the table owner cannot write a share over the cap, a horizon over 21 days, or a second running row', () => {
    expect(fails(`UPDATE public.ca_horse_option_trial SET share_bp = 2001`)).toMatch(
      /terms .* are fixed|check constraint/
    );
    const adm = one(`SELECT max(id) FROM public.ca_horse_option_trial_admission`);
    const ins = (share: number, days: string) =>
      `INSERT INTO public.ca_horse_option_trial (option, game, share_bp, starts_at, expires_at, bars_sha256, authority_sha256, admission_id, code_version, replaces_bars, declared_changes, harm_z, min_changed, chip_cap, actor, status, stop_reason, stopped_at)
       VALUES ('${OPT}', 'plo5', ${share}, now(), now() + interval '${days}', '${BARS}', '${BARS}', ${adm}, '${SHA40}', '{B3}', '{}', -2, 40, 100, 'x', 'stopped', 'x', now())`;
    expect(fails(ins(2001, '1 day'))).toMatch('check constraint');
    expect(fails(ins(2000, '21 days 1 second'))).toMatch('ca_horse_option_trial_horizon');
    expect(
      fails(ins(2000, '1 day').replace("'stopped', 'x', now())", "'running', NULL, NULL)"))
    ).toMatch('ca_horse_option_trial_one_running');
  });
  it('the terms never change and a row is never deleted', () => {
    expect(
      fails(`UPDATE public.ca_horse_option_trial SET bars_sha256 = '${'e'.repeat(64)}'`)
    ).toMatch('fixed once written');
    expect(fails(`DELETE FROM public.ca_horse_option_trial`)).toMatch('never deleted');
  });
  it('a manual stop needs nothing, and a stopped trial never runs again', () => {
    const id = running();
    expect(
      JSON.parse(one(`SELECT public.fn_ca_horse_option_trial_stop('${id}', 'test', NULL)::text`))
        .stopped
    ).toBe(true);
    expect(effective()).toEqual({ version: 1, trials: [] });
    expect(
      fails(
        `UPDATE public.ca_horse_option_trial SET status = 'running', stop_reason = NULL, stopped_at = NULL WHERE trial_id = '${id}'`
      )
    ).toMatch('never runs again');
  });
});

describe('the automatic stops end a trial with no agent', () => {
  it('S4 expiry', () => {
    const id = one(set());
    // a row's horizon never changes once written, so expiry is proven on a row the table owner inserts already past it
    stopAll();
    const adm = one(`SELECT max(id) FROM public.ca_horse_option_trial_admission`);
    const old =
      one(`WITH x AS (INSERT INTO public.ca_horse_option_trial (option, game, share_bp, starts_at, expires_at, bars_sha256, authority_sha256, admission_id, code_version, replaces_bars, declared_changes, harm_z, min_changed, chip_cap, actor)
      VALUES ('${OPT}', 'plo5', 2000, now() - interval '15 days', now() - interval '1 minute', '${BARS}', '${BARS}', ${adm}, '${SHA40}', '{B3}', '{}', -2, 40, 100, 'x') RETURNING trial_id) SELECT trial_id FROM x`);
    expect(id).not.toBe(old);
    expect(effective()).toEqual({ version: 1, trials: [] });
    expect(
      one(
        `SELECT status || ' ' || stop_reason FROM public.ca_horse_option_trial WHERE trial_id = '${old}'`
      )
    ).toBe('expired S4 expiry');
  });
  it('S1 harm: the ON arm changed decisions below harm_z SE once min_changed', () => {
    const id = one(set());
    receipts(id, 'on', 40, -60);
    receipts(id, 'off', 40, 0, true, 1000);
    recheck(id);
    expect(effective().trials).toEqual([]);
    expect(
      one(`SELECT stop_reason FROM public.ca_horse_option_trial WHERE trial_id = '${id}'`)
    ).toBe('S1 harm');
  });
  it('S1 does not fire below min_changed', () => {
    const id = one(set());
    receipts(id, 'on', 39, -60);
    receipts(id, 'off', 40, 0, true, 1000);
    recheck(id);
    expect(effective().trials).toHaveLength(1);
    stopAll();
  });
  it('S2 broken split: hands by arm off the share by more than 3 SE', () => {
    const id = one(set());
    receipts(id, 'on', 200, 0, false);
    recheck(id);
    expect(effective().trials).toEqual([]);
    expect(
      one(`SELECT stop_reason FROM public.ca_horse_option_trial WHERE trial_id = '${id}'`)
    ).toBe('S2 split');
  });
  it('S3 chip cap', () => {
    const id = one(set({ cap: 500 }));
    receipts(id, 'on', 10, -60);
    receipts(id, 'off', 10, 0, true, 1000);
    recheck(id);
    expect(effective().trials).toEqual([]);
    expect(
      one(`SELECT stop_reason FROM public.ca_horse_option_trial WHERE trial_id = '${id}'`)
    ).toBe('S3 chip cap');
  });
  it('S5: three workers tripped', () => {
    const id = one(set());
    const tag = `option_trial_tripped_${id.replace(/-/g, '')}_seen`;
    for (let i = 0; i < 3; i++)
      sql(
        `INSERT INTO public.horse_brain_flush_receipts VALUES (gen_random_uuid(), 'rel1', now(), '[{"fires": 1, "feature": "${tag}"}]');`
      );
    recheck(id);
    expect(effective().trials).toEqual([]);
    expect(
      one(`SELECT stop_reason FROM public.ca_horse_option_trial WHERE trial_id = '${id}'`)
    ).toBe('S5 trips');
  });
  it('the checks run at most every 5 minutes: a fresh check is not repeated', () => {
    const id = one(set({ cap: 500 }));
    one(`SELECT public.fn_ca_horse_option_trial_effective()`);
    receipts(id, 'on', 10, -60);
    receipts(id, 'off', 10, 0, true, 1000);
    expect(effective().trials).toHaveLength(1);
    recheck(id);
    expect(effective().trials).toEqual([]);
  });
});
