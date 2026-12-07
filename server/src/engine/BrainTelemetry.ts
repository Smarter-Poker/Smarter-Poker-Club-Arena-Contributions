/**
 * ═══════════════════════════════════════════════════════════════════════════
 * BRAIN TELEMETRY — proof of receipt (Dan 2026-08-26)
 * ═══════════════════════════════════════════════════════════════════════════
 * "Verify that all changes we make to the brain ACTUALLY MAKE IT to the
 *  horses — that they receive, utilize and improve on the new logic."
 *
 * A deploy proves the code is in the container. It does not prove a layer
 * ever FIRES at a live table — the house failure mode is precisely the
 * feature that looks deployed and never executes (the league that never ran,
 * the c-bet upgrade gated off by a stale flag, the conditioning branch dead
 * for 17% of flops). This module is the instrument: every live decision
 * stamps the layers that actually executed, a flush service aggregates them
 * per day into horse_brain_telemetry, the daily audit raises a CRITICAL
 * layer_silent finding when a deployed layer stops firing, and the admin
 * panel shows the fire counts next to the hand reviews.
 *
 * DESIGN CONSTRAINTS
 * - Live decisions only: the gate is opts.telemetry === true, set solely by
 *   scheduleHorseAction. League/benchmark/test decisions never count — a
 *   nightly self-play burst would otherwise fake "the fleet uses layer X".
 * - Zero overhead when off, O(1) map increment when on. No IO here; the
 *   flush lives in services/BrainTelemetryFlush.ts.
 * - Decisions are synchronous and single-threaded; a plain Map is safe.
 */

const fires = new Map<string, number>();
let enabled = false;
/** The open per-decision fire scope, or null (withDecisionFireScope below). */
let decisionScope: Set<string> | null = null;
/** The open second-look capture, or null (withSecondLookFireCapture below). */
let secondLookCapture: Set<string> | null = null;
/** The open per-decision rule receipts, or null (noteDecisionRuleReceipt below). */
let decisionRuleReceipts: DecisionRuleReceipt[] | null = null;
/**
 * THE TOURNAMENT DECISION RECORD (PLO-OWNER lead-14 MTTBET 2026-12-04). What a tournament audit could not read from a
 * Horse decision: which roll, rule or option decided it (sources, in order) and the bubble factor an engine reader
 * used in it. Opened and closed with the rule receipts (the same scope, the same isolation for a second look),
 * written onto the decision journal record of a tournament decision (workerRuntime). Measurement only: recording
 * copies a name or a number; nothing reads it to decide.
 */
export interface DecisionTournamentNote {
  sources: string[];
  bubbleFactor: number | null;
  bubbleRiskChips: number | null;
}
let decisionTournamentNote: DecisionTournamentNote | null = null;
/** Bounds one decision's source list. */
export const DECISION_SOURCES_MAX = 16;

/** Armed once by the flush service at engine boot. */
export function enableBrainTelemetry(): void {
  enabled = true;
}

/** Tests only: put the process back to "not armed", so a test that armed the counters does not leak into the next. */
export function disarmBrainTelemetryForTest(): void {
  enabled = false;
}

/**
 * Count one execution of a brain feature for today. No-op until enabled.
 *
 * TWO RULES FOR A NEW KEY (2026-11-12, both learned by breaking them):
 *  1. Register it in HorseDataLedger.ts (exact key or family). The ledger
 *     contract test fails the push otherwise, and the daily receipt audit
 *     only knows what the ledger names.
 *  2. Name it for what it is. The daily drift audit (fn_audit_layer_drift)
 *     reads every key as a layer: one that fired on two days of the week and
 *     not today is reported as a layer that went silent. A counter whose
 *     quiet days are normal (a side game nobody offered, a rare cleanup, a
 *     once-per-process build) must end in _seen, the audit's class for
 *     occurrence counters. A per-decision layer keeps a plain name and, where
 *     silence would be a defect, a ratioOf and minRatio in the ledger.
 */
/**
 * 2026-11-13 STYLE READ SHADOW: run fn with every counter paused (a shadow re-decision must not count the layers it
 * passes through a second time). Restores the previous state, also on a throw.
 */
export function withBrainTelemetrySuspended<T>(fn: () => T): T {
  const was = enabled;
  enabled = false;
  try {
    return fn();
  } finally {
    enabled = was;
  }
}

export function noteFire(feature: string): void {
  if (!enabled) return;
  if (secondLookCapture) {
    // A DEEP second look: the key is collected, never counted under its own name (the FAST look is the one
    // count of a decision). The read-time style receipts stay uncounted, as before.
    if (!isOncePerDecisionReceipt(feature)) secondLookCapture.add(feature);
    return;
  }
  if (isOncePerDecisionReceipt(feature)) {
    // R1 (2026-11-15, audit C 6-7): a read-time style receipt counts at most once per decision. Inside a FAST
    // decision's fire scope a second read of the same receipt is not counted again; a suppressed evaluation (the
    // DEEP second look, a re-decision) counts none, because the FAST look already counted the read.
    if (oncePerDecisionSuppressed > 0) return;
    if (decisionScope?.has(feature)) return;
  }
  fires.set(feature, (fires.get(feature) ?? 0) + 1);
  decisionScope?.add(feature);
}

/**
 * READ-TIME STYLE RECEIPTS, ONCE PER DECISION (2026-11-15, R1). These fire where an opponent's style read is
 * taken or an input moved, and some are not telemetry-gated: the same bettor is read at two places in one
 * decision (HorseMind.exploit through tableExploit and again for respect), and the DEEP second look (telemetry
 * off) passed through them again. They are counted at most once per FAST decision and never in a suppressed
 * evaluation. The action-change receipts (*_changed_action_seen) are the per-decision evidence that the
 * committed action moved; these say only that a read was made or an input moved.
 */
