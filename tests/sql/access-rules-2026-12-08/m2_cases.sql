\set X '''11111111-0000-0000-0000-000000000000'''
-- F5.1
SELECT t.expect(:'phase', 'F5.1 RESTRICTED stranger cannot add themselves as owner', t.run_as('authenticated', 'c0000000-0000-0000-0000-000000000001',
  $$WITH i AS (INSERT INTO messenger_participants (conversation_id, user_id, role) VALUES ('11111111-0000-0000-0000-000000000000', 'c0000000-0000-0000-0000-000000000001', 'owner') RETURNING 1) SELECT count(*) FROM i$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.1 RESTRICTED stranger reads no messages of the conversation', t.run_as('authenticated', 'c0000000-0000-0000-0000-000000000001',
  $$SELECT count(*) FROM messenger_messages WHERE conversation_id = '11111111-0000-0000-0000-000000000000'$$), '0');
SELECT t.expect(:'phase', 'F5.1 RESTRICTED plain member cannot add a third person', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$WITH i AS (INSERT INTO messenger_participants (conversation_id, user_id, role) VALUES ('11111111-0000-0000-0000-000000000000', 'c0000000-0000-0000-0000-000000000001', 'member') RETURNING 1) SELECT count(*) FROM i$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.1 RESTRICTED participant cannot move their row to another conversation', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$WITH u AS (UPDATE messenger_participants SET conversation_id = '22222222-0000-0000-0000-000000000000', role = 'owner' WHERE user_id = 'a0000000-0000-0000-0000-000000000002' RETURNING 1) SELECT count(*) FROM u$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.1 creator seeds a new group with themselves and a friend', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000001',
  $$WITH i AS (INSERT INTO messenger_participants (conversation_id, user_id, role) VALUES ('22222222-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000001', 'admin'), ('22222222-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000002', 'admin') RETURNING 1) SELECT count(*) FROM i$$), '2');
SELECT t.expect(:'phase', 'F5.1 admin adds a member to an existing group', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000001',
  $$WITH i AS (INSERT INTO messenger_participants (conversation_id, user_id, role) VALUES ('11111111-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-000000000001', 'member') RETURNING 1) SELECT count(*) FROM i$$), '1');
SELECT t.expect(:'phase', 'F5.1 participant marks the conversation read and saves settings', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$WITH u AS (UPDATE messenger_participants SET last_read_at = now(), settings = '{"archived":true}' WHERE conversation_id = '11111111-0000-0000-0000-000000000000' AND user_id = 'a0000000-0000-0000-0000-000000000002' RETURNING 1) SELECT count(*) FROM u$$), '1');
SELECT t.expect(:'phase', 'F5.1 participant still reads the conversation', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000002',
  $$SELECT count(*) FROM messenger_messages WHERE conversation_id = '11111111-0000-0000-0000-000000000000'$$), '1');
-- F5.4
SELECT t.expect(:'phase', 'F5.4 room staff read their room handoffs, rota, clock and settings', t.run_as('authenticated', '51000000-0000-0000-0000-000000000002',
  $$SELECT (SELECT count(*) FROM commander_shift_handoffs) || '/' || (SELECT count(*) FROM commander_staff_shifts) || '/' || (SELECT count(*) FROM commander_time_clock) || '/' || (SELECT count(*) FROM commander_venue_settings)$$), '1/1/1/1');
SELECT t.expect(:'phase', 'F5.4 RESTRICTED staff of another room read none of it', t.run_as('authenticated', '52000000-0000-0000-0000-000000000001',
  $$SELECT (SELECT count(*) FROM commander_shift_handoffs) || '/' || (SELECT count(*) FROM commander_staff_shifts) || '/' || (SELECT count(*) FROM commander_time_clock) || '/' || (SELECT count(*) FROM commander_venue_settings) || '/' || (SELECT count(*) FROM commander_seat_preferences)$$), '0/0/0/0/0');
SELECT t.expect(:'phase', 'F5.4 RESTRICTED anon is refused the handoff table', t.run_as('anon', NULL,
  $$SELECT count(*) FROM commander_shift_handoffs$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.4 a player reads their own seat preference', t.run_as('authenticated', '70000000-0000-0000-0000-000000000001',
  $$SELECT count(*) FROM commander_seat_preferences$$), '1');
