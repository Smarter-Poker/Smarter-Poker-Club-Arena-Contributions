import {
  enlargeMobileAvatars,
  enlargeMobileFrames,
  resetMobileAvatarPaint,
  createMobilePaintState,
  retainMobilePaint,
  mobileAvatarCardReservation,
  mobileFrameCardReservation,
  mobilePaintKey,
  mobileAvatarPaintSupported,
} from '../components/table/mobileAvatarEnlargement';
import { useLayoutEffect, useRef, type RefObject } from 'react';
import {
  avatarRestPose,
  restingAvatarTop,
  restingAvatarBox,
  tableRenderScale,
} from '../components/table/avatarCrownBounds';
import { createOpponentAvatarLayout } from '../components/table/opponentAvatarLayout';
import {
  sixSeatPhoneRail,
  stationIsOnTheTopRail,
  topChairCaptionDrop,
  topChairRailShift,
  topChairRailViewport,
  topChairRest,
} from '../components/table/topChairRail';
import {
  placeProtectedCardRow,
  placeHiddenFans,
  type CardBox,
} from '../lib/protectedCardPlacement';
import {
  assignProtectedWagers,
  capWagerSlot,
  clearsWagerBoard,
  firstWagerOnFelt,
  insideClassicGreen,
  greedyProtectedWagers,
  slideClearOfNoteMarker,
  wagerBoxesOverlap,
} from '../lib/protectedWagerPlacement';
import {
  FELT_WINDOW,
  projectPortraitTable,
  unprojectPortraitTable,
  chipRadiusWidthPct,
  PORTRAIT_CARD_LANE_MAX_VIEWPORT_PX,
} from '../components/table/tableGeometry';

import {
  wagerAnchor,
  wagerRestPoint,
  retainedWagerCorrection,
  type WagerAnchor,
} from '../lib/retainedWagerAnchor';

type SettledCardRow = { translate: string; width: string; step: string };

