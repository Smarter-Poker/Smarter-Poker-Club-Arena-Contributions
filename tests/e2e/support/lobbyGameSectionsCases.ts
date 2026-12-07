import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { lobbyAllStatusesLabel, lobbySectionTabLabels, lobbyStatusTrigger } from './lobbyGameTabs';

export function registerLobbyGameSectionsCases(lobbyGameSectionsFixture: () => Promise<string>) {
  for (const width of [320, 375, 393, 1280]) {
    test(`Streamlined Chrome selector deck renders cleanly at ${width}px`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 850 });
      // Load stylesheets in exact production import order from ClubHomePage.tsx.
      const css = [
        'src/components/lobby/LobbyBrowseControls.css',
        'src/components/lobby/LobbyFilterLabel.css',
        'src/components/lobby/LobbyGameSections.css',
        'src/pages/ClubHomePage.css',
        'src/components/lobby/ClubLobbyCommandTop.css',
        'src/pages/ClubHomeMobilePremium.css',
        'src/components/lobby/LobbyStreamlinedChrome.css',
      ]
        .map((p) => readFileSync(p, 'utf8'))
        .join('\n');
      await page.setContent(
        `<meta name="viewport" content="width=device-width,initial-scale=1"><base href="https://fixture.invalid/"><style>*{box-sizing:border-box}body{margin:0;background:#000;color:#e4e7ec}.club-home{width:100%;max-width:100%;padding:0}${css}</style><div id="root"></div>`
      );
      expect(await page.evaluate(() => window.innerWidth)).toBe(width);
      await page.addScriptTag({ content: await lobbyGameSectionsFixture() });

      const cash = page.getByRole('button', { name: 'Cash Games', exact: true });
      const tournaments = page.getByRole('button', { name: 'Tournaments', exact: true });
      await expect(cash).toHaveAttribute('aria-expanded', 'false');
      await expect(tournaments).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByRole('tablist')).toHaveCount(0);

      // Joined Cash Games / Tournaments chrome selector sits on one horizontal row with >=44px targets.
      const cashBox = await cash.boundingBox();
      const tournamentBox = await tournaments.boundingBox();
      expect(cashBox).not.toBeNull();
      expect(tournamentBox).not.toBeNull();
      expect(cashBox!.height).toBeGreaterThanOrEqual(44);
      expect(tournamentBox!.height).toBeGreaterThanOrEqual(44);
      expect(Math.abs(cashBox!.y - tournamentBox!.y)).toBeLessThan(1);
      expect(tournamentBox!.x).toBeGreaterThanOrEqual(cashBox!.x + cashBox!.width);

      // Open Cash Games and verify tabs, 3-key row, touch targets, popup hit-testing, and sorting.
      await cash.click();
      await expect(cash).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByRole('tab')).toHaveText(lobbySectionTabLabels('cash'));

      const assertNoHorizontalOverflow = async () => {
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth
        );
        expect(overflow).toBeLessThanOrEqual(1);
      };
      await assertNoHorizontalOverflow();

      for (const tab of await page.getByRole('tab').all()) {
        const box = await tab.boundingBox();
        expect(box!.height).toBeGreaterThanOrEqual(44);
      }

      const statusTrigger = lobbyStatusTrigger(page);
      const favButton = page.getByRole('button', { name: 'Favorites', exact: true });
      const filtersButton = page.getByRole('button', { name: 'Filters And Sort', exact: true });
      const [statusBox, favBox, filtersBox] = await Promise.all([
        statusTrigger.boundingBox(),
        favButton.boundingBox(),
        filtersButton.boundingBox(),
      ]);
      for (const box of [statusBox!, favBox!, filtersBox!]) {
        expect(box.height).toBeGreaterThanOrEqual(44);
      }
      expect(Math.abs(statusBox!.y - favBox!.y)).toBeLessThan(1);
      expect(Math.abs(favBox!.y - filtersBox!.y)).toBeLessThan(1);

      // Status menu opens across the controls/game-card boundary and stays clickable.
      await statusTrigger.click();
      const runningOption = page
        .getByRole('group', { name: 'Game Status Options' })
        .getByRole('button', { name: 'Running', exact: true });
      await expect(runningOption).toBeVisible();
      const optionHit = await runningOption.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return Boolean(hit && (hit === el || el.contains(hit)));
      });
      expect(optionHit).toBe(true);
      await page.keyboard.press('Escape');
      await expect(statusTrigger).toHaveAttribute('aria-expanded', 'false');

      // Nothing on the Sort row is printed over its neighbour (2026-12-06: the
      // Cash Games title covered Active Now on a phone).
      const sortRow = page.locator('.lobby-sortline');
      const sortTitle = sortRow.locator('.lobby-sortline__title');
      if (width <= 900) await expect(sortTitle).toBeHidden();
      else await expect(sortTitle).toBeVisible();
      const sortRowOverlaps = await sortRow.evaluate((row) => {
        const ink = [...row.children]
          .map((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const box = el.getBoundingClientRect();
            const text = range.getBoundingClientRect();
            return {
              name: el.textContent,
              width: box.width,
              left: Math.min(box.left, text.width ? text.left : box.left),
              right: Math.max(box.right, text.width ? text.right : box.right),
            };
          })
          .filter((item) => item.width > 0);
        const edge = row.getBoundingClientRect().right;
        return ink.filter((item, i) => item.right > (ink[i + 1]?.left ?? edge) + 0.5);
      });
      expect(sortRowOverlaps).toEqual([]);

      // Sort dropdown is visible above the game list and updates selection.
      const sortTrigger = page.getByRole('button', { name: /^Sort:/ });
      expect((await sortTrigger.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await sortTrigger.click();
      await page
        .getByRole('group', { name: 'Sort Games Options' })
        .getByRole('button', { name: 'Most Players', exact: true })
        .click();
      await expect(sortTrigger).toContainText('Players');

      if (width === 393) {
        await page.screenshot({ path: testInfo.outputPath('streamlined-cash-393.png') });
      }

      // Switch to Tournaments and verify tabs and compact chrome row.
      await tournaments.click();
      await expect(tournaments).toHaveAttribute('aria-expanded', 'true');
      await expect(cash).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByRole('tab')).toHaveText(lobbySectionTabLabels('tournaments'));
      await expect(lobbyStatusTrigger(page)).toHaveText(lobbyAllStatusesLabel('tournaments'));
      await expect(lobbyStatusTrigger(page)).toBeVisible();
      await assertNoHorizontalOverflow();

      if (width === 393) {
        await page.screenshot({ path: testInfo.outputPath('streamlined-tournaments-393.png') });
      }

      // Clicking the active family button keeps it open (never collapses to blank).
      await tournaments.click();
      await expect(page.getByRole('tablist')).toHaveCount(1);
      await expect(tournaments).toHaveAttribute('aria-expanded', 'true');
    });
  }
}
