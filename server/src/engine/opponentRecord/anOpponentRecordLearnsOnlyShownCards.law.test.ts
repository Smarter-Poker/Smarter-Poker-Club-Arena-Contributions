/**
 * LAW (opponentRecordIsOnePerPlayer, bar SJ16, lead ruling (a) 2026-12-05): the one opponent record learns from
 * cards ONLY what the hand revealed at showdown, through ONE reader (ShowdownReveal.showdownRevealOf).
 *
 * Why: the record learns what his wagers were shown to be (the bet-read value class). The engine holds every dealt
 * card (the roster's cards, a Horse's private dealt cards); any of them in the record would be a cheating vector. So:
 *  1. the reader's source names only the showdown list (mucked === false, strictly) and the stored reveal; never the
 *     dealt roster, a Horse's private cards, or anything else (source scan, mutation-checked below);
 *  2. no other record file reads a card source (one reader);
 *  3. the hands page (the boot catch-up) returns the reveal restricted the same way in SQL;
 *  4. on real hand shapes (muck at showdown, fold-win, run-it-twice, all-in reveal, uncalled bet) only the unmucked
 *     showdown entries' holdings come out.
 * The repo's card laws stay as they are: tests/horse-dealt-hole-cards-stay-private.law.test.ts (this file never
 * names the private table or its payload key) and OpponentHud.law.test.ts (no card in a hand record or profile).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { showdownRevealOf } from './ShowdownReveal.js';

const here = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
const read = (rel: string) => readFileSync(here(rel), 'utf8');
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

/** Card sources the record must never read (the reveal reader included), by the names code would use. */
const FORBIDDEN =
  /\bplayers\b|\.cards\b|\bholeCards(All)?\b|\bdealt\b|horse_(dealt_)?hole_cards|\bhorseHoleCards\b|\bstats_facts\b|\bprivate\b/i;
/** Violations of the reader's source law. */
function readerViolations(src: string): string[] {
  const c = code(src);
  const out: string[] = [];
  if (FORBIDDEN.test(c)) out.push(`reads a forbidden card source: ${FORBIDDEN.exec(c)![0]}`);
  if (!/entry\.mucked === false/.test(c)) out.push('does not require mucked === false');
  if (/mucked\s*!==\s*true|mucked\s*!=\s*true|!\s*entry\.mucked\b/.test(c))
    out.push('treats a missing or truthy-free mucked flag as shown');
  const sources = [...c.matchAll(/\br\.([A-Za-z_]+)/g)].map((m) => m[1]);
  const extra = [...new Set(sources)].filter(
    (s) => !['showdown', 'showdown_reveal', 'hole_cards'].includes(s!)
  );
  if (extra.length) out.push(`reads row fields beyond the reveal: ${extra.join(',')}`);
  return out;
}

const READER = read('./ShowdownReveal.ts');

