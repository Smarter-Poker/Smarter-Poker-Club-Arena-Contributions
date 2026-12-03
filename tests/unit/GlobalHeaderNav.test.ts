/**
 * THE HEADER'S WAY OUT AND APPROVED NOVEMBER 29 SKIN (updated 2026-12-02).
 *
 * Preserves the August 2026 navigation & layout invariants (full-width stretch,
 * transparent outer bar, black safe-area top band, unconditional Back and Hub,
 * wired handlers) while locking Club Arena to the owner-approved November 29,
 * 2026 quilted leather and chrome global header (World Hub PRs #3443, #3466,
 * #3467, #3472) so it can never regress back to the legacy whole-header PNGs.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const readBytes = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)));
const exists = (rel: string) => existsSync(fileURLToPath(new URL(rel, import.meta.url)));

const TSX = read('../../src/components/navigation/GlobalHeader.tsx');
const CSS = read('../../src/components/navigation/GlobalHeader.module.css');
const LAYOUT = read('../../src/components/layouts/AppLayout.tsx');
const OPTIMIZER = read('../../scripts/optimize-dist-media.mjs');

const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

const TSX_CODE = stripComments(TSX);
const CSS_CODE = stripComments(CSS);
const LAYOUT_CODE = stripComments(LAYOUT);

/** The declaration block for a single class selector, e.g. `.header { ... }`. */
function ruleBody(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `no rule for ${selector}`).toBeGreaterThan(-1);
  const end = css.indexOf('}', start);
  return css.slice(start, end);
}

const CANONICAL_ASSETS = {
  'quilted-leather.810f7aa62d.avif':
    '810f7aa62d9c85dc5f06c5166b47da97e02e7a61d04ab0410ec3a8fb2c0c8356',
  'quilted-leather.370c7d78b5.webp':
    '370c7d78b5135fa292d3662495151341a8ca1a99fbc3641aec337876dcc5b8af',
  'left-controls-atlas.47901110d3.avif':
    '47901110d37ee6e652c98f17db1e607ed602806ea71976bc1840998694cd16bf',
  'left-controls-atlas.5e029390d4.webp':
    '5e029390d402e0ccfb173d9be15d2fe15d214cc42f3f2ea97f1e00085ff73a5b',
  'right-icons-atlas.a496f231f1.avif':
    'a496f231f1a2dcfa04d8979827501f2edccea6993e9c6d3e320c64c064e42a00',
  'right-icons-atlas.636628fb65.webp':
    '636628fb650443017d01b1b18fea439801e4da53927bba7c9c8313708a7b9d19',
} as const;

