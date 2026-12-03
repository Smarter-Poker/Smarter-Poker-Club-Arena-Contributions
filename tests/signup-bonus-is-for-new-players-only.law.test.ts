/**
 * THE 25 SIGNUP CHIPS ARE FOR NEW PLAYERS ONLY (Dan, 2026-12-03 14:02
 * America/Chicago, HARD LAW).
 *
 * "MAKE SURE THIS GETS FULLY FINISHED UP, AND INSURE THAT NO OLD PLAYERS GET
 * THIS 25 CREDITED TO THEM, ONLY NEW PLAYERS".
 *
 * Pins migration 20261203201340: both signup doors date an account by
 * auth.users as well as the profile, and refuse a new account whose phone
 * number or device already has an older account.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const sql = readFileSync(
  resolve(ROOT, 'supabase/migrations/20261203201340_signup_bonus_is_for_new_players_only.sql'),
  'utf8'
);
const body = (name: string) => {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf('$function$;', start));
};
const helper = body('fn_ca_signup_bonus_existing_player');
const door = body('fn_ca_signup_bonus');
const campaign = body('fn_sp_grant_promo_signup_chips');
const board = body('fn_bankroll_challenge_board');

describe('the 25 signup chips are for new players only', () => {
  it('dates an account by auth.users as well as the profile, on both edges of the law', () => {
    expect(door).toContain(
      'SELECT u.created_at INTO v_auth_created FROM auth.users u WHERE u.id = p_user_id;'
    );
    expect(door).toContain('LEAST(v_profile.created_at, v_auth_created) >= v_open_from');
    expect(door).toContain('GREATEST(v_profile.created_at, v_auth_created) < v_open_to');
    expect(door).toContain('LEAST(v_profile.created_at, v_auth_created) >= v_kf_from');
    // The profile stamp alone never opens the door: a player can write it.
    expect(door).not.toMatch(/v_open := v_profile\.created_at/);
    expect(door).not.toMatch(/v_profile\.created_at >= v_kf_from/);
    expect(door.match(/v_auth_created IS NOT NULL/g)?.length).toBe(2);
  });

  it('keeps the laws it was given: the dates, the amount and the wallet', () => {
    expect(door).toContain("v_kf_from   constant timestamptz := '2026-12-03 00:55:00+00';");
    expect(door).toContain("v_open_from constant timestamptz := '2026-12-03 05:30:00+00';");
    expect(door).toContain("v_open_to   constant timestamptz := '2027-01-02 05:30:00+00';");
    expect(door).toContain('v_amount    constant numeric := 25;');
    expect(door).toContain("'union', v_union, 'player', p_user_id, v_amount,");
  });

  it('refuses an existing player before any membership or chip write', () => {
    const refusal = door.indexOf("'status', 'existing_player'");
    expect(refusal).toBeGreaterThan(-1);
    expect(door).toContain('v_existing := public.fn_ca_signup_bonus_existing_player(p_user_id);');
    for (const write of [
      'INSERT INTO public.club_members',
      'UPDATE public.club_members',
      'fn_ca_signup_promo_claim_identity(',
      'public.fn_promo_disburse(',
      'INSERT INTO public.sp_signup_welcome_back_awards',
      'INSERT INTO public.ca_bankroll_challenge_entries',
    ]) {
      expect(door.indexOf(write), write).toBeGreaterThan(refusal);
    }
  });

  it('knows an existing player by an older account on the same phone or device', () => {
    expect(helper).toContain('STABLE');
    expect(helper).toContain("RETURN 'older_account_on_this_phone';");
    expect(helper).toContain("RETURN 'older_account_on_this_device';");
    expect(helper.match(/LEAST\(o\.created_at, ou\.created_at\) < v_created/g)?.length).toBe(2);
    expect(helper.match(/NOT COALESCE\(o\.is_horse, false\)/g)?.length).toBe(2);
    expect(helper.match(/NOT COALESCE\(ou\.is_anonymous, false\)/g)?.length).toBe(2);
    expect(helper).toContain("'1' || v_digits");
    // Only a verified number on the older account counts.
    expect(helper).toContain('AND o.phone_verified IS TRUE');
    expect(helper).toContain('lower(other.device_id) = lower(mine.device_id)');
    // Read only.
    expect(helper).not.toMatch(/INSERT INTO|UPDATE |DELETE FROM|fn_promo_disburse/);
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus_existing_player(uuid) FROM PUBLIC, anon, authenticated;'
    );
  });

  it('holds the promotional signup door to the same law', () => {
    const cutoff = campaign.indexOf("< '2026-11-23 06:00:00+00'::timestamptz, true) THEN");
    const sighting = campaign.indexOf('INSERT INTO public.anti_cheat_device_sightings');
    const asked = campaign.indexOf(
      'IF public.fn_ca_signup_bonus_existing_player(p_user_id) IS NOT NULL THEN'
    );
    expect(cutoff).toBeGreaterThan(-1);
    expect(sighting).toBeGreaterThan(-1);
    expect(asked).toBeGreaterThan(-1);
    expect(campaign).toContain('SELECT LEAST(p.created_at, u.created_at)');
    expect(campaign.match(/'status', 'existing_player'/g)?.length).toBe(2);
    // The age of the account is refused before any write.
    expect(cutoff).toBeLessThan(sighting);
    // The device is on record before the existing-player test reads devices,
    // and that test still comes before any membership or chip write.
    expect(asked).toBeGreaterThan(sighting);
    for (const write of ['INSERT INTO public.club_members', 'public.fn_promo_disburse(']) {
      expect(campaign.indexOf(write), write).toBeGreaterThan(asked);
    }
    expect(campaign).toContain('public.fn_sp_player_has_played(p_user_id)');
  });

  it('tells the owner why on the board, which stays read only', () => {
    expect(board).toContain(
      "WHEN public.fn_ca_signup_bonus_existing_player(s.id) IS NOT NULL THEN 'existing_player'"
    );
    expect(board.indexOf("THEN 'ineligible_account'")).toBeLessThan(
      board.indexOf("THEN 'existing_player'")
    );
    expect(board).not.toMatch(
      /fn_promo_disburse|fn_ca_signup_bonus\(|INSERT INTO|UPDATE public\.|DELETE FROM/
    );
    const rules = readFileSync(resolve(ROOT, 'src/config/bankrollChallengeRules.ts'), 'utf8');
    expect(rules).toContain("existing_player: 'Existing Player, New Players Only'");
  });

  it('declares what it replaces and posts the rule', () => {
    expect(sql).toContain(
      '-- @replaces-md5: public.fn_ca_signup_bonus(uuid)=66e36fda50828b65c755af3a2f1b475b'
    );
    expect(sql).toContain(
      '-- @replaces-md5: public.fn_bankroll_challenge_board()=e01d1ceb5b9b65133fabff108e6faca2'
    );
    expect(sql).toContain(
      '-- @replaces-md5: public.fn_sp_grant_promo_signup_chips(uuid,text)=de98d9ab1ba383ef6ec64a1ce0b59180'
    );
    expect(sql).not.toMatch(/cron\.schedule|CREATE TRIGGER|ALTER TABLE|CREATE TABLE/);
    const rules = readFileSync(resolve(ROOT, 'src/config/bankrollChallengeRules.ts'), 'utf8');
    const doc = readFileSync(resolve(ROOT, 'docs/BANKROLL-CHALLENGE-RULES.md'), 'utf8');
    expect(rules).toContain("title: 'New Players Only'");
    expect(doc).toContain('**New Players Only.**');
    expect(doc).toContain('20261203201340_signup_bonus_is_for_new_players_only.sql');
    expect(rules + doc).not.toMatch(/\u2014/);
  });
});
