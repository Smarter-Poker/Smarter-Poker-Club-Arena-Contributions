/**
 * LAW (opponentRecordIsOnePerPlayer; lead-15 constraint 2026-12-05, bar SJ18): the one record is the ENGINE's.
 * opponent_hud_profiles and the HUD read functions also feed the player-facing Smarter HUD (stats for in-game use;
 * spectators never see them; nothing may say or reveal that a seat is a Horse). So:
 *  (1) every function this lane's migrations create or redefine is executable by service_role only (REVOKE from
 *      PUBLIC, anon, authenticated; no GRANT to a client role); no view, policy, table or column grant is added;
 *  (2) the record's sections (orec: ctx / sty / br) are read only by the engine's decision packet: no client-facing
 *      module (handlers, transport, player HUD services) imports the record or reads them;
 *  (3) nothing the record stores distinguishes a Horse seat from a person (no isHorse / origin / horse field);
 *  (4) additive only: no existing HUD table or column is altered, renamed or dropped.
 * Mutation-checked in the last case.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyRecordHand,
  applyRecordStyle,
  emptyRecordSections,
  recordHandIncrements,
  recordStyleOfHand,
} from './OpponentRecordSections.js';

const SERVER_SRC = fileURLToPath(new URL('../../', import.meta.url));
const REPO = join(SERVER_SRC, '..', '..');
const MIGRATIONS = [
  '20261207233002_one_opponent_record_hands_page_speed_and_boot_page_by_eviden.sql',
  '20261207233003_horse_option_register_opponent_record_is_one_per_player.sql',
].map((f) => [f, readFileSync(join(REPO, 'supabase', 'migrations', f), 'utf8')] as const);

/** The offences of one migration text against (1) and (4). */
function clientReachOffences(sql: string): string[] {
  const out: string[] = [];
  const code = sql.replace(/--[^\n]*/g, '');
  for (const m of code.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([\w.]+)\s*\(/gi)) {
    const fn = m[1]!;
    const esc = fn.replace(/\./g, '\\.');
    if (
      !new RegExp(
        `REVOKE\\s+ALL\\s+ON\\s+FUNCTION\\s+${esc}\\s*\\([^;]*FROM\\s+PUBLIC\\s*,\\s*anon\\s*,\\s*authenticated`,
        'i'
      ).test(code)
    )
      out.push(`${fn}: not revoked from PUBLIC, anon, authenticated`);
  }
  if (/GRANT[^;]*\bTO\s+[^;]*\b(anon|authenticated|PUBLIC)\b/i.test(code))
    out.push('grant to a client role');
  if (
    /CREATE\s+(OR\s+REPLACE\s+)?VIEW|CREATE\s+POLICY|ALTER\s+TABLE|DROP\s+TABLE|RENAME\s+(COLUMN|TO)/i.test(
      code
    )
  )
    out.push('view / policy / table change');
  return out;
}

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...filesUnder(p));
    else if (/\.tsx?$/.test(e.name) && !/\.test\.|test-support/.test(e.name)) out.push(p);
  }
  return out;
}

describe('LAW: the one opponent record is reachable by the engine only (SJ18)', () => {
  it('(1)(4) the lane migrations grant to service_role only and change no HUD table, view or policy', () => {
    for (const [f, sql] of MIGRATIONS) expect(clientReachOffences(sql), f).toEqual([]);
  });
  it('(2) no client-facing module imports the record or reads its sections', () => {
    const client = ['handlers', 'transport', join('services', 'playerHud')].flatMap((d) =>
      filesUnder(join(SERVER_SRC, d))
    );
    expect(client.length).toBeGreaterThan(10);
    for (const f of client) {
      const t = readFileSync(f, 'utf8');
      expect(
        /opponentRecord\/|\.orec\b|showdown_reveal|opponentRecordSnapshotField/.test(t),
        f
      ).toBe(false);
    }
    // the record's sections are read by the decision packet and the profile's own writer / validator only, and by
    // the engine's pure wager read (AGGREAD v2: his vsl cells into the decision field; engine-side, no client import)
    const readers = filesUnder(SERVER_SRC).filter((f) => /\.orec\b/.test(readFileSync(f, 'utf8')));
    expect(readers.map((f) => f.slice(SERVER_SRC.length)).sort()).toEqual([
      'engine/opponentHud/OpponentHudProfile.ts',
      'engine/opponentRecord/OpponentWagerRead.ts',
      'services/OpponentHudStore.ts',
    ]);
    // ...and that pure read is imported only by the engine and the main-thread store that builds the decision field
    const wagerReadImporters = filesUnder(SERVER_SRC).filter(
      (f) =>
        !f.endsWith('.test.ts') &&
        /opponentRecord\/OpponentWagerRead\.js'/.test(readFileSync(f, 'utf8'))
    );
    for (const f of wagerReadImporters)
      expect(
        /\/engine\/|\/services\/OpponentHudStore\.ts$/.test(f.slice(SERVER_SRC.length - 1)),
        f
      ).toBe(true);
    expect(wagerReadImporters.length).toBeGreaterThan(0);
  });
  it('(3) a hand with a Horse seat leaves no Horse mark in the record', () => {
    const H = '60000000-0000-4000-8000-0000000000aa';
    const P = '60000000-0000-4000-8000-0000000000bb';
    const actions = [
      { userId: H, stage: 'preflop', action: 'raise', amount: 6, origin: 'horse_policy' },
      { userId: P, stage: 'preflop', action: 'call', amount: 6 },
      { userId: H, stage: 'flop', action: 'bet', amount: 6, origin: 'horse_policy' },
      { userId: P, stage: 'flop', action: 'call', amount: 6 },
      { userId: H, stage: 'river', action: 'bet', amount: 12, origin: 'horse_policy' },
      { userId: P, stage: 'river', action: 'call', amount: 12 },
    ];
    for (const u of [H, P]) {
      const s = emptyRecordSections();
      const ctx = { mode: 'cash', size: 'hu', speed: 'table' } as const;
      const inc = recordHandIncrements(actions).get(u);
      if (inc) applyRecordHand(s, ctx, 1e9, 'abc', inc);
      const sty = recordStyleOfHand(actions, [{ userId: H, mucked: false, handName: 'flush' }]);
      applyRecordStyle(s, ctx, sty.agg.get(u), sty.river.get(u));
      expect(JSON.stringify(s)).not.toMatch(/horse|origin|policy|isHorse|is_horse/i);
    }
  });
  it('MUTATION: a client grant, a missing revoke or a column rename is caught', () => {
    const sql = MIGRATIONS[0]![1];
    expect(
      clientReachOffences(sql.replace(/TO service_role;/, 'TO service_role, authenticated;'))
    ).not.toEqual([]);
    expect(
      clientReachOffences(
        sql.replace(/REVOKE ALL ON FUNCTION public\.fn_opponent_hud_hands_page_v2[^;]*;/, '')
      )
    ).not.toEqual([]);
    expect(
      clientReachOffences(
        `${sql}\nALTER TABLE public.opponent_hud_profiles RENAME COLUMN profile TO p;`
      )
    ).not.toEqual([]);
  });
});