describe('the bar stretches across the top', () => {
  const header = ruleBody(CSS_CODE, '.header');

  it.each([
    ['align-self: stretch', 'overrides the parent flex column centring the bar'],
    ['width: 100%', 'covers parents that are not flex containers'],
    ['box-sizing: border-box', 'keeps the horizontal padding inside the 100%'],
  ])('.header declares %s — %s', (decl) => {
    expect(header).toContain(decl);
  });

  it('uses the shared responsive leather-and-chrome surface height', () => {
    expect(header).toContain('--ca-header-surface-height: clamp(58px, 10.2vw, 168px)');
    const frame = ruleBody(CSS_CODE, '.frame');
    expect(frame).toContain('display: grid');
    expect(frame).toContain('width: 100%');
    expect(frame).toContain('height: var(--ca-header-surface-height)');
  });

  it('paints no background of its own behind or around the frame', () => {
    expect(header).toContain('background: transparent');
    expect(header).not.toMatch(/background:\s*#000/);
    expect(header).toContain('padding-top: env(safe-area-inset-top, 0px)');
  });

  it('blacks out the safe-area padding so nothing scrolls above the header', () => {
    const band = ruleBody(CSS_CODE, '.header::before');
    expect(band).toContain('height: env(safe-area-inset-top, 0px)');
    expect(band).toContain('background: #000');
    expect(band).toContain('top: 0');
    expect(band).toContain('pointer-events: none');
    expect(CSS_CODE).toMatch(
      /@media \(display-mode: standalone\)[\s\S]*?\.header::before\s*\{[\s\S]*?height: max\(env\(safe-area-inset-top, 0px\), 24px\)/
    );
  });

  it('is not capped by a max-width anywhere on .header', () => {
    expect(ruleBody(CSS_CODE, '.header')).not.toContain('max-width');
  });
});

describe('both ways out are always there', () => {
  it('renders a Back button', () => {
    expect(TSX).toContain('aria-label="Go Back"');
  });

  it('renders a Hub button', () => {
    expect(TSX).toContain('aria-label="Go To The Hub"');
  });

  it('neither is behind a page-depth condition any more', () => {
    expect(TSX_CODE).not.toContain('isSubPage');
    expect(TSX_CODE).not.toContain('pageDepth');
  });

  it('AppLayout no longer passes a depth the header ignores', () => {
    expect(LAYOUT_CODE).not.toContain('pageDepth');
  });
});

describe('no handler is left wired to nothing', () => {
  it.each(['handleHubClick', 'handleBackClick', 'handleMenuToggle'])(
    '%s is both defined and used in an onClick',
    (fn) => {
      expect(TSX_CODE, `${fn} is not defined`).toContain(`const ${fn} =`);
      expect(TSX_CODE, `${fn} is defined but never wired to a button`).toContain(`onClick={${fn}}`);
    }
  );

  it('Back goes back through the browser, not just the router', () => {
    expect(TSX_CODE).toContain('window.history.back()');
  });

  it('Hub leaves for /hub rather than routing inside Club Arena', () => {
    expect(TSX_CODE).toMatch(/navigateToHub\(\s*'\/hub'\s*\)/);
  });
});

describe('approved Nov 29 leather & chrome assets and optimizer protection', () => {
  it.each(Object.entries(CANONICAL_ASSETS))(
    '%s exists, matches World Hub SHA-256, and is wired through MEDIA_BASE in GlobalHeader.tsx',
    (file, expectedHash) => {
      const rel = `../../public/images/global-header/${file}`;
      expect(exists(rel), `missing public/images/global-header/${file}`).toBe(true);
      expect(createHash('sha256').update(readBytes(rel)).digest('hex')).toBe(expectedHash);
      expect(TSX_CODE).toContain(`\${APPROVED_HEADER_ASSET}${file}`);
    }
  );

  it('wires header atlas URLs via CSS custom properties instead of bare root CSS url() literals', () => {
    expect(CSS_CODE).not.toMatch(/url\(\s*['"]?\/images\/global-header\//);
    expect(CSS_CODE).toContain('var(--ca-header-leather-webp)');
    expect(CSS_CODE).toContain('var(--ca-header-left-webp)');
    expect(CSS_CODE).toContain('var(--ca-header-right-webp)');
  });

  it('keeps images/global-header/ locked against lossy post-build re-encoding', () => {
    expect(OPTIMIZER).toContain("{ prefix: 'images/global-header/', maxDim: 0 }");
  });

  it('never references retired pre-Nov-29 whole-header PNGs', () => {
    for (const retired of [
      'global-header-desktop-black-v2.png',
      'global-header-mobile-v1.png',
      'global-header-desktop.png',
    ]) {
      expect(TSX_CODE).not.toContain(retired);
      expect(CSS_CODE).not.toContain(retired);
    }
  });
});

describe('mobile and desktop stay on one row with centered brand shine and no icon captions', () => {
  it('keeps single-row CSS Grid on mobile with 44px vertical targets', () => {
    expect(CSS_CODE).not.toContain('@media (max-width: 767px) and (orientation: portrait)');
    expect(CSS_CODE).not.toContain('flex-direction: column');
    expect(CSS_CODE).not.toContain('border-image-source');
    expect(CSS_CODE).toMatch(
      /@media \(max-width: 599px\)[\s\S]*?grid-template-columns:\s*minmax\(calc\(var\(--ca-header-action-count\) \* 24px \+ 6px\), 100fr\)\s*minmax\(0, 63fr\)\s*minmax\(calc\(var\(--ca-header-action-count\) \* 24px \+ 6px\), 100fr\);/
    );
    expect(CSS_CODE).toMatch(
      /@media \(max-width: 599px\)[\s\S]*?\.artButton\s*\{[^}]*min-width:\s*24px;[^}]*min-height:\s*44px;/
    );
  });

  it('anchors the top and bottom blue highlights to the centered brand track', () => {
    expect(CSS_CODE).toMatch(
      /\.frame::before,\s*\.frame::after\s*\{[^}]*grid-column:\s*2\s*\/\s*3[^}]*left:\s*50%[^}]*transform:\s*translateX\(-50%\)/
    );
  });

  it('renders only one <img> (the live portrait) and zero icon caption text', () => {
    expect(TSX_CODE.match(/<img\b/g)).toHaveLength(1);
    expect(TSX_CODE).toContain('className={styles.profileAvatarSlot}');
    expect(TSX_CODE).toContain('className={styles.profileAvatar}');
  });
});

describe('live portrait uses the single 1px chrome rim and square aspect ratio', () => {
  it('declares 1px solid #c6cbd0 on .profileAvatarSlot and square aspect-ratio: 1 on .profileAvatar', () => {
    const slot = ruleBody(CSS_CODE, '.profileAvatarSlot');
    expect(slot).toContain('border: 1px solid #c6cbd0');
    expect(slot).toContain('aspect-ratio: 1');
    expect(slot).toContain('height: auto');
    expect(slot).toContain('border-radius: 50%');
    expect(slot).toContain('overflow: hidden');

    const portrait = ruleBody(CSS_CODE, '.profileAvatarSlot > .profileAvatar');
    expect(portrait).toContain('width: 100%');
    expect(portrait).toContain('height: auto');
    expect(portrait).toContain('aspect-ratio: 1');
    expect(portrait).toContain('border: 0');
    expect(portrait).toContain('border-radius: 50%');
    expect(portrait).toContain('object-fit: cover');
    expect(portrait).not.toContain('object-fit: contain');
  });
});

describe('VIP membership switches between 4 standard and 5 VIP action slots without shimmer', () => {
  it('renders VIP conditionally and sets data-membership on the frame', () => {
    expect(TSX_CODE).toContain("data-membership={isVipActive ? 'vip' : 'standard'}");
    expect(TSX_CODE).toContain('{isVipActive && (');
    expect(TSX_CODE).toContain('data-vip-active="true"');
    expect(CSS_CODE).toContain(".frame[data-membership='vip']");
    expect(CSS_CODE).toContain('--ca-header-action-count: 5');
    expect(CSS_CODE).not.toContain('.vipBtn:not(.vipActive)::after');
    expect(TSX_CODE).not.toMatch(/shimmer/i);
    expect(CSS_CODE).not.toMatch(/shimmer/i);
  });
});

describe('unread badges stay positioned and crisp at mobile and desktop widths', () => {
  it('declares compact circular badge styling with mobile top-right offset', () => {
    const badge = ruleBody(CSS_CODE, '.badge');
    expect(badge).toContain('border-radius: 999px');
    expect(badge).toContain('background: #d91136');
    expect(CSS_CODE).toMatch(
      /@media \(max-width: 599px\)[\s\S]*?\.badge\s*\{[^}]*top:\s*0;[^}]*right:\s*3px;/
    );
  });
});
