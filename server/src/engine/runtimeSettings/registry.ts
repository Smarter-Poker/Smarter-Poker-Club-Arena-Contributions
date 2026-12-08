/**
 * ENGINE RUNTIME SETTINGS, THE REGISTRY (2026-11-19, owner order 12:54 Chicago: "WE NEED TO STOP REQUIRING AN ENGINE
 * CUT OVER FOR ANY AND ALL UPGRADES AND IMPROVEMENTS AND FIXES").
 *
 * Every value listed here is a PARAMETER of code that is already in the engine. Its compiled default is the value the
 * code uses when nothing is published; a published settings version (database table
 * ca_engine_runtime_settings_versions, read by store.ts) can replace it, and the change takes effect at each table's
 * next hand boundary with no engine cutover. New CODE still needs a release; a new KEY here is new code.
 *
 * THE RULES OF THIS LIST
 * - A key is registered with its kind, its inclusive range and its compiled default. A published value outside the
 *   range, of the wrong kind, or a key not listed here makes the whole published version invalid: the engine refuses it
 *   and the last good version keeps serving (snapshot.ts parseRuntimeSettings).
 * - compiledDefault is the value the code uses today. It is a literal on purpose (no import of the consuming module; the one import, HorseOmahaOptionGameScope.ts, is a leaf,
 *   so this file can be read from anywhere without an import cycle); compiledDefaultsMatchTheCode.law.test.ts holds
 *   every literal equal to the constant the code reads, and the seed version of the migration equal to this list.
 * - Changing a compiledDefault is a behaviour change and needs a release like any other code change. Publishing a
 *   version is how the value changes without one.
 *
 * WHAT IS NOT HERE. The Horse on/off option switches (HorseOptionSwitch.ts, ca_horse_option_switch) were already live
 * without a cutover before this file existed (every registered option, read every 30 s, delivered to every decision
 * worker); they keep their own table, authority rules and fail-safe, and this list carries only numeric parameters.
 */

import {
  OMAHA_OPTION_GAME_SCOPE_OPTIONS,
  OMAHA_OPTION_GAME_SCOPE_SETTING_PREFIX,
} from '../HorseOmahaOptionGameScope.js';
import {
  OMAHA_BLANKET_ROWS_OFF_REGISTRY,
  OMAHA_BLANKET_ROW_OFF_SETTING_PREFIX,
} from '../HorseOmahaBlanketRowsOffInPlo45Cash.js';
import {
  VPIP_FLOOR_TEN_HAND_WINDOW_GAMES,
  VPIP_FLOOR_TEN_HAND_WINDOW_GAME_SETTING_PREFIX,
} from '../HorseVpipFloorTenHandWindowGames.js';

/** Where a setting is consumed. */
export type RuntimeSettingConsumer =
  | 'horse_decision'
  | 'horse_option_game_scope'
  | 'horse_blanket_rows_off'
  | 'horse_ten_hand_window_games'
  | 'lightning_fast_fold'
  | 'horse_stack_management'
  | 'player_hud_rollout'
  | 'player_hud_integrity_publish'
  | 'tournament_horse_supply'
  | 'lightning_operator_events'
  | 'horse_adaptive_journal';

export interface RuntimeSettingSpec {
  /** Dotted key, `<area>.<name>`, as published in the settings JSON. */
  readonly key: string;
  readonly kind: 'number' | 'integer';
  /** Inclusive range a published value must fall in. */
  readonly min: number;
  readonly max: number;
  /** The value the code uses when nothing is published (equal to the code's own constant, see the law test). */
  readonly compiledDefault: number;
  readonly consumer: RuntimeSettingConsumer;
  /** The code constant (or option) this replaces, for the reader. */
  readonly source: string;
  readonly description: string;
}

