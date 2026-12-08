# 2026-12-08: Database access rules ask who is calling

Security review findings F4.1, F4.2, F5.1 to F5.7, F5.9, part of F5.12, the
database half of F2.3, and the second-factor table grants reported the same
day. Branch `security/db1-access-rules-2026-12-08`. Nothing here was applied by
hand: the four migrations reach production only by merging to protected main.

## Cause

One shape, thirteen times. A SECURITY DEFINER reader, a policy or a grant
decided access from the id the caller typed, or from "is signed in", where the
data belonged to one club, one room or one person. The definitions were read
from production's catalog on 2026-12-08 (functions, policies, grants, triggers;
no user rows).

## Fix

| Migration | Install | What it closes |
| --- | --- | --- |
| `20261208170403_club_reports_leaderboards_and_vault_readers_check_the_caller` | ordinary (functions and grants, no table lock) | F4.1 daily profit report; F4.2 Promo Vault readers; F5.3 club and union leaderboards and the folded tournament totals; F2.3 a browser edit of a verified phone or email clears the verified flag |
| `20261208170409_messenger_commander_and_club_card_writes_check_authority` | ordinary (policies on tables play does not hold) | F5.1 messenger joins; F5.4 staff-only Commander tables; F5.5 staff PIN hash and identity columns; F5.6 player-writable waitlist, entry, session and comp rows; F5.7 club card overwrite; MFA factor writes and secrets; `sms_otp_codes.user_id uuid` added (nullable); F5.12 `seed_reveals` and `hands` |
| `20261208170417_tournament_rosters_and_table_chat_follow_their_parent` | `daily-maintenance` window | F5.2 tournament rosters, registrations and the public roster view; F5.9 table chat read and post |
| `20261208171836_sms_factors_carry_the_number_they_were_enrolled_with` | ordinary (data, one statement) | binds an enabled SMS factor holding the bare word `sms` to the account's verified +1 number; 0 rows on production today |

The five PL/pgSQL leaderboard readers and the profile guard are changed by an
anchored edit of their installed text, each with its preimage md5 pinned, so a
concurrent change to one of them refuses the install instead of being
overwritten.

## Callers traced

- Leaderboards and ranks: `src/services/LeaderboardService.ts` (signed in);
  `fn_payout_leaderboard`, `fn_club_profit_drift`, `fn_club_profit_conservation`
  (service role only). Vault: `src/pages/PromoVaultPage.tsx`.
- Messenger: World Hub `src/hooks/useMessengerService.js` only.
- Commander tables: API routes and server libraries with the service role in
  Commander and World Hub; the browser reads only its own
  `commander_tournament_entries` row. 47 policies on other Commander tables read
  `commander_staff(venue_id, user_id, is_active, role)` as the querying role, so
  those columns stay selectable to `anon` and `authenticated`.
- Club cards: `ClubsService` and `ClubCardBackfill`.
- Rosters: the engine (service role) and signed-in Club Arena screens. Chat:
  `useTableChat`, World Hub `TableChatHUD`, `HorseTableTalk` (service role).
- MFA tables: World Hub API routes and `src/lib/mfa*.js` only (service role).

## What a user or room will notice

- A leaderboard, vault or roster for a club the account cannot read is empty.
- Editing the phone or email on a verified profile saves the edit and clears
  the verified flag until the server verifies the new value. Text-message codes
  are refused for that account until then (backup codes still work).
- Group creation and adding a member in the legacy messenger now work for the
  creator or an admin; before, the multi-person insert was refused.
- Another account's upsert over an existing club card is refused; first writes
  for a club with no card are unchanged.
- Nothing changes for rooms: Commander reads and writes go through its server.

## Verified

- `bash tests/sql/access-rules-2026-12-08/run.sh` on PostgreSQL 16.15: every
  case passes after each migration; the restricted cases fail before it (14 of
  15, 17 of 20, 9 of 9; the others were already refused and stay refused).
- `tests/the-access-rules-of-2026-12-08-stay-closed.law.test.ts`: 29 cases,
  run through a minimal vitest stand-in because dependencies are not installed
  in the authoring container; mutation-checked (six reopened rules, six
  failures).
- Module checks: transaction shape, function probes, window validation, banned
  dashes.

## Not verified, and left

- No statement was executed on production or on a schema copy. The required
  rehearsal is the first execution there: `verify.sql` is the readback.
- Cost. `fn_ca_can_read_tournament_roster` and `fn_ca_can_read_table_chat` run
  once per row read through a policy (one primary-key lookup and at most one
  `fn_poker_can_read_games` call). The scratch database has no rows of scale.
  Time a 2,000-row roster read and `fn_club_tournament_stats` on Backup before
  the window file merges.
- `20261208171836` should merge after the World Hub release that writes
  `sms:+1...` is live, or a factor enrolled in between keeps the bare form.
- The World Hub OTP routes do not write or filter `sms_otp_codes.user_id` yet.
- Left broad on purpose or for a client change: see the fixer report (global
  leaderboards, `commander_checkins` / `commander_games` / `commander_tables`,
  `ca_closed_player_labels`, open realtime broadcast channels F5.8, public
  buckets F5.10, helper functions F5.11 and F4.11, session liveness F2.6, the
  other tournament child tables, first-write of a club card).
