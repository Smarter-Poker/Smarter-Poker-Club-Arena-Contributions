import { useSatelliteDestination } from '../lobby/game-cards/useTournamentCardText';
import {
  tournamentEntryWindow,
  tournamentEntryWindowOpen,
  type TournamentEntryWindowRow,
} from '../../utils/tournamentEntryWindow';
import {
  isKnownTournamentFormat,
  isUnlimitedTournamentFormat,
  getTournamentFormatKind,
  isSeatFirstTournamentFormat,
  isTournamentEntryUnavailable,
  getTournamentEntryCapacity,
  tournamentStartsWhenFull,
} from '../../utils/tournamentPresentation';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  TOURNAMENT LOBBY CARD — Tournament Registration Display
 * Shows tournament info with registration countdown and join button
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * THE CONSOLE (#ClubArenaConsole, 2026-09-08; re-landed 2026-09-20 on the
 * fixed-format entry contract). The card was a rounded sheet with a strip of
 * coloured badge pills, a six-cell info GRID, a second strip of feature pills,
 * a gradient progress bar and a gradient button. Dan, on exactly that shape:
 * "I'M NOT A BIG FAN OF THESE CARDS. I DON'T LIKE THE 4 BOXES ... I'D MUCH
 * RATHER SEE THEM LOOK MORE LIKE [the plain console]."
 *
 * So it is Dan's approved spade master now: the format is the eyebrow, the
 * event name is engraved in the header well, the state (Open / Late Reg /
 * Running / Full) sits in the well's painted pill slot, every figure prints as
 * a row on the black glass - label in the master's lit blue on the left, value
 * in silver on the right, an engraved rule between rows - and the two actions
 * are the plates painted into the foot. Nothing is drawn: no badge pills, no
 * grid cells, no progress bar, no gradient button.
 *
 * THE FOOT PAINTS BOTH PLATES OR NEITHER, so this card always offers two: the
 * contextual action (Register / Take A Seat / Watch / Open Tournament) on the
 * blue glass, and Details on the steel - which is what tapping the card itself
 * has always done, now said out loud.
 *
 * Every behaviour is unchanged: the registration check and its three states,
 * the countdowns, the entry-window projection, the recorded-format tests
 * (`tournamentPresentation`), the seat-first branch, the watch intent in the
 * URL and the useAppNavigate routing that keeps a seated player inside their
 * lobby tab.
 */

import { useState, useEffect, useRef, memo } from 'react';
import { gameInviteText, shareLink, tournamentShareUrl } from '../../lib/share';
import { usePrivateGameInviteLauncher } from '../../hooks/usePrivateGameInviteLauncher';
import { useTournamentSenderInviteCode } from '../../hooks/useSenderInviteCode';
import { ShareLinkFallback } from '../common/ShareLinkFallback';
import { InviteLinkIcon } from '../table/TableMenuIcons';
/* Dan 2026-08-28: this card is the SatellitesTab of TournamentDetails, which
   MultiTablePage renders inside a lobby tab. All three of its navigate calls
   target /tournaments/:id, and every one of them used to drop a seated player
   off /table/* - action bar and all. useAppNavigate keeps them in the tab and
   is plain useNavigate everywhere else. See InTabLobbyContext.tsx. */
import { useAppNavigate } from '../../context/InTabLobbyContext';
import { supabase } from '../../lib/supabase';
import { useAuthUser } from '../../hooks/useAuthUser';
import styles from './TournamentLobbyCard.module.css';
import { reportError } from '../../utils/errorReporter';
import { runWithRequestDeadline } from '../../utils/requestDeadline';
import { formatTournamentTitle } from '../../utils/formatGameTitle';
// Whole-number tournament money (Dan 2026-08-20).
import { money } from '../../utils/buyIn';
import {
  describeMttStructure,
  describeStoredMttStructure,
  mttClockDescription,
  type MttStructureDescription,
} from '../../../server/src/tournament/mttStructureDescription';
import { compactChips } from '../../utils/format';
import { displayTotalPool, guaranteeShortfall } from '../../utils/tournamentPrizeFunding';
import { spinCeilingMultiplier, type LobbyTournamentRow } from '../lobby/lobbyEntries';
import { lateRegCountdown as projectLateRegCountdown } from '../lobby/lateRegCountdown';
import type { TournamentArenaEmbed } from './details/types';
import { spinMultiplierLabel } from '../../utils/spinReveal';
import { SpadeConsole, type ConsoleInk, type PlateButtonProps } from '../console/SpadeConsole';
import { ClubPageSection } from '../club/ClubPageSection';
import { DAY_COMPLETE_LABEL } from '../../utils/multiDaySchedule';
import { classifyTournamentBadges } from '../../utils/tournamentLobbyFilters';

