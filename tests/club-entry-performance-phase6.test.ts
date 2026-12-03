import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '..');
const read = (file: string) => readFileSync(resolve(root, file), 'utf8');

describe('Phase 6 Club Entry visual and performance contracts', () => {
  it('ships the approved action artwork with semantic feature states and shortcuts', () => {
    const actionBar = read('src/components/home/ClubEntryActionBar.tsx');
    expect(actionBar).toContain('ClubEntryFlags');
    expect(actionBar).toContain('disabled={!flags.create_club}');
    expect(actionBar).toContain('disabled={!flags.find_player}');
    expect(actionBar).toContain('disabled={!flags.join_club}');
    expect(actionBar).toContain('aria-keyshortcuts="C"');
    expect(actionBar).toContain('aria-keyshortcuts="F"');
    expect(actionBar).toContain('aria-keyshortcuts="J"');
    const approved = resolve(
      root,
      'public/images/club-arena/approved-club-entry-action-pill-v1.webp'
    );
    expect(existsSync(approved)).toBe(true);
    expect(statSync(approved).size).toBeLessThanOrEqual(768 * 1024);
    expect(read('scripts/optimize-dist-media.mjs')).toContain(
      "{ prefix: 'images/club-arena/approved-club-entry-action-pill-v1.webp', maxDim: 0 }"
    );
  });

  it('honors reduced motion and increased contrast across the entry surfaces', () => {
    const homeCss = read('src/pages/HomePage.module.css');
    expect(homeCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(homeCss).toContain('@media (prefers-contrast: more)');
    for (const modal of ['CreateClubModal', 'FindPlayerModal', 'JoinClubModal']) {
      const css = read(`src/components/modals/${modal}.module.css`);
      expect(css).toContain('@media (prefers-reduced-motion: reduce)');
      expect(css).toContain('@media (prefers-contrast: more)');
    }
  });

  it('keeps the approved Nov 29 global Smarter.Poker leather & chrome assets lightweight, immutable and unobstructed', () => {
    const header = read('src/components/navigation/GlobalHeader.tsx');
    const headerCss = read('src/components/navigation/GlobalHeader.module.css');
    expect(header).toContain('data-header-skin="leather-chrome-20261129"');
    expect(header).not.toContain('global-header-desktop-black-v2.png');
    expect(header).not.toContain('global-header-mobile-v1.png');
    expect(header).not.toContain('vault-iris-emblem-v1');

    const expectedAssets: Record<string, string> = {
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
    };
    for (const [rel, sha] of Object.entries(expectedAssets)) {
      const fullPath = resolve(root, rel);
      expect(existsSync(fullPath), `missing ${rel}`).toBe(true);
      const bytes = readFileSync(fullPath);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(sha);
      expect(bytes.length).toBeLessThanOrEqual(64 * 1024);
      expect(header).toContain(rel.replace(/^public\/images\/global-header\//, ''));
    }
    expect(headerCss).toContain('var(--ca-header-leather-webp)');
    expect(headerCss).toContain('var(--ca-header-left-webp)');
    expect(headerCss).toContain('var(--ca-header-right-webp)');
    expect(headerCss).not.toMatch(/url\(\s*['"]?\/images\/global-header\//);
    expect(read('scripts/optimize-dist-media.mjs')).toContain(
      "{ prefix: 'images/global-header/', maxDim: 0 }"
    );
  });

  it('keeps production chunk budgets executable in the release gate', () => {
    expect(read('package.json')).toContain('check:club-entry-budgets');
    expect(read('scripts/check-club-entry-budgets.mjs')).toContain('gzipSync');
  });

  it('keeps the lobby route lazy instead of charging every deep link for it', () => {
    const optimizer = read('scripts/optimize-dist-media.mjs');
    expect(optimizer).not.toContain('injectLobbyPreload');
    expect(optimizer).not.toContain('modulepreloads ${chunk}');
  });
});
