#!/usr/bin/env node
/**
 * Starts with an empty local PostgreSQL test database. Two independent database connections
 * race member operations. No production URL, password or member identifier is accepted.
 * PGUSER, PGPORT and PGHOST (loopback or a Unix socket) may select the scratch cluster.
 */
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';

const host=process.env.PGHOST || '127.0.0.1';
assert.ok(['127.0.0.1','::1','localhost'].includes(host) || host.startsWith('/'), 'Local Cluster Required');
const admin=new Client({host,database:'postgres'});
const db='test_daily_rewards_'+randomUUID().replaceAll('-','');
const id='10000000-0000-4000-8000-000000000001';
const other='10000000-0000-4000-8000-000000000002';
const connections=[];
const slurp=path=>readFile(new URL(path,import.meta.url),'utf8');
async function member(uid) {
 const c=new Client({host,database:db});await c.connect();connections.push(c);
 await c.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[uid]);
 return c;
}
async function rpc(c,l,a='status',opts={}) {
 const {day=null,item=null,objective=null,answer=null}=opts;
 return (await c.query('SELECT public.sp_daily_rewards_v1($1,$2,$3::date,$4,$5::int,$6) AS state',[l,a,day,item,objective,answer])).rows[0].state;
}
await admin.connect();
try {
 await admin.query('CREATE DATABASE '+db);
 const first=await member(id),second=await member(id);
 const one=async(sql,args=[]) => (await first.query(sql,args)).rows[0];
 // These roles are instance-level; support a fresh scratch cluster or an existing local Supabase cluster.
 let fixture=await slurp('./fixtures/member-daily-rewards/schema.sql');
 for(const role of ['anon','authenticated','service_role']) {
  if((await one('select exists(select from pg_roles where rolname=$1) found',[role])).found) fixture=fixture.replace('CREATE ROLE '+role+';','');
 }
 await first.query(fixture);
 const issuer=process.argv[2] ? await readFile(process.argv[2],'utf8') : await slurp('./fixtures/member-daily-rewards/issuers.sql');
 await first.query(issuer);
 const migration=await slurp('../../supabase/migrations/20261205234210_member_daily_rewards_share_one_journal.sql');
 await first.query(migration);
 const popupMigration=await slurp('../../supabase/migrations/20261206064019_suppress_arena_check_in_entry_prompt.sql');
 await first.query(popupMigration);
 const liveProofs=[...migration.matchAll(/^-- @live-proof: (.+)$/gm)].map(match=>match[1]);
 assert.equal(liveProofs.length,3);
 for (const expression of liveProofs) assert.equal((await one('SELECT ('+expression+') AS passed')).passed,true);
 const day=(await one("SELECT ((now() AT TIME ZONE 'America/Chicago')::date)::text AS d")).d;
 assert.equal((await rpc(first,'hub')).program,'legacy');
 await first.query('INSERT INTO profiles(id,diamond_multiplier,is_vip,vip_tier) VALUES($1,3,true,\'lifetime\'),($2,1,false,NULL)',[id,other]);
 await first.query('INSERT INTO auth.users(id) VALUES ($1),($2)',[id,other]);
 await first.query("INSERT INTO club_members VALUES($1,true,'active',NULL)",[id]);
 // Travel To The Coordinated Cutover In This Disposable Database Only.
 await first.query("ALTER TABLE smarter_private.daily_v1_rollout DISABLE TRIGGER daily_reward_scheduled_cutover; UPDATE smarter_private.daily_v1_rollout SET starts_on=current_date-9,mode='active'; ALTER TABLE smarter_private.daily_v1_rollout ENABLE TRIGGER daily_reward_scheduled_cutover;");
 await first.query("INSERT INTO diamond_transactions(user_id,transaction_type,amount,created_at) SELECT $1,'daily_login',5,(current_date-i-12)::timestamp FROM generate_series(1,6)i",[id]);
 const ordinaryUser=await member(other);
 assert.equal((await rpc(ordinaryUser,'missions')).program,'daily_v1');
 assert.equal((await rpc(ordinaryUser,'arena')).eligible,false);
 assert.equal((await one('SELECT count(*)::int n FROM smarter_private.daily_v1_members')).n,0);
 await first.query('UPDATE profiles SET is_horse=true WHERE id=$1',[other]);
 assert.equal((await rpc(ordinaryUser,'missions')).program,'legacy');
 await first.query('UPDATE profiles SET is_horse=false WHERE id=$1',[other]);
 assert.equal((await one("SELECT has_function_privilege('anon','public.sp_daily_rewards_v1(text,text,date,text,integer,text)','EXECUTE') AS allowed")).allowed,false);
 // Existing Private Schema Grants Survive. Every Raw Reward Relation And Internal Helper Is Private.
 assert.equal((await one("SELECT has_schema_privilege('authenticated','smarter_private','USAGE') AND has_function_privilege('authenticated','smarter_private.existing_member_read()','EXECUTE') AS allowed")).allowed,true);
 for (const role of ['anon','authenticated','service_role']) {
  const {rows:relations}=await first.query("SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='smarter_private' AND c.relkind IN ('r','v') AND starts_with(c.relname,'daily_v1_')");
  const {rows:helpers}=await first.query("SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='smarter_private' AND starts_with(p.proname,'daily_v1_')");
  assert.equal(relations.length,11); assert.equal(helpers.length,14);
  for (const {oid} of relations) assert.equal((await one("SELECT has_table_privilege($1::name,$2::oid,'SELECT,INSERT,UPDATE,DELETE') AS allowed",[role,oid])).allowed,false);
  for (const {oid} of helpers) assert.equal((await one("SELECT has_function_privilege($1::name,$2::oid,'EXECUTE') AS allowed",[role,oid])).allowed,false);
 }
 await first.query('SET ROLE authenticated');await second.query('SET ROLE authenticated');
 // A cached client on each device can still ask to present the automatic dialog.
 // The read must leave a new member's first reward available for a manual claim.
 const beforePopup=await rpc(first,'arena');
 const requests=await Promise.all([rpc(first,'arena','shown',{day}),rpc(second,'arena','shown',{day})]);
 for(const response of requests) {
  assert.deepEqual(response,{...beforePopup,canShow:false,newVisit:false,accepted:false});
 }
 await first.query('RESET ROLE');
 for(const table of ['daily_v1_members','daily_v1_days','daily_v1_shown','daily_v1_ownership']) {
  assert.equal((await one('SELECT count(*)::int n FROM smarter_private.'+table)).n,0);
 }
 await first.query('SET ROLE authenticated');
 assert.equal((await rpc(first,'hub')).claimed,false);
 const visits=await Promise.all([rpc(first,'hub','visit'),rpc(second,'hub','visit')]);assert.equal(visits.filter(x=>x.newVisit).length,1);
 assert.deepEqual(visits[0].receipt.items,['stamp-7']);
 const chosen=await Promise.all(visits.map((s,i)=>rpc([first,second][i],'hub','claim',{day,item:s.choices[i]})));
 assert.deepEqual(chosen[0].receipt,chosen[1].receipt);
 assert.equal(chosen[0].receipt.items.length,2);
 const skin=chosen[0].receipt.items[1];assert.equal((await rpc(first,'hub','equip',{item:skin})).equipped[0].item,skin);
 const shown=await rpc(first,'arena','shown');assert.equal(shown.canShow,false);
 const arena=await Promise.all([rpc(first,'arena','claim',{day,item:'arena-bank'}),rpc(second,'arena','claim',{day,item:'arena-rabbit'})]);
 assert.deepEqual(arena[0].receipt,arena[1].receipt);
 await first.query('RESET ROLE');
 assert.equal((await one('SELECT count(*)::int n FROM feature_purchases')).n,1);
 const answers=(await first.query("SELECT n,correct FROM smarter_private.daily_v1_tasks WHERE slot=1 ORDER BY n")).rows;
 const answer=i=>({day,objective:i,answer:answers[i].correct || 'The River Completes A Straight.'});
 assert.equal((await rpc(first,'missions','answer',{day,objective:0,answer:'Incorrect'})).ok,false);
 await rpc(first,'missions','answer',answer(0));
 const paid=await Promise.all([rpc(first,'missions','answer',answer(1)),rpc(second,'missions','answer',answer(1))]);
 assert.deepEqual(paid[0].receipt,paid[1].receipt);
 assert.equal(paid[0].diamonds,4);assert.equal(paid[0].remaining7,8);
 await rpc(first,'missions','answer',answer(2));
 assert.equal((await one("SELECT sum(amount)::int amount FROM diamond_transactions WHERE transaction_type='daily_v1_mission'")).amount,4);
 const reference=(await one("SELECT reference_id FROM diamond_transactions WHERE transaction_type='daily_v1_mission'")).reference_id;
 assert.equal(reference,'challenge_claim:daily_v1_mission:'+id+':'+day);
 assert.equal((await one("SELECT public.award_diamonds_v2($1,'daily_login','old',NULL,'{}') a",[id])).a.reason,'passport_owns_attendance');
 assert.equal((await one('SELECT public.fn_ca_daily_bonus_eligibility($1) e',[id])).e,'daily_v1');
 // Exercise The Account's Actual Prior Days, Remaining Issuer Allowance, Trial Expiry, Archives And Shared Evidence.
 const currentChoices=await rpc(first,'hub');
 assert.equal(currentChoices.day,7);
 for (let i=1;i<=7;i++) assert.ok(currentChoices.owned.includes('stamp-'+i));
 assert.equal((await one("SELECT has_function_privilege('anon','public.sp_daily_public_profile_cosmetics_v1(uuid)','EXECUTE') allowed")).allowed,false);
 assert.equal((await one("SELECT has_function_privilege('authenticated','public.sp_daily_public_profile_cosmetics_v1(uuid)','EXECUTE') allowed")).allowed,false);
 assert.equal((await one("SELECT has_function_privilege('service_role','public.sp_daily_public_profile_cosmetics_v1(uuid)','EXECUTE') allowed")).allowed,true);
 await first.query("INSERT INTO public.ca_daily_bonus_claims VALUES($1,current_date-12,2,'{\"streak\":4,\"revealed\":{\"lucky\":2}}','{\"kind\":\"mystery\"}','{\"diamonds\":8}',now()-interval '12 days')",[id]);
 await first.query("INSERT INTO public.diamond_bonus_spin_tickets VALUES(gen_random_uuid(),$1,current_date-12,10,100,NULL)",[id]);
 const archive=await rpc(first,'arena','legacy');
 assert.equal(archive.legacyHistory[0].revealed.lucky,2);assert.equal(archive.legacyTickets[0].entryDiamonds,100);
 assert.equal((await rpc(first,'hub','legacy')).legacyHistory.length,6);
 const membership=await rpc(ordinaryUser,'arena','claim',{day,item:'arena-bank'});assert.equal(membership.error,'club_membership_required');
 // Insert Dated Evidence For A Different Ordinary Member Who Has Never Opened The New Program.
 await first.query("INSERT INTO public.diamond_transactions(user_id,transaction_type,amount,created_at) SELECT $1,'daily_login',5,(current_date-i-12)::timestamp FROM generate_series(1,729)i",[other]);
 await first.query("INSERT INTO public.ca_daily_bonus_days VALUES($1,current_date-15,now()-interval '15 days')",[other]);
 await first.query("INSERT INTO public.club_members VALUES($1,true,'active',NULL)",[other]);
 assert.equal((await rpc(ordinaryUser,'hub')).day,730);
 const annual=await rpc(ordinaryUser,'hub','visit');assert.ok(annual.receipt.items.includes('hub-record-730'));
 assert.equal(annual.receipt.day,730);assert.ok(annual.owned.includes('hub-record-365'));
 const granted=await rpc(ordinaryUser,'arena','claim',{day,item:'arena-cobalt'});assert.equal(granted.day,2);
 const trial=await rpc(ordinaryUser,'arena','equip',{item:'arena-cobalt'});
 assert.equal(trial.equipped[0].catalogSlot,'deck');assert.ok(Date.parse(trial.equipped[0].expiresAt)>Date.now()+23*3600000);
 const pre=(await first.query("SELECT n,owner FROM smarter_private.daily_v1_tasks WHERE slot=1 AND owner IS NOT NULL ORDER BY n LIMIT 1")).rows[0];
 assert.ok(pre);
 if(pre.owner==='trivia') await first.query("INSERT INTO public.trivia_session_results VALUES(gen_random_uuid(),$1,3,3,now())",[other]);
 else await first.query("INSERT INTO public.training_streak_activity_days VALUES($1,$2,gen_random_uuid(),now())",[other,day]);
 let synced=await rpc(ordinaryUser,'missions','sync');
 assert.equal(synced.tasks.filter(t=>t.completed).length,1);
 assert.equal((await rpc(ordinaryUser,'missions','sync')).tasks.filter(t=>t.completed).length,1);
 const free=[0,1,2].filter(n=>n!==pre.n);
 synced=await rpc(ordinaryUser,'missions','answer',answer(free[0]));
 assert.equal(synced.claimed,true);assert.equal(synced.diamonds,0);
 await first.query("INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items,diamonds) SELECT $1,'missions',$2::date-i,i+10,ARRAY['mission-seal','mission-diamonds'],4 FROM generate_series(1,3)i",[other,day]);
 let capped=await rpc(ordinaryUser,'missions','answer',answer(free[1]));assert.equal(capped.diamonds,0);assert.equal(capped.remaining7,0);
 await first.query("UPDATE smarter_private.daily_v1_days SET diamonds=0 WHERE user_id=$1 AND reward_date<$2 AND lane='missions'",[other,day]);
 await first.query("INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items,diamonds) SELECT $1,'missions',$2::date-i,i+100,ARRAY['mission-seal','mission-diamonds'],4 FROM generate_series(8,19)i",[other,day]);
 capped=await rpc(ordinaryUser,'missions','claim',{day});assert.equal(capped.remaining30,0);assert.equal(capped.diamonds,0);
 await first.query("UPDATE smarter_private.daily_v1_days SET diamonds=0 WHERE user_id=$1 AND reward_date<$2 AND lane='missions'",[other,day]);
 await first.query("INSERT INTO public.ca_payout_freeze VALUES('diamond_issuance',NULL)");
 const frozen=await rpc(ordinaryUser,'missions','claim',{day});assert.equal(frozen.diamonds,0);assert.equal(frozen.funded,false);
 await first.query("UPDATE public.ca_payout_freeze SET cleared_at=now() WHERE scope='diamond_issuance'");
 assert.equal((await rpc(ordinaryUser,'missions','claim',{day})).diamonds,4);
 assert.equal((await rpc(first,'missions','save_note',{item:'mission-worksheet',answer:'Private Tactical Note'})).ok,false);
 if(process.env.REWARD_CONTRACT_OUTPUT) {
  await writeFile(process.env.REWARD_CONTRACT_OUTPUT,JSON.stringify({
   provenance:'Isolated PostgreSQL Synthetic Members Only',hubVisit:visits[0],hubSelection:chosen[0],
   arenaClaim:granted,arenaEquip:trial,missionAnswer:synced,missionSettlement:paid[0],arenaArchive:archive
  },null,2));
 }
 await first.query("UPDATE smarter_private.daily_v1_rollout SET mode='paused'");
 assert.equal((await rpc(first,'arena','claim',{day,item:'arena-bank'})).error,'program_paused');
 assert.equal((await rpc(first,'missions','collection')).receipt.diamonds,4);
 console.log('PASS PostgreSQL: Staged Defaults, Universal Human Eligibility, Legacy Baselines, Privileges, Two-Connection Races, Grant Replay, Actual Consumables, Exact VIP Payout, Legacy Issuer Guards, Paused Receipt Recovery');
} finally {
 for(const c of connections) await c.end();
 await admin.query('DROP DATABASE IF EXISTS '+db);await admin.end();
}
