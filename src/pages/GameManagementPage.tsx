import { isFixedLimitVariant } from '../lib/bettingStructure';
import { CASH_TABLE_MIN_BB } from '../config/cashGames';
import { usePlayerPreference } from '../hooks/usePlayerPreference';
import {
  isUnlimitedTournamentFormat,
  isKnownTournamentFormat,
  readTournamentFormat,
  getTournamentFormatKind,
  getTournamentEntryCapacity,
} from '../utils/tournamentPresentation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useUnionRouteId } from '../hooks/useUnionRouteId';
import CreateTournamentModal from '../components/club/CreateTournamentModal';
import GameCreationActions, {
  type GameCreationTarget,
} from '../components/club/GameCreationActions';
import TickerManagementPanel from '../components/club/TickerManagementPanel';
import ClubMessageManagementPanel from '../components/club/ClubMessageManagementPanel';
import { useToast } from '../components/common/Toast';
import { confirmDialog } from '../components/common/confirmDialog';
import { useAuthUser } from '../hooks/useAuthUser';
import {
  useMasterBusSubscription,
  useMasterBusSubscriptions,
} from '../hooks/useMasterBusSubscription';
import { useCoalescedRefresh } from '../hooks/useCoalescedRefresh';
import { useGameManagementRealtime } from '../hooks/useGameManagementRealtime';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useDialogEscape } from '../hooks/useDialogEscape';
import { supabase } from '../lib/supabase';
import { withGameManagementReadDeadline } from '../lib/gameManagementReadDeadline';
import { GAME_CREATION_DENIED } from '../lib/gameCreationAccess';
import { fetchGameCreationAccess } from '../services/GameAccessService';
import {
  PLAYER_HUD_SWITCH_LABEL,
  PLAYER_HUD_TOURNAMENT_SWITCH_LABEL,
  getPlayerHudTableSwitch,
  setPlayerHudTableSwitch,
} from '../services/PlayerHudTableSwitchService';
import type { GameCreationAccess } from '../lib/gameCreationAccess';
import {
  gameManagementService,
  type ManagedGameCommandReceipt,
  type ManagedGameContractSummary,
  type ManagedGameContractVersion,
  type ManagedGameKind,
  type ManagedGamePatch,
  type ManagedGameListCursor,
  type GameManagementHealth,
} from '../services/GameManagementService';
import { unionService } from '../services/UnionService';
import { resolveClubUUID } from '../utils/clubIdResolver';
import { mergeById } from '../utils/mergeById';
import { reportError } from '../utils/errorReporter';
import { safeErrorMessage } from '../utils/safeErrorMessage';
import { titleCase } from '../utils/titleCase';
import { holdInAppNavigation, holdUnsavedWork } from '../lib/navigationGuard';
import CreateTablePage, { isCreateTableGameType } from './CreateTablePage';
import TableConfigPage from './TableConfigPage';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import { ArenaState } from '../components/ops/ArenaOps';
import ArenaGameCard from '../components/lobby/game-cards/ArenaGameCard';
import type {
  ArenaGameFamily,
  ArenaGameStatus,
} from '../components/lobby/game-cards/arenaGameCardTypes';
import {
  claimManagedGameWork,
  managedGameKey,
  releaseManagedGameWork,
} from './gameManagementIdentity';
import styles from './GameManagementPage.module.css';
import RescheduleStageControl from '../components/tournament/RescheduleStageControl';
import { DAY_COMPLETE_LABEL, isBaggedStatus } from '../utils/multiDaySchedule';

type Scope = 'club' | 'union';
type View = 'all' | 'running' | 'scheduled' | 'closed';
type ManagementSurface = 'games' | 'ticker' | 'messages';

/**
 * EACH SECTION IS ITS OWN PAGE (Dan 2026-09-20): "IT DOESN'T NEED TO BE A ONE
 * TO ONE CLONE WITH EVERYTHING CONNECTED... JUST THE SAME LOOK AND FEEL!! DO
 * NOT ATTACH EVERYTHING TOGETHER WITH THE SAME DISPLAY WINDOWS."
 *
 * The Game Board, Ticker Management and Club Messages used to be three
 * interchangeable screens inside ONE console whose title changed. They are
 * three addresses now - /table-management, ?section=ticker and
 * ?section=messages - and each one is drawn on its own approved frame family.
 * One route keeps this component mounted across all three, so the realtime
 * feed, access state and draft guard below are shared while the pictures are
 * not. A query rather than a path segment on purpose: the club and union
 * routes, their guards and every law that reads them stay exactly as they are.
 */
function surfaceFromSection(section: string | null): ManagementSurface {
  if (section === 'ticker') return 'ticker';
  if (section === 'messages') return 'messages';
  return 'games';
}

interface HostClub {
  id: string;
  name: string;
}

interface ManagedGame {
  format_contract?: unknown;
  id: string;
  kind: ManagedGameKind;
  name: string;
  status: string;
  clubId: string;
  hostName: string;
  variant: string;
  players: number;
  maxPlayers: number | null;
  tournament_type?: string | null;
  satellite_target_id?: string | null;
  startTime: string | null;
  smallBlind: number;
  bigBlind: number;
  minBuyIn: number;
  maxBuyIn: number;
  buyIn: number;
  contract: ManagedGameContractSummary | null;
  lastCommand: ManagedGameCommandReceipt | null;
  pendingSchedule: { scheduleId: string; executeAt: string; status: string } | null;
  /**
   * 0 live, 1 scheduled, 2 closed - decided by fn_list_managed_games and never
   * re-derived here. The board used to compute "scheduled" a second time in
   * this file, as "a tournament that is neither active nor closed", and got
   * the same wrong answer the SQL did: every tournament is REGISTERING, which
   * both lists counted as active, so the Scheduled tab could never match a
   * single row. One definition, on the server, is why that cannot recur.
   */
  bucket: number;
}

/** Mirrors fn_list_managed_games. Read the bucket; never recompute it. */
const BUCKET_LIVE = 0;
const BUCKET_SCHEDULED = 1;
const BUCKET_CLOSED = 2;
/**
 * Which bucket each tab asks the server for. `all` asks for every bucket.
 *
 * These used to be applied here, with games.filter(...), over the ONE page of
 * 100 rows that happened to be loaded - which stopped working the moment the
 * list became bucket-ordered, because then page 1 is entirely live games and
 * the Scheduled and Closed tabs had nothing local to find. A tab is a query.
 */
/**
 * One place that turns a server row into a board row.
 *
 * There were two copies of this object literal and a targeted refresh would
 * have made a third. A board row that means slightly different things
 * depending on which code path produced it is the bug this whole page has been
 * paying for all day.
 */
function toManagedGame(
  row: any,
  hostNames: Record<string, string>,
  fallbackName: string
): ManagedGame {
  return {
    id: row.id,
    kind: row.kind,
    bucket: Number(row.bucket ?? 0),
    name: row.name,
    status: row.status,
    clubId: row.club_id,
    hostName: hostNames[row.club_id] || fallbackName,
    variant: row.variant || (row.kind === 'table' ? 'NLH' : 'MTT'),
    players: row.players || 0,
    maxPlayers: row.kind === 'tournament' ? getTournamentEntryCapacity(row) : row.max_players || 0,
    format_contract: readTournamentFormat(row),
    tournament_type: row.tournament_type,
    satellite_target_id: row.satellite_target_id,
    startTime: row.start_time ?? null,
    smallBlind: Number(row.small_blind || 0),
    bigBlind: Number(row.big_blind || 0),
    minBuyIn: Number(row.min_buy_in || 0),
    maxBuyIn: Number(row.max_buy_in || 0),
    buyIn: Number(row.buy_in || 0),
    contract: row.contract || null,
    lastCommand: row.lastCommand || null,
    pendingSchedule: row.pending_schedule
      ? {
          scheduleId: row.pending_schedule.schedule_id,
          executeAt: row.pending_schedule.execute_at,
          status: row.pending_schedule.status,
        }
      : null,
  };
}

/**
 * Above this many distinct games changed at once, one full board read is
 * cheaper than N targeted ones. The feed reaches 421 table updates in a
 * minute, so the busy case must NOT turn into a request storm of its own.
 */
const TARGETED_REFRESH_MAX = 8;

const VIEW_BUCKET: Record<View, number | null> = {
  all: null,
  running: BUCKET_LIVE,
  scheduled: BUCKET_SCHEDULED,
  closed: BUCKET_CLOSED,
};
const CREATE_TARGETS = new Set<GameCreationTarget>(['table', 'event', 'spin', 'sng']);
/** A refresh keeps the identity of every row it did not change. */
const mergeManagedGames = (current: ManagedGame[], next: ManagedGame[]): ManagedGame[] =>
  mergeById(current, next, managedGameKey);

const GAME_REFRESH_EVENTS = [
  'TABLE_CREATED',
  'TABLE_UPDATED',
  'TABLE_CLOSED',
  'TOURNAMENT_UPDATED',
  'TOURNAMENT_REGISTERED',
  'TOURNAMENT_CANCELLED',
] as const;

