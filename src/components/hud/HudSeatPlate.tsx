/**
 * THE SMARTER HUD SEAT PLATE (2026-12-03): one chrome tab clipped onto an opponent's name plate.
 *
 * WHAT IT PRINTS. A phone prints exactly two statistics, each WITH its short name, as whole numbers
 * ("VPIP 42  PFR 9"), over a three-light sample meter. From 600px it prints four and the hand count.
 * A number carries its tone as a colour AND a shape (down triangle, diamond, up triangle; see
 * playerHudText.ts), so colour is never the only signal. The sheet it opens keeps one decimal and the
 * hand count; the plate is the glance. Tapping the plate opens the player sheet.
 *
 * IT RENDERS NOTHING unless the engine answered this viewer with access 'vip' or 'trial', the viewer has
 * the HUD switched on, and the packet holds this seat. One formula for every seat: the plate takes a user
 * id and a name and has no other knowledge of who is sitting there.
 *
 * WHERE IT SITS. The portrait is never resized or covered (CLAUDE.md 10.7c). The plate is tucked a few
 * pixels BEHIND the name and stack plate so the two read as one unit, and it takes the first of these
 * places that is free, measured from the table's own elements on every pass:
 *   under       a strip the width of the name plate, hanging from its bottom edge;
 *   under-tag   the same strip below this chair's action tag, where a top chair on a phone prints its
 *               tag in that lane;
 *   beside      a narrow tab on the side of the name plate, two rows, towards the felt or away from it;
 *   high        the same tab one step up, beside the portrait, for a chair whose name plate has a
 *               neighbour on both sides and a bet in front of it;
 *   over        above the portrait and this chair's tag, where a top chair has open floor;
 * From 600px a tab towards the felt prints its four numbers in one column.
 * Every place prints each number WITH its short name (third pass, 2026-12-03): an unnamed number is
 * cryptic, so there is no numbers-only tab. Where no named place is free the plate stands down.
 * Within a hand a plate stays where it has settled and moves only when something lands on it. If a bet,
 * a tag, a card, the button or a neighbour takes every place, it STANDS DOWN (hidden, not tappable) until
 * one is free: a number is never worth covering the game. At a showdown the lane belongs to the hand
 * name, and the plate stands down until it clears (PlayerHud.css).
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { playerHudRenders } from '../../services/playerHud/PlayerHudService';
import {
  hudCount,
  hudPlateLabel,
  hudSampleWord,
  hudStatLabel,
  hudToneWord,
  hudWhole,
} from '../../services/playerHud/playerHudText';
import { usePlayerHudContext } from './playerHudContextValue';
import './PlayerHud.css';

export interface HudSeatPlateProps {
  playerId: string;
  playerName: string;
}

/** How many plate statistics a phone prints; the rest appear from 600px up. */
export const HUD_PLATE_PHONE_STATS = 2;
export const HUD_PLATE_MAX_STATS = 4;

/** Seat and felt elements a plate keeps clear of when it has to leave the lane under its name plate. */
const HUD_PLATE_KEEP_CLEAR = [
  '.pot-area *',
  '.community-cards__card',
  '.seat__bet-chips',
  '.dealer-button',
  '.seat__card',
  '.seat__info',
  '.seat__action',
  '.seat__position-badge',
  '.seat__bounty',
  '.seat__allin-puck',
  '.seat__sitout-badge',
  '.seat__net-win',
  '.seat__tb-active',
  '.seat__tb-armed',
  '.hud-plate',
  '.hud-key',
  '.hud-hint',
  '.chat-collapsed',
  '.table-tab-bar',
  '.mtp-lobby-btn',
  '.bbj-widget',
  '.prev-hand-card',
  '.tbc-widget',
  '.rabbit-hunt',
].join(', ');
const HUD_PLATE_REPLACE_MS = 250;
const HUD_PLATE_SETTLED_MS = 900;
/** A plate that left the lane under its name plate returns once the lane has stayed free this long. */
const HUD_PLATE_RETURN_MS = 2500;
/** A plate says so when it changes place, so a neighbour waiting for that place can take it. */
const HUD_PLATE_MOVED_EVENT = 'smarter-hud-plate-moved';
const HUD_PLATE_OUTBOARD_FROM_PX = 900;
/** From this width the plate is the wide block (PlayerHud.css, min-width: 600px). */
const HUD_PLATE_WIDE_FROM_PX = 600;

