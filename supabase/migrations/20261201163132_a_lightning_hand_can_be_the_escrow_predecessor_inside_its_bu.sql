-- 20261201163132_a_lightning_hand_can_be_the_escrow_predecessor_inside_its_bu.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A SIGNED LIGHTNING HAND CAN BE THE PENDING-ESCROW PREDECESSOR (RE-LAND)
--
-- RE-LAND OF 20261201122520 (#12474, reverted). The applier refused it at
-- 16:20 UTC 2026-12-01 (57014 after 11.6 s): its Lightning lookup scanned
-- every receipt of the table since the chair joined, with a NOT EXISTS per
-- candidate, and the in-migration re-proof of the 12 existing certificates ran
-- past the 10 s statement budget. The lookup now reads only Lightning-shaped
-- receipts AFTER the occupancy predecessor the proof already found (an index
-- range on table_id, hand_number), by jsonb containment. Measured on
-- production in a pg_temp copy: 10 certificates re-proved in 747 ms, the
-- target hand proved in 97 ms; the proof text is identical to the refused
-- version's (proof md5 8c53a782.., original sha256 31ed7336..).
--
-- Reliability incidents 59818085 (weekly_pnl_precertify) and bbe8983c
-- (union_accounting_scheduler, 95 firings): the union book for the week
-- 2026-11-23..2026-11-30 (fade0000) is held by ONE hand, table 85c580c7
-- #61255040 (2026-11-28 16:58:47 UTC), reported as
-- accepted_cash_basis_incomplete.
--
-- READ FROM ROWS. Horse 13f916ec busted in Lightning hand #61254999 (stack
-- 400 -> 0, accepted 16:58:17.823). A pending 400 rebuy (3d3ff85b) and a
-- direct 400 add-on (a5e4559a, 16:58:19.659) then both reached the chair; the
-- pending one was refunded in full after the hand (applied 0, refunded 400,
-- 16:58:47.860). The hand was dealt from 400 = 0 + 400 and is honest.
-- The original pending-escrow proof (fn_union_pnl_prove_posthand_escrow) is
-- the sanctioned owner of exactly this shape, but it refused with
-- original_direct_prehand_event_chain_required:
--   smarter_private.original_cash_hand_predecessor finds a predecessor only by
--   participants @> {occupancy_id}. A Lightning receipt (manifest_id NULL)
--   names the chair by user_id, seat_id and seat_joined_at and carries no
--   occupancy_id, so #61254992 and #61254999 were skipped. The proof fell back
--   to the 16:56:48 buy-in (400) as the opening and then walked the direct
--   add-on's seat event (before 0.00) against 406.00, across the two
--   Lightning hands the chair had played. No predecessor, no proof.
--
-- THE FIX. The proof first looks for the nearest signed hand of this chair in
-- the Lightning shape (same user, seat_id and seat_joined_at, no
-- occupancy_id, no manifest, and no later occupancy-shaped hand of the
-- occupancy before this one). Such a predecessor is accepted ONLY through its
-- own immutable Lightning record (union_pnl_cash_outcome_link_resolutions,
-- roster_source lightning_pool, written by fn_lightning_record_original_pnl):
-- ready, certified, all players, same game scope, the chair's earning club
-- equal to the one this proof derives, and its recorded stack delta equal to
-- the signed stack change. Its signed request and native stack result must
-- carry the chair at exactly that stack, and no seat move may intervene.
-- Every other path of the proof is byte-for-byte unchanged.
--
-- PROVED BEFORE WRITING (2026-12-01, production, session-local pg_temp copy of
-- the edited body, nothing persisted):
--   * #61255040 -> proven, resolution original_unplayed_pending_escrow_
--     completed_after_signed_hand, baseline signed_original_lightning_
--     predecessor #61254999 stack 0, direct chain [155914991] +400, pending
--     3d3ff85b applied 0 refunded 400 on refund leg 4d45a83d.
--   * all 12 existing posthand_escrow_certificates hands: identical proof text
--     before and after (10 proven, 2 refused, unchanged).
--   * every uncertified blocked pending-escrow outcome of the last 35 days:
--     only #61255040 changes (refused -> proven).
--
-- THE CERTIFICATE. The sanctioned immutable writer
-- fn_union_pnl_certify_posthand_escrow then records this one hand with the
-- exact proof and original snapshot computed above. No balance, outcome,
-- payout, ledger row or invoice is written; the weekly close reads the
-- certificate on its next ordinary tick.
--
-- PREVENTION of the double funding itself is 20261130134439 (PR 12452).
--
-- @rehearsal-schema-only-exempt: certifies one live hand and re-proves the 12 live escrow certificates; an empty schema has neither row
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_union_pnl_prove_posthand_escrow(uuid,bigint)'::regprocedure)) = '02713a367588a475f5ec1dbaca1f4392' AND EXISTS(SELECT 1 FROM smarter_private.posthand_escrow_certificates c WHERE c.table_id='85c580c7-d099-45b0-8b35-aa94aecc155d' AND c.hand_number=61255040 AND c.original_sha256='31ed7336044bd69a1e50681ef2ebb9d161c33e37090f918a277bcdbe76247a08' AND md5((c.original->'proof')::text)='8c53a782cb7c8730ef3e626dd1c83308'))

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';
SET LOCAL timezone = 'UTC';

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_union_pnl_prove_posthand_escrow(uuid,bigint)'::regprocedure);
  v_old text[] := ARRAY[$o0$direct_group record;prehand_stack numeric;direct_before numeric;prehand_events jsonb;direct_event_ids bigint[];$o0$,
$o1$(part->>'occupancy_id')::uuid)pr;
    IF FOUND THEN
