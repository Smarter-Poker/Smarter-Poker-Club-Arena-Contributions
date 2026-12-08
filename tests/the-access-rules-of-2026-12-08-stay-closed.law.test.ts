/**
 * ===========================================================================
 *  LAW: A READER OR WRITER A BROWSER CAN REACH ASKS WHO IS CALLING
 * ===========================================================================
 *
 * WHAT HAPPENED. The security review of 2026-12-08 found, in the shared
 * database, thirteen places where the rule was "any signed-in account" or
 * "anyone with the public key" and the data was one club's, one room's or one
 * person's: a definer report that returned every member's daily profit for any
 * club id (F4.1), vault and leaderboard readers filtered only by the id the
 * caller typed (F4.2, F5.3), a messenger policy that let anyone add themselves
 * to any conversation (F5.1), tournament rosters and table chat readable for
 * every club (F5.2, F5.9), Commander staff tables open to the public key and
 * staff PIN hashes readable by colleagues (F5.4, F5.5), player-editable payout
 * and waitlist fields (F5.6), a storage policy that let anyone overwrite any
 * club card (F5.7), a second factor its own account could delete (MFA), and a
 * verified phone or email that stayed "verified" after a browser edit (F2.3).
 *
 * THE FIX, which this pins. Four migrations of 2026-12-08:
 *   20261208170403  functions and grants (ordinary install)
 *   20261208170409  policies and grants on ordinary tables (ordinary install)
 *   20261208170417  tournament rosters and table chat (daily-maintenance window)
 *   20261208171836  SMS factors carry their enrolled number (data, ordinary)
 *
 * HOW IT IS PINNED. For each closed door this reads the fixing migration and
 * requires the caller check in the statement that closes it, and then reads
 * EVERY LATER migration: one that redefines the same function, recreates the
 * same policy or grants the withheld privilege back must carry the same check,
 * or this fails. A source test is not the proof that the rule works; that is
 * tests/sql/access-rules-2026-12-08 (a real PostgreSQL, restricted caller
 * refused and legitimate caller served, before and after). This is what stops
 * the next migration from quietly reopening a door.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const FUNCTIONS = '20261208170403_club_reports_leaderboards_and_vault_readers_check_the_caller.sql';
const POLICIES = '20261208170409_messenger_commander_and_club_card_writes_check_authority.sql';
const WINDOW = '20261208170417_tournament_rosters_and_table_chat_follow_their_parent.sql';
const BACKFILL = '20261208171836_sms_factors_carry_the_number_they_were_enrolled_with.sql';

const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8');
/** Line comments out, dollar-quoted bodies kept: the checks live in bodies. */
const code = (sql: string) => sql.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));
const squash = (s: string) => s.replace(/\s+/g, ' ');

const ALL = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const laterThan = (f: string) => ALL.filter((x) => x > f);