const ONCE_PER_DECISION_RECEIPTS: ReadonlySet<string> = new Set([
  'style_fold_bluff_seen',
  'style_value_extraction_seen',
  'style_value_bettor_not_maniac_seen',
  'style_pre_repair_fold_rate_discounted_seen',
  'style_read_released_seen',
  'style_long_participation_seen',
  // omahaPricedInLightning (PLO Strategy lane 2026-11-18): the priced scope is consulted at several places in one
  // decision; the receipt says only that a Lightning decision was inside it.
  'omaha_priced_in_lightning_scope_seen',
  // omahaSlowplayMixInLightning / omahaPublicBetSizeInLightning (PLO Strategy lane 2026-11-19): each rule runs at
  // more than one place in one decision; the receipt says only that a Lightning decision was inside its game.
  'omaha_slowplay_mix_in_lightning_scope_seen',
  'omaha_public_bet_size_in_lightning_scope_seen',
]);
const ONCE_PER_DECISION_PREFIXES: readonly string[] = ['style_label_'];
export function isOncePerDecisionReceipt(feature: string): boolean {
  return (
    ONCE_PER_DECISION_RECEIPTS.has(feature) ||
    ONCE_PER_DECISION_PREFIXES.some((p) => feature.startsWith(p))
  );
}
let oncePerDecisionSuppressed = 0;
/** Run fn with the once-per-decision read receipts not counted (a second look or a re-decision). */
export function withOncePerDecisionReceiptsSuppressed<T>(fn: () => T): T {
  oncePerDecisionSuppressed++;
  try {
    return fn();
  } finally {
    oncePerDecisionSuppressed--;
  }
}

/**
 * PER-DECISION FIRE SCOPE (2026-11-14, per-Horse upgrade evidence).
 *
 * The counters above carry no Horse: a fire is a fleet total. While fn runs,
 * every key noteFire counts is also collected here, so the one caller that
 * knows whose decision this is (workerRuntime, FAST) can record which
 * upgrades that Horse's decision exercised. Measurement only: nothing reads
 * the set before the decision has been made.
 *
 * - Only counted fires are collected: a paused evaluation
 *   (withBrainTelemetrySuspended) and a process with telemetry off add nothing.
 * - A WATCHCOUNTER is collected too, under its metric name (2026-11-14). Two
 *   manifest upgrades declare a watchcounter as their only per-decision
 *   evidence: 05 (poker_horse_street_prewarm_total, counted inside the FAST
 *   decision on a prewarm hit) and 13 (poker_horse_telemetry_opportunities_total).
 *   They go through recordWatchcounter, not noteFire, so before this the scope
 *   never saw them and both read 0 invoked for every Horse on a7965514 while
 *   the fleet counters moved. A suspended or telemetry-off evaluation still
 *   moves the fleet watchcounter (recordWatchcounter has no such gate) but
 *   adds nothing to the scope, the same as a fire. The scope is keyed by the
 *   METRIC, not its reason: upgrade 05 is exact only because the prewarm hit
 *   is the one prewarm count made inside a decision (workerRuntime
 *   executeFast); the posting is counted outside any scope, a miss is not
 *   counted at all. A zero or invalid count is not a count and is not collected.
 * - SYNCHRONOUS fn only. The scope is a module variable, so it is correct only
 *   while no other decision can run inside fn. The worker's FAST execution is
 *   synchronous end to end and the worker runs one job per event-loop turn on
 *   a single chain (workerRuntime.receive), so no second decision can
 *   interleave. A fn that returned a promise would close the scope at its
 *   first await and collect nothing after it.
 * - Re-entrant: a nested call collects into its own set, restores the outer
 *   one in a finally (also on a throw) and hands its keys to the outer scope.
 */
export function withDecisionFireScope<T>(fn: () => T): {
  value: T;
  fired: ReadonlySet<string>;
  ruleReceipts: readonly DecisionRuleReceipt[];
  tournamentNote: DecisionTournamentNote;
} {
  const outer = decisionScope;
  const outerReceipts = decisionRuleReceipts;
  const outerNote = decisionTournamentNote;
  const fired = new Set<string>();
  const ruleReceipts: DecisionRuleReceipt[] = [];
  const tournamentNote: DecisionTournamentNote = {
    sources: [],
    bubbleFactor: null,
    bubbleRiskChips: null,
  };
  decisionScope = fired;
  decisionRuleReceipts = ruleReceipts;
  decisionTournamentNote = tournamentNote;
  try {
    return { value: fn(), fired, ruleReceipts, tournamentNote };
  } finally {
    decisionScope = outer;
    decisionRuleReceipts = outerReceipts;
    decisionTournamentNote = outerNote;
    if (outer) for (const feature of fired) outer.add(feature);
    if (outerReceipts)
      for (const receipt of ruleReceipts)
        if (outerReceipts.length < DECISION_RULE_RECEIPTS_MAX) outerReceipts.push(receipt);
  }
}

/**
 * SECOND-LOOK RECEIPTS (2026-11-16, PLO6 lane). The DEEP second look re-decides a turn the FAST look already
 * answered, and its action can be the one the table executes. It used to run with telemetry off, so a rule that
 * acted only in the second look left no count anywhere: a zero on a rule's counter did not show the rule never
 * decided a played action.
 *
 * While fn runs (the second look's decide, called with telemetry on), every key noteFire would count is
 * collected here INSTEAD of counted: the rule's own counter keeps its meaning (one count per FAST decision that
 * fired it), and nothing is counted twice. Watchcounters and decision latency are not recorded inside the
 * capture (the FAST look is their one record). The caller then counts each collected key once under
 * second_look_<key>_seen (noteSecondLookFires).
 *
 * What a second_look_ count says: a second look's evaluation fired that receipt. It does not say the second
 * look's action was executed (the table decides that; the decision journal records it). A zero on a rule's own
 * counter AND on its second_look_ counter says no live evaluation, first or second, fired it.
 *
 * A paused evaluation inside fn (withBrainTelemetrySuspended) and a nested decide with telemetry off add
 * nothing, as for a count. Synchronous fn only, re-entrant, restored on a throw (as withDecisionFireScope).
 */
