/**
 * THE POST-IT ON THE REAL SEAT'S MARKUP, IN EVERY STATE THAT MATTERS
 * (2026-12-03). Registered by
 * tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts.
 *
 * The seats are the markup the real SeatSlot renders
 * (tests/e2e/support/seatNoteStates.fixture.json, held to the component by
 * tests/unit/seatNoteStatesFixture.test.tsx): the closed hand of two, four,
 * five and six cards, the seat on the clock, the seat that has just raised,
 * folded, all in, away, sitting out, disconnected, the winner with the hand
 * closed and tabled, and three photo-portrait seats. Each is seated round the
 * real ring on a phone and a desktop, six-max and full ring, once as it is and
 * once dimmed by the acting-seat spotlight, with the card side the table
 * would give that chair (`seatCardSide`). For every opponent:
 *
 *  - the post-it is the topmost paint across its whole box: no card back, no
 *    plate, no tag, no badge covers any part of it;
 *  - it reaches the screen at full strength: no opacity below 1 anywhere
 *    above it, and no filter but its own drop shadow (the acting seat's own
 *    brightening is the one filter allowed, since it only lifts);
 *  - it is wholly on screen and touches neither the position badge nor the
 *    status dot;
 *  - every other paint on the seat is exactly as strong, and wears exactly
 *    the same filters, as on the same seat with the post-it taken off.
 *
 * ONE STATE IS READ DIFFERENTLY: a hand tabled at showdown is drawn over the
 * portrait by an owner ruling older than the post-it ("all cards should
 * always be displayed on top of villain avatar, never below them"), so a
 * tabled hand may cover the post-it for the showdown. There the strength and
 * the unchanged-seat checks still hold and the cover check is not made.
 */
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface Harness {
  css: string;
  /** The SeatLab bundle: ring, viewport fit, card side, opponent layout. */
  bundle: string;
  WOLF: string;
}

const VIEWPORTS = [
  { label: 'iPhone 14', width: 390, height: 844 },
  { label: 'iPhone SE', width: 375, height: 667 },
  { label: 'small tablet', width: 600, height: 900 },
  { label: 'desktop', width: 1280, height: 800 },
];

/** States whose tabled hand is allowed over the post-it (see the header). */
const TABLED = ['winnerTabled'];
/** The seat on the clock is lit, not dimmed: it is seated as the acting seat. */
const ACTING = ['facingAction'];

