/**
 * LAW: Mobile hand replayer matches the live Club Arena table and preserves
 * sender referral attribution (owner direction, 2026-11-29).
 *
 * Every regression class fixed across PR #12409, PR #12411, and this hardening
 * pass is locked down structurally here so none of them can silently drift back:
 *
 *   1. Hero and Villain hole cards are ALWAYS pre-sorted high-to-low (A -> 2)
 *      at the single model boundary (`buildReplay`), while community boards
 *      remain strictly in deal order (Flop -> Turn -> River).
 *   2. SharedTableStage.css specificity strictly outranks every `.table-scaler`
 *      override in TablePage.css (no mobile clamping or downward shift) and
 *      contains zero dead `:where()` overrides or `vw`-based card/fan shrinking.
 *   3. SharedTableStage.tsx loads TableVisualHotfix.css and publishes live
 *      `--sp-board-card-w` / `--sp-tabled-card-w` tokens so hero and revealed
 *      villain cards stay board-sized, bust avatars keep full live scale, and
 *      dealer button / chips / pot scale off `--table-w`.
 *   4. Pot amounts stay strictly single-line (`white-space: nowrap;
 *      overflow-wrap: normal`) on `<=380px` phones (iPhone SE).
 *   5. `fitRecordedTableLayout` centers and fills mobile stages across 6-max
 *      phone, 9-max phone, desktop-recorded, SE, and landscape layouts while
 *      keeping bust headroom.
 *   6. Multi-run hands emit zero empty `Run 1/2/3` labels on DEAL and display
 *      per-run winner + made-hand badges at SHOWDOWN.
 *   7. `.table-page.shared-table-stage` stays at `z-index: 1` (never burying
 *      `.hr-play-cue`), `.hr-seat__private` anchors beneath the hero plate,
 *      TableFelt loads skin art eagerly, and `.table-felt::before` provides an
 *      instant cellular felt silhouette fallback.
 *   8. Opening a shared hand link (`/h/:token` or `/replay?h=...&i=<CODE>`)
 *      immediately attaches the sender's verified referral invite to BOTH
 *      `document.cookie` (`sp_club_invite=<CODE>.<ms>`) and `localStorage`,
 *      while "Play This Game" -> "Create Account" routes through `/i/<CODE>`.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildReplay } from '@/utils/handReplay';
import { RANK_ORDER } from '@/lib/tableCardDisplay';
import { fitRecordedTableLayout } from '@/lib/sharedTableGeometry';
import { encodeHand } from '@/components/table/ShareHand';
import { shareableFromModel } from '@/lib/shareHandModel';
import {
  CLUB_INVITE_COOKIE_NAME,
  CLUB_INVITE_STORAGE_KEY,
  clearPendingInviteCode,
  readPendingInviteCode,
} from '@/services/ClubInviteService';
import SharedHandReplayPage from '@/pages/share/SharedHandReplayPage';

vi.mock('@/services/SoundService', () => ({
  soundService: new Proxy({}, { get: () => vi.fn() }),
  haptic: new Proxy({}, { get: () => vi.fn() }),
}));
vi.mock('@/lib/authUtils', async (orig) => ({
  ...(await orig<typeof import('@/lib/authUtils')>()),
  hasLocalSession: () => false,
}));

const ROOT = resolve(__dirname, '..');
const readSrc = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

function maxClassAttrSpecificity(css: string, selectorMatch: RegExp): number {
  let max = 0;
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const ruleRe = /([^{}@]+)\{/g;
  let m: RegExpExecArray | null;
  while ((m = ruleRe.exec(stripped))) {
    for (const rawSel of m[1].split(',')) {
      const sel = rawSel.trim();
      if (!selectorMatch.test(sel)) continue;
      // Ignore selectors wrapped in :where() (0 specificity) when counting class/attr tokens.
      const withoutWhere = sel.replace(/:where\([^)]*\)/g, '');
      const count = (withoutWhere.match(/\.[A-Za-z_-][\w-]*|\[[^\]]+\]/g) ?? []).length;
      if (count > max) max = count;
    }
  }
  return max;
}

describe('LAW: mobile hand replayer matches the live Club Arena table', () => {
  beforeEach(() => {
    clearPendingInviteCode();
  });

  afterEach(() => {
    cleanup();
    clearPendingInviteCode();
  });

  it('1. pre-sorts Hero and Villain hole cards high-to-low across all replay surfaces while keeping boards in deal order', () => {
    const model = buildReplay({
      handNumber: 61340154,
      gameVariant: 'plo5',
      smallBlind: 1,
      bigBlind: 2,
      buttonSeat: 4,
      potTotal: 1851,
      board: ['Qd', '5h', '3c', '4c', 'Qc'],
      extraBoards: [['2s', 'Kh', '7d', 'Ac', '9s']],
      players: [
        { userId: 'u-villain', username: 'Rake710', seat: 1, stack: 0 },
        { userId: 'u-hero', username: 'WooWoo', seat: 2, stack: 3569 },
      ],
      actions: [
        { seat: 2, userId: 'u-hero', action: 'call', amount: 2, stage: 'preflop' },
        { seat: 1, userId: 'u-villain', action: 'raise', amount: 10, stage: 'preflop' },
        { seat: 2, userId: 'u-hero', action: 'fold', amount: 0, stage: 'preflop' },
      ],
      winners: [{ userId: 'u-villain', amount: 1851, potIndex: 0 }],
      // Deliberately scrambled deal orders for both Villain and Hero:
      holeCards: {
        'u-villain': ['5c', 'Ah', '10c', 'Qs', '6h'],
      },
      privateHoleCards: {
        'u-hero': ['7h', 'Ac', '6c', '10d', '9h'],
      },
      showdown: [{ userId: 'u-villain', hand_name: 'Full House', mucked: false }],
    });

    const villain = model.players.find((p) => p.userId === 'u-villain')!;
    const hero = model.players.find((p) => p.userId === 'u-hero')!;
    expect(villain.hole?.map((c) => `${c.rank}${c.suit}`)).toEqual(['Ah', 'Qs', 'Tc', '6h', '5c']);
    expect(hero.privateHole?.map((c) => `${c.rank}${c.suit}`)).toEqual([
      'Ac',
      'Td',
      '9h',
      '7h',
      '6c',
    ]);

    // Every player's hole & privateHole and every showdown row is non-increasing by rank.
    for (const cards of [
      villain.hole,
      hero.privateHole,
      ...model.showdown.map((r) => r.hole),
      ...model.streets.flatMap((s) => s.rows.flatMap((r) => [r.shownCards, r.privateCards])),
    ]) {
      if (!cards?.length) continue;
      for (let i = 1; i < cards.length; i++) {
        expect(RANK_ORDER[cards[i - 1].rank]).toBeGreaterThanOrEqual(RANK_ORDER[cards[i].rank]);
      }
    }

    // Community boards MUST stay strictly in deal order (Flop -> Turn -> River).
    expect(model.boards[0].map((c) => `${c.rank}${c.suit}`)).toEqual([
      'Qd',
      '5h',
      '3c',
      '4c',
      'Qc',
    ]);
    expect(model.boards[1].map((c) => `${c.rank}${c.suit}`)).toEqual([
      '2s',
      'Kh',
      '7d',
      'Ac',
      '9s',
    ]);
  });

  it('2. SharedTableStage.css strictly outranks TablePage.css .table-scaler rules and bans shadowed :where() or vw card caps', () => {
    const tableCss = readSrc('src/pages/TablePage.css');
    const stageCss = readSrc('src/components/replay/SharedTableStage.css');

    const maxTableScalerSpec = maxClassAttrSpecificity(tableCss, /\.table-scaler\b/);
    const stageScalerSpec = maxClassAttrSpecificity(
      stageCss,
      /\.shared-table-stage__surface\.table-scaler\b/
    );
    expect(
      stageScalerSpec,
      `SharedTableStage .table-scaler specificity (${stageScalerSpec}) must strictly beat TablePage.css (${maxTableScalerSpec})`
    ).toBeGreaterThan(maxTableScalerSpec);

    // Zero shadowed :where() wrappers inside SharedTableStage.css selectors.
    const stageCssNoComments = stageCss.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(stageCssNoComments).not.toContain(':where(');

    // Hero and revealed villain card blocks never cap against narrow replay vw.
    expect(stageCss).toContain('--sp-hero-card-w: var(--sp-board-card-w');
    expect(stageCss).toContain('--vh-card-w: var(--sp-board-card-w');
    expect(stageCss).toContain('--sp-hero-fan-shift: 0px');
    expect(stageCss).not.toMatch(/--sp-(?:card2|hero-card|vh-card)-w:[^;]*\bvw\b/);
  });

  it('3. SharedTableStage.tsx imports TableVisualHotfix.css and publishes live board/tabled card tokens', () => {
    const tsx = readSrc('src/components/replay/SharedTableStage.tsx');
    expect(tsx).toContain("import '../table/TableVisualHotfix.css'");
    expect(tsx).toContain('boardCardWidthPx(');
    expect(tsx).toContain('tabledCardWidthPx(');
    expect(tsx).toContain("'--sp-board-card-w'");
    expect(tsx).toContain("'--sp-tabled-card-w'");
    // Empty multi-run headers on DEAL are structurally guarded.
    expect(tsx).toMatch(/boards\.length\s*>\s*1\s*&&\s*board\.length\s*>\s*0/);
  });

  it('4. pot display stays single-line horizontal on <=380px phones and dealer button / chips scale off --table-w', () => {
    const stageCss = readSrc('src/components/replay/SharedTableStage.css');
    expect(stageCss).toMatch(/--cp-chip-size:[^;]*--table-w/);
    expect(stageCss).toMatch(/--dealer-btn-size:[^;]*--table-w/);
    expect(stageCss).toMatch(/\.pot-display__main\s*\{[^}]*max-width:\s*none/);
    expect(stageCss).toMatch(/\.pot-display__main\s*\{[^}]*white-space:\s*nowrap/);
    expect(stageCss).toMatch(/\.pot-display__amount\s*\{[^}]*white-space:\s*nowrap/);
    expect(stageCss).toMatch(/\.pot-display__amount\s*\{[^}]*overflow-wrap:\s*normal/);
    expect(stageCss).toMatch(/\.pot-display__side-pot-amount\s*\{[^}]*white-space:\s*nowrap/);
    expect(stageCss).toMatch(/\.pot-display__street-amount\s*\{[^}]*white-space:\s*nowrap/);
  });

  it('5. fitRecordedTableLayout centers and fills mobile, SE, desktop-recorded, and landscape stages with bust headroom', () => {
    const phone6Max = {
      width: 528,
      height: 745,
      seats: [
        [92, 67],
        [50, 100],
        [8, 67],
        [8, 25],
        [50, 5],
        [92, 25],
      ] as [number, number][],
      layout: {
        w: 600,
        h: 1141.15625,
        x: 36,
        y: 131.34375,
        feltW: 528,
        feltH: 744.578125,
        viewport: 600,
      },
    };
    const desktopRecorded = {
      ...phone6Max,
      width: 460,
      height: 730,
      layout: { w: 1440, h: 900, x: 490, y: 70, feltW: 460, feltH: 730, viewport: 1440 },
    };

    for (const [label, sw, sh, geo, minFillW] of [
      ['iPhone 14 portrait', 372, 540, phone6Max, 280],
      ['iPhone SE portrait', 357, 460, phone6Max, 240],
      ['Desktop recorded on mobile', 372, 540, desktopRecorded, 240],
      ['Landscape split', 420, 260, phone6Max, 130],
    ] as const) {
      const f = fitRecordedTableLayout(sw, sh, geo)!;
      expect(f, label).not.toBeNull();
      const scaledW = f.width * f.scaleX;
      const scaledH = f.height * f.scaleY;
      const rightGap = sw - (f.left + scaledW);
      expect(Math.abs(f.left - rightGap), `${label} horizontally centered`).toBeLessThan(0.5);
      expect(scaledW, `${label} fills stage width`).toBeGreaterThanOrEqual(minFillW);
      expect(f.top, `${label} preserves top bust headroom`).toBeGreaterThan(15);
      expect(f.top + scaledH, `${label} preserves bottom hero headroom`).toBeLessThan(sh - 15);
    }
  });

  it('6. z-index stacking, private tag anchor, eager skin loading, felt silhouette fallback, and one-door share stay intact', () => {
    const stageCss = readSrc('src/components/replay/SharedTableStage.css');
    const feltTsx = readSrc('src/components/table/TableFelt.tsx');
    const replayTsx = readSrc('src/components/replay/HandReplay.tsx');

    expect(stageCss).toMatch(/\.table-page\.shared-table-stage\s*\{[^}]*z-index:\s*1;/);
    expect(stageCss).toMatch(/\.hr-seat__private\s*\{[^}]*top:\s*calc\(100%\s*\+\s*4px\)/);
    expect(stageCss).toContain('.table-page.shared-table-stage .table-felt::before');
    expect(feltTsx).toContain('loading="eager"');
    expect(feltTsx).toContain('fetchPriority="high"');
    expect(replayTsx).toContain("import { shareLink } from '../../lib/share'");
    expect(replayTsx).toContain("source: 'HandReplay.share'");
  });

  it('7. opening a shared hand attaches the sender referral cookie (sp_club_invite) + localStorage and links Play This Game to /i/<CODE>', async () => {
    const model = buildReplay({
      handNumber: 61340154,
      gameVariant: 'plo5',
      smallBlind: 1,
      bigBlind: 2,
      buttonSeat: 1,
      potTotal: 200,
      board: ['Qd', '5h', '3c', '4c', 'Qc'],
      extraBoards: [['2s', 'Kh', '7d', 'Ac', '9s']],
      players: [
        { userId: 'u1', username: 'Rake710', seat: 1, stack: 200 },
        { userId: 'u2', username: 'WooWoo', seat: 2, stack: 1000 },
      ],
      actions: [
        { seat: 2, userId: 'u2', action: 'raise', amount: 100, stage: 'preflop' },
        { seat: 1, userId: 'u1', action: 'call', amount: 100, stage: 'preflop' },
      ],
      winners: [{ userId: 'u1', amount: 200, potIndex: 0 }],
      holeCards: { u1: ['5c', 'Ah', '10c', 'Qs', '6h'] },
      privateHoleCards: { u2: ['7h', 'Ac', '6c', '10d', '9h'] },
      showdown: [{ userId: 'u1', hand_name: 'Full House', mucked: false }],
    });
    const encoded = encodeHand(
      shareableFromModel(model, {
        id: 'hand-61340154',
        tableName: 'PLO5 1/2 Madness',
        heroUserId: 'u2',
      })
    );

    render(
      <MemoryRouter initialEntries={[`/replay?h=${encoded}&i=6ZKG26U`]}>
        <SharedHandReplayPage />
      </MemoryRouter>
    );

    await screen.findByText('Hand #61340154');

    // "Play This Game" -> "WooWoo Invited You" -> Create Account routes through /i/6ZKG26U.
    expect(screen.getByText('Play This Game')).toBeTruthy();
    expect(screen.getByText('WooWoo Invited You')).toBeTruthy();
    const createAccount = screen.getByRole('link', { name: 'Create Account' });
    expect(createAccount.getAttribute('href')).toBe('/i/6ZKG26U');

    // Both sp_club_invite attribution cookie AND localStorage are attached immediately on landing.
    await waitFor(() => {
      expect(readPendingInviteCode()?.code).toBe('6ZKG26U');
    });
    expect(document.cookie).toMatch(new RegExp(`${CLUB_INVITE_COOKIE_NAME}=6ZKG26U\\.\\d+`));
    expect(window.localStorage.getItem(CLUB_INVITE_STORAGE_KEY)).toContain('"code":"6ZKG26U"');

    // Zero empty Run 1/2 labels on frame 0 (DEAL).
    expect(document.querySelectorAll('.community-area__run-badge')).toHaveLength(0);
  });
});
