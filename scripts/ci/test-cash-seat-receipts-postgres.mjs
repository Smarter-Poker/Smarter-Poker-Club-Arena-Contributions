#!/usr/bin/env node
/**
 * Native PostgreSQL proof for 20261207180428_cash_seat_wait_is_measured.sql.
 *
 * Starts its own throwaway cluster (initdb in a temp dir, a Unix socket, no
 * network, no production URL or identity accepted), installs a minimal fixture
 * of the tables the triggers read, installs the migration byte for byte, and
 * drives every journey through plain table writes, exactly as the queue
 * functions write them: one request id from Join Game to the end, every end
 * reason, idempotent duplicate client receipts, a spoofed receipt for another
 * player's offer, RLS and grants, and "every request ends exactly once".
 *
 * Run: PG_BIN=/usr/lib/postgresql/17/bin node --test scripts/ci/test-cash-seat-receipts-postgres.mjs
 *
 * Hosted CI runs it on every pull request that admits the server lane (any
 * migration does): scripts/ci/test-hourly-cash-caps-postgres.py chains it, in
 * Server Engine shard 2, like the other cash-floor proofs. That job installs
 * only server/ dependencies, so `pg` is read from server/node_modules when the
 * root tree has none, and the PostgreSQL binaries are discovered the same way
 * the chain discovers them (PG17 first, else the newest installed major).
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
function loadPg() {
  for (const owner of ['package.json', 'server/package.json']) {
    try {
      return createRequire(join(ROOT, owner))('pg');
    } catch {
      // Try the next installed tree.
    }
  }
  throw new Error('the pg client is not installed in node_modules or server/node_modules');
}
const pg = loadPg();
function installedMajors() {
  try {
    return readdirSync('/usr/lib/postgresql')
      .filter((d) => /^\d+$/.test(d))
      .sort((a, b) => Number(b) - Number(a))
      .map((d) => `/usr/lib/postgresql/${d}/bin`);
  } catch {
    return [];
  }
}
const MIGRATION = join(ROOT, 'supabase/migrations/20261207180428_cash_seat_wait_is_measured.sql');
const BIN =
  process.env.PG_BIN ||
  ['/usr/lib/postgresql/17/bin', ...installedMajors()].find((d) => existsSync(`${d}/initdb`));
assert.ok(BIN, 'PostgreSQL server binaries unavailable; provide PG_BIN');

const dir = mkdtempSync(join(tmpdir(), 'cash-seat-receipts-'));
const data = join(dir, 'data');
const PORT = 5400 + Math.floor(Math.random() * 500);
let server;
let admin;

const ALICE = '10000000-0000-4000-8000-00000000000a';
const BOB = '10000000-0000-4000-8000-00000000000b';
const HORSE = '10000000-0000-4000-8000-00000000000c';
const GAME = '20000000-0000-4000-8000-000000000001';
const T1 = '30000000-0000-4000-8000-000000000001';
const T2 = '30000000-0000-4000-8000-000000000002';

const FIXTURE = `
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
GRANT USAGE ON SCHEMA auth, smarter_private, public TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean);
CREATE TABLE public.cash_games (id uuid PRIMARY KEY, name text, template_name text, variant text,
  enabled boolean NOT NULL DEFAULT true, closed_at timestamptz);
CREATE TABLE public.tables (id uuid PRIMARY KEY, cluster_id uuid, tournament_id uuid,
  lifecycle text NOT NULL DEFAULT 'live', is_deleted boolean DEFAULT false);
CREATE TABLE public.table_waitlist (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid,
  user_id uuid, position integer, status text, notified_at timestamptz,
  created_at timestamptz DEFAULT now(), hold_expires_at timestamptz);
CREATE UNIQUE INDEX table_waitlist_one_active_per_player_uidx ON public.table_waitlist (table_id, user_id)
  WHERE status IN ('waiting', 'notified');
ALTER TABLE public.table_waitlist ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.cash_game_waitlist (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), game_id uuid,
  user_id uuid, status text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
CREATE UNIQUE INDEX cash_game_waitlist_one_open ON public.cash_game_waitlist (game_id, user_id)
  WHERE status IN ('waiting', 'notified');
INSERT INTO public.profiles VALUES ('${ALICE}', false), ('${BOB}', false), ('${HORSE}', true);
INSERT INTO public.cash_games (id, name, template_name, variant) VALUES ('${GAME}', 'Classic 1/2 NLH', 'classic', 'nlh');
INSERT INTO public.tables (id, cluster_id) VALUES ('${T1}', '${GAME}'), ('${T2}', '${GAME}');
`;

// A root shell (a cloud workspace) cannot own a cluster: run it as postgres.
const ROOTED = typeof process.getuid === 'function' && process.getuid() === 0;
const as = (bin, args) => (ROOTED ? ['runuser', ['-u', 'postgres', '--', bin, ...args]] : [bin, args]);
function run(bin, args) {
  const [cmd, argv] = as(bin, args);
  return execFileSync(cmd, argv, { stdio: 'pipe' });
}
function pgCtl(...args) {
  return run(`${BIN}/pg_ctl`, args);
}

before(async () => {
  if (ROOTED) execFileSync('chown', ['postgres', dir]);
  run(`${BIN}/initdb`, ['-D', data, '-A', 'trust', '-U', 'postgres', '--no-sync']);
  const [cmd, argv] = as(`${BIN}/postgres`, ['-D', data, '-k', dir, '-p', String(PORT), '-c', 'listen_addresses=', '-c', 'fsync=off']);
  server = spawn(cmd, argv, { stdio: 'ignore' });
  for (let i = 0; i < 100; i += 1) {
    try {
      execFileSync(`${BIN}/pg_isready`, ['-h', dir, '-p', String(PORT)], { stdio: 'pipe' });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  admin = new pg.Client({ host: dir, port: PORT, user: 'postgres', database: 'postgres' });
  await admin.connect();
  await admin.query(FIXTURE);
  await admin.query(readFileSync(MIGRATION, 'utf8'));
});

after(async () => {
  await admin?.end().catch(() => {});
  try {
    pgCtl('stop', '-D', data, '-m', 'immediate');
  } catch {
    server?.kill('SIGKILL');
  }
  rmSync(dir, { recursive: true, force: true });
});

const q = async (sql, args = []) => (await admin.query(sql, args)).rows;
const one = async (sql, args = []) => (await q(sql, args))[0];

/** Run fn_cash_seat_receipt as an authenticated player, as PostgREST would. */
async function asPlayer(uid, offerId, offeredAt, stage, reason = null) {
  await admin.query('BEGIN');
  try {
    await admin.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [uid ?? '']);
    await admin.query('SET LOCAL ROLE authenticated');
    const r = await one('SELECT public.fn_cash_seat_receipt($1, $2, $3, $4) AS r', [offerId, offeredAt, stage, reason]);
    await admin.query('COMMIT');
    return r.r;
  } catch (e) {
    await admin.query('ROLLBACK');
    throw e;
  }
}

