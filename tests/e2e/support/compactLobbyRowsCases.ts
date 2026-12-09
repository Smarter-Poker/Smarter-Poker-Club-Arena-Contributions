import { expect, test } from '@playwright/test';
import { build as buildFixture } from 'esbuild';
import { readFileSync } from 'node:fs';

export function registerCompactLobbyRowsCases() {
  test('premium cash Details is contained by its own row and favorites remain separate', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 393, height: 812 });
    await page.setContent(
      `<meta name="viewport" content="width=device-width,initial-scale=1"><main class="club-home"><nav class="lobby-sticky-filters" aria-label="Quick Lobby Filters" hidden><button>Browse Game Types</button></nav><div class="lobby-table-wrap"><table class="compact-lobby has-premium-chassis"><tbody>${['first', 'second', 'third'].map((id) => `<tr data-game-heading="${id}" data-kind="cash"><td><span class="lt-tournament-heading"><span class="lt-tournament-icon">Cash Game</span></span></td></tr><tr data-id="${id}" data-kind="cash"><td><button class="lt-fav" aria-label="Favorite ${id}" onclick="document.body.dataset.favorite='${id}'">Star</button><button class="compact-lobby__open" aria-label="Details: ${id}" onclick="document.body.dataset.details='${id}'"><span class="premium-cash-style">Classic</span></button></td><td data-label="Stakes">1/2</td><td>6</td><td>Running</td></tr>`).join('')}</tbody></table></div></main>`
    );
    await page.addStyleTag({
      content: [
        'LobbyTable.css',
        'CompactLobbyRows.css',
        'PremiumMttRows.css',
        'StickyLobbyFilters.css',
      ]
        .map((name) => readFileSync('src/components/lobby/' + name, 'utf8'))
        .join('\n'),
    });
    const details = page.getByRole('button', { name: 'Details: third', exact: true });
    // Scrolling past the main controls reveals this rail between measuring a
    // tap and dispatching it. The same screen point must still open this game.
    const point = await details.evaluate((button) => {
      const box = button.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    });
    await page
      .locator('.lobby-sticky-filters')
      .evaluate((element) => element.removeAttribute('hidden'));
    await expect(page.getByRole('button', { name: 'Browse Game Types' })).toBeVisible();
    await page.mouse.click(point.x, point.y);
    await expect(page.locator('body')).toHaveAttribute('data-details', 'third', { timeout: 1000 });
    const geometry = await details.evaluate((button) => {
      const row = button.closest('tr')!.getBoundingClientRect();
      const hit = button.getBoundingClientRect();
      return {
        width: hit.width,
        rowWidth: row.width,
        top: hit.top - row.top,
        bottom: hit.bottom - row.bottom,
      };
    });
    expect(geometry.width).toBeCloseTo(geometry.rowWidth, 0);
    expect(Math.abs(geometry.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry.bottom)).toBeLessThanOrEqual(1);
    const scroll = page.locator('.lobby-table-wrap');
    await scroll.evaluate((element) => {
      element.style.maxHeight = '160px';
      element.style.overflowY = 'auto';
    });
    for (const id of ['third', 'second', 'first']) {
      const entry = page.getByRole('button', { name: 'Details: ' + id, exact: true });
      await entry.click();
      await expect(page.locator('body')).toHaveAttribute('data-details', id);
      await page.locator('body').evaluate((element) => element.removeAttribute('data-details'));
      await entry.locator('.premium-cash-style').click();
      await expect(page.locator('body')).toHaveAttribute('data-details', id);
    }
    await details.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('body')).toHaveAttribute('data-details', 'third');
    await page.getByRole('button', { name: 'Favorite third', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-favorite', 'third');
  });
  test('premium MTT Details and its separate countdown both receive clicks', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.setContent(
      `<main class="club-home"><div class="lobby-table-wrap"><table class="compact-lobby has-premium-chassis"><tbody><tr data-id="fixture" data-kind="mtt"><td><button class="compact-lobby__open" aria-label="Details: Tournament" onclick="document.body.dataset.details='opened'">Tournament</button><span class="lt-name__meta"><button class="premium-lobby-start-toggle" onclick="document.body.dataset.clock='toggled'"><strong class="premium-lobby-clock__value">6:23:24</strong></button></span></td><td>10</td><td>20</td><td>Running</td></tr></tbody></table></div></main>`
    );
    await page.addStyleTag({
      content: readFileSync('src/components/lobby/PremiumMttRows.css', 'utf8'),
    });
    const crop = await page.locator('tr[data-id="fixture"]').evaluate((row) => {
      const paint = getComputedStyle(row, '::before');
      const imageHeight = Number.parseFloat(paint.backgroundSize.split(' ')[1]);
      const offset = Number.parseFloat(paint.backgroundPositionY);
      return {
        firstPixel: (-offset / imageHeight) * 793,
        lastPixel: ((row.getBoundingClientRect().height - offset) / imageHeight) * 793,
      };
    });
    expect(crop.firstPixel).toBeCloseTo(407, 0);
    expect(crop.lastPixel).toBeCloseTo(635, 0);
    await page.getByRole('button', { name: 'Details: Tournament', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-details', 'opened');
    await page.locator('.premium-lobby-start-toggle').click();
    await expect(page.locator('body')).toHaveAttribute('data-clock', 'toggled');
  });
  test('game counts stay centered under Players and row details wrap', async ({
    page,
  }, testInfo) => {
    const bundle = await buildFixture({
      entryPoints: ['tests/e2e/support/compactLobbyRowsFixture.tsx'],
      jsx: 'automatic',
      bundle: true,
      write: false,
      outfile: 'rows.js',
      metafile: true,
      format: 'iife',
      platform: 'browser',
      loader: {
        '.css': 'empty',
        '.webp': 'dataurl',
        '.png': 'dataurl',
        '.svg': 'dataurl',
        '.jpg': 'dataurl',
      },
      define: {
        'import.meta.env': JSON.stringify({
          VITE_SUPABASE_URL: 'https://fixture.invalid',
          VITE_SUPABASE_ANON_KEY: 'local-fixture',
          DEV: true,
        }),
        'process.env.NODE_ENV': '"test"',
      },
      plugins: [
        {
          name: 'no-fixture-transport',
          setup(build) {
            build.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' }));
            build.onResolve({ filter: /\/tableWarmup$/ }, () => ({
              path: 'warmup',
              namespace: 'fixture',
            }));
            build.onResolve({ filter: /\/ChunkPreloader$/ }, () => ({
              path: 'prefetch',
              namespace: 'fixture',
            }));
            build.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => ({
              contents:
                args.path === 'prefetch'
                  ? 'export const prefetchIntent=()=>({});'
                  : 'export const warmTable=()=>{}; export const observeLobbyTableWarmups=()=>()=>{};',
            }));
          },
        },
      ],
    });
    const fontStylesheet = readFileSync('index.html', 'utf8').match(
      /href="(https:\/\/fonts\.googleapis\.com\/css2[^"]+)"/
    )?.[1];
    expect(fontStylesheet, 'Load the same approved fonts as the real application').toBeTruthy();
    const sheets = [
      ...new Set([
        'src/components/common/PlayerNoteMarker.css',
        'src/components/lobby/LobbyTable.css',
        'src/components/lobby/CompactLobbyRows.css',
        'src/components/lobby/PremiumMttRows.css',
      ]),
    ]
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n');
    await page.route('https://fixture.invalid/**', (route) => route.fulfill({ json: null }));
    for (const width of [320, 393, 616, 1024]) {
      await page.setViewportSize({ width, height: 800 });
      await page.setContent(
        `<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="${fontStylesheet}"><style>html,body{margin:0;background:#000}*{box-sizing:border-box}${sheets}</style><div id="root"></div>`
      );
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      const table = page.locator(width <= 900 ? '.compact-lobby' : '.lobby-table');
      await expect(table).toBeVisible();
      await expect(table.locator('.lt-seats--game')).toHaveCount(5);
      await page.evaluate(async () => {
        const loaded = await document.fonts.load('600 12px "Roboto Condensed"');
        await document.fonts.ready;
        if (!loaded.length || !loaded.every((face) => face.status === 'loaded')) {
          throw new Error(
            'The actual Roboto Condensed face must load; fallback metrics are not proof'
          );
        }
      });
      const geometry = await table.evaluate((root) => {
        const header = [...root.querySelectorAll('th')].find((el) =>
          el.textContent?.includes('Players')
        )!;
        const center = (el: Element) => {
          const r = el.getBoundingClientRect();
          return r.x + r.width / 2;
        };
        return {
          deltas: [
            ...root.querySelectorAll(
              '.lt-seats--game .lt-seats__num, .lt-seats--game .lt-seats__tables'
            ),
          ].map((el) => Math.abs(center(el) - center(header))),
          overflow: root.scrollWidth - root.clientWidth,
          meta: [...root.querySelectorAll('.compact-lobby__meta')].map((el) => ({
            whiteSpace: getComputedStyle(el).whiteSpace,
            height: el.getBoundingClientRect().height,
            lineHeight: parseFloat(getComputedStyle(el).lineHeight),
          })),
        };
      });
      expect(
        geometry.deltas.every((delta) => delta <= 1),
        `${width}px player center deltas: ${geometry.deltas}`
      ).toBe(true);
      expect(geometry.overflow).toBeLessThanOrEqual(1);
      await testInfo.attach(`compact-rows-${width}px`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      const classic = table.locator('tr[data-id="fixture-classic"]');
      const heading = table.locator('tr[data-game-heading="fixture-classic"]');
      const style = classic.locator('.premium-cash-style');
      const rules = heading.locator('.lt-tournament-heading__format');
      const waiting = classic.locator('.premium-cash-waiting');
      await expect(style).toHaveText('Classic');
      await expect(rules).toHaveText('Big Blind Ante - 50% Min VPIP');
      await expect(heading.locator('.lt-mine--heading')).toHaveText('You Are Waitlisted');
      await expect(heading.locator('.lt-heading-badges .player-note-marker')).toHaveCount(2);
      await expect(heading.locator('.lt-heading-badges .lt-tagged')).toBeVisible();
      await expect(waiting.locator('.premium-cash-waiting__label')).toHaveText('Waiting');
      await expect(waiting.locator('strong')).toHaveText('0');
      await expect(table.locator('tr[data-id="fixture-madness"] .premium-cash-style')).toHaveText(
        'Lightning'
      );
      await expect(
        table.locator('tr[data-id="fixture-straight-madness"] .premium-cash-style')
      ).toHaveText('Madness');
      await expect(
        table.locator('tr[data-game-heading="fixture-straight-madness"] .lt-mine--heading')
      ).toHaveText('You Are Seated');

      await expect(async () => {
        const titles = await table.locator('tr[data-game-heading]').evaluateAll((rows) =>
          Object.fromEntries(
            rows.map((row) => {
              const title = row.querySelector('.premium-lobby-title-fit')!;
              const style = row.nextElementSibling!.querySelector('.premium-cash-style > span')!;
              const rules = row.querySelector('.lt-tournament-heading__format');
              const badges = row
                .querySelector('.lt-heading-badges:not(:empty)')
                ?.getBoundingClientRect();
              const plate = row.querySelector('.lt-tournament-heading__guarantee')!;
              const icon = row.querySelector('.lt-tournament-icon')!.getBoundingClientRect();
              const card = row.getBoundingClientRect();
              const line = document.createRange();
              line.selectNodeContents(title);
              const ink = line.getBoundingClientRect();
              return [
                row.getAttribute('data-game-heading')!,
                {
                  text: title.textContent,
                  size: parseFloat(getComputedStyle(title).fontSize),
                  styleSize: parseFloat(getComputedStyle(style).fontSize),
                  plateSize: parseFloat(getComputedStyle(plate).fontSize),
                  lines: line.getClientRects().length,
                  clipped: title.scrollWidth > title.clientWidth + 1,
                  // Cash chip artwork has transparent padding. Its painted right edge is
                  // at 85.3% of the image, and the buy-in rim starts at 65.2% of the card.
                  fitsFrame:
                    ink.left >= icon.left + icon.width * 0.853 + 2 &&
                    ink.right <= card.left + card.width * 0.652 - 2 &&
                    ink.top >= card.top + 2 &&
                    ink.bottom <= card.bottom - 2,
                  fitsAboveRules:
                    !rules ||
                    title.getBoundingClientRect().bottom <= rules.getBoundingClientRect().top + 0.5,
                  badgesFit:
                    !badges ||
                    (badges.top >= (rules ?? title).getBoundingClientRect().bottom - 0.5 &&
                      badges.bottom <= card.bottom - 2 &&
                      badges.left >= icon.left + icon.width * 0.853 + 2 &&
                      badges.right <= card.left + card.width * 0.652 - 2),
                },
              ] as const;
            })
          )
        );
        for (const [id, gameTitle] of [
          ['fixture-plain-classic', 'PLO 1/2'],
          ['fixture-classic', 'PLO6 1/2'],
          ['fixture-straight-madness', 'PLO5 1/2'],
          ['fixture-madness', 'Lightning PLO 0.25/0.50'],
        ]) {
          expect(titles[id], `${width}px ${gameTitle}`).toMatchObject({
            text: gameTitle,
            lines: 1,
            clipped: false,
            fitsFrame: true,
            fitsAboveRules: true,
            badgesFit: true,
          });
        }
        for (const id of ['fixture-plain-classic', 'fixture-classic']) {
          expect(titles[id].size, `${width}px ${id}`).toBeCloseTo(titles[id].styleSize, 1);
        }
        expect(titles['fixture-straight-madness'].size).toBeGreaterThan(
          titles['fixture-classic'].size
        );
        const lightning = titles['fixture-madness'];
        expect(lightning.size).toBeGreaterThan(lightning.plateSize * 1.08);
      }).toPass({ timeout: 5_000 });

      // Measure the actual font ink and each field's available glass, across
      // both renderers. An ellipsis or clipped title must not count as a fit.
      const paintedFields = () =>
        table.evaluate((root) => {
          const row = root.querySelector('tr[data-id="fixture-classic"]')!;
          const title = root.querySelector('tr[data-game-heading="fixture-classic"]')!;
          const fields = [
            [
              row.querySelector('.premium-cash-style > span')!,
              row.querySelector('.premium-cash-style')!,
            ],
            [
              row.querySelector('.premium-cash-waiting__label')!,
              row.querySelector('.premium-cash-waiting')!,
            ],
            [
              row.querySelector('.premium-cash-waiting strong')!,
              row.querySelector('.premium-cash-waiting')!,
            ],
            [
              title.querySelector('.lt-tournament-heading__format')!,
              title.querySelector('.lt-tournament-heading__name')!,
            ],
          ];
          return fields.map(([text, glass]) => {
            const range = document.createRange();
            range.selectNodeContents(text);
            const ink = range.getBoundingClientRect();
            const box = glass.getBoundingClientRect();
            return {
              text: text.textContent,
              fontSize: parseFloat(getComputedStyle(text).fontSize),
              left: ink.left,
              right: ink.right,
              top: ink.top,
              bottom: ink.bottom,
              fits:
                ink.width > 0 &&
                ink.height > 0 &&
                ink.left >= box.left - 1 &&
                ink.right <= box.right + 1 &&
                ink.top >= box.top - 1 &&
                ink.bottom <= box.bottom + 1 &&
                text.scrollWidth <= text.clientWidth + 1,
            };
          });
        });
      await expect.poll(async () => (await paintedFields()).every((item) => item.fits)).toBe(true);
      const [styleInk, waitLabel, waitCount, ruleInk] = await paintedFields();
      expect(styleInk.fontSize).toBeGreaterThanOrEqual(14);
      expect(styleInk.right).toBeLessThanOrEqual(Math.min(waitLabel.left, waitCount.left) + 1);
      expect(waitLabel.bottom).toBeLessThanOrEqual(waitCount.top + 1);
      expect(ruleInk.bottom).toBeLessThan(styleInk.top);
      await testInfo.attach(`cash-style-painted-fields-${width}px`, {
        body: JSON.stringify([styleInk, waitLabel, waitCount, ruleInk]),
        contentType: 'application/json',
      });
      if (width <= 900) {
        expect(geometry.meta.every((meta) => meta.whiteSpace === 'normal')).toBe(true);
        await table.locator('.compact-lobby__open').first().click();
        await expect(page.locator('body')).toHaveAttribute('data-selected', 'true');
      }
    }
  });
}