function formatTime(value: string | null): string {
  if (!value) return 'Starts when ready';
  return new Date(value).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function managedGameFamily(game: ManagedGame): ArenaGameFamily {
  if (game.kind === 'tournament') {
    const kind = getTournamentFormatKind(game);
    if (kind === 'spin') return 'spins';
    if (kind === 'sng') return 'heads-up';
    return 'mtt'; // shared tournament artwork; no admission classification
  }
  const variant = game.variant.toLowerCase();
  if (variant.includes('spin')) return 'spins';
  if (variant.includes('heads') || variant.includes('hu')) return 'heads-up';
  if (variant.includes('plo') || variant.includes('omaha') || variant.includes('flo')) return 'plo';
  return 'nlh';
}

function managedGameStatus(game: ManagedGame): ArenaGameStatus {
  if (game.bucket === BUCKET_CLOSED) return 'closed';
  const status = game.status.toLowerCase().replace(/_/g, '-');
  if (status === 'active') return 'running';
  // Multi-day, between days: the event is live and stopped overnight.
  if (status === 'bagged') return 'paused';
  if (status === 'registration-open') return 'registering';
  const supported: ArenaGameStatus[] = [
    'open',
    'running',
    'filling',
    'registering',
    'late-reg',
    'full',
    'waitlist',
    'closed',
    'starting',
    'paused',
  ];
  return supported.includes(status as ArenaGameStatus)
    ? (status as ArenaGameStatus)
    : game.bucket === BUCKET_SCHEDULED
      ? 'starting'
      : 'open';
}

/**
 * The tooltip on the events-per-hour tile. `lastEventAt` is read from the
 * health RPC and, until now, was fetched on every load and never shown - so an
 * operator watching a rate could not tell a genuinely quiet floor from a feed
 * that stopped an hour ago. Both read zero; only the timestamp separates them.
 */
function formatEventClock(lastEventAt: string | null): string {
  if (!lastEventAt) return 'No Realtime Event Recorded Yet';
  return `Last Realtime Event ${formatTime(lastEventAt)}`;
}

function toLocalDateTimeInput(value: Date): string {
  return new Date(value.getTime() - value.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/** The head of a Table Management dialog in #SmarterDesign (Dan 2026-11-27):
 *  an eyebrow, the title with its state beside it, and one line under it. */
function DialogHead({
  eyebrow,
  title,
  titleId,
  subtitle,
  pill,
}: {
  eyebrow: string;
  title: string;
  titleId: string;
  subtitle: string;
  pill: string;
}) {
  return (
    <header className={styles.dialogHead}>
      <span className="arena-ops-eyebrow">
        {eyebrow}
        <span className={styles.dialogPill}>{pill}</span>
      </span>
      <h2 id={titleId} className="arena-section-title">
        {title}
      </h2>
      <p className="arena-ops-live">{subtitle}</p>
    </header>
  );
}

const TABLE_MANAGEMENT_SUMMARY =
  'Run Every Game In This Club Or Union: The Live And Scheduled Game Board With Its Guarded Controls, The Ticker That Players Read And The Club Messages They See.';

export function ScheduleCloseDialog({
  game,
  busy,
  onClose,
  onSchedule,
}: {
  game: ManagedGame;
  busy: boolean;
  onClose: () => void;
  onSchedule: (executeAt: string) => void;
}) {
  const dialogRef = useFocusTrap<HTMLFormElement>(true);
  const minimum = toLocalDateTimeInput(new Date(Date.now() + 2 * 60_000));
  const [executeAt, setExecuteAt] = useState(
    toLocalDateTimeInput(new Date(Date.now() + 60 * 60_000))
  );
  useEffect(() => holdUnsavedWork(), []);
  useDialogEscape(true, onClose, busy);
  return (
    <div className={`${styles.dialogBackdrop} arena-workspace`} role="presentation">
      <form
        ref={dialogRef}
        className={`${styles.dialog} arena-case arena-ops-case`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="schedule-close-title"
        onSubmit={(event) => {
          event.preventDefault();
          onSchedule(new Date(executeAt).toISOString());
        }}
      >
        <DialogHead
          eyebrow="Governed Lifecycle"
          title="Schedule Close"
          titleId="schedule-close-title"
          subtitle="Occupied Or Registered Games Stay Locked"
          pill="Guarded"
        />
        <p className="arena-ops-copy">
          {titleCase(game.name)} Will Close Only If Its Contract Is Unchanged And No Players Are
          Seated Or Registered When The Command Runs.
        </p>
        <label className={styles.dialogField}>
          Execute At
          <input
            type="datetime-local"
            min={minimum}
            value={executeAt}
            onChange={(event) => setExecuteAt(event.target.value)}
            required
          />
        </label>
        <div className="arena-switch arena-ops-keys">
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="active" disabled={busy || !executeAt}>
            {busy ? 'Scheduling…' : 'Schedule Close'}
          </button>
        </div>
      </form>
    </div>
  );
}

/**
 * THE SMARTER HUD SWITCH of a table (lane CLUB-SWITCH, 2026-12-03). Its own row, keyed by the table's cash game
 * (every table of that game) or by the table: read on open, saved the moment a key is pressed, separate from Save
 * Changes. A table that is running can change it; the engine follows within a minute.
 */
export function PlayerHudSwitchField({
  tableId,
  label = PLAYER_HUD_SWITCH_LABEL,
}: {
  tableId: string;
  label?: string;
}) {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [clubHudOff, setClubHudOff] = useState(false);
  const [saving, setSaving] = useState(false);
  // what the last answer said: a refusal (alert) or the saved state (status); said here, inside the dialog
  const [note, setNote] = useState<{ text: string; refused: boolean } | null>(null);

  useEffect(() => {
    let live = true;
    setAllowed(null);
    setClubHudOff(false);
    setNote(null);
    void getPlayerHudTableSwitch(tableId).then((answer) => {
      if (!live) return;
      if (answer.ok) {
        setAllowed(!answer.hudOff);
        setClubHudOff(answer.clubHudOff);
        if (answer.clubHudOff) {
          setNote({ text: 'Turned Off Across This Club In Club Settings', refused: false });
        }
      } else {
        setNote({ text: answer.message, refused: true });
      }
    });
    return () => {
      live = false;
    };
  }, [tableId]);

  const choose = async (next: boolean) => {
    if (saving || allowed === null || next === allowed) return;
    setSaving(true);
    const answer = await setPlayerHudTableSwitch(tableId, !next);
    setSaving(false);
    if (answer.ok) {
      setAllowed(!answer.hudOff);
      const clubOffNow = answer.clubHudOff || clubHudOff;
      setNote({
        text: answer.hudOff
          ? 'Smarter HUD Turned Off'
          : clubOffNow
            ? 'Turned Off Across This Club In Club Settings'
            : 'Smarter HUD Allowed',
        refused: false,
      });
    } else {
      setNote({ text: answer.message, refused: true });
    }
  };

  return (
    <div className={styles.dialogField} role="group" aria-label={label}>
      {label}
      <div className="arena-switch arena-ops-keys">
        <button
          type="button"
          className={allowed === true ? 'active' : undefined}
          aria-pressed={allowed === true}
          disabled={allowed === null || saving}
          onClick={() => void choose(true)}
        >
          Allowed
        </button>
        <button
          type="button"
          className={allowed === false ? 'active' : undefined}
          aria-pressed={allowed === false}
          disabled={allowed === null || saving}
          onClick={() => void choose(false)}
        >
          Off
        </button>
      </div>
      {note &&
        (note.refused ? (
          <p className={styles.dialogError} role="alert">
            {note.text}
          </p>
        ) : (
          <p role="status" style={{ margin: 0, fontSize: '12px', color: '#dce5ef' }}>
            {note.text}
          </p>
        ))}
    </div>
  );
}

export function EditGameDialog({
  game,
  busy,
  onClose,
  onSave,
}: {
  game: ManagedGame;
  busy: boolean;
  onClose: () => void;
  onSave: (patch: ManagedGamePatch) => void;
}) {
  const dialogRef = useFocusTrap<HTMLFormElement>(true);
  useEffect(() => holdUnsavedWork(), []);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [name, setName] = useState(game.name);
  const [smallBlind, setSmallBlind] = useState(String(game.smallBlind || 1));
  const [bigBlind, setBigBlind] = useState(String(game.bigBlind || 2));
  /* Dan 2026-11-08: "MAKE THE MINIMUM BUY INS 50 BB FOR ANY AND ALL CASH
     GAMES." The minimum follows the big blind and is never typed; the
     database (fn_update_managed_game) derives the same bb * 50. */
  const minBuyIn = String(Math.round(Number(bigBlind) * CASH_TABLE_MIN_BB * 100) / 100);
  const [maxBuyIn, setMaxBuyIn] = useState(String(game.maxBuyIn || 200));
  const [maxPlayers, setMaxPlayers] = useState(String(game.maxPlayers || 9));
  const initialStartTime = game.startTime ? toLocalDateTimeInput(new Date(game.startTime)) : '';
  const [startTime, setStartTime] = useState(initialStartTime);
  const unlimitedCash = game.kind === 'table' && isFixedLimitVariant(game.variant);
  const unlimitedMtt = game.kind === 'tournament' && isUnlimitedTournamentFormat(game);
  const entryCapacityLocked =
    game.kind === 'tournament' && (!isKnownTournamentFormat(game) || unlimitedMtt);
  const tableStructureLocked =
    game.kind === 'table' &&
    (Boolean(game.contract?.contractLocked) ||
      ['running', 'active'].includes(game.status.toLowerCase()));

  const dirty =
    name !== game.name ||
    (!entryCapacityLocked &&
      !tableStructureLocked &&
      maxPlayers !== String(game.maxPlayers || 9)) ||
    (game.kind === 'table' &&
      !tableStructureLocked &&
      (smallBlind !== String(game.smallBlind || 1) ||
        bigBlind !== String(game.bigBlind || 2) ||
        (!unlimitedCash && maxBuyIn !== String(game.maxBuyIn || 200)))) ||
    (game.kind === 'tournament' && startTime !== initialStartTime);

  const requestClose = useCallback(() => {
    if (busy) return;
    if (!dirty) {
      onClose();
      return;
    }
    void confirmDialog({
      message: 'Discard the unsaved game changes?',
      variant: 'danger',
    }).then((confirmed) => {
      if (confirmed) onClose();
    });
  }, [busy, dirty, onClose]);

  useDialogEscape(true, requestClose, busy);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  const buildPatch = (): ManagedGamePatch | null => {
    const trimmedName = name.replace(/\s+/g, ' ').trim();
    const seats = Number(maxPlayers);
    if (!trimmedName) {
      setValidationError('Enter A Game Name.');
      return null;
    }
    if (!entryCapacityLocked && !tableStructureLocked && (!Number.isInteger(seats) || seats < 2)) {
      setValidationError('Maximum Players Must Be A Whole Number Of At Least Two.');
      return null;
    }
    const patch: ManagedGamePatch = { name: trimmedName };
    if (!entryCapacityLocked && !tableStructureLocked) patch.maxPlayers = seats;
    if (game.kind === 'table' && !tableStructureLocked) {
      const small = Number(smallBlind);
      const big = Number(bigBlind);
      const minimum = Number(minBuyIn);
      const maximum = Number(maxBuyIn);
      if (
        !(unlimitedCash ? [small, big, minimum] : [small, big, minimum, maximum]).every(
          Number.isFinite
        ) ||
        small <= 0
      ) {
        setValidationError('Enter Positive Numeric Blinds And Buy-In Limits.');
        return null;
      }
      if (big < small) {
        setValidationError('The Big Blind Cannot Be Lower Than The Small Blind.');
        return null;
      }
      if (!unlimitedCash && maximum < minimum) {
        setValidationError('The Maximum Buy-In Cannot Be Lower Than The Minimum Buy-In.');
        return null;
      }
      if (seats > 10) {
        setValidationError('Cash Tables Support A Maximum Of Ten Seats.');
        return null;
      }
      patch.smallBlind = small;
      patch.bigBlind = big;
      patch.minBuyIn = minimum;
      if (!unlimitedCash) patch.maxBuyIn = maximum;
    } else if (game.kind === 'tournament' && startTime) {
      const timestamp = new Date(startTime);
      if (!Number.isFinite(timestamp.getTime())) {
        setValidationError('Enter A Valid Tournament Start Time.');
        return null;
      }
      patch.startTime = timestamp.toISOString();
    }
    setValidationError(null);
    return patch;
  };

  return (
    <div
      className={`${styles.dialogBackdrop} arena-workspace`}
      role="presentation"
      onMouseDown={(e) => {
        if (e.currentTarget === e.target) requestClose();
      }}
    >
      <form
        ref={dialogRef}
        className={`${styles.dialog} arena-case arena-ops-case`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-game-title"
        aria-describedby="edit-game-description"
        onSubmit={(e) => {
          e.preventDefault();
          const patch = buildPatch();
          if (patch) onSave(patch);
        }}
      >
        <DialogHead
          eyebrow="Safe Pre-Game Changes"
          title={`Edit ${game.kind === 'table' ? 'Table' : 'Tournament'}`}
          titleId="edit-game-title"
          subtitle="Structural Changes Lock When Play Begins"
          pill={game.kind === 'table' ? 'Table' : 'Event'}
        />
        <label>
          Game Name
          <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} required />
        </label>
        {!entryCapacityLocked && (
          <label>
            Maximum Players
            <input
              type="number"
              min="2"
              max={game.kind === 'table' ? '10' : undefined}
              value={maxPlayers}
              onChange={(e) => setMaxPlayers(e.target.value)}
              disabled={tableStructureLocked}
              required
            />
          </label>
        )}
        {game.kind === 'table' ? (
          <div className={styles.fieldGrid}>
            <label>
              Small Blind
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={smallBlind}
                onChange={(e) => setSmallBlind(e.target.value)}
                disabled={tableStructureLocked}
                required
              />
            </label>
            <label>
              Big Blind
              <input
                type="number"
                min="0.02"
                step="0.01"
                value={bigBlind}
                onChange={(e) => setBigBlind(e.target.value)}
                disabled={tableStructureLocked}
                required
              />
            </label>
            <label>
              Minimum Buy-In
              <input
                type="number"
                min="1"
                step="1"
                value={minBuyIn}
                readOnly
                title="Always 50 Big Blinds"
                disabled={tableStructureLocked}
                required
              />
            </label>
            <label>
              Maximum Buy-In
              {unlimitedCash ? (
                <input type="text" value="No Maximum" readOnly />
              ) : (
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={maxBuyIn}
                  onChange={(e) => setMaxBuyIn(e.target.value)}
                  disabled={tableStructureLocked}
                  required
                />
              )}
            </label>
          </div>
        ) : (
          <label>
            Start Time
            <input
              type="datetime-local"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
            />
          </label>
        )}
        {(game.kind === 'table' || game.kind === 'tournament') && (
          <PlayerHudSwitchField
            tableId={game.id}
            label={
              game.kind === 'tournament'
                ? PLAYER_HUD_TOURNAMENT_SWITCH_LABEL
                : PLAYER_HUD_SWITCH_LABEL
            }
          />
        )}
        <p id="edit-game-description">
          {tableStructureLocked
            ? 'This Live Table Can Be Renamed. Its Blinds, Buy-In, And Seats Are Locked.'
            : 'Structural Changes Lock As Soon As Players Become Active.'}
        </p>
        {validationError && (
          <p className={styles.dialogError} role="alert">
            {validationError}
          </p>
        )}
        <div className="arena-switch arena-ops-keys">
          <button type="button" onClick={requestClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="active" disabled={busy}>
            {busy ? 'Saving…' : 'Save Changes'}
          </button>
        </div>
      </form>
    </div>
  );
}

export function ContractHistoryDialog({
  game,
  versions,
  loading,
  onClose,
}: {
  game: ManagedGame;
  versions: ManagedGameContractVersion[];
  loading: boolean;
  onClose: () => void;
}) {
  const dialogRef = useFocusTrap(true);
  useDialogEscape(true, onClose);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  return (
    <div
      className={`${styles.dialogBackdrop} arena-workspace`}
      role="presentation"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) onClose();
      }}
    >
      <section
        ref={dialogRef}
        className={`${styles.dialog} ${styles.contractDialog} arena-case arena-ops-case`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="contract-title"
      >
        <DialogHead
          eyebrow="Published Contract History"
          title={titleCase(game.name)}
          titleId="contract-title"
          subtitle="Hashed, Versioned, Append-Only"
          pill={`V${game.contract?.version || versions[0]?.version || 0}`}
        />
        <p className="arena-ops-copy">
          Every Revision Is Hashed And Append-Only. Registered Tournament Contracts Cannot Be
          Rewritten.
        </p>
        {game.kind === 'tournament' && game.contract && (
          <div className={styles.readinessGrid} aria-label="Tournament Guarantee Readiness">
            <span>
              <small>Readiness</small>
              <strong>{titleCase(game.contract.readiness.state.replace(/_/g, ' '))}</strong>
            </span>
            <span>
              <small>Effective Guarantee</small>
              <strong>{game.contract.readiness.effectiveGuarantee.toLocaleString()}</strong>
            </span>
            {game.contract.readiness.satelliteSeatGuarantee > 0 && (
              <span>
                <small>Satellite Seat Value</small>
                <strong>{game.contract.readiness.satelliteSeatGuarantee.toLocaleString()}</strong>
              </span>
            )}
            <span>
              <small>Overlay Required</small>
              <strong>{game.contract.readiness.overlayRequired.toLocaleString()}</strong>
            </span>
            <span>
              <small>{game.contract.readiness.bankType || 'Funding'} Bank</small>
              <strong>{game.contract.readiness.bankBalance.toLocaleString()}</strong>
            </span>
            <span>
              <small>Other Live Promises</small>
              <strong>{game.contract.readiness.otherLiveExposure.toLocaleString()}</strong>
            </span>
            <span>
              <small>Short By</small>
              <strong>{game.contract.readiness.shortBy.toLocaleString()}</strong>
            </span>
          </div>
        )}
        {loading ? (
          <ArenaState tone="loading" title="Loading Contract History…" />
        ) : versions.length === 0 ? (
          <ArenaState tone="empty" title="No Published Contract Revisions Were Returned." />
        ) : (
          <div className={styles.contractVersions}>
            {versions.map((version) => (
              <details key={version.version} open={version.version === versions[0]?.version}>
                <summary>
                  <strong>Version {version.version}</strong>
                  <span>{new Date(version.publishedAt).toLocaleString()}</span>
                  <code>{version.contractHash.slice(0, 12)}</code>
                </summary>
                <div className={styles.contractMeta}>
                  <span>{titleCase(version.changeReason.replace(/_/g, ' '))}</span>
                  <span>SHA-256 {version.contractHash}</span>
                </div>
                <pre>{JSON.stringify(version.contract, null, 2)}</pre>
              </details>
            ))}
          </div>
        )}
        <div className="arena-switch arena-ops-keys">
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>
      </section>
    </div>
  );
}

export default function GameManagementPage({ scope }: { scope: Scope }) {
  const { clubId } = useParams<{ clubId: string }>();
  const { unionId, unionRef } = useUnionRouteId();
  const { user } = useAuthUser();
  const navigate = useNavigate();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const createParam = searchParams.get('create');
  const requestedCreate = CREATE_TARGETS.has(createParam as GameCreationTarget)
    ? (createParam as GameCreationTarget)
    : null;
  /* ?create=table&game=<variant>: the config form, still on THIS page. The
     selector used to navigate to /clubs/<host>/create-table/<variant>, which
     from a union console meant leaving the union for a member club's URL. */
  const gameParam = searchParams.get('game');
  const requestedGameType =
    requestedCreate === 'table' && isCreateTableGameType(gameParam) ? gameParam : null;
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [clubAccess, setClubAccess] = useState<GameCreationAccess | null>(null);
  const [scopeId, setScopeId] = useState<string | null>(null);
  const [scopeName, setScopeName] = useState(scope === 'union' ? 'Union' : 'Club');
  const [hosts, setHosts] = useState<HostClub[]>([]);
  const [hostClubId, setHostClubId] = useState('');
  const [games, setGames] = useState<ManagedGame[]>([]);
  const [counts, setCounts] = useState({
    total: 0,
    live: 0,
    scheduled: 0,
    closed: 0,
    closedWithinHorizon: 0,
    closedHorizonDays: 7,
  });
  const [countsKnown, setCountsKnown] = useState(false);
  const [nextCursor, setNextCursor] = useState<ManagedGameListCursor | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [view, setView] = usePlayerPreference<View>('gameManagement.view', 'all');
  // The section is read from the address, never held as a private tab.
  const surface = surfaceFromSection(searchParams.get('section'));
  const [surfaceDirty, setSurfaceDirty] = useState(false);
  const [editing, setEditing] = useState<ManagedGame | null>(null);
  const [scheduling, setScheduling] = useState<ManagedGame | null>(null);
  // The database identity is (kind, id). A table and tournament may legally
  // share a UUID, and more than one distinct game may be managed at once.
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());
  // State disables the painted controls; this ref closes the smaller window
  // before React commits that state, so a rapid double tap cannot launch a
  // second command for the same logical game with a different command UUID.
  const busyKeysRef = useRef<Set<string>>(new Set());
  const [contractGame, setContractGame] = useState<ManagedGame | null>(null);
  const [contractVersions, setContractVersions] = useState<ManagedGameContractVersion[]>([]);
  const [contractLoading, setContractLoading] = useState(false);
  const [health, setHealth] = useState<GameManagementHealth | null>(null);
  /*
    Health has THREE states, not two, and collapsing them is how the last two
    bugs here happened. `health === null` means "no answer yet" - which is true
    while the first read is still in flight AND true when the read failed.
    Reading null as zero invented an all-clear; reading it as failure raised a
    false alarm on every page open. This flag is the difference.
  */
  const [healthFailed, setHealthFailed] = useState(false);
  const loadEpochRef = useRef(0);
  const contractEpochRef = useRef(0);
  const loadedRouteRef = useRef('');
  const loadedViewRef = useRef<View>('all');
  /** Includes union member clubs, which are labels on rows but never creation hosts. */
  const hostNamesRef = useRef<Record<string, string>>({});
  /** Latest rows, so the refresh below never closes over a stale board. */
  const gamesRef = useRef<ManagedGame[]>([]);
  /** Games named by events since the last flush, deduplicated by kind and id. */
  const changedRef = useRef<Set<string>>(new Set());
  /**
   * An event arrived that did NOT name a game. Not every refresh event is
   * obliged to carry an id, and a targeted refresh cannot act on one that
   * does not - so it forces the full reload rather than quietly doing nothing,
   * which would drop a real change on the floor.
   */
  const sawUnnamedRef = useRef(false);
  // One load at a time, with at most one queued behind it, and a stable handle
  // so the queued one can be started from inside load's own `finally`.
  const loadInFlightRef = useRef(false);
  const rerunRef = useRef(false);
  // The queued load inherits the LOUDEST request that was folded into it. A
  // silent refresh coalesced behind another silent refresh stays silent, but
  // an operator arriving - a route change, a Try Again - must still get the
  // spinner it would have got had nothing been in flight. Losing this is how
  // coalescing turns one bug into a quieter one.
  const rerunSilentRef = useRef(true);
  const mountedRef = useRef(true);
  const loadRef = useRef<(silent?: boolean) => void>(() => {});

  const managementPath =
    scope === 'union'
      ? `/unions/${unionRef}/table-management`
      : `/clubs/${clubId}/table-management`;

  const beginGameWork = useCallback((game: Pick<ManagedGame, 'kind' | 'id'>): boolean => {
    if (!claimManagedGameWork(busyKeysRef.current, game)) return false;
    setBusyKeys(new Set(busyKeysRef.current));
    return true;
  }, []);

  const endGameWork = useCallback((game: Pick<ManagedGame, 'kind' | 'id'>): void => {
    releaseManagedGameWork(busyKeysRef.current, game);
    setBusyKeys(new Set(busyKeysRef.current));
  }, []);

  // Closing a creator keeps the operator on the section they are on.
  const clearCreate = () =>
    setSearchParams(surface === 'games' ? {} : { section: surface }, { replace: true });
  const openTableSelector = () => setSearchParams({ create: 'table' }, { replace: true });
  const openTableConfig = (gameTypeId: string) =>
    setSearchParams({ create: 'table', game: gameTypeId }, { replace: true });

  /**
   * @param silent A background refresh - realtime, the master bus, or a command
   *   that just succeeded - rather than an operator arriving. It must never put
   *   an already-rendered board back behind the loading state.
   */
  const load = useCallback(
    async (silent = false) => {
      if (!user?.id) return;
      /*
       * Invalidate the previous answer BEFORE consulting the in-flight
       * coalescer. A route or bucket can change while the old request is still
       * running; if its epoch is not retired here, that old response is still
       * considered current and can briefly publish on the new page.
       */
      const routeKey = `${scope}:${scope === 'union' ? unionRef || unionId || '' : clubId || ''}`;
      const routeChanged = loadedRouteRef.current !== routeKey;
      const viewChanged = loadedViewRef.current !== view;
      if (routeChanged || viewChanged) loadEpochRef.current += 1;
      if (viewChanged) {
        loadedViewRef.current = view;
        setGames([]);
        setNextCursor(null);
      }
      if (routeChanged) {
        loadedRouteRef.current = routeKey;
        contractEpochRef.current += 1;
        hostNamesRef.current = {};
        setAllowed(null);
        setClubAccess(null);
        setScopeId(null);
        setHosts([]);
        setHostClubId('');
        setGames([]);
        setCounts({
          total: 0,
          live: 0,
          scheduled: 0,
          closed: 0,
          closedWithinHorizon: 0,
          closedHorizonDays: 7,
        });
        setCountsKnown(false);
        setNextCursor(null);
        setLoadingMore(false);
        setHealth(null);
        setHealthFailed(false);
        setSurfaceDirty(false);
        setEditing(null);
        setScheduling(null);
        setContractGame(null);
        setContractVersions([]);
        setContractLoading(false);
        busyKeysRef.current.clear();
        setBusyKeys(new Set());
      }
      if (!silent || routeChanged || viewChanged) setLoading(true);
      // A slug in the URL is still being resolved; the resolved id re-arms load.
      if (scope === 'union' && !unionId) return;
      // Coalesce instead of stacking. Every management event for this scope
      // arrives here as a refresh, and the feed is not quiet: Deep Stack Society
      // alone wrote ~19,900 game_management_events in one hour (5.5 a second),
      // because every running tournament emits one on each row update. A full
      // load is five sequential round trips and was measured at ~11 seconds
      // against production, so refreshes were starting every 2-4 seconds and
      // running five deep. Each one re-asserted setLoading(true) on entry, while
      // the epoch guard let only a load still current at the END clear the flag
      // or publish its rows - and with a newer load always in flight, none ever
      // was. The page sat on "Loading Live Game Controls..." indefinitely with
      // every counter reading 0, while the header, which is set before the first
      // long await, read correctly. That combination is the signature of this
      // bug; if you see it again, look here first.
      if (loadInFlightRef.current) {
        rerunRef.current = true;
        if (!silent) rerunSilentRef.current = false;
        return;
      }
      loadInFlightRef.current = true;
      const requestId = ++loadEpochRef.current;
      const isCurrent = () => loadEpochRef.current === requestId;
      setLoadError(null);
      try {
        let resolvedScopeId: string;
        let resolvedScopeName: string;
        let nextHosts: HostClub[];
        /* Labels only: a union board lists games hosted by its member clubs
           too (fn_list_managed_games folds them in), and each row should name
           the club it runs under. Naming is not hosting. */
        let nextMemberNames: Record<string, string> = {};
        if (scope === 'club') {
          resolvedScopeId = await withGameManagementReadDeadline((signal) =>
            resolveClubUUID(clubId || '', signal)
          );
          const [access, clubResult] = await withGameManagementReadDeadline((signal) =>
            Promise.all([
              fetchGameCreationAccess(resolvedScopeId, signal),
              supabase.from('clubs').select('id,name').eq('id', resolvedScopeId).maybeSingle(),
            ])
          );
          if (!isCurrent()) return;
          // A member club is operated from its union console, even for a union
          // owner who technically has authority over the underlying rows.
          const standaloneAccess = access.allowed && !access.unionId;
          setClubAccess(access);
          setAllowed(standaloneAccess);
          if (!standaloneAccess) {
            setScopeId(resolvedScopeId);
            setHosts([]);
            setGames([]);
            setHealth(null);
            setSurfaceDirty(false);
            setLoading(false);
            return;
          }
          if (clubResult.error || !clubResult.data)
            throw clubResult.error || new Error('Club not found');
          resolvedScopeName = clubResult.data.name;
          setScopeName(resolvedScopeName);
          nextHosts = [{ id: resolvedScopeId, name: clubResult.data.name }];
        } else {
          if (!unionId) throw new Error('Union not found');
          resolvedScopeId = unionId;
          const canManage = await withGameManagementReadDeadline(() =>
            unionService.isUnionAdmin(unionId, user.id)
          );
          if (!isCurrent()) return;
          setAllowed(canManage);
          if (!canManage) {
            setScopeId(unionId);
            setHosts([]);
            setGames([]);
            setHealth(null);
            setSurfaceDirty(false);
            setLoading(false);
            return;
          }
          const [unionResult, houseResult, memberResult] = await Promise.all([
            supabase.from('unions').select('id,name').eq('id', unionId).maybeSingle(),
            /* THE UNION HOSTS ITS OWN GAMES (Dan 2026-09-04). A union has a
               club row of its own - same id, is_union = true - and that row is
               what its cash games and tournaments are written against
               (Midway Union: 87k tables, every live one). The member clubs
               are NOT hosts here: a club inside a union cannot build its own
               games (fn_can_create_games), and the union console must never
               let an operator hop from club to club. */
            supabase
              .from('clubs')
              .select('id,name')
              .eq('id', unionId)
              .eq('is_union', true)
              .maybeSingle(),
            supabase.from('union_clubs').select('club_id, clubs(name)').eq('union_id', unionId),
          ]);
          if (!isCurrent()) return;
          if (unionResult.error || !unionResult.data)
            throw unionResult.error || new Error('Union not found');
          if (houseResult.error) throw houseResult.error;
          if (memberResult.error) throw memberResult.error;
          resolvedScopeName = unionResult.data.name;
          setScopeName(resolvedScopeName);
          nextHosts = houseResult.data
            ? [{ id: houseResult.data.id, name: houseResult.data.name || resolvedScopeName }]
            : [];
          nextMemberNames = Object.fromEntries(
            (memberResult.data || []).map((row: any) => [
              row.club_id,
              row.clubs?.name || 'Union Club',
            ])
          );
        }

        setScopeId(resolvedScopeId);
        setHosts(nextHosts);
        /* One host per page: the club you opened, or the union you opened.
           Never carried over from a previous route and never a member club. */
        setHostClubId(nextHosts[0]?.id || '');

        // ONE wave. The board row now arrives whole - fn_list_managed_games
        // folds in each game's published contract and latest command receipt -
        // so the four dependent calls that used to sit here are gone, and the
        // health read has no reason to wait for any of it.
        const [page, healthResult] = await Promise.all([
          gameManagementService.list(scope, resolvedScopeId, null, VIEW_BUCKET[view]),
          gameManagementService
            .getHealth(scope, resolvedScopeId)
            .catch((healthError): GameManagementHealth | null => {
              // Health is telemetry beside the board, never a reason to fail it.
              reportError(healthError, 'GameManagementPage.health');
              return null;
            }),
        ]);
        if (!isCurrent()) return;
        const hostNames: Record<string, string> = {
          ...nextMemberNames,
          ...Object.fromEntries(nextHosts.map((host) => [host.id, host.name])),
        };
        hostNamesRef.current = hostNames;
        const rows: ManagedGame[] = page.items.map((row: any) =>
          toManagedGame(row, hostNames, resolvedScopeName)
        );
        /* MERGE BY COMPOSITE GAME IDENTITY, NEVER REPLACE. `setGames(rows)` handed React a brand
           new object for every row on every refresh, so the whole list
           remounted: rows flashed, an open row menu closed, and the scroll
           position jumped. A row whose fields are unchanged now keeps its
           previous identity and its DOM is left alone, which is what makes a
           background refresh invisible instead of a glitch. */
        setGames((current) => mergeManagedGames(current, rows));
        // Null counts mean unchanged, not zero: a paged read does not recount
        // the scope, and reading null as 0 would blank the header.
        if (page.counts) {
          setCounts(page.counts);
          setCountsKnown(true);
        }
        setNextCursor(page.nextCursor);
        /*
          A refused read must not silently replace the numbers already on
          screen with an alarm, and must not leave stale numbers looking live
          either. It keeps nothing and says so.
        */
        setHealth(healthResult);
        setHealthFailed(healthResult === null);
      } catch (error) {
        if (!isCurrent()) return;
        reportError(error, 'GameManagementPage.load');
        // A failed read before an authority result must retire Checking. Keep
        // a previously granted board for its own data-error surface.
        setAllowed((current) => (current === null ? false : current));
        setClubAccess((current) => current ?? GAME_CREATION_DENIED);
        /* The board prints a plain Title Case sentence, never "TypeError:
           Failed to fetch" (safeErrorMessage keeps the raw text in dev, and the
           report above keeps it for us). The health read rode in the same wave
           and never landed, so the rail says Unavailable instead of reading
           forever. */
        setLoadError(titleCase(safeErrorMessage(error, 'Games Could Not Be Loaded.')));
        setHealthFailed(true);
      } finally {
        loadInFlightRef.current = false;
        // A superseded request must not lower the new route's loading curtain.
        if (isCurrent()) setLoading(false);
        if (rerunRef.current && mountedRef.current) {
          rerunRef.current = false;
          const rerunSilent = rerunSilentRef.current;
          rerunSilentRef.current = true;
          // A refresh arrived mid-flight. Serve it once, at the volume it asked
          // for. Deferred so this load's own state updates commit first.
          setTimeout(() => {
            if (mountedRef.current) loadRef.current(rerunSilent);
          }, 0);
        } else {
          rerunRef.current = false;
          rerunSilentRef.current = true;
        }
      }
    },
    [clubId, scope, unionId, unionRef, user?.id, view]
  );
  loadRef.current = load;

  // Unmounting retires every load still in flight. Bumping the epoch is what
  // makes isCurrent() false for them, so a request that resolves after the
  // operator has left publishes nothing and starts no follow-on work.
  useEffect(() => {
    // Re-armed on mount, not just initialised at declaration: StrictMode mounts,
    // unmounts and remounts, and a flag only ever set to false would leave the
    // remounted page unable to serve a coalesced refresh for the rest of its life.
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadEpochRef.current += 1;
      contractEpochRef.current += 1;
    };
  }, []);

  const loadMore = useCallback(async () => {
    if (!scopeId || !nextCursor || loadingMore) return;
    const requestEpoch = loadEpochRef.current;
    const requestScopeId = scopeId;
    setLoadingMore(true);
    try {
      const page = await gameManagementService.list(scope, scopeId, nextCursor, VIEW_BUCKET[view]);
      if (loadEpochRef.current !== requestEpoch || scopeId !== requestScopeId) return;
      // Same as the first page: the rows already carry their contract and
      // their last command, so Load More is one request, not five.
      const rows: ManagedGame[] = page.items.map((row: any) =>
        toManagedGame(row, hostNamesRef.current, scopeName)
      );
      setGames((current) => {
        const seen = new Set(current.map(managedGameKey));
        return [...current, ...rows.filter((game) => !seen.has(managedGameKey(game)))];
      });
      // Null on a paged read means unchanged, not zero.
      if (page.counts) {
        setCounts(page.counts);
        setCountsKnown(true);
      }
      setNextCursor(page.nextCursor);
    } catch (error) {
      if (loadEpochRef.current !== requestEpoch) return;
      toast.error(error instanceof Error ? error.message : 'Could not load more games.');
    } finally {
      if (loadEpochRef.current === requestEpoch) setLoadingMore(false);
    }
  }, [loadingMore, nextCursor, scope, scopeId, scopeName, toast, view]);

  useEffect(() => {
    void load();
  }, [load]);

  // The hamburger menu navigates with buttons, not links, so the click guard
  // below never sees it. It asks this question before it leaves instead.
  useEffect(() => {
    if (!surfaceDirty) return;
    return holdInAppNavigation(() =>
      window.confirm('Leave Table Management And Discard Your Unsaved Changes?')
    );
  }, [surfaceDirty]);

  // popstate has already moved the browser by the time React Router hears it.
  // Stop that event when the operator refuses, then put the history cursor
  // back on the exact entry where the draft was created.
  useEffect(() => {
    if (!surfaceDirty) return;
    const anchorUrl = window.location.href;
    const anchorState = window.history.state;
    const anchorIndex = Number.isInteger(anchorState?.idx) ? anchorState.idx : null;
    let restoring = false;
    const onPopState = (event: PopStateEvent) => {
      if (restoring) {
        restoring = false;
        return;
      }
      if (window.confirm('Leave Table Management And Discard Your Unsaved Changes?')) return;
      event.stopImmediatePropagation();
      const destinationIndex = Number.isInteger(event.state?.idx) ? event.state.idx : null;
      if (anchorIndex !== null && destinationIndex !== null && destinationIndex !== anchorIndex) {
        restoring = true;
        window.history.go(anchorIndex - destinationIndex);
      } else {
        window.history.pushState(anchorState, '', anchorUrl);
      }
    };
    window.addEventListener('popstate', onPopState, true);
    return () => window.removeEventListener('popstate', onPopState, true);
  }, [surfaceDirty]);

  // BrowserRouter links do not fire beforeunload. Protect drafts when an
  // operator leaves through any in-app link.
  useEffect(() => {
    if (!surfaceDirty) return;
    const onClickCapture = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const anchor = (event.target as HTMLElement | null)?.closest?.(
        'a[href]'
      ) as HTMLAnchorElement | null;
      if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
      const href = anchor.getAttribute('href') || '';
      if (!href || href.startsWith('#')) return;
      let destination: URL;
      try {
        destination = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (
        destination.origin !== window.location.origin ||
        (destination.pathname === window.location.pathname &&
          destination.search === window.location.search)
      )
        return;
      if (!window.confirm('Leave Table Management And Discard Your Unsaved Changes?')) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    document.addEventListener('click', onClickCapture, true);
    return () => document.removeEventListener('click', onClickCapture, true);
  }, [surfaceDirty]);

  /* A BACKGROUND REFRESH IS NOT A LIVE VIDEO FEED (Dan 2026-09-02): "CLUBS
     SHOULD NOT BE RANDOMLY REFRESHING ON THEIR OWN, IT FEELS LIKE A BUG OR
     GLITCH ... ITS ALSO HAPPENING INSIDE OF THE TABLE MANAGEMENT PAGE."

     The event feed this page listens to is not an occasional signal - every
     running game writes a game_management_events row on each update, measured
     2026-09-02 at 2,108 rows in ten minutes for ONE club, 3.5 a second. On a
     350 ms debounce that is a full reload starting the moment the previous one
     lands, forever, in every open tab.

     This uses the shared useCoalescedRefresh rather than its own timer. #2728
     wrote that hook, used it in ClubHomePage, and then hand-rolled the same
     rate limit, the same visibility gate and the same pending flag here - so
     the behaviour existed twice, and only the copy in the hook had tests.
     Deleting the copy also gains refreshNow(), which is the piece the inline
     version never had and which the two callers below actually need.

     A game whose state matters to the second is watched from the table, not
     from a management list. */
  const { request: requestBoardRefresh, refreshNow: refreshBoardNow } = useCoalescedRefresh(
    () => void loadRef.current(true),
    { minIntervalMs: 20_000 }
  );

  /**
   * Read back the games that changed, not the whole board.
   *
   * Every management event used to become a full reload. The feed is not
   * gentle - 421 table updates in one measured minute - and what actually
   * moved was usually one row's player count. fn_list_managed_games can now
   * return a single enriched row, skipping both whole-scope scans: 2 ms
   * against production versus 21 ms for the full page, and one row on the
   * wire instead of a hundred.
   *
   * It falls back to requestBoardRefresh - which is coalesced, rate
   * limited and skipped while the tab is hidden - whenever a splice would be a
   * lie:
   *   - a changed game is not on the board (created, or on another page)
   *   - the row is gone from this scope (null)
   *   - the row changed BUCKET, so it belongs under a different tab now
   *   - a tournament's start time changed, so its ordered position moved
   *   - more games changed at once than a full read is worth
   * The bucket case matters twice over: the counters are per-bucket totals, so
   * a row that stays in its bucket cannot move any of them, and one that
   * leaves it moves two. That is precisely why the counters can be left alone
   * on the fast path and must be recomputed on the slow one.
   */
  const refreshChangedGames = useCallback(async () => {
    const ids = Array.from(changedRef.current);
    const unnamed = sawUnnamedRef.current;
    changedRef.current.clear();
    sawUnnamedRef.current = false;
    if (!scopeId || unnamed) {
      requestBoardRefresh();
      return;
    }
    // Nothing was named and nothing was unnamed: there is nothing to refresh.
    // Reloading here would turn a spurious wake into a full board read.
    if (ids.length === 0) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      requestBoardRefresh();
      return;
    }
    const known = ids
      .map((key) => gamesRef.current.find((game) => managedGameKey(game) === key))
      .filter((game): game is ManagedGame => Boolean(game));
    if (known.length !== ids.length || known.length > TARGETED_REFRESH_MAX) {
      requestBoardRefresh();
      return;
    }
    const requestEpoch = loadEpochRef.current;
    const requestScopeId = scopeId;
    try {
      const fresh = await Promise.all(
        known.map((game) => gameManagementService.getGame(scope, scopeId, game.kind, game.id))
      );
      if (loadEpochRef.current !== requestEpoch || scopeId !== requestScopeId) return;
      const mapped = fresh.map((row) =>
        row ? toManagedGame(row, hostNamesRef.current, scopeName) : null
      );
      const splicable = mapped.every(
        (row, index) =>
          row &&
          row.bucket === known[index].bucket &&
          (row.kind !== 'tournament' || row.startTime === known[index].startTime)
      );
      if (!splicable) {
        requestBoardRefresh();
        return;
      }
      const byKey = new Map(mapped.map((row) => [managedGameKey(row!), row as ManagedGame]));
      setGames((current) => current.map((game) => byKey.get(managedGameKey(game)) ?? game));
    } catch (error) {
      // A targeted read that fails is not a reason to show stale rows.
      reportError(error, 'GameManagementPage.refreshChangedGames');
      requestBoardRefresh();
    }
  }, [requestBoardRefresh, scope, scopeId, scopeName]);

  // Accumulate every event. The decider below is debounced, and a debounced
  // subscription only ever sees the LAST payload of a burst - which would
  // refresh one game and silently miss the other four hundred.
  useMasterBusSubscriptions([...GAME_REFRESH_EVENTS], (payload: unknown) => {
    const event = payload as { tableId?: string; tournamentId?: string } | null;
    if (event?.tableId) changedRef.current.add(`table:${event.tableId}`);
    else if (event?.tournamentId) changedRef.current.add(`tournament:${event.tournamentId}`);
    else sawUnnamedRef.current = true;
  });

  useMasterBusSubscriptions(
    [...GAME_REFRESH_EVENTS],
    () => {
      void refreshChangedGames();
    },
    { debounce: 350 }
  );

  /* These two must not wait, and must not leave a scheduled refresh behind.
     refreshNow() is load(true) plus cancelling any pending timer - which is
     the difference that matters: calling load() directly left the coalescer's
     timer armed, so a redundant second reload fired up to 20 seconds later
     having just been superseded.

     An access change alters what the operator is allowed to see. onResync
     fires when the visible management feed has (re)connected and is saying "I
     may have missed something", which is precisely the moment a rate limit
     must not add delay. */
  /* A RECHECK WAITS ITS TURN (2026-11-29). A tab return, a network return
     or an account-channel rejoin announces an access change with `recheck`:
     a signal may have been missed, nothing is known to have changed. It went
     through refreshNow() like a real change, so every tab return sent the
     five board reads at once, past the rate limit and even in a hidden tab.
     A recheck now asks the coalesced, visibility-gated refresh. A real change
     still refreshes at once. The debounced handler only sees the last payload
     of a burst, so a real change is remembered as it arrives. */
  const realAccessChangeRef = useRef(false);
  const relevantAccessChangeRef = useRef(false);
  useMasterBusSubscription('GAME_MANAGEMENT_ACCESS_CHANGED', (payload) => {
    const targetScopeId = payload?.scopeId ?? payload?.clubId;
    if (targetScopeId && scopeId && targetScopeId !== scopeId) return;
    relevantAccessChangeRef.current = true;
    if (payload?.recheck !== true) realAccessChangeRef.current = true;
  });
  useMasterBusSubscriptions(
    ['GAME_MANAGEMENT_ACCESS_CHANGED'],
    () => {
      if (!relevantAccessChangeRef.current) return;
      relevantAccessChangeRef.current = false;
      const recheckOnly = !realAccessChangeRef.current;
      realAccessChangeRef.current = false;
      if (recheckOnly) {
        requestBoardRefresh();
        return;
      }
      refreshBoardNow();
    },
    { debounce: 100 }
  );

  const realtimeStatus = useGameManagementRealtime({
    scope,
    scopeId: scopeId || '',
    enabled: allowed === true && Boolean(scopeId),
    onResync: () => refreshBoardNow(),
  });

  // The server returned exactly this tab's bucket, so there is nothing left to
  // filter. Kept as a named value because the render reads it in several places.
  useEffect(() => {
    gamesRef.current = games;
  }, [games]);

  const filteredGames = games;

  const liveCount = counts.live;
  const scheduledCount = counts.scheduled;

  /*
    What paging can actually reach.

    `counts.total` summarises the whole scope; the ROWS honour the closed
    horizon. On Midway Union that was 79,142 against 35,745 - the header
    promised forty-three thousand games the board would never hand over, and
    "Load More - 50 Of 79142" counted towards a number no amount of clicking
    could arrive at. A total nobody can reconcile is worse than no total.

    Live and scheduled are never withheld by age, so only the closed leg is
    horizon-bound.
  */
  /*
    A count that is not a number counts as nothing.

    The service normalises every field through numberValue(), so production
    cannot reach here with a hole - but this arithmetic is the only place on
    the page that ADDS three of them together, and a single undefined turns the
    Total into "NaN" on an operator console. Three tests whose fixtures predate
    closedWithinHorizon were already rendering exactly that, which is the
    warning worth listening to: the sum is one field away from lying, and the
    field can go missing for reasons this component will never see.
  */
  const tally = (value: number) => (Number.isFinite(value) ? value : 0);
  const reachableTotal =
    tally(counts.live) + tally(counts.scheduled) + tally(counts.closedWithinHorizon);
  const archivedBeyondHorizon = Math.max(
    0,
    tally(counts.closed) - tally(counts.closedWithinHorizon)
  );
  /*
    `counts` starts as a zero-filled object, and this rail renders as soon as
    access resolves - before the first list has come back. So for the length of
    the first load every figure here is a placeholder, and the ONLY one that
    makes a claim is the tooltip: "Every Game In This Scope Is On The Board"
    asserted about a scope nothing has read yet. Same failure as the health
    rail's `?? 0`, introduced in the same breath as the fix for it.

    A zero next to the word Live is read as "counting"; a sentence is read as
    an answer. The sentence waits for the read.
  */
  const countsCanBeExplained = countsKnown && !loadError;
  /* The tab decides what "of" means: paging the Closed tab reaches the closed
     games within the horizon, not the whole board. */
  const viewTotal =
    view === 'running'
      ? counts.live
      : view === 'scheduled'
        ? counts.scheduled
        : view === 'closed'
          ? counts.closedWithinHorizon
          : reachableTotal;

  const tournamentFormat =
    requestedCreate === 'spin' ? 'spin' : requestedCreate === 'sng' ? 'sng' : 'mtt_freezeout';
  const tournamentModalOpen =
    requestedCreate === 'event' || requestedCreate === 'spin' || requestedCreate === 'sng';

  const changeSurface = async (nextSurface: ManagementSurface): Promise<boolean> => {
    if (nextSurface === surface) return true;
    if (
      surfaceDirty &&
      !(await confirmDialog({
        message: 'Discard the unsaved changes on this management section?',
        variant: 'danger',
      }))
    )
      return false;
    setSurfaceDirty(false);
    // Replace, not push: Back still leaves Table Management exactly as it did
    // when the section was a tab, so no new history step can strand a draft.
    setSearchParams(nextSurface === 'games' ? {} : { section: nextSurface }, { replace: true });
    return true;
  };

  const openCreationFromHeader = async (path: string) => {
    // These controls stay visible on all three management sections. A URL
    // change alone does not unmount Ticker or Messages, so explicitly return
    // to the Game Board before opening its embedded creator. Reuse the same
    // draft guard as the section tabs so this shortcut cannot discard work.
    if (!(await changeSurface('games'))) return;
    navigate(path);
  };

  const closeGame = async (game: ManagedGame) => {
    if (game.players > 0 || game.contract?.contractLocked) {
      toast.error(
        game.kind === 'table'
          ? 'This table cannot be closed while players are seated. Ask every player to leave first.'
          : 'This tournament cannot be cancelled after a player has registered.'
      );
      return;
    }
    if (!beginGameWork(game)) return;
    try {
      const confirmed = await confirmDialog({
        message:
          game.kind === 'table'
            ? `Close ${titleCase(game.name)}? Only an empty table can be closed.`
            : `Cancel ${titleCase(game.name)}? This is allowed only before the first registration.`,
        variant: 'danger',
      });
      if (!confirmed) return;
      await gameManagementService.close(game.kind, game.id, game.contract?.version);
      toast.success(
        game.kind === 'table' ? 'Empty table closed.' : 'Unregistered tournament cancelled.'
      );
      await load(true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not close the game.');
    } finally {
      endGameWork(game);
    }
  };

  const openContractHistory = async (game: ManagedGame) => {
    const requestEpoch = ++contractEpochRef.current;
    setContractGame(game);
    setContractVersions([]);
    setContractLoading(true);
    try {
      const versions = await gameManagementService.getContractHistory(game.kind, game.id);
      if (contractEpochRef.current !== requestEpoch) return;
      setContractVersions(versions);
    } catch (error) {
      if (contractEpochRef.current !== requestEpoch) return;
      toast.error(error instanceof Error ? error.message : 'Could not load contract history.');
      setContractGame(null);
    } finally {
      if (contractEpochRef.current === requestEpoch) setContractLoading(false);
    }
  };

  const closeContractHistory = () => {
    contractEpochRef.current += 1;
    setContractGame(null);
    setContractVersions([]);
    setContractLoading(false);
  };

  if (allowed === null) {
    return (
      <main className={`${styles.page} arena-workspace`}>
        <ArenaWorkspaceHeader
          area="control"
          title="Table Management"
          context="Security Check"
          subtitle="Reading Your Management Authority"
          summary={TABLE_MANAGEMENT_SUMMARY}
        />
        <section className="arena-case arena-ops-case">
          <ArenaState tone="loading" title="Verifying Game-Management Access…" />
        </section>
      </main>
    );
  }

  if (allowed === false) {
    const unionManagedClub =
      scope === 'club' && Boolean(clubAccess?.unionId || clubAccess?.reason === 'union_only');
    const accessUnverified =
      (scope === 'club' && clubAccess?.reason === 'check_failed') ||
      (scope === 'union' && loadError !== null);
    const clubAccessTitle = unionManagedClub
      ? 'This Club Is Managed By Its Union'
      : accessUnverified
        ? 'Management Access Could Not Be Verified'
        : clubAccess?.reason === 'unknown_club'
          ? 'Club Not Found'
          : clubAccess?.reason === 'not_signed_in'
            ? 'Sign In Required'
            : 'Club Staff Access Required';
    const clubAccessMessage = unionManagedClub
      ? 'When A Club Joins A Union, Its Staff Can No Longer Create, Change, Close, Or View Management Controls For Games. Use The Union Console Instead.'
      : accessUnverified
        ? 'The Authoritative Game-Management Access Check Is Unavailable. Try Again Before Making Changes.'
        : clubAccess?.reason === 'unknown_club'
          ? 'This Club Could Not Be Found, So Its Game-Management Controls Cannot Be Opened.'
          : clubAccess?.reason === 'not_signed_in'
            ? 'Sign In Before Opening Club Game-Management Controls.'
            : 'Only The Club Owner And Club Admins Can Manage Games For A Standalone Club.';
    return (
      <main className={`${styles.page} arena-workspace`}>
        <ArenaWorkspaceHeader
          area="control"
          title={
            accessUnverified
              ? 'Management Access Could Not Be Verified'
              : scope === 'club'
                ? clubAccessTitle
                : 'Union Admin Required'
          }
          context="Management Locked"
          subtitle="Game Management Is Restricted"
          summary={TABLE_MANAGEMENT_SUMMARY}
        />
        <section className="arena-case arena-ops-case">
          <ArenaState
            tone="error"
            title="Locked"
            message={
              accessUnverified
                ? 'The Authoritative Game-Management Access Check Is Unavailable. Try Again Before Making Changes.'
                : scope === 'club'
                  ? clubAccessMessage
                  : 'Only The Union Owner And Union Admins Can Manage Union Games.'
            }
            actions={
              <>
                {accessUnverified && (
                  <button
                    type="button"
                    onClick={() => {
                      setAllowed(null);
                      setClubAccess(null);
                      void load();
                    }}
                  >
                    Retry
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => navigate(scope === 'club' ? `/clubs/${clubId}` : '/unions')}
                >
                  Return
                </button>
              </>
            }
          />
        </section>
      </main>
    );
  }

  /* A creator is its own page composition. It replaces the Game Board on
     screen instead of printing inside the board's console, and the board's
     console is never drawn around it. */
  const creatorStage: 'selector' | 'config' | null =
    surface === 'games' && requestedCreate === 'table' && hostClubId
      ? requestedGameType
        ? 'config'
        : 'selector'
      : null;
  const unionHostUnavailable = scope === 'union' && !loading && hosts.length === 0;
  const creationDisabledReason = unionHostUnavailable
    ? 'Game Creation Is Unavailable Until This Union Has A House Club Row.'
    : undefined;

  return (
    <main className={`${styles.page} arena-workspace`} data-management-surface={surface}>
      {/* #SmarterDesign (Dan 2026-11-27): one chrome mast with the club or
          union name and the "?" help, the sections as one chrome switch that
          lights the section on show, and the Game Board as a thin chrome case
          whose counts and health read as chrome meters. */}
      {/* The mast belongs to the Game Board. Ticker Management and Club
          Messages are their own pages with their own chrome case heads, and a
          creator replaces the board, so neither prints a second title. */}
      {surface === 'games' && !creatorStage && (
        <ArenaWorkspaceHeader
          area="control"
          title="Table Management"
          id="table-management-title"
          /* The club or union name alone: with a suffix, a long union name
           fitted down to seven pixels. The line under it says the rest. */
          context={titleCase(scopeName)}
          subtitle={scope === 'union' ? 'Union Command' : 'Club Command'}
          summary={TABLE_MANAGEMENT_SUMMARY}
        />
      )}
      <nav
        className={`${styles.surfaceNav} arena-switch arena-ops-keys`}
        aria-label="Management Sections"
      >
        {(
          [
            ['games', 'Game Board', 'Running & Scheduled'],
            ['ticker', 'Ticker Management', 'Live Message Rail'],
            ['messages', 'Club Messages', 'Identity & Announcements'],
          ] as Array<[ManagementSurface, string, string]>
        ).map(([key, label, detail]) => (
          <button
            key={key}
            type="button"
            className={surface === key ? 'active' : ''}
            aria-current={surface === key ? 'page' : undefined}
            onClick={() => {
              // A creator page REPLACES the board rather than sitting inside
              // it, so the Game Board button is also its way back.
              if (key === 'games' && surface === 'games' && requestedCreate) {
                clearCreate();
                return;
              }
              void changeSurface(key);
            }}
            title={
              surfaceDirty && surface !== key ? 'Unsaved Changes Will Need Confirmation' : undefined
            }
          >
            <strong>{label}</strong>
            <small>{detail}</small>
          </button>
        ))}
      </nav>

      {surface !== 'games' && !creatorStage && (
        <section className={styles.sectionCreationActions} aria-label="Game Creation Controls">
          <GameCreationActions
            managementPath={managementPath}
            disabled={!hostClubId}
            disabledReason={creationDisabledReason}
            onNavigate={(path) => void openCreationFromHeader(path)}
            arena
          />
          {unionHostUnavailable && (
            <p className={styles.creationUnavailable} role="status" aria-live="polite">
              {creationDisabledReason}
            </p>
          )}
        </section>
      )}

      {surface === 'games' && !creatorStage && (
        <section
          className={`${styles.board} arena-case arena-ops-case`}
          aria-label="Game Board"
          aria-busy={loading}
        >
          <h2 className="arena-section-title">
            Game Board
            {/* A board that has not read yet, or could not, does not claim to
                hold zero games. */}
            <small>
              {loadError ? 'Unavailable' : loading ? 'Loading' : `${reachableTotal} Games`}
            </small>
          </h2>
          <header className={styles.commandHeader}>
            <div className={styles.heroCopy}>
              <span className={styles.safetyLine}>Live Contract · Occupied Games Stay Locked</span>
            </div>
            <div className={styles.headerRight}>
              <div className={styles.countRail}>
                <span
                  className={`${realtimeStatus === 'current' ? styles.healthGood : styles.healthWarn} arena-meter`}
                  role="status"
                  aria-live="polite"
                >
                  <strong>{realtimeStatus === 'current' ? 'Updated' : 'Recovering'}</strong>{' '}
                  Automatically
                </span>
                {countsKnown ? (
                  <>
                    <span className="arena-meter">
                      <strong>{liveCount}</strong> Live
                    </span>
                    <span className="arena-meter">
                      <strong>{scheduledCount}</strong> Scheduled
                    </span>
                    <span
                      className="arena-meter"
                      title={
                        archivedBeyondHorizon
                          ? `${archivedBeyondHorizon} More Closed Games Are Older Than The ${counts.closedHorizonDays}-Day Board Horizon And Are Not Listed`
                          : countsCanBeExplained
                            ? 'Every Game In This Scope Is On The Board'
                            : undefined
                      }
                    >
                      <strong>{reachableTotal}</strong> Total
                    </span>
                  </>
                ) : (
                  <span className="arena-meter">
                    <strong>{loadError ? 'Unavailable' : 'Reading'}</strong> Game Counts
                  </span>
                )}
              </div>
              <div className={styles.healthRail} aria-label="Management Health">
                {/*
              A health read that FAILED must not render as zeros. `?? 0` used to
              paint "0 Integrity Alerts" whether the answer was zero or whether
              nobody could be asked - and the operator has no way to tell those
              apart. Health is telemetry, so a failed read still never blocks the
              board; it just says so instead of impersonating an all-clear.
            */}
                {healthFailed ? (
                  <span className={styles.healthAlert}>Management Health Unavailable</span>
                ) : health === null ? (
                  /* Still in flight. Not an alarm, and not a row of zeros either. */
                  <span>Reading Management Health</span>
                ) : (
                  <>
                    <span>{health.commandsLast24h} Commands / 24h</span>
                    <span>{health.rejectedLast24h} Rejected</span>
                    <span className={health.integrityAlerts ? styles.healthAlert : undefined}>
                      {health.integrityAlerts} Integrity Alerts
                    </span>
                    <span>{health.scheduledPending} Pending Schedules</span>
                    <span className={health.scheduledRejected24h ? styles.healthAlert : undefined}>
                      {health.scheduledRejected24h} Schedule Rejects
                    </span>
                    <span title={formatEventClock(health.lastEventAt)}>
                      {health.eventsLastHour} Events / Hour
                    </span>
                    <span title={`${health.retentionDays}-Day Realtime Retention`}>
                      {health.eventRows.toLocaleString()}
                      {health.eventRowsCapped ? '+' : ''} Realtime Events
                    </span>
                  </>
                )}
              </div>
              <GameCreationActions
                managementPath={managementPath}
                disabled={!hostClubId}
                disabledReason={creationDisabledReason}
                onNavigate={(path) => void openCreationFromHeader(path)}
                arena
              />
            </div>
          </header>

          {scope === 'union' && hostClubId && (
            /* NO HOST SWITCHING (Dan 2026-09-04): "when you are on this page, it
           must be only for the page you opened it in, you can't jump from club
           to club." The host is the union itself, stated, not selectable. */
            <p className={styles.hostPicker} aria-label="Host">
              Host
              <strong>
                {titleCase(hosts.find((host) => host.id === hostClubId)?.name || scopeName)}
              </strong>
            </p>
          )}

          {scope === 'union' && hosts.length === 0 && !loading && allowed && (
            <ArenaState
              tone="empty"
              title="This Union Has No House Club Row Yet, So It Cannot Host Games Of Its Own."
            />
          )}

          <nav className={`${styles.filters} arena-switch arena-ops-keys`} aria-label="Game Status">
            {(['all', 'running', 'scheduled', 'closed'] as View[]).map((item) => (
              <button
                key={item}
                type="button"
                className={view === item ? 'active' : ''}
                aria-pressed={view === item}
                onClick={() => setView(item)}
              >
                {item}
              </button>
            ))}
          </nav>

          {loadError ? (
            <ArenaState
              tone="error"
              title="Game Board Unavailable"
              message={loadError}
              actions={
                <button type="button" onClick={() => void load()}>
                  Try Again
                </button>
              }
            />
          ) : loading ? (
            <ArenaState tone="loading" title="Loading Live Game Controls…" />
          ) : filteredGames.length === 0 ? (
            <ArenaState
              tone="empty"
              title="No Games In This View"
              message="Use The Controls Above To Add The First One."
            />
          ) : (
            <section className={styles.gameList} aria-label="Managed Games">
              {filteredGames.map((game) => {
                const closed = game.bucket === BUCKET_CLOSED;
                const tournamentLocked =
                  game.kind === 'tournament' && Boolean(game.contract?.contractLocked);
                const cardPrimaryLabel =
                  game.kind === 'table' && !closed
                    ? 'Open Table'
                    : !closed && !tournamentLocked
                      ? 'Edit Game'
                      : 'Contract';
                return (
                  <article
                    key={`${game.kind}-${game.id}`}
                    className={`${styles.gameRow} arena-ledger-row`}
                  >
                    <ArenaGameCard
                      className={styles.managedCard}
                      data={{
                        id: game.id,
                        family: managedGameFamily(game),
                        title: titleCase(game.name),
                        subtitle: titleCase(game.hostName),
                        gameType: game.variant.toUpperCase(),
                        stakes:
                          game.kind === 'table' ? `${game.smallBlind}/${game.bigBlind}` : undefined,
                        players: `${game.players}${game.maxPlayers !== null ? `/${game.maxPlayers}` : ''}`,
                        registered:
                          game.kind === 'tournament'
                            ? `${game.players}${game.maxPlayers !== null ? `/${game.maxPlayers}` : ''}`
                            : undefined,
                        buyIn:
                          game.kind === 'table'
                            ? isFixedLimitVariant(game.variant)
                              ? `${game.minBuyIn} Min / No Maximum`
                              : `${game.minBuyIn}-${game.maxBuyIn}`
                            : String(game.buyIn),
                        startTime:
                          game.kind === 'tournament' ? formatTime(game.startTime) : undefined,
                        status: managedGameStatus(game),
                        statusLabel: isBaggedStatus(game.status)
                          ? DAY_COMPLETE_LABEL
                          : titleCase(game.status.replace(/_/g, ' ')),
                        rules: [],
                      }}
                      actions={{
                        primaryLabel: cardPrimaryLabel,
                        secondaryLabel: cardPrimaryLabel === 'Contract' ? undefined : 'Contract',
                        showIcons: false,
                        busy: busyKeys.has(managedGameKey(game)),
                        onSecondary: () => void openContractHistory(game),
                        onPrimary: () => {
                          if (cardPrimaryLabel === 'Open Table') {
                            navigate(`/table/${game.id}`);
                          } else if (cardPrimaryLabel === 'Edit Game') {
                            setEditing(game);
                          } else {
                            void openContractHistory(game);
                          }
                        },
                      }}
                    />
                    <span
                      className={`${styles.statusRail} ${game.bucket === BUCKET_LIVE ? styles.live : closed ? styles.closed : styles.scheduled}`}
                      aria-hidden="true"
                    />
                    <div className={styles.gameIdentity}>
                      {game.contract && (
                        <div className={styles.contractRail}>
                          <span>Contract V{game.contract.version}</span>
                          <span>{game.contract.contractHash.slice(0, 8)}</span>
                          {game.contract.contractLocked && (
                            <span className={styles.locked}>Locked</span>
                          )}
                          {game.kind === 'tournament' && (
                            <span
                              className={
                                game.contract.readiness.canStart ? styles.ready : styles.blocked
                              }
                              title={
                                game.contract.readiness.state === 'funding_blocked'
                                  ? `Guarantee Short By ${game.contract.readiness.shortBy.toLocaleString()} Chips`
                                  : 'Published Contract Readiness'
                              }
                            >
                              {game.contract.readiness.state === 'funding_blocked'
                                ? `Funding Short ${game.contract.readiness.shortBy.toLocaleString()}`
                                : titleCase(game.contract.readiness.state.replace(/_/g, ' '))}
                            </span>
                          )}
                        </div>
                      )}
                      {game.lastCommand && (
                        <div
                          className={`${styles.commandReceipt} ${
                            game.lastCommand.status === 'rejected' ||
                            game.lastCommand.reconciliationState === 'version_drift'
                              ? styles.commandRejected
                              : ''
                          }`}
                          title={`Command ${game.lastCommand.commandId}`}
                        >
                          <span>
                            {game.lastCommand.status === 'succeeded'
                              ? 'Confirmed'
                              : titleCase(game.lastCommand.status.replace(/_/g, ' '))}{' '}
                            {titleCase(game.lastCommand.action.replace(/_/g, ' '))}
                          </span>
                          <code>{game.lastCommand.commandId.slice(0, 8)}</code>
                          <span>
                            V{game.lastCommand.versionBefore} → V{game.lastCommand.versionAfter}
                          </span>
                          {game.lastCommand.reconciliationState === 'version_drift' && (
                            <span>Revision Check Failed</span>
                          )}
                        </div>
                      )}
                      {game.pendingSchedule && (
                        <div className={styles.scheduleRail}>
                          <span>Close Scheduled</span>
                          <strong>{formatTime(game.pendingSchedule.executeAt)}</strong>
                          <button
                            type="button"
                            disabled={busyKeys.has(managedGameKey(game))}
                            onClick={async () => {
                              if (!beginGameWork(game)) return;
                              try {
                                await gameManagementService.cancelSchedule(
                                  game.pendingSchedule!.scheduleId
                                );
                                toast.success('Scheduled close cancelled.');
                                await load(true);
                              } catch (error) {
                                toast.error(
                                  error instanceof Error
                                    ? error.message
                                    : 'Could not cancel this schedule.'
                                );
                              } finally {
                                endGameWork(game);
                              }
                            }}
                          >
                            Cancel Schedule
                          </button>
                        </div>
                      )}
                    </div>
                    <div className={`${styles.rowActions} arena-switch arena-ops-keys`}>
                      {/* Multi-day: Reschedule Day 2, only while the next day
                          is scheduled; renders nothing otherwise. */}
                      {game.kind === 'tournament' && !closed && isBaggedStatus(game.status) && (
                        <RescheduleStageControl tournamentId={game.id} status={game.status} />
                      )}
                      {/*
                      Open, Pause, Schedule and Close are all gated on !closed
                      and Edit was not, so a finished game could be renamed and
                      re-limited from the board. Nothing downstream refuses it:
                      fn_update_managed_game never looks at the status for a
                      table. A closed game is history, so it is read-only here.
                    */}
                      {!closed && (
                        <button
                          onClick={() => {
                            if (game.kind === 'tournament' && game.contract?.contractLocked) {
                              toast.error(
                                'This tournament cannot be modified after a player has registered.'
                              );
                              return;
                            }
                            setEditing(game);
                          }}
                          disabled={busyKeys.has(managedGameKey(game))}
                          title={
                            game.kind === 'tournament' && game.contract?.contractLocked
                              ? 'Locked After The First Registration'
                              : 'Edit Game'
                          }
                          aria-disabled={
                            game.kind === 'tournament' && game.contract?.contractLocked
                              ? true
                              : undefined
                          }
                        >
                          Edit
                        </button>
                      )}
                      {game.kind === 'table' && !closed && (
                        <button
                          type="button"
                          disabled={busyKeys.has(managedGameKey(game))}
                          onClick={async () => {
                            const paused = game.status.toLowerCase() === 'paused';
                            if (!beginGameWork(game)) return;
                            try {
                              if (paused) await gameManagementService.resume(game.id);
                              else await gameManagementService.pause(game.id);
                              toast.success(
                                paused ? 'Table resumed.' : 'Table will pause after this hand.'
                              );
                              await load(true);
                            } catch (error) {
                              toast.error(
                                error instanceof Error
                                  ? error.message
                                  : `Could not ${paused ? 'resume' : 'pause'} this table.`
                              );
                            } finally {
                              endGameWork(game);
                            }
                          }}
                          title={
                            game.status.toLowerCase() === 'paused'
                              ? 'Resume Dealing'
                              : 'Pause Safely After The Current Hand'
                          }
                        >
                          {game.status.toLowerCase() === 'paused' ? 'Resume' : 'Pause'}
                        </button>
                      )}
                      {!closed && !game.pendingSchedule && (
                        <button
                          onClick={() => {
                            if (game.players > 0 || game.contract?.contractLocked) {
                              toast.error(
                                game.kind === 'table'
                                  ? 'Players must leave before a close can be scheduled.'
                                  : 'A registered tournament cannot be scheduled for cancellation.'
                              );
                              return;
                            }
                            setScheduling(game);
                          }}
                          disabled={busyKeys.has(managedGameKey(game)) || !game.contract}
                          aria-disabled={
                            game.players > 0 || game.contract?.contractLocked ? true : undefined
                          }
                          title={
                            game.players > 0 || game.contract?.contractLocked
                              ? 'Occupied Or Registered Games Stay Locked'
                              : 'Schedule A Guarded Future Close'
                          }
                        >
                          Schedule
                        </button>
                      )}
                      {!closed && (
                        <button
                          className={styles.danger}
                          onClick={() => void closeGame(game)}
                          disabled={busyKeys.has(managedGameKey(game))}
                          title={
                            game.players > 0 || game.contract?.contractLocked
                              ? game.kind === 'table'
                                ? 'Players Must Leave Before This Table Can Close'
                                : 'A Registered Tournament Cannot Be Cancelled'
                              : 'Close Game'
                          }
                          aria-disabled={
                            game.players > 0 || game.contract?.contractLocked ? true : undefined
                          }
                        >
                          {busyKeys.has(managedGameKey(game)) ? 'Closing…' : 'Close'}
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
              {nextCursor && (
                <div className="arena-switch">
                  <button
                    type="button"
                    className={styles.loadMore}
                    onClick={() => void loadMore()}
                    disabled={loadingMore}
                  >
                    {loadingMore ? 'Loading More…' : `Load More · ${games.length} Of ${viewTotal}`}
                  </button>
                </div>
              )}
            </section>
          )}
        </section>
      )}

      {creatorStage === 'selector' && (
        <section className={styles.creatorStage} aria-label="Create Table">
          <CreateTablePage
            clubIdOverride={hostClubId}
            onBack={clearCreate}
            onSelectGameType={openTableConfig}
          />
        </section>
      )}
      {creatorStage === 'config' && requestedGameType && (
        <section className={styles.creatorStage} aria-label="Table Config">
          <div className={`${styles.creatorBack} arena-switch`}>
            <button type="button" onClick={openTableSelector} aria-label="Back To Game Types">
              Back
            </button>
          </div>
          <TableConfigPage
            key={`${hostClubId}:${requestedGameType}`}
            clubIdOverride={hostClubId}
            gameTypeOverride={requestedGameType}
            embedded
            onExit={(exit) => {
              clearCreate();
              if (exit !== 'denied') void load();
            }}
          />
        </section>
      )}

      {surface === 'ticker' && allowed && scopeId && (
        <TickerManagementPanel
          scope={scope}
          scopeId={scopeId}
          scopeName={titleCase(scopeName)}
          onDirtyChange={setSurfaceDirty}
        />
      )}

      {surface === 'messages' &&
        allowed &&
        (hostClubId ? (
          <ClubMessageManagementPanel
            clubId={hostClubId}
            clubName={titleCase(hosts.find((host) => host.id === hostClubId)?.name || scopeName)}
            onDirtyChange={setSurfaceDirty}
          />
        ) : (
          <section
            className="arena-case arena-ops-case"
            aria-label="Club Messages"
            aria-busy={loading}
          >
            <span className="arena-ops-eyebrow">
              {scope === 'union' ? 'Union Communications' : 'Club Communications'}
            </span>
            <h2 className="arena-section-title">
              Club Messages<small>{loading ? 'Loading' : 'Unavailable'}</small>
            </h2>
            {loading ? (
              <ArenaState tone="loading" title="Reading The Club Message Host…" />
            ) : (
              <ArenaState
                tone="error"
                title="Club Messages Are Unavailable Until This Union Has A House Club Row."
              />
            )}
          </section>
        ))}

      {tournamentModalOpen && hostClubId && (
        <CreateTournamentModal
          clubId={hostClubId}
          unionId={scope === 'union' ? scopeId || undefined : undefined}
          initialFormat={tournamentFormat}
          onClose={clearCreate}
          onSuccess={() => {
            clearCreate();
            void load();
          }}
        />
      )}
      {editing && (
        <EditGameDialog
          game={editing}
          busy={busyKeys.has(managedGameKey(editing))}
          onClose={() => setEditing(null)}
          onSave={async (patch) => {
            if (!beginGameWork(editing)) return;
            try {
              await gameManagementService.update(
                editing.kind,
                editing.id,
                patch,
                editing.contract?.version
              );
              toast.success('Game updated.');
              setEditing(null);
              await load(true);
            } catch (error) {
              toast.error(error instanceof Error ? error.message : 'Could not update the game.');
            } finally {
              endGameWork(editing);
            }
          }}
        />
      )}

      {scheduling && (
        <ScheduleCloseDialog
          game={scheduling}
          busy={busyKeys.has(managedGameKey(scheduling))}
          onClose={() => setScheduling(null)}
          onSchedule={async (executeAt) => {
            if (!scheduling.contract) return;
            if (!beginGameWork(scheduling)) return;
            try {
              await gameManagementService.scheduleClose(
                scheduling.kind,
                scheduling.id,
                scheduling.contract.version,
                executeAt
              );
              toast.success('Guarded close scheduled.');
              setScheduling(null);
              await load(true);
            } catch (error) {
              toast.error(
                error instanceof Error ? error.message : 'Could not schedule this command.'
              );
            } finally {
              endGameWork(scheduling);
            }
          }}
        />
      )}

      {contractGame && (
        <ContractHistoryDialog
          game={contractGame}
          versions={contractVersions}
          loading={contractLoading}
          onClose={closeContractHistory}
        />
      )}
    </main>
  );
}
