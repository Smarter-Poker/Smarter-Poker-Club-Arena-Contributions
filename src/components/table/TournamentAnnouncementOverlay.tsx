import React, { useState, useEffect, useRef } from 'react';
import './TournamentAnnouncementOverlay.css';

interface TournamentAnnouncementProps {
  type:
    | 'hand_for_hand'
    | 'bubble_burst'
    | 'satellite_seats_awarded'
    | 'final_table'
    | 'level_up'
    | 'seven_deuce_bounty'
    | 'bounty_collected'
    | 'mystery_bounty_revealed'
    | null;
  data?: any;
  /** Stable state object for this event, independent of parent render churn. */
  eventIdentity?: object | null;
  onDismiss: () => void;
}

/** 20 -> "20th", 1 -> "1st": the left-over place, in the overlay's Title Case. */
function ordinalPlace(place: number): string {
  const tens = place % 100;
  const suffix =
    tens >= 11 && tens <= 13
      ? 'th'
      : place % 10 === 1
        ? 'st'
        : place % 10 === 2
          ? 'nd'
          : place % 10 === 3
            ? 'rd'
            : 'th';
  return `${place}${suffix}`;
}

/**
 * "ALL 19 SEATS AWARDED" (Dan 2026-12-08): the satellite finish, sent once by
 * the engine (satellite_seats_awarded) when every seat is decided. Seat
 * counts and the left over come from the verified settlement receipt; the
 * left over is chips or Diamonds, never written with a currency sign.
 */
export function satelliteSeatsAwardedCopy(data: any): { title: string; subtitle: string } {
  const seats = Number(data?.seats);
  const title =
    Number.isSafeInteger(seats) && seats > 0 ? `All ${seats} Seats Awarded` : 'All Seats Awarded';
  const place = Number(data?.leftOverPlace);
  const value = Number(data?.leftOverValue);
  const subtitle =
    Number.isSafeInteger(place) && place > 0 && Number.isFinite(value) && value > 0
      ? `${ordinalPlace(place)} Place Receives The ${
          Number.isInteger(value) ? value : value.toFixed(2)
        } Left Over`
      : 'Every Seat Is Decided - Congratulations To All Qualifiers';
  return { title, subtitle };
}

