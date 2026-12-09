-- Behavioural proof for 20261209012814 in the schema-only copy of production.
-- A five-player satellite (two seats at 25 chips, 10 chips left over to 3rd,
-- pool 60) busts its third player through the real bust commit (the deferred
-- zzz_pay_finisher_at_bust trigger). The bust must record the true place 3,
-- pay the 10 chips once and tell the player; the left over door must refuse a
-- second finisher; the real satellite settlement must keep place 3, pay
-- nothing twice, award the two seats with a notice each and raise one
-- critical alert for a hand started after the seats. Everything rolls back:
-- the pass is the final error.
DO $verify$
DECLARE
  c uuid := gen_random_uuid();
  s uuid := gen_random_uuid();
  t uuid := gen_random_uuid();
  tb uuid := gen_random_uuid();
  u uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  q uuid[];
  i integer;
  r jsonb;
  n integer;
  b numeric;
  refused boolean;
  v_bust_at timestamptz;
  v_hand uuid := gen_random_uuid();
  v_step text := 'fixtures';
  v_msg text;
  v_ctx text;
BEGIN
 BEGIN
  -- Fixtures only, in this throwaway copy: the replica-write refusal (which
  -- names this cluster 'main') is lifted for the fixture rows and put back,
  -- ALWAYS, before anything real runs. All of it rolls back.
  ALTER TABLE public.clubs DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.club_members DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.tournaments DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.tournament_players DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.tournament_escrow DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.table_seats DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  SET LOCAL session_replication_role = replica; -- fixtures only
  -- Production's chip store registry (reference data; the copy holds no rows).
  INSERT INTO public.ca_chip_store_coverage (store, treatment, counted_by, notes) VALUES
    ('player_wallet', 'counted', 'member_wallets + member_promo', 'production registry row'),
    ('club_treasury', 'counted', 'treasuries', 'production registry row'),
    ('union_bank', 'counted', 'union_wallets', 'production registry row'),
    ('agent_wallet', 'counted', 'agent_wallets', 'production registry row'),
    ('table_stack', 'counted', 'felt', 'production registry row'),
    ('promo_wallet', 'counted', 'club_promo + agent_promo + union promo_wallet', 'production registry row'),
    ('club_wallet', 'counted', 'club_wallets', 'production registry row'),
    ('union_wallet', 'counted', 'union_wallets', 'production registry row'),
    ('bbj_pool', 'counted', 'bbj_pools', 'production registry row'),
    ('spin_reserve', 'counted', 'spin_pools + union spin_reserve_wallet', 'production registry row'),
    ('insurance_bank', 'counted', 'club_insurance + union insurance_wallet', 'production registry row'),
    ('escrow', 'counted', 'ticket_escrow', 'production registry row'),
    ('prize_liability', 'counted', 'tournament_liability', 'production registry row'),
    ('bounty_liability', 'counted', 'tournament_liability', 'production registry row'),
    ('opening_setup', 'counted', 'leaderboard_liability', 'production registry row'),
    ('leaderboard_round', 'counted', 'leaderboard_liability', 'production registry row'),
    ('system_mint', 'noncirculating', NULL, 'production registry row'),
    ('system_burn', 'noncirculating', NULL, 'production registry row'),
    ('issuance_reserve', 'noncirculating', NULL, 'production registry row'),
    ('chip_retirement', 'noncirculating', NULL, 'production registry row'),
    ('settlement_suspense', 'uncounted', NULL, 'production registry row'),
    ('rakeback_payable', 'uncounted', NULL, 'production registry row'),
    ('refund_payable', 'uncounted', NULL, 'production registry row'),
    ('credit_facility', 'uncounted', NULL, 'production registry row'),
    ('credit_receivable', 'uncounted', NULL, 'production registry row')
  ON CONFLICT (store) DO NOTHING;
  -- The journal's fixed system actor (chip_ledger.performed_by).
  INSERT INTO auth.users (id, email) VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d', 'system-actor@players.example')
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.ca_emergency_stops (path, stopped)
  VALUES ('tournament_registration', false), ('positive_issuance', false), ('cashout', false)
  ON CONFLICT (path) DO NOTHING;
  DELETE FROM public.ca_mtt_admission_contract;
  INSERT INTO public.ca_mtt_admission_contract (singleton, abi) VALUES (true, 'unlimited-mtt-v2');
  INSERT INTO public.clubs (id, club_id, name) VALUES (c, 990000 + (random() * 9999)::int, 'Verify Satellite Club');
  INSERT INTO public.tournaments (id, name, buy_in_amount, buy_in_fee, starting_chips, start_time, status,
      current_players, max_players, min_players, current_level, club_id, prize_pool, total_rake, bounty_pool,
      entry_contract_locked, is_rebuy, is_reentry, rebuy_levels, late_reg_levels, late_reg_mins,
      tournament_type, variant, format_contract, is_bounty, is_pko, is_mystery_bounty, is_premium_spin, ban_chat,
      payout_structure, blind_structure)
  VALUES (t, 'Verify Bankroll Builder', 23, 2, 1000, now() + interval '1 day', 'REGISTERING',
      0, NULL, 3, 0, c, 0, 0, 0, false, false, false, 0, 0, 0, 'MTT', 'freezeout', 'mtt-v2', false, false, false, false, false,
      '[{"place": 1, "percentage": 100}]', '[{"ante": 0, "level": 1, "bigBlind": 100, "smallBlind": 50, "durationMinutes": 8}]');
  INSERT INTO public.tournaments (id, name, buy_in_amount, buy_in_fee, starting_chips, start_time, status, started_at,
      current_players, max_players, min_players, current_level, club_id, prize_pool, prize_pool_finalized, total_rake, bounty_pool,
      entry_contract_locked, is_rebuy, is_reentry, rebuy_levels, late_reg_levels, late_reg_mins,
      tournament_type, variant, format_contract, satellite_target_id, satellite_target, satellite_seats,
      is_bounty, is_pko, is_mystery_bounty, is_premium_spin, ban_chat,
      payout_structure, blind_structure)
  VALUES (s, 'Verify Satellite Into Bankroll Builder', 12, 0, 1000, now() - interval '1 hour', 'RUNNING', now() - interval '1 hour',
      3, NULL, 3, 3, c, 60, true, 0, 0, true, false, false, 0, 0, 0,
      'SATELLITE', 'satellite', 'mtt-v2', t, t, 2, false, false, false, false, false,
      '[{"place": 1, "percentage": 100}]', '[{"ante": 0, "level": 1, "bigBlind": 100, "smallBlind": 50, "durationMinutes": 8}]');
  INSERT INTO public.tournament_satellite_economic_snapshots (tournament_id, target_tournament_id, configured_seats,
      ticket_value, promised_seat_value, funded_source_pool, source_contract_hash, target_contract_hash,
      source_started_at, captured_at, capture_source)
  SELECT s, t, 2, 25, 50, 60,
         public.fn_managed_game_contract_hash(public.fn_managed_game_contract_document('tournament', to_jsonb(src))),
         public.fn_managed_game_contract_hash(public.fn_managed_game_contract_document('tournament', to_jsonb(tgt))),
         src.started_at, now() - interval '1 hour', 'start_trigger'
    FROM public.tournaments src, public.tournaments tgt WHERE src.id = s AND tgt.id = t;
  INSERT INTO public.tournament_entry_close_receipts (tournament_id, close_mode, entry_closed_at, final_prize_pool,
      payout_structure_snapshot)
  VALUES (s, 'immediate', now() - interval '30 minutes', 60, '{}'::jsonb);
  INSERT INTO public.tournament_escrow (tournament_id, enforced, gross_in, fee_entries_in, satellite_fee_in, bounty_in,
      overlay_in, satellite_in, prize_out, bounty_out, fee_out, refund_prize, refund_bounty, refund_fee,
      prize_balance, bounty_balance, fee_balance, opened_at, opened_from, reserve_out, reserve_in)
  VALUES (s, true, 60, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 60, 0, 0, now() - interval '1 hour', 'verify', 0, 0);
  INSERT INTO public.tournament_satellite_entitlements
      (tournament_id, position, target_tournament_id, award_kind, ticket_value, remainder_value, source_pool, entry_closed_at)
  VALUES (s, 1, t, 'seat_or_cash', 25, 0, 60, now() - interval '30 minutes'),
         (s, 2, t, 'seat_or_cash', 25, 0, 60, now() - interval '30 minutes'),
         (s, 3, NULL, 'cash', 0, 10, 60, now() - interval '30 minutes');
  INSERT INTO public.tables (id, name, tournament_id, status, lifecycle, current_players, game_type, club_id, seat_game_scope)
  VALUES (tb, 'Verify Satellite Table', s, 'running', 'live', 3, 'tournament', c, 'table:' || tb);
  FOR i IN 1..5 LOOP
    INSERT INTO auth.users (id, email) VALUES (u[i], 'verify-sat-' || i || '-' || left(s::text, 8) || '@players.example');
    INSERT INTO public.profiles (id, username, display_name) VALUES (u[i], 'verifysat' || i || left(s::text, 8), 'Verify ' || i);
    INSERT INTO public.club_members (club_id, user_id, role, status, chip_balance, joined_at)
    VALUES (c, u[i], 'player', 'active', 0, now() - interval '1 day');
    INSERT INTO public.tournament_players (tournament_id, user_id, status, chips, position, prize,
        eliminated_at, elimination_sequence, club_id, table_id, seat_number)
    VALUES (s, u[i],
        CASE WHEN i <= 3 THEN 'playing' ELSE 'eliminated' END,
        CASE WHEN i <= 3 THEN 1500 + i ELSE 0 END,
        CASE i WHEN 5 THEN 5 WHEN 4 THEN 3 ELSE NULL END,   -- u4 holds a stale provisional 3
        0,
        CASE i WHEN 5 THEN now() - interval '3 minutes' WHEN 4 THEN now() - interval '2 minutes' ELSE NULL END,
        CASE i WHEN 5 THEN 1 WHEN 4 THEN 2 ELSE NULL END,
        c, tb, i);
    INSERT INTO public.table_seats (id, table_id, seat_number, user_id, stack, status, left_at, club_id,
        active_game_scope, active_parent_key)
    VALUES (gen_random_uuid(), tb, i, u[i], CASE WHEN i <= 3 THEN 1500 + i ELSE 0 END,
        CASE WHEN i <= 3 THEN 'active' ELSE 'left' END,
        CASE WHEN i <= 3 THEN NULL ELSE now() - interval '1 minute' END, c,
        CASE WHEN i <= 3 THEN 'table:' || tb END, CASE WHEN i <= 3 THEN 'tournament:' || s END);
  END LOOP;
  SET LOCAL session_replication_role = origin;
  ALTER TABLE public.clubs ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.club_members ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.tournaments ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.tournament_players ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.tournament_escrow ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.table_seats ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;

  v_step := 'bust';
  -- 1. THE BUST. The engine records u3 with its provisional place 2 and no
  --    prize (Dan's 19th and 0); the commit's deferred payer runs now. The
  --    bust is dated ten seconds back: this one transaction stands in for the
  --    bust commit and the later settlement, whose closeout is now().
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  UPDATE public.tournament_players
     SET status = 'eliminated', chips = 0, position = 2, prize = 0,
         eliminated_at = now() - interval '10 seconds', elimination_sequence = 3
   WHERE tournament_id = s AND user_id = u[3];
  UPDATE public.table_seats
     SET status = 'left', left_at = now() - interval '10 seconds', stack = 0, active_game_scope = NULL, active_parent_key = NULL
   WHERE table_id = tb AND user_id = u[3];
  -- As at COMMIT: the bust payer fires first, while every other deferred check
  -- stays deferred (they re-read the row when they fire), then all of them.
  SET CONSTRAINTS public.zzz_pay_finisher_at_bust IMMEDIATE;
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;

  SELECT count(*) INTO n FROM public.tournament_players
   WHERE tournament_id = s
     AND ((user_id = u[3] AND position = 3 AND prize = 10)
       OR (user_id = u[4] AND position = 4 AND prize = 0)
       OR (user_id = u[5] AND position = 5 AND prize = 0));
  IF n <> 3 THEN
    RAISE EXCEPTION 'VERIFY FAILED the bust did not record the true places and left over: % | commit alert % | payer now %',
      (SELECT jsonb_agg(jsonb_build_object('player', array_position(u, tp.user_id), 'position', tp.position, 'prize', tp.prize)
                        ORDER BY array_position(u, tp.user_id))
         FROM public.tournament_players tp WHERE tp.tournament_id = s),
      (SELECT jsonb_agg(fa.context) FROM public.financial_alerts fa
        WHERE fa.context->>'tournament_id' = s::text),
      public.fn_ca_pay_tournament_finishers_now(s);
  END IF;
  SELECT chip_balance INTO b FROM public.club_members WHERE club_id = c AND user_id = u[3];
  SELECT count(*) INTO n FROM public.tournament_obligations o
   WHERE o.tournament_id = s AND o.kind = 'satellite_remainder' AND o.user_id = u[3]
     AND o.place = 3 AND o.amount_owed = 10 AND o.amount_paid = 10 AND o.settled_at IS NOT NULL;
  IF b <> 10 OR n <> 1
     OR (SELECT count(*) FROM public.tournament_payouts p WHERE p.tournament_id = s) <> 1
     OR (SELECT prize_balance FROM public.tournament_escrow WHERE tournament_id = s) <> 50 THEN
    RAISE EXCEPTION 'VERIFY FAILED the left over was not paid exactly once at the bust: wallet %, obligation %, payouts %, escrow %',
      b, n, (SELECT count(*) FROM public.tournament_payouts p WHERE p.tournament_id = s),
      (SELECT prize_balance FROM public.tournament_escrow WHERE tournament_id = s);
  END IF;
  SELECT count(*) INTO n FROM public.notifications nt
   WHERE nt.user_id = u[3] AND nt.type = 'tournament_cash'
     AND nt.title = '10 Chips Left Over Credited From Verify Satellite Into Bankroll Builder'
     AND nt.data->>'notice_key' = 'satellite_remainder:' || s::text || ':' || u[3]::text;
  IF n <> 1 OR NOT EXISTS (SELECT 1 FROM public.push_outbox o JOIN public.notifications nt ON nt.id = o.related_entity_id
                            WHERE nt.user_id = u[3] AND o.recipient_user_id = u[3] AND nt.type = 'tournament_cash') THEN
    RAISE EXCEPTION 'VERIFY FAILED the left over winner was not told once with a push: %',
      (SELECT jsonb_agg(jsonb_build_object('title', nt.title, 'data', nt.data)) FROM public.notifications nt WHERE nt.user_id = u[3]);
  END IF;

  v_step := 'exactly once';
  -- 2. EXACTLY ONCE. The bust payer again, and the door twice.
  r := public.fn_ca_pay_tournament_finishers_now(s);
  r := public.fn_ca_satellite_pay_left_over_locked(s, u[3], 3, 10);
  IF (r->>'paid_now')::boolean IS NOT FALSE
     OR (SELECT chip_balance FROM public.club_members WHERE club_id = c AND user_id = u[3]) <> 10
     OR (SELECT count(*) FROM public.tournament_payouts p WHERE p.tournament_id = s) <> 1 THEN
    RAISE EXCEPTION 'VERIFY FAILED a second call paid again: %', r;
  END IF;
  refused := false;
  BEGIN
    PERFORM public.fn_ca_satellite_pay_left_over_locked(s, u[4], 3, 10);
  EXCEPTION WHEN SQLSTATE 'P0404' THEN refused := true;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'VERIFY FAILED the left over door paid a second finisher'; END IF;

  v_step := 'late hand fixture';
  -- 3. A HAND STARTED AFTER THE SEATS (u3's bust took the field to 2).
  v_bust_at := (SELECT eliminated_at FROM public.tournament_players WHERE tournament_id = s AND user_id = u[3]);
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.hand_history (id, table_id, tournament_id, hand_number, started_at, ended_at, created_at, players, actions)
  VALUES (v_hand, tb, s, 77, v_bust_at + interval '2 seconds', v_bust_at + interval '20 seconds',
          v_bust_at + interval '21 seconds', '[]', '[]');
  SET LOCAL session_replication_role = origin;

  v_step := 'settlement';
  -- 4. THE SETTLEMENT, the engine's own door.
  SELECT array_agg(x ORDER BY x) INTO q FROM unnest(ARRAY[u[1], u[2]]) x;
  -- The settlement's own commit-time accounting checks are not fired here:
  -- this fixture's entries were written directly, not bought in, so the fee
  -- capture they look for does not exist. Every assertion below reads rows.
  r := public.fn_settle_satellite_qualifiers(s, q);
  v_step := 'after settlement';

  IF (SELECT position FROM public.tournament_players WHERE tournament_id = s AND user_id = u[3]) <> 3
     OR (SELECT prize FROM public.tournament_players WHERE tournament_id = s AND user_id = u[3]) <> 10
     OR (SELECT chip_balance FROM public.club_members WHERE club_id = c AND user_id = u[3]) <> 10
     OR (SELECT count(*) FROM public.tournament_obligations o WHERE o.tournament_id = s AND o.kind = 'satellite_remainder') <> 1
     OR (SELECT count(*) FROM public.tournament_payouts p WHERE p.tournament_id = s AND p.source = 'satellite_remainder') <> 1
     OR (SELECT count(*) FROM public.tournament_satellite_remainders x WHERE x.tournament_id = s AND x.user_id = u[3]
           AND x.place = 3 AND x.amount = 10) <> 1
     OR (SELECT round(sum(p.amount), 2) FROM public.tournament_payouts p WHERE p.tournament_id = s) <> 60 THEN
    RAISE EXCEPTION 'VERIFY FAILED the settlement changed or repaid the left over: %', r;
  END IF;
  SELECT count(*) INTO n FROM public.notifications nt
   WHERE nt.user_id = ANY (q) AND nt.type = 'tournament_cash'
     AND nt.title = 'You Won A Seat Into Verify Bankroll Builder'
     AND nt.data->>'notice_key' = 'satellite_seat:' || s::text || ':' || nt.user_id::text;
  IF n <> 2 THEN
    RAISE EXCEPTION 'VERIFY FAILED seat winners were not each told once: %',
      (SELECT jsonb_agg(jsonb_build_object('title', nt.title, 'data', nt.data)) FROM public.notifications nt WHERE nt.user_id = ANY (q));
  END IF;
  SELECT count(*) INTO n FROM public.financial_alerts fa
   WHERE fa.source = 'satellite.hand_dealt_after_seats' AND fa.severity = 'critical'
     AND fa.context->>'tournament_id' = s::text AND fa.context->>'hand_id' = v_hand::text;
  IF n <> 1 THEN
    RAISE EXCEPTION 'VERIFY FAILED the hand dealt after the seats raised % critical alerts', n;
  END IF;
  -- A replay of the settlement pays nothing and alerts nothing new.
  r := public.fn_settle_satellite_qualifiers(s, q);
  IF (SELECT count(*) FROM public.tournament_payouts p WHERE p.tournament_id = s) <> 3
     OR (SELECT count(*) FROM public.financial_alerts fa WHERE fa.source = 'satellite.hand_dealt_after_seats'
           AND fa.context->>'tournament_id' = s::text) <> 1 THEN
    RAISE EXCEPTION 'VERIFY FAILED the settlement replay moved money or alerted again: %', r;
  END IF;

  RAISE EXCEPTION 'VERIFY PASSED the bust recorded place 3 and paid 10 once, the settlement kept it, two seats were told, one critical alert named the late hand';
 EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
  IF v_msg LIKE 'VERIFY %' THEN RAISE; END IF;
  RAISE EXCEPTION 'VERIFY ERROR at step %: % | %', v_step, v_msg, left(v_ctx, 1500);
 END;
END $verify$;