export function withSecondLookFireCapture<T>(fn: () => T): {
  value: T;
  fired: ReadonlySet<string>;
  ruleReceipts: readonly DecisionRuleReceipt[];
  /** The second look's own tournament record (its sources and bubble factor), for its own journal record only
   * (lead-15 HARDEN15): never merged into the FAST decision's note, never read to decide. */
  tournamentNote: DecisionTournamentNote;
} {
  const outer = secondLookCapture;
  const outerReceipts = decisionRuleReceipts;
  const outerNote = decisionTournamentNote;
  const fired = new Set<string>();
  const ruleReceipts: DecisionRuleReceipt[] = [];
  secondLookCapture = fired;
  decisionRuleReceipts = ruleReceipts;
  // the second look's sources are its own (the FAST record names the FAST decision only)
  const tournamentNote: DecisionTournamentNote = {
    sources: [],
    bubbleFactor: null,
    bubbleRiskChips: null,
  };
  decisionTournamentNote = tournamentNote;
  try {
    return { value: fn(), fired, ruleReceipts, tournamentNote };
  } finally {
    secondLookCapture = outer;
    decisionRuleReceipts = outerReceipts;
    decisionTournamentNote = outerNote;
    if (outer) {
      for (const feature of fired) outer.add(feature);
      if (outerReceipts)
        for (const receipt of ruleReceipts)
          if (outerReceipts.length < DECISION_RULE_RECEIPTS_MAX) outerReceipts.push(receipt);
    }
  }
}

/**
 * Runs fn with no second-look capture in force, then puts the capture back. For an OFFLINE evidence harness that
 * reads one evaluation's fires under their own names for the fast and the deep look alike (the feature-ablation
 * worker, which forces telemetry on for both and drains the counters after each evaluation). Production never
 * calls it: a live second look stays inside its capture.
 */
export function outsideSecondLookCapture<T>(fn: () => T): T {
  const held = secondLookCapture;
  const heldReceipts = decisionRuleReceipts;
  const heldNote = decisionTournamentNote;
  secondLookCapture = null;
  decisionRuleReceipts = null;
  decisionTournamentNote = null;
  try {
    return fn();
  } finally {
    secondLookCapture = held;
    decisionRuleReceipts = heldReceipts;
    decisionTournamentNote = heldNote;
  }
}

/**
 * True while a second look's decide runs inside withSecondLookFireCapture. For the few places where
 * "telemetry on" also means "this is the live decision" (the Phase 8 safety sentinel): a second look counts
 * its receipts, and must neither feed nor obey process-wide live state, exactly as when it ran with telemetry off.
 */
export function inSecondLookCapture(): boolean {
  return secondLookCapture !== null;
}

/** The second_look_ key of a receipt; it ends in _seen (an occurrence counter: quiet days are normal). */
export function secondLookReceiptKey(feature: string): string {
  return `second_look_${feature}${feature.endsWith('_seen') ? '' : '_seen'}`;
}

/** The telemetry writer refuses a feature name longer than this, and the publisher then drops the whole batch. */
export const BRAIN_TELEMETRY_FEATURE_MAX_LENGTH = 128;
/** Counted once per second look that collected at least one key whose second_look_ name would be too long. */
export const SECOND_LOOK_KEY_TOO_LONG_RECEIPT = 'second_look_receipt_key_too_long_seen';

/**
 * Count each key a second look collected, once per second look, under its second_look_ name. A key whose
 * second_look_ name would exceed the writer's limit is not counted under that name (one refused name would
 * take every other counter of its batch with it); the second look counts SECOND_LOOK_KEY_TOO_LONG_RECEIPT once.
 */
export function noteSecondLookFires(fired: ReadonlySet<string>): void {
  if (!enabled || secondLookCapture) return;
  let tooLong = false;
  for (const feature of fired) {
    const key = secondLookReceiptKey(feature);
    if (key.length > BRAIN_TELEMETRY_FEATURE_MAX_LENGTH) tooLong = true;
    else noteFire(key);
  }
  if (tooLong) noteFire(SECOND_LOOK_KEY_TOO_LONG_RECEIPT);
}

/** An action as a rule receipt records it: the action and its chip amount (null when it has none). */
export interface DecisionRuleAction {
  action: string;
  amount: number | null;
}
/** One rule that changed one decision: its receipt key (the same key it fires), the action it was given
 * (null when the rule produced the action itself, as a reference sizing rule does) and the action it left. */
export interface DecisionRuleReceipt {
  receipt: string;
  before: DecisionRuleAction | null;
  after: DecisionRuleAction;
}
/** Bounds one decision's list: a receipted rule acts at most a few times in one decision. */
export const DECISION_RULE_RECEIPTS_MAX = 16;

const ruleAction = (d: { action: string; amount?: number | null }): DecisionRuleAction => ({
  action: d.action,
  amount: typeof d.amount === 'number' && Number.isFinite(d.amount) ? d.amount : null,
});

