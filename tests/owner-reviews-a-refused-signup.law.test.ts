/**
 * THE OWNER REVIEWS A REFUSED SIGNUP (Dan, 2026-12-03 16:23 America/Chicago,
 * HARD LAW).
 *
 * "FINISH UP ANY AND ALL UNFINISHED WORK, AND THEN GO AHEAD AND FULLY BUILD,
 * FIX AND ENHANCE ALL OF THESE AND MAKE SURE THEY ARE FULLY WIRED IN AND
 * TESTED BEFORE CLAIMING SUCCESS."
 *
 * The 25 signup chips are for new players only (20261203201340), so a new
 * account on a phone number or device that already has an older account is
 * held. Two real people can share one device: the KINGS CLUB owner and the
 * Midway Union owner may rule on a held signup. Nobody may rule on an account
 * older than the law it claims under.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const DIR = resolve(ROOT, 'supabase/migrations');
const FILE = readdirSync(DIR).filter((f) => f.endsWith('_owner_reviews_a_refused_signup.sql'));
const sql = readFileSync(resolve(DIR, FILE[0] ?? ''), 'utf8');
const body = (name: string) => {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf('$function$;', start));
};
const review = body('fn_bankroll_challenge_review');
const network = body('fn_ca_signup_bonus_same_network');
const door = body('fn_ca_signup_bonus');
const campaign = body('fn_sp_grant_promo_signup_chips');
const board = body('fn_bankroll_challenge_board');

describe('the owner reviews a refused signup', () => {
  it('is one migration that is newer than the law it amends', () => {
    expect(FILE).toHaveLength(1);
    expect(FILE[0] > '20261203201340').toBe(true);
    expect(sql).not.toMatch(
      /cron\.schedule|CREATE TRIGGER|ALTER TABLE public\.(?!ca_signup_bonus_reviews)/
    );
    expect(sql).not.toContain('@install-window');
  });

  it('keeps rulings in a table only the service role can touch', () => {
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.ca_signup_bonus_reviews (');
    expect(sql).toContain(
      "decision         text NOT NULL CHECK (decision IN ('approved', 'denied'))"
    );
    expect(sql).toContain('decided_by       uuid NOT NULL');
    expect(sql).toContain('ALTER TABLE public.ca_signup_bonus_reviews ENABLE ROW LEVEL SECURITY;');
    expect(sql).toContain(
      'REVOKE ALL ON public.ca_signup_bonus_reviews FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(sql).toContain(
      'GRANT SELECT, INSERT, UPDATE ON public.ca_signup_bonus_reviews TO service_role;'
    );
    expect(sql).not.toMatch(/CREATE POLICY[^;]*ca_signup_bonus_reviews/);
  });

  it('lets only the club owner and the union owner rule', () => {
    expect(review).toContain('v_uid uuid := auth.uid();');
    expect(review).toContain('v_uid IS NOT DISTINCT FROM v_kingfish');
    expect(review).toContain('u.id = v_union AND u.owner_id = v_uid');
    // Co-owners and admins read the board; they do not rule.
    expect(review).not.toMatch(/co_owner|'admin'|cm\.role/);
    const gate = review.indexOf("'status', 'not_allowed'");
    expect(gate).toBeGreaterThan(-1);
    expect(review.indexOf('INSERT INTO public.ca_signup_bonus_reviews')).toBeGreaterThan(gate);
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_bankroll_challenge_review(uuid, text, text) FROM PUBLIC, anon;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_bankroll_challenge_review(uuid, text, text) TO authenticated, service_role;'
    );
  });

  it('never rules on an account older than the law', () => {
    expect(review).toContain("v_kf_from   constant timestamptz := '2026-12-03 00:55:00+00';");
    expect(review).toContain("v_open_from constant timestamptz := '2026-12-03 05:30:00+00';");
    expect(review).toContain("v_open_to   constant timestamptz := '2027-01-02 05:30:00+00';");
    expect(review).toContain('LEAST(v_profile.created_at, v_auth_created) >= v_open_from');
    expect(review).toContain('GREATEST(v_profile.created_at, v_auth_created) < v_open_to');
    expect(review).toContain('LEAST(v_profile.created_at, v_auth_created) >= v_kf_from');
    const law = review.indexOf("'status', 'outside_the_law'");
    expect(law).toBeGreaterThan(-1);
    expect(review.indexOf('INSERT INTO public.ca_signup_bonus_reviews')).toBeGreaterThan(law);
    expect(review.indexOf('public.fn_ca_signup_bonus(p_user_id)')).toBeGreaterThan(law);
  });

  it('rules only on a held signup, refuses in a freeze, and pays through the door alone', () => {
    expect(review).toContain('public.fn_platform_frozen() OR public.fn_entry_purchases_frozen()');
    expect(review).toContain("'status', 'already_paid'");
    expect(review).toContain("'status', 'not_held'");
    expect(review).toContain("p_decision NOT IN ('approved', 'denied')");
    // It never moves chips itself: the door does, with every other rule intact.
    expect(review).not.toMatch(/fn_promo_disburse|chip_ledger|club_members|chip_balance/);
    expect(review).toContain('v_door := public.fn_ca_signup_bonus(p_user_id);');
    expect(review).toContain('EXCEPTION WHEN OTHERS THEN');
    expect(review).toContain(
      "PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);"
    );
    expect(review.indexOf("IF p_decision = 'denied' THEN")).toBeLessThan(
      review.indexOf('v_door := public.fn_ca_signup_bonus(p_user_id);')
    );
  });

  it('teaches both doors the ruling without touching the account-age law', () => {
    expect(door).toContain(
      'SELECT r.decision INTO v_review FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id;'
    );
    expect(door).toContain("IF v_review IS DISTINCT FROM 'approved' THEN");
    expect(door).toContain("'status', 'review_denied'");
    // The age test still runs first and still reads auth.users.
    const age = door.indexOf("'signed_up_before_the_law'");
    expect(age).toBeGreaterThan(-1);
    expect(door.indexOf('public.ca_signup_bonus_reviews')).toBeGreaterThan(age);
    expect(door).toContain('LEAST(v_profile.created_at, v_auth_created) >= v_open_from');
    expect(door).toContain('NEW_PLAYERS_ONLY_20261203');
    // The review is read before any membership or chip write.
    for (const write of ['INSERT INTO public.club_members', 'public.fn_promo_disburse(']) {
      expect(door.indexOf(write), write).toBeGreaterThan(door.indexOf("'status', 'review_denied'"));
    }

    expect(campaign).toContain("'status', 'review_denied'");
    expect(campaign).toContain("IS DISTINCT FROM 'approved'");
    const cutoff = campaign.indexOf("< '2026-11-23 06:00:00+00'::timestamptz, true)");
    expect(cutoff).toBeGreaterThan(-1);
    expect(campaign.indexOf('public.ca_signup_bonus_reviews')).toBeGreaterThan(cutoff);
    expect(campaign.indexOf('public.fn_promo_disburse(')).toBeGreaterThan(
      campaign.indexOf("'status', 'review_denied'")
    );
  });

  it('keeps the network match a flag that refuses nobody', () => {
    expect(network).toContain('STABLE');
    expect(network).toContain('other.ip = mine.ip AND other.user_id <> mine.user_id');
    expect(network).toContain("COALESCE(mine.ip, '') <> ''");
    expect(network).toContain("other.last_seen >= v_created - interval '30 days'");
    expect(network).not.toMatch(/INSERT INTO|UPDATE |DELETE FROM/);
    expect(door).not.toContain('fn_ca_signup_bonus_same_network');
    expect(campaign).not.toContain('fn_ca_signup_bonus_same_network');
    expect(review).not.toContain('fn_ca_signup_bonus_same_network');
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus_same_network(uuid) FROM PUBLIC, anon, authenticated;'
    );
  });

  it('shows the owner the reason, the ruling and who may rule, read only', () => {
    expect(board).toContain("'existing_reason', s.existing_reason,");
    expect(board).toContain("'same_network', COALESCE(s.same_network, false),");
    expect(board).toContain(
      "jsonb_build_object('decision', s.review_decision, 'decided_at', s.review_decided_at)"
    );
    expect(board).toContain("'can_review', (v_uid = v_kingfish");
    expect(board).toContain("WHEN s.review_decision = 'denied' THEN 'review_denied'");
    expect(board).toContain("WHEN s.review_decision = 'approved' THEN 'approved_by_owner'");
    expect(board).toContain(
      "WHEN s.existing_reason IS NOT NULL AND s.review_decision IS DISTINCT FROM 'approved' THEN 'existing_player'"
    );
    expect(board).not.toMatch(
      /fn_promo_disburse|fn_ca_signup_bonus\(|fn_bankroll_challenge_review|INSERT INTO|UPDATE public\.|DELETE FROM/
    );
    expect((board.match(/LIMIT 500/g) ?? []).length).toBe(2);
    expect(board).toContain("cm.role IN ('owner', 'co_owner', 'admin')");
  });

  it('declares what it replaces and writes the rule down', () => {
    expect(sql).toContain(
      '-- @replaces-md5: public.fn_ca_signup_bonus(uuid)=af703c4ee24ead6ae88d76dded2e7dea'
    );
    expect(sql).toContain(
      '-- @replaces-md5: public.fn_bankroll_challenge_board()=ec5f9c5d3072caefc0a84a9f347a8a34'
    );
    expect(sql).toContain(
      '-- @replaces-md5: public.fn_sp_grant_promo_signup_chips(uuid,text)=db078967db53d258a1922bb7dde45aca'
    );
    for (const name of [
      'fn_bankroll_challenge_review',
      'fn_ca_signup_bonus_same_network',
      'fn_ca_signup_bonus',
      'fn_bankroll_challenge_board',
      'fn_sp_grant_promo_signup_chips',
    ]) {
      expect(sql, name).toContain(`-- @probe-for: public.${name}\n`);
    }
    const doc = readFileSync(resolve(ROOT, 'docs/BANKROLL-CHALLENGE-RULES.md'), 'utf8');
    expect(doc).toContain('## Owner Review');
    expect(doc).toContain('`fn_bankroll_challenge_review`');
    expect(doc).toContain('cannot be approved');
    expect(doc + sql).not.toMatch(/—/);
  });
});
