import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';

const migration = new URL(
  '../../supabase/migrations/20261208044017_verify_a_daily_missions_recovery_case_before_staff_review.sql',
  import.meta.url
);
const proposeSql = 'SELECT public.fn_ca_diamond_adjustment_propose($1,$2,$3,$4) AS response';
const approveSql =
  "SELECT public.fn_ca_diamond_adjustment_approve($1,'Checked private evidence') AS response";
const rejectSql =
  "SELECT public.fn_ca_diamond_adjustment_reject($1,'Withdraw synthetic request') AS response";
const depositReason = 'KingFish Daily Missions correction reserve';

export async function installMissionProposalReview(client) {
  const {
    rows: [db],
  } = await client.query('SELECT current_database() AS name, inet_server_addr()::text AS address');
  assert.match(db.name, /^test_daily_rewards_[0-9a-f]{32}$/);
  assert.ok(
    !db.address || /^(127\.0\.0\.1|::1)(\/\d+)?$/.test(db.address),
    'Disposable local database required'
  );
  const sql = await readFile(migration, 'utf8');
  await client.query(sql);
  for (const [, expression] of sql.matchAll(/^-- @live-proof: (.+)$/gm)) {
    assert.equal((await client.query('SELECT (' + expression + ') AS ok')).rows[0].ok, true);
  }
}

async function value(client, sql, args = []) {
  return (await client.query(sql, args)).rows[0].response;
}

function assertRefusal(response, reason) {
  assert.equal(response.ok, false, JSON.stringify(response));
  assert.equal(response.refused_reason, reason, JSON.stringify(response));
}