async function receipts(requestId) {
  return q(
    `SELECT stage, reason, source, offer_id, request_kind FROM smarter_private.cash_seat_receipts
      WHERE request_id = $1 ORDER BY id`,
    [requestId]
  );
}
const endOf = async (requestId) =>
  (await q(`SELECT reason FROM smarter_private.cash_seat_receipts WHERE request_id = $1 AND stage = 'ended'`, [requestId])).map((r) => r.reason);

/** The game queue door: queued, then offered a table (fn_offer_open_seat's two writes). */
async function queueAndOffer(user, table) {
  const req = (await one(`INSERT INTO public.cash_game_waitlist (game_id, user_id, status) VALUES ($1, $2, 'waiting') RETURNING id`, [GAME, user])).id;
  await q(`UPDATE public.cash_game_waitlist SET status = 'notified' WHERE id = $1`, [req]);
  const hold = await one(
    `INSERT INTO public.table_waitlist (table_id, user_id, position, status) VALUES ($1, $2, 0, 'waiting') RETURNING id`,
    [table, user]
  );
  const offer = await one(
    `UPDATE public.table_waitlist SET status = 'notified', notified_at = now(), hold_expires_at = now() + interval '60 seconds'
      WHERE id = $1 RETURNING id, notified_at`,
    [hold.id]
  );
  return { req, offerId: offer.id, offeredAt: offer.notified_at };
}
async function lapse(offerId) {
  // The hold ran out: its deadline is in the past when the sweep expires it.
  await q(`UPDATE public.table_waitlist SET hold_expires_at = now() - interval '1 second' WHERE id = $1`, [offerId]);
  await q(`UPDATE public.table_waitlist SET status = 'expired' WHERE id = $1`, [offerId]);
}
async function clean() {
  await q(`ALTER TABLE smarter_private.cash_seat_receipts DISABLE TRIGGER USER`);
  await q(`DELETE FROM smarter_private.cash_seat_receipts`);
  await q(`ALTER TABLE smarter_private.cash_seat_receipts ENABLE TRIGGER USER`);
  await q(`DELETE FROM public.table_waitlist; DELETE FROM public.cash_game_waitlist`);
  await q(`UPDATE public.tables SET lifecycle = 'live'; UPDATE public.cash_games SET enabled = true, closed_at = NULL`);
}

