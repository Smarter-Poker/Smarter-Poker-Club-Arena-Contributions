import { customCashGameName } from '../../utils/customCashGameName';
import { levelClockNow } from '../../utils/maintenanceLevelClock';
import {
  getTournamentEntryCapacity,
  getTournamentFormatKind,
  isSeatFirstTournamentFormat,
  isKnownTournamentFormat,
  isTournamentEntryUnavailable,
} from '../../utils/tournamentPresentation';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * LOBBY ENTRIES — the thin view-model layer for the line-based lobby (V2)
 * ═══════════════════════════════════════════════════════════════════════════════
 * Normalizes cash tables and tournaments (MTT / Spin / Heads-Up SNG) into a
 * single `LobbyEntry` shape the dense lobby table and the Casino Plaque both
 * read. This is PRESENTATION normalization only — it never replaces the domain
 * rows, which travel alongside on `.raw` so actions (waitlist, register,
 * quick-join) keep receiving exactly what they always received.
 *
 * RULE MEDALLIONS: a medallion is only emitted when the REAL game configuration
 * says the rule is on (TableSettings flags, tournament columns). The name-text
 * fallbacks mirror what DynamicGameCard already shipped — they are existing
 * platform behavior, not new inference.
 */

import {
  lightningLobbyBadge,
  isLightningEligible,
  isLightningVariant,
  type LightningLobbyState,
  type LightningPoolStatus,
  type LightningSwitching,
} from '../../lightning/lightningLobby';
import {
  describeStoredMttStructure,
  type MttStructureDescription,
} from '../../../server/src/tournament/mttStructureDescription';
import { FREE_BUY_HELPER, FREE_BUY_LABEL } from '../../utils/freeBuy';
import { formatGameTitle, formatTournamentTitle } from '../../utils/formatGameTitle';
import {
  isGuaranteedTournament,
  isInLateRegistration,
  isMysteryBountyTournament,
  isPkoTournament,
  isSatelliteTournament,
  offersLateRegistration,
  paysBounties,
  sellsAddOn,
  sellsRebuys,
  sellsReentry,
  STARTING_SOON_WINDOW_MINUTES,
  tournamentClockSpeed,
  tournamentNameConvention,
  type TournamentTraitRow,
} from '../../utils/tournamentFilters';
import { stakesLabel as stakesLabelFor, stakesSortValue } from '../../lib/bettingStructure';
import { FIXED_LIMIT_GAME_NAMES } from '../../lib/fixedLimitNames';
import {
  blindLevelAt,
  blindLevelMinutes,
  parseBlindStructure,
  tournamentLevel,
} from './tournamentFigures';
import { cashBuyInLabel, cashBuyInRange } from '../../lib/cashBuyIn';
import { spinMultiplierLabel } from '../../utils/spinReveal';
import { DAY_COMPLETE_LABEL, isBaggedStatus } from '../../utils/multiDaySchedule';
import { lateRegEndMs } from './lateRegWindow';
import { lateRegCountdown } from './lateRegCountdown';
import { SPIN_TIERS } from '../../config/spinSpec';
import { tournamentRowUnitCents, type TournamentArenaEmbed } from '../tournament/details/types';
import { DIAMOND_UNIT_CENTS } from '../../../server/src/tournament/tournamentUnit';
import { CASH_TEMPLATES, cashTemplateKey, cashTemplateNote } from '../../config/cashGames';
import { isKillVariant, killTableRuleOf } from '../../utils/killPot';

// ─── Raw row shapes (subset the lobby queries actually select) ─────────────
/* Extends CashFeatureSource so the medallion columns travel on the same row
   the lobby already fetches. Interfaces hoist, so the declaration below is in
   scope here. */
export interface LobbyTableRow extends CashFeatureSource {
  id: string;
  name: string;
  game_variant: string;
  stakes?: string;
  small_blind: number;
  big_blind: number;
  min_buy_in: number;
  max_buy_in: number;
  current_players: number;
  max_players: number;
  status: string;
  /* ── LOBBY FLAGS ────────────────────────────────────────────────────────
     `is_private` is deliberately absent: it does not decorate a row, it
     decides whether the row is returned at all (fn_club_home_in_scope). A
     private table the viewer may not see never reaches this type. */
  is_vip_only?: boolean | null;
  label_as_new?: boolean | null;
  is_featured?: boolean | null;
  hide_club_name?: boolean | null;
  settings?: unknown;
  /* ── THE GAME THIS TABLE BELONGS TO (Operation Table Stakes) ───────────
     Null on a pre-cutover fleet table. On a cluster table get_club_home also
     carries the GAME-wide figures, because R10 (Dan 2026-09-04) says a
     must-move game counts its players like a tournament - "0/6 should never
     be a thing" - and the board shows one row per game, never per table. */
  cluster_id?: string | null;
  role?: 'main' | 'feeder' | null;
  main_index?: number | null;
  lifecycle?: string | null;
  cluster_must_move?: boolean | null;
  cluster_template?: string | null;
  /** The game's ruleset rules_profile (the chain's cluster embed). */
  cluster_rules_profile?: string | null;
  /** `cash_games.handedness` when the read embeds it; else the table's max_players. */
  cluster_handedness?: number | null;
  cluster_state?: string | null;
  cluster_players?: number | null;
  cluster_tables?: number | null;
  /**
   * Stamped by withClusterFigures: this is the one table of its game that
   * stands for the game on the board. It is NOT a database column - no read
   * carries it - because the answer is a property of the whole cluster and a
   * single row cannot hold it. See clusterFronts.
   */
  cluster_front?: boolean | null;
  /**
   * `cash_games.enabled`, when the read carried it (the club-home chain embeds
   * the game row). A disabled game is not taking players: its door,
   * fn_cash_game_join, refuses with GAME_CLOSED, so the board says Closed
   * rather than offering a Join that can only fail.
   */
  cluster_enabled?: boolean | null;
  /**
   * LIGHTNING PHASE 6. `cash_games.cluster_mode` when the read carried it
   * (the club-home chain embeds it with the game row), and the Cluster's
   * Lightning pool state, which the board reads only for a Cluster whose mode
   * is already Lightning. Absent on every other row: the card says MUST MOVE.
   */
  cluster_mode?: string | null;
  cluster_lightning?: LightningLobbyState | null;
  /** Selected by realtime payloads; the fetches filter it to false and omit it. */
  is_deleted?: boolean | null;
}

export interface LobbyTournamentRow {
  add_on_available?: boolean | null;
  addon_period_triggered?: boolean | null;
  addon_from_start?: boolean | null;
  addon_period_started_at?: string | null;
  addon_period_ends_at?: string | null;
  /** The event's own synchronized break, read by the lobby countdown (lateRegCountdown). */
  on_break?: boolean | null;
  break_ends_at?: string | null;
  /** False opts a tournament out of the hourly break; absent means it takes them. */
  synchronized_breaks?: boolean | null;
  format_contract?: unknown;
  id: string;
  name: string;
  game_type: string;
  buy_in_amount: number;
  buy_in_fee: number;
  guaranteed_prize: number | null;
  start_time: string;
  status: string;
  current_players: number;
  max_players: number | null;
  tournament_type?: string | null;
  satellite_target_id?: string | null;
  satellite_target?: string | null;
  type?: string | null;
  starting_chips: number;
  late_reg_mins?: number | null;
  late_reg_levels?: number | null;
  rebuy_levels?: number | null;
  prize_pool_finalized?: boolean | null;
  started_at?: string | null;
  current_level?: number | null;
  /**
   * JSON text. MTT and SNG rows write `durationMinutes`; Spin rows write
   * `duration` in SECONDS (TournamentRecurringService.createSpin). Read both —
   * see blindLevelMinutes in tournamentFigures.
   */
  blind_structure?: string | null;
  level_started_at?: string | null;
  /**
   * Drawn at START, never at creation (TournamentManagerBase). A registering
   * Spin carries null here by design, which is why the card advertises the
   * ladder ceiling until the wheel has actually turned.
   */
  spin_multiplier?: number | null;
  /**
   * For a Spin this is `buy_in_amount x spin_multiplier`, written at start
   * beside the multiplier — so it is exactly as secret as the multiplier is,
   * and it goes through the same reveal gate. Before the draw it is 0.
   */
  prize_pool?: number | null;
  /**
   * Bounty facts, selected since 2026-08-25 so the shared buy-in card can show
   * the same Bounty row here that it shows on the tournament details page.
   * They were read through `as any` casts before the columns were in the
   * SELECT at all, so the row silently rendered without them.
   */
  is_bounty?: boolean | null;
  bounty_amount?: number | null;
  is_pko?: boolean | null;
  is_mystery_bounty?: boolean | null;
  /**
   * All In Or Fold (tournaments column since 20260822100000). Read by the
   * freeroll second title (freeBuyKindLabel): a Free Buy running AoF must say
   * so under its name (Dan 2026-11-07).
   */
  all_in_or_fold?: boolean | null;
  /* Same four flags as a cash row, plus is_pinned, which is what actually
     holds a tournament at the top of the board. */
  is_vip_only?: boolean | null;
  label_as_new?: boolean | null;
  hide_club_name?: boolean | null;
  is_pinned?: boolean | null;
  /**
   * The event's arena as TOURNAMENT_ARENA_EMBED reads it (#5050): the one
   * source of which asset a Spin is drawn in. A row read without it (the fast
   * path, a realtime insert) reads as chips, as it always has.
   */
  arena?: TournamentArenaEmbed['arena'];
  /**
   * DIAMOND PHASE 9: the top multiplier of the table a Diamond Spin's creation
   * pinned, read by fn_poker_diamond_spin_ceilings (withDiamondSpinCeilings).
   * Never set on a chip row.
   */
  diamond_spin_ceiling?: number | null;
}

// ─── View model ────────────────────────────────────────────────────────────
export type LobbyEntryKind = 'cash' | 'mtt' | 'spin' | 'sng' | 'unknown';

export type LobbyStatusKey =
  | 'open'
  | 'full'
  | 'waitlist'
  | 'registering'
  | 'late_reg'
  | 'starting_soon'
  | 'running'
  | 'completed'
  | 'closed';

export interface RuleMedallion {
  key: string;
  /** Short label on the medallion, e.g. "RUN IT TWICE". */
  label: string;
  /** Small secondary value, e.g. "10%" for bomb pot frequency. */
  detail?: string;
  /** Tooltip / accessible explanation. */
  tip: string;
}

export interface LobbyEntry {
  id: string;
  kind: LobbyEntryKind;
  name: string;
  /** Short game label, e.g. "NLH", "PLO5". */
  gameLabel: string;
  /** Long variant name, e.g. "No Limit Hold'em". */
  variantLabel: string;
  /** "$1 / $2" for cash; null for tournaments. */
  stakesLabel: string | null;
  stakesValue: number; // big blind (cash) or total buy-in (tournament) — numeric sort key
  buyInLabel: string;
  buyInValue: number;
  guaranteeLabel: string | null;
  guaranteeValue: number;
  /** Initial registrations plus rebuys; independent of remaining players. */
  entryCount?: number | null;
  entryCountStale?: boolean;
  players: number;
  capacity: number;
  /** Cash board subscription count used to refresh an open waiting list. */
  waitingCount?: number;
  /**
   * Set on the ONE row a must-move game gets on the board (R10). `players`
   * is then the count inside the whole game and `capacity` is 0: the game
   * has no ceiling a single table would have, and the meter must never print
   * "x/6" for it. `tables` is how many are open right now.
   */
  game?: {
    id: string;
    mustMove: boolean;
    template: string | null;
    /**
     * Set only for Short Deck, Omaha Hi-Lo and Pineapple, which never run
     * Lightning (Dan 2026-10-25): their Action or Madness card does not wear
     * the Lightning Games mark.
     */
    noLightning?: true;
    tables: number;
    state: string | null;
    /**
     * LIGHTNING PHASE 6: set only while the Cluster runs as Lightning. The
     * card then says LIGHTNING LIVE with the pool's player count and one
     * word for the pool, and its door is the Lightning route, never a table.
     */
    /** LIGHTNING PHASE 13: `joinsClosed` while an operator has stopped new players. */
    lightning?: { players: number; status: LightningPoolStatus; joinsClosed?: true } | null;
    /**
     * LIGHTNING TRANSITION PHASE 5 (2026-10-26): set only while the game is
     * switching modes - 'starting' in pending_on, 'ending' in pending_off or
     * draining. Its tables are halted until the switch commits, so the card
     * says Lightning Starting or Lightning Ending and its join door is shown
     * disabled. Never set for a Classic game or for Short Deck, Omaha Hi-Lo
     * or Pineapple, which never run Lightning.
     */
    switching?: LightningSwitching;
    /**
     * MADNESS WITHOUT LIGHTNING (Dan 2026-10-24). An ordinary must-move game
     * whose tables play Madness rules - a big blind ante and a VPIP floor -
     * without Lightning. Read from the table's own rule columns, so the card
     * can only say Madness when the engine is actually enforcing it.
     */
    style?: { label: string; note: string } | null;
  };
  startTime: string | null;
  startValue: number; // ms epoch, Infinity when none — numeric sort key
  speedLabel: string | null;
  structureFacts?: MttStructureDescription;
  status: LobbyStatusKey;
  statusLabel: string;
  live: boolean;
  rules: RuleMedallion[];
  /**
   * The lobby-only flags, resolved once so no renderer has to know which
   * column a kind keeps them in. `featured` and `isNew` decorate; `vipOnly`
   * also GATES, and the gate is enforced server-side (see the VIP check in
   * atomic_table_buyin) — this is only the sign on the door.
   *
   * `hideClubName` is carried rather than applied here because whether a club
   * name is shown at all depends on the BOARD: a single-club lobby never
   * prints one, a union board does.
   */
  featured: boolean;
  isNew: boolean;
  vipOnly: boolean;
  hideClubName: boolean;
  /**
   * The owning club's name, but ONLY when it is worth printing: a union board
   * showing another club's game, with `hide_club_name` off. Null everywhere
   * else, including on every single-club board — repeating the name of the
   * club you are standing in on all 46 of its rows is noise.
   *
   * Filled in by the page (which knows which club is being viewed), not by the
   * adapters, which see one row at a time and have no board to compare it to.
   */
  clubLabel: string | null;
  raw: LobbyTableRow | LobbyTournamentRow;
}

