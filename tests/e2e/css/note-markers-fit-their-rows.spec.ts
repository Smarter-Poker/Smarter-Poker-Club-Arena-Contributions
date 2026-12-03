/**
 * THE NOTE POST-IT FITS EVERY ROW IT SITS IN - measured in a real browser at
 * phone width (2026-12-02).
 *
 * The inline post-it (src/components/common/PlayerNoteMarker.tsx) is printed
 * beside a noted player's name on some twenty surfaces. The component tests
 * prove WHO is marked; they run in jsdom, which lays nothing out. This spec
 * renders each surface's row on its real stylesheets at 375 and 390 pixels,
 * with a 24-character name and a three-character one, once with the post-it
 * and once without, and holds the rendered result to five things:
 *
 *  - the post-it is wholly inside the viewport and inside its own row, and no
 *    clipping ancestor cuts into it;
 *  - it never covers the first character of the name or a neighbouring cell;
 *  - the row is the same height with and without it;
 *  - every other cell of the row is where it was without it, to the pixel,
 *    except the cells a surface lays out after the name on the same line,
 *    which may only move along that line;
 *  - the page never scrolls sideways;
 *  - where a tap on the post-it opens the note (2026-12-02), the whole 44px
 *    square around the glyph takes the tap, nothing clips or covers it, it
 *    overlaps no other control, and a real tap near its edge opens the note;
 *    everywhere else the post-it is not a button.
 *
 * A name that was clipped with an ellipsis is still clipped, never pushed out.
 *
 * It needs no login and no dev server. Each family of surfaces is one esbuild
 * bundle (tests/e2e/helpers/note-marker-surfaces-fixture.mjs) of the files in
 * tests/e2e/support/noteMarkerSurfaces/: the real component where it mounts
 * from props alone (hand review, the member card, the My Players card, the
 * painted console), and otherwise the component's own row markup around the
 * real PlayerNoteMarker and the real stylesheets. Only the note lookup and
 * account I/O are stubbed.
 */
import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { noteMarkerSurfacesFixture } from '../helpers/note-marker-surfaces-fixture.mjs';

interface SurfaceSpec {
  id: string;
  /** The surface's rows; the first printing each name is measured. */
  row: string;
  /** The element that holds the name text, inside the row. */
  name: string;
  /** Every other cell of the row, inside the row. */
  cells: string;
  /** Cells that follow the name on its own line and may move along it. */
  inline?: string;
  /**
   * A tap on the post-it opens the note here (2026-12-02): each measured
   * post-it carries its 44px button. Surfaces without it must carry none.
   */
  opens?: boolean;
  /** Cells that share the name's column and may widen with it, never move. */
  stretch?: string;
  /**
   * The post-it is pinned to the corner of a tile that prints no name (the
   * lobby seat map) and overhangs it by design: the rows are the first two
   * tiles, and the post-it must stay inside this ancestor instead.
   */
  corner?: string;
}

interface FamilySpec {
  family: string;
  /** A tab to open before measuring (hand review). */
  tab?: string;
  surfaces: SurfaceSpec[];
}

/** The names every family prints (tests/e2e/support/noteMarkerSurfaces/shared.tsx). */
const LONG_NAME = 'Maximilian_Alexander_VII';
const SHORT_NAME = 'Ace';

const within = (id: string, selector: string) => `[data-surface="${id}"] ${selector}`;

const FAMILIES: FamilySpec[] = [
  {
    family: 'tournament',
    surfaces: [
      {
        id: 'entries',
        row: within('entries', '.et-row'),
        name: '.tl-name',
        cells: '.et-ordinal, .tl-avatar, .et-id, .et-marks',
      },
      {
        id: 'ranking',
        row: within('ranking', '.rk-row'),
        name: '.tl-name',
        cells:
          '.rk-rank, .rk-avatar, .rk-subline, .rk-meter, .rk-nums, .rk-nameline > :not(.tl-name)',
        inline: '.rk-nameline > :not(.tl-name)',
      },
      {
        id: 'rewards-satellite',
        row: within('rewards-satellite', '.rw-row'),
        name: '.tl-name',
        cells: '.rw-rank, .rw-tag, .rw-prize',
        inline: '.rw-tag',
      },
      {
        id: 'rewards-ladder',
        row: within('rewards-ladder', '.rw-row'),
        name: '.tl-name',
        cells: '.rw-rank, .rw-who > .rw-pct, .rw-tag, .rw-award',
        // The percentage stands in the name's column (.rw-who stretches it).
        stretch: '.rw-who > .rw-pct',
        inline: '.rw-tag',
      },
      {
        id: 'rewards-bounty',
        row: within('rewards-bounty', '.rw-row'),
        name: '.tl-name',
        cells: '.rw-rank, .rw-award',
      },
      {
        id: 'unions',
        row: within('unions', '.un-player'),
        name: '.tl-name',
        cells: '.un-face, .tl-sub, .tl-badge',
      },
      {
        id: 'my-players',
        row: within('my-players', '.mp-card__row'),
        name: '.mp-card__name',
        cells: '.player-avatar, .mp-card__status',
      },
    ],
  },
  {
    family: 'watchDialog',
    surfaces: [
      {
        id: 'watch-dialog',
        row: within('watch-dialog', '.rk-modal__player'),
        name: '.tl-name',
        cells: '.tl-avatar, .tl-sub, .rk-modal__stack',
      },
    ],
  },
];

