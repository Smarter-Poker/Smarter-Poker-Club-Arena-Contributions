import { statsGameMode } from '../services/statsGameMode';
import { hasShareSheet, shareLink, writeClipboard } from '../lib/share';
import { usePlayerPreference } from '../hooks/usePlayerPreference';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  HAND ARCHIVE — every hand you played, across every table  #SMARTERCASINOREALISM
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The cross-table view (`/hand-history`, also `/history` and `/hands`). A live
 * table's Previous Hand shows that table's hands; this shows all of them,
 * newest first, paged.
 *
 * 2026-09-04 (Previous Hand second sweep). This page rendered the raw service
 * row directly - a fourth hand shape - and shared a hand with NO action history
 * and NO board (`preflop: []`); every card was titled "Table" because the
 * service hard-coded the name; Load More re-downloaded every earlier page; a
 * five-second timer declared a healthy slow load a failure; a session cache
 * seeded the list with stale hands; and the Jarvis link put the viewer's hole
 * cards in a URL query string. Each of those is gone. Every card here is the
 * same `HandRecord` the table's panel renders, built through the same adapter,
 * expanding into the same `HandDetailView`, sharing through the same
 * `panelHandToShareable`.
 */

import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { APP_BASE_URL } from '../lib/appBase';
import { useRewardAppearance } from '../components/member-rewards/useRewardAppearance';
import { createPortal } from 'react-dom';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { titleCase } from '../utils/titleCase';
import { handAssetTotals, historyAssetLabel } from '../lib/handAssetTotals';
import { handHistoryService } from '../services/HandHistoryService';
import type { HandRecord as ServiceHandRecord } from '../services/HandHistoryService';
import type { HandRecord } from '../components/table/HandHistoryPanel';
import { useAuthUser } from '../hooks/useAuthUser';
import { useToast } from '../components/common/Toast';
import { exportToCSV } from '../lib/export';
import { masterBus } from '../core/MasterBus';
import HandReplay from '../components/replay/HandReplay';
import HandDetailModal from '../components/table/HandDetailModal';
import {
  buyReplayRabbitHunt,
  readReplayRabbitReceipt,
} from '../components/table/replayRabbitPurchase';
import { useVIPStatus } from '../hooks/useVIP';
import HandDetailView from '../components/handdetail/HandDetailView';
import HandNoteEditor from '../components/handdetail/HandNoteEditor';
import HandFlagControl from '../components/handdetail/HandFlagControl';
import { ShareHand, encodeHand, type ShareableHand } from '../components/table/ShareHand';
import PageSkeleton from '../components/common/PageSkeleton';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { useIsMounted } from '../hooks/useIsMounted';
import { retryFetch } from '../utils/retryFetch';
import './HandHistoryPage.css';
import '../components/ops/ArenaOps.css';
import './HandHistoryArena.css';
import { reportError } from '../utils/errorReporter';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import PageBar from '../components/help/PageBar';
import {
  filterHandsByStatsDrilldown,
  readStatsDrilldown,
  statsEvidenceQueryFromDrilldown,
} from '../lib/handHistoryDrilldown';
import { StatsEvidenceService, type StatsEvidenceCursor } from '../services/StatsEvidenceService';
import { adaptServiceHandToPanel, panelHandToShareable } from '../lib/handHistoryAdapter';
import { gameTypeLabel, money } from '../utils/handFormat';
import { filterBySubjects, handSearchSubject, type HandQuery } from '../lib/handSearch';
import { handNotesService, type HandNote } from '../services/HandNotesService';
import { handFlagService, type HandFlag } from '../services/HandFlagService';
import { toPokerStarsFile } from '../utils/pokerStarsExport';
import { leaveForHub, openInBrowser } from '../lib/openExternal';
import { IS_NATIVE_BUILD, WEB_ORIGIN, isNativePlatform } from '../lib/appBase';
import { downloadBlob } from '../utils/downloadCsv';
import { useSenderInviteCode } from '../hooks/useSenderInviteCode';
import { useSharedHandShortLink } from '../hooks/useSharedHandShortLink';
import { previewFromShareable } from '../services/SharedHandLinkService';
import { isDiamondHandHistoryScope } from '../utils/clubScopedPath';
import {
  DIAMOND_HAND_HISTORY_PARAM,
  DIAMOND_HAND_HISTORY_VALUE,
} from '../components/club/clubFooterVisibility';

/**
 * PHASE 5 (2026-09-06): the chips are a QUERY now, not four hard-coded
 * branches. Won / Lost / Big Pots keep their old meaning exactly - the query
 * they build is what `lib/handSearch` was written from - and Showdown, All In
 * and Noted join them. Every one of them, and the search box, run the same
 * predicate the table's Previous Hand panel runs.
 */
type HistoryFilter = 'all' | 'won' | 'lost' | 'big-pots' | 'showdown' | 'all-in' | 'noted';
const PAGE_SIZE = 25;
/** The cards that actually fade in one after another; the rest arrive together. */
const STAGGER_CARDS = 12;
const STAGGER_STEP_MS = 40;
/**
 * Past this many rows the browser is told it may skip rendering a card that is
 * off screen (`content-visibility`), which is what "virtualise the archive past
 * 100 hands" means here. See the class in HandHistoryPage.css for why it is
 * this rather than hand-rolled windowing.
 */
const DEFER_OFFSCREEN_AFTER = 100;
const FILTERS: Array<{ id: HistoryFilter; label: string }> = [
  { id: 'all', label: 'All Hands' },
  { id: 'won', label: 'Won' },
  { id: 'lost', label: 'Lost' },
  { id: 'big-pots', label: 'Big Pots' },
  { id: 'showdown', label: 'Showdown' },
  { id: 'all-in', label: 'All In' },
  { id: 'noted', label: 'Noted' },
];

/** The chip, as a query the shared predicate understands. */
function queryForFilter(filter: HistoryFilter): HandQuery {
  switch (filter) {
    case 'won':
      return { outcome: 'won' };
    case 'lost':
      return { outcome: 'lost' };
    case 'big-pots':
      return { bigPots: true };
    case 'showdown':
      return { showdown: true };
    case 'all-in':
      return { allIn: true };
    case 'noted':
      return { noted: true };
    default:
      return {};
  }
}