type Lane = 'lane' | 'inboard' | 'outboard' | 'outboardHigh' | 'inboardHigh' | 'over';
type Dock =
  | 'under'
  | 'under-tag'
  | 'beside'
  | 'beside-left'
  | 'high'
  | 'high-left'
  | 'over'
  | 'none';

/**
 * Do two boxes overlap? `slack` is how many pixels of overlap are let pass. The painted bust inside a
 * portrait's box is an estimate, so it is given a pixel (HUD_PLATE_BUST_SLACK_PX); everything else in
 * play is given none and must be CLEAR of the plate by a pixel (a negative slack), so a tag that pulses
 * or a figure that rounds the other way never touches it.
 */
function intersects(a: DOMRect, b: DOMRect, slack: number): boolean {
  if (a.width === 0 || b.width === 0) return false;
  return (
    a.left < b.right - slack &&
    b.left < a.right - slack &&
    a.top < b.bottom - slack &&
    b.top < a.bottom - slack
  );
}
const HUD_PLATE_BUST_SLACK_PX = 1;
const HUD_PLATE_CLEARANCE_PX = 1;

export function HudSeatPlate({ playerId, playerName }: HudSeatPlateProps) {
  const context = usePlayerHudContext();
  const registerSeat = context?.registerSeat;
  const isViewer = context?.viewerId === playerId;
  useEffect(() => {
    if (!registerSeat || isViewer || !playerId) return undefined;
    return registerSeat(playerId);
  }, [registerSeat, isViewer, playerId]);

  const hud = context?.hud;
  const access = hud?.packet?.access ?? null;
  const seat = hud && playerHudRenders(access) && hud.switchedOn ? hud.seatFor(playerId) : null;
  const visible = !!seat && !isViewer;

  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const plate = ref.current;
    const host = plate?.parentElement;
    if (!visible || !plate || !host) return undefined;
    const scaler = host.closest<HTMLElement>('.table-scaler');
    const page = host.closest<HTMLElement>('.table-page') ?? scaler ?? document.body;
    const ownInfo = () => host.querySelector<HTMLElement>(':scope > .seat__info');
    /** The plate's box as painted: the part tucked behind its own name plate is not on show. */
    const shown = (info: DOMRect | null): DOMRect => {
      const box = plate.getBoundingClientRect();
      if (!info || info.width === 0) return box;
      const dock = plate.dataset.dock;
      if (dock === 'under') {
        const top = Math.max(box.top, info.bottom);
        return new DOMRect(box.left, top, box.width, Math.max(0, box.bottom - top));
      }
      if (dock === 'beside') {
        const left = Math.max(box.left, info.right);
        return new DOMRect(left, box.top, Math.max(0, box.right - left), box.height);
      }
      if (dock === 'beside-left') {
        const right = Math.min(box.right, info.left);
        return new DOMRect(box.left, box.top, Math.max(0, right - box.left), box.height);
      }
      return box;
    };
    /** What the plate must never cover: seat and felt elements, the corner tiles, other busts. */
    const blocked = (): boolean => {
      const info = ownInfo();
      const mine = shown(info?.getBoundingClientRect() ?? null);
      if (mine.width === 0 || mine.height === 0) return false;
      // A tab that would leave the screen, or the table's own page, is not a place.
      if (mine.left < 0 || mine.right > window.innerWidth) return true;
      if (mine.top < Math.max(0, page.getBoundingClientRect().top)) return true;
      for (const other of page.querySelectorAll<HTMLElement>(HUD_PLATE_KEEP_CLEAR)) {
        if (other === plate || other === info || plate.contains(other)) continue;
        // A plate that is standing down is not on the table.
        if (other.dataset.dock === 'none' && other.classList.contains('hud-plate')) continue;
        if (intersects(mine, other.getBoundingClientRect(), -HUD_PLATE_CLEARANCE_PX)) return true;
      }
      for (const bust of page.querySelectorAll<HTMLElement>('.seat__avatar-img')) {
        // Every portrait, this chair's own included. A portrait's box has clear margin round the
        // painted bust: test the bust, not the box.
        const box = bust.getBoundingClientRect();
        const painted = new DOMRect(
          box.left + box.width * 0.2,
          box.top + box.height * 0.14,
          box.width * 0.6,
          box.height * 0.86
        );
        if (intersects(mine, painted, HUD_PLATE_BUST_SLACK_PX)) return true;
      }
      return false;
    };
    /**
     * Where this plate settled last. It is tried first, so a plate moves only when something lands on
     * it, and it goes back to the lane under its name plate only after that lane has stayed free for
     * HUD_PLATE_RETURN_MS: a tag that comes and goes moves a plate out once and back once, never to
     * and fro.
     */
    let settled: Lane | null = null;
    let laneFreeSince: number | null = null;
    let back: ReturnType<typeof setTimeout> | null = null;
    let applied = '';
    const whereNow = () =>
      `${plate.dataset.dock ?? ''}${plate.dataset.column ? ' column' : ''}${plate.dataset.compact ? ' compact' : ''}`;
    let announced = whereNow();
    const announce = () => {
      const now = whereNow();
      if (now === announced) return;
      announced = now;
      (scaler ?? host).dispatchEvent(new CustomEvent(HUD_PLATE_MOVED_EVENT, { detail: plate }));
    };
    const place = () => {
      placeOnce();
      announce();
    };
    const placeOnce = () => {
      const info = ownInfo();
      const tag = host.querySelector<HTMLElement>(':scope > .seat__action');
      // Read first, write after: a pass that finds nothing has moved costs one measurement.
      const infoHeight = info ? info.offsetHeight : 0;
      const infoTop = info ? info.offsetTop : 0;
      // The top of this chair: its portrait, or its action tag where that stands above the portrait.
      const hostTop = host.getBoundingClientRect().top;
      const hostScale =
        host.offsetHeight > 0 ? host.getBoundingClientRect().height / host.offsetHeight : 1;
      let crown = 0;
      for (const part of [host.querySelector<HTMLElement>('.seat__avatar-img'), tag]) {
        const box = part?.getBoundingClientRect();
        if (box && box.height > 0) crown = Math.max(crown, (hostTop - box.top) / (hostScale || 1));
      }
      crown = Math.round(crown);
      // How far the name plate reaches beside and below its chair's own box (a long name on a wide
      // table): the plate is clipped to the name plate, not to the box.
      const side = info
        ? Math.max(0, -info.offsetLeft, info.offsetLeft + info.offsetWidth - host.clientWidth)
        : 0;
      const drop = info ? info.offsetTop + info.offsetHeight - host.clientHeight : 0;
      let shift = 0;
      let tagIsUnder = false;
      if (info && tag) {
        const infoBox = info.getBoundingClientRect();
        const tagBox = tag.getBoundingClientRect();
        // The tag shares the lane only when it prints under the name plate (a top chair on a phone).
        if (infoBox.width > 0 && tagBox.height > 0 && tagBox.top >= infoBox.bottom - 2) {
          const scale = info.offsetWidth > 0 ? infoBox.width / info.offsetWidth : 1;
          shift = Math.max(0, Math.round((tagBox.bottom - infoBox.bottom) / (scale || 1)));
          tagIsUnder = true;
        }
      }
      const laneDock: Dock = tagIsUnder ? 'under-tag' : 'under';
      const wanted = `${window.innerWidth}|${infoHeight}|${infoTop}|${crown}|${side}|${drop}|${shift}|${laneDock}`;
      if (
        settled === 'lane' &&
        !plate.dataset.compact &&
        wanted === applied &&
        plate.dataset.dock === laneDock &&
        !blocked()
      ) {
        return;
      }
      applied = wanted;
      plate.style.removeProperty('--hud-nudge');
      // The side tab stands as tall as the name plate it is clipped to.
      if (info) plate.style.setProperty('--hud-info-h', `${infoHeight}px`);
      plate.style.setProperty('--hud-side', `${side}px`);
      plate.style.setProperty('--hud-info-top', `${infoTop}px`);
      plate.style.setProperty('--hud-crown', `${crown}px`);
      plate.style.setProperty('--hud-drop', `${drop}px`);
      if (tagIsUnder) plate.style.setProperty('--hud-dock-shift', `${shift}px`);
      else plate.style.removeProperty('--hud-dock-shift');
      const hostBox = host.getBoundingClientRect();
      const pageBox = page.getBoundingClientRect();
      const leftHalf = hostBox.left + hostBox.width / 2 < pageBox.left + pageBox.width / 2;
      const dockOf: Record<Lane, Dock> = {
        lane: laneDock,
        inboard: leftHalf ? 'beside' : 'beside-left',
        outboard: leftHalf ? 'beside-left' : 'beside',
        outboardHigh: leftHalf ? 'high-left' : 'high',
        inboardHigh: leftHalf ? 'high' : 'high-left',
        over: 'over',
      };
      // The lane under the name plate first. A wide screen has open floor outside the ring, so its
      // second choice is outboard; a phone has none, so its second choice is towards the felt.
      const order: Lane[] =
        window.innerWidth >= HUD_PLATE_OUTBOARD_FROM_PX
          ? ['lane', 'outboard', 'inboard', 'outboardHigh', 'inboardHigh', 'over']
          : ['lane', 'inboard', 'outboard', 'inboardHigh', 'outboardHigh', 'over'];
      const wide = window.innerWidth >= HUD_PLATE_WIDE_FROM_PX;
      let lanes = settled ? [settled, ...order.filter((lane) => lane !== settled)] : order;
      const settle = (lane: Lane): boolean => {
        const dock = dockOf[lane];
        plate.dataset.dock = dock;
        // Towards the felt on a wide table the four numbers stand in one column, so the tabs of two
        // neighbouring top chairs share the gap between them and less felt is covered.
        if (wide && (lane === 'inboard' || lane === 'inboardHigh')) plate.dataset.column = 'true';
        else delete plate.dataset.column;
        plate.style.removeProperty('--hud-nudge');
        if (dock === 'under' || dock === 'under-tag') {
          // A strip wider than its chair (a long number) is kept on the screen.
          const box = plate.getBoundingClientRect();
          const edge = 2;
          if (box.width > 0 && window.innerWidth > 0) {
            const nudge =
              box.left < edge
                ? edge - box.left
                : box.right > window.innerWidth - edge
                  ? window.innerWidth - edge - box.right
                  : 0;
            if (nudge !== 0) plate.style.setProperty('--hud-nudge', `${Math.round(nudge)}px`);
          }
        }
        return !blocked();
      };
      if (settled && settled !== 'lane') {
        if (settle('lane')) {
          const now = Date.now();
          laneFreeSince ??= now;
          if (now - laneFreeSince >= HUD_PLATE_RETURN_MS) lanes = order;
          else if (back === null) {
            back = setTimeout(
              () => {
                back = null;
                place();
              },
              HUD_PLATE_RETURN_MS - (now - laneFreeSince) + 20
            );
          }
        } else {
          laneFreeSince = null;
        }
      }
      // The full block first. On a wide table where it fits nowhere (a top chair on a short screen with
      // its tag, its bet and the button about it), the same two named numbers a phone shows, then the
      // block again once there is room: compact is a last resort, never a choice made in advance.
      delete plate.dataset.compact;
      let found = lanes.find(settle);
      if (!found && wide) {
        plate.dataset.compact = 'true';
        found = order.find(settle);
        if (!found) delete plate.dataset.compact;
      }
      if (found) {
        if (found === 'lane') laneFreeSince = null;
        settled = found;
        return;
      }
      // Every place is taken: stand down until one is free. Nothing in play is ever covered.
      plate.style.removeProperty('--hud-nudge');
      delete plate.dataset.column;
      plate.dataset.dock = 'none';
    };
    place();
    // Tags, bets and cards come and go through a hand, at this chair and its neighbours: re-place
    // after the table changes, a quarter of a second after the first change at the earliest, and
    // once more when the change has had time to finish moving (a bet sliding to its place).
    let timer: ReturnType<typeof setTimeout> | null = null;
    let after: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer === null) {
        timer = setTimeout(() => {
          timer = null;
          place();
        }, HUD_PLATE_REPLACE_MS);
      }
      if (after !== null) clearTimeout(after);
      after = setTimeout(() => {
        after = null;
        place();
      }, HUD_PLATE_SETTLED_MS);
    };
    schedule();
    const watched = scaler ?? host;
    // A bet, a tag and the dealer button are moved by a style on a direct child of the table (the
    // chair's wrapper, the button itself), not by a new element: watch those too, and any that join.
    const watchChild = (child: Node) => {
      if (child instanceof HTMLElement && child.parentElement === watched) {
        observer?.observe(child, { attributes: true, attributeFilter: ['style', 'class'] });
      }
    };
    const observer =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver((records) => {
            for (const record of records) record.addedNodes.forEach(watchChild);
            schedule();
          });
    observer?.observe(watched, { childList: true, subtree: true });
    for (const child of watched.children) watchChild(child);
    // The button slides and a tag springs in: measure again when a movement has ended.
    watched.addEventListener('transitionend', schedule);
    watched.addEventListener('animationend', schedule);
    const neighbourMoved = (event: Event) => {
      if ((event as CustomEvent).detail !== plate) schedule();
    };
    watched.addEventListener(HUD_PLATE_MOVED_EVENT, neighbourMoved);
    const resized =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => schedule());
    resized?.observe(watched);
    window.addEventListener('resize', schedule);
    return () => {
      if (timer !== null) clearTimeout(timer);
      if (after !== null) clearTimeout(after);
      if (back !== null) clearTimeout(back);
      observer?.disconnect();
      resized?.disconnect();
      watched.removeEventListener('transitionend', schedule);
      watched.removeEventListener('animationend', schedule);
      watched.removeEventListener(HUD_PLATE_MOVED_EVENT, neighbourMoved);
      window.removeEventListener('resize', schedule);
    };
  }, [visible, seat]);

  if (!context || !seat || !visible) return null;

  const stats = seat.plate.slice(0, HUD_PLATE_MAX_STATS);
  const spoken = [
    ...stats.map((stat) => {
      const tone = hudToneWord(stat.tone);
      return `${hudStatLabel(stat)} ${hudWhole(stat.pct)} Percent${tone ? ` ${tone}` : ''}`;
    }),
    `${hudCount(seat.hands)} Hands`,
    hudSampleWord(seat.confidence),
  ].join(', ');

  return (
    <button
      ref={ref}
      type="button"
      className="hud-plate"
      data-dock="under"
      data-confidence={seat.confidence}
      aria-label={`${playerName} Smarter HUD: ${spoken}. Open Player HUD`}
      onClick={(event) => {
        event.stopPropagation();
        context.openSheet({ userId: playerId, name: playerName });
      }}
    >
      <span className="hud-plate__row" aria-hidden="true">
        {stats.map((stat, index) => (
          <span
            key={stat.id}
            className={`hud-plate__stat${index >= HUD_PLATE_PHONE_STATS ? ' hud-plate__stat--wide' : ''}`}
            data-tone={stat.tone ?? 'none'}
          >
            <span className="hud-plate__label">{hudPlateLabel(stat)}</span>
            <span className="hud-plate__value">
              <span className="hud-tone-mark" data-tone={stat.tone ?? 'none'} />
              <span className="hud-plate__num">{hudWhole(stat.pct)}</span>
            </span>
          </span>
        ))}
      </span>
      <span className="hud-plate__foot" aria-hidden="true">
        <span className="hud-meter" data-confidence={seat.confidence}>
          <span className="hud-meter__light" />
          <span className="hud-meter__light" />
          <span className="hud-meter__light" />
        </span>
        {/* The hand count is off the phone plate (it lives in the sheet); a wide table has room. */}
        <span className="hud-plate__hands">{hudCount(seat.hands)} Hands</span>
      </span>
    </button>
  );
}

export default HudSeatPlate;