export const RUNTIME_SETTINGS_REGISTRY: readonly RuntimeSettingSpec[] = Object.freeze(
  [
    // ---- Horse decision parameters: passed to the brain as the existing league override options ----
    {
      key: 'horse.v67RiverRaiseShade',
      kind: 'number',
      min: 0,
      max: 0.5,
      compiledDefault: 0.1,
      consumer: 'horse_decision',
      source: 'HorseLogic.ts V67_RIVER_RAISE_SHADE (opts.v67RiverRaiseShadeOverride)',
      description:
        "Hold'em River: The Extra Shade On Calling A Raise Over The Horse's Own Value Bet",
    },
    {
      key: 'horse.v65TurnShadeCap',
      kind: 'number',
      min: 0,
      max: 0.5,
      compiledDefault: 0.12,
      consumer: 'horse_decision',
      source: 'HorseLogic.ts V65_TURN_SHADE_CAP (opts.v65TurnShadeCapOverride)',
      description: "Hold'em Turn: The Cap Of The One-Pair Call Shade At A Pot-Sized Wager",
    },
    {
      key: 'horse.v68AirShadeScale',
      kind: 'number',
      min: 0,
      max: 2,
      compiledDefault: 1,
      consumer: 'horse_decision',
      source: 'HorseLogic.ts V68_AIR_SHADE_SCALE (opts.v68AirShadeScaleOverride)',
      description: "Hold'em Turn: The Scale On The High-Card (Air) Call Shade",
    },
    {
      key: 'horse.tournamentFlatBump',
      kind: 'number',
      min: 0,
      max: 0.2,
      compiledDefault: 0,
      consumer: 'horse_decision',
      source: 'HorsePreflop.ts tournamentFlatBump (0 is inert: only 0 < x <= 0.2 applies)',
      description: 'Tournament Preflop: Added To The Call Bar Facing A Single Open',
    },
    // ---- Lightning Horse fast-fold look-and-press timing (LightningHorse.ts) ----
    {
      key: 'lightning.fastFoldFloorMs',
      kind: 'integer',
      min: 100,
      max: 5_000,
      compiledDefault: 450,
      consumer: 'lightning_fast_fold',
      source: 'LightningHorse.ts LIGHTNING_HORSE_FAST_FOLD_FLOOR_MS',
      description:
        'Lightning: The Fastest A Horse Ever Presses Fast Fold After Looking, In Milliseconds',
    },
    {
      key: 'lightning.fastFoldMedianMs',
      kind: 'integer',
      min: 100,
      max: 10_000,
      compiledDefault: 600,
      consumer: 'lightning_fast_fold',
      source: 'LightningHorse.ts LIGHTNING_HORSE_FAST_FOLD_MEDIAN_MS',
      description:
        'Lightning: The Median Horse Fast-Fold Reaction Before Its Tempo, In Milliseconds',
    },
    {
      key: 'lightning.fastFoldSigma',
      kind: 'number',
      min: 0,
      max: 2,
      compiledDefault: 0.5,
      consumer: 'lightning_fast_fold',
      source: 'LightningHorse.ts LIGHTNING_HORSE_FAST_FOLD_SIGMA',
      description: 'Lightning: The Log-Normal Spread Of The Horse Fast-Fold Reaction',
    },
    {
      key: 'lightning.fastFoldMaxMs',
      kind: 'integer',
      min: 500,
      max: 15_000,
      compiledDefault: 3000,
      consumer: 'lightning_fast_fold',
      source: 'LightningHorse.ts LIGHTNING_HORSE_FAST_FOLD_MAX_MS',
      description: 'Lightning: The Slowest A Horse Fast Fold Ever Takes, In Milliseconds',
    },
    {
      key: 'lightning.fastFoldTempoMin',
      kind: 'number',
      min: 0.25,
      max: 4,
      compiledDefault: 0.8,
      consumer: 'lightning_fast_fold',
      source: 'LightningHorse.ts LIGHTNING_HORSE_FAST_FOLD_TEMPO_MIN',
      description: "Lightning: The Quickest Horse's Personal Tempo Factor",
    },
    {
      key: 'lightning.fastFoldTempoMax',
      kind: 'number',
      min: 0.25,
      max: 4,
      compiledDefault: 1.25,
      consumer: 'lightning_fast_fold',
      source: 'LightningHorse.ts LIGHTNING_HORSE_FAST_FOLD_TEMPO_MAX',
      description: "Lightning: The Most Deliberate Horse's Personal Tempo Factor",
    },
    {
      key: 'horse.reraiseFoldShareCap',
      kind: 'number',
      min: 0,
      max: 0.9,
      compiledDefault: 0.45,
      consumer: 'horse_decision',
      source:
        'HorseOopReraiseRangeHolds.ts RERAISE_FOLD_SHARE_CAP_DEFAULT (opts.reraiseFoldShareCap; read only by the two default-off OOP re-raise range options)',
      description:
        'PLO4/PLO5 And NLH Cash: The Most Of The Out-Of-Position 3-Bet Range That May Fold To A 4-Bet (Never Above The Bluff Break-Even)',
    },
    {
      key: 'horse.opponentRecordWindowDays',
      kind: 'integer',
      min: 3,
      max: 120,
      compiledDefault: 3,
      consumer: 'horse_decision',
      source:
        'HorseOwnRecordLongWindow.ts OPPONENT_RECORD_WINDOW_DAYS_DEFAULT (opts.opponentRecordWindowDays): 3 = the 72-hour boot read, no long layer; above 3 the workers write and load the long layer the two default-off own-record long-window options read',
      description:
        "PLO4/PLO5 And NLH Cash: How Many Days Of An Opponent's Own Bet Record The Horses May Keep (3 Is The 72-Hour Boot Read)",
    },
    {
      key: 'horse.opponentRecordHalfLifeDays',
      kind: 'integer',
      min: 1,
      max: 365,
      compiledDefault: 30,
      consumer: 'horse_decision',
      source:
        'HorseOwnRecordLongWindow.ts OPPONENT_RECORD_HALF_LIFE_DAYS_DEFAULT (opts.opponentRecordHalfLifeDays): the age weight 2^(-age / half-life) of a hand in the long layer; read only with the window above 3 days',
      description:
        "PLO4/PLO5 And NLH Cash: The Half-Life In Days Of An Old Hand In An Opponent's Long Record",
    },
    {
      key: 'horse.openerAnswersPriorVersion',
      kind: 'integer',
      min: 1,
      max: 2,
      compiledDefault: 1,
      consumer: 'horse_decision',
      source:
        'HorseOopReraiseRangeHolds.ts OPENER_ANSWERS_PRIOR_VERSION_DEFAULT (opts.openerAnswersPriorVersion; read only by the two default-off OOP re-raise range options): 1 the fitted table 2026-11-24.v1, 2 the indifference prior',
      description:
        "PLO4/PLO5 And NLH Cash: The Prior Of The Opener's Answer To An Out-Of-Position 3-Bet (1 Fitted Table, 2 Indifference Points)",
    },
    {
      key: 'horse.reraisedFlopFoldField',
      kind: 'integer',
      min: 0,
      max: 1,
      compiledDefault: 0,
      consumer: 'horse_decision',
      source:
        'HorseOmahaReraisedFlopFoldPriced.ts OMAHA_RERAISED_FLOP_FOLD_FIELD_DEFAULT (opts.omahaReraisedFlopFoldField; read only while omahaReraisedFlopFoldIsPriced is on): 0 heads-up and multiway, 1 heads-up only',
      description:
        'PLO4/PLO5 Cash: The Field The Re-Raised Flop Fold Price May Act In (0 Heads-Up And Multiway, 1 Heads-Up Only)',
    },
    // ---- Horse stack management (HorseCashStackCeiling.ts): not a decision option, read at the hand boundary ----
    {
      key: 'horse.cashStackCeilingBB',
      kind: 'integer',
      min: 0,
      max: 2_000,
      compiledDefault: 0,
      consumer: 'horse_stack_management',
      source:
        'HorseCashStackCeiling.ts HORSE_CASH_STACK_CEILING_COMPILED_BB (0 is off: no ceiling)',
      description:
        'PLO4/PLO5 Cash: The Stack, In Big Blinds, Above Which A Horse Books Its Win And Leaves (0 = Off)',
    },
    // ---- The Smarter HUD's rollout (services/playerHud/PlayerHudRollout.ts): not a decision option and not pinned
    // to a hand; read from the store's current snapshot by the HUD routes and the HUD recorder only ----
    {
      key: 'playerHud.rollout',
      kind: 'integer',
      min: 0,
      max: 2,
      compiledDefault: 0,
      consumer: 'player_hud_rollout',
      source:
        'PlayerHudRollout.ts PLAYER_HUD_ROLLOUT_COMPILED (0 is off: every /hud route answers 404 before authentication and no hand is recorded)',
      description:
        'The Smarter HUD Rollout Stage (0 = Off, 1 = Beta List Only, 2 = Every Entitled Seated Player)',
    },
    {
      key: 'playerHud.integrityPublish',
      kind: 'integer',
      min: 0,
      max: 1,
      compiledDefault: 0,
      consumer: 'player_hud_integrity_publish',
      source:
        'PublicCountEventSink.ts PLAYER_HUD_INTEGRITY_PUBLISH_COMPILED (0 is off: public-count integrity flags log only and never write anti_cheat_events)',
      description:
        'The Smarter HUD Operator Integrity Event Sink (0 = Off, 1 = Publish Deduplicated Public-Count Review Prompts)',
    },
    // ---- Tournament horse supply follows human demand (services/humanDemandHorseSupply.ts): not a decision option
    // and not pinned to a hand; read from the store's current snapshot each time the fleet decides a registration ----
    {
      key: 'tournamentSupply.satelliteWaitsForHuman',
      kind: 'integer',
      min: 0,
      max: 1,
      compiledDefault: 1,
      consumer: 'tournament_horse_supply',
      source:
        'humanDemandHorseSupply.ts SATELLITE_WAITS_FOR_HUMAN_COMPILED (0 is off: horses fill a scheduled satellite whether or not a person is entered)',
      description:
        'Scheduled Satellites: No Horse Enters Until A Person Is Entered (0 = Off, 1 = On)',
    },
    {
      key: 'tournamentSupply.mttNoHumanFieldScope',
      kind: 'integer',
      min: 0,
      max: 2,
      compiledDefault: 1,
      consumer: 'tournament_horse_supply',
      source:
        'humanDemandHorseSupply.ts MTT_NO_HUMAN_FIELD_SCOPE_COMPILED (0 is off: every MTT gets its normal horse field)',
      description:
        'Ordinary Paid MTTs With No Person Entered Run A Smaller Horse Field (0 = Off, 1 = Events With No Guarantee, 2 = Guaranteed Events Too, Never Below Guarantee Cover)',
    },
    {
      key: 'tournamentSupply.mttNoHumanFieldFraction',
      kind: 'number',
      min: 0.1,
      max: 1,
      compiledDefault: 0.5,
      consumer: 'tournament_horse_supply',
      source:
        'humanDemandHorseSupply.ts MTT_NO_HUMAN_FIELD_FRACTION_COMPILED (1 is the normal field)',
      description:
        'Ordinary Paid MTTs With No Person Entered: The Share Of The Normal Horse Field The Fleet Aims At',
    },
    {
      key: 'tournamentSupply.guaranteedMttWaitsForHuman',
      kind: 'integer',
      min: 0,
      max: 2,
      compiledDefault: 0,
      consumer: 'tournament_horse_supply',
      source:
        'humanDemandHorseSupply.ts GUARANTEED_MTT_WAITS_FOR_HUMAN_COMPILED (0 is off: a guaranteed MTT starts with its horse field whether or not a person is entered)',
      description:
        'Ordinary Guaranteed MTTs With No Person Entered Are Not Dealt (0 = Off, 1 = Cancelled And Refunded At The Start, 2 = Held Open Through Late Registration, Started When A Person Enters, Cancelled And Refunded When It Closes)',
    },
    {
      key: 'tournamentSupply.spinWaitsForHuman',
      kind: 'integer',
      min: 0,
      max: 1,
      compiledDefault: 0,
      consumer: 'tournament_horse_supply',
      source:
        'humanDemandHorseSupply.ts SPIN_WAITS_FOR_HUMAN_COMPILED (0 is off: one horse opens a Spin and the seat-first ladder fills it with horses after its waits)',
      description:
        'Spins: No Horse Is The First To Sit, Every Spin Waits At 0/3 For A Person (0 = Off, 1 = On)',
    },
    // ---- Lightning operator events (lightning/LightningOperatorEvents.ts): read when the change feed has been
    // down for its grace period ----
    {
      key: 'lightning.operatorEventsDatabaseFallback',
      kind: 'integer',
      min: 0,
      max: 1,
      compiledDefault: 0,
      consumer: 'lightning_operator_events',
      source:
        'LightningOperatorEvents.ts OPERATOR_EVENTS_DATABASE_FALLBACK_COMPILED (0 is off: the engine change feed is the only transport for cash_cluster_events)',
      description:
        'Lightning Operator Events: Open A Database Changes Subscription While The Engine Change Feed Is Down (0 = Off, 1 = On, Needs The Cash Cluster Events Table In The Realtime Publication)',
    },
    // ---- Horse adaptive journal retention pace (services/horseAdaptiveJournal/retirementPace.ts): not a decision option
    // and not pinned to a hand; posted by HorseAdaptiveJournalWorker to its worker thread and read once per pass ----
    {
      key: 'horseAdaptiveJournal.minRetirementPassGapMs',
      kind: 'integer',
      min: 1_000,
      max: 3_600_000,
      compiledDefault: 1000,
      consumer: 'horse_adaptive_journal',
      source:
        'retirementPace.ts ADAPTIVE_RETIREMENT_PASS_GAP_COMPILED_MS (1000 = ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS, today: a complete pass is revisited after 1 s)',
      description:
        'Horse Journal Retention: The Least Time Between Two Complete Retirement Passes Over 8-Day-Old Horse-Only Hands, In Milliseconds (Timing Only)',
    },
    // ---- The game scope of the omaha* options (HorseOmahaOptionGameScope.ts): one key per listed option ----
    ...OMAHA_OPTION_GAME_SCOPE_OPTIONS.map((option) => ({
      key: OMAHA_OPTION_GAME_SCOPE_SETTING_PREFIX + option,
      kind: 'integer',
      min: 0,
      max: 5,
      compiledDefault: 0,
      consumer: 'horse_option_game_scope',
      source: `HorseOmahaOptionGameScope.ts (opts.omahaOptionGameScope['${option}']; 0 is no scope)`,
      description: `PLO4/PLO5 Cash: The Game ${option} May Be On In (0 = Both, 4 = PLO4 Only, 5 = PLO5 Only)`,
    })),
    // ---- The declared list of omahaBlanketRowsOffInPlo45Cash (HorseOmahaBlanketRowsOffInPlo45Cash.ts): one key per
    // registry member; read only while that switch is on and only in a PLO4/PLO5 cash decision ----
    ...OMAHA_BLANKET_ROWS_OFF_REGISTRY.map((option) => ({
      key: OMAHA_BLANKET_ROW_OFF_SETTING_PREFIX + option,
      kind: 'integer',
      min: 0,
      max: 1,
      compiledDefault: 0,
      consumer: 'horse_blanket_rows_off',
      source: `HorseOmahaBlanketRowsOffInPlo45Cash.ts (opts.omahaBlanketRowsOffList includes '${option}'; 0 is not listed)`,
      description: `PLO4/PLO5 Cash Only: Blanket Row ${option} Off While The Blanket Rows Off List Switch Is On (0 = No, 1 = Off)`,
    })),
    // ---- The games vpipFloorLimpOnlyTenHandWindow may act in (HorseVpipFloorTenHandWindowGames.ts): one key per
    // variant; none set = the option as published, any set = only the listed games ----
    ...VPIP_FLOOR_TEN_HAND_WINDOW_GAMES.map((game) => ({
      key: VPIP_FLOOR_TEN_HAND_WINDOW_GAME_SETTING_PREFIX + game,
      kind: 'integer',
      min: 0,
      max: 1,
      compiledDefault: 0,
      consumer: 'horse_ten_hand_window_games',
      source: `HorseVpipFloorTenHandWindowGames.ts (opts.vpipFloorLimpOnlyTenHandWindowGames includes '${game}'; 0 is not listed)`,
      description: `Cash Tables Judged At Ten Hands: The Ten-Hand Window Switch Acts In ${game} (0 = Not Listed, 1 = Listed; None Listed = Every Game)`,
    })),
  ].map((spec) => Object.freeze(spec as RuntimeSettingSpec))
);

