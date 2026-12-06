/**
 * LAW (owner orders quoted in docs/player-hud/BRIEF.md and CLAUDE.md 10.5; documented in
 * docs/player-hud/INTEGRITY.md): the integrity signals built from the player HUD's public counts are one formula
 * for every account, read nothing dealt face down, do no input or output, and reach no player.
 *
 * 1. No executable token (identifier or string literal; comments are not code) of a source under
 *    services/playerHud/integrity/ names a kind of player, and no key or sentence of a result does either.
 * 2. The exported functions take counts and nothing else: their parameter lists are pinned, and the same counts
 *    give the same result whatever else is stuck on the input.
 * 3. No executable token names a card field, a hole-card source or a hand row.
 * 4. The modules are pure: they import only each other, the versus profile's types and two constant lists of the
 *    lifetime profile, and name no database client, network call, clock, timer, random source, file or log.
 * 5. Nothing in the player HUD's own sources or its handler imports them: a signal cannot ride in a HUD packet.
 * 6. (2026-12-03, lane INTEGRITY-WIRE) The signals and their wiring into the integrity feed
 *    (server/src/integrity/PublicCountReview.ts, PublicCountSources.ts) are for operators only: no file under
 *    server/src/handlers, server/src/transport, or server/src/services/playerHud outside integrity/ imports any of
 *    them, so no HTTP answer, socket message or HUD packet can carry a signal.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SERVER_SRC,
  executableTokens,
  parameterNames,
  playerHudSourceFiles,
} from '../_playerHudSourceScan.js';
import {
  evaluatePairSignals,
  pairSignalReasons,
  type PairSide,
  type PairSignalInput,
} from './pairSignals.js';
import { evaluateSoloSignals, type SoloCount } from './soloSignals.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SOURCES = readdirSync(HERE)
  .filter((name) => /\.ts$/.test(name) && !/\.test\.ts$/.test(name))
  .sort()
  .map((name) => join(HERE, name));

const FORBIDDEN_IN_CODE = /horse|is_?horse|(^|[^a-z])bots?([^a-z]|$)|[a-z]Bots?([A-Z_]|$)/i;
const FORBIDDEN_WORDS = new Set([
  'horse',
  'horses',
  'ishorse',
  'bot',
  'bots',
  'robot',
  'robots',
  'ai',
  'house',
  'sim',
  'simulated',
  'synthetic',
  'human',
  'humans',
  'person',
  'fleet',
  'script',
  'scripted',
  'automated',
]);
const CARDS = /cards?$|^cards?|hole|hand_history|handHistory/i;
/** a key or sentence split into its words: camelCase, snake_case, spaces and punctuation */
const words = (text: string): string[] =>
  text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

const count = (n: number, hits: number): [number, number] => [n, hits];
function pairInput(): PairSignalInput {
  const side = (pair: [number, number]): PairSide => ({
    versus: {
      hands: count(900, 300),
      threeBet: pair,
      cbet: count(40, 6),
      foldTo3Bet: count(40, 31),
      foldToCbet: count(60, 45),
      showdownWon: count(24, 20),
      showdownLost: count(24, 4),
    },
    field: {
      threeBet: count(1000 + pair[0], 80 + pair[1]),
      cbet: count(1040, 606),
      foldTo3Bet: count(1040, 531),
      foldToCbet: count(1060, 545),
      showdown: count(224, 104),
    },
  });
  return { a: side(count(90, 0)), b: side(count(29, 0)) };
}
function soloLife(): Record<string, SoloCount> {
  const life: Record<string, SoloCount> = {};
  for (const p of ['BTN', 'CO', 'EP', 'SB', 'BB']) {
    life[`pf.vpip@${p}`] = count(2000, 500);
    life[`pf.pfr@${p}`] = count(2000, 380 + p.length);
  }
  return life;
}
/** every key and every string value of a result */
function keysAndTexts(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) keysAndTexts(v, out);
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      keysAndTexts(v, out);
    }
  return out;
}

