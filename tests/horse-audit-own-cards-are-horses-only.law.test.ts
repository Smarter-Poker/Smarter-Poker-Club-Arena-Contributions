/**
 * ===========================================================================
 *  LAW: THE HAND AUDITS READ A HORSE'S OWN CARDS ONLY FOR ITS OWN DECISION
 * ===========================================================================
 *
 * Why (2026-12-01, PLO-OWNER lead-12 worker PREFLOP): the 96-hour WooWoo audit
 * could not grade 4,402 Horse preflop folds. The Horse's cards were recorded
 * all along (smarter_private.horse_dealt_hole_cards, migration 20261120014240,
 * every hand since 2026-11-20 19:12Z), but the PLO and Hold'em hand audits
 * read only showdown cards and ca_hand_facts.hole_cards, which is null unless
 * chips went in. scripts/ops/horse-audit-own-cards.mjs is now the one opt-in
 * reader (--horse-own-cards). This law pins what it may and may not do:
 *
 *   1. The SQL re-joins profiles.is_horse IS TRUE: a non-Horse row can never
 *      leave the database (the table admits only Horses; this is the second lock).
 *   2. Without the option neither audit's SQL names the table.
 *   3. The parsed own cards keep only seats the hand marks as Horses: a person
 *      in the column is dropped (third lock).
 *   4. A Horse's own cards are the hero's cards in ITS OWN decision only: they
 *      never become shown cards of the hand, so no other seat is ever priced or
 *      given hindsight with them.
 *   5. With the option a Horse preflop fold is graded exactly (cards_from own);
 *      without it, the same fold stays in the node tier.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { horseOwnCardsSql, ownCardsOf } from '../scripts/ops/horse-audit-own-cards.mjs';
import { auditSql } from '../scripts/ops/horse-hand-audit-omaha-lib/sql.mjs';
import { parseHand as parseOmaha } from '../scripts/ops/horse-hand-audit-omaha-lib/hand.mjs';
import { buildAudit } from '../scripts/ops/horse-hand-audit-omaha.mjs';
import {
  audit as auditHoldem,
  buildHandsSql,
  makeModel,
  measureFrequencies,
  parseHand as parseHoldem,
} from '../scripts/ops/horse-hand-audit-holdem-lib.mjs';
import { preflopMatrix } from '../scripts/ops/horse-hand-audit-holdem-eval.mjs';

const ROOT = resolve(__dirname, '..');
const TABLE = 'horse_dealt_hole_cards';
const IS_HORSE_JOIN = 'join public.profiles hp on hp.id = c.user_id and hp.is_horse is true';

const P = 'aaaaaaaa-0000-0000-0000-00000000000a'; // a person
const H1 = 'bbbbbbbb-0000-0000-0000-00000000000b'; // the Horse that folds preflop
const H2 = 'cccccccc-0000-0000-0000-00000000000c'; // another Horse that plays on

describe('LAW: the hand audits read a Horse own cards only for its own decision', () => {
  it('the SQL re-joins profiles.is_horse and is the only place either audit names the table', () => {
    const sql = horseOwnCardsSql('h');
    expect(sql).toContain(`smarter_private.${TABLE}`);
    expect(sql).toContain(IS_HORSE_JOIN);
    expect(sql).toMatch(/^\(select jsonb_object_agg/);
    expect(() => horseOwnCardsSql('h; drop')).toThrow();
    const from = '2026-11-30T00:00:00Z';
    const to = '2026-11-30T01:00:00Z';
    expect(auditSql({ from, to })).not.toContain(TABLE);
    expect(auditSql({ from, to, horseOwnCards: true })).toContain(IS_HORSE_JOIN);
    const since = Date.parse(from);
    const until = Date.parse(to);
    expect(buildHandsSql({ since, until, mode: 'cash', peopleOnly: true })).not.toContain(TABLE);
    expect(
      buildHandsSql({ since, until, mode: 'cash', peopleOnly: true, horseOwnCards: true })
    ).toContain(IS_HORSE_JOIN.replace('c.hand_id', 'c.hand_id'));
    for (const f of [
      'scripts/ops/horse-hand-audit-omaha-lib/sql.mjs',
      'scripts/ops/horse-hand-audit-omaha-lib/hand.mjs',
      'scripts/ops/horse-hand-audit-omaha-lib/audit.mjs',
      'scripts/ops/horse-hand-audit-holdem-lib.mjs',
      'scripts/ops/horse-hand-audit-omaha.mjs',
      'scripts/ops/horse-hand-audit-holdem.mjs',
    ])
      expect(readFileSync(resolve(ROOT, f), 'utf8')).not.toContain(TABLE);
  });

  it('keeps only seats the hand marks as Horses, and only clean distinct cards', () => {
    const parse = (c: string) => ['As', 'Kd', 'Qh', 'Jc', '2s'].indexOf(c);
    const own = ownCardsOf(
      { [H1]: ['As', 'Kd'], [P]: ['Qh', 'Jc'], [H2]: ['As', 'As'] },
      new Set([H1, H2]),
      parse,
      [2]
    );
    expect([...own.keys()]).toEqual([H1]);
    expect(ownCardsOf(null, new Set([H1]), parse, [2]).size).toBe(0);
  });

  // PLO5: H1 (UTG) folds preflop, P opens, H2 calls; no showdown. The hoc column also carries P (it never can from
  // the database; the parser must still drop it) and H2.
  const ploRow = (withOwn: boolean) => ({
    id: 'law-plo-1',
    created_at: '2026-11-30 12:00:00+00',
    gv: 'plo5',
    bb: '2.00',
    btn: '3',
    build: 'lawbuild0000',
    hh: true,
    rake: '0',
    bbj: '0',
    pot: '15.00',
    tid: 't1',
    cc: ['8clubs', 'Tdiamonds', '8diamonds'],
    cc2: null,
    rit: null,
    bomb: false,
    pl: [
      [1, H2, 196, 'LawHorseTwo', true],
      [2, P, 211, 'LawPerson', false],
      [3, H1, 200, 'LawHorseOne', true],
    ],
    ac: [
      [1, 'preflop', 'sb', 1, 'forced', false, null, null, H2],
      [2, 'preflop', 'bb', 2, 'forced', false, null, null, P],
      [3, 'preflop', 'fold', 0, 'horse_policy', null, 3, 2, H1],
      [1, 'preflop', 'call', 1, 'horse_policy', null, 4, 1, H2],
      [2, 'preflop', 'raise', 6, 'human', null, 4, 0, P],
      [1, 'preflop', 'call', 4, 'horse_policy', null, 10, 4, H2],
      [1, 'flop', 'check', 0, 'horse_policy', null, 12, 0, H2],
      [2, 'flop', 'bet', 3, 'human', null, 12, 0, P],
      [1, 'flop', 'fold', 0, 'horse_policy', null, 15, 3, H2],
      [2, 'flop', 'return', 3, null, null, null, null, P],
    ],
    w: [{ userId: P, amount: 12, potIndex: 0 }],
    pots: [{ amount: 12, eligible: [P] }],
    sd: [],
    hc: null,
    ...(withOwn
      ? {
          hoc: {
            [H1]: ['As', 'Ad', 'Ks', 'Kd', '2c'],
            [H2]: ['7h', '6h', '5c', '4c', '9s'],
            [P]: ['Qh', 'Qc', 'Jh', 'Jc', '3d'],
          },
        }
      : {}),
  });

  it('PLO: own cards never become shown cards, and a person in the column is dropped', () => {
    const h = parseOmaha(ploRow(true));
    expect(h.shown.size).toBe(0);
    expect([...h.own.keys()].sort()).toEqual([H1, H2].sort());
    expect(h.own.has(P)).toBe(false);
  });

  it('PLO: with own cards the preflop fold is graded exactly (cards_from own); without them it is node tier', () => {
    const tables = JSON.parse(
      readFileSync(
        resolve(ROOT, 'scripts/ops/horse-hand-audit-omaha-lib/range-tables.json'),
        'utf8'
      )
    );
    const foldOf = (rows: Array<Record<string, unknown>>) =>
      rows.find((d) => d.horse === 'LawHorseOne' && d.street === 'preflop')!;
    const on = buildAudit([ploRow(true)], { tables, peopleOnly: true });
    const off = buildAudit([ploRow(false)], { tables, peopleOnly: true });
    const f1 = foldOf(on.decisions);
    expect(f1.tier).toBe('A');
    expect(f1.cards_from).toBe('own');
    // no opponent was shown: there is no hindsight for the fold (H2's and P's cards were never used)
    expect(f1.eq_hind ?? null).toBeNull();
    expect(foldOf(off.decisions).tier).toBe('B');
    // every own-card grade is a Horse's own decision
    for (const d of on.decisions.filter((x: Record<string, unknown>) => x.cards_from === 'own'))
      expect(['LawHorseOne', 'LawHorseTwo']).toContain(d.horse);
  });

  // Hold'em: seat 1 Horse (button/SB) raises, seat 2 person calls, seat 3 Horse folds preflop... heads-up shape kept
  // simple: H1 folds to the person's raise.
  const nlhRow = (withOwn: boolean) => ({
    hand: {
      id: 'law-nlh-1',
      ts: '2026-11-30T12:00:00Z',
      tid: null,
      bb: 2,
      sb: 1,
      btn: 1,
      board: [],
      build: 'lawbuild0000',
      rake: 0,
      pl: [
        [1, H1, 'LawHorseOne', 200, true],
        [2, P, 'LawPerson', 200, false],
      ],
      sd: [],
      shown: null,
      win: [[P, 4]],
      pots: [[4, [H1, P]]],
      stage: null,
      acts: [
        ['1', 'preflop', 'sb', 1, 'forced', null, null, null, null, null],
        ['2', 'preflop', 'bb', 2, 'forced', null, null, null, null, null],
        [
          '1',
          'preflop',
          'call',
          1,
          'horse_policy',
          3,
          1,
          2,
          [
            [1, 199, 1, 1, 0, 0, 0],
            [2, 198, 2, 2, 0, 0, 0],
          ],
          'false',
        ],
        [
          '2',
          'preflop',
          'raise',
          8,
          'player',
          4,
          0,
          2,
          [
            [1, 198, 2, 2, 0, 0, 0],
            [2, 198, 2, 2, 0, 0, 0],
          ],
          'false',
        ],
        [
          '1',
          'preflop',
          'fold',
          0,
          'horse_policy',
          10,
          6,
          8,
          [
            [1, 198, 2, 2, 0, 0, 0],
            [2, 192, 8, 8, 0, 0, 0],
          ],
          'false',
        ],
        ['2', 'preflop', 'return', 6, null, null, null, null, null, null],
      ],
      ...(withOwn ? { hoc: { [H1]: ['Ah', 'Kh'], [P]: ['2c', '7d'] } } : {}),
    },
  });

  it("Hold'em: the Horse's preflop fold is graded exactly with its own cards only; the person's are dropped", () => {
    const H = parseHoldem(nlhRow(true))!;
    expect(H.shown.size).toBe(0);
    expect([...H.own.keys()]).toEqual([H1]);
    const model = makeModel({
      matrix: preflopMatrix({ samples: 20 }),
      freqs: measureFrequencies([H]),
    });
    const on = auditHoldem([nlhRow(true)], { model });
    const off = auditHoldem([nlhRow(false)], { model });
    const fold = on.exact.find((r: { d: { kind: string } }) => r.d.kind === 'fold');
    expect(fold).toBeTruthy();
    expect(fold.cardsFrom).toBe('own');
    expect(fold.horse).toBe('LawHorseOne');
    expect(fold.hindEq ?? null).toBeNull();
    expect(off.exact.length).toBe(0);
  });
});
