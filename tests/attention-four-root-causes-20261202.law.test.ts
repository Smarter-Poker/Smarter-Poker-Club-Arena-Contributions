/**
 * NEEDS YOUR ATTENTION (4) - ROOT-CAUSE FIXES AND HARDENING (2026-12-02)
 *
 * Pins the four source fixes in migration
 * `20261202192940_attention_four_root_causes_local_proof_drill_disposed_phone.sql`
 * so none of them can quietly regress in a later migration:
 *
 *  1. LocalScraperRuntimeFailure (`fn_sp_original_alert_proof`):
 *     matches `local.%-runtime` firing alerts against their exact `:resolved`
 *     twin (`event_key || ':resolved'`, `payload->>'resolves' = event_key`,
 *     monotonic `resolved_at >= original.received_at`) and emits
 *     `kind = 'local_runtime_resolved'`.
 *  2. Disposed unretained unreachable hand (`fn_ca_resolve_landed_unreachable_hand_alerts`):
 *     resolves `ServerTableEngine.authoritative_hand_unreachable` alerts when
 *     `smarter_private.hand_submission_dispositions` records `disposition = 'disposed'`
 *     with `submission_id IS NULL`, zero rows in `hand_submissions` /
 *     `hand_atomic_commits` / `hand_history`, and a later committed hand on the
 *     same table (`closure_basis = 'verified_remeasured'`).
 *  3. Weekly alarm drill subject guard & unarmed closure (`fn_ca_alarm_drill`):
 *     excludes members holding unresolved promo profit custody
 *     (`ca_promo_profit_source_membership`) and union owner memberships
 *     (`trg_union_owner_membership_is_kept`) from drill subject selection without
 *     bypassing any delete guard, and resolves open `alarm-drill-unarmed:%`
 *     drift incidents (never `alarm-drill-failed:%`) when a drill passes all arms.
 *  4. Optional phone verification alert threshold (`fn_sp_digest_attention`):
 *     never pages on 2-4 voluntary skips with zero OTP failures; still pages
 *     when 3+ OTP codes were sent with 0 verified OR a cohort of
 *     `phone_verify_min_eligible` (default 5+) with non-skipped signups falls
 *     below `phone_verify_min_rate`.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const MIG_DIR = join(ROOT, 'supabase/migrations');
const FIX_FILE = '20261202192940_attention_four_root_causes_local_proof_drill_disposed_phone.sql';
const sql = readFileSync(join(MIG_DIR, FIX_FILE), 'utf8');

function newestMigrationMatching(needle: RegExp): { file: string; sql: string } {
  const files = readdirSync(MIG_DIR)
    .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f >= FIX_FILE)
    .sort();
  let match = { file: FIX_FILE, sql };
  for (const f of files) {
    const body = readFileSync(join(MIG_DIR, f), 'utf8');
    if (needle.test(body)) match = { file: f, sql: body };
  }
  return match;
}

describe('Needs Your Attention (4) root-cause fixes and hardening (20261202192940)', () => {
  it('uses one bounded transaction with pre-image/post-image pins, probes and live-proof', () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql.trim().endsWith('COMMIT;')).toBe(true);
    expect(sql).toContain("SET LOCAL lock_timeout = '4s';");
    expect(sql).toContain("SET LOCAL statement_timeout = '10s';");
    expect(sql).toMatch(/^-- @live-proof: /m);
    expect(sql).toMatch(/^-- @probe-exempt: public\.fn_ca_alarm_drill /m);
    expect(sql).toMatch(/^-- @probe-for: public\.fn_sp_original_alert_proof$/m);
    expect(sql).toMatch(/^-- @probe-for: public\.fn_ca_resolve_landed_unreachable_hand_alerts$/m);
    expect(sql).toMatch(/^-- @probe-for: public\.fn_sp_digest_attention$/m);
    for (const pre of [
      'd7f7f35a59819e5f4bd15b2eaa6330bb',
      '17a8c8394a603699ee6b9353b2daf347',
      '9602929947f4dfd4b764ad92b2607db5',
      'f4ac7eee6ceffb61070e6c952be00c32',
    ]) {
      expect(sql).toContain(pre);
    }
    for (const post of [
      'f92fc065091ff20207a934a59442c9d0',
      '280b31fb9f75c5f8028d379154a7ca7a',
      '9d2425809e906bbd58bff14ce3f8babf',
      'b79ec1ce568b5089b2a5f1e4982d2b65',
    ]) {
      expect(sql).toContain(post);
    }
  });

  it('LAW 1: fn_sp_original_alert_proof proves local.%-runtime alerts strictly from matching :resolved twins', () => {
    // The newest file that carries the local-runtime branch must prove it
    // strictly. A later anchored edit that does not touch the branch (for
    // example 20261208224511, which only adds the recovered answer at the
    // RETURN) leaves it as it was; one that did touch it would carry the
    // branch text and be the file read here.
    const latest = newestMigrationMatching(
      /(?:CREATE OR REPLACE FUNCTION public\.fn_sp_original_alert_proof\(|'public\.fn_sp_original_alert_proof\(bigint\)'::regprocedure)[\s\S]*original\.source LIKE 'local\.%-runtime'/
    );
    expect(latest.sql).toContain(
      "original.source LIKE 'local.%-runtime' AND original.status='firing'"
    );
    expect(latest.sql).toContain("closed.event_key=original.event_key||':resolved'");
    expect(latest.sql).toContain("closed.payload->>'resolves'=original.event_key");
    expect(latest.sql).toContain(
      "(closed.payload->>'resolved_at')::timestamptz>=original.received_at"
    );
    expect(latest.sql).toContain("kind:='local_runtime_resolved'");
  });

  it('LAW 2: fn_ca_resolve_landed_unreachable_hand_alerts resolves disposed unretained hands only with strict proof', () => {
    const latest = newestMigrationMatching(
      /(?:CREATE OR REPLACE FUNCTION public\.fn_ca_resolve_landed_unreachable_hand_alerts\(|'public\.fn_ca_resolve_landed_unreachable_hand_alerts\(\)'::regprocedure)/
    );
    expect(latest.sql).toContain("d.disposition = 'disposed'");
    expect(latest.sql).toContain('d.submission_id IS NULL');
    expect(latest.sql).toContain('NOT EXISTS (SELECT 1 FROM smarter_private.hand_submissions s');
    expect(latest.sql).toContain('NOT EXISTS (SELECT 1 FROM public.hand_atomic_commits c');
    expect(latest.sql).toContain('NOT EXISTS (SELECT 1 FROM public.hand_history h');
    expect(latest.sql).toContain('c.hand_number > d.hand_number');
    expect(latest.sql).toContain(
      "closure_basis = COALESCE(i.closure_basis, 'verified_remeasured')"
    );
  });

  it('LAW 3: fn_ca_alarm_drill skips promo-custody and union-owner subjects and closes only unarmed incidents on pass', () => {
    const latest = newestMigrationMatching(
      /CREATE OR REPLACE FUNCTION public\.fn_ca_alarm_drill\(\)/
    );
    const start = latest.sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_alarm_drill()');
    const body = latest.sql.slice(start, latest.sql.indexOf('$function$;', start));
    const choiceAt = body.indexOf('INTO c_midway_club, c_cert_user');
    const choice = body.slice(choiceAt, body.indexOf('LIMIT 1;', choiceAt));
    expect(choice).toContain('public.ca_promo_play_through_grants g');
    expect(choice).toContain('public.ca_promo_profit_gates gate');
    expect(choice).toContain('public.ca_promo_profit_custody w');
    expect(choice).toContain('public.ca_promo_profit_overrides o');
    expect(choice).toContain('public.union_clubs uc');
    expect(choice).toContain('u.owner_id = cm.user_id');
    // Must never bypass promo custody or deep stack guards
    expect(body).not.toContain('app.deep_stack_teardown');
    // Passing drill resolves only alarm-drill-unarmed:%, never alarm-drill-failed:%
    expect(body).toContain('IF cardinality(v_failing) = 0 THEN');
    expect(body).toContain("AND dedupe_key LIKE 'alarm-drill-unarmed:%'");
    expect(body).not.toContain("dedupe_key LIKE 'alarm-drill-failed:%'");
  });

  it('LAW 4: fn_sp_digest_attention stops false-paging optional phone skips while preserving broken-OTP and cohort-drop detection', () => {
    const latest = newestMigrationMatching(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_sp_digest_attention\b|phone_verification_low/i
    );
    expect(latest.sql).toContain(
      "COALESCE((p_metrics#>>'{growth,otp_codes_sent}')::numeric, 0) >= 3 AND COALESCE(v2, 0) = 0"
    );
    expect(latest.sql).toContain("public.fn_sp_setting('phone_verify_min_eligible', 5)");
    expect(latest.sql).toContain(
      "(v_elig - COALESCE((p_metrics#>>'{growth,signups_phone_skipped}')::numeric, 0)) > 0"
    );
  });
});
