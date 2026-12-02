-- @live-proof: (SELECT count(*)=1 FROM smarter_private.hand_submission_source_corrections WHERE submission_id='071d2885-11aa-4cae-bd08-7b4c61e23357' AND proof->>'proof_version'='20261202003510')
-- 20261202003510_promo_integrity_stranded_cash_hand_settles_once.sql
--
-- WHAT WAS WRONG (CA-5275F332 / BUG-F2097553, 2026-12-01)
--
-- Cash table 37dc02e9-fc0d-4888-bee2-7e0bc372a10d (NLH 0.05/0.10 Classic Main 2)
-- hand #61654815 (submission 071d2885-11aa-4cae-bd08-7b4c61e23357) was refused
-- at 20:32 UTC by fn_ca_promo_integrity_accept_hand with
-- held_original_hand_participant_missing: seat 2 (9e5d90d4-efff-49e8-a93e-29d755eed6ca)
-- held 4.46 under integrity case b1778b11-4b6a-457c-bf5c-75d4e418086a at this
-- table but was not dealt into hand #61654815.
-- The original generation exhausted its replay, and the successor generation
-- spent the hand's ONE financial claim through fn_ca_resume_hand_submission
-- while the non-participant bug was live, so every start since reads
-- successor_financial_claim_spent and the table is held (nine seated players,
-- including Slimmons with 16.27, with no dealer and unable to leave).
--
-- WHAT THIS CHANGES
--
-- Recovery through the existing operator-only door (same pattern as
-- 20261121142714, admitted automatically by ANY_CERTIFIED_CASH_CORRECTION_V1
-- from 20261121185031):
--   1. smarter_private.promo_integrity_nonparticipant_source_correction_proof
--      proves the cause from the hand's own rows against the pinned submission
--      (request, handoff and result digests): the refusal is exactly
--      held_original_hand_participant_missing, the handoff is from the original
--      generation, the open snapshot is the hand's own, every original seat is
--      still seated with stack_before, nothing is recorded for the hand, and
--      the root fix (20261202003500) is live in fn_ca_promo_integrity_accept_hand.
--   2. The proof dispatcher falls back to it after the existing proofs.
--   3. The hand is certified through certify_original_hand_source_correction.
--      It credits nothing: the engine's own resume settles hand #61654815 once
--      through fn_ca_commit_hand_settlement with its original request.
--
-- MEASURED (read-only, 2026-12-02 00:28 UTC): exactly this submission carries
-- the refusal; no correction, claim, failure, disposal, outbox, permit,
-- settlement key or later hand; 8 of 8 original seats at stack_before; 1 open
-- snapshot.
--
-- One transaction (club-arena CLAUDE.md production DDL policy).

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';
SET LOCAL search_path = public;

