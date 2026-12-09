/**
 * THE RANDOMISED SPLIT TRIAL OF ONE HORSE OPTION (2026-12-03, PLO-OWNER lead-14 worker TRIAL; design
 * l14-ab/DESIGN.md sha256 a6040f3e..., lead ruling 2026-12-03 2:50 PM CST). SHIPS DARK: with no trial row nothing
 * here changes a decision.
 *
 * WHY. Four fixes in a row failed the fold-rate-versus-break-even bar while the realised chips of the calls they add
 * came out positive, and neither offline instrument can settle it (JOB C, 2026-12-03 20:35Z: the hand audit is NOT
 * validated, its "called too light" class has the wrong sign under all four prices; matched realised chips are
 * confounded by selection and by one dominant opponent). A split assigned before the hand removes the selection.
 *
 * WHAT.
 *  - A trial is ONE row of public.ca_horse_option_trial, read through its OWN call,
 *    fn_ca_horse_option_trial_effective(), and delivered to the workers in its OWN message (OPTION_TRIAL_STATE,
 *    optionTrialDelivery.ts). It is never a state in the switch configuration: optionSwitchStatesFrom voids the whole
 *    plain set on a state the build does not support, so a `trial` state would switch every ON option to its
 *    release default on any older build (a rollback included).
 *  - ARM. arm = ON iff uint32be(sha256("horse-trial-v1:" + trial_id + ":" + hand_key)[0..4]) mod 10000 < share_bp.
 *    hand_key is "<table uuid>:<hand number>" read from the decision fence: the hand's allocated number, fixed before
 *    the first decision of the hand and the same for every Horse in it (the hand's database UUID is only made at
 *    settlement, so it cannot be the key). No draw at decision time; nothing reads the seat, the Horse, or whether a
 *    person is in the hand.
 *  - SCOPE. The trial's option, game (plo4 / plo5 / nlh_cash) and the option's own shadow-stage streets, tables only
 *    (a Lightning decision is never in a trial: its hand save writes no trial receipts in this version), and only while
 *    the option's switch row is `off`.
 *  - THE VERDICT IN BOTH ARMS. A decision's sampler is already seeded from the request (rngBefore), so a re-decision
 *    with the option flipped, from the same seed, frozen state, effects discarded and RNG restored (the option shadow's
 *    own method), is the option's verdict, identical in both arms. OFF arm: the acted decision is exactly today's; the
 *    verdict with the option on is computed after it. ON arm: both are computed first, the change is screened, and only
 *    then is the option applied. The receipt names arm, before, after and applied (action kinds only).
 *  - CAPS, AGAIN IN THE ENGINE. share_bp 1..2000 (20% ON), a horizon of at most 21 days, ONE trial: a configuration
 *    with more than one trial, a share or horizon over the cap, a trial outside [starts_at, expires_at), or anything
 *    not exactly the documented shape reads as NO trial.
 *  - IMMEDIATE SELF-STOP PER WORKER. A changed decision of a kind the row does not declare, a stack-off change the row
 *    does not declare, or a verdict slower than OPTION_TRIAL_HARD_MS disables the trial in that worker at once (the ON
 *    arm then acts as OFF) and counts option_trial_<option>_tripped_<why>_seen; the database stops the trial for every
 *    worker once three workers report a trip (fn_ca_horse_option_trial_effective).
 *
 * WHAT IT NEVER DOES. It never runs for an option the main thread's response validation or a main-thread reader gates
 * on (OPTION_TRIAL_REFUSED: those readers do not see the trial, so an ON-arm decision would be refused or misread), it
 * never relaxes another option's switch, and a result never turns the option on: ON still goes through the switch
 * set function and its Evidence MET authority check.
 */
import { createHash } from 'node:crypto';
import {
  OPTION_SHADOW_STAGE,
  optionShadowStageGameCode,
  optionShadowStageGameOf,
  type OptionShadowStageTable,
} from './HorseOptionShadowStage.js';
import {
  OPTION_SWITCH_PLAIN_NAMES,
  optionSwitchOffOnly,
  optionSwitchStatesOf,
  type OptionSwitchStates,
} from './HorseOptionSwitch.js';

