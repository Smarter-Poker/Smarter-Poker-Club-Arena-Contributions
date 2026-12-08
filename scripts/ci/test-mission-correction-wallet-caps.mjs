#!/usr/bin/env node
// Run on a local PostgreSQL cluster only. The ordinary issuer and Staff Desk settlement
// are their checked-in production bodies. All accounts, case evidence and balances are synthetic.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { Client } from 'pg';
import { extractStoredFunction, installMissionWalletCapFixture } from './fixtures/member-daily-rewards/install-wallet-caps.mjs';

const host = process.env.PGHOST || '127.0.0.1';
assert.ok(['localhost', '127.0.0.1', '::1'].includes(host) || host.startsWith('/'), 'Local PostgreSQL required');
const database = 'test_mission_caps_' + randomUUID().replaceAll('-', '');
const admin = new Client({ host, database: 'postgres' });
const maker = randomUUID();
const checker = randomUUID();
const clients = [];
const read = path => readFile(new URL(path, import.meta.url), 'utf8');
const migration = file => read('../../supabase/migrations/' + file);

async function connect() {
  const client = new Client({ host, database });
  await client.connect();
  clients.push(client);
  return client;
}

await admin.connect();
try {
  await admin.query('CREATE DATABASE ' + database);
  const db = await connect();
  const concurrent = await connect();
  const first = async (sql, args = []) => (await db.query(sql, args)).rows[0];
  let fixture = await read('./fixtures/member-daily-rewards/schema.sql');
  for (const role of ['anon', 'authenticated', 'service_role']) {
    if ((await first('SELECT EXISTS(SELECT FROM pg_roles WHERE rolname=$1) AS present', [role])).present)
      fixture = fixture.replace('CREATE ROLE ' + role + ';', '');
  }
  await db.query(fixture);
  await db.query(await read('./fixtures/member-daily-rewards/issuers.sql'));
  await db.query(extractStoredFunction(await migration('20260930131500_every_diamond_staff_door_needs_a_live_session.sql'), 'fn_ca_diamond_adjustment_settle'));
  await db.query(await migration('20261205234210_member_daily_rewards_share_one_journal.sql'));
  await db.query(await migration('20261207235143_preserve_verified_daily_mission_progress.sql'));
  await installMissionWalletCapFixture(db);
  assert.equal((await first(`SELECT bool_or(has_function_privilege(r,'smarter_private.daily_v1_wallet_cap_usage(uuid,date)','EXECUTE')) AS exposed
    FROM unnest(ARRAY['anon','authenticated','service_role']) AS roles(r)`)).exposed, false);

  const { today } = await first("SELECT ((now() AT TIME ZONE 'America/Chicago')::date)::text AS today");
  await db.query("INSERT INTO public.test_live_staff VALUES ($1,true)", [checker]);
  await db.query("INSERT INTO public.ca_diamond_correction_source VALUES (1,'new_issuance')");
  await Promise.all(clients.map(c => c.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [checker])));
  await db.query("INSERT INTO public.diamond_reward_catalog VALUES ('test_earn',4,NULL,true,false,'test',true),('test_uncapped',4,NULL,false,false,'test',true)");

  let caseOffset = 0;
  async function account(vip = false) {
    const u = randomUUID();
    await db.query("INSERT INTO public.profiles(id,is_vip,vip_tier) VALUES ($1,$2,CASE WHEN $2 THEN 'lifetime' END)", [u,vip]);
    await db.query("INSERT INTO smarter_private.daily_v1_members VALUES ($1,'2000-01-01',0,0,0)", [u]);
    return u;
  }
  async function caseFor(u, d) {
    const id = randomUUID(), adjustment = randomUUID();
    await db.query("INSERT INTO smarter_private.daily_v1_answers VALUES($1,$2,0,'daily_v1',$3,NULL)", [u, d, d + ':0']);
    await db.query(`INSERT INTO smarter_private.daily_v1_recovery_cases
      (case_id,user_id,reward_date,first_request_at,first_failure_at,evidence_sha256,failed_attempts)
      SELECT $1,$2,$3::date,instant,instant + $4::int*interval '1 second',repeat('a',64),1
      FROM (SELECT $3::date::timestamp AT TIME ZONE 'America/Chicago' AS instant) t`, [id,u,d,++caseOffset]);
    await db.query(`INSERT INTO public.ca_manual_adjustments
      (id,asset,target_kind,target_id,amount,status,reason,actor,approver)
      VALUES ($1,'diamonds','diamond_wallet',$2,4,'approved',$3,$4,$5)`,
      [adjustment,u,'Daily Missions recovery ' + d + ' case ' + id,maker,checker]);
    return adjustment;
  }
  const settle = (c, id) => c.query('SELECT public.fn_ca_diamond_adjustment_settle($1) AS r', [id]).then(result => result.rows[0].r);
  const award = (c, u, action = 'test_earn') => c.query('SELECT public.award_diamonds_v2($1,$2,$3) AS r', [u,action,randomUUID()]).then(result => result.rows[0].r);
  const add = (u, amount, at, kind = 'test_earn') => db.query('INSERT INTO public.diamond_transactions(user_id,amount,created_at,transaction_type) VALUES($1,$2,$3,$4)', [u,amount,at,kind]);
  const usage = (u, d) => first('SELECT daily_used::int AS daily, monthly_used::int AS monthly FROM smarter_private.daily_v1_wallet_cap_usage($1,$2)', [u,d]);
  const room = (u, d) => first('SELECT smarter_private.daily_v1_wallet_has_room($1,$2) AS ok',[u,d]).then(row => row.ok);
  const bonus = u => first('SELECT public.fn_ca_daily_bonus_caps($1,false) AS r',[u]).then(row => row.r);

  // The two local midnights bounding the fall-back day are 25 hours apart.
  const historic = await account();
  const previousCap = await caseFor(historic, '2025-11-02');
  await add(historic, 999, '2025-11-01T04:59:59Z'); // October in Chicago
  await add(historic, 10, '2025-11-02T05:00:00Z');
  await add(historic, 10, '2025-11-03T05:59:59Z');
  await add(historic, 1, '2025-11-03T06:00:00Z');
  await add(historic, 3276, '2025-11-30T18:00:00Z');
  await add(historic, 800, '2025-11-08T18:00:00Z', 'mint');
  await add(historic, 800, '2025-11-08T18:00:00Z', 'test_uncapped');
  assert.deepEqual(await usage(historic, '2025-11-02'), { daily:20, monthly:3297 });
  assert.equal(await room(historic, '2025-11-02'), false);
  await assert.rejects(settle(db, previousCap), /Funding limits/);
  assert.equal((await first('SELECT count(*)::int AS n FROM public.ca_diamond_adjustment_receipts')).n, 0);
  await db.query("UPDATE public.diamond_transactions SET amount=3275 WHERE user_id=$1 AND amount=3276", [historic]);
  assert.equal(await room(historic, '2025-11-02'), true);
  const paid = await settle(db, previousCap);
  assert.ok(paid.ok && !paid.replayed);
  assert.equal((await settle(db, previousCap)).replayed, true);
  assert.deepEqual(await usage(historic, '2025-11-02'), { daily:24, monthly:3300 });
  assert.deepEqual(await usage(historic, '2025-11-03'), { daily:1, monthly:3300 });
  assert.deepEqual(await usage(historic, '2025-12-01'), { daily:0, monthly:0 });
  assert.equal((await bonus(historic)).daily_used, 0);
  assert.ok(Date.parse(paid.settled_at) > Date.parse('2025-11-02T00:00:00Z'));
  assert.equal((await first('SELECT diamonds::int AS n FROM public.profiles WHERE id=$1',[historic])).n, 4);

  async function waitUntilBlocked() {
    for (let i=0; i<120; i++) {
      if ((await admin.query("SELECT wait_event_type='Lock' AS blocked FROM pg_stat_activity WHERE pid=$1",
        [concurrent.processID])).rows[0]?.blocked) return;
      await pause(25);
    }
    throw new Error('The second real session did not wait for the member lock');
  }
  const sameDay = await account();
  const sameDayCase = await caseFor(sameDay,today);
  await add(sameDay,106,new Date().toISOString());
  assert.equal((await bonus(sameDay)).daily_remaining, 4);
  // A correction is uncommitted when the ordinary issuer starts. After the wallet
  // row lock is released the issuer must observe the new credit and refuse another.
  await db.query('BEGIN');
  assert.equal((await settle(db,sameDayCase)).ok, true);
  const waitingAward = award(concurrent,sameDay);
  await waitUntilBlocked();
  await db.query('COMMIT');
  const refused = await waitingAward;
  assert.equal(refused.reason, 'daily_cap');
  assert.equal(refused.awarded, 0);
  assert.equal((await bonus(sameDay)).daily_used, 110);
  assert.equal((await bonus(sameDay)).bonus_monthly_used, 0);
  assert.equal((await award(concurrent,sameDay,'test_uncapped')).awarded, 4);
  assert.equal((await bonus(sameDay)).daily_used, 110);

  // An ordinary award may pay only its residual entitlement; a staff correction is
  // indivisible. The last two diamonds can go only to the claimant with a divisible entitlement.
  const partial = await account();
  await add(partial,104,new Date().toISOString());
  assert.equal((await settle(db,await caseFor(partial,today))).ok,true);
  const lastTwo = await award(db,partial);
  assert.equal(lastTwo.awarded,2);
  assert.equal(lastTwo.capped,true);
  assert.deepEqual(await usage(partial,today), {daily:110,monthly:110});

  const nativeFirst = await account(true);
  const nativeCase = await caseFor(nativeFirst,today);
  await add(nativeFirst,146,new Date().toISOString());
  await db.query('BEGIN');
  assert.equal((await award(db,nativeFirst)).awarded,4);
  const waitingSettlement = assert.rejects(settle(concurrent,nativeCase), /Funding limits/);
  await waitUntilBlocked();
  await db.query('COMMIT');
  await waitingSettlement;
  assert.deepEqual(await usage(nativeFirst,today), {daily:150,monthly:150});
  assert.equal((await first('SELECT count(*)::int AS n FROM public.ca_diamond_adjustment_receipts WHERE adjustment_id=$1',[nativeCase])).n,0);
  console.log('PASS: verified case receipts count once on their earned Chicago date; retroactive cap, DST/month boundaries, ordinary and VIP limits, uncapped awards, immutable posting time, grants, and both real two-session settlement races');
} finally {
  await Promise.all(clients.map(c => c.end()));
  await admin.query('DROP DATABASE IF EXISTS ' + database);
  await admin.end();
}
