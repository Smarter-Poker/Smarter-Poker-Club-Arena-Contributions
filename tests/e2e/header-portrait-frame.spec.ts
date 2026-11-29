import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

/**
 * THE HEADER PORTRAIT FRAME, RENDERED.
 *
 * Dan, 2026-09-07: "the profile pic is supposed to be a .5 pixel black frame
 * that 'appears invisible' instead of this thick broken frame that exists now."
 *
 * tests/the-header-portrait-frame-is-a-hairline.law.test.ts pins the CSS by
 * arithmetic. This spec pins what the browser actually paints: the shipped
 * GlobalHeader.module.css over the shipped artwork, with a pure-red stand-in
 * photo, at phone, tablet, laptop and authority widths. Around the photo,
 * where the artwork bakes a silver ring and a blue glow, every sampled pixel
 * must be black - the ring is silver and the glow blue, so ANY green or blue
 * there is the ornament showing through. The rails above and below must still
 * be bright (the mask did not swallow them) and the photo must reach the top
 * and bottom of its slot (it is not sliced).
 *
 * Same harness shape as footer-visual-regression.spec.ts: no server, no auth,
 * page.setContent with the real stylesheet and the real asset.
 */
// Owner update 2026-10-16: the invisible black edge is exactly 1 CSS pixel.
const ROOT = process.cwd();
const css = readFileSync(join(ROOT, 'src/components/navigation/GlobalHeader.module.css'), 'utf8');
const art = readFileSync(
  join(ROOT, 'public/images/global-header/global-header-desktop-black-v2.png')
).toString('base64');
const mobileArt = readFileSync(
  join(ROOT, 'public/images/global-header/global-header-mobile-v1.png')
).toString('base64');
// 1x1 pure red PNG. The artwork has no pure red anywhere near the ornament.
const PHOTO =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

/* The ornament on the 1648x168 plane: centre, ring r 40-48, glow gone by 52,
   rails from 62. The photo is 72% of a 112-unit disc = r 40.3, so the sampled
   annulus starts at 43 to clear the photo's own anti-aliased edge. */
const PLANE = { w: 1648, h: 168, cx: 1159.75, cy: 80.5 };
const ANNULUS = [43, 45, 47, 49, 51, 52];
const RAIL_RANGE = { from: 64, to: 72 };

const VIEWPORTS = [375, 430, 768, 901, 1280, 1680];

const html = `
  <head>
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <style>html, body { margin: 0; background: #0b1320; } ${css}</style>
  </head>
  <body>
  <header class="header" data-artwork="approved-global-header">
    <picture><source media="(max-width: 600px)" srcset="data:image/png;base64,${mobileArt}" width="1435" height="168" /><img class="desktopArtwork" alt="" width="1648" height="168" src="data:image/png;base64,${art}" /></picture>
    <div class="headerControls">
      <div class="headerRight">
        <button class="artButton profileBtn" aria-label="My Profile">
          <img src="${PHOTO}" alt="" />
          <span class="profileAvatarSlot" aria-hidden="true">
            <img src="${PHOTO}" alt="" class="profileAvatar" />
          </span>
        </button>
      </div>
    </div>
  </header>
  </body>`;