/**
 * PER-DECISION RULE RECEIPTS (2026-11-15, PLO rule traceability).
 *
 * A fire says that a rule acted somewhere in the fleet today, and the scope
 * above says in which Horse's decision; neither names the hand or what the
 * rule changed. A rule whose firing a reviewer must be able to judge at the
 * table records here, beside its noteFire and under the same gate, the action
 * it was given and the action it left. The worker's FAST execution journals
 * the list with the decision (workerRuntime executeFast -> journalHorseDecision),
 * so the record that already carries the hand's fence (table:hand:seat:...),
 * the build and the seated humans also names each rule that changed it, in
 * the order the rules acted.
 *
 * - Measurement only: nothing reads the list to change a decision, and
 *   recording copies the action and amount; it never touches the decision.
 * - Recorded only inside an open scope (`withDecisionFireScope` for FAST or
 *   `withSecondLookFireCapture` for DEEP, which keeps its own isolated list
 *   without touching the FAST scope) and while telemetry is enabled: a league,
 *   benchmark or test decision and a suspended shadow re-decision record
 *   nothing, exactly as they count no fire.
 * - Bounded at DECISION_RULE_RECEIPTS_MAX per decision.
 */
export function noteDecisionRuleReceipt(
  receipt: string,
  before: { action: string; amount?: number | null } | null,
  after: { action: string; amount?: number | null }
): void {
  if (!enabled || !decisionRuleReceipts) return;
  if (decisionRuleReceipts.length >= DECISION_RULE_RECEIPTS_MAX) return;
  decisionRuleReceipts.push({
    receipt,
    before: before === null ? null : ruleAction(before),
    after: ruleAction(after),
  });
}

/** The tournament record: a roll, rule or option that decided (or kept) the open decision's action, by name, in order.
 * Same gate as a rule receipt (armed telemetry and an open decision scope); bounded at DECISION_SOURCES_MAX. */
export function noteDecisionSource(source: string): void {
  if (!enabled || !decisionTournamentNote) return;
  if (decisionTournamentNote.sources.length >= DECISION_SOURCES_MAX) return;
  decisionTournamentNote.sources.push(source);
}

/** The tournament record: the bubble factor an engine reader computed in the open decision (the last one read) and
 * the risk it was read at. Same gate as a rule receipt. A number copied, never computed here. */
export function noteDecisionBubbleFactor(bubbleFactor: number, riskChips: number | null): void {
  if (!enabled || !decisionTournamentNote) return;
  if (!Number.isFinite(bubbleFactor)) return;
  decisionTournamentNote.bubbleFactor = bubbleFactor;
  decisionTournamentNote.bubbleRiskChips =
    riskChips !== null && Number.isFinite(riskChips) ? riskChips : null;
}

/** The open decision's tournament record so far, as a copy, or undefined when no scope is open. */
export function decisionTournamentNoteSoFar(): DecisionTournamentNote | undefined {
  if (!decisionTournamentNote) return undefined;
  return {
    sources: decisionTournamentNote.sources.slice(),
    bubbleFactor: decisionTournamentNote.bubbleFactor,
    bubbleRiskChips: decisionTournamentNote.bubbleRiskChips,
  };
}

/** The rule receipts the open decision has recorded so far, as a copy, or undefined when no scope is
 * open or no receipted rule changed this decision (the journal then omits the field). */
export function decisionRuleReceiptsSoFar(): DecisionRuleReceipt[] | undefined {
  if (!decisionRuleReceipts || decisionRuleReceipts.length === 0) return undefined;
  return decisionRuleReceipts.map((r) => ({
    receipt: r.receipt,
    before: r.before === null ? null : { ...r.before },
    after: { ...r.after },
  }));
}

/** True when the caller opted this decision into telemetry. */
export function telemetryOn(opts: { telemetry?: boolean } | undefined): boolean {
  return enabled && opts?.telemetry === true;
}

/** Drain the accumulated counters (flush service + tests). */
export function drainFires(): Array<{ feature: string; fires: number }> {
  const out: Array<{ feature: string; fires: number }> = [];
  for (const [feature, n] of fires) out.push({ feature, fires: n });
  fires.clear();
  return out;
}

/** Merge rows back after a failed flush so nothing is lost. */
export function restoreFires(rows: Array<{ feature: string; fires: number }>): void {
  for (const r of rows) fires.set(r.feature, (fires.get(r.feature) ?? 0) + r.fires);
}

// ═══════════════════════════════════════════════════════════════════════════
// DECISION LATENCY (Dan 2026-08-29)
// ═══════════════════════════════════════════════════════════════════════════
// "I WANT TO KNOW HOW LONG IT TAKES THEM TO IDENTIFY THEIR HAND, KNOW THE
//  BOARD, KNOW WHO THEY'RE PLAYING AGAINST ... HOW LONG IT TAKES FOR THEM TO
//  ACTUALLY COLLECT AND ANALYZE THAT INFORMATION IN REAL TIME."
//
// It could not be answered. The decision path carried a documented budget
// ("<15ms even for 6-card PLO", HorseLogic.ts) and NOTHING MEASURED IT. There
// was no timer, no deadline, no telemetry of duration anywhere in the engine —
// `performance.now()` appeared in exactly four places, all of them in an
// offline unit test. The only cost control was a fixed Monte Carlo iteration
// count per variant, which is an iteration budget, not a time budget: it never
// reads a clock, so a slow box simply takes longer and nobody learns.
//
// A budget nobody measures is a comment. This is the instrument.
//
// WHY A HISTOGRAM AND NOT A MEAN. The mean is the least interesting number
// here: every decision is fast until the one that is not, and a tail is what a
// player would actually feel. Fixed buckets keep it O(1) per decision with no
// allocation and no sorting — the measurement must not become the cost.

/** Upper edges in milliseconds. The last bucket is everything above 200ms. */
const LATENCY_BUCKET_MS = [1, 2, 5, 10, 15, 25, 50, 100, 200] as const;