/** Layout belongs to the table that paints it; no global selectors or game-state writes. */
export function useProtectedCardLayout(
  root: RefObject<HTMLDivElement | null>,
  revision: string,
  handKey = 'current'
) {
  const mobilePaint = useRef(createMobilePaintState());
  const opponentArt = useRef({ key: '', shifts: new WeakMap<HTMLElement, [number, number]>() });
  // A runout changes the board, pot and highlights, never the hand's slot.
  // Retain placements across effect revisions; only a new hand or viewport
  // geometry may allocate a new slot. Removed DOM rows expire naturally.
  const settled = useRef({
    key: '',
    podKey: '',
    dealer: null as { owner: string; translate: string } | null,
    rows: new WeakMap<HTMLElement, SettledCardRow>(),
    pods: new WeakMap<HTMLElement, string>(),
    podPoses: new WeakMap<HTMLElement, string>(),
    ownerSpacingTried: new WeakSet<HTMLElement>(),
    wagers: new WeakMap<
      HTMLElement,
      {
        offsets: string[];
        owner: string | null;
        kind: string;
        anchor: WagerAnchor;
        landed: boolean;
        width: number;
        height: number;
        translation?: [number, number];
      }
    >(),
  });
  const placeRef = useRef<(() => void) | null>(null);
  const placedRevision = useRef({ revision, handKey });
  useLayoutEffect(() => {
    const scaler = root.current;
    const page = scaler?.closest('.table-page');
    if (!scaler || !page) return;
    let active = true;
    const observedCardAnimations = new WeakSet<Animation>();
    const restoreRow = (row: HTMLElement, fixed: SettledCardRow) => {
      row.style.translate = fixed.translate;
      for (const [name, value] of [
        ['--vh-card-w', fixed.width],
        ['--vh-step-f', fixed.step],
      ]) {
        if (value) row.style.setProperty(name, value);
        else row.style.removeProperty(name);
      }
    };
    const refreshGeometry = () => {
      const box = scaler.getBoundingClientRect();
      const geometry = [
        Math.round(box.width),
        Math.round(box.height),
        Math.round(page.getBoundingClientRect().width),
        // Orientation, not the raw viewport height: a phone browser's toolbar
        // showing or hiding changes innerHeight without moving the felt. When
        // it does resize the table, the scaler box above changes and resets.
        window.innerHeight > window.innerWidth ? 'portrait' : 'landscape',
        scaler.style.getPropertyValue('--table-w'),
        scaler.style.getPropertyValue('--table-h'),
        scaler.style.getPropertyValue('--sp-board-card-w'),
        scaler.style.getPropertyValue('--sp-tabled-card-w'),
      ].join(':');
      const key = `${handKey}:${geometry}`;
      if (settled.current.key !== key) {
        const retainedPods =
          settled.current.podKey === geometry
            ? settled.current.pods
            : new WeakMap<HTMLElement, string>();
        const retainedPoses =
          settled.current.podKey === geometry
            ? settled.current.podPoses
            : new WeakMap<HTMLElement, string>();
        const retainedDealer = settled.current.podKey === geometry ? settled.current.dealer : null;
        settled.current = {
          key,
          podKey: geometry,
          dealer: retainedDealer,
          rows: new WeakMap(),
          pods: retainedPods,
          podPoses: retainedPoses,
          ownerSpacingTried: new WeakSet(),
          wagers: new WeakMap(),
        };
        return true;
      }
      return false;
    };
    refreshGeometry();
    // Every top-cap chair, tournament or cash, belongs to the top lane wherever
    // top chairs stand on their rail (topChairRail.ts): a tournament's top
    // chairs carry no `--top` tag, and before 2026-11-22 they were left on the
    // felt by CSS alone.
    const topPods = () =>
      Array.from(
        scaler.querySelectorAll<HTMLElement>(
          topChairRailViewport(window.innerWidth, window.innerHeight) ||
            (page.getAttribute('data-seats') === '6' && page.getBoundingClientRect().width > 480) ||
            (page.getAttribute('data-seats') === '9' &&
              matchMedia('(min-width: 481px) and (max-width: 640px) and (orientation: portrait)')
                .matches)
            ? '.seat-wrapper--cap, .seat-wrapper--top'
            : '.seat-wrapper--top'
        )
      );
    const wagers = () => Array.from(scaler.querySelectorAll<HTMLElement>('.seat__bet-chips'));
    // A new hand mounts its blind nodes before portraits decode and before
    // deal animations release the joint allocator. Give them a valid initial
    // rest point in that very commit, using their actual amount width.
    const fixedNinePhone = () =>
      page.getAttribute('data-seats') === '9' &&
      matchMedia('(min-width: 481px) and (max-width: 640px) and (orientation: portrait)').matches;
    const classicGreenSkin = () =>
      page.getAttribute('data-felt-theme') === 'classic_green' ||
      Boolean(
        scaler.querySelector<HTMLImageElement>('.table-art')?.src.includes('skin_classic_green')
      );
    const placeInitialWagers = () => {
      if (!fixedNinePhone()) return;
      const fresh = wagers().filter((bet) => !bet.style.getPropertyValue('--bet-offset-x'));
      if (!fresh.length) return;
      const canvas = scaler.getBoundingClientRect(),
        felt = scaler.querySelector('.table-surface')?.getBoundingClientRect();
      if (!felt?.width || !canvas.width) return;
      const scale = tableRenderScale(scaler);
      const gold = classicGreenSkin();
      const board = scaler.querySelector('.community-area')?.getBoundingClientRect();
      for (const bet of fresh) {
        const box = bet.getBoundingClientRect();
        if (!box.width || !box.height) continue;
        const next = firstWagerOnFelt(
          box,
          canvas,
          felt,
          Math.max(8 * scale, canvas.width * 0.025),
          gold,
          board
        );
        if (next === box) continue;
        const css = getComputedStyle(bet);
        for (const [axis, delta] of [
          ['x', (next.left - box.left) / scale],
          ['y', (next.top - box.top) / scale],
        ] as const) {
          for (const [name, step] of [
            [`--bet-offset-${axis}`, delta],
            [`--collect-d${axis}`, -delta],
          ] as const)
            bet.style.setProperty(
              name,
              `${(parseFloat(css.getPropertyValue(name)) || 0) + step}px`
            );
        }
      }
    };
    // A pot pile can mount after everyone already has an assigned wager slot.
    // Retarget the flight independently of allocation and card animations.
    const syncCollectionTargets = () => {
      if (!fixedNinePhone()) return;
      const scale = tableRenderScale(scaler);
      const pot = page.querySelector('.pot-display__pile--pot') ?? page.querySelector('.pot-area');
      if (pot) {
        const to = pot.getBoundingClientRect();
        for (const bet of wagers()) {
          const stack = bet.querySelector<HTMLElement>('.cp-stacks');
          const rest = wagerRestPoint(bet);
          if (!stack || !rest) continue;
          const rect = bet.getBoundingClientRect();
          const dx = (to.left + to.width / 2 - rect.left) / scale - rest.x;
          const dy = (to.top + to.height / 2 - rect.top) / scale - rest.y + stack.offsetHeight / 2;
          bet.style.setProperty('--collect-dx', `${dx}px`);
          bet.style.setProperty('--collect-dy', `${dy}px`);
          const saved = settled.current.wagers.get(bet);
          if (saved)
            saved.offsets = [
              '--bet-offset-x',
              '--bet-offset-y',
              '--collect-dx',
              '--collect-dy',
            ].map((name) => bet.style.getPropertyValue(name));
        }
      }
    };
    // Wide two-line markers at the upper curve can fit in a very narrow
    // nearest-player lane. Qualify the final displayed portraits (including
    // their common enlargement), and the rendered gold contour.
    const placeCapAllIn = () => {
      if (!fixedNinePhone()) return;
      const markers = scaler.querySelectorAll<HTMLElement>(
        '.seat-wrapper--cap .seat__bet-chips:has(.seat__allin-puck)'
      );
      if (!markers.length) return;
      const felt = scaler.querySelector('.table-surface')?.getBoundingClientRect();
      if (!felt?.width) return;
      const canvas = scaler.getBoundingClientRect(),
        scale = tableRenderScale(scaler);
      const gold = classicGreenSkin();
      const peers = Array.from(scaler.querySelectorAll('.seat__avatar-img'), (image) => {
        const r = image.getBoundingClientRect();
        return { seat: image.closest('.seat'), x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      for (const bet of markers) {
        const owner = peers.find((p) => p.seat === bet.closest('.seat'));
        if (!owner) continue;
        const box = bet.getBoundingClientRect();
        const blockers = Array.from(
          scaler.querySelectorAll(
            '.seat__avatar-img,.hud-box,.seat__info,.seat__hand-name,.seat__mucked-label,.seat__action,.seat__bounty,.seat__position-badge,.seat__note-marker,.seat__cards .seat__card,.seat__bet-chips,.table-brand,.community-area,.pot-display,.pot-display__pile,.dealer-button'
          )
        )
          .filter((e) => e !== bet)
          .map((e) => e.getBoundingClientRect())
          .filter((r) => r.width && r.height);
        const best = capWagerSlot(
          box,
          canvas,
          felt,
          owner,
          peers.filter((p) => p !== owner),
          blockers,
          scale,
          gold
        );
        if (!best || best === box) continue;
        const css = getComputedStyle(bet);
        bet.style.setProperty(
          '--bet-offset-x',
          `${(parseFloat(css.getPropertyValue('--bet-offset-x')) || 0) + (best.left - box.left) / scale}px`
        );
        bet.style.setProperty(
          '--bet-offset-y',
          `${(parseFloat(css.getPropertyValue('--bet-offset-y')) || 0) + (best.top - box.top) / scale}px`
        );
      }
    };
    const wagerKind = (bet: HTMLElement) =>
      bet.dataset.wagerKind ?? (bet.querySelector('.seat__allin-puck') ? 'all-in' : 'chips');
    const sameWager = (bet: HTMLElement, stored: { owner: string | null; kind: string }) =>
      stored.owner === (bet.closest('.seat')?.getAttribute('data-player-id') ?? null) &&
      stored.kind === wagerKind(bet);
    const ownedTranslations = new Map<HTMLElement, { value: string; priority: string }>();
    const restoreTranslation = (bet: HTMLElement) => {
      const original = ownedTranslations.get(bet);
      if (!original) return;
      if (original.value) bet.style.setProperty('translate', original.value, original.priority);
      else bet.style.removeProperty('translate');
    };
    const translateWager = (bet: HTMLElement, shift: [number, number]) => {
      if (!ownedTranslations.has(bet))
        ownedTranslations.set(bet, {
          value: bet.style.getPropertyValue('translate'),
          priority: bet.style.getPropertyPriority('translate'),
        });
      restoreTranslation(bet);
      const base = getComputedStyle(bet)
        .translate.split(/\s+/)
        .map((value) => parseFloat(value) || 0);
      bet.style.translate = `${(base[0] || 0) + shift[0]}px ${(base[1] || 0) + shift[1]}px`;
    };
    const resetWagers = () => {
      for (const bet of ownedTranslations.keys()) restoreTranslation(bet);
      ownedTranslations.clear();
      wagers().forEach((bet) => {
        for (const name of ['--bet-offset-x', '--bet-offset-y', '--collect-dx', '--collect-dy'])
          bet.style.removeProperty(name);
      });
    };
    /* THE POST-IT IS NEVER UNDER A WAGER, OFF THE PHONE TOO (2026-12-03).
       The solver below runs on a portrait phone only. Everywhere else a wager
       rests where the seat geometry puts it, and on a desktop full ring the
       mid-side chairs' rest point is the inboard shoulder the post-it stands
       on: an all-in puck covered it. A wager whose box reaches its own
       seat's post-it is slid clear of it, the shortest straight way that
       touches no plate, tag, badge, board, pot or other wager
       (slideClearOfNoteMarker). Nothing else moves: a wager that already
       clears the post-it, and every wager on a seat without one, keeps the
       rest point it inherits, and no portrait is touched. Recomputed from
       that inherited rest point on every pass, so it never compounds. */
    const noteCleared = new WeakSet<HTMLElement>();
    const clearWagersOfNoteMarkers = () => {
      const scale = tableRenderScale(scaler);
      const names = ['--bet-offset-x', '--bet-offset-y', '--collect-dx', '--collect-dy'];
      const boxOf = (element: Element) => {
        const r = element.getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height };
      };
      /* What the seat geometry positions: the wager itself, or the group
         that carries the ALL IN puck beside it (wider and landscape layouts
         assemble the two side by side and place the group; SeatSlot.css). */
      const placed = new Set<HTMLElement>();
      for (const bet of wagers()) {
        const group = bet.closest<HTMLElement>('.seat__wager-group');
        placed.add(group && getComputedStyle(group).display !== 'contents' ? group : bet);
      }
      const release = (wager: HTMLElement) => {
        if (!noteCleared.has(wager)) return;
        names.forEach((name) => wager.style.removeProperty(name));
        noteCleared.delete(wager);
      };
      for (const wager of placed) {
        // The post-it, and since 2026-12-07 the Smarter HUD seat box that stands where the portrait stood:
        // a wager slides clear of each the same way (the box first, as the larger).
        const seat = wager.closest('.seat');
        const keepOff = [
          seat?.querySelector(':scope > .hud-box'),
          seat?.querySelector('.seat__note-marker'),
        ].filter((element): element is Element => !!element);
        const live = boxOf(wager);
        if (!keepOff.length || !live.width || !live.height) {
          release(wager);
          continue;
        }
        const inherited = getComputedStyle(wager.parentElement ?? wager);
        const base = names.map((name) => parseFloat(inherited.getPropertyValue(name)) || 0);
        const own = getComputedStyle(wager);
        // The wager at its inherited rest point: the live box less any slide
        // an earlier pass wrote on the element itself.
        const rest = {
          ...live,
          left: live.left - ((parseFloat(own.getPropertyValue(names[0])) || 0) - base[0]) * scale,
          top: live.top - ((parseFloat(own.getPropertyValue(names[1])) || 0) - base[1]) * scale,
        };
        const others = Array.from(
          page.querySelectorAll(
            '.seat__info,.seat__action,.seat__bounty,.seat__position-badge,.seat__note-marker,.hud-box,.seat__cards .seat__card,.seat__bet-chips,.community-area,.pot-display,.pot-display__pile,.dealer-button,.table-brand'
          )
        ).filter((element) => !wager.contains(element));
        const slide = { dx: 0, dy: 0 };
        for (const marker of keepOff) {
          const blockers = others
            .filter((element) => element !== marker)
            .map(boxOf)
            .filter((box) => box.width > 0 && box.height > 0);
          const step = slideClearOfNoteMarker(
            { ...rest, left: rest.left + slide.dx, top: rest.top + slide.dy },
            boxOf(marker),
            blockers
          );
          slide.dx += step.dx;
          slide.dy += step.dy;
        }
        if (!slide.dx && !slide.dy) {
          release(wager);
          continue;
        }
        const dx = slide.dx / scale;
        const dy = slide.dy / scale;
        // The collect target stays where it was: the sweep starts further out.
        const next = [base[0] + dx, base[1] + dy, base[2] - dx, base[3] - dy];
        names.forEach((name, index) => wager.style.setProperty(name, `${next[index]}px`));
        noteCleared.add(wager);
      }
    };
    /* THE DEALER BUTTON OFF THE PHONE KEEPS CLEAR OF A SMARTER HUD SEAT BOX (2026-12-07). The box stands where
       a portrait stood but is wider, and a desktop button resting beside a bottom chair can touch it. The
       button slides clear the shortest straight way that touches no plate, tag, board or wager, from its own
       rest point on every pass (so it never compounds); with no box near it, nothing moves. */
    let dealerHudSlide: string | null = null;
    const clearDealerOfHudBoxes = () => {
      const dealer = scaler.querySelector<HTMLElement>('.dealer-button');
      if (!dealer) return;
      if (dealerHudSlide !== null && dealer.style.translate === dealerHudSlide) {
        dealer.style.removeProperty('translate');
      }
      dealerHudSlide = null;
      const boxOf = (element: Element) => {
        const r = element.getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height };
      };
      const rest = boxOf(dealer);
      if (!rest.width || !rest.height) return;
      const boxes = Array.from(scaler.querySelectorAll('.hud-box')).map(boxOf);
      const others = Array.from(
        page.querySelectorAll(
          '.seat__info,.seat__action,.seat__bounty,.seat__position-badge,.seat__cards .seat__card,.seat__bet-chips,.community-area,.pot-display,.pot-display__pile,.table-brand,.hud-box'
        )
      )
        .map(boxOf)
        .filter((box) => box.width > 0 && box.height > 0);
      const slide = { dx: 0, dy: 0 };
      for (const target of boxes) {
        if (!target.width || !target.height) continue;
        const step = slideClearOfNoteMarker(
          { ...rest, left: rest.left + slide.dx, top: rest.top + slide.dy },
          target,
          others.filter(
            (other) =>
              !(
                other.left === target.left &&
                other.top === target.top &&
                other.width === target.width
              )
          )
        );
        slide.dx += step.dx;
        slide.dy += step.dy;
      }
      if (!slide.dx && !slide.dy) return;
      const scale = tableRenderScale(scaler);
      dealerHudSlide = `${(slide.dx / scale).toFixed(1)}px ${(slide.dy / scale).toFixed(1)}px`;
      dealer.style.translate = dealerHudSlide;
    };
    const hasPendingCardMotion = (rows: HTMLElement[]) => {
      const entering = rows
        .flatMap((row) => row.getAnimations?.({ subtree: true }) ?? [])
        .filter(
          (animation) =>
            animation.playState === 'running' &&
            Number.isFinite(animation.effect?.getComputedTiming().iterations)
        );
      for (const animation of entering)
        if (!observedCardAnimations.has(animation)) {
          observedCardAnimations.add(animation);
          const completed = () => {
            if (active) schedule();
          };
          void animation.finished.then(completed, completed);
        }
      return entering.length > 0;
    };
    /* The tabled hands. On a phone they are placed BEFORE the wagers and the
       dealer button (Dan 2026-10-22: a shown hand must be clearly displayed at
       its own player), which are then placed round them; elsewhere, after. */
    const placeRows = (withMarkers: boolean) => {
      // Decode the fixed outline before committing any new showdown slot.
      if (
        window.innerWidth > 480 &&
        window.innerWidth <= 768 &&
        window.innerHeight > window.innerWidth &&
        page.getAttribute('data-seats') === '9' &&
        page.getAttribute('data-kill-enabled') === 'false' &&
        [2, 3, 4, 5, 6].includes(Number(page.getAttribute('data-hole-card-count'))) &&
        !artwork.ready()
      )
        return false;
      const rows = Array.from(scaler.querySelectorAll<HTMLElement>('.seat__cards--revealed')).sort(
        (a, b) =>
          // Edge chairs' shown hands are confined by the viewport. Reserve
          // those narrow lanes first, then place the flexible cap hands in
          // the space between them, in six- and nine-seat rings alike.
          Number(Boolean(a.closest('.seat-wrapper--cap,.seat-wrapper--top'))) -
          Number(Boolean(b.closest('.seat-wrapper--cap,.seat-wrapper--top')))
      );
      // Do not capture a partial deal/flip or reveal-size transition as the
      // permanent card width. Every owed animation still plays to completion;
      // its own finite completion resumes this same placement transaction.
      if (hasPendingCardMotion(rows.filter((row) => !settled.current.rows.has(row)))) return false;
      const scale = tableRenderScale(scaler);
      const visibleBox = (element: Element): CardBox | null => {
        // Corner badges share the avatar's breathing and winner wrapper. Its
        // compositor pose must not turn into a new permanent card/wager lane.
        const box =
          element instanceof HTMLElement && element.matches('.seat__position-badge')
            ? restingAvatarBox(element, scale)
            : element.getBoundingClientRect();
        return box.width > 0 && box.height > 0 ? box : null;
      };
      const protectedEntries = Array.from(
        page.querySelectorAll(
          (withMarkers ? '.seat__bet-chips, ' : '') +
            // .hud-box: the Smarter HUD seat box stands where its portrait stood (2026-12-07); a wager or a
            // shown hand keeps clear of it as of the portrait.
            '.community-area, .table-brand, .seat__avatar-img, .hud-box, .pot-area, .pot-display, .seat__info, .seat__strength, .seat__action, .seat__bounty, .seat__position-badge, .pot-display__pile, .action-panel, .bbj-widget, .bbj-mini-plate, .cch-column, .chat-collapsed'
        )
      ).flatMap((element) => {
        // Transparent canvas is not a foreign character. Retain the same
        // card/panel keep-outs while measuring actual decoded avatar paint.
        const box =
          element instanceof HTMLImageElement && element.matches('.seat__avatar-img')
            ? (() => {
                // The resting slot, never the zoomed mobile paint layer that
                // may be on screen between passes; the enlarged footprint is
                // added once, by its reservation below.
                const baseline =
                  artwork.paintedBox(element, true, restingAvatarBox(element, scale)) ??
                  visibleBox(element);
                return baseline
                  ? mobileAvatarCardReservation(
                      element,
                      baseline,
                      scaler,
                      page as HTMLElement,
                      mobilePaint.current
                    )
                  : null;
              })()
            : visibleBox(element);
        const reserved =
          box && element instanceof HTMLElement && element.matches('.seat__info')
            ? mobileFrameCardReservation(element, box, page as HTMLElement, mobilePaint.current)
            : box;
        return reserved ? [{ element, box: reserved }] : [];
      });
      // Newly shown cards respect chips that already landed on this street.
      if (!withMarkers)
        for (const bet of wagers()) {
          if (!settled.current.wagers.get(bet)?.landed) continue;
          const box = visibleBox(bet);
          if (box) protectedEntries.push({ element: bet, box });
        }
      const protectedBoxes = protectedEntries.map(({ box }) => box);
      // A later seat can reveal before an earlier DOM sibling. Reserve every
      // already-settled hand before allocating any new one, regardless of order.
      for (const fixedRow of rows) {
        if (!settled.current.rows.has(fixedRow)) continue;
        const boxes = Array.from(fixedRow.querySelectorAll('.seat__card'))
          .map(visibleBox)
          .filter((box): box is CardBox => box !== null);
        if (!boxes.length) continue;
        const left = Math.min(...boxes.map((box) => box.left));
        const top = Math.min(...boxes.map((box) => box.top));
        protectedBoxes.push({
          left,
          top,
          width: Math.max(...boxes.map((box) => box.left + box.width)) - left,
          height: Math.max(...boxes.map((box) => box.top + box.height)) - top,
        });
      }
      const dealerNode = scaler.querySelector<HTMLElement>('.dealer-button');
      const retainedDealer =
        dealerNode &&
        settled.current.dealer?.owner ===
          `${dealerNode.dataset.ownerX}:${dealerNode.dataset.ownerY}`;
      const dealer = withMarkers || retainedDealer ? dealerNode : null;
      if (dealer) {
        const settled = dealerSettledBox(scaler, dealer);
        if (settled) protectedBoxes.push(settled);
      }
      const pageBounds = page.getBoundingClientRect();
      for (const row of rows) {
        // Top-cap reveals need daylight below the mobile page's clipping
        // edge. Jackpot rectangles remain individual keep-outs: reserving
        // their entire horizontal band would push a centred hand to a neighbour.
        const mobileTop =
          pageBounds.top +
          (row.closest('.seat-wrapper--cap') && window.innerWidth <= 768 ? 8 * scale : 0);
        const bounds = {
          left: pageBounds.left,
          top: mobileTop,
          width: pageBounds.width,
          height: Math.max(0, pageBounds.bottom - mobileTop),
        };

        const fixed = settled.current.rows.get(row);
        if (fixed !== undefined) {
          restoreRow(row, fixed);
          const cards = Array.from(row.querySelectorAll('.seat__card'))
            .map(visibleBox)
            .filter((box): box is CardBox => box !== null);
          if (cards.length) {
            const left = Math.min(...cards.map((card) => card.left));
            const top = Math.min(...cards.map((card) => card.top));
            protectedBoxes.push({
              left,
              top,
              width: Math.max(...cards.map((card) => card.left + card.width)) - left,
              height: Math.max(...cards.map((card) => card.top + card.height)) - top,
            });
          }
          continue;
        }
        // Hero containers span the reserved bottom strip; only the painted
        // cards are obstacles, not that transparent flex alignment space.
        const cards = Array.from(row.querySelectorAll('.seat__card'))
          .map(visibleBox)
          .filter((box): box is CardBox => box !== null);
        if (!cards.length) continue;
        const left = Math.min(...cards.map((card) => card.left));
        const top = Math.min(...cards.map((card) => card.top));
        const box = {
          left,
          top,
          width: Math.max(...cards.map((card) => card.left + card.width)) - left,
          height: Math.max(...cards.map((card) => card.top + card.height)) - top,
        };
        // Dan 2026-10-22: a tabled hand must be clearly shown, and shown at
        // its own player. A villain's tabled row is drawn over that player's
        // own art (the bust, the action tag, the bounty and position chips),
        // never its plate, so a full-size PLO5 or PLO6 row stays beside its
        // owner instead of being pushed across the table to the first empty
        // patch of felt.
        const seat = row.classList.contains('seat__cards--opponent') ? row.closest('.seat') : null;
        // Keep DOM ownership, not a second animated rectangle measurement:
        // equal boxes are not identity, and one avatar/action can change its
        // painted box between layout reads without becoming another player.
        const ownBoxes = new Set(
          protectedEntries
            .filter(
              ({ element }) =>
                seat?.contains(element) &&
                element.matches(
                  '.seat__avatar-img, .hud-box, .seat__action, .seat__bounty, .seat__position-badge'
                )
            )
            .map(({ box }) => box)
        );
        const others = protectedBoxes.filter((other) => !ownBoxes.has(other));
        // The hand stands nearer its own player than any other (avatar
        // centres), whenever any such spot exists.
        const mineImage = seat?.querySelector<HTMLImageElement>('.seat__avatar-img');
        const mineAt = mineImage ? restingAvatarBox(mineImage, scale) : null;
        const centres = Array.from(
          scaler.querySelectorAll('.seat:not(.seat--empty) .seat__avatar-img')
        )
          .map((img) => restingAvatarBox(img as HTMLImageElement, scale))
          .filter((r) => r.width > 0 && r !== mineAt)
          .map((r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 }));
        const ownsIt = (candidate: CardBox) => {
          if (!mineAt || !mineAt.width) return true;
          const x = candidate.left + candidate.width / 2;
          const y = candidate.top + candidate.height / 2;
          const own = Math.hypot(
            x - (mineAt.left + mineAt.width / 2),
            y - (mineAt.top + mineAt.height / 2)
          );
          return centres.every(
            (c) =>
              Math.hypot(
                c.x - (mineAt.left + mineAt.width / 2),
                c.y - (mineAt.top + mineAt.height / 2)
              ) < 1 || own + 4 < Math.hypot(x - c.x, y - c.y)
          );
        };
        // Prefer the owner's lane with zero extra padding before moving a
        // shown hand beside another chair. Rectangles still cannot overlap.
        const place = (candidate: CardBox) =>
          placeProtectedCardRow(candidate, others, bounds, cards.length >= 5 ? 3 : 4, ownsIt) ??
          placeProtectedCardRow(candidate, others, bounds, 0, ownsIt) ??
          placeProtectedCardRow(candidate, others, bounds);
        let natural = box;
        let next = place(box);
        // Shorter tabled rows that cannot stay at their own player
        // at full spacing closes up, a step at a time, before it is allowed to
        // leave: every card keeps the board's size and its rank and suit
        // corner, the row just overlaps more. Only when no spacing is this
        // player's does it drop to 85 percent of the board's size. Widths are
        // computed rather than measured, because cards glide over 0.2s.
        const count = cards.length;
        if (seat && count >= 2 && count <= 6) {
          // The spacing and card size this hand was drawn at, and the ones the
          // stylesheet gives it, so a closed-up hand can be judged at full size.
          const inlineStep = parseFloat(row.style.getPropertyValue('--vh-step-f'));
          const inlineWidth = row.style.getPropertyValue('--vh-card-w');
          const drawnW = Math.max(...cards.map((card) => card.width));
          if (!Number.isFinite(inlineStep)) {
            row.dataset.baseStep = getComputedStyle(row).getPropertyValue('--vh-step-f').trim();
          }
          if (!inlineWidth) row.dataset.baseCardW = String(drawnW / scale);
          const base = parseFloat(row.dataset.baseStep ?? '') || 0.5;
          const fullW = (parseFloat(row.dataset.baseCardW ?? '') || drawnW / scale) * scale;
          const anchor = row.closest('.seat-wrapper--top')
            ? 'centre'
            : seat.classList.contains('seat--cards-right')
              ? 'right'
              : 'left';
          // The row's own anchors: its bottom edge, and its outboard edge (or
          // its centre on a top-cap chair).
          const anchorX =
            anchor === 'left'
              ? box.left
              : anchor === 'right'
                ? box.left + box.width
                : box.left + box.width / 2;
          const bottom = box.top + box.height;
          const heightPerW = box.height / drawnW;
          const at = (step: number, size: number): CardBox => {
            const cardW = fullW * size;
            const width = cardW * (1 + (count - 1) * step);
            const height = cardW * heightPerW;
            const left =
              anchor === 'left'
                ? anchorX
                : anchor === 'right'
                  ? anchorX - width
                  : anchorX - width / 2;
            return { left, top: bottom - height, width, height };
          };
          const shifted = (from: CardBox, to: CardBox) =>
            Math.hypot(to.left - from.left, to.top - from.top);
          // Board size first, at its own spacing, then closing up, then (only
          // when nothing else is this player's) 85 percent of the board's size.
          const tries: Array<[number, number]> = [];
          for (const size of count >= 5 ? [1] : [1, 0.85])
            for (const step of [base, 0.6, 0.5, 0.4, 0.32, 0.27])
              if (
                step <= base &&
                (count < 5 || step >= 0.5) &&
                !tries.some(([a, b]) => a === step && b === size)
              )
                tries.push([step, size]);
          let pick: { step: number; size: number; from: CardBox; to: CardBox } | null = null;
          for (const [step, size] of tries) {
            const from = at(step, size);
            const to =
              placeProtectedCardRow(from, others, bounds, 4, ownsIt) ??
              placeProtectedCardRow(from, others, bounds, 0, ownsIt);
            if (!to) continue;
            if (!pick || shifted(from, to) < shifted(pick.from, pick.to))
              pick = { step, size, from, to };
            if (shifted(from, to) <= fullW * size * 1.5) break;
          }
          if (!pick) {
            const from = at(base, 1);
            const to = placeProtectedCardRow(from, others, bounds);
            if (to) pick = { step: base, size: 1, from, to };
          }
          if (pick) {
            if (pick.step === base) row.style.removeProperty('--vh-step-f');
            else row.style.setProperty('--vh-step-f', String(pick.step));
            if (pick.size === 1) row.style.removeProperty('--vh-card-w');
            else row.style.setProperty('--vh-card-w', `${(fullW * pick.size) / scale}px`);
            natural = pick.from;
            next = pick.to;
          }
        }
        if (next) {
          // translate is independent of the deal/flip transform and preserves animations.
          row.style.translate = `${(next.left - natural.left) / scale}px ${(next.top - natural.top) / scale}px`;
          protectedBoxes.push(next);
        } else {
          // No clearer spot on this felt: the hand stays where it is drawn.
          row.style.removeProperty('translate');
          protectedBoxes.push(natural);
        }
        // Dan 2026-10-23: shown cards never move once they are on the table.
        // Every tabled hand (Hold'em through PLO6) keeps this slot, spacing and
        // size for the rest of the hand; only a new hand or a real change in
        // the table's own geometry may place it again.
        settled.current.rows.set(row, {
          translate: row.style.translate || '',
          width: row.style.getPropertyValue('--vh-card-w'),
          step: row.style.getPropertyValue('--vh-step-f'),
        });
      }
      return true;
    };
    const artwork = createOpponentAvatarLayout(
      scaler,
      page as HTMLElement,
      opponentArt.current,
      () => schedule()
    );
    let paintReady = false;
    const placeBase = (
      remainingOwnerSpacingPasses = wagers().length,
      spacingOrigins?: Map<HTMLElement, { y: number; radius: number }>
    ) => {
      const geometryReset = refreshGeometry();
      const ringReset = artwork.prepare(handKey);
      if (ringReset) {
        for (const bet of wagers()) {
          if (!settled.current.wagers.get(bet)?.landed) settled.current.wagers.delete(bet);
        }
        settled.current.pods = new WeakMap();
        settled.current.dealer = null;
        settled.current.rows = new WeakMap();
        settled.current.ownerSpacingTried = new WeakSet();
      }
      if (geometryReset) resetWagers();
      const offsetNames = ['--bet-offset-x', '--bet-offset-y', '--collect-dx', '--collect-dy'];
      for (const bet of wagers()) {
        const stored = settled.current.wagers.get(bet);
        if (stored && sameWager(bet, stored)) {
          offsetNames.forEach((name, index) => bet.style.setProperty(name, stored.offsets[index]));
          if (!stored.landed) continue;
          if (stored.translation) translateWager(bet, stored.translation);
          // A raise's label width or an all-in sibling can change the CSS rest
          // point. Keep this contribution's actual scaler-relative centre.
          const correction = retainedWagerCorrection(
            stored.anchor,
            bet.getBoundingClientRect(),
            scaler.getBoundingClientRect(),
            tableRenderScale(scaler),
            wagerRestPoint(bet)
          );
          if (!correction.x && !correction.y) continue;
          const values = stored.offsets.map((value) => parseFloat(value) || 0);
          if (stored.translation) {
            stored.translation = [
              stored.translation[0] + correction.x,
              stored.translation[1] + correction.y,
            ];
            translateWager(bet, stored.translation);
          }
          stored.offsets = [
            values[0] + (stored.translation ? 0 : correction.x),
            values[1] + (stored.translation ? 0 : correction.y),
            values[2] - correction.x,
            values[3] - correction.y,
          ].map((value) => `${value}px`);
          offsetNames.forEach((name, index) => bet.style.setProperty(name, stored.offsets[index]));
        } else {
          settled.current.wagers.delete(bet);
          restoreTranslation(bet);
          ownedTranslations.delete(bet);
          offsetNames.forEach((name) => bet.style.removeProperty(name));
        }
      }
      const dealerElement = scaler.querySelector<HTMLElement>('.dealer-button');
      if (dealerElement) {
        const owner = `${dealerElement.dataset.ownerX}:${dealerElement.dataset.ownerY}`;
        const cached = settled.current.dealer;
        if (cached?.owner === owner) dealerElement.style.translate = cached.translate;
        else dealerElement.style.removeProperty('translate');
      }
      const rows = Array.from(scaler.querySelectorAll<HTMLElement>('.seat__cards--revealed'));
      rows.forEach((row) => {
        const fixed = settled.current.rows.get(row);
        if (fixed === undefined) row.style.removeProperty('translate');
        else restoreRow(row, fixed);
      });
      // A closed-up spacing belongs to one tabled hand; the same element holds
      // the next hand face down.
      scaler
        .querySelectorAll<HTMLElement>('.seat__cards:not(.seat__cards--revealed)')
        .forEach((cluster) => {
          settled.current.rows.delete(cluster);
          cluster.style.removeProperty('--vh-step-f');
          cluster.style.removeProperty('--vh-card-w');
          delete cluster.dataset.baseStep;
          delete cluster.dataset.baseCardW;
        });
      const scale = tableRenderScale(scaler);
      const pageBox = page.getBoundingClientRect();
      // Only the phone reference layout moves hidden fans onto the felt.
      // Compact compatibility layouts keep their established outboard fans;
      // do not add those outside cards to their already dense marker search.
      const inwardFans =
        window.innerWidth > 480 &&
        window.innerWidth <= 640 &&
        window.innerHeight > window.innerWidth &&
        (page.getAttribute('data-seats') === '6' || page.getAttribute('data-seats') === '9');
      // Dan 2026-11-22: every top chair stands on its rail (topChairRail.ts).
      const railRule = topChairRailViewport(window.innerWidth, window.innerHeight);
      const railRest = topChairRest(
        page.getAttribute('data-seats'),
        window.innerWidth,
        window.innerHeight
      );
      // The six-max phone top chair's caption rides above its crown, so it is
      // the one whose caption can be dropped clear of the tab bar.
      const railTopSeat = sixSeatPhoneRail(
        page.getAttribute('data-seats'),
        window.innerWidth,
        window.innerHeight
      );
      const markerCards = inwardFans
        ? '.seat__cards .seat__card'
        : '.seat--hero .seat__cards .seat__card,.seat__cards--revealed .seat__card';
      // Production uses the desktop-width viewport on phones. Preserve the
      // legacy <=480px fallback for browsers that ignore that viewport.
      const sixMax = page.getAttribute('data-seats') === '6' && pageBox.width > 480;
      for (const pod of scaler.querySelectorAll('.seat-wrapper--cap, .seat-wrapper--top')) {
        const seat = pod.querySelector<HTMLElement>('.seat');
        // The portrait top seat raises its plate and fan together. Other
        // six-max layouts keep the 3px overlap for the full PLO row.
        if (sixMax) seat?.style.setProperty('--sp-wrap-overlap', 'var(--sp-six-cap-overlap, 3px)');
        else seat?.style.removeProperty('--sp-wrap-overlap');
      }
      topPods().forEach((pod) => {
        if (sixMax) {
          const avatar = pod.querySelector<HTMLImageElement>('.seat__avatar-img');
          const pose = `${avatar ? avatarRestPose(avatar) : ''}:${window.innerWidth <= 768}`;
          // Folded/resting posture is a layout input. Gesture frames are not.
          if (settled.current.podPoses.get(pod) !== pose) settled.current.pods.delete(pod);
          settled.current.podPoses.set(pod, pose);
        }
        const shift = settled.current.pods.get(pod);
        if (shift === undefined) {
          pod.style.removeProperty('translate');
          pod.style.removeProperty('--sp-top-seat-shift');
        } else {
          pod.style.translate = `0px ${shift}px`;
          pod.style.setProperty('--sp-top-seat-shift', `${shift}px`);
        }
      });
      // A seat can leave the top lane while it is on screen: a tournament
      // table renders one snapshot as a cash table on reconnect (its top seats
      // carry seat-wrapper--top until isTournament arrives), and the seat count
      // can change. The shift belongs to the lane, not to the seat, so a pod
      // outside it keeps none. Without this the reconnect's shift stayed on a
      // tournament's cap seat for the rest of the session and parked that
      // player on the felt (Dan 2026-11-02, jam_degen, Sunday Funday Late PKO).
      const lane = new Set(topPods());
      scaler
        .querySelectorAll<HTMLElement>('.seat-wrapper--cap, .seat-wrapper--top')
        .forEach((pod) => {
          if (lane.has(pod)) return;
          settled.current.pods.delete(pod);
          settled.current.podPoses.delete(pod);
          pod.style.removeProperty('translate');
          pod.style.removeProperty('--sp-top-seat-shift');
        });
      const chrome = Array.from(page.querySelectorAll('.bbj-widget, .bbj-mini-plate'))
        .map((element) => element.getBoundingClientRect())
        .filter((box) => box.width > 0 && box.height > 0);
      // Every phone table needs the top-seat lane, including tables without
      // a payable Mini BBJ or any jackpot. Keep the declared plate band when
      // chrome is absent; the embedded page already starts below the tab bar.
      const plateHeight =
        parseFloat(getComputedStyle(page).getPropertyValue('--sp-bbj-plate-h')) || 0;
      const chromeBottom = chrome.length
        ? Math.max(...chrome.map((box) => box.bottom))
        : pageBox.top + plateHeight;
      if (sixMax || pageBox.width <= 768) {
        // Each top pod's own placement, computed exactly as before. A second
        // pass below levels chairs that share one rail line.
        const placed: {
          pod: HTMLElement;
          shift: number;
          floor: number;
          plateTop: number;
        }[] = [];
        for (const pod of topPods()) {
          if (settled.current.pods.has(pod)) continue;
          const avatar = pod.querySelector<HTMLImageElement>('.seat__avatar-img');
          const image = avatar ? restingAvatarBox(avatar, scale) : null;
          if (image && image.height > 0) {
            // Dan 2026-10-22: "pull the table down so the top player isn't
            // scrunched up." The pod's highest painted part (the art, or the
            // position chip on its corner) keeps 8px of air below the jackpot
            // plate rather than 4px against it.
            const badgeElement = pod.querySelector<HTMLElement>('.seat__position-badge');
            const badge = badgeElement ? restingAvatarBox(badgeElement, scale) : null;
            const badgeTop = badge && badge.height > 0 ? badge.top : Infinity;
            const highest = Math.min(image.top, badgeTop);
            // The same part measured by its painted crown: library canvases
            // carry up to a third of their height as transparency above the
            // head (free_penguin 31%). Anchor the lane to that visible head,
            // not to transparent canvas which would leave an extra gap.
            const paintedHighest = Math.min(
              avatar ? restingAvatarTop(avatar, scale) : image.top,
              badgeTop
            );
            // On the shortest nine-seat phones a board-sized PLO hand needs
            // a full card-height lane between the jackpot and its own plate.
            const largeHand = scaler.querySelector(
              ".seat__cards:is([data-card-count='5'], [data-card-count='6'])"
            );
            const cardHeight =
              ((parseFloat(
                scaler.style.getPropertyValue('--sp-tabled-card-w') ||
                  scaler.style.getPropertyValue('--sp-board-card-w')
              ) || 0) *
                92) /
              64;
            const plateTop =
              pod.querySelector('.seat__info')?.getBoundingClientRect().top ?? highest;
            const shiftFor = (top: number) => {
              const clearance =
                largeHand && window.innerHeight > window.innerWidth
                  ? Math.max(8, cardHeight + 9 - (plateTop - top))
                  : 8;
              // Dan 2026-10-26: the six-max top-centre villain rises to the
              // tab/action bar, with only the crown clipped. Corner jackpot
              // plates do not reserve a band across this centred seat. Anchor
              // the actual art, not its transparent slot or position badge.
              const anchorTop = sixMax && avatar ? restingAvatarTop(avatar, scale) : top;
              const naturalTarget = sixMax
                ? pageBox.top - 2 * scale
                : chromeBottom + clearance * scale;
              // A revealed top hand needs its full height above its own plate.
              // Lower the pod as one unit instead of forcing the cards sideways
              // into a neighbour when the compact crown anchor clips that lane.
              const target =
                window.innerWidth <= 768
                  ? Math.max(
                      naturalTarget,
                      Math.max(pageBox.top, chromeBottom) +
                        (cardHeight + 9) * scale -
                        (plateTop - anchorTop)
                    )
                  : naturalTarget;
              return (target - anchorTop) / scale;
            };
            const shift = shiftFor(
              page.getAttribute('data-seats') === '6' ? highest : paintedHighest
            );
            placed.push({
              pod,
              shift,
              // The least this pod may move: its painted head (or chip) still
              // keeps the same air below the jackpot and its card lane.
              floor: sixMax ? shift : Math.min(shift, shiftFor(paintedHighest)),
              plateTop,
            });
          }
        }
        // Dan 2026-11-05, live FLH 0.50/1 on a phone: "MAMAPRIYA IS TOO LOW".
        // Two chairs on one rail line sit level whatever character either
        // wears. Anchoring each pod by its image box parked a penguin's plate
        // 51px below a wolf's: the penguin's box carries transparent canvas
        // above its head. A pod whose plate lands below another plate on its
        // line rises to it, never past the point where its painted head would
        // break the jackpot clearance. Same-art lanes are unchanged.
        const railLine = (pod: HTMLElement) => pod.style.top;
        const plateNow = (pod: HTMLElement) =>
          pod.querySelector('.seat__info')?.getBoundingClientRect().top;
        for (const entry of placed) {
          // Dan 2026-11-22: on a portrait phone or tablet every top chair is
          // placed from the rail up, never from the tab bar or the jackpot
          // plate down. Its plate rests on its own rail station; the crown
          // goes wherever that leaves it (under the jackpot plaque and the tab
          // bar, which paint above it). Two chairs on one rail line share the
          // station, so they sit level. topChairRail.ts.
          const station = parseFloat(railLine(entry.pod));
          const plate = entry.pod.querySelector('.seat__info')?.getBoundingClientRect();
          if (railRule && plate && stationIsOnTheTopRail(station)) {
            const ring = scaler.getBoundingClientRect();
            entry.shift = topChairRailShift({
              ringTop: ring.top,
              ringHeight: ring.height,
              stationPct: station,
              plateTop: entry.plateTop,
              plateHeight: plate.height,
              scale,
              rest: railRest,
            });
            continue;
          }
          if (sixMax) continue;
          let level = entry.plateTop + entry.shift * scale;
          for (const other of placed)
            if (railLine(other.pod) === railLine(entry.pod))
              level = Math.min(level, other.plateTop + other.shift * scale);
          for (const pod of topPods()) {
            if (pod === entry.pod || !settled.current.pods.has(pod)) continue;
            const top = plateNow(pod);
            if (railLine(pod) === railLine(entry.pod) && top !== undefined)
              level = Math.min(level, top);
          }
          // Off the rail rule (a landscape or wide viewport whose table page is
          // 768px or narrower): each pod's own placement, levelled with its line.
          entry.shift = Math.max(entry.floor, (level - entry.plateTop) / scale);
        }
        for (const { pod, shift } of placed) {
          pod.style.translate = `0px ${shift}px`;
          // Bets use the scaler's rail coordinates. Moving the top avatar
          // within its lane must not carry its bet onto the player plate.
          pod.style.setProperty('--sp-top-seat-shift', `${shift}px`);
          settled.current.pods.set(pod, String(shift));
        }
      }
      // Avatar normalization and loaded fonts can change the crown rise in
      // this frame. Complete SeatSlot's existing measurement synchronously,
      // before allocating chairs, recording keep-outs or landing a wager.
      // Otherwise its queued measurement can move a tag into a fixed neighbour.
      scaler
        .querySelectorAll('.seat')
        .forEach((seat) => seat.dispatchEvent(new Event('seatcaptionmeasure')));
      // The six-max phone top chair keeps its action caption in the lane above
      // its crown wherever that lane is on screen, and just under the tab bar
      // where the crown has gone behind it. Read every pass from the current
      // crown rise; the chair never moves for it. Every other top chair's
      // caption hangs below its plate (SeatSlot.css), so it needs no drop.
      for (const pod of scaler.querySelectorAll<HTMLElement>(
        '.seat-wrapper--cap, .seat-wrapper--top'
      )) {
        const seat = pod.querySelector<HTMLElement>('.seat');
        if (!seat) continue;
        if (!railTopSeat || seat.classList.contains('seat--empty')) {
          seat.style.removeProperty('--sp-rail-caption-drop');
          continue;
        }
        const header = page
          .closest('.multi-table-page')
          ?.querySelector('.multi-table-page__tab-bar-wrapper');
        const seatStyle = getComputedStyle(seat);
        const drop = topChairCaptionDrop({
          seatTop: seat.getBoundingClientRect().top,
          rise: parseFloat(seatStyle.getPropertyValue('--sp-art-rise')) || 0,
          tagHeight: parseFloat(seatStyle.getPropertyValue('--sp-tag-h')) || 20,
          headerBottom: header ? header.getBoundingClientRect().bottom : pageBox.top,
          scale,
        });
        const value = `${Math.round(drop * 100) / 100}px`;
        if (seat.style.getPropertyValue('--sp-rail-caption-drop') !== value)
          seat.style.setProperty('--sp-rail-caption-drop', value);
      }
      if (artwork.space()) {
        // Metadata arrives after initial card placement. Rebase shown rows
        // once against the final opponent position, then retain that slot.
        settled.current.rows = new WeakMap();
        rows.forEach((row) => {
          row.style.removeProperty('translate');
          row.style.removeProperty('--vh-step-f');
          row.style.removeProperty('--vh-card-w');
          delete row.dataset.baseStep;
          delete row.dataset.baseCardW;
        });
      }
      // The helper is recreated on a runout effect revision, while its public
      // image metadata resolves from the shared cache on the next microtask.
      // Keep existing slots until that explicit read completes; substituting
      // raw transparent image squares here would falsely evict those slots.
      // Observers normalize the same artwork too. Do not run their marker
      // search against temporary raw-image bounds before metadata rebases them.
      // A terminal metadata failure still releases the baseline placer.
      placeInitialWagers();
      if (artwork.awaitingMetadata() || artwork.awaitingInitialLayout()) return;
      // This synchronous transaction changes only chair/caption translation.
      // Project each already normalized portrait from one permanent snapshot
      // instead of walking its CSS transform chain for every trial candidate.
      const permanentBoxes = new WeakMap<
        HTMLElement,
        {
          seat: HTMLElement;
          at: DOMRect;
          box: DOMRect;
          width: number;
          height: number;
          scale: number;
        }
      >();
      const measurePermanentBox = (image: HTMLElement, ratio: number): DOMRect => {
        const seat = image.closest<HTMLElement>('.seat');
        if (!seat) return restingAvatarBox(image, ratio);
        const at = seat.getBoundingClientRect();
        const prior = permanentBoxes.get(image);
        if (
          prior &&
          prior.seat === seat &&
          prior.scale === ratio &&
          prior.at.width === at.width &&
          prior.at.height === at.height &&
          prior.width === image.offsetWidth &&
          prior.height === image.offsetHeight
        ) {
          const dx = at.left - prior.at.left,
            dy = at.top - prior.at.top;
          return !dx && !dy
            ? prior.box
            : new DOMRect(
                prior.box.left + dx,
                prior.box.top + dy,
                prior.box.width,
                prior.box.height
              );
        }
        const box = restingAvatarBox(image, ratio);
        permanentBoxes.set(image, {
          seat,
          at,
          box,
          width: image.offsetWidth,
          height: image.offsetHeight,
          scale: ratio,
        });
        return box;
      };
      const boxSources = new WeakMap<CardBox, Element>();
      const paintedSources = new WeakMap<CardBox, HTMLImageElement>();
      const paintedTests = new WeakMap<CardBox, (target: CardBox, gap?: number) => boolean>();
      const visibleBox = (element: Element): CardBox | null => {
        const rest =
          element instanceof HTMLElement &&
          element.matches('.seat__avatar-img,.seat__position-badge')
            ? measurePermanentBox(element, scale)
            : undefined;
        const painted =
          element instanceof HTMLImageElement && element.matches('.seat__avatar-img')
            ? (artwork.paintedBox(element, true, rest) ?? rest!)
            : null;
        // Dan 2026-11-12: a phone portrait enlarged by the fixed mobile paint
        // is a display like any other. Markers (chips, the puck) must rest
        // clear of the enlarged portrait, not only of the original art, so
        // the enlarged footprint is the obstacle and all of it counts as paint.
        const enlarged =
          painted && element instanceof HTMLImageElement
            ? mobileAvatarCardReservation(
                element,
                painted,
                scaler,
                page as HTMLElement,
                mobilePaint.current
              )
            : null;
        const box =
          painted && enlarged
            ? enlarged === painted
              ? painted
              : new DOMRect(enlarged.left, enlarged.top, enlarged.width, enlarged.height)
            : element instanceof HTMLElement && element.matches('.seat__position-badge')
              ? measurePermanentBox(element, scale)
              : element.getBoundingClientRect();
        boxSources.set(box, element);
        if (element instanceof HTMLImageElement && element.matches('.seat__avatar-img')) {
          paintedSources.set(box, element);
          paintedTests.set(
            box,
            enlarged && enlarged !== painted
              ? (target: CardBox, gap = 0) =>
                  target.left < box.left + box.width + gap &&
                  target.left + target.width > box.left - gap &&
                  target.top < box.top + box.height + gap &&
                  target.top + target.height > box.top - gap
              : artwork.preparePaintedTouch(element, true, rest)
          );
        }
        return box.width > 0 && box.height > 0 ? box : null;
      };
      // DOMRect fields are native accessors. Keep source-box identity and
      // candidate construction intact, but read immutable obstacle numbers
      // once per transaction for the inner collision loop.
      const collisionBoxes = new WeakMap<CardBox, CardBox>();
      const collisionBox = (obstacle: CardBox): CardBox => {
        let numeric = collisionBoxes.get(obstacle);
        if (!numeric) {
          numeric = {
            left: obstacle.left,
            top: obstacle.top,
            width: obstacle.width,
            height: obstacle.height,
          };
          collisionBoxes.set(obstacle, numeric);
        }
        return numeric;
      };
      const markerTouches = (candidate: CardBox, obstacle: CardBox) => {
        const image = paintedSources.get(obstacle);
        return image
          ? // The prepared paint already contains the complete idle sweep.
            // Keep half a layout pixel of air without adding that breath twice.
            paintedTests.get(obstacle)!(candidate, 0.5)
          : wagerBoxesOverlap(candidate, collisionBox(obstacle));
      };
      // 2026-10-24: every portrait viewport up to 768px, not only phones up to
      // 480. Above 480 the desktop order placed the shown hands AFTER the
      // wagers and the button, and a board-sized PLO5/PLO6 row that could not
      // stand at its owner fell through to the unowned fallback: parked under
      // the hero or in front of another player. Here the hands are placed
      // first, at their own players, and the markers are placed round them.
      let allocationUnresolved = false;
      const promoteWagers = () => {
        if (!artwork.ready() || artwork.canMove() || allocationUnresolved) return;
        paintReady = true;
        for (const bet of wagers()) {
          const stored = settled.current.wagers.get(bet);
          if (stored && !stored.landed && sameWager(bet, stored)) {
            stored.anchor = wagerAnchor(
              bet.getBoundingClientRect(),
              scaler.getBoundingClientRect(),
              scale,
              wagerRestPoint(bet)
            );
            stored.landed = true;
          }
        }
      };
      const phoneMarkers =
        window.innerWidth <= PORTRAIT_CARD_LANE_MAX_VIEWPORT_PX &&
        window.innerHeight > window.innerWidth;
      if (phoneMarkers) {
        // Dan 2026-10-22: a tabled hand is the SAME SIZE AS THE BOARD's cards,
        // overlapped but never covered. The board is drawn through the felt's
        // perspective. TablePage publishes the settled board width from table geometry.
        // Measuring an animated board card here fed its transient scale back
        // into every shown hand's dimensions during the runout.
        if (!placeRows(false)) return;
        // Selecting a fallback width can itself start the owed reveal-size
        // tween. Reserve marker slots only after that actual geometry settles,
        // including already-cached rows and Hero's visible deal/peek motion.
        if (hasPendingCardMotion(Array.from(scaler.querySelectorAll<HTMLElement>('.seat__cards'))))
          return;
        // The six-max top chair stands on the rail (Dan 2026-11-22), so a hand
        // it tables can fill the whole lane between its plate and the tab bar.
        // Its caption then takes the nine-seat rail's answer: beside the shown
        // cards, never through them and never behind the bar.
        if (inwardFans && (page.getAttribute('data-seats') === '9' || railTopSeat)) {
          const header = page
            .closest('.multi-table-page')
            ?.querySelector('.multi-table-page__tab-bar-wrapper');
          const top = Math.max(pageBox.top, header?.getBoundingClientRect().bottom ?? 0);
          const protectedBoxes = Array.from(
            page.querySelectorAll(
              '.seat__info,.seat__cards .seat__card,.community-area,.pot-display,.bbj-widget,.bbj-mini-plate,.spectator-footer-bar,.action-panel,.chat-collapsed,.mtp-lobby-btn'
            )
          )
            .map((node) => node.getBoundingClientRect())
            .filter((r) => r.width && r.height);
          for (const caption of scaler.querySelectorAll<HTMLElement>(
            page.getAttribute('data-seats') === '9'
              ? '.seat > .seat__action'
              : ':is(.seat-wrapper--cap, .seat-wrapper--top):not(.seat-wrapper--hero) .seat > .seat__action'
          )) {
            const seat = caption.closest('.seat')!;
            const rect = caption.getBoundingClientRect();
            const [dx, dy] = caption.style.translate.split(/\s+/).map(parseFloat);
            const natural = {
              left: rect.left - (dx || 0) * scale,
              top: rect.top - (dy || 0) * scale,
              width: rect.width,
              height: rect.height,
            };
            const plate = seat.querySelector('.seat__info')?.getBoundingClientRect();
            if (!plate || !rect.width) continue;
            // A full-size reveal can occupy the entire lane above its plate.
            // Include one caption width beside that same plate so the fixed
            // header cannot force the tag back through the shown cards.
            const shown = Array.from(
              seat.querySelectorAll('.seat__cards--revealed .seat__card')
            ).map((card) => card.getBoundingClientRect());
            const captionReach = rect.width + 1;
            const left = Math.max(
              pageBox.left,
              Math.min(plate.left, ...shown.map((card) => card.left)) - captionReach
            );
            const ceiling = Math.max(top, natural.top - rect.height);
            const bounds = {
              left,
              top: ceiling,
              width:
                Math.min(
                  pageBox.right,
                  Math.max(plate.right, ...shown.map((card) => card.right)) + captionReach
                ) - left,
              height: plate.top - ceiling,
            };
            const next = placeProtectedCardRow(natural, protectedBoxes, bounds, 1);
            if (next) {
              caption.style.translate = `${(next.left - natural.left) / scale}px ${(next.top - natural.top) / scale}px`;
              protectedBoxes.push(new DOMRect(next.left, next.top, next.width, next.height));
            }
          }
        }
        if (inwardFans) placeHiddenFans(scaler, page, pageBox, scale);
        const canvas = scaler.getBoundingClientRect();
        // The painted chassis is tapered on a portrait phone only (TablePage.css,
        // 480px); a wider portrait felt is drawn flat, and the marker grid must
        // follow the felt actually painted.
        const portraitTaper =
          page.getAttribute('data-hero') === 'false' || window.innerWidth > 480 ? 0 : undefined;
        const size = { w: canvas.width, h: canvas.height, portraitTaper };
        const inset = (chipRadiusWidthPct(size) * canvas.width) / 100 + 3;
        const radius = (FELT_WINDOW.width * canvas.width) / 200 - inset;
        const cx = ((FELT_WINDOW.left + FELT_WINDOW.width / 2) * canvas.width) / 100;
        const upper =
          (FELT_WINDOW.top * canvas.height) / 100 + (FELT_WINDOW.width * canvas.width) / 200;
        const lower =
          ((FELT_WINDOW.top + FELT_WINDOW.height) * canvas.height) / 100 -
          (FELT_WINDOW.width * canvas.width) / 200;
        let cachedPoints: { x: number; y: number; depth: number }[] | null = null;
        const getPoints = () => {
          if (cachedPoints) return cachedPoints;
          const pts: { x: number; y: number; depth: number }[] = [];
          let depth = 0;
          const add = (x: number, y: number) => {
            const projected = projectPortraitTable(
              {
                x: (x / canvas.width) * 100,
                y: (y / canvas.height) * 100,
              },
              portraitTaper
            );
            pts.push({
              x: canvas.left + (projected.x * canvas.width) / 100,
              y: canvas.top + (projected.y * canvas.height) / 100,
              depth,
            });
          };
          for (const extra of [0, 10, 20, 28, 36, 44, 52, 64, 76, 88, 100]) {
            depth = extra;
            const band = radius - extra;
            for (let angle = 0; angle < 360; angle += 2) {
              const radians = (angle * Math.PI) / 180;
              add(
                cx + Math.cos(radians) * band,
                (Math.sin(radians) < 0 ? upper : lower) + Math.sin(radians) * band
              );
            }
            for (let y = upper; y <= lower; y += 3) {
              add(cx - band, y);
              add(cx + band, y);
            }
          }
          cachedPoints = pts;
          return pts;
        };
        /* Dan 2026-10-21: "MAKE SURE WHEN CHIPS ARE PUT IN THE POT THEY ARE
           ACTUALLY ON THE TABLE, AND NOT ON THE RAIL ... THEY NEED TO BE
           FARTHER IN." The bands are CENTRES, and a wager is a disc with its
           amount printed beside it (plus the ALL IN puck when the player is
           all in), so a centre a few pixels inside the felt still printed half
           the stack on the rail. Candidates now walk further in, and one is
           only eligible when the WHOLE wager box is on the painted felt with
           daylight to spare (see `wagerOnFelt`). */
        const ninePhoneFelt = inwardFans && page.getAttribute('data-seats') === '9';
        const board = ninePhoneFelt
          ? scaler.querySelector('.community-area')?.getBoundingClientRect()
          : undefined;
        const classicGreen = ninePhoneFelt && classicGreenSkin();
        const feltMarginPx = Math.max(8, canvas.width * 0.025);
        // Classic green's inner gold boundary is a rounded rectangle in the
        // 605x1000 skin. Stretch its native corners with the actual artwork:
        // the CSS surface itself is wider along both straight sides.
        const wagerOnFeltWithMargin = (box: CardBox, margin: number): boolean =>
          [
            [box.left, box.top],
            [box.left + box.width, box.top],
            [box.left, box.top + box.height],
            [box.left + box.width, box.top + box.height],
          ].every(([x, y]) => {
            const flat = unprojectPortraitTable(
              {
                x: ((x - canvas.left) / canvas.width) * 100,
                y: ((y - canvas.top) / canvas.height) * 100,
              },
              portraitTaper
            );
            const px = (flat.x * canvas.width) / 100;
            const py = (flat.y * canvas.height) / 100;
            const spineY = Math.min(Math.max(py, upper), lower);
            return Math.hypot(px - cx, py - spineY) <= radius + inset - margin;
          });
        const wagerOnFelt = (box: CardBox) =>
          wagerOnFeltWithMargin(box, feltMarginPx) &&
          (!classicGreen || insideClassicGreen(box, canvas, 8 * scale));
        const obstacles = Array.from(
          page.querySelectorAll(
            `.community-area, .table-brand, .pot-display, .pot-display__pile, .seat__avatar-img, .hud-box, .seat__info, .seat__action, .seat__bounty, .seat__position-badge, .seat__note-marker, ${markerCards}, .bbj-widget, .bbj-mini-plate, .chat-collapsed, .mtp-lobby-btn`
          )
        )
          .map(visibleBox)
          .filter((box): box is CardBox => box !== null);
        // The printed table name is the one obstacle a marker may stand on as a
        // last resort: on the smallest phones (320px) the players, the board and
        // the pot leave almost no bare felt, and printing over the felt's own
        // lettering beats stacking two players' chips in one spot.
        const brandBoxes = Array.from(page.querySelectorAll('.table-brand'))
          .map(visibleBox)
          .filter((box): box is CardBox => box !== null);
        // The nine-seat reference canvas has room beside the masthead. Its
        // edges must participate in the exact slot search and retained slots.
        const printing = ninePhoneFelt ? [] : brandBoxes;
        const hardObstacles = obstacles.filter(
          (box) =>
            !printing.some(
              (mark) =>
                mark.left === box.left &&
                mark.top === box.top &&
                mark.width === box.width &&
                mark.height === box.height
            )
        );

        /* Dan 2026-10-22: "that 50 cents to my left is actually my bet, it's
           sitting in front of the other player." The nearest clear felt spot
           can be nearer a neighbour than its owner when the owner's own front
           is crowded, and then the wager reads as the neighbour's. A wager may
           only stand where its OWN player is the nearest player (avatar
           centres), on every pool but the last-resort one. */
        /* Dan 2026-10-25, with two phone screenshots: "CHIPS ARE STILL
           DISPLAYING IN THE WRONG LOCATIONS INSTEAD OF ALWAYS 100% OF THE TIME
           BEING IN FRONT OF THE USER WHO BET THE CHIPS ... MAKE THE MOBILE
           LAYOUT AND CHIP POSITIONS THE SAME AS DESKTOP AND IPAD." Three
           things let a wager leave its owner here, all closed:
             1. an EMPTY chair counted as nobody, so a raise could settle in an
                empty chair's lane (his screenshot: CactusDenim's raise beside
                the empty seat on the far rail). Every chair counts now;
             2. the search was centred on the owner's AVATAR, so the best spot
                could be anywhere around the player, behind or beside them. It
                is centred on the wager's own rest point now: the desktop's
                spot in front of the player, moved only as far as it must;
             3. the last fallback tiers dropped the ownership rule. Every tier
                keeps it, and a wager with no clear spot of its own stays at
                its rest point in front of its player.
           Pinned by tests/a-bet-sits-in-front-of-its-own-player.law.test.ts. */
        const initialPlayerCentres = Array.from(page.querySelectorAll('.seat-wrapper'))
          .map(
            (wrapper) =>
              wrapper.querySelector('.seat:not(.seat--empty) .seat__avatar-img') ??
              wrapper.querySelector('.seat') ??
              wrapper
          )
          .map((element) => {
            const r =
              element instanceof HTMLImageElement
                ? measurePermanentBox(element, scale)
                : element.getBoundingClientRect();
            return {
              x: r.left + r.width / 2,
              y: r.top + r.height / 2,
              w: r.width,
              // spAvatarBreathe translates 1.5px and grows by .008 about
              // the feet. Reserve both players' complete idle envelope,
              // plus half a layout pixel, without following each frame.
              motion: 1.5 * scale + 0.008 * Math.max(r.width, r.height) + 0.5 * scale,
            };
          })
          .filter((c) => c.w > 0 && Number.isFinite(c.x) && Number.isFinite(c.y));
        // Reserve the dealer's owned slot before chips compete for that lane.
        // Its retained translation is tried first and remains fixed on runout.
        const retainedWagerBoxes = wagers()
          .filter((bet) => settled.current.wagers.get(bet)?.landed)
          .map(visibleBox)
          .filter((box): box is CardBox => box !== null);
        // A landed wager must use the dealer's reserved lane as an obstacle,
        // never displace the button after the player puts chips in.
        const fixedDealer =
          settled.current.dealer?.owner ===
          `${dealerElement?.dataset.ownerX}:${dealerElement?.dataset.ownerY}`;
        const reservedDealer =
          fixedDealer && dealerElement
            ? // Preserve the reserved point through wager changes. A portrait
              // can settle after artwork decodes or a reveal changes its pod;
              // recheck ownership without allowing chips to displace the point.
              placeDealerButton(scaler, canvas, scale, getPoints, obstacles, hardObstacles)
            : placeDealerButton(
                scaler,
                canvas,
                scale,
                getPoints,
                obstacles.concat(retainedWagerBoxes),
                hardObstacles.concat(retainedWagerBoxes),
                retainedWagerBoxes
              );
        if (reservedDealer) {
          obstacles.push(reservedDealer);
          hardObstacles.push(reservedDealer);
          if (dealerElement)
            settled.current.dealer = {
              owner: `${dealerElement.dataset.ownerX}:${dealerElement.dataset.ownerY}`,
              translate: dealerElement.style.translate || '',
            };
        }
        const fixedWagers: CardBox[] = [];
        const commitWager = (bet: HTMLElement, next: CardBox, box = visibleBox(bet)) => {
          if (!box) return;
          const dx = (next.left - box.left) / scale;
          const dy = (next.top - box.top) / scale;
          const style = getComputedStyle(bet);
          const number = (name: string) => parseFloat(style.getPropertyValue(name)) || 0;
          const base = {
            x: number('--bet-offset-x'),
            y: number('--bet-offset-y'),
            cx: number('--collect-dx'),
            cy: number('--collect-dy'),
          };
          bet.style.setProperty('--bet-offset-x', `${base.x + dx}px`);
          bet.style.setProperty('--bet-offset-y', `${base.y + dy}px`);
          bet.style.setProperty('--collect-dx', `${base.cx - dx}px`);
          bet.style.setProperty('--collect-dy', `${base.cy - dy}px`);
          if (artwork.ready())
            settled.current.wagers.set(bet, {
              offsets: offsetNames.map((name) => bet.style.getPropertyValue(name)),
              owner: bet.closest('.seat')?.getAttribute('data-player-id') ?? null,
              kind: wagerKind(bet),
              anchor: wagerAnchor(
                bet.getBoundingClientRect(),
                scaler.getBoundingClientRect(),
                scale,
                wagerRestPoint(bet)
              ),
              landed: false,
              width: box.width,
              height: box.height,
            });
        };
        const permanentKeepouts = [
          ...(ninePhoneFelt ? brandBoxes : []),
          ...(reservedDealer ? [reservedDealer] : []),
          ...Array.from(
            page.querySelectorAll(
              `.community-area,.seat__avatar-img,.hud-box,.seat__info,.seat__action,.seat__bounty,.seat__position-badge,.seat__note-marker,${markerCards},.pot-display,.pot-display__pile,.bbj-widget,.bbj-mini-plate,.chat-collapsed,.mtp-lobby-btn`
            )
          )
            .map(visibleBox)
            .filter((value): value is CardBox => value !== null),
        ];
        // A retained slot keeps its placement air until actual paint overlaps.
        // Use the same physical test when a partial assignment becomes a keeper.
        const retainedWagerTouches = (candidate: CardBox, other: CardBox) =>
          paintedSources.has(other)
            ? paintedTests.get(other)!(candidate, 0)
            : Math.min(candidate.left + candidate.width, other.left + other.width) -
                Math.max(candidate.left, other.left) >
                0.5 &&
              Math.min(candidate.top + candidate.height, other.top + other.height) -
                Math.max(candidate.top, other.top) >
                0.5;
        const buildEntries = (bets = wagers(), trial = false, retainedBoxes = fixedWagers) => {
          const obstacles = trial
            ? Array.from(
                page.querySelectorAll(
                  `.community-area,.table-brand,.pot-display,.pot-display__pile,.seat__avatar-img,.hud-box,.seat__info,.seat__action,.seat__bounty,.seat__position-badge,.seat__note-marker,${markerCards},.bbj-widget,.bbj-mini-plate,.chat-collapsed,.mtp-lobby-btn`
                )
              )
                .map(visibleBox)
                .filter((box): box is CardBox => box !== null)
                .concat(retainedBoxes, reservedDealer ? [reservedDealer] : [])
            : permanentKeepouts.concat(printing);
          const hardObstacles = obstacles.filter(
            (box) =>
              !printing.some(
                (mark) =>
                  mark.left === box.left &&
                  mark.top === box.top &&
                  mark.width === box.width &&
                  mark.height === box.height
              )
          );
          const playerCentres = !trial
            ? initialPlayerCentres
            : Array.from(page.querySelectorAll('.seat-wrapper')).map((wrapper) => {
                const image = wrapper.querySelector<HTMLImageElement>('.seat__avatar-img');
                const r = image
                  ? measurePermanentBox(image, scale)
                  : wrapper.getBoundingClientRect();
                return {
                  x: r.left + r.width / 2,
                  y: r.top + r.height / 2,
                  motion: 1.5 * scale + 0.008 * Math.max(r.width, r.height) + 0.5 * scale,
                };
              });
          return bets
            .flatMap((bet) => {
              let box = visibleBox(bet);
              const ownerImage = bet
                .closest('.seat-wrapper')
                ?.querySelector<HTMLImageElement>('.seat__avatar-img');
              const owner = ownerImage ? measurePermanentBox(ownerImage, scale) : null;
              if (!box || !owner) return [];
              const heroWager = !!bet.closest('.seat--hero') && seatedSixPhone(scaler);
              const aboveHero = (candidate: CardBox) =>
                !heroWager || candidate.top + candidate.height <= owner.top - 3 * scale;
              const stored = settled.current.wagers.get(bet);
              const ownerMotion =
                1.5 * scale + 0.008 * Math.max(owner.width, owner.height) + 0.5 * scale;
              const ownershipGap = (other: (typeof playerCentres)[number]) =>
                1.5 + ownerMotion + other.motion;
              const currentOwner = {
                x: owner.left + owner.width / 2,
                y: owner.top + owner.height / 2,
              };
              const markerCentre = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
              const ownerDistance = Math.hypot(
                markerCentre.x - currentOwner.x,
                markerCentre.y - currentOwner.y
              );
              const stillOwned = playerCentres.every(
                (other) =>
                  Math.hypot(other.x - currentOwner.x, other.y - currentOwner.y) < 1 ||
                  ownerDistance + ownershipGap(other) <
                    Math.hypot(markerCentre.x - other.x, markerCentre.y - other.y)
              );
              if (
                !trial &&
                stored &&
                sameWager(bet, stored) &&
                aboveHero(box) &&
                (!ninePhoneFelt || wagerOnFelt(box)) &&
                clearsWagerBoard(box, board) &&
                (!ninePhoneFelt ||
                  !brandBoxes.some((brand) => retainedWagerTouches(box!, brand))) &&
                (stored.landed ||
                  (stillOwned &&
                    Math.abs(stored.width - box.width) < 0.5 &&
                    Math.abs(stored.height - box.height) < 0.5 &&
                    !fixedWagers.some((other) => wagerBoxesOverlap(box!, other)) &&
                    !permanentKeepouts.some((other) => retainedWagerTouches(box!, other))))
              ) {
                fixedWagers.push(box);
                obstacles.push(box);
                hardObstacles.push(box);
                return [];
              }
              // Reallocate invalid slots from the inherited rail anchor rather
              // than compounding the previous retained displacement.
              if (stored && !trial) {
                if (stored.translation) {
                  restoreTranslation(bet);
                  ownedTranslations.delete(bet);
                }
                offsetNames.forEach((name) => bet.style.removeProperty(name));
                settled.current.wagers.delete(bet);
                box = visibleBox(bet);
                if (!box) return [];
              }
              const desired = { x: owner.left + owner.width / 2, y: owner.top + owner.height / 2 };
              // The wager's own rest point, where the seat geometry puts it in
              // front of its player (desktop's spot): the live box less any
              // nudge an earlier pass wrote on the element itself.
              const own = getComputedStyle(bet);
              const inherited = getComputedStyle(bet.parentElement ?? bet);
              const nudge = (axis: 'x' | 'y') =>
                ((parseFloat(own.getPropertyValue(`--bet-offset-${axis}`)) || 0) -
                  (parseFloat(inherited.getPropertyValue(`--bet-offset-${axis}`)) || 0)) *
                scale;
              const anchor = {
                x: box.left + box.width / 2 - nudge('x'),
                y: box.top + box.height / 2 - nudge('y'),
              };
              const hasAllInMarker = Boolean(bet.querySelector('.seat__allin-puck'));
              // A joint recovery first offers each compatible retained slot
              // unchanged, then the nearest clear alternatives around it.
              const retainedAnchor = trial && stored && stillOwned ? markerCentre : null;
              const placed = [
                ...(retainedAnchor ? [{ ...box, depth: 0 }] : []),
                {
                  left: anchor.x - box.width / 2,
                  top: anchor.y - box.height / 2,
                  width: box.width,
                  height: box.height,
                  depth: 0,
                },
                ...getPoints().map((point) => ({
                  left: point.x - box.width / 2,
                  top: point.y - box.height / 2,
                  width: box.width,
                  height: box.height,
                  depth: point.depth,
                })),
              ];
              // Full captions can narrow any short-phone lane, including Holdem.
              // Sample exact obstacle edges as well as the oval, so a clear slot
              // beside a label is found before the overlapping last-resort tier.
              // Wider portrait side pods need the same exact slots.
              if (
                sixMax ||
                artwork.ready() ||
                window.innerWidth > 480 ||
                window.innerWidth <= 375
              ) {
                const minLeft = window.innerWidth > 480 ? canvas.left : pageBox.left;
                const maxRight = window.innerWidth > 480 ? canvas.right : pageBox.right;
                const xs = new Set([anchor.x - box.width / 2, minLeft, maxRight - box.width]);
                const ys = new Set([
                  anchor.y - box.height / 2,
                  pageBox.top,
                  canvas.bottom - box.height,
                ]);
                for (const obstacle of hardObstacles) {
                  for (const air of sixMax
                    ? [3, 1]
                    : page.getAttribute('data-seats') === '9' && window.innerWidth <= 480
                      ? [3, 2]
                      : [3]) {
                    xs.add(obstacle.left - box.width - air);
                    xs.add(obstacle.left + obstacle.width + air);
                    ys.add(obstacle.top - box.height - air);
                    ys.add(obstacle.top + obstacle.height + air);
                  }
                }
                // A wider portrait page has bare screen beyond the table; a wager
                // stays on the table's own canvas there, never out in the margin.
                for (const left of xs)
                  for (const top of ys) {
                    const candidate = {
                      left,
                      top,
                      width: box.width,
                      height: box.height,
                      depth: 20,
                    };
                    if (
                      left >= minLeft &&
                      // Jackpot and chat rectangles protect their actual areas;
                      // they do not reserve a full-width invisible top band.
                      top >= pageBox.top &&
                      left + box.width <= maxRight &&
                      top + box.height <= canvas.bottom
                    )
                      placed.push(candidate);
                  }
              }
              // ALL IN is a felt marker, never a label in the avatar lane. Even
              // crowded-table fallbacks must keep its entire wager slot on felt.
              // A marker's entire disc stays on felt. On a crowded cap lane,
              // one pixel of edge clearance fits where the chips' eight-pixel
              // decoration margin does not; never fall back off felt or to a neighbour.
              const onFelt = ninePhoneFelt
                ? placed.filter(
                    (candidate) => wagerOnFelt(candidate) && clearsWagerBoard(candidate, board)
                  )
                : hasAllInMarker
                  ? placed.filter((candidate) => wagerOnFeltWithMargin(candidate, 1))
                  : placed;
              const eligible = heroWager ? onFelt.filter(aboveHero) : onFelt;
              const clearOfTable = eligible.filter(
                (candidate) => !obstacles.some((obstacle) => markerTouches(candidate, obstacle))
              );
              // Wholly on the felt whenever every wager fits there together. On a
              // small, crowded phone they may not, and then the nearest spots that
              // still clear every player, the board, the pot and each other are
              // used, rail band included, rather than leaving a wager on a player.
              // Nearest the wager's own rest point: it moves as little as it can.
              const costAnchor = retainedAnchor ?? anchor;
              const byCost = (a: (typeof clearOfTable)[number], b: (typeof clearOfTable)[number]) =>
                Math.hypot(
                  a.left + a.width / 2 - costAnchor.x,
                  a.top + a.height / 2 - costAnchor.y
                ) -
                Math.hypot(
                  b.left + b.width / 2 - costAnchor.x,
                  b.top + b.height / 2 - costAnchor.y
                );
              const distinct = (list: typeof clearOfTable, cap: number): CardBox[] => {
                const kept: CardBox[] = [];
                for (const candidate of list) {
                  if (
                    kept.every(
                      (other) =>
                        Math.hypot(candidate.left - other.left, candidate.top - other.top) >= 4
                    )
                  )
                    kept.push(candidate);
                  if (kept.length >= cap) break;
                }
                return kept;
              };
              const ownedBy = (candidate: (typeof clearOfTable)[number]): boolean => {
                const cx0 = candidate.left + candidate.width / 2;
                const cy0 = candidate.top + candidate.height / 2;
                const own = Math.hypot(cx0 - desired.x, cy0 - desired.y);
                return playerCentres.every(
                  (other) =>
                    Math.hypot(other.x - desired.x, other.y - desired.y) < 1 ||
                    own + ownershipGap(other) < Math.hypot(cx0 - other.x, cy0 - other.y)
                );
              };
              if (page.getAttribute('data-seats') === '9' && window.innerWidth <= 480) {
                const covered = (candidate: CardBox) =>
                  hardObstacles.reduce(
                    (sum, other) =>
                      sum +
                      Math.max(
                        0,
                        Math.min(candidate.left + candidate.width, other.left + other.width) -
                          Math.max(candidate.left, other.left)
                      ) *
                        Math.max(
                          0,
                          Math.min(candidate.top + candidate.height, other.top + other.height) -
                            Math.max(candidate.top, other.top)
                        ),
                    0
                  );
                const closest = eligible
                  .filter(ownedBy)
                  .map((candidate) => ({ candidate, covered: covered(candidate) }))
                  .sort((a, b) => a.covered - b.covered || byCost(a.candidate, b.candidate))
                  .slice(0, 8);
                for (const { candidate } of closest)
                  for (const distance of [0.5, 1, 1.5, 2])
                    for (const [dx, dy] of [
                      [-distance, 0],
                      [distance, 0],
                      [0, -distance],
                      [0, distance],
                    ]) {
                      const next = {
                        ...candidate,
                        left: candidate.left + dx,
                        top: candidate.top + dy,
                      };
                      if (
                        next.left < pageBox.left ||
                        next.left + next.width > pageBox.right ||
                        next.top < pageBox.top ||
                        next.top + next.height > canvas.bottom ||
                        (hasAllInMarker && !wagerOnFeltWithMargin(next, 1)) ||
                        !ownedBy(next)
                      )
                        continue;
                      if (!obstacles.some((obstacle) => markerTouches(next, obstacle)))
                        clearOfTable.push(next);
                    }
              }
              // Top-cap contributions share the same narrow curved ownership
              // lane as an all-in marker. The oval samples can miss that lane
              // entirely when the neighbouring cap is empty and the amount is wide.
              if (
                ninePhoneFelt &&
                !hasAllInMarker &&
                bet.closest('.seat-wrapper--cap') &&
                !clearOfTable.some(ownedBy)
              ) {
                const felt = scaler.querySelector('.table-surface')?.getBoundingClientRect();
                if (felt) {
                  const cap = capWagerSlot(
                    box,
                    canvas,
                    felt,
                    desired,
                    playerCentres.filter((c) => Math.hypot(c.x - desired.x, c.y - desired.y) >= 1),
                    obstacles,
                    scale,
                    classicGreen
                  );
                  if (cap && !obstacles.some((obstacle) => markerTouches(cap, obstacle))) {
                    const candidate = {
                      left: cap.left,
                      top: cap.top,
                      width: cap.width,
                      height: cap.height,
                      depth: 0,
                    };
                    clearOfTable.push(candidate);
                  }
                }
              }
              const nearest = [...clearOfTable].sort(byCost);
              const owned = nearest.filter(ownedBy);
              const overPrinting = eligible
                .filter(ownedBy)
                .filter(
                  (candidate) =>
                    !hardObstacles.some((obstacle) => markerTouches(candidate, obstacle))
                )
                .sort(byCost);
              return [
                {
                  bet,
                  box,
                  hasAllInMarker,
                  laneCandidates: eligible,
                  clearCandidates: distinct(nearest, 160),
                  felt: distinct(owned.filter(wagerOnFelt), 96),
                  // Exactly the rail-band slots this placer has always offered.
                  candidates: distinct(
                    owned.filter((candidate) => candidate.depth <= 20),
                    96
                  ),
                  wide: distinct(owned, 160),
                  any: distinct(nearest.filter(ownedBy), 160),
                  printing: distinct(overPrinting, 160),
                  // Last resort on the smallest felts: this player's own spots, the
                  // least covered first, so two players' wagers never share one.
                  least: distinct(
                    eligible
                      .filter(ownedBy)
                      .map((candidate) => ({
                        candidate,
                        covered: hardObstacles.reduce(
                          (sum, o) =>
                            sum +
                            Math.max(
                              0,
                              Math.min(candidate.left + candidate.width, o.left + o.width) -
                                Math.max(candidate.left, o.left)
                            ) *
                              Math.max(
                                0,
                                Math.min(candidate.top + candidate.height, o.top + o.height) -
                                  Math.max(candidate.top, o.top)
                              ),
                          0
                        ),
                      }))
                      .sort((a, b) => a.covered - b.covered || byCost(a.candidate, b.candidate))
                      .map((entry) => entry.candidate),
                    160
                  ),
                },
              ];
            })
            .sort((a, b) => Number(b.hasAllInMarker) - Number(a.hasAllInMarker));
        };
        const compactNine =
          page.getAttribute('data-seats') === '9' &&
          window.innerWidth <= 340 &&
          Boolean(
            page.querySelector('.seat__cards--opponent.seat__cards--revealed > :nth-child(5)')
          );
        // Tiny differences at one contact must not consume the entire finite
        // search. Cover the derived endpoint geometry, then try the chosen
        // proposals in minimum-motion order. All three budgets stay fixed.
        const diverse = <T>(values: T[], limit: number, distance: (a: T, b: T) => number): T[] => {
          if (!compactNine || values.length <= limit) return values.slice(0, limit);
          const chosen: T[] = [];
          const selected = new Set<number>();
          const nearest = values.map(() => Infinity);
          let next = 0;
          while (chosen.length < limit && selected.size < values.length) {
            const item = values[next];
            chosen.push(item);
            selected.add(next);
            let furthest = -Infinity;
            for (let i = 0; i < values.length; i++) {
              if (selected.has(i)) continue;
              nearest[i] = Math.min(nearest[i], distance(values[i], item));
              if (nearest[i] > furthest) {
                furthest = nearest[i];
                next = i;
              }
            }
          }
          return chosen;
        };
        const showdownRows = Array.from(
          scaler.querySelectorAll('.seat__cards--opponent.seat__cards--revealed')
        );
        const compactFullShowdown =
          compactNine &&
          !scaler.querySelector('.seat__allin-puck') &&
          showdownRows.length > 0 &&
          showdownRows.every((row) => row.querySelectorAll('.seat__card').length === 5);
        const compactFacts =
          compactNine &&
          (Boolean(scaler.querySelector('.seat__allin-puck')) || compactFullShowdown);
        const opponentRowPose = () =>
          Array.from(scaler.querySelectorAll<HTMLElement>('.seat:not(.seat--hero)'))
            .map((seat) =>
              [
                seat.style.getPropertyValue('--sp-opponent-x'),
                seat.style.getPropertyValue('--sp-opponent-y'),
                seat.querySelector<HTMLElement>(':scope > .seat__info')?.style.translate ?? '',
                seat.querySelector<HTMLElement>(':scope > .seat__action')?.style.translate ?? '',
              ].join(':')
            )
            .join('|');
        const entries = buildEntries();
        if (!entries.length) {
          artwork.lock();
          promoteWagers();
          if (!reservedDealer)
            placeDealerButton(
              scaler,
              canvas,
              scale,
              getPoints,
              obstacles,
              hardObstacles,
              fixedWagers
            );
          return;
        }
        // A later DOM sibling may already own a retained slot. Reserve the
        // complete retained set before assigning any newly generated pools;
        // otherwise an earlier new wager could take that later player's slot.
        for (const entry of entries)
          for (const pool of ['felt', 'candidates', 'wide', 'any', 'printing', 'least'] as const)
            entry[pool] = entry[pool].filter((candidate) =>
              fixedWagers.every((fixed) => !wagerBoxesOverlap(candidate, fixed))
            );
        // Enlarging a character can move its visual centre above the curved
        // felt's ownership lane. With no clear owned slot, adjust only the
        // opponent spacing by the nearest vertical contact or viewport pixel that restores
        // one. Persistent all-in markers stay wholly on felt; ordinary chips
        // retain their existing rail/page lanes. This is one finite transaction,
        // not an animation-following or event-driven repair pass.
        if (remainingOwnerSpacingPasses > 0 && artwork.canMove()) {
          const beforeRowPose = opponentRowPose();
          let movedOwner = false;
          const movedSeats = new Set<HTMLElement>();
          const origins =
            spacingOrigins ??
            new Map(
              Array.from(scaler.querySelectorAll<HTMLElement>('.seat:not(.seat--hero)')).map(
                (seat) => {
                  const parts = Array.from(
                    seat.querySelectorAll(
                      '.seat__avatar-img,.hud-box,:scope > .seat__info,:scope > .seat__action,:scope > .seat__bounty,.seat__position-badge,.seat__note-marker'
                    )
                  )
                    .map(visibleBox)
                    .filter((r): r is CardBox => r !== null);
                  return [
                    seat,
                    {
                      y: (parseFloat(seat.style.getPropertyValue('--sp-opponent-y')) || 0) * scale,
                      radius: parts.length
                        ? (Math.max(...parts.map((p) => p.top + p.height)) -
                            Math.min(...parts.map((p) => p.top))) /
                          2
                        : 0,
                    },
                  ] as const;
                }
              )
            );
          const blocked = entries.filter(
            (entry) =>
              !entry.wide.length &&
              !entry.printing.length &&
              !settled.current.ownerSpacingTried.has(entry.bet)
          );
          // Each successful movement triggers a fresh bounded placement pass,
          // so a newly constrained neighbour is not judged from stale pools.
          // Failed owners may retry after that change; successful wagers cannot.
          let factJointProofs = 0;
          for (const entry of blocked) {
            const seat = entry.bet.closest<HTMLElement>('.seat:not(.seat--hero)');
            const image = seat?.querySelector<HTMLImageElement>('.seat__avatar-img');
            if (!seat || !image || movedSeats.has(seat)) continue;
            let factProbe: HTMLElement | null = null;
            let factWagers: Array<{ bet: HTMLElement; next: CardBox }> = [];
            let rivalProposals: Array<{ seat: HTMLElement; shift: number }> = [];
            const acceptsLane = () => {
              // The local limit is cumulative across this whole transaction,
              // including peers moved by a chain from another owner.
              if (
                [...origins].some(
                  ([owner, origin]) =>
                    Math.abs(
                      (parseFloat(owner.style.getPropertyValue('--sp-opponent-y')) || 0) * scale -
                        origin.y
                    ) > origin.radius
                )
              )
                return false;
              const mine = measurePermanentBox(image, scale);
              const centre = { x: mine.left + mine.width / 2, y: mine.top + mine.height / 2 };
              const motion = 1.5 * scale + 0.008 * Math.max(mine.width, mine.height) + 0.5 * scale;
              const others = Array.from(page.querySelectorAll('.seat-wrapper')).map((wrapper) => {
                const art = wrapper.querySelector<HTMLImageElement>('.seat__avatar-img');
                const r = art ? measurePermanentBox(art, scale) : wrapper.getBoundingClientRect();
                return {
                  same: art === image,
                  seat: art?.closest<HTMLElement>('.seat') ?? null,
                  x: r.left + r.width / 2,
                  y: r.top + r.height / 2,
                  motion: 1.5 * scale + 0.008 * Math.max(r.width, r.height) + 0.5 * scale,
                };
              });
              const keepouts = Array.from(
                page.querySelectorAll(
                  `.community-area,.seat__avatar-img,.hud-box,.seat__info,.seat__action,.seat__bounty,.seat__position-badge,.seat__note-marker,${markerCards},.pot-display,.pot-display__pile,.bbj-widget,.bbj-mini-plate,.chat-collapsed`
                )
              )
                .map(visibleBox)
                .filter((r): r is CardBox => r !== null);
              const laneCandidates = factProbe ? [...entry.laneCandidates] : entry.laneCandidates;
              if (factProbe) {
                // A raised caption and its owner's shown hand have new exact
                // edges. Include those contacts before proving the owned lane.
                const xs = new Set(entry.laneCandidates.map((candidate) => candidate.left));
                const ys = new Set<number>();
                for (const obstacle of keepouts) {
                  const element = boxSources.get(obstacle);
                  if (
                    element &&
                    ((factProbe.contains(element) &&
                      element.matches('.seat__info,.seat__action')) ||
                      (seat.contains(element) && element.matches('.seat__card')))
                  ) {
                    ys.add(obstacle.top - entry.box.height - 2);
                    ys.add(obstacle.top + obstacle.height + 2);
                  }
                }
                for (const left of xs)
                  for (const top of ys) laneCandidates.push({ ...entry.box, left, top, depth: 20 });
              }
              const laneKeepouts = [
                ...keepouts,
                ...(factProbe && compactFullShowdown ? [] : fixedWagers),
                ...(reservedDealer ? [reservedDealer] : []),
              ];
              const clearLane = laneCandidates.some((candidate) => {
                const point = {
                  x: candidate.left + candidate.width / 2,
                  y: candidate.top + candidate.height / 2,
                };
                const ownDistance = Math.hypot(point.x - centre.x, point.y - centre.y);
                if (factProbe) {
                  const blocked = others.filter(
                    (other) =>
                      !other.same &&
                      ownDistance + 1.5 + motion + other.motion >=
                        Math.hypot(point.x - other.x, point.y - other.y)
                  );
                  // More than one rival can never produce a proposal below.
                  // Reject that same losing candidate before the costly paint test.
                  if (
                    blocked.length > 1 ||
                    !wagerOnFeltWithMargin(candidate, 1) ||
                    laneKeepouts.some((other) => markerTouches(candidate, other))
                  )
                    return false;
                  if (!blocked.length) return true;
                  // A felt pocket can need its one nearest neighbour to vacate
                  // in the same finite caption/body transaction.
                  if (blocked.length === 1) {
                    const rival = blocked[0];
                    const origin = rival.seat && origins.get(rival.seat);
                    if (rival.seat && origin) {
                      const required = ownDistance + 1.5 + motion + rival.motion;
                      const square = required * required - (point.x - rival.x) ** 2;
                      if (square > 0)
                        for (const direction of [-1, 1]) {
                          const shift = point.y + direction * (Math.sqrt(square) + 0.001) - rival.y;
                          if (Math.abs(shift) <= origin.radius && Math.abs(shift) > 0.0001)
                            rivalProposals.push({ seat: rival.seat, shift });
                        }
                    }
                  }
                  return false;
                }
                return (
                  (entry.hasAllInMarker
                    ? wagerOnFeltWithMargin(candidate, 1)
                    : candidate.left >= (window.innerWidth > 480 ? canvas.left : pageBox.left) &&
                      candidate.left + candidate.width <=
                        (window.innerWidth > 480 ? canvas.right : pageBox.right) &&
                      candidate.top >= pageBox.top &&
                      candidate.top + candidate.height <= canvas.bottom) &&
                  others.every(
                    (other) =>
                      other.same ||
                      ownDistance + 1.5 + motion + other.motion <
                        Math.hypot(point.x - other.x, point.y - other.y)
                  ) &&
                  laneKeepouts.every(
                    (other) =>
                      !(factProbe
                        ? markerTouches(candidate, other)
                        : wagerBoxesOverlap(candidate, other))
                  )
                );
              });
              if (!clearLane || !factProbe || !compactFullShowdown) return clearLane;
              // A valid provisional chip can occupy the only wager pocket.
              // Release that reservation only inside a joint proof which keeps
              // every already resolved wager and adds this previously blocked
              // wager. The ordinary pools offer their current slot first.
              factWagers = [];
              if (factJointProofs >= 8) return false;
              factJointProofs++;
              const fresh = buildEntries(wagers(), true, []);
              const resolved = new Set(wagers().filter((bet) => settled.current.wagers.has(bet)));
              resolved.add(entry.bet);
              if ([...resolved].some((bet) => !fresh.some((proposal) => proposal.bet === bet)))
                return false;
              const solve = (proposals: typeof fresh) => {
                const assignment =
                  assignProtectedWagers(proposals.map((proposal) => proposal.wide)) ??
                  cleanGreedyWagers(proposals.map((proposal) => proposal.wide)) ??
                  assignProtectedWagers(proposals.map((proposal) => proposal.printing)) ??
                  cleanGreedyWagers(proposals.map((proposal) => proposal.printing));
                if (!assignment) return false;
                factWagers = proposals.map((proposal, index) => ({
                  bet: proposal.bet,
                  next: assignment[index],
                }));
                return true;
              };
              return solve(fresh) || solve(fresh.filter((proposal) => resolved.has(proposal.bet)));
            };
            const shifts = new Set<number>();
            for (let distance = 1; distance <= Math.ceil(pageBox.height); distance++) {
              shifts.add(-distance);
              shifts.add(distance);
            }
            const ownParts = Array.from(
              seat.querySelectorAll(
                '.seat__avatar-img,.hud-box,:scope > .seat__info,:scope > .seat__action,:scope > .seat__bounty,.seat__position-badge,.seat__note-marker'
              )
            )
              .map(visibleBox)
              .filter((r): r is CardBox => r !== null);
            const localRadius = ownParts.length
              ? (Math.max(...ownParts.map((part) => part.top + part.height)) -
                  Math.min(...ownParts.map((part) => part.top))) /
                2
              : 0;
            const contacts = Array.from(
              page.querySelectorAll(
                '.community-area,.bbj-widget,.bbj-mini-plate,.chat-collapsed,.seat__avatar-img,.hud-box,.seat__info,.seat__action,.seat__bounty,.seat__position-badge,.seat__note-marker'
              )
            )
              .concat(artwork.anchorCards())
              .filter((element) => !seat.contains(element))
              .map(visibleBox)
              .filter((r): r is CardBox => r !== null);
            // A curved lane can end between whole pixels. Include actual
            // contact edges, retaining a thousandth pixel of positive air,
            // rather than discarding that physically available interval.
            for (const part of ownParts) {
              shifts.add(pageBox.top - part.top + 0.001);
              shifts.add(pageBox.bottom - part.top - part.height - 0.001);
              for (const other of contacts) {
                if (part.left >= other.left + other.width || part.left + part.width <= other.left)
                  continue;
                shifts.add(other.top - part.top - part.height - 0.001);
                shifts.add(other.top + other.height - part.top + 0.001);
              }
            }
            // A spacing correction stays within half this pod's height.
            // If a neighbour must move first, defer to the next bounded
            // dependent pass rather than moving a player across the table.
            const orderedShifts = [...shifts]
              .filter((value) => Math.abs(value) <= localRadius)
              .sort((a, b) => Math.abs(a) - Math.abs(b) || a - b);
            const acceptsLaneWithPeer = () => {
              rivalProposals = [];
              if (acceptsLane()) return true;
              if (!factProbe) return false;
              const unique = new Map<HTMLElement, Map<number, number>>();
              for (const proposal of rivalProposals) {
                const shifts = unique.get(proposal.seat) ?? new Map<number, number>();
                const key = Math.round(proposal.shift * 64);
                const old = shifts.get(key);
                if (old === undefined || Math.abs(proposal.shift) < Math.abs(old))
                  shifts.set(key, proposal.shift);
                unique.set(proposal.seat, shifts);
              }
              const proposals = [...unique]
                .flatMap(([seat, values]) => [...values.values()].map((shift) => ({ seat, shift })))
                .sort((a, b) => Math.abs(a.shift) - Math.abs(b.shift));
              return diverse(proposals, 16, (a, b) =>
                a.seat === b.seat ? Math.abs(a.shift - b.shift) : Infinity
              )
                .sort((a, b) => Math.abs(a.shift) - Math.abs(b.shift))
                .some((proposal) =>
                  artwork.tryShiftOwnerForWager(proposal.seat, proposal.shift, acceptsLane)
                );
            };
            const trySpacing = () => {
              if (factProbe && acceptsLaneWithPeer()) return true;
              const trials = factProbe
                ? diverse(orderedShifts, 32, (a, b) => Math.abs(a - b)).sort(
                    (a, b) => Math.abs(a) - Math.abs(b) || a - b
                  )
                : orderedShifts;
              return trials.some(
                (shift) =>
                  Math.abs(shift) > 0.0001 &&
                  artwork.tryShiftOwnerForWager(seat, shift, acceptsLaneWithPeer)
              );
            };
            let opened = trySpacing();
            if (!opened && compactFacts && (entry.hasAllInMarker || compactFullShowdown)) {
              const mine = measurePermanentBox(image, scale);
              const cx = mine.left + mine.width / 2,
                cy = mine.top + mine.height / 2;
              const motion = 1.5 * scale + 0.008 * Math.max(mine.width, mine.height) + 0.5 * scale;
              const possibleOwner = (candidate: CardBox) => {
                const x = candidate.left + candidate.width / 2,
                  y = candidate.top + candidate.height / 2;
                const closest = Math.hypot(x - cx, Math.max(0, Math.abs(y - cy) - localRadius));
                if (!compactFullShowdown)
                  return initialPlayerCentres.every(
                    (other) =>
                      Math.hypot(other.x - cx, other.y - cy) < 1 ||
                      closest + 1.5 + motion + other.motion < Math.hypot(x - other.x, y - other.y)
                  );
                const blockers = initialPlayerCentres.filter(
                  (other) =>
                    Math.hypot(other.x - cx, other.y - cy) >= 1 &&
                    closest + 1.5 + motion + other.motion >= Math.hypot(x - other.x, y - other.y)
                );
                if (!blockers.length) return true;
                if (blockers.length !== 1) return false;
                // The actual lane proof can move one rival. Its prefilter must
                // admit that same finite family, while keeping the rival inside
                // its original half-pod motion bounds.
                const other = blockers[0];
                return [...origins].some(([rival, origin]) => {
                  const art = rival.querySelector<HTMLImageElement>('.seat__avatar-img');
                  if (!art) return false;
                  const rect = measurePermanentBox(art, scale);
                  const rx = rect.left + rect.width / 2,
                    ry = rect.top + rect.height / 2;
                  if (Math.hypot(rx - other.x, ry - other.y) >= 1) return false;
                  const current =
                    (parseFloat(rival.style.getPropertyValue('--sp-opponent-y')) || 0) * scale;
                  const up = origin.y - origin.radius - current;
                  const down = origin.y + origin.radius - current;
                  const furthest = Math.max(
                    Math.hypot(x - rx, y - ry - up),
                    Math.hypot(x - rx, y - ry - down)
                  );
                  return closest + 1.5 + motion + other.motion < furthest;
                });
              };
              const facts = Array.from(
                scaler.querySelectorAll<HTMLElement>('.seat:not(.seat--hero):not(.seat--empty)')
              ).flatMap((factSeat) => {
                const bounds = artwork.captionRaiseBounds(factSeat);
                if (!bounds || bounds.maxRaise <= 0.001) return [];
                const contacts = entry.laneCandidates
                  .filter(
                    (candidate) =>
                      possibleOwner(candidate) && wagerBoxesOverlap(candidate, bounds.info)
                  )
                  .map((candidate) => ({
                    target: candidate.top,
                    raise: bounds.info.top + bounds.info.height + 2 - candidate.top,
                  }))
                  .filter(({ raise }) => raise > 0 && raise <= bounds.maxRaise)
                  .sort((a, b) => a.raise - b.raise);
                if (!contacts.length) return [];
                const lowerThird = bounds.minTop + bounds.info.height + 2 + 0.001;
                return [
                  { seat: factSeat, targets: [...new Set([contacts[0].target, lowerThird])] },
                ];
              });
              // Only a physically blocking caption is tried, at its nearest
              // exact contact and its existing character's lower-bust endpoint.
              // The nested callback proves the actual body and felt-marker lane
              // before either same-size caption is retained.
              for (const fact of facts) {
                for (const target of fact.targets) {
                  factProbe = fact.seat;
                  factWagers = [];
                  opened = artwork.tryRaiseCaptionForWager(fact.seat, target, trySpacing);
                  factProbe = null;
                  if (opened) break;
                }
                if (opened) break;
              }
            }
            if (opened) {
              factWagers.forEach(({ bet, next }) => commitWager(bet, next));
              movedOwner = true;
              movedSeats.add(seat);
              settled.current.ownerSpacingTried.add(entry.bet);
            }
          }
          if (movedOwner) {
            // Rebase shown hands once against the final pod positions. Existing
            // wager slots remain retained and undergo their normal validity check.
            // A joint proof can only reassign markers, with zero body or
            // caption movement. That does not invalidate a tabled hand's slot.
            if (!compactFacts || opponentRowPose() !== beforeRowPose) {
              settled.current.rows = new WeakMap();
              rows.forEach((row) => {
                row.style.removeProperty('translate');
                row.style.removeProperty('--vh-step-f');
                row.style.removeProperty('--vh-card-w');
                delete row.dataset.baseStep;
                delete row.dataset.baseCardW;
              });
            }
            placeBase(remainingOwnerSpacingPasses - 1, origins);
            return;
          }
        }
        // Every wager on the felt at once when the table allows it. A crowded
        // short phone (three players all in on one side) can leave no joint
        // solution; then each wager still takes its own best clear spot in
        // turn, instead of every wager staying wherever it first landed.
        const placements =
          assignProtectedWagers(entries.map((entry) => entry.felt)) ??
          assignProtectedWagers(entries.map((entry) => entry.candidates)) ??
          assignProtectedWagers(entries.map((entry) => entry.wide)) ??
          // The exact search has a fixed budget; a crowded ring can exhaust it
          // while each player's own spots still fit side by side greedily.
          cleanGreedyWagers(entries.map((entry) => entry.wide)) ??
          assignProtectedWagers(
            entries.map((entry) => (compactNine ? entry.printing : entry.any))
          ) ??
          // The smallest felts: over the felt's own lettering before two
          // players' wagers are stacked in one spot.
          assignProtectedWagers(entries.map((entry) => entry.printing)) ??
          greedyProtectedWagers(
            entries.map((entry) => [
              ...entry.wide,
              ...(compactNine ? entry.printing : entry.any),
              ...entry.least,
            ])
          );
        // An individually clear lane can still be consumed by another wager.
        // On compact rings prove the whole assignment against fresh geometry
        // before committing the smallest local owner/rival spacing transaction.
        if (
          remainingOwnerSpacingPasses > 0 &&
          artwork.canMove() &&
          page.getAttribute('data-seats') === '9' &&
          window.innerWidth <= 480 &&
          entries.some(
            (entry, index) =>
              !placements?.[index] ||
              (compactNine ? hardObstacles : obstacles).some((obstacle) =>
                markerTouches(placements[index]!, obstacle)
              )
          )
        ) {
          const beforeRowPose = opponentRowPose();
          const origins =
            spacingOrigins ??
            new Map(
              Array.from(scaler.querySelectorAll<HTMLElement>('.seat:not(.seat--hero)')).map(
                (seat) => {
                  const parts = Array.from(
                    seat.querySelectorAll(
                      '.seat__avatar-img,.hud-box,.seat__info,.seat__action,.seat__bounty,.seat__position-badge,.seat__note-marker'
                    )
                  )
                    .map(visibleBox)
                    .filter((r): r is CardBox => r !== null);
                  return [
                    seat,
                    {
                      y: (parseFloat(seat.style.getPropertyValue('--sp-opponent-y')) || 0) * scale,
                      radius: parts.length
                        ? (Math.max(...parts.map((p) => p.top + p.height)) -
                            Math.min(...parts.map((p) => p.top))) /
                          2
                        : 0,
                    },
                  ] as const;
                }
              )
            );
          const withinBudget = () =>
            [...origins].every(
              ([seat, origin]) =>
                Math.abs(
                  (parseFloat(seat.style.getPropertyValue('--sp-opponent-y')) || 0) * scale -
                    origin.y
                ) <= origin.radius
            );
          const bets = entries.map((entry) => entry.bet);
          const affected = entries.filter(
            (entry, index) =>
              !placements?.[index] ||
              (compactNine ? hardObstacles : obstacles).some((obstacle) =>
                markerTouches(placements[index]!, obstacle)
              )
          );
          const retained = wagers().filter((bet) => !bets.includes(bet));
          const retainedKeepers = () => {
            if (!retained.length) return [];
            const fixed = Array.from(
              page.querySelectorAll(
                `.community-area,.table-brand,.seat__info,.seat__action,.seat__bounty,.seat__position-badge,.seat__note-marker,${markerCards},.pot-display,.pot-display__pile,.bbj-widget,.bbj-mini-plate,.chat-collapsed,.mtp-lobby-btn`
              )
            )
              .filter((element) => !compactNine || !element.matches('.table-brand'))
              .map(visibleBox)
              .filter((r): r is CardBox => r !== null)
              .concat(reservedDealer ? [reservedDealer] : []);
            const avatars = Array.from(
              page.querySelectorAll<HTMLImageElement>('.seat__avatar-img')
            ).map((image) => {
              const rect = measurePermanentBox(image, scale);
              return {
                image,
                rect,
                motion: 1.5 * scale + 0.008 * Math.max(rect.width, rect.height) + 0.5 * scale,
                touches: artwork.preparePaintedTouch(image, true),
              };
            });
            return retained.filter((bet) => {
              const box = visibleBox(bet),
                image = bet
                  .closest('.seat-wrapper')
                  ?.querySelector<HTMLImageElement>('.seat__avatar-img');
              if (
                !box ||
                !image ||
                fixed.some(
                  (other) =>
                    Math.min(box.left + box.width, other.left + other.width) -
                      Math.max(box.left, other.left) >
                      0.5 &&
                    Math.min(box.top + box.height, other.top + other.height) -
                      Math.max(box.top, other.top) >
                      0.5
                )
              )
                return false;
              const own = measurePermanentBox(image, scale),
                x = box.left + box.width / 2,
                y = box.top + box.height / 2;
              const distance = Math.hypot(
                x - own.left - own.width / 2,
                y - own.top - own.height / 2
              );
              const motion = 1.5 * scale + 0.008 * Math.max(own.width, own.height) + 0.5 * scale;
              return avatars.every(
                ({ image: other, rect: r, motion: otherMotion, touches }) =>
                  (other === image ||
                    distance + 1.5 + motion + otherMotion <
                      Math.hypot(x - r.left - r.width / 2, y - r.top - r.height / 2)) &&
                  !touches(box, 0)
              );
            });
          };
          let completedWagers: Array<{ bet: HTMLElement; next: CardBox }> = [];
          const complete = () => {
            completedWagers = [];
            if (!withinBudget()) return false;
            // A local peer cascade may invalidate a previously cached wager's
            // ownership. Retain every compatible fixed slot and prove the whole
            // affected set together before committing any opponent movement.
            const keepers = retainedKeepers();
            const fixed = keepers.map(visibleBox).filter((r): r is CardBox => r !== null);
            const solve = (fresh: ReturnType<typeof buildEntries>) => {
              const assignment =
                assignProtectedWagers(fresh.map((entry) => entry.wide)) ??
                cleanGreedyWagers(fresh.map((entry) => entry.wide)) ??
                (compactNine
                  ? (assignProtectedWagers(fresh.map((entry) => entry.printing)) ??
                    cleanGreedyWagers(fresh.map((entry) => entry.printing)))
                  : null);
              if (!assignment) return false;
              completedWagers = fresh.map((entry, index) => ({
                bet: entry.bet,
                next: assignment[index],
              }));
              return true;
            };
            return (
              solve(
                buildEntries(
                  wagers().filter((bet) => !keepers.includes(bet)),
                  true,
                  fixed
                )
              ) ||
              // Individually valid cached slots can still consume the only joint
              // assignment. This finite fallback keeps their current positions
              // first in each pool and commits only a complete owned solution.
              solve(buildEntries(wagers(), true, []))
            );
          };
          const plans: {
            owner: HTMLElement;
            ownerShift: number;
            rival: HTMLElement | null;
            rivalShift: number;
            cost: number;
          }[] = [];
          const motionCost = () =>
            [...origins].reduce(
              (sum, [seat, origin]) =>
                sum +
                Math.pow(
                  (parseFloat(seat.style.getPropertyValue('--sp-opponent-y')) || 0) * scale -
                    origin.y,
                  2
                ),
              0
            );
          let moved = false;
          for (const entry of affected) {
            const owner = entry.bet.closest<HTMLElement>('.seat:not(.seat--hero)');
            const image = owner?.querySelector<HTMLImageElement>('.seat__avatar-img');
            const origin = owner && origins.get(owner);
            if (!owner || !image || !origin) continue;
            const initial = entry;
            const own = measurePermanentBox(image, scale),
              ownX = own.left + own.width / 2,
              ownY = own.top + own.height / 2;
            const motion = 1.5 * scale + 0.008 * Math.max(own.width, own.height) + 0.5 * scale;
            const centres = () =>
              Array.from(page.querySelectorAll<HTMLImageElement>('.seat__avatar-img'))
                .filter((art) => art !== image)
                .map((art) => {
                  const r = measurePermanentBox(art, scale);
                  return {
                    seat: art.closest<HTMLElement>('.seat'),
                    x: r.left + r.width / 2,
                    y: r.top + r.height / 2,
                    motion: 1.5 * scale + 0.008 * Math.max(r.width, r.height) + 0.5 * scale,
                  };
                });
            const rivals = centres();
            const shifts = new Map<number, number>();
            const addShift = (value: number) => {
              if (Math.abs(value) > origin.radius) return;
              const key = Math.round(value * 64),
                old = shifts.get(key);
              if (old === undefined || Math.abs(value) < Math.abs(old)) shifts.set(key, value);
            };
            addShift(0);
            // Intersect exact ownership Y intervals, leaving only one movable
            // rival for the atomic child trial. Adjacent CSS pixels sample the
            // interval's interior without a whole-viewport pixel search.
            // A paired move may open a currently occupied rival lane. Derive
            // ownership endpoints from that same eligible grid, then let the
            // actual nested trial prove every restored physical keepout.
            for (const candidate of initial.laneCandidates) {
              const x = candidate.left + candidate.width / 2,
                y = candidate.top + candidate.height / 2;
              for (const omitted of rivals.filter(
                (rival) => rival.seat && origins.has(rival.seat)
              )) {
                let lower = ownY - origin.radius,
                  upper = ownY + origin.radius;
                for (const rival of rivals) {
                  if (rival === omitted) continue;
                  const available =
                    Math.hypot(x - rival.x, y - rival.y) - 1.5 - motion - rival.motion;
                  const square = available * available - (x - ownX) * (x - ownX);
                  if (available <= 0 || square <= 0) {
                    lower = Infinity;
                    break;
                  }
                  const radius = Math.sqrt(square);
                  lower = Math.max(lower, y - radius + 0.001);
                  upper = Math.min(upper, y + radius - 0.001);
                }
                if (lower > upper) continue;
                for (const endpoint of [lower - ownY, upper - ownY]) {
                  addShift(endpoint);
                  addShift(Math.floor(endpoint));
                  addShift(Math.ceil(endpoint));
                }
              }
            }
            const evaluate = (ownerShift: number) => {
              if (!withinBudget()) return false;
              const fresh = entry;
              const mine = measurePermanentBox(image, scale),
                cx = mine.left + mine.width / 2,
                cy = mine.top + mine.height / 2;
              const current = centres();
              const proposals = new Map<
                HTMLElement,
                Map<number, { shift: number; candidate: CardBox }>
              >();
              const proposalObstacles = Array.from(
                page.querySelectorAll(
                  `.community-area,.table-brand,.seat__avatar-img,.hud-box,.seat__info,.seat__action,.seat__bounty,.seat__position-badge,.seat__note-marker,${markerCards},.pot-display,.pot-display__pile,.bbj-widget,.bbj-mini-plate,.chat-collapsed,.mtp-lobby-btn`
                )
              )
                .filter((element) => !compactNine || !element.matches('.table-brand'))
                .map(visibleBox)
                .filter((r): r is CardBox => r !== null)
                .concat(reservedDealer ? [reservedDealer] : []);
              const partGroups = new Map<HTMLElement, CardBox[]>();
              for (const rival of current)
                if (rival.seat)
                  partGroups.set(
                    rival.seat,
                    proposalObstacles.filter((obstacle) => {
                      const element = boxSources.get(obstacle);
                      return element && rival.seat!.contains(element);
                    })
                  );
              // A rival's current paint can occupy the very lane it must vacate.
              // Exempt that one proposed pod only while deriving the movement;
              // the fresh whole-assignment check restores every keepout.
              const laneCandidates =
                compactNine && Math.abs(ownerShift) > 0.0001
                  ? fresh.laneCandidates.flatMap((candidate) => [
                      candidate,
                      { ...candidate, top: candidate.top + ownerShift },
                    ])
                  : fresh.laneCandidates;
              // A cap's shown-card edge moves with its owner. Keep both its
              // existing marker seeds and the translated edge seeds; the final
              // fresh whole-ring assignment still proves every actual slot.
              for (const candidate of laneCandidates) {
                const x = candidate.left + candidate.width / 2,
                  y = candidate.top + candidate.height / 2;
                if (
                  candidate.left < pageBox.left ||
                  candidate.left + candidate.width > pageBox.right ||
                  candidate.top < pageBox.top ||
                  candidate.top + candidate.height > canvas.bottom
                )
                  continue;
                const distance = Math.hypot(x - cx, y - cy);
                const blocked = current.filter(
                  (rival) =>
                    distance + 1.5 + motion + rival.motion >= Math.hypot(x - rival.x, y - rival.y)
                );
                if (
                  !blocked.length &&
                  !proposalObstacles.some((obstacle) => markerTouches(candidate, obstacle))
                ) {
                  plans.push({ owner, ownerShift, rival: null, rivalShift: 0, cost: motionCost() });
                  continue;
                }
                if (blocked.length !== 1) continue;
                const rival = blocked[0],
                  rivalOrigin = rival.seat && origins.get(rival.seat);
                if (!rival.seat || !rivalOrigin) continue;
                const rivalSeat = rival.seat;
                const rivalParts = partGroups.get(rivalSeat) ?? [];
                if (
                  proposalObstacles.some(
                    (obstacle) =>
                      !rivalParts.includes(obstacle) && markerTouches(candidate, obstacle)
                  )
                )
                  continue;
                const required = distance + 1.5 + motion + rival.motion;
                const square = required * required - (x - rival.x) * (x - rival.x);
                if (square <= 0) continue;
                const byShift =
                  proposals.get(rival.seat) ??
                  new Map<number, { shift: number; candidate: CardBox }>();
                for (const direction of [-1, 1]) {
                  const dy = y + direction * (Math.sqrt(square) + 0.001) - rival.y;
                  if (Math.abs(dy) > rivalOrigin.radius) continue;
                  // The exact ownership boundary must also vacate this marker's
                  // physical footprint before an expensive actual DOM trial.
                  const inverse = { ...candidate, top: candidate.top - dy };
                  if (rivalParts.some((obstacle) => markerTouches(inverse, obstacle))) continue;
                  const key = Math.round(dy * 64),
                    old = byShift.get(key);
                  if (old === undefined || Math.abs(dy) < Math.abs(old.shift))
                    byShift.set(key, { shift: dy, candidate });
                }
                proposals.set(rival.seat, byShift);
              }
              const ranked = [...proposals]
                .flatMap(([seat, values]) =>
                  [...values.values()].map((value) => ({ seat, ...value }))
                )
                .sort((a, b) => Math.abs(a.shift) - Math.abs(b.shift));
              for (const proposal of diverse(ranked, 16, (a, b) =>
                a.seat === b.seat ? Math.abs(a.shift - b.shift) : Infinity
              ).sort((a, b) => Math.abs(a.shift) - Math.abs(b.shift)))
                artwork.tryShiftOwnerForWager(proposal.seat, proposal.shift, () => {
                  if (!withinBudget()) return false;
                  const actual = measurePermanentBox(image, scale),
                    px = proposal.candidate.left + proposal.candidate.width / 2,
                    py = proposal.candidate.top + proposal.candidate.height / 2;
                  const distance = Math.hypot(
                    px - actual.left - actual.width / 2,
                    py - actual.top - actual.height / 2
                  );
                  if (
                    centres().some(
                      (rival) =>
                        distance + 1.5 + motion + rival.motion >=
                        Math.hypot(px - rival.x, py - rival.y)
                    )
                  )
                    return false;
                  const keepouts = Array.from(
                    page.querySelectorAll(
                      `.community-area,.table-brand,.seat__avatar-img,.hud-box,.seat__info,.seat__action,.seat__bounty,.seat__position-badge,.seat__note-marker,${markerCards},.pot-display,.pot-display__pile,.bbj-widget,.bbj-mini-plate,.chat-collapsed,.mtp-lobby-btn`
                    )
                  )
                    .filter((element) => !compactNine || !element.matches('.table-brand'))
                    .map(visibleBox)
                    .filter((r): r is CardBox => r !== null)
                    .concat(reservedDealer ? [reservedDealer] : []);
                  if (keepouts.some((obstacle) => markerTouches(proposal.candidate, obstacle)))
                    return false;
                  plans.push({
                    owner,
                    ownerShift,
                    rival: proposal.seat,
                    rivalShift: proposal.shift,
                    cost: motionCost(),
                  });
                  return false;
                });
              return false;
            };
            for (const shift of diverse(
              [...shifts.values()].sort((a, b) => Math.abs(a) - Math.abs(b) || a - b),
              32,
              (a, b) => Math.abs(a - b)
            ).sort((a, b) => Math.abs(a) - Math.abs(b) || a - b)) {
              if (Math.abs(shift) < 0.0001) evaluate(shift);
              else artwork.tryShiftOwnerForWager(owner, shift, () => evaluate(shift));
            }
          }
          // Only the best finite physically valid pairs rebuild all wager pools.
          // Collection above always rolls back; failed joint trials do as well.
          const unique = new Map<string, (typeof plans)[number]>();
          const chairIds = new Map([...origins.keys()].map((seat, index) => [seat, index]));
          for (const plan of plans) {
            const key = [
              chairIds.get(plan.owner),
              Math.round(plan.ownerShift * 64),
              plan.rival ? chairIds.get(plan.rival) : -1,
              Math.round(plan.rivalShift * 64),
            ].join(':');
            const old = unique.get(key);
            if (!old || plan.cost < old.cost) unique.set(key, plan);
          }
          for (const plan of diverse(
            [...unique.values()].sort((a, b) => a.cost - b.cost),
            8,
            (a, b) =>
              a.owner === b.owner && a.rival === b.rival
                ? Math.hypot(a.ownerShift - b.ownerShift, a.rivalShift - b.rivalShift)
                : Infinity
          ).sort((a, b) => a.cost - b.cost)) {
            const accept = () =>
              plan.rival && Math.abs(plan.rivalShift) > 0.0001
                ? artwork.tryShiftOwnerForWager(plan.rival, plan.rivalShift, complete)
                : complete();
            if (
              Math.abs(plan.ownerShift) < 0.0001
                ? accept()
                : artwork.tryShiftOwnerForWager(plan.owner, plan.ownerShift, accept)
            ) {
              moved = true;
              break;
            }
          }
          if (moved) {
            completedWagers.forEach(({ bet, next }) => commitWager(bet, next));
            // A joint proof can only reassign markers, with zero body or
            // caption movement. That does not invalidate a tabled hand's slot.
            if (!compactFacts || opponentRowPose() !== beforeRowPose) {
              settled.current.rows = new WeakMap();
              rows.forEach((row) => {
                row.style.removeProperty('translate');
                row.style.removeProperty('--vh-step-f');
                row.style.removeProperty('--vh-card-w');
                delete row.dataset.baseStep;
                delete row.dataset.baseCardW;
              });
            }
            placeBase(remainingOwnerSpacingPasses - 1, origins);
            return;
          }
        }
        const finishPartialAssignment =
          artwork.ready() && page.getAttribute('data-seats') === '9' && window.innerWidth <= 340;
        const cachedBefore = wagers().filter((bet) => settled.current.wagers.has(bet)).length;
        let unresolved = false;
        const placedWagers: CardBox[] = [...fixedWagers];
        for (let i = 0; i < entries.length; i++) {
          const { bet, box } = entries[i];
          const candidate = placements?.[i];
          const next =
            candidate &&
            finishPartialAssignment &&
            [...permanentKeepouts, ...placedWagers].some((other) =>
              retainedWagerTouches(candidate, other)
            )
              ? undefined
              : candidate;
          if (!next) {
            unresolved = true;
            // No clear spot of its own: it stays at its rest point in front of
            // its player, never in front of somebody else.
            for (const name of ['--bet-offset-x', '--bet-offset-y', '--collect-dx', '--collect-dy'])
              bet.style.removeProperty(name);
            continue;
          }
          commitWager(bet, next, box);
          obstacles.push(next);
          hardObstacles.push(next);
          placedWagers.push(next);
        }
        allocationUnresolved = unresolved;
        // Complete the original finite allocation with the safe slots already
        // proved above. Never cache a covered last resort and wait for a runout
        // to discover that the remaining owner's lane needs a little spacing.
        // Each continuation adds a valid keeper and consumes the existing pass
        // budget, preserving its cumulative opponent-motion origins.
        if (
          finishPartialAssignment &&
          unresolved &&
          remainingOwnerSpacingPasses > 0 &&
          wagers().filter((bet) => settled.current.wagers.has(bet)).length > cachedBefore
        ) {
          placeBase(remainingOwnerSpacingPasses - 1, spacingOrigins);
          return;
        }
        // A terminal metadata/owner gap may leave the baseline slot unresolved.
        // Retry that same owned placement against the actual assigned wagers.
        if (!reservedDealer)
          placeDealerButton(
            scaler,
            canvas,
            scale,
            getPoints,
            obstacles,
            hardObstacles,
            placedWagers
          );
      }
      if (!phoneMarkers) placeRows(true);
      if (!phoneMarkers) clearWagersOfNoteMarkers();
      // Once the original finite allocation is complete, later actions place
      // their own cards/chips around the chairs instead of moving a player.
      artwork.lock();
      if (!phoneMarkers && artwork.ready() && !artwork.canMove()) {
        // Desktop keeps its original rail layout. Retain the landed tower's
        // baseline without running the portrait solver or moving its first bet.
        for (const bet of wagers()) {
          if (settled.current.wagers.has(bet)) continue;
          const rect = bet.getBoundingClientRect();
          if (!rect.width || !rect.height) continue;
          const style = getComputedStyle(bet);
          settled.current.wagers.set(bet, {
            offsets: offsetNames.map(
              (name) => `${parseFloat(style.getPropertyValue(name)) || 0}px`
            ),
            owner: bet.closest('.seat')?.getAttribute('data-player-id') ?? null,
            kind: wagerKind(bet),
            anchor: wagerAnchor(rect, scaler.getBoundingClientRect(), scale, wagerRestPoint(bet)),
            landed: true,
            width: rect.width,
            height: rect.height,
            translation: [0, 0],
          });
        }
      }
      promoteWagers();
    };
    const place = (...args: Parameters<typeof placeBase>) => {
      const keepPaint = mobilePaint.current.key === mobilePaintKey(scaler, page as HTMLElement);
      const restorePaint = retainMobilePaint(scaler);
      resetMobileAvatarPaint(scaler, true);
      paintReady = false;
      placeBase(...args);
      syncCollectionTargets();
      /* Off the phone, the post-it is cleared on EVERY pass, not only one
         that runs the base allocation to its end: a pass that leaves early
         (cards still in motion, an owner gap, a retried spacing pass) must
         not leave a wager resting over the post-it until something else
         happens to move. Measured in WebKit (CSS Beat, 2026-12-03): the
         desktop all-in pass returned early and the puck stayed on the note.
         Idempotent: each run starts again from the inherited rest point. */
      if (
        !(
          window.innerWidth <= PORTRAIT_CARD_LANE_MAX_VIEWPORT_PX &&
          window.innerHeight > window.innerWidth
        )
      ) {
        clearWagersOfNoteMarkers();
        clearDealerOfHudBoxes();
      }
      if (
        paintReady &&
        !hasPendingCardMotion(Array.from(scaler.querySelectorAll<HTMLElement>('.seat__cards')))
      ) {
        const painted = enlargeMobileAvatars(
          scaler,
          page as HTMLElement,
          artwork.paintedRuns,
          mobilePaint.current
        );
        // The fitter declined this layout (not a supported phone ring): no paint.
        if (!painted) resetMobileAvatarPaint(scaler);
        enlargeMobileFrames(scaler, page as HTMLElement, painted, mobilePaint.current);
      } else if (
        keepPaint ||
        (mobilePaint.current.choices.size &&
          mobileAvatarPaintSupported(scaler, page as HTMLElement))
      ) {
        // Dan 2026-11-12: a portrait's size never changes once set. A pass
        // that cannot refit yet (art decoding, cards in flight, a geometry
        // change such as an iOS toolbar collapsing) carries the displayed
        // paint over; the next refit replaces it at the locked size. Only a
        // layout that no longer takes the paint at all drops it.
        restorePaint();
        // A carried-over portrait changes nothing an observer watches, so ask
        // for the refit pass ourselves: one frame at a time, bounded, until
        // the table has refitted at its new geometry.
        if (!keepPaint && carryOverPasses++ < 240) requestAnimationFrame(() => schedule());
      } else {
        // The layout no longer takes the paint: drop the rest of it too.
        resetMobileAvatarPaint(scaler);
        carryOverPasses = 0;
      }
      placeCapAllIn();
      // The HUD tiles normalize their visible raster frames to the tile size.
      // Move the row and its hit targets together to the hero's card baseline.
      if (
        page.matches("[data-seats='6'][data-hero='true']") &&
        matchMedia(
          '(max-device-width:480px) and (min-width:481px) and (max-width:640px) and (orientation:portrait)'
        ).matches
      ) {
        const tools = page.querySelector<HTMLElement>('.hud-bl-row');
        if (tools) {
          const cards = scaler.querySelectorAll<HTMLElement>(
            '.seat--hero .seat__cards--hero img.card-image__img'
          );
          const bottom = Math.max(
            0,
            ...Array.from(cards, (card) => card.getBoundingClientRect().bottom)
          );
          const previous =
            parseFloat(tools.style.getPropertyValue('--sp-hero-hand-tool-shift')) || 0;
          const ratio = tableRenderScale(scaler);
          const shift = bottom
            ? Math.min(0, previous + (bottom - tools.getBoundingClientRect().bottom) / ratio)
            : 0;
          const value = `${shift.toFixed(2)}px`;
          if (tools.style.getPropertyValue('--sp-hero-hand-tool-shift') !== value)
            tools.style.setProperty('--sp-hero-hand-tool-shift', value);
        }
      }
      if (
        mobilePaint.current.key === mobilePaintKey(scaler, page as HTMLElement) &&
        !mobilePaint.current.stale
      )
        carryOverPasses = 0;
    };
    let carryOverPasses = 0;
    let frame: number | null = null;
    const schedule = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        place();
      });
    };
    // prepare() can synchronously request another pass when retained portrait
    // metadata changes the ring. Initialize the scheduler before the first pass.
    place();
    // Revision commits share the observer frame instead of synchronously
    // repeating the expensive initial allocation during the same commit.
    placeRef.current = schedule;
    const isDecorativeAnimation = (event: Event) =>
      event.target instanceof Element &&
      Boolean(
        event.target.closest(
          '.seat__timer-ring, .seat__timer-wipe, .seat__timer-ink, .seat__holo, .pot-display__main'
        )
      );
    const onMotionEnd = (event: Event) => {
      if (!isDecorativeAnimation(event)) schedule();
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(scaler);
    observer.observe(page);
    // Pot amounts animate independently of the table's fixed canvas. Reserve
    // their actual final footprint when it changes, including a later pot node.
    const observedPots = new WeakSet<Element>();
    const observePots = () => {
      scaler.querySelectorAll('.pot-display,.pot-display__pile,.seat__bet-chips').forEach((pot) => {
        if (observedPots.has(pot)) return;
        observedPots.add(pot);
        observer.observe(pot);
      });
    };
    observePots();
    // SeatSlot reveals on its own animation clock, after the parent's commit.
    // React's child insertion/class change is the layout event to consume.
    const mutations = new MutationObserver(() => {
      placeInitialWagers();
      placeCapAllIn();
      syncCollectionTargets();
      observePots();
      schedule();
    });
    mutations.observe(scaler, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class'],
    });
    document.fonts?.addEventListener('loadingdone', schedule);
    scaler.addEventListener('animationend', onMotionEnd);
    scaler.addEventListener('transitionend', onMotionEnd);
    scaler.addEventListener('load', schedule, true);
    scaler.addEventListener('error', schedule, true);
    return () => {
      active = false;
      placeRef.current = null;
      artwork.stop();
      page
        .querySelector<HTMLElement>('.hud-bl-row')
        ?.style.removeProperty('--sp-hero-hand-tool-shift');
      document.fonts?.removeEventListener('loadingdone', schedule);
      resetWagers();
      observer.disconnect();
      mutations.disconnect();
      scaler.removeEventListener('animationend', onMotionEnd);
      scaler.removeEventListener('transitionend', onMotionEnd);
      scaler.querySelector<HTMLElement>('.dealer-button')?.style.removeProperty('translate');
      scaler.removeEventListener('load', schedule, true);
      scaler.removeEventListener('error', schedule, true);
      if (frame !== null) cancelAnimationFrame(frame);
      scaler
        .querySelectorAll<HTMLElement>('.seat-wrapper--cap .seat, .seat-wrapper--top .seat')
        .forEach((seat) => {
          seat.style.removeProperty('--sp-wrap-overlap');
          seat.style.removeProperty('--sp-rail-caption-drop');
        });
      scaler
        .querySelectorAll<HTMLElement>('.seat-wrapper--cap, .seat-wrapper--top')
        .forEach((pod) => {
          pod.style.removeProperty('translate');
          pod.style.removeProperty('--sp-top-seat-shift');
        });
      scaler
        .querySelectorAll<HTMLElement>('.seat__cards--revealed')
        .forEach((row) => row.style.removeProperty('translate'));
    };
  }, [root, handKey]);
  useLayoutEffect(() => {
    const previous = placedRevision.current;
    placedRevision.current = { revision, handKey };
    if (previous.handKey !== handKey || previous.revision === revision) return;
    placeRef.current?.();
  }, [revision, handKey]);
}

