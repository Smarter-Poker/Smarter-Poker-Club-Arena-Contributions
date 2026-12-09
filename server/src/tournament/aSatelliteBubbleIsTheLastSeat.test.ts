import { isSatelliteEvent } from './isSatelliteEvent.js';
/**
 * A SATELLITE'S BUBBLE IS ITS LAST SEAT (Dan 2026-12-08).
 *
 * Satellite 414b178c (Satellite Into 25 Chip Bankroll Builder) froze 19 seats
 * at 25 and a 2-chip left over for 20th (award depth 20). Hand-for-hand used
 * the award depth: it started at 21 left, and at 20 it broadcast bubble_burst
 * and reopened open dealing. Dan busted 20th after being told he was in the
 * money and was paid the 2 chips: "we weren't truly on the bubble". And once
 * every player left holds a seat, "there should be ZERO HANDS DEALT AFTER".
 *
 * This executes the maintained hand-for-hand stage verbatim (as
 * BountyOnlyPkoHasNoBubble does) with substituted I/O.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import ts from 'typescript';
import { parsePayoutStructure } from './payoutStructure.js';
import { satelliteBubbleLines } from './satelliteBubbleLine.js';

const source = readFileSync(new URL('./TournamentManagerEliminations.ts', import.meta.url), 'utf8');
const ast = ts.createSourceFile('manager.ts', source, ts.ScriptTarget.Latest, true);
let stageNode: ts.LabeledStatement | undefined;
function visit(node: ts.Node): void {
  if (ts.isLabeledStatement(node) && node.label.text === 'handForHandStage') stageNode = node;
  ts.forEachChild(node, visit);
}
visit(ast);
if (!stageNode) throw new Error('hand-for-hand stage not found');
const compiled = ts.transpileModule(`async function stage() {${stageNode.getText(ast)}}`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const stageFactory = new Function(
  'isSatelliteEvent',
  'supabase',
  'parsePayoutStructure',
  'deepestCanonicalPaidPlace',
  'sweepStopped',
  'completedStage',
  'reportError',
  'TournamentManagerBase',
  'satelliteBubbleLines',
  `${compiled};return stage;`
);

interface PlanRow {
  position: number;
  award_kind: string;
  ticket_value: number;
  remainder_value: number;
}

/** The rows fn_materialize_satellite_entitlements_locked writes. */
function plan(seats: number, ticket: number, leftOver = 0, folded = false): PlanRow[] {
  const rows: PlanRow[] = Array.from({ length: seats }, (_, i) => ({
    position: i + 1,
    award_kind: 'seat_or_cash',
    ticket_value: ticket,
    remainder_value: folded && i === seats - 1 ? leftOver : 0,
  }));
  if (leftOver > 0 && !folded)
    rows.push({
      position: seats + 1,
      award_kind: 'cash',
      ticket_value: 0,
      remainder_value: leftOver,
    });
  if (seats === 0 && leftOver > 0)
    return [{ position: 1, award_kind: 'cash', ticket_value: 0, remainder_value: leftOver }];
  return rows;
}

interface Io {
  playing: number;
  rows: PlanRow[] | null;
  seatError?: { message: string } | null;
  awardDepth: number;
}

function fixture(active: boolean, io: Io) {
  const seatReads = vi.fn();
  const from = (table: string) => {
    const result =
      table === 'tournament_satellite_entitlements'
        ? (seatReads(), { data: io.rows, error: io.seatError ?? null })
        : { count: io.playing, error: null };
    const query: any = {
      select: () => query,
      eq: () => query,
      then: (resolve: any) => Promise.resolve(result).then(resolve),
    };
    return query;
  };
  const report = vi.fn();
  const stage = stageFactory(
    isSatelliteEvent,
    {
      from,
      rpc: async () => ({
        data: { ok: true, is_satellite: true, ready: true, award_depth: io.awardDepth },
        error: null,
      }),
    },
    parsePayoutStructure,
    (payouts: any[]) => Math.max(0, ...payouts.map((p) => p.place)),
    () => false,
    () => false,
    report,
    { UNRESOLVED_BUST_RETRY_MS: 5000 },
    satelliteBubbleLines
  );
  const tables = [0, 1, 2].map(() => ({ pauseAfterHand: vi.fn(), resumeDealing: vi.fn() }));
  const manager: any = {
    eliminationSweepCursor: { nextStage: 7 },
    tableEngines: new Map(tables.map((table, i) => [String(i), table])),
    tournamentId: '414b178c-1a94-4bea-a213-94ce77b32de8',
    tournamentCache: {
      tournament_type: 'MTT',
      variant: 'satellite',
      satellite_target_id: '05d8b904-2264-4627-9bb2-811111016e07',
      payout_structure: null,
    },
    handForHandActive: active,
    handForHandAnnounced: active,
    prizePoolFinalized: true,
    satelliteBubble: null,
    satelliteEntitlementUnreadableReported: false,
    noteEliminationSweepStep: vi.fn(),
    broadcast: vi.fn(async () => true),
    isOnBreak: () => false,
    startHandForHandSync: vi.fn(),
    stopHandForHandSync: vi.fn(),
    requestUrgentEliminationSweepAfter: vi.fn(),
    successorDrainRequested: false,
    mysteryActivationBoundaryPending: false,
  };
  return { manager, tables, seatReads, report, run: () => stage.call(manager) };
}

