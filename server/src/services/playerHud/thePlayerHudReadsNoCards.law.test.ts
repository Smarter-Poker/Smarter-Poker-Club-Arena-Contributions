/**
 * LAW (docs/player-hud/BRIEF.md hard rule 2): the Smarter HUD read path is public information only. The builder
 * and the handler work from the lifetime public profile; they never read a card field, a hole-card table or a
 * hand row, and no executable token of a read-path source names one.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SERVER_SRC, executableTokens } from './_playerHudSourceScan.js';

/** a card field, a hole-card source or a hand row: no READ PATH source may name one. The read path is the
 *  builder, the handler and what they are made of; the sources that BUILD profiles from accepted hands belong to
 *  their own lanes and laws (they copy public fields of a hand, which this path never touches). */
const FORBIDDEN = /cards?$|^cards?|hole|hand_history|handHistory/i;
const READ_PATH = [
  'PlayerHudBuilder.ts',
  'PlayerHudContract.ts',
  'PlayerHudEntitlement.ts',
  'PlayerHudOption.ts',
  // lane ENGINE-FIX: the three-position rollout the routes and the recorder follow
  'PlayerHudRollout.ts',
  'PlayerHudTable.ts',
  // lane ENGINE-INTEGRATE: the format and versus adapter (rows of counts in, statistics out) and the usage meter
  'PlayerHudFormatBuilder.ts',
  'PlayerHudUsageMeter.ts',
  // lane ENGINE-GAMES: the family list, the seated-players-only rule and the club's table switch
  'PlayerHudFamilies.ts',
  'PlayerHudSeated.ts',
  'PlayerHudTableSwitch.ts',
];
const ADAPTER = join(SERVER_SRC, 'services', 'playerHud', 'PlayerHudFormatBuilder.ts');
const METER = join(SERVER_SRC, 'services', 'playerHud', 'PlayerHudUsageMeter.ts');
const BUILDER = join(SERVER_SRC, 'services', 'playerHud', 'PlayerHudBuilder.ts');
const HANDLER = join(SERVER_SRC, 'handlers', 'playerHud.ts');