/**
 * Names the owning club on an entry, for a board that mixes clubs.
 *
 * Returns the SAME object when there is nothing to add, so the page's entry
 * identity cache is not defeated by a pass that changes nothing — which is the
 * common case, since most clubs are in no union.
 */
export function withClubLabel(
  entry: LobbyEntry,
  viewingClubId: string | null | undefined,
  clubNames: Record<string, string>
): LobbyEntry {
  if (entry.hideClubName) return entry;
  const owner = (entry.raw as { club_id?: string | null }).club_id;
  if (!owner || !viewingClubId || owner === viewingClubId) return entry;
  const name = clubNames[owner];
  if (!name) return entry;
  return { ...entry, clubLabel: name };
}

/** True for the handful of flags that read as decoration on any kind of row. */
function lobbyFlags(r: {
  is_vip_only?: boolean | null;
  label_as_new?: boolean | null;
  is_featured?: boolean | null;
  is_pinned?: boolean | null;
  hide_club_name?: boolean | null;
}) {
  return {
    /* A cash table is featured by `is_featured`; a tournament by `is_pinned`,
       which is the column TournamentPage already sorts on. Two names, one
       meaning — resolved here so the board does not have to branch. */
    featured: r.is_featured === true || r.is_pinned === true,
    isNew: r.label_as_new === true,
    vipOnly: r.is_vip_only === true,
    hideClubName: r.hide_club_name === true,
  };
}

// ─── Display maps (lobby-canonical; DynamicGameCard keeps its legacy copy) ──
const VARIANT_LABELS: Record<string, { short: string; long: string }> = {
  nlh: { short: 'NLH', long: "No Limit Hold'em" },
  plo4: { short: 'PLO', long: 'Pot Limit Omaha' },
  plo5: { short: 'PLO5', long: 'Pot Limit Omaha 5' },
  plo6: { short: 'PLO6', long: 'Pot Limit Omaha 6' },
  plo8: { short: 'PLO8', long: 'Pot Limit Omaha Hi-Lo' },
  /* Long name corrected 2026-09-01: the engine deals CRAZY Pineapple (the
     discard is after the flop). The short code stays PNPL - it is a compact
     column label, not a sentence, and the lobby's own filters key on it. */
  pineapple: { short: 'PNPL', long: 'Crazy Pineapple' },
  short_deck: { short: '6+', long: 'Short Deck' },
  /* OFC removed 2026-08-23. Open Face Chinese is a card-PLACEMENT game with no
     betting rounds and no board; this platform has never dealt one. Every row
     that carried `ofc_pineapple` was a Crazy Pineapple table wearing the wrong
     label - all of them NAMED "Pineapple", all with flop/turn/river streets,
     and HorseFleetManager's own comment called them legacy drift. The bare
     `ofc` variant was never used by a single row. Relabelled by migration
     20260823_retire_ofc_pineapple_variant.sql. */
  /* Limit family (the LIMIT lobby category classifies on these strings).
     Owner ruling, November 14, 2026: limit games are titled "Fixed Limit Holdem 1/2"
     and "OMAHA 4 CARD FIXED LIMIT" ... "OMAHA 8o FIXED LIMIT", never FLH or
     FLO8. `short` is the title word the card prints before the stakes, so it
     carries the whole name; the words come from src/lib/fixedLimitNames.ts. */
  flh: { short: FIXED_LIMIT_GAME_NAMES.flh, long: FIXED_LIMIT_GAME_NAMES.flh },
  limit_holdem: { short: FIXED_LIMIT_GAME_NAMES.flh, long: FIXED_LIMIT_GAME_NAMES.flh },
  flo4: { short: FIXED_LIMIT_GAME_NAMES.flo4, long: FIXED_LIMIT_GAME_NAMES.flo4 },
  flo5: { short: FIXED_LIMIT_GAME_NAMES.flo5, long: FIXED_LIMIT_GAME_NAMES.flo5 },
  flo6: { short: FIXED_LIMIT_GAME_NAMES.flo6, long: FIXED_LIMIT_GAME_NAMES.flo6 },
  flo8: { short: FIXED_LIMIT_GAME_NAMES.flo8, long: FIXED_LIMIT_GAME_NAMES.flo8 },
  limit_omaha: { short: FIXED_LIMIT_GAME_NAMES.flo8, long: FIXED_LIMIT_GAME_NAMES.flo8 },
};

const TOURNEY_VARIANT_KEYS: Record<string, string> = {
  NLH: 'nlh',
  PLO4: 'plo4',
  PLO5: 'plo5',
  PLO6: 'plo6',
  PLO8: 'plo8',
  PINEAPPLE: 'pineapple',
  /* `tournaments.game_type` still ships OFC_PINEAPPLE across the live census
     (advancedFilterSpec records it), because migration
     20260823_retire_ofc_pineapple_variant.sql retired the variant on
     public.tables ONLY. Without a key here variantDisplay fell through to its
     fallback and the Game Type column printed the raw enum: "OFC_PINEAPPLE". */
  OFC_PINEAPPLE: 'pineapple',
  SHORT_DECK: 'short_deck',
  PLO: 'plo4',
  /* LIMIT (2026-08-31). Limit tournaments became creatable the day these were
     added; without a key here `variantDisplay` falls through to its own
     fallback and prints the raw enum as BOTH labels, so a Fixed Limit Hold'em
     event would have read "FLH" / "FLH" on the card instead of
     "FLH" / "Fixed Limit Hold'em" — the identical defect this map already
     records for OFC_PINEAPPLE. The two legacy spellings are here for the same
     reason `variantKey` still folds them: a row written before the `flh` /
     `flo8` names settled must still be able to name its own game. */
  FLH: 'flh',
  FLO8: 'flo8',
  LIMIT_HOLDEM: 'flh',
  LIMIT_OMAHA: 'flo8',
};

/**
 * A chip total, printed to the cent only when it HAS cents.
 *
 * Tournament prices are whole by construction (splitBuyIn keeps the total
 * whole and takes the fee out of it), but a buy-in plus a fractional fee can
 * land on 1.10, and rounding that to "1" understates what the player pays.
 */
