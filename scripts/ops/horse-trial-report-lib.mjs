// scripts/ops/horse-trial-report-lib.mjs
// THE TRIAL READER, PURE PART (2026-12-03, PLO-OWNER lead-14 worker TRIAL; design l14-ab/DESIGN.md section 4,
// engine server/src/engine/HorseOptionTrial.ts, migration *_horse_option_trial_instrument_ships_dark.sql).
//
// Reads one trial's receipts (public.ca_horse_trial_receipts: one row per in-trial Horse decision of a people-present
// table hand; arm, the option's verdict before and after, applied, the Horses' chips from that node to the hand's end)
// and reports it by the pre-registered rule:
//   PRIMARY (intention to treat): per eligible node, chips from the node in big blinds, ON minus OFF, SE cluster-robust
//     by hand; also per hand (the hand's first in-trial node), by arm. MET iff the node estimate > 0 by >= 2.0 SE AT THE
//     HORIZON.
//   SECONDARY (per changed decision): the nodes where the verdict differs from before (kind or size), both arms;
//     ON minus OFF, n and SE. Must have the primary's sign.
//   SPLIT: hands by arm against the share (z); unread verdicts by arm.
// STOPPING RULE: a fixed horizon and ONE efficacy read at the end. While the trial runs and its horizon has not
// passed, efficacy is WITHHELD: only the split and the counts print (harm, split, chip cap and expiry stops are the
// database's own, automatic). A stopped trial is NOT MET; its data print with that verdict. No re-analysis with
// another endpoint: the endpoints are fixed here.
// Pure: no I/O. Never throws on empty input.

export const MET_Z = 2.0;
export const CHANGED = (r) =>
  !r.unread && (r.verdict_before !== r.verdict_after || r.size_changed === true);

const bb = (r) => Number(r.from_node_chips) / Number(r.big_blind);

/** Mean and hand-cluster-robust variance of the mean of y over rows. */
export function clusteredMean(rows, y = bb) {
  const n = rows.length;
  if (n === 0) return { n: 0, hands: 0, mean: null, variance: null };
  let sum = 0;
  for (const r of rows) sum += y(r);
  const mean = sum / n;
  const byHand = new Map();
  for (const r of rows) byHand.set(r.hand_id, (byHand.get(r.hand_id) ?? 0) + (y(r) - mean));
  let v = 0;
  for (const s of byHand.values()) v += s * s;
  return { n, hands: byHand.size, mean, variance: byHand.size > 1 ? v / (n * n) : null };
}

/** Plain mean and variance of the mean (independent rows). */
export function plainMean(values) {
  const n = values.length;
  if (n === 0) return { n: 0, mean: null, variance: null };
  const mean = values.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { n, mean, variance: null };
  const ss = values.reduce((a, b) => a + (b - mean) ** 2, 0);
  return { n, mean, variance: ss / (n - 1) / n };
}

const diff = (on, off) =>
  on.mean === null || off.mean === null || on.variance === null || off.variance === null
    ? { estimate: null, se: null, z: null }
    : (() => {
        const se = Math.sqrt(on.variance + off.variance);
        const estimate = on.mean - off.mean;
        return { estimate, se, z: se > 0 ? estimate / se : null };
      })();

/** Hands by arm against the share: z of the ON count. */
export function splitCheck(rows, shareBp) {
  const on = new Set();
  const off = new Set();
  for (const r of rows) (r.arm === 'on' ? on : off).add(r.hand_id);
  const n = on.size + off.size;
  const p = shareBp / 10000;
  const z = n > 0 ? (on.size - n * p) / Math.sqrt(n * p * (1 - p)) : null;
  return { onHands: on.size, offHands: off.size, expectedOnShare: p, z };
}

/**
 * Whether efficacy may be printed now: only once the horizon has passed (status expired, or now >= expires_at), or
 * for a stopped trial (then as NOT MET). A running trial before its horizon: withheld.
 */
export function efficacyAllowed(trial, nowMs) {
  if (trial.status === 'stopped')
    return { allowed: true, verdictForced: `NOT MET (stopped: ${trial.stop_reason})` };
  if (trial.status === 'expired' || nowMs >= Date.parse(trial.expires_at))
    return { allowed: true, verdictForced: null };
  return { allowed: false, verdictForced: null };
}