interface Tournament extends TournamentEntryWindowRow {
  format_contract?: unknown;
  /* The live late-reg countdown (lateRegCountdown) reads the level clock, the
     structure and the event's own break, exactly as the lobby card does. */
  level_started_at?: string | null;
  blind_structure?: string | null;
  synchronized_breaks?: boolean | null;
  on_break?: boolean | null;
  break_ends_at?: string | null;
  id: string;
  name: string;
  /** The hosting club and union, so Invite carries the sender's club code. */
  club_id?: string | null;
  union_id?: string | null;
  type: 'sng' | 'mtt' | 'satellite' | 'spin' | 'bounty' | 'pko' | 'mystery';
  /** The TOTAL a player pays, whole chips. Never the prize half on its own. */
  buyIn: number;
  /** Exact booked price label supplied from the tournament scope. */
  buyInLabel?: string;
  prizePool: number;
  /** Bounty money held for knockouts; shown inside the guaranteed total. */
  bountyPool?: number;
  /** Rake taken from entries so far; it counts toward a buy-in guarantee. */
  totalRake?: number;
  maxPlayers: number | null;
  registeredPlayers: number;
  startsAt?: string;
  startsWhenFull?: boolean;
  /** `bagged`: a multi-day event between days (live, entries closed). */
  status: 'registering' | 'running' | 'bagged' | 'finished' | 'cancelled';
  blindStructure: string;
  structureFacts?: MttStructureDescription;
  gameType?: string;
  startingChips?: number;
  lateRegMins?: number;
  isRebuy?: boolean;
  guaranteedPrize?: number;
  satellite_target_id?: string | null;
  satellite_target?: string | null;
  isBounty?: boolean;
  isPko?: boolean;
  isMysteryBounty?: boolean;
  bountyAmount?: number;
  isMultiDay?: boolean;
  isPinned?: boolean;
  /** PokerBros parity (2026-08-22): label_as_new / is_vip_only / all_in_or_fold. */
  isNew?: boolean;
  isVipOnly?: boolean;
  isAllInOrFold?: boolean;
  blindDuration?: number;
  blindsUp?: number;
  rebuyAllowed?: boolean;
  addonAllowed?: boolean;
  spinMultiplier?: number;
  started_at?: string | null;
  /* THE THREE COLUMNS THE SPIN RULE READS (2026-09-21). `spinReveal` decides
     whether this game's wheel has turned from `variant`/`tournament_type`
     (is it a Spin at all), `status` and `started_at`; `spin_multiplier` is the
     draw itself, and is null on every row that has not started. */
  variant?: string | null;
  tournament_type?: string | null;
  spin_multiplier?: number | null;
  late_reg_mins?: number | null;
  late_reg_levels?: number | null;
  current_level?: number | null;
  addon_levels?: number;
  is_reentry?: boolean;
  /* DIAMOND PHASE 9: the event's arena (TOURNAMENT_ARENA_EMBED) and, for a
     Diamond Spin, the top of the table its creation pinned. A caller that
     passes neither gets the chip ladder's ceiling, as before. */
  arena?: TournamentArenaEmbed['arena'];
  diamond_spin_ceiling?: number | null;
  big_blind_ante?: boolean | null;
  bigBlindAnte?: boolean | null;
  flight_label?: string | null;
  flightLabel?: string | null;
  flight_number?: string | number | null;
  day_number?: number | null;
  total_days?: number | null;
  parent_tournament_id?: string | null;
  is_turbo?: boolean | null;
  blind_speed?: string | null;
}

interface TournamentLobbyCardProps {
  unframed?: boolean;
  tournament: Tournament;
  onRegister?: (tournamentId: string) => void;
  /**
   * Whether the viewer is already registered, when the CALLER already knows.
   *
   * Every card otherwise runs its own `tournament_players` lookup on mount, so
   * a list of ten satellites cost eleven round trips while the parent was
   * holding the viewer's id the whole time. `useSatellites` answers all of them
   * with a single `.in()` query and hands the answer down here.
   *
   * Three states, and the third one matters: `undefined` means the caller does
   * not know, so the card queries for itself exactly as before (this is what
   * TournamentLobbyPage does). `true`/`false` is a real answer. `null` means
   * the caller's batch query FAILED — which is NOT "not registered". Rendering
   * a live Register button at an already-registered player is a second entry
   * attempt against real money, so a null falls back to the card's own lookup
   * and, if that fails too, to the refuses-to-guess branch below.
   */
  knownRegistration?: boolean | null;
  /**
   * Multi-day only, and only when the caller has read a sealed plan for this
   * event with the capability available: "Day 1 Complete" and "Day 2 Starts
   * Sat 12:00 PM CDT". Absent, the card prints nothing multi-day beyond the
   * status pill.
   */
  stageNote?: { headline: string; next: string | null };
}

/** Under five minutes to the gun. Exported so it can be pinned by a test. */
export const CRITICAL_WINDOW_MS = 5 * 60_000;

/**
 * The "about to start" flash used to be derived by parsing the FORMATTED
 * countdown back into a number: `countdown.includes('m') && parseInt(countdown)
 * < 5`. For "2h 30m" that reads 2, finds an 'm', and flashes a tournament two
 * and a half hours away as urgent. Format from the number, never the reverse.
 */
export function isStartingSoon(msToStart: number | null): boolean {
  return msToStart !== null && msToStart > 0 && msToStart < CRITICAL_WINDOW_MS;
}

export interface LateRegState {
  /** The projected entry window is open; the server decides actual eligibility. */
  active: boolean;
  /** What to print after "Late Reg:". Empty when there is no window at all. */
  label: string;
}

/**
 * LEVELS AND MINUTES ARE NOT THE SAME UNIT (2026-08-25).
 *
 * Every late-reg path in this card read `late_reg_levels || late_reg_mins` into
 * one variable called `lateRegLevels` and printed it under a "Lvl" label. The
 * only call site (TournamentLobbyPage) passes `lateRegMins` and passes NEITHER
 * `late_reg_levels` NOR `current_level`, so in production the card was:
 *
 *   - printing "Late Reg Through Lvl 45" for a 45-MINUTE window;
 *   - computing `levelsLeft = window - (current_level || 0)`, i.e. the whole
 *     window, forever, so the countdown never counted down and never closed.
 *
 * The units are kept apart here and neither is ever invented from the other:
 * when the input needed to measure the window is missing, this says
 * "Unavailable" and does not offer a speculative registration.
 */
export function lateRegState(opts: {
  levels: number;
  minutes: number;
  currentLevel?: number | null;
  startedAtMs?: number | null;
  nowMs: number;
  finalized?: boolean | null;
}): LateRegState {
  const { levels, minutes, currentLevel, startedAtMs, nowMs } = opts;
  if (
    opts.finalized === true ||
    [levels, minutes, currentLevel ?? 0].some((v) => !Number.isSafeInteger(v) || v < 0)
  ) {
    return { active: false, label: 'Closed' };
  }

  if (levels > 0) {
    if (currentLevel == null) return { active: false, label: 'Unavailable' };
    if (currentLevel >= levels) return { active: false, label: 'Closed' };
    const left = levels - currentLevel;
    return { active: true, label: `${left} Lvl${left !== 1 ? 's' : ''} Left` };
  }

  if (minutes > 0) {
    if (startedAtMs == null || !Number.isFinite(startedAtMs)) {
      return { active: false, label: 'Unavailable' };
    }
    const msLeft = startedAtMs + minutes * 60_000 - nowMs;
    if (msLeft <= 0) return { active: false, label: 'Closed' };
    const minsLeft = Math.ceil(msLeft / 60_000);
    return { active: true, label: `${minsLeft} Min${minsLeft !== 1 ? 's' : ''} Left` };
  }

  return { active: false, label: '' };
}

