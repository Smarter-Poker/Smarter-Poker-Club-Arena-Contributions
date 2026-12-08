import { describe, expect, it } from 'vitest';
import {
  RECORD_FIELDS,
  RECORD_RING_HANDS,
  applyRecordHand,
  emptyRecordSections,
  recordCountersOf,
  recordHandIncrements,
  validRecordSections,
  type RecordContext,
} from './OpponentRecordSections.js';

// Synthetic public action logs only (no cards): seat users A/B/C, a few lines per hand.
const U = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
function hand(i: number) {
  const a = U[0]!,
    b = U[1]!;
  const raiseFirst = i % 3 === 0;
  return [
    { userId: a, stage: 'preflop', action: raiseFirst ? 'raise' : 'call', origin: 'player' },
    { userId: b, stage: 'preflop', action: i % 5 === 0 ? 'fold' : 'call', origin: 'player' },
    ...(i % 5 === 0
      ? []
      : [
          { userId: b, stage: 'flop', action: 'check', origin: 'player' },
          { userId: a, stage: 'flop', action: i % 2 ? 'bet' : 'check', origin: 'player' },
          ...(i % 2
            ? [
                {
                  userId: b,
                  stage: 'flop',
                  action: i % 4 === 1 ? 'fold' : 'call',
                  origin: 'player',
                },
              ]
            : []),
        ]),
  ];
}
const CTX: RecordContext[] = [
  { mode: 'cash', size: 'full', speed: 'table' },
  { mode: 'cash', size: 'hu', speed: 'lightning' },
  { mode: 'tournament', size: 'short', speed: 'table' },
];
function build(order: number[]) {
  const s = emptyRecordSections();
  for (const i of order) {
    const inc = recordHandIncrements(hand(i));
    const v = inc.get(U[0]!);
    if (v)
      applyRecordHand(s, CTX[i % 3]!, 1_000_000 + i * 1000, i.toString(16).padStart(12, '0'), v);
  }
  return s;
}

describe('the one opponent record: per-context sections', () => {
  it('is a function of the SET of hands: any arrival order gives bit-identical sections (crash + catch-up)', () => {
    const n = 500;
    const inOrder = [...Array(n).keys()];
    const reversed = [...inOrder].reverse();
    // a live run that crashed after 350 hands, then rebuilt from history with the tail applied late and shuffled
    const shuffled = [...inOrder];
    let seed = 7;
    for (let i = shuffled.length - 1; i > 0; i--) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const j = seed % (i + 1);
      [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
    }
    const a = JSON.stringify(build(inOrder));
    expect(JSON.stringify(build(reversed)) === a).toBe(true);
    expect(JSON.stringify(build(shuffled)) === a).toBe(true);
    expect(validRecordSections(JSON.parse(a))).toBe(true);
  });
  it('keeps integer lifetime counts and at most RECORD_RING_HANDS ring entries per context', () => {
    const s = build([...Array(400).keys()]);
    for (const sec of Object.values(s.ctx)) {
      expect(sec!.ring.length).toBeLessThanOrEqual(RECORD_RING_HANDS);
      expect(sec!.life.every((x) => Number.isSafeInteger(x))).toBe(true);
      expect(sec!.life.length).toBe(RECORD_FIELDS.length);
    }
  });
  it('builds lifetime and decayed counters per context; the window weighs the newest hand at 1', () => {
    const s = build([...Array(120).keys()]);
    const c = recordCountersOf(s.ctx['cash.full.table']);
    expect(c).not.toBeNull();
    expect(c!.life.hands).toBe(40);
    expect(c!.window.hands).toBeGreaterThan(20);
    expect(c!.window.hands).toBeLessThan(40);
    expect(c!.window.fHands).toBeLessThan(c!.window.hands);
    expect(recordCountersOf(undefined)).toBeNull();
  });
  it('refuses malformed sections', () => {
    expect(validRecordSections({ v: 1, ctx: { 'cash.giant.table': { life: [], ring: [] } } })).toBe(
      false
    );
    expect(validRecordSections({ v: 2, ctx: {} })).toBe(false);
    const s = build([1, 2, 3]);
    (s.ctx['cash.hu.lightning']!.life[0] as number) = 1.5;
    expect(validRecordSections(s)).toBe(false);
  });
});