/**
 * Where the dealer button will stand once its left/top glide settles, in page
 * pixels, including any translate this hook gave it. Read from the inline
 * percentages rather than the live box, because during the 0.6s glide between
 * seats the live box is somewhere on the way.
 */
function dealerSettledBox(scaler: HTMLElement, dealer: HTMLElement): CardBox | null {
  const canvas = scaler.getBoundingClientRect();
  const left = parseFloat(dealer.style.left);
  const top = parseFloat(dealer.style.top);
  if (!Number.isFinite(left) || !Number.isFinite(top) || canvas.width <= 0) return null;
  const scale = tableRenderScale(scaler);
  const size = (parseFloat(getComputedStyle(dealer).width) || dealer.offsetWidth || 0) * scale;
  if (size <= 0) return null;
  const shift = (dealer.style.translate || '0px 0px').split(/\s+/).map((v) => parseFloat(v) || 0);
  const x = canvas.left + (left / 100) * canvas.width + (shift[0] || 0) * scale;
  const y = canvas.top + (top / 100) * canvas.height + (shift[1] || 0) * scale;
  return { left: x - size / 2, top: y - size / 2, width: size, height: size };
}

/**
 * Dan 2026-10-22, from a real phone: "I'm actually one behind the button and
 * the button is right in front of me." The button's rest point is computed in
 * ring geometry, which on a phone does not know where the tags, bounties and
 * dropped hero actually landed, so its keep-outs can push it across the felt
 * until it stands nearer the next player than its own. This pass runs on the
 * painted layout: the button keeps its rest point when that point is clear of
 * every player, the board and the pot AND its own player is the nearest one;
 * otherwise it takes the nearest felt point that satisfies both. It runs
 * after the wagers are placed, and keeps clear of them too.
 */