/** 20% ON: the hard cap, also a CHECK in the database. */
export const OPTION_TRIAL_SHARE_BP_MAX = 2000;
/** The longest horizon a trial may have (also a CHECK in the database). */
export const OPTION_TRIAL_MAX_MS = 21 * 24 * 60 * 60 * 1000;
/** The games a trial may run in: cash tables only. */
export const OPTION_TRIAL_GAMES = Object.freeze(['plo4', 'plo5', 'nlh_cash'] as const);
export type OptionTrialGame = (typeof OPTION_TRIAL_GAMES)[number];
/** One verdict (one re-decision) over this disables the trial in this worker. */
export const OPTION_TRIAL_HARD_MS = 150;
/** The hash prefix of an arm. A new version of the rule needs a new prefix and a new trial. */
export const OPTION_TRIAL_HASH_PREFIX = 'horse-trial-v1:';
/** The action kinds a receipt and a declared change use. */
export const OPTION_TRIAL_KINDS = Object.freeze([
  'fold',
  'check',
  'call',
  'bet',
  'raise',
  'allin',
] as const);
export type OptionTrialKind = (typeof OPTION_TRIAL_KINDS)[number] | 'other';
/** The declared change that admits a stack-off change (an all-in, or a wager of a third of the stack or more). */
export const OPTION_TRIAL_STACKOFF_DECLARATION = 'stackoff';
/** Position side for side-scoped trial declarations (`ip:<from>><to>` / `oop:<from>><to>`). */
export type OptionTrialSide = 'ip' | 'oop';

/**
 * Options that can never be in a trial: the main thread's response validation reads their value from the switch
 * configuration it delivered (responseValidation.ts), or a main-thread reader decides on them (the opponent HUD
 * store, run-it-twice, the math core's worker-failure doors), or the worker's observer read view takes them from the
 * switch alone (readViewOpts: styleLongShownMemory, holdemProfileCompletenessCap). Neither sees a trial, so an ON-arm decision would be
 * refused or misread. Kept equal to the names those readers use by optionTrialRefusedNamesAreComplete.law.test.ts,
 * and to the database's own list (the migration).
 */
export const OPTION_TRIAL_REFUSED: readonly string[] = Object.freeze([
  'holdemOopReraiseRangeHoldsVsReraise',
  'holdemProfileCompletenessCap',
  'horseRunItTwiceIsPriced',
  'omahaBigBetCallsArePriced',
  'omahaBluffIsPricedAgainstTheTarget',
  'omahaMathCore',
  'omahaMathCorePlo4Flop',
  'omahaMathCorePlo4River',
  'omahaMathCorePlo4Turn',
  'omahaMathCorePlo5Flop',
  'omahaMathCorePlo5River',
  'omahaMathCorePlo5Turn',
  'omahaMathCorePreflop',
  'omahaMultiwayIsPricedInTournaments',
  'omahaOopReraiseRangeHoldsVsReraise',
  'omahaOpponentLifetimeHud',
  'omahaPricedInLightning',
  'omahaPricedRaiseNeverMakesNonNutRaise',
  'omahaSlowplayMixInLightning',
  'omahaStrategyInPlo6',
  'omahaTurnRiverRaiseIsPriced',
  'plo6FacingBetIsLinePriced',
  'plo6FacingBetIsPriced',
  'plo6FacingBetIsPricedV2',
  'styleLongShownMemory',
]);

