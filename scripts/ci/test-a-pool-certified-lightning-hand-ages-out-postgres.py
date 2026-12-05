#!/usr/bin/env python3
"""A pool-certified Lightning hand ages out with the horse retention (20261205145751).

Production's retention gate, smarter_private.horse_cash_retention_accounting_ready,
and the weekly union link reader it now trusts, public.fn_union_pnl_cash_outcome_link,
captured 2026-12-05 and md5-verified against the live functions
(scripts/ci/fixtures/lightning-horse-retention/), are installed in a disposable
PostgreSQL with only the tables they read. The migration is then applied byte
for byte, including its pre-image and post-image guards.

The callees the gate reads but this proof does not test are small stand-ins
with production's behaviour for these rows: fn_lightning_original_pnl_proof
returns the proof the test stores as "what the original rows prove now";
horse_cash_retained_request_matches is production's no-certificate branch (the
request hashes to its payload hash); the F06 guards read a fixture table;
fn_pnl_cash_hand_evidence answers 'blocked' for a Lightning hand exactly as
production does (accepted_cash_provenance_link_missing) and 'ready' for the
dealt-chair hand.

Red on the captured gate, green after the migration:
  * a horse-only Lightning hand with its proven, exactly linked lightning_pool
    resolution, a live re-proof reproducing the recorded proof md5 and a final
    settlement claim is NOT accounting-ready before, and IS after;
and, after the migration, each of these keeps the hand (false):
  * the live re-proof differs from the recorded proof (or is refused);
  * a participant's result is booked to the union itself (the weekly reader
    re-reads that hand's history row);
  * no resolution, a resolution whose outcome evidence md5 no longer links,
    a resolution that is not lightning_pool or not proven;
  * a person was dealt in (receipt or history), the history row is reported,
    a BBJ payout, a projection outbox row, a pending knockout;
  * an F06 unresolved card or movement boundary;
  * the settlement claim is not final, or lost its original request;
  * the lightning_hand row is missing, voided or names another history row;
  * a receipt with another uncertified shape on a Lightning table.
The dealt-chair (captured) path answers exactly as before for a ready hand
and an unready one, and a tournament / unattached owner is unchanged.
"""
import hashlib, json, os, shutil, socket, subprocess, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FIX = ROOT / 'scripts/ci/fixtures/lightning-horse-retention'
MIGRATION = ROOT / 'supabase/migrations/20261205145751_a_pool_certified_lightning_hand_ages_out.sql'
EXPECTED = {
    'horse_cash_retention_accounting_ready': '508d86122924b351e8b04a588f8bc894',
    'fn_union_pnl_cash_outcome_link': '627c6a7dd232bb8030d5400adf8346f2',
}
paths = [os.environ.get('PG_BIN', ''), '/opt/homebrew/opt/postgresql@17/bin', '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin']
if shutil.which('pg_config'):
    paths.append(subprocess.check_output(['pg_config', '--bindir'], text=True).strip())
PG = next((Path(p) for p in paths if p and (Path(p) / 'initdb').is_file()), None)
if PG is None:
    raise RuntimeError('PostgreSQL tools required')

for name, digest in EXPECTED.items():
    got = hashlib.md5((FIX / f'{name}.sql').read_bytes()).hexdigest()
    assert got == digest, f'{name} fixture is not the captured production body ({got})'

