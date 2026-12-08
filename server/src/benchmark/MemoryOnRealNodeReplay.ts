/**
 * THE PRODUCTION-SHAPED, MEMORY-ON REAL-NODE REPLAY (2026-12-01, PLO-OWNER lead-12 worker HARDEN; first built as lane
 * tooling by lead-10 lane PLX, plo-lead7-01TLQer8/l10-plx/src/replayD.mts; record:
 * docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, "P6").
 *
 * WHY. Production Horses decide with opponent memory: HorseMind learns every opponent's public actions and the Omaha
 * bet-read learner learns EVERY completed hand (HorseExploitHydrator / workerRuntime): a bet given up later and a
 * showdown muck count as such, not only the bets whose cards were shown. Grades that replayed recorded decisions with
 * memory OFF, or with a bet-read record built from SHOWN hands only, missed real leaks (the PLO flop c-bet over-fold
 * +2.69 / +2.30 bb per bet; E's double count; E's re-raised-pot key) and passed options that over-called with
 * memory on. The replay lived outside the repository and imported the engine from a path in an environment
 * variable, so nothing in the build could require it or check what it ran.
 *
 * WHAT. One module the repository owns: the as-of opponent history (AsOfOpponentMemory), the as-of bet-read learner
 * fed the way production feeds it (productionBetReadHandOf: every hand, the showdown list built from the players who
 * never folded, a player not shown counted as mucked), and the replay of a job of recorded decisions per arm. It
 * refuses to run without both memories unless memory-off is asked for by name, and every output names what it ran
 * with (meta.memory, meta.betRead). Public actions, people's shown cards and the deciding Horse's own cards only.
 * CLI: server/scripts/horse-memory-replay.ts.
 */
