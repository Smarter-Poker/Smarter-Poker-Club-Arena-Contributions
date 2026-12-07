/**
 * THE NOTE ON THE FELT, ON A LIVE TABLE OF REAL COMPONENTS (2026-12-03).
 * Registered by tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts.
 *
 * scene.tsx mounts the real SeatSlot ring, the real ActionPanel in the real
 * action bar, the HUD tiles and chat button that share the band above it,
 * and the note surfaces wired the way TablePage wires them. Only the
 * database is a stand-in. These cases hold what a tap does and what it must
 * never do:
 *
 *  - the post-it's button is 44 by 44, named for the player, takes a real
 *    tap, and its box crosses no other control (another seat, the action
 *    buttons, the HUD, the hero's cards); the avatar under it still opens
 *    the player menu, and the post-it's tap never does;
 *  - the preview opens on the tap, shows the colour, tags and first lines,
 *    stays inside the screen and wholly above the action bar, does not close
 *    by itself, closes on the post-it, on Escape and on an outside tap, and
 *    its Edit Note key opens the one app-level editor for that player;
 *  - the strip at the decision appears only against a noted opponent's bet,
 *    covers and moves none of the buttons, the hero's plate and cards or the
 *    HUD, takes no tap, and leaves while the raise panel is open;
 *  - a noted player who sits down is announced once;
 *  - at an anonymous table none of it exists;
 *  - on the live table (wagers placed by the table's own layout pass) no
 *    post-it is covered or dimmed.
 */
import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { buildSeatScene } from './buildScene.mjs';
import type { SeatScene } from './scene';

const ROOT = resolve(process.cwd());
const PUBLIC = resolve(ROOT, 'public');
const ART = resolve(ROOT, 'tests/e2e/fixtures/table-art');
const ORIGIN = 'http://seat-notes.fixture';
const MIME: Record<string, string> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

const NOTES: SeatScene['notes'] = {
  p1: {
    color: 'red',
    text: 'Three-bets light from the blinds.\nFolds to a four-bet unless he has it.\nShowed 72o once after a long tank on the river and typed about it for ten minutes.\nLine five never shows.\nLine six never shows.',
    tags: ['LAG', 'Bluffs', 'Tilts Easy'],
  },
  p2: { text: '\n  Calls down light. Never bluff the river.\nSecond line.', tags: ['Station'] },
  p3: { color: 'green' },
  p4: { color: 'blue', text: 'Solid reg' },
  p5: { color: 'purple', text: 'Limps every button' },
  p6: { color: 'yellow', text: 'Short stack shover' },
  p7: { color: 'orange', text: 'Chases every draw' },
  p8: { text: 'Folds to river bets' },
};

const PHONES = [
  { label: 'iPhone SE', width: 375, height: 667 },
  { label: 'iPhone 15', width: 393, height: 852 },
];
const DESKTOP = { label: 'desktop', width: 1280, height: 800 };

