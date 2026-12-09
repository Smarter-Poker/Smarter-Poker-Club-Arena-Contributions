-- Accounts. Created inside the open signup window (2026-12-03 05:30 UTC to
-- 2027-01-02 05:30 UTC) unless a case needs otherwise, with fixed dates so the
-- proof never depends on today's date.
INSERT INTO public.profiles (id, username, alias, created_at) VALUES
  ('00000000-0000-4000-8000-0000000000f1', 'kingfish', 'KingFish', '2026-01-01 00:00+00');
INSERT INTO auth.users (id, created_at, last_sign_in_at) VALUES
  ('00000000-0000-4000-8000-0000000000f1', '2026-01-01 00:00+00', '2026-12-01 00:00+00');
INSERT INTO public.clubs (id, name, owner_id) VALUES
  ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', 'KINGS CLUB', '00000000-0000-4000-8000-0000000000f1');
INSERT INTO public.club_members (club_id, user_id, role) VALUES
  ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '00000000-0000-4000-8000-0000000000f1', 'owner');

-- p15: an account that signed in three days before this feature existed.
-- p16: an account whose earlier sign-in was ten minutes before (same sitting).
INSERT INTO public.profiles (id, username, created_at) VALUES
  ('00000000-0000-4000-8000-000000000015', 'legacy_gap', '2026-12-04 00:00+00'),
  ('00000000-0000-4000-8000-000000000016', 'legacy_same', '2026-12-04 00:00+00');
INSERT INTO auth.users (id, created_at, last_sign_in_at) VALUES
  ('00000000-0000-4000-8000-000000000015', '2026-12-04 00:00+00', '2026-12-05 10:00+00'),
  ('00000000-0000-4000-8000-000000000016', '2026-12-04 00:00+00', '2026-12-08 09:50+00');
INSERT INTO public.club_members (club_id, user_id) VALUES
  ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '00000000-0000-4000-8000-000000000015'),
  ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '00000000-0000-4000-8000-000000000016');
