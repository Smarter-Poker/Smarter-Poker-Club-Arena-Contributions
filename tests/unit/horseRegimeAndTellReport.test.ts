import { describe, expect, it } from 'vitest';
import {
  buildCohortSql,
  buildHandsSql,
  buildRegimeAndTellReport,
  formatRegimeAndTellMarkdown,
  handClassOfName,
  twoPropZ,
} from '../../scripts/ops/horse-regime-and-tell-report-lib.mjs';
import { runRegimeAndTellReport } from '../../scripts/ops/horse-regime-and-tell-report.mjs';
import { planRuns } from '../../scripts/ops/horse-daily-audit-lib.mjs';

describe('horse-regime-and-tell-report (observation-only diagnostic)', () => {
  const sinceMs = Date.parse('2026-12-04T18:00:00Z');
  const untilMs = Date.parse('2026-12-06T18:00:00Z');

  it('generates read-only SQL with zero unshown hole card columns', () => {
    const cohortSql = buildCohortSql({
      sinceMs,
      untilMs,
      games: ['plo4', 'plo5'],
      netThresholdBb: 500,
    });
    const handsSql = buildHandsSql({ sinceMs, untilMs, games: ['plo4', 'plo5'] });
    for (const sql of [cohortSql, handsSql]) {
      expect(sql.toUpperCase()).toContain('SELECT');
      expect(sql.toUpperCase()).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE)\b/);
      expect(sql.toLowerCase()).not.toContain('hole_cards');
      expect(sql.toLowerCase()).not.toContain("p->'cards'");
      expect(sql.toLowerCase()).not.toContain("p->>'cards'");
    }
    expect(handsSql).toContain('mucked');
  });

  it('maps showdown hand names and computes two-proportion z cleanly', () => {
    expect(handClassOfName('Straight Flush, King High')).toBe(8);
    expect(handClassOfName('Four of a Kind, Aces')).toBe(7);
    expect(handClassOfName('Full House, Kings full of Tens')).toBe(6);
    expect(handClassOfName('Flush, Ace High')).toBe(5);
    expect(handClassOfName('Straight, Queen High')).toBe(4);
    expect(handClassOfName('Three of a Kind, Nines')).toBe(3);
    expect(handClassOfName('Two Pair, Aces and Kings')).toBe(2);
    expect(handClassOfName('One Pair, Jacks')).toBe(1);
    expect(handClassOfName('High Card, Ace')).toBe(0);
    expect(handClassOfName('')).toBe(-1);
    const z = twoPropZ(100, 70, 100, 40);
    expect(z).not.toBeNull();
    expect(z!).toBeGreaterThan(3.5);
  });

  it('detects 48h human regime shifts vs lifetime HUD and computes all four Horse predictability tells', () => {
    const hands: unknown[] = [];
    // 25 PLO5 hands: human H1 shifts pf.vpip sharply up (24/25 = 96% vs 50% life),
    // Horse makes small flop bets with weak hands (1 pair) and big flop bets with strong hands (set),
    // checks back turn then folds river, and pot-bets river with non-strong hands, and folds to low-board flop raise.
    for (let i = 0; i < 25; i++) {
      const isSmall = i < 15;
      hands.push({
        id: `h-${i}`,
        created_at: '2026-12-06T10:00:00Z',
        game: 'plo5',
        bb: 2,
        btn: 1,
        board: ['9s', '6h', '2d', 'Kc', '3s'], // low flop (9 high)
        players: [
          { seat: 1, userId: 'human-1', isHorse: false },
          { seat: 2, userId: 'horse-1', isHorse: true },
        ],
        actions: [
          {
            seat: 1,
            userId: 'human-1',
            stage: 'preflop',
            action: i < 24 ? 'raise' : 'fold',
            amount: 7,
            origin: 'player',
            pot: 3,
            toCall: 2,
          },
          {
            seat: 2,
            userId: 'horse-1',
            stage: 'preflop',
            action: 'call',
            amount: 7,
            origin: 'horse',
            pot: 10,
            toCall: 5,
          },
          // Flop: Horse bets small (0.33p) or big (0.85p)
          {
            seat: 2,
            userId: 'horse-1',
            stage: 'flop',
            action: 'bet',
            amount: isSmall ? 5 : 13,
            origin: 'horse',
            pot: 15,
            toCall: 0,
          },
          ...(isSmall
            ? [
                {
                  seat: 1,
                  userId: 'human-1',
                  stage: 'flop',
                  action: 'raise',
                  amount: 20,
                  origin: 'player',
                  pot: 20,
                  toCall: 5,
                },
                {
                  seat: 2,
                  userId: 'horse-1',
                  stage: 'flop',
                  action: 'fold',
                  amount: 0,
                  origin: 'horse',
                  pot: 40,
                  toCall: 15,
                },
              ]
            : [
                {
                  seat: 1,
                  userId: 'human-1',
                  stage: 'flop',
                  action: 'call',
                  amount: 13,
                  origin: 'player',
                  pot: 28,
                  toCall: 13,
                },
                // Turn checks through (horse checks back last)
                {
                  seat: 1,
                  userId: 'human-1',
                  stage: 'turn',
                  action: 'check',
                  amount: 0,
                  origin: 'player',
                  pot: 41,
                  toCall: 0,
                },
                {
                  seat: 2,
                  userId: 'horse-1',
                  stage: 'turn',
                  action: 'check',
                  amount: 0,
                  origin: 'horse',
                  pot: 41,
                  toCall: 0,
                },
                // River: human bets, horse folds on odd hands or pot-bets/shows weak on even hands
                ...(i % 2 === 0
                  ? [
                      {
                        seat: 1,
                        userId: 'human-1',
                        stage: 'river',
                        action: 'bet',
                        amount: 30,
                        origin: 'player',
                        pot: 41,
                        toCall: 0,
                      },
                      {
                        seat: 2,
                        userId: 'horse-1',
                        stage: 'river',
                        action: 'fold',
                        amount: 0,
                        origin: 'horse',
                        pot: 71,
                        toCall: 30,
                      },
                    ]
                  : [
                      {
                        seat: 1,
                        userId: 'human-1',
                        stage: 'river',
                        action: 'check',
                        amount: 0,
                        origin: 'player',
                        pot: 41,
                        toCall: 0,
                      },
                      {
                        seat: 2,
                        userId: 'horse-1',
                        stage: 'river',
                        action: 'bet',
                        amount: 41,
                        origin: 'horse',
                        pot: 41,
                        toCall: 0,
                      },
                      {
                        seat: 1,
                        userId: 'human-1',
                        stage: 'river',
                        action: 'call',
                        amount: 41,
                        origin: 'player',
                        pot: 82,
                        toCall: 41,
                      },
                    ]),
              ]),
        ],
        showdown: isSmall
          ? [{ userId: 'horse-1', handName: 'One Pair, Nines' }]
          : [
              {
                userId: 'horse-1',
                handName: i % 2 === 0 ? 'Three of a Kind, Nines' : 'Two Pair, Kings and Nines',
              },
              { userId: 'human-1', handName: 'Flush, Ace High' },
            ],
      });
    }
    const cohortRows = [
      {
        uid: 'human-1',
        game: 'plo5',
        hands_window: 25,
        net_bb_window: 1200,
        life_hands: 500,
        life: { 'pf.vpip': [500, 250], 'pf.pfr': [500, 150], 'pf.3bet': [200, 20] },
        rec: { 'pf.vpip': [100, 60] },
        rec_at: '2026-12-06T12:00:00Z',
      },
    ];
    const report = buildRegimeAndTellReport({
      sinceMs,
      untilMs,
      games: ['plo5'],
      netThresholdBb: 500,
      cohortRows,
      hands,
    });
    expect(report.cohort).toHaveLength(1);
    expect(report.cohort[0].shiftedMetrics).toContain('pf.vpip');
    const plo5 = report.tells.plo5;
    expect(plo5.lowBoardFlopFoldToRaise.horse.n).toBe(15);
    expect(plo5.lowBoardFlopFoldToRaise.horse.hits).toBe(15);
    expect(plo5.turnCheckBackRiverFold.horse.n).toBe(5);
    expect(plo5.turnCheckBackRiverFold.horse.hits).toBe(5);
    expect(plo5.potRiverBluffNonStrong.horse.n).toBe(5);
    expect(plo5.potRiverBluffNonStrong.horse.hits).toBe(5);

    const md = formatRegimeAndTellMarkdown(report);
    expect(md).toContain('Horse Regime-Shift & Predictability Tell Report');
    expect(md).toContain('Low board flop fold-to-raise');
  });

  it('CLI --sql prints read-only SQL and exits 0; daily audit includes regime-and-tell ONLY when opted in', () => {
    const out: string[] = [];
    const code = runRegimeAndTellReport(
      ['--sql', '--since', '2026-12-04T18:00:00Z', '--until', '2026-12-06T18:00:00Z'],
      {
        stdout: (s: string) => out.push(s),
      }
    );
    expect(code).toBe(0);
    expect(out.join('\n')).toContain('SET TRANSACTION READ ONLY');

    const basePlan = planRuns('2026-12-05T18:00:00Z', '2026-12-06T18:00:00Z', [], []);
    expect(basePlan.some((p) => p.name === 'regime-and-tell')).toBe(false);
    const optInPlan = planRuns('2026-12-05T18:00:00Z', '2026-12-06T18:00:00Z', [], [], {
      includeRegimeTell: true,
    });
    expect(optInPlan.some((p) => p.name === 'regime-and-tell')).toBe(true);
  });

  it('M8 regression: sd.strong.r counts river bets/raises only (not passive check-downs), flags truncation, and subtracts win48h overlap', () => {
    const sinceMs = Date.parse('2026-12-04T18:00:00Z');
    const untilMs = Date.parse('2026-12-06T18:00:00Z');
    const hands = [
      // Passive river check-down -> must NOT enter sd.strong.r
      {
        id: 'h-passive',
        game: 'plo5',
        bb: 2,
        btn: 1,
        board: ['Ah', 'Kd', '7c', '4s', '2h'],
        players: [
          { seat: 1, userId: 'human-m8', isHorse: false },
          { seat: 2, userId: 'horse-m8', isHorse: true },
        ],
        actions: [
          {
            seat: 1,
            userId: 'human-m8',
            stage: 'river',
            action: 'check',
            amount: 0,
            origin: 'player',
            pot: 20,
            toCall: 0,
          },
          {
            seat: 2,
            userId: 'horse-m8',
            stage: 'river',
            action: 'check',
            amount: 0,
            origin: 'horse',
            pot: 20,
            toCall: 0,
          },
        ],
        showdown: [{ userId: 'human-m8', handName: 'One Pair' }],
      },
      // River bet shown -> MUST enter sd.strong.r
      {
        id: 'h-bet',
        game: 'plo5',
        bb: 2,
        btn: 1,
        board: ['Ah', 'Kd', '7c', '4s', '2h'],
        players: [
          { seat: 1, userId: 'human-m8', isHorse: false },
          { seat: 2, userId: 'horse-m8', isHorse: true },
        ],
        actions: [
          {
            seat: 1,
            userId: 'human-m8',
            stage: 'river',
            action: 'bet',
            amount: 20,
            origin: 'player',
            pot: 20,
            toCall: 0,
          },
          {
            seat: 2,
            userId: 'horse-m8',
            stage: 'river',
            action: 'call',
            amount: 20,
            origin: 'horse',
            pot: 40,
            toCall: 20,
          },
        ],
        showdown: [
          { userId: 'human-m8', handName: 'Flush' },
          { userId: 'horse-m8', handName: null },
        ],
      },
    ];
    const r = buildRegimeAndTellReport({
      sinceMs,
      untilMs,
      games: ['plo5'],
      netThresholdBb: 100,
      handsLimit: 2,
      cohortRows: [
        {
          uid: 'human-m8',
          game: 'plo5',
          hands_window: 2,
          net_bb_window: 150,
          life_hands: 100,
          rec_at: '2026-12-06T18:00:00Z',
          life: { 'sd.strong.r': [50, 25] },
          rec: { 'sd.strong.r': [20, 10] },
        },
      ],
      hands,
    });
    expect(r.handsTruncated).toBe(true);
    expect(r.cohort[0].metrics['sd.strong.r'].win48h.n).toBe(1);
    expect(r.cohort[0].metrics['sd.strong.r'].win48h.rate).toBe(1);
    expect(formatRegimeAndTellMarkdown(r)).toContain('TRUNCATED at limit 2');
  });

  it('W1-M2 regression: numeric epoch-ms rec_at decays properly, short all-ins do not inflate pfr/3bet, river min-raise is not >=0.90p, sd.strong.r requires 2+ showdown entries, and SQL handles JSONB null bomb_pot', () => {
    // 1. SQL handles JSONB 'null'::jsonb bomb_pot
    const cohortSql = buildCohortSql({ sinceMs, untilMs, games: ['plo5'], netThresholdBb: 500 });
    const handsSql = buildHandsSql({ sinceMs, untilMs, games: ['plo5'] });
    expect(cohortSql).toContain("(h.bomb_pot IS NULL OR jsonb_typeof(h.bomb_pot) = 'null')");
    expect(handsSql).toContain("(h.bomb_pot IS NULL OR jsonb_typeof(h.bomb_pot) = 'null')");

    // 2. Numeric epoch-ms rec_at string (7 days before untilMs -> exact 0.5 decay)
    const sevenDaysMs = 7 * 86_400_000;
    const hands = [
      // Preflop: UTG raises to 7, short-stacked CO goes all_in for 5 (short call, NOT a raise/3bet!),
      // BTN 3-bets to 22 (still pfRaises === 1 -> counts as 3bet!).
      // River: pot=40 before bet; UTG bets 40 (pot=80, toCall=40), BTN min-raises to 80 ->
      // raiseFrac = (80 - 40) / (80 + 40) = 0.333 (< 0.90 -> NOT potRiverBluff!).
      {
        id: 'h-w1m2-minraise',
        game: 'plo5',
        bb: 2,
        btn: 3,
        board: ['Ah', 'Kd', '7c', '4s', '2h'],
        players: [
          { seat: 1, userId: 'human-opener', isHorse: false },
          { seat: 2, userId: 'human-short', isHorse: false },
          { seat: 3, userId: 'horse-btn', isHorse: true },
        ],
        actions: [
          {
            seat: 1,
            userId: 'human-opener',
            stage: 'preflop',
            action: 'raise',
            amount: 7,
            origin: 'player',
            pot: 3,
            toCall: 2,
          },
          {
            seat: 2,
            userId: 'human-short',
            stage: 'preflop',
            action: 'all_in',
            amount: 5,
            origin: 'player',
            pot: 10,
            toCall: 7,
          },
          {
            seat: 3,
            userId: 'horse-btn',
            stage: 'preflop',
            action: 'raise',
            amount: 22,
            origin: 'horse',
            pot: 15,
            toCall: 7,
          },
          {
            seat: 1,
            userId: 'human-opener',
            stage: 'preflop',
            action: 'call',
            amount: 15,
            origin: 'player',
            pot: 37,
            toCall: 15,
          },
          // River: opener bets 40 into 40, horse min-raises to 80 (frac = 40/120 = 0.333 < 0.90)
          {
            seat: 1,
            userId: 'human-opener',
            stage: 'river',
            action: 'bet',
            amount: 40,
            origin: 'player',
            pot: 40,
            toCall: 0,
          },
          {
            seat: 3,
            userId: 'horse-btn',
            stage: 'river',
            action: 'raise',
            amount: 80,
            origin: 'horse',
            pot: 80,
            toCall: 40,
          },
          {
            seat: 1,
            userId: 'human-opener',
            stage: 'river',
            action: 'call',
            amount: 40,
            origin: 'player',
            pot: 160,
            toCall: 40,
          },
        ],
        showdown: [
          { userId: 'human-opener', handName: 'Two Pair' },
          { userId: 'horse-btn', handName: 'One Pair' },
        ],
      },
      // True river pot-sized raise: pot=40, opener bets 40 (pot=80, toCall=40), horse pot-raises to 160 ->
      // raiseFrac = (160 - 40) / (80 + 40) = 1.00 (>= 0.90 -> DOES count in potRiverBluff!)
      {
        id: 'h-w1m2-potraise',
        game: 'plo5',
        bb: 2,
        btn: 2,
        board: ['Ah', 'Kd', '7c', '4s', '2h'],
        players: [
          { seat: 1, userId: 'human-opener', isHorse: false },
          { seat: 2, userId: 'horse-btn', isHorse: true },
        ],
        actions: [
          {
            seat: 1,
            userId: 'human-opener',
            stage: 'river',
            action: 'bet',
            amount: 40,
            origin: 'player',
            pot: 40,
            toCall: 0,
          },
          {
            seat: 2,
            userId: 'horse-btn',
            stage: 'river',
            action: 'raise',
            amount: 160,
            origin: 'horse',
            pot: 80,
            toCall: 40,
          },
          {
            seat: 1,
            userId: 'human-opener',
            stage: 'river',
            action: 'call',
            amount: 120,
            origin: 'player',
            pot: 240,
            toCall: 120,
          },
        ],
        showdown: [
          { userId: 'human-opener', handName: 'Flush' },
          { userId: 'horse-btn', handName: 'One Pair' },
        ],
      },
      // Single-entry showdown (uncontested show, showdown.length === 1) must NOT enter sd.strong.r
      {
        id: 'h-w1m2-single-sd',
        game: 'plo5',
        bb: 2,
        btn: 1,
        board: ['Ah', 'Kd', '7c', '4s', '2h'],
        players: [
          { seat: 1, userId: 'human-short', isHorse: false },
          { seat: 2, userId: 'horse-btn', isHorse: true },
        ],
        actions: [
          {
            seat: 1,
            userId: 'human-short',
            stage: 'river',
            action: 'bet',
            amount: 20,
            origin: 'player',
            pot: 20,
            toCall: 0,
          },
          {
            seat: 2,
            userId: 'horse-btn',
            stage: 'river',
            action: 'fold',
            amount: 0,
            origin: 'horse',
            pot: 40,
            toCall: 20,
          },
        ],
        showdown: [{ userId: 'human-short', handName: 'One Pair' }],
      },
    ];

    const report = buildRegimeAndTellReport({
      sinceMs,
      untilMs,
      games: ['plo5'],
      netThresholdBb: 100,
      cohortRows: [
        {
          uid: 'human-short',
          game: 'plo5',
          hands_window: 2,
          net_bb_window: 200,
          life_hands: 100,
          rec_at: String(untilMs - sevenDaysMs),
          life: {
            'pf.vpip': [100, 50],
            'pf.pfr': [100, 20],
            'pf.3bet': [50, 5],
            'sd.strong.r': [40, 20],
          },
          rec: {
            'pf.vpip': [40, 20],
            'pf.pfr': [40, 8],
            'pf.3bet': [20, 2],
            'sd.strong.r': [20, 10],
          },
        },
        {
          uid: 'human-opener',
          game: 'plo5',
          hands_window: 2,
          net_bb_window: 150,
          life_hands: 100,
          rec_at: String(untilMs - sevenDaysMs),
          life: { 'pf.vpip': [100, 50], 'sd.strong.r': [40, 20] },
          rec: { 'pf.vpip': [40, 20], 'sd.strong.r': [20, 10] },
        },
      ],
      hands,
    });

    const shortRow = report.cohort.find((c) => c.playerTag === 'P-human-sh')!;
    // Numeric epoch-ms rec_at (7d old) decayed rec7d.n from 40 -> 20
    expect(shortRow.metrics['pf.vpip'].rec7d.n).toBe(20);
    // Short all-in call: VPIP = 1/1, PFR = 0/1, 3bet = 0/1
    expect(shortRow.metrics['pf.vpip'].win48h).toEqual({ n: 1, rate: 1 });
    expect(shortRow.metrics['pf.pfr'].win48h).toEqual({ n: 1, rate: 0 });
    expect(shortRow.metrics['pf.3bet'].win48h).toEqual({ n: 1, rate: 0 });
    // Single-entry showdown did NOT increment sd.strong.r
    expect(shortRow.metrics['sd.strong.r'].win48h.n).toBe(0);

    // Horse river min-raise (0.333p) excluded; ONLY the true pot-sized raise (1.00p) counted!
    expect(report.tells.plo5.potRiverBluffNonStrong.horse.n).toBe(1);
    expect(report.tells.plo5.potRiverBluffNonStrong.horse.hits).toBe(1);
    expect(report.tells.plo5.potRiverBluffAir.horse.n).toBe(1);
    expect(report.tells.plo5.potRiverBluffAir.horse.hits).toBe(1);
  });
});
