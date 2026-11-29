import { holdingSize } from '../../utils/holdingSize';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  HAND REPLAY — the animated replay, off the one model  #SMARTERCASINOREALISM
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Reached from the table's Previous Hand modal and Hand History panel (REPLAY),
 * and from the Hand Archive page. Two tabs:
 *
 *   REPLAY  — a felt, the seats where they sat, the board as it came, the pot
 *             and each street's bets, stepping through the hand one action at
 *             a time with a scrubber and play / pause. The frames come from
 *             `buildReplayFrames(model)` - see utils/replayFrames.ts for the
 *             four ways the old timeline lied.
 *   RUNDOWN — the same `HandDetailView` the modal and the jackpot popup draw.
 *
 * 2026-09-04 (Previous Hand second sweep): this component used to keep a fifth
 * hand shape of its own (`HandData`), map the service record into it by hand
 * (dropping winners, per-board winners and rake on the way), draw the board
 * once PER SEAT inside the player loop, index the board by step number, and
 * hand `LiveHandReplayer2D` raw engine card strings whose `.suit.charAt` threw
 * the moment the flop came. It renders `record.replay` now - the model built
 * once by HandHistoryService - and nothing else.
 *
 * It NEVER fabricates a hand: a load failure is "Could Not Load This Hand", a
 * missing row is "Hand Not Found", and neither ever draws a stand-in.
 *
 * PHASE 3 2026-09-05 - THE REPLAYER MOVES. Stepping FORWARD one frame plays
 * what happened between the two frames: chips slide from the seat to its bet
 * spot, a new street sweeps the street's bets into the pot, a shown hand
 * flips face-up, a fold goes to the muck, and the pot travels to whoever won
 * it. Each carries the felt's own sound cue (SoundService - never a second
 * sound set). A jump or a scrub moves nothing: motion is owed to a step, and
 * a scrub to the river must not replay every bet on the way. Every duration
 * scales with the player's Animation Speed AND the replay's own rate
 * (half / normal / double, remembered per viewer); neither can switch motion
 * off, and under prefers-reduced-motion the global collapse lands every
 * element on its final frame - the meaning stays, the travel goes.
 *
 * Also on the felt since Phase 3: the dealer button, what the acting seat was
 * FACING (chips to call, pot odds) read off the frame before its decision, and
 * the made-hand label under the viewer's seat (and any revealed seat) street
 * by street. The rules behind all of it are pure, in utils/replayMotion.ts.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CardImage, CardBack } from '../table/CardImage';
import type { DeckCard } from '../../utils/deckCards';
import { SqueezeCard, squeezeHostProps, useCardSqueeze } from '../../presentation/cardPresentation';
import HandDetailView from '../handdetail/HandDetailView';
import type {
  HandRecord as ServiceHandRecord,
  HeroHandFacts,
} from '../../services/HandHistoryService';
import type { ReplayModel } from '../../utils/handReplay';
import { buildReplayFrames, frameSeats, type ReplayFrame } from '../../utils/replayFrames';
import {
  REPLAY_RATES,
  facingAt,
  frameCue,
  frameMotion,
  readReplayRate,
  replayBeatMs,
  streetJumps,
  writeReplayRate,
  type FrameMotion,
  type ReplayCue,
  type ReplayRate,
} from '../../utils/replayMotion';
import { madeLabelFor, perRunHandLabel } from '../../utils/replayLabels';
import { blindLabel, gameTypeLabel, moneyForHand, stamp } from '../../utils/handFormat';
import { recordedFrameOffsets } from '../../lib/sharedBoardTiming';
import { getAnimationSpeed } from '../../utils/animationSpeed';
import { soundService } from '../../services/SoundService';
import { useAuthUser } from '../../hooks/useAuthUser';
import { reportError } from '../../utils/errorReporter';
import { fitClipRate, type ClipFit } from '../../lib/clipMode';
import { shareLink } from '../../lib/share';
import SharedTableStage from './SharedTableStage';
import type { SharedTableAppearance } from '../../lib/sharedTableAppearance';
import './HandReplay.css';

/**
 * A HAND THIS COMPONENT CAN RENDER, whatever it arrived on.
 *
 * PHASE 4 2026-09-05. There were two replayers on this platform: this one, and
 * a second on the public share routes with its own hand shape, its own board
 * indexed by step number and no reconstruction behind it at all. There is one
 * now, and this type is the seam - the model plus the five facts the header
 * and the seat strip read that are not IN the model.
 *
 * A hand fetched from the database fills it from the row. A hand that arrived
 * inside a share link fills it from the link, with no database read at all,
 * which is what lets a recipient who never played the hand (or who is not
 * logged in) watch it.
 */
export interface ReplaySource {
  sharedTable?: SharedTableAppearance | null;
  model: ReplayModel;
  tableName: string | null;
  handNumber: string | number | null;
  /** Printed when the model's variant key is one this reader cannot name. */
  gameType?: string | null;
  /**
   * WHOSE SEAT THE FELT IS ANCHORED ON, and whose rows the rundown marks.
   *
   * The signed-in viewer, on a hand read from the database. On a SHARED hand
   * it is the sharer: the recipient is a different person (or nobody at all),
   * and without this the felt anchored on the lowest seat and the hand was
   * replayed from a chair nobody was sitting in.
   */
  viewerId?: string | null;
  /** Who showed and who mucked, keyed by user id, when a record says so. */
  reveals?: Record<string, { mucked?: boolean } | null | undefined>;
  /** The viewer's own all-in equity / EV facts, for the rundown (Phase 2). */
  viewerFacts?: HeroHandFacts | null;
}

interface HandReplayProps {
  handId?: string;
  /**
   * A hand supplied outright, instead of one to go and fetch. Set by the share
   * routes; when it is present nothing is read from the database.
   *
   * MEMOISE IT. A new `source` means a new hand, so it rewinds the replay to
   * the first frame and stops playback - which is right when the hand really
   * changed, and fatal if a caller builds the object inline: every render
   * would hand over a new object, and the replay could never leave frame one.
   * `SharedHandReplayPage` holds it in a `useMemo` keyed on the payload.
   */
  source?: ReplaySource | null;
  onClose?: () => void;
  /**
   * CLIP MODE (Phase 9.1, 2026-09-30): the replay as a camera subject.
   *
   * The hand clip renderer opens the public share route in a headless
   * browser (a 4:5 portrait viewport, 1080x1350, since 2026-10-07) with a
   * `source` built exactly as this component builds one for a hand fetched
   * by id (`clipSourceFrom`, src/lib/clipMode.ts) and takes one still per
   * frame. THE CLIP IS THIS REPLAYER AS THE ARENA SHOWS IT, PIXEL FOR PIXEL
   * (owner decision, Dan, 2026-10-07): `clip` hides nothing and adds
   * nothing a viewer can see. Until then it hid the header, the tabs, the
   * street jumps, the transport, the rate buttons and the seat strip and
   * printed a blinds line of its own in a fixed 1280x720 stage; all of that
   * is gone. What `clip` still does is the camera contract, none of it
   * visible: on mount the replay rate is chosen so the whole hand plus a
   * 1,500 ms end hold fits between `minMs` and `maxMs` (`fitClipRate`),
   * never read from a remembered setting; the stage root carries
   * `data-clip-state` (ready, too_long, playing, done) and `data-clip-step`
   * (the frame on the felt); `window.__spClip` exposes the plan (`beats`,
   * `holdMs`), `seek(i)` (the camera's way: frame i, no motion, no sound)
   * and `start()` (wall-clock playback at animation speed 1, the speed the
   * fit timed); and no sound cue plays. Nothing here changes for a caller
   * that does not pass it. MEMOISE IT like `source`.
   */
  clip?: { minMs: number; maxMs: number } | null;
}