SCHEMA = r'''
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA smarter_private; CREATE SCHEMA extensions;
CREATE EXTENSION pgcrypto SCHEMA extensions;
CREATE TABLE public.tables(id uuid PRIMARY KEY, tournament_id uuid);
CREATE TABLE public.cash_hand_provenance_receipts(table_id uuid, hand_number bigint, hand_id uuid, accepted_at timestamptz DEFAULT now(),
  payload_hash text, accepted_request jsonb, manifest_id uuid, atomic_receipt jsonb, stack_claim jsonb, stack_settlement jsonb,
  version integer, status text, game_scope jsonb, participants jsonb, signed_external_net numeric, rake numeric, bbj numeric,
  all_players_included boolean, funding_provenance_complete boolean, issues jsonb, transaction_id xid8, PRIMARY KEY(table_id, hand_number));
CREATE TABLE public.cash_hand_participant_manifests(id uuid PRIMARY KEY, table_id uuid, hand_number bigint, captured_at timestamptz,
  lease_instance_id text, lease_generation uuid, request jsonb, game_scope jsonb, participants jsonb, issues jsonb, funding_provenance_complete boolean);
CREATE TABLE public.settlement_idempotency_keys(table_id uuid, hand_id uuid, status text, error text, completed_at timestamptz, result jsonb,
  PRIMARY KEY(table_id, hand_id));
CREATE TABLE smarter_private.horse_settlement_key_certificates(table_id uuid, stack_hand_id uuid, hand_number bigint, history_hand_id uuid,
  manifest_id uuid, original_result_sha256 text, accounting_evidence_sha256 text);
CREATE TABLE public.hand_history(id uuid PRIMARY KEY, table_id uuid, hand_number bigint, has_human boolean, reported boolean);
CREATE TABLE public.bbj_payouts(table_id uuid, hand_number bigint);
CREATE TABLE public.hand_projection_outbox(hand_id uuid);
CREATE TABLE public.tournament_knockout_candidates(hand_id uuid, state text);
CREATE TABLE public.union_pnl_cash_outcomes(table_id uuid, hand_number bigint, hand_id uuid, transaction_id xid8, recognized_at timestamptz,
  payload_hash text, game_scope jsonb, evidence jsonb, PRIMARY KEY(table_id, hand_number));
CREATE TABLE public.union_pnl_cash_outcome_link_resolutions(table_id uuid, hand_number bigint, hand_id uuid, outcome_payload_hash text,
  outcome_evidence_md5 text, roster_source text, manifest_id uuid, game_scope jsonb, evidence jsonb, proof jsonb, proof_md5 text,
  reason text, resolved_by text, resolved_at timestamptz, PRIMARY KEY(table_id, hand_number));
CREATE TABLE public.lightning_hand(hand_id uuid PRIMARY KEY, host_table_id uuid, hand_number bigint, hand_history_id uuid, formed_at timestamptz DEFAULT now(),
  settled_at timestamptz, voided_at timestamptz);
CREATE TABLE fixture_f06(table_id uuid, hand_number bigint, kind text);
CREATE TABLE fixture_live_proof(table_id uuid, hand_number bigint, proof jsonb);
CREATE TABLE fixture_evidence(table_id uuid, hand_number bigint, evidence jsonb);

CREATE FUNCTION smarter_private.f06_hand_cards_unresolved(uuid, bigint) RETURNS boolean LANGUAGE sql STABLE AS
  $$ SELECT EXISTS(SELECT 1 FROM fixture_f06 f WHERE f.table_id=$1 AND f.hand_number=$2 AND f.kind='cards') $$;
CREATE FUNCTION smarter_private.f06_movement_boundary_retained(uuid, bigint) RETURNS boolean LANGUAGE sql STABLE AS
  $$ SELECT EXISTS(SELECT 1 FROM fixture_f06 f WHERE f.table_id=$1 AND f.hand_number=$2 AND f.kind='movement') $$;
-- Production's branch for a hand with no payload or post-prune certificate.
CREATE FUNCTION smarter_private.horse_cash_retained_request_matches(p_table uuid, p_number bigint, p_hash text, p_request jsonb)
  RETURNS boolean LANGUAGE sql STABLE AS
  $$ SELECT encode(extensions.digest(convert_to(p_request::text,'UTF8'),'sha256'),'hex') IS NOT DISTINCT FROM p_hash $$;
CREATE FUNCTION smarter_private.horse_settlement_original_result(uuid, uuid, jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT $3 $$;
CREATE FUNCTION public.fn_pnl_cash_hand_evidence(p_table uuid, p_number bigint) RETURNS jsonb LANGUAGE sql STABLE AS
  $$ SELECT coalesce((SELECT e.evidence FROM fixture_evidence e WHERE e.table_id=$1 AND e.hand_number=$2),
       '{"reason":"accepted_cash_provenance_link_missing","status":"blocked","basis_certified":false,"all_players_included":false}'::jsonb) $$;
-- What fn_lightning_original_pnl_proof derives from the original rows now.
CREATE FUNCTION public.fn_lightning_original_pnl_proof(p_table uuid, p_number bigint) RETURNS jsonb LANGUAGE sql STABLE AS
  $$ SELECT coalesce((SELECT f.proof FROM fixture_live_proof f WHERE f.table_id=$1 AND f.hand_number=$2),
       '{"status":"refused","reason":"original_lightning_hand_missing"}'::jsonb) $$;
'''