FAMILIES.push(
  {
    family: 'hand',
    tab: 'Hand Summary',
    surfaces: [
      {
        id: 'previous-hand-summary',
        row: '.hdm-sd:not(.is-you)',
        name: '.hdm-sd__name',
        cells: '.hdm-sd__pos, .hdm-sd__cards',
      },
    ],
  },
  {
    family: 'hand',
    tab: 'Hand Detail',
    surfaces: [
      {
        id: 'hand-detail-action',
        row: '.hdv__row:not(:has(.hdv__name.is-you))',
        name: '.hdv__name',
        cells: '.hdv__pos, .hdv__act, .hdv__cards, .hdv__amt, .hdv__stack',
      },
      {
        id: 'hand-detail-showdown',
        row: '.hdv__sd:not(:has(.hdv__name.is-you))',
        name: '.hdv__name',
        cells: '.hdv__sd-holerow, .hdv__sd-made, .hdv__sd-right',
      },
    ],
  }
);

FAMILIES.push(
  {
    family: 'lobby',
    surfaces: [
      {
        id: 'lobby-seat',
        row: within('lobby-seat', '.glp__seat'),
        name: 'em',
        cells: 'i, em, .player-avatar',
        corner: '.glp__seatmap',
      },
      {
        id: 'lobby-waitlist',
        row: within('lobby-waitlist', '.glp__waitlist li'),
        name: '.glp__wl-name',
        cells: '.glp__wl-pos, .glp__wl-time',
      },
    ],
  },
  {
    family: 'findPlayer',
    surfaces: [
      {
        id: 'find-suggestion',
        row: within('find-suggestion', '[role="option"]'),
        name: 'span:first-child',
        cells: 'span:not(:first-child):not([data-testid])',
        inline: 'span:not(:first-child):not([data-testid])',
      },
      {
        id: 'find-result',
        row: within('find-result', 'article > button'),
        name: 'span:first-child',
        cells: 'span:not(:first-child):not([data-testid])',
        inline: 'span:not(:first-child):not([data-testid])',
      },
    ],
  },
  {
    family: 'profile',
    surfaces: [
      {
        id: 'profile-header',
        opens: true,
        row: within('profile-header', 'header > div'),
        name: 'h1',
        cells: '.player-avatar, h1 ~ *',
      },
    ],
  },
  {
    family: 'infoPanel',
    surfaces: [
      {
        id: 'info-panel-ranking',
        row: within('info-panel-ranking', 'tbody tr'),
        name: '.tip__name',
        cells: 'td:not(.tip__name)',
      },
    ],
  },
  {
    family: 'ops',
    surfaces: [
      {
        id: 'ops-seated',
        opens: true,
        row: within('ops-seated', '[data-row]'),
        name: '[data-name]',
        cells: '[data-cell]',
        stretch: '[data-name] + [data-cell]',
      },
    ],
  },
  {
    family: 'search',
    surfaces: [
      {
        id: 'search-player',
        row: within('search-player', 'article'),
        name: 'strong',
        cells: 'img, strong + span, strong ~ span, article > div, button > span > span:last-child',
        inline: 'strong + span',
      },
    ],
  },
  {
    family: 'friends',
    surfaces: [
      {
        id: 'friend-row',
        row: within('friend-row', '.friend-row'),
        name: 'strong',
        cells: '.friend-avatar, small, .friend-actions',
        stretch: 'small',
      },
      {
        id: 'friend-request',
        row: within('friend-request', '.friends-request-row'),
        name: 'strong',
        cells: '.friend-avatar, small, .friends-request-actions',
        stretch: 'small',
      },
    ],
  },
  {
    family: 'friendPanel',
    surfaces: [
      {
        id: 'friend-panel',
        row: within('friend-panel', 'div:has(> .player-avatar)'),
        name: '.player-avatar + div > span:first-child',
        cells: '.player-avatar, .player-avatar + div > span:last-child, button',
      },
    ],
  },
  {
    family: 'invitePicker',
    surfaces: [
      {
        id: 'invite-picker',
        row: within('invite-picker', '.friend-invite-picker__row'),
        name: '.friend-invite-picker__name',
        cells:
          '.friend-invite-picker__avatar-wrap, .friend-invite-picker__sub, .friend-invite-picker__invite-btn',
      },
    ],
  },
  {
    family: 'leaderboard',
    surfaces: [
      {
        id: 'leaderboard-podium',
        row: within('leaderboard-podium', '.podium-place'),
        name: '.entry-name',
        cells: '.entry-rank, .player-avatar, .entry-vip-tag, .entry-value',
      },
      {
        id: 'leaderboard-row',
        row: within('leaderboard-row', '.leaderboard-entry'),
        name: '.entry-name',
        cells: '.entry-rank, .entry-avatar, .entry-vip-tag, .hot-streak-badge, .entry-value',
        inline: '.entry-vip-tag, .hot-streak-badge',
      },
      {
        id: 'leaderboard-tournament-stats',
        row: within('leaderboard-tournament-stats', '.tournament-stats-entry'),
        name: '.player-name',
        cells: '.rank-badge, .entry-avatar, .stats-cell:not(.player-cell)',
      },
    ],
  },
  {
    family: 'members',
    surfaces: [
      {
        id: 'member-card',
        row: within('member-card', '.member-row'),
        name: '.member-alias',
        cells:
          '.member-avatar, .member-username, .member-upline, .member-subline, .member-simple-balance',
        inline: '.member-username',
      },
    ],
  },
  {
    family: 'nemesis',
    surfaces: [
      {
        id: 'nemesis-card',
        row: within('nemesis-card', '.nemesis-card'),
        name: '.nemesis-name',
        cells: '.nemesis-kind, .nemesis-avatar, .nemesis-amount, .nemesis-meta',
      },
    ],
  }
);

