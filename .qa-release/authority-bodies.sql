CREATE OR REPLACE FUNCTION public.fn_active_maintenance_release_boundary()
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  c_required_steps CONSTANT text[] := ARRAY[
    'sit_out_at','hold_expires_at','addon_period_ends_at','reversible_until',
    'reveal_deadline_at','rebuy_prompt_until','bomb_pot_next_due_at',
    'cash_stay_last_tick_at','cash_rejoin_expires_at','level_started_at',
    'cluster_break_eligible_since','cluster_move_expires_at',
    'reconnect_presence','reconnect_snapshots'
  ];
  v_request_role text := NULLIF(btrim(COALESCE(auth.role(), '')), '');
  v_trusted_database_actor boolean;
  v_release_target timestamptz;
BEGIN
  -- supabase_auth_admin added 2026-09-10: it is GoTrue's own database role
  -- (the signup triggers run as it), never a browser. Without it every signup
  -- wallet trigger raised 42501 here (signup_errors id 9318).
  SELECT session_user IN ('postgres', 'supabase_admin', 'service_role', 'supabase_auth_admin')
         OR COALESCE(r.rolsuper, false)
         -- Supabase CLI session roles may SET ROLE postgres. Trust that
         -- catalog privilege, never a login-name prefix or a JWT workaround.
         OR pg_catalog.pg_has_role(session_user, 'postgres', 'SET')
    INTO v_trusted_database_actor
    FROM (SELECT session_user AS role_name) s
    LEFT JOIN pg_catalog.pg_roles r ON r.rolname = s.role_name;

  IF v_request_role IS NOT NULL
     AND v_request_role NOT IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'MAINTENANCE_RELEASE_CERTIFICATE_CALLER_REFUSED'
      USING ERRCODE = '42501';
  END IF;
  IF v_request_role IS NULL AND NOT COALESCE(v_trusted_database_actor, false) THEN
    RAISE EXCEPTION 'MAINTENANCE_RELEASE_CERTIFICATE_CALLER_REQUIRED'
      USING ERRCODE = '42501';
  END IF;

  -- PERF (2026-09-10, swarm A): OFFSET 0 is an optimisation fence. Without it
  -- the planner evaluated `shifted ?& c_required_steps` first on every row of
  -- engine_maintenance_thaws (167 rows, 0 of them contract_version 3) on every
  -- money write that reaches fn_platform_frozen: 229 us -> 32 us per call.
  -- Same four quals, same max(); the jsonb quals now only see rows that already
  -- passed contract_version = 3 AND release_target_at > clock_timestamp().
  SELECT max(t.release_target_at) INTO v_release_target
    FROM (SELECT t.release_target_at, t.shifted
            FROM public.engine_maintenance_thaws t
           WHERE t.contract_version = 3
             AND t.release_target_at > clock_timestamp()
          OFFSET 0) t
   WHERE COALESCE((t.shifted->>'complete')::boolean, false)
     AND t.shifted ?& c_required_steps;
  RETURN v_release_target;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_platform_frozen()
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
           SELECT 1
             FROM public.engine_maintenance_break b
            WHERE b.enforce_freeze
              AND b.announced_at < clock_timestamp() + INTERVAL '30 seconds'
              AND (
                (
                  b.phase = 'last_hand'
                  AND b.break_started_at IS NULL
                  AND b.break_ends_at IS NULL
                  AND b.announced_at + INTERVAL '2 minutes' <= clock_timestamp()
                )
                OR (
                  b.phase = 'counting_down'
                  AND b.break_started_at IS NOT NULL
                  AND b.break_ends_at IS NOT NULL
                  AND b.break_started_at >= b.announced_at
                  AND b.break_ends_at > b.break_started_at
                  AND b.break_ends_at < b.announced_at + INTERVAL '15 minutes'
                )
              )
         )
         OR COALESCE(
           public.fn_active_maintenance_release_boundary() > clock_timestamp(),
           false
         );
$function$;

