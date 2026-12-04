-- Verify query for migration 20261203213645 (player note history, removals,
-- derived kind). Run it against the schema-only rehearsal copy:
--
--   bash scripts/dev/rehearse-migration.sh scripts/dev/rehearsals/20261203213645_player_notes_wave2.verify.sql --wait
--
-- (from the pushed branch that carries the migration; never against
-- production: CLAUDE.md section 2 rules 3 and 7, and 11.5.)
--
-- ONE self-aborting block: every fixture and every write below is undone by
-- the exception that ends it, so it leaves nothing behind. Read the last line
-- of its output. Three outcomes, each with its own words:
--   ERROR:  VERIFY PASSED ...          every check held (the error IS the pass)
--   ERROR:  VERIFY FAILED: <check>     a check did not hold
--   ERROR:  VERIFY COULD NOT RUN: ...  the fixtures could not be built here
-- Any other error is a failure of the script itself.

DO $verify$
DECLARE
  a constant uuid := 'aaaaaaaa-0000-4000-8000-000000000001';  -- an owner
  b constant uuid := 'bbbbbbbb-0000-4000-8000-000000000002';  -- an opponent
  c constant uuid := 'cccccccc-0000-4000-8000-000000000003';  -- a stranger, then an opponent
  v_note uuid;
  v_live uuid;
  v_n int;
  v_txt text;
  v_checks int := 0;
  v_refused boolean;
  v_replica boolean := true;   -- this role can switch triggers off for fixtures
  v_skipped int := 0;