/** What the stage root says to the camera, in `data-clip-state`. */
export type ClipStageState = 'ready' | 'too_long' | 'playing' | 'done';

/** `window.__spClip`, the renderer's handle on the page (contract C3). */
export interface ClipHandle {
  v: 1;
  state: ClipStageState;
  frames: number;
  rate: ReplayRate;
  /** The beat of every frame at `rate`, in frame order (empty when too_long). */
  beats: number[];
  /** The end hold after the last frame's beat (0 when too_long). */
  holdMs: number;
  /** Sum of beats plus holdMs. */
  plannedMs: number;
  /**
   * Show frame `index` with no motion and no sound, as a scrub does, and
   * stop any playback. True when the frame exists and the hand fits; the
   * stage root's `data-clip-step` says when the frame is on the felt.
   */
  seek: (index: number) => boolean;
  start: () => boolean;
}

/**
 * Where each seat sits around the oval, as percentages of the felt. The hero
 * (or, for an observer, the lowest seat) is at the bottom centre; the others
 * keep their real clockwise order from there. Seats are placed by SEAT NUMBER
 * on a ring the size of the table, never by array index - a six-handed hand on
 * seats 1, 2, 3, 5, 8, 9 draws seat 8 where seat 8 sits.
 */
function seatLayout(
  seats: number[],
  heroSeat: number | null
): Record<number, { x: number; y: number; bx: number; by: number; dx: number; dy: number }> {
  const out: Record<
    number,
    { x: number; y: number; bx: number; by: number; dx: number; dy: number }
  > = {};
  if (seats.length === 0) return out;
  const maxSeat = Math.max(...seats);
  const ring = maxSeat <= 6 ? 6 : 9;
  const anchor = heroSeat && seats.includes(heroSeat) ? heroSeat : Math.min(...seats);
  for (const seat of seats) {
    const offset = (seat - anchor + ring) % ring;
    const angle = Math.PI / 2 + (offset / ring) * Math.PI * 2;
    const x = 50 + 44 * Math.cos(angle);
    /* 36, not 40: at 40 the bottom seat's plate ran past the felt's clipped
       edge and its made-hand label (Phase 3) was cut off entirely. */
    const y = 50 + 36 * Math.sin(angle);
    out[seat] = {
      x,
      y,
      bx: 50 + 26 * Math.cos(angle),
      by: 50 + 22 * Math.sin(angle),
      // The dealer button sits between the seat and its bet spot, a little
      // clockwise so it never covers the chips.
      dx: 50 + 40 * Math.cos(angle + 0.3),
      dy: 50 + 30 * Math.sin(angle + 0.3),
    };
  }
  return out;
}

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  ONE REPLAY BOARD — and the card it just turned (spec 35, 81, 123)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * PHASE 2 2026-09-05. The replay used to swap `<CardImage>` elements in as the
 * step advanced: on the one surface where a player is deliberately STUDYING a
 * hand, the river simply appeared. It reveals through the same squeeze the
 * felt uses now, on the `replay` profile - the slowest and most cinematic of
 * them (spec 118).
 *
 * ITS OWN COMPONENT because the hook has to be called once per board and the
 * boards are a `.map()`. That also gives run-it-twice and bomb-pot boards
 * their own animation keys, which spec 81 asks for by name: two boards of one
 * hand must never share a lane, or run 2's river cancels run 1's.
 *
 * The wrapper around each card is ALWAYS rendered, not only while squeezing.
 * `display: inline-flex` makes it hug the CardImage exactly, so the row's
 * layout is identical either way - a wrapper that appears for one second
 * would reflow the board in the middle of the reveal.
 */
function ReplayBoard({
  cards,
  boardIndex,
  handKey,
  badge,
  empty,
}: {
  cards: DeckCard[];
  boardIndex: number;
  handKey: string;
  badge: React.ReactNode;
  empty: React.ReactNode;
}) {
  const squeeze = useCardSqueeze({
    visibleCount: cards.length,
    handId: handKey,
    surfaceId: `replay:${handKey}`,
    boardIndex,
    mode: 'replay',
  });
  return (
    <div className="hr-felt__board">
      {badge}
      {cards.length === 0
        ? empty
        : cards.map((c, i) => {
            const on = squeeze.index === i && squeeze.profile !== null;
            const host = on ? squeezeHostProps(squeeze.profile!, boardIndex) : null;
            return (
              <div
                key={`${boardIndex}-${i}`}
                className={`hr-felt__card${host ? ` ${host.className}` : ''}`}
                style={host ? host.style : undefined}
                data-rs-profile={host ? host['data-rs-profile'] : undefined}
                data-rs-3d={host ? host['data-rs-3d'] : undefined}
                data-rs-animating={host ? host['data-rs-animating'] : undefined}
              >
                {on ? (
                  <SqueezeCard
                    back={<CardBack size="sm" />}
                    face={<CardImage card={c} size="sm" />}
                  />
                ) : (
                  <CardImage card={c} size="sm" />
                )}
              </div>
            );
          })}
    </div>
  );
}

/**
 * The felt's own cues, by name. One cue per frame stepped into; the gate,
 * priority window and the player's sound setting all live in SoundService.
 */
function playCue(cue: ReplayCue, amount: number, bigBlind: number) {
  switch (cue) {
    case 'deal':
      soundService.playDeal();
      break;
    case 'community':
      soundService.playCommunityCard();
      break;
    case 'chips':
      soundService.playChips();
      break;
    case 'raise':
      soundService.playRaise(amount, bigBlind);
      break;
    case 'check':
      soundService.playCheck();
      break;
    case 'fold':
      soundService.playFold();
      break;
    case 'all_in':
      soundService.playAllIn();
      break;
    case 'discard':
      soundService.playDiscard();
      break;
    case 'show':
      soundService.playShowdown();
      break;
    case 'win':
      soundService.playWin();
      soundService.playPotCollect();
      break;
    default:
      break;
  }
}

