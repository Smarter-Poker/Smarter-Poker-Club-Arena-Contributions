import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

async function main() {
  const repo = process.env.QA_REPO!;
  const { retainHandContinuation, claimHandContinuation, HandContinuationClaimFrozenError, handContinuationWriteRefusal } =
    await import(pathToFileURL(repo + '/server/src/services/supabase/handContinuation.ts').href);
  const {original, successor, seats} = JSON.parse(process.env.QA_NATIVE_CONTEXT!);
  const [psql, ...psqlArgs] = JSON.parse(process.env.QA_PSQL!);
  const sql = (stmt: string) =>
    execFileSync(psql, [...psqlArgs, '-c', stmt], {encoding:'utf8'}).trim();
  const state = () => sql("select sequence||':'||writer_generation||':'||payload_sha256 from smarter_private.hand_continuations where hand_number=100");
  const freeze = () => sql("insert into public.engine_maintenance_break values(true,'counting_down',now()-interval '3 minutes',now()-interval '1 minute',now()+interval '4 minutes')");
  const thaw = () => sql("delete from public.engine_maintenance_break");
  const generation = original.lease_generation;
  const call = async (name:string, args:Record<string, unknown>) => {
    const resp = await fetch('http://127.0.0.1:57728/rpc/'+name, {method:'POST',headers:{'content-type':'application/json','x-qa-event':original.tournament_id,'x-qa-generation':String(args.p_lease_generation)},body:JSON.stringify(args)});
    const data = await resp.json();
    return resp.ok ? {data,error:null} : {data:null,error:data};
  };
  const events = [{type:'TURN_CHANGE',seat:1,availableActions:['fold','call']}];
  const batch = (sequence:number) => ({version:1,sequence,controller:'synthetic test controller',events:sequence===0?[]:events,engine:{}});
  await retainHandContinuation(original,generation,seats,batch(0),()=>true,call);
  const anchored=state();
  assert.match(anchored,/^0:/);
  freeze();
  let bytes = '', waits = 0, requests = 0;
  const witnessed = async (name:string,args:Record<string,unknown>) => {
    requests++;
    const encoded = JSON.stringify(args);
    if (bytes) assert.equal(encoded, bytes);
    else bytes=encoded;
    const result=await call(name,args);
    if (requests===1) {
      assert.equal(result.error?.code,'P0001');
      assert.equal(result.error?.message,'PLATFORM_FROZEN');
      assert.equal(state(),anchored);
    } else { assert.equal(result.error,null); }
    return result;
  };
  await retainHandContinuation(original,generation,seats,batch(1),()=>true,witnessed,async()=>{assert.fail('freeze used transient retry')},{
    maxWaitMs:10000,
    waitForThaw:async()=>{waits++;assert.equal(state(),anchored);thaw();}
  });
  assert.equal(waits,1);assert.equal(requests,2);
  const advanced=state();
  assert.match(advanced,/^1:/);
  await retainHandContinuation(original,generation,seats,batch(1),()=>true,call);
  assert.equal(state(),advanced);
  console.log('PASS frozen mid-hand write refuses, preserves last receipt and bytes, retries after thaw and replays exactly once');
  freeze();
  const claimArgs={p_tournament_id:original.tournament_id,p_lease_generation:successor,p_table_id:original.table_id};
  // The real authority check precedes the freeze check. A retired generation is never a thaw wait.
  assert.equal((await call('fn_f06_claim_hand_continuation',claimArgs)).error.code,'42501');
  assert.equal(state(),advanced);
  sql("update public.engine_tournament_leases set lease_generation='"+successor+"',heartbeat_at=clock_timestamp()");
  const expectedFrozen=await call('fn_f06_claim_hand_continuation',claimArgs);
  assert.equal(expectedFrozen.error?.message,'PLATFORM_FROZEN');assert.equal(expectedFrozen.error?.code,'P0001');assert.equal(state(),advanced);
  await assert.rejects(claimHandContinuation(original.tournament_id,successor,original.table_id,()=>true,call),
    (error:unknown)=>error instanceof HandContinuationClaimFrozenError && error.tableId===original.table_id);
  assert.equal(state(),advanced);
  console.log('PASS successor converts only the authoritative native freeze into its table-scoped admission wait');
  thaw();
  const claimed=await claimHandContinuation(original.tournament_id,successor,original.table_id,()=>true,call);
  assert.equal(claimed?.batch.sequence,1);
  assert.match(state(),new RegExp('^1:'+successor+':'));
  const reassigned=state();
  await assert.rejects(retainHandContinuation(original,generation,seats,batch(2),()=>true,call),
    (err:unknown)=>handContinuationWriteRefusal(err)==='transport_error sqlstate=42501');
  assert.equal(state(),reassigned);
  await retainHandContinuation(original,successor,seats,batch(2),()=>true,call);
  assert.match(state(),new RegExp('^2:'+successor+':'));
  assert.equal(sql("select count(*) from smarter_private.hand_continuations"),'1');
  console.log('PASS frozen successor claim leaves original writer intact, only fresh authorized successor may claim after thaw, old generation remains fenced');
}
main().then(()=>process.exit(0),(error:Error)=>{console.error(error.message);process.exit(1);});
