-- Two clubs, two unions' worth of people. a* belong to club A, b* to club B.
INSERT INTO profiles (id, role, username, phone, phone_verified) VALUES
 ('a0000000-0000-0000-0000-000000000001', NULL, 'a_owner',  '+1 (555) 010-0001', true),
 ('a0000000-0000-0000-0000-000000000002', NULL, 'a_member', '+15550100002', true),
 ('b0000000-0000-0000-0000-000000000001', NULL, 'b_member', NULL, false),
 ('c0000000-0000-0000-0000-000000000001', NULL, 'stranger', NULL, false);
INSERT INTO clubs (id, club_id, name, owner_id) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000000', 111, 'Club A', 'a0000000-0000-0000-0000-000000000001'),
 ('bbbbbbbb-0000-0000-0000-000000000000', 222, 'Club B', 'b0000000-0000-0000-0000-000000000009');
INSERT INTO club_members (club_id, user_id, role, status) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000001', 'owner', 'active'),
 ('aaaaaaaa-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000002', 'member', 'active'),
 ('bbbbbbbb-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-000000000001', 'member', 'active');
INSERT INTO player_stats_snapshots (user_id, club_id, snapshot_date, total_winnings, total_losses) VALUES
 ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000000', DATE '2026-12-01', 100, 50),
 ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000000', DATE '2026-12-02', 180, 60),
 ('a0000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000000', DATE '2026-12-01', 10, 40),
 ('a0000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000000', DATE '2026-12-02', 10, 90);
INSERT INTO player_stats (user_id, club_id, hands_played, total_winnings, total_losses) VALUES
 ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000000', 500, 180, 60),
 ('a0000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000000', 300, 10, 90);
INSERT INTO promo_vault_catalog (item_key, category, label, sort_order) VALUES ('ticket', 'feature', 'Ticket', 1);
INSERT INTO promo_vault_inventory VALUES ('aaaaaaaa-0000-0000-0000-000000000000', 'ticket', 7);
INSERT INTO promo_vault_records (club_id, action, item_key, quantity, diamonds_spent, actor_user_id, recipient_user_id, note) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000000', 'grant', 'ticket', 1, 10, 'a0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002', 'staff note');
INSERT INTO smarter_private.club_tournament_leaderboard_state VALUES (true, now());
INSERT INTO smarter_private.club_tournament_leaderboard_totals VALUES
 ('aaaaaaaa-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000002', 3, 1, 2, 2, 500, 300, 400, 'a_member');
GRANT SELECT, UPDATE ON profiles TO authenticated, service_role;
CREATE TRIGGER trg_guard_profile_privileged_columns BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION fn_guard_profile_privileged_columns();
UPDATE profiles SET email = 'a_member@example.com', email_verified = true WHERE id = 'a0000000-0000-0000-0000-000000000002';
