// ---------------------------------------------------------------------------
// A MEAN-RATIO COST LAW HIDES A RARE SLOW NODE: THE TAIL IS MEASURED TOO, WITH THE GARBAGE COLLECTOR TAKEN OUT.
//
// WHY THIS FILE EXISTS (2026-12-02, PLO-OWNER lead-13 lane cost). Two default-off Omaha options re-decided in
// 74-127 ms on rare live decisions while their cost laws (relativeCost.ts: the fastest round of a whole fixture, on
// over off) read 1.0-1.9. A whole-fixture quotient cannot see one slow node, and neither law could tell an option's
// own computation from a major garbage collection landing inside it (that is what those readings were: the
// re-decision charge counted the collection, HorseOptionShadowStage optionShadowStageChargedMs). This measures each
// node on its own, in the live order (the decide without the option, then with it, as the shadow re-decision and
// the switched-on second look see it), on the thread's own CPU (a descheduled thread costs nothing) less the major
// collection inside the decide (v8.GCProfiler), with the bytes each decide allocated (an option that allocates
// heavily causes the collections it is excused for). Bars are quotients of the two arms on the same machine and the
// same nodes, never a number of milliseconds (theServerSuiteAssertsNoTightWallClockBound).
// ---------------------------------------------------------------------------
import v8 from 'node:v8';
import {
  optionShadowStageAllocatedBytes,
  optionShadowStageMajorGcMs,
} from '../engine/HorseOptionShadowStage.js';

/** One decide's cost: thread CPU less the major collection inside it (ms), and the bytes it allocated. */
export interface TailSample {
  ms: number;
  bytes: number;
}

const cpuMs = (): number => {
  const read = (process as unknown as { threadCpuUsage?: () => { user: number; system: number } })
    .threadCpuUsage;
  const u = typeof read === 'function' ? read.call(process) : process.cpuUsage();
  return (u.user + u.system) / 1000;
};

const wallMs = (): number => Number(process.hrtime.bigint()) / 1e6;

// A CPU CLOCK THAT TICKS IN WHOLE MILLISECONDS CANNOT TIME A 3 MS DECIDE (2026-12-07).
// On the Mac the thread CPU clock moves in microseconds. On the hosted runners it moves in steps of about a
// millisecond: the readings in Server Engine shard 4 of 2026-12-07 were whole numbers ("max ms on 10.0 off 5.0",
// "5.0 off 5.0" 25 times), and a decide takes 3-6 ms, so one reading carried up to a third of its own size in
// rounding. omahaMultiwayValueBetIsPriced, 1.28-1.51 on the Mac, then read 2.05 against its bar of 2 and failed a
// pull request that did not touch it. The bar is not moved. When the CPU clock is that coarse, a decide is timed on
// the nanosecond monotonic clock instead, and a reading the thread was descheduled during (wall time above CPU time
// by more than the CPU clock can hide) is taken again, up to RETRIES times, keeping the least disturbed one. The
// descheduled thread still costs nothing, which is what the CPU clock was chosen for.
export const FINE_CPU_CLOCK_MS = 0.05;
const RETRIES = 3;
const DESCHEDULED_SLACK_MS = 0.5;

/**
 * The smallest step `clock` was seen to move in `budgetMs` of busy work (Infinity when it never moved twice). Pure in
 * its clocks, so a test can hand it a coarse one.
 */
export function clockStepMs(
  clock: () => number,
  budgetMs = 25,
  wall: () => number = wallMs
): number {
  const end = wall() + budgetMs;
  let prev = clock();
  let step = Infinity;
  let moves = 0;
  let sink = 0;
  while (wall() < end) {
    for (let i = 0; i < 200; i++) sink += i;
    const now = clock();
    if (now > prev) {
      step = Math.min(step, now - prev);
      moves += 1;
      prev = now;
    }
  }
  return sink >= 0 && moves >= 2 ? step : Infinity;
}

