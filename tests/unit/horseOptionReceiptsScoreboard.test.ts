// tests/unit/horseOptionReceiptsScoreboard.test.ts
// The option receipts scoreboard (scripts/ops/horse-option-receipts-scoreboard*.mjs) on a fixture: pickups, counters,
// per-hand receipts by direction, realised chips, people-bettor cells, people against the Horses, exploit flags with
// their audit commands, the fallback before per-hand receipts serve, and the run end to end through a fake read-only
// query. Fixtures are public actions, winners, switch rows and receipts only: no hole cards anywhere.
import { describe, expect, it } from 'vitest';
import {
  EXPLOIT_MIN_HANDS,
  MIN_N,
  PICKUP_LAG_MS,
  bettorCells,
  countersOf,
  exploitFlags,
  handOf,
  horseNetBb,
  optionBoard,
  peopleBets,
  personBoard,
  pickupsOf,
  receiptParts,
} from '../../scripts/ops/horse-option-receipts-scoreboard-lib.mjs';
import { parseArgs, runBoard } from '../../scripts/ops/horse-option-receipts-scoreboard.mjs';

const P = '11111111-1111-4111-8111-111111111111'; // a person
const H = '22222222-2222-4222-8222-222222222222'; // a Horse
const OPT = 'omahaFacingBetPriorIsPeopleMeasured';
const OPT2 = 'omahaAcesReraiseWhenCommitted';
const T0 = Date.parse('2026-11-30T10:00:00Z');
type Act = [
  number,
  string,
  string,
  number | null,
  string | null,
  boolean,
  number | null,
  number | null,
  string,
];
const seatOf = (u: string) => (u === H ? 2 : 1);
const a = (
  u: string,
  st: string,
  act: string,
  amt: number,
  pot: number | null,
  toCall: number | null
): Act => [seatOf(u), st, act, amt, u === H ? 'horse_policy' : 'player', false, pot, toCall, u];
const uuid = (i: number) => `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`;

/**
 * One PLO5 heads-up hand (bb 2): P raises to 6, H calls; flop P bets 6, H calls; turn checks through; river P bets 24
 * into 24. kind 'fold': H folds (P +12, H -12 chips). 'callP': H calls, P wins (P +36, H -36). 'callH': H calls, H
 * wins (P -36, H +36).
 */
function handRow(
  i: number,
  kind: 'fold' | 'callP' | 'callH',
  o: { gv?: string; lightning?: boolean } = {}
) {
  const ac: Act[] = [
    a(P, 'preflop', 'raise', 6, 3, 1),
    a(H, 'preflop', 'call', 6, 9, 6),
    a(P, 'flop', 'bet', 6, 12, 0),
    a(H, 'flop', 'call', 6, 18, 6),
    a(P, 'turn', 'check', 0, 24, 0),
    a(H, 'turn', 'check', 0, 24, 0),
    a(P, 'river', 'bet', 24, 24, 0),
  ];
  let w: { userId: string; amount: number }[];
  if (kind === 'fold') {
    ac.push(a(H, 'river', 'fold', 0, 48, 24));
    ac.push([1, 'river', 'return', 24, null, false, null, null, P]);
    w = [{ userId: P, amount: 24 }];
  } else {
    ac.push(a(H, 'river', 'call', 24, 48, 24));
    w = [{ userId: kind === 'callP' ? P : H, amount: 72 }];
  }
  return {
    id: uuid(i),
    created_at: new Date(T0 + i * 60_000).toISOString(),
    gv: o.gv ?? 'plo5',
    bb: 2,
    btn: 2,
    pot: kind === 'fold' ? 24 : 72,
    bomb: false,
    cc2: null,
    lightning: o.lightning === true,
    pl: [
      [1, P, 500, null, false, true],
      [2, H, 500, null, true, true],
    ],
    ac,
    w,
  };
}

const acted = (o: string) =>
  o === OPT
    ? { known: true, keys: ['omaha_people_prior_priced'], prefixes: [] }
    : o === OPT2
      ? { known: true, keys: ['omaha_aces_committed_reraise'], prefixes: [] }
      : { known: false, keys: [], prefixes: [] };