/** The seats a pot went to: the showdown's winners, or whoever the record says was paid. */
function winnerSeatsOf(model: ReplayModel): number[] {
  const winners = new Set(model.showdown.filter((r) => r.isWinner).map((r) => Number(r.seat)));
  for (const p of model.players) if (p.won > 0) winners.add(Number(p.seat));
  return [...winners];
}

/** The dealer button's seat: the record's, or the seat the positions name as the button. */
function buttonSeatOf(model: ReplayModel, seats: number[]): number | null {
  if (model.buttonSeat !== null && seats.includes(Number(model.buttonSeat))) {
    return Number(model.buttonSeat);
  }
  const named = model.players.find((p) => p.position === 'BTN');
  return named ? Number(named.seat) : null;
}

function Felt({
  model,
  frame,
  prev,
  motion,
  heroId,
  privateOwnerTag,
}: {
  model: ReplayModel;
  frame: ReplayFrame;
  /** The frame before this one, for what the acting seat was facing. */
  prev: ReplayFrame | null;
  motion: FrameMotion;
  heroId: string | null;
  /** The tag on the hero's unshown cards: "Yours", or the sender's name on a shared replay. */
  privateOwnerTag: string;
}) {
  const money = moneyForHand(model);
  const seats = useMemo(() => frameSeats(model), [model]);
  const hero = model.players.find((p) => p.userId === heroId);
  const heroSeat = hero?.seat ?? null;
  const layout = useMemo(() => seatLayout(seats, heroSeat), [seats, heroSeat]);
  const backs = holdingSize(model);
  const winners = useMemo(() => new Set(winnerSeatsOf(model)), [model]);
  const buttonSeat = buttonSeatOf(model, seats);
  const buttonPos = buttonSeat !== null ? layout[buttonSeat] : null;
  const facing = facingAt(prev, frame);
  /* Where chips travel to and from: the pot pill's own centre, measured on the
     felt (43% of its height, boards below it). Close enough that the pill has
     faded out before the last few pixels could be noticed. */
  const potPos = { x: 50, y: 43 };

  return (
    <div
      className="hr-felt"
      aria-label={frame.caption}
      style={{ '--hr-pot-x': `${potPos.x}%`, '--hr-pot-y': `${potPos.y}%` } as React.CSSProperties}
    >
      <div className="hr-felt__oval" />
      <div className="hr-felt__centre">
        <div className={`hr-felt__pot${motion.potTo.length > 0 ? ' hr-felt__pot--award' : ''}`}>
          <span className="hr-felt__pot-label">Pot</span>
          <span className="hr-felt__pot-value">{money(frame.pot)}</span>
        </div>
        <div className="hr-felt__boards">
          {[frame.board, ...frame.extraBoards].map((b, bi) => (
            <ReplayBoard
              key={bi}
              cards={b}
              boardIndex={bi}
              /* Identity for the lane: the hand this replay is showing. A
                 different hand resets every board's lane rather than being
                 taken for a continuation of the last one. */
              handKey={String(model.handNumber ?? model.playedAt ?? 'replay')}
              badge={
                frame.extraBoards.length > 0 ? (
                  <span className="hr-felt__board-badge">
                    {bi === 0 ? 'Run 1' : `Run ${bi + 1}`}
                  </span>
                ) : null
              }
              empty={
                <span className="hr-felt__board-empty">{bi === 0 ? frame.streetLabel : ''}</span>
              }
            />
          ))}
        </div>
      </div>

      {buttonPos && (
        <span
          className="hr-button"
          aria-label={`Dealer Button, Seat ${buttonSeat}`}
          style={{ left: `${buttonPos.dx}%`, top: `${buttonPos.dy}%` }}
        >
          D
        </span>
      )}

      {model.players.map((p) => {
        const pos = layout[p.seat];
        if (!pos) return null;
        const isHero = p.userId === heroId;
        const isActive = frame.activeSeat === p.seat;
        const isFolded = frame.folded.includes(p.seat);
        const revealed = frame.revealed.includes(p.seat) && p.hole;
        /* PHASE 3: the viewer sees their OWN cards from the deal, whether the
           hand went to showdown (`hole`) or not (`privateHole`). Until Phase 3
           a player replaying their own hand watched two card backs in their
           seat until the showdown frame. Everyone else's stay face-down until
           the record shows them. */
        const own = isHero ? (p.hole ?? p.privateHole) : null;
        const showPrivate = !revealed && !!own && own.length > 0;
        const bet = frame.committed[p.seat] || 0;
        const stack = frame.stacks[p.seat];
        const isWinner = frame.isShowdown && winners.has(p.seat);
        const folding = motion.fold === p.seat;
        // A seat whose cards were already face-up (the viewer's own) has nothing to flip.
        const flipping = motion.flip.includes(p.seat) && !isHero;
        const chipsIn = motion.chipsIn === p.seat;
        const deadIn = motion.deadIn === p.seat ? (frame.row?.amount ?? 0) : 0;
        const sweeping = motion.sweep.includes(p.seat) ? (prev?.committed[p.seat] ?? 0) : 0;
        const awarded = motion.potTo.includes(p.seat);
        const known = revealed ? p.hole : showPrivate ? own : null;
        const made = known ? madeLabelFor(model, frame, p.userId, known) : null;
        const isFacing = facing?.seat === p.seat;
        /* Which edge of the felt the seat is near, so the labels that hang
           off a seat hang INWARD. The felt clips; a badge hung outward on the
           cut-off seat was half gone (seen in the Phase 3 harness). */
        const side = `${pos.x > 66 ? ' hr-seat--right' : pos.x < 34 ? ' hr-seat--left' : ''}${
          pos.y > 75 ? ' hr-seat--bottom' : pos.y < 25 ? ' hr-seat--top' : ''
        }`;
        return (
          <div key={p.seat}>
            <div
              className={`hr-seat${side}${isHero ? ' is-hero' : ''}${isActive ? ' is-active' : ''}${
                isFolded ? ' is-folded' : ''
              }${isWinner ? ' is-winner' : ''}`}
              style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
            >
              <div
                className={`hr-seat__cards${flipping ? ' hr-seat__cards--flip' : ''}${
                  folding ? ' hr-seat__cards--fold' : ''
                }`}
              >
                {revealed
                  ? p.hole!.map((c, i) => <CardImage key={i} card={c} size="xs" />)
                  : showPrivate
                    ? own!.map((c, i) => (
                        <CardImage key={i} card={c} size="xs" className="hr-private" />
                      ))
                    : (!isFolded || folding) &&
                      Array.from({ length: backs }).map((_, i) => <CardBack key={i} size="xs" />)}
              </div>
              <div className="hr-seat__plate">
                <span className="hr-seat__name">{p.username}</span>
                <span className="hr-seat__meta">
                  <span className="hr-seat__pos">{p.position}</span>
                  <span className={`hr-seat__stack${awarded ? ' hr-seat__stack--grow' : ''}`}>
                    {stack === null || stack === undefined ? '' : money(stack)}
                  </span>
                </span>
              </div>
              {made && <span className="hr-seat__made">{made}</span>}
              {isActive && frame.row && (
                <span className={`hr-seat__act hr-seat__act--${frame.row.verb}`}>
                  {frame.row.label}
                </span>
              )}
              {isFolded && !isActive && (
                <span className="hr-seat__act hr-seat__act--fold">Fold</span>
              )}
              {showPrivate && <span className="hr-seat__private">{privateOwnerTag}</span>}
              {isFacing && facing && (
                <span className="hr-facing" aria-label="What This Seat Was Facing">
                  <span className="hr-facing__call">To Call {money(facing.toCall)}</span>
                  <span className="hr-facing__odds">
                    Pot Odds {facing.potOddsPct}% · {facing.ratio}
                  </span>
                </span>
              )}
            </div>
            {bet > 0 && (
              <div
                /* Remounted on the frame the chips arrive, so the slide plays
                   once, from the seat; a bet already sitting there keeps its
                   key and does not move again. */
                key={chipsIn ? `bet-${p.seat}-${frame.key}` : `bet-${p.seat}`}
                className={`hr-bet${chipsIn ? ' hr-bet--in' : ''}`}
                style={
                  {
                    left: `${pos.bx}%`,
                    top: `${pos.by}%`,
                    '--hr-from-x': `${pos.x}%`,
                    '--hr-from-y': `${pos.y}%`,
                  } as React.CSSProperties
                }
              >
                {money(bet)}
              </div>
            )}
            {deadIn > 0 && (
              /* Dead money (an ante) goes from the seat straight to the pot.
                 It is never in front of the player, so it never becomes a bet
                 pill - it just travels. */
              <div
                key={`dead-${p.seat}-${frame.key}`}
                className="hr-bet hr-bet--dead"
                aria-hidden="true"
                style={
                  {
                    left: `${pos.x}%`,
                    top: `${pos.y}%`,
                  } as React.CSSProperties
                }
              >
                {money(deadIn)}
              </div>
            )}
            {sweeping > 0 && (
              <div
                key={`sweep-${p.seat}-${frame.key}`}
                className="hr-bet hr-bet--sweep"
                aria-hidden="true"
                style={{ left: `${pos.bx}%`, top: `${pos.by}%` } as React.CSSProperties}
              >
                {money(sweeping)}
              </div>
            )}
            {awarded && p.won > 0 && (
              <div
                key={`award-${p.seat}-${frame.key}`}
                className="hr-pot-fly"
                aria-hidden="true"
                style={
                  {
                    left: `${potPos.x}%`,
                    top: `${potPos.y}%`,
                    '--hr-to-x': `${pos.x}%`,
                    '--hr-to-y': `${pos.y}%`,
                  } as React.CSSProperties
                }
              >
                {money(p.won)}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default function HandReplay({
  handId: propHandId,
  source: propSource = null,
  onClose,
  clip = null,
}: HandReplayProps) {
  const clipMode = clip !== null && clip !== undefined;
  // Route-based usage: /replay/<id>
  const pathParts = typeof window !== 'undefined' ? window.location.pathname.split('/') : [];
  const routeHandId = pathParts[pathParts.indexOf('replay') + 1];
  /* A hand handed to us outright is never also fetched. Reading the route for
     an id while holding a whole hand is how the share page would have gone
     and asked the database for a hand its viewer is not allowed to read, and
     replaced a perfectly good replay with "Hand Not Found". */
  const handId = propSource ? undefined : propHandId || routeHandId;
  const { user } = useAuthUser();
  const authId = user?.id ?? null;

  const [handData, setHandData] = useState<ServiceHandRecord | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  /* "We could not ask" is not the same as "there is no such hand". */
  const [loadFailed, setLoadFailed] = useState(false);
  const [tab, setTab] = useState<'replay' | 'rundown'>('replay');
  /* Where we are, and whether we STEPPED here (one frame forward) or jumped.
     Motion and sound are owed to a step; a jump or a scrub shows the frame. */
  const [cursor, setCursor] = useState<{ step: number; motion: boolean }>({
    step: 0,
    motion: false,
  });
  const step = cursor.step;
  const [isPlaying, setIsPlaying] = useState(false);
  const [hasInteracted, setHasInteracted] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const shareTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressStageClickRef = useRef(false);
  const [rate, setRate] = useState<ReplayRate>(() =>
    /* A clip's rate is chosen by the fit below, never by a remembered setting. */
    clipMode ? 1 : readReplayRate(typeof window !== 'undefined' ? window.localStorage : null)
  );
  const playbackRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (shareTimerRef.current) clearTimeout(shareTimerRef.current);
    },
    []
  );

  const go = useCallback((next: number | ((s: number) => number), motion: boolean) => {
    setCursor((c) => {
      const step = typeof next === 'function' ? next(c.step) : next;
      /* ARRIVING WHERE YOU ALREADY ARE IS NOT A STEP. Without this, holding
         ArrowRight on the last frame handed back a new cursor object every
         press, and each one re-ran the arrival effect: the win fanfare played
         again and the pot flew to the winner again, on a hand that had already
         ended. Same shape at frame 0 with ArrowLeft. Returning the SAME object
         is what makes it a no-op - a new object with equal fields still
         re-renders and still re-fires the effect. */
      if (step === c.step) return c;
      return { step, motion };
    });
  }, []);
  const chooseRate = useCallback((r: ReplayRate) => {
    setRate(r);
    writeReplayRate(typeof window !== 'undefined' ? window.localStorage : null, r);
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoadFailed(false);
      setCursor({ step: 0, motion: false });
      setIsPlaying(false);
      setHasInteracted(false);
      /* A hand supplied outright is already here: no fetch, and no loading
         state to sit in. */
      if (propSource) {
        setHandData(null);
        setIsLoading(false);
        return;
      }
      setIsLoading(true);
      try {
        if (!handId) {
          // No handId: nothing to replay. Never invent one.
          if (alive) setHandData(null);
          return;
        }
        const { handHistoryService } = await import('../../services/HandHistoryService');
        const data = await handHistoryService.getHand(handId);
        if (!alive) return;
        /* NOT FOUND lands on null. It used to render a fallback hand here - a
           hand-shaped fiction with invented players and an invented pot - and
           the same fiction again from the catch below. A hand history is the
           evidentiary record of a poker game; inventing one is worse than
           showing nothing. */
        setHandData(data ?? null);
      } catch (error) {
        if (!alive) return;
        reportError(error, 'HandReplay.Failed_to_load_hand');
        setHandData(null);
        setLoadFailed(true);
      } finally {
        if (alive) setIsLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [handId, propSource]);

  /**
   * ONE SOURCE, whichever door the hand came through. A fetched row is
   * folded into the same shape a share link arrives in, so everything below
   * this line reads one thing and there is no second branch to keep in step.
   */
  const source: ReplaySource | null = useMemo(() => {
    if (propSource) return propSource;
    if (!handData?.replay) return null;
    const reveals: Record<string, { mucked?: boolean } | undefined> = {};
    for (const p of handData.players) reveals[p.user_id] = p.showdown_reveal;
    return {
      model: handData.replay,
      tableName: handData.table_name ?? null,
      handNumber: handData.hand_number ?? null,
      gameType: handData.game_type ?? null,
      reveals,
      viewerId: authId,
      viewerFacts: handData.players.find((p) => p.user_id === authId)?.facts ?? null,
    };
  }, [propSource, handData, authId]);

  const model = source?.model ?? null;
  const money = moneyForHand(model);
  /* The seat this replay is read FROM. The signed-in viewer on their own
     hand; the sharer on a hand that arrived in a link. */
  const heroId = source?.viewerId ?? null;
  /*
   * WHOSE CARDS THOSE ARE (2026-11-06). On a hand the viewer fetched, the hero
   * IS the viewer, so their unshown cards say "Yours". A supplied `source` is a
   * share link or a clip: the hero is the SENDER and whoever is watching is
   * somebody else (or signed out), so "Yours" told Art that Mongo's folded
   * King-Four was his. Name the sender instead.
   */
  const heroName = model?.players.find((p) => p.userId === heroId)?.username?.trim() || '';
  const privateOwnerTag = propSource && heroName ? `${heroName}'s` : 'Yours';
  const frames = useMemo(() => (model ? buildReplayFrames(model) : []), [model]);
  const appearance = source?.sharedTable;
  const offsets = useMemo(
    () =>
      appearance
        ? recordedFrameOffsets(
            frames,
            appearance.boardTiming,
            (f) => replayBeatMs(f, appearance.animationSpeed ?? 1, 1),
            appearance.endAtMs
          )
        : null,
    [frames, appearance]
  );
  const playOrigin = useRef<{ offsets: number[]; rate: number; epoch: number } | null>(null);
  const jumps = useMemo(() => streetJumps(frames), [frames]);
  const winnerSeats = useMemo(() => (model ? winnerSeatsOf(model) : []), [model]);
  const presentationEnd = useMemo(() => {
    if (!appearance || !offsets?.length) return 0;
    const deal = appearance.deal;
    let end = offsets[offsets.length - 1];
    for (const chip of appearance.chips ?? [])
      end = Math.max(end, chip[0] + chip[6] + (chip[7] === 2 ? 600 : 400) + 100);
    for (const paint of appearance.seatPaints ?? []) end = Math.max(end, paint[0]);
    if (deal) for (const path of deal.paths) end = Math.max(end, deal.at + path[4] + deal.flightMs);
    return end;
  }, [offsets, appearance]);
  const [finishedTimeline, setFinishedTimeline] = useState(false);
  const last = Math.max(0, frames.length - 1);
  const at = Math.min(step, last);
  const frame = frames[at] ?? null;
  /* The frame before this one: always available for "what was this seat
     facing", but motion and sound read it only when we stepped here. */
  const prevFrame = at > 0 ? frames[at - 1] : null;
  const motionPrev = cursor.motion ? prevFrame : null;
  const motion = useMemo(
    () => (frame ? frameMotion(motionPrev, frame, winnerSeats) : null),
    [motionPrev, frame, winnerSeats]
  );

  // The cue the frame we stepped into owes, from the felt's own sound set.
  useEffect(() => {
    if (!frame || !motionPrev || !model) return;
    const cue = frameCue(motionPrev, frame);
    /* A clip is silent: the camera records no audio and the renderer's
       browser has no player to play to. */
    if (cue && !clipMode) playCue(cue, Math.abs(frame.row?.amount ?? 0), model.bigBlind);
    // One cue per arrival at a frame, not per re-render of it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursor]);

  /* Leaving the Replay tab stops playback. It used to keep stepping behind
     the Rundown: the felt nobody could see played its chip and card cues to
     the end, and coming back showed the hand already over. */
  useEffect(() => {
    if (tab !== 'replay') setIsPlaying(false);
  }, [tab]);

  // Playback: one frame per beat, scaled by the player's Animation Speed and
  // the replay's own rate. Each tick is a STEP, so it moves and sounds.
  useEffect(() => {
    if (playbackRef.current) clearTimeout(playbackRef.current);
    if (!isPlaying || tab !== 'replay' || frames.length === 0) {
      playOrigin.current = null;
      return;
    }
    if (step < last) setFinishedTimeline(false);
    if (step >= last) {
      const origin = playOrigin.current;
      if (offsets && origin && presentationEnd > offsets[last]) {
        playbackRef.current = setTimeout(
          () => {
            setFinishedTimeline(true);
            setIsPlaying(false);
          },
          Math.max(0, origin.epoch + presentationEnd / rate - performance.now())
        );
        return () => {
          if (playbackRef.current) clearTimeout(playbackRef.current);
        };
      }
      setIsPlaying(false);
      return;
    }
    /* The clip was timed at animation speed 1 (`fitClipRate`), so that is
       the speed start() plays it at, whatever the viewer's setting says. */
    let beat = replayBeatMs(frame, clipMode ? 1 : getAnimationSpeed(), rate);
    if (!clipMode && offsets) {
      const now = performance.now();
      if (playOrigin.current?.offsets !== offsets || playOrigin.current.rate !== rate) {
        playOrigin.current = { offsets, rate, epoch: now - offsets[step] / rate };
      }
      beat = Math.max(0, playOrigin.current.epoch + offsets[step + 1] / rate - now);
    } else if (!clipMode) {
      const nowAt = frame?.key === 'deal' ? 0 : frame?.row?.atMs;
      const nextAt = frames[step + 1]?.row?.atMs;
      if (nowAt != null && nextAt != null && nextAt >= nowAt) beat = (nextAt - nowAt) / rate;
    }
    playbackRef.current = setTimeout(() => go((s) => Math.min(last, s + 1), true), beat);
    return () => {
      if (playbackRef.current) clearTimeout(playbackRef.current);
    };
  }, [isPlaying, tab, step, last, frames, frame, rate, go, clipMode, offsets, presentationEnd]);

  const togglePlay = useCallback(() => {
    setHasInteracted(true);
    if (step >= last) go(0, false);
    setIsPlaying((p) => !p);
  }, [step, last, go]);

  const stepForward = useCallback(() => {
    setHasInteracted(true);
    setIsPlaying(false);
    go((s) => Math.min(last, s + 1), true);
  }, [last, go]);
  const stepBack = useCallback(() => {
    setHasInteracted(true);
    setIsPlaying(false);
    go((s) => Math.max(0, s - 1), false);
  }, [go]);
  const jumpTo = useCallback(
    (index: number) => {
      setHasInteracted(true);
      setIsPlaying(false);
      go(Math.max(0, Math.min(last, index)), false);
    },
    [last, go]
  );

  const onStageTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (clipMode || e.touches.length !== 1) return;
      const touch = e.touches[0];
      touchStartRef.current = { x: touch.clientX, y: touch.clientY };
    },
    [clipMode]
  );

  const onStageTouchEnd = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (clipMode || !touchStartRef.current || e.changedTouches.length === 0) return;
      const start = touchStartRef.current;
      touchStartRef.current = null;
      const end = e.changedTouches[0];
      const dx = end.clientX - start.x;
      const dy = end.clientY - start.y;
      if (Math.abs(dx) >= 36 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        suppressStageClickRef.current = true;
        if (dx < 0) stepForward();
        else stepBack();
      } else if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
        suppressStageClickRef.current = true;
      }
    },
    [clipMode, stepForward, stepBack]
  );

  const onStageClick = useCallback(() => {
    if (clipMode) return;
    if (suppressStageClickRef.current) {
      suppressStageClickRef.current = false;
      return;
    }
    togglePlay();
  }, [clipMode, togglePlay]);

  const shareReplayLink = useCallback(async () => {
    if (typeof window === 'undefined') return;
    const url = window.location.href;
    const title =
      source?.handNumber == null || source.handNumber === ''
        ? 'Smarter Poker Hand Replay'
        : `Hand #${source.handNumber} · Smarter Poker`;
    const outcome = await shareLink({ source: 'HandReplay.share', title, url });
    if (outcome === 'copied') {
      setShareCopied(true);
      if (shareTimerRef.current) clearTimeout(shareTimerRef.current);
      shareTimerRef.current = setTimeout(() => setShareCopied(false), 2000);
    }
  }, [source?.handNumber]);

  /**
   * ═══════════════════════════════════════════════════════════════════════
   *  CLIP MODE (Phase 9.1) — the rate fit, the state the camera reads,
   *  and `window.__spClip`. Every hook here is a no-op without `clip`.
   * ═══════════════════════════════════════════════════════════════════════
   */
  const clipFit = useMemo<ClipFit | null>(
    () =>
      clip && frames.length > 0 ? fitClipRate(frames, REPLAY_RATES, clip.minMs, clip.maxMs) : null,
    [clip, frames]
  );
  const [clipState, setClipState] = useState<ClipStageState>('ready');
  useEffect(() => {
    if (!clipFit) return;
    setRate(clipFit.rate);
    setIsPlaying(false);
    setCursor({ step: 0, motion: false });
    setClipState(clipFit.tooLong ? 'too_long' : 'ready');
  }, [clipFit]);
  /* start(): rewind to the first frame and play at the chosen rate. False,
     and nothing plays, when the hand does not fit the window. */
  const startClip = useCallback((): boolean => {
    if (!clipFit || clipFit.tooLong) return false;
    setCursor({ step: 0, motion: false });
    setIsPlaying(true);
    setClipState('playing');
    return true;
  }, [clipFit]);
  const startClipRef = useRef(startClip);
  startClipRef.current = startClip;
  /* seek(i): the camera's step. Frame i goes on the felt the way a scrub
     puts it there - no motion, no cue - and playback, if any, stops. The
     renderer reads `data-clip-step` to know the frame has been committed
     before it takes the still. */
  const seekClip = useCallback(
    (index: number): boolean => {
      if (!clipFit || clipFit.tooLong) return false;
      if (!Number.isInteger(index) || index < 0 || index > last) return false;
      if (playbackRef.current) clearTimeout(playbackRef.current);
      setIsPlaying(false);
      setClipState('ready');
      setCursor((c) => (c.step === index && !c.motion ? c : { step: index, motion: false }));
      return true;
    },
    [clipFit, last]
  );
  const seekClipRef = useRef(seekClip);
  seekClipRef.current = seekClip;
  /* Done: the last frame has been reached, its own beat has passed (the
     motion it owes has settled) and the end hold is over. The hold is the
     fit's: 1,500 ms, or longer when the run alone was shorter than minMs. */
  useEffect(() => {
    if (!clipMode || clipState !== 'playing' || !clipFit || clipFit.tooLong) return;
    if (step < last) return;
    const settle = replayBeatMs(frames[last] ?? null, 1, rate) + clipFit.holdMs;
    const t = setTimeout(() => setClipState('done'), settle);
    return () => clearTimeout(t);
  }, [clipMode, clipState, clipFit, step, last, frames, rate]);
  /* The handle the renderer calls, kept current. One object for the life of
     the stage, so a poller never reads it between a removal and a reset. */
  const clipHandleRef = useRef<ClipHandle | null>(null);
  useEffect(() => {
    if (!clipMode || typeof window === 'undefined') return;
    const w = window as unknown as { __spClip?: ClipHandle };
    const handle: ClipHandle = clipHandleRef.current ?? {
      v: 1,
      state: clipState,
      frames: frames.length,
      rate,
      beats: [],
      holdMs: 0,
      plannedMs: 0,
      seek: (index: number) => seekClipRef.current(index),
      start: () => startClipRef.current(),
    };
    handle.state = clipState;
    handle.frames = frames.length;
    handle.rate = rate;
    handle.beats = clipFit && !clipFit.tooLong ? [...clipFit.beats] : [];
    handle.holdMs = clipFit && !clipFit.tooLong ? clipFit.holdMs : 0;
    handle.plannedMs = clipFit?.plannedMs ?? 0;
    clipHandleRef.current = handle;
    w.__spClip = handle;
  }, [clipMode, clipState, clipFit, frames.length, rate]);
  useEffect(() => {
    if (!clipMode || typeof window === 'undefined') return;
    return () => {
      const w = window as unknown as { __spClip?: ClipHandle };
      if (w.__spClip === clipHandleRef.current) delete w.__spClip;
    };
  }, [clipMode]);

  /**
   * THE TABLIST'S OWN KEYS. Left/Right move between the two tabs and WRAP,
   * Home/End go to the ends, and focus follows selection - which is the half
   * that makes a roving tabindex usable: move the selection without moving
   * the focus and the next Tab press leaves from wherever focus was stranded.
   */
  const replayTabRef = useRef<HTMLButtonElement | null>(null);
  const rundownTabRef = useRef<HTMLButtonElement | null>(null);
  const onTabsKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const go = (next: 'replay' | 'rundown') => {
      e.preventDefault();
      setTab(next);
      (next === 'replay' ? replayTabRef : rundownTabRef).current?.focus();
    };
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      go(tab === 'replay' ? 'rundown' : 'replay');
    } else if (e.key === 'Home') {
      go('replay');
    } else if (e.key === 'End') {
      go('rundown');
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (tab !== 'replay') return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      stepForward();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      stepBack();
    } else if (e.key === 'Home') {
      e.preventDefault();
      jumpTo(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      jumpTo(last);
    } else if (e.key === ' ') {
      e.preventDefault();
      togglePlay();
    }
  };

  if (isLoading) {
    return (
      <div className="hand-replay hand-replay--empty" aria-busy="true">
        <div className="hand-replay__spinner" aria-hidden="true" />
        <p className="hand-replay__empty-title">Loading Hand</p>
      </div>
    );
  }

  if (!source || !model) {
    return (
      <div className="hand-replay hand-replay--empty">
        <p className="hand-replay__empty-title">
          {loadFailed ? 'Could Not Load This Hand' : 'Hand Not Found'}
        </p>
        <p className="hand-replay__empty-body">
          {loadFailed
            ? 'This Is A Loading Problem, Not A Missing Hand. Close And Try Again.'
            : 'This Hand Is Not In The Record.'}
        </p>
        {onClose && (
          <button type="button" className="hr-btn" onClick={onClose}>
            Close
          </button>
        )}
      </div>
    );
  }

  const isSharedStage = source.sharedTable !== undefined;
  const gameVariant = gameTypeLabel(model.gameVariant) || source.gameType || '';
  const variant = source.model.tournamentId ? `Tournament · ${gameVariant}` : gameVariant;
  /* The persisted reveal record: who showed, who mucked, in what order. The
     seat strip under the felt reads it so a mucked hand is labelled as one
     (`player-hand-ranking--mucked`) rather than drawn as "no cards". */
  const revealOf = new Map(Object.entries(source.reveals || {}));
  const foldedIds = new Set(
    model.streets
      .flatMap((st) => st.rows)
      .filter((r) => r.verb === 'fold')
      .map((r) => r.userId)
  );

  return (
    <div
      className="hand-replay"
      data-clip-state={clipMode ? clipState : undefined}
      data-clip-step={clipMode ? at : undefined}
      onKeyDown={onKeyDown}
      tabIndex={0}
      /* A `tabIndex={0}` div is a focus stop, and an unnamed one is a stop
         that announces nothing and explains nothing. It carries the transport
         keys (arrows step, Home/End jump, Space plays), so it says so - and
         only while the Replay tab is showing, because on the Rundown tab
         `onKeyDown` returns immediately and the stop would be a lie. */
      role={tab === 'replay' ? 'application' : undefined}
      aria-label={
        tab === 'replay'
          ? 'Hand Replay. Arrow Keys Step, Home And End Jump, Space Plays.'
          : undefined
      }
      /* The replay's own rate; every motion duration divides by it in CSS. */
      style={{ '--hr-rate': rate } as React.CSSProperties}
    >
      <header className="hand-replay__header">
        <div className="hand-replay__titles">
          <span className="hand-replay__eyebrow">
            {source.tableName || 'Table'} · {blindLabel(model.smallBlind)} /{' '}
            {blindLabel(model.bigBlind)}
            {variant ? ` · ${variant}` : ''}
          </span>
          <h2 className="hand-replay__title">
            {source.handNumber == null || source.handNumber === ''
              ? 'Shared Hand'
              : `Hand #${source.handNumber}`}
          </h2>
          <span className="hand-replay__when">{stamp(model.playedAt)}</span>
        </div>
        {/* THE TABLIST PATTERN, FINISHED. It had `role="tablist"` and two
          `role="tab"` buttons and none of what makes those roles true: both
          tabs were tabbable, neither named its panel, neither panel named
          its tab, and the arrow keys did nothing. A screen reader announced
          "tab 1 of 2" and then could not move between them.
          One tabbable tab, arrows to move (wrapping), Home/End to the ends,
          and focus follows selection - the same pattern
          `tests/unit/tournamentLobbyShellIsAccessible.test.ts` pins for the
          tournament lobby. */}
        <div className="hand-replay__header-actions">
          <div
            className="hand-replay__tabs"
            role="tablist"
            aria-label="Replay View"
            onKeyDown={onTabsKeyDown}
          >
            <button
              type="button"
              role="tab"
              id="hr-tab-replay"
              aria-controls="hr-panel-replay"
              aria-selected={tab === 'replay'}
              tabIndex={tab === 'replay' ? 0 : -1}
              ref={replayTabRef}
              className={`hr-tab${tab === 'replay' ? ' hr-tab--active' : ''}`}
              onClick={() => setTab('replay')}
            >
              Replay
            </button>
            <button
              type="button"
              role="tab"
              id="hr-tab-rundown"
              aria-controls="hr-panel-rundown"
              aria-selected={tab === 'rundown'}
              tabIndex={tab === 'rundown' ? 0 : -1}
              ref={rundownTabRef}
              className={`hr-tab${tab === 'rundown' ? ' hr-tab--active' : ''}`}
              onClick={() => setTab('rundown')}
            >
              Rundown
            </button>
          </div>
          {isSharedStage && (
            <button
              type="button"
              className={`hr-share-btn${shareCopied ? ' hr-share-btn--copied' : ''}`}
              aria-label={shareCopied ? 'Link Copied' : 'Share Replay Link'}
              onClick={() => void shareReplayLink()}
            >
              {shareCopied ? 'Copied' : 'Share'}
            </button>
          )}
        </div>
      </header>

      {tab === 'rundown' ? (
        <div
          className="hand-replay__rundown"
          role="tabpanel"
          id="hr-panel-rundown"
          aria-labelledby="hr-tab-rundown"
        >
          <HandDetailView
            model={model}
            currentUserId={heroId}
            badge={variant}
            viewerFacts={source.viewerFacts}
            privateOwnerTag={privateOwnerTag}
          />
        </div>
      ) : (
        <div
          className="hand-replay__stage"
          role="tabpanel"
          id="hr-panel-replay"
          aria-labelledby="hr-tab-replay"
        >
          {frame && motion && (
            <div
              className={`hand-replay__stage-hit${isSharedStage ? ' hand-replay__stage-hit--interactive' : ''}`}
              onTouchStart={!clipMode ? onStageTouchStart : undefined}
              onTouchEnd={!clipMode ? onStageTouchEnd : undefined}
              onClick={!clipMode ? onStageClick : undefined}
            >
              {isSharedStage ? (
                <SharedTableStage
                  model={model}
                  frame={frame}
                  motion={motion}
                  heroId={heroId}
                  privateOwnerTag={privateOwnerTag}
                  appearance={source.sharedTable ?? null}
                  playing={isPlaying}
                  rate={rate}
                  offset={
                    finishedTimeline && step === last && !isPlaying
                      ? presentationEnd
                      : (offsets?.[step] ?? 0)
                  }
                  holeCount={holdingSize(model)}
                />
              ) : (
                <Felt
                  model={model}
                  frame={frame}
                  prev={prevFrame}
                  motion={motion}
                  heroId={heroId}
                  privateOwnerTag={privateOwnerTag}
                />
              )}
              {isSharedStage && !hasInteracted && !isPlaying && at === 0 && frames.length > 1 && (
                <button
                  type="button"
                  className="hr-play-cue"
                  aria-label="Play Hand Replay"
                  onClick={(e) => {
                    e.stopPropagation();
                    togglePlay();
                  }}
                >
                  <span className="hr-play-cue__icon" aria-hidden="true">
                    ▶
                  </span>
                  <span>Play</span>
                </button>
              )}
            </div>
          )}

          {(() => {
            const stageFacing =
              source.sharedTable !== undefined && frame ? facingAt(prevFrame, frame) : null;
            return (
              <div className="hand-replay__caption" aria-live="polite">
                <span className="hand-replay__caption-street">{frame?.streetLabel}</span>
                <span className="hand-replay__caption-text">{frame?.caption}</span>
                {stageFacing && (
                  <span
                    className="hand-replay__caption-facing"
                    aria-label={`To Call ${money(stageFacing.toCall)}, Pot Odds ${stageFacing.potOddsPct}%`}
                  >
                    Call {money(stageFacing.toCall)} · {stageFacing.potOddsPct}%
                  </span>
                )}
              </div>
            );
          })()}

          {/* Street jumps: land on the deal, or the first frame of a street. */}
          <div className="hand-replay__jumps" role="group" aria-label="Jump To Street">
            {jumps.map((j) => {
              const current = j.key === 'deal' ? at === 0 : at > 0 && frame?.streetKey === j.key;
              return (
                <button
                  key={j.key}
                  type="button"
                  className={`hr-jump${current ? ' hr-jump--current' : ''}`}
                  aria-pressed={current}
                  onClick={() => jumpTo(j.index)}
                >
                  {j.label}
                </button>
              );
            })}
          </div>

          <div className="hand-replay__controls">
            <button
              type="button"
              className="hr-btn hr-btn--icon"
              aria-label="First Step"
              onClick={() => jumpTo(0)}
              disabled={step === 0}
            >
              &#9198;
            </button>
            <button
              type="button"
              className="hr-btn hr-btn--icon"
              aria-label="Previous Step"
              onClick={stepBack}
              disabled={step === 0}
            >
              &#9664;
            </button>
            <button
              type="button"
              className="hr-btn hr-btn--icon hr-btn--play"
              aria-label={isPlaying ? 'Pause' : 'Play'}
              onClick={togglePlay}
            >
              {isPlaying ? '❚❚' : '▶'}
            </button>
            <button
              type="button"
              className="hr-btn hr-btn--icon"
              aria-label="Next Step"
              onClick={stepForward}
              disabled={step >= last}
            >
              &#9654;
            </button>
            <button
              type="button"
              className="hr-btn hr-btn--icon"
              aria-label="Last Step"
              onClick={() => jumpTo(last)}
              disabled={step >= last}
            >
              &#9197;
            </button>
            <div className="hand-replay__scrub">
              <input
                type="range"
                min={0}
                max={last}
                value={Math.min(step, last)}
                aria-label="Replay Position"
                onChange={(e) => jumpTo(Number(e.target.value))}
              />
              <span className="hand-replay__scrub-label">
                {at + 1} / {frames.length}
              </span>
            </div>
            <div className="hand-replay__rate" role="group" aria-label="Replay Speed">
              {REPLAY_RATES.map((r) => (
                <button
                  key={r}
                  type="button"
                  className={`hr-rate${rate === r ? ' hr-rate--current' : ''}`}
                  aria-pressed={rate === r}
                  aria-label={r === 0.5 ? 'Half Speed' : r === 1 ? 'Normal Speed' : 'Double Speed'}
                  onClick={() => chooseRate(r)}
                >
                  {r === 0.5 ? '½×' : `${r}×`}
                </button>
              ))}
            </div>
          </div>

          {/* Who was in it, and how it ended for each of them. */}
          <div className="hand-replay__seats">
            {model.players.map((p) => {
              const reveal = revealOf.get(p.userId);
              const mucked =
                reveal?.mucked === true ||
                (!p.hole && model.showdown.some((r) => r.userId === p.userId));
              const rows = model.showdown.filter(
                (r) => r.userId === p.userId && r.boardIndex === 0
              );
              const high = rows.find((r) => !r.low);
              const low = rows.find((r) => r.low);
              /* A MULTI-BOARD HAND NAMES EVERY RUN (2026-09-13). This strip
               read board one only, so a player who took run 2 with a flush
               sat under "Two Pair" beside a felt drawing both runs. */
              const perRun = model.boards.length > 1 ? perRunHandLabel(model, p.userId) : null;
              return (
                <div
                  key={p.seat}
                  className={`player-hand-ranking${p.won > 0 ? ' player-hand-ranking--won' : ''}${
                    mucked ? ' player-hand-ranking--mucked' : ''
                  }${p.userId === heroId ? ' player-hand-ranking--hero' : ''}`}
                >
                  <span className="player-hand-ranking__seat">{p.seat}</span>
                  <span className="player-hand-ranking__name">{p.username}</span>
                  <span className="player-hand-ranking__hand">
                    {high?.hole
                      ? `${perRun ?? `${high.handName}${low ? ` · ${low.handName}` : ''}`}${
                          high.calledMuck || high.calledRiver ? ' · Called' : ''
                        }`
                      : mucked
                        ? 'Mucked'
                        : foldedIds.has(p.userId)
                          ? 'Folded'
                          : p.won > 0
                            ? 'Took The Pot'
                            : ''}
                  </span>
                  <span
                    className={`player-hand-ranking__net${p.net > 0 ? ' is-up' : p.net < 0 ? ' is-down' : ''}`}
                  >
                    {`${p.net > 0 ? '+' : p.net < 0 ? '-' : ''}${money(Math.abs(p.net))}`}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
