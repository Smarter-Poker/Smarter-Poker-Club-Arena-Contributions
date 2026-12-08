import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { installMissionWalletCapFixture } from './fixtures/member-daily-rewards/install-wallet-caps.mjs';

const load = path => readFile(new URL(path, import.meta.url), 'utf8');
const migrationFile = '../../supabase/migrations/20261208015754_kingfish_funds_a_bounded_mission_correction_reserve.sql';
const reserveReason = 'KingFish Daily Missions correction reserve';

async function installFunctions(client, file, names) {
  const source = await load('../../supabase/migrations/' + file);
  for (const name of names) {
    const header = new RegExp('CREATE (?:OR REPLACE )?FUNCTION public\\.' + name + '\\(', 'i').exec(source);
    assert.ok(header, name);
    const definition = source.slice(header.index);
    const body = /\bAS\s+(\$\w*\$)/i.exec(definition);
    const terminator = body[1] + ';';
    const end = definition.indexOf(terminator, body.index + body[0].length);
    assert.ok(end > 0, name);
    await client.query(definition.slice(0, end + terminator.length));
  }
}

// The browser and PostgreSQL jobs share exactly the same local test installation.
export async function installMissionReserveFixture(client) {
  const { rows: [db] } = await client.query(`SELECT current_database() AS name, inet_server_addr()::text AS addr`);
  assert.match(db.name, /^test_daily_rewards_[0-9a-f]{32}$/);
  assert.ok(!db.addr || /^(127\.0\.0\.1|::1)(\/\d+)?$/.test(db.addr), 'Disposable local database required');
  await client.query(await load('./fixtures/member-daily-rewards/mission-reserve.sql'));
  await client.query('SET check_function_bodies=off');
  try {
    await installFunctions(client, '20260903003128_diamond_g_controls.sql', ['fn_ca_propose_manual_adjustment']);
    await installFunctions(client, '20260902203000_chip_std_controls.sql', ['fn_ca_caller_is_management', 'fn_ca_approve_manual_adjustment', 'fn_ca_reject_manual_adjustment']);
    await installFunctions(client, '20260930131500_every_diamond_staff_door_needs_a_live_session.sql', ['fn_ca_diamond_adjustment_propose', 'fn_ca_diamond_adjustment_approve', 'fn_ca_diamond_adjustment_reject']);
    await installFunctions(client, '20260904194036_the_mint_hardened.sql', ['fn_ca_mint_issued_24h', 'fn_ca_mint', 'fn_ca_burn']);
    await installFunctions(client, '20260905041033_one_mint_for_diamonds_the_register_follows_the_diamond_journ.sql', ['fn_ca_diamond_journal_origin', 'fn_ca_diamond_register_follows_journal']);
    await installFunctions(client, '20260908060643_the_register_lost_a_movement.sql', ['fn_ca_register_diamond_journal_row']);
    await installFunctions(client, '20260909065458_poker_diamond_custody.sql', ['fn_ca_diamond_register_vs_supply']);
    await installFunctions(client, '20260911151623_a_diamond_transfer_names_both_sides_and_never_burns_what_it.sql', ['fn_ca_diamond_journal_is_transfer', 'fn_ca_diamond_transfer_names_its_counterparty']);
    await client.query(`CREATE TRIGGER ab_ca_diamond_transfer_names_its_counterparty BEFORE INSERT ON public.diamond_transactions FOR EACH ROW EXECUTE FUNCTION public.fn_ca_diamond_transfer_names_its_counterparty();
      CREATE TRIGGER trg_ca_diamond_register_follows_journal AFTER INSERT ON public.diamond_transactions FOR EACH ROW EXECUTE FUNCTION public.fn_ca_diamond_register_follows_journal();`);
    const earmarksFile = '20261005152200_the_house_earmarks_what_it_has_promised.sql';
    await installFunctions(client, earmarksFile, ['fn_ca_diamond_house_available']);
    await installFunctions(client, '20260929163000_a_diamond_spin_draws_a_whole_prize.sql', ['fn_poker_diamond_create_spin']);
    await installFunctions(client, '20261007132503_the_diamond_tournament_lane_leaves_custody_without_a_wallet_.sql', ['fn_poker_diamond_spin_draw', 'fn_poker_diamond_tournament_settle_overlay']);
    await client.query(`REVOKE ALL ON FUNCTION public.fn_ca_caller_is_management() FROM PUBLIC,anon,authenticated;
      GRANT EXECUTE ON FUNCTION public.fn_ca_caller_is_management(),
      public.fn_ca_propose_manual_adjustment(text,numeric,text,uuid,uuid,uuid,text,text),
      public.fn_ca_approve_manual_adjustment(uuid,uuid,text,text) TO service_role;
      REVOKE ALL ON FUNCTION public.fn_ca_propose_manual_adjustment(text,numeric,text,uuid,uuid,uuid,text,text),
      public.fn_ca_approve_manual_adjustment(uuid,uuid,text,text), public.fn_ca_reject_manual_adjustment(uuid,text,uuid,text), public.fn_ca_mint(text,text,uuid,numeric,text,text,text),
      public.fn_ca_burn(text,text,uuid,numeric,text,text,text) FROM PUBLIC,anon,authenticated;
      REVOKE ALL ON FUNCTION public.fn_ca_diamond_adjustment_propose(text,uuid,numeric,text),
      public.fn_ca_diamond_adjustment_approve(uuid,text),public.fn_ca_diamond_adjustment_reject(uuid,text),public.fn_ca_diamond_adjustment_settle(uuid) FROM PUBLIC,anon;
      GRANT EXECUTE ON FUNCTION public.fn_ca_diamond_adjustment_propose(text,uuid,numeric,text),
      public.fn_ca_diamond_adjustment_approve(uuid,text),public.fn_ca_diamond_adjustment_reject(uuid,text),public.fn_ca_diamond_adjustment_settle(uuid) TO authenticated;`);
    const sql = await load(migrationFile);
    await client.query(sql);
    for (const [, expression] of sql.matchAll(/^-- @live-proof: (.+)$/gm)) {
      assert.equal((await client.query('SELECT (' + expression + ') AS ok')).rows[0].ok, true);
    }
  } finally {
    await client.query('RESET check_function_bodies');
  }
}

