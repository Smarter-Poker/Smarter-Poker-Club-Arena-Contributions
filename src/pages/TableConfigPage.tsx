/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * TABLE CONFIGURATION PAGE
 * ═══════════════════════════════════════════════════════════════════════════════
 * Three tabs. Regular renders the New Cash Game flow
 * (components/cash/CashGameCreateFlow, Operation Table Stakes Slice 1,
 * 2026-09-04): the database resolves the ruleset and writes the game, this
 * page writes nothing for cash. SNG and MTT are the tournament form: name,
 * template load/save, the tournament controls, and Save / Start, both of which
 * create the tournament through TournamentService (the engine starts it).
 *
 * The cash fields still present in TableConfig / DEFAULT_CONFIG exist so a
 * saved table_templates row from before Slice 1 still restores without a
 * type error; nothing on this page writes them anywhere.
 */

import { useState, useEffect, useMemo, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { supabase, getAuthUser } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import { useVisibleRead } from '../hooks/useVisibleRead';
import { useUserStore } from '../stores/useUserStore';
import { useToast } from '../components/common/Toast';
import { resolveClubUUID } from '../utils/clubIdResolver';
import { reportError } from '../utils/errorReporter';
import { RAKE_INHERIT } from '../config/RakeConfig';
import {
  restoreTemplateConfig,
  defaultTableName,
  templateFitsGame,
} from '../lib/tableTemplateRestore';
import { maxSeatsForVariant, maxSeatsTheDeckAllows } from '../config/tableSeating';

import { tournamentService } from '../services/TournamentService';
import {
  buildTournamentConfig,
  entryRulesForDraft,
  mttEntryWindowProblem,
  prizeStyleForDraft,
  MTT_ENTRY_RULES,
  MTT_PRIZE_STYLES,
  type MttEntryRules,
  type MttPrizeStyle,
} from '../lib/tournamentFromTableConfig';
import {
  clockLabel12,
  isCompleteLocalStart,
  joinLocalStart,
  quarterHourOptions,
  splitLocalStart,
  upcomingDateOptions,
} from '../lib/quarterHourStartSelect';
import {
  DAYS_OF_MONTH,
  REPEAT_CHOICES,
  clampDayOfMonth,
  recurrenceForSave,
  repeatChoiceFor,
  shortMonthHint,
  type RecurrenceCadence,
  type RepeatChoice,
} from '../lib/tableConfigRecurrence';
import { TOURNAMENT_CREATE_ERRORS } from '../lib/tournamentCreationRules';
import {
  canRunAsTournament as gameTypeCanRunAsTournament,
  canRunAsSpin as gameTypeCanRunAsSpin,
} from '../config/tournamentVariants';
import { gameCreationDeniedMessage, type GameCreationAccess } from '../lib/gameCreationAccess';
import { fetchGameCreationAccess } from '../services/GameAccessService';
import { tournamentScheduleService } from '../services/TournamentScheduleService';
import {
  PLAYER_HUD_TOURNAMENT_SWITCH_LABEL,
  PLAYER_HUD_OWNER_NOTICE,
  setPlayerHudTableSwitch,
} from '../services/PlayerHudTableSwitchService';
import WeeklyScheduleEditor, {
  validateWeeklySchedule,
} from '../components/tournament/WeeklyScheduleEditor';
import { scheduleWriteTimeZone } from '../utils/scheduleTimeZone';
import { HelpPopover } from '../components/common/HelpPopover';
import { Toggle, Slider, NumberField } from '../components/table-config/controls';
import DayScheduleEditor from '../components/tournament/DayScheduleEditor';
import { usePlatformCapability } from '../hooks/usePlatformCapability';
import {
  sealStagePlan,
  verifySealedStagePlan,
  stageRefusalMessage,
} from '../services/TournamentStageService';
import {
  MULTI_DAY_CAPABILITY,
  buildStagePlan,
  defaultStagePlanDraft,
  type StagePlanDraft,
} from '../utils/multiDaySchedule';
import {
  createdStageIntentKey,
  readCreatedStageIntent,
  retainCreatedStageIntent,
  clearCreatedStageIntent,
  type CreatedTournamentStageIntent,
} from '../utils/createdTournamentStageIntent';
import CashGameCreateFlow from '../components/cash/CashGameCreateFlow';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import '../components/ops/ArenaOps.css';
import './TableConfigPage.css';
import { MttCreationStructurePreview } from '../components/tournament/MttCreationStructurePreview';
import { MttPayoutDepthOptions } from '../components/tournament/MttPayoutDepthOptions';
import { MttCreationProfileSelect } from '../components/tournament/MttCreationProfileSelect';
import {
  FREE_BUY_ADDON_COST,
  FREE_BUY_HELPER,
  FREE_BUY_LABEL,
  FREE_BUY_REBUY_COST,
  isFreeBuyEvent,
} from '../utils/freeBuy';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════
type GameMode = 'regular' | 'sng' | 'mtt';

type RunItMode = 'none' | 'player_choice' | 'mandatory_twice' | 'mandatory_three';
type BlindStructure = 'slow' | 'standard' | 'turbo' | 'hyper_turbo';
type PayoutStructure = 'payout1' | 'payout2' | 'payout3' | 'payout20' | 'winner_take_all';

interface TableTemplate {
  id: string;
  name: string;
  game_type: string;
  game_mode: string;
  config: TableConfig;
}

// SNG Player Count Options (2=Heads-Up, 3=Spins, 9=Single Table, then multi-table)
const SNG_PLAYER_OPTIONS = [
  { value: 2, label: '2 Players (Heads-Up)', isSpins: false, tables: 1 },
  { value: 3, label: '3 Players (Spins)', isSpins: true, tables: 1 },
  { value: 9, label: '9 Players (Single Table)', isSpins: false, tables: 1 },
  { value: 18, label: '18 Players (2 Tables)', isSpins: false, tables: 2 },
  { value: 27, label: '27 Players (3 Tables)', isSpins: false, tables: 3 },
  { value: 36, label: '36 Players (4 Tables)', isSpins: false, tables: 4 },
  { value: 45, label: '45 Players (5 Tables)', isSpins: false, tables: 5 },
  { value: 54, label: '54 Players (6 Tables)', isSpins: false, tables: 6 },
  { value: 63, label: '63 Players (7 Tables)', isSpins: false, tables: 7 },
  { value: 72, label: '72 Players (8 Tables)', isSpins: false, tables: 8 },
  { value: 81, label: '81 Players (9 Tables)', isSpins: false, tables: 9 },
  { value: 90, label: '90 Players (10 Tables)', isSpins: false, tables: 10 },
  { value: 99, label: '99 Players (11 Tables)', isSpins: false, tables: 11 },
];

interface TableConfig {
  // Basic
  name: string;
  gameMode: GameMode;

  // Basic Settings (toggles)
  isPrivate: boolean;
  isVipOnly: boolean;
  isAnonymous: boolean;
  banChat: boolean;
  labelAsNew: boolean;
  isFeatured: boolean;
  hideClubName: boolean;

  // Game Variants (toggles)
  //
  // 2026-08-27: `tripleBoard` was removed. It wrote tables.triple_board, a
  // column with ZERO readers anywhere — engine, SQL, lobby. A host who turned
  // it on was promised a three-board game and dealt an ordinary one. Same
  // treatment as the seven dead security switches (2026-08-19): the column
  // stays so nothing is lost, the switch goes until the feature exists.
  bombPotEnabled: boolean;
  // The two numbers that make Bomb Pot real. The engine fires a bomb pot
  // every `bomb_pot_frequency` hands with `bomb_pot_ante_multiplier` x BB
  // antes; until 2026-08-27 both were hard-coded (10 / 2) and the host had
  // no say.
  bombPotFrequency: number;
  bombPotAnteBB: number;
  // BOMB POT STANDARDIZATION 2026-08-27 (Dan's spec §3): the trigger schedule
  // and board count are the host's now. every_n_hands keeps the legacy
  // frequency slider; timed uses the interval; bomb_pot_only makes every hand
  // a bomb. Boards 1-3 supersede the old double-board boolean (still written
  // for old readers). minPlayers holds a due bomb pending below the floor.
  bombPotTriggerMode: 'every_n_hands' | 'once_per_orbit' | 'timed' | 'bomb_pot_only';
  bombPotIntervalMinutes: number;
  bombPotBoards: number;
  bombPotMinPlayers: number;
  /** FIXED ante mode (spec §3): exact chip amount; 0 = use the BB multiple. */
  bombPotAnteFixed: number;
  /** VARIANT OVERRIDE (spec §10.1): '' = same as table, else nlh/plo4/plo5/plo6. */
  bombPotVariant: '' | 'nlh' | 'plo4' | 'plo5' | 'plo6';
  /** ANNOUNCE WINDOW (spec §3): minutes before a timed bomb the clock appears; 0 = always. */
  bombPotAnnounceMinutes: number;
  /** SEPARATE BOMB BUTTON (spec §5.3): bomb hands rotate their own button. */
  bombPotSeparateButton: boolean;
  pineappleHoldem: boolean;
  sevenDeuceEnabled: boolean;
  sevenDeuceAmountBB: number;
  nitGame: boolean;
  capEnabled: boolean;
  capBB: number;

  // Table Parameters (sliders)
  maxPlayers: number;
  actionTimeSeconds: number;
  smallBlind: number;
  bigBlind: number;
  minBuyInBB: number;
  maxBuyInBB: number;
  anteBB: number;
  careerPercentMin: number;
  maintainPercentMin: number;
  maintainHands: number;
  autoStartPlayers: number;
  // 2026-08-27: `gameLengthHours` and `calltimeEnabled` removed — both wrote
  // columns (game_length_hours, calltime_enabled) with zero readers anywhere.
  // A "12 hour" table ran forever; a Calltime shot clock never ticked.
  // Columns stay; the switches return in the commit that implements them.

  // Time & Auto Settings (toggles)
  autoExtension: boolean;
  // NOT DEAD, despite looking it from a TypeScript grep (2026-08-31). Both
  // are read by fn_table_lifecycle_pass — SQL, verified against the live
  // function, not a migration file. auto_restart reopens a host's closed
  // table the way the fleet reopens its own; auto_create_table is the
  // overflow spawn extended to a host's table. See
  // tests/unit/tableLifecycleSwitches.test.ts, which pins exactly this.
  autoRestart: boolean;
  autoCreateTable: boolean;
  autoUtgStraddle: boolean;
  voluntaryStraddle: boolean;
  insuranceEnabled: boolean;

  // Run It Multi-Times
  runItMode: RunItMode;

  // Rake Settings
  rakePercent: number;
  rakeCapBB: number;

  // SNG/MTT Specific
  buyIn: number;
  customBuyIn: boolean;
  blindStructure: BlindStructure;
  payoutStructure: PayoutStructure;
  startingChips: number;
  sngPlayerCount: number;
  isSpins: boolean;
  blindsUpMinutes: number;
  nextStepSatellite: boolean;

  // MTT Specific
  shortDescription: string;
  acceleratedMtt: boolean;
  allInOrFold: boolean;
  customRebuyReentryCost: boolean;
  numberOfRebuysReentries: number;
  addOnMultiplier: number;
  customAddOn: boolean;
  addOnBreakLengthMinutes: number;
  koBounty: boolean;
  /* The two axes of an MTT (2026-09-20): how a player may come back, and how
     the prize money is shaped. Separate controls, separate fields; changing
     one never touches the other. `koBounty` is kept in step with prizeStyle
     only so a template saved today still reads correctly to older code. */
  entryRules: MttEntryRules;
  prizeStyle: MttPrizeStyle;
  gtdPrizePool: boolean;
  finalTableDeal: boolean;
  bigBlindAnte: boolean;
  authorizedToRegister: boolean;
  lateRegistrationLevel: number;
  earlyBirdRegistration: boolean;
  bubbleProtection: boolean;
  featuredTournament: boolean;
  minPlayers: number;
  multiDayMtt: boolean;
  saveStartTime: boolean;
  startTime: string;
  restartTournamentEvery: boolean;
  tournamentSchedule: boolean;
  synchronizedBreaks: boolean;

  // PokerBros parity (2026-08-22): the value halves of toggles that used to
  // exist without their number, plus the weekly recurrence for the
  // Tournament Schedule toggle above.
  tableSize: number;
  rebuyReentryCost: number;
  customAddOnCost: number;
  gtdPrizeAmount: number;
  earlyBirdChips: number;
  totalDays: number;
  restartEveryMinutes: number;
  satelliteTargetId: string;
  satelliteSeats: number;
  scheduleDays: number[];
  scheduleTimes: string[];
  scheduleMode: 'times' | 'interval';
  scheduleIntervalMinutes: number;
  /* 2026-09-20: the Repeat control. `tournamentSchedule` above is still the
     on/off half (older templates carry only that, and mean weekly). */
  scheduleCadence: RecurrenceCadence;
  scheduleDayOfMonth: number;

  // Security Settings
  //
  // 2026-08-19: seven switches were removed from here — Same Agent Downline
  // Limit, Buy-in Authorization, Restrict Device, Restrict Observers, GPS
  // Restriction, PC Emulator Restriction and Photo Rotation Verification.
  // Every one of them wrote a `tables` column that NOTHING reads, and the four
  // that sound like real protections have no data behind them at all:
  // user_devices and geofence_visits are both empty, and there is no emulator
  // detection or photo verification anywhere in the codebase. A switch labelled
  // "GPS Restriction" that an owner turns on and believes in is worse than no
  // switch. The columns are left in place so nothing is lost.
  //
  // ipRestriction is the one that CAN be honoured — the engine already has each
  // player's IP at connect — so it stays.
  ipRestriction: boolean;
}

// 2026-08-23: these keys are the route's :gameType, which is the same string as
// the variant id in CreateTablePage.GAME_TYPES. Four entries here keyed ids that
// screen has never emitted — `shortdeck` (it sends `short_deck`), `plo`, `flo`,
// `mixed` — so every PLO, Pineapple and Short Deck config page fell through to
// the nlh default at `gameInfo` and titled itself "NLH". Keyed correctly now,
// with the two limit games added. Anything genuinely unknown still falls back.
const GAME_TYPE_LABELS: Record<string, { name: string; color: string }> = {
  nlh: { name: 'NLH', color: '#dc2626' },
  plo4: { name: 'PLO4', color: '#7c3aed' },
  plo5: { name: 'PLO5', color: '#7c3aed' },
  plo6: { name: 'PLO6', color: '#7c3aed' },
  plo8: { name: 'PLO8', color: '#7c3aed' },
  pineapple: { name: 'CRAZY PINEAPPLE', color: '#f59e0b' },
  short_deck: { name: '6+', color: '#0d9488' },
  // Green, matching the limit cards on the create-table screen.
  flh: { name: 'FLH', color: '#059669' },
  flo8: { name: 'FLO8', color: '#0d9488' },
};

// ═══════════════════════════════════════════════════════════════════════════════
// DEFAULT CONFIG
// ═══════════════════════════════════════════════════════════════════════════════
const DEFAULT_CONFIG: TableConfig = {
  name: '',
  gameMode: 'regular',

  // Basic Settings
  isPrivate: false,
  isVipOnly: false,
  isAnonymous: false,
  banChat: false,
  labelAsNew: false,
  isFeatured: false,
  hideClubName: false,

  // Game Variants
  bombPotEnabled: false,
  bombPotTriggerMode: 'every_n_hands',
  bombPotIntervalMinutes: 30,
  bombPotBoards: 2,
  bombPotMinPlayers: 3,
  bombPotAnteFixed: 0,
  bombPotVariant: '',
  bombPotAnnounceMinutes: 0,
  bombPotSeparateButton: false,
  // Bible V8 section 4.22 defaults, previously hard-coded in buildTableData.
  bombPotFrequency: 10,
  bombPotAnteBB: 2,
  pineappleHoldem: false,
  sevenDeuceEnabled: false,
  sevenDeuceAmountBB: 2,
  nitGame: false,
  capEnabled: false,
  // 50 BB is the middle of the range cap games actually run at. The AMOUNT is
  // what makes the Cap toggle real: the engine caps on cap_bb (see
  // ServerTableEngineTurns), and until 2026-08-27 this page never wrote it, so
  // the switch was decorative.
  capBB: 50,

  // Table Parameters
  maxPlayers: 9,
  actionTimeSeconds: 15,
  smallBlind: 0.05,
  bigBlind: 0.1,
  /* Dan 2026-11-08: every cash minimum is exactly 50 BB. */
  minBuyInBB: 50,
  /* Dan 2026-08-28: cash buy-ins are 40BB-200BB across the platform (the
     fleet, the horse launcher and the create-table API all write bb*40 /
     bb*200). This default was 100BB, so every table a club owner created
     through this page was born capped at half the platform ceiling. */
  maxBuyInBB: 200,
  anteBB: 0,
  careerPercentMin: 0,
  maintainPercentMin: 0,
  maintainHands: 10,
  autoStartPlayers: 2,

  // Time & Auto Settings
  autoExtension: false,
  autoRestart: false,
  autoCreateTable: false,
  autoUtgStraddle: false,
  voluntaryStraddle: false,
  insuranceEnabled: false,

  /* Run It Multi-Times.
     DEFAULT IS player_choice, NOT none (2026-08-31 audit). While the radio
     was inert (see buildTableData) 'none' was a label with no effect: every
     table created here offered run-it-twice, and the engine treats 'none'
     and 'player_choice' identically anyway - RunItTwiceEngine.mandatoryRuns
     returns 0 for both, meaning "the players decide". Now that the control
     genuinely writes the booleans, leaving the default at 'none' would have
     silently switched run-it-twice OFF for every newly created table across
     the platform. player_choice is what these tables have always actually
     done, so this keeps live behaviour identical and makes "None" mean it. */
  runItMode: 'player_choice',

  // Rake Settings (default 10% with 3BB cap)
  // -1 = inherit: use the club default, then the published rake schedule.
  // These used to default to 10 / 3 and were written to columns the engine
  // never read. Now that it does read them, a literal 3 BB cap would REPLACE
  // the schedule cap ($5 at 1/2, $15 at 10/25) on every table created here.
  rakePercent: RAKE_INHERIT,
  rakeCapBB: RAKE_INHERIT,

  // SNG/MTT Specific
  buyIn: 100,
  customBuyIn: false,
  blindStructure: 'standard',
  payoutStructure: 'payout3',
  startingChips: 1000,
  blindsUpMinutes: 10,
  sngPlayerCount: 9,
  isSpins: false,
  nextStepSatellite: false,

  // MTT Specific
  shortDescription: '',
  acceleratedMtt: false,
  allInOrFold: false,
  customRebuyReentryCost: false,
  numberOfRebuysReentries: 3,
  addOnMultiplier: 1.0,
  customAddOn: false,
  addOnBreakLengthMinutes: 1,
  koBounty: false,
  // Rebuy, because the rebuy count below has always defaulted to 3.
  entryRules: 'rebuy',
  prizeStyle: 'regular',
  gtdPrizePool: false,
  finalTableDeal: false,
  bigBlindAnte: false,
  authorizedToRegister: false,
  lateRegistrationLevel: 6,
  earlyBirdRegistration: false,
  bubbleProtection: false,
  featuredTournament: false,
  minPlayers: 3,
  multiDayMtt: false,
  saveStartTime: false,
  startTime: '',
  restartTournamentEvery: false,
  tournamentSchedule: false,
  synchronizedBreaks: true,

  // PokerBros parity (2026-08-22)
  tableSize: 9,
  rebuyReentryCost: 0,
  customAddOnCost: 0,
  gtdPrizeAmount: 0,
  earlyBirdChips: 0,
  totalDays: 2,
  restartEveryMinutes: 60,
  satelliteTargetId: '',
  satelliteSeats: 1,
  scheduleDays: [],
  scheduleTimes: ['18:00'],
  scheduleMode: 'times',
  scheduleIntervalMinutes: 60,
  scheduleCadence: 'weekly',
  scheduleDayOfMonth: 1,

  // Security Settings.
  // OFF by default. The column default was `true`, so all 56,053 existing
  // tables carry ip_restriction = true — not because anyone chose it, but
  // because the switch never meant anything. Enforcement is opt-in: an owner
  // turns it on deliberately.
  ipRestriction: false,
};

// ═══════════════════════════════════════════════════════════════════════════════
// RENDER HELPERS (hoisted to module scope — they only use props, so defining them
// inside the component would create new component types every render and remount
// every <Toggle>/<Slider>, breaking slider drags mid-gesture)
// ═══════════════════════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT
// ═══════════════════════════════════════════════════════════════════════════════
/**
 * Where the operator goes when this form is finished with. In route mode the
 * page navigates to the host club; embedded inside Table Management (a club's
 * or a union's) the host page owns the URL and decides instead.
 */
export type TableConfigExit = 'denied' | 'saved' | 'tournament_created';

export interface TableConfigPageProps {
  /**
   * EMBEDDED MODE (2026-09-04). Table Management mounts this form on its own
   * page with the host club fixed by the page, not the URL. From the union
   * console the host is the union's own club row, so `clubIdOverride` is a
   * UUID and the URL stays at /unions/<union>/table-management. Before this,
   * the only way to reach the form was /clubs/<host>/create-table/<variant>,
   * which threw a union operator out of the union and onto a member club.
   */
  clubIdOverride?: string;
  gameTypeOverride?: string;
  /** Embedded hosts receive every exit instead of a club navigation. */
  onExit?: (exit: TableConfigExit) => void;
  /** The parent Table Management console already owns the painted chassis. */
  embedded?: boolean;
  /** The standalone route's GameCreationGuard already proved club authority. */
  accessPrevalidated?: boolean;
}

const PREVALIDATED_STANDALONE_ACCESS: GameCreationAccess = {
  allowed: true,
  unionId: null,
  reason: 'ok',
};

export default function TableConfigPage({
  clubIdOverride,
  gameTypeOverride,
  onExit,
  embedded = false,
  accessPrevalidated = false,
}: TableConfigPageProps = {}) {
  const params = useParams<{ clubId: string; gameType: string }>();
  const clubId = clubIdOverride || params.clubId;
  const gameType = gameTypeOverride || params.gameType;
  const navigate = useNavigate();
  const toast = useToast();

  const [config, setConfig] = useState<TableConfig>({ ...DEFAULT_CONFIG });
  /* MULTI-DAY MTT (design R5). The switch exists only while the platform
     registry says tournament.multi_day.single_flight is available; the Day
     Schedule is sealed through fn_operator_seal_stage_plan right after the
     tournament is created. The badge columns (is_multi_day, total_days) are
     never written from here: buildTournamentConfig still refuses them and the
     database guard stays the gate until R6. */
  const multiDayGate = usePlatformCapability(MULTI_DAY_CAPABILITY);
  const [stagePlan, setStagePlan] = useState<StagePlanDraft>(defaultStagePlanDraft);
  /* FREEROLLS ARE FREE BUY (Dan 2026-09-02): a 0 buy-in MTT. Spins and SNGs
     never qualify, whatever the buy-in field says. */
  const isFreeBuy = isFreeBuyEvent({
    buyIn: config.buyIn,
    type: config.gameMode === 'mtt' ? 'mtt' : config.gameMode === 'sng' ? 'sng' : 'cash',
    tournamentType: config.gameMode === 'mtt' ? 'MTT' : config.gameMode === 'sng' ? 'SNG' : 'CASH',
  });
  /* What WE last auto-generated for the name. Anything else in the field was
     typed by the owner and is never overwritten. */
  const autoNameRef = useRef<string>('');
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState(false);
  // A failed one-off does not undo the schedule already accepted for this form.
  const scheduleScope = useMemo(() => ({ clubId }), [clubId]);
  const savedSchedule = useRef<{ scope: object; id: string } | null>(null);
  const templateUserId = useUserStore((state) => state.user?.id);
  const templateScope = JSON.stringify([clubId, templateUserId]);
  const templateScopeRef = useRef(templateScope);
  templateScopeRef.current = templateScope;
  const templateRevision = useRef(0);
  const createdStageIntent = useRef<{ key: string; value: CreatedTournamentStageIntent } | null>(
    null
  );
  const stageCreateInFlight = useRef(new Map<string, symbol>());
  const stageCreateGeneration = useRef(0);
  const stageCreateMounted = useRef(true);
  useEffect(() => {
    stageCreateMounted.current = true;
    stageCreateGeneration.current += 1;
    setStarting(false);
    return () => {
      stageCreateMounted.current = false;
      stageCreateGeneration.current += 1;
    };
  }, [templateScope]);
  const [templates, setTemplates] = useState<TableTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [hudAllowed, setHudAllowed] = useState(true);
  /* Preserve an old template selection visibly until its creator chooses
     the current fifteen-percent MTT rule (owner October 29). */
  const [savedPayoutChoice, setSavedPayoutChoice] = useState<string | undefined>(undefined);
  // Next Step (Satellite): upcoming non-satellite tournaments in this club
  // that a satellite here can feed seats into.
  const [satelliteTargets, setSatelliteTargets] = useState<{ id: string; name: string }[]>([]);

  // PERMISSION GATE: who is allowed to build a game for this club.
  //
  // The same builder is reached from a standalone club or from the union
  // console. fn_game_creation_access distinguishes an authorized union
  // operator from the member club's own staff.
  const [access, setAccess] = useState<GameCreationAccess | null>(() =>
    accessPrevalidated ? PREVALIDATED_STANDALONE_ACCESS : null
  );
  const checkingAccess = access === null;
  const canBuildHere = access?.allowed === true;

  // ── CRITICAL: Reset per-club state when navigating between clubs ──
  useEffect(() => {
    setSaving(false);
    setStarting(false);
    setSelectedTemplateId('');
    setSavingTemplate(false);
    setHudAllowed(true);
    setAccess(accessPrevalidated ? PREVALIDATED_STANDALONE_ACCESS : null);
  }, [clubId, accessPrevalidated]);

  useEffect(() => {
    // The standalone route is already fail-closed behind GameCreationGuard.
    // Repeating the same caller-bound RPC here briefly remounted an authorized
    // form in a second "checking" state and could strand its first catalog
    // read behind a duplicate request. Embedded hosts still require this page
    // to perform its own authoritative check.
    if (accessPrevalidated) {
      setAccess(PREVALIDATED_STANDALONE_ACCESS);
      return;
    }
    if (!clubId) {
      setAccess({ allowed: false, unionId: null, reason: 'unknown_club' });
      return;
    }
    let isMounted = true;
    (async () => {
      let result: GameCreationAccess;
      try {
        const resolvedId = await resolveClubUUID(clubId);
        result = await fetchGameCreationAccess(resolvedId);
      } catch (e) {
        // Fail closed: the database would refuse the insert anyway, and a
        // wrong "yes" here means filling in the whole form for nothing.
        reportError(e, 'TableConfigPage.gameCreationAccess');
        result = { allowed: false, unionId: null, reason: 'check_failed' };
      }
      if (!isMounted) return;
      setAccess(result);
      if (!result.allowed) {
        toast.error(gameCreationDeniedMessage(result));
        if (onExit) onExit('denied');
        else navigate(`/clubs/${clubId}`);
      }
    })();
    return () => {
      isMounted = false;
    };
  }, [clubId, accessPrevalidated]);

  const gameInfo = GAME_TYPE_LABELS[gameType || 'nlh'] || GAME_TYPE_LABELS.nlh;

  /**
   * SEAT LAW (Dan 2026-08-19, src/config/tableSeating.ts). The Table Size
   * slider used to offer 2..10 for EVERY variant, and this page is the only
   * live cash-table creation path. A 10-max PLO5/PLO6/PLO8 table overdraws
   * the deck and the server engine's PokerEngine.deal() throws
   * 'Not enough cards in deck' mid-hand. The cap is per variant: plo6 6,
   * plo5 7, plo4/plo8/flo8 8, everything else 9.
   */
  const seatCap = maxSeatsForVariant(gameType || 'nlh');

  // Tournaments are exempt from the cash law (see the tableSeating header)
  // but NOT from the deck: a 10-seat PLO6 SNG cannot physically be dealt.
  const sngSeatCap = Math.min(10, maxSeatsTheDeckAllows(gameType || 'nlh'));

  // Declared beside the seat caps because loadTemplate needs all three.
  const canRunAsTournament = gameTypeCanRunAsTournament(gameType);

  // If the route's variant changes under the mounted form (or a template
  // loaded an over-cap value), snap the seat counts down to the new caps.
  // Never up: the caps are ceilings, not targets.
  useEffect(() => {
    setConfig((c) =>
      c.maxPlayers > seatCap || c.tableSize > sngSeatCap
        ? {
            ...c,
            maxPlayers: Math.min(c.maxPlayers, seatCap),
            tableSize: Math.min(c.tableSize, sngSeatCap),
          }
        : c
    );
  }, [seatCap, sngSeatCap]);

  // table_templates has no WAL publication. Catalog reads belong to the
  // visible tournament form; they never rewrite the operator's draft.
  const refreshTemplates = useVisibleRead<{ rows: TableTemplate[]; revision: number }>({
    scopeKey: templateScope,
    enabled: Boolean(clubId) && canBuildHere && config.gameMode !== 'regular',
    intervalMs: 60_000,
    onReset: () => {
      templateRevision.current += 1;
      setTemplates([]);
      setSavingTemplate(false);
    },
    read: async (signal) => {
      const revision = templateRevision.current;
      const resolvedId = await resolveClubUUID(clubId!);
      signal.throwIfAborted();
      if (!resolvedId) throw new Error('Club could not be resolved');
      const { data, error } = await supabase
        .from('table_templates')
        .select('id, name, game_type, game_mode, config, club_id, is_deleted, created_at')
        .eq('club_id', resolvedId)
        .eq('is_deleted', false)
        .order('created_at', { ascending: false })
        .abortSignal(signal);
      if (error) throw error;
      return { rows: data || [], revision };
    },
    onData: ({ rows, revision }) => {
      // A confirmed local save outranks any older read already in flight.
      if (revision === templateRevision.current) setTemplates(rows);
    },
    onError: (error) => {
      reportError(error, 'TableConfigPage.Failed_to_fetch_templates');
      toast.error('Could Not Refresh Templates. Reopen This View To Retry.');
    },
  });

  // ── Next Step (Satellite): load candidate target tournaments once the
  // toggle is on, mirroring CreateTournamentModal's satellite picker. ──
  useEffect(() => {
    if (!config.nextStepSatellite || config.gameMode !== 'mtt' || !clubId) return;
    let alive = true;
    (async () => {
      try {
        const resolved = await resolveClubUUID(clubId);
        const { data } = await supabase
          .from('tournaments')
          .select('id, name, tournament_type, status, start_time')
          .eq('club_id', resolved)
          .neq('tournament_type', 'satellite')
          .in('status', ['REGISTERING', 'ANNOUNCED'])
          .order('start_time', { ascending: true })
          .limit(50);
        if (alive) {
          setSatelliteTargets(
            ((data as Array<{ id: string; name: string }> | null) || []).map((t) => ({
              id: t.id,
              name: t.name,
            }))
          );
        }
      } catch (e) {
        reportError(e, 'TableConfigPage.loadSatelliteTargets');
      }
    })();
    return () => {
      alive = false;
    };
  }, [config.nextStepSatellite, config.gameMode, clubId]);

  // ── "Save the Start Time": prefill the last saved start time for this club
  // (localStorage — see the comment on the toggle) when it is still in the
  // future. ──
  useEffect(() => {
    if (!clubId) return;
    try {
      const saved = localStorage.getItem(`ca_saved_start_time_${clubId}`);
      if (saved && new Date(saved).getTime() > Date.now()) {
        setConfig((prev) =>
          prev.startTime ? prev : { ...prev, startTime: saved, saveStartTime: true }
        );
      }
    } catch {
      /* storage unavailable — the picker still works */
    }
  }, [clubId]);

  // Generate the default table name, and KEEP IT TRACKING THE BLINDS.
  //
  // Limit games are named "Fixed Limit Holdem 1/2" by their blinds (owner ruling,
  // November 14, 2026). defaultTableName() defers to stakesLabel(), the one
  // place that decides, so the table name, the stakes column and the lobby row
  // all agree.
  //
  // 2026-08-31 audit: the dependency array was [gameInfo.name] and the write
  // was guarded by `prev.name ||`, so the name was decided once at mount and
  // never again. Accept the default, then drag the blinds to 10/25, and you
  // created a table NAMED "NLH 0.05/0.1" PLAYING 10/25 — tables.name flatly
  // disagreeing with tables.stakes. A name the OWNER typed is still never
  // touched: autoNameRef records what we last generated, and only that exact
  // string is replaced.
  useEffect(() => {
    const generated = defaultTableName(gameInfo.name, config.smallBlind, config.bigBlind, gameType);
    if (config.name && config.name !== autoNameRef.current) return;
    autoNameRef.current = generated;
    if (config.name === generated) return;
    setConfig((prev) => ({ ...prev, name: generated }));
  }, [gameInfo.name, gameType, config.smallBlind, config.bigBlind, config.name]);

  const updateConfig = <K extends keyof TableConfig>(key: K, value: TableConfig[K]) => {
    setConfig((prev) => ({ ...prev, [key]: value }));
  };

  /**
   * Load a template's config into the form.
   *
   * 2026-08-31 audit. This used to be one line —
   * `setConfig({ ...DEFAULT_CONFIG, ...template.config, name: '' })` — and it
   * left the form describing a table the owner was NOT about to create: no
   * name (so Save and Start both bailed straight after the success toast), a
   * game mode the variant may not support, a blinds slider still pointing at
   * whatever it pointed at before, and a seat count the write would silently
   * clamp. restoreTemplateConfig() is that whole decision as a pure function,
   * pinned by tests/unit/templateLoadRestoresAConsistentForm.test.ts.
   */
  const loadTemplate = (templateId: string) => {
    if (!templateId) {
      setSelectedTemplateId('');
      setSavedPayoutChoice(undefined);
      return;
    }
    const template = templates.find((t) => t.id === templateId);
    if (!template) return;

    const restored = restoreTemplateConfig<TableConfig>({
      defaults: DEFAULT_CONFIG,
      templateConfig: template.config,
      templateGameType: template.game_type,
      routeGameType: gameType,
      gameLabel: gameInfo.name,
      seatCap,
      sngSeatCap,
      canRunAsTournament,
    });

    if (!restored.ok) {
      toast.error(restored.reason);
      setSelectedTemplateId('');
      return;
    }

    /* A template saved before 2026-09-20 has no Entry Rules or Prize Style.
       Read them from what it DID save (its rebuy count and its KO Bounty
       switch) instead of letting the form defaults answer for it. */
    const savedConfig = (template.config ?? {}) as Partial<TableConfig>;
    const restoredConfig: TableConfig = {
      ...restored.config,
      entryRules: entryRulesForDraft({
        entryRules: savedConfig.entryRules,
        numberOfRebuysReentries: restored.config.numberOfRebuysReentries,
      }),
      prizeStyle: prizeStyleForDraft({
        prizeStyle: savedConfig.prizeStyle,
        koBounty: restored.config.koBounty,
      }),
    };
    setConfig(restoredConfig);
    setSavedPayoutChoice(
      restoredConfig.gameMode === 'mtt' ? restoredConfig.payoutStructure : undefined
    );
    // The restored name is OURS, so the blinds keep renaming the table until
    // the owner types over it.
    autoNameRef.current = restoredConfig.name;
    setSelectedTemplateId(templateId);
    toast.success(`Loaded Template: ${template.name}`);
    restored.notices.forEach((notice) => toast.info(notice));
  };

  // Save current config as a template
  const handleSaveAsTemplate = async () => {
    if (!config.name.trim()) {
      toast.error('Please enter a table name first');
      return;
    }

    const saveScope = templateScope;
    setSavingTemplate(true);
    try {
      const {
        data: { user },
      } = await getAuthUser();
      if (!user) throw new Error('Not authenticated');

      const resolvedId = await resolveClubUUID(clubId || '');
      const templateData = {
        club_id: resolvedId, // FIX: was using raw clubId — must use resolved UUID
        name: config.name,
        game_type: gameType?.toUpperCase() || 'NLH',
        game_mode: config.gameMode,
        config: config,
        created_by: user.id,
      };

      const { data, error } = await supabase
        .from('table_templates')
        .insert(templateData)
        .select()
        .maybeSingle();

      if (error) throw error;
      if (!data) throw new Error('Template save returned no data');

      if (templateScopeRef.current !== saveScope) return;
      templateRevision.current += 1;
      setTemplates((prev) => [data, ...prev.filter((row) => row.id !== data.id)]);
      refreshTemplates();
      toast.success('Template saved! You can now duplicate this table easily.');
    } catch (err) {
      reportError(err, 'TableConfigPage.Failed_to_save_template');
      if (templateScopeRef.current === saveScope) toast.error('Failed to save template');
    } finally {
      if (templateScopeRef.current === saveScope) setSavingTemplate(false);
    }
  };

  /**
   * The Players dropdown, narrowed to what this game can actually be.
   *
   * "3 Players (Spins)" is the only entry that changes the PRODUCT rather than
   * the field size, and Spin & Go sells four games (SPIN_GAME_TYPES). Offering
   * it on a Short Deck or PLO8 page created a Spin the Spins board has no
   * filter chip for — it vanished from the lobby the moment a player ticked any
   * Games chip, with nothing to bring it back. Removing the OPTION is the fix;
   * `buildTournamentConfig` refuses the same combination independently, for a
   * draft or template that carries it in past this screen.
   */
  /**
   * Templates are fetched for the whole CLUB, not for this variant, so a PLO6
   * template used to sit in the dropdown of an FLH page. Loading it carried
   * PLO6's toggles, stakes and seat count onto a fixed-limit table — the same
   * "promised what it cannot pay" shape the fixed-limit sweep just closed.
   * Templates saved before game_type existed carry no variant and stay
   * offered; refusing those would strand every template an owner already has.
   */
  const templatesForThisGame = useMemo(
    () => templates.filter((t) => templateFitsGame(t.game_type, gameType)),
    [templates, gameType]
  );

  const sngPlayerOptions = useMemo(
    () => SNG_PLAYER_OPTIONS.filter((o) => !o.isSpins || gameTypeCanRunAsSpin(gameType)),
    [gameType]
  );

  // Handle SNG player count change (auto-set spins mode for 3 players)
  const handleSngPlayerChange = (playerCount: number) => {
    const option = SNG_PLAYER_OPTIONS.find((o) => o.value === playerCount);
    setConfig((prev) => ({
      ...prev,
      sngPlayerCount: playerCount,
      /* `isSpins` follows the CATALOGUE, not just the row: a stale draft that
         still says 3 on a game Spins does not sell becomes a three-handed Sit &
         Go rather than an unfilterable Spin. */
      isSpins: Boolean(option?.isSpins) && gameTypeCanRunAsSpin(gameType),
    }));
  };

  /* buildTableData was removed on 2026-09-04 (Operation Table Stakes, Slice
     1). A cash game's `tables` row is written by fn_cash_game_create from the
     game's resolved ruleset snapshot; this page no longer builds one. */

  const handleSave = async () => {
    if (!config.name.trim()) {
      toast.error('Please enter a table name');
      return;
    }
    // PERMISSION GATE: re-check at save time (defense-in-depth).
    if (!canBuildHere) {
      toast.error(
        checkingAccess
          ? 'Still checking your permission to create games here.'
          : gameCreationDeniedMessage(access!)
      );
      return;
    }

    /**
     * WHAT SAVE MEANS NOW (2026-08-27).
     *
     * Save used to insert a full `tables` row stamped with the is_template
     * flag and toast "Table template saved!". Both halves of that were false.
     * Nothing in src reads that flag — the template dropdown at the top of this page
     * reads `table_templates`, so the saved "template" never appeared in it.
     * And because every lobby query ignores `is_template` too, the row DID
     * appear in the club lobby as an ordinary joinable table. On the SNG/MTT
     * tabs it was worse: saving a tournament config produced a CASH table row.
     *
     * Save now does what its name says for each tab:
     *   Regular — create the table, open in the lobby, stay-or-leave is the
     *             only difference from Start (Start navigates to the felt).
     *   SNG/MTT — create the tournament exactly as Start does (the engine owns
     *             starting either way). Templates have their own button.
     */
    // Regular (cash) never reaches here: the New Cash Game flow owns Save and
    // Start for cash and this footer is tournament-only.
    if (config.gameMode === 'regular') return;
    setSaving(true);
    try {
      await handleStartTournament();
    } finally {
      setSaving(false);
    }
  };

  /**
   * SNG / MTT: create a real tournament and go to the tournament list.
   *
   * Deliberately does NOT start it. Starting is the engine's job — the
   * discovery loop picks up a REGISTERING tournament and starts an SNG when it
   * fills, or an MTT at its start time once the minimum field is present. The
   * client-side startTournament() path exists but duplicates the engine's
   * seating with hardcoded 9-max, so it is not used here.
   */
  /**
   * Save the weekly recurrence (Tournament Schedule toggle) via
   * fn_upsert_tournament_schedule. Shared by Start and Save so either button
   * lands the schedule. Returns false when validation refused (already
   * toasted); throws on RPC failure so callers surface the server's reason.
   */
  const saveTournamentSchedule = async (): Promise<boolean> => {
    // Daily and Monthly are saved as set times on all seven days, with the
    // cadence keys the spawner reads. See lib/tableConfigRecurrence.
    const recurrence = recurrenceForSave({
      cadence: config.scheduleCadence,
      dayOfMonth: config.scheduleDayOfMonth,
      schedule: {
        daysOfWeek: config.scheduleDays,
        startTimesUtc: config.scheduleTimes,
        mode: config.scheduleMode,
        intervalMinutes: config.scheduleIntervalMinutes,
      },
    });
    const scheduleValue = recurrence.schedule;
    const problem = validateWeeklySchedule(scheduleValue);
    if (problem) {
      toast.error(problem);
      return false;
    }
    const resolvedId = await resolveClubUUID(clubId || '');
    const rpcConfig = tournamentService.buildRpcConfig(buildTournamentConfig(config, gameType));
    delete rpcConfig.startTime;
    Object.assign(rpcConfig, recurrence.configKeys);
    const scheduleId = await tournamentScheduleService.upsert({
      id: savedSchedule.current?.scope === scheduleScope ? savedSchedule.current.id : undefined,
      clubId: resolvedId,
      unionId: null,
      name: config.name.trim() || 'Tournament',
      daysOfWeek: scheduleValue.daysOfWeek,
      startTimesUtc: scheduleValue.mode === 'times' ? scheduleValue.startTimesUtc : [],
      // The editor shows the owner's own clock; the row keeps that zone.
      timeZone: scheduleWriteTimeZone(),
      intervalMinutes: scheduleValue.mode === 'interval' ? scheduleValue.intervalMinutes : null,
      active: true,
      config: rpcConfig,
    });
    savedSchedule.current = { scope: scheduleScope, id: scheduleId };
    if (!hudAllowed && scheduleId) {
      const hud = await setPlayerHudTableSwitch(scheduleId, true);
      if (!hud.ok) {
        reportError(new Error(hud.message), 'TableConfigPage.schedule_hud_switch_failed');
        toast.error(`Schedule Saved With The HUD Allowed: ${hud.message}`);
      }
    }
    toast.success('Recurring schedule saved.');
    return true;
  };

  const handleStartTournament = async () => {
    const scope = templateScope;
    if (stageCreateInFlight.current.has(scope)) {
      toast.info(
        'The Previous Tournament Request Is Still Pending. Check Its Outcome Before Creating Another.'
      );
      return;
    }
    const token = Symbol('tournament-create');
    const generation = stageCreateGeneration.current;
    stageCreateInFlight.current.set(scope, token);
    const isCurrent = () =>
      stageCreateMounted.current &&
      templateScopeRef.current === scope &&
      stageCreateGeneration.current === generation;
    const intentKey =
      templateUserId && clubId ? createdStageIntentKey(templateUserId, clubId) : null;
    const finishStageIntent = async (intent: CreatedTournamentStageIntent) => {
      // Keep the original accepted event and exact plan through rejection,
      // timeout, edits, remount and explicit retry. Never create a replacement.
      let sealed;
      try {
        sealed = await sealStagePlan(intent.tournamentId, intent.plan);
      } catch {
        /* acknowledgement unknown */
      }
      if (!isCurrent()) return false;
      const verified = await verifySealedStagePlan(intent.tournamentId, intent.plan);
      if (!isCurrent()) return false;
      if (!verified) {
        const reason =
          sealed && !sealed.ok
            ? stageRefusalMessage(sealed.reason)
            : 'The Saved Schedule Could Not Be Verified';
        toast.error(
          `Tournament ${intent.tournamentId} Was Created. Its Day Schedule Is Not Verified. ${reason}. Start Again To Check This Same Tournament.`
        );
        return false;
      }
      await tournamentService.confirmTournamentCreationStage(
        clubId || '',
        intent.tournamentId,
        intent.plan
      );
      if (!isCurrent()) return false;
      if (intentKey) clearCreatedStageIntent(intentKey, intent);
      createdStageIntent.current = null;
      toast.success(`Day Schedule Saved: ${intent.plan.stages.length} Days.`);
      masterBus.emit('TOURNAMENT_UPDATED', {
        tournamentId: intent.tournamentId,
        status: 'REGISTERING',
      });
      if (onExit) onExit('tournament_created');
      else navigate(`/clubs/${clubId}/tournaments`);
      return true;
    };
    setStarting(true);
    try {
      const retained = intentKey
        ? createdStageIntent.current?.key === intentKey
          ? createdStageIntent.current.value
          : readCreatedStageIntent(intentKey)
        : null;
      if (retained) {
        createdStageIntent.current = { key: intentKey!, value: retained };
        await finishStageIntent(retained);
        return;
      }
      const resumed = await tournamentService.resumePendingTournamentCreation(clubId || '', true);
      if (resumed) {
        const original = resumed[0];
        if (original.creationStagePlan && !intentKey)
          throw new Error(
            'Your Account Must Be Verified Before Finishing The Original Multi-Day Tournament.'
          );
        if (original.creationStagePlan && intentKey) {
          const intent: CreatedTournamentStageIntent = {
            version: 1,
            tournamentId: original.id,
            plan: original.creationStagePlan,
          };
          createdStageIntent.current = { key: intentKey, value: intent };
          retainCreatedStageIntent(intentKey, intent);
          if (!isCurrent()) return;
          await finishStageIntent(intent);
          return;
        }
        if (!isCurrent()) return;
        toast.success('The Original Tournament Request Is Complete.');
        if (onExit) onExit('tournament_created');
        else navigate(`/clubs/${clubId}/tournaments`);
        return;
      }
      if (!isCurrent()) return;
      // Next Step (Satellite) sanity: an ON toggle with no target would
      // silently build a cash-paying MTT, so refuse before any round trip.
      if (config.gameMode === 'mtt' && config.nextStepSatellite && !config.satelliteTargetId) {
        toast.error(TOURNAMENT_CREATE_ERRORS.satellite_target_required);
        return;
      }

      // A Rebuy or Re-Entry event needs late registration to close: a 0 level
      // is read as no cap at all, so rebuys would never close. Same refusal
      // as the club tournament modal. Shown beside the slider as well.
      const entryWindowProblem = mttEntryWindowProblem(config);
      if (entryWindowProblem) {
        toast.error(entryWindowProblem);
        return;
      }

      // A start is a date AND a time. Half of one would parse as no start at
      // all and the event would quietly take the service default instead.
      if (
        config.gameMode === 'mtt' &&
        config.startTime &&
        !isCompleteLocalStart(config.startTime)
      ) {
        toast.error('Choose Both A Start Date And A Start Time, Or Clear Both.');
        return;
      }
      // Today's earlier quarter hours are in the list too, and buildTournamentConfig
      // would quietly drop a past start and open the event now. Refuse it the way
      // the club tournament modal does, with a minute of slack for the clock.
      if (
        config.gameMode === 'mtt' &&
        isCompleteLocalStart(config.startTime) &&
        !(new Date(config.startTime).getTime() >= Date.now() - 60_000)
      ) {
        toast.error('Pick A Start Time In The Future');
        return;
      }

      const tournamentConfig = buildTournamentConfig(config, gameType);

      /* The Day Schedule is checked before anything is created, so a plan the
         database would refuse never leaves a one-day event behind it. */
      const multiDay =
        config.gameMode === 'mtt' && config.multiDayMtt && multiDayGate === 'available';
      let sealedPlan: ReturnType<typeof buildStagePlan> | null = null;
      if (multiDay) {
        if (!intentKey) {
          toast.error('Your Account Must Be Verified Before Creating A Multi-Day Tournament.');
          return;
        }
        // Check storage before the create side effect; the accepted ID is saved
        // immediately below, before the separately acknowledged seal request.
        const storageProbe = `${intentKey}:storage-check`;
        sessionStorage.setItem(storageProbe, '1');
        if (sessionStorage.getItem(storageProbe) !== '1')
          throw new Error('Tournament Creation Storage Is Unavailable.');
        sessionStorage.removeItem(storageProbe);
        if (config.tournamentSchedule) {
          toast.error('A Multi-Day MTT Cannot Also Repeat On A Weekly Schedule.');
          return;
        }
        if (!tournamentConfig.startTime) {
          toast.error('Set The Start Time For Day 1.');
          return;
        }
        sealedPlan = buildStagePlan(stagePlan, {
          entryLevels: Math.max(
            tournamentConfig.lateRegistrationLevels || 0,
            tournamentConfig.rebuyLevels || 0,
            tournamentConfig.addOnLevels || 1
          ),
          day1StartUtc: tournamentConfig.startTime.toISOString(),
        });
        if (!sealedPlan.ok) {
          toast.error(sealedPlan.message);
          return;
        }
      }

      // ── Tournament Schedule (2026-08-22): with the toggle ON, save a
      // tournament_schedules row carrying the exact p_config a hand-created
      // tournament would send (minus startTime — the spawner owns that). A
      // one-off is ALSO created only when the owner picked a start time. ──
      const scheduleOn = config.gameMode === 'mtt' && config.tournamentSchedule;
      if (scheduleOn) {
        const ok = await saveTournamentSchedule();
        if (!ok) return;
      }

      // "Save the Start Time": remember the picked time for next visit.
      if (
        config.gameMode === 'mtt' &&
        config.saveStartTime &&
        isCompleteLocalStart(config.startTime)
      ) {
        try {
          localStorage.setItem(`ca_saved_start_time_${clubId}`, config.startTime);
        } catch {
          /* storage unavailable */
        }
      }

      const createOneOff = !scheduleOn || Boolean(tournamentConfig.startTime);
      if (createOneOff) {
        const created = await tournamentService.createTournament(
          clubId || '',
          tournamentConfig,
          sealedPlan?.ok ? sealedPlan.plan : null
        );
        const createdId = (created as { id?: string } | null)?.id;
        if (
          !createdId ||
          typeof createdId !== 'string' ||
          (sealedPlan?.ok && !Object.prototype.hasOwnProperty.call(created, 'creationStagePlan'))
        ) {
          throw new Error(
            'Tournament Creation Was Not Verified. Check The Tournament List Before Creating Another.'
          );
        }
        if (!hudAllowed && createdId) {
          const hud = await setPlayerHudTableSwitch(createdId, true);
          if (!hud.ok) {
            reportError(new Error(hud.message), 'TableConfigPage.tournament_hud_switch_failed');
            toast.error(`Tournament Created With The HUD Allowed: ${hud.message}`);
          }
        }
        if (createdId && created.creationStagePlan && intentKey) {
          const intent: CreatedTournamentStageIntent = {
            version: 1,
            tournamentId: createdId,
            plan: created.creationStagePlan,
          };
          createdStageIntent.current = { key: intentKey, value: intent };
          retainCreatedStageIntent(intentKey, intent);
          if (!isCurrent()) return;
          await finishStageIntent(intent);
          return;
        }
        if (!isCurrent()) return;
        // Say what was actually built: a 3-handed SNG is a Spin, a 2-handed
        // one is Heads Up, and the old message called every SNG "Heads Up".
        toast.success(
          config.gameMode === 'sng'
            ? config.isSpins
              ? 'Spin created. It starts as soon as three players sit.'
              : config.sngPlayerCount === 2
                ? 'Heads Up created. It starts as soon as it fills.'
                : 'Sit and Go created. It starts as soon as it fills.'
            : 'Tournament created. Registration is open.'
        );
        if (createdId) {
          masterBus.emit('TOURNAMENT_UPDATED', { tournamentId: createdId, status: 'REGISTERING' });
        }
      }
      savedSchedule.current = null;
      if (onExit) onExit('tournament_created');
      else navigate(`/clubs/${clubId}/tournaments`);
    } catch (error) {
      if (!isCurrent()) return;
      reportError(error, 'TableConfigPage.Failed_to_create_tournament');
      const retainedId =
        createdStageIntent.current?.key === intentKey
          ? createdStageIntent.current.value.tournamentId
          : null;
      toast.error(
        retainedId
          ? `Tournament ${retainedId} Was Created. Its Day Schedule Is Not Verified. ${error instanceof Error ? error.message : 'Check The Existing Tournament'}`
          : error instanceof Error
            ? error.message
            : 'Failed to create tournament'
      );
    } finally {
      if (stageCreateInFlight.current.get(scope) === token)
        stageCreateInFlight.current.delete(scope);
      if (isCurrent()) setStarting(false);
    }
  };

  const handleStart = async () => {
    if (!config.name.trim()) {
      toast.error(
        config.gameMode === 'regular' ? 'Please enter a table name' : 'Please enter a name'
      );
      return;
    }

    // PERMISSION GATE: re-check at start time (defense-in-depth). This sits
    // ABOVE the tournament fork because the same rule covers both: cash games
    // and tournaments are built by the same people. The server enforces it
    // either way (the tables RLS policy and fn_create_tournament both call
    // fn_can_create_games); this is only so the message says why.
    if (!canBuildHere) {
      toast.error(
        checkingAccess
          ? 'Still checking your permission to create games here.'
          : gameCreationDeniedMessage(access!)
      );
      return;
    }

    // 2026-08-19: the SNG and MTT tabs used to fall through to the cash-table
    // insert below and produce an ordinary ring game. They build a real
    // tournament now.
    // Regular (cash) never reaches here: the New Cash Game flow owns Save and
    // Start for cash and this footer is tournament-only.
    if (config.gameMode === 'regular') return;
    setStarting(true);
    try {
      await handleStartTournament();
    } finally {
      setStarting(false);
    }
  };

  /* START DATE AND START TIME (2026-09-20). `config.startTime` is still the one
     local `YYYY-MM-DDTHH:MM` string buildTournamentConfig parses; the two
     dropdowns below only read and write its halves. A saved value that is off
     the quarter-hour grid, or a saved date outside the offered year, stays in
     its list and stays selected. */
  const startParts = splitLocalStart(config.startTime);
  const startDateOptions = useMemo(
    () => upcomingDateOptions(new Date(), startParts.date),
    [startParts.date]
  );
  const startTimeOptions = useMemo(
    () => quarterHourOptions(startParts.time, clockLabel12),
    [startParts.time]
  );

  const repeatChoice = repeatChoiceFor(config);
  const monthlyHint = shortMonthHint(config.scheduleDayOfMonth);
  /* A satellite pays seats and a freeroll has no buy-in to cut a bounty from,
     so both run as Regular whatever Prize Style holds (buildTournamentConfig
     applies the same rule). The stored choice is left alone and comes back the
     moment the lock lifts. */
  const prizeStyleLocked = isFreeBuy || config.nextStepSatellite;
  const lateRegProblem = mttEntryWindowProblem(config);

  const content = (
    <div className="table-config-page">
      {/* No header row: the form's name is its console's engraved title
          ("NLH Setup"), so the glass does not print it a second time. */}

      {/* Game Mode Tabs.
          The SNG and MTT tabs only appear for game types the tournament engine
          can actually deal. HandController maps an unknown variant to 2 cards
          and a full deck, so offering a Limit Hold'em or Mixed tournament would
          silently run No Limit Hold'em instead. */}
      <div className="mode-tabs arena-switch" role="group" aria-label="Game Format">
        <button
          type="button"
          aria-pressed={config.gameMode === 'regular'}
          className={`mode-tab ${config.gameMode === 'regular' ? 'active' : ''}`}
          onClick={() => updateConfig('gameMode', 'regular')}
        >
          Regular
        </button>
        {canRunAsTournament && (
          <>
            <button
              type="button"
              aria-pressed={config.gameMode === 'sng'}
              className={`mode-tab ${config.gameMode === 'sng' ? 'active' : ''}`}
              onClick={() => updateConfig('gameMode', 'sng')}
            >
              SNG
            </button>
            <button
              type="button"
              aria-pressed={config.gameMode === 'mtt'}
              className={`mode-tab ${config.gameMode === 'mtt' ? 'active' : ''}`}
              onClick={() =>
                // Every new MTT pays the top 15% (owner October 29).
                setConfig((prev) =>
                  prev.gameMode === 'mtt'
                    ? prev
                    : { ...prev, gameMode: 'mtt', payoutStructure: 'payout3' }
                )
              }
            >
              MTT
            </button>
          </>
        )}
      </div>

      {/* Template Selector - At TOP for easy duplication (tournaments; cash
          games have the three house templates inside the flow) */}
      {config.gameMode !== 'regular' && templatesForThisGame.length > 0 && (
        <div className="template-selector">
          <label className="template-label" htmlFor="table-config-template">
            Load Template:
          </label>
          <select
            id="table-config-template"
            className="template-dropdown"
            value={selectedTemplateId}
            onChange={(e) => loadTemplate(e.target.value)}
          >
            <option value="">-- Start Fresh --</option>
            {templatesForThisGame.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Spins Mode Indicator */}
      {config.isSpins && config.gameMode === 'sng' && (
        <div className="spins-indicator">
          <span className="spins-badge">SPINS</span>
          <span className="spins-text">3-Player Spins Mode Active</span>
        </div>
      )}

      {/* Table Name (tournaments; the cash flow names the game itself) */}
      {config.gameMode !== 'regular' && (
        <div className="config-name">
          <input
            aria-label="Table Name"
            type="text"
            placeholder="Enter Table Name Here..."
            value={config.name}
            maxLength={30}
            onChange={(e) => updateConfig('name', e.target.value.slice(0, 30))}
          />
        </div>
      )}

      {/* Scrollable Options */}
      <div className="config-options">
        {/* 2026-08-19: everything from here to the tournament options is
            CASH-TABLE configuration. It writes `tables` columns, and a
            tournament does not use a `tables` row of its own — TournamentManager
            creates its tables with a fixed settings payload when the tournament
            starts. Leaving these on the SNG/MTT tabs meant an owner could set
            blinds, buy-in caps, bomb pots and straddle rules for a tournament
            and have every one of them silently ignored. */}
        {/* OPERATION TABLE STAKES, Slice 1 (2026-09-04): a host creates a
            GAME, not a table. The cash configuration that lived here - every
            section from Basic Settings to Security, and the two
            `tables` inserts behind Save / Start - is replaced by the New
            Cash Game flow, which persists a `cash_games` row and its
            resolved ruleset snapshot through fn_cash_game_create. Nothing
            on this page writes `tables` for a cash game any more. */}
        {config.gameMode === 'regular' && (
          <CashGameCreateFlow
            clubId={clubId || ''}
            initialVariant={gameType}
            canBuildHere={canBuildHere}
            deniedMessage={access ? gameCreationDeniedMessage(access) : null}
            onSaved={onExit ? () => onExit('saved') : undefined}
          />
        )}

        {/* SNG/MTT SPECIFIC OPTIONS */}
        {(config.gameMode === 'sng' || config.gameMode === 'mtt') && (
          <>
            {/* SNG Player Count Dropdown - Only for SNG */}
            {config.gameMode === 'sng' && (
              <div className="config-toggle">
                <span className="toggle-label">
                  <span id="table-config-sng-players-label">Players</span>
                  <HelpPopover label="Players">Number Of Players In SNG</HelpPopover>
                </span>
                <select
                  aria-labelledby="table-config-sng-players-label"
                  className="config-select sng-player-select"
                  value={config.sngPlayerCount}
                  onChange={(e) => handleSngPlayerChange(Number(e.target.value))}
                >
                  {sngPlayerOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* ── Shared tournament settings (2026-08-22): every one of these
                maps to an fn_create_tournament p_config key, so nothing here
                is a dead switch. Same Toggle/Slider components and CSS as the
                Regular tab. ── */}
            <Toggle
              label="Private Game"
              value={config.isPrivate}
              onChange={(v) => updateConfig('isPrivate', v)}
              tooltip="Visible Only Inside Your Club, Never In The Union Lobby"
            />
            <Toggle
              label="VIP Only"
              value={config.isVipOnly}
              onChange={(v) => updateConfig('isVipOnly', v)}
              tooltip="Only Players With An Active VIP Membership, And This Club's Owners, Admins And Agents, Can Register"
            />
            <div className="config-textarea">
              <label className="textarea-label" htmlFor="table-config-short-description">
                Short Description
              </label>
              <textarea
                id="table-config-short-description"
                className="config-textarea-input"
                maxLength={200}
                placeholder="Optional Line Shown On The Tournament Page..."
                value={config.shortDescription}
                onChange={(e) => updateConfig('shortDescription', e.target.value)}
              />
            </div>
            {/* MTT CHAT IS BANNED BY DEFAULT (owner requirement, 2026-09-20).
                On the MTT tab the rule is shown locked On, the way the club
                tournament modal shows it, and buildTournamentConfig sends
                banChat true whatever the draft held. A Sit And Go keeps its
                own switch. */}
            {config.gameMode === 'mtt' ? (
              <Toggle
                label="Ban Chat"
                value={true}
                onChange={() => {}}
                disabled
                tooltip="Table Chat Is Always Off In A Multi-Table Tournament. This Rule Is Locked."
              />
            ) : (
              <Toggle
                label="Ban Chat"
                value={config.banChat}
                onChange={(v) => updateConfig('banChat', v)}
                tooltip="Table Chat Is Disabled For Players In This Tournament"
              />
            )}
            <Toggle
              label="All-In Or Fold"
              value={config.allInOrFold}
              onChange={(v) => updateConfig('allInOrFold', v)}
              tooltip="Players May Only Move All-In Or Fold"
            />
            <Toggle
              label="Label As NEW"
              value={config.labelAsNew}
              onChange={(v) => updateConfig('labelAsNew', v)}
              tooltip="Show NEW Badge In The Lobby"
            />
            <Toggle
              label="Featured Tournament"
              value={config.featuredTournament}
              onChange={(v) => updateConfig('featuredTournament', v)}
              tooltip="Pinned To The Top Of Every Tournament List"
            />
            <Toggle
              label="Hide Club Name"
              value={config.hideClubName}
              onChange={(v) => updateConfig('hideClubName', v)}
              tooltip="Union Lobbies List This Tournament Without Naming Your Club As The Host"
            />
            <Slider
              label="Table Size"
              value={config.tableSize}
              onChange={(v) => updateConfig('tableSize', v)}
              min={2}
              max={sngSeatCap}
              suffix=" seats"
              tooltip="The Most Players Seated At One Table. The Field Is Spread Across As Many Tables As It Needs."
            />
            <Slider
              label="Action Time"
              value={config.actionTimeSeconds}
              onChange={(v) => updateConfig('actionTimeSeconds', v)}
              /* 10 IS THE FLOOR (2026-08-31 audit). The slider offered 5s while
                 the engine's own floor is 10 and the DB creation guard
                 (fn_tables_creation_guard) now refuses anything under it — so a
                 5s table was an unsaveable table. */
              min={10}
              max={60}
              suffix=" sec"
              tooltip="Seconds Each Player Has To Act On Their Turn"
            />
            {/* Fee is the HOUSE RULE cut OUT of the buy-in — read-only,
                recomputed server-side in fn_create_tournament, which charges
                5% on an SNG, 10% on an MTT, and 0 on a Spin (its edge lives in
                the multiplier distribution). Until 2026-08-27 this label said
                10% for all of them. */}
            <div className="config-toggle">
              <span className="toggle-label">
                Fee
                <HelpPopover label="Fee">
                  Taken Out Of The Buy-In, Never Added On Top. Spins Carry No Fee.
                </HelpPopover>
              </span>
              <span style={{ color: '#1877f2', fontWeight: 600, fontSize: '0.85rem' }}>
                {config.gameMode === 'sng'
                  ? config.isSpins
                    ? 'No Fee'
                    : '5% Of Buy-In'
                  : '10% Of Buy-In'}
              </span>
            </div>

            <Toggle
              label="Custom Buy-In"
              value={config.customBuyIn}
              onChange={(v) => updateConfig('customBuyIn', v)}
              tooltip="Type Any Whole-Number Buy-In Instead Of Using The Slider"
            />
            {config.customBuyIn ? (
              <NumberField
                label="Buy-In"
                value={config.buyIn}
                onChange={(v) => updateConfig('buyIn', v)}
                min={0}
                tooltip="Whole Chips Only. 0 = Freeroll."
              />
            ) : (
              <Slider
                label="Buy-In"
                value={config.buyIn}
                onChange={(v) => updateConfig('buyIn', v)}
                min={10}
                max={1000}
                step={10}
                tooltip="The Total A Player Pays To Enter, In Whole Chips. The Fee Comes Out Of This Amount."
              />
            )}
            {isFreeBuy && (
              <div className="config-free-buy" role="status" data-testid="free-buy-badge">
                <span className="config-free-buy__badge">{FREE_BUY_LABEL}</span>
                <span className="config-free-buy__text">{FREE_BUY_HELPER}</span>
              </div>
            )}

            <MttCreationProfileSelect
              config={config}
              onApply={(values) => setConfig((current) => ({ ...current, ...values }))}
            />

            {/* Blind Structure Radio */}
            <div className="config-radio-group">
              <span id="table-config-blind-structure-label" className="radio-group-label">
                Blind Structure
              </span>
              <div
                className="radio-options"
                role="radiogroup"
                aria-labelledby="table-config-blind-structure-label"
              >
                <label className="radio-option">
                  <input
                    type="radio"
                    name="blindStructure"
                    checked={config.blindStructure === 'slow'}
                    onChange={() => updateConfig('blindStructure', 'slow')}
                  />
                  <span>Slow</span>
                </label>
                <label className="radio-option">
                  <input
                    type="radio"
                    name="blindStructure"
                    checked={config.blindStructure === 'standard'}
                    onChange={() => updateConfig('blindStructure', 'standard')}
                  />
                  <span>Standard</span>
                </label>
                <label className="radio-option">
                  <input
                    type="radio"
                    name="blindStructure"
                    checked={config.blindStructure === 'turbo'}
                    onChange={() => updateConfig('blindStructure', 'turbo')}
                  />
                  <span>Turbo</span>
                </label>
                <label className="radio-option">
                  <input
                    type="radio"
                    name="blindStructure"
                    checked={config.blindStructure === 'hyper_turbo'}
                    onChange={() => updateConfig('blindStructure', 'hyper_turbo')}
                  />
                  <span>HyperTurbo</span>
                </label>
              </div>
            </div>

            {/* Payout Structure Dropdown */}
            <div className="config-toggle">
              <span className="toggle-label">
                <span id="table-config-payout-structure-label">Payout Structure</span>
                <HelpPopover label="Payout Structure">Prize Distribution</HelpPopover>
              </span>
              <select
                aria-labelledby="table-config-payout-structure-label"
                className="config-select"
                value={config.payoutStructure}
                onChange={(e) => updateConfig('payoutStructure', e.target.value as PayoutStructure)}
              >
                {config.gameMode === 'mtt' ? (
                  <MttPayoutDepthOptions
                    currentChoice={config.payoutStructure}
                    savedChoice={savedPayoutChoice}
                  />
                ) : (
                  <>
                    {config.payoutStructure === 'payout20' && (
                      <option value="payout20" disabled>
                        Choose A Sit And Go Payout Structure
                      </option>
                    )}
                    <option value="payout1">Top 10% Of Field</option>
                    <option value="payout2">Top 12.5% Of Field</option>
                    <option value="payout3">Top 15% Of Field (Standard)</option>
                    <option value="winner_take_all">Winner Take All</option>
                  </>
                )}
              </select>
            </div>

            <Slider
              label="Starting Chips"
              value={config.startingChips}
              onChange={(v) => updateConfig('startingChips', v)}
              min={500}
              max={10000}
              step={100}
              tooltip="The Stack Every Player Starts With. Rebuys And Re-Entries Give The Same Stack."
            />

            <Slider
              label="Blinds Up"
              value={config.blindsUpMinutes}
              onChange={(v) => updateConfig('blindsUpMinutes', v)}
              min={5}
              max={15}
              suffix=" min"
              tooltip="Minutes Each Blind Level Lasts Before The Blinds Go Up"
            />

            <MttCreationStructurePreview config={config} gameType={gameType} />

            <Toggle
              label="Big Blind Ante"
              value={config.bigBlindAnte}
              onChange={(v) => updateConfig('bigBlindAnte', v)}
              tooltip="The Big Blind Posts The Ante For The Whole Table"
            />
            <Toggle
              label="Authorized To Register"
              value={config.authorizedToRegister}
              onChange={(v) => updateConfig('authorizedToRegister', v)}
              tooltip="Only Players You Approve Can Register"
            />
            <Toggle
              label="Synchronized Breaks"
              value={config.synchronizedBreaks}
              onChange={(v) => updateConfig('synchronizedBreaks', v)}
              tooltip="Eligible Tournaments Break Together At :55 Each Hour. Turning This Off Does Not Disable Platform Maintenance Or Add-On Pauses."
            />
            <Toggle
              label={PLAYER_HUD_TOURNAMENT_SWITCH_LABEL}
              value={hudAllowed}
              onChange={setHudAllowed}
              tooltip="VIP Members Seated Here May See The Smarter HUD. Turn It Off And No One Sees HUD Stats At Any Table Of This Tournament."
            />
            <p
              className="config-free-buy__text"
              role="note"
              style={{ padding: '0.35rem 0.5rem 0.6rem' }}
            >
              {PLAYER_HUD_OWNER_NOTICE}
            </p>
          </>
        )}

        {/* MTT-ONLY OPTIONS */}
        {config.gameMode === 'mtt' && (
          <>
            <Toggle
              label="Accelerated MTT"
              value={config.acceleratedMtt}
              onChange={(v) => updateConfig('acceleratedMtt', v)}
              tooltip="Faster Level Progression Once The Field Shrinks"
            />

            {/* FREEROLLS ARE FREE BUY (Dan 2026-09-02). A 0 buy-in MTT is a
                freeroll: rebuys and add-ons are ON at 1 chip each and the
                controls are locked, not hidden, so the owner can read what the
                rule set. buildTournamentConfig applies the same values on the
                write whatever these sliders held. */}
            {isFreeBuy ? (
              <div className="config-free-buy-lock" data-testid="free-buy-lock">
                <Toggle label="Rebuys" value={true} onChange={() => {}} disabled />
                <NumberField
                  label="Rebuy Cost"
                  value={FREE_BUY_REBUY_COST}
                  onChange={() => {}}
                  disabled
                  tooltip="A Free Buy Rebuy Always Costs 1 Chip. This Is Locked."
                />
                <Toggle label="Add-On" value={true} onChange={() => {}} disabled />
                <NumberField
                  label="Add-On Cost"
                  value={FREE_BUY_ADDON_COST}
                  onChange={() => {}}
                  disabled
                  tooltip="A Free Buy Add-On Always Costs 1 Chip. This Is Locked."
                />
                <p className="config-free-buy__text">{FREE_BUY_HELPER}</p>
                <Slider
                  label="Add-On Break Length"
                  value={1}
                  onChange={() => {}}
                  disabled
                  min={1}
                  max={1}
                  suffix=" min"
                  tooltip="After The Last Late-Entry Level, Every Table Finishes Its Hand, Then Pauses For 60 Seconds To Add On."
                />
              </div>
            ) : (
              <>
                {/* ENTRY RULES (2026-09-20): the lifecycle axis, on its own
                    control. It used to be implied by one rebuy count that
                    switched rebuys AND re-entries on together. It never
                    touches Prize Style. */}
                <div className="config-toggle">
                  <span className="toggle-label">
                    <span id="table-config-entry-rules-label">Entry Rules</span>
                    <HelpPopover label="Entry Rules">
                      Freezeout: One Entry, And A Player Who Busts Is Out. Rebuy: A Player Who Busts
                      May Pay For A New Stack. Re-Entry: A Player Who Busts May Pay To Enter Again.
                      Both Stay Open Through Late Registration And Any Add-On Period, Then Close.
                    </HelpPopover>
                  </span>
                  <select
                    className="config-select"
                    aria-labelledby="table-config-entry-rules-label"
                    value={config.entryRules}
                    onChange={(e) => updateConfig('entryRules', e.target.value as MttEntryRules)}
                  >
                    {MTT_ENTRY_RULES.map((rule) => (
                      <option key={rule.value} value={rule.value}>
                        {rule.label}
                      </option>
                    ))}
                  </select>
                </div>
                {config.entryRules !== 'freezeout' && (
                  <>
                    {config.entryRules === 'rebuy' ? (
                      <Slider
                        label="Number Of Rebuys"
                        value={Math.max(1, config.numberOfRebuysReentries)}
                        onChange={(v) => updateConfig('numberOfRebuysReentries', v)}
                        min={1}
                        max={10}
                        tooltip="The Most Times One Player May Rebuy In This Tournament"
                      />
                    ) : (
                      <Slider
                        label="Number Of Re-Entries"
                        value={Math.max(1, config.numberOfRebuysReentries)}
                        onChange={(v) => updateConfig('numberOfRebuysReentries', v)}
                        min={1}
                        max={10}
                        tooltip="The Most Times One Player May Re-Enter This Tournament"
                      />
                    )}
                    <Toggle
                      label="Custom Rebuy/Re-Entry Cost"
                      value={config.customRebuyReentryCost}
                      onChange={(v) => updateConfig('customRebuyReentryCost', v)}
                      tooltip="Charge A Different Price Than The Buy-In"
                    />
                    {config.customRebuyReentryCost && (
                      <NumberField
                        label="Rebuy/Re-Entry Cost"
                        value={config.rebuyReentryCost}
                        onChange={(v) => updateConfig('rebuyReentryCost', v)}
                        min={0}
                        tooltip="Whole Chips Only. 0 = Same As The Buy-In."
                      />
                    )}
                  </>
                )}

                {/* Add-on Options. Dan 2026-11-01: "THE ADD ON SHOULD BE THE
                    SAME AMOUNT OF CHIPS THAT YOU START WITH IN THE TOURNAMENT,
                    NEVER LESS" and it "CAN NEVER EXCEED" it - so the old 0-3x
                    multiplier slider is an on/off switch now, and the chips
                    are always the starting stack. */}
                <Toggle
                  label="Add-On"
                  value={config.entryRules === 'rebuy' || config.addOnMultiplier > 0}
                  onChange={(v) => updateConfig('addOnMultiplier', v ? 1 : 0)}
                  disabled={config.entryRules === 'rebuy'}
                  tooltip={
                    config.entryRules === 'rebuy'
                      ? 'Included Automatically On All Rebuy Tournaments. Always Pays The Starting Stack.'
                      : 'An Add-On Always Pays Exactly The Starting Stack.'
                  }
                />
                {(config.entryRules === 'rebuy' || config.addOnMultiplier > 0) && (
                  <>
                    <Toggle
                      label="Custom Add-On"
                      value={config.customAddOn}
                      onChange={(v) => updateConfig('customAddOn', v)}
                      tooltip="Charge A Different Add-On Price Than The Buy-In"
                    />
                    {config.customAddOn && (
                      <NumberField
                        label="Add-On Cost"
                        value={config.customAddOnCost}
                        onChange={(v) => updateConfig('customAddOnCost', v)}
                        min={0}
                        tooltip="Whole Chips Only. 0 = Same As The Buy-In."
                      />
                    )}
                    {/* No Add-On Break Length here (2026-09-20). A paid event's
                        add-on window is always 60 seconds in the engine, so a
                        1 to 10 minute slider promised something that never
                        happened. buildTournamentConfig sends 1. */}
                  </>
                )}
              </>
            )}

            {/* Tournament Features */}
            {/* PRIZE STYLE (2026-09-20): the prize axis, on its own control.
                It replaces the KO Bounty switch, which could only say fixed
                bounty or none, and it never touches Entry Rules. */}
            <div className={`config-toggle${prizeStyleLocked ? ' is-locked' : ''}`}>
              <span className="toggle-label">
                <span id="table-config-prize-style-label">Prize Style</span>
                <HelpPopover label="Prize Style">
                  Regular: The Whole Prize Pool Pays Finishing Places. Bounty: About Half Of Each
                  Buy-In Is A Fixed Bounty Paid For Every Knockout. Progressive Bounty: Half Of A
                  Knockout Bounty Is Paid And Half Is Added To The Winner's Own Bounty. Mystery
                  Bounty: Knockouts Open Random Bounty Prizes Once The Money Is Reached. Free Buy
                  Events And Satellites Always Run As Regular.
                </HelpPopover>
              </span>
              <select
                className="config-select"
                aria-labelledby="table-config-prize-style-label"
                value={prizeStyleLocked ? 'regular' : config.prizeStyle}
                disabled={prizeStyleLocked}
                onChange={(e) => {
                  const next = e.target.value as MttPrizeStyle;
                  setConfig((prev) => ({
                    ...prev,
                    prizeStyle: next,
                    koBounty: next !== 'regular',
                  }));
                }}
              >
                {MTT_PRIZE_STYLES.map((style) => (
                  <option key={style.value} value={style.value}>
                    {style.label}
                  </option>
                ))}
              </select>
            </div>
            <Toggle
              label="GTD Prize Pool"
              value={config.gtdPrizePool}
              onChange={(v) => updateConfig('gtdPrizePool', v)}
              tooltip="Guarantee A Minimum Prize Pool. The Club Covers Any Overlay."
            />
            {config.gtdPrizePool && (
              <NumberField
                label="Guaranteed Prize"
                value={config.gtdPrizeAmount}
                onChange={(v) => updateConfig('gtdPrizeAmount', v)}
                min={0}
                tooltip="Whole Chips Only"
              />
            )}
            <Toggle
              label="Final Table Deal"
              value={config.finalTableDeal}
              onChange={(v) => updateConfig('finalTableDeal', v)}
              tooltip="Final Table Players May Vote To Split The Remaining Prizes"
            />
            <Toggle
              label="Bubble Protection"
              value={config.bubbleProtection}
              onChange={(v) => updateConfig('bubbleProtection', v)}
              tooltip="The Bubble Finisher Gets Their Buy-In Back"
            />

            {/* Registration & Players */}
            <Slider
              label="Late Registration"
              value={config.lateRegistrationLevel}
              onChange={(v) => updateConfig('lateRegistrationLevel', v)}
              min={0}
              max={20}
              suffix=" level"
              tooltip="Players May Still Register During This Many Blind Levels After The Start. 0 Closes Registration When Play Starts."
            />
            {lateRegProblem && (
              <p
                className="config-free-buy__text"
                role="alert"
                style={{ padding: '0.35rem 0.5rem 0.6rem' }}
              >
                {lateRegProblem}
              </p>
            )}
            <Toggle
              label="Early Bird Registration"
              value={config.earlyBirdRegistration}
              onChange={(v) => updateConfig('earlyBirdRegistration', v)}
              tooltip="Players Who Register Before The Start Get Bonus Chips"
            />
            {config.earlyBirdRegistration && (
              <NumberField
                label="Early Bird Chips"
                value={config.earlyBirdChips}
                onChange={(v) => updateConfig('earlyBirdChips', v)}
                min={0}
                tooltip="Extra Starting Chips For Registering Before The Start"
              />
            )}
            <Toggle
              label="Next Step (Satellite)"
              value={config.nextStepSatellite}
              onChange={(v) => updateConfig('nextStepSatellite', v)}
              tooltip="Winners Earn Seats Into A Bigger Tournament Instead Of Cash"
            />
            {config.nextStepSatellite && (
              <>
                <div className="config-toggle">
                  <span id="table-config-satellite-target-label" className="toggle-label">
                    Awards Seats Into
                  </span>
                  <select
                    className="config-select"
                    aria-labelledby="table-config-satellite-target-label"
                    value={config.satelliteTargetId}
                    onChange={(e) => updateConfig('satelliteTargetId', e.target.value)}
                  >
                    <option value="">Select Target Tournament...</option>
                    {satelliteTargets.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
                <NumberField
                  label="Seats Awarded"
                  value={config.satelliteSeats}
                  onChange={(v) => updateConfig('satelliteSeats', v)}
                  min={1}
                  tooltip="Top N Finishers Win A Seat"
                />
              </>
            )}
            {/* MULTI-DAY MTT: A TOGGLE THAT LIED, REPLACED BY THE TRUTH.
                2026-08-26. This was a working switch over a feature that does
                not exist. Ticking it set `is_multi_day` and `total_days`,
                painted a "Multi-Day" tag on the lobby card and a badge in the
                details tab, and changed nothing about how the event ran: there
                is no day end, no Day 2 resume, no flight merge, and nothing
                anywhere writes `flight_end_chips_snapshot`. The tournament
                played down to one winner in a single session and paid the
                whole prize pool, with the lobby promising otherwise.
                `trg_tournaments_refuse_unbuilt_multi_day` refuses the flag at
                the database for every caller.
                2026-09-24: Day 2 is built (single flight: bag at the end of a
                level, resume at a scheduled time). The switch is back, but it
                writes no flag column: it seals a Day Schedule into the stage
                tables through fn_operator_seal_stage_plan, and it appears only
                when the capability registry says the platform runs multi-day
                events; until then the honest status stays. There is no Total
                Days field: the number of days is the number of rows. */}
            {multiDayGate === 'available' ? (
              <>
                <Toggle
                  label="Multi-Day MTT"
                  value={config.multiDayMtt}
                  onChange={(v) => updateConfig('multiDayMtt', v)}
                  tooltip="The Event Bags At The End Of A Level And Resumes On A Later Day At The Time You Set"
                />
                {config.multiDayMtt && (
                  <DayScheduleEditor
                    value={stagePlan}
                    onChange={setStagePlan}
                    day1StartLocal={config.startTime}
                  />
                )}
              </>
            ) : (
              <div className="config-toggle">
                <span className="toggle-label">
                  Multi-Day MTT
                  <HelpPopover label="Multi-Day MTT">
                    Multi-Day Events Are Not Switched On For This Platform Yet. Until They Are,
                    Every Tournament Plays Down To One Winner In A Single Session.
                  </HelpPopover>
                </span>
                <span className="toggle-status off">NOT AVAILABLE YET</span>
              </div>
            )}
            <NumberField
              label="Minimum Players To Start"
              value={config.minPlayers}
              onChange={(value) => updateConfig('minPlayers', value)}
              min={3}
              tooltip="Minimum Registrations Needed To Start. Tournament Entries Are Unlimited."
            />

            {/* Start Date and Start Time: two dropdowns (owner requirement,
                2026-09-20), never a native date-time picker. Both halves write
                the same local `YYYY-MM-DDTHH:MM` string the picker used to. */}
            <div className="config-toggle">
              <span className="toggle-label">
                <span id="table-config-start-date-label">Start Date</span>
                <HelpPopover label="Start Date">
                  The Day This Tournament Starts, In Your Local Time. With No Date And No Time, It
                  Can Start A Minute After It Is Created, Once The Minimum Players Have Registered.
                </HelpPopover>
              </span>
              <select
                className="config-select"
                aria-labelledby="table-config-start-date-label"
                value={startParts.date}
                onChange={(e) =>
                  updateConfig('startTime', joinLocalStart(e.target.value, startParts.time))
                }
              >
                <option value="">No Date</option>
                {startDateOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="config-toggle">
              <span className="toggle-label">
                <span id="table-config-start-time-label">Start Time</span>
                <HelpPopover label="Start Time">
                  The Time Of Day This Tournament Starts, In Your Local Time, In 15 Minute Steps.
                </HelpPopover>
              </span>
              <select
                className="config-select"
                aria-labelledby="table-config-start-time-label"
                value={startParts.time}
                onChange={(e) =>
                  updateConfig('startTime', joinLocalStart(startParts.date, e.target.value))
                }
              >
                <option value="">No Time</option>
                {startTimeOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            {/* "Save the Start Time" (2026-08-22): table_templates snapshots
                the whole config including startTime, but a saved datetime goes
                stale the moment it passes. This toggle instead remembers the
                picked start time in localStorage per club and prefills it on
                the next visit — simple and honest about what it does. */}
            <Toggle
              label="Save The Start Time"
              value={config.saveStartTime}
              onChange={(v) => updateConfig('saveStartTime', v)}
              tooltip="Remember This Start Time On This Device And Prefill It Next Time"
            />

            <Toggle
              label="Restart The Tournament"
              value={config.restartTournamentEvery}
              onChange={(v) => updateConfig('restartTournamentEvery', v)}
              tooltip="Automatically Respawn This Tournament On A Fixed Interval"
            />
            {config.restartTournamentEvery && (
              <Slider
                label="Restart Every"
                value={config.restartEveryMinutes}
                onChange={(v) => updateConfig('restartEveryMinutes', v)}
                min={5}
                max={1440}
                step={5}
                suffix=" min"
                tooltip="When This Tournament Finishes, A Copy With The Same Settings Opens And Starts This Many Minutes Later. At 1440 Minutes The Copy Starts At The Same Time The Next Day."
              />
            )}

            {/* REPEAT (2026-09-20): one control, last on the form. Does Not
                Repeat, Daily, Weekly or Monthly. Saving with it on writes a
                tournament_schedules row via fn_upsert_tournament_schedule,
                carrying the same recurrenceCadence / recurrenceDayOfMonth keys
                the club tournament modal sends; the engine's spawner creates
                the tournaments from it. It replaces the weekly-only
                Tournament Schedule switch. */}
            <div className="config-toggle">
              <span className="toggle-label">
                <span id="table-config-repeat-label">Repeat</span>
                <HelpPopover label="Repeat">
                  Repeat This Tournament Daily, Weekly Or Monthly With These Settings. With No Start
                  Date And Time Picked, Only The Repeating Schedule Is Created.
                </HelpPopover>
              </span>
              <select
                className="config-select"
                aria-labelledby="table-config-repeat-label"
                value={repeatChoice}
                onChange={(e) => {
                  const next = e.target.value as RepeatChoice;
                  setConfig((prev) =>
                    next === 'none'
                      ? { ...prev, tournamentSchedule: false }
                      : { ...prev, tournamentSchedule: true, scheduleCadence: next }
                  );
                }}
              >
                {REPEAT_CHOICES.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))}
              </select>
            </div>
            {repeatChoice === 'monthly' && (
              <>
                <div className="config-toggle">
                  <span className="toggle-label">
                    <span id="table-config-day-of-month-label">Day Of Month</span>
                    <HelpPopover label="Day Of Month">
                      The Day Of The Month This Tournament Runs, Counted In UTC Like The Start Times
                      Below. A Month That Does Not Have This Day Is Skipped.
                    </HelpPopover>
                  </span>
                  <select
                    className="config-select"
                    aria-labelledby="table-config-day-of-month-label"
                    value={clampDayOfMonth(config.scheduleDayOfMonth)}
                    onChange={(e) =>
                      updateConfig('scheduleDayOfMonth', clampDayOfMonth(e.target.value))
                    }
                  >
                    {DAYS_OF_MONTH.map((day) => (
                      <option key={day} value={day}>
                        {day.toLocaleString()}
                      </option>
                    ))}
                  </select>
                </div>
                {monthlyHint && (
                  <p
                    className="config-free-buy__text"
                    role="note"
                    style={{ padding: '0.35rem 0.5rem 0.6rem' }}
                  >
                    {monthlyHint}
                  </p>
                )}
              </>
            )}
            {repeatChoice !== 'none' && (
              <WeeklyScheduleEditor
                hideDays={repeatChoice !== 'weekly'}
                hideInterval={repeatChoice !== 'weekly'}
                timeZone={scheduleWriteTimeZone()}
                value={{
                  daysOfWeek: config.scheduleDays,
                  startTimesUtc: config.scheduleTimes,
                  mode: config.scheduleMode,
                  intervalMinutes: config.scheduleIntervalMinutes,
                }}
                onChange={(next) =>
                  setConfig((prev) => ({
                    ...prev,
                    scheduleDays: next.daysOfWeek,
                    scheduleTimes: next.startTimesUtc,
                    scheduleMode: next.mode,
                    scheduleIntervalMinutes: next.intervalMinutes,
                  }))
                }
              />
            )}
          </>
        )}
      </div>

      {/* Footer Buttons (tournaments; the cash flow carries its own) */}
      {config.gameMode !== 'regular' && (
        <footer className="config-footer arena-switch arena-ops-keys">
          <button className="btn-template" onClick={handleSaveAsTemplate} disabled={savingTemplate}>
            {savingTemplate ? 'Saving...' : 'Save As Template'}
          </button>
          <button className="btn-save" onClick={handleSave} disabled={saving}>
            {saving ? 'Saving...' : 'Save'}
          </button>
          <button className="btn-start active" onClick={handleStart} disabled={starting}>
            {starting ? 'Starting...' : 'Start'}
          </button>
        </footer>
      )}
    </div>
  );

  /* ITS OWN CHROME CASE (#SmarterDesign, Dan 2026-11-27). Embedded in Table
     Management, where it replaces the Game Board, or on its own route, the
     form prints inside one arena workspace chrome case without duplicating
     Table Management's mast. */
  const frame = (
    <section
      className="arena-case arena-ops-case table-config-page__case"
      aria-labelledby="table-config-title"
    >
      <h2 id="table-config-title" className="arena-section-title">
        {`${gameInfo.name} Setup`}
        <small>Creator</small>
      </h2>
      {content}
    </section>
  );

  if (embedded) return frame;

  return (
    <main className="arena-workspace table-config-page__standalone">
      <ArenaWorkspaceHeader
        area="dashboard"
        title={`${gameInfo.name} Setup`}
        summary="Configure, Validate, Then Publish. Set The Game, The Stakes And The Seats, Then Save The Table Or Start It."
      />
      {frame}
    </main>
  );
}