export function formatChipTotal(n: number): string {
  const v = Number(n);
  if (!Number.isFinite(v)) return '0';
  const rounded = Math.round(v * 100) / 100;
  return Number.isInteger(rounded)
    ? rounded.toLocaleString('en-US')
    : rounded.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function variantDisplay(variant?: string): { short: string; long: string } {
  const key = (variant || '').toLowerCase();
  return (
    VARIANT_LABELS[key] ||
    VARIANT_LABELS[TOURNEY_VARIANT_KEYS[(variant || '').toUpperCase()] || ''] || {
      short: (variant || 'NLH').toUpperCase(),
      long: variant || "No Limit Hold'em",
    }
  );
}

// ─── Settings parsing (string-or-object, same tolerance as the cards) ──────
export function parseTableSettings(settings: unknown): Record<string, unknown> {
  if (!settings) return {};
  if (typeof settings === 'string') {
    try {
      return JSON.parse(settings) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  if (typeof settings === 'object') return settings as Record<string, unknown>;
  return {};
}

const on = (s: Record<string, unknown>, ...keys: string[]) => keys.some((k) => s[k] === true);
const num = (s: Record<string, unknown>, ...keys: string[]): number | null => {
  for (const k of keys) {
    const v = Number(s[k]);
    if (Number.isFinite(v) && v > 0) return v;
  }
  return null;
};

// ─── Cash rule medallions — driven by the REAL table configuration ─────────
/**
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY THIS READS COLUMNS AND NOT `settings` (Dan 2026-08-25)
 * ───────────────────────────────────────────────────────────────────────────
 * "you need to add any table specifics and attributes tags next to the buy in
 *  ... Not one NLH table has this currently." Not one PLO table either.
 *
 * The medallions were already being rendered. They were reading the wrong
 * place. Every one of the 46 live cash tables carries `settings = {}` — an
 * empty object — because TableConfigPage writes the host's choices to
 * top-level COLUMNS on `tables`, and only CreateTableModal ever wrote the JSON
 * blob. So `parseTableSettings` returned {} and every medallion was false, on
 * every table, forever. Measured on production 2026-08-25: 43 of 46 tables run
 * it twice, 3 offer insurance, 1 runs bomb pots — and the lobby showed none of
 * it.
 *
 * The columns are also TRIPLICATED (`run_it_twice` / `run_it_twice_enabled` /
 * `allow_run_it_twice`; `straddle_enabled` / `allow_straddle` /
 * `enable_straddle`) and they DISAGREE on live rows.
 *
 * 2026-08-29: the bomb-pot pair named here is GONE. This comment was the
 * evidence that `bomb_pot_enabled` and `bomb_pots` disagreed, and measuring it
 * settled the argument — `bomb_pots` was false on both of the only two
 * bomb-pot tables on the platform and true on none of 97,944 rows, so it said
 * "no bomb pots here" about every table that had them. Nothing wrote it and
 * nothing read it, so it was DROPPED rather than repaired: a second spelling of
 * a boolean has no correct value, only a currently-less-wrong one.
 * `bomb_pot_enabled` is now the only spelling.
 *
 * So a card cannot pick a spelling and hope. Each predicate below
 * is the one the game server itself evaluates, cited to the line, because the
 * only defensible thing for a lobby to print is what the engine will actually
 * do when you sit down.
 *
 * Settings-blob keys are still read as a fallback, so a table created through
 * CreateTableModal (which does write JSON) keeps working.
 * ═══════════════════════════════════════════════════════════════════════════
 */
export interface CashFeatureSource {
  /* The engine's own select list — server/src/services/supabase/tables.ts. */
  run_it_twice?: boolean | null;
  run_it_twice_enabled?: boolean | null;
  allow_run_it_twice?: boolean | null;
  insurance_enabled?: boolean | null;
  straddle_enabled?: boolean | null;
  straddle_type?: string | null;
  auto_utg_straddle?: boolean | null;
  bomb_pot_enabled?: boolean | null;
  bomb_pot_frequency?: number | null;
  bomb_pot_double_board?: boolean | null;
  /* BOMB POT STANDARDIZATION 2026-08-27: canonical board count (1-3) and
     trigger mode ('every_n_hands' | 'once_per_orbit' | 'timed' |
     'bomb_pot_only'), plus the timed interval. */
  bomb_pot_board_count?: number | null;
  bomb_pot_trigger_mode?: string | null;
  bomb_pot_interval_seconds?: number | null;
  /** VARIANT OVERRIDE (spec §10.1): the bomb hand's game when it differs. */
  bomb_pot_variant?: string | null;
  /** Lobby ante disclosure (spec §15.1): BB multiple and fixed override. */
  bomb_pot_ante_multiplier?: number | null;
  bomb_pot_ante_fixed?: number | null;
  /* KILL POTS (rule manifest kill-v1): 'off' | 'half' | 'full', and the scoop
     threshold in base big blinds. The engine honours them at a fixed-limit
     cash table only, so the medallion needs the variant beside them. */
  kill_mode?: string | null;
  kill_threshold_bb?: number | null;
  game_variant?: string | null;
  ante_enabled?: boolean | null;
  big_blind_ante_enabled?: boolean | null;
  ante?: number | null;
  seven_deuce_enabled?: boolean | null;
  seven_deuce_amount?: number | null;
  time_bank_enabled?: boolean | null;
  all_in_or_fold?: boolean | null;
  /* Shipped by get_club_home since 2026-08-25. Every one of these was already
     written by the table creation page and enforced by the engine; the lobby
     simply never received them, so a Cap table and an uncapped one looked
     identical on the board. */
  cap_enabled?: boolean | null;
  cap_bb?: number | null;
  no_rathole?: boolean | null;
  pineapple_holdem?: boolean | null;
  is_anonymous?: boolean | null;
  restrict_observers?: boolean | null;
  /* NIT GAME. The switch, then the three numbers it governs. */
  nit_game?: boolean | null;
  maintain_percent_min?: number | null;
  maintain_hands?: number | null;
  career_percent_min?: number | null;
  /**
   * Legacy JSONB. All 50 live tables carry `{}` and get_club_home stopped
   * sending it on 2026-08-25 - the fields are columns now. Kept optional
   * because other callers (TableService's `select('*')`) still hand it over,
   * and parseTableSettings still reads it as a last-resort fallback.
   */
  settings?: unknown;
}

/** A tri-state column: true / false / absent. Absent is NOT false. */
const col = (v: unknown): boolean | undefined =>
  v === true ? true : v === false ? false : undefined;

export function cashRuleMedallions(row: CashFeatureSource): RuleMedallion[] {
  const s = parseTableSettings(row.settings);
  const rules: RuleMedallion[] = [];

  /* ServerTableEngineBase: `(run_it_twice ?? true) && (allow_run_it_twice ??
     true) || run_it_twice_enabled`, and then `&& !insurance_enabled` —
     insurance takes priority and silently switches RIT off. A card that
     printed both would be promising something the table will refuse. */
  const insurance = col(row.insurance_enabled) ?? on(s, 'insurance_enabled', 'allInInsurance');
  const ritConfigured =
    ((col(row.run_it_twice) ?? true) && (col(row.allow_run_it_twice) ?? true)) ||
    (col(row.run_it_twice_enabled) ?? false) ||
    on(s, 'run_it_twice', 'runItTwice');

  if (insurance) {
    rules.push({
      key: 'insurance',
      label: 'INSURANCE',
      tip: 'All-in insurance is offered here. Insurance and run it twice cannot both be on, so this table does not run it twice',
    });
  } else if (ritConfigured) {
    rules.push({
      key: 'rit',
      label: 'RUN IT TWICE',
      /* No ALWAYS variant. `run_it_mode` has the values 'mandatory_twice' and
         'mandatory_three', but nothing in the engine reads that column — the
         runout always asks and always needs every all-in player to agree. A
         MANDATORY badge would describe a feature the platform does not have. */
      tip: 'All-in players may agree to run the remaining cards more than once',
    });
  }

  /* ServerTableEngineDealing / ServerTableEngineSeating both gate on
     `straddle_enabled` alone, and refuse a straddle when it is false. On every
     live row today that column is false while `allow_straddle` and
     `enable_straddle` are true — the club-level and legacy spellings, which
     the engine never loads. Reading those would put a STRADDLE chip on 46
     tables that reject a straddle. */
  if (col(row.straddle_enabled) ?? on(s, 'straddle_enabled', 'straddle')) {
    const auto = col(row.auto_utg_straddle) === true;
    rules.push({
      key: 'straddle',
      label: auto ? 'AUTO STRADDLE' : 'STRADDLE',
      tip: auto
        ? 'Under the gun posts a straddle every hand'
        : 'Players may straddle from under the gun',
    });
  }

  /* `bomb_pot_enabled` with a frequency of 0 deals no bomb pots in the legacy
     every-N-hands mode — the engine requires both. BOMB POT STANDARDIZATION
     2026-08-27 (spec §15.1): the other trigger modes carry their own cadence,
     so each mode gets its own badge detail — players must see the bomb
     frequency, board count and mode BEFORE they sit. */
  const bombOn = col(row.bomb_pot_enabled) ?? on(s, 'bomb_pot_enabled', 'bombPot');
  const bombFreq =
    Number(row.bomb_pot_frequency) || num(s, 'bomb_pot_frequency', 'bombPotFrequency') || 0;
  const bombMode =
    (typeof row.bomb_pot_trigger_mode === 'string' && row.bomb_pot_trigger_mode) ||
    (typeof s.bomb_pot_trigger_mode === 'string' && s.bomb_pot_trigger_mode) ||
    'every_n_hands';
  const bombBoards =
    Number(row.bomb_pot_board_count) ||
    num(s, 'bomb_pot_board_count') ||
    (col(row.bomb_pot_double_board) === true || s.bomb_pot_double_board === true ? 2 : 1);
  const bombIntervalMin = Math.round(
    (Number(row.bomb_pot_interval_seconds) || num(s, 'bomb_pot_interval_seconds') || 0) / 60
  );
  const bombModeLive =
    bombMode === 'bomb_pot_only' ||
    bombMode === 'once_per_orbit' ||
    (bombMode === 'timed' && bombIntervalMin > 0) ||
    (bombMode === 'every_n_hands' && bombFreq > 0);
  if (bombOn && bombModeLive) {
    // VARIANT OVERRIDE (spec §10.1/§15.1): "NLH • PLO4 bomb pots" must be
    // visible before a player sits. Named in the tip when set.
    const bombVariant =
      (typeof row.bomb_pot_variant === 'string' && row.bomb_pot_variant) ||
      (typeof s.bomb_pot_variant === 'string' && s.bomb_pot_variant) ||
      '';
    const variantTip = bombVariant ? `, played as ${bombVariant.toUpperCase()}` : '';
    // Ante disclosure (spec §15.1): a fixed amount wins over the BB multiple.
    const bombAnteFixed = Number(row.bomb_pot_ante_fixed) || num(s, 'bomb_pot_ante_fixed') || 0;
    const bombAnteBB =
      Number(row.bomb_pot_ante_multiplier) ||
      num(s, 'bomb_pot_ante_multiplier', 'bomb_pot_ante_bb') ||
      0;
    const anteTip =
      bombAnteFixed > 0
        ? `, ${bombAnteFixed.toLocaleString()} ante`
        : bombAnteBB > 0
          ? `, ${bombAnteBB}x BB ante`
          : '';
    const boardsTip =
      (bombBoards >= 3
        ? ', dealt on three boards'
        : bombBoards === 2
          ? ', dealt on two boards'
          : '') +
      variantTip +
      anteTip;
    const byMode: Record<string, { label: string; detail?: string; tip: string }> = {
      every_n_hands: {
        label: 'BOMB POTS',
        detail: `1 IN ${bombFreq}`,
        tip: `A bomb pot every ${bombFreq} hands${boardsTip}`,
      },
      once_per_orbit: {
        label: 'BOMB POTS',
        detail: 'EVERY ORBIT',
        tip: `A bomb pot once per dealer-button orbit${boardsTip}`,
      },
      timed: {
        label: 'BOMB POTS',
        detail: `EVERY ${bombIntervalMin} MIN`,
        tip: `A bomb pot every ${bombIntervalMin} minutes${boardsTip}`,
      },
      bomb_pot_only: {
        label: 'BOMB POT ONLY',
        /* Two boards is what a bomb pot IS here, so saying it tells the player
           nothing they did not already know (Dan 2026-09-07, item 7D: "because
           all bomb pots are double board, it doesn't need to say double
           board"). Three is a real departure from the default, so three still
           speaks. The tip below still spells the board count out for anyone
           who wants the number. */
        detail: bombBoards >= 3 ? 'TRIPLE BOARD' : undefined,
        tip: `Every hand is a bomb pot${boardsTip}`,
      },
    };
    const b = byMode[bombMode] ?? byMode.every_n_hands;
    rules.push({ key: 'bomb', label: b.label, detail: b.detail, tip: b.tip });
  }

  /* KILL POTS (kill-v1). ServerTableEngineBase.killSettingsFromTable reads
     kill_mode and kill_threshold_bb and honours them at an flh / flo8 cash
     table only, and the database accepts a mode other than 'off' only while
     the capability is live. So the medallion is the row's own column, on a
     fixed-limit card, and nothing else: a row that did not carry the column
     says nothing rather than guessing. */
  const kill = killTableRuleOf(row);
  if (kill && isKillVariant(row.game_variant)) {
    const full = kill.mode === 'full';
    rules.push({
      key: 'kill',
      label: full ? 'KILL' : 'HALF KILL',
      detail: `${kill.thresholdBb}BB`,
      tip: `Win every pot of a hand worth ${kill.thresholdBb} big blinds or more and you post a kill blind; the next hand plays at ${full ? 'double' : 'one and a half times the'} limits`,
    });
  }

  if (col(row.ante_enabled) ?? on(s, 'ante_enabled')) {
    const amt = Number(row.ante) || num(s, 'ante_amount') || 0;
    // The engine reads this column, not the table name or legacy settings.
    // A narrow/cached row may omit it until the full table read arrives; an
    // absent mode cannot promise that every player pays a Madness ante.
    const bigBlindAnte = row.big_blind_ante_enabled;
    const perPlayerAnte = bigBlindAnte === false || bigBlindAnte === null;
    rules.push({
      key: 'ante',
      label: bigBlindAnte === true ? 'BIG BLIND ANTE' : 'ANTE',
      detail: amt > 0 ? amt.toLocaleString() : undefined,
      tip:
        bigBlindAnte === true
          ? amt > 0
            ? `The player in the big blind antes ${amt.toLocaleString()} a hand`
            : 'The player in the big blind pays the ante'
          : amt > 0
            ? perPlayerAnte
              ? `Every player antes ${amt.toLocaleString()} a hand`
              : `An ante of ${amt.toLocaleString()} is in play`
            : 'Antes are in play',
    });
  }

  if (col(row.seven_deuce_enabled) ?? on(s, 'seven_deuce_enabled')) {
    const amt = Number(row.seven_deuce_amount) || num(s, 'seven_deuce_amount') || 0;
    rules.push({
      key: 'seven_deuce',
      label: 'SEVEN DEUCE',
      detail: amt > 0 ? amt.toLocaleString() : undefined,
      tip: 'Win with seven-deuce and every player pays you a bonus',
    });
  }

  if (col(row.time_bank_enabled) ?? on(s, 'time_bank_enabled')) {
    rules.push({
      key: 'time_bank',
      label: 'TIME BANK',
      tip: 'Extra time is available for a big decision',
    });
  }

  if (col(row.all_in_or_fold) === true) {
    rules.push({
      key: 'all_in_or_fold',
      label: 'ALL IN OR FOLD',
      tip: 'The only actions are all in and fold',
    });
  }

  /* ── THE FOUR THAT BECAME REAL (2026-08-25) ─────────────────────────────
     Each of these was on the "deliberately not here" list below until the
     engine or the seat sale actually started enforcing it. They are cited to
     their enforcer, and each comes back only because a player who reads the
     chip and sits down will now get what it promised. */

  /* ServerTableEngineTurns: a bet is clamped to cap_bb big blinds once
     cap_enabled is on. */
  if (col(row.cap_enabled) === true) {
    const capBB = Number(row.cap_bb) || 0;
    rules.push({
      key: 'cap',
      label: 'CAP',
      detail: capBB > 0 ? `${capBB}BB` : undefined,
      tip:
        capBB > 0
          ? `Betting is capped at ${capBB} big blinds a hand`
          : 'Betting is capped each hand',
    });
  }

  /* CHIP CONTINUITY (2026-09-04): there is no medallion for the rejoin
     floor any more, because it is no longer a per-table feature. Every cash
     table carries it (OPORD 1.3 section 6.1: no badge, no lobby tag). */

  /* ServerTableEngineBase.dealtGameVariant maps a Hold'em table with this
     column on to a three-card Pineapple deal. */
  if (col(row.pineapple_holdem) === true) {
    rules.push({
      key: 'pineapple',
      label: 'PINEAPPLE',
      tip: 'Three cards are dealt and one is discarded after the flop',
    });
  }

  /* EngineWebSocketServer refuses an observer socket when this is on. */
  if (col(row.restrict_observers) === true) {
    rules.push({
      key: 'restrict_observers',
      label: 'NO RAILBIRDS',
      tip: 'Only seated players may watch this table',
    });
  }

  /* NIT GAME. fn_nit_check is the enforcer: career VPIP at the door
     (atomic_table_buyin) and table VPIP between hands (fn_nit_evictions, read
     by the dealing loop). The chip states the numbers rather than just the
     name, because "NIT GAME" alone tells a player nothing about whether they
     would survive it. The switch is the master: with it off the three numbers
     do nothing, so a table carrying stale numbers must not advertise them. */
  if (col(row.nit_game) === true) {
    const career = Number(row.career_percent_min) || 0;
    const maintain = Number(row.maintain_percent_min) || 0;
    const hands = Number(row.maintain_hands) || 0;
    const parts: string[] = [];
    if (career > 0) parts.push(`${career}% career`);
    if (maintain > 0) parts.push(`${maintain}% here`);
    rules.push({
      key: 'nit_game',
      label: 'NIT GAME',
      detail: parts.length ? parts.join(' / ') : undefined,
      tip:
        parts.length === 0
          ? 'This table penalises tight play'
          : [
              career > 0 ? `A career VPIP of ${career}% or more is needed to take a seat` : '',
              maintain > 0
                ? `Play under ${maintain}% VPIP over ${hands || 10} hands here and you are stood up`
                : '',
            ]
              .filter(Boolean)
              .join('. '),
    });
  }

  /* The engine substitutes seat aliases for names at an anonymous table. */
  if (col(row.is_anonymous) === true) {
    rules.push({
      key: 'anonymous',
      label: 'ANONYMOUS',
      tip: 'Player names are hidden at this table',
    });
  }

  /* NO "DOUBLE BOARD" MEDALLION (removed 2026-09-07, Dan item 7D).
     It was the same default restated a second time: a table with bomb pots
     already shows a BOMB POTS medallion, and every bomb pot on this platform
     runs two boards, so this chip spent a slot in a crowded row telling the
     player something that is true of every bomb pot they will ever sit in.
     A TRIPLE BOARD table is genuinely different and still says so, from the
     bomb medallion above.

     The flag itself is untouched and still read everywhere it means something
     - the board count in the rules modal, the second board on the felt, the
     filters. This is a copy rule about a badge, not a change to the game. */

  /* ── FOUR MEDALLIONS DELIBERATELY NOT HERE ──────────────────────────────
     Dan asked for VPIP and for a minimum-hands rule, and the honest answer is
     that this platform does not have either yet:

       CALL TIME   - `calltime_enabled` has no reader anywhere, and the old
                     medallion read `call_time_enabled`, a name that is not
                     even a column.

     VPIP AND MIN HANDS LEFT THIS LIST on 2026-08-25. They were never a chip of
     their own: they are the NIT GAME rule, which now has an enforcer at the
     door (atomic_table_buyin, career VPIP) and one between hands
     (fn_nit_evictions, VPIP at this table over maintain_hands). The chip above
     prints the actual thresholds, because "NIT GAME" on its own tells a player
     nothing about whether they would survive it.

     NO RATHOLE LEFT THIS LIST on 2026-08-25, when atomic_table_buyin started
     enforcing it. That is the bar: a chip appears the day something refuses to
     let a player do the thing the chip forbids, and not a day earlier.

     They come back the moment the engine enforces them, and not before: a
     lobby chip is a promise about what happens when you sit down.

     The name-substring fallbacks are gone with them. A table CALLED
     "NLH 25/50 INSURANCE TEST" whose insurance column is off is a
     misconfigured table, not an insurance table, and guessing from its title
     is how the lobby ends up disagreeing with the felt. */
  return rules;
}

// ─── Tournament trait medallions — from real columns + house name convention ─
/* The house naming convention (it was `detectTourneyType` here) moved to
   utils/tournamentFilters on 2026-09-22 with its history, beside the trait
   predicates, so the medallions and the Advanced Filters chips read one
   convention and one set of trait rules. */

/** The clock-speed words the MTT medallions have always printed. */
const MTT_SPEED_LABEL: Partial<Record<string, string>> = {
  hyper_turbo: 'Hyper Turbo',
  turbo: 'Turbo',
  slow: 'Slow',
  standard: 'Regular',
};

/** Legacy seat-first naming convention only; MTTs use their recorded clock. */
export function tournamentSpeed(name: string): string | null {
  const l = (name || '').toLowerCase();
  /* A FEEDER DOES NOT INHERIT ITS TARGET'S SPEED (2026-09-03). This reads the
     name, and a satellite heads-up is named after the event it feeds - so
     "Sunday $200 Deep Stack Satellite Heads-Up" read as 'Deepstack' while
     actually running a 300-chip turbo stack on three-minute levels, and the
     target's own Satellites tab called the same game "Hyper". Two surfaces,
     two labels, neither true. The word that describes the TARGET is dropped
     from the part of the name after "satellite"; what is left is the feeder's
     own speed if it names one, and stackDepthLabel's structural read if not. */
  const own = l.includes('satellite') ? l.slice(l.indexOf('satellite')) : l;
  if (own.includes('hyper')) return 'Hyper';
  if (own.includes('turbo')) return 'Turbo';
  if (own.includes('deep')) return 'Deepstack';
  return null;
}

export function tournamentMedallions(
  t: LobbyTournamentRow,
  structureFacts?: MttStructureDescription
): RuleMedallion[] {
  const rules: RuleMedallion[] = [];
  const type = tournamentNameConvention(t.name);
  const l = (t.name || '').toLowerCase();
  /* THE COLUMNS OUTRANK THE NAME (2026-08-26). is_pko, is_bounty and
     is_mystery_bounty are selected and were declared on the row type, and this
     function read none of them - it substring-matched the title instead. A PKO
     called "Sunday Special" therefore carried a FREEZEOUT medallion, which is
     the opposite of the truth, and with the Rules column gone from the board
     the game panel is the only place that says so at all.

     ONE ANSWER WITH THE FILTER (2026-09-22). Every trait below is decided by
     the trait predicates in utils/tournamentFilters, the functions the
     Advanced Filters chips call, so a PKO chip and a PKO medallion cannot
     disagree. The name convention is the fallback only for a row that does not
     carry the columns, and a trait medallion is shown only on a definite yes. */
  const traits = t as unknown as TournamentTraitRow;
  const isPko = isPkoTournament(traits) === true;
  const isMystery = isMysteryBountyTournament(traits) === true;
  /* The family, named by its most specific known member below. When the PKO
     and mystery flags are carried this is exactly the Bounty chip's answer
     (isOrdinaryBountyTournament); a row carrying is_bounty alone still says
     BOUNTY, which is true of every member. */
  const anyBounty = paysBounties(traits) === true;

  /* FREEROLLS ARE FREE BUY (Dan 2026-09-02): the medallion names the deal a
     freeroll always carries - free to enter, 1-chip rebuys and add-ons. */
  if (type === 'freeroll')
    rules.push({ key: 'freeroll', label: FREE_BUY_LABEL, tip: FREE_BUY_HELPER });
  /* One medallion for the bounty family, most specific first: a PKO is a
     bounty event and a mystery bounty is a bounty event, so pushing all three
     would say the same thing three times on one card. */
  if (isPko)
    rules.push({
      key: 'pko',
      label: 'PKO',
      tip: 'Progressive knockout: half of each bounty grows your own',
    });
  else if (isMystery)
    rules.push({
      key: 'mystery',
      label: 'MYSTERY BOUNTY',
      tip: 'Knockouts award a mystery bounty draw',
    });
  else if (anyBounty)
    rules.push({ key: 'bounty', label: 'BOUNTY', tip: 'A bounty is paid for every knockout' });
  if (isSatelliteTournament(traits) === true)
    rules.push({ key: 'satellite', label: 'SATELLITE', tip: 'Wins seats into a larger event' });

  /* The lobby query selects is_reentry, is_rebuy and add_on_available since
     2026-09-22 - the flags the chip-purchase RPC itself checks - so these read the
     event's terms rather than the words in its title. Before that the fetched
     rows carried none of them, so these came from the name or not at all; and
     the costs they used to read are not evidence (a re-entry is priced from
     rebuy_cost, and a zero cost falls back to the buy-in). */
  const reentry = sellsReentry(traits) === true;
  const rebuy = sellsRebuys(traits) === true;
  const addon = sellsAddOn(traits) === true;
  if (reentry)
    rules.push({ key: 'reentry', label: 'RE-ENTRY', tip: 'Eliminated players may re-enter' });
  if (rebuy) rules.push({ key: 'rebuy', label: 'REBUY', tip: 'Rebuys are available' });
  if (addon) rules.push({ key: 'addon', label: 'ADD-ON', tip: 'An add-on is available' });
  if (
    !reentry &&
    !rebuy &&
    !isPko &&
    !isMystery &&
    !anyBounty &&
    type === 'freezeout' &&
    !l.includes('spin')
  )
    rules.push({ key: 'freezeout', label: 'FREEZEOUT', tip: 'One entry, no rebuys' });

  const formatKind = classifyTournament(t);
  const speed =
    formatKind === 'unknown'
      ? null
      : formatKind === 'mtt'
        ? (MTT_SPEED_LABEL[tournamentClockSpeed(traits, structureFacts) ?? ''] ?? null)
        : tournamentSpeed(t.name);
  if (speed === 'Turbo') rules.push({ key: 'turbo', label: 'TURBO', tip: 'Fast blind levels' });
  if (speed === 'Hyper' || speed === 'Hyper Turbo')
    rules.push({ key: 'hyper', label: 'HYPER', tip: 'Very fast blind levels' });
  if (speed === 'Slow') rules.push({ key: 'slow', label: 'SLOW', tip: 'Longer blind levels' });
  if (speed === 'Deepstack')
    rules.push({ key: 'deepstack', label: 'DEEPSTACK', tip: 'Deep starting stacks' });

  if (isGuaranteedTournament(traits) === true)
    rules.push({
      key: 'gtd',
      label: 'GUARANTEED',
      detail: Number(t.guaranteed_prize).toLocaleString(),
      tip: `The prize pool is guaranteed at ${Number(t.guaranteed_prize).toLocaleString()}`,
    });

  /* The same window the Late Registration chip reads: a finalised prize pool
     has closed it. A row that cannot say whether it was finalised (the fast
     path does not select that column) keeps showing its configured window, as
     it always has, rather than the card changing height when the chain lands.
     The chip treats that row as unknown and hides nothing for it. */
  const lateMins = Number(t.late_reg_mins) || 0;
  const lateLevels = Number(t.late_reg_levels ?? t.rebuy_levels) || 0;
  if (offersLateRegistration(traits) !== false && (lateMins > 0 || lateLevels > 0))
    rules.push({
      key: 'latereg',
      label: 'LATE REG',
      detail: lateLevels > 0 ? `${lateLevels} LVLS` : `${lateMins} MIN`,
      tip:
        lateLevels > 0
          ? `Late registration stays open for ${lateLevels} levels`
          : `Late registration stays open for ${lateMins} minutes`,
    });

  return rules;
}

// ─── Status derivation ─────────────────────────────────────────────────────
// One window, one constant: the badge and the "Starting Soon" filter chip
// read the same minutes so they cannot drift apart.
const STARTING_SOON_MS = STARTING_SOON_WINDOW_MINUTES * 60 * 1000;

/**
 * ── THE WAITLIST WAS HALF-BUILT (Dan 2026-08-25) ──────────────────────────
 *
 * `'waitlist'` has been in LobbyStatusKey since the lobby was written, with a
 * badge colour and a row rail in the stylesheet, and NOTHING EVER RETURNED
 * IT. Meanwhile WaitlistService is complete, the game panel offers Join and
 * Leave Waitlist, and the page already tracks `waitlistedTableIds` — so a
 * player could join a waitlist for a full table and the card would keep
 * saying, flatly, "Full".
 *
 * A full table with people waiting is a different proposition from a full
 * table nobody wants, and the number is the whole reason to join or not. It
 * is passed in rather than read off the row because it lives in its own
 * table: the lobby query fetches the counts once, for every table, in one
 * round trip (see waitlistCountsFor).
 */
export function cashStatus(t: LobbyTableRow, waiting = 0): { key: LobbyStatusKey; label: string } {
  const isFull = t.max_players > 0 && t.current_players >= t.max_players;
  const status = String(t.status || '').toLowerCase();
  if (status === 'closed' || status === 'deleted') return { key: 'closed', label: 'Closed' };
  if (status === 'paused') return { key: 'closed', label: 'Paused' };
  if (isFull && waiting > 0) return { key: 'waitlist', label: `Waitlist ${waiting}` };
  if (isFull) return { key: 'full', label: 'Full' };
  if ((t.current_players || 0) > 0) return { key: 'running', label: 'Running' };
  return { key: 'open', label: 'Seats Available' };
}

/**
 * A running must-move game's STATUS says how many tables it has, and nothing
 * else (Dan 2026-11-08: "STATUS SHOULD JUST SAY HOW MANY TABLES NOT
 * 'WAITLIST 3' UNDER IT"). A second table reads "2 Tables"; one table reads
 * "Running". The waiting list is still counted and still served - it simply
 * is not printed in the status. This replaces the 2026-11-06/07 labels
 * ("2 Tables · Waitlist 3", "Waitlist 3"). The KEY stays 'running' on
 * purpose: a game's door is Join Game, which queues the player on the game's
 * own list, and the 'waitlist' key would swap it for the single-table Join
 * Waitlist button. The second argument is kept so callers need not change.
 */
export function clusterRunningStatus(
  tables: number,
  _waiting = 0
): { key: LobbyStatusKey; label: string } {
  if (tables > 1) return { key: 'running', label: `${tables} Tables` };
  return { key: 'running', label: 'Running' };
}

export function tournamentStatus(
  t: LobbyTournamentRow,
  now = Date.now()
): { key: LobbyStatusKey; label: string } {
  const status = String(t.status || '').toUpperCase();
  if (status === 'COMPLETED') return { key: 'completed', label: 'Completed' };
  if (status === 'CANCELLED') return { key: 'closed', label: 'Cancelled' };
  /* MULTI-DAY, BETWEEN DAYS. Under way, entries closed, nobody dealing: the
     `running` key gives a registered player Return To Tournament and everyone
     else Registration Closed, never Unregister or Register. It must not fall
     to the default below, which would call it Registering. */
  if (isBaggedStatus(status)) return { key: 'running', label: DAY_COMPLETE_LABEL };
  if (!isKnownTournamentFormat(t)) {
    return ['RUNNING', 'LATE_REG', 'LATE_REGISTRATION', 'COMPLETING'].includes(status)
      ? { key: 'running', label: status === 'COMPLETING' ? 'Finishing' : 'Running' }
      : { key: 'closed', label: 'Entry Unavailable' };
  }
  if (
    status === 'RUNNING' ||
    (t.started_at && ['REGISTERING', 'ANNOUNCED', 'STARTING_SOON'].includes(status))
  ) {
    if (
      isInLateRegistration(
        {
          name: formatGameTitle(t.name),
          status: t.status,
          start_time: t.start_time,
          max_players: t.max_players,
          late_reg_mins: t.late_reg_mins,
          late_reg_levels: t.late_reg_levels,
          rebuy_levels: t.rebuy_levels,
          prize_pool_finalized: t.prize_pool_finalized,
          started_at: t.started_at,
          current_level: t.current_level,
          /* An add-on event's entry is decided by its add-on window alone
             (fn_tournament_late_registration_open). Leaving these out judged it
             by its levels, so through the drain and the add-on minute the board
             said Running while the database still admitted players. */
          add_on_available: t.add_on_available,
          addon_from_start: t.addon_from_start,
          addon_period_started_at: t.addon_period_started_at,
          addon_period_ends_at: t.addon_period_ends_at,
        },
        now
      )
    )
      return { key: 'late_reg', label: 'Late Reg Open' };
    return { key: 'running', label: 'Running' };
  }
  /**
   * The lobby query fetches `.in('status', ['REGISTERING','RUNNING','LATE_REG',
   * 'STARTING_SOON'])`, and two of those four had no branch here — they fell
   * all the way to the default and came back "Registering". For a Spin or a
   * Heads-Up that was worse than a wrong badge: the whole seat-first block
   * below was skipped, so a LATE_REG seat-first game never said Filling or
   * Running and never sank to the bottom of the board.
   *
   * LATE_REG is late registration by name, and a seat-first game does not have
   * one — it falls through to the seat logic, which is the right answer for it.
   */
  if (status === 'LATE_REG' || status === 'LATE_REGISTRATION') {
    if (classifyTournament(t) === 'mtt') {
      return isInLateRegistration(t, now)
        ? { key: 'late_reg', label: 'Late Reg Open' }
        : { key: 'running', label: 'Running' };
    }
  }
  if (
    status === 'REGISTERING' ||
    status === 'ANNOUNCED' ||
    status === 'LATE_REG' ||
    status === 'LATE_REGISTRATION' ||
    status === 'STARTING_SOON'
  ) {
    /**
     * SEAT-FIRST GAMES DO NOT HAVE A START TIME (Dan 2026-08-23: "THE STATUS
     * IS BROKEN SAYS 'STARTING SOON' EVEN FOR GAMES THAT ARE FULL").
     *
     * A Spin or Heads-Up starts when its last seat is bought, not at a clock
     * time. The recycler still stamps a start_time on the row, and it is
     * always in the past, so the branch below matched unconditionally and
     * every Spin on the board — empty, half full, or sold out — carried the
     * identical "Starting Soon". The one column meant to tell the games apart
     * told the player nothing.
     *
     * Report what is actually true: how the seats are going.
     */
    const seatFirst = isSeatFirstTournament(t);
    if (seatFirst) {
      const cap = t.max_players || 0;
      const taken = t.current_players || 0;
      /* The COUNT moved out of the badge on 2026-08-25: every seat-first card
         now carries a labelled "Registered 2/3" well of its own (Dan asked for
         it by name), and printing the same fraction twice on a 375px card cost
         a line for nothing. The badge says the STATE; the well says the seats. */
      /* Dan 2026-08-25: "IF A TABLE ALREADY HAS 3 PLAYERS, IT NEEDS TO SAY
         RUNNING NOT STARTING." A seat-first game starts on its last bought
         seat — there is no gap between full and dealing for a player to act
         in, so "Starting" described a state that lasts no time and invited a
         tap that can only fail. Running is also what pushes the card to the
         bottom of the board (see seatFirstJoinable). */
      if (cap > 0 && taken >= cap) return { key: 'running', label: 'Running' };
      return { key: 'registering', label: 'Seats Available' };
    }

    // A passed schedule is not evidence of a start. Only started_at or the
    // running lifecycle above can declare an event running.
    const startMs = t.start_time ? new Date(t.start_time).getTime() : NaN;
    if (Number.isFinite(startMs) && startMs - now <= STARTING_SOON_MS)
      return { key: 'starting_soon', label: 'Starting Soon' };
    return { key: 'registering', label: 'Registering' };
  }
  return { key: 'registering', label: 'Registering' };
}

/* tournamentJoinable was here and is deleted: an exported predicate with no
   caller anywhere in src/ or tests/. seatFirstJoinable covers the only
   question the lobby actually asks. */

// ─── Adapters ──────────────────────────────────────────────────────────────
/**
 * The one table of a cluster that stands for the whole game on the board.
 *
 * A row that withClusterFigures has stamped answers from the stamp, which is
 * the only answer that has seen the whole cluster. A row that has NOT been
 * stamped - a bare realtime payload, a fixture, a caller that skipped the
 * stamp - falls back to the pre-Lightning rule, so nothing that used to work
 * stops working. The fallback cannot recognise a feeder-first cluster's one
 * table, which is exactly why the stamp exists.
 */
export function isClusterFront(
  t: Pick<LobbyTableRow, 'cluster_id' | 'role' | 'main_index'> & {
    cluster_front?: boolean | null;
  }
): boolean {
  if (!t.cluster_id) return false;
  if (t.cluster_front != null) return t.cluster_front === true;
  return t.role === 'main' && Number(t.main_index) === 1;
}

/** A cluster table that is NOT the front is never its own row (R10). */
export function isHiddenClusterMember(
  t: Pick<LobbyTableRow, 'cluster_id' | 'role' | 'main_index'> & {
    cluster_front?: boolean | null;
  }
): boolean {
  return !!t.cluster_id && !isClusterFront(t);
}

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  ONE DEFINITION OF A GAME'S PLAYERS AND TABLES (2026-09-09, must-move audit
 *  lane G; handoff item 5.2)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `fn_cash_cluster_census` is what the controller decides a game's shape
 * from, and since 20260906163151 `get_club_home` and `fn_cash_game_lobby`
 * carry its predicate verbatim:
 *
 *     coalesce(is_deleted, false) = false
 *     AND status IN ('waiting', 'running', 'active')
 *     AND lifecycle <> 'closed'
 *
 * The client had a THIRD answer: `cluster_tables ?? 1` and
 * `cluster_players ?? current_players ?? 0`, a guess for any row the fast
 * path had not painted. Worse, the figure the fast path DID paint never moved
 * again: realtime delivers one `tables` row at a time and carries no
 * game-wide aggregate, the chain reload overlays its rows and keeps the old
 * aggregate, and the fast path does not run on a warm reload at all - so a
 * game's PLAYERS figure was frozen at first paint for the whole visit.
 *
 * So the board now derives both figures from the rows it holds, with the
 * census predicate and nothing else. `tables.current_players` is the seat
 * count `count(table_seats where left_at is null)` denormalised (read on
 * production 2026-09-09: 137 of 137 live cluster tables agree), so summing it
 * over the census tables of a cluster IS the census count, and it moves with
 * every realtime seat transition. A row that carries no figure is a one-row
 * board: the same predicate applied to the row itself.
 *
 * The only way this can disagree with the database is the 200-row cap on
 * both reads, which trims the EMPTIEST tables in scope (both order by
 * current_players first). A trimmed empty feeder would then be one table
 * short on its game's row. The largest scope on production holds 69 tables.
 */
export function isCensusTable(
  t: Pick<LobbyTableRow, 'status' | 'lifecycle'> & { is_deleted?: boolean | null }
): boolean {
  if (t.is_deleted === true) return false;
  const status = String(t.status ?? '').toLowerCase();
  if (status !== 'waiting' && status !== 'running' && status !== 'active') return false;
  /* `lifecycle <> 'closed'` in SQL is NULL, i.e. false, for a null lifecycle;
     the client says the same so the two can never count a table differently. */
  return t.lifecycle != null && String(t.lifecycle) !== 'closed';
}

export interface ClusterFigures {
  players: number;
  tables: number;
}

export type ClusterFigureSource = Pick<
  LobbyTableRow,
  'cluster_id' | 'status' | 'lifecycle' | 'current_players'
> & { is_deleted?: boolean | null };

/** Players and open tables per game, from the rows on the board. */
export function clusterFigures(
  rows: ReadonlyArray<ClusterFigureSource>
): Map<string, ClusterFigures> {
  const out = new Map<string, ClusterFigures>();
  for (const r of rows) {
    if (!r.cluster_id) continue;
    const id = String(r.cluster_id);
    const fig = out.get(id) ?? { players: 0, tables: 0 };
    if (isCensusTable(r)) {
      fig.tables += 1;
      fig.players += Math.max(0, Number(r.current_players) || 0);
    }
    out.set(id, fig);
  }
  return out;
}

export type ClusterFrontSource = Pick<
  LobbyTableRow,
  'id' | 'cluster_id' | 'role' | 'main_index' | 'status' | 'lifecycle'
> & { is_deleted?: boolean | null };

/* LIGHTNING 2.0 PHASE 3. R10 says a game is ONE row on the board, and that row
   used to be identified by a property of the row alone: role = main AND
   main_index = 1. A Lightning-capable Cluster begins life as a single FEEDER
   (the specification's hard requirement; supabase/migrations/20260921025523),
   so it HAS no Main 1 for as long as it has one table, and under the old
   predicate every one of its rows was a hidden cluster member - the game
   simply did not appear.

   Which table stands for a game is therefore a property of the CLUSTER, not
   of a row, and it is answered here the same way fn_cash_cluster_front_table
   answers it in the database: its Main 1 when it has one, otherwise its one
   live table. R10 is unchanged - still exactly one row per game, and for
   every cluster that has a Main 1 row on the board this returns that same
   row, so nothing that looks right today starts looking different.

   The tie-break is the table id rather than age because LobbyTableRow carries
   no created_at, and it does not need one: a cluster with no Main 1 has one
   table, and the tick names a Main 1 within five seconds of it having two.
   What the id guarantees is that the answer is never ambiguous - including
   for the duplicate-main_index case, where two rows claim to be Main 1 and
   the board would otherwise paint the game twice. */
function frontRank(t: ClusterFrontSource): number {
  const main1 = t.role === 'main' && Number(t.main_index) === 1;
  /* A LIVE TABLE OUTRANKS A CLOSED MAIN 1, because fn_cash_cluster_front_table
     says so: it filters `lifecycle <> 'closed' AND NOT is_deleted` before it
     prefers Main 1, so a cluster whose Main 1 has closed fronts on whatever is
     still open. The board cannot reach this - ClubHomePage drops non-census
     cluster rows before stamping - but a realtime payload can.

     THE TWO PREDICATES ARE NOT IDENTICAL, AND THAT IS DELIBERATE. isCensusTable
     also requires a non-terminal `status`; the SQL function asks only about
     `lifecycle`. That gap is not an oversight in either place. The tick's
     worklist must still see a table stranded at lifecycle 'live' with status
     'closed', because repairing exactly that stranding is what the tick is
     for; the board must not, because a game painted on a table nobody can sit
     at is an offer that cannot be taken. They answer the same question for
     two different consumers and they agree wherever a table is not stranded,
     which live is all of them. */
  if (isCensusTable(t)) return main1 ? 0 : 1;
  return main1 ? 2 : 3;
}

/** The one table of each game on the board that stands for that game. */
export function clusterFronts(rows: ReadonlyArray<ClusterFrontSource>): Map<string, string> {
  const best = new Map<string, ClusterFrontSource>();
  for (const r of rows) {
    if (!r.cluster_id) continue;
    const key = String(r.cluster_id);
    const cur = best.get(key);
    if (cur === undefined) {
      best.set(key, r);
      continue;
    }
    const a = frontRank(r);
    const b = frontRank(cur);
    if (a < b || (a === b && String(r.id) < String(cur.id))) best.set(key, r);
  }
  const out = new Map<string, string>();
  for (const [key, row] of best) out.set(key, String(row.id));
  return out;
}

/**
 * Stamp every cluster row with its game's figures, derived from the whole
 * board. The stamp overwrites whatever a read painted: the read's number was
 * true when it was taken, and this one is true now.
 *
 * The same pass stamps cluster_front, for the same reason: it is an answer
 * about the whole cluster and only this function sees the whole board.
 */
export function withClusterFigures<
  T extends ClusterFigureSource &
    ClusterFrontSource & {
      cluster_players?: number | null;
      cluster_tables?: number | null;
      cluster_front?: boolean | null;
    },
>(rows: ReadonlyArray<T>): T[] {
  const figures = clusterFigures(rows);
  const fronts = clusterFronts(rows);
  return rows.map((r) => {
    if (!r.cluster_id) return r;
    const fig = figures.get(String(r.cluster_id));
    if (!fig) return r;
    const front = fronts.get(String(r.cluster_id)) === String(r.id);
    if (
      r.cluster_players === fig.players &&
      r.cluster_tables === fig.tables &&
      r.cluster_front === front
    ) {
      return r;
    }
    return { ...r, cluster_players: fig.players, cluster_tables: fig.tables, cluster_front: front };
  });
}

/** The figures a single row carries, or the one-row board when it carries none. */
function clusterFiguresOf(t: LobbyTableRow): ClusterFigures {
  const players = Number(t.cluster_players);
  const tables = Number(t.cluster_tables);
  if (
    t.cluster_players != null &&
    t.cluster_tables != null &&
    Number.isFinite(players) &&
    Number.isFinite(tables)
  ) {
    return { players: Math.max(0, players), tables: Math.max(0, tables) };
  }
  return clusterFigures([t]).get(String(t.cluster_id)) ?? { players: 0, tables: 0 };
}

/**
 * MADNESS WITHOUT LIGHTNING (Dan 2026-10-24): "JUST A REGULAR PLO5 MADNESS
 * GAME 50% VPIP WITH BB ANTE". Lightning Games own the Madness template, so
 * this game is a Classic must-move game whose tables carry the Madness rules.
 * The card names it Madness from what the engine enforces at the table: a big
 * blind ante and a VPIP floor. Neither is ever set on a plain Classic table.
 */
type StyleRuleRow = { cluster_template?: string | null } & Partial<
  Pick<
    LobbyTableRow,
    'big_blind_ante_enabled' | 'nit_game' | 'maintain_percent_min' | 'bomb_pot_enabled'
  >
>;

/** "Big Blind Ante, <floor>% Minimum VPIP" (the table's own maintain_percent_min) for a Classic table that enforces both, else null. */
function classicAnteFloorNoteOf(t: StyleRuleRow): string | null {
  if (cashTemplateKey(String(t.cluster_template ?? '')) !== 'classic') return null;
  const floor = Number(t.maintain_percent_min) || 0;
  if (t.big_blind_ante_enabled !== true || t.nit_game !== true || floor <= 0) return null;
  return `Big Blind Ante, ${floor}% Minimum VPIP`;
}

/**
 * Madness is the ante and the floor WITH bomb pots. PLO5 and PLO6 Classic
 * carry the ante and the floor without bombs (Dan 2026-10-24: "MAKE ALL PLO5
 * AND PLO6 CLASSIC GAMES ... 50% VPIP AND BB ANTE FOR ALL STAKES"), and they
 * stay Classic.
 */
export function plainMadnessStyleOf(t: StyleRuleRow): { label: string; note: string } | null {
  const note = classicAnteFloorNoteOf(t);
  if (!note || t.bomb_pot_enabled !== true) return null;
  return { label: 'Madness', note };
}

/** What a cash card prints for its style: Madness, or Classic with its ante and floor. */
export function cashRulesStyleOf(t: StyleRuleRow): { label: string; note: string } | null {
  const madness = plainMadnessStyleOf(t);
  if (madness) return madness;
  const note = classicAnteFloorNoteOf(t);
  return note ? { label: 'Classic', note } : null;
}

/** The filter and count key for Madness without Lightning; Lightning Games keep `madness`. */
export const STRAIGHT_MADNESS_STYLE = 'straight_madness';

/**
 * The style a cash game counts and filters under: Classic, Lightning Games
 * (`madness`, historical `action` folded in) or Madness without Lightning.
 */
export function cashStyleKeyOf(t: StyleRuleRow): string | null {
  if (plainMadnessStyleOf(t)) return STRAIGHT_MADNESS_STYLE;
  const historicalKey = String(t.cluster_template ?? '')
    .trim()
    .toLowerCase();
  if (!historicalKey) return null;
  return historicalKey === 'action' ? 'madness' : historicalKey;
}

export function cashEntry(t: LobbyTableRow, waiting: number | null = 0): LobbyEntry {
  const v = variantDisplay(t.game_variant);
  const figures = t.cluster_id ? clusterFiguresOf(t) : null;
  /* LIGHTNING PHASE 6: a Cluster running as Lightning says so, with its pool. */
  const lightning =
    t.cluster_id && figures
      ? lightningLobbyBadge({
          clusterMode: isLightningEligible(
            t.cluster_template,
            t.cluster_handedness ?? t.max_players,
            t.game_variant ?? undefined
          )
            ? t.cluster_mode
            : ['paused', 'frozen', 'dead'].includes(t.cluster_mode ?? '')
              ? t.cluster_mode
              : 'must_move',
          state: t.cluster_lightning,
          boardPlayers: figures.players,
        })
      : null;
  const lightningStatus = lightning && lightning.mode === 'lightning' ? lightning.status : null;
  /* LIGHTNING TRANSITION PHASE 5: the game is switching modes. Only an
     eligible game can be (the mode passed above is must_move for the rest). */
  const switching = lightning?.switching ?? null;
  /* A paused, frozen or dead Cluster is a closed game: no mode word, no join. */
  const modeClosedLabel = lightning?.closedLabel ?? null;
  const cluster =
    t.cluster_id && figures
      ? {
          id: t.cluster_id,
          mustMove: t.cluster_must_move !== false,
          template: t.cluster_template ?? null,
          ...((t.game_variant && !isLightningVariant(t.game_variant)) ||
          (cashTemplateKey(t.cluster_template ?? '') === 'madness' &&
            !isLightningEligible(
              t.cluster_template,
              t.cluster_handedness ?? t.max_players,
              t.game_variant ?? undefined
            ))
            ? { noLightning: true as const }
            : {}),
          ...(cashRulesStyleOf(t) ? { style: cashRulesStyleOf(t) } : {}),
          tables: figures.tables,
          state: t.cluster_state ?? null,
          /* `lightning` is what turns the door into JOIN LIGHTNING, so it is
             set only while the mode is lightning itself. While the game is
             switching (pending_on, pending_off, draining) `switching` is set
             instead and the JOIN GAME door is shown disabled. */
          ...(switching ? { switching } : {}),
          ...(lightning && lightningStatus && lightning.joinLightning
            ? {
                lightning: {
                  players: lightning.players,
                  status: lightningStatus,
                  ...(lightning.joinsClosed ? { joinsClosed: true as const } : {}),
                },
              }
            : {}),
        }
      : null;
  const gamePlayers = figures
    ? lightning && lightningStatus
      ? lightning.players
      : figures.players
    : 0;
  /* R10: a game is never "full" - a full Main opens a feeder - so its status
     is running or open, from the game-wide count, never from one table. A
     game the host has disabled is Closed: its door refuses GAME_CLOSED, and
     a Join that can only fail is not an offer (fix-first, 2026-09-09). */
  const st = cluster
    ? t.cluster_enabled === false
      ? { key: 'closed' as LobbyStatusKey, label: gamePlayers > 0 ? 'Join Closed' : 'Closed' }
      : modeClosedLabel
        ? { key: 'closed' as LobbyStatusKey, label: modeClosedLabel }
        : gamePlayers > 0
          ? clusterRunningStatus(figures?.tables ?? 1, lightningStatus ? 0 : (waiting ?? 0))
          : { key: 'open' as LobbyStatusKey, label: 'Seats Available' }
    : cashStatus(t, waiting ?? 0);
  /* Dan 2026-08-25: the lobby used to print tables.max_buy_in raw, which on 42
     of 46 live tables is 200bb — a ceiling the table's own BuyInModal will not
     sell. cashBuyInRange reports what a player can actually bring. */
  const range = cashBuyInRange(t);
  const minBuy = range.min;
  return {
    id: t.id,
    kind: 'cash',
    name: formatGameTitle(t.name),
    gameLabel: v.short,
    variantLabel: v.long,
    // 2026-08-24: a fixed-limit table is posted by BET size, not blind size —
    // blinds 1/2 IS a "2/4" game. TableConfigPage already names the table and
    // writes `tables.stakes` that way, so building this row from the raw blinds
    // made the lobby list disagree with the table it links to: the row read
    // "1 / 2" and the table called itself "FLH 2/4". Same helper as the create
    // screen, so the two cannot drift again. No-limit and pot-limit rows are
    // unchanged — stakesLabelFor returns the blinds for them.
    // `|| 0` turns a null blind into a CLAIM: stakesLabelFor has no unknown
    // branch, so it printed "0/0" and CasinoPlaque rendered "Blinds 0/0". The
    // field is `string | null` precisely so a row that cannot say its stakes
    // says nothing, which is what cashBuyInLabel already does one line down.
    stakesLabel:
      Number(t.big_blind) > 0
        ? stakesLabelFor(Number(t.small_blind) || 0, Number(t.big_blind), t.game_variant)
        : null,
    /* Sorted by the stakes the row PRINTS (stakesSortValue), so a limit
       "1/2" groups with every other "1/2" on a mixed board. */
    stakesValue: stakesSortValue(Number(t.big_blind) || 0, t.game_variant),
    buyInLabel: cashBuyInLabel(t),
    /* ITEM E audit, 2026-08-26: an unknown range used to sort as buyInValue 0
       — the TOP of an ascending Buy-In sort, as if it were the cheapest game
       on the board. Unknown sinks to the bottom instead (the comparator
       already handles the Infinity-vs-Infinity case). */
    buyInValue: range.unknown ? Infinity : minBuy,
    guaranteeLabel: null,
    guaranteeValue: 0,
    players: cluster
      ? gamePlayers
      : ['closed', 'deleted'].includes(String(t.status).toLowerCase())
        ? 0
        : t.current_players || 0,
    capacity: cluster ? 0 : t.max_players || 0,
    waitingCount: waiting ?? undefined,
    ...(cluster ? { game: cluster } : {}),
    startTime: null,
    startValue: Infinity,
    speedLabel: null,
    status: st.key,
    statusLabel: st.label,
    live: (cluster ? gamePlayers : t.current_players || 0) > 0,
    rules: cluster
      ? [
          ...(modeClosedLabel
            ? []
            : [
                switching && lightning?.label
                  ? {
                      /* LIGHTNING TRANSITION PHASE 5: the game is switching.
                         The two words are the whole message. */
                      key: switching === 'starting' ? 'lightning_starting' : 'lightning_ending',
                      label: lightning.label,
                      detail: undefined,
                      tip: '',
                    }
                  : lightning && lightningStatus
                    ? {
                        key: 'lightning_live',
                        label: 'LIGHTNING LIVE',
                        detail: lightningStatus,
                        tip: 'One Pool, One Stream Of Hands. Fold And Your Next Hand Is Dealt At Once.',
                      }
                    : /* EVERY GAME IS A MUST-MOVE GAME (Dan 2026-11-07), Classic
                       included: it only never converts to Lightning. */
                      {
                        key: cluster.mustMove ? 'must_move' : 'manual_table',
                        label: cluster.mustMove ? 'MUST MOVE' : 'MANUAL',
                        detail: cluster.template ? cluster.template.toUpperCase() : undefined,
                        tip: cluster.mustMove
                          ? 'One Game, Many Tables. Seats Open On A Main Pull Players Off The Feeder.'
                          : 'One Table The Host Runs By Hand.',
                      },
              ]),
          ...cashRuleMedallions(t),
        ]
      : cashRuleMedallions(t),
    ...lobbyFlags(t),
    clubLabel: null,
    raw: t,
  };
}

export function tournamentEntry(
  t: LobbyTournamentRow,
  kind: 'mtt' | 'spin' | 'sng' | 'unknown'
): LobbyEntry {
  const v = variantDisplay(t.game_type);
  const st = tournamentStatus(t);
  const total = (Number(t.buy_in_amount) || 0) + (Number(t.buy_in_fee) || 0);
  const startMs = t.start_time ? new Date(t.start_time).getTime() : NaN;
  const structureFacts =
    kind === 'mtt'
      ? describeStoredMttStructure(parseBlindStructure(t.blind_structure), t.starting_chips)
      : undefined;
  return {
    id: t.id,
    kind,
    name: formatTournamentTitle(t.name),
    gameLabel: v.short,
    variantLabel: v.long,
    stakesLabel: null,
    stakesValue: total,
    /**
     * NOT Math.round (2026-08-25). Fees became fractional the same day — a
     * 1-chip game is 0.90 + 0.10, so `total` is 1.10 and rounding printed "1"
     * on a card whose player is charged 1.10. The panel behind the card uses
     * formatBuyIn and showed the real figure, so the two surfaces quoted
     * different prices for the same seat. A whole total still prints whole,
     * because that is what it is.
     */
    buyInLabel: total <= 0 ? FREE_BUY_LABEL : formatChipTotal(total),
    buyInValue: total,
    guaranteeLabel:
      (Number(t.guaranteed_prize) || 0) > 0
        ? `${Number(t.guaranteed_prize).toLocaleString()} GTD`
        : null,
    guaranteeValue: Number(t.guaranteed_prize) || 0,
    players: t.current_players || 0,
    capacity: getTournamentEntryCapacity(t) ?? 0,
    startTime: t.start_time || null,
    startValue: Number.isFinite(startMs) ? startMs : Infinity,
    structureFacts,
    speedLabel:
      kind === 'unknown'
        ? null
        : structureFacts
          ? structureFacts.speedLabel
          : tournamentSpeed(t.name) || 'When Full',
    status: st.key,
    statusLabel: st.label,
    /* ITEM E audit, 2026-08-26: derived from the SAME status the surfaces
       render, not from the raw column. A seat-first game whose last seat just
       sold reports Running (Dan 2026-08-25: "IF A TABLE ALREADY HAS 3 PLAYERS,
       IT NEEDS TO SAY RUNNING NOT STARTING") while the column still says
       REGISTERING for a beat — so the card showed a Running badge with no
       live pip: one card, two claims. One derivation now. */
    // A bagged event is under way but nobody is dealing: no live pip.
    live: (st.key === 'running' || st.key === 'late_reg') && !isBaggedStatus(t.status),
    rules: tournamentMedallions(t, structureFacts),
    ...lobbyFlags(t),
    clubLabel: null,
    raw: t,
  };
}

/**
 * Format classification is shared with the persisted database contract.
 */
// ─── MTT title helpers (pure — LobbyTable renders them, tests pin them) ────

/** Exact seconds below a day; compact whole days and hours for longer waits. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/* The local BlindLevel shadow that used to sit here declared only
   `durationMinutes`, which is why both readers below silently ignored the
   canonical `duration_minutes`. They read through tournamentFigures now,
   which takes either spelling and is the only parser in the folder. */

/* lateRegEndMs moved to ./lateRegWindow so the root-mounted tournament
   ticker can read it without pulling this entire module into the entry
   bundle. Re-exported here so every existing caller is unchanged. */
export { lateRegEndMs };

/**
 * The live phrase on line 2 of an MTT title: "Starting In 17:33...",
 * "Late Reg 12:45 Left", "Running", or the terminal status label.
 */
/** Time left in the level a running tournament is on, or null when the blind
    structure does not say. */
export function levelRemainingMs(t: LobbyTournamentRow, now: number): number | null {
  if (!t.level_started_at) return null;
  const structure = parseBlindStructure(t.blind_structure);
  if (!structure) return null;
  const mins = blindLevelMinutes(structure, tournamentLevel(t));
  if (mins <= 0) return null;
  const began = new Date(t.level_started_at).getTime();
  if (!Number.isFinite(began)) return null;
  // A maintenance break stops the level clock (Dan 2026-11-05).
  const left = began + mins * 60000 - levelClockNow(t, now);
  return left > 0 ? left : 0;
}

/* ── SEAT-FIRST CARD FACTS (Dan 2026-08-25) ────────────────────────────────
   "for spins, it needs to show the 'max payout' 'Win Up To 100x' ... the game
   type, deep stack or turbo, and the default starting stacks ... the level
   times to '3 Min Levels' and the amount of players registered."
   "Heads Up, needs to have the amount of players registered 0/2 ... the type,
   turbo or deep stack, should say the starting stack and blind speed."

   Every one of these already existed in the row or in spinSpec; none of them
   had ever been asked for by the lobby. They are pure functions here so the
   table renders them and the tests pin them, in the same shape as the MTT
   title helpers directly above. */

/** The top of the Spin ladder — 100x since the 500x tier was retired. */
export const SPIN_MAX_MULTIPLIER = SPIN_TIERS.reduce((max, t) => Math.max(max, t.multiplier), 0);

/**
 * THE CEILING A SPIN ADVERTISES BEFORE ITS DRAW (DIAMOND PHASE 9, 2026-09-29).
 *
 * A chip Spin draws from the one compiled ladder, so its ceiling is
 * SPIN_MAX_MULTIPLIER, exactly as before. A Diamond Spin draws from the table
 * its creation pinned, which may top out elsewhere; its ceiling is that
 * table's top, read by fn_poker_diamond_spin_ceilings. Until that has been
 * read the answer is null and the card prints no figure, never the chip
 * ladder's (#5050: an unread arena prints no figure). Which asset a Spin is
 * drawn in is the arena embed's answer, through tournamentRowUnitCents.
 */
export function spinCeilingMultiplier(
  t: Pick<LobbyTournamentRow, 'arena' | 'diamond_spin_ceiling'>
): number | null {
  if (tournamentRowUnitCents(t) !== DIAMOND_UNIT_CENTS) return SPIN_MAX_MULTIPLIER;
  const own = Number(t.diamond_spin_ceiling);
  return t.diamond_spin_ceiling != null && Number.isFinite(own) && own > 0 ? own : null;
}

/**
 * A Spin's headline prize. The multiplier is NOT drawn until the game starts
 * (TournamentManagerBase writes spin_multiplier at start, and the row carries
 * null before that) — so a game still filling advertises the ceiling of the
 * ladder, and one that has turned the wheel shows what it actually pays.
 */
export function spinPayoutLabel(entry: LobbyEntry): string | null {
  if (entry.kind !== 'spin') return null;
  /* THE DRAW IS THE PRODUCT, so the column is never read raw here — the gate
     in utils/spinReveal decides whether this Spin has actually turned its
     wheel, and returns null while the answer is still secret. A game still
     filling advertises the ceiling of the ladder instead, which is the honest
     thing to shop by and gives nothing away. */
  const revealed = spinMultiplierLabel(entry.raw as Parameters<typeof spinMultiplierLabel>[0]);
  if (revealed) return revealed;
  const ceiling = spinCeilingMultiplier(entry.raw as LobbyTournamentRow);
  return ceiling === null ? null : `Win Up To ${ceiling}x`;
}

/**
 * The money underneath the multiplier. Dan 2026-08-25: "YOU NEED TO ADD THE
 * WIN UP TO 100X THE BUY IN AND SHOW WHAT THE TOP PRIZE IS (BUY IN AMOUNT X
 * 100 = 100 TOP PRIZE)" and, for a game already under way, "THE PAYOUT
 * MULTIPLIER SHOULD BE DISPLAYED AFTER ITS DECIDED FOR RUNNING SPINS, PRIZE
 * POOL XXX".
 *
 * "Win Up To 100x" is a ratio, and a ratio is the one thing a player shopping
 * a board of eight buy-ins cannot compare at a glance. The chips can.
 *
 * Before the draw this is arithmetic on the ladder ceiling and gives nothing
 * away. After it, `prize_pool` IS `buy_in x multiplier`, so it is exactly as
 * secret as the multiplier and goes through the same gate — printing it early
 * would leak the draw by division.
 */
export function spinPrizeLabel(entry: LobbyEntry): string | null {
  if (entry.kind !== 'spin') return null;
  const t = entry.raw as LobbyTournamentRow;
  const revealed = spinMultiplierLabel(t as Parameters<typeof spinMultiplierLabel>[0]);
  if (revealed) {
    const pool = Number(t.prize_pool) || 0;
    if (pool > 0) return `Prize Pool ${pool.toLocaleString()}`;
    /* The row has not been re-read since the draw. Derive it from the two
       numbers that ARE on the card rather than showing nothing. */
    const derived = (Number(t.buy_in_amount) || 0) * (Number(t.spin_multiplier) || 0);
    return derived > 0 ? `Prize Pool ${derived.toLocaleString()}` : null;
  }
  const ceiling = spinCeilingMultiplier(t);
  if (ceiling === null) return null;
  const top = (Number(t.buy_in_amount) || 0) * ceiling;
  return top > 0 ? `Top Prize ${top.toLocaleString()}` : null;
}

/**
 * Can a player still buy a seat in this game? Dan 2026-08-25, twice: a running
 * Spin and a running Heads-Up both "NEED TO BE DROPPED TO THE BOTTOM OF THE
 * RESULTS". A board sorted by buy-in alone put a sold-out game between two
 * joinable ones at the same price, which is the row a player taps by mistake.
 */
export function seatFirstJoinable(entry: LobbyEntry): boolean {
  if (entry.kind !== 'cash' && isTournamentEntryUnavailable(entry.raw, entry.players)) return false;
  if (entry.kind !== 'spin' && entry.kind !== 'sng') return true;
  if (entry.status === 'running' || entry.status === 'completed' || entry.status === 'closed')
    return false;
  if (entry.capacity > 0 && entry.players >= entry.capacity) return false;
  return true;
}

/** "3 Min Levels" / "10 Min Levels" — the blind clock, from level 1. */
export function levelSpeedLabel(t: LobbyTournamentRow): string | null {
  const structure = parseBlindStructure(t.blind_structure);
  if (!structure) return null;
  const mins = describeStoredMttStructure(structure, t.starting_chips).openingMinutes;
  if (mins === null) return null;
  const rounded = Math.round(mins * 10) / 10;
  /* Just the number. "Levels" used to be in the value and wrapped the well
     onto three lines on a 375px card, under a heading that already said BLIND
     LEVELS. The heading carries the noun. */
  return `${rounded} Min`;
}

/** Starting depth in big blinds, or zero when unavailable. MTTs use the
 * engine's opening playing level. Seat-first legacy display remains separate. */
export function stackDepthBB(entry: LobbyEntry): number {
  if (entry.kind === 'cash' || entry.kind === 'unknown') return 0;
  if (entry.kind === 'mtt') {
    const t = entry.raw as LobbyTournamentRow;
    return (
      (entry.structureFacts ?? describeStoredMttStructure(t.blind_structure, t.starting_chips))
        .startingDepthBB ?? 0
    );
  }
  const t = entry.raw as LobbyTournamentRow;
  const chips = Number(t.starting_chips) || 0;
  if (chips <= 0) return 0;
  const structure = parseBlindStructure(t.blind_structure);
  const first = structure ? blindLevelAt(structure, 1) : undefined;
  const firstBig = Number(first?.big_blind ?? first?.bigBlind ?? 0) || 0;
  return firstBig > 0 ? chips / firstBig : 0;
}

export function stackDepthLabel(entry: LobbyEntry): string | null {
  if (entry.kind === 'cash' || entry.kind === 'unknown') return null;
  // MTT clock speed never comes from a title or starting-stack bucket.
  if (entry.kind === 'mtt') {
    const t = entry.raw as LobbyTournamentRow;
    return (entry.structureFacts ?? describeStoredMttStructure(t.blind_structure, t.starting_chips))
      .speedLabel;
  }
  const t = entry.raw as LobbyTournamentRow;
  const named = tournamentSpeed(t.name);
  if (named) return named;

  const chips = Number(t.starting_chips) || 0;
  if (chips <= 0) return null;
  const structure = parseBlindStructure(t.blind_structure);
  /* Through blindLevelAt, like every other reader in this folder. Reading
     `structure[0]` raw agrees with it only while the array happens to be
     index-ordered, and tournamentFigures exists precisely so there is one
     convention rather than two. */
  const first = structure ? blindLevelAt(structure, 1) : undefined;
  const firstBig = Number(first?.big_blind ?? first?.bigBlind ?? 0) || 0;
  if (firstBig <= 0) return null;

  const depth = chips / firstBig;
  if (depth >= 40) return 'Deepstack';
  if (depth >= 20) return 'Standard';
  return 'Turbo';
}

/** Sort the same speed label rendered by the Format column, fastest first.
 * Unknown and cash rows sink in either direction. MTT clock classification
 * is independent of the retained legacy seat-first stack labels. */
export function stackFormatRank(entry: LobbyEntry): number {
  switch (stackDepthLabel(entry)) {
    case 'Hyper':
    case 'Hyper Turbo':
      return 1;
    case 'Turbo':
      return 2;
    case 'Standard':
    case 'Regular':
      return 3;
    case 'Deepstack':
    case 'Slow':
      return 4;
    default:
      return Infinity;
  }
}

/**
 * Seats taken on a game that starts when it fills: "2/3", "1/2".
 *
 * An MTT keeps a bare count — Dan 2026-08-24, "THERE ARE NO LIMITATIONS ON THE
 * AMOUNT OF PLAYERS THAT CAN REGISTER, IT SHOULDN'T DEFAULT TO /500" — but a
 * Spin and a Heads-Up have a real, small denominator that IS the information.
 */
export function seatsTakenLabel(entry: LobbyEntry): string {
  if (entry.kind === 'spin' || entry.kind === 'sng')
    return `${entry.players.toLocaleString()}/${entry.capacity || '-'}`;
  return entry.players.toLocaleString();
}

/**
 * A cash card's two lines. Dan 2026-08-25: "the 2nd line below the game type
 * and stakes is for the table name, make sure it doesn't get cut off by the
 * other fields."
 *
 * `tables.name` arrives as one string that already opens with the variant and
 * the stakes — "NLH 25/50 INSURANCE TEST" — so line 1 is rebuilt from the
 * canonical fields (which is also how a fixed-limit table gets its BET-size
 * stakes rather than its blinds) and line 2 is whatever the host actually
 * named the table. A table with no name beyond its stakes has no second line
 * rather than an empty one.
 */
/* plo6 was missing from this class until 2026-08-25 and the miss was visible:
   a table named "PLO6 1/2" kept its whole name as the SUBTITLE, so the card
   printed "PLO6 1/2" twice, once per line. The class now covers every variant
   the platform deals. */
/**
 * `6\+\b` could never match: `+` and the space after it are both non-word
 * characters, so there is no word boundary between them and the alternative
 * always failed. A short-deck table called "6+ 1/2 Deep" then failed
 * STAKES_HEAD too (it starts with "6" but the next character is "+", not "/"),
 * so the entire name came back as the subtitle and the card printed it twice —
 * the exact duplication the plo6 fix was for.
 *
 * `(?!\w)` instead of `\b` asserts "not followed by a word character", which
 * is true after a `+` and true at end-of-string, and behaves identically to
 * `\b` for every alphabetic alternative.
 */
const VARIANT_HEAD =
  /^\s*(nlhe?|no[\s-]?limit[\s-]?hold(?:'|’)?em|plo[4568]?|pot[\s-]?limit[\s-]?omaha|flh|flo8?|limit[_\s-]?(?:holdem|omaha)|pineapple|short[\s_-]?deck|6\+)(?!\w)/i;
/**
 * A stake is `1/2`, `$1/$2`, `0.10/0.25` - or `.10/.25`, because `entry.name`
 * has already been through formatGameTitle, which drops the leading zero of
 * every sub-dollar blind. `\d+` required that zero, so on the desktop board
 * every micro table's second line began with the stakes its first line had
 * just given: "NLH 0.10/0.25" over ".10/.25 Classic" (Dan, 2026-09-04).
 */
const STAKES_HEAD = /^\s*\$?(?:\d+(?:\.\d+)?|\.\d+)\s*\/\s*\$?(?:\d+(?:\.\d+)?|\.\d+)/;

/** The note printed beside a cash game's style: its own rules first, then the template's. */
export function cashStyleNote(entry: Pick<LobbyEntry, 'game'>): string | null {
  return entry.game?.style?.note ?? cashTemplateNote(entry.game?.template);
}

/** The template's display name; the vocabulary is `src/config/cashGames.ts`. */
export function cashTemplateLabel(template: string | null | undefined): string | null {
  if (!template) return null;
  const id = String(template).toLowerCase();
  return CASH_TEMPLATES.find((t) => t.id === cashTemplateKey(id))?.label ?? null;
}

/** Existing feeder-only games retain their stored Action or Madness name
 * even though those template IDs now label eligible games as Lightning. */
export function cashStyleLabel(entry: Pick<LobbyEntry, 'game'>): string | null {
  const game = entry.game;
  if (game?.style?.label) return game.style.label;
  if (game?.noLightning && cashTemplateKey(game.template ?? '') === 'madness') {
    return game.template?.toLowerCase() === 'action' ? 'Action' : 'Madness';
  }
  return cashTemplateLabel(game?.template);
}

/**
 * THE STAKES MENU COUNTS STYLES (Dan 2026-09-05). How many GAMES of each
 * style the board holds - one per cluster front (R10: a must-move game is one
 * row, its Main 1), so a game with three tables counts once. Keys are the
 * template ids (`classic` / `action` / `madness`); a table with no template
 * is not a style and is not counted. Derived from rows already loaded; it
 * costs no network call.
 */
export function countStylesOnBoard(
  rows: ReadonlyArray<
    Pick<LobbyTableRow, 'cluster_id' | 'role' | 'main_index'> & {
      cluster_template?: string | null;
    } & StyleRuleRow
  >
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of rows) {
    if (!r.cluster_id || !isClusterFront(r)) continue;
    const key = cashStyleKeyOf(r);
    if (!key) continue;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/** "Classic 12 / Lightning Games 6", in the menu's own order; zero is printed, not hidden. */
export function styleCountsLine(
  choices: ReadonlyArray<{ key: string; label: string }>,
  counts: Readonly<Record<string, number>>
): string {
  return choices.map((c) => `${c.label} ${counts[c.key] ?? 0}`).join(' / ');
}

/** Format identity, independent of whether its live pool is currently joinable. */
export function isLightningCashRow(entry: LobbyEntry): boolean {
  return (
    entry.kind === 'cash' &&
    !entry.game?.noLightning &&
    cashTemplateKey(entry.game?.template ?? '') === 'madness'
  );
}

export function cashTitleLines(entry: LobbyEntry): { headline: string; subtitle: string | null } {
  const headline = [
    isLightningCashRow(entry) ? 'Lightning' : null,
    entry.gameLabel,
    entry.stakesLabel,
  ]
    .filter(Boolean)
    .join(' ')
    .trim();
  /* A templated game (Operation Table Stakes) says what KIND of game it is on
     line two - Classic, Action or Madness - straight from the game row, not
     parsed back out of a table name. Dan 2026-09-04: "UNDER ALL THE GAMES
     TITLES INSTEAD OF REPEATING THE STAKES AGAIN, SHOULD JUST SAY 'CLASSIC'
     'ACTION' OR 'MADNESS'." */
  const templateLabel = cashStyleLabel(entry);
  if (templateLabel) {
    const customName = customCashGameName(entry.name);
    return {
      headline: headline || String(entry.name || ''),
      subtitle: customName ? `${templateLabel} · ${customName}` : templateLabel,
    };
  }
  /* Strip in BOTH orders. A host may type "NLH 1/2 Late Night" or
     "1/2 NLH Late Night", and stripping only variant-then-stakes left the
     variant in the subtitle for the second one, so the card said NLH twice. */
  const rest = String(entry.name || '')
    .replace(VARIANT_HEAD, '')
    .replace(STAKES_HEAD, '')
    .replace(VARIANT_HEAD, '')
    .replace(STAKES_HEAD, '')
    /* Separators written as escapes, not literals: the en and em dash are here
       to be STRIPPED off a table name, but check-ui-text scans source for the
       character and cannot tell a matcher from a message. */
    .replace(/^[\s\-\u2013\u2014:|,]+/, '')
    .trim();
  return {
    headline: headline || String(entry.name || ''),
    subtitle: rest.length > 0 ? rest : null,
  };
}

/** The clock follows the actual lifecycle, never a scheduled start alone.
 * Owner update2026-10-31: replace frozen zero starts with the live late-reg
 * countdown once the event starts. Held/overdue events await their start.
 */
export function mttPhaseText(entry: LobbyEntry, now: number): string | null {
  if (entry.status === 'completed' || entry.status === 'closed') return entry.statusLabel;
  const row = entry.raw as LobbyTournamentRow;
  // The original row can already contain the start while the memoized entry
  // still carries its pre-start badge. Never derive a start from the clock.
  const started =
    !!row.started_at ||
    ['RUNNING', 'IN_PROGRESS', 'LATE_REG', 'LATE_REGISTRATION'].includes(
      String(row.status).toUpperCase()
    );
  if (started || entry.status === 'late_reg' || entry.status === 'running') {
    // Dan 2026-11-06: "ALWAYS SHOWS THE COUNT DOWN". The card counts to the
    // best deadline the row supports (lateRegCountdown: breaks, the daily
    // freeze and an add-on event's closing minute included), and says which
    // phase it is counting. The strict deadline still decides the wording once
    // nothing is left to count, so an estimate never announces a close.
    const countdown = lateRegCountdown(row, now);
    const strict = lateRegEndMs(row);
    const target =
      countdown ??
      (strict != null && strict > now ? { endMs: strict, phase: 'late_reg' as const } : null);
    if (target) {
      const seconds = Math.max(0, Math.ceil((target.endMs - now) / 1000));
      const label = target.phase === 'add_on' ? 'Add-On Ends In' : 'Late Reg Ends In';
      return `${label} ${Math.floor(seconds / 60)}:${(seconds % 60).toLocaleString('en-US', { minimumIntegerDigits: 2, useGrouping: false })}`;
    }
    if (strict == null && isInLateRegistration(row, now)) {
      // Only an add-on event can be open with nothing to count: its entry
      // levels are over and the engine is finishing hands before the minute.
      return row.add_on_available === true ? 'Add-On Starting' : 'Late Reg Open';
    }
    return 'Registration Closed';
  }
  if (entry.status === 'registering' || entry.status === 'starting_soon') {
    const startMs = entry.startTime ? new Date(entry.startTime).getTime() : NaN;
    if (Number.isFinite(startMs) && startMs > now)
      return `Starts In ${formatClock(Math.max(1000, startMs - now))}`;
    return Number.isFinite(startMs) ? 'Start Pending' : 'Starting Soon';
  }
  return null;
}

/** MTT names carry their variation; make sure it is there even when the
    creator left it out of the name text. */
export function mttTitleLine(entry: LobbyEntry): string {
  return formatTournamentTitle(entry.name) || entry.gameLabel;
}

/** Format metadata preserves funded seat-first satellites and fixed SNG/Spin
 * entry. Table size, old caps and labels never promote an MTT to seat-first. */
export function isSeatFirstTournament(t: LobbyTournamentRow): boolean {
  return isSeatFirstTournamentFormat(t);
}

export function classifyTournament(t: LobbyTournamentRow): 'mtt' | 'spin' | 'sng' | 'unknown' {
  return getTournamentFormatKind(t);
}
