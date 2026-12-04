// Screenshots of the Leaks section harness.
//   node docs/player-hud/harness/shot.mjs <harness url> <out dir>
// Captures every state at 375x812 and 1440x900 as <out>/leaks-<state>-<width>.png.
// Uses playwright-core (a dependency of this repository) with the system Chrome at
// /usr/bin/google-chrome, or CHROME_PATH.
import { chromium } from 'playwright-core';

const [url, out] = process.argv.slice(2);
if (!url || !out) {
  console.error('usage: node shot.mjs <harness url> <out dir>');
  process.exit(2);
}
const STATES = ['leaks', 'help', 'tournament', 'thin', 'clear'];
const VIEWPORTS = [
  { width: 375, height: 812 },
  { width: 1440, height: 900 },
];
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
});
let failed = 0;
for (const viewport of VIEWPORTS) {
  for (const state of STATES) {
    const page = await browser.newPage({ viewport, deviceScaleFactor: 2 });
    page.on('console', (m) => {
      if (m.type() === 'error') console.log(`  console (${state}): ${m.text()}`);
    });
    page.on('pageerror', (e) => console.log(`  pageerror (${state}): ${e.message}`));
    await page.goto(`${url}?state=${state}`, { waitUntil: 'networkidle' });
    const mounted = await page
      .waitForSelector('.stats-leaks', { timeout: 20000 })
      .then(() => true)
      .catch(() => false);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(900);
    const file = `${out}/leaks-${state}-${viewport.width}.png`;
    await page.screenshot({ path: file, fullPage: true });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    // A tile label or figure wider than its tile, or closer than 3px to its rim, is a cramped tile.
    const cramped = await page.evaluate(() => {
      let count = 0;
      for (const tile of document.querySelectorAll('.stats-leaks__figures > .arena-meter')) {
        const box = tile.getBoundingClientRect();
        for (const el of tile.querySelectorAll('dt, dd')) {
          const range = document.createRange();
          range.selectNodeContents(el);
          const text = range.getBoundingClientRect();
          if (text.left < box.left + 8 || text.right > box.right - 8) count++;
        }
      }
      return count;
    });
    if (!mounted || overflow > 0 || cramped > 0) failed++;
    console.log(
      `${file} mounted=${mounted} horizontalOverflowPx=${overflow} crampedTileTexts=${cramped}`
    );
    await page.close();
  }
}
await browser.close();
process.exit(failed ? 1 : 0);
