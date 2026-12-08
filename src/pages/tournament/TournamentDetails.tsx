import { formatTournamentTitle } from '../../utils/formatGameTitle';
import { displayTotalPool, tournamentEntryDescription } from '../../utils/tournamentPrizeFunding';
import {
  markTournamentEntered,
  tournamentSeatNavigationOptions,
} from '../../utils/tournamentEntryNavigation';
import type { FollowTournamentPlayer } from '../../utils/followTournamentPlayer';
import { useSatelliteAwards } from '../../components/tournament/details/useSatelliteAwards';
import { readTournamentStandings } from '../../services/readTournamentStandings';
import { runWithRequestDeadline } from '../../utils/requestDeadline';
import {
  tournamentEntryWindow,
  tournamentEntryWindowOpen,
  type TournamentEntryWindowRow,
} from '../../utils/tournamentEntryWindow';
import { readClubContextParam } from '../../utils/clubScopedPath';
import { serverNow } from '../../utils/serverClock';
import {
  isSeatFirstTournamentFormat,
  isTournamentEntryUnavailable,
  tournamentClosingStatus,
  tournamentStartsWhenFull,
} from '../../utils/tournamentPresentation';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CLUB ARENA - Tournament Lobby (PLAY CHIPS ONLY)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * This file is the SHELL. It loads the event, keeps it live, owns registration
 * and owns the footer. It draws no tab content of its own: the seven tabs are
 * seven components under `components/tournament/details/`, and each one takes
 * exactly the `TournamentTabProps` contract built once by `tabProps` below.
 *
 * WHAT USED TO BE HERE. Seven inline tab blocks, roughly 1,100 lines of them,
 * plus a duplicated title band that printed the same rule badges the Detail tab
 * already draws. The blocks are gone; every behaviour they carried moved into
 * the tab that owns the question it answers, and nothing was dropped:
 *
 *   the countdown numeral + TournamentClock  -> DetailOverviewTab hero band
 *   the quick-stats grid                     -> DetailOverviewTab stat grid
 *   the game-info label/value list           -> DetailOverviewTab info grid
 *   the final-table deal vote + its poll     -> DetailOverviewTab (one poll now)
 *   RegistrationApprovalsPanel               -> DetailOverviewTab
 *   HandForHandBanner                        -> DetailOverviewTab
 *   the completed-event podium               -> DetailOverviewTab
 *   BlindLevelProgress                       -> BlindsTab
 *   LiveChipCounts + TournamentStandings     -> RankingTab (one tab, was two)
 *   the entry list                           -> EntriesTab
 *   the union sentence                       -> UnionsTab
 *   the table card grid                      -> TablesTab
 *   the payout table + bounty pool           -> RewardsTab
 *   the mystery bounty ladder                -> BountiesTab (MysteryBountyPanel)
 *
 * THE SHELL DOES NOT SCROLL. Dan 2026-08-25: the Detail tab shows everything on
 * one overview with no scrolling. `.tournament-details` is a fixed-height flex
 * column - [header][tabs][title][content][footer] - and only `.details-content`
 * grows. Each tab scrolls inside itself. The height is MEASURED, not `100dvh`;
 * see the measurement effect for why a viewport unit and a token constant are
 * both wrong here.
 */

import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useParams, useLocation, Link } from 'react-router-dom';
/* Dan 2026-08-28: this page renders BOTH as the /tournaments/:id route and
   inside a MultiTablePage lobby tab (tournamentIdOverride). In the tab, a hop
   to another tournament must stay in the tab. Its /table/:id navigations are
   untouched - useAppNavigate deliberately only rewrites /tournaments/:id.
   See InTabLobbyContext.tsx. */
import { useAppNavigate } from '../../context/InTabLobbyContext';
import {
  tournamentService,
  tournamentUnregisterSuccessText,
} from '../../services/TournamentService';
import { supabase } from '../../lib/supabase';
import { uuid } from '../../utils/uuid';
import { masterBus } from '../../core/MasterBus';
import { useMasterBusSubscription } from '../../hooks/useMasterBusSubscription';
import type { Tournament } from '../../types/database.types';
import { useAuthUser } from '../../hooks/useAuthUser';
import './TournamentDetails.css';
/* #SmarterDesign (2026-11-27): the arena workspace kit, then this lobby's
   re-dress of its own classes with it. See TournamentLobbySmarterDesign.css. */
import '../../components/lobby/ArenaWorkspace.css';
import './TournamentLobbySmarterDesign.css';
/* #SmarterDesign batch T1 (2026-11-28): the routed page's mast and its empty,
   error and loading states on the workspace kit. See TournamentDetailsArena.css. */
import '../../components/ops/ArenaOps.css';
import './TournamentDetailsArena.css';
import ArenaWorkspaceHeader from '../../components/lobby/ArenaWorkspaceHeader';
import { MttEventHeader } from '../../components/tournament/details/MttEventHeader';
import { TournamentRegisterButton } from '../../components/tournament/TournamentRegisterButton';
import { useToast } from '../../components/common/Toast';
import PageErrorBoundary from '../../components/common/PageErrorBoundary';
import { FinalTableOverlay } from '../../components/tournament/FinalTableOverlay';
import MysteryBountyCelebration from '../../components/tournament/MysteryBountyCelebration';
import DetailOverviewTab from '../../components/tournament/details/DetailOverviewTab';
import BlindsTab from '../../components/tournament/details/BlindsTab';
import RankingTab from '../../components/tournament/details/RankingTab';
import EntriesTab from '../../components/tournament/details/EntriesTab';
import UnionsTab from '../../components/tournament/details/UnionsTab';
import TablesTab from '../../components/tournament/details/TablesTab';
import RewardsTab from '../../components/tournament/details/RewardsTab';
import BountiesTab from '../../components/tournament/details/BountiesTab';
import SatellitesTab from '../../components/tournament/details/SatellitesTab';
import { chipsCompact, tournamentRowUnitCents } from '../../components/tournament/details/types';
import { DIAMOND_UNIT_CENTS } from '../../../server/src/tournament/tournamentUnit';
import type {
  NormalisedBlindLevel,
  TabId,
  TournamentEntry,
  TournamentTable,
  TournamentTabProps,
} from '../../components/tournament/details/types';
import { normaliseTabId, tabsFor } from '../../components/tournament/details/types';
import { playableLevelSeconds } from '../../utils/tournamentPlayableClock';
import { blindLevelMinutes } from '../../components/lobby/tournamentFigures';
import { reportError } from '../../utils/errorReporter';
import { platformFrozenMessage } from '../../utils/platformFrozen';
import { formatBuyIn, lobbyBuyInLabel } from '../../utils/buyIn';
import { useTournamentRegistration, isLateStatus } from '../../hooks/useTournamentRegistration';
import { useTournamentStartHold } from '../../hooks/useTournamentStartHold';
import MidwayMttServerUpdateModal from '../../components/tournament/MidwayMttServerUpdateModal';
import { useMysteryBounty } from '../../hooks/useMysteryBounty';
import { useTournamentStageView } from '../../hooks/useTournamentStageView';
import { subscribeTournamentStandings } from '../../services/tournamentStandingsUpdates';
import { openTableAsObserver } from '../../utils/observeTable';
import { titleCase } from '../../utils/titleCase';
import { gameInviteText, shareButtonLabel, shareLink, tournamentShareUrl } from '../../lib/share';
import { usePrivateGameInviteLauncher } from '../../hooks/usePrivateGameInviteLauncher';
import { usePrivateSitAndGoHold } from '../../hooks/usePrivateSitAndGoHold';
import { useTournamentSenderInviteCode } from '../../hooks/useSenderInviteCode';
import { parseTournamentInviteParams } from '../../lib/mustMoveInviteRouting';
import TournamentClubJoinGate from '../../components/tournament/TournamentClubJoinGate';
import {
  findNextOpenGame,
  inviteLandingState,
  nextOpenGamePath,
  openGamesListPath,
  type NextOpenGame,
} from '../../lib/nextOpenGame';
import { ShareLinkFallback } from '../../components/common/ShareLinkFallback';
import { DAY_COMPLETE_LABEL, isBaggedStatus } from '../../utils/multiDaySchedule';

interface TournamentSnapshotOwner {
  tournamentId: string | undefined;
  userId: string | undefined;
  active: boolean;
  pending: boolean;
  inFlight: Promise<void> | null;
  hasSnapshot: boolean;
  tournamentPatches: Array<(previous: Tournament | null) => Tournament | null> | null;
  entryPatches: Array<(previous: TournamentEntry[]) => TournamentEntry[]> | null;
  tablePatches: Array<(previous: TournamentTable[]) => TournamentTable[]> | null;
}

/** Stable identity for "this event has no tables", so tab props do not churn. */
const NO_TABLES: TournamentTable[] = [];

/**
 * Dan 2026-08-19: `tournamentIdOverride` lets this page render OUTSIDE its own
 * route - MultiTablePage embeds it in a lobby tab so a seated player can
 * browse and register for a tournament while their other tables keep dealing.
 * Route usage is unchanged: without the prop the id comes from useParams.
 */
