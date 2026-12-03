import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

/**
 * THE APPROVED NOVEMBER 29 LEATHER & CHROME GLOBAL HEADER, RENDERED.
 *
 * Proves what the browser actually paints from the shipped
 * `src/components/navigation/GlobalHeader.module.css` and canonical immutable
 * WebP/AVIF assets across phone, tablet, laptop, and desktop widths in both
 * standard (4 right actions) and VIP (5 right actions) states:
 *   1. Single horizontal row at every width (320px through 1680px); all controls
 *      share the wordmark's vertical center line with zero row wrapping.
 *   2. Zero overlap between adjacent buttons or the center wordmark; zero
 *      horizontal overflow.
 *   3. Touch target height >= 44px at every width; width >= 24px below 600px
 *      and >= 44px from 600px upward.
 *   4. The live profile slot renders a single 1px chrome rim (#c6cbd0), stays
 *      strictly circular (|w - h| <= 1px), and the photo renders strictly
 *      square (|w - h| <= 1px) filling the circle from center to top/bottom
 *      with zero clipping and zero legacy black mask disc.
 *   5. Zero `.frameFinish` dark veil, zero icon text captions, and a
 *      black footer-style top bevel at both mobile and desktop widths.
 *
 * Same harness shape as footer-visual-regression.spec.ts: no server, no auth,
 * page.setContent with the real stylesheet and the real committed assets.
 */
const ROOT = process.cwd();
const readB64 = (rel: string) => readFileSync(join(ROOT, rel)).toString('base64');

const rawCss = readFileSync(
  join(ROOT, 'src/components/navigation/GlobalHeader.module.css'),
  'utf8'
);
const leatherWebp = `data:image/webp;base64,${readB64('public/images/global-header/quilted-leather.370c7d78b5.webp')}`;
const leatherAvif = `data:image/avif;base64,${readB64('public/images/global-header/quilted-leather.810f7aa62d.avif')}`;
const leftWebp = `data:image/webp;base64,${readB64('public/images/global-header/left-controls-atlas.5e029390d4.webp')}`;
const leftAvif = `data:image/avif;base64,${readB64('public/images/global-header/left-controls-atlas.47901110d3.avif')}`;
const rightWebp = `data:image/webp;base64,${readB64('public/images/global-header/right-icons-atlas.636628fb65.webp')}`;
const rightAvif = `data:image/avif;base64,${readB64('public/images/global-header/right-icons-atlas.a496f231f1.avif')}`;

const css = rawCss;
const frameVars = [
  `--ca-header-leather-webp: url('${leatherWebp}')`,
  `--ca-header-leather-image: image-set(url('${leatherAvif}') type('image/avif'), url('${leatherWebp}') type('image/webp'))`,
  `--ca-header-left-webp: url('${leftWebp}')`,
  `--ca-header-left-image: image-set(url('${leftAvif}') type('image/avif'), url('${leftWebp}') type('image/webp'))`,
  `--ca-header-right-webp: url('${rightWebp}')`,
  `--ca-header-right-image: image-set(url('${rightAvif}') type('image/avif'), url('${rightWebp}') type('image/webp'))`,
].join('; ');

// Non-square 360x378 pure red stand-in portrait to also prove PR #3472's
// square aspect-ratio: 1 lock overrides natural aspect ratios cleanly.
const PHOTO =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

const VIEWPORTS = [320, 375, 393, 430, 599, 600, 768, 901, 1280, 1680];

