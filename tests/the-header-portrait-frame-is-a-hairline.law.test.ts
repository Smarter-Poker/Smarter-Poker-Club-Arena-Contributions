/**
 * LAW: THE CLUB ARENA GLOBAL HEADER MATCHES THE OWNER-APPROVED NOVEMBER 29, 2026
 * LEATHER AND CHROME DESIGN WITH ONE 1px CHROME PORTRAIT RIM.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Current owner-approved design (2026-11-29, World Hub PRs #3443, #3466, #3467,
 * #3472):
 *   - Black quilted diamond-leather and metallic chrome native CSS Grid frame
 *     (never the retired August/October 2026 whole-header raster PNGs
 *     global-header-desktop-black-v2.png, global-header-mobile-v1.png, or
 *     global-header-desktop.png).
 *   - Single horizontal row at every viewport width (320px through desktop),
 *     height `clamp(58px, 10.2vw, 168px)`, matching World Hub `approvedHeaderSkin`.
 *   - Centered blue frame shine highlights anchored to the wordmark column (2 / 3).
 *   - Zero icon captions below actions; separate immutable AVIF/WebP atlases
 *     byte-identical (SHA-256) to World Hub.
 *   - Conditional VIP right-action layout: 5 actions when VIP is active
 *     (`data-membership="vip"`), 4 actions for standard members
 *     (`data-membership="standard"`), never a dimmed permanent 5th VIP slot.
 *   - The live profile photo has ONE 1px chrome rim (`border: 1px solid #c6cbd0`)
 *     declared once on `.profileAvatarSlot`, stays strictly circular via
 *     `aspect-ratio: 1` and `height: auto`, and renders a borderless square
 *     `object-fit: cover` photo (`width: 100%; height: auto; aspect-ratio: 1;`)
 *     with zero baked ornament and zero legacy `#000` masking disc.
 *
 * WHY THIS REGRESSED (2026-12-02):
 *   World Hub migrated UniversalHeader and CommanderLayout to the November 29
 *   leather-and-chrome header across PRs #3443/#3466/#3467/#3472, explicitly
 *   excluding the separate Club Arena SPA. Club Arena's GlobalHeader remained on
 *   the legacy whole-image PNGs and stale September portrait-mask tests pinned
 *   the old design, causing players entering Club Arena from World Hub to see
 *   the header regress back to the original pre-Nov-29 header.
 *
 * Historical note: this file retains its canonical filename so every existing
 * reference and law manifest entry continues to bind to it. Its September 2026
 * 0.5px/1px black-masking-disc rule was the right repair for the old baked-ring
 * PNG and is explicitly superseded by the November 29, 2026 design approval.
 * Do not use historical notes to restore either the old baked ring or the old
 * whole-header PNGs.
 *
 * Rendered browser proof lives in tests/e2e/header-portrait-frame.spec.ts.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const sha256 = (rel: string) =>
  createHash('sha256')
    .update(readFileSync(join(ROOT, rel)))
    .digest('hex');

const CSS_PATH = 'src/components/navigation/GlobalHeader.module.css';
const TSX_PATH = 'src/components/navigation/GlobalHeader.tsx';
const RAW_CSS = read(CSS_PATH);
const RAW_TSX = read(TSX_PATH);
const CSS = RAW_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
const TSX = RAW_TSX.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

const CANONICAL_NOV29_ASSETS = {
  'public/images/global-header/quilted-leather.810f7aa62d.avif':
    '810f7aa62d9c85dc5f06c5166b47da97e02e7a61d04ab0410ec3a8fb2c0c8356',
  'public/images/global-header/quilted-leather.370c7d78b5.webp':
    '370c7d78b5135fa292d3662495151341a8ca1a99fbc3641aec337876dcc5b8af',
  'public/images/global-header/left-controls-atlas.47901110d3.avif':
    '47901110d37ee6e652c98f17db1e607ed602806ea71976bc1840998694cd16bf',
  'public/images/global-header/left-controls-atlas.5e029390d4.webp':
    '5e029390d402e0ccfb173d9be15d2fe15d214cc42f3f2ea97f1e00085ff73a5b',
  'public/images/global-header/right-icons-atlas.a496f231f1.avif':
    'a496f231f1a2dcfa04d8979827501f2edccea6993e9c6d3e320c64c064e42a00',
  'public/images/global-header/right-icons-atlas.636628fb65.webp':
    '636628fb650443017d01b1b18fea439801e4da53927bba7c9c8313708a7b9d19',
} as const;

type Rule = { body: string; decls: Map<string, string> };

function rulesFor(selector: string): Rule[] {
  const out: Rule[] = [];
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|[\\s}])${escaped}\\s*\\{([^}]*)\\}`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(CSS))) {
    const body = m[2];
    const decls = new Map<string, string>();
    for (const part of body.split(';')) {
      const colon = part.indexOf(':');
      if (colon > 0) {
        decls.set(
          part.slice(0, colon).trim(),
          part
            .slice(colon + 1)
            .trim()
            .replace(/\s*!important$/, '')
        );
      }
    }
    out.push({ body, decls });
  }
  return out;
}

describe('LAW: Club Arena global header uses the approved Nov 29 leather & chrome skin with 1px chrome portrait rim', () => {
  it('uses the dark footer rim for both leather image formats', () => {
    expect(CSS).toContain(
      '--ca-header-rim: linear-gradient(180deg, #292929, #131313 18%, #090909 82%, #3b3b3a)'
    );
    expect(CSS.match(/var\(--ca-header-rim\)/g)).toHaveLength(2);
  });

  it('ships all six canonical immutable Nov 29 AVIF/WebP assets byte-identical to World Hub', () => {
    for (const [rel, expectedSha] of Object.entries(CANONICAL_NOV29_ASSETS)) {
      expect(existsSync(join(ROOT, rel)), `missing ${rel}`).toBe(true);
      expect(sha256(rel), `${rel} drifted from World Hub canonical SHA-256`).toBe(expectedSha);
      const built = rel.replace(/^public\//, 'dist/');
      if (existsSync(join(ROOT, built))) {
        expect(sha256(built), `${built} was mutated during production build`).toBe(expectedSha);
      }
    }
  });

  it('never regresses to legacy whole-header PNGs, baked ornaments, or percentage mask discs', () => {
    for (const legacy of [
      'global-header-desktop-black-v2.png',
      'global-header-mobile-v1.png',
      'global-header-desktop.png',
      'global-header-approved-source.png',
      'desktopArtwork',
      'headerControls',
      'profileBtn',
      'vipBtn',
      'profileFrameOverlay',
      'profileRing',
    ]) {
      expect(TSX, `GlobalHeader.tsx must not reference legacy ${legacy}`).not.toContain(legacy);
      expect(CSS, `GlobalHeader.module.css must not reference legacy ${legacy}`).not.toContain(
        legacy
      );
    }

    expect(TSX).not.toContain('<picture');
    expect(TSX).toContain('data-header-skin="leather-chrome-20261129"');
    expect(TSX).toContain("data-membership={isVipActive ? 'vip' : 'standard'}");
    expect(TSX.match(/<img\b/g)).toHaveLength(1);
    expect(TSX).toContain('quilted-leather.810f7aa62d.avif');
    expect(TSX).toContain('quilted-leather.370c7d78b5.webp');
    expect(TSX).toContain('left-controls-atlas.47901110d3.avif');
    expect(TSX).toContain('left-controls-atlas.5e029390d4.webp');
    expect(TSX).toContain('right-icons-atlas.a496f231f1.avif');
    expect(TSX).toContain('right-icons-atlas.636628fb65.webp');
    // Asset URLs must flow via MEDIA_BASE CSS custom properties (never bare
    // url('/images/global-header/...') in CSS) so esbuild browser fixtures,
    // native root builds, and R2 VITE_MEDIA_BASE all resolve cleanly.
    expect(CSS).not.toMatch(/url\(\s*['"]?\/images\/global-header\//);
    expect(CSS).toContain('var(--ca-header-leather-webp)');
    expect(CSS).toContain('var(--ca-header-leather-image)');
    expect(CSS).toContain('var(--ca-header-left-webp)');
    expect(CSS).toContain('var(--ca-header-left-image)');
    expect(CSS).toContain('var(--ca-header-right-webp)');
    expect(CSS).toContain('var(--ca-header-right-image)');
  });

  it('keeps single-row responsive CSS Grid geometry, centered brand shine, and conditional VIP action count', () => {
    const headerRules = rulesFor('.header');
    expect(headerRules.length).toBeGreaterThanOrEqual(1);
    expect(headerRules[0].decls.get('--ca-header-surface-height')).toBe(
      'clamp(58px, 10.2vw, 168px)'
    );

    const frameRules = rulesFor('.frame');
    expect(frameRules.length).toBeGreaterThanOrEqual(2);
    expect(frameRules[0].decls.get('display')).toBe('grid');
    expect(frameRules[0].decls.get('--ca-header-action-count')).toBe('4');
    expect(frameRules[0].decls.get('height')).toBe('var(--ca-header-surface-height)');

    const vipRules = rulesFor(".frame[data-membership='vip']");
    expect(vipRules).toHaveLength(1);
    expect(vipRules[0].decls.get('--ca-header-action-count')).toBe('5');

    // Centered wordmark shine bound to track 2 (World Hub PR #3467).
    expect(CSS).toMatch(
      /\.frame::before,\s*\.frame::after\s*\{[^}]*grid-column:\s*2\s*\/\s*3[^}]*left:\s*50%[^}]*transform:\s*translateX\(-50%\)/
    );

    // Single-row phone layout (World Hub PR #3466) keeps 44px vertical targets.
    expect(CSS).toMatch(
      /@media\s*\(max-width:\s*599px\)[\s\S]*?\.artButton\s*\{[^}]*min-width:\s*24px;[^}]*min-height:\s*44px;/
    );
    expect(CSS).not.toMatch(/flex-direction:\s*column/);
  });

  it('the live portrait declares exactly one 1px chrome rim (#c6cbd0) and stays strictly circular and square', () => {
    const slots = rulesFor('.profileAvatarSlot');
    expect(slots).toHaveLength(1);
    const base = slots[0].decls;
    expect(base.get('border')).toBe('1px solid #c6cbd0');
    expect(base.get('box-sizing')).toBe('border-box');
    expect(base.get('border-radius')).toBe('50%');
    expect(base.get('aspect-ratio')).toBe('1');
    expect(base.get('height')).toBe('auto');
    expect(base.get('overflow')).toBe('hidden');
    expect(base.get('position')).toBe('relative');

    for (const forbidden of [
      'box-shadow',
      'outline',
      'filter',
      'mix-blend-mode',
      'background-image',
      'min-height',
      'transform',
      'top',
      'left',
    ]) {
      expect(base.has(forbidden), `forbidden ${forbidden} on .profileAvatarSlot`).toBe(false);
    }

    // Photo height comes from width + explicit aspect-ratio: 1 (World Hub PR #3472),
    // preventing WebKit and mobile responsive-image resets from distorting the portrait.
    const photos = rulesFor('.profileAvatarSlot > .profileAvatar');
    expect(photos).toHaveLength(1);
    const photo = photos[0].decls;
    expect(photo.get('width')).toBe('100%');
    expect(photo.get('height')).toBe('auto');
    expect(photo.get('aspect-ratio')).toBe('1');
    expect(photo.get('border')).toBe('0');
    expect(photo.get('border-radius')).toBe('50%');
    expect(photo.get('object-fit')).toBe('cover');
    expect(photo.get('object-position')).toBe('center');

    expect(TSX).toMatch(
      /<span className=\{styles\.profileAvatarSlot\}[^>]*>\s*<img[\s\S]*?className=\{styles\.profileAvatar\}/
    );
  });

  it('records the November 29 supersession in CSS, CLAUDE.md, and docs/LAWS.md so stale notes cannot revert it', () => {
    expect(RAW_CSS).toContain('THE HEADER PORTRAIT HAS ONE 1px CHROME RIM');
    expect(RAW_CSS).toContain('tests/the-header-portrait-frame-is-a-hairline.law.test.ts');
    const claude = read('CLAUDE.md');
    expect(claude).toContain('10.7b THE HEADER PORTRAIT HAS ONE 1px CHROME RIM');
    expect(claude).toContain('2026-11-29');
    const laws = read('docs/LAWS.md');
    expect(laws).toContain('2026-11-29');
    expect(laws).toContain('1px chrome rim');
  });
});