export default function TournamentDetails({
  tournamentIdOverride,
  suppressAutoOpenTable = false,
  searchOverride,
  onClose,
  currentTableId,
  inLobbyTab = false,
  requestedTab,
}: {
  tournamentIdOverride?: string;
  suppressAutoOpenTable?: boolean;
  /**
   * Dan 2026-08-28 round 2: the query string that came with an EMBEDDED
   * destination, "?watch=1" and all.
   *
   * On the real route the query lives in `location.search`. In a lobby tab it
   * cannot: the URL there belongs to /table/:tableId, so `location.search` is
   * the TABLE's query (name / stakes / code) and has nothing to do with this
   * tournament. Round 1 therefore lost `?watch=1` entirely and the WATCH
   * button on a running MTT opened the details page and stopped — the one
   * control whose whole job is to open the table.
   *
   * Passing it in keeps one rule for both mounts: `search` below is "the query
   * that addressed THIS page", wherever the page is rendered.
   */
  searchOverride?: string;
  /**
   * Dan 2026-10-04: the in-game lobby is a FULL SCREEN popup with one frame.
   * The popup used to wrap this page in a second chassis with its own head,
   * its own Close row and its own foot, and on a phone that stack left the
   * tab panel 52px tall: every tab switched and nothing a player could see
   * changed. The popup now hands its close handler to this header instead of
   * drawing chrome around it. Absent on the route and in the lobby tab, where
   * there is nothing to close.
   */
  onClose?: () => void;
  /** The table the popup was opened FROM, so the footer can tell "take your
      seat" from "you are already in it". Only meaningful with `onClose`. */
  currentTableId?: string;
  /** The in-table browser tab shares the global navigation; the modal does not. */
  inLobbyTab?: boolean;
  /**
   * Open a given tab from outside (the table's "Prizes Are Set" popup opens
   * Bounties). The modal stays mounted, so the initial `?tab=` read cannot do
   * it a second time: a new `seq` re-applies the request.
   */
  requestedTab?: { tab: string; seq: number };
} = {}) {
  const mttStartHold = useTournamentStartHold();
  const [showMttUpdateModal, setShowMttUpdateModal] = useState(false);
  const { register: registerMtt, isRegistering: isRegisteringMtt } = useTournamentRegistration(
    useCallback(() => setShowMttUpdateModal(true), [])
  );
  const autoShownMttHoldRef = useRef(false);
  useEffect(() => {
    if (mttStartHold.blocked && !autoShownMttHoldRef.current) {
      autoShownMttHoldRef.current = true;
      setShowMttUpdateModal(true);
    }
  }, [mttStartHold.blocked]);

  const { tournamentId: routeTournamentId } = useParams<{ tournamentId: string }>();
  const tournamentId = tournamentIdOverride || routeTournamentId;
  const navigate = useAppNavigate();
  const location = useLocation();
  /**
   * THE query for this page. Embedded: whatever drilled us in. Routed: the
   * URL's own. Never mix the two — reading the table's `?name=` as if it were
   * a tournament parameter is how the two mounts drift apart.
   */
  const search = searchOverride !== undefined ? searchOverride : location.search;
  const { user } = useAuthUser();
  const toast = useToast();

  const [tournament, setTournament] = useState<Tournament | null>(null);
  /**
   * A `?tab=` deep link is read once, through the normaliser, so a stale
   * `?tab=chips` opens Ranking instead of rendering nothing at all. Nothing in
   * the app persists a tab id today; the normaliser is what makes it safe for
   * anything to start.
   */
  /* Read from `search`, which honours `searchOverride`: inside the in-table
     lobby tab the router's own query string is the table's, not this lobby's
     (2026-10-26 audit). */
  const [activeTab, setActiveTab] = useState<TabId>(() =>
    normaliseTabId(new URLSearchParams(search).get('tab'))
  );
  useEffect(() => {
    if (requestedTab) setActiveTab(normaliseTabId(requestedTab.tab));
    // Re-apply only when a new request is made.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedTab?.seq]);
  /** One element per tab, so the roving-focus arrow keys can move focus. */
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  /* The strip is one row that scrolls sideways (it used to wrap onto a second
     row and take the content's height with it). On a phone two of the seven
     tabs start off the right edge, so whichever tab is selected - by a tap, an
     arrow key, a `?tab=` link or another tab's `onOpenTab` - is brought into
     view. `nearest` on both axes: it must never scroll the PAGE to do it. */
  useEffect(() => {
    const visible = tabsFor(
      Boolean((tournament as unknown as { is_mystery_bounty?: boolean } | null)?.is_mystery_bounty)
    );
    const index = visible.findIndex((tab) => tab.id === activeTab);
    const el = tabRefs.current[index];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [activeTab, tournament?.id]);
  /* EVERY TAB OPENS AT ITS TOP (2026-10-04 review pass). The panel is the one
     scroller for all seven tabs, so its scroll offset outlived the tab it
     belonged to: read forty rows down the Ranking list, tap Blinds, and Blinds
     opened scrolled past its own clock - or, on a shorter tab, clamped to the
     bottom with the first card off screen. */
  const contentRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = contentRef.current;
    if (el) el.scrollTop = 0;
  }, [activeTab, tournament?.id]);
  const [entries, setEntries] = useState<TournamentEntry[]>([]);
  const [isRegistered, setIsRegistered] = useState(false);
  /** Fires the auto-open-my-table navigation exactly once per tournament. */
  const autoOpenedTableRef = useRef(false);
  /** Fires the ?watch=1 / ?seat=1 intent at most once per tournament. */
  const watchIntentDoneRef = useRef(false);
  const seatIntentDoneRef = useRef(false);
  /** Set once this page has seen the event BAGGED (multi-day, between days). */
  const [sawBagged, setSawBagged] = useState(false);
  const [tables, setTables] = useState<TournamentTable[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [snapshotReady, setSnapshotReady] = useState(false);
  const snapshotOwnerRef = useRef<TournamentSnapshotOwner | null>(null);
  /* `showSignUpModal` deleted 2026-08-25 - this page no longer owns a buy-in
     modal. See handleRegister. */

  /* `walletBalance` deleted 2026-08-25. It existed only to fill the Your
     Balance row and the insufficient-funds gate on this page's own Sign Up
     modal, and that modal is gone (see handleRegister). SignUpHost reads the
     balance itself, when the dialog opens, so the figure a player is shown is
     never one this page happened to fetch minutes earlier. */
  const [lateRegCountdown, setLateRegCountdown] = useState<string>('');
  const [isProcessing, setIsProcessing] = useState(false);

  const lateRegTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  /** Distinguishes this mount's realtime channel from any other mount of the
      same tournament — see the subscription effect for why that matters. */
  const channelInstanceRef = useRef<string>(
    `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  );

  /**
   * MYSTERY BOUNTY (sections 10, 31 to 36, 67, 68, 73).
   *
   * One hook for the whole page: DetailOverviewTab advertises the top chest and
   * the activation status off it, and BountiesTab renders the full ladder from
   * the same fetch. `enabled` is false for every other format, so a freezeout
   * makes no RPC calls at all.
   */
  const isMysteryBountyEvent = Boolean(
    (tournament as unknown as { is_mystery_bounty?: boolean } | null)?.is_mystery_bounty
  );
  const mysteryBounty = useMysteryBounty(tournamentId ?? null, isMysteryBountyEvent);
  /**
   * THE TAB THAT IS ACTUALLY SHOWN (2026-10-26 audit). Bounties exists only on
   * a mystery event; a `?tab=bounties` (or the old `?tab=mystery`) link to any
   * other event shows Rewards, and the strip, the roving focus and the panel's
   * label must all agree that Rewards is what is selected.
   */
  const shownTab: TabId = activeTab === 'bounties' && !isMysteryBountyEvent ? 'rewards' : activeTab;

  /**
   * MEASURE THE SPACE, DO NOT GUESS IT.
   *
   * The shell has to be exactly as tall as what is left after the chrome
   * around it, or the "no scroll" layout is a lie. That chrome is not a
   * constant: AppLayout puts GlobalHeader above this route, may put a club
   * announcement banner and an offline banner under it, and `<main>` adds its
   * own padding - and `--header-height` disagrees with itself across the three
   * token files (44px in one, 56px in two) before you even get to a header
   * that wraps onto a second line.
   *
   * So take the number from the DOM: the distance from the top of the document
   * to the top of this element is everything above it, and the container's
   * bottom padding is everything below. `scrollY` is added back because a
   * viewport-relative `top` shrinks the moment anything scrolls, and this must
   * converge rather than feed back on itself.
   *
   * This is also what makes the MultiTablePage embed right, where the space is
   * a tab panel and not the viewport at all.
   */
  /** True when this page is rendered inside a container rather than as its own
      route — see the measurement effect and the auto-open effect below. */
  const isEmbedded = Boolean(tournamentIdOverride);

  useEffect(() => {
    const el = shellRef.current;
    if (!el || typeof window === 'undefined') return;

    const measure = () => {
      const above = el.getBoundingClientRect().top + window.scrollY;
      const parent = el.parentElement;
      const below = parent ? parseFloat(getComputedStyle(parent).paddingBottom || '0') || 0 : 0;
      /**
       * FLUSH MEANS FLUSH (Dan 2026-08-25: "actually attach it to the bottom,
       * there is a gap below it"). Subtracting `below` left the footer
       * floating exactly the parent's bottom padding above the screen edge —
       * measured in production Chromium on 2026-08-26 at BOTH 375×812 and
       * 430×932: footer bottom 800/920 against viewports of 812/932, a 12px
       * band of `<main>` padding showing under the buttons. The checklist
       * row this page was built against says "footer flush to the bottom,
       * no gap", so the shell now claims that band: full remaining height,
       * plus a negative bottom margin that cancels the parent's own gutter.
       * Converges the same way --details-h does — the guarded writes stop
       * the ResizeObserver loop after one pass.
       */
      /**
       * MEASURE AGAINST THE BOX WE ARE ACTUALLY IN (Dan 2026-08-30).
       *
       * `window.innerHeight - above` is right for the ROUTE, where the shell
       * really does run to the bottom of the viewport. It is wrong for the
       * TournamentLobbyModal embed, where the container is a `75dvh` sheet
       * anchored to the bottom of the screen: `dvh` and `innerHeight` disagree
       * by the browser toolbar on iOS and Android, so the shell was measured
       * TALLER than the sheet holding it. `.tlm-body` is `overflow: hidden`, so
       * the excess was not merely unreachable — the content area's box was
       * bigger than anything visible, which is a second, independent way for a
       * tab to have nothing to scroll while its content is cut off.
       *
       * THE EMBEDDER SAYS SO, we do not infer it — the same rule the auto-open
       * effect follows with `suppressAutoOpenTable`. That distinction is not
       * fussiness: on the route the parent is `<main>`, which is CONTENT-sized,
       * so its height is a readback of the height we just wrote and measuring
       * against it would be a feedback loop rather than a measurement.
       * `.tlm-body` is `flex: 1 1 auto` inside a fixed-height panel, so its
       * height is genuinely independent of ours and safe to read.
       */
      const parentBox = isEmbedded && parent ? parent.getBoundingClientRect() : null;
      const parentAvail =
        parentBox && parentBox.height > 0
          ? parentBox.height - (el.getBoundingClientRect().top - parentBox.top)
          : 0;
      const avail = Math.max(320, parentAvail > 0 ? parentAvail : window.innerHeight - above);
      const nextMargin = below > 0 ? `${-Math.round(below)}px` : '';
      if (el.style.marginBottom !== nextMargin) {
        el.style.marginBottom = nextMargin;
      }
      const next = `${Math.round(avail)}px`;
      // Write only on a real change. The ResizeObserver below watches the
      // parent, and this write changes the parent's height, so an
      // unconditional write is a resize loop waiting for a browser that does
      // not de-duplicate it. `above` does not depend on our own height, so the
      // value converges after one pass and this guard ends the cycle there.
      if (el.style.getPropertyValue('--details-h') !== next) {
        el.style.setProperty('--details-h', next);
      }
    };

    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('orientationchange', measure);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => measure()) : null;
    if (ro && el.parentElement) ro.observe(el.parentElement);

    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('orientationchange', measure);
      ro?.disconnect();
    };
  }, [isLoading, tournament?.id, isEmbedded]);

  useEffect(() => {
    const owner: TournamentSnapshotOwner = {
      tournamentId,
      userId: user?.id,
      active: true,
      pending: false,
      inFlight: null,
      hasSnapshot: false,
      tournamentPatches: null,
      entryPatches: null,
      tablePatches: null,
    };
    snapshotOwnerRef.current = owner;
    autoOpenedTableRef.current = false;
    watchIntentDoneRef.current = false;
    seatIntentDoneRef.current = false;
    setSawBagged(false);
    setTournament(null);
    setEntries([]);
    setTables([]);
    setIsRegistered(false);
    setIsProcessing(false);
    setLoadError(null);
    setSnapshotReady(false);
    setIsLoading(Boolean(tournamentId));
    if (tournamentId) void loadTournament();
    return () => {
      owner.active = false;
      owner.pending = false;
      if (lateRegTimerRef.current) {
        clearInterval(lateRegTimerRef.current);
        lateRegTimerRef.current = null;
      }
    };
  }, [tournamentId, user?.id]);

  /**
   * ── Late-reg countdown. Drives the footer's Late Register button. ──
   *
   * LEVELS AND MINUTES ARE DIFFERENT UNITS (fixed 2026-08-26).
   *
   * This read `late_reg_levels || late_reg_mins` into one variable called
   * `lateRegLevels` and then subtracted `current_level` from it. For a
   * minutes-configured event (no `late_reg_levels`, `late_reg_mins: 30`) the
   * footer therefore announced **"Late Register (30 levels remaining)"** — a
   * sentence that is simply false — and because `current_level` will never
   * climb to 30, the button never retired: it kept offering late registration
   * long after the server had closed the window, and the buy-in it offered
   * would be rejected.
   *
   * The rest of the codebase keeps these apart. DetailOverviewTab renders them
   * separately (`Lv ${levels}` vs `${mins}m`), the engine's level cutoff reads
   * only `late_reg_levels ?? rebuy_levels ?? 0`, and the server's minutes
   * window is an interval measured from the start:
   * `make_interval(mins => v_t.late_reg_mins)`. Mirror that here.
   */
  useEffect(() => {
    if (lateRegTimerRef.current) {
      clearInterval(lateRegTimerRef.current);
      lateRegTimerRef.current = null;
    }
    const t = tournament as unknown as TournamentEntryWindowRow | null;
    setLateRegCountdown('');
    if (!t || !isLateStatus(tournament?.status)) return;
    const window = tournamentEntryWindow(t);
    if (window.mode === 'closed' && t.add_on_available !== true) return;
    const lateRegLevels = window.mode === 'levels' ? window.cap : 0;
    const lateRegMins = window.mode === 'minutes' ? window.minutes : 0;

    let active = true;
    const stop = () => {
      active = false;
      setLateRegCountdown('');
      if (lateRegTimerRef.current) {
        clearInterval(lateRegTimerRef.current);
        lateRegTimerRef.current = null;
      }
    };

    const tick = () => {
      // Entry requires both configured bounds, just like the database and lobby.
      if (!tournamentEntryWindowOpen(t, serverNow())) return stop();
      if (t.add_on_available === true) {
        setLateRegCountdown('Open Through Add-On');
        return;
      }
      if (!lateRegLevels) {
        // Minutes window, measured from started_at — the same span the server
        // closes on.
        const startedMs = Date.parse(String(t?.started_at ?? ''));
        if (!Number.isFinite(startedMs)) return setLateRegCountdown('');
        const minsLeft = Math.ceil((startedMs + lateRegMins * 60_000 - serverNow()) / 60_000);
        if (minsLeft <= 0) return stop();
        setLateRegCountdown(`${minsLeft} Min${minsLeft !== 1 ? 's' : ''} Remaining`);
        return;
      }
      /* `current_level` is a 0-BASED INDEX; so is the level cutoff the engine
         compares it against (`current_level >= late_reg_levels`), so these two
         are in the same unit and subtract cleanly. Do not "helpfully" add one
         to either — see tests/unit/currentLevelIsAnIndex.test.ts. */
      const currentLevel = Math.max(0, Number(t?.current_level) || 0);
      if (currentLevel >= lateRegLevels) return stop();
      const levelsRemaining = lateRegLevels - currentLevel;
      setLateRegCountdown(`${levelsRemaining} Level${levelsRemaining !== 1 ? 's' : ''} Remaining`);
    };
    tick();
    // Only arm the interval if the window is still open after the initial check.
    if (active) {
      // Every 10 seconds: fast enough for a level flip, cheap enough to ignore.
      lateRegTimerRef.current = setInterval(tick, 10000);
    }
    return () => {
      active = false;
      if (lateRegTimerRef.current) {
        clearInterval(lateRegTimerRef.current);
        lateRegTimerRef.current = null;
      }
    };
  }, [
    tournamentId,
    tournament?.status,
    (tournament as unknown as { current_level?: number } | null)?.current_level,
    (tournament as unknown as { late_reg_levels?: number } | null)?.late_reg_levels,
    (tournament as unknown as { late_reg_mins?: number } | null)?.late_reg_mins,
    (tournament as unknown as TournamentEntryWindowRow | null)?.rebuy_levels,
    (tournament as unknown as TournamentEntryWindowRow | null)?.prize_pool_finalized,
    (tournament as unknown as TournamentEntryWindowRow | null)?.add_on_available,
    (tournament as unknown as TournamentEntryWindowRow | null)?.addon_period_started_at,
    (tournament as unknown as TournamentEntryWindowRow | null)?.addon_period_ends_at,
    (tournament as unknown as { started_at?: string | null } | null)?.started_at,
  ]);

  /**
   * Dan 2026-08-19: registering for a tournament must TAKE YOU TO IT the moment
   * it starts. Until now the page only rendered a manual "go to table" link
   * once the entry flipped to 'playing' - a registered player watching the
   * countdown was left sitting on the details screen while their table dealt
   * without them, blinding off.
   *
   * The realtime subscription below already streams both the tournament status
   * and this player's tournament_players row, so the moment the engine seats
   * them (a table_id appears) we open that table. Guarded by a ref so it fires
   * exactly once per tournament - re-navigating on every realtime tick would
   * trap the player on the table route and break the back button.
   */
  /* A LATER DAY NEVER MOVES THE PLAYER (MULTI-DAY-DESIGN section 7, CLAUDE.md
     10.6). The auto-open below is the first start's service. When Day 2 (or
     any later day) resumes, the Overview shows "Your Day 2 Seat" with an Open
     Table button and the player taps it; nothing navigates by itself. A later
     day is recognised two ways: this page watched the event sit BAGGED, or the
     stage view (capability available and a sealed plan) says the current day
     is past Day 1. While that read is still answering, the auto-open waits. */
  const {
    view: stageView,
    loading: stageViewLoading,
    unknown: stageViewUnknown,
  } = useTournamentStageView(tournamentId, tournament?.status ?? null);
  const baggedNow = isBaggedStatus(tournament?.status);
  useEffect(() => {
    if (baggedNow) setSawBagged(true);
  }, [baggedNow]);
  const laterDay = baggedNow || sawBagged || (stageView?.currentStage?.stageNo ?? 1) > 1;

  useEffect(() => {
    /* NOT WHEN WE ARE ALREADY AT THE TABLE (2026-08-28).
     *
     * The tournament lobby now also opens as a 3/4 popup ON the felt
     * (TournamentLobbyModal), reached from the upper-right button. In that
     * context this effect is not a service, it is a hazard: the player is
     * already seated at the table it wants to send them to, and firing
     * `navigate` from inside an overlay at a live table is at best a redundant
     * route change and at worst yanks a multi-tabling player off the table they
     * were watching. The embedder says so explicitly rather than this effect
     * trying to infer where it is being rendered. */
    if (suppressAutoOpenTable) return;
    if (laterDay || stageViewLoading) return;
    if (stageViewUnknown) return;
    if (tournament?.status !== 'RUNNING') return;
    if (!user?.id) return;
    if (autoOpenedTableRef.current) return;

    if (tournament.id !== tournamentId || !snapshotReady) return;
    const myEntry = entries.find((e) => e.user_id === user.id);
    if (!myEntry?.table_id) return;
    // Only seat-bound states: an eliminated or finished player must never be
    // yanked into a table they are no longer sitting at.
    if (myEntry.status !== 'playing' && myEntry.status !== 'registered') return;

    autoOpenedTableRef.current = true;
    markTournamentEntered(user.id, tournamentId);
    navigate(`/table/${myEntry.table_id}`, tournamentSeatNavigationOptions(user.id, tournamentId));
  }, [
    tournamentId,
    tournament?.status,
    entries,
    user?.id,
    navigate,
    suppressAutoOpenTable,
    snapshotReady,
    laterDay,
    stageViewLoading,
    stageViewUnknown,
  ]);

  // ── Realtime subscription: live tournament updates ──
  useEffect(() => {
    if (!tournamentId) return;
    const owner = snapshotOwnerRef.current;
    const isCurrent = () => owner?.active && snapshotOwnerRef.current === owner;
    // Keep changes that arrive during a snapshot read and replay them on its
    // result. A busy table must not trigger a second full-field query per patch.
    const patchTournament = (patch: (previous: Tournament | null) => Tournament | null) => {
      if (!isCurrent()) return;
      owner?.tournamentPatches?.push(patch);
      setTournament(patch);
    };
    const patchEntries = (patch: (previous: TournamentEntry[]) => TournamentEntry[]) => {
      if (!isCurrent()) return;
      owner?.entryPatches?.push(patch);
      setEntries(patch);
    };
    const patchTables = (patch: (previous: TournamentTable[]) => TournamentTable[]) => {
      if (!isCurrent()) return;
      owner?.tablePatches?.push(patch);
      setTables(patch);
    };

    /**
     * ONE CHANNEL PER MOUNT, NOT PER TOURNAMENT (2026-08-30).
     *
     * This was `tournament-${tournamentId}`, and `getOrCreateChannel` hands the
     * SAME Supabase channel to every consumer of a key. That is right for a key
     * several different components subscribe to; it is a trap for this one,
     * because the two consumers are two mounts of THIS page — the
     * /tournaments/:id route and the TournamentLobbyModal embed, which can be
     * open on the same event at the same time.
     *
     * The second mount then adds its `.on('postgres_changes', ...)` bindings to
     * a channel that has already joined. supabase-js sends postgres_changes
     * bindings in the join payload and ignores every one added afterwards: the
     * second mount receives NOTHING, its `.subscribe()` resolves against the
     * existing join, and no error is raised anywhere. That is a card frozen on
     * its mount-time snapshot with a realtime channel reporting itself healthy
     * — the exact failure the watchdog above exists to survive, and this is the
     * cause of it rather than the floor under it.
     *
     * A per-mount suffix makes the bindings always land pre-join. The refcount
     * in MasterBus is untouched and still correct; this key simply never has
     * more than one holder.
     */
    const channelKey = `tournament-${tournamentId}-${channelInstanceRef.current}`;

    const channel = masterBus.getOrCreateChannel(channelKey);
    channel
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'tournaments',
          filter: `id=eq.${tournamentId}`,
        },
        (payload) => {
          if (!isCurrent()) return;
          if (payload.eventType === 'UPDATE' && payload.new) {
            patchTournament((prev) => (prev ? { ...prev, ...payload.new } : null));
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'tournament_players',
          filter: `tournament_id=eq.${tournamentId}`,
        },
        (payload) => {
          if (!isCurrent()) return;
          if (payload.eventType === 'INSERT' && payload.new) {
            // New player registered.
            //
            // The realtime row carries every COLUMN of tournament_players, so
            // registered_at / rebuys / add_on ride along and the contract
            // fields stay populated. It cannot carry the profiles embed, so
            // `avatar_url` and `player_code` are null until the next full
            // load; both entry and ranking rows use initials until that
            // owning reload hydrates the joined profile.
            const newPlayer = payload.new as {
              id: string;
              user_id: string;
              username?: string | null;
              chips?: number;
              status: string;
              position?: number | null;
              prize?: number | null;
              bounty_winnings?: number | null;
              table_id?: string | null;
              registered_at?: string | null;
              rebuys?: number | null;
              add_on?: boolean | null;
              is_satellite_qualifier?: boolean | null;
            };
            patchEntries((prev) => {
              /**
               * DE-DUP (added 2026-08-26).
               *
               * The register path reloads entries at +50ms and again on
               * TOURNAMENT_UPDATED (500ms debounce), and this Postgres INSERT
               * commonly lands AFTER one of those has already put the row in
               * state. Appending unconditionally put the same `id` in twice,
               * and downstream that is not merely cosmetic:
               *   - EntriesTab and RankingTab both key on `entry.id`, so React
               *     logs "two children with the same key";
               *   - EntriesTab derives `reentryIds` by spotting a second row
               *     for one player, so the duplicate drew an **RE** badge on
               *     somebody who had entered exactly once;
               *   - the Entries count and the unique-players stat read high
               *     until the next full load.
               */
              if (prev.some((e) => e.id === newPlayer.id)) return prev;
              return [
                ...prev,
                {
                  id: newPlayer.id,
                  user_id: newPlayer.user_id,
                  username: newPlayer.username || 'Player',
                  avatar_url: null,
                  player_code: null,
                  // BUG FIX: do NOT read tournament.starting_chips here - this
                  // handler is in a closure that captured `tournament` when the
                  // effect ran (tournamentId dep), which may be null if the
                  // subscription was set up before loadTournament completed.
                  // Use newPlayer.chips if present; the next loadTournament()
                  // call (triggered by TOURNAMENT_UPDATED) hydrates the rest.
                  chips: newPlayer.chips || 0,
                  position: newPlayer.position || undefined,
                  prize:
                    newPlayer.prize !== null &&
                    newPlayer.prize !== undefined &&
                    Number.isFinite(Number(newPlayer.prize))
                      ? Number(newPlayer.prize)
                      : undefined,
                  bounty_winnings: Number(newPlayer.bounty_winnings) || 0,
                  status: newPlayer.status as TournamentEntry['status'],
                  table_id: newPlayer.table_id || null,
                  created_at: newPlayer.registered_at ?? null,
                  rebuys: Number(newPlayer.rebuys) || 0,
                  add_ons: newPlayer.add_on ? 1 : 0,
                  is_satellite_qualifier: Boolean(newPlayer.is_satellite_qualifier),
                },
              ];
            });
          } else if (payload.eventType === 'UPDATE' && payload.new) {
            // Player status, chips, rebuy or add-on updated. A rebuy IS an
            // UPDATE on this row, so carrying the two counters here is what
            // keeps the Entries tab honest between full loads.
            const updatedPlayer = payload.new as {
              id: string;
              user_id: string;
              username?: string | null;
              chips?: number;
              status: string;
              position?: number | null;
              prize?: number | null;
              bounty_winnings?: number | null;
              table_id?: string | null;
              rebuys?: number | null;
              add_on?: boolean | null;
              is_satellite_qualifier?: boolean | null;
            };
            patchEntries((prev) =>
              prev.map((e) =>
                e.id === updatedPlayer.id
                  ? {
                      ...e,
                      chips: updatedPlayer.chips,
                      status: updatedPlayer.status as TournamentEntry['status'],
                      position: updatedPlayer.position || undefined,
                      prize:
                        updatedPlayer.prize !== undefined && updatedPlayer.prize !== null
                          ? Number(updatedPlayer.prize)
                          : e.prize,
                      bounty_winnings:
                        updatedPlayer.bounty_winnings != null
                          ? Number(updatedPlayer.bounty_winnings) || 0
                          : e.bounty_winnings,
                      table_id:
                        updatedPlayer.table_id !== undefined ? updatedPlayer.table_id : e.table_id,
                      rebuys:
                        updatedPlayer.rebuys !== undefined && updatedPlayer.rebuys !== null
                          ? Number(updatedPlayer.rebuys) || 0
                          : e.rebuys,
                      is_satellite_qualifier:
                        updatedPlayer.is_satellite_qualifier !== undefined &&
                        updatedPlayer.is_satellite_qualifier !== null
                          ? Boolean(updatedPlayer.is_satellite_qualifier)
                          : e.is_satellite_qualifier,
                      add_ons:
                        updatedPlayer.add_on !== undefined && updatedPlayer.add_on !== null
                          ? updatedPlayer.add_on
                            ? 1
                            : 0
                          : e.add_ons,
                    }
                  : e
              )
            );
          } else if (payload.eventType === 'DELETE' && payload.old) {
            // Player unregistered or eliminated
            patchEntries((prev) => prev.filter((e) => e.id !== (payload.old as { id: string }).id));
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'tables',
          filter: `tournament_id=eq.${tournamentId}`,
        },
        (payload) => {
          if (!isCurrent()) return;
          if (payload.eventType === 'INSERT' && payload.new) {
            const t = payload.new as TournamentTable & {
              name?: string | null;
              is_deleted?: boolean | null;
            };
            if (t.is_deleted === true) return;
            patchTables((prev) => {
              // The load path may already carry this row — `loadTournament`
              // runs again on TOURNAMENT_UPDATED — and appending blind would
              // duplicate the React key the Tables list renders on.
              if (prev.some((tbl) => tbl.id === t.id)) return prev;
              return [
                ...prev,
                {
                  id: t.id,
                  name: t.name || `Table ${prev.length + 1}`,
                  status: t.status,
                  max_players: t.max_players,
                  current_players: t.current_players || 0,
                  small_blind: t.small_blind,
                  big_blind: t.big_blind,
                },
              ];
            });
          } else if (payload.eventType === 'UPDATE' && payload.new) {
            const t = payload.new as TournamentTable & { is_deleted?: boolean | null };
            /* A soft delete arrives as an ordinary UPDATE — the row stays in
               `tables` — so merging it would keep a dead felt in the list and
               eligible to be featured. Drop it the way a hard DELETE is
               dropped. */
            if (t.is_deleted === true) {
              patchTables((prev) => prev.filter((tbl) => tbl.id !== t.id));
              return;
            }
            patchTables((prev) =>
              prev.map((tbl) =>
                tbl.id === t.id
                  ? {
                      ...tbl,
                      current_players: t.current_players,
                      small_blind: t.small_blind,
                      big_blind: t.big_blind,
                      status: t.status,
                    }
                  : tbl
              )
            );
          } else if (payload.eventType === 'DELETE' && payload.old) {
            patchTables((prev) =>
              prev.filter((tbl) => tbl.id !== (payload.old as { id: string }).id)
            );
          }
        }
      )
      .subscribe((status: string, err?: Error) => {
        if (!isCurrent()) return;
        if (status === 'SUBSCRIBED') void loadTournament(undefined, { quiet: true });
        if (status === 'CHANNEL_ERROR') {
          if (err) reportError(err?.message || err, 'TournamentDetails._Realtime_channel_error');
        }
        if (status === 'TIMED_OUT') {
          console.warn('[TournamentDetails] Realtime channel timed out');
        }
      });

    // ── Bus event subscriptions for faster local updates ──
    const unsubElim = masterBus.subscribeDebounced(
      'PLAYER_ELIMINATED',
      (event) => {
        if (event.payload.tournamentId !== tournamentId || !isCurrent()) return;
        // Immediately update entries list when a player is eliminated
        patchEntries((prev) =>
          prev.map((e) =>
            e.user_id === event.payload.userId
              ? { ...e, status: 'eliminated' as const, position: event.payload.position }
              : e
          )
        );
        // Busts update the roster and field count, without a per-player toast.
      },
      300
    );

    // TABLE_MERGED listener removed 2026-08-28: nothing emits it on the
    // client bus — merges happen in the server's TableBalancer and were never
    // relayed, so the "table merged" toast and list update never once fired.
    // Revive through tournamentEventBridge (the t-break pattern) if wanted;
    // the tables list already refreshes from server truth on poll/visibility.

    // A level_up also emits TOURNAMENT_UPDATED. Its quiet read below gets the
    // committed index, blinds and start timestamp together; the broadcast
    // alone cannot pair a new level with its engine clock.

    // ── Tournament break notifications ──
    const unsubBreak = masterBus.subscribeDebounced(
      'TOURNAMENT_BREAK',
      (event) => {
        if (event.payload.tournamentId !== tournamentId || !isCurrent()) return;
        toast.info('Tournament Break - Play Resumes Shortly');
      },
      300
    );

    const unsubBreakEnd = masterBus.subscribeDebounced(
      'TOURNAMENT_BREAK_END',
      (event) => {
        if (event.payload.tournamentId !== tournamentId || !isCurrent()) return;
        toast.info('Break Over - Play Resuming');
      },
      300
    );

    return () => {
      masterBus.removeRegisteredChannel(channelKey, channel);
      unsubElim();
      unsubBreak();
      unsubBreakEnd();
    };
  }, [tournamentId, user?.id]);

  /* A BALANCE_UPDATED subscription used to live here. It refreshed a
     `walletBalance` this page no longer holds - see the note at its old
     declaration. SignUpHost fetches the balance when the buy-in dialog opens,
     so there is nothing on this page left to keep fresh, and an empty effect
     that subscribes to nothing is worse than no effect. */

  // ── Refresh tournament data when tournament is updated ──
  useMasterBusSubscription(
    'TOURNAMENT_UPDATED',
    (payload) => {
      if (tournamentId && payload.tournamentId === tournamentId) {
        void loadTournament(undefined, { quiet: true });
      }
    },
    { debounce: 500 }
  );

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   *  THE WATCHDOG — a lobby card may never freeze (Dan 2026-08-30, binding)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * Dan: "the 20k gtd did not start, or launch. currently froze instead of auto
   * launching."
   *
   * The engine had launched it — 13 tables, 111 players seated, 79 hands dealt.
   * What froze was THIS PAGE, which had loaded once at mount and then never
   * looked again: it showed STARTS IN 0:00, TABLES 0, LEVEL 1, ELIMINATED 0 —
   * the REGISTERING snapshot — while the player's seat was already dealt in
   * behind it. To the player there is no difference between a tournament that
   * did not start and a card that never noticed, and there was no control on
   * screen to disprove it.
   *
   * THE PAGE HAD NO SECOND SOURCE OF TRUTH. Every live update arrived through
   * one realtime channel: one dropped socket, one silent CHANNEL_ERROR, one
   * `.on()` binding added to a channel some other mount had already subscribed
   * (postgres_changes bindings are sent in the join and IGNORED afterwards, so
   * the second mount gets no events and no error — fixed separately below), and
   * the card is frozen for as long as it is open, with realtime reporting
   * itself perfectly healthy.
   *
   * So the truth is re-read on a timer as well. Realtime stays exactly as it
   * was and is still what makes the page feel live — this is the floor under
   * it, not a replacement for it. The cadence follows how much a wrong answer
   * would cost right now:
   *
   *   THE START WINDOW — from a minute before `start_time` (which is when the
   *   engine now pre-seats the field) until the row leaves REGISTERING: every
   *   3 seconds. This is the only window in which a stale card can strand a
   *   player who has paid a buy-in, so it is the one worth spending requests
   *   on. It is bounded by the transition it is waiting for.
   *
   *   A LIVE EVENT — 20 seconds. Chip counts and eliminations still arrive over
   *   realtime; this only has to catch up a page whose socket has gone quiet.
   *
   *   EVERYTHING ELSE — 60 seconds, and nothing at all once the event is
   *   COMPLETED or CANCELLED, because those rows do not change again.
   *
   * A hidden tab polls nothing (`document.hidden`) and refreshes once the
   * moment it is looked at again, so a lobby left open in a background tab
   * costs nothing and is never the stale one.
   */
  useEffect(() => {
    if (!tournamentId) return;
    if (typeof document === 'undefined') return;

    const status = String(tournament?.status ?? '');
    if (status === 'COMPLETED' || status === 'CANCELLED') return;

    const refresh = () => {
      if (document.hidden) return;
      void loadTournament(undefined, { quiet: true });
    };

    const intervalMs = (() => {
      const startMs = Date.parse(String(tournament?.start_time ?? ''));
      const preStart = status === 'REGISTERING' || status === 'ANNOUNCED' || status === '';
      /* 60s of lead, because that is when the engine seats the field
         (TOURNAMENT_PRESEAT_LEAD_MS), plus 15s of slack so a clock skewed by a
         few seconds still opens the window before anything happens. */
      const inStartWindow = Number.isFinite(startMs) && preStart && Date.now() >= startMs - 75_000;
      if (inStartWindow) return 3_000;
      if (isLateStatus(status)) return 20_000;
      return 60_000;
    })();

    const timer = setInterval(refresh, intervalMs);
    /* Coming back to the tab is the single most likely moment for the card to
       be wrong, and the cheapest moment to fix it. */
    const onVisible = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
    // `start_time` is in the deps because it decides the cadence: an event
    // rescheduled while the card is open must re-arm against its new clock.
  }, [tournamentId, user?.id, tournament?.status, tournament?.start_time]);

  /**
   * Registration status, recomputed whenever the entry list moves.
   *
   * The `entries.length > 0` guard is gone (2026-08-26). It meant this could
   * only ever set the flag TRUE: when the player's row was removed — an
   * unregistration made from another device, or the realtime DELETE branch
   * firing — `entries` emptied and `isRegistered` kept its stale `true`. The
   * footer then offered **Unregister** for an entry that no longer existed,
   * and pressing it called `fn_unregister_from_tournament` and surfaced an
   * error toast for a state the player had not caused.
   *
   * `tournament` was also missing from the dependency list, so the flag never
   * re-evaluated when the event itself finished loading.
   */
  useEffect(() => {
    if (!user || !tournament) return;
    setIsRegistered(entries.some((e) => e.user_id === user.id));
  }, [user, tournament, entries]);

  /**
   * `quiet` is for the watchdog below: a background refresh must not throw the
   * page back to its full-screen "Loading tournament..." state every few
   * seconds, which is what an unconditional `setIsLoading(true)` would do.
   */
  const loadTournament = async (getIsMounted?: () => boolean, opts?: { quiet?: boolean }) => {
    const owner = snapshotOwnerRef.current;
    if (
      !tournamentId ||
      !owner?.active ||
      owner.tournamentId !== tournamentId ||
      owner.userId !== user?.id ||
      (getIsMounted && !getIsMounted())
    )
      return;
    const isOwner = () => owner.active && snapshotOwnerRef.current === owner;
    if (owner.inFlight) {
      owner.pending = true;
      return owner.inFlight;
    }
    const callerIsMounted = getIsMounted;
    // A queued refresh requests a newer read; it does not retire this owner.
    getIsMounted = () => isOwner() && (!callerIsMounted || callerIsMounted());
    if (!opts?.quiet && !owner.hasSnapshot && getIsMounted()) setIsLoading(true);
    const readSnapshot = async () => {
      let complete = true;
      owner.tournamentPatches = [];
      owner.entryPatches = null;
      owner.tablePatches = null;
      try {
        const result = await runWithRequestDeadline((signal) =>
          tournamentService.getTournament(tournamentId, { throwOnError: true, signal })
        );
        if (getIsMounted && !getIsMounted()) return;
        const data = owner.tournamentPatches.reduce((previous, patch) => patch(previous), result);
        owner.tournamentPatches = null;
        setTournament(data);

        if (data) {
          /**
           * THE ENTRY QUERY IS THE TAB CONTRACT.
           *
           * It used to select `id, user_id, username, chips, status, position,
           * table_id` and hardcode `avatar_url: null`. RankingTab reads
           * `entry.avatar_url` straight from props with no query of its own, so
           * that null drew initials for the entire field; and EntriesTab got
           * neither a registration time nor a rebuy count from props. The three
           * added columns are on the row already (no join), and the profiles
           * embed rides `fk_tournament_players_user_id_profiles` - one join for
           * the whole list, not one request per player.
           *
           * `add_on` is a BOOLEAN in production, not a count; the contract field
           * is `add_ons: number`, so it collapses to 0 or 1 here rather than
           * pretending the database records how many.
           */
          owner.entryPatches = [];
          const { data: playersData, error } = await readTournamentStandings(
            data.id,
            'id, user_id, username, chips, status, position, prize, bounty_winnings, table_id, registered_at, rebuys, add_on, is_satellite_qualifier, profile:profiles!user_id(player_number, avatar_url:arena_avatar_url)'
          );

          if (getIsMounted && !getIsMounted()) return;

          if (!error && playersData) {
            const recoveredEntries = playersData.map(
              (e: Record<string, unknown>): TournamentEntry => {
                // PostgREST returns an embedded row as an object, but types it as
                // an array in some shapes. Accept both rather than guess - this
                // exact shape caused bugs in the past.
                const rawProfile = e.profile as
                  | { player_number?: string | null; avatar_url?: string | null }
                  | { player_number?: string | null; avatar_url?: string | null }[]
                  | null
                  | undefined;
                const profile = Array.isArray(rawProfile) ? rawProfile[0] : rawProfile;
                return {
                  id: String(e.id),
                  user_id: String(e.user_id),
                  username: (e.username as string) || 'Player',
                  avatar_url: profile?.avatar_url || null,
                  player_code: profile?.player_number ? String(profile.player_number) : null,
                  chips:
                    e.chips != null && Number.isFinite(Number(e.chips))
                      ? Number(e.chips)
                      : data.starting_chips,
                  position: (e.position as number) || undefined,
                  prize:
                    e.prize !== null && e.prize !== undefined && Number.isFinite(Number(e.prize))
                      ? Number(e.prize)
                      : undefined,
                  bounty_winnings: Number(e.bounty_winnings) || 0,
                  status: e.status as TournamentEntry['status'],
                  /* `club_id` was selected here and mapped onto the entry solely
                   so the old inline Unions block could count
                   `new Set(entries.map(e => e.club_id))`. UnionsTab selects it
                   itself, for the whole field, and then falls back to
                   club_members for the ~40% of history that predates the
                   column - so carrying it here now would be a second, weaker
                   copy of a resolution that tab already does properly. */
                  table_id: (e.table_id as string | null) || null,
                  created_at: (e.registered_at as string | null) ?? null,
                  rebuys: Number(e.rebuys) || 0,
                  add_ons: e.add_on ? 1 : 0,
                  is_satellite_qualifier: Boolean(e.is_satellite_qualifier),
                };
              }
            );
            const currentEntries = owner.entryPatches.reduce(
              (previous, patch) => patch(previous),
              recoveredEntries
            );
            owner.entryPatches = null;
            setEntries(currentEntries);

            // Check if current user is registered against the patched field.
            if (user) {
              const isUserRegistered = currentEntries.some(
                (e: { user_id: string }) => e.user_id === user.id
              );
              setIsRegistered(isUserRegistered);
            }
          } else {
            complete = false;
            reportError(
              error ?? new Error('Missing Tournament Entries'),
              'TournamentDetails.Entries_load_failed'
            );
          }

          /* Fetch tournament tables.
           `isLateStatus` as well as RUNNING (2026-08-30): a LATE_REG event has
           players at tables, and reading only RUNNING left `tables` empty for
           it — which meant no featured table, so no WATCH button, and an empty
           Tables tab on an event that is visibly dealing. The footer already
           uses `isWatchable` for exactly this reason; the query it depends on
           did not. */
          if (
            data.status === 'RUNNING' ||
            isLateStatus(data.status) ||
            ((data.status === 'REGISTERING' || data.status === 'ANNOUNCED') &&
              isSeatFirstTournamentFormat(data))
          ) {
            owner.tablePatches = [];
            const { data: tablesData, error: tablesErr } = await runWithRequestDeadline((signal) =>
              supabase
                .from('tables')
                .select('id, name, status, max_players, current_players, small_blind, big_blind')
                .eq('tournament_id', data.id)
                /**
                 * SOFT-DELETED TABLES ARE NOT WATCHABLE (added 2026-08-26).
                 *
                 * This query feeds BOTH `featuredTableId` and TablesTab, so a
                 * deleted row could win the busiest-table sort and the WATCH button
                 * — and the `?watch=1` intent — would open a felt that no longer
                 * exists. `featuredTableId`'s `status !== 'closed'` guard does not
                 * exclude it: a soft-deleted table very often still reads
                 * `status = 'running'`. TournamentPage was fixed for exactly this
                 * on 2026-08-25; the details page, which is where Dan's WATCH
                 * button actually lives, was not.
                 *
                 * `.not(..., 'is', true)` rather than `.eq(..., false)` because the
                 * column is NULLABLE — verified against production, where the split
                 * is 81,352 false / 43 true / 0 null but the schema still permits
                 * null, and `.eq(false)` would silently drop any row that acquires
                 * one.
                 */
                .not('is_deleted', 'is', true)
                .abortSignal(signal)
            );
            // A failed read used to be indistinguishable from "no tables": the
            // error was destructured away, `tablesData` came back null, and the
            // page showed an empty Tables tab and no WATCH button as though the
            // event had no felt. Keep whatever we already had instead.
            if (!getIsMounted()) return;
            if (tablesErr) {
              complete = false;
              reportError(tablesErr, 'TournamentDetails.Tables_load_failed');
            }
            if (!tablesErr && (!getIsMounted || getIsMounted())) {
              setTables(
                owner.tablePatches.reduce(
                  (previous, patch) => patch(previous),
                  (tablesData || []) as TournamentTable[]
                )
              );
              owner.tablePatches = null;
            }
          }

          /* The union-name lookup that used to live here is gone. UnionsTab
           resolves the union AND every participating club itself, in two
           queries, which is strictly more than the one name this page fetched
           and then rendered in a tab it no longer owns. */
        } else {
          setEntries([]);
          setTables([]);
          setIsRegistered(false);
        }
        if (!getIsMounted()) return;
        if (complete) {
          owner.hasSnapshot = true;
          setSnapshotReady(true);
          setLoadError(null);
        } else {
          setLoadError(
            owner.hasSnapshot
              ? 'Tournament Details Could Not Be Refreshed. Showing The Last Confirmed Data.'
              : 'Tournament Details Could Not Be Loaded.'
          );
        }
      } catch (error) {
        if (!getIsMounted()) return;
        setLoadError(
          owner.hasSnapshot
            ? 'Tournament Details Could Not Be Refreshed. Showing The Last Confirmed Data.'
            : 'Tournament Details Could Not Be Loaded.'
        );
        reportError(error, 'TournamentDetails.Failed_to_load_tournament');
        /* A quiet refresh that fails is a retry next tick, not a toast. Toasting
         it would put an error on screen every few seconds for the whole of a
         network wobble, on a page that is otherwise still perfectly readable. */
        if (!opts?.quiet && (!getIsMounted || getIsMounted()))
          toast.error('Failed To Load Tournament Details');
      }
      if (!opts?.quiet && (!getIsMounted || getIsMounted())) setIsLoading(false);
    };
    owner.inFlight = (async () => {
      try {
        do {
          owner.pending = false;
          await readSnapshot();
          owner.tournamentPatches = null;
          owner.entryPatches = null;
          owner.tablePatches = null;
        } while (owner.pending && isOwner());
      } finally {
        owner.inFlight = null;
      }
    })();
    return owner.inFlight;
  };

  useEffect(() => {
    if (!tournamentId) return;
    // The existing snapshot owner serializes reads and drops retired answers.
    // Ordinary settled hands arrive from every table on the tournament channel.
    return subscribeTournamentStandings(tournamentId, () => {
      void loadTournament(undefined, { quiet: true });
    });
  }, [tournamentId, user?.id]);

  /**
   * Dan 2026-08-25 (binding): "you don't need a secondary confirmation for buy
   * ins."
   *
   * This page used to open its OWN Sign Up card (local `showSignUpModal`
   * state), and then, on Confirm, call `registerMtt` - which opened a SECOND,
   * generic "Confirm Buy In" dialog inside the hook. Two dialogs, one buy-in.
   *
   * The card itself was the good one, so it moved into
   * `components/tournament/signUpDialog` and the hook now shows it. This page
   * therefore just registers: the hook asks, once, with the same card the
   * player saw before. `isLate` only changes its heading.
   */
  const handleRegister = (isLate = false) => {
    if (!tournament || isTournamentEntryUnavailable(tournament, tournament.current_players)) return;
    const t = tournament as unknown as {
      is_bounty?: boolean;
      bounty_amount?: number;
      is_pko?: boolean;
      is_mystery_bounty?: boolean;
      club_id?: string | null;
    };
    const owner = snapshotOwnerRef.current;
    registerMtt(
      {
        id: tournament.id,
        name: tournament.name,
        buy_in_amount: tournament.buy_in_amount,
        buy_in_fee: tournament.buy_in_fee,
        bounty_amount: t.is_bounty ? t.bounty_amount || 0 : 0,
        is_pko: !!t.is_pko,
        is_mystery_bounty: !!t.is_mystery_bounty,
        start_time: tournament.start_time,
        startsWhenFull: tournamentStartsWhenFull(tournament),
        // main's typed `t` cast is cleaner than the `as any` this branch had.
        club_id: t.club_id ?? null,
        // The hook derives late-registration from status, so LATE_REG is not
        // missed the way five hand-rolled `=== 'RUNNING'` copies missed it.
        status: tournament.status,
        /* `undefined`, not `false`. The hook does
           `t.is_late_registration ?? isLateStatus(t.status)`, and `false ?? x`
           is `false`, so passing the boolean from a pre-start Register button
           overrode the derivation and gave a late entrant pre-start guidance.
           Only ever force it to TRUE. */
        is_late_registration: isLate || undefined,
      },
      () => {
        if (!owner?.active || snapshotOwnerRef.current !== owner) return;
        setIsRegistered(true);
        void loadTournament(undefined, { quiet: true });
      }
    );
  };

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   *  THE FEATURED TABLE - Dan 2026-08-25 (binding)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * "In MTT, when I click on a tournament that's RUNNING I should be able to
   *  click a button and watch the tournament. It should take you directly to
   *  the FEATURED TABLE of the tournament automatically."
   *
   * There was no way to watch a running tournament you were not in. Every
   * surface either sent you to this page (`onViewTable` in ClubHomePage sends a
   * running MTT to `/tournaments/:id`, not to a felt), disabled its own button
   * unless you were registered (TournamentPage, TournamentLobbyCard), or showed
   * an inert "In Progress" badge (the footer below).
   *
   * WHAT MAKES A TABLE "FEATURED". The chip leader's table, which is what a
   * televised final table is and what a player means by "the featured table" -
   * the action that decides the tournament. Falling back, in order:
   *
   *   1. the table of the highest-stacked player who is still PLAYING;
   *   2. the fullest ACTIVE table, when no entry carries a table id yet (an
   *      early running tournament whose roster rows have not been stamped);
   *   3. any LIVE table, so the button still works rather than disappearing;
   *   4. null - and then no button is offered, rather than one that errors.
   *
   * Deliberately derived on the client from data this page already holds and
   * already keeps live over realtime (`entries` and `tables` both have their
   * own subscriptions), rather than a `featured_table_id` column that would
   * need writing, backfilling and keeping correct as the chip lead changes
   * hands every few hands.
   */
  const featuredTableId = useMemo(() => {
    const activeTableIds = new Set(
      tables.filter((t) => (t.status || '').toLowerCase() !== 'closed').map((t) => t.id)
    );

    /* 2026-08-25, second audit: this filter used to disable ITSELF when the
       live-table set was empty (`activeTableIds.size === 0 || ...`), which is
       exactly the state during the first render before the tables query
       resolves, and also the state when every table is closed. The leader's
       possibly-stale `table_id` was then returned before the live-only
       fallback below was ever reached — so the very bug this guard was added
       to prevent survived it. No live tables now means no leader: the button
       is simply not offered until we know of one. */
    const leader = entries
      .filter((e) => e.status === 'playing' && e.table_id)
      .filter((e) => activeTableIds.has(e.table_id as string))
      .sort((a, b) => (b.chips || 0) - (a.chips || 0))[0];
    if (leader?.table_id) return leader.table_id;

    const live = tables.filter((t) => (t.status || '').toLowerCase() !== 'closed');

    const fullest = [...live].sort(
      (a, b) => (b.current_players || 0) - (a.current_players || 0)
    )[0];
    if (fullest?.id) return fullest.id;

    /* 2026-08-25 audit: this used to be `tables[0]?.id`, with a comment saying
       "any table at all, so the button still works rather than disappearing".
       That is backwards - `tables[0]` can be a CLOSED table, and a WATCH button
       that opens a dead felt is worse than no button. If nothing is live there
       is nothing to watch, and returning null hides the button, which is the
       honest outcome. */
    return live[0]?.id ?? null;
  }, [entries, tables]);

  /**
   * Open a table as a spectator. Used by the footer's WATCH button and handed
   * to the tabs as `onWatchPlayer`, so an Entries row leads to the same place.
   *
   * 2026-08-25 audit: this used to be a bare `navigate('/table/'+id)`, which is
   * the weaker half of a helper written for exactly this job.
   * `utils/observeTable` emits OPEN_OBSERVE_TABLE *and* navigates, and its
   * docstring explains why both are required: emitting alone is a dead button
   * on a cold load (MultiTablePage is lazy and may have no subscriber yet),
   * while navigating alone CONVERTS a parked lobby tab instead of adding a
   * screen - the wrong shape for "watch this too". Both are keyed on the table
   * id and de-duplicated, so running both can only ever produce one screen.
   */
  /**
   * IN THE POPUP, A WATCH ALSO PUTS THE LOBBY AWAY (2026-10-04 review pass).
   *
   * The in-game popup covers the whole screen of the table it was opened from.
   * Two things followed from leaving it open:
   *
   *  - the table asked for is very often THAT table (the featured table of a
   *    two-table event, "Your Table" in the Tables tab, your own row in
   *    Ranking). MultiTablePage answers a watch for a table already on screen
   *    by focusing its tab, which is the tab the player is on - so the button
   *    did nothing at all that anyone could see;
   *  - for any other table a screen was added and focused, and the lobby was
   *    left covering the felt the player came from, to be found there when
   *    they came back to act.
   *
   * The footer already does this for Take Seat. `tableName` rides along so the
   * new screen's tab is labelled before the engine reports its own name.
   */
  const watchTable = useCallback(
    (tableId: string, tableName?: string, followPlayer?: FollowTournamentPlayer) => {
      if (!followPlayer && onClose && currentTableId && tableId === currentTableId) {
        onClose();
        return;
      }
      if (!openTableAsObserver(navigate, { tableId, tableName, followPlayer })) {
        toast.error('That Table Is Not Available To Watch');
        return;
      }
      onClose?.();
    },
    [navigate, toast, onClose, currentTableId]
  );

  /**
   * IS THIS EVENT LIVE ENOUGH TO WATCH?
   *
   * 2026-08-26, third audit: every watch surface gated on `=== 'RUNNING'`, so
   * during LATE_REG — an event that is dealing, with players at tables — the
   * WATCH button vanished, the `?watch=1` intent silently did nothing, and the
   * Entries and Ranking rows went inert. That is the same blind spot
   * `isLateStatus` was written to fix on the registration side, reproduced on
   * the watching side. A tournament is watchable whenever it has started;
   * `isLateStatus` already means exactly that. */
  const isWatchable = isLateStatus(tournament?.status);

  /**
   * `?watch=1` — a Watch button somewhere else asked us to open the featured
   * table as soon as we know which one it is.
   *
   * 2026-08-25, second audit. A surface that only holds a tournament id cannot
   * resolve the featured table without a query of its own, so it passes the
   * INTENT instead and this page, which already computes `featuredTableId` from
   * data it keeps live, acts on it.
   *
   * 2026-08-26, third audit — TWO defects, both in the four lines below.
   *
   *  - `watchIntentDoneRef` is COMPONENT-scoped, and acting on the intent
   *    navigates away, which UNMOUNTS this page. Pressing Back remounts it at
   *    the same `?watch=1` url with a fresh ref, so the intent fired again and
   *    dragged the player straight back onto the felt they had just left. The
   *    docstring claimed Back was covered; it was not. The url is now rewritten
   *    with `replace`, so the intent is CONSUMED — Back returns to the lobby,
   *    and even a forced remount finds no `watch` param to act on.
   *  - it required `status === 'RUNNING'`, so a LATE_REG event — dealing, with
   *    players seated — ignored the intent entirely. See `isWatchable`.
   */
  useEffect(() => {
    if (!snapshotReady || tournament?.id !== tournamentId || watchIntentDoneRef.current) return;
    const params = new URLSearchParams(search);
    if (params.get('watch') !== '1') return;
    if (!isWatchable) return;
    if (!featuredTableId) return; // still resolving; try again when it lands
    watchIntentDoneRef.current = true;
    /**
     * Consume the intent BEFORE acting on it, so the history entry we leave
     * behind can never re-trigger it.
     *
     * ONLY ON THE REAL ROUTE (round 2). Embedded, the URL is /table/:tableId
     * and this `navigate({ search })` would resolve its missing pathname from
     * the CURRENT location — rewriting the TABLE's url and wiping the
     * `?name=&stakes=&code=` that MultiTablePage reads to name a tab it has
     * not built yet. That would trade a working Watch button for a tab
     * labelled "Table 1" with blank stakes after a reload.
     *
     * Nothing is lost by skipping it: `watchIntentDoneRef` already blocks a
     * second fire, and `watchTable` sends the player to /table/:id, which
     * converts this very lobby tab into that table and unmounts this page.
     */
    if (searchOverride === undefined) {
      params.delete('watch');
      const qs = params.toString();
      navigate({ search: qs ? `?${qs}` : '' }, { replace: true });
    }
    watchTable(featuredTableId);
  }, [
    featuredTableId,
    isWatchable,
    search,
    searchOverride,
    watchTable,
    navigate,
    snapshotReady,
    tournament?.id,
    tournamentId,
  ]);

  /**
   * ═══════════════════════════════════════════════════════════════════════
   *  "?seat=1" - TAKE THE OPEN SEAT AT A SEAT-FIRST GAME (2026-09-03)
   * ═══════════════════════════════════════════════════════════════════════
   *
   * A Spin or a heads-up is not registered for, it is SAT AT: the buy-in is
   * taken when the seat is taken, and fn_register_for_tournament refuses the
   * registration path outright ('seat_first_variant'). The satellite heads-ups
   * added today appear on a target's Satellites tab, where the card used to
   * offer a Register button that could never succeed; it now sends the intent
   * here instead, exactly as the WATCH button above does.
   *
   * Deliberately NOT gated on `isWatchable`: the whole point is that the game
   * is still REGISTERING, which is the one status the watch intent refuses.
   * It IS gated on the table having resolved, so the effect simply waits for
   * the tables query rather than dropping the intent.
   */
  const isSeatFirstTournament = useMemo(() => {
    return isSeatFirstTournamentFormat(tournament);
  }, [tournament]);

  useEffect(() => {
    if (!snapshotReady || tournament?.id !== tournamentId || seatIntentDoneRef.current) return;
    const params = new URLSearchParams(search);
    if (params.get('seat') !== '1') return;
    if (!isSeatFirstTournament) return;
    if (!featuredTableId) return; // still resolving; try again when it lands
    seatIntentDoneRef.current = true;
    if (searchOverride === undefined) {
      params.delete('seat');
      const qs = params.toString();
      navigate({ search: qs ? `?${qs}` : '' }, { replace: true });
    }
    navigate(`/table/${featuredTableId}`);
  }, [
    featuredTableId,
    isSeatFirstTournament,
    search,
    searchOverride,
    navigate,
    snapshotReady,
    tournament?.id,
    tournamentId,
  ]);

  /**
   * ═══ A BUSTED PLAYER CAN RE-ENTER FROM THE LOBBY (2026-10-01) ═══
   *
   * In a re-entry event, process_tournament_rebuy accepts a seatless
   * eliminated entry ('reentry', knockout candidate 'eliminated') for as long
   * as the re-entry period is open, and seats it itself. The only door to it
   * was the bust prompt on the felt, which lives for a few seconds; once that
   * closed, this lobby - where a busted player lands - answered ELIMINATED
   * and offered nothing, so the re-entry the event advertises could not be
   * bought. TournamentService.canRebuy is the same player-aware eligibility
   * the club page and the felt use; the RPC stays the authority.
   */
  const myEntryStatus = entries.find((e) => e.user_id === user?.id)?.status;

  /**
   * A LINK TO A GAME THAT ALREADY STARTED LEADS TO THE ONE THAT IS OPEN
   * (2026-11-22, src/lib/nextOpenGame.ts).
   *
   * A Spin, a Sit & Go, a Heads Up and a When Full satellite start when their
   * seats fill and are replaced by a new game under a new id. An invite names
   * the one it was made from, so a friend who opened it a few minutes later
   * landed here on a game in progress: a Watch button onto a table with two
   * other players seated, and nothing that led to the game they could play.
   * This page is where every tournament invite lands, so it is the one place
   * that says so and offers the open game of the same kind. Nothing is bought
   * and nobody is seated by it: the next page still asks.
   */
  const landingState = snapshotReady
    ? inviteLandingState(tournament, myEntryStatus !== undefined)
    : 'open';
  const [nextGame, setNextGame] = useState<{
    forId: string;
    game: NextOpenGame | null;
  } | null>(null);
  const goneTournamentId = landingState === 'gone' ? (tournament?.id ?? null) : null;
  useEffect(() => {
    if (!goneTournamentId || !tournament || tournament.id !== goneTournamentId) return;
    let alive = true;
    void findNextOpenGame(tournament).then((game) => {
      if (alive) setNextGame({ forId: goneTournamentId, game });
    });
    return () => {
      alive = false;
    };
    // Asked once per game that is found gone; the row's live ticks do not re-ask.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goneTournamentId]);
  const nextGameAnswer = goneTournamentId && nextGame?.forId === goneTournamentId ? nextGame : null;
  const [reEntryOffer, setReEntryOffer] = useState<{ cost: number } | null>(null);
  const [isReEntering, setIsReEntering] = useState(false);
  /** One token per visible offer: a retry after an unknown reply replays it. */
  const reEntryTokenRef = useRef<string | null>(null);
  useEffect(() => {
    let alive = true;
    const t = tournament;
    if (!t || !user?.id || myEntryStatus !== 'eliminated' || !isLateStatus(t.status)) {
      setReEntryOffer(null);
      reEntryTokenRef.current = null;
      return;
    }
    const userId = user.id;
    void (async () => {
      try {
        const check = await tournamentService.canRebuy(t.id, userId);
        if (!alive) return;
        if (check.allowed) {
          setReEntryOffer({ cost: tournamentService.quoteFromTournament(t, 'rebuy').totalCost });
        } else {
          setReEntryOffer(null);
          reEntryTokenRef.current = null;
        }
      } catch (error) {
        if (!alive) return;
        reportError(error, 'TournamentDetails.reentry_eligibility_failed');
        setReEntryOffer(null);
      }
    })();
    return () => {
      alive = false;
    };
    // Keyed on what decides eligibility, not on the row object's identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    tournament?.id,
    tournament?.status,
    tournament?.current_level,
    tournament?.prize_pool_finalized,
    tournament?.is_rebuy,
    tournament?.is_reentry,
    tournament?.rebuy_levels,
    tournament?.late_reg_levels,
    tournament?.late_reg_mins,
    tournament?.started_at,
    tournament?.max_rebuys,
    tournament?.max_reentries,
    tournament?.add_on_available,
    tournament?.addon_period_started_at,
    tournament?.addon_period_ends_at,
    user?.id,
    myEntryStatus,
  ]);

  const handleReEnter = async () => {
    if (!tournament || !user || isReEntering) return;
    const owner = snapshotOwnerRef.current;
    const token = reEntryTokenRef.current ?? uuid();
    reEntryTokenRef.current = token;
    setIsReEntering(true);
    try {
      await tournamentService.processRebuy(tournament.id, user.id, token);
      if (!owner?.active || snapshotOwnerRef.current !== owner) return;
      reEntryTokenRef.current = null;
      setReEntryOffer(null);
      toast.success(
        tournament.is_rebuy
          ? 'Rebuy Confirmed. Your New Seat Is Ready.'
          : 'Re-Entry Confirmed. Your New Seat Is Ready.'
      );
      void loadTournament(undefined, { quiet: true });
    } catch (error) {
      if (!owner?.active || snapshotOwnerRef.current !== owner) return;
      reportError(error, 'TournamentDetails.reentry_failed');
      toast.error(
        // Maintenance break refusal is definitive (2026-10-16).
        platformFrozenMessage(error) ??
          `Re-Entry Failed: ${(error as Error).message || 'Unknown Error'}`
      );
    } finally {
      if (owner?.active && snapshotOwnerRef.current === owner) setIsReEntering(false);
    }
  };

  const handleUnregister = async () => {
    if (isProcessing || !tournament) return;
    if (!user) {
      toast.error('Loading Your Profile... Please Try Again In A Moment');
      return;
    }
    const owner = snapshotOwnerRef.current;
    setIsProcessing(true);

    try {
      const result = await tournamentService.unregisterPlayer(tournament.id, user.id);
      if (!owner?.active || snapshotOwnerRef.current !== owner) return;
      setIsRegistered(false);
      toast.success(tournamentUnregisterSuccessText(result));
      void loadTournament(undefined, { quiet: true });
    } catch (error) {
      if (!owner?.active || snapshotOwnerRef.current !== owner) return;
      reportError(error, 'TournamentDetails.Unregistration_failed');
      const msg = (error as Error).message || 'Unknown Error';
      toast.error(`Unregister Failed: ${msg}`);
    } finally {
      if (owner?.active && snapshotOwnerRef.current === owner) setIsProcessing(false);
    }
  };

  /**
   * Share this tournament. 2026-08-20: both the ID chip's share control and the
   * footer "Share" rendered with NO onClick at all - visible, enabled, and
   * inert on a live routed page. Web Share where available, clipboard
   * everywhere else; `navigator.share?.()` on its own silently does nothing on
   * desktop Chrome and Firefox, which is most of the people looking at a
   * tournament page.
   */
  const [shareFallbackUrl, setShareFallbackUrl] = useState('');
  useEffect(() => {
    setShareFallbackUrl('');
  }, [tournament?.id]);
  /* The link carries the sender's club code (2026-11-22), read when the page
     opens so the tap can go straight to the share sheet. */
  const shareInviteCode = useTournamentSenderInviteCode(
    { tournamentId: tournament?.id, clubId: tournament?.club_id, unionId: tournament?.union_id },
    user?.id
  );
  const shareTournament = useCallback(async () => {
    if (!tournament?.id) {
      toast?.error?.('Tournament Link Unavailable');
      return;
    }
    const url = tournamentShareUrl(tournament.id, { inviteCode: shareInviteCode });
    setShareFallbackUrl('');
    const outcome = await shareLink({
      source: 'TournamentDetails.share',
      title: tournament.name || 'Tournament',
      text: gameInviteText(tournament.name),
      url,
    });
    if (outcome === 'copied') toast?.success?.('Tournament Link Copied');
    else if (outcome === 'shared') toast?.success?.('Tournament Link Shared');
    // The link goes on the page, not in the toast: an error toast is
    // sanitised and a URL in it never reached the player (2026-11-15,
    // components/common/ShareLinkFallback.tsx).
    else if (outcome === 'failed') setShareFallbackUrl(url);
  }, [tournament?.id, tournament?.name, toast, shareInviteCode]);

  /* INVITE TO GAME HOLDS A PRIVATE SEAT (2026-11-22). A Spin, Heads Up or
     satellite still taking seats is a game that fills and starts within
     minutes, so its link alone reaches a friend too late. The invite holds
     the friend's seat instead (usePrivateGameInviteLauncher); every other
     game, and an engine that does not honour held seats, shares the link. */
  /* A SIT & GO HOLDS ITS FRIENDS' SEATS ON THIS PAGE (2026-11-23). A six or
     nine seat Sit & Go has no table before it starts, so its held seats, the
     friend's Take Seat and the expiry message live here
     (usePrivateSitAndGoHold). The token rides the shared link as `invite`;
     only the real route reads it (a lobby tab's query is the table's). */
  const handleRegisterRef = useRef(handleRegister);
  handleRegisterRef.current = handleRegister;
  const sitAndGoInviteToken = useMemo(
    () =>
      tournamentIdOverride ? null : parseTournamentInviteParams(tournamentId, search).inviteToken,
    [tournamentIdOverride, tournamentId, search]
  );
  const sitAndGoHeldParam = useMemo(() => {
    try {
      return new URLSearchParams(search).get('held') === '1';
    } catch {
      return false;
    }
  }, [search]);
  const sitAndGoHold = usePrivateSitAndGoHold({
    tournament: tournament
      ? {
          id: tournament.id,
          name: tournament.name,
          status: tournament.status,
          variant: tournament.variant,
          max_players: tournament.max_players,
          format_contract: (tournament as { format_contract?: unknown }).format_contract,
          started_at: (tournament as { started_at?: string | null }).started_at ?? null,
        }
      : null,
    userId: user?.id,
    isRegistered,
    inviteToken: sitAndGoInviteToken,
    heldParam: sitAndGoHeldParam,
    inviteCode: shareInviteCode,
    onRegister: () => handleRegisterRef.current(false),
    notify: (kind, message) => {
      if (kind === 'success') toast?.success?.(message);
      else if (kind === 'error') toast?.error?.(message);
      else toast?.info?.(message);
    },
  });
  const privateInvite = usePrivateGameInviteLauncher(
    (kind, message) => {
      if (kind === 'success') toast?.success?.(message);
      else toast?.error?.(message);
    },
    (hold) => {
      sitAndGoHold.showHeld(hold);
      setIsRegistered(true);
      void loadTournament(undefined, { quiet: true });
    }
  );
  const inviteToGame = useCallback(async () => {
    // A Sit & Go whose seats this player already holds: reopen that hold.
    if (sitAndGoHold.reopenHeld()) return;
    if (
      tournament &&
      (await privateInvite.offer({
        id: tournament.id,
        name: tournament.name,
        status: tournament.status,
        variant: tournament.variant,
        max_players: tournament.max_players,
        format_contract: (tournament as { format_contract?: unknown }).format_contract,
        current_players: tournament.current_players ?? null,
        buy_in_amount: tournament.buy_in_amount,
        buy_in_fee: tournament.buy_in_fee,
        started_at: (tournament as { started_at?: string | null }).started_at ?? null,
        alreadySeated: isRegistered,
      }))
    )
      return;
    await shareTournament();
  }, [tournament, privateInvite, isRegistered, shareTournament, sitAndGoHold]);

  /**
   * The stored structure spells the level length three ways, and one of them is
   * a TRAP: `duration` holds SECONDS (every Spin stores `duration: 180`), while
   * `durationMinutes` / `duration_minutes` hold minutes. Reading `duration`
   * first - which this mapper used to do - drew a three minute Spin level as
   * three HOURS. `NormalisedBlindLevel.duration` is contractually minutes, and
   * `blindLevelMinutes` is the one reader that gets the precedence right.
   */
  const blindLevels = useMemo<NormalisedBlindLevel[]>(() => {
    const raw =
      typeof tournament?.blind_structure === 'string'
        ? (() => {
            try {
              return JSON.parse(tournament.blind_structure as string);
            } catch {
              return [];
            }
          })()
        : tournament?.blind_structure || [];
    if (!Array.isArray(raw)) return [];
    const rows = raw as Parameters<typeof blindLevelMinutes>[0];
    return raw.map((row: Record<string, unknown>, i: number) => {
      const rawLevel = Number(row.level ?? i + 1);
      const level = Number.isFinite(rawLevel) && rawLevel > 0 ? rawLevel : i + 1;
      const isBreak = Boolean(row.isBreak ?? row.is_break ?? false);
      const rawDuration =
        playableLevelSeconds(
          blindLevelMinutes(rows, level) * 60,
          tournament?.buy_in_amount,
          isBreak
        ) / 60;
      const rawSb = Number(row.smallBlind ?? row.small_blind ?? 0);
      const rawBb = Number(row.bigBlind ?? row.big_blind ?? 0);
      const rawAnte = Number(row.ante ?? 0);
      return {
        level,
        smallBlind: Number.isFinite(rawSb) && rawSb > 0 ? rawSb : 0,
        bigBlind: Number.isFinite(rawBb) && rawBb > 0 ? rawBb : 0,
        ante: Number.isFinite(rawAnte) && rawAnte > 0 ? rawAnte : 0,
        duration: Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 0,
        isBreak,
      };
    });
  }, [tournament?.blind_structure, tournament?.buy_in_amount]);

  /**
   * The tab contract, built once. Every tab takes exactly this and nothing
   * else, so switching tabs is a render, not a refetch.
   *
   * `onWatchPlayer` is handed over only while the event is RUNNING (Dan
   * 2026-08-25: "you can go to Tables or Ranking and see any player and be
   * redirected to that table directly") - a finished event's table ids point at
   * closed felts, and a tab that receives no handler renders no link.
   */
  const satelliteAwards = useSatelliteAwards(tournament, entries, undefined, user?.id);

  const viewerLinkClub = readClubContextParam(search);
  const tabProps = useMemo<TournamentTabProps | null>(
    () =>
      tournament
        ? {
            tournament,
            entries,
            satelliteAwards,
            /* A FINISHED EVENT HAS NO FELT (2026-10-04). Tables are only ever
               READ while the event is dealing, and nothing cleared them when
               it stopped, so a lobby left open across the finish - the in-game
               popup stays mounted - kept quoting the last table rows it saw:
               "Players Left 7, Average Stack 25.7K" beside a Ranking tab
               saying nobody remained. The same event opened fresh showed no
               tables at all. One rule for both: the table list exists exactly
               while the tables do. */
            tables: isWatchable ? tables : NO_TABLES,
            blindLevels,
            currentUserId: user?.id,
            viewerLinkClub,
            isRegistered,
            /* `isWatchable`, not `isRunning`: during LATE_REG the event is
               dealing and every one of these rows points at a live table, but
               the old gate made them inert (2026-08-26 audit). */
            onWatchPlayer: isWatchable ? watchTable : undefined,
            mysteryBounty: isMysteryBountyEvent ? mysteryBounty : null,
            onOpenTab: setActiveTab,
          }
        : null,
    [
      tournament,
      entries,
      satelliteAwards,
      tables,
      blindLevels,
      user?.id,
      viewerLinkClub,
      isRegistered,
      /* `isWatchable`, not `isRunning`: the BODY reads isWatchable (LATE_REG
         counts as watchable, RUNNING alone does not cover it), so listing the
         other one here is a stale-closure waiting to happen. Not currently
         exploitable only because the `tournament` object identity changes on
         any status transition and re-runs this anyway - which is luck, not a
         guarantee. Depend on what you read. */
      isWatchable,
      watchTable,
      isMysteryBountyEvent,
      mysteryBounty,
    ]
  );

  const recoveryNotice = loadError ? (
    <div role="alert" className="tournament-recovery-notice arena-ledger-row">
      <p>{loadError}</p>
      <div className="arena-switch arena-ops-primary tournament-recovery-notice__keys">
        <button type="button" onClick={() => void loadTournament(undefined, { quiet: true })}>
          Try Again
        </button>
      </div>
    </div>
  ) : null;

  /* THE MAST (#SmarterDesign batch T1, 2026-11-28). Only where no event band
     heads the route: loading, a failed read, Tournament Not Found and the club
     join step. Once the event is read, the event band (MttEventHeader, the
     event art and its h1) heads the page, so a mast there would say it twice,
     add a second h1 and take its height from the tab panel, the band that
     #12341 had to win back. Never in the in-game popup or the lobby tab, which
     keep the event band alone (Dan 2026-10-04: "remove all these large
     frames"). */
  const mast =
    isEmbedded || onClose ? null : (
      <ArenaWorkspaceHeader
        area="dashboard"
        title="Tournament Lobby"
        summary="Read The Event, Its Blinds, Entries, Tables And Prizes, And Register, Watch Or Take Your Seat From One Place."
      />
    );

  /* The way out of the popup. Drawn in EVERY state the shell can be in - a
     full screen popup that is still loading, or failed to load, with no
     visible way to leave it is a trap on a phone, where there is no Escape
     key and no backdrop left to tap. */
  const closeButton = onClose ? (
    <button
      className="details-close"
      type="button"
      onClick={onClose}
      aria-label="Close Tournament Lobby"
    >
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
        <path
          d="M6 6l12 12M18 6L6 18"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
      </svg>
    </button>
  ) : null;

  if (isLoading) {
    return (
      <div
        className="tournament-details arena-workspace loading"
        role="status"
        aria-live="polite"
        aria-busy="true"
      >
        {mast}
        {closeButton}
        <div className="arena-case arena-ops-case tournament-details__state">
          <div className="loader-spinner" aria-hidden="true" />
          <p>Loading Tournament...</p>
        </div>
      </div>
    );
  }

  if (loadError && !snapshotOwnerRef.current?.hasSnapshot) {
    return (
      <div className="tournament-details arena-workspace error">
        {mast}
        {closeButton}
        {recoveryNotice}
      </div>
    );
  }

  // tabProps is null exactly when `tournament` is null, so this one guard
  // covers both and TypeScript keeps its narrowing all the way down.
  if (!tournament || !tabProps) {
    /* A TOURNAMENT LINK FROM A CLUB YOU HAVE NOT JOINED (2026-11-22). A
       tournament is readable only inside its club, so a friend who opened a
       shared link before joining read nothing and landed here. When the link
       carries the sender's club code the way in is the club's own join step,
       which returns to this tournament; only the real route offers it (a
       lobby tab's query is the table's, never a shared link's). */
    const clubJoin = tournamentIdOverride
      ? null
      : parseTournamentInviteParams(tournamentId, search);
    if (clubJoin?.inviteCode) {
      return (
        <div className="tournament-details arena-workspace error">
          {mast}
          {closeButton}
          <TournamentClubJoinGate
            inviteCode={clubJoin.inviteCode}
            returnPath={clubJoin.returnPath}
          />
        </div>
      );
    }
    return (
      <div className="tournament-details arena-workspace error">
        {mast}
        {closeButton}
        <div className="arena-case arena-ops-case tournament-details__state">
          <h2 className="arena-section-title">Tournament Not Found</h2>
          {/* Dan 2026-08-28: "Back To Clubs" is a real anchor to a route OUTSIDE
            /table/*, so in the in-tab lobby it did the exact thing this whole
            change exists to stop - one 404 satellite and the action bar, the
            tab strip and every running game's container were gone. In the tab
            the way back is MultiTablePage's own "Lobby" pill, rendered
            directly above this; offering a second, destructive one is worse
            than offering none. On the real route the link is unchanged. */}
          {!tournamentIdOverride && (
            <div className="arena-switch arena-ops-primary tournament-details__state-keys">
              <Link to="/clubs">Back To Clubs</Link>
            </div>
          )}
        </div>
      </div>
    );
  }

  const shortDescription = tournamentEntryDescription(
    tournament,
    tournamentRowUnitCents(tabProps.tournament)
  );

  /* What state the event is in, in the words the footer already uses for it.
     One reading of `status`, so the pill in the header and the badge in the
     footer cannot name two different states for one event. */
  const closingStatus = tournamentClosingStatus(tournament.status);
  const lobbyStatus: { label: string; tone: 'open' | 'live' | 'done' | 'cancelled' } = (() => {
    const raw = String(tournament.status || '').toUpperCase();
    if (isBaggedStatus(raw)) return { label: DAY_COMPLETE_LABEL, tone: 'live' };
    if (closingStatus)
      return { label: closingStatus, tone: closingStatus === 'Cancelled' ? 'cancelled' : 'done' };
    if (isWatchable) {
      return { label: lateRegCountdown ? 'Late Registration' : 'Running', tone: 'live' };
    }
    if (raw === 'REGISTERING' || raw === 'OPEN' || raw === 'PENDING') {
      return { label: 'Registering', tone: 'open' };
    }
    return { label: titleCase(raw.replace(/_/g, ' ').toLowerCase()) || 'Scheduled', tone: 'open' };
  })();

  // One state machine serves the header and the matching Share-style footer entry.
  const tournamentAction = (placement: 'header' | 'footer') => {
    const footer = placement === 'footer';
    /* ── THE FOOTER WEARS THE PLATE TOO (Dan 2026-11-01, binding) ─────────
       "MAKE THE REGISTER BUTTONS MORE VISIBLE ON THE LATE REGISTER ON THE
        BOTTOM TO BE MORE LIKE THE LATE REG AT THE TOP."
       The footer's register actions rendered as the quiet Share outline
       (`btn btn-share`); they render on the same approved register plate the
       header uses, countdown included, sized in TournamentRegisterButton.css.
       Share itself stays the quiet one beside it. */
    const RegisterButton = TournamentRegisterButton;
    const registerClass = 'btn btn-register';
    const myEntry = entries.find((e) => e.user_id === user?.id);

    /* `isWatchable` covers LATE_REG as well as RUNNING. A late-reg
               event has players at tables — refusing to show WATCH for it was
               the same blind spot the registration side already fixed. */
    /**
     * ═════════════════════════════════════════════════════════════════
     *  TAKE SEAT (Dan 2026-08-30, binding: "there needs to be a take
     *  seat button, there isn't")
     * ═════════════════════════════════════════════════════════════════
     *
     * There was one control here that took a player to their own seat,
     * it was labelled ENTER TABLE, and it was gated on
     * `status === 'playing'`. Three things were wrong with that.
     *
     * IT SAID THE WRONG THING. "Enter table" is what a spectator does.
     * The player has paid a buy-in and has a seat with their stack in
     * it; the action is taking it. Now that the engine seats the field
     * a minute before the cards (TOURNAMENT_PRESEAT_LEAD_MS), that
     * minute is exactly when a player wants a button that says so.
     *
     * IT WAS NOT OFFERED TO A SEATED 'registered' PLAYER. Late
     * registration seats you at the moment you register
     * (fn_seat_late_registrant) while your row can still read
     * 'registered' for a beat — so a player who had just paid, and
     * whose seat existed, was shown the passive badge WAITING FOR
     * SEAT... over the top of a seat they already had. The test is a
     * table id, which is the thing that is true when there is a seat to
     * take, not a status enum that is true slightly later.
     *
     * IT WAS THE ONLY WAY IN, AND IT WAS AUTOMATIC. The auto-open
     * effect above navigates once per tournament; if a player dismisses
     * that, opens the lobby from the felt (where auto-open is
     * deliberately suppressed), or is looking at the card on a second
     * device, there was nothing on screen to press. A button that is
     * always there costs nothing and removes a whole class of "it
     * froze" — which is what a card with no control on it looks like,
     * whatever the server is doing.
     */
    if (isWatchable) {
      if (myEntry?.table_id && (myEntry.status === 'playing' || myEntry.status === 'registered')) {
        if (footer) return null;
        /* ALREADY AT THAT TABLE (2026-10-04). In the in-game popup the
                   player is usually sitting at the very table this link names.
                   Navigating to the route you are standing on changes nothing
                   and leaves the popup open over the felt: a full-width blue
                   button that, when pressed, does nothing at all. There the
                   honest action is the way back to the seat. */
        if (onClose && currentTableId && myEntry.table_id === currentTableId) {
          return (
            <button className="btn btn-enter-table btn-take-seat" type="button" onClick={onClose}>
              Back To Table
            </button>
          );
        }
        return (
          <Link
            to={`/table/${myEntry.table_id}`}
            className="btn btn-enter-table btn-take-seat"
            /* Moved to another table while the popup was open: go
                       there, and do not leave the popup covering it. */
            onClick={onClose}
          >
            TAKE SEAT
          </Link>
        );
      }
      /* Dan 2026-08-25: every branch below used to END the footer - a
                 badge, a countdown, or nothing. So a running tournament you
                 were not playing in offered no way onto its felt at all. WATCH
                 rides alongside whatever else the branch says, because "I am
                 waiting for a seat" and "I want to see the action" are not
                 mutually exclusive, and a busted player still wants to watch
                 the rest of it out. See featuredTableId. */
      /* WATCH WEARS THE SAME PLATE (Dan 2026-11-08): "MAKE THE WATCH BUTTON
         LOOK AND FEEL LIKE THE OTHER BUTTONS ON THE PAGE. IT LOOKS VERY
         CHEAP, FLAT AND BORING." It was a bare accent outline beside the
         painted Late Register plate. It now prints on that same rendered
         chrome-and-blue-glass plate, same face, same type, same press. */
      const watchBtn =
        !footer && featuredTableId ? (
          <TournamentRegisterButton
            className="btn btn-watch btn-watch-plate"
            type="button"
            onClick={() => watchTable(featuredTableId)}
            title="Watch The Featured Table"
          >
            WATCH
          </TournamentRegisterButton>
        ) : null;

      if (myEntry?.status === 'registered') {
        if (footer) return null;
        return (
          <>
            <span className="tournament-status-badge running">WAITING FOR SEAT...</span>
            {watchBtn}
          </>
        );
      }
      if (myEntry?.status === 'eliminated') {
        if (reEntryOffer) {
          return (
            <>
              <RegisterButton
                className={`${registerClass} late-reg`}
                type="button"
                onClick={() => void handleReEnter()}
                disabled={isReEntering}
              >
                {isReEntering
                  ? 'Processing...'
                  : `${tournament.is_rebuy ? 'Rebuy' : 'Re-Enter'} (${chipsCompact(reEntryOffer.cost)})`}
              </RegisterButton>
              {watchBtn}
            </>
          );
        }
        if (footer) return null;
        return (
          <>
            <span className="tournament-status-badge cancelled">ELIMINATED</span>
            {watchBtn}
          </>
        );
      }
      if (!isRegistered && lateRegCountdown) {
        return (
          <>
            <RegisterButton
              className={`${registerClass} late-reg`}
              type="button"
              onClick={() => handleRegister(true)}
              subline={titleCase(lateRegCountdown)}
              disabled={
                isRegisteringMtt ||
                isTournamentEntryUnavailable(tournament, tournament.current_players)
              }
            >
              Late Register
            </RegisterButton>
            {watchBtn}
          </>
        );
      }
      if (footer) return null;
      return (
        <>
          <span className="tournament-status-badge running">In Progress</span>
          {watchBtn}
        </>
      );
    }

    /* Multi-day, between days: entries are closed and nothing is
               dealing, so a registered player must not be offered Unregister
               and nobody else Register. The Overview carries the schedule. */
    if (isBaggedStatus(tournament.status)) {
      return footer ? null : (
        <span className="tournament-status-badge running">{DAY_COMPLETE_LABEL}</span>
      );
    }
    if (closingStatus) {
      return footer ? null : (
        <span
          className={`tournament-status-badge ${closingStatus === 'Cancelled' ? 'cancelled' : 'completed'}`}
        >
          {closingStatus}
        </span>
      );
    }

    /* A SEAT-FIRST GAME (Heads-Up Sit N Go / Spin) IS SAT AT, NEVER REGISTERED
       THROUGH fn_register_for_tournament (which refuses with seat_first_variant).
       Opening an invite link (/t/:id -> /tournaments/:id) lands here before
       start, so the primary CTA must take the player straight to the table
       where they choose and buy their seat. */
    if (isSeatFirstTournament) {
      const seatTableId = myEntry?.table_id || featuredTableId;
      if (isRegistered && seatTableId) {
        if (footer) return null;
        if (onClose && currentTableId && seatTableId === currentTableId) {
          return (
            <button className="btn btn-enter-table btn-take-seat" type="button" onClick={onClose}>
              Back To Table
            </button>
          );
        }
        return (
          <Link
            to={`/table/${seatTableId}`}
            className="btn btn-enter-table btn-take-seat"
            onClick={onClose}
          >
            TAKE SEAT
          </Link>
        );
      }
      const entryUnavailable = isTournamentEntryUnavailable(tournament, tournament.current_players);
      return (
        <RegisterButton
          className={registerClass}
          type="button"
          onClick={() => {
            if (!seatTableId || entryUnavailable) return;
            onClose?.();
            navigate(`/table/${seatTableId}`);
          }}
          disabled={!seatTableId || entryUnavailable}
        >
          {entryUnavailable ? 'Entry Unavailable' : seatTableId ? 'Take Seat' : 'Loading Table...'}
        </RegisterButton>
      );
    }

    /* REGISTER AND UNREGISTER ARE ONE BUTTON (Dan 2026-11-22, binding): "THE
       REGISTER / UNREGISTER BUTTON NEED TO BE THE SAME SIZE AND STYLE, AND
       SHOULD NEVER BE CUT OFF." Unregister was a bare outlined `<button>`
       beside the painted Invite plate: `flex: 1 1 0; min-width: 0` let it
       collapse to the 47px the plate left inside the 55% action box, and its
       label ran out of it and off the screen. It prints on the same plate
       Register does, in the header and in the footer, so the two states are
       the same control with a different word. */
    // Standard pre-start registration has one primary control in the shared footer.
    if (!footer) return null;
    if (isRegistered) {
      return (
        <RegisterButton
          className={`${registerClass} btn-unregister`}
          type="button"
          onClick={handleUnregister}
          disabled={isProcessing}
        >
          {isProcessing ? 'Processing...' : 'Unregister'}
        </RegisterButton>
      );
    }

    return (
      <RegisterButton
        className={registerClass}
        type="button"
        onClick={() => handleRegister(false)}
        disabled={
          isRegisteringMtt || isTournamentEntryUnavailable(tournament, tournament.current_players)
        }
      >
        {isTournamentEntryUnavailable(tournament, tournament.current_players)
          ? 'Entry Unavailable'
          : isRegisteringMtt
            ? 'Processing...'
            : 'Register'}
      </RegisterButton>
    );
  };

  return (
    <PageErrorBoundary pageName="TournamentDetails">
      <div
        className="tournament-details console-lobby arena-workspace"
        ref={shellRef}
        data-active-tab={activeTab}
        data-embedded={isEmbedded}
        data-lobby-tab={inLobbyTab}
      >
        {recoveryNotice}
        {privateInvite.element}
        {sitAndGoHold.element}
        {goneTournamentId && (
          <div
            role="status"
            className="tournament-recovery-notice tournament-recovery-notice--next-game arena-ledger-row"
            data-testid="tournament-next-game"
          >
            <p>
              {String(tournament.status).toUpperCase() === 'CANCELLED'
                ? 'This Game Was Cancelled.'
                : String(tournament.status).toUpperCase() === 'COMPLETED'
                  ? 'This Game Has Finished.'
                  : 'This Game Is Full And Already Started.'}{' '}
              {nextGameAnswer?.game
                ? 'A New One Is Open Now.'
                : nextGameAnswer
                  ? 'No New One Is Open Yet.'
                  : 'Looking For An Open One.'}
            </p>
            <div className="arena-switch arena-ops-primary tournament-recovery-notice__keys">
              <button
                type="button"
                data-testid="tournament-next-game-btn"
                disabled={!nextGameAnswer}
                onClick={() => {
                  if (!nextGameAnswer) return;
                  navigate(
                    nextGameAnswer.game
                      ? nextOpenGamePath(nextGameAnswer.game)
                      : openGamesListPath(tournament)
                  );
                }}
              >
                {nextGameAnswer?.game ? 'Play New Game' : 'Browse Open Games'}
              </button>
            </div>
          </div>
        )}
        {/* THE HEADER (Dan 2026-10-04: "remove all these large frames, and make
            it like a normal, industry standard tournament lobby"). One band:
            what state the event is in, which event it is, what it costs, and
            the way out. It replaces a "Game Details" plate, a framed title
            strip and, in the popup, a third header above both. The rule
            badges (Freezeout, Rebuy, Bounty ...) stay in DetailOverviewTab,
            which is the only place they have ever been drawn. */}
        <MttEventHeader
          name={formatTournamentTitle(tournament.name)}
          format={tournament}
          status={lobbyStatus.label}
          price={
            <p className="tournament-buyin">
              {lobbyBuyInLabel(
                formatBuyIn(tournament.buy_in_amount, tournament.buy_in_fee, tournament),
                tournamentRowUnitCents(tabProps.tournament) === DIAMOND_UNIT_CENTS
                  ? 'Diamonds'
                  : 'Chips'
              )}
            </p>
          }
          terms={[
            Number.isFinite(Number(tournament.starting_chips)) &&
              Number(tournament.starting_chips) > 0 &&
              `${Math.trunc(Number(tournament.starting_chips)).toLocaleString()} Starting Stack`,
            Number.isFinite(tabProps.blindLevels?.[0]?.duration) &&
              (tabProps.blindLevels?.[0]?.duration ?? 0) > 0 &&
              `${tabProps.blindLevels[0].duration} Min Levels`,
            Number.isFinite(Number(tournament.late_reg_levels)) &&
              Number(tournament.late_reg_levels) > 0 &&
              `Late Reg Through Lv ${Math.trunc(Number(tournament.late_reg_levels))}`,
          ]
            .filter((term): term is string => typeof term === 'string')
            .map((term) => term.replace(/ /g, '\u00a0'))
            .join(' · ')}
          info={
            <>
              {shortDescription && <p className="tournament-blurb">{shortDescription}</p>}
              <small>ID: {tournament.id.slice(0, 8)}</small>
            </>
          }
          onInvite={() => void inviteToGame()}
          close={closeButton}
          actions={tournamentAction('header')}
        />

        {/* Tabs */}
        {/* A tablist is a ROVING focus widget, not seven tab stops. Declaring
            role="tablist" without implementing that is worse than plain
            buttons: a screen reader announces "tab, 3 of 7" and then the arrow
            keys the announcement just promised do nothing. So: exactly one tab
            is tabbable, Left/Right move (wrapping), Home/End jump, and each
            tab owns the panel by id. */}
        <div className="details-tabs" role="tablist" aria-label="Tournament Sections">
          {tabsFor(isMysteryBountyEvent).map((tab, i, visibleTabs) => (
            <button
              key={tab.id}
              id={`tl-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={shownTab === tab.id}
              aria-controls="tl-tabpanel"
              tabIndex={shownTab === tab.id ? 0 : -1}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              className={`tab ${shownTab === tab.id ? 'active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={(e) => {
                const last = visibleTabs.length - 1;
                let next = -1;
                if (e.key === 'ArrowRight') next = i === last ? 0 : i + 1;
                else if (e.key === 'ArrowLeft') next = i === 0 ? last : i - 1;
                else if (e.key === 'Home') next = 0;
                else if (e.key === 'End') next = last;
                if (next === -1) return;
                e.preventDefault();
                setActiveTab(visibleTabs[next].id);
                tabRefs.current[next]?.focus();
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* The only part of the shell that grows. Each tab scrolls inside
            itself via the shared `.tl-scroll`, so the page keeps exactly one
            scrollbar and the footer never moves. */}
        <div
          className="details-content"
          role="tabpanel"
          id="tl-tabpanel"
          /* Named by whichever tab is selected, so the panel announces what it
             is instead of "tab panel". Focusable at -1 so the arrow-key move
             above has somewhere to send focus next. */
          aria-labelledby={`tl-tab-${shownTab}`}
          tabIndex={-1}
          ref={contentRef}
        >
          {activeTab === 'detail' && <DetailOverviewTab {...tabProps} />}
          {activeTab === 'blinds' && <BlindsTab {...tabProps} />}
          {activeTab === 'ranking' && <RankingTab {...tabProps} />}
          {activeTab === 'entries' && <EntriesTab {...tabProps} />}
          {activeTab === 'unions' && <UnionsTab {...tabProps} />}
          {activeTab === 'tables' && <TablesTab {...tabProps} />}
          {shownTab === 'rewards' && <RewardsTab {...tabProps} />}
          {/* BOUNTIES (Dan 2026-10-25): its own tab for every mystery bounty
              event, beside Rewards. A `?tab=bounties` link to any other event
              lands on Rewards rather than a blank page. */}
          {shownTab === 'bounties' && <BountiesTab {...tabProps} />}
          {activeTab === 'satellites' && <SatellitesTab {...tabProps} />}
        </div>

        {/* Footer Actions. A flex child of the shell, NOT `position: fixed`:
            the fixed version offset itself by `--bottom-nav-clearance` to clear
            a bottom nav this page does not render, which is the dead 74px gap
            Dan reported under it. As a flex child there is no offset left to be
            wrong. */}
        {shareFallbackUrl && <ShareLinkFallback url={shareFallbackUrl} label="Tournament Link" />}
        <div className="details-footer">
          <button
            className="btn btn-share"
            type="button"
            data-testid="tournament-footer-invite-btn"
            onClick={() => void shareTournament()}
          >
            {shareButtonLabel()}
          </button>
          {tournamentAction('footer')}
        </div>

        {/* The Sign Up card that used to live here is now
            `components/tournament/signUpDialog`, shown by
            useTournamentRegistration for EVERY register button in the app.
            Dan 2026-08-25: "you don't need a secondary confirmation for buy
            ins" - this local copy plus the hook's own prompt was the pair that
            asked twice. Do not re-add a page-local buy-in modal. */}
      </div>

      {/* Mystery bounty celebration. Mounted on the SURFACE rather than inside a
          tab: it is `position: fixed`, it listens to the engine's own broadcast
          channel so an observer holding no entry still hears it, and a reveal
          can land while the player is looking at any tab at all. It renders
          nothing until a top-three chest is pulled. */}
      {tournamentId && <MysteryBountyCelebration tournamentId={tournamentId} />}

      {/* Final Table Overlay */}
      {tournament.status === 'RUNNING' && tournamentId && (
        <FinalTableOverlay
          tournamentId={tournamentId}
          tournamentName={formatTournamentTitle(tournament.name) || 'Tournament'}
          prizePool={displayTotalPool(tournament.prize_pool, null, tournament.bounty_pool)}
          /* The pool's unit, off the arena this row was read with - the same
             reading every tab on this page prices through (2026-09-21). */
          unitCents={tournamentRowUnitCents(tabProps.tournament)}
        />
      )}
      <MidwayMttServerUpdateModal
        isOpen={showMttUpdateModal && mttStartHold.blocked}
        message={mttStartHold.popupMessage}
        onClose={() => setShowMttUpdateModal(false)}
      />
    </PageErrorBoundary>
  );
}

export { TournamentDetails };
