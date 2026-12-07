/**
 * LAW: A JOIN READS THE RECORDED REFERRAL BEFORE THE OWNER FALLBACK (2026-12-07).
 *
 * Dan, 2026-12-07: "WHY WOULD THEY BE UNDER ME IF THEY SIGNED UP WITH THE
 * AGENTS PROMO CODE?!" The invite was on record; the join only looked at a code
 * passed to it as an argument, so any new caller that forgot the argument put
 * an agent's player under the club owner. It happened in October, November and
 * December, through a different caller each time.
 *
 * What this pins:
 *   1. Migration 20261207180824 makes every member-creating door ask
 *      fn_club_recorded_upline first, in the database, whoever the caller is.
 *   2. From here on, a migration that inserts a club member or redefines one of
 *      those doors must still ask it. A door that writes the owner without
 *      asking fails this test.
 *   3. The claim and the join take the same per-player lock, so neither can
 *      miss the other.
 *   4. An invite is verified whether the player verified before or after the
 *      join (fn_club_invite_mark_verified, 20261207193153).
 *
 * Behaviour proof on the real function bodies:
 * scripts/ci/test-recorded-referral-placement.py
 * (.github/workflows/a-join-reads-the-recorded-referral-first.yml).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const SELF = '20261207180824_every_club_join_reads_the_recorded_referral_first.sql';
const MIG = readFileSync(resolve(DIR, SELF), 'utf8');
const ASK = 'fn_club_recorded_upline(';

/** Doors whose newest body must ask, or (for the claim) must serialize. */
const DOORS: Record<string, string[]> = {
  fn_join_club_membership_impl: [ASK],
  fn_ca_signup_bonus: [ASK],
  fn_sp_grant_promo_signup_chips: [ASK],
  fn_redeem_club_invite_code: [ASK],
  tr_referral_recorded_settles_referral: [ASK, 'fn_club_membership_lock('],
  fn_join_club_atomic: ['club_invite_attributions', 'fn_redeem_club_invite_code('],
  fn_club_invite_mark_verified: ["a.status = 'joined' AND a.verified_at IS NULL"],
  fn_club_invite_claim: ['fn_club_membership_lock(', 'fn_club_new_member_is_unplaced('],
};

/**
 * These create a member whose upline is not a join decision: a person adding a
 * player to a named agent, the club or union owner's own row, or a chip credit
 * that the membership source guard refuses for a new member.
 */
const NOT_A_JOIN = new Set([
  'fn_agent_attach_player',
  'fn_club_owner_has_a_player_wallet',
  'fn_create_club_atomic_membership_impl',
  'fn_union_owner_holds_membership',
  'fn_credit_chips',
  'fn_transfer_chips',
  'fn_ca_horse_club_split_execute',
  'fn_ca_deleted_account_leaves_every_club',
  'preserve_historical_rakeback_wallet',
]);

const strip = (s: string) => s.replace(/--[^\n]*/g, ' ');
const FUNCTION =
  /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:\w+\.)?"?(\w+)"?\s*\([\s\S]*?\bAS\s+(\$\w*\$)([\s\S]*?)\2/gi;

function violations(sql: string): string[] {
  const out: string[] = [];
  for (const m of sql.matchAll(FUNCTION)) {
    const name = m[1].toLowerCase();
    const body = strip(m[3]);
    for (const needed of DOORS[name] ?? []) {
      if (!body.includes(needed)) out.push(`${name} no longer uses ${needed})`);
    }
    if (
      !DOORS[name] &&
      !NOT_A_JOIN.has(name) &&
      /INSERT\s+INTO\s+(?:public\.)?club_members\b/i.test(body) &&
      !body.includes(ASK)
    ) {
      out.push(`${name} creates a club member without asking ${ASK})`);
    }
  }
  return out;
}

describe('a join reads the recorded referral before the owner fallback', () => {
  it('the migration edits every door', () => {
    for (const door of Object.keys(DOORS)) {
      // Redefined whole by 20261207193153; the later-migration rule below reads it.
      if (door === 'fn_club_invite_mark_verified') continue;
      expect(MIG, door).toMatch(new RegExp(`\\(\\d+, 'public\\.${door}\\(`));
    }
    expect(MIG).toContain('COALESCE(public.fn_club_recorded_upline(p_club_id, v_uid), v_owner)');
    expect(MIG).toContain('COALESCE(public.fn_club_recorded_upline(v_kings, p_user_id), v_kingfish)');
    expect(MIG).toContain('COALESCE(public.fn_club_recorded_upline(v_kings, p_user_id), v_owner)');
  });

  it('browsers cannot ask who a player belongs under', () => {
    expect(MIG).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_club_recorded_upline\(uuid, uuid\) FROM PUBLIC, anon, authenticated;/
    );
  });

  it('no later migration brings the owner-first join back', () => {
    const later = readdirSync(DIR)
      .filter((f) => /^\d{14}_.*\.sql$/.test(f) && f > SELF)
      .sort();
    const found = later.flatMap((f) =>
      violations(readFileSync(resolve(DIR, f), 'utf8')).map((v) => `${f}: ${v}`)
    );
    expect(found).toEqual([]);
  });

  it('later definitions retain the automatic placement receipt and late refusal', () => {
    const introduction = '20261207224942_connect_blocked_invites_to_their_automatic_placements.sql';
    const perFunction: Record<string, string[]> = {
      fn_join_club_membership_impl: ['remember_club_referral('],
      fn_ca_signup_bonus: ['remember_club_referral('],
      fn_sp_grant_promo_signup_chips: ['remember_club_referral('],
      fn_redeem_club_invite_code: ['remember_club_referral('],
      tr_referral_recorded_settles_referral: ['remember_club_referral('],
      fn_club_invite_mark_verified: ['remove_blocked_invite_placement(', 'fn_club_membership_lock('],
    };
    const changed = readdirSync(DIR).filter((f) => /^\d{14}_.*\.sql$/.test(f) && f > introduction);
    for (const file of changed) {
      for (const definition of readFileSync(resolve(DIR, file), 'utf8').matchAll(FUNCTION)) {
        for (const requirement of perFunction[definition[1].toLowerCase()] ?? []) {
          expect(strip(definition[3]), `${file} ${definition[1]}`).toContain(requirement);
        }
      }
    }
  });

  it('the rule itself refuses the shape that broke', () => {
    const door = (name: string, agent: string) =>
      `CREATE OR REPLACE FUNCTION public.${name}(p uuid) RETURNS void LANGUAGE plpgsql AS $f$
       BEGIN INSERT INTO public.club_members(club_id,user_id,agent_id) VALUES (c,p,${agent}); END $f$;`;
    expect(violations(door('fn_join_club_membership_impl', 'v_owner'))).toHaveLength(1);
    expect(violations(door('fn_some_new_promo_door', 'v_owner'))).toHaveLength(1);
    expect(
      violations(door('fn_some_new_promo_door', 'COALESCE(public.fn_club_recorded_upline(c,p), v_owner)'))
    ).toEqual([]);
  });
});