test('one request id runs from Join Game to a seat, through every stage', async () => {
  await clean();
  const { req, offerId, offeredAt } = await queueAndOffer(ALICE, T1);
  assert.deepEqual(await asPlayer(ALICE, offerId, offeredAt, 'delivered'), { ok: true, recorded: true, request_id: req });
  assert.equal((await asPlayer(ALICE, offerId, offeredAt, 'displayed')).recorded, true);
  assert.equal((await asPlayer(ALICE, offerId, offeredAt, 'buy_in_submitted')).recorded, true);
  await q(`UPDATE public.table_waitlist SET status = 'seated' WHERE id = $1`, [offerId]);
  await q(`UPDATE public.cash_game_waitlist SET status = 'seated' WHERE id = $1`, [req]);
  const rows = await receipts(req);
  assert.deepEqual(
    rows.map((r) => r.stage),
    ['requested', 'offered', 'delivered', 'displayed', 'buy_in_submitted', 'offer_ended', 'ended']
  );
  assert.ok(rows.every((r) => r.request_kind === 'game_queue'));
  assert.deepEqual(await endOf(req), ['seated']);
});

test('duplicate deliveries are idempotent and a background resume cannot claim a dead offer as seen', async () => {
  await clean();
  const { offerId, offeredAt } = await queueAndOffer(ALICE, T1);
  assert.equal((await asPlayer(ALICE, offerId, offeredAt, 'delivered')).recorded, true);
  for (let i = 0; i < 3; i += 1) assert.equal((await asPlayer(ALICE, offerId, offeredAt, 'delivered')).recorded, false);
  assert.equal((await one(`SELECT count(*)::int n FROM smarter_private.cash_seat_receipts WHERE stage = 'delivered'`)).n, 1);
  await lapse(offerId);
  assert.deepEqual(await asPlayer(ALICE, offerId, offeredAt, 'displayed'), { ok: false, reason: 'offer_closed' });
});

test('a receipt for another player, a stale generation or no session is refused', async () => {
  await clean();
  const { offerId, offeredAt } = await queueAndOffer(ALICE, T1);
  assert.deepEqual(await asPlayer(BOB, offerId, offeredAt, 'displayed'), { ok: false, reason: 'not_your_offer' });
  assert.deepEqual(await asPlayer(null, offerId, offeredAt, 'displayed'), { ok: false, reason: 'not_authenticated' });
  const earlier = new Date(new Date(offeredAt).getTime() - 5000).toISOString();
  assert.deepEqual(await asPlayer(ALICE, offerId, earlier, 'displayed'), { ok: false, reason: 'stale_offer' });
  assert.deepEqual(await asPlayer(ALICE, offerId, offeredAt, 'seated'), { ok: false, reason: 'invalid_stage' });
  assert.deepEqual(await asPlayer(ALICE, offerId, offeredAt, 'buy_in_refused', 'free_chips'), { ok: false, reason: 'invalid_reason' });
  assert.equal((await one(`SELECT count(*)::int n FROM smarter_private.cash_seat_receipts WHERE source = 'client'`)).n, 0);
});

test('a browser can neither read nor write the receipts directly, nor run the report', async () => {
  for (const role of ['authenticated', 'anon']) {
    await admin.query('BEGIN');
    await admin.query(`SET LOCAL ROLE ${role}`);
    await assert.rejects(admin.query('SELECT 1 FROM smarter_private.cash_seat_receipts'), /permission denied/);
    await admin.query('ROLLBACK');
    await admin.query('BEGIN');
    await admin.query(`SET LOCAL ROLE ${role}`);
    await assert.rejects(admin.query(`SELECT public.fn_cash_seat_service_report(now() - interval '1 day', now())`), /permission denied/);
    await admin.query('ROLLBACK');
  }
  await admin.query('BEGIN');
  await admin.query('SET LOCAL ROLE anon');
  await assert.rejects(admin.query(`SELECT public.fn_cash_seat_receipt(gen_random_uuid(), now(), 'displayed')`), /permission denied/);
  await admin.query('ROLLBACK');
  await clean();
  await queueAndOffer(BOB, T2);
  await assert.rejects(q(`UPDATE smarter_private.cash_seat_receipts SET reason = 'seated'`), /append_only/);
  await assert.rejects(q(`DELETE FROM smarter_private.cash_seat_receipts`), /append_only/);
});

