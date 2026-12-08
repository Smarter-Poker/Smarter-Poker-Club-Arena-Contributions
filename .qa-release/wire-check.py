import importlib.util
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

base = Path(__file__).resolve().parent
def main():
    root = Path(os.environ['QA_REPO'])
    template = Path(os.environ.get('QA_TEMPLATE', str(root / 'scripts/ci/test-f06-retained-prepared-cancel-postgres.py')))
    spec = importlib.util.spec_from_file_location('qa_f06', template)
    f = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(f)
    cluster = f.Cluster()
    api = None
    try:
        # Production authority bodies replace each structural stub in the original cancel fixture.
        cluster.sql(f.SCHEMA + f.BODIES.read_text())
        cluster.sql("""
          drop function smarter_private.f06_prefix(uuid,uuid,uuid[],uuid[]);
          drop function smarter_private.f06_authority(uuid,uuid,boolean);
          create schema auth;
          create function auth.role() returns text language sql stable as $$ select current_setting('role',true) $$;
          alter table public.table_seats add column seat_number int;
          create table public.engine_tournament_leases(tournament_id uuid primary key,protocol_version int,lease_generation uuid,heartbeat_at timestamptz);
          create table public.engine_maintenance_break(enforce_freeze bool,phase text,announced_at timestamptz,break_started_at timestamptz,break_ends_at timestamptz);
          create table public.engine_maintenance_thaws(shifted jsonb, contract_version int, release_target_at timestamptz);
          create table public.tournament_players(id uuid,tournament_id uuid,user_id uuid,table_id uuid,seat_number int,add_on bool,chips numeric);
          create table public.tournament_participant_funding_receipts(registration_id uuid,tournament_id uuid,user_id uuid,operation text,observed_at timestamptz,purchase_key text,asset text,custody_result jsonb,amount numeric,entitlement_id uuid,ledger_id uuid,wallet_transaction_id uuid,funding_club_id uuid,entitlement_snapshot jsonb,ledger_snapshot jsonb,wallet_snapshot jsonb,registration_snapshot jsonb,tournament_snapshot jsonb);
          create role qa_wire login;
          grant service_role to qa_wire;
          create function public.qa_context() returns void language plpgsql as $$
          declare h jsonb := current_setting('request.headers',true)::jsonb;
          begin
            perform set_config('app.smarter_data_actor','tournament-manager',true);
            perform set_config('app.smarter_tournament_id',h->>'x-qa-event',true);
            perform set_config('app.smarter_tournament_lease_generation',h->>'x-qa-generation',true);
          end $$;
        """)
        cluster.sql((base / 'authority-bodies.sql').read_text())
        cluster.sql(f"insert into public.engine_tournament_leases values ('{f.T}',2,'{f.G}',clock_timestamp());" + f.reserve(1,100))
        methods = {
          'public.fn_f06_retain_hand_continuation(uuid,uuid,uuid,bigint,bigint,text,text)':'64833fbf30f5e2011550f6f59f8a7fab',
          'public.fn_f06_claim_hand_continuation(uuid,uuid,uuid)':'dd354c3443d359b21a9839f27582dc60',
          'public.fn_platform_frozen()':'ec683805e052fceeae74789e82dce4cc',
          'smarter_private.f06_authority(uuid,uuid,boolean)':'848b06c8e958ad739e0a60b388430f38',
          'smarter_private.f06_prefix(uuid,uuid,uuid[],uuid[])':'1e16d5871ead1df474172ca12cc2f0df',
        }
        for name, expected in methods.items():
            got = cluster.sql(f"select md5(pg_get_functiondef('{name}'::regprocedure))").stdout.strip()
            if got != expected: raise RuntimeError('Function definition differs for ' + name)
        print('Five production fingerprints verified. PG ' + cluster.sql("show server_version").stdout.strip(), flush=True)
        # Only the isolated QA service role and two normal RPCs are exposed from local PostgREST.
        cluster.sql("grant usage on schema public to service_role; grant execute on function public.qa_context() to service_role; grant execute on function public.fn_f06_retain_hand_continuation(uuid,uuid,uuid,bigint,bigint,text,text), public.fn_f06_claim_hand_continuation(uuid,uuid,uuid) to service_role;")
        uri = f"postgresql://qa_wire@127.0.0.1:{f.PORT}/postgres" if os.getenv("QA_LOOPBACK_POSTGRES") else f"postgresql://qa_wire@/postgres?host={cluster.sock}&port={f.PORT}"
        pgrest_env = dict(os.environ, PGRST_DB_URI=uri,PGRST_DB_SCHEMAS='public',PGRST_DB_ANON_ROLE='service_role',PGRST_SERVER_HOST='127.0.0.1',PGRST_SERVER_PORT='57728',PGRST_DB_PRE_REQUEST='public.qa_context',PGRST_LOG_LEVEL='crit')
        api = subprocess.Popen([os.environ['QA_POSTGREST']],env=pgrest_env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        for k in range(80):
            try:
                urllib.request.urlopen('http://127.0.0.1:57728/',timeout=.25).close()
                break
            except OSError: time.sleep(.1)
        else: raise RuntimeError('PostgREST loopback failed to become ready')
        args = { 'original':{'tournament_id':f.T, 'lease_generation':f.G,'table_id':f.TB,'lifecycle':'7','hand_number':'100','permit_id':f.permit(1), 'custody_id':f.CUS}, 'successor':f.G2, 'seats':[{'user_id':u,'seat_id':s, 'seat_joined_at':f.JOINED,'stack_before':1000} for s,u in f.SEATS]}
        os.environ.update(QA_NATIVE_CONTEXT=json.dumps(args),QA_PSQL=json.dumps(cluster.cmd),SUPABASE_URL="http://127.0.0.1:57728",SUPABASE_SERVICE_ROLE_KEY='offline-synthetic-qa-only')
        env=dict(os.environ)
        subprocess.run(['node','--import','tsx',str(base/'wire-check.ts')],cwd=root/'server',check=True,env=env,timeout=90)
    finally:
        if api is not None:
            api.terminate()
            api.wait(timeout=10)
        cluster.stop()

if __name__=='__main__': main()