describe('LAW: the player HUD reads no cards', () => {
  it('no executable token of the read path names a card field, a hole-card source or a hand row', () => {
    const files = [
      ...READ_PATH.map((name) => join(SERVER_SRC, 'services', 'playerHud', name)),
      HANDLER,
    ];
    const hits: string[] = [];
    let seen = 0;
    for (const file of files)
      for (const t of executableTokens(file)) {
        seen += 1;
        if (FORBIDDEN.test(t.text)) hits.push(`${t.file}:${t.line} ${t.kind} ${t.text}`);
      }
    expect(seen).toBeGreaterThan(1000);
    expect(hits).toEqual([]);
    for (const probe of [
      'cards',
      'holeCards',
      'hole_cards',
      'table_hole_cards',
      'card',
      'community_cards',
      'hand_history',
    ])
      expect(FORBIDDEN.test(probe), probe).toBe(true);
    expect(FORBIDDEN.test('discardPile')).toBe(false);
  });

  it('the builder is pure: it imports only the profile types, the blend and the contract', () => {
    const source = readFileSync(BUILDER, 'utf8');
    const imports = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1]).sort();
    expect(imports).toEqual([
      '../../engine/opponentHud/OpponentHud.js',
      '../../engine/opponentHud/OpponentHudProfile.js',
      './PlayerHudContract.js',
    ]);
    const tokens = executableTokens(BUILDER).map((t) => t.text);
    for (const io of ['supabase', 'fetch', 'process', 'Date', 'readFileSync', 'setTimeout'])
      expect(tokens, io).not.toContain(io);
  });

  it('the format and versus adapter is pure: the builder, the contract and the count row type, nothing else', () => {
    const source = readFileSync(ADAPTER, 'utf8');
    const imports = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1]).sort();
    expect(imports).toEqual([
      '../../engine/opponentHud/OpponentHud.js',
      '../../engine/opponentHud/OpponentHudProfile.js',
      './PlayerHudBuilder.js',
      './PlayerHudContract.js',
      './PlayerHudFamilies.js',
      './PlayerHudFormatCounters.js',
    ]);
    // every import but the builder's functions and the family list (lane ENGINE-GAMES: a list and pure tests, no
    // parser) is a type: nothing of a store or a hand parser is loaded
    expect(source.match(/^import (?!type)/gm)).toHaveLength(2);
    const families = readFileSync(join(dirname(ADAPTER), 'PlayerHudFamilies.ts'), 'utf8');
    expect([...families.matchAll(/from '([^']+)'/g)].map((m) => m[1])).toEqual([
      '../../engine/opponentHud/OpponentHudProfile.js',
    ]);
    expect(families).not.toMatch(/handRecordFromRow|extractHandDeltas|supabase/);
    const tokens = executableTokens(ADAPTER).map((t) => t.text);
    for (const io of ['supabase', 'fetch', 'process', 'Date', 'readFileSync', 'setTimeout'])
      expect(tokens, io).not.toContain(io);
    // it never reaches into the lifetime profile itself: that is the builder's business
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
    expect([...code.matchAll(/\b(?:profile|p)\.([a-zA-Z]+)\b/g)].map((m) => m[1])).toEqual([]);
  });

  it("the usage meter's database calls are its two functions, and it reads no table", () => {
    const source = readFileSync(METER, 'utf8');
    expect([...source.matchAll(/\.rpc\(\s*'([a-z_]+)'/g)].map((m) => m[1])).toEqual([
      'fn_player_hud_usage_add',
      'fn_player_hud_trial_hands_used',
    ]);
    expect(/\.from\(/.test(source)).toBe(false);
    expect(/\.single\(\)/.test(source)).toBe(false);
  });

  it('the profile fields the builder reads are counts only', () => {
    // every `profile.<field>` / `p.<field>` access in the builder
    const source = readFileSync(BUILDER, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const fields = new Set(
      [...source.matchAll(/\b(?:profile|p)\.([a-zA-Z]+)\b/g)].map((m) => m[1])
    );
    expect([...fields].sort()).toEqual(['family', 'hands', 'life', 'rec', 'recAt', 'xc']);
  });

  it("the beta list's read is one call of its own read function, and nothing else", () => {
    // lane BETA-LIST: rollout 1's list (PlayerHudBetaList.ts), table player_hud_beta_users, read through
    // fn_player_hud_beta_users. No card, no hand, no write, no other table.
    const source = readFileSync(
      join(dirname(HANDLER), '..', 'services', 'playerHud', 'PlayerHudBetaList.ts'),
      'utf8'
    );
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
    expect([...code.matchAll(/\.rpc\(\s*'([a-z_]+)'/g)].map((m) => m[1])).toEqual([
      'fn_player_hud_beta_users',
    ]);
    expect(/\.(from|select|insert|update|upsert|delete)\(/.test(code)).toBe(false);
    expect(/\.single\(\)|cards|hole/.test(code)).toBe(false);
  });

  it("the table switch's read is one call of its own read function by key, and nothing else", () => {
    // lanes ENGINE-GAMES and CLUB-SWITCH: a club's HUD off switch (PlayerHudTableSwitch.ts), on its own table
    // (player_hud_table_switches), read through fn_player_hud_table_switch_read. No card, no hand, no write, and no
    // `tables` or `tournaments` read.
    const source = readFileSync(
      join(dirname(HANDLER), '..', 'services', 'playerHud', 'PlayerHudTableSwitch.ts'),
      'utf8'
    );
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code).toContain("PLAYER_HUD_SWITCH_READ_RPC = 'fn_player_hud_table_switch_read'");
    expect([...code.matchAll(/\.rpc\(/g)]).toHaveLength(1);
    expect(code).toMatch(
      /\.rpc\('fn_player_hud_table_switch_read', \{ p_key: key \}\)\s*\.abortSignal\(signal\)/
    );
    expect(
      /\.(from|select|insert|update|upsert|delete)\(/.test(
        code.replace(/this\.cache\.delete\(/g, '')
      )
    ).toBe(false);
    expect(/\.single\(\)|cards|hole/.test(code)).toBe(false);
  });

  it("the handler's one database read is the viewer's membership row", () => {
    const source = readFileSync(HANDLER, 'utf8');
    const tables = [...source.matchAll(/\.from\('([a-z_]+)'\)/g)].map((m) => m[1]);
    expect(tables).toEqual(['profiles']);
    // one row, one read: the membership fields (lane BETA-LIST took the role out: rollout 1 reads the beta list)
    expect(source).toContain(".select('is_vip, vip_tier, vip_expires_at')");
    // the one chain is a read that can be given up: from -> select -> eq -> abortSignal -> maybeSingle (a Map's own
    // delete is not a database call)
    expect(
      /\.from\('profiles'\)\s*\.select\([^)]*\)\s*\.eq\('id', userId\)\s*\.abortSignal\(signal\)\s*\.maybeSingle\(\)/.test(
        source
      )
    ).toBe(true);
    expect(/\.(insert|update|upsert|rpc)\(/.test(source)).toBe(false);
    expect(/\.single\(\)/.test(source)).toBe(false);
  });

  it('the handler takes the format and versus numbers as rows of counts, never as a hand', () => {
    const source = readFileSync(HANDLER, 'utf8');
    // what it imports from the profile lanes is a row type, a split type and the split rule
    const fromLanes = [
      ...source.matchAll(
        /import\s+(type\s+)?\{([^}]*)\}\s+from\s+'\.\.\/services\/playerHud\/(PlayerHudFormat(?:Counters|Profile|Store)|PlayerHudVersusProfile)\.js'/g
      ),
    ].map((m) => [m[3], m[2].replace(/\s+/g, ' ').trim()]);
    expect(fromLanes).toEqual([
      ['PlayerHudFormatCounters', 'PlayerHudCountRow'],
      ['PlayerHudFormatProfile', 'playerHudSpinSize, type PlayerHudSpinSize,'],
    ]);
  });
});
