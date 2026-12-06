import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

const sharedCss = readFileSync('src/components/lobby/ArenaWorkspace.css', 'utf8');
const landingCss = readFileSync('src/pages/PokerArenaLandingPage.module.css', 'utf8');

export function registerPublicLandingWorkspaceCases() {
  for (const width of [390, 1440]) {
    test(`public landing keeps its prerendered bounds as styles arrive at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 1000 });
      // The prerender inlines both sheets. Vite then loads the shared workspace
      // and the route's own CSS separately, and either can arrive a frame later.
      await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
        <style>body { margin: 0 } ${sharedCss} ${landingCss}</style>
        <main class="page"><div class="workspace arena-workspace"><h1>Poker Arena</h1></div></main>`);
      const workspace = page.locator('.arena-workspace');
      const bounds = () =>
        workspace.evaluate((node) => {
          const { x, width } = node.getBoundingClientRect();
          return { x, width, padding: getComputedStyle(node).padding };
        });
      const prerendered = await bounds();
      expect(prerendered.width).toBeLessThanOrEqual(820);
      expect(prerendered.width).toBeGreaterThan(350);
      expect(prerendered.x).toBeCloseTo((width - prerendered.width) / 2);
      expect(prerendered.padding).toBe('0px');

      await page.addStyleTag({ content: sharedCss });
      expect(await bounds()).toEqual(prerendered);
      await page.addStyleTag({ content: landingCss });
      expect(await bounds()).toEqual(prerendered);
    });
  }
}