interface LatencyAccumulator {
  samples: number;
  totalMs: number;
  maxMs: number;
  /** One counter per bucket, plus a final overflow slot. */
  buckets: number[];
}

const latency = new Map<string, LatencyAccumulator>();

function accumulatorFor(scope: string): LatencyAccumulator {
  let acc = latency.get(scope);
  if (!acc) {
    acc = {
      samples: 0,
      totalMs: 0,
      maxMs: 0,
      buckets: new Array(LATENCY_BUCKET_MS.length + 1).fill(0),
    };
    latency.set(scope, acc);
  }
  return acc;
}

/**
 * Record how long one live decision took, end to end.
 *
 * `scope` is the variant family, so a 6-card PLO decision (which runs the most
 * expensive Monte Carlo) is never averaged into a heads-up NLH one.
 */
export function noteDecisionMs(scope: string, ms: number): void {
  if (!enabled) return;
  if (secondLookCapture) return;
  if (!Number.isFinite(ms) || ms < 0) return;
  const acc = accumulatorFor(scope);
  acc.samples++;
  acc.totalMs += ms;
  if (ms > acc.maxMs) acc.maxMs = ms;
  let i = 0;
  while (i < LATENCY_BUCKET_MS.length && ms > LATENCY_BUCKET_MS[i]) i++;
  acc.buckets[i]++;
}

export interface LatencyRow {
  scope: string;
  samples: number;
  totalMs: number;
  maxMs: number;
  buckets: number[];
}

/**
 * A percentile read off the histogram.
 *
 * It returns the UPPER EDGE of the bucket the percentile falls in, so it is an
 * over-estimate by construction and never flatters the engine. `null` when
 * there is nothing to report, because a fabricated zero would read as "very
 * fast" — which is exactly the kind of confident wrong number this whole
 * module exists to stop.
 */
export function percentileMs(row: LatencyRow, p: number): number | null {
  if (!row || row.samples <= 0) return null;
  const target = row.samples * p;
  let seen = 0;
  for (let i = 0; i < row.buckets.length; i++) {
    seen += row.buckets[i];
    if (seen >= target) {
      return i < LATENCY_BUCKET_MS.length ? LATENCY_BUCKET_MS[i] : row.maxMs;
    }
  }
  return row.maxMs;
}

/** The bucket edges, so a reader can interpret the histogram. */
export function latencyBucketEdges(): readonly number[] {
  return LATENCY_BUCKET_MS;
}

/** Drain the accumulated latency (flush service + tests). */
export function drainDecisionLatency(): LatencyRow[] {
  const out: LatencyRow[] = [];
  for (const [scope, acc] of latency) {
    out.push({
      scope,
      samples: acc.samples,
      totalMs: acc.totalMs,
      maxMs: acc.maxMs,
      buckets: [...acc.buckets],
    });
  }
  latency.clear();
  return out;
}

/** Merge rows back after a failed flush so nothing is lost. */
export function restoreDecisionLatency(rows: LatencyRow[]): void {
  for (const r of rows) {
    const acc = accumulatorFor(r.scope);
    acc.samples += r.samples;
    acc.totalMs += r.totalMs;
    if (r.maxMs > acc.maxMs) acc.maxMs = r.maxMs;
    for (let i = 0; i < acc.buckets.length && i < r.buckets.length; i++) {
      acc.buckets[i] += r.buckets[i];
    }
  }
}

