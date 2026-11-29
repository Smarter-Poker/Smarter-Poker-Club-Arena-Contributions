import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyObservedActionTimes } from '@/lib/sharedTableAppearance';
import { readBoardTiming, recordedFrameOffsets } from '@/lib/sharedBoardTiming';
import { fitRecordedTableLayout, readTableGeometry } from '@/lib/sharedTableGeometry';
import { runWinnerLabel } from '@/utils/replayLabels';
import type { ReplayModel } from '@/utils/handReplay';
import { particleRandom, readSharedThrows, throwSeed } from '@/lib/sharedThrows';
import { magicEightBallAnswer } from '@/throwables/identity';
import type { ReplayFrame } from '@/utils/replayFrames';
import type { ShareableHand } from '@/components/table/ShareHand';

describe('the sender’s table presentation', () => {
  it('preserves observed times on both sides of the flop and after the final action', () => {
    const frames = [
      { key: 'deal', board: [] },
      { key: 'row-blind', row: {} },
      { key: 'row-call', row: { atMs: 1000 } },
      { key: 'street-flop', board: [{}, {}, {}] },
      { key: 'row-check', row: { atMs: 7160 } },
      { key: 'showdown', isShowdown: true },
    ] as ReplayFrame[];
    expect(recordedFrameOffsets(frames, { flop: 6700 }, () => 500, 9940)).toEqual([
      0, 500, 1000, 6700, 7160, 9940,
    ]);
    expect(readBoardTiming({ flop: 650, turn: 400 })).toBeUndefined();
  });

  it('matches archived voluntary actions in order even when the archive added blind posts', () => {
    const hand = {
      preflop: [
        { seat: 1, action: 'SB' },
        { seat: 2, action: 'CALL' },
      ],
    } as ShareableHand;
    applyObservedActionTimes(hand, { preflop: [{ seat: 2, action: 'CALL', atMs: 781 }] });
    expect(hand.preflop.map((row) => row.atMs)).toEqual([undefined, 781]);
    delete hand.preflop[1].atMs;
    applyObservedActionTimes(hand, { preflop: [{ seat: 1, action: 'CALL', atMs: 781 }] });
    expect(hand.preflop[1].atMs).toBeUndefined();
  });

  it('validates the viewport and each seat coordinate', () => {
    const geometry = {
      width: 378,
      height: 591,
      seats: [
        [50, 102],
        [50, 8],
      ],
    };
    expect(readTableGeometry(geometry)).toEqual(geometry);
    const layout = { w: 440, h: 620, x: 31, y: 12, feltW: 378, feltH: 591, viewport: 440 };
    expect(readTableGeometry({ ...geometry, layout })?.layout).toEqual(layout);
    expect(readTableGeometry({ ...geometry, layout: { ...layout, w: 0 } })?.layout).toBeUndefined();
    expect(
      readTableGeometry({
        ...geometry,
        seats: [
          [50, null],
          [0, 0],
        ],
      })
    ).toBeUndefined();
  });

  it('reproduces the same throwable particles and eight-ball answer from the recorded seed', () => {
    const id = 'a83e2287-4287-459b-9e28-643712aedda7';
    const seed = throwSeed(id);
    const wire = readSharedThrows([[1234, 1, 9, 'magic_8_ball', seed]])!;
    const a = particleRandom(seed);
    const b = particleRandom(wire[0][4]);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    expect(magicEightBallAnswer('replay', wire[0][4])).toEqual(magicEightBallAnswer(id));
    expect(readSharedThrows([[1234, 0, 9, 'magic_8_ball', seed]])).toBeUndefined();
  });
});

import { captureChip, readSharedChips, replayChip } from '@/lib/sharedChipFlights';
import { encodePresentation, decodePresentation } from '@/lib/sharedPresentationCodec';
import { readSharedDeal } from '@/lib/sharedDeal';
import { readSeatPaints } from '@/lib/sharedSeatPresentation';

