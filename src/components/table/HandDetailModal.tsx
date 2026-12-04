/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  HAND DETAIL MODAL — the Previous Hand breakdown  #ClubArenaConsole
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Opened by tapping the Previous Hand card, or from a row of the Hand History
 * panel. Two tabs:
 *
 *   HAND SUMMARY — the boards, the pot breakdown, then one row per showdown
 *                  hand: who, position, the cards, the made hand with the five
 *                  that played lit, the share of each pot (and each half, on a
 *                  hi-lo hand), the net.
 *   HAND DETAIL  — the street-by-street rundown: position, player, action,
 *                  amount, the stack left after each action, the board as it
 *                  came, the running pot, then the showdown.
 *
 * Header carries date · stakes · hand number, REPLAY for THE HAND ON SCREEN
 * and the two ways to take it away with you. The bottom bar pages through the
 * table's recorded hands (newest at the right).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 2026-09-04 — ONE RECONSTRUCTION, ONE FETCH
 *
 * This file used to hold THREE reconstructions of the same hand: the Summary
 * tab's adapter (which admitted any winner to a block titled "Showdown" and
 * printed "Not Shown" for a player who had mucked), the Detail tab's
 * `buildReplay` (correct), and a "degraded" hand-rolled walk that summed
 * raise-TO levels as if they were chips added and over-counted every raised
 * pot. It also fetched the raw row again for a hand the service had already
 * built the model for.
 *
 * Both tabs now render `hand.replay` - the model `HandHistoryService` builds
 * once from the raw row - so there is nothing left in here that can disagree
 * with the panel, the archive or the jackpot rundown. The subject is pinned by
 * hand id, not by position: a new hand landing while the player reads does not
 * silently move them to its neighbour.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE CONSOLE (#ClubArenaConsole). The sheet was a rounded panel with a grey
 * header bar carrying three 32px square icon buttons, a pill tab strip, a
 * rounded card per showdown row, bordered board blocks, a boxed rake panel and
 * a rounded "Show What Would Have Come" button. The spade master is the frame
 * now: HAND DETAIL heads the glass, the table sits below it on the left and
 * the hand number prints unframed on the right. Every board, pot,
 * showdown row is a ROW on the black glass, and REPLAY /
 * CLOSE are the plates painted into the foot.
 *
 * WHAT DID NOT MOVE. The sheet's GEOMETRY is unchanged and is pinned by
 * tests/unit/handHistorySheets.test.tsx: three quarters of the height on a
 * phone, anchored to the bottom, so there is a backdrop left to tap, and the
 * safe-area inset paid at the top. So are drag-to-dismiss, the focus trap, the
 * tablist, the subject-by-id pinning, every copy control.
 */

import { copyToClipboard } from '../../lib/copyToClipboard';
import { hasShareSheet, shareLink } from '../../lib/share';
import React, { useMemo, useState, useEffect, useCallback, useRef } from 'react';
import type { HandRecord, HandHistoryLoadState } from './HandHistoryPanel';
import HandDetailView from '../handdetail/HandDetailView';
import LogThisHandControl from '../handdetail/LogThisHandControl';
import {
  checkSavedHandsBatch,
  getCachedSavedHand,
  isCanonicalUuid,
  subscribeSavedHandsUpdates,
  type SavedHandsBatchMap,
} from '../../services/SavedHandsService';
import RecordedPotAwards from '../handdetail/RecordedPotAwards';
import CardImage, { CardBack } from './CardImage';
import {
  replayRabbitOffer,
  RABBIT_HUNT_REPLAY_RETENTION_MS,
  RABBIT_HUNT_FELT_WINDOW_MS,
} from './replayRabbitOffer';
import { useRabbitHuntReveal } from './useRabbitHuntReveal';
import type { RabbitHuntRevealResult } from './RabbitHunt';
import { sortCardsByRank } from '../../lib/tableCardDisplay';
import { cardKey } from '../../utils/handEvaluator';
import type { ReplayModel, ReplayShowdownRow } from '../../utils/handReplay';
import './HandDetailModal.css';
import {
  blindLabel,
  gameTypeLabel,
  money,
  moneyForHand,
  potShareLabels,
  stamp,
} from '../../utils/handFormat';
import { handShareLink } from '../../lib/handHistoryLive';
import { useSenderInviteCode } from '../../hooks/useSenderInviteCode';
import { useSharedHandShortLink } from '../../hooks/useSharedHandShortLink';
import { previewFromShareable } from '../../services/SharedHandLinkService';
import { panelHandToShareable } from '../../lib/handHistoryAdapter';
import { encodeHand } from './ShareHand';
import { reportError } from '../../utils/errorReporter';
import {
  fetchReplayRabbitStatus,
  type ReplayRabbitStatus,
} from '../../services/rabbitHuntReplayStatus';
import {
  describeRabbitHuntCharge,
  fetchOwnedRunout,
  fetchRabbitHuntChargePreview,
  type OwnedRunout,
  type RabbitHuntChargePreview,
} from '../../services/rabbitHuntPricing';
import { SpadeConsole } from '../console/SpadeConsole';
import { useHandReviewDetails } from '../../hooks/useHandReviewDetails';
import { useVipIntroEligibility } from '../../hooks/useVipIntroEligibility';
import { NotedPlayerMark } from '../common/PlayerNoteMarker';
import { HandNotePlayers } from '../handdetail/HandNotePlayers';

export interface HandDetailModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Newest-first list of recorded hands (same array HandHistoryPanel gets). */
  hands: HandRecord[];
  heroId: string;
  /** The viewer's display name, the fallback when `heroId` is empty. */
  currentUserName?: string | null;
  /**
   * These hands were dealt at an anonymous table. The viewer's note post-its
   * are withheld, because a marker beside a seat would say who the seat is.
   */
  anonymousTable?: boolean;
  /** Where the list is in its fetch, so an empty modal can say why. */
  loadState?: HandHistoryLoadState;
  /**
   * Open AT this hand rather than at the newest. Set when the modal is opened
   * from a row of the Hand History panel.
   */
  initialHandId?: string | null;
  /** False for a spectator: the empty state says so instead of claiming the table has no hands. */
  viewerSeated?: boolean;
  /**
   * P5 2026-09-05: buy the rabbit hunt for the hand you are LOOKING AT, not
   * only the one the felt just offered. Charges and answers in one call, the
   * same path the felt tile uses. Absent (the share route, the lobby) the
   * block never renders - there is no table to ask.
   */
  onRabbitHunt?: (handNumber: number) => Promise<RabbitHuntRevealResult>;
  onRabbitHuntReceipt?: (handNumber: number) => Promise<RabbitHuntRevealResult | null>;
  /** The signed-in player; without one there is nobody to bill. */
  rabbitUserId?: string | null;
  /**
   * VIP ONLY (Dan 2026-11-01): rabbit hunting a PREVIOUS hand is a VIP
   * feature, enforced by the engine before any charge. This flag only
   * decides which control a non-VIP sees - the buy button while the felt
   * window is still open (the original everyone-may-buy purchase), the VIP
   * note after it - so the replayer never dangles a button the engine would
   * refuse. Supplied by TablePage from useVIPStatus.
   */
  rabbitIsVIP?: boolean;
  /**
   * The table the hand was dealt at, so the replayer can ask whether this
   * hand's run-out is actually on file (fn_rabbit_hunt_replay_status) before
   * offering a previous-hand purchase. Without it the block falls back to
   * offering the button and lets the engine answer.
   */
  rabbitTableId?: string | null;
  /** Open the full animated replay of THE HAND PASSED IN, not "the last hand". */
  onReplay?: (hand: HandRecord) => void;
  /** Open the share modal for THE HAND PASSED IN. */
  onShare?: (hand: HandRecord) => void;
  /** Open Personal Assistant Leak Finder analysis for THE HAND PASSED IN. */
  onAnalyze?: (hand: HandRecord) => void;
  /** Fetch the next canonical page when the reader reaches the oldest loaded hand. */
  onLoadOlder?: () => Promise<string | null>;
  hasOlderHands?: boolean;
  olderHandsLoading?: boolean;
  /** Lightning fast-folded deal still playing out on its physical host table. */
  pendingLightningDeal?: {
    handNumber: number;
    status: 'pending' | 'unavailable' | 'failed';
  } | null;
  /** Pool/table display name shown in the modal header (e.g. Lightning cluster title). */
  tableNameFallback?: string | null;
  /** Optional pre-hydrated saved-hands lookup map keyed by canonical Club Arena hand UUID. */
  savedHandsByHandId?: SavedHandsBatchMap;
}