/** One running trial as the engine applies it. */
export interface OptionTrial {
  readonly trialId: string;
  readonly option: string;
  readonly game: OptionTrialGame;
  readonly shareBp: number;
  readonly startsAtMs: number;
  readonly expiresAtMs: number;
  /** `<from>><to>` kinds the row declares (and `stackoff` when declared). Anything else trips. */
  readonly declaredChanges: readonly string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KIND_SET: ReadonlySet<string> = new Set(OPTION_TRIAL_KINDS);
const DECLARED =
  /^(?:(?:ip|oop):)?(fold|check|call|bet|raise|allin)>(fold|check|call|bet|raise|allin)$/;
const ENTRY_KEYS = 'declared_changes,expires_at,game,option,share_bp,starts_at,trial_id';

/** True when `option` may be in a trial at all: a registered plain option that takes `on`, not off-only, not refused. */
export function optionTrialOptionAdmissible(option: unknown): option is string {
  if (typeof option !== 'string' || !OPTION_SWITCH_PLAIN_NAMES.includes(option)) return false;
  if (OPTION_TRIAL_REFUSED.includes(option)) return false;
  if (optionSwitchOffOnly(option) !== null) return false;
  const states = optionSwitchStatesOf(option);
  return !!states && states.includes('on') && !states.includes('canary');
}

const isoMs = (v: unknown): number => {
  if (typeof v !== 'string' || v.length > 40) return Number.NaN;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : Number.NaN;
};

/**
 * The configuration fn_ca_horse_option_trial_effective answers, { version: 1, trials: [] | [one] }, as the trial in
 * force at `nowMs`, or null. Null for: no trial, more than one trial, any key or value off the documented shape, an
 * option that may not be in a trial, a share outside 1..OPTION_TRIAL_SHARE_BP_MAX, a horizon over
 * OPTION_TRIAL_MAX_MS, or a time outside [starts_at, expires_at). `invalid` is true when the answer was present but
 * not a usable configuration (the caller counts it). Never throws.
 */
export function parseOptionTrialConfig(
  raw: unknown,
  nowMs: number
): { trial: OptionTrial | null; invalid: boolean } {
  const none = (invalid: boolean) => ({ trial: null, invalid });
  try {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return none(true);
    const r = raw as Record<string, unknown>;
    if (Object.keys(r).sort().join(',') !== 'trials,version' || r.version !== 1) return none(true);
    if (!Array.isArray(r.trials)) return none(true);
    if (r.trials.length === 0) return none(false);
    // ONE TRIAL AT A TIME (lead ruling): two rows read as none, never as the first
    if (r.trials.length !== 1) return none(true);
    const e = r.trials[0] as Record<string, unknown> | null;
    if (!e || typeof e !== 'object' || Array.isArray(e)) return none(true);
    if (Object.keys(e).sort().join(',') !== ENTRY_KEYS) return none(true);
    if (typeof e.trial_id !== 'string' || !UUID.test(e.trial_id)) return none(true);
    if (!optionTrialOptionAdmissible(e.option)) return none(true);
    if (!(OPTION_TRIAL_GAMES as readonly unknown[]).includes(e.game)) return none(true);
    const share = e.share_bp;
    if (
      typeof share !== 'number' ||
      !Number.isInteger(share) ||
      share < 1 ||
      share > OPTION_TRIAL_SHARE_BP_MAX
    )
      return none(true);
    const startsAtMs = isoMs(e.starts_at);
    const expiresAtMs = isoMs(e.expires_at);
    if (!(expiresAtMs > startsAtMs) || expiresAtMs - startsAtMs > OPTION_TRIAL_MAX_MS)
      return none(true);
    const declared = e.declared_changes;
    if (
      !Array.isArray(declared) ||
      declared.length > 30 ||
      !declared.every(
        (d) =>
          typeof d === 'string' && (DECLARED.test(d) || d === OPTION_TRIAL_STACKOFF_DECLARATION)
      )
    )
      return none(true);
    // outside its window a trial applies nothing (expiry also ends it in the database)
    if (!(nowMs >= startsAtMs && nowMs < expiresAtMs)) return none(false);
    return {
      trial: Object.freeze({
        trialId: e.trial_id,
        option: e.option,
        game: e.game as OptionTrialGame,
        shareBp: share,
        startsAtMs,
        expiresAtMs,
        declaredChanges: Object.freeze([...(declared as string[])]),
      }),
      invalid: false,
    };
  } catch {
    return none(true);
  }
}

/**
 * "<table uuid>:<hand number>" from the decision fence (every producer writes `<table>:<hand>:<seat>:...`: the table
 * engine `<table>:<hand>:<seat>:<lease>:<turn>`, Lightning `<host table>:<hand>:<seat>:<generation>[:early]`). Fixed
 * before the hand and the same for every seat; the seat part is only checked against the deciding seat. Null when
 * unreadable or for a Lightning early look.
 */
export function optionTrialHandKeyOf(request: {
  fence: string;
  player: { seat: number };
}): string | null {
  try {
    const parts = typeof request.fence === 'string' ? request.fence.split(':') : [];
    const [table, hand, seat] = parts;
    if (parts.length < 4 || parts.includes('early')) return null;
    if (!UUID.test(String(table ?? '').toLowerCase())) return null;
    if (!/^[1-9][0-9]{0,15}$/.test(hand ?? '') || !Number.isSafeInteger(Number(hand))) return null;
    if (!/^[0-9]{1,2}$/.test(seat ?? '') || Number(seat) !== request.player?.seat) return null;
    return `${table!.toLowerCase()}:${Number(hand)}`;
  } catch {
    return null;
  }
}

/** The arm of one hand. Pure and deterministic; never ON over the cap. */
export function optionTrialArmOf(trialId: string, handKey: string, shareBp: number): 'on' | 'off' {
  if (
    typeof trialId !== 'string' ||
    typeof handKey !== 'string' ||
    !Number.isInteger(shareBp) ||
    shareBp < 1 ||
    shareBp > OPTION_TRIAL_SHARE_BP_MAX
  )
    return 'off';
  const digest = createHash('sha256')
    .update(`${OPTION_TRIAL_HASH_PREFIX}${trialId}:${handKey}`, 'utf8')
    .digest();
  return digest.readUInt32BE(0) % 10000 < shareBp ? 'on' : 'off';
}

/** A decision inside a running trial. */
export interface OptionTrialDecision {
  readonly trial: OptionTrial;
  readonly arm: 'on' | 'off';
  readonly handKey: string;
}

/**
 * The trial this decision is in, or null (then nothing of the trial runs). In: the trial is in force, the option's
 * switch row is exactly `off`, the decision's game is the trial's, it is a table decision (never Lightning, never an
 * early look), on one of the option's stage streets, with a readable hand key. Never throws.
 */
export function optionTrialDecisionOf(
  trial: OptionTrial | null,
  switchStates: OptionSwitchStates | null | undefined,
  request: Parameters<typeof optionTrialHandKeyOf>[0] & { player: unknown; gameState: unknown },
  stage: OptionShadowStageTable = OPTION_SHADOW_STAGE
): OptionTrialDecision | null {
  try {
    if (!trial) return null;
    if (switchStates?.[trial.option] !== 'off') return null;
    const gs = request.gameState as {
      stage?: unknown;
      publicMemoryDomain?: { speed?: unknown } | null;
    } | null;
    if (gs?.publicMemoryDomain?.speed !== 'table') return null;
    const game = optionShadowStageGameOf(request.player, request.gameState);
    if (game === null || optionShadowStageGameCode(game) !== trial.game) return null;
    const entry = Object.hasOwn(stage, trial.option) ? stage[trial.option] : undefined;
    const street = String(gs?.stage ?? '').toLowerCase();
    if (entry?.streets && !entry.streets.includes(street)) return null;
    const handKey = optionTrialHandKeyOf(request);
    if (handKey === null) return null;
    return Object.freeze({
      trial,
      arm: optionTrialArmOf(trial.trialId, handKey, trial.shareBp),
      handKey,
    });
  } catch {
    return null;
  }
}

/** The switch states an ON-arm decision runs with: the option (and its stage companions) `on`. */
export function optionTrialOnStates(
  states: OptionSwitchStates,
  option: string,
  stage: OptionShadowStageTable = OPTION_SHADOW_STAGE
): OptionSwitchStates {
  const out: Record<string, OptionSwitchStates[string]> = { ...states, [option]: 'on' };
  const companions = Object.hasOwn(stage, option) ? (stage[option]!.companions ?? []) : [];
  for (const c of companions) if (out[c] !== 'on' && out[c] !== 'on_shadow') out[c] = 'on';
  return Object.freeze(out);
}

/** An action kind of the receipt vocabulary. */
export function optionTrialKindOf(action: unknown): OptionTrialKind {
  const a = String(action ?? '').toLowerCase();
  if (a === 'all_in' || a === 'all-in') return 'allin';
  return KIND_SET.has(a) ? (a as OptionTrialKind) : 'other';
}

/** The per-decision receipt (action kinds only: no card, equity, seat or person). */
export interface OptionTrialReceipt {
  readonly trialId: string;
  readonly option: string;
  readonly arm: 'on' | 'off';
  readonly before: OptionTrialKind;
  readonly after: OptionTrialKind;
  /** Same kind, different amount. */
  readonly sizeChanged: boolean;
  /** The option's verdict was what the Horse acted on (ON arm, screen passed). */
  readonly applied: boolean;
  /** The verdict could not be computed (a throw, a scale change): before/after are the acted kind. */
  readonly unread: boolean;
}

type Acted = { readonly action?: unknown; readonly amount?: unknown } | null | undefined;

/** Postflop action order relative to the dealer button: SB acts first (lowest), BTN acts last (highest). */
function postflopOrder(seat: number, dealerSeat: number): number {
  const d = seat - dealerSeat;
  return d <= 0 ? d + 1024 : d;
}

/**
 * Pure IP/OOP side of the deciding Horse from public seat/dealer/action state only, or null when
 * unreadable (fail-closed for side-scoped declarations). Facing a wager on the current street:
 * compares hero's postflop order against the last aggressor on that street. Otherwise: compares
 * hero's postflop order against all other live (non-folded, non-sitting-out-or-all-in) seats.
 */
export function optionTrialSideOf(
  player: { seat?: unknown } | null | undefined,
  gameState:
    | {
        stage?: unknown;
        dealerSeat?: unknown;
        players?: readonly {
          seat?: unknown;
          is_folded?: unknown;
          is_sitting_out?: unknown;
          is_all_in?: unknown;
        }[];
        actionHistory?: readonly {
          stage?: unknown;
          seat?: unknown;
          action?: unknown;
          amount?: unknown;
        }[];
      }
    | null
    | undefined
): OptionTrialSide | null {
  try {
    const heroSeat = Number(player?.seat);
    const dealerSeat = Number(gameState?.dealerSeat);
    if (!Number.isInteger(heroSeat) || !Number.isInteger(dealerSeat)) return null;
    const heroOrd = postflopOrder(heroSeat, dealerSeat);
    const stage = String(gameState?.stage ?? '').toLowerCase();
    let aggressorSeat: number | null = null;
    let streetMaxBet = 0;
    if (Array.isArray(gameState?.actionHistory)) {
      for (const a of gameState.actionHistory) {
        if (String(a?.stage ?? '').toLowerCase() !== stage) continue;
        const s = Number(a?.seat);
        if (!Number.isInteger(s)) continue;
        const kind = optionTrialKindOf(a?.action);
        const rawAmt = Number(a?.amount);
        const hasAmt = Number.isFinite(rawAmt) && rawAmt > 0;
        if (kind === 'bet' || kind === 'raise') {
          if (hasAmt && rawAmt > streetMaxBet) streetMaxBet = rawAmt;
          if (s !== heroSeat) aggressorSeat = s;
        } else if (kind === 'allin') {
          // A short all-in call (amount <= streetMaxBet) does not raise and must not steal aggressorSeat.
          if (!hasAmt) {
            if (streetMaxBet === 0 && s !== heroSeat) aggressorSeat = s;
          } else if (rawAmt > streetMaxBet + 1e-9) {
            streetMaxBet = rawAmt;
            if (s !== heroSeat) aggressorSeat = s;
          }
        } else if (kind === 'call') {
          if (hasAmt && rawAmt > streetMaxBet) streetMaxBet = rawAmt;
        } else {
          const rawAct = String(a?.action ?? '').toLowerCase();
          if (
            hasAmt &&
            (rawAct === 'sb' ||
              rawAct === 'bb' ||
              rawAct === 'post_sb' ||
              rawAct === 'post_bb' ||
              rawAct === 'straddle') &&
            rawAmt > streetMaxBet
          ) {
            streetMaxBet = rawAmt;
          }
        }
      }
    }
    if (aggressorSeat !== null) {
      return heroOrd > postflopOrder(aggressorSeat, dealerSeat) ? 'ip' : 'oop';
    }
    if (!Array.isArray(gameState?.players)) return null;
    let sawLiveOpp = false;
    let actsAfterAll = true;
    for (const p of gameState.players) {
      const s = Number(p?.seat);
      if (!Number.isInteger(s) || s === heroSeat) continue;
      if (p?.is_folded === true) continue;
      if (p?.is_sitting_out === true) continue;
      if (p?.is_all_in === true) continue;
      sawLiveOpp = true;
      if (!(heroOrd > postflopOrder(s, dealerSeat))) actsAfterAll = false;
    }
    if (!sawLiveOpp) return null;
    return actsAfterAll ? 'ip' : 'oop';
  } catch {
    return null;
  }
}

/**
 * The screen an ON-arm change must pass before it is applied: null when it passes, else the trip reason
 * (`undeclared` or `stackoff`). An unchanged verdict always passes.
 *
 * Supports both bare declarations (`call>fold`, matching either side) and side-scoped declarations
 * (`ip:call>fold`, `oop:fold>call`, matching ONLY when `side` equals that side; unreadable `side`
 * fails closed as `undeclared` when only side-scoped declarations are present).
 *
 * Optional `toCall` resolves a `call` whose `amount` was omitted so it neither falsely trips `call>call`
 * nor bypasses the `stackoff` check (an unresolved `call` without `amount` or `toCall` fails closed on `stackoff`).
 */
export function optionTrialScreen(
  trial: OptionTrial,
  before: Acted,
  after: Acted,
  ownStack: number,
  side?: OptionTrialSide | null,
  toCall?: number
): 'undeclared' | 'stackoff' | null {
  const b = optionTrialKindOf(before?.action);
  const a = optionTrialKindOf(after?.action);
  const stack = Number(ownStack);
  const resolvedCall =
    typeof toCall === 'number' && Number.isFinite(toCall) && toCall > 0
      ? Number.isFinite(stack) && stack > 0
        ? Math.min(stack, toCall)
        : toCall
      : 0;
  const amountOf = (kind: OptionTrialKind, d: Acted): number => {
    const raw = Number(d?.amount);
    if (Number.isFinite(raw) && raw > 0) return raw;
    if (kind === 'call' && resolvedCall > 0) return resolvedCall;
    return 0;
  };
  const bAmt = amountOf(b, before);
  const aAmt = amountOf(a, after);
  if (b === a && bAmt === aAmt) return null;
  // On a single decision node, a `call` always matches the same wager; missing `amount` on one side is not `call>call`.
  if (
    b === 'call' &&
    a === 'call' &&
    (!(Number(before?.amount) > 0) || !(Number(after?.amount) > 0))
  )
    return null;
  const transition = `${b}>${a}`;
  const hasBare = trial.declaredChanges.includes(transition);
  const hasSideScoped =
    (side === 'ip' || side === 'oop') && trial.declaredChanges.includes(`${side}:${transition}`);
  if (!hasBare && !hasSideScoped) return 'undeclared';
  const stackOff =
    a === 'allin' ||
    !(Number.isFinite(stack) && stack > 0) ||
    (a === 'call' && !(aAmt > 0)) ||
    aAmt * 3 >= stack;
  if (
    stackOff &&
    (a === 'call' || a === 'bet' || a === 'raise' || a === 'allin') &&
    !trial.declaredChanges.includes(OPTION_TRIAL_STACKOFF_DECLARATION)
  )
    return 'stackoff';
  return null;
}

/** The receipt of one in-trial decision. */
export function optionTrialReceiptOf(
  d: OptionTrialDecision,
  before: Acted,
  after: Acted,
  applied: boolean
): OptionTrialReceipt {
  const unread = !before || !after;
  const b = optionTrialKindOf((before ?? after)?.action);
  const a = optionTrialKindOf((after ?? before)?.action);
  return Object.freeze({
    trialId: d.trial.trialId,
    option: d.trial.option,
    arm: d.arm,
    before: b,
    after: a,
    sizeChanged:
      !unread &&
      b === a &&
      (Number(before?.amount ?? 0) || 0) !== (Number(after?.amount ?? 0) || 0),
    applied: applied && !unread,
    unread,
  });
}

/** Feature counters of one receipt: option_trial_<option>_<on|off>_<changed|same|unread>_seen. */
export function optionTrialCounterKeys(r: OptionTrialReceipt): string[] {
  const what = r.unread ? 'unread' : r.before !== r.after || r.sizeChanged ? 'changed' : 'same';
  return [`option_trial_${r.option}_${r.arm}_${what}_seen`];
}

/**
 * The per-worker holder: the last delivered configuration, the same 60 s poll and 120 s strict staleness as the
 * switch holder; every failure (absent, unreadable, invalid, stale) reads as NO trial. A tripped trial id stays off in
 * this worker until the worker restarts.
 */
export type OptionTrialReading =
  | { kind: 'absent' }
  | { kind: 'present'; raw: unknown; receivedAtMs: number };
export type OptionTrialSource = (nowMs: number) => OptionTrialReading;
export const ABSENT_OPTION_TRIAL_SOURCE: OptionTrialSource = () => ({ kind: 'absent' });
export const OPTION_TRIAL_STALE_MS = 120_000;

export class OptionTrialHolder {
  private readonly tripped = new Set<string>();
  private last: OptionTrial | null = null;
  private capableNotedAtMs = Number.NEGATIVE_INFINITY;
  constructor(
    private readonly source: OptionTrialSource,
    private readonly note: (feature: string) => void,
    private readonly wallClock: () => number = () => Date.now()
  ) {}