$o1$];
  v_new text[] := ARRAY[$n0$direct_group record;prehand_stack numeric;direct_before numeric;prehand_events jsonb;direct_event_ids bigint[];
   occ_prev boolean;lightning_prev boolean;lightning_proof jsonb;lprev cash_hand_provenance_receipts;$n0$,
$n1$(part->>'occupancy_id')::uuid)pr;
    -- A SIGNED LIGHTNING HAND CAN BE THE PREDECESSOR (20261201). A Lightning
    -- receipt names its chair by user, seat and seat_joined_at and carries no
    -- occupancy_id or manifest, so the occupancy lookup above cannot see it
    -- and the opening fell back to the buy-in across the Lightning hands the
    -- chair played (85c580c7 #61255040, 2026-11-28). The nearest signed hand
    -- of the chair, in either shape, is the predecessor: only Lightning-shaped
    -- receipts AFTER the occupancy predecessor are read (an index range on
    -- table_id and hand_number), and one is accepted only through its own
    -- immutable Lightning record, never a re-derivation.
    occ_prev:=FOUND;
    SELECT lp.*INTO lprev FROM cash_hand_provenance_receipts lp
     WHERE lp.table_id=p_table AND lp.hand_number<p_number
      AND lp.hand_number>CASE WHEN occ_prev THEN prev.hand_number ELSE -1 END
      AND lp.accepted_at>=(part->>'seat_joined_at')::timestamptz AND lp.manifest_id IS NULL
      AND lp.participants@>jsonb_build_array(jsonb_build_object('user_id',affected::text,'seat_id',part->>'seat_id'))
      AND EXISTS(SELECT 1 FROM jsonb_array_elements(lp.participants)x WHERE x->>'user_id'=affected::text
       AND x->>'seat_id'=part->>'seat_id'AND(x->>'seat_joined_at')::timestamptz=(part->>'seat_joined_at')::timestamptz
       AND NOT x?'occupancy_id')
     ORDER BY lp.hand_number DESC LIMIT 1;
    lightning_prev:=FOUND;
    IF lightning_prev THEN
     prev:=lprev;
     SELECT x INTO STRICT prior_part FROM jsonb_array_elements(prev.participants)x
      WHERE x->>'user_id'=affected::text AND x->>'seat_id'=part->>'seat_id'
       AND(x->>'seat_joined_at')::timestamptz=(part->>'seat_joined_at')::timestamptz;
     SELECT r.proof INTO lightning_proof FROM union_pnl_cash_outcome_link_resolutions r
      JOIN union_pnl_cash_outcomes old ON old.table_id=r.table_id AND old.hand_number=r.hand_number
      WHERE r.table_id=p_table AND r.hand_number=prev.hand_number AND r.roster_source='lightning_pool'
       AND r.hand_id=prev.hand_id AND old.hand_id=prev.hand_id AND old.payload_hash=prev.payload_hash
       AND r.outcome_payload_hash=old.payload_hash AND r.outcome_evidence_md5=md5(old.evidence::text)
       AND r.proof_md5=md5(r.proof::text) AND r.game_scope=o.game_scope AND r.evidence=r.proof->'evidence';
     baseline:=fn_pnl_evidence_cents(prior_part->'stack');baseline_at:=prev.accepted_at;baseline_kind:='signed_original_lightning_predecessor';
     baseline_source:=jsonb_build_object('hand_number',prev.hand_number,'hand_id',prev.hand_id,'payload_hash',prev.payload_hash,'lightning_proof_md5',md5(lightning_proof::text));
     IF lightning_proof IS NULL OR baseline IS NULL OR baseline<0 OR baseline_at IS NULL OR NOT isfinite(baseline_at) OR baseline_at>=m.captured_at
      OR lightning_proof->>'status'IS DISTINCT FROM 'proven' OR lightning_proof->>'hand_id'IS DISTINCT FROM prev.hand_id::text
      OR lightning_proof#>>'{evidence,status}'IS DISTINCT FROM 'ready'
      OR lightning_proof#>'{evidence,basis_certified}'IS DISTINCT FROM 'true'::jsonb
      OR lightning_proof#>'{evidence,all_players_included}'IS DISTINCT FROM 'true'::jsonb
      OR lightning_proof#>'{evidence,game_scope}'IS DISTINCT FROM o.game_scope
      OR(SELECT count(*)FROM jsonb_array_elements(lightning_proof#>'{evidence,participants}')q WHERE q->>'user_id'=affected::text
       AND q->'ownership_certified'='true'::jsonb
       AND q->>'earning_club_id'=(SELECT x->>'earning_club_id'FROM jsonb_array_elements(proof_people)x WHERE x->>'user_id'=affected::text)
       AND fn_pnl_evidence_cents(q->'observed_stack_delta')=baseline-fn_pnl_evidence_cents(prior_part->'stack_before'))<>1
      OR NOT fn_cash_signed_retained_request_matches(p_table,prev.hand_number,prev.payload_hash,prev.accepted_request)
      OR prev.atomic_receipt->>'hand_id'IS DISTINCT FROM prev.hand_id::text
      OR prev.atomic_receipt->>'payload_hash'IS DISTINCT FROM prev.payload_hash
      OR prev.atomic_receipt#>'{stack_result,success}'IS DISTINCT FROM 'true'::jsonb
      OR prev.atomic_receipt#>'{stack_result,conservation_checked}'IS DISTINCT FROM 'true'::jsonb
      OR(SELECT count(*)FROM jsonb_array_elements(prev.accepted_request->'stacks')x WHERE x->>'user_id'=affected::text
       AND x->>'seat_id'=part->>'seat_id'AND(x->>'seat_joined_at')::timestamptz=(part->>'seat_joined_at')::timestamptz
       AND NOT x?'occupancy_id' AND fn_pnl_evidence_cents(x->'stack')=baseline)<>1
      OR(SELECT count(*)FROM jsonb_array_elements(prev.atomic_receipt#>'{stack_result,request,stacks}')x
       WHERE x->>'user_id'=affected::text AND x->>'seat_id'=part->>'seat_id'AND(x->>'seat_joined_at')::timestamptz=(part->>'seat_joined_at')::timestamptz
        AND fn_pnl_evidence_cents(x->'stack')=baseline)<>1
      OR EXISTS(SELECT 1 FROM cash_seat_move_receipts mv WHERE(mv.source_occupancy_id=(part->>'occupancy_id')::uuid OR mv.destination_occupancy_id=(part->>'occupancy_id')::uuid)
       AND mv.created_at>baseline_at AND mv.created_at<=m.captured_at) THEN
      RAISE EXCEPTION 'escrow_refused:signed_original_lightning_predecessor_required';END IF;
    ELSIF occ_prev THEN
$n1$];
  i integer; v_proven integer;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'bc53663008b4c64d21bd68d6e5418411' THEN
    RAISE EXCEPTION 'preimage of fn_union_pnl_prove_posthand_escrow changed: re-read before editing' USING ERRCODE = '55000';
  END IF;
  FOR i IN 1..array_length(v_old,1) LOOP
    IF (length(v_def) - length(replace(v_def, v_old[i], ''))) / length(v_old[i]) <> 1 THEN
      RAISE EXCEPTION 'fn_union_pnl_prove_posthand_escrow must hold edit % exactly once', i USING ERRCODE = '55000';
    END IF;
    v_def := replace(v_def, v_old[i], v_new[i]);
  END LOOP;
  EXECUTE v_def;
  -- Every existing certificate still proves its own recorded proof. On
  -- 2026-12-01, 10 of the 12 certificates proved and 2 were already refused
  -- before this edit (a pg_temp copy of this body gave identical text for all
  -- 12); exactly the same 10 must still prove, each to its recorded proof.
  SELECT count(*) INTO v_proven FROM smarter_private.posthand_escrow_certificates c
   WHERE md5(public.fn_union_pnl_prove_posthand_escrow(c.table_id,c.hand_number)::text) = md5((c.original->'proof')::text);
  IF v_proven IS DISTINCT FROM 10 OR (SELECT count(*) FROM smarter_private.posthand_escrow_certificates) IS DISTINCT FROM 12 THEN
    RAISE EXCEPTION 'existing posthand escrow certificates no longer prove as recorded (% of 10)', v_proven USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_union_pnl_prove_posthand_escrow(uuid,bigint)'::regprocedure)) IS DISTINCT FROM '02713a367588a475f5ec1dbaca1f4392' THEN
    RAISE EXCEPTION 'post-image of fn_union_pnl_prove_posthand_escrow is not the qualified body' USING ERRCODE = '55000';
  END IF;
END
$edit$;

-- @probe-for: public.fn_union_pnl_prove_posthand_escrow
DO $probe$
DECLARE v_r jsonb;
BEGIN
  -- Reaches the changed branch: the hand whose predecessor is a Lightning hand.
  v_r := public.fn_union_pnl_prove_posthand_escrow('85c580c7-d099-45b0-8b35-aa94aecc155d', 61255040);
  IF v_r->>'status' IS DISTINCT FROM 'proven'
     OR v_r#>>'{opening_baselines,0,baseline_kind}' IS DISTINCT FROM 'signed_original_lightning_predecessor' THEN
    RAISE EXCEPTION 'probe expected the lightning predecessor proof, got %', v_r USING ERRCODE = '55000';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $certify$
DECLARE s jsonb; r jsonb; o public.union_pnl_cash_outcomes; v_before jsonb; v_after jsonb;
BEGIN
  IF EXISTS(SELECT 1 FROM smarter_private.posthand_escrow_certificates WHERE table_id='85c580c7-d099-45b0-8b35-aa94aecc155d' AND hand_number=61255040) THEN
    RAISE EXCEPTION 'certificate for 85c580c7 #61255040 already exists: no replay' USING ERRCODE = '55000';
  END IF;
  SELECT jsonb_build_object('outcome',md5(to_jsonb(ou)::text),'provenance',md5(to_jsonb(p)::text),'manifest',md5(to_jsonb(m)::text),'atomic',md5(to_jsonb(a)::text))
    INTO STRICT v_before
    FROM public.union_pnl_cash_outcomes ou JOIN public.cash_hand_provenance_receipts p USING(table_id,hand_number)
    JOIN public.cash_hand_participant_manifests m ON m.id=p.manifest_id
    JOIN public.hand_atomic_commits a ON a.table_id=p.table_id AND a.hand_number=p.hand_number
   WHERE ou.table_id='85c580c7-d099-45b0-8b35-aa94aecc155d' AND ou.hand_number=61255040;
  s := smarter_private.posthand_escrow_original_snapshot('85c580c7-d099-45b0-8b35-aa94aecc155d', 61255040);
  IF md5((s->'proof')::text) IS DISTINCT FROM '8c53a782cb7c8730ef3e626dd1c83308'
     OR encode(extensions.digest(convert_to(s::text,'UTF8'),'sha256'),'hex') IS DISTINCT FROM '31ed7336044bd69a1e50681ef2ebb9d161c33e37090f918a277bcdbe76247a08' THEN
    RAISE EXCEPTION 'expected immutable proof for 85c580c7 #61255040 changed' USING ERRCODE = '55000';
  END IF;
  r := public.fn_union_pnl_certify_posthand_escrow('85c580c7-d099-45b0-8b35-aa94aecc155d', 61255040, '8c53a782cb7c8730ef3e626dd1c83308', '31ed7336044bd69a1e50681ef2ebb9d161c33e37090f918a277bcdbe76247a08');
  IF r->>'status' IS DISTINCT FROM 'certified' OR r->>'original_sha256' IS DISTINCT FROM '31ed7336044bd69a1e50681ef2ebb9d161c33e37090f918a277bcdbe76247a08' THEN
    RAISE EXCEPTION 'posthand escrow writer refused 85c580c7 #61255040: %', r USING ERRCODE = '55000';
  END IF;
  SELECT * INTO STRICT o FROM public.union_pnl_cash_outcomes WHERE table_id='85c580c7-d099-45b0-8b35-aa94aecc155d' AND hand_number=61255040;
  IF public.fn_union_pnl_cash_outcome_accepted(o) IS DISTINCT FROM true
     OR public.fn_pnl_cash_hand_evidence('85c580c7-d099-45b0-8b35-aa94aecc155d', 61255040)->>'status' IS DISTINCT FROM 'ready' THEN
    RAISE EXCEPTION 'unchanged consumers do not accept the certified hand' USING ERRCODE = '55000';
  END IF;
  SELECT jsonb_build_object('outcome',md5(to_jsonb(ou)::text),'provenance',md5(to_jsonb(p)::text),'manifest',md5(to_jsonb(m)::text),'atomic',md5(to_jsonb(a)::text))
    INTO STRICT v_after
    FROM public.union_pnl_cash_outcomes ou JOIN public.cash_hand_provenance_receipts p USING(table_id,hand_number)
    JOIN public.cash_hand_participant_manifests m ON m.id=p.manifest_id
    JOIN public.hand_atomic_commits a ON a.table_id=p.table_id AND a.hand_number=p.hand_number
   WHERE ou.table_id='85c580c7-d099-45b0-8b35-aa94aecc155d' AND ou.hand_number=61255040;
  IF v_before IS DISTINCT FROM v_after THEN
    RAISE EXCEPTION 'original financial rows changed while certifying' USING ERRCODE = '55000';
  END IF;
END
$certify$;

COMMIT;
