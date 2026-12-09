/**
 * A SATELLITE PAYS ITS PLACE AND ITS LEFT OVER AT THE BUST (Dan 2026-12-08).
 *
 * Satellite 414b178c: KingFish busted with 20 left and was shown 19th and 0;
 * the settlement restamped him 20th and paid the 2 chip left over 40 s later.
 * Ordinary MTTs are paid at the bust (fn_ca_pay_tournament_finishers_now); a
 * satellite was skipped there. Now:
 *
 *   1. The bust commit of a satellite whose plan is frozen records the true
 *      place by the settlement's own ranking and pays the plan's left over
 *      once, through the one door the settlement also calls.
 *   2. The settlement raises one critical alert for a hand that started after
 *      the field reached the seats, and still settles.
 *   3. Seat and left over winners are told once each (notice_key), on the
 *      existing notification -> push mirror.
 *
 * Behaviour is proved against a schema-only copy of production by
 * scripts/dev/rehearsals/20261209012814_a_satellite_pays_its_place_and_left_over_at_the_bust.verify.sql
 * (scripts/dev/rehearse-migration.sh); this law keeps the source contract.
 * Registry: docs/laws.d/a-satellite-pays-its-place-and-left-over-at-the-bust.md
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const file = readdirSync(MIGRATIONS)
  .filter((name) => name.endsWith('_a_satellite_pays_its_place_and_left_over_at_the_bust.sql'))
  .sort()
  .at(-1);
const RAW = file ? readFileSync(join(MIGRATIONS, file), 'utf8') : '';
const SQL = RAW.replace(/^\s*--.*$/gm, '');

const body = (name: string): string => {
  const a = SQL.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  const b = SQL.indexOf('$function$;', a);
  return a >= 0 && b > a ? SQL.slice(a, b) : '';
};
const DOOR = body('fn_ca_satellite_pay_left_over_locked');
const BUST = body('fn_ca_satellite_record_bust_places');
const HANDS = body('fn_ca_satellite_flag_hands_after_seats');
const SEAT_NOTICE = body('trg_ca_notify_satellite_seat_award');
const PATCH = (() => {
  const a = SQL.indexOf('DO $patch$');
  const b = SQL.indexOf('END $patch$;', a);
  return a >= 0 && b > a ? SQL.slice(a, b) : '';
})();

/** The settlement's ranking, as fn_ca_settle_satellite_cohort holds it. */
const SETTLEMENT_RANK =
  /ORDER BY COALESCE\(public\.fn_ca_tournament_bust_at\(tp\.tournament_id, tp\.user_id\),\s*tp\.eliminated_at\) DESC NULLS LAST,\s*tp\.elimination_sequence DESC/;

describe('a satellite records its true place at the bust', () => {
  it('the migration exists and is one transaction with a short lock wait', () => {
    expect(file, 'migration not found').toBeTruthy();
    expect(SQL).toMatch(/^\s*BEGIN;\s*SET LOCAL lock_timeout = '1s';/m);
    expect(SQL.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(RAW).toMatch(/^-- @live-proof: /);
  });

  it('the bust payer hands a frozen satellite to its own door before the satellite skip', () => {
    expect(PATCH).toContain("pg_get_functiondef('public.fn_ca_pay_tournament_finishers_now(uuid)'");
    expect(PATCH).toMatch(
      /IF EXISTS \(SELECT 1 FROM public\.tournament_satellite_entitlements e\s+WHERE e\.tournament_id = p_tournament_id\) THEN\s+RETURN public\.fn_ca_satellite_record_bust_places\(p_tournament_id\);/
    );
  });

  it('ranks exactly as the settlement ranks, live players plus rank', () => {
    expect(BUST).toMatch(SETTLEMENT_RANK);
    expect(BUST).toMatch(/\+ v_live\)::integer AS place/);
    expect(BUST).toMatch(/tp\.status::text = 'playing' AND tp\.chips > 0/);
  });

  it('places nobody while a bust of the hand is unrecorded', () => {
    const wait = BUST.indexOf("'bust_not_recorded_yet'");
    expect(wait).toBeGreaterThan(-1);
    expect(wait).toBeLessThan(BUST.indexOf('SET position = NULL'));
    expect(BUST).toMatch(/c\.state = 'pending'/);
  });

  it('never moves a paid left over to another finisher', () => {
    expect(BUST.indexOf("'paid_left_over_out_of_order'")).toBeLessThan(
      BUST.indexOf('SET position = NULL')
    );
  });

  it('pays the plan cash row only, for chips, through the one door', () => {
    expect(BUST).toMatch(/v_cash_place = v_seats \+ 1/);
    expect(BUST).toMatch(/AND NOT v_diamond/);
    expect(BUST).toContain('public.fn_ca_satellite_pay_left_over_locked(');
    expect(BUST).not.toMatch(/fn_credit_and_log|chip_balance/);
  });
});