it('round trips a nine-seat hand with the dealt paths and the award after settlement inside a short link budget', () => {
  const seatPaints = Array.from({ length: 180 }, (_, i) => [
    i * 417,
    (i % 9) + 1,
    33,
    0,
    1,
    200 - i,
    2,
    0,
    0,
  ]);
  const deal = {
    at: 120,
    flightMs: 400,
    paths: [
      [50, 50, 20, 80, 0],
      [50, 50, 90, 10, 82],
    ],
  };
  const rect = { left: 20, top: 10, width: 400, height: 500 };
  const chip = captureChip(
    80000,
    {
      id: 'private-id',
      recipientId: 'private-user',
      type: 'to-winner',
      amount: 20,
      delay: 220,
      from: { x: 220, y: 260 },
      to: { x: 40, y: 35 },
    },
    rect
  );
  const data = { seatPaints, deal, chips: [chip] };
  const field = encodePresentation(data);
  expect(Math.ceil((field.length * 4) / 3)).toBeLessThan(6000);
  expect(decodePresentation(field)).toEqual(data);
  expect(readSeatPaints(seatPaints)).toHaveLength(180);
  expect(readSharedDeal(deal)).toEqual(deal);
  expect(readSharedChips([chip])).toEqual([chip]);
  expect(replayChip(chip, 'replayed', rect, 1)).toMatchObject({
    id: 'replayed',
    from: { x: 220, y: 260 },
    to: { x: 40, y: 35 },
    amount: 20,
    delay: 220,
  });
  expect(JSON.stringify(decodePresentation(field))).not.toContain('private');
  expect(decodePresentation('a.' + field.split('.')[1])).toBeUndefined();
  expect(readSharedDeal({ ...deal, paths: [[0, 1, 2, 3, -1]] })).toBeUndefined();
  expect(readSharedChips([[...chip.slice(0, 7), 25, ...chip.slice(8)]])).toBeUndefined();
});

it('keeps the live character gesture and card cover through a public recording', async () => {
  const { seatPaint, seatPaintProps } = await import('@/lib/sharedSeatPresentation');
  const state = seatPaint({
    seatNumber: 4,
    player: {
      id: 'local-only',
      name: 'A',
      status: 'active',
      stack: 220,
      isHero: true,
      showCards: false,
    },
    lastAction: 'check',
    isActive: true,
    recordedGesture: 'alert',
    recordedCardsCovered: true,
  } as Parameters<typeof seatPaint>[0])!;
  const recorded = readSeatPaints(
    decodePresentation(encodePresentation({ seats: [[218, 4, ...state]] }))?.seats
  )!;
  expect(seatPaintProps(recorded[0])).toMatchObject({
    gesture: 'alert',
    covered: true,
    stack: 220,
    action: 'check',
  });
  expect(JSON.stringify(recorded)).not.toContain('local-only');
});

it('keeps the filmed turn-to-river interval when an action arrives late', () => {
  const frames = [
    { key: 'deal', board: [] },
    { key: 'street-turn', board: Array(4) },
    { key: 'row-check', board: Array(4), row: { atMs: 50000 } },
    { key: 'street-river', board: Array(5) },
  ] as ReplayFrame[];
  const offsets = recordedFrameOffsets(frames, { turn: 43849, river: 45982 }, () => 500);
  expect(offsets[3] - offsets[1]).toBe(2133);
  expect(offsets[2]).toBeLessThanOrEqual(offsets[3]);
});

