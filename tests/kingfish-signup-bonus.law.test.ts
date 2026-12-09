/**
 * EVERY NEW PLAYER WHO SIGNS UP UNDER KINGFISH GETS 25 CHIPS, AUTOMATICALLY,
 * FROM THE UNION PROMO WALLET (Dan, 2026-12-02, HARD LAW).
 *
 * Dan, verbatim: "anytime a player signs up under kingfish every new player
 * gets 25 chips when they sign up under kingfish automatically, and its paid
 * for out of the union promo wallet. make this a new hard law, and fully
 * implement it for players who sign up under me only." and "they have to
 * verify there phone number and email to qualify."
 *
 * Pins migration 20261203010144:
 *   1. WHO: profiles.referred_by is the KINGS CLUB owner, the account is new,
 *      and both the phone and the email are verified. Nobody else.
 *   2. HOW MUCH AND FROM WHERE: exactly 25, from the Midway Union promo
 *      wallet, through the sanctioned fn_promo_disburse.
 *   3. ONCE: sp_signup_welcome_back_awards stays the one lifetime guard for
 *      signup chips, with the verified phone and device identity claim.
 *   4. AUTOMATIC: the phone verification and the club join each ask the door
 *      themselves; nothing scheduled pays or repairs it (CLAUDE.md 10.12).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const DIR = resolve(ROOT, 'supabase/migrations');
const MIGRATION = '20261203010144_kingfish_signup_bonus_25_chips_from_union_promo_wallet.sql';
const sql = readFileSync(resolve(DIR, MIGRATION), 'utf8');

const doorStart = sql.indexOf(
  'CREATE OR REPLACE FUNCTION public.fn_ca_kingfish_signup_bonus(p_user_id uuid)'
);
const doorEnd = sql.indexOf('$function$;', doorStart);
const door = sql.slice(doorStart, doorEnd);
const eventStart = sql.indexOf(
  'CREATE OR REPLACE FUNCTION public.fn_ca_kingfish_signup_bonus_on_event()'
);
const event = sql.slice(eventStart, sql.indexOf('$function$;', eventStart));

describe('every new player who signs up under KingFish gets 25 chips from the union promo wallet', () => {
  it('is registered as a money function before it is created, and only the service role may call it', () => {
    const reg = sql.indexOf('INSERT INTO public.ca_money_rpc_registry');
    expect(reg).toBeGreaterThan(-1);
    expect(doorStart).toBeGreaterThan(reg);
    expect(door).toContain('IF NOT public.fn_caller_is_engine() THEN');
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_kingfish_signup_bonus(uuid) FROM PUBLIC, anon, authenticated;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_ca_kingfish_signup_bonus(uuid) TO service_role;'
    );
  });

  it('pays only a player who signed up under KingFish, the owner of KINGS CLUB', () => {
    expect(door).toContain("v_kings    constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';");
    expect(door).toMatch(/SELECT c\.owner_id[\s\S]{0,160}INTO v_kingfish/);
    const refused = door.indexOf("'not_signed_up_under_kingfish'");
    expect(refused).toBeGreaterThan(-1);
    expect(door).toContain('v_profile.referred_by IS DISTINCT FROM v_kingfish');
    // refused before any lock, identity claim or payment
    expect(refused).toBeLessThan(door.indexOf('fn_club_membership_lock'));
    expect(refused).toBeLessThan(door.indexOf('fn_promo_disburse('));
  });

  it('pays only a new player: an account created before the order never qualifies', () => {
    expect(door).toContain("v_law_from constant timestamptz := '2026-12-03 00:55:00+00';");
    expect(door).toContain('v_profile.created_at < v_law_from');
  });

  it('requires a verified phone before any payment (the 2026-12-02 email condition is retired)', () => {
    const phone = door.indexOf("'phone_not_verified'");
    const pay = door.indexOf('fn_promo_disburse(');
    expect(phone).toBeGreaterThan(-1);
    expect(pay).toBeGreaterThan(phone);
    expect(door).toContain('v_profile.phone_verified IS DISTINCT FROM true');
    // Dan, 2026-12-08: "they get the chips and diamonds and vip for verifying
    // there phone, not the email." The installed door drops the email gate in
    // 20261208223000, pinned by tests/kings-club-phone-offer-on-the-second-login.law.test.ts.
    const retired = readdirSync(DIR).find((f) =>
      f.endsWith('_the_signup_bonus_is_earned_by_the_phone_not_the_email.sql')
    );
    expect(retired).toBeTruthy();
  });

  it('pays exactly 25 chips from the union promo wallet through the sanctioned door', () => {
    expect(door).toContain('v_amount   constant numeric := 25;');
    expect(door).toContain("v_union    constant uuid := 'fade0000-0000-0000-0000-000000000001';");
    expect(door).toMatch(/fn_promo_disburse\(\s*'union', v_union, 'player', p_user_id, v_amount,/);
    // never a hand-written wallet row
    expect(door).not.toMatch(/UPDATE\s+(public\.)?(union_wallets|club_members|clubs)\b/i);
    expect(door).not.toMatch(
      /INSERT INTO\s+(public\.)?(chip_ledger|chip_transactions|union_wallet_transactions)\b/i
    );
  });

  it('pays once for life under the one signup chip guard and the identity claim', () => {
    const guard = door.search(
      /sp_signup_welcome_back_awards a\s+WHERE a\.user_id = p_user_id AND a\.status = 'awarded'/
    );
    const claim = door.indexOf(
      'v_identity := public.fn_ca_signup_promo_claim_identity(p_user_id, v_op);'
    );
    const pay = door.indexOf('v_payment := public.fn_promo_disburse(');
    const receipt = door.lastIndexOf('INSERT INTO public.sp_signup_welcome_back_awards AS a');
    expect(guard).toBeGreaterThan(-1);
    expect(claim).toBeGreaterThan(guard);
    expect(pay).toBeGreaterThan(claim);
    expect(receipt).toBeGreaterThan(pay);
    expect(door).toContain("md5('kingfish-signup-bonus:' || p_user_id::text)::uuid");
  });

  it('is asked automatically by the phone verification and by the club join', () => {
    expect(sql).toMatch(
      /CREATE TRIGGER zz_kingfish_signup_bonus_on_phone_verified\s+AFTER INSERT ON public\.ca_signup_promo_verified_phones\s+FOR EACH ROW EXECUTE FUNCTION public\.fn_ca_kingfish_signup_bonus_on_event\(\);/
    );
    expect(sql).toMatch(
      /CREATE TRIGGER zz_kingfish_signup_bonus_on_club_join\s+AFTER INSERT OR UPDATE OF status ON public\.club_invite_attributions\s+FOR EACH ROW EXECUTE FUNCTION public\.fn_ca_kingfish_signup_bonus_on_event\(\);/
    );
    expect(event).toContain('PERFORM public.fn_ca_kingfish_signup_bonus(NEW.user_id);');
  });

  it('can never undo a phone verification or a join, and hands the caller its own claims back', () => {
    expect(event).toMatch(/EXCEPTION WHEN OTHERS THEN[\s\S]{0,200}RAISE WARNING/);
    expect(event).toContain(
      "PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);"
    );
    expect(event).toContain(
      "PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);"
    );
    expect(event).toContain(
      "PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);"
    );
  });

  it('nothing scheduled pays or repairs the bonus', () => {
    for (const f of readdirSync(DIR).filter((x) => x.endsWith('.sql'))) {
      const body = readFileSync(resolve(DIR, f), 'utf8');
      if (!body.includes('fn_ca_kingfish_signup_bonus')) continue;
      expect(body, f).not.toMatch(/cron\.schedule\([\s\S]{0,400}fn_ca_kingfish_signup_bonus/);
    }
  });
});
