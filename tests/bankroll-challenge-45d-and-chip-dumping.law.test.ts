/**
 * THE 25 TO 1K BANKROLL CHALLENGE — 45-DAY CAP & CHIP-DUMPING CONTINGENCIES
 * (Owner order: Dan, 2026-12-06).
 *
 * Pins migration 20261206184148, the Official Rules on the Bankroll Challenge
 * page, src/config/bankrollChallengeRules.ts, and docs/BANKROLL-CHALLENGE-RULES.md.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const migration = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20261206184148_bankroll_challenge_45_day_cap_and_chip_dumping_rules.sql'
  ),
  'utf8'
);
const rules = readFileSync(resolve(ROOT, 'src/config/bankrollChallengeRules.ts'), 'utf8');
const doc = readFileSync(resolve(ROOT, 'docs/BANKROLL-CHALLENGE-RULES.md'), 'utf8');
const page = readFileSync(resolve(ROOT, 'src/pages/BankrollChallengePage.tsx'), 'utf8');

describe('bankroll challenge 45-day cap and chip-dumping contingencies', () => {
  it('hard-codes the 45-day cap in schema constraints, proven balance, ledger trigger, status read, and payout door', () => {
    expect(migration).toContain(
      'ADD COLUMN IF NOT EXISTS time_limit_days integer NOT NULL DEFAULT 45'
    );
    expect(migration).toContain('bankroll_challenge_45_day_cap');
    expect(migration).toContain("completed_at <= started_at + interval '45 days'");
    expect(migration).toContain("finish.created_at <= seed.created_at + interval '45 days'");
    expect(migration).toContain(
      "PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'expired', '45_day_cap_exceeded')"
    );
    expect(migration).toContain(
      "PERFORM public.fn_ca_bankroll_challenge_end(v_uid, 'expired', '45_day_cap_exceeded')"
    );
    expect(migration).toContain("v_entry.completed_at > v_entry.started_at + interval '45 days'");
    expect(migration).toContain("RETURN jsonb_build_object('success', false, 'status', 'expired')");
  });

  it('hard-codes chip-dumping contingencies for both dumping and receiving dumping', () => {
    expect(migration).toContain('smarter_private.bankroll_challenge_has_chip_dumping');
    // Both player_a and player_b in collusion_tracking CHIP_DUMP
    expect(migration).toContain('(ct.player_a = p_user OR ct.player_b = p_user)');
    expect(migration).toContain("ct.pattern_type = 'CHIP_DUMP'");
    // Both source_user_id (dumper) and recipient_id (receiver) in ca_promo_integrity_cases
    expect(migration).toContain('(c.source_user_id = p_user OR c.recipient_id = p_user)');
    expect(migration).toContain('public.ca_promo_integrity_releases');
    // anti_cheat_flags chip_dump / chip_dumping
    expect(migration).toContain(
      "lower(COALESCE(f.flag_type, '')) IN ('chip_dump', 'chip_dumping')"
    );
    // Enforced in proven balance, ledger trigger, bonus payout door, status read, signup door, and owner disqualification RPC
    expect(migration).toContain(
      'AND NOT smarter_private.bankroll_challenge_has_chip_dumping(p_user)'
    );
    expect(migration).toContain(
      "PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'chip_dumping', 'chip_dumping_detected')"
    );
    expect(migration).toContain(
      "RETURN jsonb_build_object('success', false, 'status', 'chip_dumping_disqualified')"
    );
    expect(migration).toContain(
      "RETURN jsonb_build_object('success', false, 'status', 'chip_dumping_disqualified', 'amount', 0)"
    );
    expect(migration).toContain(
      'CREATE OR REPLACE FUNCTION public.fn_bankroll_challenge_disqualify_chip_dumping('
    );
  });

  it('posts both the 45-day cap and chip-dumping rules on the Official Rules page and documentation', () => {
    expect(rules).toContain('timeLimitDays: 45');
    expect(rules).toContain("title: '45-Day Time Limit'");
    expect(rules).toContain("title: 'No Chip Dumping'");
    expect(rules).toContain('Capped At 45 Days');
    expect(rules).toContain('Dumping Chips Or Receiving Dumped Chips');
    expect(rules).toContain('expired:');
    expect(rules).toContain('chip_dumping:');
    expect(doc).toContain('**45-Day Time Limit.**');
    expect(doc).toContain('**No Chip Dumping.**');
    expect(page).toContain("expired: '45-Day Limit'");
    expect(page).toContain("chip_dumping: 'Chip Dumping'");
    expect(page).toContain('Within 45 Days');
    expect(rules + doc + page).not.toMatch(/—/);
  });
});