test.describe('Club Arena header portrait frame', () => {
  test('the baked ring never shows around the photo, the rails survive, the photo is whole', async ({
    page,
  }) => {
    for (const width of VIEWPORTS) {
      await page.setViewportSize({ width, height: 400 });
      await page.setContent(html);
      await page.waitForFunction(() => {
        const img = document.querySelector('.desktopArtwork') as HTMLImageElement | null;
        return !!img && img.complete && img.naturalWidth > 0;
      });

      const geo = await page.evaluate(() => {
        const rect = (sel: string) => {
          const b = (document.querySelector(sel) as HTMLElement).getBoundingClientRect();
          return { x: b.x, y: b.y, w: b.width, h: b.height };
        };
        return {
          art: rect('.desktopArtwork'),
          slot: rect('.profileAvatarSlot'),
          slotBorderWidth: getComputedStyle(document.querySelector('.profileAvatarSlot')!)
            .borderTopWidth,
          slotBorder: getComputedStyle(document.querySelector('.profileAvatarSlot')!)
            .borderTopStyle,
          buttonBackground: getComputedStyle(document.querySelector('.profileBtn')!)
            .backgroundColor,
        };
      });
      expect(geo.buttonBackground, `${width}px: the profile button paints the black mask`).toBe(
        'rgb(0, 0, 0)'
      );
      expect(geo.slotBorderWidth, `${width}px: the edge is exactly one pixel`).toBe('1px');
      expect(geo.slotBorder, `${width}px: the slot has its hairline`).toBe('solid');

      // Paint the header and decode the composited pixels in Node. Sending the
      // entire raw RGBA plane back through page.evaluate serialised millions
      // of numbers over Playwright's protocol across these six viewports. On
      // a contended CI runner that blocked the renderer until the 30s test
      // ceiling, even though the screenshot itself was already complete.
      // Sharp keeps the same pixel-for-pixel contract without that transfer.
      const shot = await page.screenshot({
        clip: { x: 0, y: 0, width, height: Math.ceil(geo.art.h) + 1 },
      });
      // Compare the rails with this same artwork without the portrait mask.
      // The October black finish deliberately no longer has bright silver rails.
      await page.locator('.headerControls').evaluate((node: HTMLElement) => {
        node.style.visibility = 'hidden';
      });
      const bare = await sharp(
        await page.screenshot({ clip: { x: 0, y: 0, width, height: Math.ceil(geo.art.h) + 1 } })
      )
        .raw()
        .toBuffer({ resolveWithObject: true });
      await page.locator('.headerControls').evaluate((node: HTMLElement) => {
        node.style.visibility = '';
      });
      const decoded = await sharp(shot).raw().toBuffer({ resolveWithObject: true });
      const pixels = {
        data: decoded.data,
        width: decoded.info.width,
        height: decoded.info.height,
        channels: decoded.info.channels,
        dpr: decoded.info.width / width,
      };

      const at = (x: number, y: number, data = pixels.data) => {
        const xi = Math.min(pixels.width - 1, Math.max(0, Math.round(x)));
        const yi = Math.min(pixels.height - 1, Math.max(0, Math.round(y)));
        const i = (yi * pixels.width + xi) * pixels.channels;
        return [data[i], data[i + 1], data[i + 2]] as const;
      };
      const dpr = pixels.dpr;
      const plane = width <= 600 ? { ...PLANE, w: 1435, cx: 976.75 } : PLANE;
      const sx = geo.art.w / plane.w;
      const sy = geo.art.h / PLANE.h; // 96/168 on the compressed desktop band
      const cx = (geo.art.x + plane.cx * sx) * dpr;
      const cy = (geo.art.y + PLANE.cy * sy) * dpr;

      // 1. The ring and its glow are black. Green or blue here = ornament.
      let worst = 0;
      let worstAt = '';
      for (const r of ANNULUS) {
        for (let k = 0; k < 48; k++) {
          const t = (2 * Math.PI * k) / 48;
          const [, g, b] = at(cx + r * sx * dpr * Math.cos(t), cy + r * sy * dpr * Math.sin(t));
          const v = Math.max(g, b);
          if (v > worst) {
            worst = v;
            worstAt = `r=${r} angle=${Math.round((t * 180) / Math.PI)}`;
          }
        }
      }
      expect(
        worst,
        `${width}px: the ornament ring/glow shows through at ${worstAt}`
      ).toBeLessThanOrEqual(24);

      // 2. The photo is there, centred on the ornament.
      const centre = at(cx, cy);
      expect(centre[0], `${width}px: the photo is under the ornament centre`).toBeGreaterThan(200);
      expect(Math.max(centre[1], centre[2])).toBeLessThan(40);

      // 3. The photo reaches the top and bottom of its slot: not sliced.
      const slotCx = (geo.slot.x + geo.slot.w / 2) * dpr;
      const top = at(slotCx, geo.slot.y * dpr + 4);
      const bottom = at(slotCx, (geo.slot.y + geo.slot.h) * dpr - 5);
      expect(top[0], `${width}px: the top of the photo is cut off`).toBeGreaterThan(150);
      expect(bottom[0], `${width}px: the bottom of the photo is cut off`).toBeGreaterThan(150);

      // 4. The silver rails straight above and below the ornament are intact.
      for (let r = RAIL_RANGE.from; r <= RAIL_RANGE.to; r++) {
        for (const direction of [-1, 1]) {
          const y = cy + direction * r * sy * dpr;
          const actual = at(cx, y);
          const expected = at(cx, y, bare.data);
          expect(actual, `${width}px: the portrait mask must not alter either rail`).toEqual(
            expected
          );
        }
      }
    }
  });
});

test('the global header renders crisp un-faded rails, controls, logo and blue shines at mobile and desktop widths', async ({
  page,
}) => {
  for (const width of [393, 1680]) {
    await page.setViewportSize({ width, height: 300 });
    await page.setContent(html);
    await page.waitForFunction(() => [...document.images].every((image) => image.complete));
    await expect(page.locator('.frameFinish')).toHaveCount(0);
    const rendered = await sharp(await page.screenshot())
      .raw()
      .toBuffer({ resolveWithObject: true });
    const planeWidth = width <= 600 ? 1435 : 1648;
    const planeHeight = width <= 600 ? (width * 168) / 1435 : 96;
    const sx = width / planeWidth;
    const sy = planeHeight / 168;
    // The top chrome rail must remain crisp and bright (at 393px 1x DPR the
    // 1435px rail downscales to ~150; a 55% dark veil would crush it below 75).
    let railPeak = 0;
    for (let row = Math.ceil(2 * sy); row < Math.floor(20 * sy); row++) {
      for (let col = Math.ceil(100 * sx); col < Math.floor(450 * sx); col++) {
        const i = (row * width + col) * rendered.info.channels;
        railPeak = Math.max(railPeak, rendered.data[i], rendered.data[i + 1], rendered.data[i + 2]);
      }
    }
    expect(railPeak, `${width}px: header rail must remain crisp and unfaded`).toBeGreaterThan(120);
  }
});