describe('receipts and pickups', () => {
  it('reads <option>:<before>><after> and nothing else', () => {
    expect(receiptParts(`${OPT}:fold>call`)).toEqual({
      option: OPT,
      before: 'fold',
      after: 'call',
      direction: 'fold>call',
    });
    expect(receiptParts('fold>call')).toBeNull();
    expect(receiptParts(`${OPT}:fold`)).toBeNull();
  });

  it('pickup = the last worker pickup row within 30 min of the write, else the write + 90 s; shadow rows are not acting', () => {
    const picks = pickupsOf({
      switchRows: [
        { option: OPT, state: 'on', updated_at: '2026-11-30T09:00:05Z' },
        { option: OPT2, state: 'on', updated_at: '2026-11-30T09:10:00Z' },
        {
          option: 'omahaRiverBluffIsPricedOnPeopleFolds',
          state: 'shadow',
          updated_at: '2026-11-30T09:00:00Z',
        },
      ],
      auditRows: [
        { option: OPT, new_state: 'shadow', changed_at: '2026-11-29T09:00:00Z' },
        { option: OPT, new_state: 'on', changed_at: '2026-11-30T09:00:00Z' },
      ],
      pickupRows: [
        {
          feature: `option_switch_${OPT}_on_seen`,
          worker: 'w1',
          collected_at: '2026-11-30T09:01:00Z',
        },
        {
          feature: `option_switch_${OPT}_on_seen`,
          worker: 'w2',
          collected_at: '2026-11-30T09:01:40Z',
        },
        {
          feature: `option_switch_${OPT}_on_seen`,
          worker: 'w3',
          collected_at: '2026-11-30T10:00:00Z',
        },
      ],
    });
    expect(picks.map((p) => p.option)).toEqual([OPT2, OPT]);
    const p1 = picks.find((p) => p.option === OPT)!;
    expect(p1.pickupMs).toBe(Date.parse('2026-11-30T09:01:40Z'));
    expect(p1.workers).toBe(2);
    const p2 = picks.find((p) => p.option === OPT2)!;
    expect(p2.pickupMs).toBe(Date.parse('2026-11-30T09:10:00Z') + PICKUP_LAG_MS);
    expect(p2.source).toMatch(/no audit row/);
  });

  it('counters: acted names since the pickup hour, Lightning from the fmt_l_ copies', () => {
    const rows = [
      { hour: '2026-11-30T08:00:00Z', feature: 'omaha_people_prior_priced', fires: '99' },
      { hour: '2026-11-30T09:00:00Z', feature: 'omaha_people_prior_priced', fires: '40' },
      { hour: '2026-11-30T09:00:00Z', feature: 'fmt_l_omaha_people_prior_priced', fires: '5' },
      {
        hour: '2026-11-30T09:00:00Z',
        feature: 'second_look_omaha_people_prior_priced_seen',
        fires: '7',
      },
    ];
    expect(
      countersOf(acted(OPT), rows, Date.parse('2026-11-30T09:01:40Z'), T0 + 86_400_000)
    ).toEqual({
      all: 40,
      lightning: 5,
      tables: 35,
    });
  });
});

