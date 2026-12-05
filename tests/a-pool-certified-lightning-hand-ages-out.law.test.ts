/**
 * LAW - A POOL-CERTIFIED LIGHTNING HAND AGES OUT WITH THE HORSE RETENTION
 * (20261205145751).
 *
 * Dan, CLAUDE.md 10.5 ruling 1: horse-only hands are pruned after eight days;
 * a hand a person was dealt into is kept forever. Production 2026-12-05: about
 * 3.5M horse-only Lightning hands since 2026-10-15 were never pruned, because
 * smarter_private.horse_cash_retention_accounting_ready knew one certification
 * basis, the dealt-chair manifest, which a Lightning hand cannot have (its
 * players hold pool reservations). Every one of those hands is certified by
 * the second, established basis: the proven lightning_pool resolution
 * fn_lightning_record_original_pnl writes when it settles (20261019194126),
 * which the weekly union reader and smarter_private.cash_hand_certification
 * already accept.
 *
 * The gate now admits exactly that basis and nothing looser: the exactly
 * linked resolution (fn_union_pnl_cash_outcome_link), the platform's own
 * proof re-run on the original rows reproducing the recorded proof md5, every
 * original guard of the dealt-chair path, a final settlement claim, and no
 * result booked to the union itself (original_lightning_funding_owner_evidence
 * re-reads that hand's history row whenever its week is read). It writes
 * nothing. Behaviour is proved natively, red on production's captured gate,
 * by scripts/ci/test-a-pool-certified-lightning-hand-ages-out-postgres.py.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const MIGRATION = read(
  'supabase/migrations/20261205145751_a_pool_certified_lightning_hand_ages_out.sql'
);
const CODE = MIGRATION.split('\n')
  .filter((l) => !l.trimStart().startsWith('--'))
  .join('\n');

function between(text: string, start: string, end: string): string {
  const a = text.indexOf(start);
  expect(a, `missing: ${start}`).toBeGreaterThan(-1);
  const b = text.indexOf(end, a + start.length);
  expect(b, `missing end after: ${start}`).toBeGreaterThan(a);
  return text.slice(a, b + end.length);
}

const HELPER = between(
  CODE,
  'CREATE FUNCTION smarter_private.horse_lightning_retention_accounting_ready(',
  'END $function$'
);
const GATE = between(
  MIGRATION,
  'CREATE OR REPLACE FUNCTION smarter_private.horse_cash_retention_accounting_ready(',
  'END $function$'
);

describe('a pool-certified Lightning hand ages out with the horse retention', () => {
  it('is one transaction that replaces only the captured production gate', () => {
    expect(MIGRATION.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(MIGRATION.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(CODE).toContain("IS DISTINCT FROM '508d86122924b351e8b04a588f8bc894'");
    expect(CODE).toContain('lightning_retention_gate_preimage_changed');
    const fixture = read('scripts/ci/fixtures/lightning-horse-retention/horse_cash_retention_accounting_ready.sql');
    expect(createHash('md5').update(fixture).digest('hex')).toBe('508d86122924b351e8b04a588f8bc894');
    // The dealt-chair path is the captured body, byte for byte, below the new branch.
    const branchStart = GATE.indexOf(' -- A Lightning hand has no dealt-chair manifest');
    const branchEnd = GATE.indexOf(' END IF;\n', GATE.indexOf('RETURN smarter_private.horse_lightning_retention_accounting_ready')) + ' END IF;\n'.length;
    expect(GATE.slice(0, branchStart) + GATE.slice(branchEnd) + '\n').toBe(fixture);
    expect(MIGRATION).toMatch(/^-- @live-proof: .*'a049217de017c123b3f1e5e627cc0bd5'.*'0ba1dab19ffb8f03752f31ee3b431b96'$/m);
  });

  it('routes only the exact Lightning receipt shape, on a Lightning hand, to the pool basis', () => {
    expect(GATE).toContain("IF p.manifest_id IS NULL AND p.status='uncertified'");
    expect(GATE).toContain(`AND p.issues='["original_dealt_manifest_missing"]'::jsonb`);
    expect(GATE).toContain('EXISTS(SELECT 1 FROM public.lightning_hand lh WHERE lh.host_table_id=p_table AND lh.hand_number=p_number)');
  });

  it('admits a Lightning hand only through its proven, exactly linked lightning_pool resolution, re-proved live', () => {
    expect(HELPER).toContain('SELECT * INTO r FROM public.fn_union_pnl_cash_outcome_link(o);');
    expect(HELPER).toContain("r.roster_source IS DISTINCT FROM 'lightning_pool'");
    expect(HELPER).toContain("r.proof->>'status' IS DISTINCT FROM 'proven'");
    expect(HELPER).toContain("r.evidence->>'status' IS DISTINCT FROM 'ready'");
    expect(HELPER).toContain("r.evidence->'basis_certified' IS DISTINCT FROM 'true'::jsonb");
    expect(HELPER).toContain("r.evidence->'all_players_included' IS DISTINCT FROM 'true'::jsonb");
    expect(HELPER).toContain(
      'IF md5(public.fn_lightning_original_pnl_proof(p_table,p_number)::text) IS DISTINCT FROM r.proof_md5 THEN RETURN false; END IF;'
    );
  });

  it('keeps every original guard of the dealt-chair path, and the hands the weekly reader still reads', () => {
    for (const guard of [
      "p.accepted_request#>'{hand_row,has_human}' IS DISTINCT FROM 'false'::jsonb",
      "p.accepted_request#>'{hand_row,tournament_id}' IS DISTINCT FROM 'null'::jsonb",
      'smarter_private.horse_cash_retained_request_matches(p_table,p_number,p.payload_hash,p.accepted_request)',
      'smarter_private.f06_hand_cards_unresolved(p_table,p_number)',
      'smarter_private.f06_movement_boundary_retained(p_table,p_number)',
      'h.has_human IS DISTINCT FROM false OR h.reported IS true',
      'FROM public.bbj_payouts b',
      'FROM public.hand_projection_outbox x',
      "t.state='pending'",
      "k.status IS DISTINCT FROM 'succeeded'",
      "NOT k.result ? 'request'",
      'FROM smarter_private.horse_settlement_key_certificates c',
      'lh.settled_at IS NOT NULL AND lh.voided_at IS NULL',
    ])
      expect(HELPER).toContain(guard);
    // A result booked to the union is re-read from the hand's history row by
    // original_lightning_funding_owner_evidence: that history is kept.
    expect(HELPER).toContain(
      "q->>'ownership_scope'='original_lightning_pool_session' AND q->>'earning_club_id'=r.game_scope->>'game_union_id'"
    );
  });

  it('decides by the original record, never by current horse identity, and writes nothing', () => {
    expect(HELPER).not.toMatch(/is_horse/);
    expect(CODE).not.toMatch(/\b(?:INSERT|UPDATE|DELETE)\b/i);
    expect(CODE).not.toMatch(/cron\.(?:schedule|alter_job)|hand_history_retention_policy/i);
    expect(CODE).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.horse_lightning_retention_accounting_ready(uuid,bigint) FROM PUBLIC, anon, authenticated, service_role;'
    );
  });

  it('is proved natively, red on the captured gate, by its own workflow', () => {
    const proof = read('scripts/ci/test-a-pool-certified-lightning-hand-ages-out-postgres.py');
    expect(proof).toContain("assert before[1001] is False");
    expect(proof).toContain("assert after[1001] is True");
    expect(proof).toContain('assert snapshot() == rows_before');
    expect(read('.github/workflows/a-pool-certified-lightning-hand-ages-out.yml')).toContain(
      'python3 scripts/ci/test-a-pool-certified-lightning-hand-ages-out-postgres.py'
    );
  });
});
