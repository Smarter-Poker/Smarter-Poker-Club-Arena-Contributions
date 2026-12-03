/**
 * Regression proofs for deterministic SQL semantic settlement refusal
 * fast-escalation, post-commit drain loop exit on deterministic refusal,
 * and player-visible `settlement_status` table broadcast.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  isDeterministicHandCommitSqlError,
  isLedgerInvariantRefusal,
} from '../services/supabase/handHistory.js';

describe('Deterministic SQL semantic settlement refusal fast escalation', () => {
  it('classifies deterministic SQLSTATE errors (P0001, 23505, 23514, 23502, 23503, 22023, 22P02) without breaking isLedgerInvariantRefusal', () => {
    for (const code of ['P0001', '23505', '23514', '23502', '23503', '22023', '22P02']) {
      expect(
        isDeterministicHandCommitSqlError({
          code,
          message: `promo_integrity_refusal_${code}`,
        }),
        `code ${code}`
      ).toBe(true);
    }
    // Retryable serialization, deadlock, lock timeout, statement timeout, and transport errors stay retryable.
    for (const code of ['40001', '40P01', '55P03', '57014', '08006', '53300', '', undefined]) {
      expect(
        isDeterministicHandCommitSqlError({ code, message: 'transient error' }),
        `retryable code ${String(code)}`
      ).toBe(false);
    }
    expect(isDeterministicHandCommitSqlError(null)).toBe(false);
    // Preserve exact narrow contract of isLedgerInvariantRefusal.
    expect(
      isLedgerInvariantRefusal({
        code: 'P0001',
        message: 'REFUSED: balance_moved_without_its_ledger_row',
      })
    ).toBe(false);
  });

  it('wires fast-fail SQL refusal, post-commit deterministic break, and settlement_status broadcasts', () => {
    const settlement = readFileSync(
      join(process.cwd(), 'src/engine/ServerTableEngineSettlement.ts'),
      'utf8'
    );
    const base = readFileSync(join(process.cwd(), 'src/engine/ServerTableEngineBase.ts'), 'utf8');
    const handHistory = readFileSync(
      join(process.cwd(), 'src/services/supabase/handHistory.ts'),
      'utf8'
    );

    expect(handHistory).toContain('isDeterministicHandCommitSqlError(error)');
    expect(handHistory).toContain('atomic hand commit refused (sql_semantic_refusal:');
    expect(settlement).toContain("type: 'settlement_status'");
    expect(settlement).toContain('isDeterministicHandCommitSqlError(');
    expect(base).toContain("type: 'settlement_status'");
    expect(base).toContain('SETTLEMENT_BLOCKED_MS');
  });
});
