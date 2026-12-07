/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LAW - DAILY MISSIONS AND LOGIN STREAKS REACH THE WALLET
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * 2026-12-06/07. Daily Rewards shipped a player-facing route to
 * award_diamonds_v2 that fn_guard_profile_privileged_columns did not name, so
 * nobody could complete Daily Missions (42501), and three 30-day login streak
 * rewards were refused behind a swallowed warning.
 *
 * The second test is the general rule: a migration that gives a player's session
 * a new route into the diamond issuers names that route in the guard.
 */
import { describe, expect, it } from 'vitest';
import { migrationNames, migrationText } from './helpers/migrationCorpus';

const NAME = '20261207164130_daily_missions_and_login_streaks_reach_the_wallet.sql';
const MIG = migrationText(NAME);
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');

describe('LAW: daily missions and login streaks reach the wallet', () => {
  it('the guard names both routes in place, with every function on them pinned', () => {
    for (const pin of [
      '8504f07ba52c09c34f10ac4e568262fe',
      'd4a288b4436db56543384287a33442a4',
      '7337b00fdbc478d3ffa96a4394ba3445',
      '08e5453a84bafb83a84ddd61cb94c957',
      'be66bce2cc6ed586b2958438f9759a92',
      'cf1e0cb9ce77e2f354ca2445b184453b',
    ])
      expect(code(MIG)).toContain(pin);
    expect(MIG).toContain("OR v_stack ~ 'function smarter_private[.]daily_v1_settle_missions[(]'");
    expect(MIG).toContain(
      "OR v_stack ~ 'function (public[.])?fn_achievement_unlock_server[(]'$new$;"
    );
    expect(MIG).toContain('EXECUTE replace(v_def, v_old, v_new);');
    expect(MIG).toContain(
      "PERFORM public.fn_ca_declare_guard_redefinition('fn_guard_profile_privileged_columns',"
    );
    // It opens no issuer to a browser role and pays nobody itself.
    expect(code(MIG)).not.toMatch(/GRANT\s+EXECUTE|UPDATE\s+public\.profiles|INSERT\s+INTO/i);
  });

  it('the shared hand grant is the columns the magazine reads, to the server only', () => {
    const grants = code(MIG).match(/GRANT[\s\S]*?;/g) ?? [];
    expect(grants.map((g) => g.replace(/\s+/g, ' '))).toEqual([
      'GRANT SELECT (token, sender_id, preview, created_at, revoked_at, view_count) ON public.ca_shared_hands TO service_role;',
    ]);
  });

  it('a new private route that calls award_diamonds_v2 is named in the guard', () => {
    const later = migrationNames().filter((n) => n >= '20261205');
    const corpus = later.map((n) => code(migrationText(n)));
    const guardText = corpus.join('\n');
    const unnamed: string[] = [];
    const routes: string[] = [];
    corpus.forEach((sql, i) => {
      // Name and body only: the text after a function's closing quote is not its.
      for (const m of sql.matchAll(
        /FUNCTION\s+(smarter_private\.[a-z0-9_]+)\s*\((?:(?!FUNCTION\s)[\s\S])*?\bAS\s+(\$[a-z0-9_]*\$)([\s\S]*?)\2/gi
      )) {
        const [, name, , body] = m;
        if (!/\baward_diamonds_v2\s*\(/.test(body)) continue;
        routes.push(name);
        if (!guardText.includes(`function ${name.replace('.', '[.]')}[(]`))
          unnamed.push(`${later[i]}: ${name}`);
      }
    });
    // The scan sees the route that started this.
    expect(routes).toContain('smarter_private.daily_v1_settle_missions');
    expect(unnamed).toEqual([]);
  });
});
