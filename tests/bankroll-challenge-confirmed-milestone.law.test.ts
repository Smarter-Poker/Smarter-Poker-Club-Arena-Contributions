import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const change = readFileSync(
  resolve(
    __dirname,
    '../supabase/migrations/20261206044437_bankroll_milestone_requires_proof_of_25_earned_to_1000.sql'
  ),
  'utf8'
);
const proof = change.split('AS $balance$')[1].split('$balance$;')[0];
const tracker = change
  .split('FUNCTION public.fn_ca_bankroll_challenge_on_ledger()')[1]
  .split('$function$;')[0];
const payer = change
  .split('FUNCTION public.fn_ca_bankroll_challenge_pay_bonus(p_user_id uuid)')[1]
  .split('$function$;')[0];

describe('the 2,500 bonus needs a receipted 25-to-1,000 run', () => {
  it('starts at a posted 0-to-25 award tied to both receipt and journal', () => {
    for (const fragment of [
      'tx.id = award.transaction_id',
      'seed.correlation_id = award.op_id',
      'seed.pre_to_balance = 0 AND seed.post_to_balance = 25',
      'award.amount = 25',
      'tx.amount = 25',
      'NOT COALESCE(tx.is_reversed, false)',
    ])
      expect(proof).toContain(fragment);
  });
  it('excludes chips already in play when the starter arrived', () => {
    for (const fragment of [
      's.joined_at <= seed.created_at',
      's.left_at IS NULL OR s.left_at >= seed.created_at',
      'p.registered_at <= seed.created_at',
      'p.eliminated_at IS NULL OR p.eliminated_at >= seed.created_at',
      't.ended_at IS NULL OR t.ended_at >= seed.created_at',
    ])
      expect(proof).toContain(fragment);
  });
  it('uses the witnessed posted returning credit and removes every spend', () => {
    expect(proof).toContain('finish.id = p_finish AND finish.chain_seq > seed.chain_seq');
    expect(proof).toContain("finish.status = 'posted' AND finish.club_id = p_club");
    expect(proof).toContain('25 + incoming.credits - outgoing.debits');
    expect(proof).toContain("bool_and(l.to_type = 'player_wallet'");
    expect(
      proof.match(/l.chain_seq > edges.start_seq AND l.chain_seq <= edges.finish_seq/g)
    ).toHaveLength(2);
    expect(tracker).toContain('IF v_proven >= v_entry.target_amount THEN');
    expect(tracker).toContain('qualifying_ledger_id = NEW.id');
  });
  it('pays once off the hand path and checks the same proof before the disbursement', () => {
    expect(tracker).not.toContain('public.fn_promo_disburse(');
    expect(payer.indexOf('qualification_unverified')).toBeGreaterThan(payer.indexOf('FOR UPDATE'));
    expect(payer.indexOf('qualification_unverified')).toBeLessThan(
      payer.indexOf('public.fn_promo_disburse(')
    );
    expect(payer).toContain("md5('bankroll-challenge-bonus:' || p_user_id::text)::uuid");
    expect(change).toContain(
      'CHECK (start_amount = 25 AND target_amount = 1000 AND bonus_amount = 2500)'
    );
  });
});
