/**
 * A HORSE ERROR IS WRITTEN TO THE REAL TABLE AND READ BACK BY THE ONE READER (2026-12-08, PLO lead-16).
 *
 * public.horse_error_log has never held a row in production. Until 2026-11-24 nothing wrote it; since then
 * server/src/services/HorseErrorLog.ts does, at four call sites, and the only test of that writer
 * (server/src/engine/AHorseDecisionErrorIsWritten.law.test.ts) replaces the database with an array that accepts
 * production's column names. So no insert of the writer's row into a real PostgreSQL table had ever been observed:
 * a wrong column type, a NOT NULL without a default, a grant the engine's role does not hold or a policy would
 * each have left the table empty with every row a counted write failure.
 *
 * Here the real writer writes through a database client that does what PostgREST does with the same call (an
 * INSERT of exactly the supplied columns, as the engine's service role) into the table built by the repository's
 * own migration on a scratch PostgreSQL, once for each of the four call sites, with the fields that call site
 * sends. Then the one shared reader (scripts/ops/horse-errors-lib.mjs readHorseErrors) reads the same database.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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

const pg = vi.hoisted(() => ({
  /** runs one statement batch as the engine's role; set once the scratch server is up */
  asServiceRole: null as null | ((text: string) => string),
  inserts: [] as { table: string; columns: string[] }[],
  warnings: [] as string[],
}));

vi.mock('../../server/src/services/supabase/client.js', () => ({
  supabase: {
    // What PostgREST does with `.from(table).insert(row)`: one INSERT of exactly the columns the body names (every
    // other column takes its default), run as the caller's role, the error returned and never thrown.
    from: (table: string) => ({
      insert: (row: Record<string, unknown>) => ({
        abortSignal: async () => {
          const columns = Object.keys(row);
          pg.inserts.push({ table, columns });
          if (!/^[a-z_]+$/.test(table) || columns.some((c) => !/^[a-z_]+$/.test(c)))
            return { error: { message: 'bad identifier' } };
          if (!pg.asServiceRole) return { error: { message: 'no database' } };
          const tag = `$body${Math.random().toString(36).slice(2, 10)}$`;
          const list = columns.map((c) => `"${c}"`).join(', ');
          try {
            pg.asServiceRole(
              `INSERT INTO public."${table}" (${list}) SELECT ${list} FROM jsonb_populate_record(NULL::public."${table}", ${tag}${JSON.stringify(row)}${tag}::jsonb);`
            );
            return { error: null };
          } catch (e) {
            return { error: { message: String((e as { stderr?: string }).stderr ?? e) } };
          }
        },
      }),
    }),
  },
  maintenanceSupabase: {},
}));
vi.mock('../../server/src/services/errorReporter.js', () => ({
  reportError: vi.fn(),
  reportWarning: (message: string) => {
    pg.warnings.push(message);
  },
}));

import {
  HORSE_ERROR_TYPES,
  _resetHorseErrorLogForTests,
  recordHorseError,
  startHorseErrorLog,
  stopHorseErrorLog,
  type HorseErrorEvent,
} from '../../server/src/services/HorseErrorLog';
import { drainFires, enableBrainTelemetry } from '../../server/src/engine/BrainTelemetry';
import { readHorseErrors } from '../../scripts/ops/horse-errors-lib.mjs';

const ROOT = resolve(__dirname, '../..');
const MIGRATION = readdirSync(resolve(ROOT, 'supabase/migrations')).filter((f) =>
  f.endsWith('_the_horse_error_log_table_is_part_of_the_schema_the_engine_w.sql')
);
const HORSE = '0a000000-0000-4000-8000-000000000001';
const TABLE = '0b000000-0000-4000-8000-000000000002';

/**
 * THE FOUR CALL SITES, each with the fields it sends (the source lines are pinned below, so a call site that
 * changes its type or stops recording fails here):
 *   ServerTableEngineTurns.ts  decision_fallback   the worker-fallback path of scheduleHorseAction
 *   ServerTableEngineTurns.ts  action_corrected    the legalizer correction
 *   LightningHorse.ts          lightning_fallback  the same rejection on a Lightning turn
 *   horseDecision/lane.ts      worker_failed       a decision worker shard died
 */