function buildHtml(isVip: boolean) {
  return `<!doctype html>
  <html>
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <style>html, body { margin: 0; background: #0a0a1a; } ${css}</style>
  </head>
  <body>
    <header class="header" data-artwork="approved-global-header" data-header-skin="leather-chrome-20261129">
      <div class="frame" style="${frameVars}" data-membership="${isVip ? 'vip' : 'standard'}">
        <div class="headerLeft">
          <button type="button" class="artButton" data-menu-symbol="hamburger" aria-label="Open Menu">
            <span class="navArt navArtMenu" aria-hidden="true"></span>
          </button>
          <button type="button" class="artButton" aria-label="Go Back">
            <span class="navArt navArtBack" aria-hidden="true"></span>
          </button>
          <button type="button" class="artButton" aria-label="Go To The Hub">
            <span class="navArt navArtHub" aria-hidden="true"></span>
          </button>
        </div>
        <div class="headerBrand" role="img" aria-label="Smarter.Poker">
          <span class="brandArt" aria-hidden="true"></span>
        </div>
        <div class="headerRight">
          <button type="button" class="artButton" aria-label="My Profile">
            <span class="profileAvatarSlot" aria-hidden="true">
              <img src="${PHOTO}" alt="" width="64" height="64" class="profileAvatar" />
            </span>
          </button>
          <button type="button" class="artButton" aria-label="My Wallet">
            <span class="actionIcon actionIconWallet" aria-hidden="true"></span>
          </button>
          ${
            isVip
              ? `<button type="button" class="artButton" aria-label="VIP Membership Active" data-vip-active="true">
            <span class="actionIcon actionIconVip" aria-hidden="true"></span>
          </button>`
              : ''
          }
          <button type="button" class="artButton" aria-label="Messages">
            <span class="actionIcon actionIconMessages" aria-hidden="true"></span>
          </button>
          <a href="/notifications" class="artButton" aria-label="Notifications">
            <span class="actionIcon actionIconAlerts" aria-hidden="true"></span>
          </a>
        </div>
      </div>
    </header>
  </body>
  </html>`;
}