UNION = 'fade0000-0000-0000-0000-000000000001'
CLUB = '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'
H1, H2, H3 = 'f89ffdd0-33c1-4f3f-bf4a-12e34186437d', '5c3c64a2-4459-44a2-9381-e73a4cd5d0c5', '782eaa11-947d-4665-9e89-50cf52f099b5'


def lightning_hand_sql(table, number, earning=CLUB, has_human=False):
    """One settled Lightning hand shaped exactly as production records it."""
    hid = f"md5('history-{table}-{number}')::uuid"
    stack_hand = f"md5('stack-{table}-{number}')::uuid"
    scope = {'asset': 'chips', 'is_private': False, 'unit_scale': 2, 'host_club_id': UNION, 'game_union_id': UNION, 'tournament_id': None}
    people = [{'user_id': u, 'observed_stack_delta': d, 'earning_club_id': earning, 'ownership_certified': True,
               'ownership_scope': 'original_lightning_pool_session'} for u, d in ((H1, -1), (H2, 17), (H3, -21))]
    evidence = {'status': 'ready', 'basis_certified': True, 'scope': 'single_accepted_cash_hand', 'game_scope': scope,
                'participants': people, 'issues': [], 'all_players_included': True, 'accepted_rake': 4.5, 'accepted_bbj': 0.5}
    request = {'ref': f'lightning:{number}', 'table_id': table, 'hand_number': number, 'stacks': [],
               'hand_row': {'has_human': has_human, 'tournament_id': None}}
    rq = json.dumps(request)
    return f'''
DO $h$ DECLARE hid uuid:={hid}; sh uuid:={stack_hand}; req jsonb:=$j${rq}$j$::jsonb; hash text; ev jsonb; proof jsonb; outcome_ev jsonb;
BEGIN
 hash:=encode(extensions.digest(convert_to(req::text,'UTF8'),'sha256'),'hex');
 ev:=$e${json.dumps(evidence)}$e$::jsonb;
 outcome_ev:='{{"reason":"accepted_cash_provenance_link_missing","status":"blocked","basis_certified":false,"all_players_included":false}}'::jsonb;
 INSERT INTO public.tables VALUES('{table}',NULL) ON CONFLICT DO NOTHING;
 INSERT INTO public.hand_history VALUES(hid,'{table}',{number},{str(has_human).lower()},false);
 INSERT INTO public.lightning_hand VALUES(md5('lightning-{table}-{number}')::uuid,'{table}',{number},hid,now()-interval '9 days',now()-interval '9 days',NULL);
 INSERT INTO public.cash_hand_provenance_receipts(table_id,hand_number,hand_id,payload_hash,accepted_request,manifest_id,atomic_receipt,
   status,game_scope,participants,signed_external_net,rake,bbj,all_players_included,funding_provenance_complete,issues)
 VALUES('{table}',{number},hid,hash,req,NULL,jsonb_build_object('stack_result',jsonb_build_object('hand_id',sh,'success',true,'request',jsonb_build_object('stacks','[]'::jsonb))),
   'uncertified',NULL,'[]',0,4.5,0.5,false,false,'["original_dealt_manifest_missing"]');
 INSERT INTO public.settlement_idempotency_keys VALUES('{table}',sh,'succeeded',NULL,now()-interval '9 days',
   jsonb_build_object('hand_id',sh,'success',true,'request',jsonb_build_object('stacks','[]'::jsonb)));
 INSERT INTO public.union_pnl_cash_outcomes VALUES('{table}',{number},hid,NULL,now()-interval '9 days',hash,'{{}}',outcome_ev);
 proof:=jsonb_build_object('status','proven','resolution_kind','cash_outcome_provenance_link','original_custody_kind','lightning_pool_session',
   'table_id','{table}','hand_number',{number},'hand_id',hid,'outcome_payload_hash',hash,'outcome_evidence_md5',md5(outcome_ev::text),
   'roster_source','lightning_pool','manifest_id',NULL,'game_scope',ev->'game_scope','evidence',ev);
 INSERT INTO public.union_pnl_cash_outcome_link_resolutions VALUES('{table}',{number},hid,hash,md5(outcome_ev::text),'lightning_pool',NULL,
   ev->'game_scope',ev,proof,md5(proof::text),'fixture','engine_lightning_lane',now()-interval '9 days');
 INSERT INTO fixture_live_proof VALUES('{table}',{number},proof);
END $h$;'''


