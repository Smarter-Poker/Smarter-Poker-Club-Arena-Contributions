/**
 * A RECOVERED ALERT IS NOT AN UNTOUCHED ALERT, AND IT IS NOT A FIXED ONE.
 *
 * 2026-12-08: the digest said "Not Yet Picked Up - 0 of 4 linked original
 * alert records are resolved or reviewed" for a HostHeartbeatMissing and three
 * ScraperDead alerts that their sources had reported cleared hours earlier
 * (one resolved in place, three with an event_key || ':resolved' twin).
 * 20261208224511 makes fn_sp_original_alert_proof answer `recovered` for that
 * source evidence and fn_sp_daily_digest show the item as 'recovered'.
 *
 * These pins hold the two halves of the rule:
 *   - recovery is recognised from the source's own evidence after the last
 *     firing (the resolved-in-place row, or the twin with the same source,
 *     alert, ':resolved' key and payload.resolves);
 *   - recovery never becomes verified, reviewed or a fix kind, and the digest
 *     never ranks it above a verified fix or an investigation.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const FILE = join(
  ROOT,
  'supabase/migrations/20261208224511_a_recovered_alert_is_not_an_untouched_alert.sql'
);
const sql = readFileSync(FILE, 'utf8');
const flat = (s: string) => s.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ');

/** The replacement text of each anchored edit, in order. */
function replacements(): string[] {
  return [...sql.matchAll(/c_new := \$n\$([\s\S]*?)\$n\$;/g)].map((m) => flat(m[1]));
}

describe('a recovered alert is not an untouched alert', () => {
  const [, proofReturn, singleStatus, groupedStatus, groupedText, singleText, proofs, groupedCount, bucket] =
    replacements();

  it('recovery is read from the source evidence after the last firing', () => {
    expect(proofReturn).toContain("IF NOT verified AND NOT reviewed THEN");
    // In place: the alert row resolved by its producer.
    expect(proofReturn).toContain("IF original.status='resolved'");
    expect(proofReturn).toContain("(original.payload->>'resolved_at')::timestamptz>=v_last_firing_at");
    // Twin: same source and alert, ':resolved' key, payload.resolves names it.
    for (const clause of [
      'closed.source=original.source',
      "closed.event_key=original.event_key||':resolved'",
      "closed.status='resolved'",
      'closed.alertname IS NOT DISTINCT FROM original.alertname',
      "closed.payload->>'resolves'=original.event_key",
      'closed.received_at)>=v_last_firing_at',
    ])
      expect(proofReturn).toContain(clause);
  });

  it('recovery never becomes verified, reviewed or a fix kind', () => {
    const recovery = proofReturn.slice(0, proofReturn.indexOf('RETURN jsonb_build_object'));
    expect(recovery).not.toMatch(/\bverified\s*:=/);
    expect(recovery).not.toMatch(/\breviewed\s*:=/);
    expect(recovery).not.toMatch(/\bkind\s*:=/);
    expect(recovery).not.toMatch(/\breference\s*:=/);
    expect(proofReturn).toContain(
      "'verified',verified,'kind',kind,'reference',reference, 'recovered',v_recovered_at IS NOT NULL"
    );
    // Nothing in this file writes an alert.
    expect(flat(sql)).not.toMatch(/\bUPDATE public\.operational_alert_events\b/i);
    expect(flat(sql)).not.toMatch(/verified_fixed/);
  });

  it('the digest ranks recovered below a fix and an investigation, above untouched', () => {
    expect(singleStatus).toMatch(
      /THEN 'fixed' WHEN o\.investigation_status = 'investigating' THEN 'in_progress' WHEN COALESCE\(\(public\.fn_sp_original_alert_proof\(o\.id\)->>'recovered'\)::boolean,false\) THEN 'recovered'/
    );
    expect(groupedStatus).toMatch(
      /WHEN grouped\.investigating > 0 THEN 'in_progress' WHEN grouped\.recovered > 0 AND grouped\.reviewed \+ grouped\.recovered = grouped\.members THEN 'recovered' ELSE 'not_picked_up' END/
    );
    expect(groupedCount).toContain(
      "count(*) FILTER(WHERE NOT COALESCE((m.proof->>'reviewed')::boolean,false) AND COALESCE((m.proof->>'recovered')::boolean,false)) recovered"
    );
    expect(bucket).toContain("'recovered', count(*) FILTER (WHERE x->>'status' = 'recovered')");
  });

  it('the item says it recovered and that the cause is not yet verified fixed', () => {
    expect(groupedText).toContain('recovered on their own, cause not yet verified fixed');
    expect(singleText).toContain("public.fn_sp_original_alert_proof(o.id)->>'recovery'");
    expect(proofs).toContain("'recovered',m.proof->'recovered','recovery',m.proof->'recovery'");
    expect(proofReturn).toContain('cause not yet verified fixed');
  });

  it('the install pins its pre and post images and proves itself live', () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).toContain('f2a4c4e488bdeeb856d2b1ca243935c5');
    expect(sql).toContain('5a49bd50a060dcfd733b6679d1e16549');
    expect(sql).toContain('RECOVERED_PROOF_POSTIMAGE_MISMATCH');
    expect(sql).toContain('RECOVERED_DIGEST_POSTIMAGE_MISMATCH');
    expect(sql).toMatch(/^-- @probe-for: public\.fn_sp_original_alert_proof$/m);
    expect(sql).toMatch(
      /^-- @live-proof: .*fn_sp_original_alert_proof\(454517\)->>'recovered'.*NOT COALESCE\(\(public\.fn_sp_original_alert_proof\(454517\)->>'verified'\)::boolean, true\)/m
    );
  });
});