const TournamentAnnouncementOverlay: React.FC<TournamentAnnouncementProps> = ({
  type,
  data,
  eventIdentity,
  onDismiss,
}) => {
  const [visible, setVisible] = useState(false);
  // CA-5 BUG FIX: the inner setTimeout(onDismiss, 500) inside the outer auto-dismiss
  // callback had no ref — clearTimeout(timer) on the outer one doesn't cancel it.
  // Added dismissCallbackTimerRef so unmount cancels both.
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dismissCallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * THE STUCK-BANNER BUG (Dan 2026-08-27: "announcements ... sometimes glitch
   * and stay on the screen").
   *
   * `onDismiss` used to be in the auto-dismiss effect's dependency array. Its
   * call site passes an INLINE arrow (`onDismissAnnouncement={() =>
   * setAnnouncement(null)}`) through a parent that re-renders on every engine
   * websocket tick, so the prop had a new identity many times a second. Every
   * one of those re-renders tore the effect down and re-ran it, which cleared
   * the pending auto-dismiss timer and started a fresh full-length one. On a
   * busy table the timer could therefore never reach zero and the banner sat on
   * the felt until the component unmounted.
   *
   * The callback now lives in a ref. The timer follows `type` and the stable
   * event identity, so a replacement of the same type gets its full display
   * and cancels the previous event's fade callback. The callback's identity is
   * irrelevant. (The call site is ALSO stabilised with useCallback and the
   * parent memoised — belt and braces, because a future prop could re-introduce
   * the churn and this component must not care.)
   */
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  // Unmount guard
  useEffect(() => {
    return () => {
      if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
      if (dismissCallbackTimerRef.current) clearTimeout(dismissCallbackTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!type) {
      // (c) The banner is gone; the next announcement must fade IN, not
      // inherit a stale `visible` and appear with no transition. Without this
      // reset an announcement dismissed by the parent left `visible` true.
      setVisible(false);
      return;
    }
    setVisible(true);
    dismissTimerRef.current = setTimeout(
      () => {
        dismissTimerRef.current = null;
        setVisible(false);
        dismissCallbackTimerRef.current = setTimeout(() => {
          dismissCallbackTimerRef.current = null;
          onDismissRef.current();
        }, 500); // Wait for fade-out
      },
      // Dan 2026-08-23: a level change is INFORMATION, not an event. It gets
      // the short banner treatment and gets out of the way; the moments that
      // genuinely deserve the table's full attention keep the long beat.
      type === 'level_up' ? 2600 : type === 'mystery_bounty_revealed' ? 5000 : 4000
    );
    return () => {
      // (b) BOTH timers. The cleanup used to clear only the outer one, so a
      // type change during the 500ms fade left the inner callback armed and it
      // dismissed the announcement that had just replaced it.
      if (dismissTimerRef.current) {
        clearTimeout(dismissTimerRef.current);
        dismissTimerRef.current = null;
      }
      if (dismissCallbackTimerRef.current) {
        clearTimeout(dismissCallbackTimerRef.current);
        dismissCallbackTimerRef.current = null;
      }
    };
  }, [type, eventIdentity]);

  if (!type) return null;

  /* #SMARTERDESIGN INK (2026-11-28). The accent each beat paints its title,
     icon glow and rule in is a table palette token
     (docs/SMARTERDESIGN-TABLE-PALETTE.md): ice for the bubble warning and the
     mystery envelope, the strongest ice for the final table, the lit blue
     #45adff the console prints numerals in for a level change, and green and
     red only where the beat is a real win (in the money) or a knockout. The
     brass and gold these beats used to carry were re-inked by an attribute
     override in the stylesheet; the colour is now right at its source and the
     override is gone. This overlay is felt cinematics, not a card, so it is
     inked rather than framed - the same ruling BombPotOverlay carries. */
  const config: Record<string, { icon: string; title: string; subtitle: string; color: string }> = {
    hand_for_hand: {
      icon: 'H',
      title: 'Hand For Hand',
      subtitle: 'All Tables Play One Hand At A Time - Bubble Approaching!',
      color: 'var(--sd-ice)',
    },
    bubble_burst: {
      icon: 'W',
      title: 'Bubble Burst!',
      subtitle: 'Congratulations - All Remaining Players Are In The Money!',
      color: '#3fb950',
    },
    satellite_seats_awarded: {
      icon: 'S',
      ...satelliteSeatsAwardedCopy(data),
      color: '#3fb950',
    },
    final_table: {
      icon: 'FT',
      title: 'Final Table',
      subtitle: `${data?.playersRemaining || 'All'} Players Remain - Final Table Begins!`,
      color: 'var(--sd-ice-strong)',
    },
    level_up: {
      icon: '⬆',
      /**
       * Dan 2026-08-25 (binding): "blind levels on the screen are never
       * increasing... still says LEVEL 1 even though it's clearly LEVEL 2."
       *
       * `data.level` is now the HUMAN level (1-based). It used to be handed
       * straight through from the engine broadcast, where it is the 0-BASED
       * structure index, so this banner was permanently one behind the felt
       * masthead beside it — announcing "LEVEL 1" at the exact moment the
       * blinds became level 2's. The +1 is applied once, at the emit site in
       * TablePage (`level_up` handler), so there is a single place that knows
       * the engine's indexing. Do not add another +1 here.
       *
       * `??` not `||`: a genuine 0 must not be laundered into 1, it must look
       * wrong so the indexing bug cannot hide again.
       */
      title: `Level ${data?.level ?? '-'}`,
      subtitle: `Blinds: ${data?.smallBlind ?? '-'}/${data?.bigBlind ?? '-'}${data?.ante ? ` Ante: ${data.ante}` : ''}`,
      color: '#45adff',
    },
    bounty_collected: {
      icon: '◎',
      title: data?.mode === 'pko' ? 'Bounty Claimed' : 'Knockout!',
      subtitle: (() => {
        // Title Case, like every other line on this overlay (popup law, Dan
        // 2026-08-20). These two dynamic lines were the only ones printed in
        // lower case.
        const who = data?.knockerName || 'A Player';
        const victim = data?.eliminatedName
          ? ` Knocked Out ${data.eliminatedName}`
          : ' Scored A Knockout';
        const amt = data?.amount != null ? ` - Collected ${data.amount}` : '';
        const head = data?.addedToHead > 0 ? ` (+${data.addedToHead} Onto Their Own Head)` : '';
        return `${who}${victim}${amt}${head}`;
      })(),
      color: '#f02849',
    },
    mystery_bounty_revealed: {
      icon: '◈',
      title: 'Mystery Bounty!',
      subtitle: (() => {
        const who = data?.knockerName || 'A Player';
        const victim = data?.playerName || data?.eliminatedName;
        const amt = data?.amount != null ? `${data.amount}` : 'A Mystery Prize';
        const big =
          data?.avgBounty && data?.amount && Number(data.amount) >= Number(data.avgBounty) * 3
            ? ' - Jackpot!'
            : '';
        return victim
          ? `${who} Opened ${victim}'s Envelope: ${amt}${big}`
          : `${who} Revealed ${amt}${big}`;
      })(),
      color: 'var(--sd-ice)',
    },
    seven_deuce_bounty: {
      icon: '72',
      title: 'Seven-Deuce Bounty',
      subtitle: data?.winnerName
        ? `${data.winnerName} Won With 7-2 - Collected ${data?.amount ?? ''} From The Table`
        : `Won With 7-2 - Collected ${data?.amount ?? ''} From The Table`,
      color: '#f02849',
    },
  };

  const c = config[type] || config.level_up;

  /**
   * Dan 2026-08-23: "when the level goes up there should be a small pop up
   * that announces it and then disappears. Currently it blocks the whole
   * screen."
   *
   * A blind change happens every few minutes for the whole life of a
   * tournament. Blacking out the felt, blurring the cards and stopping the
   * eye for it - which is what the full-bleed treatment did - is the wrong
   * weight for something that routine, and it lands right when a player is
   * trying to read the board. It now rides in as a compact banner at the top
   * of the table: never covers the cards, never blurs anything, never takes
   * pointer events, and leaves on its own.
   *
   * The rare, genuinely dramatic beats - the bubble bursting, the final table
   * forming, a mystery bounty opening - keep the cinematic treatment, because
   * those happen once.
   */
  const compact = type === 'level_up';

  return (
    <div
      className={`tournamentAnnouncement ${compact ? 'compact' : ''} ${type === 'final_table' ? 'finalTableAnnouncement' : ''} ${visible ? 'visible' : ''}`}
      style={{ '--accent-color': c.color } as React.CSSProperties}
      role="status"
      aria-live="polite"
    >
      <div className="announcementContent">
        <div className="announcementIcon">{c.icon}</div>
        <div className="announcementText">
          <div className="announcementTitle">{c.title}</div>
          <div className="announcementSubtitle">{c.subtitle}</div>
        </div>
      </div>
    </div>
  );
};

export default TournamentAnnouncementOverlay;