/** The text of `CREATE [OR REPLACE] FUNCTION public.<name>(` up to its closing dollar tag. */
function functionBodies(sql: string, name: string): string[] {
  const out: string[] = [];
  const re = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?${name}\\s*\\(`,
    'gi'
  );
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql))) {
    const tag = /AS\s+(\$[A-Za-z_]*\$)/i.exec(sql.slice(m.index));
    if (!tag) continue;
    const start = m.index + tag.index + tag[0].length;
    const end = sql.indexOf(tag[1], start);
    out.push(sql.slice(m.index, end < 0 ? sql.length : end));
  }
  return out;
}

/** Every `CREATE POLICY <name> ON <table> ... ;` statement. */
function policyStatements(sql: string, policy: string, table: string): string[] {
  const p = policy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    `CREATE\\s+POLICY\\s+"?${p}"?\\s+ON\\s+(?:ONLY\\s+)?${table.replace('.', '\\.')}\\b[^;]*;`,
    'gi'
  );
  return sql.match(re) ?? [];
}

const F = code(read(FUNCTIONS));
const P = code(read(POLICIES));
const W = code(read(WINDOW));

describe('the access rules of 2026-12-08 stay closed', () => {
  it('every migration is one transaction with a short lock timeout and no retry', () => {
    for (const f of [FUNCTIONS, POLICIES, WINDOW, BACKFILL]) {
      const sql = read(f);
      expect((sql.match(/^BEGIN;/gm) || []).length, f).toBe(1);
      expect((sql.match(/^COMMIT;/gm) || []).length, f).toBe(1);
      expect(sql.trim().endsWith('COMMIT;'), f).toBe(true);
      expect(sql, f).toMatch(/SET LOCAL lock_timeout\s*=\s*'[12]s'/);
      expect(code(sql), f).not.toMatch(/pg_sleep|\bLOCK\s+TABLE\b/i);
      expect(sql, f).not.toMatch(/[–—]/);
    }
  });

  it('only the roster and chat migration waits for the daily break, and it names its locks', () => {
    expect(read(WINDOW)).toMatch(/^-- @install-window: daily-maintenance$/m);
    expect(read(WINDOW)).toMatch(
      /^-- @locks: public\.tournament_players, public\.tournament_registrations, public\.table_chat$/m
    );
    for (const f of [FUNCTIONS, POLICIES, BACKFILL]) {
      expect(read(f), f).not.toMatch(/@install-window/);
      expect(code(read(f)), f).not.toMatch(
        /\bON\s+public\.(tournament_players|tournaments|tables|table_seats|hand_history|clubs|chip_ledger)\b/i
      );
    }
  });

  // -------------------------------------------------------------------------
  // Functions (F4.1, F4.2, F5.3, F2.3)
  // -------------------------------------------------------------------------
  const READERS: Array<[string, RegExp, string]> = [
    [
      'fn_club_member_daily_profit_exact',
      /ca_can_read_club_production\(p_club_id\)[\s\S]*b\.user_id = \(SELECT auth\.uid\(\)\)/,
      'F4.1',
    ],
    ['ca_promo_vault_records', /fn_promo_vault_visible\(p_club_id\)/, 'F4.2'],
    ['ca_promo_vault_catalog', /fn_promo_vault_visible\(p_club_id\)/, 'F4.2'],
    [
      'fn_club_tournament_leaderboard_folded',
      /fn_can_read_club_leaderboard\(p_club_id\)/,
      'F5.3',
    ],
  ];

  it.each(READERS)('%s asks who is calling in its own body', (name, check) => {
    const bodies = functionBodies(F, name);
    expect(bodies.length, name).toBe(1);
    expect(bodies[0], name).toMatch(check);
  });

  const EDITED: Array<[string, string]> = [
    ['fn_club_leaderboard_period_v2', 'fn_can_read_club_leaderboard(p_club_id)'],
    ['fn_club_leaderboard_by_dates', 'fn_can_read_club_leaderboard(p_club_id)'],
    ['fn_club_leaderboard_period', 'fn_can_read_club_leaderboard(p_club_id)'],
    ['fn_union_leaderboard_period_v2', 'fn_can_read_union_leaderboard(p_union_id)'],
    ['fn_union_leaderboard_period', 'fn_can_read_union_leaderboard(p_union_id)'],
  ];

  it.each(EDITED)('%s gains its guard by an anchored edit that is pinned, checked and probed', (name, guard) => {
    const raw = read(FUNCTIONS);
    // The preimage is pinned in the header and inside the transaction.
    expect(raw).toMatch(new RegExp(`^-- @replaces-md5: public\\.${name}\\([^)]*\\)=[0-9a-f]{32}$`, 'm'));
    // The edit reads the installed text and refuses unless the anchor occurs once.
    expect(F).toMatch(
      new RegExp(
        `pg_get_functiondef\\('public\\.${name}\\([^']*\\)'::regprocedure\\);[\\s\\S]{0,260}ACCESS_RULES_ANCHOR_MISSING: ${name}`
      )
    );
    // The guard is the first statement and returns nothing to a refused caller.
    expect(F).toContain(`IF NOT public.${guard} THEN\\n    RETURN;\\n  END IF;`);
    // The postcondition names the function and the probe executes it.
    expect(F).toMatch(new RegExp(`'public\\.${name}\\(`));
    expect(raw).toMatch(new RegExp(`^-- @probe-for: public\\.${name}$`, 'm'));
  });

  it('the two authority readers answer only for the caller and fail closed', () => {
    for (const name of ['fn_can_read_club_leaderboard', 'fn_can_read_union_leaderboard']) {
      const [body] = functionBodies(F, name);
      expect(body, name).toBeTruthy();
      // One argument: the club or union. Never a user id to ask about.
      expect(body, name).toMatch(new RegExp(`${name}\\(p_(club|union)_id uuid\\)`));
      expect(body, name).toMatch(/SECURITY DEFINER/);
      expect(body, name).toMatch(/SET search_path TO 'public', 'pg_temp'/);
      // A caller with no identity is refused unless it is a server job.
      expect(squash(body), name).toMatch(/public\.fn_caller_is_engine\(\) OR \( auth\.uid\(\) IS NOT NULL AND/);
      expect(F).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${name}\\(uuid\\) FROM PUBLIC, anon;`));
    }
    const [club] = functionBodies(F, 'fn_can_read_club_leaderboard');
    // Horses are players: the rule reads membership, never is_horse.
    expect(F).not.toMatch(/is_horse/);
    expect(club).toMatch(/COALESCE\(cm\.status, 'approved'\) IN \('active', 'approved'\)/);
  });

  it('nobody without a session executes the club leaderboard', () => {
    expect(squash(F)).toContain(
      'REVOKE EXECUTE ON FUNCTION public.fn_club_leaderboard_period_v2(uuid,text,text,integer,integer) FROM PUBLIC, anon;'
    );
  });

  it('a browser edit of a verified phone or email is saved and no longer trusted', () => {
    expect(F).toContain("E'  IF public.fn_is_service_context() THEN RETURN NEW; END IF;\\n'");
    expect(F).toMatch(/OLD\.phone_verified IS TRUE[\s\S]{0,400}NEW\.phone_verified := false;/);
    expect(F).toMatch(/OLD\.email_verified IS TRUE[\s\S]{0,400}NEW\.email_verified := false;/);
    // Compared on digits, so a reformatted number that is the same number stays verified.
    expect(F).toContain("regexp_replace(COALESCE(NEW.phone, ''''), ''[^0-9]'', '''', ''g'')");
    expect(read(FUNCTIONS)).toMatch(
      /^-- @probe-exempt: public\.fn_guard_profile_privileged_columns \S.{20,}$/m
    );
  });

  // -------------------------------------------------------------------------
  // Policies and grants on ordinary tables (F5.1, F5.4 to F5.7, MFA)
  // -------------------------------------------------------------------------
  it('a messenger participant is added by the creator or an admin, and edits only read state', () => {
    expect(P).toMatch(/DROP POLICY IF EXISTS "Users can join conversations" ON public\.messenger_participants;/);
    const [pol] = policyStatements(P, 'messenger_participants_added_by_creator_or_admin', 'public.messenger_participants');
    expect(squash(pol)).toContain(
      'FOR INSERT TO authenticated WITH CHECK (public.fn_messenger_may_add_participant(conversation_id))'
    );
    const [fn] = functionBodies(P, 'fn_messenger_may_add_participant');
    expect(squash(fn)).toMatch(/auth\.uid\(\) IS NOT NULL AND p_conversation_id IS NOT NULL/);
    expect(fn).toMatch(/c\.created_by = auth\.uid\(\)/);
    expect(fn).toMatch(/mp\.role IN \('owner', 'admin'\)/);
    expect(squash(P)).toContain('REVOKE UPDATE ON public.messenger_participants FROM authenticated;');
    expect(squash(P)).toContain(
      'GRANT UPDATE (last_read_at, last_read_message_id, is_muted, settings) ON public.messenger_participants TO authenticated;'
    );
  });

  const STAFF_ONLY = [
    'commander_shift_handoffs',
    'commander_staff_shifts',
    'commander_time_clock',
    'commander_seat_preferences',
    'commander_venue_settings',
  ];

  it.each(STAFF_ONLY)('%s is read by the room staff and never by anon', (table) => {
    const [pol] = policyStatements(P, `${table}_select`, `public.${table}`);
    expect(pol, table).toBeTruthy();
    expect(squash(pol)).toMatch(/FOR SELECT TO authenticated USING \(/);
    expect(pol).toMatch(/fn_user_is_active_staff_at_venue\(/);
    expect(pol).not.toMatch(/USING\s*\(\s*true\s*\)/i);
    expect(squash(P)).toMatch(
      new RegExp(`REVOKE ALL ON [^;]*public\\.${table}\\b[^;]* FROM anon;`)
    );
  });

  it('staff credentials and identity documents are not selectable by a browser role', () => {
    const s = squash(P);
    expect(s).toContain('REVOKE ALL ON public.commander_staff FROM anon, authenticated;');
    const grants = s.match(/GRANT SELECT \([^)]*\) ON public\.commander_staff TO (anon|authenticated);/g) ?? [];
    expect(grants.length).toBe(2);
    for (const g of grants) {
      expect(g).not.toMatch(/pin_hash|pin_code|id_number|id_type|id_state|id_expiry|date_of_birth|email|phone|qr_code/);
      // The columns 47 other Commander policies read as the querying role.
      for (const col of ['venue_id', 'user_id', 'is_active', 'role']) expect(g).toContain(col);
    }
    expect(s).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL)[^;]*ON public\.commander_staff TO (anon|authenticated)/);
  });

  it('a player does not write their own Commander waitlist, entry, session or comp rows', () => {
    expect(squash(P)).toContain(
      'REVOKE INSERT, UPDATE, DELETE ON public.commander_waitlist, public.commander_tournament_entries, public.commander_player_sessions, public.commander_comp_redemptions FROM anon, authenticated;'
    );
    for (const [policy, table] of [
      ['captain_waitlist_update', 'public.commander_waitlist'],
      ['captain_entries_update', 'public.commander_tournament_entries'],
      ['captain_sessions_update', 'public.commander_player_sessions'],
      ['captain_sessions_insert', 'public.commander_player_sessions'],
      ['comp_redemptions_insert', 'public.commander_comp_redemptions'],
    ] as const) {
      const [pol] = policyStatements(P, policy, table);
      expect(pol, policy).toMatch(/fn_user_is_active_staff_at_venue\(/);
      expect(pol, policy).not.toMatch(/player_id\s*=/);
      expect(pol, policy).toMatch(/WITH CHECK/);
    }
  });

  it('a club card is overwritten by its uploader or by authority over the club its path names', () => {
    expect(P).toMatch(/USING \(\s*bucket_id = 'club-assets'\s*AND name LIKE 'club-cards\/%'\s*AND public\.fn_ca_can_overwrite_club_card\(name, owner\)\s*\)/);
    expect(P).toMatch(/WITH CHECK \(\s*bucket_id = 'club-assets'\s*AND name LIKE 'club-cards\/%'\s*AND public\.fn_ca_can_overwrite_club_card\(name, owner\)\s*\)/);
    const [fn] = functionBodies(P, 'fn_ca_can_overwrite_club_card');
    expect(squash(fn)).toMatch(/auth\.uid\(\) IS NOT NULL AND \( p_object_owner = auth\.uid\(\)/);
    expect(fn).toContain("substring(p_object_name FROM '^club-cards/([0-9]{1,12})-card')");
    expect(fn).toMatch(/cm\.role IN \('owner', 'co_owner', 'admin'\)/);
  });

  it('the second factor is written by the server only and its secrets are not selectable', () => {
    const s = squash(P);
    for (const policy of ['users_insert_own_mfa', 'users_update_own_mfa', 'users_delete_own_mfa'])
      expect(s).toContain(`DROP POLICY IF EXISTS ${policy} ON public.user_mfa_factors;`);
    expect(s).toContain('REVOKE ALL ON public.user_mfa_factors FROM anon, authenticated;');
    const [grant] = s.match(/GRANT SELECT \([^)]*\) ON public\.user_mfa_factors TO authenticated;/) ?? [];
    expect(grant).toBeTruthy();
    expect(grant).not.toMatch(/secret|backup_codes/);
    expect(grant).toMatch(/user_id/);
    expect(grant).toMatch(/enabled/);
    expect(s).toContain('ALTER TABLE public.sms_otp_codes ADD COLUMN IF NOT EXISTS user_id uuid;');
    expect(s).toContain('REVOKE ALL ON public.sms_otp_codes FROM anon, authenticated;');
  });

  it('the factor backfill writes only what it counted and only verified +1 numbers', () => {
    const b = code(read(BACKFILL));
    expect(b).toMatch(/SET secret = 'sms:' \|\| p\.phone/);
    expect((b.match(/f\.secret = 'sms'/g) || []).length).toBe(3);
    expect((b.match(/p\.phone_verified IS TRUE/g) || []).length).toBe(3);
    expect((b.match(/p\.phone ~ '\^\\\+1\[0-9\]\{10\}\$'/g) || []).length).toBe(3);
    expect(b).toMatch(/SMS_FACTOR_BACKFILL_COUNT_MISMATCH/);
    expect(b).not.toMatch(/\bDELETE\b|\bbackup_codes\b|\benabled\s*=/i);
  });

  // -------------------------------------------------------------------------
  // Rosters and chat (F5.2, F5.9)
  // -------------------------------------------------------------------------
  it('tournament rosters are read by the player or by a caller who may read the tournament', () => {
    for (const [policy, table] of [
      ['tournament_players_select', 'public.tournament_players'],
      ['tournament_registrations_read_follows_the_tournament', 'public.tournament_registrations'],
    ] as const) {
      const [pol] = policyStatements(W, policy, table);
      expect(squash(pol), policy).toContain(
        'USING ( user_id = (SELECT auth.uid()) OR public.fn_ca_can_read_tournament_roster(tournament_id) )'
      );
    }
    expect(W).toMatch(/DROP POLICY IF EXISTS "Public view registrations" ON public\.tournament_registrations;/);
    // The definer view carries the same filter; it would otherwise return every row.
    expect(squash(W)).toMatch(
      /CREATE OR REPLACE VIEW public\.tournament_players_public WITH \(security_invoker = false\) AS[\s\S]*WHERE tp\.user_id = \( SELECT auth\.uid\(\) AS uid\) OR public\.fn_ca_can_read_tournament_roster\(tp\.tournament_id\);/
    );
    const [fn] = functionBodies(W, 'fn_ca_can_read_tournament_roster');
    expect(fn).toMatch(/t\.club_id IS NULL AND t\.union_id IS NULL/);
    expect(fn).toMatch(/fn_poker_can_read_games\(COALESCE\(t\.union_id, t\.club_id\)\)/);
    expect(fn).toMatch(/NOT COALESCE\(t\.is_private, false\)/);
    expect(fn).not.toMatch(/is_horse/);
  });

  it('table chat is read and posted only for a table the caller may read', () => {
    expect(W).toMatch(/DROP POLICY IF EXISTS chat_read_all ON public\.table_chat;/);
    const [readPol] = policyStatements(W, 'table_chat_read_follows_its_table', 'public.table_chat');
    expect(squash(readPol)).toContain('FOR SELECT TO authenticated USING (public.fn_ca_can_read_table_chat(table_id))');
    const [post] = policyStatements(W, 'table_chat_insert', 'public.table_chat');
    for (const part of [
      'user_id = (SELECT auth.uid())',
      "message_type = 'player'",
      'NOT public.fn_table_chat_is_silenced(table_id)',
      'public.fn_ca_can_read_table_chat(table_id)',
    ])
      expect(squash(post)).toContain(part);
    const [fn] = functionBodies(W, 'fn_ca_can_read_table_chat');
    expect(squash(fn)).toMatch(/public\.fn_caller_is_engine\(\) OR \( auth\.uid\(\) IS NOT NULL AND EXISTS/);
  });

  // -------------------------------------------------------------------------
  // No later migration reopens a door.
  // -------------------------------------------------------------------------
  const GUARDED_FUNCTIONS: Array<[string, RegExp, string]> = [
    ['fn_club_member_daily_profit_exact', /ca_can_read_club_production|fn_can_read_club_leaderboard/, FUNCTIONS],
    ['ca_promo_vault_records', /fn_promo_vault_(visible|can_manage)/, FUNCTIONS],
    ['ca_promo_vault_catalog', /fn_promo_vault_(visible|can_manage)/, FUNCTIONS],
    ['fn_club_tournament_leaderboard_folded', /fn_can_read_club_leaderboard/, FUNCTIONS],
    ['fn_club_leaderboard_period_v2', /fn_can_read_club_leaderboard\(p_club_id\)/, FUNCTIONS],
    ['fn_club_leaderboard_by_dates', /fn_can_read_club_leaderboard\(p_club_id\)/, FUNCTIONS],
    ['fn_club_leaderboard_period', /fn_can_read_club_leaderboard\(p_club_id\)/, FUNCTIONS],
    ['fn_union_leaderboard_period_v2', /fn_can_read_union_leaderboard\(p_union_id\)/, FUNCTIONS],
    ['fn_union_leaderboard_period', /fn_can_read_union_leaderboard\(p_union_id\)/, FUNCTIONS],
    ['fn_guard_profile_privileged_columns', /NEW\.phone_verified := false;[\s\S]*NEW\.email_verified := false;/, FUNCTIONS],
    ['fn_can_read_club_leaderboard', /auth\.uid\(\) IS NOT NULL/, FUNCTIONS],
    ['fn_can_read_union_leaderboard', /auth\.uid\(\) IS NOT NULL/, FUNCTIONS],
    ['fn_messenger_may_add_participant', /auth\.uid\(\) IS NOT NULL/, POLICIES],
    ['fn_ca_can_overwrite_club_card', /auth\.uid\(\) IS NOT NULL/, POLICIES],
    ['fn_ca_can_read_tournament_roster', /fn_poker_can_read_games/, WINDOW],
    ['fn_ca_can_read_table_chat', /auth\.uid\(\) IS NOT NULL/, WINDOW],
  ];

  it('a later redefinition of a guarded function keeps its caller check', () => {
    const problems: string[] = [];
    for (const [name, check, from] of GUARDED_FUNCTIONS) {
      for (const f of laterThan(from)) {
        if ([FUNCTIONS, POLICIES, WINDOW, BACKFILL].includes(f)) continue;
        const sql = code(read(f));
        if (!sql.includes(name)) continue;
        for (const body of functionBodies(sql, name))
          if (!check.test(body)) problems.push(`${f} redefines ${name} without its caller check`);
      }
    }
    expect(problems).toEqual([]);
  });

  const GUARDED_POLICY_TABLES: Array<[string, RegExp, string]> = [
    ['public.messenger_participants', /fn_messenger_may_add_participant|fn_user_in_conversation|fn_user_is_conversation_admin|auth\.uid\(\)\) = user_id/, POLICIES],
    ['public.commander_shift_handoffs', /fn_user_is_active_staff_at_venue|service_role/, POLICIES],
    ['public.commander_staff_shifts', /fn_user_is_active_staff_at_venue|service_role/, POLICIES],
    ['public.commander_time_clock', /fn_user_is_active_staff_at_venue|service_role/, POLICIES],
    ['public.commander_venue_settings', /fn_user_is_active_staff_at_venue|service_role/, POLICIES],
    ['public.user_mfa_factors', /FOR SELECT|service_role/, POLICIES],
    ['public.tournament_players', /fn_ca_can_read_tournament_roster|AS RESTRICTIVE|service_role/, WINDOW],
    ['public.tournament_registrations', /fn_ca_can_read_tournament_roster|service_role/, WINDOW],
    ['public.table_chat', /fn_ca_can_read_table_chat|service_role/, WINDOW],
  ];

  it('a later policy on a closed table keeps the rule, and a later grant does not hand the write back', () => {
    const problems: string[] = [];
    for (const [table, check, from] of GUARDED_POLICY_TABLES) {
      const t = table.replace('.', '\\.');
      for (const f of laterThan(from)) {
        if ([FUNCTIONS, POLICIES, WINDOW, BACKFILL].includes(f)) continue;
        const sql = code(read(f));
        if (!sql.includes(table.split('.')[1])) continue;
        const created = sql.match(new RegExp(`CREATE\\s+POLICY\\s+[^;]*?\\bON\\s+${t}\\b[^;]*;`, 'gi')) ?? [];
        for (const stmt of created)
          if (!check.test(stmt)) problems.push(`${f} creates a policy on ${table} without the rule`);
      }
    }
    const WITHHELD =
      /GRANT\s+(?:ALL|[^;]*\b(?:INSERT|UPDATE|DELETE)\b)[^;]*\bON\s+(?:TABLE\s+)?[^;]*public\.(commander_staff|commander_waitlist|commander_tournament_entries|commander_player_sessions|commander_comp_redemptions|user_mfa_factors|sms_otp_codes|seed_reveals|hands)\b[^;]*\bTO\b[^;]*\b(anon|authenticated)\b/i;
    for (const f of laterThan(POLICIES)) {
      if ([FUNCTIONS, POLICIES, WINDOW, BACKFILL].includes(f)) continue;
      if (WITHHELD.test(code(read(f)))) problems.push(`${f} grants a withheld write back to a browser role`);
    }
    expect(problems).toEqual([]);
  });
});