function TournamentLobbyCardInner({
  unframed = false,
  tournament,
  onRegister,
  knownRegistration,
  stageNote,
  user,
}: TournamentLobbyCardProps & { user: ReturnType<typeof useAuthUser>['user'] }) {
  const navigate = useAppNavigate();
  /* Invite To Game on a Spin or Heads Up still taking seats holds the
     friend's seat (2026-11-22, usePrivateGameInviteLauncher). */
  const privateInvite = usePrivateGameInviteLauncher();
  const registrationRead = useRef(0);
  const registrationAbort = useRef<AbortController | null>(null);
  const [registering, setRegistering] = useState(false);
  const [isRegistered, setIsRegistered] = useState(knownRegistration === true);
  /**
   * A FAILED REGISTRATION CHECK IS NOT "NOT REGISTERED" (2026-08-25).
   *
   * checkRegistration reported the error and then ran `setIsRegistered(!!data)`
   * anyway, with `data` null. An already-registered player whose check failed
   * was shown a live "Register (buy-in)" button. Pressing it is a second entry
   * attempt against real money. The unknown case now has its own state and the
   * button refuses to guess.
   */
  const [regCheckFailed, setRegCheckFailed] = useState(false);
  const [countdown, setCountdown] = useState<string>('');
  /** Real milliseconds to the start. The "critical" flash used to be parsed
   *  back out of the FORMATTED string: `countdown.includes('m') &&
   *  parseInt(countdown) < 5`. For "2h 30m" that reads 2, sees an 'm', and
   *  flashes a tournament two and a half hours away as if it were seconds from
   *  starting. Keep the number, format the string, never read one from the
   *  other. */
  const [msToStart, setMsToStart] = useState<number | null>(null);
  const [lateRegCountdown, setLateRegCountdown] = useState<string>('');
  const [lateRegActive, setLateRegActive] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [inviteFeedback, setInviteFeedback] = useState<'idle' | 'copied' | 'shared'>('idle');
  const [inviteFallbackUrl, setInviteFallbackUrl] = useState('');
  const inviteCopiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setInviteFeedback('idle');
    setInviteFallbackUrl('');
    if (inviteCopiedTimer.current) {
      clearTimeout(inviteCopiedTimer.current);
      inviteCopiedTimer.current = null;
    }
  }, [tournament.id]);

  useEffect(
    () => () => {
      if (inviteCopiedTimer.current) clearTimeout(inviteCopiedTimer.current);
    },
    []
  );

  /* The invite link carries the sender's club code (2026-11-22). Asked once
     per club for the session, so a lobby of cards in one club asks once; the
     lobby and the satellites hand the card its club. A card handed no club
     reads nothing extra and shares the plain link. */
  const inviteCode = useTournamentSenderInviteCode(
    { clubId: tournament.club_id, unionId: tournament.union_id },
    user?.id
  );
  const handleInviteToTournament = (e: React.MouseEvent) => {
    e.stopPropagation();
    const row = tournament as unknown as Record<string, unknown>;
    void privateInvite
      .offer({
        id: tournament.id,
        name: tournament.name,
        status: String(row.status ?? ''),
        variant: typeof row.variant === 'string' ? row.variant : null,
        max_players: Number(row.maxPlayers ?? row.max_players ?? 0),
        format_contract: row.format_contract ?? row.formatContract,
        current_players: Number(row.currentPlayers ?? row.current_players ?? NaN),
        started_at: typeof row.started_at === 'string' ? row.started_at : null,
        alreadySeated: isRegistered,
      })
      .then((taken) => {
        if (!taken) shareTournamentLink();
      });
  };

  const shareTournamentLink = () => {
    const url = tournamentShareUrl(tournament.id, { inviteCode });
    setInviteFallbackUrl('');
    void shareLink({
      source: 'TournamentLobbyCard.inviteToGame',
      title: tournament.name || 'Tournament',
      text: gameInviteText(tournament.name),
      url,
    }).then((outcome) => {
      if (outcome === 'copied' || outcome === 'shared') {
        setInviteFeedback(outcome);
        if (inviteCopiedTimer.current) clearTimeout(inviteCopiedTimer.current);
        inviteCopiedTimer.current = setTimeout(() => setInviteFeedback('idle'), 2400);
      } else if (outcome === 'failed') {
        setInviteFallbackUrl(url);
      }
    });
  };

  useEffect(() => {
    // BUG FIX (mount-timer): track timer so it cancels on unmount — prevents stale setState
    const _mountTimer = setTimeout(() => setMounted(true), 50);
    return () => clearTimeout(_mountTimer);
  }, []);

  const startsWhenFull = Boolean(tournament.startsWhenFull) || tournamentStartsWhenFull(tournament);

  useEffect(() => {
    /* Only query when the caller has not already told us. `undefined` is "I
       do not know, go and look"; `null` is "my batch query failed", which is
       also a reason to look rather than to guess. See knownRegistration. */
    registrationRead.current++;
    registrationAbort.current?.abort();
    if (typeof knownRegistration === 'boolean') {
      setIsRegistered(knownRegistration);
      setRegCheckFailed(false);
    } else {
      checkRegistration();
    }
    let interval: ReturnType<typeof setInterval> | undefined;
    if (tournament.startsAt && !startsWhenFull) {
      updateCountdown();
      interval = setInterval(updateCountdown, 1000);
    } else if (startsWhenFull) {
      setCountdown('');
      setMsToStart(null);
    }
    return () => {
      registrationRead.current++;
      registrationAbort.current?.abort();
      if (interval !== undefined) clearInterval(interval);
    };
  }, [tournament.id, tournament.startsAt, startsWhenFull, knownRegistration, user?.id]);

  // See lateRegState() above for why these two are not one variable.
  const entryWindow = tournamentEntryWindow({
    ...tournament,
    late_reg_mins: tournament.late_reg_mins ?? tournament.lateRegMins,
  });
  const lateRegLevels = entryWindow.mode === 'levels' ? entryWindow.cap : 0;
  const lateRegMinutes = entryWindow.mode === 'minutes' ? entryWindow.minutes : 0;
  const hasLateReg =
    tournament.add_on_available === true || lateRegLevels > 0 || lateRegMinutes > 0;

  useEffect(() => {
    if (tournament.status === 'running' && hasLateReg) {
      updateLateRegCountdown();
      // The countdown shows seconds, so it ticks every second for every event.
      const interval = setInterval(updateLateRegCountdown, 1000);
      return () => clearInterval(interval);
    }
    setLateRegCountdown('');
    setLateRegActive(false);
  }, [
    tournament.status,
    tournament.late_reg_levels,
    tournament.late_reg_mins,
    tournament.lateRegMins,
    tournament.rebuy_levels,
    tournament.prize_pool_finalized,
    tournament.current_level,
    tournament.started_at,
    tournament.add_on_available,
    tournament.addon_from_start,
    tournament.addon_period_started_at,
    tournament.addon_period_triggered,
    tournament.addon_period_ends_at,
    tournament.level_started_at,
    tournament.blind_structure,
    tournament.on_break,
    tournament.break_ends_at,
    tournament.synchronized_breaks,
  ]);

  const checkRegistration = async () => {
    const request = ++registrationRead.current;
    registrationAbort.current?.abort();
    if (!user?.id) {
      setIsRegistered(false);
      setRegCheckFailed(false);
      return;
    }
    const controller = new AbortController();
    registrationAbort.current = controller;
    setRegCheckFailed(true);
    try {
      const { data, error } = await runWithRequestDeadline(
        (signal) =>
          supabase
            .from('tournament_players')
            .select('id')
            .eq('tournament_id', tournament.id)
            .eq('user_id', user.id)
            .abortSignal(signal)
            .maybeSingle(),
        { signal: controller.signal }
      );
      if (request !== registrationRead.current) return;
      if (error) throw error;
      setRegCheckFailed(false);
      setIsRegistered(!!data);
    } catch (error) {
      if (request !== registrationRead.current) return;
      reportError(error, 'TournamentLobbyCard.Registration_check_failed');
      setRegCheckFailed(true);
    } finally {
      if (registrationAbort.current === controller) registrationAbort.current = null;
    }
  };

  const updateCountdown = () => {
    if (startsWhenFull || !tournament.startsAt) return;
    const now = new Date().getTime();
    const start = new Date(tournament.startsAt).getTime();
    if (!Number.isFinite(start)) {
      // An unparseable start_time used to render "NaNm NaNs" in the lobby.
      setCountdown('');
      setMsToStart(null);
      return;
    }
    const diff = start - now;
    setMsToStart(diff);

    if (diff <= 0) {
      setCountdown('Starting Now');
      return;
    }

    const hours = Math.floor(diff / 3600000);
    const minutes = Math.floor((diff % 3600000) / 60000);
    const seconds = Math.floor((diff % 60000) / 1000);

    if (hours > 24) {
      const days = Math.floor(hours / 24);
      setCountdown(`${days}d ${hours % 24}h`);
    } else if (hours > 0) {
      setCountdown(`${hours}h ${minutes}m`);
    } else {
      setCountdown(`${minutes}m ${seconds}s`);
    }
  };

  const updateLateRegCountdown = () => {
    const startedAt = tournament.started_at;
    const startedMs = startedAt ? new Date(startedAt).getTime() : null;
    const nowMs = Date.now();
    /* Dan 2026-11-06: "FIX IT SO IT ALWAYS SHOWS THE COUNT DOWN". The same
       projection as the lobby card: breaks, the daily freeze and an add-on
       event's closing minute included. */
    const countdown = projectLateRegCountdown(tournament as unknown as LobbyTournamentRow, nowMs);
    if (countdown) {
      const seconds = Math.max(0, Math.ceil((countdown.endMs - nowMs) / 1000));
      const clock = `${Math.floor(seconds / 60)}:${(seconds % 60).toLocaleString('en-US', { minimumIntegerDigits: 2, useGrouping: false })}`;
      setLateRegActive(true);
      setLateRegCountdown(
        countdown.phase === 'add_on' ? `Add-On Ends In ${clock}` : `Ends In ${clock}`
      );
      return;
    }
    if (tournament.add_on_available === true) {
      const active = tournamentEntryWindowOpen(tournament, nowMs);
      setLateRegActive(active);
      // Open with nothing to count: the entry levels are over and the engine
      // is finishing hands before the add-on minute opens.
      setLateRegCountdown(active ? 'Add-On Starting' : 'Closed');
      return;
    }
    const next = lateRegState({
      levels: lateRegLevels,
      minutes: lateRegMinutes,
      currentLevel: tournament.current_level,
      startedAtMs: startedMs,
      nowMs,
      finalized: tournament.prize_pool_finalized,
    });
    setLateRegActive(next.active);
    setLateRegCountdown(next.label);
  };

  const handleRegister = async () => {
    if (
      !user?.id ||
      registering ||
      isTournamentEntryUnavailable(tournament, tournament.registeredPlayers)
    )
      return;
    setRegistering(true);

    try {
      // Use the onRegister prop to go through proper tournament service
      // (handles wallet deduction, validation, etc.)
      //
      // NO onRegister MEANT "REGISTERED" (2026-08-25). The flag was set outside
      // the `if`, so a card mounted without the prop - the whole registration
      // path missing - still flipped its own button to "Registered - Unregister?"
      // the instant it was pressed. Nothing had been bought. Only a call that
      // actually happened and actually resolved counts.
      if (!onRegister) {
        reportError(
          new Error('TournamentLobbyCard rendered without an onRegister handler'),
          'TournamentLobbyCard.Missing_onRegister'
        );
        return;
      }
      await onRegister(tournament.id);
      // 2026-08-27: the registration hook NEVER rejects - it resolves on
      // dialog cancel, on its re-entrancy guard, and on failures it swallows
      // into a toast. Setting isRegistered here therefore marked CANCELLED
      // registrations as Registered, directly under the comment saying only a
      // call that actually resolved counts. Ask the source of truth instead:
      // checkRegistration reads tournament_players and sets both flags.
      await checkRegistration();
    } catch (error) {
      reportError(error, 'TournamentLobbyCard.Failed_to_register');
    } finally {
      setRegistering(false);
    }
  };

  const handleUnregister = () => {
    // Navigate to tournament details for proper unregistration flow
    navigate(`/tournaments/${tournament.id}`);
  };

  const getTypeLabel = (type: string): string => {
    switch (type) {
      case 'sng':
        return 'Heads Up';
      case 'mtt':
        return 'MTT';
      case 'satellite':
        return 'Satellite';
      case 'spin':
        return 'Spin And Go';
      case 'bounty':
        return 'Bounty';
      case 'pko':
        return 'PKO';
      case 'mystery':
        return 'Mystery';
      default:
        return type.toUpperCase();
    }
  };

  /** The master's own inks. No hexes on this surface (Dan: house colours only). */
  const getStatusInk = (status: string): ConsoleInk => {
    switch (status) {
      case 'registering':
        return 'green';
      case 'running':
        return 'blue';
      case 'bagged':
        return 'gold';
      case 'cancelled':
        return 'red';
      default:
        return 'muted';
    }
  };

  const getStatusLabel = (status: string): string => {
    switch (status) {
      case 'registering':
        return 'Open';
      case 'running':
        return 'Running';
      case 'bagged':
        return DAY_COMPLETE_LABEL;
      case 'finished':
        return 'Completed';
      case 'cancelled':
        return 'Cancelled';
      default:
        return status;
    }
  };

  const structureFacts =
    tournament.structureFacts ??
    (tournament.blindDuration !== undefined
      ? {
          ...describeMttStructure(
            [{ durationMinutes: tournament.blindDuration, bigBlind: 0, isBreak: false }],
            tournament.startingChips ?? 0
          ),
          // A legacy opening-clock prop does not describe every later level.
          minimumMinutes: null,
          maximumMinutes: null,
        }
      : describeStoredMttStructure(tournament.blindStructure, tournament.startingChips));

  const isCountdownCritical = isStartingSoon(msToStart);

  /**
   * A freezeout is a tournament you cannot BUY BACK INTO: no rebuy, no add-on,
   * no re-entry. Late registration has nothing to do with it, and including it
   * here hid the Freezeout tag on every ordinary MTT, since practically all of
   * them run a late-reg window.
   */
  const isFreezout = (tournament: Tournament): boolean => {
    return (
      !tournament.isRebuy &&
      !tournament.rebuyAllowed &&
      !tournament.addonAllowed &&
      !tournament.is_reentry
    );
  };

  const formatKnown = isKnownTournamentFormat(tournament);
  const entryCapacity = getTournamentEntryCapacity(tournament);
  const hasMaxPlayers = entryCapacity !== null;
  const unlimited = isUnlimitedTournamentFormat(tournament);
  const entryDetailsKnown = formatKnown && (unlimited || hasMaxPlayers);
  const formatKind = getTournamentFormatKind(tournament);
  const displayType =
    formatKind === 'spin'
      ? 'spin'
      : formatKind === 'sng'
        ? tournament.type === 'satellite'
          ? 'satellite'
          : 'sng'
        : ['spin', 'sng'].includes(tournament.type)
          ? 'mtt'
          : tournament.type;

  /**
   * A SPIN'S MONEY IS THE LADDER UNTIL THE WHEEL TURNS (2026-09-21).
   *
   * `prize_pool` for a Spin is written at START, beside the multiplier
   * (`TournamentManagerBase`), so a registering Spin carries 0 - and this card
   * printed that 0 as "PRIZE POOL 0" on every filling Spin in the lobby. The
   * rule for what to print instead is not new and is not invented here: the
   * main lobby has carried it since 2026-08-25 in `lobbyEntries.spinPrizeLabel`,
   * with Dan's own words ("YOU NEED TO ADD THE WIN UP TO 100X THE BUY IN AND
   * SHOW WHAT THE TOP PRIZE IS"). Before the draw a Spin advertises the CEILING
   * of the ladder, which is honest and gives nothing away; after it, what it
   * actually pays.
   *
   * The multiplier itself goes through `spinReveal`'s gate rather than the
   * column, because the draw IS the product and a card must not leak it off a
   * list (that file exists because five surfaces leaked it independently).
   */
  const spinLabels = (() => {
    if (formatKind !== 'spin') return null;
    const drawn = spinMultiplierLabel({
      variant: tournament.variant,
      tournament_type: tournament.tournament_type ?? tournament.type,
      status: tournament.status,
      started_at: tournament.started_at,
      spin_multiplier: tournament.spin_multiplier,
    });
    if (!drawn) {
      /* The top of the table this Spin draws from: the chip ladder's for a
         chip Spin, its own pinned table's for a Diamond Spin, and no figure
         while that has not been read (lobbyEntries.spinCeilingMultiplier). */
      const top = spinCeilingMultiplier(tournament);
      const ceiling = (Number(tournament.buyIn) || 0) * (top ?? 0);
      return {
        multiplier: top === null ? 'Unavailable' : `Win Up To ${top}x`,
        moneyLabel: 'Top Prize',
        /* A ratio is the one thing a player shopping a board of buy-ins
           cannot compare at a glance. The chips can. */
        money: ceiling > 0 ? compactChips(ceiling) : null,
      };
    }
    const pool = Number(tournament.prizePool) || 0;
    /* The row may not have been re-read since the draw; derive the pool from
       the two numbers already on the card rather than printing a zero. */
    const derived =
      pool > 0 ? pool : (Number(tournament.buyIn) || 0) * Number(tournament.spin_multiplier || 0);
    return {
      multiplier: drawn,
      moneyLabel: 'Prize Pool',
      money: derived > 0 ? compactChips(derived) : null,
    };
  })();

  // current_players drifts UP (see the Entries note below), so the subtraction
  // can go negative. "-3 spots remaining" is not a thing.
  const spotsRemaining = hasMaxPlayers
    ? Math.max(0, (entryCapacity ?? 0) - tournament.registeredPlayers)
    : Infinity;
  const isFull = isTournamentEntryUnavailable(tournament, tournament.registeredPlayers);
  /* Only a recorded fixed format can offer a physical seat-first purchase. */
  const isSeatFirstCard = isSeatFirstTournamentFormat(tournament);

  /* The speed as ONE word on the glass, from the recorded structure - the
     same facts the details page prints, never re-derived from a parsed
     blind array. */
  const speedTier =
    structureFacts.speed === 'hyper_turbo' ||
    structureFacts.speed === 'turbo' ||
    structureFacts.speed === 'slow'
      ? structureFacts.speedLabel
      : null;
  const tags: string[] = [];
  if (tournament.isPinned) tags.push('Pinned');
  if (tournament.isNew) tags.push('New');
  if (tournament.isVipOnly) tags.push('VIP');
  if (tournament.isAllInOrFold) tags.push('All In Or Fold');
  if (speedTier) tags.push(speedTier);
  if (isFreezout(tournament)) tags.push('Freezeout');
  if (tournament.isBounty && !tournament.isPko && !tournament.isMysteryBounty) {
    tags.push(tournament.bountyAmount ? `Bounty ${money(tournament.bountyAmount)}` : 'Bounty');
  }
  if (tournament.isPko) tags.push('PKO');
  if (tournament.isMysteryBounty) tags.push('Mystery Bounty');
  if (tournament.isMultiDay) tags.push('Multi-Day');
  if (tournament.isRebuy) tags.push('Rebuy');

  const lobbyBadges = classifyTournamentBadges({
    ...tournament,
    structureFacts,
    blind_structure: tournament.blind_structure ?? tournament.blindStructure,
  });
  const showLateRegBadge =
    tournament.status === 'running' ? lateRegActive : lobbyBadges.lateRegOpen;
  const hasCompactBadges =
    lobbyBadges.startingBB !== null ||
    lobbyBadges.isBba ||
    lobbyBadges.flightLabel !== null ||
    showLateRegBadge;

  /* THE PILL SLOT. One short word for the state a player is deciding on. */
  const pill =
    tournament.status === 'running' && hasLateReg && lateRegActive
      ? 'Late Reg'
      : tournament.status === 'registering' && isFull
        ? 'Full'
        : getStatusLabel(tournament.status);
  const pillInk: ConsoleInk =
    tournament.status === 'running' && hasLateReg && lateRegActive
      ? 'gold'
      : tournament.status === 'registering' && isFull
        ? 'red'
        : getStatusInk(tournament.status);

  /**
   * THE ACTION, on the blue glass. One branch per state, exactly the branches
   * this card has always had - only their chrome changed.
   */
  /* A finished or cancelled event offers no admission control at all, and the
     foot paints both plates or neither (SKILL.md 1.5): so it paints neither,
     the state prints in the pill, and the card itself is still the way to its
     history. */
  let primary: PlateButtonProps | null = null;
  if (tournament.status === 'registering' && regCheckFailed) {
    // We could not ask whether this player is already in. Offering
    // "Register" here risks a duplicate paid entry; offering "Registered"
    // risks hiding the only way in. Say what is actually true.
    primary = { label: 'Entry Status Unavailable', ink: 'muted', disabled: true };
  } else if (tournament.status === 'registering' && isSeatFirstCard) {
    /* A SEAT-FIRST GAME IS NOT REGISTERED, IT IS SAT AT (2026-09-03).
       Every row this card renders on a target's Satellites tab used to be
       a registerable MTT. The satellite heads-ups added today are two-seat
       games, and a two-seat game is entered by taking a seat at its table:
       fn_register_for_tournament refuses it outright with
       `seat_first_variant` ("This game is entered by taking a seat at its
       table"). Offering Register there is a button that cannot ever
       succeed - the same dead end lobbyEntries.isSeatFirstTournament was
       written to prevent on the main board, which this tab never learned.

       The recorded fixed format owns this route, including funded legacy
       satellites. */
    primary = {
      label: isFull
        ? 'Entry Unavailable'
        : `Take A Seat (${tournament.buyInLabel ?? money(tournament.buyIn)})`,
      ink: isFull ? 'muted' : 'white',
      disabled: isFull,
      onClick: (e) => {
        e.stopPropagation();
        if (!isFull) navigate(`/tournaments/${tournament.id}?seat=1`);
      },
    };
  } else if (tournament.status === 'registering' && isRegistered) {
    primary = {
      label: 'Unregister',
      ink: 'red',
      onClick: (e) => {
        e.stopPropagation();
        handleUnregister();
      },
    };
  } else if (tournament.status === 'registering') {
    primary = {
      label: registering
        ? 'Registering...'
        : !entryDetailsKnown
          ? 'Entry Status Unavailable'
          : isFull
            ? 'Tournament Full'
            : `Register (${tournament.buyInLabel ?? money(tournament.buyIn)})`,
      ink: isFull || !entryDetailsKnown ? 'muted' : 'white',
      disabled: registering || isFull,
      onClick: (e) => {
        e.stopPropagation();
        handleRegister();
      },
    };
  } else if (tournament.status === 'bagged') {
    /* Multi-day, between days: nothing to register for and no table to watch.
       The tournament screen carries the schedule and, for a player, their bag. */
    primary = {
      label: isRegistered ? 'Open Tournament' : 'View Schedule',
      ink: 'white',
      onClick: (e) => {
        e.stopPropagation();
        navigate(`/tournaments/${tournament.id}`);
      },
    };
  } else if (tournament.status === 'running') {
    /* Dan 2026-08-25 (binding): "when I click on a tournament that's
       RUNNING I should be able to click a button and watch."
       This branch was gated on `isRegistered`, so a running tournament you
       were not in rendered NO action at all — the card was a dead end for
       exactly the player who wants to watch. Everyone gets a button now;
       only its wording differs, because "open the tournament you are
       playing" and "watch someone else's" are different intents. Both land
       on the tournament screen, whose footer carries WATCH straight to the
       featured table. */
    primary = {
      label: isRegistered ? 'Open Tournament' : 'Watch',
      ink: 'white',
      onClick: (e) => {
        e.stopPropagation();
        /* 2026-08-25, second audit: both labels navigated to the
           details page, so a button that says "Watch" dropped the player
           on a screen where they still had to find the real WATCH
           button. This card has only a tournament id — it cannot know
           which table is featured without a query per card — so it hands
           the intent along in the URL and the details page acts on it
           the moment its featured table resolves. */
        navigate(
          isRegistered ? `/tournaments/${tournament.id}` : `/tournaments/${tournament.id}?watch=1`
        );
      },
    };
  }

  const destination = useSatelliteDestination(
    tournament.satellite_target_id || tournament.satellite_target
  );
  const guarantee =
    (tournament.guaranteedPrize ?? 0) > 0
      ? `${compactChips(tournament.guaranteedPrize!)} Guaranteed`
      : undefined;
  const Section = unframed ? ClubPageSection : SpadeConsole;
  return (
    <>
      {privateInvite.element}
      <Section
        data-unframed={unframed || undefined}
        as="div"
        className={styles.card}
        /* The recorded format names the card; a format nobody has recorded is
         plainly a Tournament, never a guess. */
        eyebrow={formatKnown ? getTypeLabel(displayType) : 'Tournament'}
        title={formatTournamentTitle(tournament.name)}
        subtitle={[guarantee, destination].filter(Boolean).join(' · ') || undefined}
        pill={pill}
        pillInk={pillInk}
        onClick={() => navigate(`/tournaments/${tournament.id}`)}
        style={{
          cursor: 'pointer',
          opacity: mounted ? 1 : 0,
          transform: mounted ? 'translateY(0)' : 'translateY(8px)',
          transition:
            'opacity 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275), transform 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
        }}
        foot={primary ? undefined : 'foot'}
        plates={
          primary
            ? {
                secondary: {
                  label: 'Details',
                  onClick: (e) => {
                    e.stopPropagation();
                    navigate(`/tournaments/${tournament.id}`);
                  },
                },
                primary,
              }
            : undefined
        }
      >
        {tags.length > 0 && (
          <p className={styles.tags}>
            {tags.map((tag) => (
              <span key={tag} className={`${styles.tag} sc-label sc-ink--blue`}>
                {tag}
              </span>
            ))}
          </p>
        )}

        {hasCompactBadges && (
          <div className={styles.badges} data-testid="tournament-lobby-badges">
            {lobbyBadges.startingBB !== null && (
              <span
                className={`${styles.badge} ${styles.badgeDepth}`}
                data-testid="tournament-badge-depth"
              >
                {`${lobbyBadges.startingBB} BB`}
              </span>
            )}
            {lobbyBadges.isBba && (
              <span
                className={`${styles.badge} ${styles.badgeBba}`}
                data-testid="tournament-badge-bba"
              >
                BBA
              </span>
            )}
            {lobbyBadges.flightLabel && (
              <span
                className={`${styles.badge} ${styles.badgeFlight}`}
                data-testid="tournament-badge-flight"
              >
                {lobbyBadges.flightLabel}
              </span>
            )}
            {showLateRegBadge && (
              <span
                className={`${styles.badge} ${styles.badgeLateReg}`}
                data-testid="tournament-badge-late-reg"
              >
                <span className={styles.badgeDot} aria-hidden="true" />
                Late Reg Open
              </span>
            )}
          </div>
        )}

        <div className={styles.rows}>
          <div className={styles.row}>
            <span className="sc-label sc-ink--blue">Buy-In</span>
            {/* Whole chips only (Dan 2026-08-20), and EXACT: this is the figure
              the server charges, so it is never abbreviated. */}
            <span className={`${styles.value} sc-ink--silver`}>
              {tournament.buyInLabel ?? money(tournament.buyIn)}
            </span>
          </div>

          <div className={styles.row}>
            <span className="sc-label sc-ink--blue">
              {spinLabels
                ? spinLabels.moneyLabel
                : (tournament.bountyPool ?? 0) > 0
                  ? 'Total Pool'
                  : 'Prize Pool'}
            </span>
            <span className={`${styles.value} sc-ink--silver`}>
              {spinLabels
                ? (spinLabels.money ?? 'Unavailable')
                : (() => {
                    return compactChips(
                      displayTotalPool(
                        tournament.prizePool,
                        tournament.guaranteedPrize,
                        tournament.bountyPool,
                        tournament.totalRake,
                        tournament.prize_pool_finalized === true
                      )
                    );
                  })()}
              {/* `guaranteedPrize && ...` printed a literal 0 after the pool
                ("400" for a 40-chip pool with no guarantee): React renders the
                number 0. Compare, never coerce. */}
              {!spinLabels && (tournament.guaranteedPrize ?? 0) > 0 && (
                <span className={`${styles.gtd} sc-ink--gold`}>GTD</span>
              )}
              {/* THE OVERLAY, BESIDE THE POOL IT IS NOT PART OF (2026-11-06).
                The pool is what the field paid net of rake; the house share
                still owed if the field closes now is shown on its own, the
                same figure the Rewards tab prints beside the guarantee. */}
              {(() => {
                if (spinLabels || tournament.prize_pool_finalized === true) return null;
                // Paid entries only. A ticket-funded entry (Free Buy) puts promo
                // chips in the pool that do not count toward the guarantee, so
                // the row alone cannot price its overlay; Rewards reads that
                // from the database authority instead.
                if (!((tournament.buyIn ?? 0) > 0)) return null;
                const overlay = guaranteeShortfall(
                  tournament.guaranteedPrize,
                  tournament.prizePool,
                  tournament.bountyPool,
                  tournament.totalRake
                );
                return overlay > 0 ? (
                  <span className={`${styles.overlay} sc-ink--silver`}>
                    {compactChips(overlay)} Overlay
                  </span>
                ) : null;
              })()}
            </span>
          </div>

          {/* The multiplier is the whole reason the format exists, so a Spin
            says where it stands: the ladder's ceiling while it fills, the
            drawn number once the wheel has landed. */}
          {spinLabels && (
            <div className={styles.row}>
              <span className="sc-label sc-ink--blue">Multiplier</span>
              <span className={`${styles.value} sc-ink--gold`}>{spinLabels.multiplier}</span>
            </div>
          )}

          <div className={styles.row}>
            {/* ENTRIES, NOT PLAYERS (2026-08-25). This number comes from
              tournaments.current_players, which is a REGISTRATION counter: it
              is incremented on entry and is never decremented on an
              unregistration or an elimination, so it drifts above the number of
              people actually sitting down. Labelling it "Players" presented a
              registration total as live seat truth. The seat truth lives in
              tournament_players and is what TournamentInfoPanel reads. */}
            <span className="sc-label sc-ink--blue">Entries</span>
            <span className={`${styles.value} sc-ink--silver`}>
              {tournament.registeredPlayers.toLocaleString()}
              {entryCapacity !== null ? `/${entryCapacity.toLocaleString()}` : ''}
            </span>
          </div>

          <div className={styles.row}>
            <span className="sc-label sc-ink--blue">Starting Chips</span>
            <span className={`${styles.value} sc-ink--silver`}>
              {tournament.startingChips ? compactChips(tournament.startingChips) : '-'}
              {structureFacts.startingDepthBB !== null &&
                ` · ${structureFacts.startingDepthBB.toLocaleString(undefined, { maximumFractionDigits: 2 })} BB`}
            </span>
          </div>

          {tournament.gameType && (
            <div className={styles.row}>
              <span className="sc-label sc-ink--blue">Game</span>
              <span className={`${styles.value} sc-ink--silver`}>
                {(
                  {
                    NLH: 'NLH',
                    FLH: 'FLH',
                    PLO4: 'PLO4',
                    PLO5: 'PLO5',
                    PLO6: 'PLO6',
                    PLO8: 'PLO8',
                    PLO_HILO: 'PLO Hi-Lo',
                    SHORT_DECK: 'Short Deck',
                    PINEAPPLE: 'Crazy Pineapple',
                    MIXED: 'Mixed',
                  } as Record<string, string>
                )[tournament.gameType ?? ''] ?? tournament.gameType}
              </span>
            </div>
          )}

          <div className={styles.row}>
            <span className="sc-label sc-ink--blue">Structure</span>
            <span className={`${styles.value} sc-ink--silver`}>
              {structureFacts.speedLabel ?? 'Unconfirmed'}
            </span>
          </div>

          <div className={styles.row}>
            <span className="sc-label sc-ink--blue">Levels</span>
            <span className={`${styles.value} sc-ink--silver`}>
              {mttClockDescription(structureFacts)}
            </span>
          </div>

          {hasLateReg &&
            (tournament.status === 'registering' ||
              (tournament.status === 'running' && lateRegActive)) && (
              <div className={styles.row}>
                <span className="sc-label sc-ink--blue">Late Reg</span>
                <span className={`${styles.value} sc-ink--gold`}>
                  {tournament.status === 'running'
                    ? lateRegCountdown || 'Open'
                    : lateRegLevels > 0
                      ? tournament.add_on_available === true
                        ? `Through Lvl ${lateRegLevels} + Add-On`
                        : `Through Lvl ${lateRegLevels}`
                      : tournament.add_on_available === true
                        ? 'Through The Add-On'
                        : `${lateRegMinutes} Min`}
                </span>
              </div>
            )}

          {tournament.status === 'bagged' && stageNote && (
            <div className={`${styles.row} ${styles.rowStacked}`}>
              <span className="sc-label sc-ink--blue">{stageNote.headline}</span>
              <span className={`${styles.value} sc-ink--gold`}>
                {stageNote.next ?? 'Next Day To Be Announced'}
              </span>
            </div>
          )}

          {startsWhenFull && tournament.status === 'registering' && (
            <div className={styles.row}>
              <span className="sc-label sc-ink--blue">Starts</span>
              <span className={`${styles.value} sc-ink--silver`}>When Full</span>
            </div>
          )}

          {!startsWhenFull &&
            tournament.startsAt &&
            tournament.status === 'registering' &&
            countdown && (
              <div className={styles.row}>
                <span className="sc-label sc-ink--blue">Starts In</span>
                <span
                  className={`${styles.value} ${isCountdownCritical ? 'sc-ink--red' : 'sc-ink--silver'}`}
                >
                  {countdown}
                </span>
              </div>
            )}

          <div className={styles.row}>
            <span className="sc-label sc-ink--blue">Seats</span>
            <span className={`${styles.value} sc-ink--silver`}>
              {hasMaxPlayers
                ? isFull
                  ? 'Tournament Full'
                  : `${spotsRemaining.toLocaleString()} ${spotsRemaining === 1 ? 'Spot' : 'Spots'} Remaining`
                : unlimited
                  ? 'Open Entry'
                  : 'Entry Details Unavailable'}
            </span>
          </div>
        </div>
        {/* Owner ruling (2026-11-23): MTT display cards on the front-facing
          tournament lobby list do not show an Invite link button — Invite
          links for MTTs live inside the clicked-in tournament lobby
          (TournamentDetails). Seat-first cards (SNG, Spin) and Satellites keep
          their direct Invite control. */}
        {['sng', 'spin', 'satellite'].includes(tournament.type) &&
          !['finished', 'completed', 'cancelled'].includes(
            String(tournament.status || '').toLowerCase()
          ) && (
            <div className={styles.inviteRow}>
              <button
                type="button"
                className={styles.inviteBtn}
                data-testid="tournament-card-invite-btn"
                onClick={handleInviteToTournament}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                <InviteLinkIcon />
                <span>
                  {inviteFeedback === 'copied'
                    ? 'Invite Link Copied'
                    : inviteFeedback === 'shared'
                      ? 'Invite Link Shared'
                      : 'Invite To Game'}
                </span>
              </button>
              {inviteFallbackUrl && (
                <div onClick={(e) => e.stopPropagation()}>
                  <ShareLinkFallback url={inviteFallbackUrl} label="Game Invite Link" />
                </div>
              )}
            </div>
          )}
      </Section>
    </>
  );
}
export default memo(function TournamentLobbyCard(props: TournamentLobbyCardProps) {
  const { user } = useAuthUser();
  return (
    <TournamentLobbyCardInner
      key={JSON.stringify([props.tournament.id, user?.id ?? null])}
      {...props}
      user={user}
    />
  );
});