  /** The trial in force now, or null. Never throws. */
  current(nowMs: number): OptionTrial | null {
    let trial: OptionTrial | null = null;
    // E9 (the database's entry check): this build reads trials. At most once a minute per worker.
    if (!(nowMs - this.capableNotedAtMs < 60_000) || nowMs < this.capableNotedAtMs) {
      this.capableNotedAtMs = nowMs;
      this.note('option_trial_capable_seen');
    }
    try {
      const reading = this.source(nowMs);
      if (reading?.kind === 'present') {
        if (
          typeof reading.receivedAtMs !== 'number' ||
          !(nowMs - reading.receivedAtMs <= OPTION_TRIAL_STALE_MS)
        )
          this.note('option_trial_config_stale_seen');
        else {
          const parsed = parseOptionTrialConfig(reading.raw, this.wallClock());
          if (parsed.invalid) this.note('option_trial_config_invalid_seen');
          trial = parsed.trial;
        }
      }
    } catch {
      this.note('option_trial_config_unreadable_seen');
      trial = null;
    }
    if (trial && this.tripped.has(trial.trialId)) trial = null;
    if ((trial?.trialId ?? null) !== (this.last?.trialId ?? null))
      this.note(trial ? `option_trial_${trial.option}_running_seen` : 'option_trial_none_seen');
    this.last = trial;
    return trial;
  }

  /** Disables `trial` in this worker for its life. */
  trip(trial: OptionTrial, why: 'undeclared' | 'stackoff' | 'slow'): void {
    if (this.tripped.has(trial.trialId)) return;
    this.tripped.add(trial.trialId);
    this.note(`option_trial_${trial.option}_tripped_${why}_seen`);
    this.note(`option_trial_tripped_${trial.trialId.replace(/-/g, '')}_seen`);
  }
}
