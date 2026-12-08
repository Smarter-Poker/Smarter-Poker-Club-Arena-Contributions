/**
 * LAW (owner order December 3, 2026, docs/player-hud/BRIEF.md hard rules 1, 2, 5 and 6): the player HUD's format and
 * versus profiles are built from public information by one formula for every seat, behind a switch that is off.
 *
 * Dan, the same day: "MAKE SURE THAT THERE IS NOTHING THAT SAYS, 'IM A HORSE'. ANYWHERE."
 *
 * 1. The modules never read a dealt hand: the word does not occur in their executable code, and a row whose private
 *    fields are traps is counted without one of them being touched.
 * 2. Nothing in their executable code names a kind of player, and a row that carries a kind flag on every seat
 *    produces exactly the numbers of the same row without it.
 * 3. With the option off the one call site does no work.
 * 4. The draft migration is service-role only, carries no foreign key, no index, no change to an existing relation
 *    and no Realtime publication, in one transaction.
 * 5. (lane ENGINE-INTEGRATE) The Lightning settlement hands the same accepted hand over at its own one guarded call
 *    site; the adapter and the usage meter keep rules 1 and 2; and the migration's three added functions write rows
 *    only to the two HUD tables and, under the two HUD feature names alone, to vip_feature_usage_monthly.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { fixtureRow, U } from './PlayerHudFormatFixtures.js';
import { setPlayerHudOptionForTest } from './PlayerHudOption.js';
import {
  PlayerHudFormatStore,
  playerHudOnAcceptedHand,
  setPlayerHudFormatStoreForTest,
  type PlayerHudFormatStoreDeps,
} from './PlayerHudFormatStore.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..', '..', '..');
const MODULES = [
  'PlayerHudFormatCounters.ts',
  'PlayerHudFormatProfile.ts',
  'PlayerHudFormatStore.ts',
  'PlayerHudVersusProfile.ts',
  // lane ENGINE-INTEGRATE
  'PlayerHudFormatBuilder.ts',
  'PlayerHudUsageMeter.ts',
];
/** the source with its comments removed: what executes */
const code = (file: string): string =>
  readFileSync(join(HERE, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

const deps = (): PlayerHudFormatStoreDeps => {
  const table = () => ({ read: async () => [], upsert: async () => [] });
  return { format: table(), versus: table(), now: () => 1_800_000_000_000 };
};
const hand = () =>
  fixtureRow({
    id: 1,
    button: 1,
    stacks: { 1: 800, 2: 2000, 3: 1500 },
    acts: [
      [2, 'sb', 50],
      [3, 'bb', 100],
      [1, 'all_in'],
      [2, 'fold'],
      [3, 'call', 700],
    ],
    board: ['2c', '7d', '9h', 'Ks', '3c'],
    showdown: [1, 3],
    winners: [3],
  });
/** wrap a value so every property read anywhere inside it is recorded as a dotted path */
function spy<T extends object>(value: T, reads: Set<string>, path = ''): T {
  return new Proxy(value, {
    get(target, key, receiver) {
      const v = Reflect.get(target, key, receiver);
      if (typeof key !== 'string') return v;
      const at = Array.isArray(target) ? `${path}[]` : path ? `${path}.${key}` : key;
      if (!Array.isArray(target)) reads.add(at);
      return v && typeof v === 'object' ? spy(v as object, reads, at) : v;
    },
  }) as T;
}
const everyoneEntitled = (s: PlayerHudFormatStore) => s.setEntitled(() => true);
const snapshot = (s: PlayerHudFormatStore) =>
  [1, 2, 3].map((n) => [
    s.formatProfile(U(n), 'nlh', 'cash'),
    [1, 2, 3].filter((m) => m !== n).map((m) => s.versusProfile(U(n), U(m), 'nlh')),
  ]);

afterEach(() => {
  setPlayerHudOptionForTest(null);
  setPlayerHudFormatStoreForTest(null);
});

describe('public information only', () => {
  it.each(MODULES)('%s never names a dealt hand in executable code', (file) => {
    expect(code(file)).not.toMatch(/cards?\b/i);
    expect(code(file)).not.toMatch(/hole/i);
  });
  it('an accepted hand is counted without one private field of the row being read', async () => {
    const store = new PlayerHudFormatStore(deps());
    setPlayerHudFormatStoreForTest(store);
    setPlayerHudOptionForTest(true);
    everyoneEntitled(store);
    const reads = new Set<string>();
    const { id, created_at, ...rest } = hand();
    const row = {
      ...rest,
      hole_cards: { [U(1)]: ['As', 'Ad'] },
      board: ['2c'],
      daily_mission_events: [{}],
    };
    playerHudOnAcceptedHand(spy(row, reads), id as string, created_at as string);
    await Promise.resolve();
    expect(store.stats().hands).toBe(1);
    const read = [...reads].sort();
    expect(read.filter((p) => /hole|daily_mission|\.cards$|^board$/i.test(p))).toEqual([]);
    // from each dealt player exactly seat, userId and stack
    expect(read.filter((p) => p.startsWith('players[].')).sort()).toEqual([
      'players[].seat',
      'players[].stack',
      'players[].userId',
    ]);
    // and from the row only the public hand record's fields
    const allowed = new Set([
      'actions',
      'big_blind',
      'bomb_pot',
      'button_seat',
      'community_cards',
      'community_cards2',
      'community_cards3',
      'created_at',
      'ended_at',
      'game_variant',
      'id',
      'players',
      'showdown',
      'tournament_id',
      'winners',
    ]);
    const top = read.filter((p) => !p.includes('.') && !p.includes('['));
    expect(top.filter((k) => !allowed.has(k))).toEqual([]);
    expect(top).toEqual(
      expect.arrayContaining(['actions', 'players', 'winners', 'showdown', 'big_blind'])
    );
    expect(read).not.toContain('hole_cards');
  });
});

describe('one formula for every seat', () => {
  it.each(MODULES)('%s names no kind of player in executable code', (file) => {
    const src = code(file);
    expect(src).not.toMatch(/horse/i);
    expect(src).not.toMatch(/\b(bots?|ai|house|sim|human|person)\b/i);
    expect(src).not.toMatch(/is_?(horse|bot|ai|human)/i);
  });
  it('a kind flag on every seat and action changes no number and is never read', async () => {
    const run = async (decorate: boolean) => {
      const store = new PlayerHudFormatStore(deps());
      store.setArmed(true);
      everyoneEntitled(store);
      const reads = new Set<string>();
      const row = hand() as {
        players: Record<string, unknown>[];
        actions: Record<string, unknown>[];
      };
      if (decorate) {
        row.players.forEach((p, i) =>
          Object.assign(p, { is_horse: i !== 0, isHorse: i !== 0, kind: 'x' })
        );
        row.actions.forEach((a, i) =>
          Object.assign(a, { is_horse: i % 2 === 0, isHorse: i % 2 === 0 })
        );
        Object.assign(row, { has_human: true, horse_exploit_dealt_count: 3 });
      }
      store.onAcceptedHand(spy(row, reads));
      await new Promise((r) => setTimeout(r, 0));
      const out = JSON.stringify(snapshot(store));
      store.setArmed(false);
      return { out, reads };
    };
    const plain = await run(false);
    const flagged = await run(true);
    expect(flagged.out).toBe(plain.out);
    expect(JSON.parse(plain.out)[0][0].hands).toBe(1);
    expect([...flagged.reads].filter((p) => /horse|human|kind/i.test(p))).toEqual([]);
    expect(flagged.out).not.toMatch(/horse|human|"kind"/i);
  });
});

describe('default off, one call site', () => {
  const source = readFileSync(join(HERE, '..', 'supabase', 'handHistory.ts'), 'utf8');
  it('the engine hands the accepted hand over exactly once, after the authoritative commit', () => {
    const calls = source.match(/playerHudOnAcceptedHand\(/g) ?? [];
    expect(calls).toHaveLength(1);
    expect(source.indexOf('playerHudOnAcceptedHand(row, handId, endedAtIso,')).toBeGreaterThan(
      source.indexOf('const inserted = await insertHandHistoryRow(')
    );
    expect(source).toContain(
      'params.anonymous === false ? params.holeCardsAll?.keys() : undefined'
    );
    // a plain statement: not awaited, so settlement never waits on it
    expect(source).not.toMatch(/await\s+playerHudOnAcceptedHand/);
    expect(source).toContain(
      "import { playerHudOnAcceptedHand } from '../playerHud/PlayerHudFormatStore.js';"
    );
  });
  it('with the option off that call reads nothing, starts nothing and cannot throw', () => {
    const store = new PlayerHudFormatStore(deps());
    setPlayerHudFormatStoreForTest(store);
    setPlayerHudOptionForTest(false);
    const reads = new Set<string>();
    const trap = new Proxy(spy(hand(), reads), {
      ownKeys() {
        throw new Error('the row was copied');
      },
    });
    expect(() => playerHudOnAcceptedHand(trap, 'id', 'at')).not.toThrow();
    expect([...reads]).toEqual([]);
    expect(store.stats().hands).toBe(0);
    expect(store.stats().formatProfiles).toBe(0);
  });
  it('the Lightning settlement hands its accepted hand over exactly once, guarded and not awaited', () => {
    const lightning = readFileSync(
      join(HERE, '..', '..', 'lightning', 'LightningHandBackend.ts'),
      'utf8'
    );
    expect(lightning.match(/playerHudOnAcceptedHand\(/g) ?? []).toHaveLength(1);
    expect(lightning).toMatch(
      /try \{\s*playerHudOnAcceptedHand\(\s*a\.handRow,\s*id,[\s\S]*?a\.anonymous === false \? a\.results\.map\(\(r\) => r\.playerId\) : undefined[\s\S]*?a\.handId\s*\);\s*\} catch \{/
    );
    expect(lightning).not.toMatch(/await\s+playerHudOnAcceptedHand/);
    // and nowhere else in the engine: the two doors a finished hand is accepted through
    const callers: string[] = [];
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (
          /\.ts$/.test(e.name) &&
          !/\.test\.ts$/.test(e.name) &&
          /playerHudOnAcceptedHand\(/.test(readFileSync(full, 'utf8'))
        )
          callers.push(full.slice(join(HERE, '..', '..').length + 1));
      }
    };
    walk(join(HERE, '..', '..'));
    expect(callers.sort()).toEqual([
      'lightning/LightningHandBackend.ts',
      'services/playerHud/PlayerHudFormatStore.ts',
      'services/supabase/handHistory.ts',
    ]);
  });
  it('the first executable line of the call site function is the switch', () => {
    const body = code('PlayerHudFormatStore.ts').split(
      'export function playerHudOnAcceptedHand('
    )[1];
    expect(
      body
        .slice(body.indexOf('{') + 1)
        .trimStart()
        .startsWith('if (!recorderOn()) return;')
    ).toBe(true);
  });
  it('the switch is the HUD rollout and nothing else: with nothing published it is off, whatever the environment says', () => {
    setPlayerHudOptionForTest(null);
    const before = process.env.PLAYER_VIP_HUD;
    try {
      // unset, and the value that used to switch it on: neither records a hand
      for (const value of [undefined, 'on']) {
        if (value === undefined) delete process.env.PLAYER_VIP_HUD;
        else process.env.PLAYER_VIP_HUD = value;
        const store = new PlayerHudFormatStore(deps());
        setPlayerHudFormatStoreForTest(store);
        const { id, created_at, ...rest } = hand();
        playerHudOnAcceptedHand(rest, id as string, created_at as string);
        expect(store.armed()).toBe(false);
        expect(store.stats().hands).toBe(0);
        setPlayerHudFormatStoreForTest(null);
      }
    } finally {
      if (before !== undefined) process.env.PLAYER_VIP_HUD = before;
      else delete process.env.PLAYER_VIP_HUD;
    }
  });
  it.each(MODULES)('%s opens no Realtime channel and subscribes to nothing', (file) => {
    expect(code(file)).not.toMatch(/postgres_changes|\.channel\(|\.subscribe\(|realtime/i);
  });
});

describe('the draft migration', () => {
  const dir = join(REPO, 'supabase', 'migrations');
  const files = readdirSync(dir).filter((f) =>
    f.endsWith('_player_hud_format_and_versus_profiles.sql')
  );
  const sql = files.length === 1 ? readFileSync(join(dir, files[0]), 'utf8') : '';
  const statements = sql.replace(/--.*$/gm, '');
  it('is one file and one transaction', () => {
    expect(files).toHaveLength(1);
    expect(statements.match(/^\s*BEGIN;/gm)).toHaveLength(1);
    expect(statements.match(/^\s*COMMIT;/gm)).toHaveLength(1);
  });
  // the club's switch functions (lane CLUB-SWITCH) are the only ones a browser may call; each checks the caller
  const CLUB_FUNCTIONS = ['fn_player_hud_set_table_switch', 'fn_player_hud_get_table_switch'];
  it('creates four tables with row level security on, no policy, and nothing granted to a browser role', () => {
    expect(statements.match(/CREATE TABLE IF NOT EXISTS public\.(\w+)/g)).toEqual([
      'CREATE TABLE IF NOT EXISTS public.player_hud_format_profiles',
      'CREATE TABLE IF NOT EXISTS public.player_hud_versus_profiles',
      'CREATE TABLE IF NOT EXISTS public.player_hud_table_switches',
      'CREATE TABLE IF NOT EXISTS public.player_hud_beta_users',
    ]);
    for (const t of [
      'player_hud_format_profiles',
      'player_hud_versus_profiles',
      'player_hud_table_switches',
      'player_hud_beta_users',
    ]) {
      expect(statements).toContain(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY;`);
      expect(statements).toContain(
        `REVOKE ALL ON public.${t} FROM PUBLIC, anon, authenticated, service_role;`
      );
    }
    expect(statements).not.toMatch(/CREATE\s+POLICY/i);
    for (const grant of statements.match(/GRANT[\s\S]*?;/g) ?? []) {
      if (/TO authenticated;$/.test(grant)) {
        // only the two club functions, never a table
        expect(grant).toMatch(/^GRANT EXECUTE ON FUNCTION /);
        const named = [...grant.matchAll(/public\.(\w+)\(/g)].map((m) => m[1]);
        expect(named.sort()).toEqual([...CLUB_FUNCTIONS].sort());
      } else expect(grant).toMatch(/TO service_role;$/);
    }
  });
  it('the club switch is set only by a caller fn_can_create_games admits, and is keyed by the game', () => {
    for (const fn of CLUB_FUNCTIONS) {
      const body = statements
        .split(`CREATE OR REPLACE FUNCTION public.${fn}(`)[1]
        .split('END $f$;')[0];
      expect(body).toContain('v_uid uuid := auth.uid();');
      expect(body).toContain(
        "IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in')"
      );
      expect(body).toContain('IF NOT public.fn_can_create_games(v_club, v_uid) THEN');
      // a table of a cash game's cluster answers for its game
      expect(body).toContain(
        'SELECT g.club_id INTO v_club FROM public.cash_games g WHERE g.id = p_key;'
      );
      expect(body).toContain(
        'SELECT t.club_id, t.cluster_id INTO v_club, v_game FROM public.tables t WHERE t.id = p_key;'
      );
      expect(body).toContain('v_key := coalesce(v_game, p_key);');
      expect(body).not.toMatch(/FOR UPDATE|FOR SHARE/i);
    }
    const set = statements
      .split('CREATE OR REPLACE FUNCTION public.fn_player_hud_set_table_switch(')[1]
      .split('END $f$;')[0];
    expect(set.indexOf('fn_can_create_games')).toBeLessThan(set.indexOf('INSERT INTO'));
  });
  it('the beta list is seeded with exactly one row, the owner, and its read is service role only', () => {
    const seeds = statements.match(/INSERT INTO public\.player_hud_beta_users[\s\S]*?;/g) ?? [];
    // one seed outside any function; the probe's fixture insert sits inside its DO block and is undone
    const outside = statements.split('DO $probe$')[0];
    const seedsOutside = outside.match(/INSERT INTO public\.player_hud_beta_users[\s\S]*?;/g) ?? [];
    expect(seeds.length).toBeGreaterThanOrEqual(1);
    expect(seedsOutside).toEqual([
      "INSERT INTO public.player_hud_beta_users (user_id, note)\nVALUES ('47965354-0e56-43ef-931c-ddaab82af765', 'Owner beta (KingFish), 2026-12-03')\nON CONFLICT (user_id) DO NOTHING;",
    ]);
    expect(statements).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_player_hud_beta_users() TO service_role;'
    );
  });
  it('touches no existing relation: no foreign key, no index, no trigger, no publication, no other ALTER', () => {
    expect(statements).not.toMatch(/REFERENCES|FOREIGN KEY/i);
    expect(statements).not.toMatch(/CREATE\s+(UNIQUE\s+)?INDEX/i);
    expect(statements).not.toMatch(/CREATE\s+TRIGGER|PUBLICATION|pg_cron|cron\.schedule/i);
    for (const alter of statements.match(/ALTER TABLE[^;]*;/g) ?? [])
      expect(alter).toMatch(
        /^ALTER TABLE public\.player_hud_((format|versus)_profiles|table_switches|beta_users) ENABLE ROW LEVEL SECURITY;$/
      );
    expect(statements).not.toMatch(/hand_history|is_horse/i);
  });
  it('defines eleven functions (seven service-role, two club, two engine reads), each proved by a probe before COMMIT', () => {
    const functions = [...statements.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\(/g)].map(
      (m) => m[1]
    );
    expect(functions).toEqual([
      'fn_player_hud_format_profiles_read',
      'fn_player_hud_versus_profiles_read',
      'fn_player_hud_format_profiles_upsert',
      'fn_player_hud_versus_profiles_upsert',
      'fn_player_hud_versus_profiles_prune',
      'fn_player_hud_usage_add',
      'fn_player_hud_trial_hands_used',
      'fn_player_hud_set_table_switch',
      'fn_player_hud_get_table_switch',
      'fn_player_hud_table_switch_read',
      'fn_player_hud_beta_users',
    ]);
    const revoke = (
      statements.match(
        /REVOKE ALL ON FUNCTION[\s\S]*?FROM PUBLIC, anon, authenticated, service_role;/g
      ) ?? []
    ).join('\n');
    const engineGrant = (
      statements.match(/GRANT EXECUTE ON FUNCTION[^;]*?TO service_role;/g) ?? []
    ).join('\n');
    const clubGrant = (
      statements.match(/GRANT EXECUTE ON FUNCTION[^;]*?TO authenticated;/g) ?? []
    ).join('\n');
    for (const fn of functions) {
      expect(sql, fn).toContain(`-- @probe-for: public.${fn}\n`);
      // revoked from everyone, then granted to the engine's role alone, or (club functions) to a signed-in caller
      expect(revoke, fn).toContain(`public.${fn}(`);
      if (CLUB_FUNCTIONS.includes(fn)) {
        expect(clubGrant, fn).toContain(`public.${fn}(`);
        expect(engineGrant, fn).not.toContain(`public.${fn}(`);
      } else {
        expect(engineGrant, fn).toContain(`public.${fn}(`);
        expect(clubGrant, fn).not.toContain(`public.${fn}(`);
      }
    }
    expect(
      statements.match(/SECURITY DEFINER\s+SET search_path = pg_catalog, public/g)
    ).toHaveLength(11);
    const manifest = JSON.parse(
      readFileSync(
        join(
          REPO,
          'scripts',
          'ci',
          'schema-manifest.d',
          'player-hud-format-and-versus-profiles.json'
        ),
        'utf8'
      )
    ) as { functions: string[]; tables: string[] };
    expect([...manifest.functions].sort()).toEqual([...functions].sort());
    expect(manifest.tables).toEqual([
      'player_hud_beta_users',
      'player_hud_format_profiles',
      'player_hud_table_switches',
      'player_hud_versus_profiles',
    ]);
  });
  it('writes rows only to its four tables and, under the two HUD feature names, to the VIP usage table', () => {
    const written = new Set(
      [...statements.matchAll(/(?:INSERT INTO|UPDATE|DELETE FROM)\s+(public\.\w+)/g)].map(
        (m) => m[1]
      )
    );
    expect([...written].sort()).toEqual([
      'public.player_hud_beta_users',
      'public.player_hud_format_profiles',
      'public.player_hud_table_switches',
      'public.player_hud_versus_profiles',
      'public.vip_feature_usage_monthly',
    ]);
    const usage = statements
      .split('CREATE OR REPLACE FUNCTION public.fn_player_hud_usage_add(')[1]
      .split('END $f$;')[0];
    expect(usage).toContain("v_feature NOT IN ('player_hud', 'player_hud_trial_hands')");
    expect(usage.match(/INSERT INTO/g)).toHaveLength(1);
    expect(usage).toContain('ON CONFLICT (user_id, feature, month) DO UPDATE');
    expect(usage).toContain('usage_count = t.usage_count + EXCLUDED.usage_count');
    expect(usage).toContain('jsonb_array_length(p_rows) > 200');
    // the only delete is the versus retention, which refuses a cutoff less than 30 days back
    expect(statements.match(/DELETE FROM/g)).toHaveLength(1);
    const prune = statements
      .split('CREATE OR REPLACE FUNCTION public.fn_player_hud_versus_profiles_prune(')[1]
      .split('END $f$;')[0];
    expect(prune).toContain('DELETE FROM public.player_hud_versus_profiles');
    expect(prune).toContain('2592000000');
    expect(prune).toContain('FOR UPDATE SKIP LOCKED');
    expect(prune).toContain('p_limit NOT BETWEEN 1 AND 1000');
  });
});

describe('the club, tournament, schedule and lineage switch migration (20261206004054)', () => {
  const dir = join(REPO, 'supabase', 'migrations');
  const files = readdirSync(dir).filter((f) =>
    f.endsWith('_player_hud_club_and_tournament_switches.sql')
  );
  const sql = files.length === 1 ? readFileSync(join(dir, files[0]), 'utf8') : '';
  const statements = sql.replace(/--.*$/gm, '');
  const SWITCH_FUNCTIONS = [
    'fn_player_hud_set_table_switch',
    'fn_player_hud_get_table_switch',
    'fn_player_hud_table_switch_read',
  ] as const;
  const BROWSER_SWITCH_FUNCTIONS = [
    'fn_player_hud_set_table_switch',
    'fn_player_hud_get_table_switch',
  ];

  it('is one file in one bounded transaction with @live-proof and zero table DDL or foreign keys', () => {
    expect(files).toEqual(['20261206004054_player_hud_club_and_tournament_switches.sql']);
    expect(sql).toContain('-- @live-proof:');
    expect(statements.match(/^\s*BEGIN;/gm)).toHaveLength(1);
    expect(statements.match(/^\s*COMMIT;/gm)).toHaveLength(1);
    expect(statements).not.toMatch(
      /CREATE\s+TABLE|ALTER\s+TABLE|REFERENCES|FOREIGN\s+KEY|CREATE\s+(?:UNIQUE\s+)?INDEX|CREATE\s+TRIGGER|PUBLICATION|pg_cron|cron\.schedule/i
    );
    expect(statements).not.toMatch(/hand_history|is_horse/i);
  });

  it('defines the three switch functions with exact SECURITY DEFINER search_path, grants, and probes', () => {
    const defined = [...statements.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\(/g)].map(
      (m) => m[1]
    );
    expect(defined).toEqual([...SWITCH_FUNCTIONS]);
    expect(
      statements.match(/SECURITY DEFINER\s+SET search_path = pg_catalog, public/g)
    ).toHaveLength(3);

    const revoke = (
      statements.match(
        /REVOKE ALL ON FUNCTION[\s\S]*?FROM PUBLIC, anon, authenticated, service_role;/g
      ) ?? []
    ).join('\n');
    const engineGrant = (
      statements.match(/GRANT EXECUTE ON FUNCTION[^;]*?TO service_role;/g) ?? []
    ).join('\n');
    const clubGrant = (
      statements.match(/GRANT EXECUTE ON FUNCTION[^;]*?TO authenticated;/g) ?? []
    ).join('\n');

    for (const fn of SWITCH_FUNCTIONS) {
      expect(sql, fn).toContain(`-- @probe-for: public.${fn}\n`);
      expect(revoke, fn).toContain(`public.${fn}(`);
      if (BROWSER_SWITCH_FUNCTIONS.includes(fn)) {
        expect(clubGrant, fn).toContain(`public.${fn}(`);
        expect(engineGrant, fn).not.toContain(`public.${fn}(`);
      } else {
        expect(engineGrant, fn).toContain(`public.${fn}(`);
        expect(clubGrant, fn).not.toContain(`public.${fn}(`);
      }
    }
  });

  it('authorizes club staff on club keys, accepts schedules, reports club_hud_off, traverses lineage, and writes only player_hud_table_switches outside probes', () => {
    for (const fn of BROWSER_SWITCH_FUNCTIONS) {
      const body = statements
        .split(`CREATE OR REPLACE FUNCTION public.${fn}(`)[1]
        .split('END $f$;')[0];
      expect(body).toContain('public.fn_club_is_staff(v_club, v_uid)');
      expect(body).toContain('public.fn_can_create_games(v_club, v_uid)');
      expect(body).toContain('FROM public.tournament_schedules ts WHERE ts.id = p_key');
      expect(body).toContain('v_key := coalesce(v_cluster, v_tourn, p_key);');
      expect(body).not.toMatch(/FOR UPDATE|FOR SHARE/i);
    }

    const getBody = statements
      .split('CREATE OR REPLACE FUNCTION public.fn_player_hud_get_table_switch(')[1]
      .split('END $f$;')[0];
    expect(getBody).toContain("'club_hud_off', coalesce(v_club_off, false)");

    const readBody = statements
      .split('CREATE OR REPLACE FUNCTION public.fn_player_hud_table_switch_read(')[1]
      .split('END $f$;')[0];
    expect(readBody).toContain('tr.schedule_id');
    expect(readBody).toContain('tr.restart_source_id');
    expect(readBody).toContain('tr.parent_tournament_id');
    expect(readBody).toContain('FROM public.ca_heads_up_rematches r');
    expect(readBody).toContain('r.target_tournament_id =');
    expect(readBody).toContain('bool_or(s.hud_off)');

    const outsideProbes = statements.split('DO $probe$')[0];
    const writtenOutside = new Set(
      [...outsideProbes.matchAll(/(?:INSERT INTO|UPDATE|DELETE FROM)\s+(public\.\w+)/g)].map(
        (m) => m[1]
      )
    );
    expect([...writtenOutside]).toEqual(['public.player_hud_table_switches']);
    expect(outsideProbes).toContain('LIMIT 500');
  });
});
