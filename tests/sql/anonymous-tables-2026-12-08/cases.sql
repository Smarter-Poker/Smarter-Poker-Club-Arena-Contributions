-- Each case runs as the browser role PostgREST would use, BEFORE and AFTER the
-- four migrations. RESTRICTED cases must fail before and pass after; the rest
-- must pass after (the legitimate workflow keeps working).
\set A '''a0000000-0000-4000-8000-000000000001'''
\set B '''b0000000-0000-4000-8000-000000000001'''
\set H '''e0000000-0000-4000-8000-000000000001'''
\set O '''0a000000-0000-4000-8000-000000000001'''
\set S '''5a000000-0000-4000-8000-000000000001'''

-- table_seats
SELECT t.expect(:'phase', 'seats RESTRICTED a player at an anonymous table reads no other seat''s account', t.run_as('authenticated', :A,
  $$SELECT string_agg(seat_number::text, ',' ORDER BY seat_number) FROM table_seats WHERE table_id = '7a000000-0000-4000-8000-000000000001'$$), '1');
SELECT t.expect(:'phase', 'seats a player at an ordinary table reads every seat', t.run_as('authenticated', :A,
  $$SELECT string_agg(seat_number::text, ',' ORDER BY seat_number) FROM table_seats WHERE table_id = '70000000-0000-4000-8000-000000000001'$$), '1,2,3');
SELECT t.expect(:'phase', 'seats a player reads their own seat at an anonymous table', t.run_as('authenticated', :B,
  $$SELECT count(*) FROM table_seats WHERE user_id = 'b0000000-0000-4000-8000-000000000001' AND table_id = '7a000000-0000-4000-8000-000000000001'$$), '1');
SELECT t.expect(:'phase', 'seats the club owner reads every seat of an anonymous table', t.run_as('authenticated', :O,
  $$SELECT count(*) FROM table_seats WHERE table_id = '7a000000-0000-4000-8000-000000000001'$$), '3');
SELECT t.expect(:'phase', 'seats the engine reads every seat', t.run_as('service_role', NULL,
  $$SELECT count(*) FROM table_seats$$), '6');

-- hand_history, direct
SELECT t.expect(:'phase', 'hands RESTRICTED a participant reads no other account id of an anonymous hand from hand_history', t.run_as('authenticated', :A,
  $$SELECT count(*) FROM hand_history WHERE players::text LIKE '%b0000000-0000-4000-8000-000000000001%' OR players::text LIKE '%e0000000-0000-4000-8000-000000000001%'$$), '1');
SELECT t.expect(:'phase', 'hands a participant reads an ordinary hand from hand_history', t.run_as('authenticated', :A,
  $$SELECT count(*) FROM hand_history WHERE id = '11111111-0000-4000-8000-0000000000c3'$$), '1');
SELECT t.expect(:'phase', 'hands the engine reads every hand with real ids', t.run_as('service_role', NULL,
  $$SELECT count(*) FROM hand_history WHERE players::text LIKE '%e0000000-0000-4000-8000-000000000001%'$$), '2');

-- hand_history_for_viewer (exists only after the fix; before, the case errors)
SELECT t.expect(:'phase', 'viewer a participant reads every hand they played', t.run_as('authenticated', :A,
  $$SELECT string_agg(hand_number::text, ',' ORDER BY hand_number) FROM hand_history_for_viewer$$), '5,6,7');
SELECT t.expect(:'phase', 'viewer keeps the participant''s own id and names every seat by its number', t.run_as('authenticated', :A,
  $$SELECT string_agg(e->>'username', ',' ORDER BY (e->>'seat')::int) || '|' || bool_or(e->>'userId' = 'a0000000-0000-4000-8000-000000000001')
      FROM hand_history_for_viewer v, jsonb_array_elements(v.players) e WHERE v.hand_number = 5$$), 'Player 1,Player 2,Player 3|true');
SELECT t.expect(:'phase', 'viewer RESTRICTED no other account id anywhere in an anonymous hand, horse and person alike', t.run_as('authenticated', :A,
  $$SELECT count(*) FROM hand_history_for_viewer v WHERE v.hand_number IN (5, 6) AND (to_jsonb(v)::text LIKE '%b0000000-0000-4000-8000-000000000001%' OR to_jsonb(v)::text LIKE '%e0000000-0000-4000-8000-000000000001%' OR to_jsonb(v)::text LIKE '%bob%' OR to_jsonb(v)::text LIKE '%horsey%' OR to_jsonb(v)::text LIKE '%.png%' OR to_jsonb(v)::text LIKE '%gold%')$$), '0');