describe('people-bettor cells, people against the Horses, exploit flags', () => {
  it("a person's river bet into a Horse: line, pot, size, fold-through and the zero-equity bluff value", () => {
    const f = peopleBets(handOf(handRow(1, 'fold'))!);
    const river = f.filter((b) => b.street === 'river');
    expect(river).toHaveLength(1);
    expect(river[0]).toMatchObject({
      gv: 'plo5',
      field: 'HU',
      line: 'x-prev',
      pot: 'single-raised',
      size: '0.7-1.1',
      through: true,
    });
    expect(river[0]!.bluffBb).toBeCloseTo(12, 9);
    expect(river[0]!.be).toBeCloseTo(0.5, 9);
    const c = peopleBets(handOf(handRow(2, 'callH'))!).find((b) => b.street === 'river')!;
    expect(c.through).toBe(false);
    expect(c.bluffBb).toBeCloseTo(-12, 9);
    // a Horse bet is never a people-bettor bet
    expect(peopleBets(handOf(handRow(3, 'fold'))!).every((b) => b.uid === P)).toBe(true);
  });

  it('a cell is OPEN only with MIN_N bets and a zero-equity profit above 2 SE', () => {
    const mk = (n: number, folds: number) =>
      Array.from(
        { length: n },
        (_, i) => handOf(handRow(i, i < folds ? 'fold' : 'callH'))!
      ).flatMap(peopleBets);
    const river = (bets: ReturnType<typeof peopleBets>) =>
      bettorCells(bets).find((c) => c.street === 'river')!;
    expect(river(mk(MIN_N - 1, MIN_N - 2)).status).toBe('TOO FEW');
    const open = river(mk(40, 32));
    expect(open.status).toBe('OPEN');
    expect(open.foldThrough).toBeCloseTo(0.8, 9);
    expect(river(mk(40, 20)).status).toBe('CLOSED');
  });

  it('a person over +2 SE on 500+ hands is flagged with the audit command; 499 hands are not judged', () => {
    const hands = (n: number) =>
      Array.from({ length: n }, (_, i) => handOf(handRow(i, i % 5 === 0 ? 'callP' : 'fold'))!);
    const people = personBoard(hands(EXPLOIT_MIN_HANDS));
    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({ gv: 'plo5', hands: EXPLOIT_MIN_HANDS });
    expect(people[0]!.vs.river).toEqual({ n: EXPLOIT_MIN_HANDS, fold: 400, call: 100, raise: 0 });
    const flags = exploitFlags({
      persons: people,
      cells: [],
      fromMs: T0 - 86_400_000,
      toMs: T0 + 86_400_000,
    });
    expect(flags).toHaveLength(1);
    expect(flags[0]!.kind).toBe('person');
    expect(flags[0]!.command).toContain(
      'node scripts/ops/horse-hand-audit-omaha.mjs --since 2026-11-30T10:00:00Z'
    );
    expect(flags[0]!.command).toContain('--games plo5');
    expect(flags[0]!.command).toContain(`--person ${P.slice(0, 8)}`);
    expect(
      exploitFlags({
        persons: personBoard(hands(EXPLOIT_MIN_HANDS - 1)),
        cells: [],
        fromMs: T0,
        toMs: T0 + 1,
      })
    ).toEqual([]);
    // NLH flags name the Hold'em audit
    const nlh = personBoard(
      Array.from(
        { length: EXPLOIT_MIN_HANDS },
        (_, i) => handOf(handRow(i, i % 5 === 0 ? 'callP' : 'fold', { gv: 'nlh' }))!
      )
    );
    expect(
      exploitFlags({ persons: nlh, cells: [], fromMs: T0, toMs: T0 + 1 })[0]!.command
    ).toContain('horse-hand-audit-holdem.mjs');
  });
});