export async function testMissionProposalReview({
  first,
  member,
  day,
  proposer,
  approver,
  nativeFirst,
  staffFirst,
  createCase,
  earnMission,
}) {
  const maker = await member(proposer);
  const retry = await member(proposer);
  const manager = await member(approver);
  const customer = await member(nativeFirst.uid);
  for (const c of [maker, retry, manager, customer]) await c.query('SET ROLE authenticated');

  const reason = (item) =>
    'Daily Missions recovery ' + (item.earnedDay ?? day) + ' case ' + item.caseId;
  const submit = (c, item, edits = {}) =>
    value(c, proposeSql, [
      edits.kind ?? 'diamond_wallet',
      edits.target ?? item.uid,
      edits.amount ?? 4,
      edits.reason ?? reason(item),
    ]);
  const approve = (c, id) => value(c, approveSql, [id]);
  const reject = (id) => value(manager, rejectSql, [id]);
  const accepted = async (attempt) => {
    const result = await attempt;
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.ok(result.adjustment_id);
    return result.adjustment_id;
  };
  const row = (id) =>
    first
      .query('SELECT status,approver,approved_at FROM public.ca_manual_adjustments WHERE id=$1', [
        id,
      ])
      .then((r) => r.rows[0]);
  const queueCount = () =>
    first
      .query('SELECT count(*)::int n FROM public.ca_manual_adjustments')
      .then((r) => r.rows[0].n);

  const oldest = await createCase(100);
  const priorApproved = await createCase(101);
  const malformed = await createCase(102);
  const newCase = await createCase(103);
  const chargedLater = await createCase(104);
  const missingBoard = await createCase(105);
  const denied = await createCase(106);
  const held = await createCase(107);
  const promote = await createCase(108);
  const closedDay = (await first.query('SELECT ($1::date-3)::text AS d', [day])).rows[0].d;
  const historical = { uid: randomUUID(), caseId: randomUUID(), earnedDay: closedDay };
  await first.query('INSERT INTO public.profiles(id) VALUES($1)', [historical.uid]);
  await first.query('INSERT INTO smarter_private.daily_v1_members VALUES($1,$2,0,0,0)', [
    historical.uid,
    closedDay,
  ]);
  await first.query(
    "INSERT INTO smarter_private.daily_v1_answers VALUES($1,$2,0,'daily_v1',$3,NULL)",
    [historical.uid, closedDay, closedDay + ':0']
  );
  await first.query(
    `INSERT INTO smarter_private.daily_v1_recovery_cases
    (case_id,user_id,reward_date,first_request_at,first_failure_at,failed_attempts,evidence_sha256)
    VALUES ($1,$2,$3,$3::date::timestamp AT TIME ZONE 'America/Chicago',
      ($3::date::timestamp AT TIME ZONE 'America/Chicago')+interval '5 seconds',1,repeat('e',64))`,
    [historical.caseId, historical.uid, closedDay]
  );
  const settlerId = randomUUID();
  await first.query("INSERT INTO public.profiles(id,role) VALUES($1,'super_admin')", [settlerId]);
  await first.query('INSERT INTO public.test_live_staff VALUES($1,true)', [settlerId]);
  const settler = await member(settlerId);
  await settler.query('SET ROLE authenticated');

  // Build the old queue via real staff proposals before installing the new guard. The previous
  // release accepted both duplicates and invalid suggestions; retain them for a rolling upgrade.
  const oldestId = await accepted(submit(maker, oldest));
  const laterId = await accepted(submit(retry, oldest));
  const paidApprovedId = await accepted(submit(maker, priorApproved));
  assert.equal((await approve(manager, paidApprovedId)).ok, true);
  const behindApproval = await accepted(submit(retry, priorApproved));
  const canReject = await accepted(submit(maker, promote));
  const nextEligible = await accepted(submit(retry, promote));
  const badText = await accepted(
    submit(maker, malformed, { reason: 'Daily Missions recovery without case evidence' })
  );
  const badWallet = await accepted(submit(maker, newCase, { target: oldest.uid }));
  const badAmount = await accepted(submit(maker, malformed, { amount: 16 }));
  const becamePaid = await accepted(submit(maker, chargedLater));
  await first.query(
    'DELETE FROM smarter_private.daily_v1_answers WHERE user_id=$1 AND reward_date=$2',
    [missingBoard.uid, day]
  );
  await first.query(
    `INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items,diamonds,funding_reason)
    VALUES($1,'missions',$2,1,ARRAY['mission-seal'],0,'wallet_cap')`,
    [denied.uid, day]
  );

  const financialState = async () =>
    (
      await first.query(`SELECT
    (SELECT jsonb_object_agg(id,diamonds) FROM public.profiles) AS wallets,
    (SELECT balance FROM public.ca_diamond_house WHERE id=1) AS house,
    (SELECT remaining FROM public.ca_daily_mission_correction_reserve WHERE id=1) AS reserve,
    (SELECT count(*) FROM public.ca_diamond_adjustment_receipts) AS receipts,
    (SELECT count(*) FROM public.ca_mint_ledger) AS register,
    (SELECT count(*) FROM public.diamond_transactions) AS journal,
    (SELECT count(*) FROM smarter_private.daily_v1_recovery_cases WHERE adjustment_id IS NOT NULL) AS linked_cases,
    (SELECT count(*) FROM smarter_private.daily_v1_answers) AS answers`)
    ).rows[0];
  const beforeInstall = await financialState();
  const acl = async () =>
    (
      await first.query(`SELECT oid::regprocedure::text AS signature, proacl::text
    FROM pg_proc WHERE oid IN ('public.fn_ca_diamond_adjustment_propose(text,uuid,numeric,text)'::regprocedure,
      'public.fn_ca_diamond_adjustment_approve(uuid,text)'::regprocedure,
      'public.fn_ca_diamond_adjustment_settle(uuid)'::regprocedure,
      'public.fn_ca_approve_manual_adjustment(uuid,uuid,text,text)'::regprocedure,
      'public.fn_ca_propose_manual_adjustment(text,numeric,text,uuid,uuid,uuid,text,text)'::regprocedure)
    ORDER BY signature`)
    ).rows;
  const originalGrants = await acl();
  const previousQueueCount = await queueCount();
  await installMissionProposalReview(first);
  assert.deepEqual(await financialState(), beforeInstall);
  assert.equal(await queueCount(), previousQueueCount);
  assert.deepEqual(await acl(), originalGrants);
  assert.equal(
    (
      await first.query(`SELECT bool_or(has_function_privilege(role_name,
      'smarter_private.daily_v1_review_recovery(uuid,text,numeric,text,uuid,uuid,uuid)','EXECUTE')) AS exposed
    FROM unnest(ARRAY['anon','authenticated','service_role']) role_name`)
    ).rows[0].exposed,
    false
  );

  const dates = (
    await first.query('SELECT ($1::date-1)::text AS yesterday, ($1::date+1)::text AS tomorrow', [
      day,
    ])
  ).rows[0];
  for (const edits of [
    { reason: 'Daily Missions recovery has no case' },
    { amount: 3 },
    { amount: -4 },
    { kind: 'diamond_house', target: '00000000-0000-0000-0000-00000000d1a0' },
    { reason: reason(newCase).replace(day, '2026-02-30') },
    { reason: reason(newCase).replace(day, dates.tomorrow) },
    { reason: reason(newCase).replace('Daily Missions recovery', 'DAILY MISSIONS RECOVERY') },
  ])
    assertRefusal(await submit(maker, newCase, edits), 'invalid_mission_recovery_request');
  for (const edits of [
    { reason: reason(newCase).replace(newCase.caseId, randomUUID()) },
    { target: oldest.uid },
    { reason: reason(newCase).replace(day, dates.yesterday) },
  ]) {
    const result = await submit(maker, newCase, edits);
    assertRefusal(result, 'mission_recovery_not_verified');
    assert.equal(result.adjustment_id, undefined);
  }
  assertRefusal(await submit(maker, missingBoard), 'mission_recovery_not_verified');
  assertRefusal(await submit(maker, denied), 'mission_recovery_ineligible');
  for (const paid of [nativeFirst, staffFirst]) {
    assertRefusal(await submit(maker, paid), 'mission_recovery_already_paid');
  }
  assertRefusal(await submit(customer, newCase), 'platform_staff_only');
  assertRefusal(await submit(settler, newCase), 'not_management');
  assertRefusal(await approve(settler, oldestId), 'not_management');

  // Represent historical inconsistencies inside a rolled-back fixture transaction. The
  // reviewed client gets a reconciliation refusal, never a claim of verified payment.
  for (const [item, mutation] of [
    [
      nativeFirst,
      "UPDATE public.diamond_transactions SET reference_id='unrelated-reference' WHERE user_id=$1 AND transaction_type='daily_v1_mission'",
    ],
    [
      nativeFirst,
      "UPDATE smarter_private.daily_v1_days SET items=array_remove(items,'mission-seal') WHERE user_id=$1 AND lane='missions'",
    ],
    [
      staffFirst,
      "UPDATE smarter_private.daily_v1_days SET diamonds=0 WHERE user_id=$1 AND lane='missions'",
    ],
  ]) {
    await first.query('BEGIN');
    try {
      const changed = await first.query(mutation, [item.uid]);
      assert.equal(changed.rowCount, 1);
      await first.query("SELECT set_config('request.jwt.claim.sub',$1,true)", [proposer]);
      await first.query('SET LOCAL ROLE authenticated');
      assertRefusal(await submit(first, item), 'mission_recovery_ineligible');
    } finally {
      await first.query('ROLLBACK');
    }
  }
  await first.query('UPDATE public.test_live_staff SET live=false WHERE user_id=$1', [proposer]);
  try {
    assertRefusal(await submit(maker, newCase), 'diamond_staff_session_required');
  } finally {
    await first.query('UPDATE public.test_live_staff SET live=true WHERE user_id=$1', [proposer]);
  }
  assert.equal(await queueCount(), previousQueueCount);

  // The oldest valid active record can be approved. A later legacy duplicate points staff to
  // the winner, including when it was approved before deployment. A rejected winner frees the case.
  const assertDuplicate = (result, id, status) => {
    assertRefusal(result, 'mission_recovery_already_requested');
    assert.equal(result.adjustment_id, id);
    assert.equal(result.status, status);
  };
  assertDuplicate(await approve(manager, laterId), oldestId, 'proposed');
  assertDuplicate(await approve(manager, behindApproval), paidApprovedId, 'approved');
  assertRefusal(await approve(manager, badText), 'invalid_mission_recovery_request');
  assertRefusal(await approve(manager, badAmount), 'invalid_mission_recovery_request');
  const oppositeWallet = await approve(manager, badWallet);
  assertRefusal(oppositeWallet, 'mission_recovery_not_verified');
  assert.equal(oppositeWallet.adjustment_id, undefined);
  for (const id of [laterId, behindApproval, badText, badAmount, badWallet]) {
    assert.deepEqual(await row(id), { status: 'proposed', approver: null, approved_at: null });
  }
  assertDuplicate(await approve(manager, nextEligible), canReject, 'proposed');
  assert.equal((await reject(canReject)).ok, true);
  assert.equal((await approve(manager, nextEligible)).ok, true);
  assertDuplicate(await submit(maker, promote), nextEligible, 'approved');
  assert.equal((await approve(maker, oldestId)).ok, false);
  assert.equal((await approve(manager, oldestId)).ok, true);
  assert.equal((await row(oldestId)).approver, approver);
  assertDuplicate(await submit(retry, oldest), oldestId, 'approved');

  // A newly submitted case competes with an uncommitted proposal on a distinct backend.
  // The stale, wrong-wallet row already using its reason cannot reserve this member's case.
  let competing;
  let winner;
  await maker.query('BEGIN');
  try {
    winner = await accepted(submit(maker, newCase));
    competing = submit(retry, newCase);
    const deadline = Date.now() + 5000;
    let blocked = false;
    while (!blocked && Date.now() < deadline) {
      const lock = await first.query('SELECT $1::int=ANY(pg_blocking_pids($2::int)) AS blocked', [
        maker.processID,
        retry.processID,
      ]);
      blocked = lock.rows[0].blocked;
      if (!blocked) await wait(10);
    }
    assert.ok(blocked, 'the claimant waited on the uncommitted case capture');
    await maker.query('COMMIT');
  } catch (error) {
    await maker.query('ROLLBACK');
    if (competing) await competing.catch(() => {});
    throw error;
  }
  assertDuplicate(await competing, winner, 'proposed');
  assert.equal(await queueCount(), previousQueueCount + 1);
  assert.equal((await reject(winner)).ok, true);
  const service = await member(proposer);
  await service.query('SET ROLE service_role');
  await service.query(
    "SELECT set_config('request.jwt.claim.sub','',false),set_config('request.jwt.claim.role','service_role',false)"
  );
  const generic = (c, actor, text) =>
    value(
      c,
      "SELECT public.fn_ca_propose_manual_adjustment($1,4,'diamond_wallet',$2,NULL,$3,'Untrusted label','diamonds') AS response",
      [text, held.uid, actor]
    );
  const genericApprove = (c, id, actor) =>
    value(
      c,
      "SELECT public.fn_ca_approve_manual_adjustment($1,$2,'Untrusted approval label',NULL) AS response",
      [id, actor]
    );
  await assert.rejects(
    () => generic(maker, proposer, reason(held)),
    (e) => e.code === '42501'
  );
  assertRefusal(await generic(service, proposer, reason(held)), 'diamond_staff_session_required');
  assertRefusal(await genericApprove(service, laterId, approver), 'diamond_staff_session_required');
  // Service-backed general adjustments remain on the native management path.
  const generalService = await accepted(
    generic(service, proposer, 'Documented non-mission service request')
  );
  assert.equal((await genericApprove(service, generalService, approver)).ok, true);
  await service.query(
    "SELECT set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role','authenticated',false)",
    [proposer]
  );
  assertRefusal(
    await generic(service, approver, reason(held)),
    'mission_recovery_staff_identity_mismatch'
  );
  assertRefusal(
    await genericApprove(service, laterId, approver),
    'mission_recovery_staff_identity_mismatch'
  );
  const reopened = await accepted(submit(retry, newCase));
  assert.notEqual(reopened, winner);
  assert.equal((await approve(manager, reopened)).ok, true);
  const historicId = await accepted(submit(maker, historical));
  assert.equal((await approve(manager, historicId)).ok, true);

  const countBeforeBusy = await queueCount();
  await held.client.query('BEGIN');
  try {
    await held.client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('sp_daily_reward:'||$1::text,0))",
      [held.uid]
    );
    assertRefusal(await submit(maker, held), 'mission_recovery_busy');
    assert.equal(await queueCount(), countBeforeBusy);
  } finally {
    await held.client.query('ROLLBACK');
  }
  assert.ok(await accepted(submit(maker, held)));
  const unrelated = await accepted(
    submit(maker, malformed, { reason: 'General correction unaffected by mission case review' })
  );
  assert.equal((await approve(manager, unrelated)).ok, true);
  const donor = (
    await first.query(
      "SELECT id FROM public.profiles WHERE player_number='1' AND username='KingFish'"
    )
  ).rows[0].id;
  assertRefusal(
    await submit(maker, malformed, { reason: depositReason, target: donor, amount: -4 }),
    'invalid_mission_reserve_funding'
  );
  assertRefusal(
    await submit(maker, malformed, { reason: depositReason, target: donor, amount: -2000000 }),
    'mission_reserve_funding_already_requested'
  );
  assert.deepEqual(await financialState(), beforeInstall);

  // A real native payout can arrive after the proposal. Re-read the journal at approval and
  // leave the original suggestion available for rejection. It must never create another credit.
  assert.equal((await earnMission(chargedLater.client)).diamonds, 4);
  const afterNative = await financialState();
  assertRefusal(await approve(manager, becamePaid), 'mission_recovery_already_paid');
  assert.deepEqual(await row(becamePaid), {
    status: 'proposed',
    approver: null,
    approved_at: null,
  });
  assertRefusal(await submit(maker, chargedLater), 'mission_recovery_already_paid');
  assert.deepEqual(await financialState(), afterNative);
  const settleSql = 'SELECT public.fn_ca_diamond_adjustment_settle($1) AS response';
  // The platform-only account gets the same native Mint authorization check as before.
  assertRefusal(await value(settler, settleSql, [reopened]), 'the_mint_is_admin_only');
  assert.deepEqual(await financialState(), afterNative);
  const settlement = () =>
    value(manager, 'SELECT public.fn_ca_diamond_adjustment_settle($1) AS response', [reopened]);
  const posted = await settlement();
  assert.equal(posted.ok, true, JSON.stringify(posted));
  assert.equal(posted.replayed, false);
  assert.equal(posted.adjustment_id, reopened);
  const afterPosted = await financialState();
  assert.equal(Number(afterPosted.reserve), Number(afterNative.reserve) - 4);
  assert.equal(Number(afterPosted.receipts), Number(afterNative.receipts) + 1);
  assert.equal(afterPosted.wallets[newCase.uid], afterNative.wallets[newCase.uid] + 4);
  assert.deepEqual(await settlement(), { ...posted, replayed: true });
  assert.deepEqual(await financialState(), afterPosted);
  const crossWallet = await submit(maker, newCase, { target: oldest.uid });
  assertRefusal(crossWallet, 'mission_recovery_not_verified');
  assert.equal(crossWallet.adjustment_id, undefined);
  assertRefusal(await submit(maker, newCase), 'mission_recovery_already_paid');
  console.log(
    'PASS Mission proposal and approval: verified evidence, paid and refused cases, independent managers, legacy queue, contention, retry, unchanged custody and independent native credit.'
  );
}
