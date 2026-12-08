import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = name => readFile(new URL('../../../../supabase/migrations/' + name, import.meta.url), 'utf8');

export function extractStoredFunction(sql, name) {
  const start = sql.indexOf('CREATE OR REPLACE FUNCTION public.' + name + '(');
  assert.notEqual(start, -1, name);
  const body = sql.slice(start);
  const delimiter = /\bAS\s+(\$\w*\$)/i.exec(body);
  assert.ok(delimiter, name);
  const end = body.indexOf(delimiter[1] + ';', delimiter.index + delimiter[0].length);
  assert.notEqual(end, -1, name);
  return body.slice(0, end + delimiter[1].length + 1);
}

// The member rewards schema deliberately has a small issuer seam. Restore its exact
// production preimage and ACL for tests of ordinary monetary policy and the live client.
export async function installMissionWalletCapFixture(client) {
  const { rows: [db] } = await client.query('SELECT current_database() AS name, inet_server_addr()::text AS address');
  assert.match(db.name, /^test_(daily_rewards|mission_caps)_[0-9a-f]{32}$/);
  assert.ok(!db.address || /^(127\.0\.0\.1|::1)(\/\d+)?$/.test(db.address), 'Local disposable database required');

  await client.query(extractStoredFunction(await source('20261019092327_the_daily_login_streak_counts_consecutive_days_again.sql'), 'award_diamonds_v2'));
  const passport = await source('20261205234210_member_daily_rewards_share_one_journal.sql');
  const start = passport.indexOf('DO $guard$');
  const end = passport.indexOf(" SELECT pg_get_functiondef('public.fn_ca_daily_bonus_eligibility", start);
  assert.ok(start >= 0 && end > start);
  await client.query(passport.slice(start, end) + 'END $guard$;');
  await client.query(extractStoredFunction(await source('20260907234848_the_daily_bonus_lives_inside_the_diamond_caps.sql'), 'fn_ca_daily_bonus_caps'));
  await client.query(`REVOKE ALL ON FUNCTION public.award_diamonds_v2(uuid,text,text,text,jsonb),
    public.fn_ca_daily_bonus_caps(uuid,boolean) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.award_diamonds_v2(uuid,text,text,text,jsonb),
    public.fn_ca_daily_bonus_caps(uuid,boolean) TO service_role`);
  const grants = () => client.query(`SELECT oid, proacl::text AS acl FROM pg_proc WHERE oid IN
    ('public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure,
     'public.fn_ca_daily_bonus_caps(uuid,boolean)'::regprocedure,
     'smarter_private.daily_v1_wallet_has_room(uuid,date)'::regprocedure) ORDER BY oid`).then(result => result.rows);
  const before = await grants();
  const sql = await source('20261208020705_verified_mission_corrections_count_against_earned_wallet_cap.sql');
  await client.query(sql);
  assert.deepEqual(await grants(), before);
  for (const [, proof] of sql.matchAll(/^-- @live-proof: (.+)$/gm)) {
    const {rows: [row]} = await client.query('SELECT (' + proof + ') AS proved');
    assert.equal(row.proved, true);
  }
}