def dealt_chair_sql(table, number, ready=True):
    hid = f"md5('history-{table}-{number}')::uuid"
    sh = f"md5('stack-{table}-{number}')::uuid"
    mid = f"md5('manifest-{table}-{number}')::uuid"
    scope = json.dumps({'asset': 'chips', 'game_union_id': UNION})
    req = json.dumps({'table_id': table, 'hand_number': number, 'stacks': [], 'hand_row': {'has_human': False, 'tournament_id': None}})
    status = 'ready' if ready else 'blocked'
    return f'''
DO $h$ DECLARE hid uuid:={hid}; sh uuid:={sh}; mid uuid:={mid}; req jsonb:=$j${req}$j$::jsonb; hash text;
 ev jsonb:=jsonb_build_object('status','{status}','basis_certified',{str(ready).lower()},'all_players_included',true);
BEGIN
 hash:=encode(extensions.digest(convert_to(req::text,'UTF8'),'sha256'),'hex');
 INSERT INTO public.tables VALUES('{table}',NULL) ON CONFLICT DO NOTHING;
 INSERT INTO public.hand_history VALUES(hid,'{table}',{number},false,false);
 INSERT INTO public.cash_hand_participant_manifests VALUES(mid,'{table}',{number},now(),'i',gen_random_uuid(),'[]',$s${scope}$s$,
   '[{{"user_id":"{H1}","is_horse":true}},{{"user_id":"{H2}","is_horse":true}}]','[]',true);
 INSERT INTO public.cash_hand_provenance_receipts(table_id,hand_number,hand_id,payload_hash,accepted_request,manifest_id,atomic_receipt,
   status,game_scope,participants,signed_external_net,rake,bbj,all_players_included,funding_provenance_complete,issues)
 VALUES('{table}',{number},hid,hash,req,mid,jsonb_build_object('stack_result',jsonb_build_object('hand_id',sh,'request','{{}}'::jsonb)),
   'captured',$s${scope}$s$,'[]',0,1,0,true,true,'[]');
 INSERT INTO public.settlement_idempotency_keys VALUES('{table}',sh,'succeeded',NULL,now(),jsonb_build_object('hand_id',sh,'request','{{}}'::jsonb));
 INSERT INTO public.union_pnl_cash_outcomes VALUES('{table}',{number},hid,NULL,now(),hash,$s${scope}$s$,ev);
 INSERT INTO fixture_evidence VALUES('{table}',{number},ev);
END $h$;'''


T = 'e5e2484a-b302-4159-ae5e-172fde70d62e'
CHAIR = '7c7faf59-0a20-4120-80a8-9b2dd09ba579'