DO $guard$DECLARE v_recorded boolean:=false;BEGIN
 IF current_user NOT IN ('postgres','supabase_admin') OR session_user NOT IN ('postgres','supabase_admin') OR NULLIF(current_setting('request.jwt.claims',true),'') IS NOT NULL THEN RAISE EXCEPTION 'promo_integrity_nonparticipant_operator_refused' USING ERRCODE='42501';END IF;
 IF COALESCE(public.fn_platform_frozen(),false) IS TRUE OR public.fn_active_maintenance_release_boundary() IS NOT NULL THEN RAISE EXCEPTION 'promo_integrity_nonparticipant_freeze_refused';END IF;
 IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
  EXECUTE 'SELECT EXISTS(SELECT 1 FROM supabase_migrations.schema_migrations WHERE version=''20261202003510'')' INTO v_recorded;
  IF v_recorded THEN RAISE EXCEPTION 'promo_integrity_nonparticipant_history_replay';END IF;
 END IF;
 IF position('jsonb_array_elements(p_stacks) el WHERE (el->>''user_id'')::uuid=c.user_id' IN (SELECT pg_get_functiondef(f.oid) FROM pg_proc f WHERE f.oid='public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure))=0 THEN RAISE EXCEPTION 'promo_integrity_nonparticipant_fix_missing';END IF;
 IF to_regprocedure('smarter_private.promo_integrity_nonparticipant_source_correction_proof(uuid)') IS NOT NULL THEN RAISE EXCEPTION 'promo_integrity_nonparticipant_proof_exists';END IF;
END $guard$;

CREATE OR REPLACE FUNCTION smarter_private.promo_integrity_nonparticipant_source_correction_proof(e uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE x record;s smarter_private.hand_submissions;h smarter_private.hand_submission_handoffs;z smarter_private.hand_submission_handoff_results;stack_hand uuid;
BEGIN
 -- THE PROMO INTEGRITY NON-PARTICIPANT REFUSAL, PROVED FROM THE HAND'S OWN ROWS (2026-12-02).
 SELECT * INTO x FROM(VALUES
('071d2885-11aa-4cae-bd08-7b4c61e23357'::uuid,'37dc02e9-fc0d-4888-bee2-7e0bc372a10d'::uuid,61654815::bigint,'8e62c65460ddc87356aadb6a06952d68b8331becb2b6fc0eee85095ef059888f','34cd89ff4869b5cec6ccc64c47805869','747650cf38876b9fd2577f0a2c3e7c4e','f4709776881129e5cc30b14b4ba51ddb')
 )v(submission_id,table_id,hand_number,request_sha,request_md5,handoff_md5,result_md5) WHERE submission_id=e;
 IF NOT FOUND THEN RETURN NULL;END IF;
 SELECT * INTO s FROM smarter_private.hand_submissions WHERE submission_id=e;
 SELECT * INTO h FROM smarter_private.hand_submission_handoffs WHERE submission_id=e;
 SELECT * INTO z FROM smarter_private.hand_submission_handoff_results WHERE submission_id=e;
 IF s.submission_id IS NULL OR h.submission_id IS NULL OR z.submission_id IS NULL THEN RETURN NULL;END IF;
 stack_hand:=md5('ca-hand:'||s.table_id::text||':'||s.hand_number::text||CASE WHEN coalesce(s.request->>'p_ref','')='' THEN '' ELSE ':'||(s.request->>'p_ref') END)::uuid;
 IF s.table_id IS DISTINCT FROM x.table_id OR s.hand_number IS DISTINCT FROM x.hand_number
 OR s.request_hash IS DISTINCT FROM x.request_sha OR encode(sha256(convert_to(s.request::text,'UTF8')),'hex') IS DISTINCT FROM s.request_hash
 OR md5(s.request::text) IS DISTINCT FROM x.request_md5
 OR md5(to_jsonb(h)::text) IS DISTINCT FROM x.handoff_md5 OR md5(to_jsonb(z)::text) IS DISTINCT FROM x.result_md5
 OR h.original_generation IS DISTINCT FROM s.lease_generation OR h.request_hash IS DISTINCT FROM s.request_hash
 OR z.result->>'reason' IS DISTINCT FROM 'successor_authority_refused' OR z.result->>'sqlstate' IS DISTINCT FROM 'P0001'
 OR z.result->>'error' IS DISTINCT FROM 'held_original_hand_participant_missing'
 OR z.result->'success' IS DISTINCT FROM 'false'::jsonb OR z.result->'atomic_hand_commit' IS DISTINCT FROM 'false'::jsonb
 OR NOT EXISTS(SELECT FROM public.tables t WHERE t.id=s.table_id AND t.tournament_id IS NULL AND NOT COALESCE(t.is_deleted,false))
 OR (SELECT count(*) FROM public.hand_state_snapshots a WHERE a.table_id=s.table_id AND a.hand_number=s.hand_number AND NOT a.is_complete) IS DISTINCT FROM 1::bigint
 OR jsonb_typeof(s.request->'p_stacks') IS DISTINCT FROM 'array' OR jsonb_array_length(s.request->'p_stacks')=0
 -- Every original seat is still seated with the stack the hand dealt from.
 OR EXISTS(SELECT FROM jsonb_array_elements(s.request->'p_stacks') o(value) WHERE NOT EXISTS(
  SELECT FROM public.table_seats t WHERE t.table_id=s.table_id AND t.id=(o.value->>'seat_id')::uuid
   AND t.user_id=(o.value->>'user_id')::uuid AND t.joined_at=(o.value->>'seat_joined_at')::timestamptz AND t.left_at IS NULL
   AND t.stack=(o.value->>'stack_before')::numeric))
 -- The root cause fix (20261202003500) is live in fn_ca_promo_integrity_accept_hand.
 OR position('jsonb_array_elements(p_stacks) el WHERE (el->>''user_id'')::uuid=c.user_id' IN (SELECT pg_get_functiondef(f.oid) FROM pg_proc f WHERE f.oid='public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure))=0
 OR EXISTS(SELECT FROM public.settlement_idempotency_keys c WHERE c.table_id=s.table_id AND c.hand_id=stack_hand)
 OR EXISTS(SELECT FROM public.ca_settlements c WHERE c.settlement_type='hand_stacks' AND c.external_ref=s.table_id::text||':'||stack_hand::text)
 OR EXISTS(SELECT FROM smarter_private.hand_submission_failures f WHERE f.submission_id=e)
 OR EXISTS(SELECT FROM smarter_private.hand_submission_correction_claims c WHERE c.submission_id=e)
 OR EXISTS(SELECT FROM smarter_private.hand_submission_disposals d WHERE d.submission_id=e OR (d.table_id=s.table_id AND d.hand_number=s.hand_number))
 OR EXISTS(SELECT FROM public.hand_atomic_commits c WHERE c.table_id=s.table_id AND c.hand_number>=s.hand_number)
 OR EXISTS(SELECT FROM public.hand_history c WHERE c.table_id=s.table_id AND c.hand_number>=s.hand_number)
 OR EXISTS(SELECT FROM smarter_private.f06_hand_permits c WHERE c.table_id=s.table_id AND c.hand_number>=s.hand_number)
 OR EXISTS(SELECT FROM public.hand_projection_outbox c WHERE c.hand_id=e)
 THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('submission_id',e,'table_id',s.table_id,'hand_number',s.hand_number,'request_hash',s.request_hash,
 'request_md5',x.request_md5,'handoff_md5',x.handoff_md5,'result_md5',x.result_md5,'original_generation',s.lease_generation,
 'scope','cash','source_cause','promo_integrity_nonparticipant_held_seat',
 'source_version','20261202003500','proof_version','20261202003510');
END $function$
;
REVOKE ALL ON FUNCTION smarter_private.promo_integrity_nonparticipant_source_correction_proof(uuid) FROM PUBLIC;

DO $install$
DECLARE
 o_d text:=$anchor$ RETURN smarter_private.feeder_promo_position_source_correction_proof(e);
$anchor$;
 n_d text:=$anchor$ proof:=smarter_private.feeder_promo_position_source_correction_proof(e);
 IF proof IS NOT NULL THEN RETURN proof;END IF;
 -- The cash hand stranded by a non-participant integrity custody row (2026-12-02).
 RETURN smarter_private.promo_integrity_nonparticipant_source_correction_proof(e);
$anchor$;
 sig_d constant regprocedure:='smarter_private.original_hand_source_correction_proof(uuid)'::regprocedure;
 d text; before jsonb;
BEGIN
 d:=pg_get_functiondef(sig_d);
 IF md5(d)<>'455ef9e547c87cda70c1e29a21b64eef' THEN RAISE EXCEPTION 'promo_integrity_nonparticipant_dispatcher_preimage_refused: %',md5(d);END IF;
 IF (length(d)-length(replace(d,o_d,'')))/length(o_d)<>1 THEN RAISE EXCEPTION 'promo_integrity_nonparticipant_dispatcher_anchor_refused';END IF;
 SELECT jsonb_build_array(pg_get_userbyid(p.proowner),p.prosecdef,p.provolatile,p.proacl::text,p.proconfig) INTO before FROM pg_proc p WHERE p.oid=sig_d;
 EXECUTE replace(d,o_d,n_d);
 d:=pg_get_functiondef(sig_d);
 IF (length(d)-length(replace(d,'smarter_private.promo_integrity_nonparticipant_source_correction_proof(e)','')))/length('smarter_private.promo_integrity_nonparticipant_source_correction_proof(e)')<>1
 OR (length(d)-length(replace(d,'smarter_private.feeder_promo_position_source_correction_proof(e)','')))/length('smarter_private.feeder_promo_position_source_correction_proof(e)')<>1
 THEN RAISE EXCEPTION 'promo_integrity_nonparticipant_dispatcher_postimage_refused';END IF;
 IF (SELECT jsonb_build_array(pg_get_userbyid(p.proowner),p.prosecdef,p.provolatile,p.proacl::text,p.proconfig) FROM pg_proc p WHERE p.oid=sig_d) IS DISTINCT FROM before THEN RAISE EXCEPTION 'promo_integrity_nonparticipant_dispatcher_security_refused';END IF;
END $install$;

-- @probe-for: smarter_private.promo_integrity_nonparticipant_source_correction_proof
-- @probe-for: smarter_private.original_hand_source_correction_proof
DO $probe$
DECLARE p jsonb;
BEGIN
 p:=smarter_private.promo_integrity_nonparticipant_source_correction_proof(gen_random_uuid());
 IF p IS NOT NULL THEN RAISE EXCEPTION 'probe_unexpected_match'; END IF;
 p:=smarter_private.original_hand_source_correction_proof(gen_random_uuid());
 IF p IS NOT NULL THEN RAISE EXCEPTION 'probe_unexpected_dispatch'; END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $certify$
DECLARE e constant uuid:='071d2885-11aa-4cae-bd08-7b4c61e23357'; c jsonb;
BEGIN
 -- On a schema-only rehearsal database (no production hand_submissions rows),
 -- prove that the proof function and dispatcher return cleanly and skip live
 -- row certification. On production, the pinned row MUST exist and certify.
 IF NOT EXISTS(SELECT 1 FROM smarter_private.hand_submissions) THEN
  IF smarter_private.original_hand_source_correction_proof(e) IS NOT NULL THEN
   RAISE EXCEPTION 'promo_integrity_nonparticipant_empty_rehearsal_unexpected_proof';
  END IF;
  RETURN;
 END IF;
 IF smarter_private.promo_integrity_nonparticipant_source_correction_proof(e) IS NULL THEN RAISE EXCEPTION 'promo_integrity_nonparticipant_proof_refused: %',e;END IF;
 IF smarter_private.original_hand_source_correction_proof(e)->>'proof_version' IS DISTINCT FROM '20261202003510' THEN RAISE EXCEPTION 'promo_integrity_nonparticipant_dispatch_refused: %',e;END IF;
 c:=smarter_private.certify_original_hand_source_correction(e);
 IF c->>'certified' IS DISTINCT FROM 'true' OR c->>'financial_payment' IS DISTINCT FROM 'false'
 OR c->'proof'->>'source_cause' IS DISTINCT FROM 'promo_integrity_nonparticipant_held_seat' THEN RAISE EXCEPTION 'promo_integrity_nonparticipant_certify_refused: %',c;END IF;
 IF (SELECT count(*) FROM smarter_private.hand_submission_source_corrections WHERE submission_id=e)<>1 THEN RAISE EXCEPTION 'promo_integrity_nonparticipant_certified_count';END IF;
 IF EXISTS(SELECT FROM smarter_private.hand_submission_correction_claims WHERE submission_id=e) THEN RAISE EXCEPTION 'promo_integrity_nonparticipant_claimed_early';END IF;
END $certify$;

COMMIT;