/** How many face-down cards a muck shows - the variant's own holding size. */
function muckWidth(model: ReplayModel): number {
  const shown = model.players.find((p) => p.hole && p.hole.length > 0)?.hole?.length;
  if (shown) return shown;
  const v = String(model.gameVariant || '').toLowerCase();
  if (v.startsWith('plo6')) return 6;
  if (v.startsWith('plo5')) return 5;
  if (v.startsWith('plo') || v.startsWith('flo')) return 4;
  if (v.includes('pineapple')) return 3;
  return 2;
}

/**
 * Every board the hand ran, board 1 first. The runs share every card dealt
 * before the all-in; those are dimmed so the eye lands on where they diverge.
 */
function BoardsBlock({ model, isBomb }: { model: ReplayModel; isBomb: boolean }) {
  const boards = model.boards.filter((b) => b.length > 0);
  if (boards.length === 0) return null;
  const shortest = Math.min(...boards.map((b) => b.length));
  let shared = 0;
  while (
    boards.length > 1 &&
    shared < shortest &&
    boards.every((b) => cardKey(b[shared]) === cardKey(boards[0][shared]))
  ) {
    shared += 1;
  }
  const title =
    boards.length === 1
      ? 'Board'
      : isBomb
        ? 'Bomb Pot Boards'
        : boards.length >= 3
          ? 'Run It 3 Times'
          : 'Run It Twice';
  return (
    <section className="hdm-boards" aria-label={title}>
      <header className="hdm-section-head">
        <span>{title}</span>
        {boards.length > 1 && <span className="hdm-section-count">{boards.length} Boards</span>}
      </header>
      {boards.map((board, bi) => (
        <div className="hdm-board" key={bi}>
          {boards.length > 1 && (
            <span className="hdm-board__badge">
              {isBomb ? 'Board' : 'Run'} {bi + 1}
            </span>
          )}
          <span className="hdm-board__cards">
            {board.map((c, ci) => (
              <CardImage
                key={ci}
                card={c}
                size="xs"
                className={boards.length > 1 && ci < shared ? 'hdm-card--shared' : undefined}
              />
            ))}
          </span>
        </div>
      ))}
    </section>
  );
}

/**
 * THE HUNT YOU MISSED AT THE FELT (P5, 2026-09-05).
 *
 * The felt shows the Rabbit Hunt for 2250-2650ms; the engine holds the offer
 * for ninety seconds. This is the rest of that window, and it is the one
 * thing the 2026-09-05 competitive research found ClubWPT Gold doing that we
 * did not.
 *
 * The cards it buys go ONLY to the buyer, exactly as at the felt (Dan
 * 2026-08-25: "These should ONLY APPEAR TO THE PLAYER WHO CLICKED") - they
 * are rendered here, in this player's own modal, and are in no broadcast.
 * `useRabbitHuntReveal` is the same single-flight purchase the tile makes, so
 * a double tap cannot bill twice and an already-bought hand re-shows free.
 */