// Satellite 414b178c: 19 seats at 25, a 2-chip left over for 20th (8% of a ticket).
const PLAN = { rows: plan(19, 25, 2), awardDepth: 20 };

describe('a satellite plays hand-for-hand for its last seat', () => {
  it('does not start hand-for-hand one off the left-over place', async () => {
    const f = fixture(false, { ...PLAN, playing: 21 });
    await f.run();
    expect(f.manager.handForHandActive).toBe(false);
    expect(f.manager.startHandForHandSync).not.toHaveBeenCalled();
    expect(f.manager.broadcast).not.toHaveBeenCalled();
  });

  it('starts hand-for-hand one off the seats and names the seats as the paid places', async () => {
    const f = fixture(false, { ...PLAN, playing: 20 });
    await f.run();
    expect(f.manager.handForHandActive).toBe(true);
    expect(f.manager.startHandForHandSync).toHaveBeenCalledTimes(1);
    for (const table of f.tables) expect(table.pauseAfterHand).toHaveBeenCalledTimes(1);
    expect(f.manager.broadcast).toHaveBeenCalledWith('hand_for_hand', {
      active: true,
      playersRemaining: 20,
      paidPositions: 19,
    });
  });

  it('never bursts the bubble or reopens the deal once every player holds a seat', async () => {
    const f = fixture(true, { ...PLAN, playing: 19 });
    await f.run();
    expect(f.manager.handForHandActive).toBe(true);
    expect(f.manager.stopHandForHandSync).not.toHaveBeenCalled();
    for (const table of f.tables) expect(table.resumeDealing).not.toHaveBeenCalled();
    expect(f.manager.broadcast).not.toHaveBeenCalledWith('bubble_burst', expect.anything());
  });

  it('pays the exact-division satellite the same way (no left over, depth equals seats)', async () => {
    const f = fixture(false, { rows: plan(19, 25), awardDepth: 19, playing: 20 });
    await f.run();
    expect(f.manager.broadcast).toHaveBeenCalledWith('hand_for_hand', {
      active: true,
      playersRemaining: 20,
      paidPositions: 19,
    });
  });

  it('reads the frozen seat count once per manager', async () => {
    const f = fixture(false, { ...PLAN, playing: 25 });
    await f.run();
    await f.run();
    expect(f.seatReads).toHaveBeenCalledTimes(1);
    expect(f.manager.satelliteBubble).toMatchObject({
      seats: 19,
      paidLine: 19,
      handForHandLine: 19,
      leftOverPlace: 20,
      leftOverValue: 2,
    });
  });

  it('leaves the bubble untouched when the seat count cannot be read', async () => {
    const f = fixture(false, {
      ...PLAN,
      playing: 20,
      rows: null,
      seatError: { message: 'statement timeout' },
    });
    await f.run();
    expect(f.manager.handForHandActive).toBe(false);
    expect(f.manager.broadcast).not.toHaveBeenCalled();
    expect(f.manager.requestUrgentEliminationSweepAfter).toHaveBeenCalledWith(5000);
    expect(f.report).toHaveBeenCalledTimes(1);
    expect(f.manager.satelliteBubble).toBe(null);
  });

  it('refuses a plan whose rows disagree with the frozen award depth', async () => {
    const f = fixture(false, { rows: plan(21, 25), awardDepth: 20, playing: 20 });
    await f.run();
    expect(f.manager.handForHandActive).toBe(false);
    expect(f.report).toHaveBeenCalledTimes(1);
  });
});

function expectNoHandReopened(f: ReturnType<typeof fixture>) {
  for (const table of f.tables) expect(table.resumeDealing).not.toHaveBeenCalled();
  expect(f.manager.stopHandForHandSync).not.toHaveBeenCalled();
  expect(f.manager.broadcast).not.toHaveBeenCalledWith('bubble_burst', expect.anything());
}

// Satellite 8c42f15e: 17 seats at 25, a 10.50 left over for 18th (42% of a ticket).
const BIG = { rows: plan(17, 25, 10.5), awardDepth: 18 };