describe('the left over is paid exactly once', () => {
  it('a second call verifies the same finisher, place and amount or refuses', () => {
    expect(DOOR).toMatch(/IF v_count > 1 THEN/);
    expect(DOOR).toMatch(/v_obligation\.user_id IS DISTINCT FROM p_user_id/);
    expect(DOOR).toMatch(/v_obligation\.place IS DISTINCT FROM p_place/);
    expect(DOOR).toMatch(/v_obligation\.amount_paid IS DISTINCT FROM p_amount/);
    expect(DOOR).toMatch(/USING ERRCODE = 'P0404'/);
  });

  it('pays with the settlement key, money path and promo earning source', () => {
    expect(DOOR).toContain(":satellite_remainder:place:'");
    expect(DOOR).toContain("set_config('app.money_path', 'fn_settle_satellite_tournament', true)");
    expect(DOOR).toContain('fn_ca_promo_profit_prepare_tournament_credit(');
    expect(DOOR).toContain("'engine.fn_settle_satellite_tournament'");
    expect(SQL).toMatch(
      /INSERT INTO public\.ca_money_rpc_registry[\s\S]*'fn_ca_satellite_pay_left_over_locked'/
    );
  });

  it('the settlement calls the same door and admits only that prepaid evidence', () => {
    expect(PATCH).toContain('v_left_over := public.fn_ca_satellite_pay_left_over_locked(');
    expect(PATCH).toContain('public.fn_ca_satellite_left_over_paid_at_bust(p_tournament_id)');
    expect(PATCH).toContain("p.id IS DISTINCT FROM (v_prepaid_left_over->>'payout_id')::uuid");
    expect(PATCH).toContain("o.id IS DISTINCT FROM (v_prepaid_left_over->>'obligation_id')::uuid");
    expect(PATCH).toContain(
      "round(v_pool - COALESCE((v_prepaid_left_over->>'amount')::numeric, 0), 2)"
    );
    // The receipt row the settlement owns is still written, unchanged.
    expect(PATCH).toMatch(/INSERT INTO public\.tournament_satellite_remainders[\s\S]*'atomic'\);/);
  });

  it('every in-place change refuses a drifted body', () => {
    expect((PATCH.match(/<> length\(item\.anchor\)/g) ?? []).length).toBe(3);
    expect(PATCH).toContain("RAISE EXCEPTION 'satellite settlement left over block changed'");
  });
});

describe('zero hands after the seats', () => {
  it('the settlement checks inside its own transaction and still settles', () => {
    expect(PATCH).toContain(
      'PERFORM public.fn_ca_satellite_flag_hands_after_seats(p_tournament_id, v_ticket_award_count);'
    );
    expect(HANDS).toMatch(/tp\.position = p_seats \+ 1/);
    expect(HANDS).toMatch(/x\.started_at > v_reached_at/);
    expect(HANDS).toContain("'critical', 'satellite.hand_dealt_after_seats'");
    expect(HANDS).toMatch(/WHERE NOT EXISTS \(/);
    expect(HANDS).not.toMatch(/RAISE EXCEPTION/);
  });
});

describe('winners are told once', () => {
  it('a seat or ticket award writes one notice in the award transaction', () => {
    expect(SQL).toMatch(
      /CREATE TRIGGER zzz_notify_satellite_seat_award\s+AFTER INSERT ON public\.tournament_satellite_awards/
    );
    expect(SEAT_NOTICE).toContain("format('You Won A Seat Into %s'");
    expect(SEAT_NOTICE).toContain(
      "'satellite_seat:' || NEW.tournament_id::text || ':' || NEW.user_id::text"
    );
    expect(SEAT_NOTICE).toMatch(/EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING/);
    expect(SEAT_NOTICE).not.toMatch(/push_outbox/);
  });

  it('the left over notice says what it is, once per tournament and player', () => {
    expect(PATCH).toContain("format('%s %s Left Over Credited From %s'");
    expect(PATCH).toContain(
      "format('You Won A Seat Into %s', COALESCE(v_target, 'The Target Event'))"
    );
    expect(PATCH).toMatch(/n\.data->>'notice_key' = v_key/);
  });

  it('product copy has no em dash and no dollar sign', () => {
    expect(RAW).not.toContain(String.fromCharCode(0x2014));
    for (const copy of [SEAT_NOTICE, PATCH]) {
      expect(copy).not.toMatch(/\$\d|'\$/);
    }
  });
});

describe('the behaviour is proved on a copy of production', () => {
  it('the rehearsal verify query exists and ends in a pass verdict', () => {
    const verify = join(
      ROOT,
      'scripts/dev/rehearsals/20261209012814_a_satellite_pays_its_place_and_left_over_at_the_bust.verify.sql'
    );
    expect(existsSync(verify)).toBe(true);
    const text = readFileSync(verify, 'utf8');
    expect(text).toContain('SET CONSTRAINTS ALL IMMEDIATE');
    expect(text).toContain('fn_settle_satellite_qualifiers');
    expect(text).toContain("RAISE EXCEPTION 'VERIFY PASSED");
  });
});