describe('mobile hand replayer table framing', () => {
  const PHONE_RECORDED_GEOMETRY = {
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

  it('centres the recorded felt horizontally and trims nonexistent live action-bar void on mobile', () => {
    const fitted = fitRecordedTableLayout(366, 506, PHONE_RECORDED_GEOMETRY)!;
    expect(fitted).not.toBeNull();
    const scaledW = fitted.width * fitted.scaleX;
    const scaledH = fitted.height * fitted.scaleY;
    const rightMargin = 366 - (fitted.left + scaledW);
    expect(Math.abs(fitted.left - rightMargin)).toBeLessThan(0.5);
    // Previously TablePage.css clamped width to 336px before scale(0.56), yielding ~188px.
    expect(scaledW).toBeGreaterThan(270);
    expect(scaledH).toBeLessThan(506);
    expect(fitted.top).toBeGreaterThan(20);
    expect(fitted.top + scaledH).toBeLessThan(506 - 30);
  });

  it('crops desktop side margins so a desktop-recorded hand fills a mobile viewport cleanly', () => {
    const desktopRecorded = {
      width: 460,
      height: 730,
      seats: PHONE_RECORDED_GEOMETRY.seats,
      layout: {
        w: 1440,
        h: 900,
        x: 490,
        y: 70,
        feltW: 460,
        feltH: 730,
        viewport: 1440,
      },
    };
    const fitted = fitRecordedTableLayout(366, 506, desktopRecorded)!;
    const scaledW = fitted.width * fitted.scaleX;
    const rightMargin = 366 - (fitted.left + scaledW);
    expect(Math.abs(fitted.left - rightMargin)).toBeLessThan(0.5);
    // Without cropping desktop margins (1440px wide), scaledW would be 460 * (366/1440) = 117px.
    expect(scaledW).toBeGreaterThan(240);
  });

  it('pins SharedTableStage.css specificity above TablePage.css .table-scaler clamp and margin rules', () => {
    const css = readFileSync(
      resolve(__dirname, '../../src/components/replay/SharedTableStage.css'),
      'utf8'
    );
    const match =
      /\.table-page\.shared-table-stage\[data-seats\]\s+\.shared-table-stage__surface\.table-scaler\s*\{([^}]*)\}/.exec(
        css
      );
    expect(match, 'SharedTableStage.css must own a (0,5,0) .table-scaler override').not.toBeNull();
    const body = match![1];
    expect(body).toMatch(/max-width:\s*none;/);
    expect(body).toMatch(/max-height:\s*none;/);
    expect(body).toMatch(/margin:\s*0;/);
    // Cellular felt silhouette fallback & landscape stage sizing stay present.
    expect(css).toContain('.table-page.shared-table-stage .table-felt::before');
    expect(css).toContain('@media (max-height: 540px) and (orientation: landscape)');
  });

  it('formats per-run showdown winners for single, split, and hi-lo multi-board pots', () => {
    const baseModel = {
      players: [],
      showdown: [
        {
          seat: 1,
          userId: 'u1',
          name: 'Rake710',
          boardIndex: 0,
          isWinner: true,
          low: false,
          handName: 'Full House',
        },
        {
          seat: 2,
          userId: 'u2',
          name: 'WooWoo',
          boardIndex: 1,
          isWinner: true,
          low: false,
          handName: 'Flush',
        },
        {
          seat: 1,
          userId: 'u1',
          name: 'Rake710',
          boardIndex: 1,
          isWinner: true,
          low: true,
          handName: '7-6-4-3-A Low',
        },
      ],
    } as unknown as ReplayModel;
    expect(runWinnerLabel(baseModel, 0)).toBe('Rake710 · Full House');
    expect(runWinnerLabel(baseModel, 1)).toBe('Hi: WooWoo · Flush · Lo: Rake710 · 7-6-4-3-A Low');
    expect(runWinnerLabel(baseModel, 2)).toBeNull();
  });

  it('keeps hero/villain cards board-sized, bust avatars full-scale, and pot text single-line on narrow phones', () => {
    const tsx = readFileSync(
      resolve(__dirname, '../../src/components/replay/SharedTableStage.tsx'),
      'utf8'
    );
    const css = readFileSync(
      resolve(__dirname, '../../src/components/replay/SharedTableStage.css'),
      'utf8'
    );
    expect(tsx).toContain("import '../table/TableVisualHotfix.css'");
    expect(tsx).toContain("'--sp-board-card-w'");
    expect(tsx).toContain("'--sp-tabled-card-w'");
    expect(css).toContain('--sp-hero-card-w: var(--sp-board-card-w');
    expect(css).toContain('--vh-card-w: var(--sp-board-card-w');
    expect(css).toContain('--sp-bust-scale: 1.95');
    expect(css).toContain('--dealer-btn-size:');
    expect(css).toMatch(/\.pot-display__amount\s*\{[^}]*white-space:\s*nowrap/);
    expect(css).toMatch(/\.pot-display__amount\s*\{[^}]*overflow-wrap:\s*normal/);
  });
});
