/**
 * THE SMARTER HUD SEAT BOX (owner request, December 7, 2026; see services/playerHud/hudSeatBox.ts).
 *
 * For a viewer on HUD_SEAT_BOX_VIEWERS with the HUD switched on, an opponent's portrait gives way to this box: a
 * player type and the hand count over a grid of fixed cells, each a short name with its arrow over a whole
 * number. The box sits where the portrait stood, directly above the name and stack plate, and is as wide as that
 * plate times HUD_BOX_WIDTH_OF_PLATE (the approved mockup: a 74px plate under a 92px box on a 375px phone).
 *
 * NOTHING LEAVES THE FRAME (Dan: "numbers should never ever appear outside the box/frame"). Every cell is a fixed
 * share of the box and clips what it holds; every size inside is a fraction of the box's own width (--hud-box-u),
 * so a phone, a tablet and a desktop table draw the same proportions that were measured clean on 2026-12-07 with
 * "100" in every cell. Names are four characters at most (hudSeatBoxLabel).
 *
 * The portrait is hidden, not resized (CLAUDE.md 10.7c): SeatSlot keeps its box and its size, and only hides the
 * art behind this box (.seat--hud-box). Turning the HUD off brings the portrait back exactly as it was.
 * Tapping the box opens the player sheet, as tapping a plate does.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { playerHudRenders } from '../../services/playerHud/PlayerHudService';
import {
  hudSeatBoxFor,
  hudSeatBoxLabel,
  hudSeatBoxType,
  HUD_SEAT_BOX_FAIR_HANDS,
} from '../../services/playerHud/hudSeatBox';
import { hudHandsShown } from '../../services/playerHud/hudSampleBands';
import { hudStatBand } from '../../services/playerHud/hudStatRanges';
import { hudStatLabel, hudWhole } from '../../services/playerHud/playerHudText';
import type { PlayerHudSeat } from '../../services/playerHud/playerHudTypes';
import { PORTRAIT_CARD_LANE_MAX_VIEWPORT_PX } from '../table/tableGeometry';
import { usePlayerHudContext } from './playerHudContextValue';
import './HudSeatBox.css';

/** The box is this much wider than the name plate under it (the approved mockup: 92 over 74). */
export const HUD_BOX_WIDTH_OF_PLATE = 92 / 74;
/** The gap between the box and the name plate, in box units (3px at the mockup's size). */
const HUD_BOX_GAP_UNITS = 3;
/** The narrowest a box may be made to fit a crowded table: a little under the width of its name plate. */
const HUD_BOX_MIN_OF_PLATE = 0.86;
/** What a box (and the card fan moved beside it) keeps clear of at other seats and on the felt. */
const HUD_BOX_KEEP_CLEAR = [
  '.seat__info',
  '.community-cards__card',
  '.pot-area > *',
  '.hud-key',
  '.hud-hint',
  '.chat-collapsed',
  '.prev-hand-card',
  '.tbc-widget',
  '.table-tab-bar',
  '.mtp-lobby-btn',
  '.bbj-widget',
].join(', ');
/** How far a box may slide sideways off its chair to clear a neighbour or the board. */
const HUD_BOX_MAX_SHIFT_PX = 16;
/** A box tells the others at its table when the shared size changes. */
const HUD_BOX_FIT_EVENT = 'smarter-hud-box-fit';

function overlaps(a: DOMRect, b: DOMRect): boolean {
  if (a.width === 0 || b.width === 0 || a.height === 0 || b.height === 0) return false;
  return (
    a.left < b.right - 0.5 &&
    b.left < a.right - 0.5 &&
    a.top < b.bottom - 0.5 &&
    b.top < a.bottom - 0.5
  );
}

/** The box keeps this far inside the table on a side chair (the seat plate's own edge, 2026-12-07). */
const HUD_BOX_EDGE_PX = 4;
/** The box's top padding and top line, in box units (HudSeatBox.css). */
const HUD_BOX_PAD_TOP_UNITS = 3;
const HUD_BOX_HEADER_UNITS = 16;
const HUD_BOX_DESIGN_WIDTH = 92;

/**
 * The seat box's numbers for one opponent, or null when this viewer does not see a box for him: not on the box
 * list, the HUD off or not entitled, no numbers for that seat, or the seat is the viewer's own.
 */