SELECT t.expect(:'phase', 'viewer aliases are consistent inside one hand (winner joins its player)', t.run_as('authenticated', :A,
  $$SELECT (v.winners->0->>'userId') = (SELECT e->>'userId' FROM jsonb_array_elements(v.players) e WHERE e->>'seat' = '2')
       AND (v.actions->0->>'userId') = (v.winners->0->>'userId')
       AND (v.winners->0->'hand'->>'name') = 'Full House'
      FROM hand_history_for_viewer v WHERE v.hand_number = 5$$), 'true');
SELECT t.expect(:'phase', 'viewer one person is not linkable across two anonymous hands', t.run_as('authenticated', :A,
  $$SELECT (SELECT e->>'userId' FROM hand_history_for_viewer v, jsonb_array_elements(v.players) e WHERE v.hand_number = 5 AND e->>'seat' = '3')
        <> (SELECT e->>'userId' FROM hand_history_for_viewer v, jsonb_array_elements(v.players) e WHERE v.hand_number = 6 AND e->>'seat' = '3')$$), 'true');
SELECT t.expect(:'phase', 'viewer an ordinary hand is unchanged', t.run_as('authenticated', :A,
  $$SELECT players::text = (SELECT players::text FROM hand_history WHERE id = '11111111-0000-4000-8000-0000000000c3') AND winner_name = 'bob'
      FROM hand_history_for_viewer WHERE hand_number = 7$$), 'true');
SELECT t.expect(:'phase', 'viewer RESTRICTED a stranger reads no hand', t.run_as('authenticated', :S,
  $$SELECT count(*) FROM hand_history_for_viewer$$), '0');
SELECT t.expect(:'phase', 'viewer RESTRICTED anon cannot read it', t.run_as('anon', NULL,
  $$SELECT count(*) FROM hand_history_for_viewer$$), 'ERROR 42501');

-- the two definer readers
SELECT t.expect(:'phase', 'review RESTRICTED a participant''s table review names no other seat of an anonymous hand', t.run_as('authenticated', :A,
  $$SELECT count(*) FROM ca_table_review_hands('7a000000-0000-4000-8000-000000000001') r WHERE r.players::text LIKE '%b0000000-0000-4000-8000-000000000001%' OR r.actions::text LIKE '%e0000000-0000-4000-8000-000000000001%' OR r.players::text LIKE '%bob%'$$), '0');
SELECT t.expect(:'phase', 'review a participant still gets the anonymous hand', t.run_as('authenticated', :A,
  $$SELECT count(*) FROM ca_table_review_hands('7a000000-0000-4000-8000-000000000001')$$), '1');
SELECT t.expect(:'phase', 'review RESTRICTED a Lightning observer''s review names no seat of an anonymous hand', t.run_as('authenticated', :S,
  $$SELECT count(*) FROM ca_table_review_hands('7a000000-0000-4000-8000-000000000001') r WHERE r.players::text LIKE '%a0000000-0000-4000-8000-000000000001%' OR r.players::text LIKE '%e0000000-0000-4000-8000-000000000001%'$$), '0');
SELECT t.expect(:'phase', 'review the Lightning observer still gets the hand', t.run_as('authenticated', :S,
  $$SELECT count(*) FROM ca_table_review_hands('7a000000-0000-4000-8000-000000000001')$$), '1');
SELECT t.expect(:'phase', 'review an ordinary hand keeps its names', t.run_as('authenticated', :A,
  $$SELECT string_agg(e->>'username', ',') FROM ca_table_review_hands('70000000-0000-4000-8000-000000000001', NULL, 8) r, jsonb_array_elements(r.players) e WHERE r.hand_number = 7$$), 'alice,bob');
SELECT t.expect(:'phase', 'archive RESTRICTED the club archive names no other seat of an anonymous hand', t.run_as('authenticated', :A,
  $$SELECT count(*) FROM ca_own_hand_history_by_club('cccccccc-0000-4000-8000-000000000000') x WHERE x.hand->>'hand_number' = '5' AND (x.hand::text LIKE '%b0000000-0000-4000-8000-000000000001%' OR x.hand::text LIKE '%horsey%')$$), '0');
SELECT t.expect(:'phase', 'archive returns both of the player''s club hands in order', t.run_as('authenticated', :A,
  $$SELECT string_agg(x.hand->>'hand_number', ',') FROM ca_own_hand_history_by_club('cccccccc-0000-4000-8000-000000000000') x$$), '7,5');

