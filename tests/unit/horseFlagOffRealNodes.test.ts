/**
 * The recorded real tournament decisions the Horse flag-off check replays
 * (scripts/ops/horse-flag-off-real-nodes, added 2026-12-08 after #12873: the generated state set dealt no bounty
 * event, so a change to the PKO bounty value was reported as "0 differences" about states that could not reach it;
 * docs/horse-root-causes.d/an-ungated-pko-bounty-change-passed-the-flag-off-check.md).
 *
 *   - every tournament shape the generated set lacks is there, with the state the changed code reads;
 *   - the files hold public state only: no id, no name, and the only cards are the hero's seeded synthetic hand;
 *   - `capture` adds them to a set (every recorded decision in full, every fifth in quick).
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import {
  QUICK_REAL_NODE_STEP,
  REAL_NODE_DIR,
  addRealNodeGroups,
} from '../../scripts/ops/horse-decision-crossbuild-replay.mjs';

const ROOT = path.resolve(__dirname, '../..');
const HOLE = { nlh: 2, plo4: 4, plo5: 5, plo6: 6 } as Record<string, number>;

function rowsOf(group: string) {
  const file = path.join(REAL_NODE_DIR, `states-${group}.ndjson.gz`);
  const text = gunzipSync(readFileSync(file)).toString('utf8');
  return {
    text,
    rows: text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line)),
  };
}

const tmp: string[] = [];
afterAll(() => {
  for (const dir of tmp) rmSync(dir, { recursive: true, force: true });
});

describe('the recorded real tournament decisions of the Horse flag-off check', () => {
  it('lives where the tool looks, and holds every tournament shape the generated set lacks', () => {
    expect(REAL_NODE_DIR).toBe(path.join(ROOT, 'scripts', 'ops', 'horse-flag-off-real-nodes'));
    const groups = readdirSync(REAL_NODE_DIR)
      .filter((f) => f.endsWith('.ndjson.gz'))
      .map((f) => f.replace(/^states-|\.ndjson\.gz$/g, ''))
      .sort();
    expect(groups).toEqual([
      'journal_bounty_real',
      'journal_husng_real',
      'journal_mystery_real',
      'journal_pko_real',
      'journal_rebuy_real',
      'journal_satellite_real',
      'journal_spin_real',
    ]);
    const t = (group: string) => rowsOf(group).rows.map((r) => r.gs.tournament);

    const pko = rowsOf('journal_pko_real').rows;
    expect(pko.length).toBeGreaterThanOrEqual(1_000);
    // the PKO state #12873 changed: a raise to answer, a head on a live seat, pools and chips in play
    for (const r of pko) {
      expect(r.gs.tournament.isPko).toBe(true);
      expect(r.gs.toCall).toBeGreaterThan(0);
      expect(r.gs.tournament.stacks.length).toBeGreaterThan(1);
      expect(r.gs.tournament.startingStackChips).toBeGreaterThan(0);
    }
    expect(pko.filter((r) => Object.keys(r.gs.tournament.bountyByUser).length > 0).length).toBe(
      pko.length
    );
    // paid PKO events (a prize pool) in both games, and the free buy whose every prize is a bounty
    expect(
      pko.filter((r) => r.gs.gameVariant === 'nlh' && r.gs.tournament.prizePoolCents > 0).length
    ).toBeGreaterThan(200);
    expect(
      pko.filter((r) => r.gs.gameVariant === 'plo4' && r.gs.tournament.prizePoolCents > 0).length
    ).toBeGreaterThan(200);
    expect(pko.filter((r) => r.gs.tournament.prizePoolCents === 0).length).toBeGreaterThan(200);
    expect(pko.every((r) => r.gs.tournament.meanBountyCents > 0)).toBe(true);

    const bounty = t('journal_bounty_real');
    expect(bounty.length).toBeGreaterThanOrEqual(200);
    expect(bounty.every((x) => x.isBounty === true && x.isPko === false)).toBe(true);
    const mystery = t('journal_mystery_real');
    expect(mystery.length).toBeGreaterThanOrEqual(200);
    expect(mystery.every((x) => x.isMysteryBounty === true)).toBe(true);
    expect(mystery.filter((x) => x.mysteryBountyStage === 'active').length).toBeGreaterThan(0);
    const rebuy = t('journal_rebuy_real');
    expect(rebuy.filter((x) => x.rebuyOpen === true).length).toBeGreaterThan(50);
    expect(rebuy.every((x) => x.addOnAvailable === true)).toBe(true);
    const satellite = t('journal_satellite_real');
    expect(satellite.length).toBeGreaterThanOrEqual(150);
    expect(satellite.every((x) => x.satellite === true && x.satelliteSeats > 0)).toBe(true);
    expect(satellite.filter((x) => x.format === 'sng').length).toBeGreaterThan(50);
    const husng = t('journal_husng_real');
    expect(husng.length).toBeGreaterThanOrEqual(100);
    expect(husng.every((x) => x.format === 'hu_sng')).toBe(true);
    const spin = t('journal_spin_real');
    expect(spin.length).toBeGreaterThanOrEqual(300);
    expect(spin.every((x) => x.format === 'spin')).toBe(true);
  });

  it("holds public state only: no id, no name, and no card but the hero's seeded synthetic hand", () => {
    for (const f of readdirSync(REAL_NODE_DIR).filter((name) => name.endsWith('.ndjson.gz'))) {
      const group = f.replace(/^states-|\.ndjson\.gz$/g, '');
      const { text, rows } = rowsOf(group);
      // no database id of a player, hand, table, club or tournament
      expect(text, group).not.toMatch(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/
      );
      expect(text, group).not.toMatch(/"(handId|tableId|tournamentId|clubId|meta|recorded)"/);
      const keys = new Set<string>();
      for (const r of rows) {
        expect(Object.keys(r).sort(), group).toEqual(
          ['group', 'gs', 'k', 'mods', 'player', 'seed', 'style', 'sub'].sort()
        );
        expect(r.group).toBe(group);
        expect(r.k).toMatch(new RegExp(`^${group}:[0-9a-f]{16}$`));
        keys.add(r.k);
        expect(r.gs.stage).toBe('preflop');
        expect(r.gs.gameMode).toBe('tournament');
        expect(r.player.user_id).toBe(`p${r.player.seat}`);
        expect(r.player.cards.length, group).toBe(HOLE[r.gs.gameVariant]);
        for (const p of r.gs.players) {
          expect(p.user_id).toBe(`p${p.seat}`);
          expect(p.username).toBe(`p${p.seat}`);
          expect(p.cards).toEqual([]);
        }
        for (const user of [
          ...Object.keys(r.gs.tournament.bountyByUser ?? {}),
          ...Object.keys(r.gs.tournament.stackByUser ?? {}),
          ...(r.gs.humanUserIds ?? []),
        ])
          expect(user).toMatch(/^p\d+$/);
        expect(r.gs.communityCards).toEqual([]);
      }
      expect(keys.size, group).toBe(rows.length);
    }
  });

  it('capture adds them to a state set: every recorded decision in full, every fifth in quick', () => {
    const full = mkdtempSync(path.join(tmpdir(), 'real-nodes-full-'));
    const quick = mkdtempSync(path.join(tmpdir(), 'real-nodes-quick-'));
    tmp.push(full, quick);
    const all = addRealNodeGroups(full, { set: 'full' });
    const some = addRealNodeGroups(quick, { set: 'quick' });
    expect(Object.keys(all).length).toBe(7);
    for (const [group, n] of Object.entries(all)) {
      expect(n).toBe(rowsOf(group).rows.length);
      expect(some[group]).toBe(Math.ceil((n as number) / QUICK_REAL_NODE_STEP));
      // written as the plain states-<group>.ndjson a replay reads
      const written = readFileSync(path.join(full, `states-${group}.ndjson`), 'utf8');
      expect(written.split('\n').filter(Boolean).length).toBe(n);
    }
    expect(Object.values(all).reduce((a, n) => a + (n as number), 0)).toBeGreaterThanOrEqual(3_000);
    const one = mkdtempSync(path.join(tmpdir(), 'real-nodes-one-'));
    tmp.push(one);
    expect(
      Object.keys(addRealNodeGroups(one, { set: 'full', groups: ['journal_pko_real'] }))
    ).toEqual(['journal_pko_real']);
  });

  it('the flag-off check says what the real nodes are and what a 0 still does not show', () => {
    const doc = readFileSync(path.join(ROOT, 'docs', 'ops', 'horse-flag-off-check.md'), 'utf8');
    expect(doc).toContain('scripts/ops/horse-flag-off-real-nodes');
    expect(doc).toContain('A changed value that flips no decision');
    expect(doc).not.toMatch(/Games not in the set:[^\n]*bounty events/);
  });
});