/** The whole report as data. */
export function trialReport(trial, rows, nowMs) {
  const split = splitCheck(rows, trial.share_bp);
  const unread = {
    on: rows.filter((r) => r.arm === 'on' && r.unread).length,
    off: rows.filter((r) => r.arm === 'off' && r.unread).length,
  };
  const changed = {
    on: rows.filter((r) => r.arm === 'on' && CHANGED(r)).length,
    off: rows.filter((r) => r.arm === 'off' && CHANGED(r)).length,
  };
  const applied = rows.filter((r) => r.applied).length;
  const base = {
    trial: {
      trial_id: trial.trial_id,
      option: trial.option,
      game: trial.game,
      share_bp: trial.share_bp,
      starts_at: trial.starts_at,
      expires_at: trial.expires_at,
      status: trial.status,
      stop_reason: trial.stop_reason ?? null,
      bars_sha256: trial.bars_sha256,
      replaces_bars: trial.replaces_bars,
    },
    nodes: {
      on: rows.filter((r) => r.arm === 'on').length,
      off: rows.filter((r) => r.arm === 'off').length,
    },
    split,
    unread,
    changed,
    applied,
  };
  const gate = efficacyAllowed(trial, nowMs);
  if (!gate.allowed)
    return {
      ...base,
      efficacy: null,
      withheld:
        'fixed horizon: one efficacy read at the end; the trial is running and its horizon has not passed',
    };
  const on = rows.filter((r) => r.arm === 'on');
  const off = rows.filter((r) => r.arm === 'off');
  const primaryOn = clusteredMean(on);
  const primaryOff = clusteredMean(off);
  const primary = diff(primaryOn, primaryOff);
  const firstNode = (arm) => {
    const first = new Map();
    for (const r of arm) {
      const f = first.get(r.hand_id);
      if (!f || r.action_ordinal < f.action_ordinal) first.set(r.hand_id, r);
    }
    return plainMean([...first.values()].map(bb));
  };
  const perHandOn = firstNode(on);
  const perHandOff = firstNode(off);
  const secOn = plainMean(on.filter(CHANGED).map(bb));
  const secOff = plainMean(off.filter(CHANGED).map(bb));
  const secondary = diff(secOn, secOff);
  const met = primary.z !== null && primary.estimate > 0 && primary.z >= MET_Z;
  const sameSign =
    primary.estimate !== null &&
    secondary.estimate !== null &&
    Math.sign(primary.estimate) === Math.sign(secondary.estimate);
  return {
    ...base,
    efficacy: {
      primary: { on: primaryOn, off: primaryOff, ...primary },
      perHand: { on: perHandOn, off: perHandOff, ...diff(perHandOn, perHandOff) },
      secondary: { on: secOn, off: secOff, ...secondary, sameSignAsPrimary: sameSign },
    },
    verdict: gate.verdictForced ?? (met && sameSign ? 'MET' : 'NOT MET'),
    withheld: null,
  };
}

const f = (v, d = 2) =>
  v === null || v === undefined || !Number.isFinite(v) ? 'n/a' : v.toFixed(d);
const ms = (m) => `${f(m.mean)} bb (n ${m.n}${m.hands !== undefined ? `, hands ${m.hands}` : ''})`;
const est = (e) => `${f(e.estimate)} +/- ${f(e.se)} bb (z ${f(e.z)})`;

export function formatTrialReport(r) {
  const out = [];
  const t = r.trial;
  out.push(`TRIAL ${t.trial_id} option ${t.option} game ${t.game} share ${t.share_bp} bp ON`);
  out.push(
    `  ${t.starts_at} -> ${t.expires_at}  status ${t.status}${t.stop_reason ? ` (${t.stop_reason})` : ''}  bars ${t.bars_sha256}`
  );
  out.push(`  replaces: ${(t.replaces_bars ?? []).join(', ')}`);
  out.push(
    `NODES on ${r.nodes.on} / off ${r.nodes.off}; changed on ${r.changed.on} / off ${r.changed.off}; applied ${r.applied}; unread on ${r.unread.on} / off ${r.unread.off}`
  );
  out.push(
    `SPLIT hands on ${r.split.onHands} / off ${r.split.offHands} (expected ON share ${f(r.split.expectedOnShare, 4)}), z ${f(r.split.z)}${r.split.z !== null && Math.abs(r.split.z) > 3 ? '  BROKEN (> 3 SE)' : ''}`
  );
  if (!r.efficacy) {
    out.push(`EFFICACY WITHHELD: ${r.withheld}.`);
    return out.join('\n');
  }
  const e = r.efficacy;
  out.push(
    `PRIMARY (ITT, per eligible node, chips from the node, SE clustered by hand): ON ${ms(e.primary.on)}; OFF ${ms(e.primary.off)}; ON-OFF ${est(e.primary)}`
  );
  out.push(
    `  per hand where the option could act (first in-trial node): ON ${ms(e.perHand.on)}; OFF ${ms(e.perHand.off)}; ON-OFF ${est(e.perHand)}`
  );
  out.push(
    `SECONDARY (per changed decision): ON ${ms(e.secondary.on)}; OFF ${ms(e.secondary.off)}; ON-OFF ${est(e.secondary)}; same sign as primary: ${e.secondary.sameSignAsPrimary}`
  );
  out.push(
    `VERDICT ${r.verdict} (MET iff the primary > 0 by >= ${MET_Z} SE at the horizon and the secondary has its sign; it replaces only the bars named above, for this option, game and code version; ON still needs the switch's Evidence MET gate)`
  );
  return out.join('\n');
}