describe('LAW: the integrity signals take counts only', () => {
  it('the lane has exactly its three sources', () => {
    expect(SOURCES.map((f) => f.slice(HERE.length + 1))).toEqual([
      'pairSignals.ts',
      'soloSignals.ts',
      'tailMath.ts',
    ]);
  });

  it('no executable token names a kind of player', () => {
    const hits: string[] = [];
    let seen = 0;
    for (const file of SOURCES)
      for (const t of executableTokens(file)) {
        seen += 1;
        if (FORBIDDEN_IN_CODE.test(t.text) || words(t.text).some((w) => FORBIDDEN_WORDS.has(w)))
          hits.push(`${t.file}:${t.line} ${t.kind} ${t.text}`);
      }
    expect(seen).toBeGreaterThan(1000);
    expect(hits).toEqual([]);
    for (const probe of ['isHorse', 'is_horse', 'horseSeat', 'bot', 'isBot', 'bot_flag', 'a human'])
      expect(
        FORBIDDEN_IN_CODE.test(probe) || words(probe).some((w) => FORBIDDEN_WORDS.has(w)),
        probe
      ).toBe(true);
    for (const safe of ['both', 'bottom', 'said', 'simple', 'household'])
      expect(
        FORBIDDEN_IN_CODE.test(safe) || words(safe).some((w) => FORBIDDEN_WORDS.has(w)),
        safe
      ).toBe(false);
  });

  it('the exported functions take counts and nothing that says what an account is', () => {
    const pair = join(HERE, 'pairSignals.ts');
    const solo = join(HERE, 'soloSignals.ts');
    expect(parameterNames(pair, 'evaluatePairSignals')).toEqual(['input']);
    expect(parameterNames(pair, 'pairFieldCounts')).toEqual(['life', 'exact']);
    expect(parameterNames(pair, 'pairVersusCounts')).toEqual(['player', 'partner', 'profile']);
    expect(parameterNames(pair, 'pairSignalReasons')).toEqual(['result']);
    expect(parameterNames(solo, 'evaluateSoloSignals')).toEqual(['life']);
    // and those are all the functions the two signal modules export
    for (const [file, names] of [
      [pair, ['evaluatePairSignals', 'pairFieldCounts', 'pairSignalReasons', 'pairVersusCounts']],
      [solo, ['evaluateSoloSignals']],
    ] as const) {
      const exported = [...readFileSync(file, 'utf8').matchAll(/^export function (\w+)/gm)]
        .map((m) => m[1])
        .sort();
      expect(exported).toEqual([...names]);
    }
    // the fields of the pair input are counts: the declared members of its three interfaces
    const source = readFileSync(pair, 'utf8');
    const members = (name: string): string[] => {
      const body = new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`).exec(source);
      expect(body, name).not.toBeNull();
      return [...body![1].matchAll(/^\s{2}(\w+)\??:/gm)].map((m) => m[1]);
    };
    expect(members('PairSignalInput')).toEqual(['a', 'b']);
    expect(members('PairSide')).toEqual(['field', 'versus']);
    expect(members('PairFieldCounts')).toEqual([
      'threeBet',
      'foldTo3Bet',
      'cbet',
      'foldToCbet',
      'showdown',
    ]);
  });

  it('the same counts give the same result whatever else is stuck on the input', () => {
    const plain = pairInput();
    const marked = pairInput() as unknown as Record<string, Record<string, unknown>>;
    for (const m of ['a', 'b']) {
      Object.assign(marked[m], { is_horse: true, isHorse: true, kind: 'x', name: 'Somebody' });
      Object.assign(marked[m].field as object, { is_horse: true, tier: 'vip' });
      Object.assign(marked[m].versus as object, { is_horse: [1, 1], viewer: 'x' });
    }
    Object.assign(marked, { is_horse: true });
    const want = evaluatePairSignals(plain);
    expect(want.fired.length).toBeGreaterThan(0);
    expect(evaluatePairSignals(marked as unknown as PairSignalInput)).toEqual(want);

    const life = soloLife();
    const wantSolo = evaluateSoloSignals(life);
    expect(wantSolo.review).toBe(true);
    expect(
      evaluateSoloSignals({
        ...life,
        is_horse: [1, 1],
        isHorse: [1, 1],
        user: [9, 9],
      } as Record<string, SoloCount>)
    ).toEqual(wantSolo);
  });

  it('no key and no sentence of a result names a kind of player', () => {
    const pair = evaluatePairSignals(pairInput());
    const results = [
      pair,
      pairSignalReasons(pair),
      evaluatePairSignals({
        a: { versus: null, field: pairInput().a.field },
        b: { versus: null, field: pairInput().b.field },
      }),
      evaluateSoloSignals(soloLife()),
      evaluateSoloSignals({}),
    ];
    let seen = 0;
    for (const r of results)
      for (const text of keysAndTexts(r)) {
        seen += 1;
        expect(FORBIDDEN_IN_CODE.test(text), text).toBe(false);
        expect(
          words(text).filter((w) => FORBIDDEN_WORDS.has(w)),
          text
        ).toEqual([]);
      }
    expect(seen).toBeGreaterThan(100);
  });

  it('no executable token names a card field, a hole-card source or a hand row', () => {
    const hits: string[] = [];
    for (const file of SOURCES)
      for (const t of executableTokens(file))
        if (CARDS.test(t.text)) hits.push(`${t.file}:${t.line} ${t.kind} ${t.text}`);
    expect(hits).toEqual([]);
    for (const probe of ['cards', 'holeCards', 'hole_cards', 'table_hole_cards', 'hand_history'])
      expect(CARDS.test(probe), probe).toBe(true);
  });

  it('the modules are pure: a fixed import list and no input, output, clock or random source', () => {
    const imports: Record<string, string[]> = {};
    for (const file of SOURCES) {
      imports[file.slice(HERE.length + 1)] = [
        ...readFileSync(file, 'utf8').matchAll(/from '([^']+)'/g),
      ]
        .map((m) => m[1])
        .sort();
      const tokens = executableTokens(file).map((t) => t.text);
      for (const io of [
        'supabase',
        'from',
        'rpc',
        'insert',
        'update',
        'upsert',
        'fetch',
        'process',
        'Date',
        'performance',
        'random',
        'readFileSync',
        'writeFileSync',
        'setTimeout',
        'setInterval',
        'console',
        'require',
      ])
        expect(tokens, `${file}: ${io}`).not.toContain(io);
    }
    expect(imports).toEqual({
      'pairSignals.ts': [
        '../../../engine/opponentHud/OpponentHudProfile.js',
        '../PlayerHudVersusProfile.js',
        './tailMath.js',
      ],
      'soloSignals.ts': ['../../../engine/opponentHud/OpponentHudProfile.js', './tailMath.js'],
      'tailMath.ts': [],
    });
    // the versus profile is imported for its types only: nothing of it runs here
    expect(readFileSync(join(HERE, 'pairSignals.ts'), 'utf8')).toMatch(
      /import type \{[^}]*\} from '\.\.\/PlayerHudVersusProfile\.js';/
    );
  });

  it('nothing in the player HUD sources or its handler imports the signals', () => {
    const files = playerHudSourceFiles().filter((f) => existsSync(f));
    expect(files.length).toBeGreaterThan(5);
    const hits: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      if (
        /['"][^'"]*\/integrity\/[^'"]*['"]/.test(source) ||
        /pairSignals|soloSignals/.test(source)
      )
        hits.push(file.slice(SERVER_SRC.length + 1));
    }
    expect(hits).toEqual([]);
  });

  it('operators only: no handler, transport or player HUD source imports the signals or their feed wiring', () => {
    const roots = ['handlers', 'transport', 'services/playerHud'].map((r) => join(SERVER_SRC, r));
    const integrityDir = join(SERVER_SRC, 'services/playerHud/integrity');
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (full === integrityDir) continue;
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx|mts|js|mjs)$/.test(name)) files.push(full);
      }
    };
    for (const root of roots) if (existsSync(root)) walk(root);
    expect(files.length).toBeGreaterThan(50);
    const MODULE =
      /(pairSignals|soloSignals|tailMath|PublicCountReview|PublicCountSources|PublicCountEventSink)(\.js|\.ts)?['"]/;
    const IMPORT =
      /(?:import|export)[^;]*?from\s*(['"][^'"]+['"])|import\s*\(\s*(['"][^'"]+['"])\s*\)|require\(\s*(['"][^'"]+['"])\s*\)/g;
    const hits: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      for (const m of source.matchAll(IMPORT)) {
        const spec = m[1] ?? m[2] ?? m[3] ?? '';
        if (MODULE.test(spec)) hits.push(`${file.slice(SERVER_SRC.length + 1)} -> ${spec}`);
      }
    }
    expect(hits).toEqual([]);
  });
});
