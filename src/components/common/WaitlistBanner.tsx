/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  WAITLIST BANNER — Multi-Table Queue Position Indicator (#11, v2.0)
 * ═══════════════════════════════════════════════════════════════════════════════
 * Subscribes to WAITLIST_POSITION_CHANGED via masterBus and displays floating
 * animated badges showing queue position for ALL tables the user is waiting on.
 *
 * v2.0: Supports multiple simultaneous waitlists with stacked display.
 */

import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { masterBus } from '../../core/MasterBus';
import { useMasterBusSubscription } from '../../hooks/useMasterBusSubscription';

interface WaitlistInfo {
  tableId: string;
  position: number;
  tableName: string;
  waitingCount?: number;
}

interface DeferredSeatOffer {
  tableId: string;
  tableName?: string;
  sourceTableId?: string;
  expiresAtMs: number;
  offer: Record<string, unknown>;
}

/**
 * NO "SEAT HELD" POPUP (Dan 2026-10-12): "there is not point to have a pop up
 * with 'This seat is reserved click to take it.' That's already assumed and
 * doesn't need a pop up."
 *
 * This banner shows live queue position ("You Are #1 In Line - You're Next!")
 * and, when the player is mid-hand at another table in single-table mode, a
 * pinned deferred-navigation countdown strip with a 1-tap "Go To Seat" button.
 */
export default function WaitlistBanner() {
  const navigate = useNavigate();
  const [waitlistEntries, setWaitlistEntries] = useState<Map<string, WaitlistInfo>>(new Map());
  const prevPositionsRef = useRef<Map<string, number>>(new Map());
  const [deferredOffer, setDeferredOffer] = useState<DeferredSeatOffer | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!deferredOffer) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (current >= deferredOffer.expiresAtMs) {
        setDeferredOffer(null);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [deferredOffer]);

  useMasterBusSubscription('WAITLIST_SEAT_OFFERED', (payload) => {
    const { tableId } = payload || ({} as any);
    if (!tableId) return;
    prevPositionsRef.current.delete(tableId);
    setWaitlistEntries((prev) => {
      if (!prev.has(tableId)) return prev;
      const next = new Map(prev);
      next.delete(tableId);
      return next;
    });
  });

  useMasterBusSubscription('WAITLIST_SEAT_DEFERRED', (payload) => {
    if (!payload?.tableId || !payload?.offer) return;
    if (Date.now() >= payload.expiresAtMs) return;
    setDeferredOffer({
      tableId: payload.tableId,
      tableName: payload.tableName,
      sourceTableId: payload.sourceTableId,
      expiresAtMs: payload.expiresAtMs,
      offer: payload.offer,
    });
    setNowMs(Date.now());
  });

  useMasterBusSubscription('WAITLIST_SEAT_DEFERRED_CLEARED', () => {
    setDeferredOffer(null);
  });

  useMasterBusSubscription('HAND_COMPLETED', (payload) => {
    setDeferredOffer((prev) => {
      if (!prev) return null;
      const completedTableId = payload?.tableId;
      if (completedTableId && prev.sourceTableId && completedTableId !== prev.sourceTableId) {
        return prev;
      }
      return null;
    });
  });

  useMasterBusSubscription('TABLE_SEATED', (payload) => {
    if (payload?.tableId && deferredOffer?.tableId === payload.tableId) {
      setDeferredOffer(null);
    }
  });

  useMasterBusSubscription('WAITLIST_POSITION_CHANGED', (payload) => {
    const { tableId, position, tableName, waitingCount } = payload || ({} as any);
    if (!tableId) return;
    const prevPos = prevPositionsRef.current.get(tableId);
    if (position === 1 && typeof prevPos === 'number' && prevPos > 1) {
      masterBus.emit('SHOW_TOAST', {
        severity: 'info',
        message: 'You Are #1 On The Waitlist - Get Ready',
        source: 'WaitlistBanner',
        durationMs: 5000,
      });
      void import('../../services/SoundService')
        .then(({ soundService, haptic }) => {
          soundService.playSeatTaken();
          haptic.light();
        })
        .catch(() => {
          /* Best-effort chime never blocks queue display. */
        });
    }
    if (position && position > 0) {
      prevPositionsRef.current.set(tableId, position);
    } else {
      prevPositionsRef.current.delete(tableId);
    }
    setWaitlistEntries((prev) => {
      const next = new Map(prev);
      if (position && position > 0) {
        next.set(tableId, { tableId, position, tableName, waitingCount });
      } else {
        /* Position 0 means seated, removed, or holding a seat: none of them
           is a place in line. */
        next.delete(tableId);
      }
      return next;
    });
  });

  const dismiss = (tableId: string) => {
    setWaitlistEntries((prev) => {
      const next = new Map(prev);
      next.delete(tableId);
      return next;
    });
  };

  /* A card never claims a position the player does not hold. */
  const entries = Array.from(waitlistEntries.values()).filter((e) => e.position > 0);
  const deferredSecondsLeft = deferredOffer
    ? Math.max(0, Math.ceil((deferredOffer.expiresAtMs - nowMs) / 1000))
    : 0;
  const activeDeferred = deferredOffer && deferredSecondsLeft > 0 ? deferredOffer : null;

  if (entries.length === 0 && !activeDeferred) return null;

  return (
    <div
      className="waitlist-banner-stack"
      data-testid="waitlist-banner-stack"
      /**
       * MOBILE FIX 2026-08-28 — THIS BANNER SAT ON TOP OF THE ACTION ROW.
       *
       * It was `bottom: 80` with `zIndex: 9999`, mounted app-wide from
       * App.tsx. The action bar is `position: fixed; bottom: 0` with
       * `--sp-bottom-row-h: 52px` on mobile PLUS env(safe-area-inset-bottom)
       * — on a notched iPhone that band is ~86px tall, so 80 lands INSIDE
       * it, and 9999 beats `--z-action-panel: 100`. A player waiting on a
       * seat had fold / call / raise covered mid-hand by a banner about a
       * different table.
       *
       * Now it clears the action bar by construction: the same 52px +
       * safe-area the bar reserves, plus a 12px gap. z-index drops to the
       * token scale — above overlays, below modals and toasts — instead of
       * a number chosen to beat everything.
       */
      style={{
        position: 'fixed',
        bottom: 'calc(52px + env(safe-area-inset-bottom, 0px) + 12px)',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 300,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        maxWidth: 'min(90vw, 420px)',
      }}
    >
      {activeDeferred && (
        <div
          className="waitlist-banner-card waitlist-banner-card--deferred"
          data-testid="waitlist-deferred-offer-banner"
          style={{
            background:
              'linear-gradient(135deg, rgba(20, 42, 18, 0.96) 0%, rgba(10, 32, 48, 0.96) 100%)',
            backdropFilter: 'blur(20px) saturate(1.5)',
            WebkitBackdropFilter: 'blur(20px) saturate(1.5)',
            border: '1px solid rgba(74, 222, 128, 0.5)',
            borderRadius: 14,
            padding: '10px 16px',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            boxShadow: '0 8px 32px rgba(0, 0, 0, 0.55), 0 0 20px rgba(74, 222, 128, 0.2)',
            minWidth: 270,
          }}
        >
          <div style={{ flex: 1 }}>
            <div
              style={{ fontSize: '0.76rem', fontWeight: 800, color: '#e8ffe8', lineHeight: 1.3 }}
            >
              {`Seat Open At ${activeDeferred.tableName || 'Table'} - ${deferredSecondsLeft}s`}
            </div>
            <div style={{ fontSize: '0.62rem', color: '#9ed6b5', marginTop: 2 }}>
              Auto-Moving After This Hand
            </div>
          </div>
          <button
            type="button"
            data-testid="waitlist-go-to-seat-btn"
            onClick={() => {
              const target = activeDeferred;
              setDeferredOffer(null);
              masterBus.emit('WAITLIST_SEAT_DEFERRED_CLEARED', { tableId: target.tableId });
              navigate(`/table/${target.tableId}?buyin=1`, {
                state: { cashSeatOffer: target.offer },
              });
            }}
            style={{
              background: 'linear-gradient(180deg, #22c55e 0%, #16a34a 100%)',
              border: '1px solid rgba(255, 255, 255, 0.25)',
              borderRadius: 8,
              color: '#ffffff',
              fontSize: '0.72rem',
              fontWeight: 800,
              padding: '7px 12px',
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            Go To Seat
          </button>
        </div>
      )}

      {entries.map((entry, index) => {
        const spawnCallout =
          entry.waitingCount === 1
            ? '1/3 Waiting - 2 More Start Table 2'
            : entry.waitingCount === 2
              ? '2/3 Waiting - 1 More Starts Table 2'
              : null;
        return (
          <div
            key={entry.tableId}
            className="waitlist-banner-card"
            data-testid="waitlist-banner-card"
            style={{
              background:
                'linear-gradient(135deg, rgba(0, 20, 40, 0.95) 0%, rgba(10, 30, 60, 0.95) 100%)',
              backdropFilter: 'blur(20px) saturate(1.5)',
              WebkitBackdropFilter: 'blur(20px) saturate(1.5)',
              border: '1px solid rgba(0, 212, 255, 0.3)',
              cursor: 'default',
              borderRadius: 14,
              padding: '10px 20px',
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              boxShadow:
                '0 8px 32px rgba(0, 0, 0, 0.5), 0 0 20px rgba(0, 212, 255, 0.15), inset 0 1px 0 rgba(255, 255, 255, 0.08)',
              animation: `animationsWaitlistSlideUp 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275) ${index * 100}ms both`,
              minWidth: 260,
            }}
          >
            {/* Pulsing dot indicator */}
            <div
              style={{
                width: 10,
                height: 10,
                borderRadius: '50%',
                background: entry.position === 1 ? '#4ade80' : '#00d4ff',
                boxShadow:
                  entry.position === 1
                    ? '0 0 8px rgba(74, 222, 128, 0.7)'
                    : '0 0 8px rgba(0, 212, 255, 0.6)',
                animation: 'animationsWaitlistPulse 1.5s ease-in-out infinite',
                flexShrink: 0,
              }}
            />

            <div style={{ flex: 1 }}>
              <div
                style={{
                  fontSize: '0.72rem',
                  fontWeight: 800,
                  color: '#e0e8f0',
                  lineHeight: 1.3,
                }}
              >
                You Are{' '}
                <span
                  style={{
                    color: entry.position === 1 ? '#4ade80' : '#00d4ff',
                    fontSize: '0.85rem',
                  }}
                >
                  #{entry.position}
                </span>{' '}
                {entry.position === 1 ? "In Line - You're Next!" : 'In Line'}
              </div>
              {spawnCallout ? (
                <div
                  data-testid="waitlist-spawn-callout"
                  style={{
                    fontSize: '0.64rem',
                    fontWeight: 700,
                    color: '#fbbf24',
                    marginTop: 2,
                  }}
                >
                  {spawnCallout}
                </div>
              ) : null}
              {/* An empty line would only add a gap under the position. */}
              {entry.tableName ? (
                <div
                  style={{
                    fontSize: '0.62rem',
                    color: '#6a7a8a',
                    marginTop: 2,
                  }}
                >
                  {entry.tableName}
                </div>
              ) : null}
            </div>

            {/* Close button */}
            {/* 2026-08-28: was a 22x22 tap target with no accessible name —
                half the 44px floor, and a screen reader announced nothing.
                Painted size is unchanged; the hit area is expanded to 44x44
                with a pseudo-element, the pattern ActionPanel already uses for
                its raise-adjust buttons. */}
            <button
              onClick={() => dismiss(entry.tableId)}
              aria-label={
                entry.tableName
                  ? `Dismiss The Waitlist Notice For ${entry.tableName}`
                  : 'Dismiss The Waitlist Notice'
              }
              className="waitlist-banner__dismiss"
              style={{
                background: 'rgba(255, 255, 255, 0.05)',
                border: '1px solid rgba(255, 255, 255, 0.1)',
                borderRadius: '50%',
                width: 22,
                height: 22,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                color: '#5a6a7a',
                fontSize: '0.65rem',
                flexShrink: 0,
                transition: 'all 0.2s',
                position: 'relative',
              }}
              title="Dismiss"
            >
              <span aria-hidden="true">&times;</span>
            </button>
          </div>
        );
      })}

      <style>{`
                /* 44x44 hit area around the 22px dismiss dot (2026-08-28). */
                .waitlist-banner__dismiss::after {
                    content: '';
                    position: absolute;
                    top: 50%;
                    left: 50%;
                    width: 44px;
                    height: 44px;
                    transform: translate(-50%, -50%);
                }
            `}</style>
    </div>
  );
}
