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
  'supabase',
  'parsePayoutStructure',
  'deepestCanonicalPaidPlace',
  'sweepStopped',
  'completedStage',
  'reportError',
  'TournamentManagerBase',
  `${compiled};return stage;`
);

interface Io {
  playing: number;
  seats: number | null;
  seatError?: { message: string } | null;
  awardDepth: number;
}

function fixture(active: boolean, io: Io) {
  const seatReads = vi.fn();
  const from = (table: string) => {
    const result =
      table === 'tournament_satellite_entitlements'
        ? (seatReads(), { count: io.seats, error: io.seatError ?? null })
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
    { UNRESOLVED_BUST_RETRY_MS: 5000 }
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
    satelliteSeatLine: null,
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

const PLAN = { seats: 19, awardDepth: 20 };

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
    const f = fixture(false, { seats: 19, awardDepth: 19, playing: 20 });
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
    expect(f.manager.satelliteSeatLine).toBe(19);
  });

  it('leaves the bubble untouched when the seat count cannot be read', async () => {
    const f = fixture(false, {
      ...PLAN,
      playing: 20,
      seats: null,
      seatError: { message: 'statement timeout' },
    });
    await f.run();
    expect(f.manager.handForHandActive).toBe(false);
    expect(f.manager.broadcast).not.toHaveBeenCalled();
    expect(f.manager.requestUrgentEliminationSweepAfter).toHaveBeenCalledWith(5000);
    expect(f.report).toHaveBeenCalledTimes(1);
    expect(f.manager.satelliteSeatLine).toBe(null);
  });

  it('refuses a seat count larger than the frozen award depth', async () => {
    const f = fixture(false, { seats: 21, awardDepth: 20, playing: 20 });
    await f.run();
    expect(f.manager.handForHandActive).toBe(false);
    expect(f.report).toHaveBeenCalledTimes(1);
  });
});