test('every end reason, each written exactly once', async () => {
  await clean();
  const cases = {};
  // expired_unseen: offered, never shown, hold ran out, queue row expired.
  let j = await queueAndOffer(ALICE, T1);
  await lapse(j.offerId);
  await q(`UPDATE public.cash_game_waitlist SET status = 'expired' WHERE id = $1`, [j.req]);
  cases.expired_unseen = j.req;
  // expired_seen_not_accepted
  j = await queueAndOffer(BOB, T1);
  await asPlayer(BOB, j.offerId, j.offeredAt, 'displayed');
  await lapse(j.offerId);
  await q(`UPDATE public.cash_game_waitlist SET status = 'expired' WHERE id = $1`, [j.req]);
  cases.expired_seen_not_accepted = j.req;
  // insufficient_funds
  j = await queueAndOffer(HORSE, T1);
  await q(`UPDATE public.profiles SET is_horse = false WHERE id = $1`, [HORSE]);
  await asPlayer(HORSE, j.offerId, j.offeredAt, 'displayed');
  await asPlayer(HORSE, j.offerId, j.offeredAt, 'buy_in_refused', 'insufficient_funds');
  await lapse(j.offerId);
  await q(`UPDATE public.cash_game_waitlist SET status = 'expired' WHERE id = $1`, [j.req]);
  await q(`UPDATE public.profiles SET is_horse = true WHERE id = $1`, [HORSE]);
  cases.insufficient_funds = j.req;
  // expired_unoffered: queued for a day, never offered.
  let r = (await one(`INSERT INTO public.cash_game_waitlist (game_id, user_id, status) VALUES ($1, $2, 'waiting') RETURNING id`, [GAME, ALICE])).id;
  await q(`UPDATE public.cash_game_waitlist SET status = 'expired' WHERE id = $1`, [r]);
  cases.expired_unoffered = r;
  // cancelled_by_player: the player's own session leaves the list.
  r = (await one(`INSERT INTO public.cash_game_waitlist (game_id, user_id, status) VALUES ($1, $2, 'waiting') RETURNING id`, [GAME, ALICE])).id;
  await admin.query('BEGIN');
  await admin.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [ALICE]);
  await admin.query(`UPDATE public.cash_game_waitlist SET status = 'cancelled' WHERE id = $1`, [r]);
  await admin.query('COMMIT');
  cases.cancelled_by_player = r;
  // cancelled_by_platform: no session, e.g. the cluster tick.
  r = (await one(`INSERT INTO public.cash_game_waitlist (game_id, user_id, status) VALUES ($1, $2, 'waiting') RETURNING id`, [GAME, ALICE])).id;
  await q(`UPDATE public.cash_game_waitlist SET status = 'cancelled' WHERE id = $1`, [r]);
  cases.cancelled_by_platform = r;
  // declined: a join hold the player walked away from (status left).
  let h = await one(
    `INSERT INTO public.table_waitlist (table_id, user_id, position, status, notified_at, hold_expires_at)
     VALUES ($1, $2, 0, 'notified', now(), now() + interval '60 seconds') RETURNING id`, [T2, BOB]);
  await q(`UPDATE public.table_waitlist SET status = 'left' WHERE id = $1`, [h.id]);
  cases.declined = h.id;
  // superseded: Join Game moved the player's hold to another table before its deadline.
  h = await one(
    `INSERT INTO public.table_waitlist (table_id, user_id, position, status, notified_at, hold_expires_at)
     VALUES ($1, $2, 0, 'notified', now(), now() + interval '60 seconds') RETURNING id`, [T2, ALICE]);
  await q(`UPDATE public.table_waitlist SET status = 'expired' WHERE id = $1`, [h.id]);
  cases.superseded = h.id;
  // table_closed
  h = await one(
    `INSERT INTO public.table_waitlist (table_id, user_id, position, status, notified_at, hold_expires_at)
     VALUES ($1, $2, 0, 'notified', now(), now() + interval '60 seconds') RETURNING id`, [T1, BOB]);
  await q(`UPDATE public.tables SET lifecycle = 'closed' WHERE id = $1`, [T1]);
  await q(`UPDATE public.table_waitlist SET status = 'expired' WHERE id = $1`, [h.id]);
  await q(`UPDATE public.tables SET lifecycle = 'live' WHERE id = $1`, [T1]);
  cases.table_closed = h.id;
  // seated through a table-specific list.
  h = await one(`INSERT INTO public.table_waitlist (table_id, user_id, position, status) VALUES ($1, $2, 3, 'waiting') RETURNING id`, [T2, BOB]);
  await q(`UPDATE public.table_waitlist SET status = 'notified', notified_at = now(), hold_expires_at = now() + interval '60 seconds' WHERE id = $1`, [h.id]);
  await q(`UPDATE public.table_waitlist SET status = 'seated' WHERE id = $1`, [h.id]);
  cases.seated = h.id;

  for (const [reason, id] of Object.entries(cases)) {
    assert.deepEqual(await endOf(id), [reason], reason);
  }
  // A repeat terminal write never makes a second end.
  await q(`UPDATE public.cash_game_waitlist SET status = 'waiting' WHERE id = $1`, [cases.expired_unseen]);
  await q(`UPDATE public.cash_game_waitlist SET status = 'cancelled' WHERE id = $1`, [cases.expired_unseen]);
  assert.deepEqual(await endOf(cases.expired_unseen), ['expired_unseen']);
  const multi = await one(
    `SELECT count(*)::int n FROM (SELECT request_id FROM smarter_private.cash_seat_receipts WHERE stage = 'ended'
       GROUP BY request_id HAVING count(*) > 1) d`);
  assert.equal(multi.n, 0);
});

