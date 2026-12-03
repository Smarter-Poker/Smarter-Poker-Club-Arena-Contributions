/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  A LOW-VPIP BOOT BARS THE GAME FOR ONE HOUR (Dan, 2026-12-02)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Dan, 2026-12-02 19:35 CT: "PLAYERS GET BOOTED WHEN THEIR VPIP ISN'T HIGH
 * ENOUGH TO CONTINUE IN THE GAME. CURRENTLY YOU HAVE TO SIT OUT 2 HOURS BEFORE
 * COMING BACK IN, CHANGE THAT TO 1 HOUR."
 *
 * The bar was two hours from 2026-09-05 because public.fn_cash_session_close
 * held ONE number, v_window = 7200000 ms, and used it for two rules: the
 * low-VPIP bar (barred_until) and the no-rathole window (expires_at on the
 * exit stack). They are separate rules now. The bar reads its own constant,
 * v_bar_window = 3600000 ms; the no-rathole window is still two hours.
 *
 * Every reader takes the length of the bar from the row (fn_cash_rejoin_floor,
 * fn_cash_game_barred_seconds, the lobby countdown, the buy-in refusal text,
 * the horse fleet's door rules), so the writer is the one place the hour is
 * decided, and this law reads the writer. It fails when a later migration
 * touches fn_cash_session_close and brings the bar back onto the two-hour
 * window, changes the hour, or shortens the no-rathole window to match it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { migrationCorpus } from './helpers/migrationCorpus';
import { cashBuyInRefusalText } from '../src/lib/cashBuyIn';

const ONE_HOUR_SLUG = '_a_low_vpip_boot_bars_the_game_for_one_hour.sql';
const BAR_READS_ITS_OWN_WINDOW = 'v_exp := v_now + make_interval(secs => v_bar_window / 1000.0);';
const BAR_IS_ONE_HOUR = 'v_bar_window constant integer := 3600000';

/** A migration that installs a body for fn_cash_session_close, either way this repo does it. */
function writesTheCashOut(sql: string): boolean {
  return (
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_cash_session_close\s*\(/i.test(sql) ||
    (sql.includes('public.fn_cash_session_close(uuid,uuid,numeric,text)') &&
      /EXECUTE\s+replace\(/i.test(sql))
  );
}

describe('a low-VPIP boot bars the game for one hour', () => {
  const corpus = migrationCorpus();
  const oneHour = corpus.filter((m) => m.name.endsWith(ONE_HOUR_SLUG));

  it('one migration gives the bar its own one-hour window', () => {
    expect(oneHour.length).toBe(1);
    const { sql } = oneHour[0];
    expect(sql).toContain(BAR_IS_ONE_HOUR);
    expect(sql).toContain(BAR_READS_ITS_OWN_WINDOW);
    // It installs against the exact body production held, and refuses any other.
    expect(sql).toContain("md5(d) <> '745c2ab6bb017605bcbfbbe6c0025bdb'");
  });

  it('the no-rathole window is still two hours and is not the bar', () => {
    const { sql } = oneHour[0];
    // The install refuses a body where the two-hour window is gone.
    expect(sql).toContain("position('v_window := 7200000;' IN d) = 0");
    expect(sql).not.toMatch(/v_window\s+integer\s*:=\s*3600000/);
    expect(sql).not.toMatch(/v_window\s*:=\s*3600000/);
  });

  it('bars already running were moved to one hour, and nothing else on the row', () => {
    const { sql } = oneHour[0];
    const update = sql.slice(
      sql.indexOf('UPDATE public.cash_rejoin_constraints c'),
      sql.indexOf('GET DIAGNOSTICS v_moved')
    );
    expect(update).toContain("SET barred_until = c.barred_until - interval '1 hour'");
    expect(update).toContain('c.barred_until > now()');
    expect(update).not.toMatch(/expires_at\s*=/);
    expect(update).not.toMatch(/required_stack\s*=/);
    // Horses are players (CLAUDE.md 10.5): the same hour for every seat.
    expect(sql).not.toMatch(/is_horse/);
  });

  it('no later migration puts the bar back on the two-hour window or changes the hour', () => {
    const from = oneHour[0].name.slice(0, 14);
    for (const m of corpus) {
      if (m.name.slice(0, 14) <= from) continue;
      if (!writesTheCashOut(m.sql)) continue;
      const declared = [...m.sql.matchAll(/v_bar_window\s+(?:constant\s+)?integer\s*:=\s*(\d+)/gi)];
      for (const d of declared) expect(d[1], m.name).toBe('3600000');
      if (
        /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_cash_session_close\s*\(/i.test(m.sql)
      ) {
        // A whole new body must carry the one-hour bar itself.
        expect(m.sql, m.name).toContain(BAR_IS_ONE_HOUR);
        expect(m.sql, m.name).toContain(BAR_READS_ITS_OWN_WINDOW);
      }
    }
  });

  it('the native proof executes the hour on real PostgreSQL', () => {
    const proof = readFileSync(
      resolve(__dirname, '..', 'scripts', 'ci', 'test-rathole-floor-per-game-postgres.py'),
      'utf8'
    );
    expect(proof).toContain(oneHour[0].name);
    expect(proof).toContain('a new boot bars the game for exactly one hour');
    expect(proof).toContain('no-rathole window is still two hours');
    expect(proof).toContain('running bar is boot + 1 hour');
    expect(proof).toContain('query(VPIP_ONE_HOUR_ASSERTIONS)');
  });

  it('the player reads a fresh bar as sixty minutes', () => {
    expect(cashBuyInRefusalText({ message: 'VPIP_BARRED:3600' })).toBe(
      'You Were Removed For Low VPIP. You May Rejoin This Game In 60 Minutes'
    );
    expect(cashBuyInRefusalText({ message: 'GAME_BARRED:3600' })).toBe(
      'You Were Removed For Low VPIP. You May Rejoin This Game In 60 Minutes'
    );
  });
});