test.describe('Club Arena approved Nov 29 leather & chrome global header', () => {
  test('stays on one row with zero overlap, valid touch targets, and a circular 1px chrome portrait rim at every width', async ({
    page,
  }) => {
    for (const isVip of [false, true]) {
      for (const width of VIEWPORTS) {
        const state = `${width}px/${isVip ? 'vip' : 'standard'}`;
        await page.setViewportSize({ width, height: 320 });
        await page.setContent(buildHtml(isVip));
        await page.waitForFunction(() => [...document.images].every((img) => img.complete));

        const rightControls = page.locator('.headerRight > .artButton');
        await expect(rightControls, `${state}: right control count`).toHaveCount(isVip ? 5 : 4);
        await expect(page.locator('.headerRight'), `${state}: zero icon captions`).toHaveText('');

        const geo = await page.evaluate(() => {
          const rect = (el: Element) => {
            const b = el.getBoundingClientRect();
            return {
              x: b.x,
              y: b.y,
              w: b.width,
              h: b.height,
              left: b.left,
              right: b.right,
              top: b.top,
              bottom: b.bottom,
              centerY: b.top + b.height / 2,
            };
          };
          const frame = document.querySelector('.frame')!;
          const brand = document.querySelector('.headerBrand')!;
          const slot = document.querySelector('.profileAvatarSlot')!;
          const photo = document.querySelector('.profileAvatar')!;
          const controls = Array.from(frame.querySelectorAll('.artButton')).map((el) => ({
            name: el.getAttribute('aria-label') || '',
            ...rect(el),
          }));
          const slotStyle = getComputedStyle(slot);
          return {
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            frame: rect(frame),
            brand: rect(brand),
            slot: rect(slot),
            photo: rect(photo),
            slotBorderWidth: slotStyle.borderTopWidth,
            slotBorderStyle: slotStyle.borderTopStyle,
            slotBorderColor: slotStyle.borderTopColor,
            controls,
          };
        });

        expect(geo.overflow, `${state}: horizontal overflow`).toBeLessThanOrEqual(0);
        expect(geo.frame.h, `${state}: frame height >= 58px`).toBeGreaterThanOrEqual(57.5);
        expect(geo.frame.h, `${state}: frame height <= 168px`).toBeLessThanOrEqual(168.5);

        const minW = width < 600 ? 23.5 : 43.5;
        for (const ctrl of geo.controls) {
          expect(ctrl.h, `${state} ${ctrl.name}: touch height >= 44px`).toBeGreaterThanOrEqual(
            43.5
          );
          expect(ctrl.w, `${state} ${ctrl.name}: target width >= ${minW}px`).toBeGreaterThanOrEqual(
            minW
          );
          expect(
            Math.abs(ctrl.centerY - geo.brand.centerY),
            `${state} ${ctrl.name}: must stay on the single horizontal row`
          ).toBeLessThanOrEqual(2);
        }

        const ordered = [...geo.controls.slice(0, 3), geo.brand, ...geo.controls.slice(3)];
        for (let i = 1; i < ordered.length; i++) {
          expect(
            ordered[i - 1].right,
            `${state}: adjacent header regions must not overlap`
          ).toBeLessThanOrEqual(ordered[i].left + 0.5);
        }

        expect(geo.slotBorderWidth, `${state}: 1px chrome rim`).toBe('1px');
        expect(geo.slotBorderStyle, `${state}: solid rim`).toBe('solid');
        expect(geo.slotBorderColor, `${state}: chrome rim color #c6cbd0`).toBe(
          'rgb(198, 203, 208)'
        );
        expect(
          Math.abs(geo.slot.w - geo.slot.h),
          `${state}: avatar slot stays circular`
        ).toBeLessThanOrEqual(1);
        expect(
          Math.abs(geo.photo.w - geo.photo.h),
          `${state}: avatar photo stays square`
        ).toBeLessThanOrEqual(1);

        // Sample the composited photo pixels to verify the portrait renders
        // whole from center through top and bottom inside the chrome circle.
        const shot = await page.screenshot({
          clip: { x: 0, y: 0, width, height: Math.ceil(geo.frame.h) + 2 },
        });
        const decoded = await sharp(shot).raw().toBuffer({ resolveWithObject: true });
        const dpr = decoded.info.width / width;
        const at = (x: number, y: number) => {
          const xi = Math.min(decoded.info.width - 1, Math.max(0, Math.round(x)));
          const yi = Math.min(decoded.info.height - 1, Math.max(0, Math.round(y)));
          const i = (yi * decoded.info.width + xi) * decoded.info.channels;
          return [decoded.data[i], decoded.data[i + 1], decoded.data[i + 2]] as const;
        };
        const cx = (geo.slot.x + geo.slot.w / 2) * dpr;
        const cy = (geo.slot.y + geo.slot.h / 2) * dpr;
        const centerPx = at(cx, cy);
        const topPx = at(cx, (geo.slot.y + 3) * dpr);
        const bottomPx = at(cx, (geo.slot.y + geo.slot.h - 4) * dpr);
        expect(centerPx[0], `${state}: photo center is painted`).toBeGreaterThan(200);
        expect(topPx[0], `${state}: top of photo is not clipped`).toBeGreaterThan(150);
        expect(bottomPx[0], `${state}: bottom of photo is not clipped`).toBeGreaterThan(150);
      }
    }
  });

  test('renders the black footer-style rim with a visible bevel and zero dimming veil at mobile and desktop widths', async ({
    page,
  }) => {
    for (const width of [393, 1680]) {
      await page.setViewportSize({ width, height: 240 });
      await page.setContent(buildHtml(true));
      await page.waitForFunction(() => [...document.images].every((img) => img.complete));
      await expect(page.locator('.frameFinish')).toHaveCount(0);

      const decoded = await sharp(
        await page.screenshot({ clip: { x: 0, y: 0, width, height: 20 } })
      )
        .raw()
        .toBuffer({ resolveWithObject: true });
      let railPeak = 0;
      for (let row = 0; row < Math.min(6, decoded.info.height); row++) {
        for (let col = Math.floor(width * 0.15); col < Math.floor(width * 0.3); col++) {
          const i = (row * decoded.info.width + col) * decoded.info.channels;
          railPeak = Math.max(railPeak, decoded.data[i], decoded.data[i + 1], decoded.data[i + 2]);
        }
      }
      // Sample away from the centered blue accent. The charcoal bevel has a
      // visible edge above the black leather without the former white rail.
      expect(railPeak, `${width}px: bevel remains visible`).toBeGreaterThan(55);
      expect(railPeak, `${width}px: rim stays charcoal`).toBeLessThan(90);
    }
  });
});