BEGIN
  -- ── Fixtures: three accounts. Their own tables carry dozens of triggers
  -- that have nothing to do with notes, so they are inserted with triggers
  -- off, and the session is put back before anything about notes is tested.
  BEGIN
    SET LOCAL session_replication_role = replica;
    INSERT INTO auth.users (id) VALUES (a), (b), (c);
    INSERT INTO public.profiles (id) VALUES (a), (b), (c);
    SET LOCAL session_replication_role = origin;
  EXCEPTION WHEN OTHERS THEN
    -- This role may not switch triggers off here: create the accounts the
    -- ordinary way, their own triggers included, or say that it cannot run.
    v_replica := false;
    BEGIN
      INSERT INTO auth.users (id) VALUES (a), (b), (c);
      INSERT INTO public.profiles (id) VALUES (a), (b), (c) ON CONFLICT (id) DO NOTHING;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'VERIFY COULD NOT RUN: fixture accounts could not be created (%: %)', SQLSTATE, SQLERRM;
    END;
  END;

  -- ── 1. A new online note: kind derived, one revision, no removal ──────────
  INSERT INTO public.player_notes (user_id, target_user_id, notes, color_label, tags, kind)
  VALUES (a, b, 'first', 'red', ARRAY['Fish'], 'live')   -- a wrong kind is sent on purpose
  RETURNING id INTO v_note;
  SELECT kind INTO v_txt FROM public.player_notes WHERE id = v_note;
  IF v_txt IS DISTINCT FROM 'online' THEN RAISE EXCEPTION 'VERIFY FAILED: kind of an online note is % (a sent value must be overwritten)', v_txt; END IF;
  SELECT count(*) INTO v_n FROM public.player_note_revisions WHERE note_id = v_note;
  IF v_n <> 1 THEN RAISE EXCEPTION 'VERIFY FAILED: a new note wrote % revisions, expected 1', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.player_note_removals WHERE user_id = a;
  IF v_n <> 0 THEN RAISE EXCEPTION 'VERIFY FAILED: a new note left % removal rows', v_n; END IF;
  v_checks := v_checks + 3;

  -- ── 2. A stamp writes no revision ────────────────────────────────────────
  UPDATE public.player_notes SET last_seen_at = now(), updated_at = now() WHERE id = v_note;
  UPDATE public.player_notes SET notes = 'first', color_label = 'red', tags = ARRAY['Fish'] WHERE id = v_note;
  SELECT count(*) INTO v_n FROM public.player_note_revisions WHERE note_id = v_note;
  IF v_n <> 1 THEN RAISE EXCEPTION 'VERIFY FAILED: a stamp or an unchanged save wrote a revision (% rows)', v_n; END IF;
  v_checks := v_checks + 1;

  -- ── 3. Text, tags and colour each write one ──────────────────────────────
  UPDATE public.player_notes SET notes = 'second' WHERE id = v_note;
  UPDATE public.player_notes SET tags = ARRAY['Fish', 'Loose'] WHERE id = v_note;
  UPDATE public.player_notes SET color_label = 'green' WHERE id = v_note;
  SELECT count(*) INTO v_n FROM public.player_note_revisions WHERE note_id = v_note;
  IF v_n <> 4 THEN RAISE EXCEPTION 'VERIFY FAILED: three content changes left % revisions, expected 4', v_n; END IF;
  SELECT notes || '/' || color_label || '/' || array_to_string(tags, ',') INTO v_txt
    FROM public.player_note_revisions WHERE note_id = v_note ORDER BY saved_at DESC, id DESC LIMIT 1;
  IF v_txt <> 'second/green/Fish,Loose' THEN RAISE EXCEPTION 'VERIFY FAILED: newest revision is %, not the note as it stands', v_txt; END IF;
  v_checks := v_checks + 2;

  -- ── 4. A live (World Hub) row: no history, and a whole-row write back works
  INSERT INTO public.player_notes (user_id, nickname, venue, tells) VALUES (a, 'Seat Four', 'Card Room', 'blinks')
  RETURNING id INTO v_live;
  UPDATE public.player_notes SET tells = 'blinks twice', kind = 'online' WHERE id = v_live;
  SELECT kind INTO v_txt FROM public.player_notes WHERE id = v_live;
  IF v_txt IS DISTINCT FROM 'live' THEN RAISE EXCEPTION 'VERIFY FAILED: kind of a live row is %', v_txt; END IF;
  SELECT count(*) INTO v_n FROM public.player_note_revisions WHERE note_id = v_live;
  IF v_n <> 0 THEN RAISE EXCEPTION 'VERIFY FAILED: a live row wrote % revisions', v_n; END IF;
  v_checks := v_checks + 2;

  -- ── 5. Privacy: owner-only reads, no client writes ───────────────────────
  PERFORM set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_n FROM public.player_note_revisions;
  IF v_n <> 0 THEN RAISE EXCEPTION 'VERIFY FAILED: a stranger can read % revisions', v_n; END IF;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_n FROM public.player_note_revisions WHERE user_id = a AND target_user_id = b;
  IF v_n <> 4 THEN RAISE EXCEPTION 'VERIFY FAILED: the owner reads % of their 4 revisions', v_n; END IF;
  v_refused := false;
  BEGIN
    INSERT INTO public.player_note_revisions (note_id, user_id, target_user_id, notes) VALUES (v_note, a, b, 'forged');
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'VERIFY FAILED: a client could insert a revision'; END IF;
  v_refused := false;
  BEGIN
    DELETE FROM public.player_note_revisions WHERE note_id = v_note;
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'VERIFY FAILED: a client could delete a revision'; END IF;
  v_refused := false;
  BEGIN
    INSERT INTO public.player_note_removals (user_id, target_user_id) VALUES (a, c);
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'VERIFY FAILED: a client could insert a removal'; END IF;
  RESET ROLE;
  SET LOCAL ROLE anon;
  v_refused := false;
  BEGIN
    SELECT count(*) INTO v_n FROM public.player_note_revisions;
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'VERIFY FAILED: anon can select player_note_revisions'; END IF;
  v_refused := false;
  BEGIN
    SELECT count(*) INTO v_n FROM public.player_note_removals;
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'VERIFY FAILED: anon can select player_note_removals'; END IF;
  RESET ROLE;
  v_checks := v_checks + 7;

  -- ── 6. History is capped at the newest 50 per note ───────────────────────
  FOR i IN 1..60 LOOP
    UPDATE public.player_notes SET notes = 'edit ' || i WHERE id = v_note;
  END LOOP;
  SELECT count(*) INTO v_n FROM public.player_note_revisions WHERE note_id = v_note;
  IF v_n <> 50 THEN RAISE EXCEPTION 'VERIFY FAILED: 64 saves left % revisions, expected the newest 50', v_n; END IF;
  SELECT notes INTO v_txt FROM public.player_note_revisions WHERE note_id = v_note ORDER BY saved_at DESC, id DESC LIMIT 1;
  IF v_txt <> 'edit 60' THEN RAISE EXCEPTION 'VERIFY FAILED: the cap kept % as newest, not the last save', v_txt; END IF;
  SELECT notes INTO v_txt FROM public.player_note_revisions WHERE note_id = v_note ORDER BY saved_at, id LIMIT 1;
  IF v_txt <> 'edit 11' THEN RAISE EXCEPTION 'VERIFY FAILED: the cap kept % as oldest, expected edit 11', v_txt; END IF;
  v_checks := v_checks + 3;

  -- ── 7. A delete removes the history and leaves a removal row, ids only ────
  INSERT INTO public.player_note_removals (user_id, target_user_id, removed_at)
  VALUES (c, a, now() - interval '2 days');     -- somebody's stale row, for the prune
  DELETE FROM public.player_notes WHERE id = v_note;
  SELECT count(*) INTO v_n FROM public.player_note_revisions WHERE note_id = v_note;
  IF v_n <> 0 THEN RAISE EXCEPTION 'VERIFY FAILED: a deleted note left % revisions behind', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.player_note_removals WHERE user_id = a AND target_user_id = b;
  IF v_n <> 1 THEN RAISE EXCEPTION 'VERIFY FAILED: a delete wrote % removal rows, expected 1', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.player_note_removals WHERE user_id = c;
  IF v_n <> 0 THEN RAISE EXCEPTION 'VERIFY FAILED: a removal row older than a day was not pruned'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_n FROM public.player_note_removals;
  IF v_n <> 0 THEN RAISE EXCEPTION 'VERIFY FAILED: a stranger can read % removal rows', v_n; END IF;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_n FROM public.player_note_removals WHERE target_user_id = b;
  IF v_n <> 1 THEN RAISE EXCEPTION 'VERIFY FAILED: the owner cannot read their own removal row'; END IF;
  RESET ROLE;
  v_checks := v_checks + 5;

  -- ── 8. Writing the note again clears the removal and starts a new history ─
  INSERT INTO public.player_notes (user_id, target_user_id, notes, color_label) VALUES (a, b, 'again', 'blue')
  RETURNING id INTO v_note;
  SELECT count(*) INTO v_n FROM public.player_note_removals WHERE user_id = a AND target_user_id = b;
  IF v_n <> 0 THEN RAISE EXCEPTION 'VERIFY FAILED: a re-created note left its removal row'; END IF;
  SELECT count(*) INTO v_n FROM public.player_note_revisions WHERE user_id = a AND target_user_id = b;
  IF v_n <> 1 THEN RAISE EXCEPTION 'VERIFY FAILED: a re-created note has % revisions, expected 1', v_n; END IF;
  v_checks := v_checks + 2;

  -- ── 9. A cleared target (what account deletion does to a note ABOUT the
  --       account) ends the online note: removal row, no history, kind live.
  UPDATE public.player_notes SET target_user_id = NULL WHERE id = v_note;
  SELECT kind INTO v_txt FROM public.player_notes WHERE id = v_note;
  IF v_txt IS DISTINCT FROM 'live' THEN RAISE EXCEPTION 'VERIFY FAILED: kind after the target was cleared is %', v_txt; END IF;
  SELECT count(*) INTO v_n FROM public.player_note_removals WHERE user_id = a AND target_user_id = b;
  IF v_n <> 1 THEN RAISE EXCEPTION 'VERIFY FAILED: a cleared target wrote % removal rows, expected 1', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.player_note_revisions WHERE note_id = v_note;
  IF v_n <> 0 THEN RAISE EXCEPTION 'VERIFY FAILED: a cleared target left % revisions', v_n; END IF;
  v_checks := v_checks + 3;

  -- ── 10. A note that goes because its OWNER's account went tells nobody ───
  IF v_replica THEN
    INSERT INTO public.player_notes (user_id, target_user_id, notes) VALUES (a, c, 'on c') RETURNING id INTO v_note;
    SET LOCAL session_replication_role = replica;
    DELETE FROM auth.users WHERE id = a;           -- the account row only, no cascades
    SET LOCAL session_replication_role = origin;
    DELETE FROM public.player_notes WHERE id = v_note;
    SELECT count(*) INTO v_n FROM public.player_note_removals WHERE user_id = a;
    IF v_n <> 0 THEN RAISE EXCEPTION 'VERIFY FAILED: a deleted owner still has % removal rows', v_n; END IF;
    SELECT count(*) INTO v_n FROM public.player_note_revisions WHERE user_id = a;
    IF v_n <> 0 THEN RAISE EXCEPTION 'VERIFY FAILED: a deleted owner still has % revisions', v_n; END IF;
    v_checks := v_checks + 2;
  ELSE
    v_skipped := v_skipped + 2;   -- needs an account row removed without its cascades
  END IF;

  -- ── 11. Structure ────────────────────────────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'player_note_removals')
    THEN RAISE EXCEPTION 'VERIFY FAILED: player_note_removals is not on supabase_realtime'; END IF;
  IF EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'player_note_revisions')
    THEN RAISE EXCEPTION 'VERIFY FAILED: player_note_revisions (note text) is on supabase_realtime'; END IF;
  IF (SELECT relreplident FROM pg_class WHERE oid = 'public.player_notes'::regclass) <> 'd'
    THEN RAISE EXCEPTION 'VERIFY FAILED: player_notes replica identity is no longer DEFAULT'; END IF;
  IF to_regclass('public.idx_player_notes_online_unique') IS NOT NULL
    THEN RAISE EXCEPTION 'VERIFY FAILED: the partial unique index is still there'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = 'public.player_notes'::regclass AND i.indisunique AND i.indpred IS NULL
                   AND pg_get_indexdef(i.indexrelid) LIKE '%(user_id, target_user_id)%')
    THEN RAISE EXCEPTION 'VERIFY FAILED: no full unique index on (user_id, target_user_id) is left for upserts'; END IF;
  IF has_function_privilege('authenticated', 'public.fn_player_notes_history_and_removals()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_player_notes_history_and_removals()', 'EXECUTE')
    THEN RAISE EXCEPTION 'VERIFY FAILED: a client role can execute the trigger function'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.fn_player_notes_history_and_removals()'::regprocedure
                   AND p.prosecdef AND p.proconfig::text LIKE '%search_path=%')
    THEN RAISE EXCEPTION 'VERIFY FAILED: the trigger function is not SECURITY DEFINER with a pinned search_path'; END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE contype = 'f' AND conrelid IN ('public.player_note_revisions'::regclass, 'public.player_note_removals'::regclass))
    THEN RAISE EXCEPTION 'VERIFY FAILED: a new table carries a foreign key (DDL policy rule 7)'; END IF;
  v_checks := v_checks + 8;

  RAISE EXCEPTION 'VERIFY PASSED: % checks held, % not run (the deleted-owner pair needs a role that can switch triggers off); this error is the pass, and it rolled every fixture back', v_checks, v_skipped;
END
$verify$;
