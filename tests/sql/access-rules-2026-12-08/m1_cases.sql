-- :phase is 'before' or 'after'. Expectations are for the FIXED behaviour; on
-- the unfixed database the restricted cases are expected to FAIL.
\set A '''aaaaaaaa-0000-0000-0000-000000000000'''
SELECT t.expect(:'phase', 'F4.1 owner reads every member row', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000001',
  $$SELECT count(*) FROM fn_club_member_daily_profit_exact('aaaaaaaa-0000-0000-0000-000000000000', DATE '2026-12-01')$$), '2');
SELECT t.expect(:'phase', 'F4.1 server job reads every member row', t.run_as('service_role', NULL,
  $$SELECT count(*) FROM fn_club_member_daily_profit_exact('aaaaaaaa-0000-0000-0000-000000000000', DATE '2026-12-01')$$), '2');
SELECT t.expect(:'phase', 'F4.1 ordinary member reads only own row', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$SELECT string_agg(user_id::text, ',') FROM fn_club_member_daily_profit_exact('aaaaaaaa-0000-0000-0000-000000000000', DATE '2026-12-01')$$), 'a0000000-0000-0000-0000-000000000002');
SELECT t.expect(:'phase', 'F4.1 RESTRICTED member of another club reads nothing', t.run_as('authenticated', 'b0000000-0000-0000-0000-000000000001',
  $$SELECT count(*) FROM fn_club_member_daily_profit_exact('aaaaaaaa-0000-0000-0000-000000000000', DATE '2026-12-01')$$), '0');
SELECT t.expect(:'phase', 'F4.1 RESTRICTED account in no club reads nothing', t.run_as('authenticated', 'c0000000-0000-0000-0000-000000000001',
  $$SELECT count(*) FROM fn_club_member_daily_profit_exact('aaaaaaaa-0000-0000-0000-000000000000', DATE '2026-12-01')$$), '0');

SELECT t.expect(:'phase', 'F4.2 club member reads vault records', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$SELECT count(*) FROM ca_promo_vault_records('aaaaaaaa-0000-0000-0000-000000000000', 100)$$), '1');
SELECT t.expect(:'phase', 'F4.2 club member reads inventory count', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$SELECT max(quantity) FROM ca_promo_vault_catalog('aaaaaaaa-0000-0000-0000-000000000000')$$), '7');
SELECT t.expect(:'phase', 'F4.2 RESTRICTED other club reads no vault records', t.run_as('authenticated', 'b0000000-0000-0000-0000-000000000001',
  $$SELECT count(*) FROM ca_promo_vault_records('aaaaaaaa-0000-0000-0000-000000000000', 100)$$), '0');
SELECT t.expect(:'phase', 'F4.2 RESTRICTED other club sees catalog with no inventory', t.run_as('authenticated', 'b0000000-0000-0000-0000-000000000001',
  $$SELECT count(*) || '/' || max(quantity) FROM ca_promo_vault_catalog('aaaaaaaa-0000-0000-0000-000000000000')$$), '1/0');

SELECT t.expect(:'phase', 'F5.3 club member reads the club leaderboard', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$SELECT count(*) FROM fn_club_leaderboard_period('aaaaaaaa-0000-0000-0000-000000000000', 'profit', 'all_time', 10)$$), '2');
SELECT t.expect(:'phase', 'F5.3 server job reads the club leaderboard', t.run_as('none', NULL,
  $$SELECT count(*) FROM fn_club_leaderboard_period('aaaaaaaa-0000-0000-0000-000000000000', 'profit', 'all_time', 10)$$), '2');
SELECT t.expect(:'phase', 'F5.3 RESTRICTED other club reads no leaderboard rows', t.run_as('authenticated', 'b0000000-0000-0000-0000-000000000001',
  $$SELECT count(*) FROM fn_club_leaderboard_period('aaaaaaaa-0000-0000-0000-000000000000', 'profit', 'all_time', 10)$$), '0');
SELECT t.expect(:'phase', 'F5.3 RESTRICTED other club reads no union leaderboard rows', t.run_as('authenticated', 'b0000000-0000-0000-0000-000000000001',
  $$SELECT count(*) FROM fn_union_leaderboard_period('aaaaaaaa-0000-0000-0000-000000000000', 'profit', 'all_time', 10)$$), '0');
-- v2 and by_dates read relations this scratch database does not carry: a
-- refused caller must return before the body (0 rows), an admitted caller
-- must reach the body (42P01 here, undefined table or function 42883).
SELECT t.expect(:'phase', 'F5.3 RESTRICTED v2 returns before its body for another club', t.run_as('authenticated', 'b0000000-0000-0000-0000-000000000001',
  $$SELECT count(*) FROM fn_club_leaderboard_period_v2('aaaaaaaa-0000-0000-0000-000000000000', 'profit', 'weekly', 10, 0)$$), '0');