/** Entrance animations scale a dialog while it opens; measure the resting page. */
const STILL =
  '*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition-duration:0s!important;transition-delay:0s!important}';

const VIEWPORTS = [
  { width: 375, height: 667 },
  { width: 390, height: 844 },
];

type Box = { x: number; y: number; w: number; h: number };
interface RowMeasure {
  row: Box;
  name: Box;
  nameClipped: boolean;
  /** The line boxes of the name's own text. */
  text: Box[];
  cells: { box: Box; inline: boolean; stretch: boolean }[];
  /** The ancestor a corner post-it must stay inside. */
  bounds: Box | null;
  /** The glyph's painted bounds, tilt included. */
  marker: Box | null;
  /** The glyph's own square, before the tilt. */
  square: Box | null;
  /** How far any clipping ancestor cuts into the post-it, in px. */
  markerClippedBy: number;
  /** A scrolling ancestor of the post-it has to scroll sideways. */
  scrollsSideways: boolean;
}
interface Measure {
  rows: RowMeasure[];
  /** Height of the whole list the rows sit in. */
  listHeight: number;
  scrollWidth: number;
  clientWidth: number;
  viewport: { w: number; h: number };
}

async function measure(page: Page, surface: SurfaceSpec): Promise<Measure> {
  const read = async (s: SurfaceSpec & { names: string[] }): Promise<Measure> => {
    const box = (r: DOMRect) => ({ x: r.left, y: r.top, w: r.width, h: r.height });
    // The first row printing each name: the long one, then the short one.
    const all = Array.from(document.querySelectorAll<HTMLElement>(s.row));
    const picked = s.corner
      ? all.slice(0, 2)
      : s.names
          .map((wanted) =>
            all.find((row) => {
              const cell = row.querySelector(s.name);
              const own = Array.from(cell?.childNodes ?? [])
                .filter((node) => node.nodeType === Node.TEXT_NODE)
                .map((node) => node.textContent ?? '')
                .join(' ');
              return own.split(/\s+/).includes(wanted);
            })
          )
          .filter((row): row is HTMLElement => !!row);
    // A row a surface marks `content-visibility: auto` (the Previous Hand
    // summary) is laid out only while it is near the viewport; off screen its
    // contents are skipped and it measures as its placeholder height. Bring
    // the measured rows on screen and wait, frame by frame, until the browser
    // has rendered every cell inside them. Two fixed frames were not always
    // enough in WebKit: a row still skipped when it was read measured 69.6px
    // short (its 54px placeholder), and the comparison failed about one run
    // in ten at 375px. A row that never renders is reported as that, not as a
    // height difference.
    const frame = () => new Promise((done) => requestAnimationFrame(() => done(null)));
    const skipped = (row: HTMLElement) =>
      Array.from(row.querySelectorAll<HTMLElement>(`${s.name}, ${s.cells}`)).some(
        // Rendered when content-visibility is ignored, not when it counts:
        // skipped by it, as opposed to a cell that is simply not displayed.
        (cell) =>
          typeof cell.checkVisibility === 'function' &&
          cell.checkVisibility() &&
          !cell.checkVisibility({ contentVisibilityAuto: true })
      );
    // Relevance is decided at the next rendering update, so a check made in
    // the same task as a scroll would read the state from before it.
    picked[0]?.scrollIntoView({ block: 'center' });
    await frame();
    await frame();
    let settled = false;
    for (let tries = 0; tries < 120 && !settled; tries += 1) {
      const waiting = picked.find(skipped);
      if (!waiting) settled = true;
      else {
        // Scrolled to the nearest edge, which keeps the rows already on
        // screen there.
        waiting.scrollIntoView({ block: 'nearest' });
        await frame();
        await frame();
      }
    }
    if (!settled) throw new Error(`${s.id}: a measured row was never rendered`);
    const rows = picked.map((row) => {
      const name = row.querySelector<HTMLElement>(s.name);
      if (!name) throw new Error(`${s.id}: no name cell (${s.name})`);
      // The glyph itself: the marker's own box is a strip of padding.
      const marker = row.querySelector<SVGElement>('[data-testid="player-note-marker"] svg');
      const inline = new Set(s.inline ? Array.from(row.querySelectorAll(s.inline)) : []);
      const stretch = new Set(s.stretch ? Array.from(row.querySelectorAll(s.stretch)) : []);
      // Every line box of the name's own text (the text nodes directly inside
      // the name cell), so the post-it is held clear of all of it.
      const text: ReturnType<typeof box>[] = [];
      for (const node of Array.from(name.childNodes)) {
        if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
        const range = document.createRange();
        // The printed characters only: a leading or trailing space has a box
        // and no ink.
        const raw = node.textContent;
        range.setStart(node, raw.length - raw.trimStart().length);
        range.setEnd(node, raw.trimEnd().length);
        for (const rect of Array.from(range.getClientRects())) text.push(box(rect));
      }
      let markerClippedBy = 0;
      let scrollsSideways = false;
      let square: ReturnType<typeof box> | null = null;
      if (marker) {
        // The post-it's own square, before its eight-degree tilt widens the box.
        const m = marker.getBoundingClientRect();
        const cx = m.left + m.width / 2;
        const cy = m.top + m.height / 2;
        const side = parseFloat(getComputedStyle(marker).width) / 2;
        const half = { w: side, h: side };
        square = { x: cx - side, y: cy - side, w: side * 2, h: side * 2 };
        for (let el = marker.parentElement?.parentElement; el; el = el.parentElement) {
          const style = getComputedStyle(el);
          // A scroller only hides what is scrolled away; a clip cuts for good.
          const clipsX = /hidden|clip/.test(style.overflowX);
          const clipsY = /hidden|clip/.test(style.overflowY);
          if (/auto|scroll/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1)
            scrollsSideways = true;
          if (!clipsX && !clipsY) continue;
          const c = el.getBoundingClientRect();
          markerClippedBy = Math.max(
            markerClippedBy,
            clipsX ? c.left - (cx - half.w) : 0,
            clipsX ? cx + half.w - c.right : 0,
            clipsY ? c.top - (cy - half.h) : 0,
            clipsY ? cy + half.h - c.bottom : 0
          );
        }
      }
      return {
        row: box(row.getBoundingClientRect()),
        name: box(name.getBoundingClientRect()),
        nameClipped: name.scrollWidth > name.clientWidth + 1,
        text,
        cells: Array.from(row.querySelectorAll<HTMLElement>(s.cells))
          .filter((cell) => cell.getClientRects().length > 0)
          .map((cell) => ({
            box: box(cell.getBoundingClientRect()),
            inline: inline.has(cell),
            stretch: stretch.has(cell),
          })),
        bounds: s.corner ? box(row.closest(s.corner)!.getBoundingClientRect()) : null,
        marker: marker ? box(marker.getBoundingClientRect()) : null,
        square,
        markerClippedBy,
        scrollsSideways,
      };
    });
    const list = document.querySelector<HTMLElement>(s.row)?.closest<HTMLElement>('[data-surface]');
    return {
      rows,
      listHeight: list ? list.getBoundingClientRect().height : 0,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      viewport: { w: window.innerWidth, h: window.innerHeight },
    };
  };
  const arg = { ...surface, names: [LONG_NAME, SHORT_NAME] };
  // The read brings the rows on screen and waits until they are rendered.
  return page.evaluate(read, arg);
}

