import { describe, expect, it } from 'vitest';
import {
  clusteredMean,
  efficacyAllowed,
  formatTrialReport,
  splitCheck,
  trialReport,
} from '../../scripts/ops/horse-trial-report-lib.mjs';
import { parseArgs } from '../../scripts/ops/horse-trial-report.mjs';

/**
 * THE TRIAL READER (2026-12-03, PLO-OWNER lead-14 worker TRIAL): it reports by the pre-registered rule and REFUSES to
 * print efficacy before the stopping rule allows (fixed horizon, one read at the end); a stopped trial is NOT MET.
 */
const trial = (over: Record<string, unknown> = {}) => ({
  trial_id: '11111111-2222-4333-8444-555555555555',
  option: 'omahaOpenerFacingThreeBetRealisedPrice',
  game: 'plo5',
  share_bp: 2000,
  starts_at: '2026-12-04T00:00:00Z',
  expires_at: '2026-12-18T00:00:00Z',
  status: 'running',
  stop_reason: null,
  bars_sha256: 'b'.repeat(64),
  replaces_bars: ['B3', 'B6', 'B8'],
  ...over,
});
let seq = 0;
const row = (arm: 'on' | 'off', chips: number, changed: boolean, hand?: string) => ({
  hand_id: hand ?? `h${seq++}`,
  arm,
  action_ordinal: seq,
  verdict_before: 'call',
  verdict_after: changed ? 'fold' : 'call',
  size_changed: false,
  applied: arm === 'on' && changed,
  unread: false,
  from_node_chips: chips,
  big_blind: 2,
});
const rows = () => {
  const out = [];
  for (let i = 0; i < 200; i++) out.push(row('on', 40 + (i % 5) * 4, i % 2 === 0));
  for (let i = 0; i < 800; i++) out.push(row('off', (i % 5) * 4 - 8, i % 2 === 0));
  return out;
};
const BEFORE = Date.parse('2026-12-10T00:00:00Z');
const AFTER = Date.parse('2026-12-18T00:00:01Z');

describe('the reader withholds efficacy until the stopping rule allows', () => {
  it('a running trial before its horizon prints the split and the counts only', () => {
    const r = trialReport(trial(), rows(), BEFORE);
    expect(r.efficacy).toBeNull();
    expect(r.verdict).toBeUndefined();
    const text = formatTrialReport(r);
    expect(text).toMatch('EFFICACY WITHHELD');
    expect(text).not.toMatch(/PRIMARY|SECONDARY|VERDICT/);
    expect(text).toMatch(/SPLIT hands on 200 \/ off 800/);
  });
  it('at the horizon it prints the primary, per hand and per changed decision, and the verdict', () => {
    const r = trialReport(trial(), rows(), AFTER);
    expect(r.efficacy?.primary.estimate).toBeGreaterThan(0);
    expect(r.verdict).toBe('MET');
    expect(formatTrialReport(r)).toMatch(/PRIMARY .*SECONDARY|VERDICT MET/s);
  });
  it('a stopped trial is NOT MET, whatever its numbers', () => {
    const r = trialReport(trial({ status: 'stopped', stop_reason: 'S1 harm' }), rows(), BEFORE);
    expect(r.verdict).toBe('NOT MET (stopped: S1 harm)');
  });
  it('an expired trial reads at once', () => {
    expect(efficacyAllowed(trial({ status: 'expired' }), BEFORE).allowed).toBe(true);
    expect(efficacyAllowed(trial(), BEFORE).allowed).toBe(false);
  });
  it('NOT MET when the secondary has the other sign, or the primary is under 2 SE', () => {
    const mixed = [...rows()];
    for (const r of mixed)
      if (r.arm === 'on' && r.verdict_after === 'fold') r.from_node_chips = -400;
    expect(trialReport(trial(), mixed, AFTER).verdict).toBe('NOT MET');
  });
});

describe('the statistics', () => {
  it('the split check: z of the ON hands against the share', () => {
    expect(splitCheck(rows(), 2000).z).toBeCloseTo(0, 5);
    expect(Math.abs(splitCheck(rows(), 5000).z!)).toBeGreaterThan(3);
  });
  it('clustering by hand: two nodes of one hand are one cluster', () => {
    const a = clusteredMean([
      row('on', 10, true, 'x'),
      row('on', 10, true, 'x'),
      row('on', -10, true, 'y'),
    ]);
    expect(a.hands).toBe(2);
    expect(a.n).toBe(3);
  });
  it('arguments', () => {
    expect(parseArgs(['--trial', '11111111-2222-4333-8444-555555555555', '--json']).json).toBe(
      true
    );
    expect(() => parseArgs(['--trial', 'x'])).toThrow();
  });
});