-- F5.5
SELECT t.expect(:'phase', 'F5.5 RESTRICTED floor staff cannot select a colleague pin hash', t.run_as('authenticated', '51000000-0000-0000-0000-000000000002',
  $$SELECT count(pin_hash) FROM commander_staff WHERE venue_id = 1$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.5 RESTRICTED floor staff cannot select identity document fields', t.run_as('authenticated', '51000000-0000-0000-0000-000000000002',
  $$SELECT count(id_number) || '/' || count(date_of_birth) FROM commander_staff WHERE venue_id = 1$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.5 RESTRICTED manager cannot write a role from the browser', t.run_as('authenticated', '51000000-0000-0000-0000-000000000001',
  $$WITH u AS (UPDATE commander_staff SET role = 'owner' WHERE user_id = '51000000-0000-0000-0000-000000000002' RETURNING 1) SELECT count(*) FROM u$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.5 staff list names and roles of their room', t.run_as('authenticated', '51000000-0000-0000-0000-000000000002',
  $$SELECT string_agg(display_name || ':' || role, ',' ORDER BY display_name) FROM commander_staff$$), 'Floor Two:floor,Manager One:manager');
SELECT t.expect(:'phase', 'F5.5 a policy that reads commander_staff still answers for anon', t.run_as('anon', NULL,
  $$SELECT count(*) FROM commander_promotions$$), '1');
SELECT t.expect(:'phase', 'F5.5 a policy that reads commander_staff still answers for a player', t.run_as('authenticated', '70000000-0000-0000-0000-000000000001',
  $$SELECT count(*) FROM commander_promotions$$), '1');
SELECT t.expect(:'phase', 'F5.5 the server reads every staff column', t.run_as('service_role', NULL,
  $$SELECT count(pin_hash) FROM commander_staff$$), '3');
-- F5.6
SELECT t.expect(:'phase', 'F5.6 RESTRICTED player cannot move themselves up the waitlist', t.run_as('authenticated', '70000000-0000-0000-0000-000000000001',
  $$WITH u AS (UPDATE commander_waitlist SET position = 1 WHERE id = '44444444-0000-0000-0000-000000000000' RETURNING 1) SELECT count(*) FROM u$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.6 RESTRICTED player cannot mark their entry as owed a payout', t.run_as('authenticated', '70000000-0000-0000-0000-000000000001',
  $$WITH u AS (UPDATE commander_tournament_entries SET payout_amount = 5000, payout_status = 'pending' WHERE id = '55555555-0000-0000-0000-000000000000' RETURNING 1) SELECT count(*) FROM u$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.6 RESTRICTED player cannot insert a comp redemption for themselves', t.run_as('authenticated', '70000000-0000-0000-0000-000000000001',
  $$WITH i AS (INSERT INTO commander_comp_redemptions (venue_id, player_id, cash_value, status) VALUES (1, '70000000-0000-0000-0000-000000000001', 500, 'approved') RETURNING 1) SELECT count(*) FROM i$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.6 player still reads their own waitlist row and entry', t.run_as('authenticated', '70000000-0000-0000-0000-000000000001',
  $$SELECT (SELECT count(*) FROM commander_waitlist) || '/' || (SELECT count(*) FROM commander_tournament_entries)$$), '1/1');
SELECT t.expect(:'phase', 'F5.6 the server sets position and payout', t.run_as('service_role', NULL,
  $$WITH u AS (UPDATE commander_waitlist SET position = 1 WHERE id = '44444444-0000-0000-0000-000000000000' RETURNING 1), e AS (UPDATE commander_tournament_entries SET payout_amount = 100 WHERE id = '55555555-0000-0000-0000-000000000000' RETURNING 1) SELECT (SELECT count(*) FROM u) || '/' || (SELECT count(*) FROM e)$$), '1/1');
-- F5.7
SELECT t.expect(:'phase', 'F5.7 RESTRICTED another account cannot overwrite a club card', t.run_as('authenticated', 'b0000000-0000-0000-0000-000000000001',
  $$WITH u AS (UPDATE storage.objects SET metadata = '{"x":1}' WHERE bucket_id = 'club-assets' AND name = 'club-cards/111-card-v2.webp' RETURNING 1) SELECT count(*) FROM u$$), '0');
