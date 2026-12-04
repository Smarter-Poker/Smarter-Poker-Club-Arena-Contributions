/**
 * Smarter HUD render harness: the REAL seat, board, pot and corner tiles of a live table (the same
 * components and stylesheets tests/e2e/support/portraitRailScene.tsx draws), with made-up players, inside
 * the real PlayerHudProvider. The engine is stood in by fixtures (entry.tsx); nothing reaches a service.
 *
 * <html data-seats="6|9" data-spectator="true|false" data-jackpot="none|mini"
 *       data-actions="some|all|none" data-dealer="0..8"> selects the table: who has acted (and so who
 * has an action tag and a bet on the felt) and which chair holds the dealer button.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import SeatSlot, { type Card } from '../../../src/components/table/SeatSlot';
import CommunityCards from '../../../src/components/table/CommunityCards';
import DealerButton from '../../../src/components/table/DealerButton';
import { seatLayoutFor } from '../../../src/lib/tableSeatGeometry';
import {
  boardCardWidthPx,
  tabledCardWidthPx,
  fitSeatToViewport,
  portraitTableTransform,
  portraitBoardWidthOfFeltPct,
  seatPodPx,
  betChipOffsetPx,
  chipCollectOffsetPx,
} from '../../../src/components/table/tableGeometry';
import { useProtectedCardLayout } from '../../../src/hooks/useProtectedCardLayout';
import BadBeatJackpot from '../../../src/components/table/BadBeatJackpot';
import PreActionBar from '../../../src/components/table/PreActionBar';
import PotDisplay from '../../../src/components/table/PotDisplay';
import PreviousHandCard from '../../../src/components/table/PreviousHandCard';
import TableHUD from '../../../src/components/table/TableHUD';
import TimebankCounter from '../../../src/components/table/TimebankCounter';
import lobbyArt from '../../../src/assets/lobby-button.webp';
import brandLogo from '../../../src/assets/smarter-poker-letter-logo.png';
import skin from '../../../src/assets/tables/skin_carbon_red.png';
import { PlayerHudDock } from '../../../src/components/hud/PlayerHudDock';
import { FIXTURE_NAMES } from './fixtures';

const AVATARS = ['vip_wolf@2x.webp', 'vip_aztec_warrior@2x.webp'];

export function HudScene() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 300, h: 650 });
  const [armed, setArmed] = useState<'fold' | 'check' | 'call' | 'callAny' | null>(null);
  // shoot.mjs changes data-actions and data-dealer on a live page and says so with this event.
  const [, redraw] = useState(0);
  useEffect(() => {
    const again = () => redraw((count) => count + 1);
    window.addEventListener('hud-scene', again);
    return () => window.removeEventListener('hud-scene', again);
  }, []);
  const data = document.documentElement.dataset;
  const n = Number(data.seats || 9);
  const spectator = data.spectator === 'true';
  const jackpot = data.jackpot || 'none';
  const actions = data.actions || 'some';
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setSize({ w: entry.contentRect.width, h: entry.contentRect.height })
    );
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  useProtectedCardLayout(ref, JSON.stringify(size), 'fixture:1001');
  const width = innerWidth;
  const markerSize = {
    ...size,
    railBets: width <= 480,
    portraitTags: width <= 768 && innerHeight > innerWidth,
    portraitTaper: spectator ? 0 : undefined,
  };
  const seats = seatLayoutFor(n).map((p) =>
    fitSeatToViewport(
      p,
      { ...size, portraitTaper: spectator ? 0 : undefined },
      width,
      seatPodPx(width, p.y === 100, size.w, { seats: n, canvasHeightPx: size.h }),
      ref.current?.getBoundingClientRect().left,
      n
    )
  );
  const board = [
    { rank: 'K', suit: 'spades' },
    { rank: '4', suit: 'spades' },
    { rank: '6', suit: 'clubs' },
  ] as Card[];
  // data-hole="5" deals the hero a five-card Omaha hand: the widest row of cards a phone carries.
  const holeCount = Number(data.hole || 2);
  const hole = (
    [
      { rank: 'A', suit: 'hearts' },
      { rank: 'Q', suit: 'hearts' },
      { rank: 'J', suit: 'spades' },
      { rank: 'T', suit: 'spades' },
      { rank: '9', suit: 'diamonds' },
    ] as Card[]
  ).slice(0, holeCount);
  return (
    <div className="multi-table-page">
      <div className="multi-table-page__tab-bar-wrapper">
        <div className="table-tab-bar">
          <button className="table-tab-bar__tab table-tab-bar__tab--active">NLH 1/2</button>
        </div>
        <button className="mtp-lobby-btn" aria-label="Open Lobby">
          <img className="mtp-lobby-btn__img" src={lobbyArt} alt="" draggable={false} />
        </button>
      </div>
      <div className="multi-table-page__container" style={{ transform: 'none' }}>
        <div className="multi-table-page__table-slot multi-table-page__table-slot--active">
          <div
            className="table-page table-page--embedded"
            data-seats={n}
            data-hole-card-count={holeCount}
            data-kill-enabled="false"
            data-hero={spectator ? 'false' : 'true'}
            data-hero-action="waiting"
            data-bbj-mini={jackpot === 'mini' ? '1' : '0'}
            style={{ background: '#080808' }}
          >
            <button className="chat-collapsed" aria-label="Open Chat">
              <img
                className="chat-collapsed__icon-img"
                src="https://fixture.supabase.co/storage/v1/object/public/assets/buttons/black/icon-chat.webp"
                alt=""
              />
            </button>
            <TableHUD
              bottomLeft={
                <div className="hud-bl-row">
                  <PreviousHandCard handNumber={1000} />
                  <TimebankCounter count={4} />
                </div>
              }
            />
            {jackpot !== 'none' && (
              <BadBeatJackpot
                amount={33073}
                miniAmount={jackpot === 'mini' ? 425 : null}
                qualifyingHand="Quads"
              />
            )}
            <div className="table-container">
              <div
                className="table-scaler"
                ref={ref}
                style={
                  {
                    '--table-w': `${size.w}px`,
                    '--table-h': `${size.h}px`,
                    '--sp-tabled-card-w': `${tabledCardWidthPx(size.w, width, width <= 480 && size.h > size.w && !spectator, n, innerHeight > innerWidth)}px`,
                    '--sp-board-card-w': `${boardCardWidthPx(size.w, width, width <= 480 && size.h > size.w && !spectator)}px`,
                    '--sp-taper-board-width': `${portraitBoardWidthOfFeltPct(spectator ? 0 : undefined)}%`,
                    '--sp-table-taper': portraitTableTransform({
                      ...size,
                      portraitTaper: spectator ? 0 : undefined,
                    }),
                  } as CSSProperties
                }
              >
                <img className="table-art" src={skin} alt="" />
                <div className="table-surface">
                  <div className="community-area">
                    <CommunityCards cards={board} stage="flop" playSounds={false} />
                  </div>
                  <div className="table-brand">
                    <img className="table-brand__logo" src={brandLogo} alt="" />
                    <div className="table-brand__meta">
                      <span className="table-brand__line table-brand__line--identity">
                        <span className="table-brand__club">
                          <span className="table-brand__club-name">Sample Club</span>
                        </span>
                      </span>
                      <span className="table-brand__line table-brand__line--level">
                        <span className="table-brand__game">Classic NLH 1/2</span>
                      </span>
                      <span className="table-brand__line table-brand__line--hand">Hand #1001</span>
                    </div>
                  </div>
                </div>
                <div className="pot-area">
                  <PotDisplay mainPot={36} bigBlind={2} />
                </div>
                {seats.map((p, i) => {
                  const pod = seatPodPx(width, i === 0, size.w, {
                    seats: n,
                    canvasHeightPx: size.h,
                  });
                  const bet = betChipOffsetPx(p, markerSize, pod);
                  const collect = chipCollectOffsetPx(p, markerSize, pod);
                  const acted = actions === 'all' ? i > 0 : actions === 'some' && i % 2 === 1;
                  return (
                    <div
                      key={i}
                      className={`seat-wrapper${i === 0 ? ' seat-wrapper--hero' : ''}${p.y < 20 ? ' seat-wrapper--top seat-wrapper--cap' : ''}`}
                      style={
                        {
                          left: `${p.x}%`,
                          top: `${p.y}%`,
                          '--bet-offset-x': `${bet.x}px`,
                          '--bet-offset-y': `${bet.y}px`,
                          '--collect-dx': `${collect.x}px`,
                          '--collect-dy': `${collect.y}px`,
                        } as CSSProperties
                      }
                    >
                      <SeatSlot
                        seatNumber={i + 1}
                        player={{
                          id: i === 0 && !spectator ? 'viewer' : `p${i === 0 ? n : i}`,
                          name: i === 0 && spectator ? 'GoldRush' : FIXTURE_NAMES[i],
                          avatar: `https://smarter.poker/avatars/table/${AVATARS[i % 2]}`,
                          stack: 180 + i * 23.5,
                          status: 'active',
                          holeCards: hole,
                          showCards: i === 0 && !spectator,
                          isHero: i === 0 && !spectator,
                        }}
                        position={i === 1 ? 'SB' : i === 2 ? 'BB' : null}
                        isActive={false}
                        lastAction={acted ? (i % 4 === 1 ? 'raise' : 'call') : null}
                        lastBetAmount={acted ? 12 : 0}
                        bigBlind={2}
                      />
                    </div>
                  );
                })}
                <DealerButton
                  dealerVisualIndex={Number(data.dealer ?? 0)}
                  seatPositions={seats}
                  isVisible={true}
                  playSounds={false}
                />
              </div>
            </div>
            <div className="action-panel-wrapper">
              {spectator ? (
                <div className="spectator-footer-bar">
                  <span className="spectator-footer-bar__label">Spectating</span>
                </div>
              ) : (
                <PreActionBar
                  canCheck
                  currentBet={0}
                  isMyTurn={false}
                  preAction={armed}
                  onPreActionChange={setArmed}
                />
              )}
            </div>
            <PlayerHudDock />
          </div>
        </div>
      </div>
    </div>
  );
}