/** Overlap of two boxes along both axes, in px (0 when they do not meet). */
function overlap(a: Box, b: Box): number {
  const x = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const y = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return x > 0 && y > 0 ? Math.min(x, y) : 0;
}

/**
 * TAP TO OPEN (2026-12-02). Where a surface lets a tap on the post-it open
 * the note, the post-it carries a 44px button laid over the glyph. For each
 * such button in the measured rows: the share of its square a tap really
 * lands on (a clipping ancestor or a covering element takes the rest), and
 * every other control of the page its square overlaps, another post-it's
 * included. A tap meant for a neighbouring control must never open a note.
 */
interface HitMeasure {
  buttons: {
    /** The button's centre less the glyph's, in px. */
    offset: { x: number; y: number } | null;
    box: Box;
    /** Of a 9 by 9 grid over the square, the points a tap lands on it. */
    ownShare: number;
    /** The widest and tallest run of grid points that land on it, in px. */
    reach: { w: number; h: number };
    conflicts: { control: string; overlap: number }[];
  }[];
}

async function measureHits(page: Page, surface: SurfaceSpec): Promise<HitMeasure> {
  return page.evaluate(async (s) => {
    const frame = () => new Promise((done) => requestAnimationFrame(() => done(null)));
    const box = (r: DOMRect) => ({ x: r.left, y: r.top, w: r.width, h: r.height });
    const CONTROL =
      'button, a[href], [role="button"], [role="option"], [role="tab"], input, select, textarea, summary, label, [onclick], [tabindex]:not([tabindex="-1"])';
    const rows = Array.from(document.querySelectorAll<HTMLElement>(s.row)).filter((row) =>
      row.querySelector('.player-note-marker__open')
    );
    const buttons = [];
    for (const row of rows.slice(0, 2)) {
      const button = row.querySelector<HTMLElement>('.player-note-marker__open')!;
      button.scrollIntoView({ block: 'center' });
      await frame();
      await frame();
      const b = button.getBoundingClientRect();
      const N = 9;
      const step = { x: (b.width - 1) / (N - 1), y: (b.height - 1) / (N - 1) };
      const lands: boolean[][] = [];
      let landed = 0;
      for (let j = 0; j < N; j += 1) {
        lands.push([]);
        for (let i = 0; i < N; i += 1) {
          const hit = document.elementFromPoint(
            b.left + 0.5 + i * step.x,
            b.top + 0.5 + j * step.y
          );
          const own = hit === button;
          lands[j].push(own);
          if (own) landed += 1;
        }
      }
      // The widest row and the tallest column of points that land, as px.
      let runW = 0;
      let runH = 0;
      for (let j = 0; j < N; j += 1) {
        let run = 0;
        for (let i = 0; i < N; i += 1) {
          run = lands[j][i] ? run + 1 : 0;
          runW = Math.max(runW, run);
        }
      }
      for (let i = 0; i < N; i += 1) {
        let run = 0;
        for (let j = 0; j < N; j += 1) {
          run = lands[j][i] ? run + 1 : 0;
          runH = Math.max(runH, run);
        }
      }
      const conflicts = [];
      for (const other of Array.from(document.querySelectorAll<HTMLElement>(CONTROL))) {
        if (other === button || other.contains(button) || button.contains(other)) continue;
        if (other.getClientRects().length === 0) continue;
        const o = other.getBoundingClientRect();
        const x = Math.min(b.right, o.right) - Math.max(b.left, o.left);
        const y = Math.min(b.bottom, o.bottom) - Math.max(b.top, o.top);
        if (x > 0.5 && y > 0.5)
          conflicts.push({
            control: `${other.tagName.toLowerCase()}.${String(other.className).slice(0, 60)}`,
            overlap: Math.min(x, y),
          });
      }
      const glyph = button.parentElement?.querySelector('svg')?.getBoundingClientRect();
      buttons.push({
        offset: glyph
          ? {
              x: b.left + b.width / 2 - (glyph.left + glyph.width / 2),
              y: b.top + b.height / 2 - (glyph.top + glyph.height / 2),
            }
          : null,
        box: box(b),
        ownShare: landed / (N * N),
        reach: {
          w: runW <= 1 ? 0 : (runW - 1) * step.x + 1,
          h: runH <= 1 ? 0 : (runH - 1) * step.y + 1,
        },
        conflicts,
      });
    }
    return { buttons };
  }, surface);
}