const CALL_SITES: { file: string; event: HorseErrorEvent }[] = [
  {
    file: 'server/src/engine/ServerTableEngineTurns.ts',
    event: {
      type: 'decision_fallback',
      reason: 'expired',
      error: new Error('horse decision expired after 1500 ms holding As Kd'),
      horseId: HORSE,
      tableId: TABLE,
      handNumber: 4812,
      variant: 'plo5',
      mode: 'cash',
      street: 'turn',
      action: 'fold',
      optionsOn: ['omahaOpponentLifetimeHud'],
      extra: { fallback_reason: 'expired', core_recovered: false },
    },
  },
  {
    file: 'server/src/engine/ServerTableEngineTurns.ts',
    event: {
      type: 'action_corrected',
      reason: 'pot_or_cap_max_raise',
      horseId: HORSE,
      tableId: TABLE,
      handNumber: 4813,
      variant: 'plo4',
      mode: 'tournament',
      street: 'flop',
      optionsOn: [],
      extra: { chosen_action: 'raise' },
    },
  },
  {
    file: 'server/src/lightning/LightningHorse.ts',
    event: {
      type: 'lightning_fallback',
      reason: 'capacity_refused',
      error: new Error('decision lane at capacity'),
      horseId: HORSE,
      tableId: null,
      handNumber: null,
      variant: 'nlh',
      mode: 'cash',
      street: 'preflop',
      optionsOn: [],
    },
  },
  {
    file: 'server/src/engine/horseDecision/lane.ts',
    event: {
      type: 'worker_failed',
      reason: 'replaced_alone',
      error: new Error('worker exited with code 1'),
      extra: { shard: 3 },
    },
  },
];

let sql: (text: string) => string;
let one: (text: string) => string;
let stop: () => void = () => {};

beforeAll(() => {
  const bin = [
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the Horse error log law');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const serverUser = 'nobody';
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'horse-errors-'));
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
          cwd: ROOT,
          env,
          input,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        });
  sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  one = (text: string) => run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();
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
  sql(`
DO $r$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  -- as on Supabase: the engine's role bypasses row level security and holds only what it is granted
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role BYPASSRLS; END IF;
END $r$;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
-- the receipts the reader's second source reads (the columns it names)
CREATE TABLE public.horse_brain_flush_receipts (worker_id uuid, source_release text, collected_at timestamptz, fires jsonb);
GRANT SELECT ON public.horse_brain_flush_receipts TO service_role;
`);
  expect(MIGRATION).toHaveLength(1);
  // THE TABLE IS THE REPOSITORY'S OWN: created by its migration, with that migration's grants and its checks
  sql(readFileSync(resolve(ROOT, 'supabase/migrations', MIGRATION[0]!), 'utf8'));
  pg.asServiceRole = (text: string) =>
    run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-q'], `SET ROLE service_role;\n${text}`);
}, 120_000);
afterAll(() => stop());

beforeEach(() => {
  _resetHorseErrorLogForTests();
  pg.inserts.length = 0;
  pg.warnings.length = 0;
  sql('TRUNCATE public.horse_error_log; TRUNCATE public.horse_brain_flush_receipts;');
});

/** the reader's database access: one SELECT, as the report tooling's role, rows as objects */
const queryDb = async (text: string) =>
  JSON.parse(
    pg.asServiceRole!(
      `SELECT coalesce(json_agg(t), '[]'::json) FROM (${text.trim().replace(/;$/, '')}) t;`
    )
  ) as Record<string, unknown>[];
const METRICS_ZERO =
  'poker_horse_decision_fallbacks_total{reason="expired"} 0\npoker_horse_legalizer_degraded_total{variant="nlh",mode="cash",reason="pot_or_cap_max_raise"} 0\n';
const rows = () =>
  JSON.parse(
    one(
      `SELECT coalesce(json_agg(t ORDER BY t.error_type), '[]'::json) FROM public.horse_error_log t`
    )
  ) as Record<string, any>[];