export async function testMissionReserve({first, one, member, proposer, approver, currentCase, settle}) {
  await installMissionReserveFixture(first);
  const donor = randomUUID();
  await first.query("INSERT INTO public.profiles(id,player_number,username,diamonds) VALUES($1,1,'KingFish',2926881)", [donor]);
  // The synthetic wallets predate installation of the real journal follower, just as an opening register does.
  await first.query(`INSERT INTO public.ca_mint_ledger(op_id,action,asset,holder_type,amount,origin)
    SELECT 'test-register-opening','mint','diamonds','house',difference,'baseline' FROM public.fn_ca_diamond_register_vs_supply()`);
  const meter = () => one('SELECT register_net::int, meter_total::int, difference::int FROM public.fn_ca_diamond_register_vs_supply()');
  const initialMeter = await meter();
  assert.equal(initialMeter.difference,0);
  await assert.rejects(()=>first.query(`INSERT INTO public.diamond_transactions(user_id,amount,transaction_type,type,issuance_class)
    VALUES($1,1,'transfer','transfer','transferred')`,[donor]),error=>error.code==='P0408');
  const maker = await member(proposer);
  const makerRetry = await member(proposer);
  const checker = await member(approver);
  const other = await member(approver);
  const customer = await member(donor);
  for (const client of [maker, makerRetry, checker, other, customer]) await client.query('SET ROLE authenticated');
  const call = async (client, sql, args = []) => (await client.query('SELECT ' + sql + ' AS r', args)).rows[0].r;
  const status = (c = checker) => call(c, 'public.fn_ca_mission_correction_reserve_status()');
  const propose = (client = maker, uid = donor, amount = -2000000, reason = reserveReason) =>
    call(client, "public.fn_ca_diamond_adjustment_propose('diamond_wallet',$1,$2,$3)", [uid, amount, reason]);
  const approve = (c, id) => call(c, "public.fn_ca_diamond_adjustment_approve($1,'Verified synthetic instruction')", [id]);
  const balances = async () => one(`SELECT remaining::int, h.balance::int AS house, p.diamonds::int AS donor,
    public.fn_ca_diamond_house_available()::int AS available FROM public.ca_daily_mission_correction_reserve r
    JOIN public.ca_diamond_house h USING(id) CROSS JOIN public.profiles p WHERE p.id=$1`, [donor]);
  const opening = {remaining:0, house:300, donor:2926881, available:250};
  assert.deepEqual(await balances(), opening);
  assert.equal((await status(customer)).refused_reason, 'platform_staff_only');
  await first.query('UPDATE public.test_live_staff SET live=false WHERE user_id=$1',[approver]);
  assert.equal((await status()).refused_reason, 'diamond_staff_session_required');
  await first.query('UPDATE public.test_live_staff SET live=true WHERE user_id=$1',[approver]);
  assert.deepEqual(await status(), {ok:true, authorized:2000000, donor_id:donor, deposited:0, spent:0, remaining:0,
    funding_adjustment_id:null, funding_status:null, deposit_reason:reserveReason, single_mint_cap:1000000});
  const pending = await currentCase(50);
  assert.equal((await settle(checker,pending.adjustment)).refused_reason, 'mission_reserve_insufficient');
  await first.query('DELETE FROM public.ca_diamond_correction_source');
  const unrelated = await propose(maker, donor, 4, 'Unrelated isolated adjustment request');
  assert.equal((await approve(checker,unrelated.adjustment_id)).ok, true);
  assert.equal((await settle(checker,unrelated.adjustment_id)).refused_reason, 'diamond_correction_source_not_authorized');
  assert.equal((await propose(maker,proposer)).refused_reason, 'invalid_mission_reserve_funding');
  assert.equal((await propose(maker,donor,-1000000)).refused_reason, 'invalid_mission_reserve_funding');
  const declined = await propose();
  assert.equal((await call(checker, "public.fn_ca_diamond_adjustment_reject($1,'Synthetic refusal')", [declined.adjustment_id])).ok, true);
  assert.equal((await status()).funding_adjustment_id,null);
  const requests = await Promise.all([propose(),propose(makerRetry)]);
  assert.equal(requests.filter(r=>r.ok).length,1);
  const id = requests.find(r=>r.ok).adjustment_id;
  assert.equal(requests.find(r=>!r.ok).adjustment_id, id);
  assert.equal((await status()).funding_status, 'proposed');
  assert.equal((await settle(checker,id)).refused_reason, 'not_approved');
  assert.equal((await approve(maker,id)).ok, false);
  assert.equal((await approve(checker,id)).ok, true);
  assert.equal((await status()).funding_status, 'approved');
  assert.equal((await settle(checker,id)).refused_reason, 'amount_over_the_single_mint_cap');
  assert.deepEqual(await balances(), opening);
  const legs = async id => one("SELECT count(*)::int AS n,coalesce(sum(CASE action WHEN 'mint' THEN amount ELSE -amount END),0)::int AS net FROM public.ca_mint_ledger WHERE op_id LIKE $1",['diamond-adjustment:'+id+':%']);
  assert.deepEqual(await legs(id), {n:0,net:0});

  // Exercise a policy that permits funding only inside this disposable database.
  await first.query('UPDATE public.ca_mint_policy SET per_operation_cap_diamonds=3000000');
  await first.query('INSERT INTO public.diamond_purchase_lots VALUES($1,1000000,0,0,0)',[donor]);
  assert.equal((await settle(checker,id)).refused_reason, 'insufficient_transferable_diamonds');
  await first.query('DELETE FROM public.diamond_purchase_lots');
  await first.query("INSERT INTO public.ca_payout_freeze VALUES('diamond_issuance',NULL)");
  assert.equal((await settle(checker,id)).refused_reason, 'diamond_issuance_frozen');
  await first.query("DELETE FROM public.ca_payout_freeze WHERE scope='diamond_issuance'");
  await first.query('UPDATE public.ca_mint_policy SET rolling_24h_cap_diamonds=1000000');
  assert.equal((await settle(checker,id)).refused_reason, 'over_the_rolling_24h_issuance_ceiling');
  assert.deepEqual(await balances(),opening);
  assert.deepEqual(await legs(id),{n:0,net:0});
  await first.query('UPDATE public.ca_mint_policy SET rolling_24h_cap_diamonds=102000000');
  const outcomes = await Promise.all([settle(checker,id),settle(other,id)]);
  assert.ok(outcomes.every(r=>r.ok && r.funding_adjustment_id===id && r.supply_moved===0));
  assert.equal(outcomes.filter(r=>r.replayed).length,1);
  assert.deepEqual(await legs(id), {n:2,net:0});
  assert.deepEqual(await balances(), {remaining:2000000,house:2000300,donor:926881,available:250});
  assert.equal((await propose()).refused_reason, 'mission_reserve_funding_already_requested');
  assert.equal((await status()).funding_status, 'settled');
  assert.deepEqual(await meter(),initialMeter);
  const service = await member(donor);
  await service.query('SET ROLE service_role');
  for (const op of ['UPDATE public.ca_daily_mission_correction_reserve SET remaining=0','DELETE FROM public.ca_daily_mission_correction_reserve','TRUNCATE public.ca_daily_mission_correction_reserve']) {
    await assert.rejects(()=>service.query(op), error=>error.code==='42501');
  }
  for (const op of ['UPDATE public.ca_diamond_house SET balance=1999999','DELETE FROM public.ca_diamond_house','TRUNCATE public.ca_diamond_house']) {
    await assert.rejects(()=>service.query(op), error=>error.code==='23514');
  }

  // A partial rollout may hold real money but may not pay a claim until every issuer counts it.
  assert.equal((await settle(checker,pending.adjustment)).refused_reason, 'mission_wallet_caps_not_installed');
  assert.deepEqual(await legs(pending.adjustment), {n:0,net:0});
  await installMissionWalletCapFixture(first);
  const invalid = await propose(maker, donor, 4, 'Daily Missions recovery invalid synthetic evidence');
  assert.equal((await approve(checker, invalid.adjustment_id)).ok,true);
  await assert.rejects(()=>settle(checker,invalid.adjustment_id), /verified case/);
  assert.deepEqual(await legs(invalid.adjustment_id), {n:0,net:0});
  const payments = await Promise.all([settle(checker,pending.adjustment),settle(other,pending.adjustment)]);
  assert.ok(payments.every(r=>r.ok && r.funding_adjustment_id===id && r.supply_moved===0 && r.reserve==='kingfish_daily_missions'));
  assert.equal(payments.filter(r=>r.replayed).length,1);
  assert.deepEqual(await legs(pending.adjustment),{n:2,net:0});
  assert.deepEqual(await balances(), {remaining:1999996,house:2000296,donor:926881,available:250});
  assert.equal((await status()).spent,4);
  assert.deepEqual(await meter(),initialMeter);
  assert.equal((await one('SELECT count(*)::int n FROM public.test_register_incidents')).n,0);
  assert.equal((await one('SELECT adjustment_id FROM smarter_private.daily_v1_recovery_cases WHERE user_id=$1',[pending.uid])).adjustment_id,pending.adjustment);
  assert.equal((await one('SELECT count(*)::int n FROM smarter_private.daily_v1_answers WHERE user_id=$1',[pending.uid])).n,1);
  assert.equal((await one('SELECT diamonds::int n FROM public.profiles WHERE id=$1',[pending.uid])).n,4);
  assert.equal((await one('SELECT count(*)::int n FROM public.ca_diamond_correction_source')).n,0);
  // Start an isolated boundary transaction with the final four diamonds available; roll back the fixture afterward.
  const last = await currentCase(60);
  const exhausted = await currentCase(70);
  await first.query('BEGIN');
  try {
    await first.query("SELECT set_config('request.jwt.claim.sub',$1,true)",[approver]);
    await first.query('UPDATE public.ca_daily_mission_correction_reserve SET remaining=4');
    assert.equal((await settle(first,last.adjustment)).ok,true);
    assert.equal((await status(first)).remaining,0);
    assert.equal((await settle(first,exhausted.adjustment)).refused_reason,'mission_reserve_insufficient');
  } finally {
    await first.query('ROLLBACK');
  }
  assert.equal((await status()).remaining,1999996);
  console.log('PASS KingFish reserve: exact authorization, staff separation, native caps, collateral, rollback, two-leg conservation, ring-fenced custody, case evidence and concurrent replay');
}
