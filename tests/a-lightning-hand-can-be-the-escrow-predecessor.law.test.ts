/**
 * LAW: A SIGNED LIGHTNING HAND CAN BE THE PENDING-ESCROW PREDECESSOR
 * (2026-12-01, migration 20261201163132, re-land of the refused 20261201122520,
 * incidents 59818085 and bbe8983c).
 *
 * The union week 2026-11-23..30 was held by table 85c580c7 #61255040. Its
 * opening (0 after Lightning hand #61254999, +400 direct add-on) is honest, but
 * fn_union_pnl_prove_posthand_escrow found predecessors only by occupancy_id,
 * which Lightning receipts never carry, so it fell back to the buy-in and
 * refused the direct add-on's seat chain.
 *
 * What this pins:
 *   1. The install is a counted text edit of the exact production body
 *      (pre-image bc536630..), lands the qualified post-image (3d1b78a4..)
 *      and refuses a replay.
 *   2. A Lightning-shaped predecessor is accepted only through its immutable
 *      lightning_pool link resolution (recorded proof, never a re-derivation),
 *      ready, certified, all players, same scope, same earning club, signed
 *      stack equal to the baseline, and no intervening seat move.
 *   3. A later occupancy-shaped receipt still wins: the Lightning branch is
 *      taken only when it is the nearest signed hand of this chair.
 *   4. Every existing escrow certificate proves byte-for-byte as before.
 *   5. Exactly one hand is certified, through the sanctioned writer, with
 *      pinned proof and original digests, and no original financial row moves.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const sql = readFileSync(
  join(
    ROOT,
    'supabase/migrations/20261201163132_a_lightning_hand_can_be_the_escrow_predecessor_inside_its_bu.sql'
  ),
  'utf8'
);
const code = (t: string) => t.replace(/--[^\n]*/g, '');
const body = code(sql);
const newBranch = body.slice(body.indexOf('$n1$'), body.indexOf('$n1$', body.indexOf('$n1$') + 4));

describe('a signed lightning hand can be the escrow predecessor', () => {
  it('edits the exact production body once and lands the qualified post-image', () => {
    expect(body).toContain("IS DISTINCT FROM 'bc53663008b4c64d21bd68d6e5418411'");
    expect(body).toContain("IS DISTINCT FROM '02713a367588a475f5ec1dbaca1f4392'");
    expect(body).toMatch(
      /\(length\(v_def\) - length\(replace\(v_def, v_old\[i\], ''\)\)\) \/ length\(v_old\[i\]\) <> 1/
    );
    expect(body).not.toMatch(/CREATE OR REPLACE FUNCTION/);
  });

  it('accepts a lightning predecessor only through its immutable lightning record', () => {
    expect(newBranch).toContain('FROM union_pnl_cash_outcome_link_resolutions r');
    expect(newBranch).toContain("r.roster_source='lightning_pool'");
    expect(newBranch).toContain('r.proof_md5=md5(r.proof::text)');
    expect(newBranch).toContain('r.outcome_evidence_md5=md5(old.evidence::text)');
    expect(newBranch).toContain("lightning_proof#>>'{evidence,status}'IS DISTINCT FROM 'ready'");
    expect(newBranch).toContain(
      "lightning_proof#>'{evidence,basis_certified}'IS DISTINCT FROM 'true'::jsonb"
    );
    expect(newBranch).toContain(
      "q->>'earning_club_id'=(SELECT x->>'earning_club_id'FROM jsonb_array_elements(proof_people)x"
    );
    expect(newBranch).toContain(
      'fn_cash_signed_retained_request_matches(p_table,prev.hand_number,prev.payload_hash,prev.accepted_request)'
    );
    expect(newBranch).toContain('FROM cash_seat_move_receipts mv');
    expect(newBranch).toContain(
      "RAISE EXCEPTION 'escrow_refused:signed_original_lightning_predecessor_required'"
    );
    // A re-derived live proof never stands in for the record.
    expect(newBranch).not.toContain('fn_lightning_original_pnl_proof(');
  });

  it('takes the lightning branch only when it is the nearest signed hand of the chair', () => {
    expect(newBranch).toContain('lp.manifest_id IS NULL');
    expect(newBranch).toContain("NOT x?'occupancy_id'");
    // Bounded (the refused 20261201122520 scanned every receipt since the join
    // and timed out at install): only receipts after the occupancy predecessor.
    expect(newBranch).toContain(
      'lp.hand_number>CASE WHEN occ_prev THEN prev.hand_number ELSE -1 END'
    );
    expect(newBranch).toContain('lp.participants@>jsonb_build_array(');
    expect(newBranch).not.toMatch(/NOT EXISTS\s*\(\s*SELECT 1 FROM cash_hand_provenance_receipts/);
    expect(newBranch).toContain('ORDER BY lp.hand_number DESC LIMIT 1');
    // The original occupancy lookup is kept, unchanged, as the other branch.
    expect(newBranch).toContain('ELSIF occ_prev THEN');
  });

  it('keeps every existing certificate and certifies exactly one hand', () => {
    expect(body).toContain("= md5((c.original->'proof')::text)");
    expect(body).toContain('v_proven IS DISTINCT FROM 10');
    const writes = body.match(/fn_union_pnl_certify_posthand_escrow\(/g) ?? [];
    expect(writes).toHaveLength(1);
    expect(body).toContain(
      "'85c580c7-d099-45b0-8b35-aa94aecc155d', 61255040, '8c53a782cb7c8730ef3e626dd1c83308'"
    );
    expect(body).toContain("'31ed7336044bd69a1e50681ef2ebb9d161c33e37090f918a277bcdbe76247a08'");
    expect(body).toContain('v_before IS DISTINCT FROM v_after');
    expect(body).not.toMatch(/\b(INSERT INTO|UPDATE|DELETE FROM)\s+public\./i);
  });
});