export function useHudSeatBoxSeat(playerId: string | null | undefined): PlayerHudSeat | null {
  const context = usePlayerHudContext();
  if (!context || !playerId || context.viewerId === playerId) return null;
  if (!hudSeatBoxFor(context.viewerId)) return null;
  const hud = context.hud;
  if (!playerHudRenders(hud.packet?.access ?? null) || !hud.switchedOn) return null;
  return hud.seatFor(playerId);
}

export interface HudSeatBoxProps {
  playerId: string;
  playerName: string;
  seat: PlayerHudSeat;
}

export function HudSeatBox({ playerId, playerName, seat }: HudSeatBoxProps) {
  const context = usePlayerHudContext();
  const registerSeat = context?.registerSeat;
  useEffect(() => {
    if (!registerSeat || !playerId) return undefined;
    return registerSeat(playerId);
  }, [registerSeat, playerId]);

  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    const host = box?.parentElement;
    if (!box || !host) return undefined;
    const moved = new Set<HTMLElement>();
    /** Move a table element by a whole translate, measured from where it stands without one. */
    const moveTo = (el: HTMLElement, x: number, y: number, scale: number) => {
      el.style.removeProperty('translate');
      const at = el.getBoundingClientRect();
      if (at.width === 0) return;
      const dx = (x - at.left) / scale;
      const dy = (y - at.top) / scale;
      el.style.setProperty('translate', `${dx.toFixed(1)}px ${dy.toFixed(1)}px`);
      moved.add(el);
    };
    const release = (keep: Set<HTMLElement>) => {
      for (const el of moved) {
        if (keep.has(el)) continue;
        el.style.removeProperty('translate');
        moved.delete(el);
      }
    };
    const place = () => {
      const info = host.querySelector<HTMLElement>(':scope > .seat__info');
      if (!info) return;
      const scale =
        host.offsetWidth > 0 ? host.getBoundingClientRect().width / host.offsetWidth : 1;
      // On a portrait phone SeatSlot paints an enlarged plate on .seat__info::before (--sp-frame-*); the box
      // stands on the painted plate, not the layout box.
      const portrait = window.innerWidth <= 768 && window.innerHeight > window.innerWidth;
      const fw = portrait ? parseFloat(info.style.getPropertyValue('--sp-frame-w')) : NaN;
      const fh = portrait ? parseFloat(info.style.getPropertyValue('--sp-frame-h')) : NaN;
      const framed = fw > 0 && fh > 0;
      const fx = framed ? parseFloat(info.style.getPropertyValue('--sp-frame-x')) || 0 : 0;
      const fy = framed ? parseFloat(info.style.getPropertyValue('--sp-frame-y')) || 0 : 0;
      const plateWidth = framed ? fw : info.offsetWidth;
      const plateHeight = framed ? fh : info.offsetHeight;
      // The plate's top in the chair's own pixels, from the painted boxes (offsetTop is relative to whichever
      // ancestor is positioned, which is not the chair on every layout).
      const hostRect = host.getBoundingClientRect();
      const infoRect = info.getBoundingClientRect();
      const plateTop =
        (infoRect.top - hostRect.top) / scale - host.clientTop + (framed ? info.clientTop + fy : 0);
      if (!(plateWidth > 0)) return;
      const page = (
        host.closest<HTMLElement>('.table-page') ?? document.body
      ).getBoundingClientRect();
      const minX = Math.max(0, page.width > 0 ? page.left : 0) + HUD_BOX_EDGE_PX;
      const maxX =
        Math.min(window.innerWidth, page.width > 0 ? page.right : window.innerWidth) -
        HUD_BOX_EDGE_PX;
      const table =
        host.closest<HTMLElement>('.table-scaler') ?? host.closest<HTMLElement>('.table-page');
      const obstacles = [
        ...(table ?? document).querySelectorAll<HTMLElement>(HUD_BOX_KEEP_CLEAR),
      ].filter((el) => !host.contains(el));
      const peers = [...(table ?? document).querySelectorAll<HTMLElement>('.hud-box')].filter(
        (el) => el !== box
      );
      const blockers = [...obstacles, ...peers]
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0);
      // Apply a ratio once and read the box's shape: every size inside is in box units, so its height is a
      // fixed share of its width and every other ratio is worked out without laying the page out again.
      const apply = (ratio: number, shiftPx: number) => {
        const width = Math.round(plateWidth * ratio);
        const unit = width / HUD_BOX_DESIGN_WIDTH;
        box.style.setProperty('--hud-box-w', `${width}px`);
        box.style.setProperty(
          '--hud-box-bottom',
          `${Math.round(host.clientHeight - plateTop + HUD_BOX_GAP_UNITS * unit)}px`
        );
        if (shiftPx !== 0)
          box.style.setProperty('--hud-box-nudge', `${(shiftPx / scale).toFixed(1)}px`);
        else box.style.removeProperty('--hud-box-nudge');
      };
      apply(HUD_BOX_WIDTH_OF_PLATE, 0);
      const first = box.getBoundingClientRect();
      if (!(first.width > 0)) return;
      const aspect = first.height / first.width;
      const centreX = first.left + first.width / 2;
      const plateTopPx = first.bottom + (HUD_BOX_GAP_UNITS * first.width) / HUD_BOX_DESIGN_WIDTH;
      /** The box's screen rectangle at a ratio and a sideways shift, and the shift that keeps it inside. */
      const rectAt = (ratio: number, shift: number) => {
        const w = (first.width * ratio) / HUD_BOX_WIDTH_OF_PLATE;
        const h = w * aspect;
        const bottom = plateTopPx - (HUD_BOX_GAP_UNITS * w) / HUD_BOX_DESIGN_WIDTH;
        let left = centreX - w / 2 + shift;
        const edge = left < minX ? minX - left : left + w > maxX ? maxX - (left + w) : 0;
        left += edge;
        return { rect: new DOMRect(left, bottom - h, w, h), shift: shift + edge };
      };
      // The dealer button moves every hand: off the phone it may slide the box a few pixels, never shrink the
      // table's boxes. On a portrait phone the table's own placement already keeps the button off every box
      // (useProtectedCardLayout), and the box must not chase it.
      const phoneLanes =
        window.innerWidth <= PORTRAIT_CARD_LANE_MAX_VIEWPORT_PX &&
        window.innerHeight > window.innerWidth;
      const button = [
        ...(phoneLanes ? [] : (table ?? document).querySelectorAll<HTMLElement>('.dealer-button')),
      ]
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0);
      const clearAt = (r: DOMRect, withButton: boolean) =>
        blockers.every((other) => !overlaps(r, other)) &&
        (!withButton || button.every((other) => !overlaps(r, other)));
      /** The smallest sideways shift (at most HUD_BOX_MAX_SHIFT_PX either way) that leaves the box clear. */
      const shiftFor = (ratio: number, withButton = false): number | null => {
        for (let d = 0; d <= HUD_BOX_MAX_SHIFT_PX; d += 2) {
          for (const shift of d === 0 ? [0] : [d, -d]) {
            const at = rectAt(ratio, shift);
            if (clearAt(at.rect, withButton)) return at.shift;
          }
        }
        return null;
      };
      // This seat's widest clear box, from the approved width down, sliding sideways a little if that helps.
      let fit = HUD_BOX_MIN_OF_PLATE;
      for (
        let ratio = HUD_BOX_WIDTH_OF_PLATE;
        ratio >= HUD_BOX_MIN_OF_PLATE - 1e-6;
        ratio -= 0.02
      ) {
        if (shiftFor(ratio) !== null) {
          fit = ratio;
          break;
        }
      }
      box.dataset.fit = fit.toFixed(2);
      // One size for every box at the table: the narrowest any seat can take, so the boxes read as a set.
      let shared = fit;
      for (const other of (table ?? document).querySelectorAll<HTMLElement>('.hud-box[data-fit]')) {
        const value = parseFloat(other.dataset.fit ?? '');
        if (value > 0) shared = Math.min(shared, value);
      }
      apply(shared, shiftFor(shared, true) ?? shiftFor(shared) ?? rectAt(shared, 0).shift);
      if (table && box.dataset.shared !== shared.toFixed(2)) {
        box.dataset.shared = shared.toFixed(2);
        table.dispatchEvent(new CustomEvent(HUD_BOX_FIT_EVENT, { detail: box }));
      }
      const shown = box.getBoundingClientRect();
      const u = shown.width / HUD_BOX_DESIGN_WIDTH;
      const keep = new Set<HTMLElement>();

      // An action tag, a sitting-out or waiting badge, or the disconnected notice reads in the box's top line,
      // in place of the type and the hand count, for as long as it shows. It keeps its own animation.
      const notices = [
        ...host.querySelectorAll<HTMLElement>(
          ':scope > .seat__action, .seat__sitout-badge, .seat__disconnect-overlay'
        ),
      ].filter((el) => el.getBoundingClientRect().width > 0 || moved.has(el));
      const headerY = shown.top + (HUD_BOX_PAD_TOP_UNITS + HUD_BOX_HEADER_UNITS / 2) * u;
      const gridTop = shown.top + (HUD_BOX_PAD_TOP_UNITS + HUD_BOX_HEADER_UNITS + 1) * u;
      for (const el of notices) {
        el.style.removeProperty('translate');
        const at = el.getBoundingClientRect();
        if (at.width === 0) continue;
        // Centred on the top line; a notice taller than the line rises above the box, never onto a number.
        const y = Math.min(headerY - at.height / 2, gridTop - at.height);
        moveTo(el, shown.left + shown.width / 2 - at.width / 2, y, scale);
        keep.add(el);
      }
      if (notices.length > 0) box.dataset.notice = 'true';
      else delete box.dataset.notice;

      // The face-down card fan stands beside the box, on the side it already leans to; at a showdown the box
      // steps aside instead (HudSeatBox.css) and the shown hand stands in its own place.
      const fan = host.querySelector<HTMLElement>(':scope > .seat__cards--opponent');
      if (fan && !fan.classList.contains('seat__cards--revealed')) {
        fan.style.removeProperty('translate');
        const own = fan.getBoundingClientRect();
        // The fan as painted: its turned backs reach past the cluster's own box.
        const faces = [...fan.querySelectorAll<HTMLElement>('.seat__card')]
          .map((card) => card.getBoundingClientRect())
          .filter((r) => r.width > 0);
        const at = faces.length
          ? new DOMRect(
              Math.min(...faces.map((r) => r.left)),
              Math.min(...faces.map((r) => r.top)),
              Math.max(...faces.map((r) => r.right)) - Math.min(...faces.map((r) => r.left)),
              Math.max(...faces.map((r) => r.bottom)) - Math.min(...faces.map((r) => r.top))
            )
          : own;
        if (at.width > 0) {
          const besideTop = shown.top + HUD_BOX_PAD_TOP_UNITS * u;
          const aboveTop = shown.top - at.height - 2 * u;
          const leftX = shown.left - at.width - 2 * u;
          const rightX = shown.right + 2 * u;
          const innerFirst = host.classList.contains('seat--cards-left');
          const free = (x: number, y: number) => {
            const r = new DOMRect(x, y, at.width, at.height);
            return (
              r.left >= minX - HUD_BOX_EDGE_PX &&
              r.right <= maxX + HUD_BOX_EDGE_PX &&
              r.top >= page.top &&
              [...obstacles, ...peers].every((el) => !overlaps(r, el.getBoundingClientRect()))
            );
          };
          // Beside the box (the side they lean to first), else just above it at either corner, else in the
          // box's top line, which then holds only the card fan.
          const spots: Array<[number, number]> = [
            [innerFirst ? leftX : rightX, besideTop],
            [innerFirst ? rightX : leftX, besideTop],
            [innerFirst ? shown.left : shown.right - at.width, aboveTop],
            [innerFirst ? shown.right - at.width : shown.left, aboveTop],
          ];
          const spot = spots.find(([sx, sy]) => free(sx, sy));
          const headerY = shown.top + (HUD_BOX_PAD_TOP_UNITS + HUD_BOX_HEADER_UNITS / 2) * u;
          const [x, top] = spot ?? [
            shown.left + shown.width / 2 - at.width / 2,
            Math.min(headerY - at.height / 2, gridTop - at.height),
          ];
          if (!spot) box.dataset.notice = 'true';
          moveTo(fan, x - (at.left - own.left), top - (at.top - own.top), scale);
          keep.add(fan);
        }
      }

      // The blind and position badges hang from the bottom edge of the name plate.
      const plate = info.getBoundingClientRect();
      const plateBottom = framed
        ? plate.top + (info.clientTop + fy + plateHeight) * scale
        : plate.bottom;
      const plateCentre = framed
        ? plate.left + (info.clientLeft + fx + plateWidth / 2) * scale
        : plate.left + plate.width / 2;
      const badges =
        host.querySelector<HTMLElement>('.seat__corner-badges') ??
        host.querySelector<HTMLElement>('.seat__position-badge');
      if (badges) {
        badges.style.removeProperty('translate');
        const at = badges.getBoundingClientRect();
        if (at.width > 0) {
          moveTo(badges, plateCentre - at.width / 2, plateBottom - at.height / 2, scale);
          keep.add(badges);
        }
      }
      release(keep);
    };
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };
    place();
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    resized?.observe(host);
    const info = host.querySelector<HTMLElement>(':scope > .seat__info');
    if (info) resized?.observe(info);
    // Tags, the card fan and badges come and go through a hand: place again when the seat's own parts change. The
    // translate this writes is a style change, which the observer does not watch, so it never feeds itself.
    const changed = typeof MutationObserver === 'undefined' ? null : new MutationObserver(schedule);
    changed?.observe(host, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    });
    if (info) changed?.observe(info, { attributes: true, attributeFilter: ['style'] });
    host.addEventListener('animationend', schedule);
    host.addEventListener('transitionend', schedule);
    window.addEventListener('resize', schedule);
    const tableEl =
      host.closest<HTMLElement>('.table-scaler') ?? host.closest<HTMLElement>('.table-page');
    const peerChanged = (event: Event) => {
      if ((event as CustomEvent).detail !== box) schedule();
    };
    tableEl?.addEventListener(HUD_BOX_FIT_EVENT, peerChanged);
    return () => {
      tableEl?.removeEventListener(HUD_BOX_FIT_EVENT, peerChanged);
      // The shared size may grow once this box is gone.
      delete box.dataset.fit;
      tableEl?.dispatchEvent(new CustomEvent(HUD_BOX_FIT_EVENT, { detail: box }));
      if (frame) cancelAnimationFrame(frame);
      resized?.disconnect();
      changed?.disconnect();
      host.removeEventListener('animationend', schedule);
      host.removeEventListener('transitionend', schedule);
      window.removeEventListener('resize', schedule);
      release(new Set());
    };
  }, []);

  if (!context) return null;

  const type = hudSeatBoxType(seat);
  const thin = !(seat.hands >= HUD_SEAT_BOX_FAIR_HANDS);
  const stats = seat.plate;
  const columns = stats.length > 4 ? 3 : 2;
  const stale = context.hud.live === false;
  const noteTags = context.noteTagsFor(playerId);
  const spoken = [
    type === 'NEW' ? 'Small Shared Sample' : `Type ${type}`,
    `${hudHandsShown(seat.hands)} Hands Together`,
    ...stats.map((stat) => {
      const { word } = hudStatBand(stat);
      return `${hudStatLabel(stat)} ${hudWhole(stat.pct)}${word ? ` ${word}` : ''}`;
    }),
    ...(stale ? ['Not Live'] : []),
    ...(noteTags.length > 0 ? [`Your Tags: ${noteTags.join(', ')}`] : []),
  ].join(', ');

  return (
    <button
      ref={ref}
      type="button"
      className="hud-box"
      data-type={type}
      data-thin={thin ? 'true' : undefined}
      data-stale={stale ? 'true' : undefined}
      data-columns={columns}
      aria-label={`${playerName} Smarter HUD. ${spoken}. Open Player HUD`}
      onClick={(event) => {
        event.stopPropagation();
        context.openSheet({ userId: playerId, name: playerName });
      }}
    >
      <span className="hud-box__top" aria-hidden="true">
        <span className="hud-box__type">{type}</span>
        <span className="hud-box__hands" title="Hands Together">
          {hudHandsShown(seat.hands)} H
        </span>
      </span>
      <span className="hud-box__grid" aria-hidden="true">
        {stats.map((stat) => {
          const tone = thin ? 'none' : (hudStatBand(stat).tone ?? 'none');
          return (
            <span key={stat.id} className="hud-box__cell" data-tone={tone}>
              <span className="hud-box__label">
                {hudSeatBoxLabel(stat)}
                <span className="hud-box__arrow" />
              </span>
              <span className="hud-box__num">{hudWhole(stat.pct)}</span>
            </span>
          );
        })}
      </span>
      {noteTags.length > 0 && <span className="hud-box__note" aria-hidden="true" />}
    </button>
  );
}

export default HudSeatBox;