/** Read the live accumulator without draining it — for /health. */
export function peekDecisionLatency(): LatencyRow[] {
  const out: LatencyRow[] = [];
  for (const [scope, acc] of latency) {
    out.push({
      scope,
      samples: acc.samples,
      totalMs: acc.totalMs,
      maxMs: acc.maxMs,
      buckets: [...acc.buckets],
    });
  }
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// LIVE REAL-TIME WATCHCOUNTERS (/metrics + /health, Wave 2 #13B)
// ═══════════════════════════════════════════════════════════════════════════
// Pure in-memory counters with zero external runtime imports so BrainTelemetry
// remains pure inside HORSE_REFERENCE_DECISION_SOURCE_FILES closure checks.
// Worker isolates relay deltas to the main thread via drainBrainWatchcounterDeltas()
// -> mergeBrainWatchcounterDeltas(), and GameServer renders them once per scrape.

export type HorseWatchcounterMetric =
  | 'poker_horse_action_clamped_total'
  | 'poker_horse_plan_reevaluated_total'
  | 'poker_horse_legalizer_degraded_total'
  | 'poker_horse_street_prewarm_total'
  | 'poker_horse_telemetry_opportunities_total';

export const HORSE_WATCHCOUNTER_VARIANTS = [
  'nlh',
  'plo4',
  'plo5',
  'plo6',
  'plo8',
  'flo8',
  'flh',
  'short_deck',
  'pineapple',
  'other',
] as const;

export type HorseWatchcounterVariant = (typeof HORSE_WATCHCOUNTER_VARIANTS)[number];

export const HORSE_WATCHCOUNTER_MODES = ['cash', 'tournament'] as const;
export type HorseWatchcounterMode = (typeof HORSE_WATCHCOUNTER_MODES)[number];

export const HORSE_ACTION_CLAMPED_REASONS = [
  'above_max_bet',
  'below_min_bet',
  'above_max_raise',
  'below_min_raise',
  'all_in_to_max_raise',
  'all_in_to_max_bet',
  'pot_limit_cap',
  'chip_unit_snap',
  'commit_wager_rules',
  'fixed_limit_capped_street',
  'v58_plo6_river_fold',
  'v58_plo6_river_raise_to_call',
  'v59_plo6_river_unpaired_fold',
  'v59_plo6_river_unpaired_raise_to_call',
  'plo_paired_board_fold',
  'v81_omaha_big_bet_call_fold',
  'v84_omaha_river_reraise_call_fold',
  'v87_deep_dive_discipline',
  'holdem_dominated_3bet_fold',
  'holdem_premium_preflop_raise',
  'holdem_no_four_bet_bluff',
  'holdem_four_bettor_continues',
  'holdem_premium_flat_deep_three_bet',
  'holdem_premium_four_bet_one_size',
  'holdem_premium_postflop_bet',
  'default',
  'other',
] as const;

export const HORSE_PLAN_REEVALUATED_REASONS = [
  'flop_carry_forward',
  'turn_carry_forward',
  'river_carry_forward',
  'flop_float_takeaway',
  'turn_float_takeaway',
  'river_float_takeaway',
  'flop_scare_card_pivot',
  'turn_scare_card_pivot',
  'river_scare_card_pivot',
  'flop_multiway_shift',
  'turn_multiway_shift',
  'river_multiway_shift',
  'flop_unexpected_donk',
  'turn_unexpected_donk',
  'river_unexpected_donk',
  'flop_unexpected_raise',
  'turn_unexpected_raise',
  'river_unexpected_raise',
  'flop_raise_plan_overridden_by_equity',
  'turn_raise_plan_overridden_by_equity',
  'river_raise_plan_overridden_by_equity',
  'unexpected_donk_bet',
  'sizing_diverged',
  'invalidation_replan',
  'default',
  'other',
] as const;

export const HORSE_LEGALIZER_DEGRADED_REASONS = [
  'pot_or_cap_max_bet',
  'pot_or_cap_max_raise',
  'all_in_to_max_raise',
  'all_in_to_max_bet',
  'fixed_limit_capped_street',
  'promoted_shove_illegal',
  'controller_rejected',
  'feature_authority_refused',
  'brain_exception',
  'lightning_timeout',
  'min_raise_step',
  'default',
  'other',
] as const;

export const HORSE_STREET_PREWARM_REASONS = [
  'flop',
  'turn',
  'river',
  'flop_deal',
  'hit_flop',
  'hit_turn',
  'hit_river',
  'default',
  'other',
] as const;

/**
 * Denominators, each counted at one boundary and once per event:
 * - `decision_started`: the host asked the lane for a decision on the seat's
 *   own turn (a table turn, or a Lightning turn; never a Lightning early look).
 * - `decision_evaluated`: a decision worker finished one telemetry-on brain
 *   evaluation (DECIDE_FAST: table turns, Lightning turns and Lightning early
 *   looks). It is the denominator of the brain-stage clamps the same
 *   evaluation counts. A deep second look records no watchcounter and is
 *   not counted. An evaluation whose answer is later fenced out still counts.
 * - `commit_evaluated`: a decision counted by `decision_started` reached the
 *   host's commit stage for its seat (the turn was still its own and the
 *   answer was about to be submitted). A turn that moved on first never
 *   counts, so started minus committed is the abandoned and superseded turns.
 */
export const HORSE_TELEMETRY_OPPORTUNITY_REASONS = [
  'decision_started',
  'decision_evaluated',
  'commit_evaluated',
  'continuation_plan_checked',
  'street_dealt',
  'default',
  'other',
] as const;

export interface HorseWatchcounterLabels {
  variant?: string;
  mode?: string;
  reason?: string;
}

export interface HorseWatchcounterEntry {
  metric: HorseWatchcounterMetric;
  variant: HorseWatchcounterVariant;
  mode: HorseWatchcounterMode;
  reason: string;
  value: number;
}

const WATCHCOUNTER_SPECS: ReadonlyArray<{
  metric: HorseWatchcounterMetric;
  help: string;
  seedReason: string;
  allowedReasons: ReadonlySet<string>;
}> = [
  {
    metric: 'poker_horse_action_clamped_total',
    help: 'Horse brain or commit-stage wager normalizations and rule clamps (closed lowercase labels: variant, mode, reason)',
    seedReason: 'above_max_raise',
    allowedReasons: new Set<string>(HORSE_ACTION_CLAMPED_REASONS),
  },
  {
    metric: 'poker_horse_plan_reevaluated_total',
    help: 'Horse multi-street continuation plans re-evaluated when live turn geometry or runout diverged (closed lowercase labels: variant, mode, reason)',
    seedReason: 'turn_scare_card_pivot',
    allowedReasons: new Set<string>(HORSE_PLAN_REEVALUATED_REASONS),
  },
  {
    metric: 'poker_horse_legalizer_degraded_total',
    help: 'Horse out-of-bounds wagers, capped streets, or rejected intents degraded to legal actions (closed lowercase labels: variant, mode, reason)',
    seedReason: 'pot_or_cap_max_raise',
    allowedReasons: new Set<string>(HORSE_LEGALIZER_DEGRADED_REASONS),
  },
  {
    metric: 'poker_horse_street_prewarm_total',
    help: 'Horse idle-time street board/texture/solver prewarm executions and cache hits (closed lowercase labels: variant, mode, reason)',
    seedReason: 'flop',
    allowedReasons: new Set<string>(HORSE_STREET_PREWARM_REASONS),
  },
  {
    metric: 'poker_horse_telemetry_opportunities_total',
    help: 'Horse decision, brain-evaluation, commit, continuation-plan, and street-deal opportunity denominators (closed lowercase labels: variant, mode, reason)',
    seedReason: 'decision_evaluated',
    allowedReasons: new Set<string>(HORSE_TELEMETRY_OPPORTUNITY_REASONS),
  },
];

const METRIC_BY_NAME = new Map(WATCHCOUNTER_SPECS.map((s) => [s.metric, s]));
const VARIANT_SET = new Set<string>(HORSE_WATCHCOUNTER_VARIANTS);

const watchcounters = new Map<string, HorseWatchcounterEntry>();
const watchcounterDeltas = new Map<string, HorseWatchcounterEntry>();
/**
 * Main-thread vs worker-isolate delta guard:
 * On the main thread, increments land directly in `watchcounters` and nothing drains
 * `watchcounterDeltas`. Only worker isolates (or explicit relay tests) arm delta buffering,
 * bounding delta memory strictly to drained worker cycles.
 */
let workerWatchcounterRelayArmed = false;
const MAX_WATCHCOUNTER_DELTA_SERIES = 512;

export function armWorkerWatchcounterRelay(armed = true): void {
  workerWatchcounterRelayArmed = armed;
  if (!armed) watchcounterDeltas.clear();
}

export function normalizeWatchcounterVariant(raw: string | undefined): HorseWatchcounterVariant {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!v) return 'nlh';
  if (VARIANT_SET.has(v)) return v as HorseWatchcounterVariant;
  if (v === 'holdem' || v === 'nlhe' || v === 'texas_holdem') return 'nlh';
  if (v === 'omaha' || v === 'plo') return 'plo4';
  if (v === 'plo_5' || v === 'omaha5') return 'plo5';
  if (v === 'plo_6' || v === 'omaha6') return 'plo6';
  if (v === 'plo_8' || v === 'omaha_hi_lo' || v === 'omaha8') return 'plo8';
  if (v === 'flo_8' || v === 'limit_omaha_hi_lo') return 'flo8';
  if (v === 'shortdeck' || v === '6+' || v === 'six_plus') return 'short_deck';
  if (v === 'crazy_pineapple') return 'pineapple';
  if (v === 'limit_holdem') return 'flh';
  return 'other';
}

