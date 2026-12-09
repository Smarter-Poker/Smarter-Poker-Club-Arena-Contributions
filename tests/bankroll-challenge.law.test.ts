/**
 * THE 25 TO 1K BANKROLL CHALLENGE (Dan, 2026-12-02, HARD LAW).
 *
 * "WHEN THESE 25 CHIPS ARE GONE THEY ARE GONE, IF A USER 'ADDS ON' WITH A REAL
 * DEPOSIT OR TRANSFER FROM THERE AGENT, IT KILLS THERE PROMO. THIS MUST GO FROM
 * 25 TO 1000. THEY CAN ONLY USE ORGANIC EARNED CHIPS FROM DIAMONDS, THEY CAN'T
 * BUY ANY DIAMONDS OR RECEIVE A TRANSFER ... ADD A STAND ALONE WAY TO TRACK AND
 * IMPLEMENT THIS AND POST THE RULES SOMEWHERE."
 *
 * Dan, 2026-12-02 23:30: "for the next 30 days, EVERY SINGLE PERSON who signs
 * up for the club arena, gets the 25 promo chip bonus, no mater what agent the
 * sign up under, make sure its funded from the union promo wallet and given to
 * all players who verify there phone number."
 *
 * Pins migrations 20261203051228 and 20261203054231, the rules page and the
 * written rules.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const DIR = resolve(ROOT, 'supabase/migrations');
const sql = readFileSync(
  resolve(DIR, '20261203051228_bankroll_challenge_25_to_1k_stand_alone_tracker.sql'),
  'utf8'
);
const body = (name: string) => {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf('$function$;', start));
};
const ledger = body('fn_ca_bankroll_challenge_on_ledger');
const diamonds = body('fn_ca_bankroll_challenge_on_diamonds');
const door = body('fn_ca_signup_bonus');
const wrapper = body('fn_ca_kingfish_signup_bonus');
const onEvent = body('fn_ca_kingfish_signup_bonus_on_event');
const onMember = body('fn_ca_signup_bonus_on_member');
const windowSql = readFileSync(
  resolve(DIR, '20261203054231_signup_bonus_asks_the_door_on_a_union_club_join.sql'),
  'utf8'
);

describe('the 25 to 1K bankroll challenge', () => {
  it('is tracked in one stand-alone table, never hand by hand', () => {
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.ca_bankroll_challenge_entries');
    for (const text of [ledger, diamonds]) {
      expect(text).not.toMatch(/hand_history|ca_hand_facts|ca_promo_play_through/);
    }
  });

  it('pays every phone-verified signup in the 30-day window, under any agent', () => {
    expect(door).toContain("v_open_from constant timestamptz := '2026-12-03 05:30:00+00';");
    expect(door).toContain("v_open_to   constant timestamptz := '2027-01-02 05:30:00+00';");
    expect(door).toContain(
      'v_open := v_profile.created_at >= v_open_from AND v_profile.created_at < v_open_to;'
    );
    // outside the window only the KingFish law pays. Its email condition was
    // retired on 2026-12-08 (the phone earns the chips): pinned by
    // tests/kings-club-phone-offer-on-the-second-login.law.test.ts.
    const phone = door.indexOf("'phone_not_verified'");
    expect(phone).toBeGreaterThan(-1);
    expect(phone).toBeLessThan(door.indexOf('fn_promo_disburse('));
    // exactly 25, union promo wallet, one op id per player for both laws
    expect(door).toContain('v_amount    constant numeric := 25;');
    expect(door).toMatch(/fn_promo_disburse\(\s*'union', v_union, 'player', p_user_id, v_amount,/);
    expect(door).toContain("v_op := md5('kingfish-signup-bonus:' || p_user_id::text)::uuid;");
    expect(door).toContain('smarter_private.sp_real_humans');
    expect(door).toContain('fn_ca_signup_promo_claim_identity(p_user_id, v_op)');
    expect(door).toContain("a.user_id = p_user_id AND a.status = 'awarded'");
  });

  it("lands the chips in the player's Midway Union club, or KINGS CLUB when they have none", () => {
    expect(door).toContain("a.user_id = p_user_id AND a.status = 'joined'");
    expect(door).toContain(
      "RETURN jsonb_build_object('success', false, 'status', 'waiting_for_club_join', 'amount', 0);"
    );
    expect(door).toContain(
      "v_admission := public.fn_ca_commerce_admit('club', v_kings, 'join_member', 'fn_ca_signup_bonus', p_user_id);"
    );
    expect(door).toContain("PERFORM set_config('app.signup_bonus_door', '1', true);");
    expect(door).toContain('v_club := v_kings;');
    expect(door).toMatch(/\n\s+v_club, v_op\n\s+\);/);
  });

  it('keeps the KingFish name as a service-only wrapper of the same door', () => {
    expect(wrapper).toContain('IF NOT public.fn_caller_is_engine() THEN');
    expect(wrapper).toContain('RETURN public.fn_ca_signup_bonus(p_user_id);');
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus(uuid) FROM PUBLIC, anon, authenticated;'
    );
    const reg = sql.indexOf("'fn_ca_signup_bonus',");
    expect(reg).toBeGreaterThan(-1);
    expect(reg).toBeLessThan(sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus('));
  });

  it('asks the door on phone verification, invite join and union club join, never failing the write', () => {
    expect(onEvent).toContain(
      "p.created_at >= '2026-12-03 05:30:00+00' AND p.created_at < '2027-01-02 05:30:00+00'"
    );
    expect(onEvent).toContain('PERFORM public.fn_ca_signup_bonus(NEW.user_id);');
    for (const fn of [onEvent, onMember]) {
      expect(fn).toMatch(/EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING/);
    }
    expect(onMember).toContain("current_setting('app.signup_bonus_door', true)");
    expect(onMember).toContain("uc.union_id = 'fade0000-0000-0000-0000-000000000001'");
    expect(windowSql).toContain('-- @install-window: daily-maintenance');
    expect(windowSql).toContain('-- @locks: public.club_members');
    expect(windowSql).toMatch(
      /CREATE TRIGGER zz_signup_bonus_on_member\s+AFTER INSERT OR UPDATE OF status, is_active, membership_lifecycle_status ON public\.club_members/
    );
    expect(windowSql).not.toMatch(/fn_promo_disburse|UPDATE public\./);
    expect(windowSql).toContain("VALUES ('club_members', 'zz_signup_bonus_on_member',");
    expect(sql).toContain("VALUES ('chip_ledger', 'zz_bankroll_challenge_on_ledger',");
  });

  it('settles once at install, bounded, and schedules nothing', () => {
    const settle = sql.slice(sql.indexOf('DO $settle$'));
    expect(settle).toContain('LIMIT 500');
    expect(settle).toContain('RAISE NOTICE');
    expect(settle).toContain('public.fn_ca_signup_bonus(r.id)');
    expect(sql).not.toMatch(/cron\.schedule/);
  });

  it('starts when the signup door pays the 25 chips, once, in the club it paid', () => {
    const receipt = door.lastIndexOf('INSERT INTO public.sp_signup_welcome_back_awards AS a');
    const enroll = door.indexOf('INSERT INTO public.ca_bankroll_challenge_entries');
    expect(enroll).toBeGreaterThan(receipt);
    expect(door).toContain('ON CONFLICT (user_id) DO NOTHING');
    expect(door).toContain("IF NOT COALESCE((v_payment ->> 'replayed')::boolean, false) THEN");
    expect(door).toContain('VALUES (p_user_id, v_club, clock_timestamp(),');
    expect(ledger).toContain('ELSIF NEW.club_id = v_entry.club_id THEN');
    expect(ledger).not.toContain('v_kings');
  });

  it('is judged only at wallet events, leaving at once for anyone not in it', () => {
    expect(sql).toContain(
      "WHEN (NEW.to_type IN ('player_wallet', 'promo_wallet') OR NEW.from_type = 'player_wallet')"
    );
    const exit = ledger.indexOf('RETURN NULL;');
    const lookup = ledger.indexOf("WHERE e.user_id = v_user AND e.status = 'active'");
    expect(lookup).toBeGreaterThan(-1);
    expect(lookup).toBeLessThan(exit);
  });

  it('counts only organic sources and ends on everything else, new categories included', () => {
    for (const ok of [
      'table_stack:table_cashout',
      'prize_liability:tournament_prize',
      'prize_liability:bounty',
      'union_wallet:wheel_prize',
      'leaderboard_round:leaderboard_payout',
    ]) {
      expect(ledger).toContain(`'${ok}'`);
    }
    for (const transfer of [
      'agent_send',
      'club_bank_send',
      'promo_send',
      'settlement',
      ':transfer',
    ]) {
      expect(ledger).not.toContain(transfer);
    }
    expect(ledger).toMatch(
      /ELSIF NEW\.to_type = 'promo_wallet' OR NOT \(v_source = ANY \(v_organic\)\) THEN\s+-- Promo chips and every non-organic inflow end it\.\s+PERFORM public\.fn_ca_bankroll_challenge_end\(v_user, 'transfer'/
    );
    // weekly rakeback is earned from the player's own play
    expect(ledger).toContain("'agent_wallet:rakeback', 'club_treasury:rakeback'");
  });

  it('ends when the chips are gone and nothing is left on a table or in a tournament', () => {
    expect(ledger).toContain(
      "PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'busted', v_source)"
    );
    expect(ledger).toContain('public.table_seats');
    expect(ledger).toContain("tp.status IN ('registered', 'playing')");
    // an outflow that empties the wallet is judged at once; buy-ins and holds are not
    expect(ledger).toContain("IF NEW.to_type NOT IN ('table_stack', 'prize_liability', 'escrow')");
    expect(ledger).toContain("'busted', 'outflow:' || v_source");
  });

  it('starts only from the 25 alone', () => {
    expect(door).toContain(
      "v_clean := COALESCE(NULLIF(v_payment ->> 'recipient_after', '')::numeric, v_amount) <= v_amount"
    );
    expect(door).toContain("CASE WHEN v_clean THEN NULL ELSE 'chips_before_signup_bonus' END");
    expect(sql).toContain("CASE WHEN q.clean THEN NULL ELSE 'chips_before_signup_bonus' END");
  });

  it('never tracks either bonus hand by hand', () => {
    const grant = body('fn_ca_promo_play_through_on_ledger');
    expect(grant).toContain("md5('kingfish-signup-bonus:' || NEW.to_entity_id::text)::uuid::text");
    expect(grant).toContain(
      "md5('bankroll-challenge-bonus:' || NEW.to_entity_id::text)::uuid::text"
    );
    expect(grant.indexOf('RETURN NULL;')).toBeLessThan(
      grant.indexOf('fn_ca_promo_play_through_record_grant(')
    );
  });

  it('asks the door again when the player opens Club Arena, never on a schedule', () => {
    const status = body('fn_bankroll_challenge_my_status');
    expect(status).toContain('VOLATILE');
    expect(status).toContain('PERFORM public.fn_ca_signup_bonus(v_uid);');
    const ask = readFileSync(resolve(ROOT, 'src/lib/signupBonusAsk.ts'), 'utf8');
    expect(ask).toContain("supabase.rpc('fn_bankroll_challenge_my_status')");
    const app = readFileSync(resolve(ROOT, 'src/App.tsx'), 'utf8');
    expect(app).toContain("import('./lib/signupBonusAsk')");
  });

  it('ends on any diamonds the player did not earn', () => {
    expect(sql).toMatch(
      /CREATE TRIGGER zz_bankroll_challenge_on_diamonds\s+AFTER INSERT ON public\.diamond_transactions\s+FOR EACH ROW\s+WHEN \(NEW\.amount > 0 AND NOT \(\s+NEW\.transaction_type IN \(/
    );
    for (const bought of [
      "'purchase'",
      "'transfer'",
      "'mint'",
      "'adjustment'",
      "'diamond_gift_received'",
    ]) {
      expect(
        sql.slice(sql.indexOf('CREATE TRIGGER zz_bankroll_challenge_on_diamonds'))
      ).not.toContain(bought);
    }
    expect(diamonds).toContain(
      "CASE WHEN NEW.transaction_type = 'purchase' THEN 'diamond_purchase' ELSE 'diamond_transfer' END"
    );
  });

  it('pays exactly 2,500 once off the chip_ledger hand path, marked complete before paying', () => {
    expect(sql).toContain('bonus_amount numeric NOT NULL DEFAULT 2500');
    expect(sql).toContain('target_amount numeric NOT NULL DEFAULT 1000');
    // The chip_ledger trigger sits on promo_apply_playthrough's hand-path closure;
    // it must ONLY mark the single-row entry completed and NEVER call fn_promo_disburse
    // (which takes blocking FOR UPDATE locks on shared clubs/union_wallets rows).
    expect(ledger).toContain("SET status = 'completed'");
    expect(ledger).not.toMatch(/fn_promo_disburse/);
    expect(ledger).not.toMatch(/UPDATE\s+(public\.)?(union_wallets|club_members)\b/i);

    const payBonus = body('fn_ca_bankroll_challenge_pay_bonus');
    expect(payBonus).toContain('IF NOT public.fn_caller_is_engine() THEN');
    expect(payBonus).toContain("AND status = 'completed'");
    expect(payBonus).toContain('AND bonus_transaction_id IS NULL');
    expect(payBonus).toContain(
      "public.fn_promo_disburse(\n        'union', v_union, 'player', p_user_id, v_entry.bonus_amount,"
    );
    expect(payBonus).toContain("md5('bankroll-challenge-bonus:' || p_user_id::text)::uuid");
    expect(payBonus).not.toMatch(/UPDATE\s+(public\.)?(union_wallets|club_members)\b/i);
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_bankroll_challenge_pay_bonus(uuid) FROM PUBLIC, anon, authenticated;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_ca_bankroll_challenge_pay_bonus(uuid) TO service_role;'
    );
    expect(sql).toContain("'fn_ca_bankroll_challenge_pay_bonus',");

    const status = body('fn_bankroll_challenge_my_status');
    expect(status).toContain(
      "IF v_entry.status = 'completed' AND v_entry.bonus_transaction_id IS NULL THEN"
    );
    expect(status).toContain('PERFORM public.fn_ca_bankroll_challenge_pay_bonus(v_uid);');
  });

  it('can never fail the wallet or diamond write it watches', () => {
    expect(ledger).toMatch(
      /EXCEPTION WHEN OTHERS THEN\s+-- A challenge can never fail a wallet write\.\s+RAISE WARNING/
    );
    expect(diamonds).toMatch(/EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING/);
  });

  it('nothing scheduled pays, ends or repairs an entry', () => {
    for (const f of readdirSync(DIR).filter((x) => x.endsWith('.sql'))) {
      const text = readFileSync(resolve(DIR, f), 'utf8');
      expect(text, f).not.toMatch(/cron\.schedule\([\s\S]{0,400}bankroll_challenge/);
    }
  });

  it('posts the rules: the page, the written rules and the status read agree', () => {
    const rules = readFileSync(resolve(ROOT, 'src/config/bankrollChallengeRules.ts'), 'utf8');
    const doc = readFileSync(resolve(ROOT, 'docs/BANKROLL-CHALLENGE-RULES.md'), 'utf8');
    const page = readFileSync(resolve(ROOT, 'src/pages/BankrollChallengePage.tsx'), 'utf8');
    const app = readFileSync(resolve(ROOT, 'src/App.tsx'), 'utf8');
    for (const title of [...rules.matchAll(/title: '([^']+)'/g)].map((m) => m[1])) {
      expect(doc, title).toContain(`**${title}.**`);
    }
    expect(rules).toContain('targetAmount: 1000');
    expect(rules).toContain('bonusAmount: 2500');
    expect(page).toContain("supabase.rpc('fn_bankroll_challenge_my_status')");
    expect(app).toContain('path="bankroll-challenge"');
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_bankroll_challenge_my_status() TO authenticated, service_role;'
    );
    expect(rules + doc + page).not.toMatch(/—/);
  });

  it('posts the signup bonus law beside the challenge', () => {
    const rules = readFileSync(resolve(ROOT, 'src/config/bankrollChallengeRules.ts'), 'utf8');
    const doc = readFileSync(resolve(ROOT, 'docs/BANKROLL-CHALLENGE-RULES.md'), 'utf8');
    const page = readFileSync(resolve(ROOT, 'src/pages/BankrollChallengePage.tsx'), 'utf8');
    expect(doc).toContain('## Hard Law: Signup Bonus');
    expect(doc).toContain(
      'Through January 1, 2027, eligible new players under any agent or without an agent receive 25 free chips from the Midway Union promo wallet after phone verification and Midway Union club membership are complete. After that, eligible new players must also sign up under KingFish. Verifying the phone earns the chips; the email is not a condition (Dan, 2026-12-08).'
    );
    expect(doc).toContain('## Hard Law: 25 To 1K Bankroll Challenge');
    expect(rules).toContain(
      'Eligible New Players Under Any Agent Or Without An Agent Receive 25 Free Chips Automatically After Phone Verification And Midway Union Club Membership Are Complete.'
    );
    expect(rules).toContain(
      'Eligible New Players Must Sign Up Under KingFish, Verify Their Phone, And Complete Their Midway Union Club Membership To Receive 25 Free Chips.'
    );
    expect(rules).toContain('Paid From The Midway Union Promo Wallet');
    expect(rules).toContain(
      'If Chips Were Added To Your Account Before Your 25 Free Chips, From Anyone, The Challenge Does Not Apply.'
    );
    expect(rules).toContain('Weekly Rakeback Earned From Your Own Play');
    expect(rules).toContain(
      'Buying Diamonds, Or Receiving Diamonds Or Chips From Anyone, Ends Your Challenge.'
    );
    expect(rules).not.toContain('Any Rakeback Payment');
    expect(doc).toContain(
      'Weekly rakeback earned from your own play counts and does not end your challenge.'
    );
    expect(rules).toContain('Paid Once Per Person, Phone Number And Device.');
    expect(page).toContain(
      'Eligible New Players Receive 25 Free Chips After Verification And Midway Union Club Membership Are Complete.'
    );
    expect(page + rules).not.toMatch(/Every(?: Player|one) Who Signs Up/i);
    expect(page).toContain('KINGFISH_SIGNUP_BONUS_RULES.map');
  });

  it('gives owners a read-only board and nobody else', () => {
    const board = body('fn_bankroll_challenge_board');
    expect(board).toContain("RETURN jsonb_build_object('allowed', false);");
    expect(board).toContain("cm.role IN ('owner', 'co_owner', 'admin')");
    expect(board).toContain('u.owner_id = v_uid');
    expect(board).not.toMatch(
      /fn_promo_disburse|fn_ca_kingfish_signup_bonus\(|fn_ca_signup_bonus\(|INSERT INTO|UPDATE public\.|DELETE FROM/
    );
    expect((board.match(/LIMIT 500/g) ?? []).length).toBe(2);
    const page = readFileSync(resolve(ROOT, 'src/pages/BankrollChallengePage.tsx'), 'utf8');
    expect(page).toContain("supabase.rpc('fn_bankroll_challenge_board')");
    const nav = readFileSync(resolve(ROOT, 'src/config/clubArenaNavigation.ts'), 'utf8');
    expect(nav).toContain("path: '/bankroll-challenge'");
  });
});
