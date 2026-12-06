import { usePlayerPreference } from '../../hooks/usePlayerPreference';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CLUB ARENA — Hand History Panel  #ClubArenaConsole
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The slide-out record of the hands played AT THIS TABLE, newest first. One row
 * per hand; an expanded row is the full rundown.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 2026-09-04 — ONE RECONSTRUCTION (Dan: "the previous hand functionality is
 * completely broken, unorganized, doesn't display the correct data, doesn't
 * display the correct hands. Needs a full audit, enhancement and upgrade.")
 *
 * This panel used to walk the action log itself: its own street list, its own
 * showdown roster, its own "who won" logic, its own export text - a FOURTH
 * reconstruction of the hand beside `buildReplay`, the modal's Summary
 * adapter and the modal's degraded walk, each wrong in a different place. It
 * now renders `hand.replay`, the model `HandHistoryService` builds ONCE from the
 * raw row, through the same `HandDetailView` the Previous Hand modal and the
 * jackpot rundown use. There is nothing here that can disagree with them.
 *
 * What the record carries that the old walk could not show:
 *   - the viewer's own cards on hands they folded or mucked (private, marked);
 *   - the low half of a PLO8 / FLO8 pot, as its own row;
 *   - who won each run of a run-it-twice, with the hand on THAT run;
 *   - the stack after every action, when the rebuild reconciles;
 *
 * The stats strip says what it counts: the last N hands loaded for this table,
 * not "the session".
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE CONSOLE (#ClubArenaConsole). The sheet was a rounded dark drawer with a
 * grey header bar, two square icon buttons, a five-up grid of stat tiles, a
 * filled rounded search well, a card per hand and two rounded buttons inside
 * every expanded one. The spade master is the frame now: THIS TABLE is the
 * eyebrow, HAND HISTORY is engraved in the header well, the viewer's net for
 * these hands sits in the well's painted pill slot, every stat and every hand
 * is a ROW on the black glass, and EXPORT / CLOSE are the plates painted into
 * the foot.
 *
 * WHAT DID NOT MOVE. The sheet's GEOMETRY is unchanged and is pinned by
 * tests/unit/handHistorySheets.test.tsx: a right-hand drawer on desktop, a
 * 75dvh sheet anchored to the bottom on a phone, a backdrop under it, and the
 * safe-area inset paid at the top so nothing lands under the clock. So are the
 * focus trap, the search predicate, the note and flag loads, the stagger and
 * the export text.
 */

import { useState, useEffect, memo, useCallback, useMemo, useRef } from 'react';
import HandDetailView from '../handdetail/HandDetailView';
import HandNoteEditor from '../handdetail/HandNoteEditor';
import HandFlagControl from '../handdetail/HandFlagControl';
import LogThisHandControl from '../handdetail/LogThisHandControl';
import type { ReplayModel } from '../../utils/handReplay';
import type { HeroHandFacts } from '../../services/HandHistoryService';
import { gameTypeLabel, money, stamp } from '../../utils/handFormat';
import { handNotesService, type HandNote } from '../../services/HandNotesService';
import { handFlagService, type HandFlag } from '../../services/HandFlagService';
import {
  checkSavedHandsBatch,
  isCanonicalUuid,
  subscribeSavedHandsUpdates,
  type SavedHandsBatchMap,
} from '../../services/SavedHandsService';
import { filterBySubjects, handSearchSubject } from '../../lib/handSearch';
import { formatTableChips } from '../../utils/format';
import { SpadeConsole } from '../console/SpadeConsole';
import './HandHistoryPanel.css';
import { downloadBlob } from '../../utils/downloadCsv';

export interface HandHistoryAction {
  playerName: string;
  playerId: string;
  /**
   * Every verb the engine writes. `sb`/`bb`/`ante`/`straddle`/`post` are the
   * forced money that opens a hand; `return` is an uncalled bet handed BACK
   * (its amount comes OUT of the pot).
   */
  action:
    | 'fold'
    | 'check'
    | 'call'
    | 'bet'
    | 'raise'
    | 'allin'
    | 'discard'
    | 'sb'
    | 'bb'
    | 'ante'
    | 'straddle'
    | 'post'
    | 'return';
  amount?: number;
  /** The card this player threw, canonical code, only ever the VIEWER'S OWN. */
  discardedCard?: string;
}

export interface HandHistoryStreet {
  name: 'preflop' | 'pineapple_discard' | 'flop' | 'turn' | 'river';
  cards?: string[];
  actions: HandHistoryAction[];
  pot: number;
}

/**
 * The panel's view of a hand. The per-street / per-player fields are the
 * legacy flat shape the share link is built from; `replay` is what is drawn.
 */
export interface HandRecord {
  arenaAsset?: 'chips' | 'diamonds';
  tournamentId?: string | null;
  id: string;
  handNumber: number;
  timestamp: number;
  /** Seats at the table this was dealt at, when the table row still exists. */
  tableMaxSeats?: number | null;
  gameType: string;
  blinds: string;
  players: Array<{
    id: string;
    name: string;
    seat: number;
    stack: number;
    position: string;
    /** Showdown-revealed holdings only: what the table saw. */
    holeCards?: string[];
    /** The viewer's own cards on a hand they did not show. Viewer's row only. */
    privateHoleCards?: string[];
    /** This player's NET for the hand: collected minus invested. */
    result?: number;
  }>;
  streets: HandHistoryStreet[];
  winners: Array<{
    playerId: string;
    playerName: string;
    /** GROSS chips pushed from the pot to this winner, NOT their net result. */
    amount: number;
    hand?: string;
  }>;
  heroId: string;
  heroResult: number;
  potTotal: number;
  /** Run-it-twice boards 2..N. Board 1 stays in `streets[].cards`. */
  ritBoards?: string[][];
  /** Bomb-pot boards 2 and 3. */
  bombBoards?: string[][];
  /** Who won each board, with the hand ON THAT board; `low` on a hi-lo low half. */
  winnersByBoard?: Array<{
    board: number;
    playerId: string;
    playerName: string;
    amount: number;
    hand?: string;
    low?: boolean;
  }>;
  /** Did any card get turned over at the end? False on a fold-around. */
  wentToShowdown: boolean;
  /** Players who reached showdown and mucked. */
  muckedIds: string[];
  rake: number;
  bbjFee: number;
  /** The table's name, for the export header. */
  tableName?: string;
  /**
   * The table the hand was dealt at (hand_history.table_id). The Hand History
   * page needs it to rabbit hunt a previous hand (Dan 2026-11-01); the engine
   * keys a run-out by table and hand number.
   */
  tableId?: string | null;
  /** Bomb-pot facts, when the hand was one. */
  bombPot?: {
    trigger_reason?: string;
    ante_amount?: number;
    board_count?: number;
    variant?: string;
  } | null;
  /** Phase 2: the viewer's own all-in equity / EV facts (ca_hand_facts), when recorded. */
  heroFacts?: HeroHandFacts;
  /** THE model. Built once by HandHistoryService; every surface draws this. */
  replay: ReplayModel;
}

export type HandHistoryLoadState = 'idle' | 'loading' | 'ready' | 'failed';

export interface HandHistoryPanelProps {
  isOpen: boolean;
  onClose: () => void;
  hands: HandRecord[];
  heroId: string;
  /** Where the list is in its fetch, so an empty list can say why it is empty. */
  loadState?: HandHistoryLoadState;
  /**
   * False for a spectator (Phase 1, 2026-09-05). A hand is readable by the
   * players dealt into it, so a railbird's list is empty by design - and the
   * old copy told them the TABLE had no hands, which was false.
   */
  viewerSeated?: boolean;
  /** Open the animated replay of THE HAND PASSED IN. */
  onReplay?: (hand: HandRecord) => void;
  /** Open the Hand Detail modal AT the hand passed in. */
  onOpenDetail?: (hand: HandRecord) => void;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatAmount(amount: number): string {
  // Dan 2026-08-28: hand history is a record. It shows the real number.
  return formatTableChips(amount);
}

function signed(n: number): string {
  return `${n > 0 ? '+' : n < 0 ? '-' : ''}${formatAmount(Math.abs(n))}`;
}

/* Voluntary money preflop: the VPIP definition. A blind is not voluntary; a
   check is not money. */
const VPIP_VERBS = new Set(['call', 'bet', 'raise', 'all_in']);

function heroVpip(model: ReplayModel, heroId: string): boolean {
  const preflop = model.streets.find((s) => s.key === 'preflop');
  if (!preflop) return false;
  return preflop.rows.some((r) => r.userId === heroId && VPIP_VERBS.has(r.verb));
}

/**
 * The hand as text, from the model - so the file a player exports carries the
 * same verbs, the same incremental amounts and the same boards the screen
 * shows. It used to print the raw database token (`sb`, `return`, `allin`),
 * drop every zero, and know nothing about run-it-twice, the low half, rake
 * or the jackpot drop.
 */
function handToText(hand: HandRecord): string {
  const m = hand.replay;
  const lines: string[] = [];
  lines.push(
    `Club Arena Hand #${hand.handNumber} - ${gameTypeLabel(m.gameVariant) || hand.gameType} (${hand.blinds})` +
      (hand.tableName ? ` - ${hand.tableName}` : '')
  );
  lines.push(`Time: ${stamp(m.playedAt) || new Date(hand.timestamp).toLocaleString()}`);
  lines.push(
    'Asset: ' +
      (hand.arenaAsset === 'diamonds'
        ? 'Diamonds'
        : hand.arenaAsset === 'chips'
          ? 'Chips'
          : 'Unclassified')
  );
  lines.push('');

  for (const p of m.players) {
    const cards = p.hole?.length
      ? ` [${p.hole.map((c) => `${c.rank}${String(c.suit).charAt(0)}`).join(' ')}]`
      : p.privateHole?.length
        ? ` [${p.privateHole.map((c) => `${c.rank}${String(c.suit).charAt(0)}`).join(' ')}] (Yours, Not Shown)`
        : '';
    const stack = p.startStack === null ? '' : ` (${money(p.startStack)})`;
    lines.push(`Seat ${p.seat}: ${p.username}${stack}${cards} ${p.position}`.trimEnd());
  }
  lines.push('');

  for (const s of m.streets) {
    const board = s.board.length
      ? ` [${s.board.map((c) => `${c.rank}${String(c.suit).charAt(0)}`).join(' ')}]`
      : '';
    lines.push(`*** ${s.label.toUpperCase()} ***${board}`);
    s.extraBoards.forEach((b, i) => {
      if (b.length)
        lines.push(
          `    Run ${i + 2}: [${b.map((c) => `${c.rank}${String(c.suit).charAt(0)}`).join(' ')}]`
        );
    });
    for (const r of s.rows) {
      const amt = r.amount !== 0 ? ` ${money(r.amount)}` : '';
      const extra = r.discardedCard
        ? ` [${r.discardedCard.rank}${String(r.discardedCard.suit).charAt(0)}]`
        : r.shownCards?.length
          ? ` [${r.shownCards.map((c) => `${c.rank}${String(c.suit).charAt(0)}`).join(' ')}]`
          : '';
      lines.push(`${r.name}: ${r.label}${amt}${extra}${r.autoNote ? ` (${r.autoNote})` : ''}`);
    }
    if (s.isFinal)
      lines.push(`Pot: ${m.pots.map((p) => `${p.label}(${money(p.amount)})`).join(' ')}`);
    lines.push('');
  }

  lines.push('*** SUMMARY ***');
  lines.push(`Total pot: ${money(m.potTotal)}`);
  /* "collected N from pot" is the PokerStars wording for the GROSS the pot
     paid out; the net is its own line below. */
  for (const w of hand.winners) {
    const rows = m.showdown.filter((r) => r.userId === w.playerId && r.isWinner);
    const withWhat = rows.length
      ? ` with ${rows
          .map(
            (r) =>
              `${r.handName}${r.low ? ' (low)' : ''}${r.boardLabel ? ` on ${r.boardLabel}` : ''}`
          )
          .join(', ')}`
      : m.showdown.length === 0
        ? ' without a showdown'
        : '';
    lines.push(`${w.playerName} collected ${money(w.amount)} from pot${withWhat}`);
  }
  const winnerIds = new Set(hand.winners.map((w) => w.playerId));
  const said = new Set<string>();
  for (const r of m.showdown) {
    if (winnerIds.has(r.userId) || said.has(r.userId)) continue;
    said.add(r.userId);
    /* Dan 2026-10-25: a hand that called the river and was mucked is on
       record with its cards, and still says it mucked. */
    lines.push(
      r.calledMuck
        ? `${r.name} mucked ${r.handName} (called the river)`
        : r.hole
          ? `${r.name} showed ${r.handName}${r.holePrivate ? ' (yours, not shown)' : ''}${r.calledRiver ? ' (called the river)' : ''}`
          : `${r.name} mucked`
    );
  }
  const hero = m.players.find((p) => p.userId === hand.heroId);
  if (hero) lines.push(`${hero.username} net result: ${signed(hero.net)}`);
  return lines.join('\n');
}

function BombPotFacts({ facts }: { facts: NonNullable<HandRecord['bombPot']> }) {
  const bits: string[] = [];
  if (facts.trigger_reason) bits.push(String(facts.trigger_reason).replace(/_/g, ' '));
  if (typeof facts.ante_amount === 'number' && facts.ante_amount > 0)
    bits.push(`Ante ${money(facts.ante_amount)}`);
  if (typeof facts.board_count === 'number' && facts.board_count > 1)
    bits.push(`${facts.board_count} Boards`);
  if (facts.variant) bits.push(gameTypeLabel(facts.variant) || String(facts.variant));
  if (bits.length === 0) return null;
  return (
    <div className="hh-entry__facts">
      <span className="hh-entry__facts-label">Bomb Pot</span>
      <span className="hh-entry__facts-body">{bits.join(' · ')}</span>
    </div>
  );
}

function HandEntry({
  hand,
  heroId,
  isExpanded,
  onToggle,
  onReplay,
  onOpenDetail,
  note,
  noteKnown,
  onNoteSaved,
  flag,
  flagKnown,
  onFlagFiled,
  savedHandId,
}: {
  hand: HandRecord;
  heroId: string;
  isExpanded: boolean;
  onToggle: () => void;
  onReplay?: (hand: HandRecord) => void;
  onOpenDetail?: (hand: HandRecord) => void;
  note?: HandNote | null;
  noteKnown?: boolean;
  onNoteSaved?: (handId: string, note: HandNote | null) => void;
  flag?: HandFlag | null;
  flagKnown?: boolean;
  onFlagFiled?: (handId: string, flag: HandFlag | null) => void;
  savedHandId?: string | null;
}) {
  const heroNet = hand.replay.players.find((p) => p.userId === heroId)?.net ?? hand.heroResult;
  const tone = heroNet > 0 ? 'up' : heroNet < 0 ? 'down' : 'flat';
  const variant = gameTypeLabel(hand.replay.gameVariant) || hand.gameType;
  const runs = hand.replay.boards.length;
  const isHero =
    Boolean(heroId && heroId !== 'guest') &&
    ((Array.isArray(hand?.players) && hand.players.some((p) => p?.id === heroId)) ||
      (Array.isArray(hand?.replay?.players) &&
        hand.replay.players.some((p) => p?.userId === heroId)));
  const heroParticipated = isHero;

  return (
    <div
      className={`hh-entry${isExpanded ? ' hh-entry--expanded' : ''}${isHero ? '' : ' hh-entry--observer'}`}
    >
      <button
        type="button"
        className="hh-entry__summary"
        onClick={onToggle}
        aria-expanded={isExpanded}
      >
        <span className="hh-entry__num">#{hand.handNumber}</span>
        <span className="hh-entry__time">{formatTime(hand.timestamp)}</span>
        <span className="hh-entry__pot">
          Pot {formatAmount(hand.replay.potTotal || hand.potTotal)}
        </span>
        <span className="hh-entry__tags">
          {hand.tournamentId && <span className="hh-entry__tag">Tournament</span>}
          {hand.arenaAsset === 'diamonds' && <span className="hh-entry__tag">Diamonds</span>}
          {runs > 1 && (
            <span className="hh-entry__tag">
              {hand.bombPot ? 'Bomb' : runs >= 3 ? 'Run 3x' : 'Run 2x'}
            </span>
          )}
          {hand.replay.hiLo && <span className="hh-entry__tag">Hi-Lo</span>}
          {!hand.wentToShowdown && (
            <span className="hh-entry__tag hh-entry__tag--quiet">No Showdown</span>
          )}
        </span>
        <span className={`hh-entry__result hh-entry__result--${tone}`}>{signed(heroNet)}</span>
        {/* The disclosure mark. Not an emblem stuck on the art - a hairline
            stroke in the master's own ink, the one control the master paints
            nowhere and the row cannot do without. */}
        <span className={`hh-entry__chevron${isExpanded ? ' hh-entry__chevron--open' : ''}`}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path
              d="M3 4.5l3 3 3-3"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </span>
      </button>

      {isExpanded && (
        <div className="hh-entry__detail">
          {hand.bombPot && <BombPotFacts facts={hand.bombPot} />}
          {/* THE rundown: the same component and the same model as the Previous
              Hand modal and the jackpot popup. Nothing here is computed twice. */}
          <HandDetailView
            model={hand.replay}
            currentUserId={heroId}
            badge={variant}
            viewerFacts={hand.heroFacts}
          />
          {/* THE SAME NOTE, ON THE SAME EXPANDED HAND. The panel could SEARCH
              a tag before it could show one: a player found "the hand I tagged
              leak" at the table and then saw no tag on the card, and could not
              write one without leaving the felt for the archive. Same
              component, same service - `useTableKeyboard` already declines to
              read the keyboard while a TEXTAREA has it. */}
          <HandFlagControl
            handId={hand.id}
            flag={flag}
            flagKnown={flagKnown}
            onFiled={onFlagFiled}
          />
          <HandNoteEditor
            handId={hand.id}
            note={note}
            noteKnown={noteKnown}
            onSaved={onNoteSaved}
          />
          {heroParticipated && (
            <LogThisHandControl
              handId={hand.id}
              accountId={heroId}
              initialSavedHandId={savedHandId}
              compact
            />
          )}
          {(onReplay || onOpenDetail) && (
            <div className="hh-entry__actions-row">
              {onOpenDetail && (
                <button type="button" className="hh-entry__btn" onClick={() => onOpenDetail(hand)}>
                  Open Hand Detail
                </button>
              )}
              {onReplay && (
                <button
                  type="button"
                  className="hh-entry__btn hh-entry__btn--primary"
                  onClick={() => onReplay(hand)}
                >
                  Replay
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const HandHistoryPanel = memo(function HandHistoryPanel({
  isOpen,
  onClose,
  hands,
  heroId,
  loadState = 'ready',
  viewerSeated = true,
  onReplay,
  onOpenDetail,
}: HandHistoryPanelProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  /* Index-keyed, not appended: an out-of-order timer used to mark the wrong
     row visible, and the effect re-ran (and reset every row to hidden) on any
     new array identity. Keyed by the ids the list holds instead. */
  const [visible, setVisible] = useState<Record<string, boolean>>({});
  const staggerTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  /**
   * PHASE 5 (2026-09-06): the panel can be searched. One box, the same
   * predicate the archive runs - hand number, an opponent's name, a tag or a
   * word from a note - because a player at a table remembers "the one against
   * KingFish", not its position in a list.
   */
  const [search, setSearch] = usePlayerPreference('handHistoryPanel.search', '', 'global');
  /**
   * THE VIEWER'S OWN NOTES ON THESE HANDS, because the box beside this says it
   * searches tags and it could not: the panel never loaded a note, so
   * `subject.note` and `subject.tags` were always empty and those two branches
   * of the shared predicate were dead here. A player typed a tag they had
   * written themselves and was told "No Hands Here Match That Search" - a
   * confident false answer about their own data, and exactly the drift between
   * two surfaces that running ONE predicate was meant to make impossible.
   *
   * Asked by hand id, so the answer covers these hands however old the notes
   * are. RLS returns nobody else's; a failure returns an empty map and the
   * search falls back to numbers and names.
   */
  const [notes, setNotes] = useState<Map<string, HandNote>>(new Map());
  const [notesKnown, setNotesKnown] = useState(false);
  /* Phase 6: flagging a hand belongs AT the table too - the moment a player
     thinks something went wrong is while they are still sitting there. */
  const [flags, setFlags] = useState<Map<string, HandFlag>>(new Map());
  const [flagsKnown, setFlagsKnown] = useState(false);
  const [savedByHandId, setSavedByHandId] = useState<SavedHandsBatchMap>({});
  const checkedSavedIdsRef = useRef<Set<string>>(new Set());
  const savedBatchUserRef = useRef<string | null>(null);
  const noteIdKey = hands.map((h) => h.id).join('|');
  const heroHandIdKey = useMemo(() => {
    if (!heroId || heroId === 'guest') return '';
    return hands
      .filter(
        (h) =>
          isCanonicalUuid(h.id) &&
          ((Array.isArray(h?.players) && h.players.some((p) => p?.id === heroId)) ||
            (Array.isArray(h?.replay?.players) &&
              h.replay.players.some((p) => p?.userId === heroId)))
      )
      .map((h) => h.id)
      .join('|');
  }, [hands, heroId]);
  useEffect(() => {
    const ids = noteIdKey ? noteIdKey.split('|') : [];
    if (ids.length === 0) return;
    let alive = true;
    void handNotesService.listFor(ids).then((map) => {
      if (!alive) return;
      setNotes(map);
      setNotesKnown(true);
    });
    void handFlagService.mineFor(ids).then((map) => {
      if (!alive) return;
      setFlags(map);
      setFlagsKnown(true);
    });
    return () => {
      alive = false;
    };
  }, [noteIdKey]);

  useEffect(() => {
    if (!heroId || heroId === 'guest') return;
    return subscribeSavedHandsUpdates((event) => {
      if (event.type === 'deleted') {
        if (event.userId && event.userId !== heroId) return;
        const targetLower = event.handId ? event.handId.toLowerCase() : null;
        const targetSavedId = event.savedHandId ?? null;
        setSavedByHandId((prev) => {
          let changed = false;
          const next: SavedHandsBatchMap = { ...prev };
          for (const [key, entry] of Object.entries(prev)) {
            if (
              (targetLower !== null && key.toLowerCase() === targetLower) ||
              (targetSavedId !== null && entry.id === targetSavedId)
            ) {
              delete next[key];
              changed = true;
            }
          }
          return changed ? next : prev;
        });
        return;
      }
      if (event.userId !== heroId) return;
      const lowerKey = event.handId.toLowerCase();
      setSavedByHandId((prev) => ({
        ...prev,
        [lowerKey]: {
          id: event.entry.savedHandId,
          savedAt: event.entry.savedAt ?? null,
          status: event.entry.status,
          reviewUrl: event.entry.reviewUrl,
        },
      }));
    });
  }, [heroId]);

  useEffect(() => {
    if (!heroId || heroId === 'guest') {
      savedBatchUserRef.current = null;
      checkedSavedIdsRef.current.clear();
      setSavedByHandId({});
      return;
    }
    if (savedBatchUserRef.current !== heroId) {
      savedBatchUserRef.current = heroId;
      checkedSavedIdsRef.current.clear();
      setSavedByHandId({});
    }
    if (!isOpen) {
      checkedSavedIdsRef.current.clear();
      return;
    }
    const ids = heroHandIdKey ? heroHandIdKey.split('|') : [];
    const uncheckedIds = ids.filter((id) => !checkedSavedIdsRef.current.has(id.toLowerCase()));
    if (uncheckedIds.length === 0) {
      return;
    }
    const controller = new AbortController();
    let alive = true;
    void checkSavedHandsBatch(uncheckedIds, {
      signal: controller.signal,
      userId: heroId,
    }).then((map) => {
      if (!alive) return;
      for (const id of uncheckedIds) {
        checkedSavedIdsRef.current.add(id.toLowerCase());
      }
      const normalizedEntries = Object.entries(map);
      if (normalizedEntries.length === 0) return;
      setSavedByHandId((prev) => {
        const next: SavedHandsBatchMap = { ...prev };
        for (const [k, v] of normalizedEntries) {
          next[k.toLowerCase()] = v;
        }
        return next;
      });
    });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [isOpen, heroId, heroHandIdKey]);

  const onNoteSaved = useCallback((handId: string, saved: HandNote | null) => {
    setNotes((prev) => {
      const next = new Map(prev);
      if (saved) next.set(handId, saved);
      else next.delete(handId);
      return next;
    });
  }, []);

  const onFlagFiled = useCallback((handId: string, filed: HandFlag | null) => {
    setFlags((prev) => {
      const next = new Map(prev);
      if (filed) next.set(handId, filed);
      else next.delete(handId);
      return next;
    });
  }, []);

  const shown = useMemo(
    () =>
      filterBySubjects(
        hands,
        (h) => {
          const note = notes.get(h.id);
          return handSearchSubject(h.replay, {
            heroUserId: heroId,
            handNumber: h.handNumber,
            playedAtMs: h.timestamp,
            note: note?.note,
            tags: note?.tags,
          });
        },
        { text: search }
      ),
    [hands, search, heroId, notes]
  );
  const idSignature = shown.map((h) => h.id).join('|');

  const toggleExpand = useCallback((id: string) => {
    setExpandedId((prev) => (prev === id ? null : id));
  }, []);

  const exportAll = useCallback(() => {
    const text = hands.map((h) => handToText(h)).join('\n\n' + '='.repeat(60) + '\n\n');
    downloadBlob(`club-arena-hands-${Date.now()}.txt`, new Blob([text], { type: 'text/plain' }));
  }, [hands]);

  /**
   * WHAT THE STRIP COUNTS, SAID OUT LOUD. These are the hands LOADED for this
   * table (newest 50 at most), not a session. `Won` counts pots the viewer
   * took - a walk is a pot taken, even at net zero - and VPIP is the
   * preflop-voluntary rate over hands the viewer was dealt into.
   */
  const stats = useMemo(() => {
    const mine = hands.filter((h) => h.replay.players.some((p) => p.userId === heroId));
    if (!mine.length) return null;
    let net = 0;
    let won = 0;
    let vpip = 0;
    let best = -Infinity;
    let worst = Infinity;
    for (const h of mine) {
      const me = h.replay.players.find((p) => p.userId === heroId)!;
      net += me.net;
      if (me.won > 0) won += 1;
      if (heroVpip(h.replay, heroId)) vpip += 1;
      if (me.net > best) best = me.net;
      if (me.net < worst) worst = me.net;
    }
    return {
      hands: mine.length,
      net: Math.round(net * 100) / 100,
      won,
      vpipPct: Math.round((vpip / mine.length) * 100),
      best: best === -Infinity ? 0 : best,
      worst: worst === Infinity ? 0 : worst,
    };
  }, [hands, heroId]);

  useEffect(() => {
    if (!isOpen) return;
    staggerTimersRef.current.forEach(clearTimeout);
    staggerTimersRef.current = [];
    const ids = idSignature ? idSignature.split('|') : [];
    setVisible((prev) => {
      // Rows already on screen stay; only new ids animate in.
      const next: Record<string, boolean> = {};
      for (const id of ids) if (prev[id]) next[id] = true;
      return next;
    });
    ids.forEach((id, i) => {
      staggerTimersRef.current.push(
        setTimeout(
          () => setVisible((prev) => (prev[id] ? prev : { ...prev, [id]: true })),
          Math.min(i, 12) * 40
        )
      );
    });
    return () => {
      staggerTimersRef.current.forEach(clearTimeout);
      staggerTimersRef.current = [];
    };
  }, [isOpen, idSignature]);

  /**
   * A DIALOG THAT KEEPS THE KEYBOARD (Phase 7, 2026-09-06).
   *
   * This said `role="dialog"` and `aria-modal="true"` and did neither: focus
   * stayed wherever it was when the panel opened, Tab walked straight out of
   * it into the live table underneath, and closing it left focus nowhere. A
   * player driving the panel by keyboard was tabbing through seats and the
   * action bar of a hand in progress, behind a panel that claimed to be modal.
   *
   * `aria-modal` is a promise to a screen reader, not a mechanism - the
   * browser still walks the whole document. So: focus in on open, Tab and
   * Shift+Tab cycle inside, and focus goes back to whatever opened it.
   */
  const panelRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusTo = useRef<HTMLElement | null>(null);
  /* `onClose` is READ THROUGH A REF so it can stay out of the deps below.
     With it in the deps this effect re-runs on every parent render whose
     handler identity changed, and its cleanup calls `restoreFocusTo.current
     .focus()` - which yanks focus back to whatever opened the panel WHILE THE
     PANEL IS STILL OPEN, on every websocket tick behind a live table.
     It is safe today only because TablePage happens to wrap
     `handleCloseHandHistory` in useCallback([]), for an unrelated 2026-08-27
     bug. That is a coupling nothing here enforces and the next caller has no
     way to know about; HandDetailModal already reads its handler this way for
     exactly this reason (deep dive 2026-09-06). */
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!isOpen) return;
    restoreFocusTo.current = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();

    const FOCUSABLE =
      'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab' || !panelRef.current) return;
      const focusable = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      /* Focus OUTSIDE the panel is the common case, not an edge one: click any
         non-focusable part of it and activeElement becomes <body>. Without
         this branch the next Tab walks to the first tabbable node in the
         document, which is the table behind. */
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
    /* `isOpen` ONLY - see the onCloseRef note above. Adding the handler back
       here re-arms the focus restore on every parent render. */
  }, [isOpen]);

  if (!isOpen) return null;

  const busy = loadState === 'loading' && hands.length === 0;

  return (
    <>
      <div className="hh-backdrop" onClick={onClose} aria-hidden="true" />
      <div
        className="hh-panel"
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Hand History"
        aria-busy={busy}
      >
        {/* THE TOP OF THE SHEET. It carries the grab affordance and, more to
            the point, the safe-area inset: this is the strip that stands
            between the crest and the phone's clock, and its padding is pinned
            by tests/unit/handHistorySheets.test.tsx in both places it can
            vanish (the phone breakpoint, and the installed app where env()
            can resolve to 0). */}
        <div className="hh-panel__header" aria-hidden="true">
          <span className="hh-panel__grab" />
        </div>
        <SpadeConsole
          onClose={onClose}
          as="div"
          className="hh-console"
          eyebrow="This Table"
          title="Hand History"
          /* The viewer's net over the hands loaded for this table: the one
             figure this sheet is opened for, in the well's painted slot. */
          pill={stats ? signed(stats.net) : undefined}
          pillInk={stats ? (stats.net > 0 ? 'green' : stats.net < 0 ? 'red' : 'silver') : 'muted'}
          plates={{
            secondary: {
              label: 'Export',
              onClick: exportAll,
              disabled: hands.length === 0,
              title: 'Export All Hands',
              'aria-label': 'Export All Hands',
            },
            primary: {
              label: 'Close',
              ink: 'white' as const,
              onClick: onClose,
              'aria-label': 'Close',
            },
          }}
        >
          {stats && (
            <div className="hh-panel__stats" aria-label={`Last ${stats.hands} Hands At This Table`}>
              <div className="hh-panel__stats-scope">Last {stats.hands} Hands At This Table</div>
              <div className="hh-panel__stats-grid">
                <div className="hh-panel__stat">
                  <span className="hh-panel__stat-label">Net</span>
                  <span
                    className={`hh-panel__stat-value hh-panel__stat-value--${
                      stats.net > 0 ? 'up' : stats.net < 0 ? 'down' : 'flat'
                    }`}
                  >
                    {signed(stats.net)}
                  </span>
                </div>
                <div className="hh-panel__stat">
                  <span className="hh-panel__stat-label">Pots Won</span>
                  <span className="hh-panel__stat-value">
                    {stats.won}/{stats.hands}
                  </span>
                </div>
                <div className="hh-panel__stat">
                  <span className="hh-panel__stat-label">VPIP</span>
                  <span className="hh-panel__stat-value">{stats.vpipPct}%</span>
                </div>
                <div className="hh-panel__stat">
                  <span className="hh-panel__stat-label">Best</span>
                  <span className="hh-panel__stat-value hh-panel__stat-value--up">
                    {signed(stats.best)}
                  </span>
                </div>
                <div className="hh-panel__stat">
                  <span className="hh-panel__stat-label">Worst</span>
                  <span className="hh-panel__stat-value hh-panel__stat-value--down">
                    {signed(stats.worst)}
                  </span>
                </div>
              </div>
            </div>
          )}

          {hands.length > 0 && (
            <div className="hh-panel__search">
              <input
                className="hh-panel__search-input"
                type="search"
                value={search}
                placeholder="Find A Hand: Number, Opponent Or Tag"
                aria-label="Find A Hand At This Table"
                onChange={(e) => setSearch(e.target.value)}
              />
              {search && (
                <button
                  type="button"
                  className="hh-panel__search-clear"
                  onClick={() => setSearch('')}
                  aria-label="Clear The Search"
                >
                  Clear
                </button>
              )}
            </div>
          )}

          <div className="hh-panel__list">
            {shown.length === 0 ? (
              <div className="hh-panel__empty">
                {loadState === 'loading'
                  ? 'Loading Hands'
                  : loadState === 'failed'
                    ? 'Could Not Load The Hands For This Table'
                    : /* A search that matched nothing is not an empty history,
                         and telling a seated player they have no hands when
                         they are looking at a filter is the same mistake the
                         observer copy fixed in Phase 1. */
                      hands.length > 0
                      ? 'No Hands Here Match That Search'
                      : viewerSeated
                        ? 'No Completed Hands For You At This Table Yet'
                        : 'No Completed Observed Hands Yet. Watch A Hand From Start To Finish To Review It Here.'}
              </div>
            ) : (
              shown.map((hand) => (
                <div
                  key={hand.id}
                  className={`hh-panel__item${visible[hand.id] ? ' hh-panel__item--in' : ''}`}
                >
                  <HandEntry
                    hand={hand}
                    heroId={heroId}
                    isExpanded={expandedId === hand.id}
                    onToggle={() => toggleExpand(hand.id)}
                    onReplay={onReplay}
                    onOpenDetail={onOpenDetail}
                    note={notes.get(hand.id) ?? null}
                    noteKnown={notesKnown}
                    onNoteSaved={onNoteSaved}
                    flag={flags.get(hand.id) ?? null}
                    flagKnown={flagsKnown}
                    onFlagFiled={onFlagFiled}
                    savedHandId={savedByHandId[hand.id.toLowerCase()]?.id ?? null}
                  />
                </div>
              ))
            )}
          </div>
        </SpadeConsole>
      </div>
    </>
  );
});

export default HandHistoryPanel;