describe('the four call sites still record what this test writes', () => {
  it('each names its type in a recordHorseError call, and the four types are the whole closed set', () => {
    expect(CALL_SITES.map((c) => c.event.type).sort()).toEqual([...HORSE_ERROR_TYPES].sort());
    for (const { file, event } of CALL_SITES) {
      const src = readFileSync(resolve(ROOT, file), 'utf8');
      const at = new RegExp(`recordHorseError\\(\\{\\s*type: '${event.type}'`).exec(src);
      expect([file, event.type, at !== null]).toEqual([file, event.type, true]);
      // every field this test sends for the site is a field the site sends
      const call = src.slice(at!.index, at!.index + 1200);
      for (const key of Object.keys(event).filter((k) => k !== 'type'))
        expect([file, event.type, key, new RegExp(`\\b${key}\\b`).test(call)]).toEqual([
          file,
          event.type,
          key,
          true,
        ]);
    }
  });
});

describe('the writer inserts a row into the real table for each of the four call sites', () => {
  it('four events, four rows, as the service role, each with its public context and never a card', async () => {
    startHorseErrorLog();
    const at = Date.parse('2026-12-08T12:00:00Z');
    for (const { event } of CALL_SITES) recordHorseError(event, at);
    await stopHorseErrorLog();
    expect(pg.warnings).toEqual([]);
    expect(pg.inserts).toHaveLength(4);
    for (const i of pg.inserts) {
      expect(i.table).toBe('horse_error_log');
      // the writer names five columns; id, resolved and created_at are the table's defaults
      expect(i.columns.sort()).toEqual([
        'context',
        'error_message',
        'error_type',
        'horse_id',
        'stack_trace',
      ]);
    }
    const got = rows();
    expect(got.map((r) => r.error_type)).toEqual([...HORSE_ERROR_TYPES].sort());
    for (const r of got) {
      expect(r.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(r.resolved).toBe(false);
      expect(Date.parse(r.created_at)).toBeGreaterThan(Date.parse('2026-12-01T00:00:00Z'));
      expect(r.context.occurrences).toBe(1);
      expect(r.context.window_ms).toBe(60_000);
      expect(r.context.first_at).toBe('2026-12-08T12:00:00.000Z');
      expect(typeof r.context.build).toBe('string');
      // no card token in any stored text
      expect(JSON.stringify(r)).not.toMatch(/\bA[shdc]\b|\bK[shdc]\b/);
    }
    const by = Object.fromEntries(got.map((r) => [r.error_type, r]));
    expect(by.decision_fallback).toMatchObject({
      horse_id: HORSE,
      error_message: 'horse decision expired after 1500 ms holding [card] [card]',
      context: {
        reason: 'expired',
        table_id: TABLE,
        hand_number: 4812,
        variant: 'plo5',
        mode: 'cash',
        street: 'turn',
        action: 'fold',
        options_on: ['omahaOpponentLifetimeHud'],
        fallback_reason: 'expired',
        core_recovered: false,
      },
    });
    expect(by.decision_fallback.stack_trace).toContain('Error:');
    expect(by.action_corrected).toMatchObject({
      horse_id: HORSE,
      error_message: null,
      stack_trace: null,
      context: {
        reason: 'pot_or_cap_max_raise',
        variant: 'plo4',
        mode: 'tournament',
        street: 'flop',
        action: null,
        chosen_action: 'raise',
      },
    });
    expect(by.lightning_fallback).toMatchObject({
      horse_id: HORSE,
      context: { reason: 'capacity_refused', table_id: null, hand_number: null, variant: 'nlh' },
    });
    expect(by.worker_failed).toMatchObject({
      horse_id: null,
      error_message: 'worker exited with code 1',
      context: { reason: 'replaced_alone', shard: 3, variant: null, mode: null },
    });
  });

  it('the rest of a minute is one more row carrying its occurrences, written at shutdown', async () => {
    startHorseErrorLog();
    const at = Date.parse('2026-12-08T12:00:00Z');
    const ev = CALL_SITES[0]!.event;
    recordHorseError(ev, at);
    recordHorseError(ev, at + 1_000);
    recordHorseError(ev, at + 2_000);
    await stopHorseErrorLog();
    const got = rows();
    expect(got.map((r) => r.context.occurrences).sort()).toEqual([1, 2]);
    const rep = await readHorseErrors({
      since: '2026-12-01T00:00:00Z',
      queryDb,
      fetchMetricsText: async () => METRICS_ZERO,
    });
    // the reader counts occurrences, not rows
    expect(rep.sources.errorLog).toMatchObject({ read: true, logRows: 2, occurrences: 3 });
  });

  it('the grants are the migration`s: the engine`s role inserts and reads and cannot delete; a client role reads nothing', () => {
    expect(
      one(`SELECT has_table_privilege('service_role','public.horse_error_log','INSERT')`)
    ).toBe('t');
    expect(() => pg.asServiceRole!('DELETE FROM public.horse_error_log;')).toThrow(
      /permission denied/
    );
    expect(() => sql('SET ROLE anon; SELECT count(*) FROM public.horse_error_log;')).toThrow(
      /permission denied/
    );
  });

  it('a row the table refuses is a counted write failure, which the reader reports: a dead writer never reads as zero', async () => {
    enableBrainTelemetry();
    drainFires();
    sql('REVOKE INSERT ON public.horse_error_log FROM service_role;');
    try {
      startHorseErrorLog();
      recordHorseError(CALL_SITES[3]!.event, Date.parse('2026-12-08T12:00:00Z'));
      await stopHorseErrorLog();
    } finally {
      sql('GRANT INSERT ON public.horse_error_log TO service_role;');
    }
    expect(rows()).toEqual([]);
    expect(pg.warnings).toHaveLength(1);
    expect(pg.warnings[0]).toContain(
      'horse_error_log row not written (worker_failed/replaced_alone)'
    );
    const fires = drainFires();
    expect(fires).toEqual([{ feature: 'horse_error_log_write_exception_seen', fires: 1 }]);
    // the engine flushes its fires as a receipt; the reader's second source finds the failure in it
    sql(
      `INSERT INTO public.horse_brain_flush_receipts VALUES (gen_random_uuid(), 'rel1', now(), '${JSON.stringify(
        [...fires, { feature: 'decide_postflop', fires: 40 }]
      )}'::jsonb);`
    );
    const rep = await readHorseErrors({
      since: '2026-12-01T00:00:00Z',
      queryDb,
      fetchMetricsText: async () => METRICS_ZERO,
    });
    expect(rep.sources.errorLog.occurrences).toBe(0);
    expect(rep.verdict).toBe('ERRORS');
    expect(rep.sources.receipts.features).toEqual([
      expect.objectContaining({ feature: 'horse_error_log_write_exception_seen', fires: 1 }),
    ]);
  });
});

describe('the one reader reads the same database', () => {
  it('nothing written and a quiet receipt: CLEAN; the four rows: ERRORS, by type and reason', async () => {
    sql(
      `INSERT INTO public.horse_brain_flush_receipts VALUES (gen_random_uuid(), 'rel1', now(), '[{"feature":"decide_postflop","fires":12}]'::jsonb);`
    );
    const read = () =>
      readHorseErrors({
        since: '2026-12-01T00:00:00Z',
        queryDb,
        fetchMetricsText: async () => METRICS_ZERO,
      });
    const before = await read();
    expect(before.verdict).toBe('CLEAN');
    expect(before.sources.receipts).toMatchObject({
      read: true,
      receipts: 1,
      workers: 1,
      fires: 0,
    });

    startHorseErrorLog();
    for (const { event } of CALL_SITES) recordHorseError(event);
    await stopHorseErrorLog();
    const after = await read();
    expect(after.verdict).toBe('ERRORS');
    expect(after.sources.errorLog).toMatchObject({ read: true, logRows: 4, occurrences: 4 });
    expect(
      after.sources.errorLog.byReason.map((r: { errorType: string; reason: string }) => [
        r.errorType,
        r.reason,
      ])
    ).toEqual([
      ['action_corrected', 'pot_or_cap_max_raise'],
      ['decision_fallback', 'expired'],
      ['lightning_fallback', 'capacity_refused'],
      ['worker_failed', 'replaced_alone'],
    ]);
    expect(after.reasons).toEqual(['horse_error_log=4 (4 rows)']);
  });
});