export function normalizeWatchcounterMode(raw: string | undefined): HorseWatchcounterMode {
  const m = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (m === 'tournament' || m === 'mtt' || m === 'sng' || m === 'spin' || m === 'hu_sng') {
    return 'tournament';
  }
  return 'cash';
}

export function normalizeWatchcounterReason(
  metric: HorseWatchcounterMetric,
  raw: string | undefined
): string {
  const spec = METRIC_BY_NAME.get(metric);
  if (!spec) return 'other';
  const r =
    typeof raw === 'string'
      ? raw
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_]/g, '_')
      : '';
  if (!r) return 'default';
  if (spec.allowedReasons.has(r)) return r;
  // Map dynamic street-prefixed continuation reasons into closed canonical buckets
  if (metric === 'poker_horse_plan_reevaluated_total') {
    const prefix = r.startsWith('flop_')
      ? 'flop_'
      : r.startsWith('turn_')
        ? 'turn_'
        : r.startsWith('river_')
          ? 'river_'
          : '';
    if (prefix) {
      if (r.includes('scare')) return `${prefix}scare_card_pivot`;
      if (r.includes('multiway')) return `${prefix}multiway_shift`;
      if (r.includes('donk')) return `${prefix}unexpected_donk`;
      if (r.includes('raise_plan_overridden')) return `${prefix}raise_plan_overridden_by_equity`;
      if (r.includes('raise')) return `${prefix}unexpected_raise`;
      if (r.includes('float')) return `${prefix}float_takeaway`;
      if (r.includes('carry') || r.includes('retained')) return `${prefix}carry_forward`;
    }
    return 'invalidation_replan';
  }
  return 'other';
}

export function seedBrainWatchcounters(): void {
  const seedVariants: readonly HorseWatchcounterVariant[] = [
    'nlh',
    'plo4',
    'plo5',
    'plo6',
    'plo8',
    'flo8',
    'short_deck',
    'pineapple',
  ];
  for (const spec of WATCHCOUNTER_SPECS) {
    for (const variant of seedVariants) {
      for (const mode of HORSE_WATCHCOUNTER_MODES) {
        const key = `${spec.metric}|${variant}|${mode}|${spec.seedReason}`;
        if (!watchcounters.has(key)) {
          watchcounters.set(key, {
            metric: spec.metric,
            variant,
            mode,
            reason: spec.seedReason,
            value: 0,
          });
        }
      }
    }
  }
}

function recordWatchcounter(
  metric: HorseWatchcounterMetric,
  variantOrLabels: string | HorseWatchcounterLabels,
  modeArg?: string | number,
  reasonArg?: string,
  countArg?: number,
  recordDelta = workerWatchcounterRelayArmed
): void {
  let variant: HorseWatchcounterVariant;
  let mode: HorseWatchcounterMode;
  let reason: string;
  let count: number;
  if (typeof variantOrLabels === 'object' && variantOrLabels !== null) {
    variant = normalizeWatchcounterVariant(variantOrLabels.variant);
    mode = normalizeWatchcounterMode(variantOrLabels.mode);
    reason = normalizeWatchcounterReason(metric, variantOrLabels.reason);
    count = typeof modeArg === 'number' ? modeArg : 1;
  } else {
    variant = normalizeWatchcounterVariant(variantOrLabels);
    mode = typeof modeArg === 'string' ? normalizeWatchcounterMode(modeArg) : 'cash';
    reason = normalizeWatchcounterReason(metric, reasonArg);
    count = typeof modeArg === 'number' ? modeArg : (countArg ?? 1);
  }
  if (!Number.isFinite(count) || count <= 0) return;
  // A DEEP second look records no watchcounter: the FAST look is the one record of a decision.
  if (secondLookCapture) return;
  // Per-decision evidence: the upgrade that declares this metric was exercised by the open decision.
  // After the count check (nothing counted, nothing collected) and keyed by metric, not reason.
  if (enabled) decisionScope?.add(metric);
  const key = `${metric}|${variant}|${mode}|${reason}`;
  const cur = watchcounters.get(key);
  if (cur) {
    cur.value += count;
  } else {
    watchcounters.set(key, { metric, variant, mode, reason, value: count });
  }
  if (recordDelta) {
    const delta = watchcounterDeltas.get(key);
    if (delta) {
      delta.value += count;
    } else if (watchcounterDeltas.size < MAX_WATCHCOUNTER_DELTA_SERIES) {
      watchcounterDeltas.set(key, { metric, variant, mode, reason, value: count });
    }
  }
}