function seatedSixPhone(scaler: HTMLElement) {
  return (
    !!scaler.closest(".table-page[data-seats='6'][data-hero='true']") &&
    matchMedia('(min-width: 481px) and (max-width: 640px) and (orientation: portrait)').matches
  );
}

function placeDealerButton(
  scaler: HTMLElement,
  canvas: DOMRect,
  scale: number,
  getPoints: () => ReadonlyArray<{ x: number; y: number; depth: number }>,
  obstacles: ReadonlyArray<CardBox>,
  hardObstacles: ReadonlyArray<CardBox> = obstacles,
  wagers: ReadonlyArray<CardBox> = []
): CardBox | null {
  const dealer = scaler.querySelector<HTMLElement>('.dealer-button');
  if (!dealer) return null;
  const rest = dealerSettledBox(scaler, dealer);
  if (!rest) return null;
  const left = parseFloat(dealer.style.left);
  const top = parseFloat(dealer.style.top);
  const ownerX = parseFloat(dealer.dataset.ownerX ?? '');
  const ownerY = parseFloat(dealer.dataset.ownerY ?? '');
  if (!Number.isFinite(ownerX) || !Number.isFinite(ownerY)) return rest;
  const centreOf = (element: Element | null | undefined) => {
    const r =
      element instanceof HTMLImageElement
        ? restingAvatarBox(element, scale)
        : element?.getBoundingClientRect();
    return r && r.width > 0
      ? {
          x: r.left + r.width / 2,
          y: r.top + r.height / 2,
          motion: 1.5 * scale + 0.008 * Math.max(r.width, r.height) + 0.5 * scale,
        }
      : null;
  };
  let owner: { x: number; y: number; motion: number } | null = null;
  let heroLeft: number | undefined;
  const others: { x: number; y: number; motion: number }[] = [];
  for (const wrapper of Array.from(scaler.querySelectorAll<HTMLElement>('.seat-wrapper'))) {
    const centre = centreOf(wrapper.querySelector('.seat:not(.seat--empty) .seat__avatar-img'));
    if (!centre) continue;
    const mine =
      Math.abs(parseFloat(wrapper.style.left) - ownerX) < 0.01 &&
      Math.abs(parseFloat(wrapper.style.top) - ownerY) < 0.01;
    if (mine) {
      owner = centre;
      const image = wrapper.querySelector<HTMLElement>('.seat--hero .seat__avatar-img');
      if (image && seatedSixPhone(scaler)) heroLeft = restingAvatarBox(image, scale).left;
    } else others.push(centre);
  }
  if (!owner) return rest;
  const own = owner;
  const size = rest.width;
  const air = 3 * scale;
  const boxAt = (x: number, y: number): CardBox => ({
    left: x - size / 2,
    top: y - size / 2,
    width: size,
    height: size,
  });
  const clearOf = (list: ReadonlyArray<CardBox>) => (box: CardBox) =>
    !list.some(
      (o) =>
        box.left < o.left + o.width + air &&
        box.left + box.width > o.left - air &&
        box.top < o.top + o.height + air &&
        box.top + box.height > o.top - air
    );
  const owned = (x: number, y: number) => {
    if (heroLeft !== undefined && x + size / 2 + air > heroLeft) return false;
    const mine = Math.hypot(x - own.x, y - own.y);
    return others.every((o) => mine + 1.5 + own.motion + o.motion < Math.hypot(x - o.x, y - o.y));
  };
  const restX = rest.left + size / 2;
  const restY = rest.top + size / 2;
  let best: { x: number; y: number } | null = null;
  if (clearOf(obstacles)(rest) && owned(restX, restY)) best = { x: restX, y: restY };
  // Off the felt's printing if possible; over it only when nothing else is
  // this player's (the smallest phones).
  for (const clear of [clearOf(obstacles), clearOf(hardObstacles)]) {
    if (best) break;
    let cost = Infinity;
    for (const point of getPoints()) {
      if (point.depth < 0) continue; // include the clear rail band before covering protected content
      if (!owned(point.x, point.y) || !clear(boxAt(point.x, point.y))) continue;
      const next = Math.hypot(point.x - own.x, point.y - own.y);
      if (next < cost) {
        cost = next;
        best = { x: point.x, y: point.y };
      }
    }
  }
  if (!best) {
    // The smallest felts: still this player's button, on the spot it covers
    // least of, rather than a clear spot in front of somebody else.
    const covered = (box: CardBox) =>
      hardObstacles.reduce(
        (sum, o) =>
          sum +
          Math.max(
            0,
            Math.min(box.left + box.width, o.left + o.width) - Math.max(box.left, o.left)
          ) *
            Math.max(
              0,
              Math.min(box.top + box.height, o.top + o.height) - Math.max(box.top, o.top)
            ),
        0
      );
    // Ownership remains mandatory even in the most crowded printing lane.
    const offWagers = clearOf(wagers);
    // Printing is negotiable on a compact felt; the community cards are not.
    const offBoard = clearOf(
      Array.from(scaler.querySelectorAll('.community-area')).map((element) =>
        element.getBoundingClientRect()
      )
    );
    let cost = Infinity;
    for (const point of getPoints()) {
      if (point.depth < 10 || !owned(point.x, point.y)) continue;
      const box = boxAt(point.x, point.y);
      if (!offWagers(box) || !offBoard(box)) continue;
      const next = covered(box) * 4 + Math.hypot(point.x - own.x, point.y - own.y);
      if (next < cost) {
        cost = next;
        best = { x: point.x, y: point.y };
      }
    }
  }
  if (!best) return null;
  const baseX = canvas.left + (left / 100) * canvas.width;
  const baseY = canvas.top + (top / 100) * canvas.height;
  dealer.style.translate = `${(best.x - baseX) / scale}px ${(best.y - baseY) / scale}px`;
  return boxAt(best.x, best.y);
}

/** The greedy fallback, accepted only when every wager found its own spot and
 *  no two of them touch. */
function cleanGreedyWagers(options: ReadonlyArray<ReadonlyArray<CardBox>>): CardBox[] | null {
  const result = greedyProtectedWagers(options);
  for (let i = 0; i < result.length; i++) {
    const a = result[i];
    if (!a) return null;
    for (let j = i + 1; j < result.length; j++) {
      const b = result[j];
      if (b && wagerBoxesOverlap(a, b)) return null;
    }
  }
  return result as CardBox[];
}
