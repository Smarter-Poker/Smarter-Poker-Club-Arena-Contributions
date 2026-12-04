/**
 * THE POST-IT IS NEVER UNDER THE NAME PLATE - measured in a real browser
 * (2026-12-02).
 *
 * A player reported that a note he wrote on an opponent "shows while that game
 * is running" and is never seen again. The note was stored and loaded; the
 * marker was painted. It was painted inside the strip of the avatar wrap that
 * the name plate overlaps, so the plate cut its lower edge on every seat and
 * hid it completely on the six-max top chair of a phone.
 *
 * The source law (tests/the-post-it-marks-a-noted-opponent.law.test.ts) pins
 * the CSS rule. This spec checks the RENDERED result, which is what a player
 * reads: on phones and a desktop, six-max and full ring, bust art and a plain
 * circle, every opponent's marker is the topmost paint across its whole box
 * and sits wholly above its own name plate. It also holds the marker to its
 * approved size, its dark outline, and its own corner: it never reaches the
 * position badge, the status dot or the bounty pill, and it changes the size
 * of nothing else on the seat. Chromium and WebKit (playwright.config.ts).
 *
 * THREE WAYS OF SEATING IT (2026-12-03). The first cases below write a seat's
 * markup by hand, which is how two defects passed them: the hand-written seat
 * had no hole cards, so nothing saw the closed hand painted over the post-it
 * on every chair that fans its cards to the left, and it was never dimmed by
 * the acting-seat spotlight. So the later cases seat (a) the markup the real
 * SeatSlot renders for every state that matters, from
 * tests/e2e/support/seatNoteStates.fixture.json (held to the component by
 * tests/unit/seatNoteStatesFixture.test.tsx), and (b) a live table of real
 * components (tests/e2e/support/thePostItSeat/scene.tsx) for everything a tap
 * does: the post-it's button, the note preview, the strip at the decision.
 *
 * It needs no login and no dev server: the table's real stylesheets
 * (tests/e2e/support/feltHarness.mjs) and the real ring, viewport-fit and
 * opponent-spacing code, seated the way TablePage seats a table. Same harness
 * as tests/e2e/css/the-chairs-never-change-order.spec.ts.
 */
import { test, expect } from '@playwright/test';
import { buildSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildCss } from '../support/feltHarness.mjs';
import { noteMarkerMarkup } from '../support/noteMarkerMarkup';
import { registerRealSeatCases } from '../support/thePostItSeat/realSeatCases';
import { registerSeatNoteSceneCases } from '../support/thePostItSeat/sceneCases';