export function noteHorseActionClamped(
  variantOrLabels: string | HorseWatchcounterLabels,
  mode?: string | number,
  reason?: string,
  count?: number
): void {
  recordWatchcounter('poker_horse_action_clamped_total', variantOrLabels, mode, reason, count);
}

export function noteHorsePlanReevaluated(
  variantOrLabels: string | HorseWatchcounterLabels,
  mode?: string | number,
  reason?: string,
  count?: number
): void {
  recordWatchcounter('poker_horse_plan_reevaluated_total', variantOrLabels, mode, reason, count);
}

export function noteHorseLegalizerDegraded(
  variantOrLabels: string | HorseWatchcounterLabels,
  mode?: string | number,
  reason?: string,
  count?: number
): void {
  recordWatchcounter('poker_horse_legalizer_degraded_total', variantOrLabels, mode, reason, count);
}

export function noteHorseStreetPrewarm(
  variantOrLabels: string | HorseWatchcounterLabels,
  mode?: string | number,
  reason?: string,
  count?: number
): void {
  recordWatchcounter('poker_horse_street_prewarm_total', variantOrLabels, mode, reason, count);
}

export function noteHorseTelemetryOpportunity(
  variantOrLabels: string | HorseWatchcounterLabels,
  mode?: string | number,
  stage?: string,
  count?: number
): void {
  recordWatchcounter(
    'poker_horse_telemetry_opportunities_total',
    variantOrLabels,
    mode,
    stage,
    count
  );
}

/** Drain worker-side increments since the previous relay message. */
export function drainBrainWatchcounterDeltas(): HorseWatchcounterEntry[] {
  if (watchcounterDeltas.size === 0) return [];
  const out: HorseWatchcounterEntry[] = [];
  for (const entry of watchcounterDeltas.values()) {
    out.push({ ...entry });
  }
  watchcounterDeltas.clear();
  return out;
}

/** Merge worker-relayed increments into the main-thread process counters. */
export function mergeBrainWatchcounterDeltas(
  entries: ReadonlyArray<HorseWatchcounterEntry> | undefined | null
): void {
  if (!Array.isArray(entries) || entries.length === 0) return;
  for (const raw of entries) {
    if (!raw || typeof raw.metric !== 'string' || typeof raw.value !== 'number') continue;
    if (!METRIC_BY_NAME.has(raw.metric as HorseWatchcounterMetric)) continue;
    if (!Number.isFinite(raw.value) || raw.value <= 0) continue;
    const metric = raw.metric as HorseWatchcounterMetric;
    const variant = normalizeWatchcounterVariant(raw.variant);
    const mode = normalizeWatchcounterMode(raw.mode);
    const reason = normalizeWatchcounterReason(metric, raw.reason);
    const key = `${metric}|${variant}|${mode}|${reason}`;
    const cur = watchcounters.get(key);
    if (cur) {
      cur.value += raw.value;
    } else {
      watchcounters.set(key, {
        metric,
        variant,
        mode,
        reason,
        value: raw.value,
      });
    }
  }
}

/** Non-destructive snapshot for /health and tests. */
export function peekBrainWatchcounters(): Record<
  HorseWatchcounterMetric,
  { total: number; series: Array<{ variant: string; mode: string; reason: string; value: number }> }
> {
  const snapshot: Record<
    HorseWatchcounterMetric,
    {
      total: number;
      series: Array<{ variant: string; mode: string; reason: string; value: number }>;
    }
  > = {
    poker_horse_action_clamped_total: { total: 0, series: [] },
    poker_horse_plan_reevaluated_total: { total: 0, series: [] },
    poker_horse_legalizer_degraded_total: { total: 0, series: [] },
    poker_horse_street_prewarm_total: { total: 0, series: [] },
    poker_horse_telemetry_opportunities_total: { total: 0, series: [] },
  };
  for (const entry of watchcounters.values()) {
    const bucket = snapshot[entry.metric];
    bucket.total += entry.value;
    bucket.series.push({
      variant: entry.variant,
      mode: entry.mode,
      reason: entry.reason,
      value: entry.value,
    });
  }
  return snapshot;
}

/** Render Prometheus text-exposition blocks once per /metrics scrape. */
export function renderBrainWatchcountersPrometheus(): string[] {
  if (watchcounters.size === 0) {
    seedBrainWatchcounters();
  }
  const lines: string[] = [];
  for (const spec of WATCHCOUNTER_SPECS) {
    lines.push(`# HELP ${spec.metric} ${spec.help}`);
    lines.push(`# TYPE ${spec.metric} counter`);
    for (const entry of watchcounters.values()) {
      if (entry.metric !== spec.metric) continue;
      lines.push(
        `${spec.metric}{variant="${entry.variant}",mode="${entry.mode}",reason="${entry.reason}"} ${entry.value}`
      );
    }
  }
  return lines;
}

/** Reset live watchcounters in unit tests (arms relay for single-process delta tests and re-seeds zero series). */
export function resetBrainWatchcountersForTest(options?: { armRelay?: boolean }): void {
  watchcounters.clear();
  watchcounterDeltas.clear();
  workerWatchcounterRelayArmed = options?.armRelay ?? true;
  seedBrainWatchcounters();
}

seedBrainWatchcounters();
