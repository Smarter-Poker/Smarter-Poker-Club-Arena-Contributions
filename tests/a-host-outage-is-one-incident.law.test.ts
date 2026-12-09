/**
 * A HOST OUTAGE IS ONE INCIDENT.
 *
 * 2026-12-07: one Mac Studio outage reached the owner as several critical
 * alerts, each its own Reliability Controller incident, because nothing in
 * the controller knew a producer runs on a host. 20261208225116 declares
 * which producers run on which heartbeat host
 * (smarter_private.reliability_producer_hosts, data) and makes
 * reliability_apply_signal put a NEW firing record from such a producer into
 * the open HostHeartbeatMissing incident while that host's heartbeat is
 * missing.
 *
 * Pins:
 *   - the producer to host mapping is a declared table, never a source list
 *     in code;
 *   - the 20261208225116 seed list leaves PokerAtlas out (a move off the Mac
 *     was planned on 2026-12-08); the move was stopped, and 20261209014007
 *     maps PokerAtlas to the Mac (tests/pokeratlas-alerts-join-the-mac-outage.law.test.ts);
 *   - the join happens only for a new firing member, only while the host is
 *     silent and its heartbeat member firing on an open incident, and is
 *     recorded as a host_outage_member event;
 *   - the change adds no recovery action, escalation path or periodic work.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const sql = readFileSync(
  join(ROOT, 'supabase/migrations/20261208225116_a_host_outage_is_one_incident.sql'),
  'utf8'
);
const flat = (s: string) => s.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ');
const code = flat(sql);
const rawEdits = [...sql.matchAll(/c_new := \$n\$([\s\S]*?)\$n\$;/g)].map((m) => m[1]);
const edits = rawEdits.map(flat);
// What each edit adds beyond the anchor it keeps.
const ANCHOR_LINE =
  'UPDATE smarter_private.reliability_observations SET incident_id = i.id WHERE id = p_observation_id;';

describe('a host outage is one incident', () => {
  it('the producer to host mapping is declared data', () => {
    expect(code).toContain('CREATE TABLE smarter_private.reliability_producer_hosts');
    expect(code).toContain('ENABLE ROW LEVEL SECURITY');
    const seeds = sql.slice(
      sql.indexOf(
        'INSERT INTO smarter_private.reliability_producer_hosts (source, host, runs_there) VALUES'
      ),
      sql.indexOf(
        ';',
        sql.indexOf(
          'INSERT INTO smarter_private.reliability_producer_hosts (source, host, runs_there) VALUES'
        )
      )
    );
    const sources = [...seeds.matchAll(/\('([^']+)', 'ops-mac-studio'/g)].map((m) => m[1]).sort();
    expect(sources).toEqual([
      'install-queue',
      'local.series-runtime',
      'local.tournaments-runtime',
      'local.tours-runtime',
      'mac-studio-git-maintenance',
      'mac-studio.ssd-watch',
    ]);
    // This file's own seeds leave PokerAtlas out; 20261209014007 adds it once
    // the move off the Mac was stopped (see that migration's law test).
    expect(seeds).not.toMatch(/pokeratlas|workers\.|scraper-watchdog/);
    // The function reads the table; it names no producer source itself.
    for (const e of edits) {
      expect(e).not.toMatch(/'(install-queue|mac-studio[^']*|local\.[a-z]+-runtime)'/);
    }
    expect(edits[0]).toContain('FROM smarter_private.reliability_producer_hosts ph');
  });

  it('only a new firing record joins, only while the host is down and its incident open', () => {
    const join_ = edits[0];
    expect(join_).toContain("IF p_status <> 'resolved'");
    expect(join_).toContain(
      'NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_members x WHERE x.member_key = p_member_key)'
    );
    expect(join_).toContain('hb.expected AND hb.silence_event_key IS NOT NULL');
    expect(join_).toContain(
      "hm.member_key = 'host-heartbeat:' || hb.silence_event_key AND hm.status = 'firing'"
    );
    expect(join_).toContain("hi.fingerprint = hm.fingerprint AND hi.status <> 'closed'");
    expect(join_).toContain("ph.source = coalesce(p_evidence->>'raw_source', p_source_family)");
    expect(join_).toContain('v_fp := v_host_fp;');
    // The join is decided before the incident lock, so the member locks the
    // incident it joins.
    expect(rawEdits[0].indexOf('v_fp := v_host_fp;')).toBeGreaterThan(-1);
    expect(rawEdits[0].indexOf('v_fp := v_host_fp;')).toBeLessThan(
      rawEdits[0].lastIndexOf('-- ONE INCIDENT, ONE LOCK ORDER (20261118153245)')
    );
    expect(edits[1]).toContain("'host_outage_member'");
  });

  it('adds no recovery, escalation path or periodic work', () => {
    const added = edits.join(' ').replace(ANCHOR_LINE, '');
    expect(added).not.toMatch(
      /reliability_escalate|reliability_transition|reliability_enqueue_notification/
    );
    expect(added).not.toMatch(/\bUPDATE\b/);
    expect(code).not.toMatch(/cron\.schedule|cron\.job/);
    expect(sql).toMatch(/^-- periodic-work: none added\.$/m);
  });

  it('the install proves the join on fixtures and pins its images', () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).toContain('92b2a877522a624aabc8b99ef2fede5a');
    expect(sql).toContain('HOST_OUTAGE_APPLY_POSTIMAGE_MISMATCH');
    expect(sql).toMatch(/^-- @probe-for: smarter_private\.reliability_apply_signal$/m);
    expect(code).toContain("RAISE EXCEPTION 'probe-unwind'");
    expect(code).toContain('a producer on a down host opened its own incident');
    expect(code).toContain('with the host up a producer firing must open its own incident');
    expect(sql).toMatch(/^-- @live-proof: /m);
  });
});
