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
 * and sits wholly above its own name plate.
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

const ROOT = resolve(process.cwd());
const css = buildCss(ROOT);
const bundle = buildSync({
  stdin: {
    contents: `
      export { seatLayoutFor, rotateSeatsForHero } from './src/lib/tableSeatGeometry';
      export { fitSeatToViewport, seatPodPx } from './src/components/table/tableGeometry';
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
          async ({ seats, bust, WOLF, AZTEC }) => {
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
              const colour = seatNumber % 2 ? '' : ' seat__note-marker--red';
              seat.innerHTML = `
                <div class="seat__avatar-wrap${bust ? ' seat__avatar-wrap--bust' : ''}">
                  <div class="seat__avatar${bust ? ' seat__avatar--bust' : ''}">
                    <div class="seat__avatar-paint">
                      <img class="seat__avatar-img" alt="" src="${seatNumber % 2 ? WOLF : AZTEC}">
                    </div>
                  </div>
                  <span class="seat__position-badge">CO</span>
                  ${
                    hero
                      ? ''
                      : `<span class="seat__note-marker${colour}" role="img" aria-label="You Have A Note On This Player"><svg viewBox="0 0 16 16" width="16" height="16"><path d="M2.2 1.6h11.6c.6 0 1 .4 1 1v8.1L10.7 14.8H2.2c-.6 0-1-.4-1-1V2.6c0-.6.4-1 1-1z" fill="var(--sp-note-face, #d6ad52)"/></svg></span>`
                  }
                </div>
                <div class="seat__info"><span class="seat__name">Player_${seatNumber}</span><span class="seat__stack">40 BB</span></div>`;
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
                return {
                  player: seat.dataset.player!,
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
          { seats, bust, WOLF, AZTEC }
        );

        expect(marks.length, 'one marker per opponent').toBe(seats - 1);
        for (const m of marks) {
          const who = `${vp.label} ${seats}-max ${m.player}`;
          expect(m.covered, `${who}: painted over by`).toEqual([]);
          expect(m.inViewport, `${who}: on screen`).toBe(true);
          expect(m.width, `${who}: width`).toBeGreaterThanOrEqual(14);
          expect(m.height, `${who}: height`).toBeGreaterThanOrEqual(14);
          // Rotated -8deg, so its box may dip a pixel or two; never into the plate proper.
          expect(m.bottom, `${who}: sits above its name plate`).toBeLessThanOrEqual(
            m.plateTop + 2.5
          );
        }
      });
