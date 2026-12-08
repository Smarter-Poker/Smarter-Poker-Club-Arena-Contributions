// Run against the same isolated native PostgreSQL service as the member reward tests.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';

const host = process.env.PGHOST || '127.0.0.1';
assert.ok(
  ['127.0.0.1', '::1', 'localhost'].includes(host) || host.startsWith('/'),
  'Local PostgreSQL required',
);
const sql = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const migrations = '../../supabase/migrations/';
const fixtures = './fixtures/mission-reserve-admission/';
const custodyBaseline = '20261007132503_the_diamond_tournament_lane_leaves_custody_without_a_wallet_.sql';
const originalFunctions = [
  ['fn_poker_diamond_create_spin', '20260929163000_a_diamond_spin_draws_a_whole_prize.sql'],
  ['fn_poker_diamond_spin_draw', custodyBaseline],
  ['fn_poker_diamond_tournament_settle_overlay', custodyBaseline],
];

const database = 'test_reserve_admission_' + randomUUID().replaceAll('-', '');
const admin = new Client({ host, database: 'postgres' });
const client = new Client({ host, database });
await admin.connect();
try {
  await admin.query('CREATE DATABASE ' + database);
  await client.connect();
  await client.query('BEGIN');
  for (const role of ['anon', 'authenticated', 'service_role']) {
    const { rowCount } = await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role]);
    if (!rowCount) await client.query('CREATE ROLE ' + role);
  }
  await client.query(await sql(fixtures + 'schema.sql'));
  for (const [name, file] of originalFunctions) {
    const text = await sql(migrations + file);
    const start = text.indexOf('CREATE OR REPLACE FUNCTION public.' + name + '(');
    const bodyMarker = 'AS $function$';
    const body = text.indexOf(bodyMarker, start);
    const end = text.indexOf('$function$;', body + bodyMarker.length);
    assert.ok(start >= 0 && body > start && end > body, 'Missing preimage for ' + name);
    await client.query(text.slice(start, end + '$function$;'.length));
  }
  const migration = await sql(migrations + '20261208015754_kingfish_funds_a_bounded_mission_correction_reserve.sql');
  const start = migration.indexOf('CREATE FUNCTION smarter_private.house_balance_after_mission_reserve(');
  const end = migration.indexOf('END $admission$;', start);
  assert.ok(start >= 0 && end > start, 'Missing protected House admission migration');
  await client.query(migration.slice(start, end + 'END $admission$;'.length));
  await client.query(await sql(fixtures + 'verify.sql'));
  console.log('PASS native PostgreSQL: protected funds excluded from Spin listing, draw and guarantee cover; equal available cover proceeds');
} finally {
  await client.end();
  await admin.query('DROP DATABASE IF EXISTS ' + database);
  await admin.end();
}