export type RuntimeSettingValues = Readonly<Record<string, number>>;

const BY_KEY = new Map(RUNTIME_SETTINGS_REGISTRY.map((spec) => [spec.key, spec]));

export function runtimeSettingSpec(key: string): RuntimeSettingSpec | undefined {
  return BY_KEY.get(key);
}

/** The compiled defaults, key -> value, in registry order. */
export function compiledRuntimeSettingValues(): RuntimeSettingValues {
  return Object.freeze(
    Object.fromEntries(RUNTIME_SETTINGS_REGISTRY.map((spec) => [spec.key, spec.compiledDefault]))
  );
}

/**
 * Rules that span two keys. Each returns a refusal reason or null. A published version that breaks one is refused
 * whole, like an out-of-range value.
 */
export const RUNTIME_SETTINGS_CROSS_RULES: readonly ((v: RuntimeSettingValues) => string | null)[] =
  Object.freeze([
    (v) =>
      v['lightning.fastFoldFloorMs']! < v['lightning.fastFoldMaxMs']!
        ? null
        : 'lightning.fastFoldFloorMs must be below lightning.fastFoldMaxMs',
    (v) =>
      v['lightning.fastFoldTempoMin']! <= v['lightning.fastFoldTempoMax']!
        ? null
        : 'lightning.fastFoldTempoMin must not exceed lightning.fastFoldTempoMax',
    // an option's game scope is 0 (both), 4 (PLO4 only) or 5 (PLO5 only): nothing else is a game
    (v) => {
      for (const option of OMAHA_OPTION_GAME_SCOPE_OPTIONS) {
        const key = OMAHA_OPTION_GAME_SCOPE_SETTING_PREFIX + option;
        const value = v[key];
        if (value !== 0 && value !== 4 && value !== 5) return `${key} must be 0, 4 or 5`;
      }
      return null;
    },
  ]);