SELECT t.expect(:'phase', 'F5.3 v2 reaches its body for a member', left(t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$SELECT count(*) FROM fn_club_leaderboard_period_v2('aaaaaaaa-0000-0000-0000-000000000000', 'profit', 'weekly', 10, 0)$$), 8), 'ERROR 42');
SELECT t.expect(:'phase', 'F5.3 RESTRICTED by_dates returns before its body for another club', t.run_as('authenticated', 'b0000000-0000-0000-0000-000000000001',
  $$SELECT count(*) FROM fn_club_leaderboard_by_dates('aaaaaaaa-0000-0000-0000-000000000000', 'profit', NULL, NULL, 10, 0)$$), '0');
SELECT t.expect(:'phase', 'F5.3 RESTRICTED union v2 returns before its body for a stranger', t.run_as('authenticated', 'c0000000-0000-0000-0000-000000000001',
  $$SELECT count(*) FROM fn_union_leaderboard_period_v2('aaaaaaaa-0000-0000-0000-000000000000', 'profit', 'weekly', 10, 0)$$), '0');
SELECT t.expect(:'phase', 'F5.3 RESTRICTED rank wrapper inherits the guard', t.run_as('authenticated', 'b0000000-0000-0000-0000-000000000001',
  $$SELECT fn_user_rank_period('a0000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000000', 'profit', 'weekly')::text$$), '{"found": false}');
SELECT t.expect(:'phase', 'F5.3 RESTRICTED anon cannot execute v2', t.run_as('anon', NULL,
  $$SELECT count(*) FROM fn_club_leaderboard_period_v2('aaaaaaaa-0000-0000-0000-000000000000', 'profit', 'weekly', 10, 0)$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.3 member reads folded tournament totals', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$SELECT count(user_id) FROM fn_club_tournament_leaderboard_folded('aaaaaaaa-0000-0000-0000-000000000000')$$), '1');
SELECT t.expect(:'phase', 'F5.3 RESTRICTED other club gets the boundary row and no totals', t.run_as('authenticated', 'b0000000-0000-0000-0000-000000000001',
  $$SELECT count(*) || '/' || count(user_id) FROM fn_club_tournament_leaderboard_folded('aaaaaaaa-0000-0000-0000-000000000000')$$), '1/0');
SELECT t.expect(:'phase', 'F5.3 RESTRICTED anon gets no folded totals', t.run_as('anon', NULL,
  $$SELECT count(user_id) FROM fn_club_tournament_leaderboard_folded('aaaaaaaa-0000-0000-0000-000000000000')$$), '0');
-- F2.3: each case in its own rolled-back write.
SELECT t.expect(:'phase', 'F2.3 RESTRICTED browser edit of a verified phone unverifies it', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$WITH u AS (UPDATE profiles SET phone = '+15559999999' WHERE id = 'a0000000-0000-0000-0000-000000000002' RETURNING phone, phone_verified) SELECT phone || ' ' || phone_verified FROM u$$), '+15559999999 false');
SELECT t.expect(:'phase', 'F2.3 saving the same digits keeps the phone verified', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000001',
  $$WITH u AS (UPDATE profiles SET phone = '+15550100001', bio = 'x' WHERE id = 'a0000000-0000-0000-0000-000000000001' RETURNING phone_verified) SELECT phone_verified::text FROM u$$), 'true');
SELECT t.expect(:'phase', 'F2.3 the server changes and verifies a phone', t.run_as('service_role', NULL,
  $$WITH u AS (UPDATE profiles SET phone = '+15558887777', phone_verified = true WHERE id = 'a0000000-0000-0000-0000-000000000002' RETURNING phone_verified) SELECT phone_verified::text FROM u$$), 'true');
SELECT t.expect(:'phase', 'F2.3 the money guard still refuses a browser diamond write', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$WITH u AS (UPDATE profiles SET diamonds = 999 WHERE id = 'a0000000-0000-0000-0000-000000000002' RETURNING 1) SELECT count(*) FROM u$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F2.3 RESTRICTED browser edit of a verified email unverifies it', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$WITH u AS (UPDATE profiles SET email = 'attacker@example.com' WHERE id = 'a0000000-0000-0000-0000-000000000002' RETURNING email_verified) SELECT email_verified::text FROM u$$), 'false');
SELECT t.expect(:'phase', 'F2.3 saving the same email in another case keeps it verified', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$WITH u AS (UPDATE profiles SET email = 'A_Member@Example.com ', bio = 'y' WHERE id = 'a0000000-0000-0000-0000-000000000002' RETURNING email_verified) SELECT email_verified::text FROM u$$), 'true');