export function registerRealSeatCases(
  _test: typeof test,
  _expect: typeof expect,
  { css, bundle, WOLF }: Harness
) {
  const fixture = JSON.parse(
    readFileSync(resolve(process.cwd(), 'tests/e2e/support/seatNoteStates.fixture.json'), 'utf8')
  ) as Record<string, string>;
  const states = Object.keys(fixture);

  for (const vp of VIEWPORTS)
    for (const seats of [6, 9])
      test(`${vp.label}, ${seats}-max: on the real seat's markup the post-it is never covered and never dimmed, in every state`, async ({
        page,
      }) => {
        test.setTimeout(120_000);
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.setContent(`<!doctype html><html><head>
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <style>${css}</style>
          <style>*,*::before,*::after{animation:none!important;transition:none!important}</style>
          </head><body>
          <div class="table-page table-page--embedded" data-hero="true">
            <div class="table-container"><div class="table-scaler"></div></div>
          </div></body></html>`);
        await page.addScriptTag({ content: bundle });
        const report = await page.evaluate(
          async ({ seats, fixture, WOLF, TABLED, ACTING }) => {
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
            /* What reaches the screen from one element: every opacity from it
               up to the page multiplied, and every filter met on the way,
               innermost first. */
            const paint = (el: Element) => {
              let opacity = 1;
              const filters: string[] = [];
              for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
                const style = getComputedStyle(e);
                opacity *= parseFloat(style.opacity);
                if (style.filter !== 'none') filters.push(style.filter);
              }
              return { opacity: Number(opacity.toFixed(4)), filters };
            };
            /* Every element of the seat that paints, by position in the tree:
               all of them but the seat, the avatar wrap (neither paints
               anything of its own; they only group) and the marker. */
            const others = (seat: Element) =>
              Array.from(seat.querySelectorAll('*')).filter(
                (el) =>
                  !el.matches('.seat__avatar-wrap') &&
                  !el.closest('.seat__note-marker') &&
                  !(el instanceof SVGElement && !(el instanceof SVGSVGElement))
              );
            const label = (el: Element) =>
              String((el as HTMLElement).className?.baseVal ?? el.className).split(' ')[0] ||
              el.tagName.toLowerCase();

            const problems: string[] = [];
            let checked = 0;
            let covered = 0;
            for (const [state, html] of Object.entries(fixture))
              for (const dim of [false, true]) {
                scaler.replaceChildren();
                for (let i = 1; i < seats; i++) {
                  const pos = positions[i];
                  const wrapper = document.createElement('div');
                  wrapper.className = `seat-wrapper${
                    ACTING.includes(state) ? ' seat-wrapper--spot' : dim ? ' seat-wrapper--dim' : ''
                  }${pos.y < 20 ? ' seat-wrapper--cap seat-wrapper--top' : ''}`;
                  wrapper.dataset.seatWrapper = String(i + 1);
                  wrapper.style.left = `${pos.x}%`;
                  wrapper.style.top = `${pos.y}%`;
                  // Where TablePage puts this chair's wager: inboard, on the felt.
                  const bet = Lab.betChipOffsetPx(
                    pos,
                    {
                      w: sr.width,
                      h: sr.height,
                      railBets: vw <= 480,
                      portraitTags: vw <= 768 && window.innerHeight > vw,
                    },
                    Lab.seatPodPx(vw, false, sr.width, { seats, canvasHeightPx: sr.height })
                  );
                  wrapper.style.setProperty('--bet-offset-x', `${bet.x}px`);
                  wrapper.style.setProperty('--bet-offset-y', `${bet.y}px`);
                  wrapper.innerHTML = html;
                  const seat = wrapper.querySelector<HTMLElement>('.seat')!;
                  seat.dataset.player = `P${i + 1}`;
                  // The side the table gives this chair (SeatSlot reads it
                  // from its wrapper in a layout effect; jsdom has none).
                  seat.classList.remove('seat--cards-right', 'seat--cards-left');
                  seat.classList.add(`seat--cards-${Lab.seatCardSide(pos.x, pos.y)}`);
                  for (const img of wrapper.querySelectorAll<HTMLImageElement>(
                    '.seat__avatar-img'
                  )) {
                    img.removeAttribute('srcset');
                    img.loading = 'eager';
                    img.src = WOLF;
                  }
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

                const markers = Array.from(
                  scaler.querySelectorAll<HTMLElement>('.seat__note-marker')
                );
                if (markers.length !== seats - 1)
                  problems.push(`${state}: ${markers.length} post-its for ${seats - 1} opponents`);
                const before = new Map<Element, ReturnType<typeof paint>[]>();
                for (const marker of markers) {
                  checked++;
                  const seat = marker.closest<HTMLElement>('.seat')!;
                  const who = `${state}${dim ? ' (dimmed)' : ''} ${seat.dataset.player} ${
                    seat.classList.contains('seat--cards-left') ? 'cards-left' : 'cards-right'
                  }`;
                  const r = marker.getBoundingClientRect();
                  // 1. Never covered: a 5 by 5 grid over the whole glyph box.
                  if (!TABLED.includes(state)) {
                    const over = new Set<string>();
                    for (let a = 1; a < 6; a++)
                      for (let b = 1; b < 6; b++) {
                        const hit = document.elementFromPoint(
                          r.left + (r.width * a) / 6,
                          r.top + (r.height * b) / 6
                        );
                        if (hit && marker.contains(hit)) continue;
                        /* A wager's resting place is chosen at run time by the
                           table's layout pass (useProtectedCardLayout), which
                           this static seating does not run: the live scene
                           cases hold a wager clear of the post-it instead. */
                        if (hit?.closest('.seat__wager-group')) continue;
                        over.add(hit ? label(hit) : 'offscreen');
                      }
                    if (over.size) {
                      covered++;
                      problems.push(`${who}: covered by ${[...over].join(', ')}`);
                    }
                  }
                  // 2. Full strength.
                  const own = getComputedStyle(marker).filter;
                  const strength = paint(marker);
                  const above = strength.filters.slice(1).join(' ');
                  if (strength.opacity !== 1) problems.push(`${who}: opacity ${strength.opacity}`);
                  if (strength.filters[0] !== own)
                    problems.push(`${who}: lost its own shadow (${strength.filters[0]})`);
                  const lit = ACTING.includes(state) ? 'brightness(1.18) saturate(1.08)' : '';
                  if (above !== '' && above !== lit)
                    problems.push(`${who}: filtered by an ancestor (${above})`);
                  // 3. On screen, in its own corner.
                  if (
                    r.left < 0 ||
                    r.top < 0 ||
                    r.right > window.innerWidth ||
                    r.bottom > window.innerHeight
                  )
                    problems.push(`${who}: off screen`);
                  for (const selector of ['.seat__position-badge', '.seat__status-dot']) {
                    const other = seat.querySelector(selector);
                    if (!other) continue;
                    const o = other.getBoundingClientRect();
                    if (
                      o.width > 0 &&
                      r.left < o.right &&
                      o.left < r.right &&
                      r.top < o.bottom &&
                      o.top < r.bottom
                    )
                      problems.push(`${who}: touches ${selector}`);
                  }
                  before.set(seat, others(seat).map(paint));
                }
                // 4. Take the post-its off: nothing else may change strength.
                for (const marker of markers) marker.remove();
                for (const [seat, noted] of before) {
                  const plain = others(seat).map(paint);
                  const els = others(seat);
                  const who = `${state}${dim ? ' (dimmed)' : ''} ${(seat as HTMLElement).dataset.player}`;
                  if (plain.length !== noted.length) {
                    problems.push(`${who}: the seat lost elements with its post-it`);
                    continue;
                  }
                  const differing = new Set<string>();
                  plain.forEach((p, i) => {
                    if (p.opacity !== noted[i].opacity)
                      differing.add(`${label(els[i])} opacity ${noted[i].opacity} vs ${p.opacity}`);
                    else if (p.filters.join(' ') !== noted[i].filters.join(' '))
                      differing.add(
                        `${label(els[i])} filters "${noted[i].filters.join(' ')}" vs "${p.filters.join(' ')}"`
                      );
                  });
                  if (differing.size)
                    problems.push(`${who}: with a note ${[...differing].slice(0, 4).join('; ')}`);
                }
              }
            /* One line per distinct problem, with the chairs it was seen on:
               a rule that is wrong is wrong on every chair of a side. */
            const grouped = new Map<string, string[]>();
            for (const problem of problems) {
              const match = /^(.*?) (P\d+)( cards-(?:left|right))?: (.*)$/.exec(problem);
              const key = match ? `${match[1]}${match[3] ?? ''}: ${match[4]}` : problem;
              grouped.set(key, [...(grouped.get(key) ?? []), match ? match[2] : '']);
            }
            return {
              problems: [...grouped].map(([key, chairs]) => `${key} [${chairs.join(' ')}]`),
              checked,
              covered,
            };
          },
          { seats, fixture, WOLF, TABLED, ACTING }
        );
        // Every state, as it is and dimmed, on every opponent chair.
        expect(report.checked, 'post-its measured').toBe(states.length * 2 * (seats - 1));
        expect(report.problems.slice(0, 40), `${report.problems.length} problems`).toEqual([]);
      });
}