let cpuStep: number | undefined;
/** The thread CPU clock's step on this machine, measured once. */
export function cpuClockStepMs(): number {
  if (cpuStep === undefined) cpuStep = clockStepMs(cpuMs);
  return cpuStep;
}

/**
 * One reading of a decide from its CPU and wall deltas: the CPU delta when that clock is fine, else the wall delta,
 * flagged `descheduled` when wall time exceeds CPU time by more than one CPU step and the slack.
 */
export function readingOf(
  cpuDeltaMs: number,
  wallDeltaMs: number,
  stepMs: number
): { ms: number; descheduled: boolean } {
  if (stepMs <= FINE_CPU_CLOCK_MS) return { ms: cpuDeltaMs, descheduled: false };
  return {
    ms: wallDeltaMs,
    descheduled:
      wallDeltaMs - cpuDeltaMs > (Number.isFinite(stepMs) ? stepMs : 0) + DESCHEDULED_SLACK_MS,
  };
}

function measureAttempt(fn: () => unknown, step: number): TailSample & { descheduled: boolean } {
  const Profiler = (v8 as unknown as { GCProfiler: new () => { start(): void; stop(): unknown } })
    .GCProfiler;
  const used0 = v8.getHeapStatistics().used_heap_size;
  const p = new Profiler();
  p.start();
  const w0 = wallMs();
  const c0 = cpuMs();
  fn();
  const c1 = cpuMs();
  const w1 = wallMs();
  const r = p.stop() as { statistics?: Parameters<typeof optionShadowStageMajorGcMs>[0] };
  const used1 = v8.getHeapStatistics().used_heap_size;
  const gc = optionShadowStageMajorGcMs(r?.statistics ?? null);
  const reading = readingOf(c1 - c0, w1 - w0, step);
  return {
    ms: Math.max(0, reading.ms - (Number.isFinite(gc) ? gc : 0)),
    bytes: optionShadowStageAllocatedBytes(used0, used1, r?.statistics ?? null),
    descheduled: reading.descheduled,
  };
}

/** Runs `fn` once (more on a coarse CPU clock when a reading was descheduled) and measures it (see TailSample). */
export function measureOnce(fn: () => unknown): TailSample {
  const step = cpuClockStepMs();
  let best = measureAttempt(fn, step);
  for (let i = 1; i < RETRIES && best.descheduled; i++) {
    const next = measureAttempt(fn, step);
    if (!next.descheduled || next.ms < best.ms) best = next;
  }
  return { ms: best.ms, bytes: best.bytes };
}

export interface TailCost {
  /** Per node, the fastest reading of each arm over the rounds (for display). */
  off: TailSample[];
  on: TailSample[];
  /** Every round's readings, per node: the figures are taken per round and their median is judged. */
  rounds: Array<{ off: TailSample[]; on: TailSample[] }>;
}

/**
 * Per node, in the live order and PAIRED: `off(node)` then at once `on(node)`, each measured once, after `warmup`
 * untimed passes of both over the first nodes (the JIT); `rounds` such passes over every node. The bars are judged on
 * the MEDIAN of the per-round figures (tailCostGaps): a slow runner or a stolen slice moves one round, and moves both
 * arms of a pair alike, so the median quotient is the code's own (2026-12-02 ruling: a bar is never loosened for runner
 * noise; the measurement is made robust instead).
 */