import {
  actionKind,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from '../engine/HorseComplaintReplay.js';
import {
  OPTION_SWITCH_PLAIN_NAMES,
  optionSwitchDecisionOpts,
  optionSwitchOffOnly,
  optionSwitchStatesFrom,
} from '../engine/HorseOptionSwitch.js';
import {
  STYLE_SWITCH_OPTIONS,
  styleSwitchBrainOpts,
  styleSwitchDecisionOpts,
} from '../engine/HorseStyleSwitch.js';
import {
  omahaBetReadLearn,
  omahaBetReadReset,
  type OmahaBetReadHand,
} from '../engine/HorseOmahaBetRead.js';
import {
  AsOfOpponentMemory,
  decisionTimeMs,
  replayAtWithMemory,
  withSeatIds,
} from './ReplayOpponentMemory.js';
import {
  decisionTrafficBand,
  type NodeTrafficBand,
  type TrafficBandMaps,
} from './ReplayTrafficBand.js';

/** One hand of the people export (public actions; `shown` = cards a player SHOWED at showdown). */
export interface PeopleExportHand {
  id: string;
  gv: string;
  cc?: unknown[] | null;
  players?: Array<{ seat: number; userId: string }>;
  shown?: Record<string, unknown[] | null>;
  actions?: Array<{
    seat: number;
    action: string;
    amount?: number | null;
    stage: string;
    origin?: string;
    dead?: boolean;
    pot?: number | null;
    toCall?: number | null;
  }>;
}

/**
 * The hand as production's bet-read learner receives it: EVERY hand. The showdown list is the players who never
 * folded when two or more reached the end (a live player whose cards were not shown is listed as mucked: his bet
 * is a hidden bet, not a missing hand); otherwise the players who showed. Null for a game the learner does not read.
 */
export function productionBetReadHandOf(h: PeopleExportHand): OmahaBetReadHand | null {
  if (!h || (h.gv !== 'plo4' && h.gv !== 'plo5')) return null;
  const P = new Map((h.players ?? []).map((p) => [p.seat, p]));
  const shown = new Map<string, unknown[]>(
    Object.entries(h.shown ?? {}).filter((e): e is [string, unknown[]] => Array.isArray(e[1]))
  );
  const folded = new Set<string>();
  const inHand = new Set<string>();
  for (const a of h.actions ?? []) {
    const u = P.get(a.seat)?.userId;
    if (!u) continue;
    if (a.action === 'fold') folded.add(u);
    else if (!a.dead) inHand.add(u);
  }
  const live = [...inHand].filter((u) => !folded.has(u));
  const showdown =
    live.length >= 2
      ? live.map((u) => ({ user_id: u, mucked: !shown.has(u) }))
      : [...shown.keys()].map((u) => ({ user_id: u, mucked: false }));
  return {
    handKey: h.id,
    variant: h.gv,
    mode: 'cash',
    board: h.cc ?? null,
    shown,
    showdown,
    actions: (h.actions ?? [])
      .filter((a) => P.get(a.seat)?.userId)
      .map((a) => ({
        userId: P.get(a.seat)!.userId,
        action: a.action,
        amount: a.amount ?? null,
        stage: a.stage,
        origin: a.origin,
        publicNode: a.pot != null ? { pot: a.pot, toCall: a.toCall ?? 0 } : null,
      })),
  };
}

/** One day of the people export: every hand of that UTC day. */
export interface PeopleExportDay {
  dayMs: number;
  hands: PeopleExportHand[];
}

/** The process-wide bet-read learner fed as of a decision time: a day is learned once the decision is at least two
 *  UTC days after it (every hand in it is then earlier than the decision). Forward only. */
export class AsOfBetRead {
  private readonly days: PeopleExportDay[];
  private at = 0;
  /** hands offered to the learner, hands it learned, and how many of those showed no card at all */
  hands = 0;
  learned = 0;
  learnedWithoutAShownCard = 0;
  constructor(days: readonly PeopleExportDay[]) {
    this.days = [...days].sort((a, b) => a.dayMs - b.dayMs);
    omahaBetReadReset();
  }
  learnThrough(tMs: number): number {
    while (this.at < this.days.length && tMs >= this.days[this.at]!.dayMs + 2 * 86_400_000) {
      for (const h of this.days[this.at]!.hands) {
        const hand = productionBetReadHandOf(h);
        if (!hand) continue;
        this.hands++;
        if (omahaBetReadLearn(hand)) {
          this.learned++;
          if (hand.shown.size === 0) this.learnedWithoutAShownCard++;
        }
      }
      this.at++;
    }
    return this.learned;
  }
}

export interface MemoryInputs {
  history: AsOfOpponentMemory | null;
  betRead: AsOfBetRead | null;
  /** Only by name: a memory-off run is never the default and is stamped as such in every output. */
  allowMemoryOff?: boolean;
}
export interface MemoryMode {
  memory: 'on' | 'off';
  betRead: 'production' | 'none';
}

/** What the replay runs with; refuses a run without both memories unless memory-off is asked for by name. */
export function memoryModeOf(inputs: MemoryInputs): MemoryMode {
  const mode: MemoryMode = {
    memory: inputs.history ? 'on' : 'off',
    betRead: inputs.betRead ? 'production' : 'none',
  };
  if ((mode.memory === 'off' || mode.betRead === 'none') && inputs.allowMemoryOff !== true)
    throw new Error(
      'memory-on replay: opponent history and the production bet-read learner are both required (a memory-off grade missed the leaks of 2026-11-28); pass allowMemoryOff to run without them, and the output says so'
    );
  return mode;
}

export interface SwitchRow {
  option: string;
  state: string;
}
export interface ReplayJob {
  hands: Array<{
    hand: ExtractedHand;
    nodes: Array<{ seat: number; street: string; ord: number; tag?: string | null }>;
  }>;
}
export interface ReplayLine {
  hand: string;
  seat: number;
  street: string;
  ord: number;
  tag: string | null;
  learned?: number;
  betReadLearned?: number;
  recorded?: string;
  /** the pot at the decision in big blinds (the unit a size change is judged in) */
  potBb?: number;
  /**
   * The opponent's traffic band (ReplayTrafficBand.ts; adapt-audit build 1): top1 / top3 / rest by contribution to the
   * game's Omaha people fit data, `horse` with no person left in the hand, `unbanded` when the run had no band file.
   * On every line whose node was found, so every grade splits by it mechanically. Measurement only.
   */
  opponentBand?: NodeTrafficBand;
  /** people still in the hand at the decision (the decider excluded) */
  opponentPeople?: number;
  /**
   * Per arm: the kind counts, the receipts, and per seed (in seed order) the kind and the amount of every wager in big
   * blinds. The amounts are required: a grade that compares arms by kind only is blind to a size change
   * (replayArmChanges; law aGradedReplayRecordsAmountsWhenBothArmsBet).
   */
  arms?: Record<
    string,
    {
      kinds: Record<string, number>;
      receipts: string[];
      seeds: Array<{ k: string; bb: number | null }>;
    }
  >;
  error?: string;
}

/** The arms' option sets: `off` = the switch rows as production holds them; each arm adds options on. */
export function armsOf(
  rows: readonly SwitchRow[],
  armSpecs: Readonly<Record<string, readonly string[]>> = {}
): {
  style: Record<string, string>;
  arms: Record<string, Record<string, 'on' | 'off'>>;
  dropped: string[];
} {
  const style: Record<string, string> = Object.fromEntries(
    STYLE_SWITCH_OPTIONS.map((o: string) => [o, 'off'])
  );
  const base: Record<string, 'on' | 'off'> = {};
  const dropped: string[] = [];
  for (const r of rows) {
    if ((STYLE_SWITCH_OPTIONS as readonly string[]).includes(r.option)) style[r.option] = r.state;
    else if (!OPTION_SWITCH_PLAIN_NAMES.includes(r.option)) dropped.push(`${r.option}:${r.state}`);
    else if (r.state === 'on' && optionSwitchOffOnly(r.option)) {
      base[r.option] = 'off';
      dropped.push(`${r.option}:on>off`);
    } else if (r.state === 'on' || r.state === 'off') base[r.option] = r.state;
    else dropped.push(`${r.option}:${r.state}`);
  }
  const arms: Record<string, Record<string, 'on' | 'off'>> = { off: base };
  for (const [arm, list] of Object.entries(armSpecs)) {
    const set = { ...base };
    for (const o of list) set[o] = 'on';
    if (optionSwitchStatesFrom(set) === null)
      throw new Error(`arm ${arm}: the registry refuses the set`);
    arms[arm] = set;
  }
  return { style, arms, dropped };
}

/** The brain options of one arm for one deciding Horse, exactly as replayJob builds them (laws and cost laws). */
export function armDecisionOpts(
  rows: readonly SwitchRow[],
  armSpecs: Readonly<Record<string, readonly string[]>>
): (arm: string, horseId: string) => Record<string, unknown> {
  const { style, arms } = armsOf(rows, armSpecs);
  return (arm, horseId) => ({
    ...styleSwitchBrainOpts(styleSwitchDecisionOpts(style as never, horseId, false)),
    ...optionSwitchDecisionOpts(optionSwitchStatesFrom(arms[arm]!)!),
  });
}

/**
 * Replays every node of the job, in decision-time order, on every arm: the memories learn up to each decision first.
 * Calls `onLine` per node. Returns the meta line every output begins with.
 */
export function replayJob(
  job: ReplayJob,
  rows: readonly SwitchRow[],
  opts: {
    seeds: readonly number[];
    armSpecs?: Readonly<Record<string, readonly string[]>>;
    memory: MemoryInputs;
    onLine: (line: ReplayLine) => void;
    /** the band file's maps (horse-memory-replay.ts --bands); absent: every line says `unbanded` */
    bands?: TrafficBandMaps | null;
  }
): {
  meta: MemoryMode & {
    seeds: number[];
    arms: string[];
    dropped: string[];
    bands: 'file' | 'none';
  };
} {
  const mode = memoryModeOf(opts.memory);
  const { style, arms, dropped } = armsOf(rows, opts.armSpecs);
  const brainOpts = (set: Record<string, 'on' | 'off'>, horseId: string) => ({
    ...styleSwitchBrainOpts(styleSwitchDecisionOpts(style as never, horseId, false)),
    ...optionSwitchDecisionOpts(optionSwitchStatesFrom(set)!),
  });
  const work: Array<{
    hand: ExtractedHand;
    n: ReplayJob['hands'][number]['nodes'][number];
    node: ComplaintAction | undefined;
    t: number | null;
  }> = [];
  for (const item of job.hands)
    for (const n of item.nodes) {
      const node = item.hand.actions.find((a) => a.ord === n.ord);
      work.push({ hand: item.hand, n, node, t: node ? decisionTimeMs(node) : null });
    }
  if (mode.memory === 'on') work.sort((a, b) => (a.t ?? Infinity) - (b.t ?? Infinity));
  for (const { hand, n, node, t } of work) {
    const line: ReplayLine = {
      hand: hand.handId,
      seat: n.seat,
      street: n.street,
      ord: n.ord,
      tag: n.tag ?? null,
    };
    try {
      if (!node) throw new Error(`no action ord ${n.ord}`);
      const ob = decisionTrafficBand(
        opts.bands ?? null,
        hand.variant,
        hand.players,
        hand.actions,
        node.ord,
        n.seat
      );
      line.opponentBand = ob.band;
      line.opponentPeople = ob.people;
      const st0 = stateAt(hand, node);
      const history = opts.memory.history;
      if (history) {
        if (t === null)
          throw new Error('no action time: a memory-on replay needs the decision time');
        history.learnThrough(t, hand.handId);
        line.learned = history.learned.length;
      }
      if (opts.memory.betRead && t !== null)
        line.betReadLearned = opts.memory.betRead.learnThrough(t);
      const st = history ? withSeatIds(st0, hand) : st0;
      const prof = replayProfiles(st.pn.mode).find((p) => p.live)!;
      line.recorded = actionKind(node.action, node.amount, node.publicNode as never);
      line.potBb = Math.round((st.pn.pot / st.pn.bigBlind) * 100) / 100;
      line.arms = {};
      for (const [arm, set] of Object.entries(arms)) {
        const o = brainOpts(set, node.userId ?? '');
        const r = history
          ? replayAtWithMemory(history, st, prof, opts.seeds, o)
          : replayAt(st, prof, opts.seeds, o);
        line.arms[arm] = {
          kinds: r.kinds,
          receipts: Object.keys(r.receipts),
          seeds: r.decisions.map((x) => ({ k: x.kind, bb: x.amountBb })),
        };
      }
    } catch (e) {
      line.error = String((e as Error).message ?? e).slice(0, 300);
    }
    opts.onLine(line);
  }
  return {
    meta: {
      ...mode,
      seeds: [...opts.seeds],
      arms: Object.keys(arms),
      dropped,
      bands: opts.bands ? 'file' : 'none',
    },
  };
}

/** A size change is a difference of more than this share of the pot between two wagers at the same seed. */
export const REPLAY_SIZE_CHANGE_POT_SHARE = 0.005;
const WAGER_KINDS = new Set(['raise', 'jam']);

/**
 * The changes from arm `base` to arm `arm` on one replay line, seed by seed: `kind` (the action kind differs), `size`
 * (both wager and the amounts differ by more than REPLAY_SIZE_CHANGE_POT_SHARE of the pot), `bothBet` (both wager).
 * Throws when both arms wager at a seed and an amount is missing: a grade must never count such a seed as unchanged.
 */
export function replayArmChanges(
  line: ReplayLine,
  base: string,
  arm: string
): { seeds: number; kind: number; size: number; bothBet: number } {
  const a = line.arms?.[base];
  const b = line.arms?.[arm];
  const out = { seeds: 0, kind: 0, size: 0, bothBet: 0 };
  if (!a || !b) return out;
  const n = Math.min(a.seeds?.length ?? 0, b.seeds?.length ?? 0);
  const pot = line.potBb !== undefined && line.potBb > 0 ? line.potBb : null;
  for (let i = 0; i < n; i++) {
    const x = a.seeds[i]!;
    const y = b.seeds[i]!;
    out.seeds++;
    if (x.k !== y.k) {
      out.kind++;
      continue;
    }
    if (!WAGER_KINDS.has(x.k)) continue;
    out.bothBet++;
    if (x.bb === null || y.bb === null || pot === null)
      throw new Error(
        `replay line ${line.hand}#${line.ord}: arms ${base} and ${arm} both wager at seed index ${i} without an amount or a pot; a size change would be invisible`
      );
    if (Math.abs(x.bb - y.bb) > REPLAY_SIZE_CHANGE_POT_SHARE * pot) out.size++;
  }
  return out;
}