function formatDate(ts: number): string {
  const date = new Date(ts);
  const now = new Date();
  const diffDays = Math.floor((now.getTime() - date.getTime()) / 86400000);
  if (diffDays === 0) return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays} Days Ago`;
  return date.toLocaleDateString();
}

function signed(n: number, dp = 2): string {
  return `${n > 0 ? '+' : n < 0 ? '-' : ''}${money(Math.abs(n), dp)}`;
}

/** The reply an old-link recipient sends back (Ask For A Share Link). */
export const SHARE_LINK_REQUEST =
  'That hand link only opens for players who were in the hand. Can you send it again with the Share button in Club Arena? That one opens for anyone.';

export default function HandHistoryPage() {
  useEffect(() => {
    document.title = 'Hand History | Smarter Poker';
  }, []);

  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const gameMode = statsGameMode(searchParams.get('gameMode'));
  const { user } = useAuthUser();
  const userId = user?.id ?? null;
  const rewardLook = useRewardAppearance(userId);
  /* Rabbit hunting a previous hand is VIP only past the felt window (Dan
     2026-11-01); the modal shows a non-VIP the note instead of a button the
     engine would refuse. The engine is the authority either way. */
  const { isVIP: viewerIsVip } = useVIPStatus();
  const drilldownKey = searchParams.toString();
  const statsDrilldown = useMemo(
    () => readStatsDrilldown(new URLSearchParams(drilldownKey)),
    [drilldownKey]
  );
  /* THE ARENA SCOPE (2026-09-19). `?arena=diamond` is the Diamond footer's
     Hand History door. It is a SERVER filter, not a chip over the loaded
     page: the service embeds the viewer's own hand facts and filters on
     their club id, so the page, the order and Load More are all the
     arena's. Cleared by navigating to the bare route, which is also what
     the drilldown's Show All Hands already does. */
  const arenaScoped = isDiamondHandHistoryScope('/hand-history', searchParams);
  /* The page knows which ROOM it is in, not which club row, so it asks by
     asset and the service names the one open club behind it. */
  const arenaAssetScope = arenaScoped ? ('diamonds' as const) : null;
  const cameFromStats = searchParams.get('source') === 'stats';
  const requestedAsset = searchParams.get('statsAsset');
  const hasStatsDrilldown =
    Object.keys(statsDrilldown).some((key) => key !== 'gameMode') ||
    (cameFromStats &&
      (Boolean(statsDrilldown.gameMode) ||
        requestedAsset === 'chips' ||
        requestedAsset === 'diamonds'));
  const cameFromPaHome = searchParams.get('source') === 'personal-assistant-loop';
  const cameFromPersonalAssistant =
    searchParams.get('source') === 'personal-assistant' ||
    (searchParams.get('source') || '').startsWith('personal-assistant-');
  const returnLeakId = searchParams.get('leak');
  /* DEEP LINK (Phase 1, 2026-09-05): `/hand-history?hand=<id>` opens ON that
     hand - expanded and scrolled to - fetching it by id when it is not on the
     first page. The id is the hand_history row id the modal's Copy Link and a
     dispute carry; RLS decides whether the viewer may read it. */
  const linkedHandId = searchParams.get('hand');
  const useStatsEvidence = cameFromStats && hasStatsDrilldown && !linkedHandId;
  const statsAssetScope = requestedAsset === 'diamonds' ? 'diamonds' : 'chips';
  const toast = useToast();
  const isMounted = useIsMounted();

  /* The record as loaded, in play order. Filters apply to this list on screen
     and never refetch; the scope line says how many hands they cover. */
  const archiveScope = `${userId ?? 'signed-out'}:${drilldownKey}`;
  const [storedRows, setRows] = useState<ServiceHandRecord[]>([]);
  const [loadedScope, setLoadedScope] = useState<string | null>(null);
  const rows = useMemo(
    () => (loadedScope === archiveScope ? storedRows : []),
    [loadedScope, archiveScope, storedRows]
  );
  const [loading, setLoading] = useState(true);
  /* A failed fetch is not an empty history. */
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [firstReading, setFirstReading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [filter, setFilter] = usePlayerPreference<HistoryFilter>('HandHistoryPage:filter', 'all');
  /* Phase 5: the free-text term, and the caller's own notes keyed by hand id. */
  const [search, setSearch] = usePlayerPreference('HandHistoryPage:search', '');
  /* Phase 5 promised a variant and a date range beside the free text. The
     predicate has always understood all three; until the deep dive nothing
     rendered a control for the last two, so two of its terms could not be
     reached by a player at all. */
  const [variant, setVariant] = usePlayerPreference('HandHistoryPage:variant', '');
  const [from, setFrom] = usePlayerPreference('HandHistoryPage:from', '');
  const [to, setTo] = usePlayerPreference('HandHistoryPage:to', '');
  const [notes, setNotes] = useState<Map<string, HandNote>>(new Map());
  const [notesKnown, setNotesKnown] = useState(false);
  /* Phase 6: the caller's own flags on these hands, so a hand already sent to
     the operators shows its STATUS rather than another button. */
  const [flags, setFlags] = useState<Map<string, HandFlag>>(new Map());
  const [flagsKnown, setFlagsKnown] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [replayId, setReplayId] = useState<string | null>(null);
  // The replay is a modal dialog: Escape closes it like the X and the backdrop.
  useEffect(() => {
    if (!replayId) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setReplayId(null);
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [replayId]);
  const [detailSelection, setDetailSelection] = useState<{
    scope: string;
    hand: HandRecord;
  } | null>(null);
  const detailHand = detailSelection?.scope === archiveScope ? detailSelection.hand : null;
  const [shareHand, setShareHand] = useState<ShareableHand | null>(null);
  /* The table the shared hand was dealt on: the sender's invite code is the
     one for that table's club (useSenderInviteCode). */
  const [shareTableId, setShareTableId] = useState<string | null>(null);
  const shareInvite = useSenderInviteCode(shareTableId, userId, !!shareHand);
  const shareSource = useMemo(() => {
    if (!shareHand) return null;
    try {
      return { encoded: encodeHand(shareHand), preview: previewFromShareable(shareHand) };
    } catch (error) {
      reportError(error, 'HandHistoryPage.shareSource');
      return null;
    }
  }, [shareHand]);
  const shareShort = useSharedHandShortLink(
    shareSource?.encoded ?? null,
    shareInvite,
    shareSource?.preview ?? null,
    !!shareHand && !!userId
  );
  const [visible, setVisible] = useState<Record<string, boolean>>({});
  const firstPageSequenceRef = useRef(0);
  const firstReadPendingRef = useRef<{ scope: string; sequence: number } | null>(null);
  const firstLoadedScopeRef = useRef<string | null>(null);
  const evidenceCursorRef = useRef<StatsEvidenceCursor | null>(null);
  const requestKeyRef = useRef(archiveScope);
  requestKeyRef.current = archiveScope;
  const moreSequenceRef = useRef(0);
  const morePendingRef = useRef(false);
  /* A linked hand not on the loaded page, fetched by id and shown first. */
  const [linkedRead, setLinkedRead] = useState<{
    scope: string;
    row: ServiceHandRecord | null;
  } | null>(null);
  const linkedRow = linkedRead?.scope === archiveScope ? linkedRead.row : null;
  const [linkedState, setLinkedState] = useState<'idle' | 'loading' | 'missing' | 'error'>('idle');
  const [linkedRetry, setLinkedRetry] = useState(0);
  const linkedScrolledRef = useRef<string | null>(null);

  useEffect(() => {
    firstPageSequenceRef.current += 1;
    firstReadPendingRef.current = null;
    firstLoadedScopeRef.current = null;
    moreSequenceRef.current += 1;
    morePendingRef.current = false;
    evidenceCursorRef.current = null;
    setRows([]);
    setLoadedScope(null);
    setLoading(Boolean(userId));
    setLoadingMore(false);
    setFirstReading(false);
    setLoadFailed(false);
    setLinkedRead(null);
    setLinkedState('idle');
    linkedScrolledRef.current = null;
    setExpandedId(null);
    setReplayId(null);
    setDetailSelection(null);
    setShareHand(null);
    setNotes(new Map());
    setFlags(new Map());
    setNotesKnown(false);
    setFlagsKnown(false);
  }, [archiveScope, userId]);

  const loadFirstPage = useCallback(
    async (options?: { preserveLoaded?: boolean }) => {
      if (
        !userId ||
        requestKeyRef.current !== archiveScope ||
        firstReadPendingRef.current?.scope === archiveScope
      )
        return;
      const preserveLoaded =
        options?.preserveLoaded === true && firstLoadedScopeRef.current === archiveScope;
      const requestSequence = ++firstPageSequenceRef.current;
      firstReadPendingRef.current = { scope: archiveScope, sequence: requestSequence };
      setFirstReading(true);
      moreSequenceRef.current += 1;
      morePendingRef.current = false;
      setLoadingMore(false);
      if (!preserveLoaded) {
        setLoading(firstLoadedScopeRef.current !== archiveScope);
        setLoadFailed(false);
      }
      const requestKey = archiveScope;
      try {
        const page = useStatsEvidence
          ? await retryFetch(
              async () => {
                const result = statsDrilldown.statsSession
                  ? await StatsEvidenceService.listCashSession(
                      userId,
                      statsAssetScope,
                      statsDrilldown.statsSession,
                      null,
                      PAGE_SIZE
                    )
                  : await StatsEvidenceService.list(
                      userId,
                      statsAssetScope,
                      statsDrilldown.clubId ?? null,
                      statsEvidenceQueryFromDrilldown(statsDrilldown),
                      null,
                      PAGE_SIZE
                    );
                if (result.error) throw new Error(result.error);
                return result;
              },
              { maxRetries: 2, isMountedRef: isMounted }
            )
          : null;
        const data = page
          ? await retryFetch(
              () => handHistoryService.getHandsByIds(page.hands.map((hand) => hand.hand_id)),
              { maxRetries: 2, isMountedRef: isMounted }
            )
          : await retryFetch(
              () =>
                handHistoryService.getPlayerHands(userId, PAGE_SIZE, {
                  asset: arenaAssetScope,
                  clubId: statsDrilldown.clubId,
                  throwOnError: true,
                  indexedArchive: true,
                  gameMode,
                }),
              { maxRetries: 2, isMountedRef: isMounted }
            );
        if (
          !isMounted.current ||
          requestKeyRef.current !== requestKey ||
          firstPageSequenceRef.current !== requestSequence
        )
          return;
        setRows(data);
        evidenceCursorRef.current = page?.next_cursor ?? null;
        setHasMore(page ? page.has_more : data.length === PAGE_SIZE);
        setLoadedScope(requestKey);
        firstLoadedScopeRef.current = requestKey;
        setLoadFailed(false);
      } catch (error) {
        reportError(error, 'HandHistoryPage.Failed_to_load_hands');
        if (
          !isMounted.current ||
          requestKeyRef.current !== requestKey ||
          firstPageSequenceRef.current !== requestSequence
        )
          return;
        if (!preserveLoaded) {
          toast.error('Could Not Load Hand History');
          setLoadFailed(true);
        }
      } finally {
        if (firstReadPendingRef.current?.sequence === requestSequence)
          firstReadPendingRef.current = null;
        if (
          requestKeyRef.current === requestKey &&
          firstPageSequenceRef.current === requestSequence
        ) {
          if (isMounted.current) {
            setLoading(false);
            setFirstReading(false);
          }
        }
      }
    },
    [
      userId,
      arenaAssetScope,
      statsAssetScope,
      statsDrilldown,
      useStatsEvidence,
      drilldownKey,
      gameMode,
      archiveScope,
      isMounted,
      toast,
    ]
  );

  const loadMore = useCallback(async () => {
    if (
      !userId ||
      loading ||
      morePendingRef.current ||
      firstReadPendingRef.current?.scope === archiveScope
    )
      return;
    morePendingRef.current = true;
    const moreSequence = ++moreSequenceRef.current;
    const firstSequence = firstPageSequenceRef.current;
    setLoadingMore(true);
    const requestKey = archiveScope;
    const isCurrent = () =>
      isMounted.current &&
      requestKeyRef.current === requestKey &&
      moreSequenceRef.current === moreSequence &&
      firstPageSequenceRef.current === firstSequence;
    try {
      const page = useStatsEvidence
        ? await retryFetch(
            async () => {
              const result = statsDrilldown.statsSession
                ? await StatsEvidenceService.listCashSession(
                    userId,
                    statsAssetScope,
                    statsDrilldown.statsSession,
                    evidenceCursorRef.current,
                    PAGE_SIZE
                  )
                : await StatsEvidenceService.list(
                    userId,
                    statsAssetScope,
                    statsDrilldown.clubId ?? null,
                    statsEvidenceQueryFromDrilldown(statsDrilldown),
                    evidenceCursorRef.current,
                    PAGE_SIZE
                  );
              if (result.error) throw new Error(result.error);
              return result;
            },
            { maxRetries: 2, isMountedRef: isMounted }
          )
        : null;
      const data = page
        ? await retryFetch(
            () => handHistoryService.getHandsByIds(page.hands.map((hand) => hand.hand_id)),
            { maxRetries: 2, isMountedRef: isMounted }
          )
        : await retryFetch(
            () =>
              handHistoryService.getPlayerHands(userId, PAGE_SIZE, {
                offset: rows.length,
                asset: arenaAssetScope,
                clubId: statsDrilldown.clubId,
                throwOnError: true,
                indexedArchive: true,
                gameMode,
              }),
            { maxRetries: 2, isMountedRef: isMounted }
          );
      if (!isCurrent()) return;
      setRows((prev) => {
        const seen = new Set(prev.map((h) => h.id));
        return [...prev, ...data.filter((h) => !seen.has(h.id))];
      });
      evidenceCursorRef.current = page?.next_cursor ?? evidenceCursorRef.current;
      setHasMore(page ? page.has_more : data.length === PAGE_SIZE);
    } catch (error) {
      reportError(error, 'HandHistoryPage.Failed_to_load_more');
      if (isCurrent()) toast.error('Could Not Load More Hands');
    } finally {
      if (isCurrent()) {
        morePendingRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [
    userId,
    arenaAssetScope,
    statsAssetScope,
    statsDrilldown,
    useStatsEvidence,
    drilldownKey,
    gameMode,
    archiveScope,
    rows.length,
    loading,
    isMounted,
    toast,
  ]);

  const loadFirstPageRef = useRef(loadFirstPage);
  loadFirstPageRef.current = loadFirstPage;

  useEffect(() => {
    if (userId) void loadFirstPage();
  }, [userId, loadFirstPage]);

  useVisibilityRefresh(() => loadFirstPageRef.current());

  // Refresh when a hand finishes while this tab is visible, preserving any Load More pages.
  useEffect(() => {
    const unsub = masterBus.subscribeDebounced(
      'HAND_COMPLETED',
      () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        void loadFirstPageRef.current({ preserveLoaded: true });
      },
      1000
    );
    return () => {
      unsub();
    };
  }, []);

  // The linked hand: on the page already, or fetched by id.
  useEffect(() => {
    if (!linkedHandId || !userId) {
      setLinkedRead(null);
      setLinkedState('idle');
      return;
    }
    if (rows.some((r) => r.id === linkedHandId)) {
      setLinkedRead(null);
      setLinkedState('idle');
      return;
    }
    if (loading) return;
    // Already fetched by id; a Load More changing `rows` is not a reason to refetch.
    if (linkedRow?.id === linkedHandId) return;
    let alive = true;
    setLinkedState('loading');
    (async () => {
      try {
        const row = await handHistoryService.getHand(linkedHandId);
        if (!alive || requestKeyRef.current !== archiveScope) return;
        if (row && Boolean(row.tournament_id) !== (gameMode === 'tournament')) {
          setSearchParams(
            (current) => {
              const next = new URLSearchParams(current);
              next.set('gameMode', row.tournament_id ? 'tournament' : 'cash');
              return next;
            },
            { replace: true }
          );
          return;
        }
        setLinkedRead({ scope: archiveScope, row });
        setLinkedState(row ? 'idle' : 'missing');
      } catch (e) {
        if (!alive) return;
        reportError(e, 'HandHistoryPage.linked_hand');
        setLinkedState('error');
      }
    })();
    return () => {
      alive = false;
    };
  }, [linkedHandId, userId, rows, loading, linkedRow, archiveScope, linkedRetry]);

  /* The view model: the same record the table's panel renders, through the
     same adapter. Filters and the stats drill-down apply on top. A linked hand
     fetched by id leads the list regardless of the filter, so the link lands. */
  const hands: HandRecord[] = useMemo(() => {
    if (!userId) return [];
    let list = useStatsEvidence ? rows : filterHandsByStatsDrilldown(rows, statsDrilldown, userId);
    /* ONE predicate for the chip and the search box, over a subject built from
       the model - so "showdown", "all in" and "won" mean here exactly what
       they mean in the table's panel. */
    const query: HandQuery = {
      ...queryForFilter(filter),
      text: search,
      variant: variant || undefined,
      from: from || undefined,
      to: to || undefined,
    };
    list = filterBySubjects(
      list,
      (h) => {
        const note = notes.get(h.id);
        return handSearchSubject(h.replay, {
          heroUserId: userId,
          handNumber: h.hand_number,
          playedAtMs: new Date(h.played_at).getTime(),
          note: note?.note,
          tags: note?.tags,
        });
      },
      query
    );
    if (linkedHandId) {
      const onPage = rows.find((r) => r.id === linkedHandId);
      const lead = onPage ?? linkedRow;
      if (
        lead &&
        Boolean(lead.tournament_id) === (gameMode === 'tournament') &&
        !list.some((h) => h.id === lead.id)
      )
        list = [lead, ...list];
    }
    return list.map((h) => adaptServiceHandToPanel(h, userId));
  }, [
    rows,
    filter,
    search,
    variant,
    from,
    to,
    notes,
    statsDrilldown,
    userId,
    linkedHandId,
    linkedRow,
    useStatsEvidence,
    loadedScope,
    gameMode,
    archiveScope,
  ]);

  /* Only the variants the loaded hands actually contain: a menu that offers a
     game the player has not played is a filter that can only disappoint. */
  const variantsPresent = useMemo(() => {
    const seen = new Map<string, string>();
    for (const r of rows) {
      /* The MODEL's own variant key, which is the field the predicate
         compares - not the service row's upper-cased `game_type`, or the menu
         could offer a value the filter cannot match. */
      const key = r.replay.gameVariant || '';
      if (key && !seen.has(key)) seen.set(key, gameTypeLabel(key) || key.toUpperCase());
    }
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);

  /**
   * The caller's own notes on the hands ON SCREEN. RLS returns nobody else's,
   * and a failure returns an empty map rather than throwing - a hand history
   * that will not load because the notes service is unwell is the worse
   * outcome.
   *
   * Asked BY ID rather than "my newest 500". The cap was the wrong shape for
   * the question this map answers: a note older than the cap was missing, so
   * its hand read as un-noted, the Noted chip skipped it, and a note search
   * could not find words the player had written. Load More widens the ask.
   */
  const noteIdKey = rows.map((r) => r.id).join('|') + (linkedRow ? `|${linkedRow.id}` : '');
  useEffect(() => {
    if (!userId) return;
    const ids = noteIdKey ? noteIdKey.split('|').filter(Boolean) : [];
    if (ids.length === 0) return;
    let alive = true;
    void handFlagService.mineFor(ids).then((map) => {
      if (!alive) return;
      setFlags(map);
      setFlagsKnown(true);
    });
    void handNotesService.listFor(ids).then((map) => {
      if (!alive) return;
      setNotes(map);
      /* The answer covered exactly these hands, so a hand missing from it has
         no note - which the editor may rely on rather than asking again. */
      setNotesKnown(true);
    });
    return () => {
      alive = false;
    };
  }, [userId, noteIdKey]);

  /**
   * EXPORT FOR A TRACKER. Writes the hands currently on screen in the
   * PokerStars text format, and says how many it could not write and why -
   * a bomb pot, a run-it-twice hand and Crazy Pineapple have no grammar in
   * that format, and writing them anyway would put a hand the player never
   * had into their database.
   */
  const exportForTracker = useCallback(() => {
    const file = toPokerStarsFile(
      hands.map((h) => ({
        model: h.replay,
        meta: {
          handNumber: h.handNumber,
          tableName: h.tableName ?? 'Club Arena',
          playedAt: h.timestamp,
          heroUserId: userId,
          isTournament: !!h.tournamentId,
          /* The TABLE's own size, read from the table row. A constant 9 wrote
             every heads-up and three-handed hand into a tracker as full ring,
             and those are different games in every statistic it keeps. */
          maxSeats: h.tableMaxSeats ?? undefined,
        },
      }))
    );
    if (!file.written) {
      toast.error('None Of These Hands Can Be Written In That Format');
      return;
    }
    downloadBlob(
      `club-arena-pokerstars-${Date.now()}.txt`,
      new Blob([file.text], { type: 'text/plain;charset=utf-8' })
    );
    toast.success(
      file.skipped.length
        ? `Exported ${file.written} Hands. ${file.skipped.length} Could Not Be Written In That Format.`
        : `Exported ${file.written} Hands`
    );
  }, [hands, userId, toast]);

  // Open and scroll to the linked hand once it is on screen.
  useEffect(() => {
    if (!linkedHandId || linkedScrolledRef.current === linkedHandId) return;
    if (!hands.some((h) => h.id === linkedHandId)) return;
    linkedScrolledRef.current = linkedHandId;
    setExpandedId(linkedHandId);
    const el = document.getElementById(`hand-${linkedHandId}`);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  }, [linkedHandId, hands]);

  /**
   * THE FADE-IN COSTS ONE TIMER PER CARD, AND IT SHOULD NOT (Phase 7).
   *
   * Measured: this set a `setTimeout` for EVERY loaded hand and each callback
   * copied the whole visibility map (`{...prev, [id]: true}`). The delay is
   * `Math.min(i, 12) * 40`, so past the thirteenth card every timer fires at
   * the same 480ms - 487 timers in one tick at 500 hands, each one a separate
   * state update copying a 500-key object. And it re-ran on every change to
   * the id list: every search keystroke, every chip, every Load More.
   *
   * Only the first dozen are actually staggered, so only the first dozen need
   * a timer. Everything after the window is shown in ONE update, which is
   * also what it looked like before - they were all arriving together anyway.
   */
  const idSignature = hands.map((h) => h.id).join('|');
  useEffect(() => {
    const ids = idSignature ? idSignature.split('|') : [];
    if (ids.length === 0) return;
    const staggered = ids.slice(0, STAGGER_CARDS);
    const rest = ids.slice(STAGGER_CARDS);

    if (rest.length > 0) {
      const t = setTimeout(() => {
        setVisible((prev) => {
          const next = { ...prev };
          for (const id of rest) next[id] = true;
          return next;
        });
      }, STAGGER_CARDS * STAGGER_STEP_MS);
      const timers = staggered.map((id, i) =>
        setTimeout(
          () => setVisible((prev) => (prev[id] ? prev : { ...prev, [id]: true })),
          i * STAGGER_STEP_MS
        )
      );
      return () => {
        clearTimeout(t);
        timers.forEach(clearTimeout);
      };
    }

    const timers = staggered.map((id, i) =>
      setTimeout(
        () => setVisible((prev) => (prev[id] ? prev : { ...prev, [id]: true })),
        i * STAGGER_STEP_MS
      )
    );
    return () => timers.forEach(clearTimeout);
  }, [idSignature]);

  const assetTotals = useMemo(
    () =>
      handAssetTotals(
        hands.map((h) => ({
          arenaAsset: h.arenaAsset,
          tournamentId: h.tournamentId,
          net: h.replay.players.find((p) => p.userId === userId)?.net ?? 0,
          pot: h.replay.potTotal,
        }))
      ),
    [hands, userId]
  );
  const biggestPotsByAsset =
    assetTotals
      .map(
        (t) =>
          money(t.biggestPot, t.asset === 'diamonds' ? 0 : 2) + ' ' + historyAssetLabel(t.asset)
      )
      .join(' / ') || 'Asset Unavailable';

  const stats = useMemo(() => {
    let wins = 0;
    let losses = 0;
    let vpip = 0;
    for (const h of hands) {
      const me = h.replay.players.find((p) => p.userId === userId);
      if (!me) continue;
      if (me.net > 0) wins += 1;
      if (me.net < 0) losses += 1;
      const pre = h.replay.streets.find((s) => s.key === 'preflop');
      if (
        pre?.rows.some(
          (r) => r.userId === userId && ['call', 'bet', 'raise', 'all_in'].includes(r.verb)
        )
      )
        vpip += 1;
    }
    return {
      wins,
      losses,
      vpipPct: hands.length ? Math.round((vpip / hands.length) * 100) : 0,
    };
  }, [hands, userId]);

  const handleExport = () => {
    const exportData = hands.map((h) => {
      const me = h.replay.players.find((p) => p.userId === userId);
      return {
        date: new Date(h.timestamp).toISOString(),
        table: h.tableName || '',
        game: gameTypeLabel(h.replay.gameVariant) || h.gameType,
        mode: h.tournamentId ? 'Tournament' : 'Cash',
        unit: h.tournamentId
          ? 'Tournament Chips'
          : h.arenaAsset === 'diamonds'
            ? 'Diamonds'
            : h.arenaAsset === 'chips'
              ? 'Chips'
              : 'Unclassified',
        tournamentId: h.tournamentId ?? '',
        stakes: h.blinds,
        asset: h.arenaAsset ?? 'unclassified',
        hand_number: h.handNumber,
        pot: h.replay.potTotal,
        result: me?.net ?? 0,
        players: h.players.length,
        boards: h.replay.boards.length,
      };
    });
    exportToCSV(exportData, 'hand-history.csv');
    // It exports the LOADED hands, not the whole history. Say so.
    toast.success(`Exported ${exportData.length} Loaded Hands`);
  };

  /**
   * Personal Assistant Leak Finder analysis. The hand travels strictly by ID:
   * the analysis page reads the record itself under the viewer's own session
   * and owner-scoped RLS. Never serialise hole cards into a query string.
   */
  const openPersonalAssistantPath = (
    path: string,
    toastMessage: string,
    options?: { sameTab?: boolean }
  ) => {
    // Dan 2026-09-05: with a live table open, Leak Finder opens in a hub tab
    // beside the game (the strip can see it, swipe reaches it); otherwise
    // same-tab return uses window.location.assign or new browser tab via openInBrowser.
    const liveTables = Number(document.body?.dataset.caLiveTables ?? '0');
    if (liveTables > 0) {
      masterBus.emit('OPEN_HUB_TAB', { path, requestedBy: userId ?? undefined });
      const seatedToast = toastMessage
        ? toastMessage.includes('Live Detection Locked While Seated')
          ? toastMessage
          : toastMessage.endsWith(')')
            ? `${toastMessage} · Live Detection Locked While Seated`
            : `${toastMessage} (Live Detection Locked While Seated)`
        : 'Opening Leak Finder (Live Detection Locked While Seated)';
      toast.info(seatedToast);
      return;
    }
    const url = `${WEB_ORIGIN}${path}`;
    if (options?.sameTab) {
      if (IS_NATIVE_BUILD && isNativePlatform()) {
        leaveForHub(url);
      } else {
        window.location.assign(url);
      }
      toast.info(toastMessage);
      return;
    }
    const opened = openInBrowser(`${WEB_ORIGIN}${path}`, 'noopener,noreferrer') as unknown;
    if (opened === null) {
      window.location.assign(url);
      toast.info(`${toastMessage} (Opened In Current Tab)`);
      return;
    }
    toast.info(toastMessage);
  };

  const analyzeInPersonalAssistant = (hand: HandRecord) => {
    try {
      const formatParam = hand.tournamentId ? 'tournament' : 'cash';
      const path = `/hub/personal-assistant/leaks?source=club-arena&hand=${encodeURIComponent(hand.id)}&format=${formatParam}`;
      const variantText = String(hand.replay?.gameVariant || hand.gameType || '')
        .trim()
        .toLowerCase();
      const isExplicitUnsupported =
        /(short.?deck|6\+|plo|omaha|ofc|pineapple|stud|razz|badugi|draw|mixed|flh|flo8)/i.test(
          variantText
        );
      const isSupportedHoldem =
        variantText === 'nl' || /(nlh|holdem|hold'em|texas|no.?limit)/i.test(variantText);
      const isNonNlh = Boolean(variantText) && (isExplicitUnsupported || !isSupportedHoldem);
      openPersonalAssistantPath(
        path,
        isNonNlh
          ? 'Opening Leak Finder (Solver Audit Covers Holdem Hands)'
          : 'Opening Leak Finder Analysis'
      );
    } catch (err) {
      reportError(err, 'HandHistoryPage.open_personal_assistant_failed');
      toast.error('Could Not Open Leak Finder Analysis');
    }
  };

  const returnToPersonalAssistant = () => {
    try {
      const params = new URLSearchParams();
      if (linkedHandId) {
        const linkedHand = hands.find((h) => h.id === linkedHandId);
        const linkedServiceRow =
          rows.find((r) => r.id === linkedHandId) ??
          (linkedRow?.id === linkedHandId ? linkedRow : null);
        const isTournamentHand = linkedHand
          ? Boolean(linkedHand.tournamentId)
          : linkedServiceRow
            ? Boolean(linkedServiceRow.tournament_id)
            : gameMode === 'tournament';
        const formatParam = isTournamentHand ? 'tournament' : 'cash';
        params.set('hand', linkedHandId);
        params.set('source', 'club-arena');
        params.set('format', formatParam);
      }
      if (returnLeakId) {
        params.set('leak', returnLeakId);
        if (!params.has('format')) {
          params.set('format', gameMode === 'tournament' ? 'tournament' : 'cash');
        }
      }
      const query = params.toString();
      const basePath =
        cameFromPaHome && !linkedHandId && !returnLeakId
          ? '/hub/personal-assistant'
          : '/hub/personal-assistant/leaks';
      openPersonalAssistantPath(
        `${basePath}${query ? `?${query}` : ''}`,
        'Returning To Personal Assistant',
        { sameTab: true }
      );
    } catch (err) {
      reportError(err, 'HandHistoryPage.return_to_personal_assistant_failed');
      toast.error('Could Not Return To Personal Assistant');
    }
  };

  const heroId = userId || '';
  /*
   * A LINK TO SOMEONE ELSE'S HAND (2026-11-06). The archive reads under RLS,
   * so a hand the viewer was not dealt into comes back missing. On that page
   * the note is the ONLY thing shown: no list, no Load More, and none of the
   * viewer's own figures (header metrics, summary strip). Any of them beside a
   * friend's link reads as "the link opened MY history", which is the report
   * this fixes. Show My Hands drops the link and brings everything back.
   */
  const showingForeignLink = !!linkedHandId && linkedState === 'missing';
  const showingLinkedError = !!linkedHandId && linkedState === 'error';
  /*
   * ASK FOR A SHARE LINK (2026-11-06). An old archive link cannot say who sent
   * it: the hand is unreadable to this viewer, and naming its players would
   * reveal who was in it. So the button hands the viewer a ready reply to
   * paste back into the conversation the link came from: on a phone straight
   * into the share sheet, elsewhere onto the clipboard.
   */
  const askForShareLink = useCallback(async () => {
    const text = SHARE_LINK_REQUEST;
    const phone =
      typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    if (phone && hasShareSheet()) {
      const outcome = await shareLink({ source: 'HandHistoryPage.askForShareLink', text });
      if (outcome === 'copied')
        toast.success('Request Copied, Paste It Back To Whoever Sent The Link');
      if (outcome === 'failed') toast.error('Could Not Copy The Request');
      return;
    }
    try {
      await writeClipboard(text);
      toast.success('Request Copied, Paste It Back To Whoever Sent The Link');
    } catch {
      toast.error('Could Not Copy The Request');
    }
  }, [toast]);

  return (
    <div className="hand-history-page arena-workspace">
      {/* #SmarterDesign (Dan 2026-11-27): the arena mast carries the title and
          the chrome "?", whose panel holds what the archive is for; the page
          bar under it keeps only the live figures, on chrome meters. */}
      <ArenaWorkspaceHeader
        area="handreview"
        title="Hand Archive"
        summary="Every Hand You Played, Across Every Table, Newest First. Expand A Hand For The Full Rundown, Replay It, Share It, Or Open It In Personal Assistant."
      />
      <PageBar
        titleAs={false}
        showHelp={false}
        title="Hand Archive"
        metrics={
          showingForeignLink
            ? []
            : [
                { label: 'Won', value: stats.wins, tone: 'live' },
                {
                  label: gameMode === 'tournament' ? 'Events' : 'Biggest Pot',
                  value:
                    gameMode === 'tournament'
                      ? new Set(
                          hands.flatMap((hand) => (hand.tournamentId ? [hand.tournamentId] : []))
                        ).size
                      : biggestPotsByAsset,
                  tone: 'attention',
                },
              ]
        }
      />

      <section className="hh-controls arena-case arena-ops-case">
        <div className="hh-search">
          <label className="hh-search__label arena-section-title" htmlFor="hh-search-input">
            Find A Hand
          </label>
          <input
            id="hh-search-input"
            className="hh-search__input arena-ops-well"
            type="search"
            value={search}
            placeholder="Hand Number, Opponent, Tag Or Note"
            onChange={(e) => setSearch(e.target.value)}
          />
          {variantsPresent.length > 1 && (
            <select
              className="hh-search__select arena-ops-well"
              aria-label="Game"
              value={variant}
              onChange={(e) => setVariant(e.target.value)}
            >
              <option value="">Any Game</option>
              {variantsPresent.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          )}
          <input
            className="hh-search__date arena-ops-well"
            type="date"
            aria-label="From This Date"
            value={from}
            max={to || undefined}
            onChange={(e) => setFrom(e.target.value)}
          />
          <input
            className="hh-search__date arena-ops-well"
            type="date"
            aria-label="To This Date"
            value={to}
            min={from || undefined}
            onChange={(e) => setTo(e.target.value)}
          />
          <div className="hh-search__keys arena-switch">
            {(search || variant || from || to || filter !== 'all') && (
              <button
                type="button"
                className="hh-search__clear"
                onClick={() => {
                  setSearch('');
                  setVariant('');
                  setFrom('');
                  setTo('');
                  setFilter('all');
                }}
              >
                Clear
              </button>
            )}
            <button
              type="button"
              className="hh-search__export"
              onClick={exportForTracker}
              disabled={hands.length === 0 || gameMode === 'tournament'}
              aria-describedby={
                gameMode === 'tournament' ? 'hh-tracker-tournament-note' : undefined
              }
              title="Export These Hands In The PokerStars Format"
            >
              Export For Tracker
            </button>
          </div>
        </div>

        <div
          className="hh-filters arena-switch arena-ops-keys"
          role="group"
          aria-label="Hand History Game Mode"
        >
          {(['cash', 'tournament'] as const).map((mode) => (
            <button
              type="button"
              key={mode}
              className={`hh-filter-chip${gameMode === mode ? ' active' : ''}`}
              aria-pressed={gameMode === mode}
              onClick={() =>
                setSearchParams((current) => {
                  const next = new URLSearchParams(current);
                  next.set('gameMode', mode);
                  next.delete('hand');
                  next.delete('statsSession');
                  next.delete('statsMetric');
                  return next;
                })
              }
            >
              {mode === 'cash' ? 'Cash Games' : 'Tournaments'}
            </button>
          ))}
        </div>
        <div
          className="hh-filters hh-filters--loaded arena-switch"
          role="group"
          aria-label="Filter Loaded Hands"
        >
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`hh-filter-chip${filter === f.id ? ' active' : ''}`}
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
          {/* The arena scope chip. Unlike its neighbours it is a SERVER scope,
            so pressing it moves the route rather than a filter state: the
            record is refetched for the arena, and releasing it returns the
            cross-club record. Title Case, as every chip here is. */}
          <button
            type="button"
            className={`hh-filter-chip${arenaScoped ? ' active' : ''}`}
            aria-pressed={arenaScoped}
            onClick={() =>
              navigate(
                arenaScoped
                  ? `/hand-history?gameMode=${gameMode}`
                  : `/hand-history?${DIAMOND_HAND_HISTORY_PARAM}=${DIAMOND_HAND_HISTORY_VALUE}&gameMode=${gameMode}`,
                { replace: true }
              )
            }
          >
            Diamond Arena
          </button>
        </div>
      </section>

      {gameMode === 'tournament' && (
        <div
          className="hh-stats-drilldown arena-case arena-ops-case"
          role="status"
          id="hh-tracker-tournament-note"
        >
          Tournament CSV Exports Preserve Event IDs. Tracker Export Requires Original Entry And
          Level Metadata.
        </div>
      )}

      {showingForeignLink && (
        <div className="hh-stats-drilldown arena-case arena-ops-case" role="status">
          <span>
            That Hand Belongs To Another Player, So It Cannot Open Here. Ask Them To Send It With
            The Share Button, Which Opens Their Hand For Anyone.
          </span>
          <div className="hh-stats-drilldown__keys arena-switch arena-ops-primary">
            <button type="button" onClick={() => void askForShareLink()}>
              Ask For A Share Link
            </button>
            <button type="button" onClick={() => navigate('/hand-history', { replace: true })}>
              Show My Hands
            </button>
          </div>
        </div>
      )}

      {showingLinkedError && (
        <div className="hh-stats-drilldown arena-case arena-ops-case" role="alert">
          <span>
            Could Not Load The Linked Hand Right Now. This Looks Like A Network Or Service Issue,
            Not A Missing Hand.
          </span>
          <div className="hh-stats-drilldown__keys arena-switch arena-ops-primary">
            <button type="button" onClick={() => setLinkedRetry((n) => n + 1)}>
              Retry Linked Hand
            </button>
            <button type="button" onClick={() => navigate('/hand-history', { replace: true })}>
              Show My Hands
            </button>
          </div>
        </div>
      )}

      {cameFromPersonalAssistant && (
        <div
          className="hh-stats-drilldown arena-case arena-ops-case"
          role="navigation"
          aria-label="Personal Assistant Return"
        >
          <span>
            {cameFromPaHome && !linkedHandId && !returnLeakId
              ? 'Opened From Personal Assistant'
              : 'Opened From Personal Assistant Leak Finder'}
          </span>
          <div className="hh-stats-drilldown__keys arena-switch arena-ops-primary">
            <button type="button" onClick={returnToPersonalAssistant}>
              Return To Personal Assistant
            </button>
          </div>
        </div>
      )}

      {hasStatsDrilldown && (
        <div className="hh-stats-drilldown arena-case arena-ops-case" role="status">
          <span>
            Showing Stats Evidence
            {statsDrilldown.clubId ? ' · Selected Club' : ''}
            {statsDrilldown.variant ? ` · ${statsDrilldown.variant.toUpperCase()}` : ''}
            {statsDrilldown.position ? ` · ${statsDrilldown.position}` : ''}
            {statsDrilldown.bigBlind ? ` · ${statsDrilldown.bigBlind} BB` : ''}
            {statsDrilldown.statsMetric
              ? ` · ${titleCase(statsDrilldown.statsMetric.replace(/_/g, ' '))}`
              : ''}
            {statsDrilldown.statsSession ? ' · Exact Cash Session' : ''}
          </span>
          <div className="hh-stats-drilldown__keys arena-switch arena-ops-primary">
            <button type="button" onClick={() => navigate('/hand-history', { replace: true })}>
              Clear Evidence Filter
            </button>
          </div>
        </div>
      )}

      {cameFromStats && (
        <div
          className="hh-stats-drilldown arena-case arena-ops-case"
          role="navigation"
          aria-label="Stats Evidence Return"
        >
          <span>Opened From Player Stats</span>
          <div className="hh-stats-drilldown__keys arena-switch arena-ops-primary">
            <button type="button" onClick={() => navigate(-1)}>
              Back To Stats
            </button>
          </div>
        </div>
      )}

      {!loading && hands.length > 0 && !showingForeignLink && (
        <>
          <div
            className="hh-summary arena-case arena-ops-case"
            aria-label={`Across The ${hands.length} Hands Loaded`}
          >
            <div className="summary-stat arena-meter">
              <span className="stat-value">{hands.length}</span>
              <span className="stat-label">Hands</span>
            </div>
            <div className="summary-stat arena-meter positive">
              <span className="stat-value">{stats.wins}</span>
              <span className="stat-label">Won</span>
            </div>
            <div className="summary-stat arena-meter negative">
              <span className="stat-value">{stats.losses}</span>
              <span className="stat-label">Lost</span>
            </div>
            {assetTotals.map((total) => (
              <div
                key={total.asset}
                className={`summary-stat arena-meter ${total.net > 0 ? 'positive' : total.net < 0 ? 'negative' : ''}`}
              >
                <span className="stat-value">
                  {total.net > 0 ? '+' : ''}
                  {money(total.net, total.asset === 'diamonds' ? 0 : 2)}
                </span>
                <span className="stat-label">Net {historyAssetLabel(total.asset)}</span>
              </div>
            ))}
            <div className="summary-stat arena-meter">
              <span className="stat-value">{stats.vpipPct}%</span>
              <span className="stat-label">VPIP</span>
            </div>
            <div className="summary-stat arena-meter">
              <span className="stat-value">{biggestPotsByAsset}</span>
              <span className="stat-label">Biggest Pot</span>
            </div>
            <div className="hh-summary__keys arena-switch arena-ops-primary">
              <button
                type="button"
                className="export-btn"
                onClick={handleExport}
                aria-label="Export The Loaded Hands To CSV"
              >
                Export
              </button>
            </div>
          </div>
          {/* These figures cover the hands LOADED, not the account lifetime. */}
          <div className="hh-summary-scope">
            Across The {hands.length} Hands Loaded
            {hasMore ? ', Load More For A Fuller Picture' : ''}
          </div>
        </>
      )}

      {!loading && loadFailed && (
        <div className="hh-empty hh-empty--failed arena-case arena-ops-case">
          <p className="hh-empty__title">Could Not Load Your Hand History</p>
          <p className="hh-empty__body">This Is A Loading Problem, Not An Empty History.</p>
          <div className="hh-load-more arena-switch arena-ops-primary">
            <button type="button" className="load-more-btn" onClick={() => void loadFirstPage()}>
              Retry
            </button>
          </div>
        </div>
      )}

      {/* A link to someone else's hand opens on the note above and NOTHING else:
          listing the viewer's own hands under it is what made players think the
          link had opened the wrong person's history (2026-11-06). Show My Hands
          drops the link and brings the list back. */}
      {showingForeignLink ? null : (
        <div className="hands-list arena-case arena-ops-case" aria-busy={loading}>
          {loading ? (
            <PageSkeleton variant="list" />
          ) : loadFailed && hands.length === 0 ? null : hands.length === 0 ? (
            <div className="hh-empty">
              <span className="hh-empty__suits" aria-hidden="true">
                ♠♥♦♣
              </span>
              {/* SAY WHICH ONE NARROWED IT. A player who typed a search and is
                told to "choose another filter" looks at the chips, which are
                not what hid their hand. */}
              <p className="hh-empty__title">
                {rows.length === 0
                  ? 'No Hands Recorded Yet'
                  : search
                    ? 'No Loaded Hands Match That Search'
                    : variant || from || to
                      ? 'No Loaded Hands Match Those Dates Or That Game'
                      : 'No Loaded Hands Match This Filter'}
              </p>
              <p className="hh-empty__body">
                {rows.length === 0
                  ? 'Play Some Poker And Your Hand History Will Appear Here.'
                  : search
                    ? 'Load More Hands, Or Try A Different Hand Number, Opponent Or Tag.'
                    : 'Load More Hands Or Widen The Filter.'}
              </p>
            </div>
          ) : (
            hands.map((hand, index) => {
              const me = hand.replay.players.find((p) => p.userId === userId);
              const net = me?.net ?? 0;
              const amountPrecision = hand.arenaAsset === 'diamonds' ? 0 : 2;
              const expanded = expandedId === hand.id;
              const variant = gameTypeLabel(hand.replay.gameVariant) || hand.gameType;
              const runs = hand.replay.boards.length;
              /* Past the first hundred, a card that is off screen need not be
               laid out or painted. An EXPANDED card never defers - it holds
               the rundown the player is reading, and its height is nothing
               like the intrinsic guess. */
              const deferred = index >= DEFER_OFFSCREEN_AFTER && !expanded;
              return (
                <article
                  key={hand.id}
                  id={`hand-${hand.id}`}
                  className={`hand-card arena-ledger-row${expanded ? ' hand-card--expanded' : ''}${visible[hand.id] ? ' hand-card--in' : ''}${
                    hand.id === linkedHandId ? ' hand-card--linked' : ''
                  }${deferred ? ' hand-card--deferred' : ''}`}
                >
                  <button
                    type="button"
                    className="hand-card__summary"
                    aria-expanded={expanded}
                    onClick={() => setExpandedId(expanded ? null : hand.id)}
                  >
                    <div className="hand-header">
                      <span className="table-name">{hand.tableName || 'Table'}</span>
                      <span className="hand-num">#{hand.handNumber}</span>
                      <span className="hand-date">{formatDate(hand.timestamp)}</span>
                    </div>
                    <div className="hand-body">
                      <div className="pot-info">
                        <span className="pot-label">Pot</span>
                        <span className="pot-value">
                          {money(hand.replay.potTotal, amountPrecision)}
                        </span>
                      </div>
                      <div className="hand-tags">
                        <span className="hand-tag">
                          {titleCase(String(variant ?? '').replace(/_/g, ' '))}
                        </span>
                        {runs > 1 && (
                          <span className="hand-tag">
                            {hand.bombPot ? 'Bomb Pot' : runs >= 3 ? 'Run 3x' : 'Run 2x'}
                          </span>
                        )}
                        {hand.replay.hiLo && <span className="hand-tag">Hi-Lo</span>}
                        {!hand.wentToShowdown && (
                          <span className="hand-tag hand-tag--quiet">No Showdown</span>
                        )}
                      </div>
                      <div
                        className={`result-badge ${net > 0 ? 'win' : net < 0 ? 'loss' : 'flat'}`}
                      >
                        {signed(net, amountPrecision)}
                      </div>
                    </div>
                    <div className="hand-footer">
                      <span className="stakes">
                        {hand.blinds}
                        {hand.arenaAsset === 'diamonds' ? ' Diamonds' : ''}
                      </span>
                      <span className="players">{hand.players.length} Players</span>
                      <span className="hand-card__chevron" aria-hidden="true">
                        {expanded ? '▴' : '▾'}
                      </span>
                    </div>
                  </button>

                  {expanded && (
                    <div className="hand-card__detail" data-reward-layout={rewardLook.layout}>
                      {rewardLook.layout === 'arena-board' && (
                        <section className="hand-reward-board">
                          <h3>Board Reader</h3>
                          {hand.replay.boards.length ? (
                            hand.replay.boards.map((board, run) => (
                              <p key={run}>
                                Board {run + 1} ·{' '}
                                {board
                                  .map(
                                    (card) =>
                                      card.rank + { s: '♠', h: '♥', d: '♦', c: '♣' }[card.suit]
                                  )
                                  .join(' ') || 'No Community Cards'}
                              </p>
                            ))
                          ) : (
                            <p>No Community Cards Recorded</p>
                          )}
                        </section>
                      )}
                      {rewardLook.layout === 'arena-layout' && (
                        <aside className="hand-reward-review">
                          <h3>Hand Review</h3>
                          <p>
                            Compare Your Position, The Price Of The Call, And The Available Draws
                            Before Reviewing The Result.
                          </p>
                          <Link to="/bonuses">Open Your Private Study Notes</Link>
                        </aside>
                      )}
                      <HandDetailView
                        model={hand.replay}
                        currentUserId={heroId}
                        badge={variant}
                        viewerFacts={hand.heroFacts}
                      />
                      <HandFlagControl
                        handId={hand.id}
                        flag={flags.get(hand.id) ?? null}
                        flagKnown={flagsKnown}
                        onFiled={(handId, filed) =>
                          setFlags((prev) => {
                            const next = new Map(prev);
                            if (filed) next.set(handId, filed);
                            else next.delete(handId);
                            return next;
                          })
                        }
                      />
                      <HandNoteEditor
                        handId={hand.id}
                        note={notes.get(hand.id) ?? null}
                        noteKnown={notesKnown}
                        onSaved={(handId, saved) =>
                          setNotes((prev) => {
                            const next = new Map(prev);
                            if (saved) next.set(handId, saved);
                            else next.delete(handId);
                            return next;
                          })
                        }
                      />
                      <div className="hand-card__actions arena-switch arena-ops-keys arena-ops-primary">
                        <button
                          type="button"
                          className="replay-btn"
                          onClick={() => setDetailSelection({ scope: archiveScope, hand })}
                        >
                          Open Hand Detail
                        </button>
                        <button
                          type="button"
                          className="analyze-btn"
                          title="Analyze In Personal Assistant Leak Finder"
                          aria-label="Analyze Hand In Personal Assistant Leak Finder"
                          onClick={() => analyzeInPersonalAssistant(hand)}
                        >
                          Analyze
                        </button>
                        <button
                          type="button"
                          className="share-btn"
                          onClick={() => {
                            setShareTableId(hand.tableId ?? null);
                            setShareHand(
                              panelHandToShareable(hand, hand.tableName || 'Club Arena')
                            );
                          }}
                        >
                          Share
                        </button>
                        <button
                          type="button"
                          className="replay-btn"
                          onClick={() => setReplayId(hand.id)}
                        >
                          Replay
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })
          )}
        </div>
      )}

      {!loading && hasMore && rows.length > 0 && !showingForeignLink && (
        <div className="hh-load-more arena-switch arena-ops-primary">
          <button
            type="button"
            className="load-more-btn"
            onClick={() => void loadMore()}
            disabled={loadingMore || firstReading}
          >
            {loadingMore ? 'Loading' : 'Load More Hands'}
          </button>
        </div>
      )}

      {detailHand &&
        createPortal(
          <HandDetailModal
            isOpen
            onClose={() => setDetailSelection(null)}
            hands={[detailHand]}
            initialHandId={detailHand.id}
            heroId={userId ?? ''}
            /* PREVIOUS-HAND RABBIT HUNT (Dan 2026-11-01): the same purchase the
               table's replayer makes, for the hand on screen. Only where the
               record names its table - the engine keys a run-out by table. */
            onRabbitHunt={
              detailHand.tableId
                ? (handNumber) => buyReplayRabbitHunt(detailHand.tableId as string, handNumber)
                : undefined
            }
            onRabbitHuntReceipt={
              detailHand.tableId
                ? (handNumber) => readReplayRabbitReceipt(detailHand.tableId as string, handNumber)
                : undefined
            }
            rabbitUserId={userId}
            rabbitIsVIP={viewerIsVip}
            rabbitTableId={detailHand.tableId ?? null}
            onReplay={(hand) => {
              setDetailSelection(null);
              setReplayId(hand.id);
            }}
            onShare={(hand) => {
              try {
                setShareTableId(hand.tableId ?? null);
                setShareHand(panelHandToShareable(hand, hand.tableName || 'Club Arena'));
                setDetailSelection(null);
              } catch (error) {
                reportError(error, 'HandHistoryPage.shareHandFromDetail');
                toast.error('Could Not Build A Share Link For That Hand');
              }
            }}
            onAnalyze={(hand) => analyzeInPersonalAssistant(hand)}
          />,
          document.body
        )}

      {replayId &&
        createPortal(
          <div className="replay-modal-overlay" onClick={() => setReplayId(null)}>
            <div
              className="replay-modal-content"
              role="dialog"
              aria-modal="true"
              aria-label="Hand Replay"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="modal-close"
                aria-label="Close"
                onClick={() => setReplayId(null)}
              >
                ✕
              </button>
              <HandReplay handId={replayId} onClose={() => setReplayId(null)} />
            </div>
          </div>,
          document.body
        )}

      {shareHand && (
        <ShareHand
          isOpen
          onClose={() => setShareHand(null)}
          hand={shareHand}
          clubName="Club Arena"
          /* The archive shares a stored record: its id is the hand_history
             row, which is what Share As Video renders from. */
          handId={shareHand.id}
          inviteCode={shareInvite}
          shortUrl={shareShort.url}
          shortPending={shareShort.pending}
          onShared={shareShort.markSent}
        />
      )}
    </div>
  );
}
