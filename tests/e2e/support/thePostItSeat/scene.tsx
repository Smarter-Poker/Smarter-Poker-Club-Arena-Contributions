/**
 * THE SEAT POST-IT SCENE: a phone or desktop table built from the real
 * components, for tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts.
 *
 * Real SeatSlot on the real ring (tableSeatGeometry, fitSeatToViewport), the
 * real ActionPanel in the real action bar, and the note surfaces wired the
 * way TablePage wires them: `useSeatNotePreview` for the card,
 * `facedAggressorSeat` for the strip, `useNotedPlayerSatDown` for the toast,
 * all behind the same anonymity gate. Only the database is a stand-in
 * (supabaseStub.ts). The spec drives it through `window.__SEAT_SCENE` and the
 * `seat-scene` events below.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConsoleSkinProvider } from '../../../../src/components/console/consoleSkin';
import { ToastProvider } from '../../../../src/components/common/Toast';
import SeatSlot, { type Card, type SeatPlayer } from '../../../../src/components/table/SeatSlot';
import ActionPanel from '../../../../src/components/table/ActionPanel';
import PreActionBar from '../../../../src/components/table/PreActionBar';
import PreviousHandCard from '../../../../src/components/table/PreviousHandCard';
import TableHUD from '../../../../src/components/table/TableHUD';
import TimebankCounter from '../../../../src/components/table/TimebankCounter';
import { seatLayoutFor } from '../../../../src/lib/tableSeatGeometry';
import {
  betChipOffsetPx,
  chipCollectOffsetPx,
  fitSeatToViewport,
  seatPodPx,
} from '../../../../src/components/table/tableGeometry';
import { useProtectedCardLayout } from '../../../../src/hooks/useProtectedCardLayout';
import { DecisionNoteStrip } from '../../../../src/components/table/notes/DecisionNoteStrip';
import { SeatNotePreview } from '../../../../src/components/table/notes/SeatNotePreview';
import { facedAggressorSeat } from '../../../../src/components/table/notes/seatNoteLogic';
import { useNotedPlayerSatDown } from '../../../../src/components/table/notes/useNotedPlayerSatDown';
import { useSeatNotePreview } from '../../../../src/components/table/notes/useSeatNotePreview';
import { usePlayerNoteDialogStore } from '../../../../src/stores/usePlayerNoteDialogStore';
import { FIXTURE_USER_ID } from './supabaseStub';

export interface SeatScene {
  seats: 6 | 9;
  /** The hero's bar: acting with no bet, acting against a bet, or waiting. */
  action: 'active' | 'facing' | 'waiting';
  /** Viewer's notes by opponent id (`p1`, `p2`, ...). */
  notes: Record<string, { color?: string; text?: string; tags?: string[] }>;
  anonymous?: boolean;
  failRead?: boolean;
  /** 0-based chair of the opponent whose bet the hero is facing. */
  aggressor?: number;
  /** That opponent is all in for the bet (the puck and the big wager). */
  aggressorAllIn?: boolean;
  /** Chairs left empty at first (0-based), for the sat-down toast. */
  empty?: number[];
  /** Hero hole cards. */
  heroCards?: number;
  /** Dim every seat but the acting one, as the table does. */
  dim?: boolean;
  avatar?: string;
}

const NAMES = [
  'KingFish',
  'draw888',
  'Maximilian_Alexander',
  'LOUAce',
  'CHIMania',
  'Big Blind',
  'slc_elena',
  'TonySr',
  'Burls',
];
const DECK: Card[] = [
  { rank: 'K', suit: 'spades' },
  { rank: '4', suit: 'spades' },
  { rank: '6', suit: 'clubs' },
  { rank: '6', suit: 'spades' },
  { rank: 'J', suit: 'hearts' },
  { rank: '10', suit: 'diamonds' },
] as Card[];
const NONE: ReadonlyMap<string, string> = new Map();

const readScene = (): SeatScene => ({
  seats: 6,
  action: 'active',
  notes: {},
  ...((window as unknown as { __SEAT_SCENE?: Partial<SeatScene> }).__SEAT_SCENE ?? {}),
});