describe('LAW: the one opponent record learns only cards the showdown revealed', () => {
  it('the reader reads only the showdown list and the stored reveal', () => {
    expect(readerViolations(READER)).toEqual([]);
  });

  it('mutation: each wrong source or a loosened muck test is caught', () => {
    const mutants: [string, string][] = [
      [
        'dealt roster',
        READER.replace(
          'const stored = record(r.showdown_reveal)',
          'const stored = record(r.players) ?? record(r.showdown_reveal)'
        ),
      ],
      [
        'roster cards',
        READER.replace(
          'Array.isArray(holding)',
          'Array.isArray((holding as { cards?: unknown }).cards ?? holding)'
        ),
      ],
      [
        'Horse private cards',
        READER.replace(
          '?? record(r.hole_cards)',
          '?? record(r.hole_cards) ?? record(r.horse_hole_cards)'
        ),
      ],
      ['mucked entry', READER.replace('entry.mucked === false', 'entry.mucked !== true')],
      ['any entry', READER.replace('entry && entry.mucked === false &&', 'entry &&')],
    ];
    for (const [name, m] of mutants) {
      expect(m, name).not.toBe(READER);
      expect(readerViolations(m).length, name).toBeGreaterThan(0);
    }
  });

  it('no other record file reads a card source: one reader', () => {
    const dir = here('.');
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.ts') || f.endsWith('.test.ts') || f === 'ShowdownReveal.ts') continue;
      const c = code(readFileSync(`${dir}/${f}`, 'utf8'));
      expect(c, f).not.toMatch(
        /\bhole_cards\b|\bshowdown_reveal\b|\.cards\b|\bholeCards\b|horse_(dealt_)?hole_cards/
      );
    }
  });

  it('the hands page restricts the reveal to unmucked showdown entries in SQL', () => {
    const dir = here('../../../../supabase/migrations');
    const f = readdirSync(dir).find((x) => x.startsWith('20261207233002_'));
    expect(f).toBeTruthy();
    const sql = readFileSync(`${dir}/${f}`, 'utf8')
      .split('\n')
      .filter((l) => !l.trimStart().startsWith('--'))
      .join('\n');
    const i = sql.indexOf('jsonb_object_agg(');
    expect(i).toBeGreaterThan(0);
    const reveal = sql.slice(i, sql.indexOf('FROM public.hand_history h', i));
    expect(reveal).toContain("e->>'mucked' = 'false'");
    expect(reveal).toMatch(/jsonb_array_elements\(CASE WHEN jsonb_typeof\(h\.showdown\)/);
    expect(reveal).not.toMatch(/players|horse_/);
    // the roster projection still copies seat, userId and stack only
    expect(sql).toContain(
      "jsonb_build_object('seat', p->'seat', 'userId', p->'userId', 'stack', p->'stack')"
    );
  });
});

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const C = 'cccccccc-0000-4000-8000-000000000003';
const card = (s: string) => ({ rank: s[0], suit: s.slice(1) });
const hA = [card('Aspades'), card('Kspades'), card('Qspades'), card('Jspades')];
const hB = [card('2clubs'), card('3clubs'), card('4diamonds'), card('5hearts')];
const hC = [card('9clubs'), card('9diamonds'), card('8hearts'), card('7hearts')];
/** A hand row carrying every card the engine knows, on purpose: the roster's cards and a Horse payload key. */
function hand(
  showdown: unknown,
  stored: Record<string, unknown> | null,
  extra: Record<string, unknown> = {}
) {
  return {
    players: [
      { seat: 1, userId: A, cards: hA },
      { seat: 2, userId: B, cards: hB },
      { seat: 3, userId: C, cards: hC },
    ],
    horse_hole_cards: { [C]: hC },
    showdown,
    hole_cards: stored,
    ...extra,
  };
}
const keys = (row: unknown) => [...showdownRevealOf(row).keys()].sort();

describe('the reveal on real hand shapes', () => {
  it('muck at showdown: the mucked holding never enters, even if stored', () => {
    const row = hand(
      [
        { seat: 1, user_id: A, mucked: false, hand_name: 'Flush' },
        { seat: 2, user_id: B, mucked: true, hand_name: 'Pair' },
      ],
      { [A]: hA, [B]: hB }
    );
    expect(keys(row)).toEqual([A]);
    expect(showdownRevealOf(row).get(A)).toEqual(hA);
  });
  it('fold-win: nothing is shown', () => {
    expect(keys(hand(null, null))).toEqual([]);
    expect(keys(hand(null, { [A]: hA }))).toEqual([]);
  });
  it('uncalled bet: an empty showdown reveals nothing', () => {
    expect(keys(hand([], { [A]: hA }))).toEqual([]);
  });
  it('all-in reveal: both unmucked holdings enter; a third dealt player never does', () => {
    const row = hand(
      [
        { seat: 1, user_id: A, mucked: false },
        { seat: 2, user_id: B, mucked: false },
      ],
      { [A]: hA, [B]: hB }
    );
    expect(keys(row)).toEqual([A, B]);
  });
  it('run-it-twice: the shown holdings are the showdown entries, once', () => {
    const row = hand(
      [
        { seat: 1, user_id: A, mucked: false, board: 1 },
        { seat: 2, user_id: B, mucked: false, board: 1 },
        { seat: 1, user_id: A, mucked: false, board: 2 },
      ],
      { [A]: hA, [B]: hB },
      { rit_boards: [[], []] }
    );
    expect(keys(row)).toEqual([A, B]);
  });
  it('a missing or non-boolean mucked flag reveals nothing', () => {
    expect(keys(hand([{ seat: 1, user_id: A }], { [A]: hA }))).toEqual([]);
    expect(keys(hand([{ seat: 1, user_id: A, mucked: 'false' }], { [A]: hA }))).toEqual([]);
  });
  it('a Horse listed nowhere in the showdown: his private cards never enter', () => {
    const row = hand([{ seat: 1, user_id: A, mucked: false }], { [A]: hA });
    expect(keys(row)).toEqual([A]);
    expect(JSON.stringify([...showdownRevealOf(row).values()])).not.toContain('9clubs');
  });
  it('the hands page form (showdown_reveal) gives the same reveal as the live form (hole_cards)', () => {
    const sd = [
      { seat: 1, user_id: A, mucked: false },
      { seat: 2, user_id: B, mucked: true },
    ];
    const live = showdownRevealOf(hand(sd, { [A]: hA, [B]: hB }));
    const page = showdownRevealOf({ showdown: sd, showdown_reveal: { [A]: hA } });
    expect([...page.entries()]).toEqual([...live.entries()]);
  });
});
