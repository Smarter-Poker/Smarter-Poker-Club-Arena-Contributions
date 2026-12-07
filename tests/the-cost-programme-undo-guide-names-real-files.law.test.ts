/**
 * LAW: the cost programme undo guide names real files.
 *
 * docs/COST-PROGRAMME-UNDO.md is the one page the owner or an agent opens to
 * switch a cost-programme change off. A guide that points at a changelog that
 * was renamed, or at a migration version that does not exist, sends its reader
 * nowhere at the moment they are trying to undo something (CLAUDE.md 10.86: a
 * note that is wrong costs more than no note). So every changelog it links,
 * every migration version it names and every repository path it quotes must
 * exist, and every md5 it prints must be a whole md5.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const guide = readFileSync(resolve(ROOT, 'docs/COST-PROGRAMME-UNDO.md'), 'utf8');

describe('the cost programme undo guide', () => {
  it('links only changelog files that exist', () => {
    const links = [...guide.matchAll(/\]\((changelog\/[^)\s]+\.md)\)/g)].map((m) => m[1]);
    expect(links.length).toBeGreaterThanOrEqual(12);
    const missing = [...new Set(links)].filter((rel) => !existsSync(resolve(ROOT, 'docs', rel)));
    expect(missing).toEqual([]);
  });

  it('names only migration versions that exist', () => {
    const versions = [...new Set([...guide.matchAll(/`(20\d{12})`/g)].map((m) => m[1]))];
    expect(versions.length).toBeGreaterThanOrEqual(9);
    const files = readdirSync(resolve(ROOT, 'supabase/migrations'));
    const missing = versions.filter((v) => !files.some((f) => f.startsWith(`${v}_`)));
    expect(missing).toEqual([]);
  });

  it('quotes only repository paths that exist', () => {
    const paths = [
      ...new Set(
        [
          ...guide.matchAll(/`((?:server|scripts|tests)\/[A-Za-z0-9_./-]+\.(?:ts|mjs|sh|py))`/g),
        ].map((m) => m[1])
      ),
    ];
    expect(paths.length).toBeGreaterThanOrEqual(4);
    expect(paths.filter((rel) => !existsSync(resolve(ROOT, rel)))).toEqual([]);
  });

  it('prints whole md5s, never a shortened one', () => {
    const hexRuns = [...guide.matchAll(/`([0-9a-f]{8,})`/g)]
      .map((m) => m[1])
      // A 14-digit run is a migration version, checked above.
      .filter((h) => !/^20\d{12}$/.test(h));
    expect(hexRuns.length).toBeGreaterThanOrEqual(20);
    expect(hexRuns.filter((h) => h.length !== 32)).toEqual([]);
  });

  it('names every live setting as the registry spells it', () => {
    const registry = readFileSync(
      resolve(ROOT, 'server/src/engine/runtimeSettings/registry.ts'),
      'utf8'
    );
    const keys = [
      ...new Set([...guide.matchAll(/`(tournamentSupply\.[A-Za-z]+)`/g)].map((m) => m[1])),
    ];
    expect(keys.length).toBe(4);
    expect(keys.filter((k) => !registry.includes(`key: '${k}'`))).toEqual([]);
  });
});
