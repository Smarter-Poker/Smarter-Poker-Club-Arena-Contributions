/**
 * Offline React canary harness for `tests/e2e/table-proportions.spec.ts`.
 *
 * Mounts the real table subcomponents inside a single-observer
 * `TableScalerContext.Provider` (mirroring `TablePage.tsx`) so Playwright can
 * drive real Chromium viewport resizes and verify:
 *   1. Zero uncaught `pageerror`s / React #185 (maximum update depth) loops.
 *   2. Exactly ONE `ResizeObserver` observes `.table-scaler`.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  TableScalerContext,
  type TableScalerSize,
} from '../../../src/components/table/tableScalerContext';
import { DealerButton } from '../../../src/components/table/DealerButton';
import { EquityBadgeLayer } from '../../../src/components/table/EquityBadgeLayer';
import HeroVpipTracker from '../../../src/components/table/HeroVpipTracker';
import { ActionTimerRing } from '../../../src/components/table/ActionTimerRing';
import { ChipAnimationManager } from '../../../src/components/table/ChipAnimation';
import { BombPotOverlay } from '../../../src/components/table/BombPotOverlay';
import { PORTRAIT_CARD_LANE_MAX_VIEWPORT_PX } from '../../../src/components/table/tableGeometry';

const SEATS = [
  { x: 50, y: 100 },
  { x: 10, y: 75 },
  { x: 10, y: 25 },
  { x: 50, y: 6 },
  { x: 90, y: 25 },
  { x: 90, y: 75 },
];

const BADGES = [
  { seatNumber: 1, equity: 68.4, exact: true, order: ['above' as const, 'right' as const] },
  { seatNumber: 4, equity: 31.6, exact: true, order: ['right' as const, 'left' as const] },
];

function CanaryTable() {
  const tableScalerRef = useRef<HTMLDivElement | null>(null);
  const [scalerSize, setScalerSize] = useState<{ w: number; h: number }>({ w: 320, h: 571 });
  const [dealerIdx, setDealerIdx] = useState(0);

  useEffect(() => {
    const el = tableScalerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (!r || r.width <= 0 || r.height <= 0) return;
      setScalerSize((prev) =>
        Math.abs(prev.w - r.width) < 1 && Math.abs(prev.h - r.height) < 1
          ? prev
          : { w: r.width, h: r.height }
      );
      setDealerIdx((i) => (i + 1) % SEATS.length);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const sharedScalerSize = useMemo<TableScalerSize | null>(() => {
    if (scalerSize.w <= 0 || scalerSize.h <= 0) return null;
    const vw = typeof window === 'undefined' ? 1024 : window.innerWidth;
    const vh = typeof window === 'undefined' ? 768 : window.innerHeight;
    return {
      w: scalerSize.w,
      h: scalerSize.h,
      railBets: vw <= 480 && scalerSize.h > scalerSize.w,
      portraitTags: vw <= PORTRAIT_CARD_LANE_MAX_VIEWPORT_PX && vh > vw,
      portraitTaper: undefined,
    };
  }, [scalerSize.w, scalerSize.h]);

  return (
    <TableScalerContext.Provider value={sharedScalerSize}>
      <div className="table-page table-page--embedded" data-hero="true" data-seats="6">
        <div
          className="table-scaler"
          ref={tableScalerRef}
          style={
            {
              '--table-w': `${scalerSize.w}px`,
              '--table-h': `${scalerSize.h}px`,
            } as React.CSSProperties
          }
        >
          <div
            className="seat-wrapper seat-wrapper--hero"
            data-seat-wrapper="1"
            style={{ position: 'absolute', left: '50%', top: '86%', width: 96, height: 110 }}
          >
            <div className="seat seat--hero">
              <div className="seat__info" style={{ width: 96, height: 34 }}>
                Hero
                <ActionTimerRing timing={{ '--sp-timer-duration': '15' } as React.CSSProperties} />
              </div>
            </div>
          </div>
          <div
            className="seat-wrapper"
            data-seat-wrapper="4"
            style={{ position: 'absolute', left: '50%', top: '8%', width: 84, height: 96 }}
          >
            <div className="seat">
              <div className="seat__info" style={{ width: 84, height: 30 }}>
                Villain
              </div>
            </div>
          </div>
          <DealerButton
            dealerVisualIndex={dealerIdx}
            seatPositions={SEATS}
            isVisible={true}
            playSounds={false}
          />
          <EquityBadgeLayer badges={BADGES} boardCardCounts={[3]} remeasureKey="flop:3:0:0:1" />
          <HeroVpipTracker
            tableId="canary-table-1"
            heroSeated={true}
            isTournament={false}
            handNumber={5}
            heroPos={SEATS[0]}
          />
        </div>
        <ChipAnimationManager animations={[]} floats={[]} />
        <BombPotOverlay tableId="canary-table-1" playSounds={false} />
      </div>
    </TableScalerContext.Provider>
  );
}

const mount = document.getElementById('canary-root');
if (mount) {
  createRoot(mount).render(<CanaryTable />);
}