export function measureTailCost<N>(
  nodes: readonly N[],
  off: (n: N) => unknown,
  on: (n: N) => unknown,
  { warmup = 12, rounds = 5 }: { warmup?: number; rounds?: number } = {}
): TailCost {
  for (const n of nodes.slice(0, warmup)) {
    off(n);
    on(n);
  }
  const res: TailCost = { off: [], on: [], rounds: [] };
  for (let r = 0; r < rounds; r++) {
    const round = { off: [] as TailSample[], on: [] as TailSample[] };
    nodes.forEach((n, i) => {
      const a = measureOnce(() => off(n));
      const b = measureOnce(() => on(n));
      round.off[i] = a;
      round.on[i] = b;
      res.off[i] =
        r === 0
          ? a
          : { ms: Math.min(res.off[i]!.ms, a.ms), bytes: Math.min(res.off[i]!.bytes, a.bytes) };
      res.on[i] =
        r === 0
          ? b
          : { ms: Math.min(res.on[i]!.ms, b.ms), bytes: Math.min(res.on[i]!.bytes, b.bytes) };
    });
    res.rounds.push(round);
  }
  return res;
}

/** The mean of the slowest max(3, 1%) values (the tail, robust to one stray reading). */
export function tailMean(values: readonly number[]): number {
  const v = [...values].sort((a, b) => b - a);
  const k = Math.min(v.length, Math.max(3, Math.ceil(v.length / 100)));
  let s = 0;
  for (let i = 0; i < k; i++) s += v[i]!;
  return k ? s / k : 0;
}

export interface TailBars {
  /** tailMean(on) / tailMean(off) at most this. */
  tail: number;
  /** max(on) / max(off) at most this. */
  max: number;
  /** mean bytes on / mean bytes off at most this. */
  alloc: number;
  /** tailMean(bytes on) / tailMean(bytes off) at most this (a burst on a few nodes hides in the mean). */
  allocTail: number;
}

/** The four figures of one set of paired readings. */
function figuresOf(off: TailSample[], on: TailSample[]) {
  const offMs = off.map((s) => s.ms);
  const onMs = on.map((s) => s.ms);
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
  return {
    tail: tailMean(onMs) / Math.max(1e-6, tailMean(offMs)),
    max: Math.max(...onMs) / Math.max(1e-6, Math.max(...offMs)),
    alloc: mean(on.map((s) => s.bytes)) / Math.max(1, mean(off.map((s) => s.bytes))),
    allocTail: tailMean(on.map((s) => s.bytes)) / Math.max(1, tailMean(off.map((s) => s.bytes))),
  };
}

const median = (v: number[]): number => {
  const s = [...v].sort((a, b) => a - b);
  const k = s.length >> 1;
  return s.length % 2 ? s[k]! : (s[k - 1]! + s[k]!) / 2;
};

/**
 * The figures (the median over the rounds of each per-round figure; one set of readings when `rounds` is absent),
 * their spread over the rounds (max - min of the tail figure), and the bars they break. Pure.
 */
export function tailCostGaps(
  m: TailCost,
  bars: TailBars
): {
  tail: number;
  max: number;
  alloc: number;
  allocTail: number;
  tailSpread: number;
  gaps: string[];
} {
  const per =
    m.rounds && m.rounds.length > 0
      ? m.rounds.map((r) => figuresOf(r.off, r.on))
      : [figuresOf(m.off, m.on)];
  const tail = median(per.map((f) => f.tail));
  const max = median(per.map((f) => f.max));
  const alloc = median(per.map((f) => f.alloc));
  const allocTail = median(per.map((f) => f.allocTail));
  const tails = per.map((f) => f.tail);
  const tailSpread = Math.max(...tails) - Math.min(...tails);
  const gaps: string[] = [];
  if (!(tail <= bars.tail)) gaps.push(`tail ${tail.toFixed(2)} > ${bars.tail}`);
  if (!(max <= bars.max)) gaps.push(`max ${max.toFixed(2)} > ${bars.max}`);
  if (!(alloc <= bars.alloc)) gaps.push(`allocation ${alloc.toFixed(2)} > ${bars.alloc}`);
  if (!(allocTail <= bars.allocTail))
    gaps.push(`allocation tail ${allocTail.toFixed(2)} > ${bars.allocTail}`);
  return { tail, max, alloc, allocTail, tailSpread, gaps };
}