const ROOT = resolve(process.cwd());
const css = buildCss(ROOT);
const bundle = buildSync({
  stdin: {
    contents: `
      export { seatLayoutFor, rotateSeatsForHero, seatCardSide } from './src/lib/tableSeatGeometry';
      export { fitSeatToViewport, seatPodPx, betChipOffsetPx } from './src/components/table/tableGeometry';
      export { createOpponentAvatarLayout } from './src/components/table/opponentAvatarLayout';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'iife',
  globalName: 'SeatLab',
  platform: 'browser',
  write: false,
  logLevel: 'silent',
}).outputFiles[0].text;

const art = (name: string) =>
  `data:image/webp;base64,${readFileSync(resolve(ROOT, 'tests/e2e/fixtures/table-art', name)).toString('base64')}`;
const WOLF = art('vip_wolf@2x.webp');
const AZTEC = art('vip_aztec_warrior@2x.webp');

const VIEWPORTS = [
  { label: 'iPhone 14', width: 390, height: 844 },
  { label: 'iPhone SE', width: 375, height: 667 },
  { label: 'iPhone Pro Max', width: 430, height: 932 },
  { label: 'desktop', width: 1280, height: 800 },
];

for (const vp of VIEWPORTS)
  for (const seats of [6, 9])
    for (const bust of [true, false])
      test(`${vp.label}, ${seats}-max, ${bust ? 'bust art' : 'circle'}: every post-it is fully painted above its name plate`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.setContent(`<!doctype html><html><head>
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <style>${css}</style></head><body>
          <div class="table-page table-page--embedded" data-hero="true">
            <div class="table-container"><div class="table-scaler"></div></div>
          </div></body></html>`);
        await page.addScriptTag({ content: bundle });
        const marks = await page.evaluate(
          async ({ seats, bust, WOLF, AZTEC, NOTE_MARKER }) => {
            const Lab = (window as unknown as { SeatLab: any }).SeatLab;
            const heroSeat = 1;
            const pageEl = document.querySelector<HTMLElement>('.table-page')!;
            const scaler = document.querySelector<HTMLElement>('.table-scaler')!;
            pageEl.setAttribute('data-seats', String(seats));
            const sr = scaler.getBoundingClientRect();
            const rotated = Lab.rotateSeatsForHero(Lab.seatLayoutFor(seats), heroSeat);
            const vw = window.innerWidth;
            const positions = rotated.map(({ pos }: { pos: { x: number; y: number } }) =>
              Lab.fitSeatToViewport(
                pos,
                { w: sr.width, h: sr.height },
                vw,
                Lab.seatPodPx(vw, pos.y >= 100 && pos.x === 50, sr.width, {
                  seats,
                  canvasHeightPx: sr.height,
                }),
                sr.left,
                seats
              )
            );
            for (let i = 0; i < seats; i++) {
              const seatNumber = i + 1;
              const pos = positions[i];
              const hero = seatNumber === heroSeat;
              const wrapper = document.createElement('div');
              wrapper.className = `seat-wrapper${hero ? ' seat-wrapper--hero' : ''}${
                pos.y < 20 ? ' seat-wrapper--cap seat-wrapper--top' : ''
              }`;
              wrapper.dataset.seatWrapper = String(seatNumber);
              wrapper.style.left = `${pos.x}%`;
              wrapper.style.top = `${pos.y}%`;
              const seat = document.createElement('div');
              seat.dataset.player = `P${seatNumber}`;
              seat.className = `seat${hero ? ' seat--hero' : ''} seat--in-hand`;
              // Uncoloured and coloured notes alternate: both must be seen.
              const colour = seatNumber % 2 === 0;
              seat.innerHTML = `
                <div class="seat__avatar-wrap${bust ? ' seat__avatar-wrap--bust' : ''}">
                  <div class="seat__avatar${bust ? ' seat__avatar--bust' : ''}">
                    <div class="seat__avatar-paint">
                      <img class="seat__avatar-img" alt="" src="${seatNumber % 2 ? WOLF : AZTEC}">
                    </div>
                  </div>
                  ${hero ? '' : colour ? NOTE_MARKER.red : NOTE_MARKER.plain}
                  <span class="seat__status-dot seat__status-dot--away"></span>
                  <div class="seat__position-badge seat__position-badge--utgp1">UTG+1</div>
                </div>
                <div class="seat__info"><span class="seat__name">Player_${seatNumber}</span><span class="seat__stack">40 BB</span></div>
                <div class="seat__bounty" aria-label="Bounty 1,250 Chips"><span class="seat__bounty-val" aria-hidden="true">1,250</span></div>`;
              wrapper.append(seat);
              scaler.append(wrapper);
            }
            await Promise.all(
              Array.from(scaler.querySelectorAll('img')).map((img) =>
                img.decode().catch(() => undefined)
              )
            );
            const layout = Lab.createOpponentAvatarLayout(
              scaler,
              pageEl,
              { key: '', shifts: new WeakMap() },
              () => undefined
            );
            layout.prepare();
            for (let i = 0; i < 20 && layout.awaitingMetadata(); i++)
              await new Promise((r) => setTimeout(r, 25));
            layout.prepare();
            for (let i = 0; i < 3; i++) layout.space();
            layout.stop();

            return Array.from(scaler.querySelectorAll<HTMLElement>('.seat__note-marker')).map(
              (marker) => {
                const r = marker.getBoundingClientRect();
                const seat = marker.closest<HTMLElement>('.seat')!;
                const plate = seat.querySelector('.seat__info')!.getBoundingClientRect();
                /* The marker is `pointer-events: none` by design, which hides
                   it from hit testing. Make it hittable for the measurement
                   only: what answers at each point is then whatever paints
                   on top there. */
                marker.style.pointerEvents = 'auto';
                const covered: string[] = [];
                for (const [fx, fy] of [
                  [0.5, 0.5],
                  [0.2, 0.2],
                  [0.8, 0.2],
                  [0.2, 0.8],
                  [0.8, 0.8],
                  [0.5, 0.85],
                ]) {
                  const hit = document.elementFromPoint(
                    r.left + r.width * fx,
                    r.top + r.height * fy
                  );
                  if (!hit || !(hit === marker || marker.contains(hit)))
                    covered.push(
                      hit ? String((hit as HTMLElement).className).split(' ')[0] : 'offscreen'
                    );
                }
                marker.style.pointerEvents = '';
                /* The neighbours the marker must never reach: the position
                   badge (avatar top-right), the status dot (avatar
                   bottom-right) and the bounty pill (seat top-left). */
                const touches = [
                  '.seat__position-badge',
                  '.seat__status-dot',
                  '.seat__bounty',
                ].filter((selector) => {
                  const o = seat.querySelector(selector)!.getBoundingClientRect();
                  return (
                    o.width > 0 &&
                    r.left < o.right &&
                    o.left < r.right &&
                    r.top < o.bottom &&
                    o.top < r.bottom
                  );
                });
                /* The marker takes no room: the portrait, its wrap and the
                   plate measure the same with it and without it. */
                const boxes = () =>
                  ['.seat__avatar-wrap', '.seat__avatar', '.seat__avatar-img', '.seat__info']
                    .map((selector) => {
                      const o = seat.querySelector(selector)!.getBoundingClientRect();
                      return [o.left, o.top, o.width, o.height].map((n) => n.toFixed(2)).join(',');
                    })
                    .join(' | ');
                const withMarker = boxes();
                marker.style.display = 'none';
                const withoutMarker = boxes();
                marker.style.display = '';
                const wrap = seat.querySelector('.seat__avatar-wrap')!.getBoundingClientRect();
                /* The outline is the path's own stroke; `stroke` on the
                   computed style is what the browser will paint. */
                const face = marker.querySelector('path')!;
                return {
                  player: seat.dataset.player!,
                  touches,
                  edge: getComputedStyle(face).stroke,
                  edgeWidth: parseFloat(getComputedStyle(face).strokeWidth),
                  pointerEvents: getComputedStyle(marker).pointerEvents,
                  buttonPointerEvents: getComputedStyle(marker.querySelector('.seat__note-open')!)
                    .pointerEvents,
                  buttonSide: (() => {
                    const b = marker.querySelector('.seat__note-open')!;
                    return [b.clientWidth, b.clientHeight];
                  })(),
                  wrapWidth: wrap.width,
                  withMarker,
                  withoutMarker,
                  width: r.width,
                  height: r.height,
                  bottom: r.bottom,
                  plateTop: plate.top,
                  inViewport:
                    r.left >= 0 &&
                    r.top >= 0 &&
                    r.right <= window.innerWidth &&
                    r.bottom <= window.innerHeight,
                  covered,
                };
              }
            );
          },
          {
            seats,
            bust,
            WOLF,
            AZTEC,
            NOTE_MARKER: { plain: noteMarkerMarkup(), red: noteMarkerMarkup('red') },
          }
        );

        expect(marks.length, 'one marker per opponent').toBe(seats - 1);
        for (const m of marks) {
          const who = `${vp.label} ${seats}-max ${m.player}`;
          expect(m.covered, `${who}: painted over by`).toEqual([]);
          expect(m.inViewport, `${who}: on screen`).toBe(true);
          /* SEEN AT A GLANCE (2026-12-02). The box is the square turned 8
             degrees, so it measures 1.129 times the square's side: 18px on a
             desktop (20.3), and on a phone 20px (22.6) wherever the chair is
             48px or wider, 42% of the chair below that, never under the 16px
             (18.1) it used to be. */
          const side = vp.width > 480 ? 18 : Math.min(20, Math.max(16, m.wrapWidth * 0.42));
          for (const [name, measured] of [
            ['width', m.width],
            ['height', m.height],
          ] as const) {
            expect(measured, `${who}: ${name}`).toBeGreaterThanOrEqual(side * 1.129 - 0.6);
            expect(measured, `${who}: ${name}`).toBeLessThanOrEqual(side * 1.129 + 0.6);
            expect(measured, `${who}: ${name} never under the old size`).toBeGreaterThanOrEqual(
              17.5
            );
          }
          if (vp.width <= 480 && m.wrapWidth >= 48)
            expect(m.width, `${who}: full phone size`).toBeGreaterThanOrEqual(22);
          expect(m.touches, `${who}: reaches a neighbour`).toEqual([]);
          expect(m.withMarker, `${who}: the marker changed a size`).toBe(m.withoutMarker);
          // The marker itself never takes a tap; the 44px button over it does.
          expect(m.pointerEvents, `${who}: the glyph takes no tap`).toBe('none');
          expect(m.buttonPointerEvents, `${who}: the button takes the tap`).toBe('auto');
          expect(m.buttonSide, `${who}: a 44px target`).toEqual([44, 44]);
          // A dark outline the browser will actually paint, on any portrait.
          expect(m.edge, `${who}: outline colour`).toBe('rgb(20, 17, 10)');
          expect(m.edgeWidth, `${who}: outline width`).toBeGreaterThan(0);
          // Rotated -8deg, so its box may dip a pixel or two; never into the plate proper.
          expect(m.bottom, `${who}: sits above its name plate`).toBeLessThanOrEqual(
            m.plateTop + 2.5
          );
        }
      });

/**
 * THE POST-IT IS NEVER DIMMED WITH ITS SEAT (Dan 2026-12-03): "THE POST IT NOTE
 * SHOULD ALWAYS APPEAR ON ANY VILLAIN THE HERO IS PLAYING AGAINST IF THEY ARE
 * AT THE SAME TABLE."
 *
 * A folded seat and an away or sitting-out seat are dimmed, and the marker
 * used to dim with them: about half strength and grey on every folded
 * opponent. This measures what reaches the screen. For each state, on a phone
 * and a desktop, with bust art and a plain circle:
 *  - nothing between the marker and the page lowers its opacity or filters it;
 *  - every other paint on the seat is exactly as strong as on the same seat
 *    without a note, so the fix dims nothing less and nothing more.
 */
const DIM_STATES = [
  { label: 'folded', seat: 'seat--folded', wrap: ' seat__avatar-wrap--fold', spot: false },
  { label: 'away', seat: 'seat--away', wrap: '', spot: false },
  { label: 'sitting out', seat: 'seat--sitting_out', wrap: '', spot: false },
  /* FULL STRENGTH WHILE ANOTHER SEAT ACTS (2026-12-03): the spotlight dims
     every other occupied seat (`.seat-wrapper--dim`), which is most of the
     table for most of every hand. */
  { label: 'in the hand while another seat acts', seat: 'seat--in-hand', wrap: '', spot: true },
  { label: 'away while another seat acts', seat: 'seat--away', wrap: '', spot: true },
  { label: 'sitting out while another seat acts', seat: 'seat--sitting_out', wrap: '', spot: true },
  { label: 'disconnected', seat: 'seat--disconnected seat--in-hand', wrap: '', spot: false },
  {
    label: 'disconnected while another seat acts',
    seat: 'seat--disconnected seat--in-hand',
    wrap: '',
    spot: true,
  },
];
const DIM_VIEWPORTS = [
  { label: 'iPhone 14', width: 390, height: 844 },
  { label: 'desktop', width: 1280, height: 800 },
];

for (const vp of DIM_VIEWPORTS)
  for (const state of DIM_STATES)
    for (const bust of [true, false])
      test(`${vp.label}, ${state.label}, ${bust ? 'bust art' : 'circle'}: the post-it is full strength and the seat is dimmed as before`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        const seat = (noted: boolean) => `
          <div class="seat-wrapper${state.spot ? ' seat-wrapper--dim' : ''}" style="left:${noted ? 30 : 70}%;top:40%">
            <div class="seat ${state.seat}" data-noted="${noted}">
              <div class="seat__cards seat__cards--opponent"><div class="seat__card seat__card--back"></div></div>
              <div class="seat__avatar-wrap${bust ? ' seat__avatar-wrap--bust' : ''}${state.wrap}">
                <div class="seat__avatar${bust ? ' seat__avatar--bust' : ''}">
                  <div class="seat__avatar-paint"><img class="seat__avatar-img" alt="" src="${WOLF}"></div>
                </div>
                ${noted ? noteMarkerMarkup('red') : ''}
                <span class="seat__status-dot seat__status-dot--away"></span>
                <div class="seat__position-badge seat__position-badge--utgp1">UTG+1</div>
              </div>
              <div class="seat__info"><span class="seat__name">Player</span><span class="seat__stack">40 BB</span></div>
              <div class="seat__bounty"><span class="seat__bounty-val">1,250</span></div>
            </div>
          </div>`;
        await page.setContent(`<!doctype html><html><head>
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <style>${css}</style></head><body>
          <div class="table-page table-page--embedded" data-hero="true" data-seats="6">
            <div class="table-container"><div class="table-scaler">${seat(true)}${seat(false)}</div></div>
          </div></body></html>`);
        /* Both seats deal their cards in: measure after the entrance has
           finished, or the two seats are read at different frames of it
           (WebKit, 2026-12-03). */
        await page.evaluate(() =>
          Promise.all(
            document
              .getAnimations()
              .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
              .map((a) => a.finished.catch(() => undefined))
          )
        );
        const read = await page.evaluate(() => {
          /* What reaches the screen: the product of every opacity from the
             element up to the page, and every filter met on the way. */
          const painted = (el: Element) => {
            let opacity = 1;
            const filters: string[] = [];
            for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
              const style = getComputedStyle(e);
              opacity *= parseFloat(style.opacity);
              if (style.filter !== 'none') filters.push(style.filter);
            }
            return { opacity: Number(opacity.toFixed(4)), filters: filters.join(' | ') };
          };
          /* The filters in the order they are composed, innermost first, as
             one list: a leaf that carries the seat's filter itself and a leaf
             that inherits it from the seat then read the same. */
          const chain = (el: Element) => {
            const filters: string[] = [];
            for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
              const filter = getComputedStyle(e).filter;
              if (filter !== 'none') filters.push(filter);
            }
            return filters.join(' ');
          };
          const leaves = [
            '.seat__avatar-img',
            '.seat__status-dot',
            '.seat__position-badge',
            '.seat__info',
            '.seat__name',
            '.seat__bounty',
            '.seat__card',
          ];
          const of = (noted: boolean) => {
            const seat = document.querySelector(`.seat[data-noted="${noted}"]`)!;
            return Object.fromEntries(
              leaves.map((selector) => {
                const el = seat.querySelector(selector)!;
                return [selector, { ...painted(el), chain: chain(el) }];
              })
            );
          };
          const marker = document.querySelector('.seat[data-noted="true"] .seat__note-marker')!;
          const self = getComputedStyle(marker);
          return {
            marker: painted(marker),
            markerOwnFilter: self.filter,
            noted: of(true),
            plain: of(false),
          };
        });
        // The marker's own drop shadow is its only filter; no ancestor adds one.
        expect(read.marker.opacity, 'the post-it is painted at full strength').toBe(1);
        expect(read.marker.filters, 'nothing greys or darkens the post-it').toBe(
          read.markerOwnFilter
        );
        // The seat is still visibly out: every other paint is dimmed. (A
        // disconnected seat dims its portrait image only, by a filter.)
        if (!state.seat.includes('seat--disconnected') || state.spot) {
          expect(read.noted['.seat__info'].opacity).toBeLessThan(1);
          expect(read.noted['.seat__avatar-img'].opacity).toBeLessThan(1);
        }
        for (const [selector, plain] of Object.entries(read.plain)) {
          expect(read.noted[selector].opacity, `${selector} is as strong as without a note`).toBe(
            plain.opacity
          );
          /* The acting-seat spotlight is a filter as well as an opacity, so
             for those states the composed filters must match too. */
          if (state.spot)
            expect(read.noted[selector].chain, `${selector} wears the same filters`).toBe(
              plain.chain
            );
        }
      });

registerRealSeatCases(test, expect, { css, bundle, WOLF });
registerSeatNoteSceneCases(test, expect);