with tempfile.TemporaryDirectory(prefix='lightning-retention-', dir=os.environ.get('TMPDIR')) as tmp:
    f = Path(tmp)

    def run(args, sql=None):
        p = subprocess.run([str(a) for a in args], input=sql, text=True, capture_output=True, timeout=60)
        if p.returncode:
            raise RuntimeError(p.stdout + p.stderr)
        return p.stdout.strip()

    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    run([PG / 'initdb', '-D', f / 'db', '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'])
    run([PG / 'pg_ctl', '-D', f / 'db', '-l', f / 'log', '-o', f"-h 127.0.0.1 -p {port} -k ''", '-w', 'start'])

    def q(sql):
        return run([PG / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', port, '-U', 'postgres', '-d', 'postgres'], sql)

    def ready(table, number):
        return q(f"SELECT smarter_private.horse_cash_retention_accounting_ready('{table}',{number});") == 't'

    try:
        q(SCHEMA)
        q((FIX / 'fn_union_pnl_cash_outcome_link.sql').read_text() + ';')
        q((FIX / 'horse_cash_retention_accounting_ready.sql').read_text() + ';\n'
          'REVOKE ALL ON FUNCTION smarter_private.horse_cash_retention_accounting_ready(uuid,bigint) FROM PUBLIC;')
        for name, digest in EXPECTED.items():
            schema = 'smarter_private' if name.startswith('horse') else 'public'
            assert q(f"SELECT md5(pg_get_functiondef('{schema}.{name}'::regproc));") == digest, name

        # Fixtures: number -> (builder, then a mutation that must keep the hand).
        q(lightning_hand_sql(T, 1001))                       # the defect: certified, never aged out
        keeps = {
            1002: "UPDATE fixture_live_proof SET proof=proof||'{\"note\":\"rows changed\"}' WHERE hand_number=1002;",
            1003: "DELETE FROM fixture_live_proof WHERE hand_number=1003;",
            1005: "DELETE FROM public.union_pnl_cash_outcome_link_resolutions WHERE hand_number=1005;",
            1006: "UPDATE public.union_pnl_cash_outcomes SET evidence=evidence||'{\"later\":true}' WHERE hand_number=1006;",
            1007: "UPDATE public.union_pnl_cash_outcome_link_resolutions SET roster_source='seat_inventory' WHERE hand_number=1007;",
            1008: "UPDATE public.union_pnl_cash_outcome_link_resolutions SET proof=jsonb_set(proof,'{status}','\"refused\"'), proof_md5=md5(jsonb_set(proof,'{status}','\"refused\"')::text) WHERE hand_number=1008;",
            1009: "UPDATE public.hand_history SET has_human=true WHERE hand_number=1009;",
            1010: "UPDATE public.hand_history SET reported=true WHERE hand_number=1010;",
            1011: f"INSERT INTO public.bbj_payouts VALUES('{T}',1011);",
            1012: "INSERT INTO public.hand_projection_outbox SELECT hand_id FROM public.cash_hand_provenance_receipts WHERE hand_number=1012;",
            1013: "INSERT INTO public.tournament_knockout_candidates SELECT hand_id,'pending' FROM public.cash_hand_provenance_receipts WHERE hand_number=1013;",
            1014: f"INSERT INTO fixture_f06 VALUES('{T}',1014,'cards');",
            1015: f"INSERT INTO fixture_f06 VALUES('{T}',1015,'movement');",
            1016: "UPDATE public.settlement_idempotency_keys k SET status='pending' FROM public.cash_hand_provenance_receipts p WHERE p.hand_number=1016 AND k.hand_id=(p.atomic_receipt#>>'{stack_result,hand_id}')::uuid;",
            1017: "UPDATE public.settlement_idempotency_keys k SET result=k.result-'request' FROM public.cash_hand_provenance_receipts p WHERE p.hand_number=1017 AND k.hand_id=(p.atomic_receipt#>>'{stack_result,hand_id}')::uuid;",
            1018: "UPDATE public.lightning_hand SET voided_at=now() WHERE hand_number=1018;",
            1019: "UPDATE public.lightning_hand SET hand_history_id=gen_random_uuid() WHERE hand_number=1019;",
            1020: "UPDATE public.cash_hand_provenance_receipts SET accepted_request=jsonb_set(accepted_request,'{hand_row,has_human}','true') WHERE hand_number=1020;",
            1021: "UPDATE public.cash_hand_provenance_receipts SET issues='[\"game_asset_or_union_scope_unproven\"]' WHERE hand_number=1021;",
            1022: "DELETE FROM public.lightning_hand WHERE hand_number=1022;",
            1023: "INSERT INTO smarter_private.horse_settlement_key_certificates SELECT p.table_id,(p.atomic_receipt#>>'{stack_result,hand_id}')::uuid,p.hand_number,p.hand_id,NULL,NULL,NULL FROM public.cash_hand_provenance_receipts p WHERE p.hand_number=1023;",
        }
        for n, mutate in keeps.items():
            q(lightning_hand_sql(T, n))
            q(mutate)
        q(lightning_hand_sql(T, 1004, earning=UNION))        # booked to the union: weekly reader reads its history
        q(dealt_chair_sql(CHAIR, 2001, ready=True))
        q(dealt_chair_sql(CHAIR, 2002, ready=False))
        q("INSERT INTO public.tables VALUES('00000000-0000-4000-8000-000000000008', gen_random_uuid());")

        all_numbers = [1001, 1004, *keeps]
        before = {n: ready(T, n) for n in all_numbers}
        chair_before = (ready(CHAIR, 2001), ready(CHAIR, 2002))
        owner_before = (q("SELECT smarter_private.horse_cash_retention_accounting_ready(NULL,NULL);"),
                        q("SELECT smarter_private.horse_cash_retention_accounting_ready('00000000-0000-4000-8000-000000000008',1);"))
        # RED: the certified Lightning hand is refused by the captured gate.
        assert before[1001] is False, 'the captured gate already admits a pool-certified Lightning hand'
        assert not any(before.values()), before
        assert chair_before == (True, False), chair_before

        snapshot = lambda: q("SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) FROM (SELECT to_jsonb(x)::text t FROM public.cash_hand_provenance_receipts x "
                             "UNION ALL SELECT to_jsonb(x)::text FROM public.union_pnl_cash_outcome_link_resolutions x "
                             "UNION ALL SELECT to_jsonb(x)::text FROM public.union_pnl_cash_outcomes x "
                             "UNION ALL SELECT to_jsonb(x)::text FROM public.settlement_idempotency_keys x "
                             "UNION ALL SELECT to_jsonb(x)::text FROM public.hand_history x) s;")
        rows_before = snapshot()

        q(MIGRATION.read_text())

        # Applying it twice is refused by its own pre-image guard, never half-applied.
        try:
            q(MIGRATION.read_text())
            raise AssertionError('second application was not refused')
        except RuntimeError as e:
            assert 'lightning_retention_gate_preimage_changed' in str(e), e

        after = {n: ready(T, n) for n in all_numbers}
        # GREEN: the defect is gone.
        assert after[1001] is True, 'a pool-certified horse-only Lightning hand still never ages out'
        # Every other Lightning shape keeps its hand.
        kept = {n: v for n, v in after.items() if n != 1001}
        assert not any(kept.values()), {n: v for n, v in kept.items() if v}
        # The dealt-chair path and the receipt-less owners answer exactly as before.
        assert (ready(CHAIR, 2001), ready(CHAIR, 2002)) == chair_before
        assert (q("SELECT smarter_private.horse_cash_retention_accounting_ready(NULL,NULL);"),
                q("SELECT smarter_private.horse_cash_retention_accounting_ready('00000000-0000-4000-8000-000000000008',1);")) == owner_before
        # The migration reads; it writes no accounting, settlement or history row.
        assert snapshot() == rows_before
        # Authority: owned by postgres, definer, executable by nobody else.
        for fn in ('horse_cash_retention_accounting_ready', 'horse_lightning_retention_accounting_ready'):
            for role in ('anon', 'authenticated', 'service_role'):
                assert q(f"SELECT has_function_privilege('{role}','smarter_private.{fn}(uuid,bigint)','EXECUTE');") == 'f', (fn, role)
        print(json.dumps({'passed': True, 'postgres': q('SHOW server_version_num;'),
                          'post_images': {n: q(f"SELECT md5(pg_get_functiondef('smarter_private.{n}(uuid,bigint)'::regprocedure));")
                                          for n in ('horse_cash_retention_accounting_ready', 'horse_lightning_retention_accounting_ready')}}))
    finally:
        run([PG / 'pg_ctl', '-D', f / 'db', '-m', 'fast', '-w', 'stop'])