describe('a big left over is decided hand for hand too', () => {
  it('starts hand-for-hand one off the left-over place, not one off the seats', async () => {
    const early = fixture(false, { ...BIG, playing: 20 });
    await early.run();
    expect(early.manager.handForHandActive).toBe(false);

    const f = fixture(false, { ...BIG, playing: 19 });
    await f.run();
    expect(f.manager.handForHandActive).toBe(true);
    expect(f.manager.startHandForHandSync).toHaveBeenCalledTimes(1);
    for (const table of f.tables) expect(table.pauseAfterHand).toHaveBeenCalledTimes(1);
    expect(f.manager.broadcast).toHaveBeenCalledWith('hand_for_hand', {
      active: true,
      playersRemaining: 19,
      paidPositions: 18,
    });
  });

  it('keeps the deal synchronized inside the left-over place until the seats are reached', async () => {
    const f = fixture(true, { ...BIG, playing: 18 });
    await f.run();
    expect(f.manager.handForHandActive).toBe(true);
    expectNoHandReopened(f);
    expect(f.manager.broadcast).not.toHaveBeenCalled();
  });

  it('never bursts inside the seats either', async () => {
    const f = fixture(true, { ...BIG, playing: 17 });
    await f.run();
    expect(f.manager.handForHandActive).toBe(true);
    expectNoHandReopened(f);
  });

  it('starts hand-for-hand inside the left-over place when a double bust skipped its start', async () => {
    const f = fixture(false, { ...BIG, playing: 18 });
    await f.run();
    expect(f.manager.handForHandActive).toBe(true);
    expect(f.manager.startHandForHandSync).toHaveBeenCalledTimes(1);
    expect(f.manager.broadcast).toHaveBeenCalledWith('hand_for_hand', {
      active: true,
      playersRemaining: 18,
      paidPositions: 18,
    });
  });

  it('keeps a small left over out of hand-for-hand (8% of a ticket)', async () => {
    const f = fixture(false, { ...PLAN, playing: 21 });
    await f.run();
    expect(f.manager.handForHandActive).toBe(false);
  });
});

describe('the left-over share is one named threshold', () => {
  it('moves the hand-for-hand line at exactly a quarter of a ticket, and not below it', () => {
    expect(satelliteBubbleLines(plan(17, 25, 6.25))).toMatchObject({
      paidLine: 17,
      handForHandLine: 18,
    });
    expect(satelliteBubbleLines(plan(17, 25, 6.24))).toMatchObject({
      paidLine: 17,
      handForHandLine: 17,
    });
  });

  it('refuses a plan that is not the materializer shape', () => {
    expect(satelliteBubbleLines([])).toBe(null);
    const gap = plan(3, 25, 5).filter((row) => row.position !== 2);
    expect(satelliteBubbleLines(gap)).toBe(null);
    const cashFirst = plan(3, 25, 5).map((row) =>
      row.position === 1 ? { ...row, award_kind: 'cash' } : row
    );
    expect(satelliteBubbleLines(cashFirst)).toBe(null);
    expect(
      satelliteBubbleLines([
        { position: 1, award_kind: 'mystery', ticket_value: 1, remainder_value: 0 },
      ])
    ).toBe(null);
  });
});

describe('satellite edge cases through the real stage', () => {
  it('a one-seat satellite plays hand-for-hand for its one seat and never reopens after it', async () => {
    const rows = plan(1, 25);
    const start = fixture(false, { rows, awardDepth: 1, playing: 2 });
    await start.run();
    expect(start.manager.broadcast).toHaveBeenCalledWith('hand_for_hand', {
      active: true,
      playersRemaining: 2,
      paidPositions: 1,
    });
    const inside = fixture(true, { rows, awardDepth: 1, playing: 1 });
    await inside.run();
    expectNoHandReopened(inside);
  });

  it('a field smaller than the seats folds the left over into a seat: no left-over place, no bubble', async () => {
    const rows = plan(5, 25, 40, true);
    expect(satelliteBubbleLines(rows)).toMatchObject({
      seats: 5,
      awardDepth: 5,
      leftOverPlace: null,
      paidLine: 5,
      handForHandLine: 5,
    });
    const f = fixture(false, { rows, awardDepth: 5, playing: 5 });
    await f.run();
    expect(f.manager.handForHandActive).toBe(false);
    expect(f.manager.broadcast).not.toHaveBeenCalled();
    expectNoHandReopened(f);
  });

  it('a pool smaller than one ticket pays 1st only: hand-for-hand for 1st, nothing reopened at 1', async () => {
    const rows = plan(0, 25, 12);
    expect(satelliteBubbleLines(rows)).toMatchObject({
      seats: 0,
      awardDepth: 1,
      leftOverPlace: null,
      paidLine: 1,
      handForHandLine: 1,
    });
    const start = fixture(false, { rows, awardDepth: 1, playing: 2 });
    await start.run();
    expect(start.manager.broadcast).toHaveBeenCalledWith('hand_for_hand', {
      active: true,
      playersRemaining: 2,
      paidPositions: 1,
    });
    const inside = fixture(true, { rows, awardDepth: 1, playing: 1 });
    await inside.run();
    expectNoHandReopened(inside);
  });

  it('a manager that restarted inside the seats (hand-for-hand reset) does not reopen the deal', async () => {
    // resumeLifecycle resets handForHandActive; the qualifier boundary held at
    // engine start owns the parked field (aSatelliteRestartInsideTheSeats).
    const f = fixture(false, { ...PLAN, playing: 19 });
    await f.run();
    expect(f.manager.handForHandActive).toBe(false);
    expect(f.manager.startHandForHandSync).not.toHaveBeenCalled();
    expect(f.manager.broadcast).not.toHaveBeenCalled();
    expectNoHandReopened(f);
  });
});