CREATE OR REPLACE FUNCTION smarter_private.f06_authority(t uuid, g uuid, take_lock boolean DEFAULT true)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' OR current_setting('app.smarter_data_actor',true) IS DISTINCT FROM 'tournament-manager'
 OR NULLIF(current_setting('app.smarter_tournament_id',true),'')::uuid IS DISTINCT FROM t
 OR NULLIF(current_setting('app.smarter_tournament_lease_generation',true),'')::uuid IS DISTINCT FROM g OR t IS NULL OR g IS NULL THEN
 RAISE EXCEPTION 'F06_PROTOCOL2_REQUIRED' USING ERRCODE='42501'; END IF;
 IF take_lock THEN
 PERFORM 1 FROM public.engine_tournament_leases WHERE tournament_id=t AND protocol_version=2 AND lease_generation=g
 AND heartbeat_at>=clock_timestamp()-interval '30 seconds' FOR KEY SHARE;
 ELSE
 PERFORM 1 FROM public.engine_tournament_leases WHERE tournament_id=t AND protocol_version=2 AND lease_generation=g
 AND heartbeat_at>=clock_timestamp()-interval '30 seconds';
 END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'F06_LEASE_FENCED' USING ERRCODE='42501'; END IF;
END $function$;

CREATE OR REPLACE FUNCTION smarter_private.tournament_rebuy_lane_held(p_tournament_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_marker text := current_setting('ca.tournament_rebuy_lane', true);
  v_t bigint;
  v_r bigint;
BEGIN
  /* THE PROOF THAT A REBUY HOLDS ITS SHARED LANE (20261118191946). The marker
     public.fn_ca_share_tournament_lane_for_rebuy sets is transaction-local and
     names the event, the player and the transaction; it proves nothing on its
     own. This backend must also hold the event's T(id) (shared is enough: the
     event's exclusive authorities are then excluded) and its rebuy key R(id)
     exclusively. Cheap when there is no marker: one setting read, no pg_locks
     scan, so the guards that call it cost an ordinary writer nothing. */
  IF p_tournament_id IS NULL OR COALESCE(v_marker, '') = '' THEN
    RETURN false;
  END IF;
  IF split_part(v_marker, ':', 1) <> p_tournament_id::text
     OR split_part(v_marker, ':', 3) <> txid_current()::text
     OR (p_user_id IS NOT NULL AND split_part(v_marker, ':', 2) <> p_user_id::text) THEN
    RETURN false;
  END IF;
  v_t := hashtextextended('ca:tournament-terminal-settlement:v1:' || p_tournament_id::text, 0);
  v_r := hashtextextended('ca:tournament-rebuy-lane:v1:' || p_tournament_id::text, 0);
  RETURN COALESCE((
    SELECT bool_or(s.k = 't') AND bool_or(s.k = 'r')
      FROM (SELECT CASE
                     WHEN l.classid = ((v_t >> 32) & 4294967295)::oid
                      AND l.objid = (v_t & 4294967295)::oid THEN 't'
                     WHEN l.classid = ((v_r >> 32) & 4294967295)::oid
                      AND l.objid = (v_r & 4294967295)::oid
                      AND l.mode = 'ExclusiveLock' THEN 'r'
                   END AS k
              FROM pg_catalog.pg_locks l
             WHERE l.pid = pg_backend_pid()
               AND l.locktype = 'advisory'
               AND l.objsubid = 1
               AND l.granted
               AND l.database = (SELECT d.oid FROM pg_catalog.pg_database d
                                  WHERE d.datname = current_database())) s), false);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_lock_settlement_lane_for_tournament(p_tournament_id uuid, p_table_id uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_tournament_id uuid := p_tournament_id;
BEGIN
  -- Resolve the tournament before any lock, so G's mode can depend on it.
  -- tables.tournament_id is fixed for the life of a table: reading it here
  -- gives the answer reading it under G did.
  IF v_tournament_id IS NULL AND p_table_id IS NOT NULL THEN
    SELECT tb.tournament_id INTO v_tournament_id
    FROM public.tables tb
    WHERE tb.id = p_table_id;
  END IF;

  -- 20261119011750 (075013fd lane R2): inside its event's shared change
  -- lane (smarter_private.tournament_rebuy_lane_held: R(id) exclusive, T(id)
  -- shared and a marker bound to this transaction) a rebuy or an elimination
  -- already holds its event's authority for the rows it writes. Upgrading
  -- T(id) to exclusive here, as every nested authority it reaches asks
  -- (seat-exit, bounty collection, mystery reserve and pay, the finisher
  -- payout at commit), would pause every table of the event and deadlock
  -- with them. Every caller outside such a lane is unchanged.
  IF v_tournament_id IS NOT NULL
     AND smarter_private.tournament_rebuy_lane_held(v_tournament_id, NULL) THEN
    RETURN;
  END IF;

  IF v_tournament_id IS NULL THEN
    -- Nothing to scope to: the whole lane, as it always was - G exclusive,
    -- then B exclusive (the shape of fn_ca_lock_settlement_lane_global).
    PERFORM pg_advisory_xact_lock(
      hashtextextended('ca:tournament-terminal-settlement:v1', 0));
    PERFORM pg_advisory_xact_lock(
      hashtextextended('ca:hand-settlement-barrier:v1', 0));
    RETURN;
  END IF;

  -- G SHARED: waits for, and excludes, terminal authorities (G exclusive)
  -- and nothing else. Rolling authorities of different tournaments run side
  -- by side; the trigger guards take T(id) held exclusively as their proof.
  PERFORM pg_advisory_xact_lock_shared(
    hashtextextended('ca:tournament-terminal-settlement:v1', 0));

  -- T(id) EXCLUSIVE: one rolling authority per tournament at a time, and
  -- this tournament's hand settlements (T(id) shared) wait for it.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('ca:tournament-terminal-settlement:v1:' || v_tournament_id::text, 0));
END;
$function$;

CREATE OR REPLACE FUNCTION smarter_private.f06_prefix(t uuid, g uuid, users uuid[], ids uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE u uuid;
BEGIN
 PERFORM smarter_private.f06_authority(t,g);
 PERFORM public.fn_ca_lock_settlement_lane_for_tournament(t);
 PERFORM smarter_private.f06_authority(t,g,false);
 FOR u IN SELECT DISTINCT x FROM unnest(users) x ORDER BY x LOOP
 PERFORM pg_advisory_xact_lock(hashtextextended('table_cap:'||u::text,0)); END LOOP;
 PERFORM 1 FROM public.tournaments WHERE id=t FOR NO KEY UPDATE;
 PERFORM 1 FROM public.tournament_players WHERE tournament_id=t AND user_id=ANY(users) ORDER BY user_id FOR UPDATE;
 PERFORM 1 FROM public.tables WHERE id=ANY(ids) ORDER BY id FOR UPDATE;
 PERFORM s.id FROM public.table_seats s JOIN public.tables tb ON tb.id=s.table_id
 -- 20261119053909 (075013fd lane E2): a member's LIVE chair, not every chair it
 -- ever left: a left chair belongs to the table it was left at, whose hands
 -- lock all of that table's chairs, and a break step no longer pauses them.
 WHERE tb.tournament_id=t AND (s.table_id=ANY(ids) OR (s.user_id=ANY(users) AND s.left_at IS NULL)) ORDER BY s.id FOR UPDATE OF s;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_f06_claim_hand_continuation(p_tournament_id uuid, p_lease_generation uuid, p_table_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE c smarter_private.hand_continuations; h smarter_private.f06_hand_permits;
  chair_seats jsonb;
BEGIN
  PERFORM smarter_private.lock_hand_continuation_maintenance_lane();
  PERFORM smarter_private.f06_prefix(p_tournament_id, p_lease_generation, '{}', ARRAY[p_table_id]);
  IF public.fn_platform_frozen() THEN RAISE EXCEPTION 'PLATFORM_FROZEN'; END IF;
  SELECT * INTO c FROM smarter_private.hand_continuations
   WHERE table_id = p_table_id AND tournament_id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', true, 'table_id', p_table_id, 'continuation', NULL); END IF;
  SELECT * INTO h FROM smarter_private.f06_hand_permits WHERE permit_id = c.permit_id FOR UPDATE;
  IF h.state IS DISTINCT FROM 'reserved' OR h.evidence_id IS NOT NULL
     OR h.table_id IS DISTINCT FROM p_table_id OR h.tournament_id IS DISTINCT FROM p_tournament_id
     OR h.hand_number IS DISTINCT FROM c.hand_number OR h.generation IS DISTINCT FROM c.original_generation
     OR NOT EXISTS (SELECT 1 FROM public.tables tb WHERE tb.id = p_table_id
                     AND tb.tournament_id = p_tournament_id AND tb.f06_lifecycle = h.lifecycle)
     OR EXISTS (SELECT 1 FROM smarter_private.f06_hand_permits n
                 WHERE n.table_id = p_table_id AND n.hand_number > c.hand_number)
     OR EXISTS (SELECT 1 FROM public.hand_atomic_commits a
                 WHERE a.table_id = p_table_id AND a.hand_number >= c.hand_number)
     OR EXISTS (SELECT 1 FROM public.hand_history hh
                 WHERE hh.table_id = p_table_id AND hh.hand_number >= c.hand_number)
     OR EXISTS (SELECT 1 FROM smarter_private.hand_submissions s
                 WHERE s.table_id = p_table_id AND s.hand_number = c.hand_number) THEN
    RAISE EXCEPTION 'HAND_CONTINUATION_CLAIM_UNPROVEN' USING ERRCODE = '55000';
  END IF;
  -- Never replace a chair, rewind a stack, or erase a separate add-on to
  -- manufacture recovery. Current authority fences the previous writer.
  IF jsonb_typeof(c.payload::jsonb->'seats') IS DISTINCT FROM 'array'
     OR jsonb_array_length(c.payload::jsonb->'seats') = 0 THEN
    RAISE EXCEPTION 'HAND_CONTINUATION_ROSTER_CHANGED' USING ERRCODE = '55000';
  END IF;
  SELECT CASE
    WHEN count(*) = jsonb_array_length(c.payload::jsonb->'seats')
      AND count(DISTINCT x->>'user_id') = count(*)
      AND count(DISTINCT x->>'seat_id') = count(*)
    THEN jsonb_agg(jsonb_build_object(
      'user_id', x->>'user_id', 'seat_id', x->>'seat_id',
      'seat_joined_at', x->>'seat_joined_at',
      'stack_before', (x->>'stack_before')::numeric,
      'authorized_stack', s.stack) ORDER BY ordinal)
    ELSE NULL END INTO chair_seats
  FROM jsonb_array_elements(c.payload::jsonb->'seats') WITH ORDINALITY AS roster(x, ordinal)
  JOIN public.table_seats s ON s.id::text = x->>'seat_id' AND s.table_id = p_table_id
                  AND s.user_id::text = x->>'user_id' AND s.left_at IS NULL
                  AND s.joined_at = (x->>'seat_joined_at')::timestamptz
                  AND (s.stack = (x->>'stack_before')::numeric
                  OR EXISTS (
                    -- An add-on bought after this original was retained is
                    -- outside the hand. Its immutable funded receipt proves
                    -- the exact credit; delta settlement preserves it.
                    SELECT 1 FROM public.tournament_players tp
                    JOIN public.tournament_participant_funding_receipts r
                      ON r.registration_id=tp.id AND r.tournament_id=tp.tournament_id
                     AND r.user_id=tp.user_id
                    WHERE tp.tournament_id=p_tournament_id AND tp.user_id=s.user_id
                      AND tp.table_id=s.table_id AND tp.seat_number=s.seat_number
                      AND tp.add_on IS TRUE AND tp.chips=s.stack
                      AND r.operation='addon' AND r.observed_at>c.created_at
                      AND r.purchase_key='tourney:'||p_tournament_id::text||':addon:'||s.user_id::text
                      AND ((r.asset='diamonds' AND r.custody_result->>'success'='true')
                        OR (r.asset='chips' AND r.amount>0 AND r.custody_result IS NULL
                          AND r.entitlement_id IS NOT NULL AND r.ledger_id IS NOT NULL
                          AND r.wallet_transaction_id IS NOT NULL AND r.funding_club_id IS NOT NULL
                          AND r.entitlement_snapshot->>'id'=r.entitlement_id::text
                          AND r.entitlement_snapshot->>'entitlement_kind'='wallet_charge'
                          AND r.entitlement_snapshot->>'charge_category'='addon'
                          AND r.entitlement_snapshot->>'tournament_id'=r.tournament_id::text
                          AND r.entitlement_snapshot->>'user_id'=r.user_id::text
                          AND (r.entitlement_snapshot->>'gross')::numeric=r.amount
                          AND r.entitlement_snapshot->>'source_ledger_id'=r.ledger_id::text
                          AND r.entitlement_snapshot->>'refund_wallet_club_id'=r.funding_club_id::text
                          AND r.ledger_snapshot->>'id'=r.ledger_id::text
                          AND r.ledger_snapshot->>'status'='posted'
                          AND r.ledger_snapshot->>'from_type'='player_wallet'
                          AND r.ledger_snapshot->>'to_type'='prize_liability'
                          AND r.ledger_snapshot->>'category'='addon'
                          AND r.ledger_snapshot->>'from_entity_id'=r.user_id::text
                          AND r.ledger_snapshot->>'to_entity_id'=r.tournament_id::text
                          AND r.ledger_snapshot->>'tournament_id'=r.tournament_id::text
                          AND r.ledger_snapshot->>'club_id'=r.funding_club_id::text
                          AND (r.ledger_snapshot->>'amount')::numeric=r.amount
                          AND r.wallet_snapshot->>'id'=r.wallet_transaction_id::text
                          AND r.wallet_snapshot->>'type'='debit'
                          AND r.wallet_snapshot->>'category'='addon'
                          AND r.wallet_snapshot->>'user_id'=r.user_id::text
                          AND r.wallet_snapshot->>'related_entity_id'=r.tournament_id::text
                          AND (r.wallet_snapshot->>'amount')::numeric=r.amount))
                      AND r.registration_snapshot->>'id'=tp.id::text
                      AND r.registration_snapshot->>'tournament_id'=p_tournament_id::text
                      AND r.registration_snapshot->>'user_id'=s.user_id::text
                      AND r.registration_snapshot->>'table_id'=s.table_id::text
                      AND (r.registration_snapshot->>'seat_number')::integer=s.seat_number
                      AND r.registration_snapshot->>'add_on'='true'
                      AND (r.registration_snapshot->>'chips')::numeric=s.stack
                      AND r.tournament_snapshot->>'id'=p_tournament_id::text
                      AND (r.tournament_snapshot->>'addon_chips')::numeric>0
                      AND r.amount=(r.tournament_snapshot->>'addon_cost')::numeric
                      AND s.stack=(x->>'stack_before')::numeric
                        +(r.tournament_snapshot->>'addon_chips')::numeric));
  IF chair_seats IS NULL THEN
    RAISE EXCEPTION 'HAND_CONTINUATION_ROSTER_CHANGED' USING ERRCODE = '55000';
  END IF;
  UPDATE smarter_private.hand_continuations SET writer_generation = p_lease_generation,
    updated_at = clock_timestamp() WHERE table_id = p_table_id AND hand_number = c.hand_number;
  RETURN jsonb_build_object('ok', true, 'table_id', p_table_id, 'writer_generation', p_lease_generation,
    'chair_admission', jsonb_build_object(
      'version', 1, 'tournament_id', p_tournament_id, 'table_id', p_table_id,
      'writer_generation', p_lease_generation, 'original_generation', c.original_generation,
      'hand_number', c.hand_number::text, 'sequence', c.sequence::text,
      'payload_sha256', c.payload_sha256, 'seats', chair_seats),
    'continuation', jsonb_build_object('payload', c.payload, 'sha256', c.payload_sha256,
      'sequence', c.sequence::text, 'hand_number', c.hand_number::text));
END $function$;
