/**
 * KINGS CLUB: AN UNVERIFIED PLAYER IS OFFERED THE PHONE BONUS ON THEIR SECOND
 * LOGIN, FROM KINGFISH (Dan, 2026-12-08).
 *
 * "create a function that auto sends a direct message to all users inside the
 * kings club, the 2nd time they log in (if they haven't verified their number
 * and received the bonus) verify your phone number and you will receive 25
 * chips, one month vip and 500 diamonds." / "Send it from the KingFish
 * Account".
 *
 * This pins the source contract. The behaviour is proved against a real
 * PostgreSQL by scripts/ci/test-kings-phone-offer.sh, which this law also
 * requires to stay wired into CI.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase/migrations');
const OFFER = readdirSync(MIGRATIONS).find((f) =>
  f.endsWith('_kings_club_phone_offer_on_the_second_login.sql')
);
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** SQL with comments removed, so prose cannot satisfy or trip a pin. */
const code = (sql: string) => sql.replace(/--[^\n]*/g, '');
const offer = code(read(`supabase/migrations/${OFFER}`));

/** The body of the newest definition of a function across the migration corpus. */
function newestBody(signature: string): { file: string; body: string } {
  let found: { file: string; body: string } | null = null;
  for (const file of readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    const sql = code(readFileSync(join(MIGRATIONS, file), 'utf8'));
    let at = sql.indexOf(signature);
    while (at !== -1) {
      const as = /\bAS\s+(\$\w*\$)/g;
      as.lastIndex = at;
      const m = as.exec(sql);
      if (!m) throw new Error(`${file}: no body after ${signature}`);
      const open = m.index + m[0].length;
      const end = sql.indexOf(m[1], open);
      found = { file, body: sql.slice(open, end) };
      at = sql.indexOf(signature, end);
    }
  }
  if (!found) throw new Error(`no definition of ${signature}`);
  return found;
}
const constant = (body: string, name: string) =>
  body.match(new RegExp(`${name}\\s+constant\\s+\\w+\\s*:=\\s*'([^']+)'`))?.[1];