function Scene() {
  const scalerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 300, h: 650 });
  const [, setRevision] = useState(0);
  const [empty, setEmpty] = useState<number[]>(() => readScene().empty ?? []);
  const [raiseOpen, setRaiseOpen] = useState(false);
  const scene = readScene();
  const n = scene.seats;

  useEffect(() => {
    const again = () => setRevision((r) => r + 1);
    const sit = (event: Event) =>
      setEmpty((prev) => prev.filter((i) => i !== (event as CustomEvent<number>).detail));
    const stand = (event: Event) =>
      setEmpty((prev) => [...prev, (event as CustomEvent<number>).detail]);
    document.addEventListener('seat-scene:render', again);
    document.addEventListener('seat-scene:sit', sit);
    document.addEventListener('seat-scene:stand', stand);
    return () => {
      document.removeEventListener('seat-scene:render', again);
      document.removeEventListener('seat-scene:sit', sit);
      document.removeEventListener('seat-scene:stand', stand);
    };
  }, []);
  useLayoutEffect(() => {
    const ro = new ResizeObserver(([e]) =>
      setSize({ w: e.contentRect.width, h: e.contentRect.height })
    );
    ro.observe(scalerRef.current!);
    return () => ro.disconnect();
  }, []);

  // The table's own card, wager and portrait layout pass (TablePage runs it).
  useProtectedCardLayout(
    scalerRef,
    JSON.stringify([size, empty, scene.action, scene.heroCards ?? 2]),
    'fixture:1'
  );

  const width = innerWidth;
  const positions = seatLayoutFor(n).map((p) =>
    fitSeatToViewport(
      p,
      size,
      width,
      seatPodPx(width, p.y === 100, size.w, { seats: n, canvasHeightPx: size.h }),
      scalerRef.current?.getBoundingClientRect().left,
      n
    )
  );
  const facing = scene.action === 'facing';
  const facingNow = facing;
  const aggressor = scene.aggressor ?? 2;
  const players = useMemo<(SeatPlayer | null)[]>(
    () =>
      Array.from({ length: n }, (_, i) =>
        empty.includes(i)
          ? null
          : {
              id: i === 0 ? FIXTURE_USER_ID : `p${i}`,
              name: scene.anonymous && i > 0 ? `Player ${i + 1}` : NAMES[i],
              avatar: `https://smarter.poker/avatars/table/${scene.avatar ?? 'vip_wolf@2x.webp'}`,
              stack: facingNow && scene.aggressorAllIn && i === (scene.aggressor ?? 2) ? 0 : 93.23,
              status:
                facingNow && scene.aggressorAllIn && i === (scene.aggressor ?? 2)
                  ? 'all_in'
                  : 'active',
              holeCards: i === 0 ? DECK.slice(0, scene.heroCards ?? 2) : DECK.slice(0, 2),
              showCards: i === 0,
              isHero: i === 0,
            }
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      n,
      empty.join(','),
      scene.anonymous,
      scene.avatar,
      scene.heroCards,
      facingNow,
      scene.aggressorAllIn,
      scene.aggressor,
    ]
  );
  const lastActions = players.map((_, i) =>
    facing
      ? i === aggressor
        ? scene.aggressorAllIn
          ? 'all_in'
          : 'raise'
        : i > 0 && i < aggressor
          ? 'call'
          : null
      : null
  );
  const lastBetAmounts = players.map((_, i) =>
    facing ? (i === aggressor ? 20 : i > 0 && i < aggressor ? 4 : 0) : 0
  );

  // The table's gate: one map, emptied at an anonymous table (TablePage).
  const ownNoted = useMemo(
    () => new Map(Object.entries(scene.notes).map(([id, note]) => [id, note.color ?? 'none'])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [JSON.stringify(scene.notes)]
  );
  const noted = scene.anonymous ? NONE : ownNoted;
  const preview = useSeatNotePreview(!scene.anonymous);
  useNotedPlayerSatDown({
    tableId: 'fixture-table',
    viewerId: FIXTURE_USER_ID,
    players,
    noted,
    engineReady: true,
  });
  const facedSeat = facedAggressorSeat({
    players,
    lastActions,
    lastBetAmounts,
    currentBet: facing ? 20 : 0,
    heroSeat: 1,
    isHeroTurn: scene.action !== 'waiting',
  });
  const faced = facedSeat ? players[facedSeat - 1] : null;
  const facedNoted = faced && noted.has(faced.id) ? faced : null;

  return (
    <div className="multi-table-page">
      <div className="multi-table-page__container" style={{ transform: 'none' }}>
        <div className="multi-table-page__table-slot multi-table-page__table-slot--active">
          <div
            className="table-page table-page--embedded"
            data-seats={n}
            data-hole-card-count={scene.heroCards ?? 2}
            data-hero="true"
            data-hero-action={scene.action === 'waiting' ? 'waiting' : 'active'}
            style={{ background: '#080808' }}
          >
            {/* The furniture that shares the band above the action bar. */}
            <button className="chat-collapsed" aria-label="Open Chat">
              <img
                className="chat-collapsed__icon-img"
                alt=""
                src="https://smarter.poker/buttons/black/icon-chat.webp"
              />
            </button>
            <TableHUD
              bottomLeft={
                <div className="hud-bl-row">
                  <PreviousHandCard handNumber={4283504} />
                  <TimebankCounter count={4} />
                </div>
              }
            />
            <div className="table-container">
              <div
                className="table-scaler"
                ref={scalerRef}
                style={{ '--table-w': `${size.w}px`, '--table-h': `${size.h}px` } as never}
              >
                {/* The felt the table's wager solver measures against. */}
                <div className="table-surface">
                  <div className="community-area" />
                </div>
                {positions.map((p, i) => {
                  const player = players[i];
                  const hasNote = !!player && !player.isHero && noted.has(player.id);
                  // Where TablePage rests this chair's wager: inboard, on the felt.
                  const markerSize = {
                    ...size,
                    railBets: width <= 480,
                    portraitTags: width <= 768 && innerHeight > innerWidth,
                  };
                  const pod = seatPodPx(width, i === 0, size.w, {
                    seats: n,
                    canvasHeightPx: size.h,
                  });
                  const bet = betChipOffsetPx(p, markerSize, pod);
                  const collect = chipCollectOffsetPx(p, markerSize, pod);
                  return (
                    <div
                      key={i}
                      className={`seat-wrapper${scene.dim && i !== 0 ? ' seat-wrapper--dim' : ''}${
                        i === 0 ? ' seat-wrapper--hero' : ''
                      }${p.y < 20 ? ' seat-wrapper--top seat-wrapper--cap' : ''}`}
                      data-seat-wrapper={i + 1}
                      style={
                        {
                          left: `${p.x}%`,
                          top: `${p.y}%`,
                          '--bet-offset-x': `${bet.x}px`,
                          '--bet-offset-y': `${bet.y}px`,
                          '--collect-dx': `${collect.x}px`,
                          '--collect-dy': `${collect.y}px`,
                        } as never
                      }
                    >
                      <SeatSlot
                        seatNumber={i + 1}
                        player={player}
                        position={i === 1 ? 'SB' : i === 2 ? 'BB' : null}
                        isActive={i === 0 && scene.action !== 'waiting'}
                        lastAction={lastActions[i] as never}
                        lastBetAmount={lastBetAmounts[i]}
                        bigBlind={2}
                        handStrength={i === 0 ? 'Two Pair' : undefined}
                        hasNote={hasNote}
                        noteColor={player ? noted.get(player.id) : undefined}
                        onNoteOpen={
                          hasNote && player ? (anchor) => preview.toggle(player, anchor) : undefined
                        }
                        noteOpen={!!player && preview.target?.playerId === player.id}
                        onAvatarClick={() => {
                          const w = window as unknown as { __avatarClicks: number[] };
                          (w.__avatarClicks ??= []).push(i + 1);
                        }}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="action-panel-wrapper">
              {facedNoted && !raiseOpen && (
                <DecisionNoteStrip
                  viewerId={FIXTURE_USER_ID}
                  opponentId={facedNoted.id}
                  opponentName={facedNoted.name}
                  color={noted.get(facedNoted.id)}
                />
              )}
              {scene.action === 'waiting' ? (
                <PreActionBar
                  canCheck
                  currentBet={0}
                  isMyTurn={false}
                  preAction={null}
                  onPreActionChange={() => undefined}
                />
              ) : (
                <ActionPanel
                  canFold
                  canCheck={!facing}
                  canCall={facing}
                  canRaise
                  canAllIn
                  callAmount={facing ? 20 : 0}
                  minRaise={facing ? 40 : 4}
                  maxRaise={93.23}
                  pot={26}
                  bigBlind={2}
                  currentBet={facing ? 20 : 0}
                  onRaiseModeChange={setRaiseOpen}
                  onAction={(action) => {
                    const w = window as unknown as { __actions: string[] };
                    (w.__actions ??= []).push(String(action));
                  }}
                  isMyTurn
                />
              )}
            </div>
            {preview.target && noted.has(preview.target.playerId) && (
              <SeatNotePreview
                viewerId={FIXTURE_USER_ID}
                target={preview.target}
                color={noted.get(preview.target.playerId)}
                onClose={preview.close}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

(window as unknown as { __noteDialog: typeof usePlayerNoteDialogStore }).__noteDialog =
  usePlayerNoteDialogStore;
createRoot(document.getElementById('root')!).render(
  <ConsoleSkinProvider value="smarterdesign">
    <ToastProvider>
      <Scene />
    </ToastProvider>
  </ConsoleSkinProvider>
);