async function mount(page: Page, scene: Partial<SeatScene>, vp: { width: number; height: number }) {
  const bundle = await buildSeatScene(ROOT);
  await page.setViewportSize({ width: vp.width, height: vp.height });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'data:' || url.protocol === 'blob:') return route.continue();
    const art = /\/(?:avatars\/table|buttons\/black)\/([^/]+)$/.exec(url.pathname);
    if (art && existsSync(resolve(ART, art[1])))
      return route.fulfill({ body: readFileSync(resolve(ART, art[1])), contentType: 'image/webp' });
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><head>
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<style>${bundle.css}</style></head><body><div id="root"></div></body></html>`,
      });
    const rel = decodeURIComponent(url.pathname.replace(/^\/hub\/club-arena\//, '/'));
    const file = resolve(PUBLIC, `.${rel}`);
    if (file.startsWith(PUBLIC + '/') && existsSync(file) && statSync(file).isFile())
      return route.fulfill({
        body: readFileSync(file),
        contentType: MIME[extname(file)] ?? 'application/octet-stream',
      });
    return route.fulfill({ status: 404, body: '' });
  });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript((s) => {
    (window as unknown as { __SEAT_SCENE: unknown }).__SEAT_SCENE = s;
    // Every toast ever shown: they leave the DOM after four seconds.
    (window as unknown as { __toasts: string[] }).__toasts = [];
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (node instanceof Element)
            for (const message of [
              ...(node.matches('.toast__message') ? [node] : []),
              ...node.querySelectorAll('.toast__message'),
            ])
              (window as unknown as { __toasts: string[] }).__toasts.push(
                message.textContent ?? ''
              );
    }).observe(document, { childList: true, subtree: true });
  }, scene);
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.addScriptTag({ content: bundle.js });
  await page.locator('.seat').first().waitFor();
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      Array.from(document.images).map((img) => img.decode().catch(() => undefined))
    );
  });
  await settle(page);
  return errors;
}

/**
 * Wait until the scene has stopped moving: every finite animation (a deal, a
 * wager's entrance, a fold) has finished, and the table's layout pass has
 * placed every wager, post-it and card where it will stay for two frames in a
 * row. A fixed sleep was enough in Chromium and not in WebKit, which measured
 * wagers and cards mid-entrance (2026-12-03). Bounded: a scene that never
 * settles fails with that sentence instead of measuring a moving frame.
 */
/** How long portraits may take to receive their size before motion is judged. */
const SETTLE_PORTRAIT_BUDGET_MS = 20_000;

export async function settle(page: Page, budgetMs = 8000) {
  const settled: true | string = await page.evaluate(
    async ([budget, PORTRAIT_BUDGET_MS]) => {
      // A frame, or 50 ms where a background page throttles its frames.
      const frame = () =>
        Promise.race([
          new Promise((r) => requestAnimationFrame(() => r(undefined))),
          new Promise((r) => setTimeout(r, 50)),
        ]);
      const MEASURED =
        '.seat__bet-chips, .seat__wager-group, .seat__note-marker, .seat__card, .seat__info';
      const blockers = new Set<string>();
      const describe = (a: Animation) => {
        const t = a.effect?.getComputedTiming();
        const el = (a.effect as KeyframeEffect | null)?.target as Element | null;
        return `${(a as CSSAnimation).animationName ?? a.constructor.name} on ${
          el?.className ?? '?'
        } (${t?.duration}ms x ${t?.iterations})`;
      };
      /* Only an entrance that moves what is measured holds the measurement: a
       finite animation of at most three seconds on a wager, post-it, card or
       plate (or inside one). A clock or a glow elsewhere on the table does
       not, and in WebKit some never report themselves finished. */
      const finite = () =>
        document.getAnimations().filter((a) => {
          const timing = a.effect?.getComputedTiming();
          const target = (a.effect as KeyframeEffect | null)?.target;
          if (!(target instanceof Element) || !target.closest(MEASURED)) return false;
          const duration = Number(timing?.duration) || 0;
          return (
            a.playState === 'running' &&
            !!timing &&
            timing.iterations !== Infinity &&
            !!timing.iterations &&
            duration <= 3000
          );
        });
      /* A portrait that has loaded but has not been given its size yet. The
       table sizes every opponent's portrait from the art's own painted
       pixels (opponentAvatarLayout `--sp-opponent-art-scale`), which it reads
       after the image arrives, and the portrait's rise then moves the top
       chair (`--sp-art-rise`, `--sp-top-seat-shift`). Until that read lands
       the table is at rest in a place it will not stay: two quiet frames
       there are not a settled scene (WebKit on a loaded runner, 2026-12-05). */
      const unsizedPortraits = () =>
        Array.from(
          document.querySelectorAll<HTMLImageElement>('.seat:not(.seat--hero) .seat__avatar-img')
        ).filter(
          (image) =>
            image.complete &&
            image.naturalWidth > 0 &&
            !image
              .closest<HTMLElement>('.seat__avatar')
              ?.style.getPropertyValue('--sp-opponent-art-scale')
        ).length;
      const snapshot = () =>
        Array.from(document.querySelectorAll(MEASURED), (el) => {
          const r = el.getBoundingClientRect();
          return `${r.left.toFixed(1)},${r.top.toFixed(1)},${r.width.toFixed(1)},${r.height.toFixed(1)},${getComputedStyle(el).opacity}`;
        }).join('|');
      /* Portrait sizing is its own wait, not part of the motion budget. Each
       opponent's art is read pixel by pixel once (opponentAvatarLayout alpha);
       on a loaded WebKit runner eight reads outlasted the whole 8 s motion
       budget (CI, 2026-12-06: unsizedPortraits 5 and 8, nothing else moving),
       which failed a scene that was correct, only slow. A portrait that never
       gets its size still fails, and says so. */
      const portraitDeadline = performance.now() + PORTRAIT_BUDGET_MS;
      while (unsizedPortraits() && performance.now() < portraitDeadline) await frame();
      if (unsizedPortraits())
        return JSON.stringify({
          portraitsNeverSized: unsizedPortraits(),
          withinMs: PORTRAIT_BUDGET_MS,
        });
      const deadline = performance.now() + budget;
      let last = '';
      let quiet = 0;
      while (performance.now() < deadline) {
        const running = finite();
        for (const a of running) blockers.add(describe(a));
        if (running.length) await new Promise((r) => setTimeout(r, 50));
        await frame();
        await frame();
        const now = snapshot();
        quiet = now === last && !finite().length && !unsizedPortraits() ? quiet + 1 : 0;
        last = now;
        if (quiet >= 2) return true;
      }
      const moving = [...finite().map(describe), ...[...blockers].map((b) => `seen: ${b}`)];
      const prev = last.split('|');
      const cur = snapshot().split('|');
      const els = Array.from(document.querySelectorAll(MEASURED));
      const shifted = cur
        .map((v, i) => (v !== prev[i] ? `${els[i]?.className}: ${prev[i]} -> ${v}` : ''))
        .filter(Boolean)
        .slice(0, 6);
      return JSON.stringify({
        moving: moving.slice(0, 6),
        shifted,
        unsizedPortraits: unsizedPortraits(),
      });
    },
    [budgetMs, SETTLE_PORTRAIT_BUDGET_MS] as const
  );
  expect(settled, `the scene stopped moving within ${budgetMs} ms`).toBe(true);
}

const rerender = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new CustomEvent('seat-scene:render')));
const noteButton = (page: Page, seat: number) =>
  page.locator(`[data-seat-num="${seat}"] .seat__note-open`);
const preview = (page: Page) => page.getByTestId('seat-note-preview');
const avatarClicks = (page: Page) =>
  page.evaluate(() => (window as unknown as { __avatarClicks?: number[] }).__avatarClicks ?? []);

/** A point inside the button that the button itself answers at. */
async function tapPoint(page: Page, seat: number) {
  const point = await noteButton(page, seat).evaluate((button) => {
    const r = button.getBoundingClientRect();
    const order = [0.5, 0.35, 0.65, 0.2, 0.8];
    for (const fy of order)
      for (const fx of order) {
        const x = r.left + r.width * fx;
        const y = r.top + r.height * fy;
        if (document.elementFromPoint(x, y) === button) return { x, y };
      }
    return null;
  });
  expect(point, `seat ${seat}: nowhere on the post-it button takes a tap`).not.toBeNull();
  return point!;
}
async function tapNote(page: Page, seat: number) {
  const point = await tapPoint(page, seat);
  await page.mouse.click(point.x, point.y);
}

export function registerSeatNoteSceneCases(_test: typeof test, _expect: typeof expect) {
  for (const vp of [...PHONES, DESKTOP])
    for (const seats of [6, 9] as const)
      test(`${vp.label}, ${seats}-max: the post-it button is a 44px target that steals no tap, and the live table never covers or dims a post-it`, async ({
        page,
      }) => {
        test.setTimeout(60_000);
        const errors = await mount(
          page,
          // The raiser is all in: the puck and the wager rest on the felt.
          {
            seats,
            action: 'facing',
            notes: NOTES,
            heroCards: 6,
            aggressorAllIn: true,
            dim: true,
          },
          vp
        );
        const read = await page.evaluate(() => {
          const controls = Array.from(
            document.querySelectorAll<HTMLElement>(
              'button, [role="button"], a[href], input, select, textarea, .seat__cards--hero .seat__card'
            )
          );
          return Array.from(document.querySelectorAll<HTMLElement>('.seat__note-open')).map(
            (button) => {
              const seat = button.closest<HTMLElement>('.seat')!;
              const marker = button.closest<HTMLElement>('.seat__note-marker')!;
              const r = button.getBoundingClientRect();
              const N = 11;
              let mine = 0;
              const strangers = new Set<string>();
              const others: Record<string, number> = {};
              for (let i = 0; i < N; i++)
                for (let j = 0; j < N; j++) {
                  const hit = document.elementFromPoint(
                    r.left + (r.width * (i + 0.5)) / N,
                    r.top + (r.height * (j + 0.5)) / N
                  );
                  if (hit === button) mine++;
                  else
                    others[String(hit?.className ?? 'offscreen').split(' ')[0]] =
                      (others[String(hit?.className ?? 'offscreen').split(' ')[0]] ?? 0) + 1;
                  if (hit !== button && hit && !seat.contains(hit)) {
                    // Felt and layout boxes take no tap; a control would.
                    const control = hit.closest(
                      'button, [role="button"], a[href], input, select, textarea, .seat__card'
                    );
                    if (control) strangers.add(String(control.className).split(' ')[0]);
                  }
                }
              const crosses = controls
                .filter((el) => el !== button && !seat.contains(el))
                .filter((el) => {
                  const o = el.getBoundingClientRect();
                  return (
                    o.width > 0 &&
                    r.left < o.right &&
                    o.left < r.right &&
                    r.top < o.bottom &&
                    o.top < r.bottom
                  );
                })
                .map((el) => String(el.className).split(' ')[0]);
              // The avatar keeps a place to tap: how much of its art answers.
              const avatar = seat.querySelector<HTMLElement>('.seat__avatar[role="button"]')!;
              const a = (
                avatar.querySelector('.seat__avatar-img') ?? avatar
              ).getBoundingClientRect();
              let avatarPoints = 0;
              for (let i = 0; i < N; i++)
                for (let j = 0; j < N; j++) {
                  const hit = document.elementFromPoint(
                    a.left + (a.width * (i + 0.5)) / N,
                    a.top + (a.height * (j + 0.5)) / N
                  );
                  if (hit && avatar.contains(hit)) avatarPoints++;
                }
              // The glyph: covered by nothing, dimmed by nothing.
              const g = marker.getBoundingClientRect();
              const over = new Set<string>();
              for (let p = 1; p < 6; p++)
                for (let q = 1; q < 6; q++) {
                  const hit = document.elementFromPoint(
                    g.left + (g.width * p) / 6,
                    g.top + (g.height * q) / 6
                  );
                  if (!hit || !marker.contains(hit))
                    over.add(hit ? String(hit.className).split(' ')[0] : 'offscreen');
                }
              let opacity = 1;
              const filters: string[] = [];
              for (
                let e: Element | null = marker.parentElement;
                e && e !== document.body;
                e = e.parentElement
              ) {
                const style = getComputedStyle(e);
                opacity *= parseFloat(style.opacity);
                if (style.filter !== 'none') filters.push(style.filter);
              }
              return {
                seat: seat.dataset.seatNum,
                name: button.getAttribute('aria-label'),
                side: [button.clientWidth, button.clientHeight],
                mine,
                strangers: [...strangers],
                others,
                crosses,
                avatarPoints,
                over: [...over],
                opacity: Number(opacity.toFixed(4)),
                filters,
                status: seat.className,
              };
            }
          );
        });
        expect(read.length, 'one button per noted opponent').toBe(seats - 1);
        for (const b of read) {
          const who = `${vp.label} ${seats}-max seat ${b.seat}`;
          expect(b.name, who).toMatch(/^Open Your Note On \S/);
          expect(b.side, `${who}: 44 by 44`).toEqual([44, 44]);
          // Of the 121 points across its (turned) 50px box, the button
          // answers at 50 or more (a little over 32 by 32): what the name
          // plate, the box's corners and a wager resting beside the seat leave.
          expect(
            b.mine,
            `${who}: tappable share (answered instead: ${JSON.stringify(b.others)})`
          ).toBeGreaterThanOrEqual(50);
          expect(b.strangers, `${who}: takes a tap meant for another control`).toEqual([]);
          expect(b.crosses, `${who}: its box crosses another control`).toEqual([]);
          expect(b.avatarPoints, `${who}: the avatar keeps a place to tap`).toBeGreaterThanOrEqual(
            10
          );
          expect(b.over, `${who}: the post-it is covered`).toEqual([]);
          expect(b.opacity, `${who}: the post-it is dimmed`).toBe(1);
          expect(b.filters, `${who}: the post-it is filtered`).toEqual([]);
        }
        // The all-in aggressor's seat was among them, wager on the felt.
        expect(read.some((b) => b.status.includes('seat--all_in'))).toBe(true);

        // A real tap on every post-it opens that player's preview and never
        // the player menu; the same tap again closes it.
        for (const b of read) {
          const seat = Number(b.seat);
          await tapNote(page, seat);
          await expect(preview(page)).toHaveAttribute(
            'aria-label',
            b.name!.replace('Open Your Note On', 'Your Note On')
          );
          await expect(noteButton(page, seat)).toHaveAttribute('aria-expanded', 'true');
          await page.keyboard.press('Escape');
          await expect(preview(page)).toHaveCount(0);
        }
        expect(await avatarClicks(page), 'a post-it tap opened the player menu').toEqual([]);
        // The avatar itself still opens the menu for its own seat.
        await page.locator('[data-seat-num="2"] .seat__avatar[role="button"]').press('Enter');
        expect(await avatarClicks(page)).toEqual([2]);
        expect(errors).toEqual([]);
      });

  /* THE POST-IT IS NEVER UNDER A WAGER (2026-12-03). Off the portrait phone
     no wager solver runs: a wager rests where the seat geometry puts it, and
     on a desktop full ring the mid-side chairs (3 and 8) rest it on the
     inboard shoulder the post-it stands on. An all-in puck there covered 9 to
     15 of the post-it's 25 sample points at 1024, 1280 and 1440 wide. The
     table's layout pass now slides such a wager clear
     (useProtectedCardLayout `clearWagersOfNoteMarkers`). Every chair is put
     all in here, one at a time; a seat with no post-it, and a wager that was
     already clear, must rest exactly where the geometry put it.
     (A phone held sideways is not seated here: at 844 by 390 the hero's own
     seat is drawn over chair 2, post-it and all, with or without a wager.) */
  for (const vp of [
    { label: 'small desktop', width: 1024, height: 768 },
    DESKTOP,
    { label: 'wide desktop', width: 1440, height: 900 },
  ])
    for (const seats of [6, 9] as const)
      test(`${vp.label}, ${seats}-max: an all-in wager never rests over the post-it, on any chair`, async ({
        page,
      }) => {
        test.setTimeout(180_000);
        const measure = (chair: number) =>
          page.evaluate((seatNumber) => {
            const seat = document.querySelector<HTMLElement>(`[data-seat-num="${seatNumber}"]`)!;
            const marker = seat.querySelector<HTMLElement>('.seat__note-marker');
            const group = seat.querySelector<HTMLElement>('.seat__wager-group')!;
            const wager =
              getComputedStyle(group).display !== 'contents'
                ? group
                : seat.querySelector<HTMLElement>('.seat__bet-chips')!;
            const w = wager.getBoundingClientRect();
            let covered = 0;
            const under = new Set<string>();
            let markerBox: number[] = [];
            if (marker) {
              const g = marker.getBoundingClientRect();
              markerBox = [g.left, g.top, g.width, g.height].map((n) => Math.round(n * 10) / 10);
              for (let p = 1; p < 6; p++)
                for (let q = 1; q < 6; q++) {
                  const hit = document.elementFromPoint(
                    g.left + (g.width * p) / 6,
                    g.top + (g.height * q) / 6
                  );
                  if (!hit || !marker.contains(hit)) {
                    covered++;
                    under.add(hit ? String(hit.className).split(' ')[0] : 'offscreen');
                  }
                }
            }
            const others = Array.from(
              document.querySelectorAll(
                '.seat__info, .seat__position-badge, .seat__action, .seat__cards .seat__card'
              )
            ).filter((el) => {
              const o = el.getBoundingClientRect();
              return (
                o.width > 0 &&
                w.left < o.right &&
                o.left < w.right &&
                w.top < o.bottom &&
                o.top < w.bottom
              );
            }).length;
            return {
              covered,
              under: [...under],
              markerBox,
              allMarkers: Array.from(document.querySelectorAll('.seat__note-marker'), (m) => {
                const r = m.getBoundingClientRect();
                return [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 10) / 10);
              }),
              allIn: seat.classList.contains('seat--all_in'),
              puck: !!seat.querySelector('.seat__allin-puck'),
              box: [w.left, w.top, w.width, w.height].map((n) => Math.round(n * 10) / 10),
              slid: wager.style.getPropertyValue('--bet-offset-x') !== '',
              others,
            };
          }, chair);
        let slides = 0;
        for (let aggressor = 1; aggressor < seats; aggressor++) {
          const chair = aggressor + 1;
          const who = `${vp.label} ${seats}-max chair ${chair}`;
          // The same shove with no note on anybody: where the geometry rests it.
          await page.unrouteAll({ behavior: 'ignoreErrors' });
          await mount(
            page,
            { seats, action: 'facing', notes: {}, aggressorAllIn: true, aggressor },
            vp
          );
          const plain = await measure(chair);
          expect(plain.allIn && plain.puck, `${who}: the scene put the chair all in`).toBe(true);
          expect(plain.slid, `${who}: a wager moved on a seat with no post-it`).toBe(false);

          await page.unrouteAll({ behavior: 'ignoreErrors' });
          await mount(
            page,
            { seats, action: 'facing', notes: NOTES, aggressorAllIn: true, aggressor },
            vp
          );
          const noted = await measure(chair);
          expect(
            noted.covered,
            `${who}: sample points of the post-it under the wager (${noted.under.join(', ')}; post-it ${noted.markerBox}, wager ${noted.box}, slid ${noted.slid}, plain ${plain.box})`
          ).toBe(0);
          if (noted.slid) {
            slides++;
            // It made room without landing on a plate, a tag or a card.
            expect(noted.others, `${who}: the slid wager rests on another box`).toBeLessThanOrEqual(
              plain.others
            );
            expect(noted.box.slice(2), `${who}: the wager changed size`).toEqual(
              plain.box.slice(2)
            );
          } else if (noted.box.join() !== plain.box.join()) {
            /* The table's own allocator counts every post-it as an obstacle,
               so it may rest a wager elsewhere before the slide is needed
               (WebKit, 1024px six-max top chair, 2026-12-03). That is allowed
               only to make room for a post-it: where it rested without the
               notes it would have touched one. Same size, on nothing new. */
            const [x, y, w, h] = plain.box;
            const touched = noted.allMarkers.filter(
              ([mx, my, mw, mh]) =>
                x < mx + mw + 3 && x + w > mx - 3 && y < my + mh + 3 && y + h > my - 3
            );
            expect(
              touched.length,
              `${who}: a clear wager moved (plain ${plain.box}, noted ${noted.box}, post-its ${JSON.stringify(noted.allMarkers)})`
            ).toBeGreaterThan(0);
            expect(noted.box.slice(2), `${who}: the wager changed size`).toEqual(
              plain.box.slice(2)
            );
            expect(
              noted.others,
              `${who}: the moved wager rests on another box`
            ).toBeLessThanOrEqual(plain.others);
          }
        }
        // The full-ring desktop is where the old layout failed (chairs 3 and 8).
        if (seats === 9 && vp.width >= 1024)
          expect(slides, 'the mid-side chairs needed the slide').toBeGreaterThanOrEqual(2);
      });

  for (const vp of [...PHONES, DESKTOP])
    test(`${vp.label}: the note preview opens on the post-it, stays where it is put, and never covers the action bar`, async ({
      page,
    }) => {
      test.setTimeout(60_000);
      const errors = await mount(
        page,
        { seats: 6, action: 'facing', notes: NOTES, heroCards: 6 },
        vp
      );
      const box = () =>
        page.evaluate(() => {
          const rect = (el: Element) => {
            const r = el.getBoundingClientRect();
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
          };
          const card = document.querySelector('[data-testid="seat-note-preview"]')!;
          return {
            card: rect(card),
            bar: rect(document.querySelector('.action-panel-wrapper')!),
            buttons: Array.from(document.querySelectorAll('.action-panel button'))
              .map(rect)
              .filter((r) => r.right > r.left),
            hero: Array.from(
              document.querySelectorAll(
                '.seat-wrapper--hero .seat__info, .seat-wrapper--hero .seat__cards--hero .seat__card'
              )
            ).map(rect),
            vw: window.innerWidth,
            position: getComputedStyle(card).position,
          };
        });
      const crosses = (
        a: { left: number; top: number; right: number; bottom: number },
        b: typeof a
      ) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

      for (const seat of [2, 3, 4, 5, 6]) {
        await tapNote(page, seat);
        await expect(preview(page)).toBeVisible();
        const m = await box();
        const who = `${vp.label} seat ${seat}`;
        expect(m.card.left, `${who}: inside the screen`).toBeGreaterThanOrEqual(8 - 0.5);
        expect(m.card.right, `${who}: inside the screen`).toBeLessThanOrEqual(m.vw - 8 + 0.5);
        expect(m.card.top, `${who}: inside the screen`).toBeGreaterThanOrEqual(0);
        expect(m.card.right - m.card.left, `${who}: fits a phone`).toBeLessThanOrEqual(296.5);
        expect(m.card.bottom, `${who}: wholly above the action bar`).toBeLessThanOrEqual(
          m.bar.top - 8 + 0.5
        );
        expect(m.buttons.length).toBeGreaterThanOrEqual(3);
        for (const button of m.buttons)
          expect(crosses(m.card, button), `${who}: covers an action button`).toBe(false);
        // Kept off the hero's own plate and cards wherever a side is free.
        for (const part of m.hero)
          expect(crosses(m.card, part), `${who}: covers the hero's seat`).toBe(false);
        await tapNote(page, seat);
        await expect(preview(page)).toHaveCount(0);
      }

      // What it shows: the colour, the tags, the first lines, clamped.
      await tapNote(page, 2);
      await expect(preview(page).locator('.seat-note-preview__name')).toHaveText('draw888');
      await expect(preview(page).locator('.seat-note-glyph')).toHaveClass(/seat__note-marker--red/);
      await expect(preview(page).locator('.seat-note-preview__tag')).toHaveText([
        'LAG',
        'Bluffs',
        'Tilts Easy',
      ]);
      await expect(preview(page).getByTestId('seat-note-preview-text')).toContainText(
        'Three-bets light from the blinds.'
      );
      const text = await preview(page)
        .getByTestId('seat-note-preview-text')
        .evaluate((el) => ({
          lines: Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)),
          clipped: el.scrollHeight > el.clientHeight + 1,
        }));
      expect(text.lines, 'four lines at most').toBeLessThanOrEqual(4);
      expect(text.clipped, 'a long note is clamped, not printed whole').toBe(true);
      // #SmarterDesign: the painted chrome case and a lit chrome key.
      const dress = await preview(page).evaluate((card) => ({
        frame: getComputedStyle(card).borderImageSource,
        key: getComputedStyle(card.querySelector('.seat-note-preview__edit')!).borderImageSource,
        keyHeight: card.querySelector('.seat-note-preview__edit')!.getBoundingClientRect().height,
        close: card.querySelector('.seat-note-preview__close')!.getBoundingClientRect(),
      }));
      expect(dress.frame).toContain('smarterdesign-v1/chrome-case.webp');
      expect(dress.key).toContain('smarterdesign-v1/chrome-active.webp');
      expect(dress.keyHeight).toBeGreaterThanOrEqual(44);
      expect(dress.close.width).toBeGreaterThanOrEqual(44);
      expect(dress.close.height).toBeGreaterThanOrEqual(44);

      // It never closes itself: the table re-renders, time passes, it stays.
      const placed = (await box()).card;
      for (let i = 0; i < 5; i++) await rerender(page);
      await page.waitForTimeout(2500);
      await expect(preview(page)).toBeVisible();
      expect((await box()).card).toEqual(placed);

      // A tap on another post-it moves it there; a tap outside closes it.
      await tapNote(page, 5);
      await expect(preview(page)).toHaveAttribute('aria-label', 'Your Note On CHIMania');
      await expect(preview(page)).toHaveCount(1);
      // A point on the felt that is neither the card nor a control.
      const outside = await page.evaluate(() => {
        const card = document.querySelector('[data-testid="seat-note-preview"]')!;
        for (let y = 20; y < window.innerHeight - 140; y += 12)
          for (let x = 20; x < window.innerWidth - 20; x += 12) {
            const hit = document.elementFromPoint(x, y);
            if (hit && !card.contains(hit) && !hit.closest('button, [role="button"], .seat'))
              return { x, y };
          }
        return null;
      });
      expect(outside).not.toBeNull();
      await page.mouse.click(outside!.x, outside!.y);
      await expect(preview(page)).toHaveCount(0);

      // The keyboard: Tab reaches the post-it, the ring shows, Enter opens,
      // Escape closes and gives the focus back, Space opens again.
      let reached = false;
      for (let i = 0; i < 40 && !reached; i++) {
        await page.keyboard.press('Tab');
        reached = await page.evaluate(
          () => document.activeElement?.classList.contains('seat__note-open') ?? false
        );
      }
      expect(reached, 'Tab never reached a post-it').toBe(true);
      const ring = await page.evaluate(() => {
        const el = document.activeElement!;
        const after = getComputedStyle(el, '::after');
        return {
          visible: el.matches(':focus-visible'),
          style: after.outlineStyle,
          width: after.outlineWidth,
        };
      });
      expect(ring).toEqual({ visible: true, style: 'solid', width: '2px' });
      const focusedSeat = await page.evaluate(() =>
        Number(document.activeElement!.closest<HTMLElement>('.seat')!.dataset.seatNum)
      );
      await page.keyboard.press('Enter');
      await expect(preview(page)).toBeVisible();
      await expect(preview(page)).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(preview(page)).toHaveCount(0);
      await expect(noteButton(page, focusedSeat)).toBeFocused();
      await page.keyboard.press('Space');
      await expect(preview(page)).toBeVisible();
      // Neither key reached the hero's action buttons.
      expect(
        await page.evaluate(() => (window as unknown as { __actions?: string[] }).__actions ?? [])
      ).toEqual([]);

      // Edit Note hands over to the one app-level editor, for that player.
      const name = await noteButton(page, focusedSeat).getAttribute('aria-label');
      await preview(page).getByTestId('seat-note-preview-edit').click();
      await expect(preview(page)).toHaveCount(0);
      const target = await page.evaluate(
        () =>
          (
            window as unknown as {
              __noteDialog: { getState: () => { target: Record<string, unknown> | null } };
            }
          ).__noteDialog.getState().target
      );
      expect(target).toMatchObject({
        targetUserId: `p${focusedSeat - 1}`,
        targetName: name!.replace('Open Your Note On ', ''),
      });
      expect(await avatarClicks(page)).toEqual([]);
      expect(errors).toEqual([]);
    });

  test('a note that cannot be read prints no note text, and a colour-only note says so', async ({
    page,
  }) => {
    await mount(page, { seats: 6, action: 'active', notes: NOTES, failRead: true }, PHONES[0]);
    await tapNote(page, 2);
    await expect(preview(page)).toHaveAttribute('data-note-read', 'failed');
    await expect(preview(page).getByTestId('seat-note-preview-text')).toHaveCount(0);
    await expect(preview(page).locator('.seat-note-preview__tag')).toHaveCount(0);
    await expect(preview(page)).toContainText('This Note Could Not Be Read Right Now');
    await expect(preview(page)).not.toContainText('Three-bets');
    await page.keyboard.press('Escape');

    await page.evaluate(() => {
      (window as unknown as { __SEAT_SCENE: { failRead: boolean } }).__SEAT_SCENE.failRead = false;
    });
    await tapNote(page, 4);
    await expect(preview(page)).toHaveAttribute('data-note-read', 'ready');
    await expect(preview(page)).toContainText('No Text On This Note Yet');
    await expect(preview(page).locator('.seat-note-glyph')).toHaveClass(/seat__note-marker--green/);
  });

  for (const vp of [{ label: 'iPhone 5', width: 320, height: 568 }, ...PHONES, DESKTOP])
    for (const heroCards of [2, 6])
      test(`${vp.label}, ${heroCards} hole cards: the note at the decision covers and moves nothing`, async ({
        page,
      }) => {
        test.setTimeout(60_000);
        const rects = () =>
          page.evaluate(() => {
            const all = (selector: string) =>
              Array.from(document.querySelectorAll(selector))
                .map((el) => {
                  const r = el.getBoundingClientRect();
                  return [r.left, r.top, r.right, r.bottom].map((n) => Math.round(n * 10) / 10);
                })
                .filter((r) => r[2] > r[0] && r[3] > r[1]);
            return {
              strip: all('[data-testid="decision-note-strip"]'),
              buttons: all('.action-panel button'),
              bar: all('.action-panel-wrapper'),
              plate: all('.seat-wrapper--hero .seat__info'),
              heroCards: all('.seat-wrapper--hero .seat__cards--hero .seat__card'),
              strength: all('.seat-wrapper--hero .seat__strength'),
              hud: all('.hud-bl-row > *'),
              chat: all('.chat-collapsed'),
            };
          });
        // The same decision against the same raiser, with no note on him.
        await mount(page, { seats: 6, action: 'facing', notes: {}, heroCards }, vp);
        const without = await rects();
        expect(without.strip).toEqual([]);
        await page.unrouteAll({ behavior: 'ignoreErrors' });

        const errors = await mount(
          page,
          { seats: 6, action: 'facing', notes: NOTES, heroCards },
          vp
        );
        const strip = page.getByTestId('decision-note-strip');
        await expect(strip).toBeVisible();
        // The raiser (chair 3) and the first line with any text on it.
        await expect(strip.locator('.decision-note-strip__who')).toHaveText('Maximilian_Alexander');
        await expect(strip.locator('.decision-note-strip__line')).toHaveText(
          'Calls down light. Never bluff the river.'
        );
        await expect(strip).toHaveAttribute(
          'aria-label',
          'Your Note On Maximilian_Alexander: Calls down light. Never bluff the river.'
        );
        const withNote = await rects();
        const [s] = withNote.strip;
        expect(await strip.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
        expect(s[0], 'inside the screen').toBeGreaterThanOrEqual(0);
        expect(s[2], 'inside the screen').toBeLessThanOrEqual(vp.width);
        expect(s[3], 'above the action bar').toBeLessThanOrEqual(withNote.bar[0][1]);
        const crosses = (b: number[]) => s[0] < b[2] && b[0] < s[2] && s[1] < b[3] && b[1] < s[3];
        for (const [what, boxes] of Object.entries(withNote))
          if (what !== 'strip' && what !== 'bar')
            for (const b of boxes) expect(crosses(b), `the strip covers ${what}`).toBe(false);
        expect(withNote.buttons.length).toBeGreaterThanOrEqual(3);
        expect(withNote.plate.length).toBe(1);
        expect(withNote.heroCards.length).toBe(heroCards);
        expect(withNote.hud.length).toBeGreaterThanOrEqual(2);
        // Nothing moved or changed size because the strip is there.
        for (const what of ['buttons', 'bar', 'plate', 'heroCards', 'strength', 'hud'] as const)
          expect(withNote[what], `${what} moved`).toEqual(without[what]);

        // A tap where the strip is goes to what is under it, never the strip.
        const under = await page.evaluate(
          ([x, y]) => document.elementFromPoint(x, y)?.closest('.decision-note-strip') ?? null,
          [(s[0] + s[2]) / 2, (s[1] + s[3]) / 2]
        );
        expect(under).toBeNull();

        // The raise panel grows up through the band: the strip leaves, and
        // comes back with the buttons.
        await page.getByRole('button', { name: 'Open Raise Panel' }).click();
        await expect(page.locator('.raise-confirm')).toBeVisible();
        await expect(strip).toHaveCount(0);
        expect(errors).toEqual([]);
      });

  test('the note at the decision is for a bet from a noted opponent, and only that', async ({
    page,
  }) => {
    const strip = page.getByTestId('decision-note-strip');
    // No bet to face.
    await mount(page, { seats: 6, action: 'active', notes: NOTES }, PHONES[1]);
    await expect(page.locator('.action-panel button').first()).toBeVisible();
    await expect(strip).toHaveCount(0);
    // A bet from an opponent with no note.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await mount(page, { seats: 6, action: 'facing', notes: { p1: NOTES.p1 } }, PHONES[1]);
    await expect(page.locator('.action-panel button').first()).toBeVisible();
    await expect(strip).toHaveCount(0);
    // A noted raiser whose note has a colour and no words.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await mount(page, { seats: 6, action: 'facing', notes: NOTES, aggressor: 3 }, PHONES[1]);
    await expect(page.locator('.action-panel button').first()).toBeVisible();
    await expect(strip).toHaveCount(0);
    // A read that fails prints nothing.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await mount(page, { seats: 6, action: 'facing', notes: NOTES, failRead: true }, PHONES[1]);
    await expect(page.locator('.action-panel button').first()).toBeVisible();
    await page.waitForTimeout(300);
    await expect(strip).toHaveCount(0);
    // The action is not on the hero.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await mount(page, { seats: 6, action: 'waiting', notes: NOTES }, PHONES[1]);
    await expect(strip).toHaveCount(0);
  });

  test('at an anonymous table there is no post-it, no button, no preview and no strip', async ({
    page,
  }) => {
    await mount(
      page,
      { seats: 6, action: 'facing', notes: NOTES, anonymous: true, empty: [4] },
      PHONES[1]
    );
    await expect(page.locator('.action-panel button').first()).toBeVisible();
    await expect(page.locator('.seat__note-marker')).toHaveCount(0);
    await expect(page.locator('.seat__note-open')).toHaveCount(0);
    await expect(page.getByTestId('decision-note-strip')).toHaveCount(0);
    await expect(preview(page)).toHaveCount(0);
    // A noted player sitting down is not announced either.
    await page.evaluate(() =>
      document.dispatchEvent(new CustomEvent('seat-scene:sit', { detail: 4 }))
    );
    await expect(page.locator('[data-seat-num="5"] .seat__name')).toBeVisible();
    await page.waitForTimeout(300);
    expect(
      await page.evaluate(() => (window as unknown as { __toasts: string[] }).__toasts)
    ).toEqual([]);
  });

  test('a noted player who sits down is announced once, and the players already seated never are', async ({
    page,
  }) => {
    await mount(
      page,
      { seats: 6, action: 'waiting', notes: { p1: NOTES.p1, p4: NOTES.p4 }, empty: [4, 3] },
      PHONES[1]
    );
    const toasts = () =>
      page.evaluate(() => (window as unknown as { __toasts: string[] }).__toasts);
    const fire = (name: string, detail: number) =>
      page.evaluate(
        ([n, d]) => document.dispatchEvent(new CustomEvent(n as string, { detail: d })),
        [name, detail] as const
      );
    // draw888 (noted) was seated when the table opened: the post-it says so.
    for (let i = 0; i < 3; i++) await rerender(page);
    expect(await toasts()).toEqual([]);
    // A player with no note sits down.
    await fire('seat-scene:sit', 3);
    await expect(page.locator('[data-seat-num="4"] .seat__name')).toBeVisible();
    expect(await toasts()).toEqual([]);
    // The noted one sits down.
    await fire('seat-scene:sit', 4);
    await expect(page.locator('.toast__message')).toHaveText(
      'CHIMania Sat Down. You Have A Note On This Player.'
    );
    for (let i = 0; i < 4; i++) await rerender(page);
    // Stands up and sits back down in the same session: not said twice.
    await fire('seat-scene:stand', 4);
    await expect(page.locator('[data-seat-num="5"] .seat__name')).toHaveCount(0);
    await fire('seat-scene:sit', 4);
    await expect(page.locator('[data-seat-num="5"] .seat__name')).toBeVisible();
    await page.waitForTimeout(300);
    expect(await toasts()).toEqual(['CHIMania Sat Down. You Have A Note On This Player.']);
  });
}