test('a hold refreshed in place keeps one request across two offers', async () => {
  await clean();
  const h = await one(
    `INSERT INTO public.table_waitlist (table_id, user_id, position, status, notified_at, hold_expires_at)
     VALUES ($1, $2, 0, 'notified', now() - interval '10 seconds', now() + interval '50 seconds') RETURNING id`, [T1, ALICE]);
  await q(`UPDATE public.table_waitlist SET notified_at = now(), hold_expires_at = now() + interval '60 seconds' WHERE id = $1`, [h.id]);
  const rows = await receipts(h.id);
  assert.deepEqual(rows.map((r) => `${r.stage}:${r.reason ?? ''}`), ['requested:', 'offered:', 'offer_ended:superseded', 'offered:']);
  assert.deepEqual(await endOf(h.id), []);
  await q(`UPDATE public.table_waitlist SET status = 'seated' WHERE id = $1`, [h.id]);
  assert.deepEqual(await endOf(h.id), ['seated']);
});

test('a measurement failure never refuses the queue write', async () => {
  await clean();
  await q(`ALTER TABLE smarter_private.cash_seat_receipts ADD CONSTRAINT break_it CHECK (false) NOT VALID`);
  try {
    const { req } = await queueAndOffer(ALICE, T1);
    assert.equal((await one(`SELECT status FROM public.cash_game_waitlist WHERE id = $1`, [req])).status, 'notified');
  } finally {
    await q(`ALTER TABLE smarter_private.cash_seat_receipts DROP CONSTRAINT break_it`);
  }
});

test('the report counts people and horses side by side, by hour and by game', async () => {
  await clean();
  const a = await queueAndOffer(ALICE, T1);
  await asPlayer(ALICE, a.offerId, a.offeredAt, 'displayed');
  await q(`UPDATE public.table_waitlist SET status = 'seated' WHERE id = $1`, [a.offerId]);
  const b = await queueAndOffer(HORSE, T2);
  await lapse(b.offerId);
  await q(`UPDATE public.cash_game_waitlist SET status = 'expired' WHERE id = $1`, [b.req]);
  const r = (await one(`SELECT public.fn_cash_seat_service_report(now() - interval '1 hour', now() + interval '1 minute') AS r`)).r;
  assert.equal(r.valid_window, true);
  assert.equal(r.humans.requests, 1);
  assert.equal(r.humans.seated, 1);
  assert.equal(r.humans.displayed, 1);
  assert.deepEqual(r.humans.end_reasons, { seated: 1 });
  assert.equal(r.humans.by_game[0].game, 'Classic 1/2 NLH');
  assert.equal(r.humans.by_chicago_hour.length, 1);
  assert.equal(r.horses.requests, 1);
  assert.deepEqual(r.horses.end_reasons, { expired_unseen: 1 });
  const bad = (await one(`SELECT public.fn_cash_seat_service_report(now() - interval '40 days', now()) AS r`)).r;
  assert.equal(bad.valid_window, false);
});