describe('the option board', () => {
  const rows = [handRow(1, 'callH'), handRow(2, 'callP', { lightning: true }), handRow(3, 'fold')];
  const hands = rows.map(handOf);
  const handsById = new Map(hands.map((h) => [h!.id, h!]));
  const picks = pickupsOf({
    switchRows: [
      { option: OPT, state: 'on', updated_at: '2026-11-30T09:00:00Z' },
      { option: OPT2, state: 'on', updated_at: '2026-11-30T09:00:00Z' },
    ],
  });
  const receiptRows = [
    {
      hand_id: uuid(1),
      receipt: `${OPT}:fold>call`,
      decisions: 1,
      created_at: rows[0]!.created_at,
      gv: 'plo5',
      lightning: false,
    },
    {
      hand_id: uuid(2),
      receipt: `${OPT}:fold>call`,
      decisions: 2,
      created_at: rows[1]!.created_at,
      gv: 'plo5',
      lightning: true,
    },
    {
      hand_id: uuid(9),
      receipt: `${OPT}:call>fold`,
      decisions: 1,
      created_at: rows[2]!.created_at,
      gv: 'plo5',
      lightning: false,
    },
    {
      hand_id: uuid(1),
      receipt: 'cashDefenceTrimColdCalls:call>fold',
      decisions: 1,
      created_at: rows[0]!.created_at,
      gv: 'plo5',
      lightning: false,
    },
  ];
  const board = optionBoard({
    picks,
    receiptRows,
    handsById,
    counterRows: [
      { hour: '2026-11-30T10:00:00Z', feature: 'omaha_people_prior_priced', fires: '10' },
    ],
    actedFor: acted,
    fromMs: T0 - 86_400_000,
    toMs: T0 + 86_400_000,
  });

  it('per-hand receipts by direction with venue, person decisions, Horse-only difference and realised chips', () => {
    const o = board.find((x) => x.option === OPT)!;
    expect(o.personDecisions).toBe(4);
    expect(o.personHands).toBe(3);
    expect(o.counters).toEqual({ all: 10, lightning: 0, tables: 10 });
    expect(o.horseOnly).toBe(6);
    const fc = o.directions.find((d) => d.direction === 'fold>call')!;
    expect(fc).toMatchObject({ gv: 'plo5', hands: 2, decisions: 3, tables: 1, lightning: 1 });
    // Horse net: hand 1 the Horse wins the 72 pot it put 36 into (+18 bb); hand 2 it loses 36 (-18 bb)
    expect(horseNetBb(handsById.get(uuid(1))!)).toBeCloseTo(18, 9);
    expect(fc.realised.mean).toBeCloseTo(0, 9);
    expect(fc.realised.n).toBe(2);
    const cf = o.directions.find((d) => d.direction === 'call>fold')!;
    expect(cf.realised).toMatchObject({ n: 0, unread: 1 });
    expect(o.missing).toEqual([]);
  });

  it('an ON option with no per-hand receipt says what is missing (before #12468 serves)', () => {
    const o = board.find((x) => x.option === OPT2)!;
    expect(o.personDecisions).toBe(0);
    expect(o.missing.join(' ')).toMatch(/#12468/);
    expect(o.missing.join(' ')).toMatch(/flush counters only/);
  });

  it("every person receipt is split by the traffic band of the hand's people (adapt-audit build 1)", () => {
    const o = board.find((x) => x.option === OPT)!;
    // no band file: the split cannot be read and says so, never `rest`
    expect(o.byBand).toEqual({
      unbanded: expect.objectContaining({ hands: 3, decisions: 4 }),
    });
    const banded = optionBoard({
      picks,
      receiptRows,
      handsById,
      counterRows: [],
      actedFor: acted,
      fromMs: T0 - 86_400_000,
      toMs: T0 + 86_400_000,
      bandMaps: { plo5: new Map([[P, 'top1']]) },
    }).find((x) => x.option === OPT)!;
    expect(banded.byBand.top1).toMatchObject({ hands: 2, decisions: 3 });
    expect(banded.byBand.top1.realised.n).toBe(2);
    expect(banded.byBand.unread).toMatchObject({ hands: 1, decisions: 1 });
    expect(banded.byBand.rest).toBeUndefined();
    const rest = optionBoard({
      picks,
      receiptRows,
      handsById,
      counterRows: [],
      actedFor: acted,
      fromMs: T0 - 86_400_000,
      toMs: T0 + 86_400_000,
      bandMaps: { plo5: new Map() },
    }).find((x) => x.option === OPT)!;
    expect(rest.byBand.rest).toMatchObject({ hands: 2, decisions: 3 });
    const sum = Object.values(banded.byBand).reduce((a, b) => a + b.decisions, 0);
    expect(sum).toBe(banded.personDecisions);
  });
});

describe('the run', () => {
  it('parses its window (default 14 days, at most 31) and refuses unknown arguments', () => {
    const o = parseArgs(['--until', '2026-12-01T00:00:00Z']);
    expect(o.until - o.since).toBe(14 * 86_400_000);
    expect(() =>
      parseArgs(['--since', '2026-10-01T00:00:00Z', '--until', '2026-12-01T00:00:00Z'])
    ).toThrow(/31 days/);
    expect(() => parseArgs(['--write'])).toThrow(/unknown/);
    expect(runBoard(['--nope'], { stdout: () => {}, stderr: () => {} })).toBe(64);
  });

  it('end to end through a read-only fake query: SELECT only, flags printed with commands, exit 1', () => {
    const hands = Array.from({ length: EXPLOIT_MIN_HANDS }, (_, i) =>
      handRow(i, i % 5 === 0 ? 'callP' : 'fold')
    );
    const sqls: string[] = [];
    const between = (sql: string) => {
      const m = /created_at >= '([^']+)'::timestamptz and \w\.created_at < '([^']+)'/.exec(sql);
      return m ? [Date.parse(m[1]!), Date.parse(m[2]!)] : null;
    };
    const query = (sql: string) => {
      sqls.push(sql);
      if (sql.includes('from public.ca_horse_style_switch where'))
        return [{ option: OPT, state: 'on', updated_at: '2026-11-29T09:00:00Z' }];
      if (sql.includes('ca_horse_style_switch_audit')) return [];
      if (sql.includes('date_trunc')) return [];
      if (sql.includes('option_switch_')) return [];
      if (sql.includes('ca_horse_hand_receipts')) return [];
      if (sql.includes('h.game_variant in')) {
        if (sql.includes('(h.created_at, h.id) >')) return [];
        const w = between(sql);
        return hands.filter(
          (r) => w && Date.parse(r.created_at) >= w[0]! && Date.parse(r.created_at) < w[1]!
        );
      }
      throw new Error(`unexpected SQL ${sql.slice(0, 80)}`);
    };
    const lines: string[] = [];
    const code = runBoard(['--since', '2026-11-29T00:00:00Z', '--until', '2026-12-01T00:00:00Z'], {
      query,
      stdout: (s: string) => lines.push(s),
      stderr: () => {},
      actedFor: acted,
    });
    expect(code).toBe(1);
    expect(sqls.every((s) => /^\s*select\b/i.test(s))).toBe(true);
    expect(sqls.some((s) => /\b(insert|update|delete|drop|alter)\b/i.test(s))).toBe(false);
    const md = lines.join('\n');
    expect(md).toContain('## Exploit flags');
    expect(md).toContain(`person ${P.slice(0, 8)} PLO5: ${EXPLOIT_MIN_HANDS} hands`);
    expect(md).toContain('run: `node scripts/ops/horse-hand-audit-omaha.mjs');
    expect(md).toContain('No per-hand receipt of any ON option in the window');
    expect(md).toMatch(/\| omahaFacingBetPriorIsPeopleMeasured \| on \|/);
    // --person prints his hand ids only
    const ids: string[] = [];
    expect(
      runBoard(
        [
          '--since',
          '2026-11-29T00:00:00Z',
          '--until',
          '2026-12-01T00:00:00Z',
          '--person',
          P.slice(0, 8),
        ],
        {
          query,
          stdout: (s: string) => ids.push(s),
          stderr: () => {},
          actedFor: acted,
        }
      )
    ).toBe(0);
    expect(ids[0]).toContain(`${EXPLOIT_MIN_HANDS} hands: ${uuid(0)}`);
    // saved rows re-read for a narrower window count only the hands inside it
    const saved = `${process.env.TMPDIR ?? '/tmp'}/receipts-board-${process.pid}.json`;
    expect(
      runBoard(
        [
          '--since',
          '2026-11-29T00:00:00Z',
          '--until',
          '2026-12-01T00:00:00Z',
          '--save-json',
          saved,
        ],
        {
          query,
          stdout: () => {},
          stderr: () => {},
          actedFor: acted,
        }
      )
    ).toBe(1);
    const narrow: string[] = [];
    // the first 100 hands only (10:00Z .. 11:40Z): 100 hands, no person reaches 500
    expect(
      runBoard(
        [
          '--since',
          '2026-11-30T10:00:00Z',
          '--until',
          '2026-11-30T11:40:00Z',
          '--from-json',
          saved,
        ],
        {
          stdout: (s: string) => narrow.push(s),
          stderr: () => {},
          actedFor: acted,
        }
      )
    ).toBe(1);
    expect(narrow.join('\n')).toContain(
      'Hands read (cash, a person dealt in, PLO4/PLO5/NLH, no bomb pot or run-it-twice): 100.'
    );
    expect(narrow.join('\n')).not.toContain(`person ${P.slice(0, 8)} PLO5`);
  });
});
