-- F5.2 table
SELECT t.expect(:'phase', 'F5.2 club member reads the club tournament roster (horse included, closed account withheld)', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$SELECT string_agg(username, ',' ORDER BY username) FROM tournament_players WHERE tournament_id = '10000000-0000-0000-0000-000000000001'$$), 'a_horse,a_member,b_member_former');
SELECT t.expect(:'phase', 'F5.2 RESTRICTED member of another club reads only their own row of that roster', t.run_as('authenticated', 'b0000000-0000-0000-0000-000000000001',
  $$SELECT string_agg(username, ',' ORDER BY username) FROM tournament_players WHERE tournament_id = '10000000-0000-0000-0000-000000000001'$$), 'b_member_former');
SELECT t.expect(:'phase', 'F5.2 RESTRICTED stranger reads none of a club roster', t.run_as('authenticated', 'c0000000-0000-0000-0000-000000000001',
  $$SELECT count(*) FROM tournament_players WHERE tournament_id IN ('10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000004')$$), '0');
SELECT t.expect(:'phase', 'F5.2 RESTRICTED anon reads none of a club roster', t.run_as('anon', NULL,
  $$SELECT count(*) FROM tournament_players WHERE tournament_id = '10000000-0000-0000-0000-000000000001'$$), '0');
SELECT t.expect(:'phase', 'F5.2 anon still reads a platform tournament roster', t.run_as('anon', NULL,
  $$SELECT count(*) FROM tournament_players WHERE tournament_id = '10000000-0000-0000-0000-000000000002'$$), '1');
SELECT t.expect(:'phase', 'F5.2 a member of a union club reads the union event roster', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$SELECT count(*) FROM tournament_players WHERE tournament_id = '10000000-0000-0000-0000-000000000003'$$), '1');
SELECT t.expect(:'phase', 'F5.2 RESTRICTED a union sibling does not read another club''s private tournament', t.run_as('authenticated', 'd0000000-0000-0000-0000-000000000001',
  $$SELECT count(*) FROM tournament_players WHERE tournament_id IN ('10000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000001')$$), '0');
SELECT t.expect(:'phase', 'F5.2 a club member reads the club''s private tournament roster', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000001',
  $$SELECT count(*) FROM tournament_players WHERE tournament_id = '10000000-0000-0000-0000-000000000004'$$), '1');
SELECT t.expect(:'phase', 'F5.2 the engine reads every roster row', t.run_as('service_role', NULL,
  $$SELECT count(*) FROM tournament_players$$), '7');
-- F5.2 view
SELECT t.expect(:'phase', 'F5.2 view: club member reads the roster with the closed account labelled', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$SELECT string_agg(username, ',' ORDER BY username) FROM tournament_players_public WHERE tournament_id = '10000000-0000-0000-0000-000000000001'$$), 'a_closed,a_horse,a_member,b_member_former');
SELECT t.expect(:'phase', 'F5.2 view: RESTRICTED stranger reads none of a club roster', t.run_as('authenticated', 'c0000000-0000-0000-0000-000000000001',
  $$SELECT count(*) FROM tournament_players_public WHERE tournament_id = '10000000-0000-0000-0000-000000000001'$$), '0');
SELECT t.expect(:'phase', 'F5.2 view: RESTRICTED anon reads only platform rosters', t.run_as('anon', NULL,
  $$SELECT string_agg(DISTINCT tournament_id::text, ',') FROM tournament_players_public$$), '10000000-0000-0000-0000-000000000002');
SELECT t.expect(:'phase', 'F5.2 view: a server job reads every row', t.run_as('service_role', NULL,
  $$SELECT count(*) FROM tournament_players_public$$), '7');
-- F5.2 registrations
SELECT t.expect(:'phase', 'F5.2 registrations: a player reads their own registrations', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$SELECT count(*) FROM tournament_registrations WHERE user_id = 'a0000000-0000-0000-0000-000000000002'$$), '1');
SELECT t.expect(:'phase', 'F5.2 registrations: RESTRICTED anon reads only platform registrations', t.run_as('anon', NULL,
  $$SELECT string_agg(tournament_id::text, ',') FROM tournament_registrations$$), '10000000-0000-0000-0000-000000000002');
-- F5.9
SELECT t.expect(:'phase', 'F5.9 a club member reads and posts chat at the club table', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$WITH i AS (INSERT INTO table_chat (table_id, user_id, message, message_type) VALUES ('20000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002', 'hello', 'player') RETURNING 1) SELECT (SELECT count(*) FROM table_chat WHERE table_id = '20000000-0000-0000-0000-000000000001') || '/' || (SELECT count(*) FROM i)$$), '1/1');
SELECT t.expect(:'phase', 'F5.9 RESTRICTED a stranger reads no chat of a club table', t.run_as('authenticated', 'c0000000-0000-0000-0000-000000000001',
  $$SELECT string_agg(message, ',') FROM table_chat$$), 'platform talk');
SELECT t.expect(:'phase', 'F5.9 RESTRICTED a stranger cannot post into a club table', t.run_as('authenticated', 'c0000000-0000-0000-0000-000000000001',
  $$WITH i AS (INSERT INTO table_chat (table_id, user_id, message, message_type) VALUES ('20000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001', 'spam', 'player') RETURNING 1) SELECT count(*) FROM i$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.9 anyone signed in posts at a platform table', t.run_as('authenticated', 'c0000000-0000-0000-0000-000000000001',
  $$WITH i AS (INSERT INTO table_chat (table_id, user_id, message, message_type) VALUES ('20000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000001', 'gl', 'player') RETURNING 1) SELECT count(*) FROM i$$), '1');
SELECT t.expect(:'phase', 'F5.9 the engine posts table talk for a horse', t.run_as('service_role', NULL,
  $$WITH i AS (INSERT INTO table_chat (table_id, user_id, message, message_type) VALUES ('20000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000001', 'nh', 'player') RETURNING 1) SELECT count(*) FROM i$$), '1');