-- F2.6 session liveness (asked with the service role, as every caller does)
SELECT t.expect(:'phase', 'session RESTRICTED a signed-out session is not alive', t.run_as('service_role', NULL,
  $$SELECT fn_ca_player_session_live('a0000000-0000-4000-8000-000000000001', '5e000000-0000-4000-8000-0000000000ff')::text$$), 'false');
SELECT t.expect(:'phase', 'session RESTRICTED a session past not_after is not alive', t.run_as('service_role', NULL,
  $$SELECT fn_ca_player_session_live('a0000000-0000-4000-8000-000000000001', '5e000000-0000-4000-8000-000000000002')::text$$), 'false');
SELECT t.expect(:'phase', 'session RESTRICTED another account''s session is not alive', t.run_as('service_role', NULL,
  $$SELECT fn_ca_player_session_live('b0000000-0000-4000-8000-000000000001', '5e000000-0000-4000-8000-000000000001')::text$$), 'false');
SELECT t.expect(:'phase', 'session a live session is alive', t.run_as('service_role', NULL,
  $$SELECT fn_ca_player_session_live('a0000000-0000-4000-8000-000000000001', '5e000000-0000-4000-8000-000000000001')::text$$), 'true');
SELECT t.expect(:'phase', 'session a token without a session id keeps today''s answer', t.run_as('service_role', NULL,
  $$SELECT fn_ca_player_session_live('a0000000-0000-4000-8000-000000000001', NULL)::text$$), 'true');
SELECT t.expect(:'phase', 'session a browser cannot ask', t.run_as('authenticated', :A,
  $$SELECT fn_ca_player_session_live('a0000000-0000-4000-8000-000000000001', NULL)::text$$), 'ERROR 42501');

-- fn_club_tournament_stats
SELECT t.expect(:'phase', 'stats RESTRICTED anon cannot run the club tournament stats', t.run_as('anon', NULL,
  $$SELECT count(*) FROM fn_club_tournament_stats('cccccccc-0000-4000-8000-000000000000')$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'stats a signed-in player runs the club tournament stats', t.run_as('authenticated', :A,
  $$SELECT count(*) FROM fn_club_tournament_stats('cccccccc-0000-4000-8000-000000000000')$$), '0');

-- F5.8 private topics (the browser opens them private: tests/unit/theTableChannelNamesNoAnonymousSeat.test.ts)
SELECT t.expect(:'phase', 'voice a seated player hears the table voice room', t.run_as('authenticated', :A,
  $$SELECT t.rt('table-voice:70000000-0000-4000-8000-000000000001', 'read', 'presence')$$), '1');
SELECT t.expect(:'phase', 'voice a seated player signals in the table voice room', t.run_as('authenticated', :B,
  $$SELECT t.rt('table-voice:70000000-0000-4000-8000-000000000001', 'send', 'broadcast')$$), 'sent');
SELECT t.expect(:'phase', 'voice an unseated account is refused the room', t.run_as('authenticated', :S,
  $$SELECT t.rt('table-voice:70000000-0000-4000-8000-000000000001', 'read', 'presence')$$), '0');
SELECT t.expect(:'phase', 'voice an unseated account cannot inject a frame', t.run_as('authenticated', :S,
  $$SELECT t.rt('table-voice:70000000-0000-4000-8000-000000000001', 'send', 'broadcast')$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'voice a silenced seated player is refused', t.run_as('authenticated', :O,
  $$SELECT t.rt('table-voice:70000000-0000-4000-8000-000000000001', 'send', 'broadcast')$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'club presence a member sees who is online', t.run_as('authenticated', :A,
  $$SELECT t.rt('club:cccccccc-0000-4000-8000-000000000000', 'read', 'presence')$$), '1');
SELECT t.expect(:'phase', 'club presence a member shares presence', t.run_as('authenticated', :A,
  $$SELECT t.rt('club:cccccccc-0000-4000-8000-000000000000', 'send', 'presence')$$), 'sent');
SELECT t.expect(:'phase', 'club presence a non-member sees nobody', t.run_as('authenticated', :S,
  $$SELECT t.rt('club:cccccccc-0000-4000-8000-000000000000', 'read', 'presence')$$), '0');
SELECT t.expect(:'phase', 'club presence a non-member cannot appear', t.run_as('authenticated', :S,
  $$SELECT t.rt('club:cccccccc-0000-4000-8000-000000000000', 'send', 'presence')$$), 'ERROR 42501');