SELECT t.expect(:'phase', 'F5.7 RESTRICTED an upsert over a club card by another account is refused', t.run_as('authenticated', 'b0000000-0000-0000-0000-000000000001',
  $$WITH u AS (INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('club-assets', 'club-cards/111-card-v2.webp', 'b0000000-0000-0000-0000-000000000001') ON CONFLICT (bucket_id, name) DO UPDATE SET metadata = '{"x":2}' RETURNING 1) SELECT count(*) FROM u$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.7 the club owner overwrites the club card', t.run_as('authenticated', 'a0000000-0000-0000-0000-000000000001',
  $$WITH u AS (INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('club-assets', 'club-cards/111-card-v2.webp', 'a0000000-0000-0000-0000-000000000001') ON CONFLICT (bucket_id, name) DO UPDATE SET metadata = '{"x":3}' RETURNING 1) SELECT count(*) FROM u$$), '1');
SELECT t.expect(:'phase', 'F5.7 a first card for a club with none is still written by any viewer', t.run_as('authenticated', 'b0000000-0000-0000-0000-000000000001',
  $$WITH u AS (INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('club-assets', 'club-cards/222-card-v2.webp', 'b0000000-0000-0000-0000-000000000001') RETURNING 1) SELECT count(*) FROM u$$), '1');
-- F5.12
SELECT t.expect(:'phase', 'F5.12 RESTRICTED a signed-in account cannot read seed plaintext', t.run_as('authenticated', 'c0000000-0000-0000-0000-000000000001',
  $$SELECT count(*) FROM seed_reveals$$), 'ERROR 42501');
-- MFA
SELECT t.expect(:'phase', 'MFA RESTRICTED a password-only session cannot disable its own factor', t.run_as('authenticated', 'f0000000-0000-0000-0000-000000000001',
  $$WITH u AS (UPDATE user_mfa_factors SET enabled = false WHERE user_id = 'f0000000-0000-0000-0000-000000000001' RETURNING 1) SELECT count(*) FROM u$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'MFA RESTRICTED a password-only session cannot delete its own factor', t.run_as('authenticated', 'f0000000-0000-0000-0000-000000000001',
  $$WITH d AS (DELETE FROM user_mfa_factors WHERE user_id = 'f0000000-0000-0000-0000-000000000001' RETURNING 1) SELECT count(*) FROM d$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'MFA RESTRICTED a session cannot rewrite the enrolled number or backup codes', t.run_as('authenticated', 'f0000000-0000-0000-0000-000000000001',
  $$WITH u AS (UPDATE user_mfa_factors SET secret = 'sms:+15559999999', backup_codes = ARRAY['mine'] WHERE user_id = 'f0000000-0000-0000-0000-000000000001' RETURNING 1) SELECT count(*) FROM u$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'MFA RESTRICTED a session cannot read its secret or backup codes', t.run_as('authenticated', 'f0000000-0000-0000-0000-000000000001',
  $$SELECT secret || array_to_string(backup_codes, ',') FROM user_mfa_factors WHERE user_id = 'f0000000-0000-0000-0000-000000000001'$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'MFA a session reads whether its own factor is enabled, and nobody else''s', t.run_as('authenticated', 'f0000000-0000-0000-0000-000000000001',
  $$SELECT string_agg(user_id::text || ':' || enabled, ',') FROM user_mfa_factors$$), 'f0000000-0000-0000-0000-000000000001:true');
SELECT t.expect(:'phase', 'MFA the server disables and rewrites a factor', t.run_as('service_role', NULL,
  $$WITH u AS (UPDATE user_mfa_factors SET enabled = false, backup_codes = ARRAY['x'] WHERE user_id = 'f0000000-0000-0000-0000-000000000001' RETURNING 1) SELECT count(*) FROM u$$), '1');
SELECT t.expect(:'phase', 'MFA RESTRICTED anon cannot touch the code table', t.run_as('anon', NULL,
  $$SELECT count(*) FROM sms_otp_codes$$), 'ERROR 42501');