function RabbitHuntReplayBlock({
  hand,
  model,
  onRabbitHunt,
  onRabbitHuntReceipt,
  userId,
  isVIP = false,
  tableId,
}: {
  hand: HandRecord;
  model: ReplayModel;
  onRabbitHunt: (handNumber: number) => Promise<RabbitHuntRevealResult>;
  onRabbitHuntReceipt?: (handNumber: number) => Promise<RabbitHuntRevealResult | null>;
  userId: string | null | undefined;
  isVIP?: boolean;
  tableId?: string | null;
}) {
  const [offerNow, setOfferNow] = useState(Date.now);
  useEffect(() => {
    const refresh = () => setOfferNow(Date.now());
    const timer = setTimeout(
      refresh,
      Math.max(1, hand.timestamp + RABBIT_HUNT_REPLAY_RETENTION_MS - Date.now() + 1)
    );
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [hand.timestamp]);
  const offer = replayRabbitOffer(
    {
      handNumber: hand.handNumber,
      timestamp: hand.timestamp,
      boards: model.boards,
    },
    offerNow
  );
  const restore = useCallback(
    () => onRabbitHuntReceipt?.(hand.handNumber) ?? Promise.resolve(null),
    [onRabbitHuntReceipt, hand.handNumber]
  );
  const { reveal, isRevealing, isSlow, recoveryNeeded, hasRevealed, cards } = useRabbitHuntReveal({
    onReveal: (n) => onRabbitHunt(n ?? hand.handNumber),
    userId,
    onRestore: restore,
    disabled: !offer.show,
  });

  const withinFeltWindow = offerNow - hand.timestamp <= RABBIT_HUNT_FELT_WINDOW_MS;
  /* PAST THE FELT WINDOW, ASK WHETHER THE RUN-OUT IS ACTUALLY ON FILE
     (2026-11-02). Age alone said "buyable for a day"; the truth can be that
     previous-hand rabbit hunting is not live yet, that this hand was not
     saved, or that the caller was not dealt in. No card is returned. */
  const needsStatus =
    offer.show && !withinFeltWindow && !hasRevealed && !isRevealing && Boolean(tableId);
  const [replayStatus, setReplayStatus] = useState<ReplayRabbitStatus | null>(null);
  useEffect(() => {
    if (!needsStatus || !tableId) return;
    let cancelled = false;
    setReplayStatus(null);
    void fetchReplayRabbitStatus(tableId, hand.handNumber).then((s) => {
      if (!cancelled) setReplayStatus(s);
    });
    return () => {
      cancelled = true;
    };
  }, [needsStatus, tableId, hand.handNumber]);

  /* A RUN-OUT YOU BOUGHT IS YOURS TO KEEP (2026-11-02). The shared saved
     run-out is deleted after a day; the cards this player paid for and saw are
     kept for them alone (fn_rabbit_hunt_owned_runout) and re-show here, free,
     at any age. */
  const [owned, setOwned] = useState<OwnedRunout | null>(null);
  useEffect(() => {
    if (!tableId || hasRevealed) return;
    let cancelled = false;
    void fetchOwnedRunout(tableId, hand.handNumber).then((o) => {
      if (!cancelled) setOwned(o);
    });
    return () => {
      cancelled = true;
    };
  }, [tableId, hand.handNumber, hasRevealed]);

  /* THE PRICE BEFORE THE TAP (2026-11-02): what this reveal will use, read
     from fn_rabbit_hunt_charge_preview in the engine's own charge order. */
  const [price, setPrice] = useState<RabbitHuntChargePreview | null>(null);

  // Nothing left to sell (the board ran out) or a re-run - and nothing already
  // bought that we should keep showing. A hand past the one-day retention still
  // renders, to SAY the limit rather than silently drop the control.
  // (Decided here, returned after the last hook below.)
  const hidden = !offer.show && !offer.pastRetention && !hasRevealed && !isRevealing && !owned;

  // VIP ONLY past the felt window (Dan 2026-11-01). Inside the window the
  // newest hand is the original everyone-may-buy felt purchase; past it a
  // non-VIP gets the note, never a button the engine would refuse. A reveal
  // they already own re-shows above regardless - the engine answers an owned
  // hand free before the VIP gate.
  const settled = hasRevealed || isRevealing || Boolean(owned);
  const statusNote: string | null = settled
    ? null
    : offer.pastRetention
      ? 'Expired After 24 Hours'
      : withinFeltWindow || !needsStatus
        ? null
        : replayStatus === null
          ? 'Checking This Hand...'
          : replayStatus.status === 'unavailable'
            ? 'Previous Hand Rabbit Hunt Is Not Live Yet'
            : replayStatus.status === 'not_saved'
              ? 'This Hand Was Not Saved For Rabbit Hunt'
              : replayStatus.status === 'not_eligible'
                ? 'You Were Not Dealt Into This Hand'
                : replayStatus.status === 'expired'
                  ? 'Expired After 24 Hours'
                  : null;
  const vipNoteInsteadOfButton = !isVIP && !withinFeltWindow && !settled && !statusNote;
  // The first-month price beside the VIP note; no server answer, no price.
  const vipIntro = useVipIntroEligibility(vipNoteInsteadOfButton && !hidden);
  const showsButton = !settled && !statusNote && !vipNoteInsteadOfButton;
  const wantsPrice = showsButton && !hidden;
  useEffect(() => {
    if (!wantsPrice) return;
    let cancelled = false;
    void fetchRabbitHuntChargePreview().then((p) => {
      if (!cancelled) setPrice(p);
    });
    return () => {
      cancelled = true;
    };
  }, [wantsPrice]);
  if (hidden) return null;
  const priceLine = showsButton ? describeRabbitHuntCharge(price) : null;
  const shownCards = hasRevealed ? cards : (owned?.cards ?? []);
  const savedUntil =
    replayStatus?.status === 'saved' && !withinFeltWindow && !settled
      ? new Date(replayStatus.expiresAt).toLocaleString(undefined, {
          weekday: 'short',
          hour: 'numeric',
          minute: '2-digit',
        })
      : null;

  return (
    <section className="hdm-rabbit" aria-label="Rabbit Hunt">
      <header className="hdm-section-head">
        <span>Rabbit Hunt</span>
        {hasRevealed || owned ? null : (
          <span className="hdm-section-count">
            {offer.cardsUnseen} Card{offer.cardsUnseen === 1 ? '' : 's'} Unseen
          </span>
        )}
      </header>
      <div className="hdm-section-count">Hand {hand.handNumber.toLocaleString()} · Only You</div>
      {settled ? null : (
        <div className="hdm-section-count hdm-rabbit__limit">
          {savedUntil ? `Available Until ${savedUntil}` : 'VIP Access · 24 Hours'}
        </div>
      )}
      {hasRevealed || owned ? (
        <div className="hdm-board hdm-rabbit__cards">
          <span className="hdm-board__badge">Would Have Come</span>
          <span className="hdm-board__cards">
            {shownCards.map((c, i) => (
              <CardImage
                key={i}
                /* The reveal's rank is a plain string off the wire; the board
                   renderer wants the deck's own union. The server only ever
                   sends real ranks, and a bad one would render as a missing
                   image rather than throw, so this narrows rather than
                   validates. */
                card={c as unknown as Parameters<typeof CardImage>[0]['card']}
                size="xs"
                className="hdm-card--rabbit"
              />
            ))}
          </span>
        </div>
      ) : statusNote ? (
        <div className="hdm-section-count" role="status">
          {statusNote}
        </div>
      ) : vipNoteInsteadOfButton ? (
        <>
          <div className="hdm-section-count">Rabbit Hunting A Previous Hand Is A VIP Feature</div>
          {vipIntro.priceLine ? (
            <div className="hdm-section-count">VIP {vipIntro.priceLine}</div>
          ) : null}
        </>
      ) : (
        <>
          <button
            type="button"
            className="hdm-rabbit__btn"
            onClick={() => void reveal(hand.handNumber)}
            disabled={isRevealing}
            aria-busy={isRevealing}
          >
            {isRevealing
              ? isSlow
                ? 'Still Connecting...'
                : 'Revealing...'
              : recoveryNeeded
                ? 'Recover This Hand'
                : 'Show What Would Have Come'}
          </button>
          {priceLine ? (
            <div className="hdm-section-count hdm-rabbit__price" role="note">
              {priceLine}
            </div>
          ) : null}
        </>
      )}
      {owned && !hasRevealed ? (
        <div className="hdm-section-count hdm-rabbit__owned">
          You Bought This Run Out. It Stays In Your Hand History
        </div>
      ) : null}
    </section>
  );
}

function SummaryRow({
  row,
  isYou,
  muckCount,
  collected,
  arenaAsset,
  anonymousTable = false,
}: {
  arenaAsset?: ReplayModel['arenaAsset'];
  anonymousTable?: boolean;
  row: ReplayShowdownRow;
  isYou: boolean;
  muckCount: number;
  /** GROSS chips the pot paid this player for the whole hand, when known. */
  collected?: number;
}) {
  const money = moneyForHand({ arenaAsset });
  return (
    <div
      className={`hdm-sd${row.isWinner ? ' is-winner' : ''}${row.low ? ' is-low' : ''}${
        isYou ? ' is-you' : ''
      }`}
    >
      <div className="hdm-sd__who">
        <span className="hdm-sd__name">
          {!isYou && <NotedPlayerMark playerId={row.userId} anonymous={anonymousTable} />}
          {row.name}
          {row.low && <span className="hdm-tag hdm-tag--low">Low</span>}
          {row.holePrivate && <span className="hdm-tag hdm-tag--private">Yours, Not Shown</span>}
          {/* Dan 2026-10-25: a hand that called the river and lost - mucked and
              revealed from the record, or tabled by the engine since 10-26. */}
          {(row.calledMuck || row.calledRiver) && <span className="hdm-tag">Called</span>}
        </span>
        <span className="hdm-sd__pos">{row.position}</span>
      </div>
      <div className="hdm-sd__cards">
        {row.hole
          ? sortCardsByRank(row.hole).map((c, i) => (
              <CardImage
                key={i}
                card={c}
                size="sm"
                className={`${row.playing.includes(cardKey(c)) ? 'hdm-plays' : 'hdm-idle'}${
                  row.holePrivate ? ' hdm-private' : ''
                }`}
              />
            ))
          : Array.from({ length: muckCount }).map((_, i) => <CardBack key={i} size="sm" />)}
        <span className="hdm-sd__handname">{row.hole ? row.handName : 'Mucked'}</span>
      </div>
      <div className="hdm-sd__right">
        {/* Both figures, both labelled: the GROSS the pot paid (whole hand) and
            the share or net on this row. Showing one surface the gross and the
            other the net, unlabelled, is what made one hand read as two. */}
        {row.isWinner && row.boardIndex === 0 && !row.low && typeof collected === 'number' && (
          <span className="hdm-sd__collected">Collected {money(collected)}</span>
        )}
        <span
          className={`hdm-sd__net${
            row.net === null ? ' is-blank' : row.net > 0 ? ' is-up' : row.net < 0 ? ' is-down' : ''
          }`}
        >
          {row.net === null
            ? ''
            : `${row.net > 0 ? '+' : row.net < 0 ? '-' : ''}${money(Math.abs(row.net))}`}
        </span>
        {/* Both axes when the record has both (2026-09-13), see HandDetailView. */}
        <span className="hdm-sd__pot">
          {row.boardLabel && row.potSlices?.length
            ? `${row.boardLabel} · ${row.potLabel}`
            : row.boardLabel || row.potLabel}
        </span>
        {potShareLabels(row.potSlices, { arenaAsset }).map((label, index) => (
          <span className="hdm-sd__pot" key={index}>
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}

export function HandDetailModal({
  isOpen,
  onClose,
  hands,
  heroId,
  currentUserName,
  anonymousTable = false,
  loadState = 'ready',
  initialHandId = null,
  viewerSeated = true,
  onReplay,
  onShare,
  onAnalyze,
  onRabbitHunt,
  onRabbitHuntReceipt,
  rabbitUserId,
  rabbitIsVIP,
  rabbitTableId,
  onLoadOlder,
  hasOlderHands = false,
  olderHandsLoading = false,
  pendingLightningDeal = null,
  tableNameFallback = null,
  savedHandsByHandId,
}: HandDetailModalProps) {
  /* THE SUBJECT IS A HAND, NOT A POSITION. `hands` is newest-first and can be
     replaced while the modal is open (a hand finishing behind it). Holding an
     index meant the hand on screen silently became its newer neighbour. */
  const [subjectId, setSubjectId] = useState<string | null>(null);
  const [tab, setTab] = useState<'summary' | 'detail'>('summary');
  const navigationGeneration = useRef(0);

  /* Drag-to-dismiss for the mobile sheet: past 100px of downward travel the
     sheet closes, anything less springs back. */
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragStartY = useRef(0);

  const onGrabDown = useCallback((e: React.PointerEvent) => {
    dragStartY.current = e.clientY;
    setDragging(true);
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  }, []);
  const onGrabMove = useCallback(
    (e: React.PointerEvent) => {
      if (!dragging) return;
      const dy = e.clientY - dragStartY.current;
      if (dy > 0) setDragY(dy);
    },
    [dragging]
  );
  const onGrabUp = useCallback(() => {
    setDragging(false);
    if (dragY > 100) onClose();
    setDragY(0);
  }, [dragY, onClose]);

  // Each open starts on the requested hand (or the newest), on the Summary tab.
  useEffect(() => {
    navigationGeneration.current += 1;
    if (isOpen) {
      setSubjectId(initialHandId ?? null);
      setTab('summary');
      setDragY(0);
      setDragging(false);
    }
  }, [isOpen, initialHandId]);

  /* PIN THE NEWEST TOO (Phase 1). With live refresh a hand can land while the
     modal is open. "Newest" was resolved as index 0 on every render, so the
     reader was moved onto the new hand mid-read. Once the list has a newest
     hand, that hand becomes the subject by id; the navigator's total grows
     and the arrows still reach the new one. */
  useEffect(() => {
    if (isOpen && subjectId === null && hands.length > 0) {
      // Preserve a requested hand queued by the opening effect in this same commit.
      setSubjectId((current) => current ?? hands[0].id);
    }
  }, [isOpen, subjectId, hands]);

  const index = useMemo(() => {
    if (!hands.length) return 0;
    if (subjectId) {
      const i = hands.findIndex((h) => h.id === subjectId);
      if (i >= 0) return i;
    }
    return 0;
  }, [hands, subjectId]);
  const { hand, privateState, refresh } = useHandReviewDetails(hands[index], heroId, isOpen);

  const heroParticipated = Boolean(
    hand &&
    heroId &&
    heroId !== 'guest' &&
    ((Array.isArray(hand.players) && hand.players.some((p) => p?.id === heroId)) ||
      (Array.isArray(hand.replay?.players) &&
        hand.replay.players.some((p) => p?.userId === heroId)))
  );

  const propSavedHandId = useMemo(() => {
    if (!hand?.id || !savedHandsByHandId) return null;
    const direct = savedHandsByHandId[hand.id];
    if (direct?.id) return direct.id;
    const targetLower = hand.id.toLowerCase();
    const lowerDirect = savedHandsByHandId[targetLower];
    if (lowerDirect?.id) return lowerDirect.id;
    for (const [key, entry] of Object.entries(savedHandsByHandId)) {
      if (key.toLowerCase() === targetLower && entry?.id) {
        return entry.id;
      }
    }
    return null;
  }, [hand?.id, savedHandsByHandId]);

  const [hydratedSavedIds, setHydratedSavedIds] = useState<Record<string, string>>({});
  const hydratedSavedIdsRef = useRef<Record<string, string>>(hydratedSavedIds);
  hydratedSavedIdsRef.current = hydratedSavedIds;
  const checkedModalHandIdsRef = useRef<Set<string>>(new Set());
  const modalHydrationUserRef = useRef<string | null>(null);

  useEffect(() => {
    if (!heroId || heroId === 'guest') {
      modalHydrationUserRef.current = null;
      checkedModalHandIdsRef.current.clear();
      hydratedSavedIdsRef.current = {};
      setHydratedSavedIds({});
      return;
    }
    if (modalHydrationUserRef.current !== heroId) {
      modalHydrationUserRef.current = heroId;
      checkedModalHandIdsRef.current.clear();
      hydratedSavedIdsRef.current = {};
      setHydratedSavedIds({});
    }
    return subscribeSavedHandsUpdates((event) => {
      if (event.type === 'deleted') {
        if (event.userId && event.userId !== heroId) return;
        const targetLower = event.handId ? event.handId.toLowerCase() : null;
        const targetSavedId = event.savedHandId ?? null;
        setHydratedSavedIds((prev) => {
          let changed = false;
          const next: Record<string, string> = { ...prev };
          for (const [key, savedId] of Object.entries(prev)) {
            if (
              (targetLower !== null && key === targetLower) ||
              (targetSavedId !== null && savedId === targetSavedId)
            ) {
              delete next[key];
              changed = true;
            }
          }
          if (!changed) return prev;
          hydratedSavedIdsRef.current = next;
          return next;
        });
        return;
      }
      if (event.userId !== heroId) return;
      const lower = event.handId.toLowerCase();
      setHydratedSavedIds((prev) => {
        if (prev[lower] === event.entry.savedHandId) return prev;
        const next = { ...prev, [lower]: event.entry.savedHandId };
        hydratedSavedIdsRef.current = next;
        return next;
      });
    });
  }, [heroId]);

  useEffect(() => {
    if (!isOpen) {
      checkedModalHandIdsRef.current.clear();
      return;
    }
    if (!heroParticipated || !hand?.id || !isCanonicalUuid(hand.id)) return;
    const lowerId = hand.id.toLowerCase();
    if (
      propSavedHandId ||
      hydratedSavedIdsRef.current[lowerId] ||
      getCachedSavedHand(heroId, hand.id) ||
      checkedModalHandIdsRef.current.has(lowerId)
    ) {
      return;
    }
    const controller = new AbortController();
    let alive = true;
    void checkSavedHandsBatch([hand.id], {
      signal: controller.signal,
      userId: heroId,
    }).then((map) => {
      if (!alive) return;
      checkedModalHandIdsRef.current.add(lowerId);
      const matched =
        map[hand.id] ??
        map[lowerId] ??
        Object.entries(map).find(([k]) => k.toLowerCase() === lowerId)?.[1];
      if (!matched?.id) return;
      setHydratedSavedIds((prev) => {
        if (prev[lowerId] === matched.id) return prev;
        const next = { ...prev, [lowerId]: matched.id };
        hydratedSavedIdsRef.current = next;
        return next;
      });
    });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [isOpen, heroParticipated, hand?.id, heroId, propSavedHandId]);
  /* The sender's Share & Invite code, fetched while the hand is open so the
     Link tap can hand the phone's share sheet a finished link at once. */
  const senderInvite = useSenderInviteCode(hand?.tableId, heroId, isOpen);
  /* The payload this hand is shared as, and the facts a link preview draws:
     built once per hand, for the long link and the short one alike. */
  const shareSource = useMemo(() => {
    if (!hand) return null;
    try {
      const shareable = panelHandToShareable(hand, hand.tableName || 'Club Arena');
      return { encoded: encodeHand(shareable), preview: previewFromShareable(shareable) };
    } catch (error) {
      reportError(error, 'HandDetailModal.shareSource');
      return null;
    }
  }, [hand]);
  /* SHORT LINKS (2026-11-06): the sender's token for this hand, reserved while
     it is open, so Link sends smarter.poker/.../h/<token> at once. Until it
     answers, or if it fails, Link sends the long link, which always works. */
  const shortLink = useSharedHandShortLink(
    shareSource?.encoded ?? null,
    senderInvite,
    shareSource?.preview ?? null,
    isOpen && !!heroId
  );
  const [shareStatus, setShareStatus] = useState<'stopped' | 'failed' | null>(null);
  useEffect(() => setShareStatus(null), [hand?.id]);
  const total = hands.length;
  const displayPos = total - index;

  const goTo = (i: number) => {
    const clamped = Math.max(0, Math.min(total - 1, i));
    const target = hands[clamped];
    if (target) setSubjectId(target.id);
  };

  const goOlder = async () => {
    if (index < total - 1) {
      goTo(index + 1);
      return;
    }
    if (!onLoadOlder || !hasOlderHands || olderHandsLoading) return;
    const generation = navigationGeneration.current;
    const subject = hands[index]?.id;
    const nextId = await onLoadOlder();
    if (generation === navigationGeneration.current && nextId) {
      setSubjectId((current) => (current === subject ? nextId : current));
    }
  };

  const panelRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusTo = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  /**
   * DIALOG SEMANTICS: Escape, focus in, focus back out. Keyed on `isOpen`
   * only - `onClose` is an inline arrow at the call site, and having it in
   * the deps re-ran this on every parent render, stealing focus back to the
   * opener while the dialog was still open.
   */
  useEffect(() => {
    if (!isOpen) return;
    restoreFocusTo.current = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    const FOCUSABLE =
      'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      /* TAB STAYED INSIDE ONLY BY LUCK. Focus went in on open and came back on
         close, which is two thirds of a dialog; the third is that Tab cannot
         leave. `aria-modal` tells a screen reader the rest of the page is
         inert and the BROWSER does not care - Tab walked out of the modal into
         the page behind it, where the reader is then somewhere it was just
         told does not exist. */
      if (e.key !== 'Tab' || !panelRef.current) return;
      const focusable = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!panelRef.current.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      restoreFocusTo.current?.focus?.();
    };
  }, [isOpen]);

  /* THE PANEL THAT IS ON SCREEN IS THE ONE THAT HOLDS FOCUS (2026-10-04 review
     pass). The modal renders one of two panels - the empty/loading one, or the
     hand - and only the second carried `panelRef`. Opened before the history
     had loaded (the ordinary case: the first tap of a session), the effect
     above focused nothing, and the Tab trap returned at `!panelRef.current`,
     so Tab walked the live table behind a dialog that claims to be modal.
     When the hands then arrived the hand panel MOUNTED, but that effect is
     keyed on `isOpen` and did not run again, so focus was never moved in.
     Both panels carry the ref now, and whichever one mounts takes focus unless
     focus is already inside it. */
  const hasHand = hands.length > 0;
  useEffect(() => {
    if (!isOpen) return;
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) panel.focus();
  }, [isOpen, hasHand]);

  const summaryTabRef = useRef<HTMLButtonElement | null>(null);
  const detailTabRef = useRef<HTMLButtonElement | null>(null);
  /** Left/Right/Home/End across the two tabs, the way a tablist behaves. */
  const onTabsKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    /* Focus follows selection. Selecting alone left focus on a tab that had
       just become `tabIndex={-1}`: the next Tab press then left from an
       element that is no longer in the tab order. */
    if (e.key === 'ArrowLeft' || e.key === 'Home') {
      e.preventDefault();
      setTab('summary');
      summaryTabRef.current?.focus();
    } else if (e.key === 'ArrowRight' || e.key === 'End') {
      e.preventDefault();
      setTab('detail');
      detailTabRef.current?.focus();
    }
  };

  /**
   * COPY HAND NUMBER / COPY LINK (Phase 1, 2026-09-05). Every dispute and every
   * chat about a hand starts with its number; the link opens the archive on
   * this hand for anyone who was in it. A transient "Copied" on the button
   * itself, so the modal needs no toast layer of its own.
   */
  const [copied, setCopied] = useState<'number' | 'link' | 'sent' | null>(null);
  /*
   * SHARED HAND LINKS OPEN THE SENDER'S HAND (2026-11-06). This button used to
   * copy the archive deep link (`/hand-history?hand=<id>`). A player pastes it
   * to a friend, and the friend - who was not dealt into the hand, so RLS
   * gives him nothing - lands on HIS OWN hand history. The copied link is now
   * the self-contained replay the Share sheet sends, built from the same
   * record, so it opens this hand for anyone. If the record cannot be encoded
   * the copy is refused rather than quietly handing out the archive link.
   */
  const sendableHandLink = (h: HandRecord): string | null => {
    if (h.id === hand?.id && shortLink.url) return shortLink.url;
    try {
      const encoded =
        h.id === hand?.id && shareSource
          ? shareSource.encoded
          : encodeHand(panelHandToShareable(h, h.tableName || 'Club Arena'));
      return handShareLink(encoded, undefined, senderInvite);
    } catch (error) {
      reportError(error, 'HandDetailModal.sendableHandLink');
      return null;
    }
  };
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyText = useCallback(async (kind: 'number' | 'link', text: string): Promise<boolean> => {
    // Falls back to a selection copy when the Clipboard API is present but
    // refused (an in-app webview, an embedded browser pane).
    const ok = await copyToClipboard(text);
    setCopied(ok ? kind : null);
    if (ok) {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => setCopied(null), 1600);
    }
    return ok;
  }, []);
  useEffect(
    () => () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    },
    []
  );
  /*
   * ONE TAP FROM LINK TO MESSAGES (2026-11-06). On a phone the Link button
   * opens the system share sheet with the finished link, so sending a hand is
   * one tap instead of copy, switch apps, paste. Everywhere else (a desktop,
   * or a phone browser with no share sheet) it copies, as before. Dismissing
   * the sheet is a choice, not a failure: nothing is copied behind it. Any
   * other refusal falls back to the copy so the tap is never lost.
   */
  const sendLink = useCallback(
    async (h: HandRecord, link: string): Promise<boolean> => {
      const phone =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(pointer: coarse)').matches;
      if (phone && hasShareSheet()) {
        const outcome = await shareLink({
          source: 'HandDetailModal.sendLink',
          title: h.handNumber ? `Hand #${h.handNumber}` : 'Poker Hand',
          url: link,
        });
        if (outcome === 'cancelled') return false;
        if (outcome === 'failed') {
          setCopied(null);
          return false;
        }
        setCopied(outcome === 'shared' ? 'sent' : 'link');
        if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = setTimeout(() => setCopied(null), 1600);
        return true;
      }
      return copyText('link', link);
    },
    [copyText]
  );

  const sheetStyle: React.CSSProperties | undefined = dragY
    ? {
        transform: `translateY(${dragY}px)`,
        transition: dragging ? 'none' : 'transform 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
      }
    : undefined;

  /* THE TOP OF THE SHEET. It is the drag affordance and, more to the point,
     the strip that pays the safe-area inset so the crest never lands under
     the phone's clock - pinned by tests/unit/handHistorySheets.test.tsx in
     both places it can vanish. */
  const headerStrip = (
    <div
      className="hdm-header"
      aria-hidden="true"
      onPointerDown={onGrabDown}
      onPointerMove={onGrabMove}
      onPointerUp={onGrabUp}
      onPointerCancel={onGrabUp}
    >
      <span className="hdm-grab" />
    </div>
  );

  if (!isOpen) return null;

  const pendingDealStatusText =
    pendingLightningDeal?.status === 'unavailable'
      ? 'Hand Settled · History Unavailable'
      : pendingLightningDeal?.status === 'failed'
        ? 'Hand History Unavailable'
        : 'Awaiting Final Result';
  const showPendingDeal =
    !!pendingLightningDeal && !hands.some((h) => h.handNumber === pendingLightningDeal.handNumber);

  /* Dan 2026-08-21: this used to `return null` with no hand to show, so a tap
     before the history loaded was indistinguishable from a dead button. Open
     the panel and say why it is empty - and say WHICH why. */
  if (!hand) {
    const awaitingHistory = loadState === 'idle' || loadState === 'loading';
    return (
      <div className="hdm-overlay" onClick={onClose}>
        <div
          className="hdm-panel"
          role="dialog"
          aria-modal="true"
          aria-label="Hand Detail"
          aria-busy={awaitingHistory}
          tabIndex={-1}
          ref={panelRef}
          style={sheetStyle}
          onClick={(e) => e.stopPropagation()}
        >
          {headerStrip}
          <SpadeConsole
            onClose={onClose}
            as="div"
            className="hdm-console"
            eyebrow={tableNameFallback || 'This Table'}
            title="Hand Detail"
            pill={
              showPendingDeal && pendingLightningDeal
                ? `#${pendingLightningDeal.handNumber}`
                : undefined
            }
            pillInk="blue"
            foot="foot"
          >
            <div className="hdm-empty" role={showPendingDeal ? 'status' : undefined}>
              {awaitingHistory
                ? 'Loading The Hands For This Table'
                : showPendingDeal && pendingLightningDeal
                  ? `Hand #${pendingLightningDeal.handNumber} · ${pendingDealStatusText}`
                  : loadState === 'failed'
                    ? 'Could Not Load The Hands For This Table. Close And Try Again.'
                    : viewerSeated
                      ? 'No Completed Hands For You At This Table Yet. Play A Hand To The End And It Will Appear Here.'
                      : 'You Are Watching. Hands Are Recorded For The Players Dealt Into Them. Take A Seat And Yours Will Appear Here.'}
            </div>
            <button type="button" className="hdm-word-btn" aria-label="Close" onClick={onClose}>
              Close
            </button>
          </SpadeConsole>
        </div>
      </div>
    );
  }

  const model = hand.replay;
  const money = moneyForHand(model);
  const isYou = (userId: string, name: string) => {
    if (heroId && userId) return userId === heroId;
    return !!currentUserName && name.toLowerCase() === currentUserName.toLowerCase();
  };
  const muckCount = muckWidth(model);
  const gameVariant = gameTypeLabel(model.gameVariant) || hand.gameType;
  const variant = hand.tournamentId ? `Tournament · ${gameVariant}` : gameVariant;
  const isBomb = !!hand.bombPot || (!!hand.bombBoards?.length && !hand.ritBoards?.length);
  const showdownRows = model.showdown;
  const takenBy = hand.winners.map((w) => w.playerName).join(', ');
  const collectedBy = new Map(hand.winners.map((w) => [w.playerId, w.amount]));

  return (
    <div className="hdm-overlay" onClick={onClose}>
      <div
        className="hdm-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Hand Detail"
        tabIndex={-1}
        ref={panelRef}
        style={sheetStyle}
        onClick={(e) => e.stopPropagation()}
      >
        {headerStrip}
        <SpadeConsole
          onClose={onClose}
          as="div"
          className="hdm-console"
          subtitle={tableNameFallback || hand.tableName || 'This Table'}
          title="Hand Detail"
          /* Printed beside the game name, without a separate number frame. */
          pill={`#${hand.handNumber}`}
          pillInk="blue"
          foot="foot"
        >
          <div className="hdm-subheader">
            <span>{stamp(model.playedAt) || new Date(hand.timestamp).toLocaleString()}</span>
            <span>
              {blindLabel(model.smallBlind)} / {blindLabel(model.bigBlind)}
              {variant ? <em className="hdm-variant">{variant}</em> : null}
            </span>
          </div>
          {showPendingDeal && pendingLightningDeal && (
            <div className="hdm-pending-deal" role="status">
              <span>Hand #{pendingLightningDeal.handNumber}</span>
              <span>{pendingDealStatusText}</span>
            </div>
          )}

          <div
            className="hdm-body"
            id="hdm-panel-body"
            role="tabpanel"
            aria-labelledby={tab === 'summary' ? 'hdm-tab-summary' : 'hdm-tab-detail'}
            tabIndex={0}
          >
            {(() => {
              const me = model.players.find((p) => p.userId === heroId);
              if (!me) return null;
              const cards = me.hole?.length ? me.hole : me.privateHole;
              const folded = hand.streets.some((street) =>
                street.actions.some(
                  (action) => action.playerId === heroId && action.action === 'fold'
                )
              );
              return (
                <section className="hdm-yours" aria-label="Your Cards">
                  <header className="hdm-section-head">
                    <span>Your Cards</span>
                    <span className="hdm-section-count">
                      {me.hole?.length ? 'Shown' : folded ? 'Folded, Not Shown' : 'Not Shown'}
                    </span>
                  </header>
                  <div className="hdm-sd is-you">
                    <div className="hdm-sd__who">
                      <span className="hdm-sd__name">{me.username}</span>
                      <span className="hdm-sd__pos">{me.position}</span>
                    </div>
                    <div className="hdm-sd__cards">
                      {sortCardsByRank(cards ?? []).map((card, i) => (
                        <CardImage
                          key={i}
                          card={card}
                          size="sm"
                          className={me.hole?.length ? undefined : 'hdm-private'}
                        />
                      ))}
                    </div>
                    <div className="hdm-sd__right">
                      {me.won > 0 && (
                        <span className="hdm-sd__collected">Collected {money(me.won)}</span>
                      )}
                      <span
                        className={`hdm-sd__net${me.net < 0 ? ' is-down' : me.net > 0 ? ' is-up' : ''}`}
                      >
                        {`${me.net > 0 ? '+' : me.net < 0 ? '-' : ''}${money(Math.abs(me.net))}`}
                      </span>
                    </div>
                  </div>
                  {!cards?.length && (
                    <div className="hdm-empty hdm-empty--inline" role="status">
                      {privateState === 'loading'
                        ? 'Loading Your Cards'
                        : privateState === 'failed'
                          ? 'Could Not Load Your Cards'
                          : 'No Cards Available In This Record'}
                      <button
                        type="button"
                        className="hdm-word-btn"
                        disabled={privateState === 'loading'}
                        onClick={refresh}
                      >
                        Refresh Your Cards
                      </button>
                    </div>
                  )}
                </section>
              );
            })()}
            <section className="hdm-result" aria-label="Hand Result">
              <div className="hdm-potline hdm-potline--top">
                <span className="hdm-potline__label">Pot</span>
                <span className="hdm-potline__pots">
                  {model.pots.map((p, i) => (
                    <span key={`${i}-${p.label}`}>
                      {p.label} {money(p.amount)}
                    </span>
                  ))}
                </span>
              </div>
              {showdownRows.length === 0 && (
                <p className="hdm-result__winner">
                  No Showdown{takenBy ? ` · Pot Taken By ${takenBy}` : ''}
                </p>
              )}
              {tab === 'summary' && <RecordedPotAwards model={model} variant="summary" />}
            </section>
            {tab === 'detail' ? (
              <HandDetailView
                model={model}
                currentUserId={heroId}
                currentUserName={currentUserName}
                badge={variant}
                viewerFacts={hand.heroFacts}
                anonymousTable={anonymousTable}
              />
            ) : (
              <>
                <BoardsBlock model={model} isBomb={isBomb} />

                {onRabbitHunt ? (
                  <RabbitHuntReplayBlock
                    key={hand.id}
                    hand={hand}
                    model={model}
                    onRabbitHunt={onRabbitHunt}
                    onRabbitHuntReceipt={onRabbitHuntReceipt}
                    userId={rabbitUserId}
                    isVIP={rabbitIsVIP}
                    tableId={rabbitTableId ?? hand.tableId ?? null}
                  />
                ) : null}

                {showdownRows.length > 0 && (
                  <section className="hdm-showdown" aria-label="Showdown">
                    <header className="hdm-section-head">
                      <span>Showdown</span>
                      {model.hiLo && <span className="hdm-section-count">High And Low</span>}
                    </header>
                    {showdownRows.map((row) => (
                      <SummaryRow
                        arenaAsset={model.arenaAsset}
                        key={row.key}
                        row={row}
                        isYou={isYou(row.userId, row.name)}
                        /* The table said so live, or the record says so
                           itself (a hand reviewed away from its table). */
                        anonymousTable={anonymousTable || model.anonymousTable === true}
                        muckCount={muckCount}
                        collected={collectedBy.get(row.userId)}
                      />
                    ))}
                  </section>
                )}

                {/* Note This Player (2026-12-03). The Detail tab's rundown
                    carries the same section, so each tab has it once. */}
                <HandNotePlayers
                  model={model}
                  variant="summary"
                  anonymousTable={anonymousTable || model.anonymousTable === true}
                />
              </>
            )}
          </div>

          <div className="hdm-nav">
            <button
              type="button"
              className="hdm-nav__arrow"
              disabled={olderHandsLoading || (index >= total - 1 && !hasOlderHands)}
              aria-label={index >= total - 1 && hasOlderHands ? 'Load Older Hands' : 'Older Hand'}
              aria-busy={olderHandsLoading}
              onClick={() => void goOlder()}
            >
              <svg
                viewBox="0 0 24 24"
                width="20"
                height="20"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M15 18l-6-6 6-6" />
              </svg>
            </button>
            <div className="hdm-nav__track">
              <span className="hdm-nav__label" aria-live="polite">
                {olderHandsLoading
                  ? 'Loading'
                  : `${displayPos.toLocaleString()}/${total.toLocaleString()}${hasOlderHands ? '+' : ''}`}
              </span>
              {/* The only thing drawn on this sheet: a position control the
                  master paints nowhere, cut down to an engraved track and a
                  square lit handle. Fifty hands is fifty taps without it. */}
              <input
                type="range"
                min={1}
                max={Math.max(1, total)}
                value={displayPos}
                onChange={(e) => goTo(total - Number(e.target.value))}
                aria-label="Hand Position"
                aria-valuetext={`Hand ${displayPos.toLocaleString()} Of ${total.toLocaleString()}`}
              />
            </div>
            <button
              type="button"
              className="hdm-nav__arrow"
              disabled={index <= 0}
              aria-label="Newer Hand"
              onClick={() => goTo(index - 1)}
            >
              <svg
                viewBox="0 0 24 24"
                width="20"
                height="20"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M9 18l6-6-6-6" />
              </svg>
            </button>
          </div>

          <div
            className="hdm-tabs"
            role="tablist"
            aria-label="Hand Detail View"
            onKeyDown={onTabsKeyDown}
          >
            <button
              type="button"
              role="tab"
              id="hdm-tab-summary"
              ref={summaryTabRef}
              aria-selected={tab === 'summary'}
              aria-controls="hdm-panel-body"
              tabIndex={tab === 'summary' ? 0 : -1}
              className={`hdm-tab${tab === 'summary' ? ' hdm-tab--active' : ''}`}
              onClick={() => setTab('summary')}
            >
              Hand Summary
            </button>
            <button
              type="button"
              role="tab"
              id="hdm-tab-detail"
              ref={detailTabRef}
              aria-selected={tab === 'detail'}
              aria-controls="hdm-panel-body"
              tabIndex={tab === 'detail' ? 0 : -1}
              className={`hdm-tab${tab === 'detail' ? ' hdm-tab--active' : ''}`}
              onClick={() => setTab('detail')}
            >
              Hand Detail
            </button>
          </div>
          <div className="hdm-actions" aria-label="Hand Actions">
            <button type="button" onClick={onClose} aria-label="Close">
              Close
            </button>
            <button
              type="button"
              aria-label="Copy Link To This Hand"
              onClick={() => {
                setShareStatus(null);
                void (async () => {
                  // A short link still being made is waited for, never
                  // replaced by the long one (Dan 2026-11-18).
                  const made = shortLink.pending ? await shortLink.ready() : shortLink.url;
                  const link = made ?? sendableHandLink(hand);
                  if (!link) return;
                  // Counted as sent only once the sheet sent it or the copy
                  // happened; a dismissed sheet or a refused copy sends nothing.
                  const sent = await sendLink(hand, link);
                  if (sent && made) shortLink.markSent();
                })();
              }}
            >
              {copied === 'link' ? 'Copied' : copied === 'sent' ? 'Sent' : 'Link'}
            </button>
            <button
              type="button"
              aria-label="Share Hand"
              disabled={!onShare}
              onClick={() => onShare?.(hand)}
            >
              Share
            </button>
            <button
              type="button"
              aria-label="Video Replay"
              title="Video Replay"
              disabled={!onReplay}
              onClick={() => onReplay?.(hand)}
            >
              Replay
            </button>
            {onAnalyze && (
              <button
                type="button"
                className="hdm-actions__analyze"
                aria-label="Analyze Hand In Personal Assistant Leak Finder"
                title="Analyze In Personal Assistant Leak Finder"
                onClick={() => onAnalyze(hand)}
              >
                Analyze
              </button>
            )}
          </div>
          {heroParticipated && (
            <LogThisHandControl
              handId={hand.id}
              accountId={heroId}
              initialSavedHandId={
                propSavedHandId ??
                hydratedSavedIds[hand.id.toLowerCase()] ??
                getCachedSavedHand(heroId, hand.id)?.savedHandId ??
                null
              }
            />
          )}
          {/* The sender's own view of a hand they sent: how many people opened
              it, and the way to take it back. A stopped link opens nothing;
              the next Link or Share makes a new one. */}
          {(shareStatus || (shortLink.sent && shortLink.token)) && (
            <div className="hdm-share-status" role="status">
              {shareStatus === 'stopped' ? (
                <span>Sharing Stopped. The Old Link No Longer Opens This Hand.</span>
              ) : shareStatus === 'failed' ? (
                <span>Could Not Stop Sharing. Try Again.</span>
              ) : (
                <>
                  <span>
                    Shared &middot; {shortLink.views.toLocaleString()}{' '}
                    {shortLink.views === 1 ? 'View' : 'Views'}
                  </span>
                  <button
                    type="button"
                    className="hdm-share-status__stop"
                    onClick={() => {
                      void shortLink
                        .revoke()
                        .then((ok) => setShareStatus(ok ? 'stopped' : 'failed'));
                    }}
                  >
                    Stop Sharing
                  </button>
                </>
              )}
            </div>
          )}
        </SpadeConsole>
      </div>
    </div>
  );
}

export default HandDetailModal;