/* THE PRODUCTION FONT (2026-12-03). Every surface here is measured in Inter,
   the face production serves (`--font-sans` in src/styles/globals.css, from
   ca-static's fonts.css), never in whatever the runner's fontconfig maps
   `sans-serif` to. Until this date the fixture asked for `system-ui`: on a
   Mac and in a container with Inter installed that resolved to Inter, but on
   the Ubuntu CI runners it was DejaVu Sans, a wider face production never
   draws, so a short name with its post-it sat a few pixels past a wrap point
   that does not exist on any player's screen (rewards rows, CI only). The
   same embed as tests/e2e/support/observerAvatarSizingCases.ts. */
let interFace: Promise<string> | undefined;
function productionInter(page: Page) {
  interFace ??= (async () => {
    const sheet = await page.request.get('https://ca-static.smarter.poker/fonts/fonts.css');
    expect(sheet.ok(), 'the production font sheet is readable').toBe(true);
    const face = [...(await sheet.text()).matchAll(/@font-face\s*\{[^}]+\}/g)]
      .map((m) => m[0])
      .find((f) => f.includes("font-family: 'Inter'") && f.includes('U+0000-00FF'));
    expect(face, 'the production sheet carries the Latin Inter face').toBeTruthy();
    const url = /url\(([^)]+)\)/.exec(face!)![1];
    const font = await page.request.get(
      new URL(url.replace('/hub/club-arena/', '/'), 'https://ca-static.smarter.poker').href
    );
    expect(font.ok(), 'the production Inter file is readable').toBe(true);
    return face!
      .replace(/font-weight:\s*\d+;/, 'font-weight: 100 900;')
      .replace(url, `data:font/woff2;base64,${(await font.body()).toString('base64')}`);
  })();
  return interFace;
}