describe('Kings Club phone offer on the second login', () => {
  it('exists exactly once', () => {
    expect(
      readdirSync(MIGRATIONS).filter((f) =>
        f.endsWith('_kings_club_phone_offer_on_the_second_login.sql')
      )
    ).toHaveLength(1);
  });

  it('counts logins from the auth server sign-in stamp, not from a client', () => {
    expect(offer).toMatch(
      /CREATE TRIGGER zz_count_player_login_on_sign_in\s+AFTER UPDATE OF last_sign_in_at ON auth\.users\s+FOR EACH ROW\s+WHEN \(NEW\.last_sign_in_at IS DISTINCT FROM OLD\.last_sign_in_at\)\s+EXECUTE FUNCTION smarter_private\.on_auth_sign_in\(\)/
    );
    expect(offer).toMatch(
      /CREATE TRIGGER zz_count_player_login_on_signup\s+AFTER INSERT ON auth\.users/
    );
    expect(offer).toContain("c_same_login constant interval := interval '30 minutes'");
  });

  it('sends only on the second login, once per account', () => {
    expect(offer).toContain('IF v_login = 2 THEN');
    expect(offer).toMatch(
      /user_id\s+uuid PRIMARY KEY,\s+status\s+text NOT NULL CHECK \(status IN \('sent', 'skipped', 'failed'\)\)/
    );
  });

  it('never blocks a sign-in: both steps are caught inside the trigger', () => {
    const trigger = offer.slice(offer.indexOf('FUNCTION smarter_private.on_auth_sign_in()'));
    expect(trigger.match(/EXCEPTION WHEN OTHERS THEN/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(trigger).toContain('RETURN NULL;');
  });

  it('is sent from the Kings Club owner (KingFish) as a plain direct message with a Messenger push', () => {
    expect(offer).toContain(
      'SELECT c.owner_id INTO v_sender FROM public.clubs c WHERE c.id = v_kings'
    );
    expect(offer).toContain('INSERT INTO public.social_messages');
    expect(offer).toMatch(/INSERT INTO public\.push_outbox[\s\S]*'new_message', 'pending'/);
    expect(offer).toContain("'/hub/messenger?c=' || v_conv::text, 'msg-' || v_conv::text");
    expect(offer).toContain(
      "'Verify your phone number and you will receive 25 chips, one month VIP and 500 Diamonds. '"
    );
    // Freeroll and bonus chips are never shown as money.
    expect(offer).not.toMatch(/'[^']*\$\s?\d/);
  });

  it('mirrors the live signup-bonus law, so the 25 chips it promises are paid', () => {
    const bonus = newestBody(
      'CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus(p_user_id uuid)'
    );
    const refusal = newestBody(
      'FUNCTION smarter_private.kings_phone_offer_refusal(p_user_id uuid)'
    );
    for (const name of ['v_kings', 'v_kf_from', 'v_open_from', 'v_open_to']) {
      expect(constant(bonus.body, name), `${name} in ${bonus.file}`).toBeTruthy();
      expect(constant(refusal.body, name), `${name} differs from ${bonus.file}`).toBe(
        constant(bonus.body, name)
      );
    }
    for (const rule of [
      'phone_already_verified',
      'bonus_already_received',
      'not_a_kings_member',
      'not_eligible_for_signup_chips',
      'signup_review_denied',
      'existing_player',
      'chip_dumping_disqualified',
      'welcome_package_already_paid',
      'already_vip',
    ]) {
      expect(refusal.body).toContain(`'${rule}'`);
    }
  });

  it('the phone earns the rewards, not the email (Dan, 2026-12-08)', () => {
    // "they get the chips and diamonds and vip for verifying there phone, not the email."
    const bonus = newestBody(
      'CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus(p_user_id uuid)'
    );
    const board = newestBody('CREATE OR REPLACE FUNCTION public.fn_bankroll_challenge_board()');
    const refusal = newestBody(
      'CREATE OR REPLACE FUNCTION smarter_private.kings_phone_offer_refusal(p_user_id uuid)'
    );
    expect(bonus.file).toMatch(/_the_signup_bonus_is_earned_by_the_phone_not_the_email\.sql$/);
    for (const body of [bonus.body, refusal.body]) {
      expect(body).not.toContain('email_not_verified');
      expect(body).not.toMatch(/email_verified IS TRUE|email_ok|email_confirmed_at/);
    }
    // The board still shows the email as information, never as a blocker.
    expect(board.body).not.toContain('email_not_verified');
    expect(board.body).not.toContain("(x ->> 'email_verified')::boolean");
    // The phone is still required, before any payment.
    expect(bonus.body.indexOf("'phone_not_verified'")).toBeGreaterThan(-1);
    expect(bonus.body.indexOf("'phone_not_verified'")).toBeLessThan(
      bonus.body.indexOf('fn_promo_disburse(')
    );
    expect(refusal.body).toContain("RETURN 'phone_already_verified'");
    // Applied over production's exact bodies, never over a drifted one.
    const retire = code(read(`supabase/migrations/${bonus.file}`));
    expect(retire).toContain("NOT IN ('840fc3c13eb5412c0bfe92145f41a5b0'");
    expect(retire).toContain("NOT IN ('47473a03b499ac84f7febf894ebffee8'");
  });

  it('is reachable by no client role', () => {
    for (const fn of [
      'smarter_private.record_player_login(uuid, timestamptz, timestamptz)',
      'smarter_private.kings_phone_offer_refusal(uuid)',
      'smarter_private.send_kings_phone_offer(uuid, integer)',
      'smarter_private.on_auth_sign_in()',
    ]) {
      expect(offer).toContain(`REVOKE ALL ON FUNCTION ${fn} FROM PUBLIC, anon, authenticated;`);
    }
    expect(offer).not.toMatch(/GRANT [^;]*(anon|authenticated)/);
  });

  it('stays proved by execution in CI', () => {
    const workflow = read('.github/workflows/kings-phone-offer-proof.yml');
    expect(workflow).toContain('bash scripts/ci/test-kings-phone-offer.sh');
    expect(workflow).toContain("grep -q '^KINGS_PHONE_OFFER PASS:'");
    const proof = read('scripts/ci/test-kings-phone-offer.sh');
    expect(proof).toContain('grep -q KINGS_PHONE_OFFER_OK');
    expect(proof).toContain('"${psql[@]}" -f "$migration"\n"${psql[@]}" -f "$migration"');
  });
});