async function open(page: Page, spec: FamilySpec, noted: boolean) {
  await page.evaluate((on) => {
    (globalThis as unknown as { __NOTE_COLOR: string }).__NOTE_COLOR = 'yellow';
    (window as unknown as { mountFamily: (noted: boolean) => void }).mountFamily(on);
  }, noted);
  if (spec.tab) await page.getByRole('tab', { name: spec.tab, exact: true }).click();
  // Web fonts are requested by the first layout; measure only once they and
  // the layout they cause have settled.
  await page.evaluate(async () => {
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    await document.fonts.ready;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
}

for (const spec of FAMILIES)
  for (const viewport of VIEWPORTS)
    test(`${spec.family}${spec.tab ? `, ${spec.tab}` : ''} at ${viewport.width}px: the post-it fits its row and moves nothing`, async ({
      page,
    }) => {
      // The first test of a family in a worker bundles its real components
      // (the hand family is the largest); measured at 26.6s on a two-core
      // WebKit run, so the default 30s left no headroom.
      test.setTimeout(60_000);
      const fixture = await noteMarkerSurfacesFixture(spec.family);
      await page.setViewportSize(viewport);
      await page.route('http://note-markers.fixture/**', async (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (fixture.assets[pathname]) return route.fulfill({ body: fixture.assets[pathname] });
        if (pathname === '/')
          return route.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>',
          });
        try {
          return await route.fulfill({ path: resolve('public', pathname.slice(1)) });
        } catch {
          return route.fulfill({ status: 404, body: '' });
        }
      });
      await page.goto('http://note-markers.fixture/');
      await page.addStyleTag({
        content: `${await productionInter(page)}html,body{margin:0;background:#05070b;color:#e8edf5;font-family:'Inter',sans-serif}*,*::before,*::after{box-sizing:border-box}${fixture.css}${STILL}`,
      });
      await page.addScriptTag({ content: fixture.javascript });

      await open(page, spec, true); // warm the fonts and the art
      expect(
        await page.evaluate(async () => {
          await document.fonts.load("700 14px 'Inter'");
          return document.fonts.check("700 14px 'Inter'");
        }),
        'measured in the production Inter, not a runner fallback'
      ).toBe(true);
      await open(page, spec, false);
      const plain = new Map<string, Measure>();
      for (const surface of spec.surfaces) plain.set(surface.id, await measure(page, surface));

      await open(page, spec, true);
      // NOTE_MARKER_SHOTS=<dir> keeps a picture of every surface for a person
      // to look at; the assertions below never read a picture.
      const shots = process.env.NOTE_MARKER_SHOTS;
      const shot = (name: string, fullPage: boolean) =>
        shots
          ? page.screenshot({ path: resolve(shots, `${name}-${viewport.width}.png`), fullPage })
          : Promise.resolve();
      await shot(`${spec.family}${spec.tab ? `-${spec.tab.replace(/\s+/g, '-')}` : ''}`, true);

      for (const surface of spec.surfaces) {
        const off = plain.get(surface.id)!;
        const on = await measure(page, surface);
        if (spec.tab) await shot(`${spec.family}-${surface.id}`, false);
        const at = (what: string, i: number) =>
          `${surface.id}, ${i === 0 ? 'long' : 'short'} name, ${viewport.width}px: ${what}`;

        expect(on.rows.length, `${surface.id}: two rows, the long name then the short`).toBe(2);
        expect(off.rows.length, `${surface.id}: the same rows without the post-it`).toBe(2);
        expect(on.scrollWidth, `${surface.id}: no sideways scroll`).toBe(on.clientWidth);
        expect(
          off.rows.every((row) => row.marker === null),
          `${surface.id}: unmarked baseline`
        ).toBe(true);
        expect(
          Math.abs(on.listHeight - off.listHeight),
          `${surface.id}: the list is as tall as it was`
        ).toBeLessThanOrEqual(1);

        on.rows.forEach((row, i) => {
          const before = off.rows[i];
          const marker = row.marker;
          const square = row.square;
          expect(marker, at('the post-it is drawn', i)).not.toBeNull();
          if (!marker || !square) return;
          const frame = row.bounds ?? row.row;

          // Inside the viewport, wholly.
          expect(marker.x, at('left edge on screen', i)).toBeGreaterThanOrEqual(0);
          expect(marker.x + marker.w, at('right edge on screen', i)).toBeLessThanOrEqual(
            on.viewport.w
          );
          expect(marker.w, at('has a size', i)).toBeGreaterThan(8);

          // Inside its row (a corner post-it overhangs its tile by design, so
          // its "row" is the map the tiles sit in), and cut by nothing.
          const slack = 1.5;
          expect(marker.x, at('inside the row, left', i)).toBeGreaterThanOrEqual(frame.x - slack);
          expect(marker.y, at('inside the row, top', i)).toBeGreaterThanOrEqual(frame.y - slack);
          expect(marker.x + marker.w, at('inside the row, right', i)).toBeLessThanOrEqual(
            frame.x + frame.w + slack
          );
          expect(marker.y + marker.h, at('inside the row, bottom', i)).toBeLessThanOrEqual(
            frame.y + frame.h + slack
          );
          expect(row.markerClippedBy, at('no ancestor clips the post-it', i)).toBeLessThanOrEqual(
            0.75
          );
          expect(row.scrollsSideways, at('no list scrolls sideways', i)).toBe(false);

          // Never over the name's first character or another cell.
          if (!surface.corner) {
            expect(row.text.length, at('the name has text', i)).toBeGreaterThan(0);
            for (const line of row.text)
              expect(overlap(square, line), at('clear of the name text', i)).toBeLessThanOrEqual(
                0.5
              );
          }
          row.cells.forEach((cell, c) => {
            if (surface.corner) return;
            expect(overlap(square, cell.box), at(`clear of cell ${c}`, i)).toBeLessThanOrEqual(0.5);
          });

          // The row keeps its height and its other cells keep their places.
          expect(
            Math.abs(row.row.h - before.row.h),
            at('row height unchanged', i)
          ).toBeLessThanOrEqual(1);
          expect(
            Math.abs(row.row.w - before.row.w),
            at('row width unchanged', i)
          ).toBeLessThanOrEqual(1);
          expect(row.cells.length, at('same cells', i)).toBe(before.cells.length);
          row.cells.forEach((cell, c) => {
            const was = before.cells[c].box;
            const where = at(`cell ${c}`, i);
            expect(
              Math.abs(cell.box.y - row.row.y - (was.y - before.row.y)),
              `${where} keeps its line`
            ).toBeLessThanOrEqual(1);
            expect(Math.abs(cell.box.h - was.h), `${where} keeps its height`).toBeLessThanOrEqual(
              1
            );
            if (cell.inline) {
              // Follows the name on its line: it may move right by no more
              // than the post-it and its gap, and never off the row.
              expect(
                cell.box.x - was.x,
                `${where} moves only with the name`
              ).toBeGreaterThanOrEqual(-1);
              expect(cell.box.x - was.x, `${where} moves only with the name`).toBeLessThanOrEqual(
                26
              );
              expect(cell.box.x + cell.box.w, `${where} stays in the row`).toBeLessThanOrEqual(
                row.row.x + row.row.w + 1
              );
            } else {
              expect(
                Math.abs(cell.box.x - row.row.x - (was.x - before.row.x)),
                `${where} keeps its place`
              ).toBeLessThanOrEqual(1);
              if (cell.stretch) {
                // Shares the name's column: it may widen with it, by no more
                // than the post-it and its gap.
                expect(
                  cell.box.w - was.w,
                  `${where} only widens with the name`
                ).toBeGreaterThanOrEqual(-1);
                expect(
                  cell.box.w - was.w,
                  `${where} only widens with the name`
                ).toBeLessThanOrEqual(26);
              } else {
                expect(
                  Math.abs(cell.box.w - was.w),
                  `${where} keeps its width`
                ).toBeLessThanOrEqual(1);
              }
            }
          });

          // A clipped name is still clipped, in the same box; it is never
          // pushed wider by the post-it.
          expect(
            row.name.x + row.name.w,
            at('the name stays inside the row', i)
          ).toBeLessThanOrEqual(row.row.x + row.row.w + 1);
          if (before.nameClipped)
            expect(row.nameClipped, at('a clipped name stays clipped', i)).toBe(true);
        });

        // Tap to open: where the surface opens the note from the post-it, the
        // whole 44 by 44 square around the glyph takes the tap, sits on the
        // glyph, and overlaps no other control; elsewhere there is no button.
        const hits = await measureHits(page, surface);
        if (process.env.NOTE_MARKER_HITS)
          console.log(`HITS ${surface.id} ${viewport.width}: ${JSON.stringify(hits)}`);
        if (!surface.opens) {
          expect(
            await page.locator(`${surface.row} .player-note-marker__open`).count(),
            `${surface.id}, ${viewport.width}px: the post-it is not a button here`
          ).toBe(0);
        } else {
          expect(hits.buttons.length, `${surface.id}: both post-its open the note`).toBe(2);
          hits.buttons.forEach((hit, i) => {
            const where = `${surface.id}, ${i === 0 ? 'long' : 'short'} name, ${viewport.width}px`;
            expect(hit.box.w, `${where}: the tap square is 44px wide`).toBeGreaterThanOrEqual(44);
            expect(hit.box.h, `${where}: the tap square is 44px tall`).toBeGreaterThanOrEqual(44);
            expect(hit.offset, `${where}: the square sits on the glyph`).not.toBeNull();
            expect(Math.abs(hit.offset!.x), `${where}: centred across the glyph`).toBeLessThan(0.5);
            expect(Math.abs(hit.offset!.y), `${where}: centred down the glyph`).toBeLessThan(0.5);
            // Nothing clips it and nothing covers it: a tap lands on it from
            // edge to edge (the rounded corners alone fall outside).
            expect(hit.reach.w, `${where}: a tap lands across all 44px`).toBeGreaterThanOrEqual(
              43.5
            );
            expect(hit.reach.h, `${where}: a tap lands down all 44px`).toBeGreaterThanOrEqual(43.5);
            expect(hit.ownShare, `${where}: nothing covers the square`).toBeGreaterThanOrEqual(0.9);
            expect(hit.conflicts, `${where}: the square overlaps no other control`).toEqual([]);
          });
          // A real tap well off the glyph, near the square's edge, opens it.
          const first = page.locator(`${surface.row} .player-note-marker__open`).first();
          await first.scrollIntoViewIfNeeded();
          const square = (await first.boundingBox())!;
          const opened = () =>
            page.evaluate(
              () => (globalThis as unknown as { __NOTE_OPENED?: number }).__NOTE_OPENED ?? 0
            );
          const before = await opened();
          await page.mouse.click(square.x + 6, square.y + square.height / 2 + 14);
          expect(await opened(), `${surface.id}: a tap near the edge opens the note`).toBe(
            before + 1
          );
        }
      }
    });
