import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import LobbyTable from '../src/components/lobby/LobbyTable';
import { cashEntry, type LobbyTableRow } from '../src/components/lobby/lobbyEntries';
import {
  LOBBY_DESKTOP_ROW_CLASS,
  LOBBY_GAME_ROW_TESTID,
  LOBBY_GAMES_CONTAINER_CLASS,
  LOBBY_LIGHTNING_ATTRIBUTE,
  LOBBY_LIGHTNING_ON,
  lobbyLightningMarker,
} from '../src/components/lobby/lobbyLightningMarker';
import {
  LIGHTNING_LOBBY_ROW_SELECTOR,
  proveLightningRowAbsence,
} from './e2e/support/lightningLobbyRowProof';

/**
 * A LIGHTNING LOBBY ROW IS MARKED IN ONE PLACE (2026-12-04).
 *
 * Post-Deploy E2E run 47247083652 failed four tests on "the member lobby lists
 * a Lightning game". The marker had not drifted; production had no Lightning
 * game, because #12640 stands a Lightning pool down to must-move once no
 * person is in it. Each spec had typed its own copy of the selector and could
 * only answer "red". The marker now lives in
 * src/components/lobby/lobbyLightningMarker.ts, the lobby spreads it, the one
 * spec helper (tests/e2e/support/lightningLobbyRows.ts) builds its selector
 * from it, and an empty list is answered by a catalogue read: absent is a
 * recorded non-verdict, missed or unproven stays red.
 */

vi.mock('../src/hooks/useSpinTierAvailability', () => ({
  useSpinTierAvailability: () => ({ can_draw_100x: false }),
}));
vi.mock('../src/services/tableWarmup', () => ({
  observeLobbyTableWarmups: vi.fn(() => () => {}),
  warmTable: vi.fn(),
}));

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = join(dir, name);
    if (statSync(join(ROOT, rel)).isDirectory()) walk(rel, out);
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) out.push(rel);
  }
  return out;
}

const ctx = {
  waitlistedIds: new Set<string>(),
  seatedIds: new Set<string>(),
  registeredIds: new Set<string>(),
  favoriteIds: new Set<string>(),
};
const row = (id: string, name: string) =>
  cashEntry({
    id,
    name,
    game_variant: 'nlh',
    small_blind: 1,
    big_blind: 2,
    min_buy_in: 40,
    max_buy_in: 200,
    current_players: 3,
    max_players: 6,
    status: 'open',
  } as LobbyTableRow);

describe('a Lightning lobby row is marked in one place', () => {
  it('the marker is on only while Lightning is on offer, and only on cash', () => {
    expect(lobbyLightningMarker({ kind: 'cash', game: { lightning: { players: 5 } } })).toEqual({
      [LOBBY_LIGHTNING_ATTRIBUTE]: LOBBY_LIGHTNING_ON,
    });
    expect(lobbyLightningMarker({ kind: 'cash', game: {} })).toEqual({});
    expect(lobbyLightningMarker({ kind: 'cash', game: null })).toEqual({});
    expect(lobbyLightningMarker({ kind: 'mtt', game: { lightning: { players: 5 } } })).toEqual({});
  });

  it('LobbyTable spreads the marker on both row renderers and never writes it by hand', () => {
    const table = read('src/components/lobby/LobbyTable.tsx');
    expect(table.match(/\{\.\.\.lobbyLightningMarker\(entry\)\}/g)?.length).toBe(2);
    expect(table).not.toMatch(/data-lightning=\{/);
    expect(table).toContain(`data-testid="${LOBBY_GAME_ROW_TESTID}"`);
    expect(table).toContain(`\`${LOBBY_DESKTOP_ROW_CLASS} `);
    expect(read('src/pages/ClubHomePage.tsx')).toContain(`"${LOBBY_GAMES_CONTAINER_CLASS} `);
  });

  it("the spec helper's selector finds exactly the rendered live Lightning row", () => {
    localStorage.clear();
    const live = row('live', 'NLH 1/2 Lightning Games');
    const named = row('named', 'FLO8 0.25/0.50 Lightning Games');
    const entries = [
      { ...live, game: { ...(live.game ?? {}), lightning: { players: 5, status: 'running' } } },
      named,
    ] as unknown as ReturnType<typeof cashEntry>[];
    render(
      <MemoryRouter>
        <div className={LOBBY_GAMES_CONTAINER_CLASS}>
          <LobbyTable
            entries={entries}
            category="ALL"
            selectedId={null}
            onSelect={vi.fn()}
            onActivate={vi.fn()}
            ctx={ctx}
          />
        </div>
      </MemoryRouter>
    );
    // jsdom has no layout, so drop Playwright's :visible pseudo-class.
    const selector = LIGHTNING_LOBBY_ROW_SELECTOR.replace(/:visible/g, '');
    const found = Array.from(document.querySelectorAll(selector)).map((el) =>
      el.getAttribute('data-id')
    );
    expect(found.length).toBeGreaterThan(0);
    expect(new Set(found)).toEqual(new Set(['live']));
  });

  it('no production spec types its own Lightning row selector', () => {
    const offenders = walk('tests/e2e')
      .filter(
        (f) =>
          !f.endsWith(join('support', 'lightningLobbyRowProof.ts')) &&
          !f.endsWith(join('support', 'lightningLobbyRows.ts'))
      )
      .filter((f) => /data-lightning=["']on["']|data-lightning="\\?"?on/.test(read(f)))
      .map((f) => relative(ROOT, join(ROOT, f)));
    expect(offenders).toEqual([]);
    for (const spec of [
      'tests/e2e/production-lightning-lobby-join.spec.ts',
      'tests/e2e/production-freeze-entry-door.spec.ts',
    ]) {
      const source = read(spec);
      expect(source, spec).toContain('watchLightningLobby(page)');
      expect(source, spec).toContain('expectLightningLobbyRows(page, lobbyRead, info)');
    }
  });

  it('an empty list is a non-verdict only when no game anywhere is in Lightning mode', () => {
    expect(proveLightningRowAbsence({ lightningClusters: [], lobbyClusterIds: null }).verdict).toBe(
      'absent'
    );
    expect(
      proveLightningRowAbsence({
        lightningClusters: null,
        lightningReadError: '503',
        lobbyClusterIds: new Set(),
      }).verdict
    ).toBe('unproven');
    expect(
      proveLightningRowAbsence({
        lightningClusters: ['g1'],
        lobbyClusterIds: new Set(['g1', 'g2']),
      }).verdict
    ).toBe('missed');
    expect(
      proveLightningRowAbsence({ lightningClusters: ['g1'], lobbyClusterIds: new Set(['g2']) })
        .verdict
    ).toBe('unproven');
    expect(
      proveLightningRowAbsence({ lightningClusters: ['g1'], lobbyClusterIds: null }).verdict
    ).toBe('unproven');
  });

  it('both Lightning specs are declared as allowed to skip, with a reason that names the cause', () => {
    const allowed = JSON.parse(read('scripts/ci/e2e-may-skip-entirely.json')).allowed as {
      file: string;
      reason: string;
    }[];
    for (const file of [
      'production-lightning-lobby-join.spec.ts',
      'production-freeze-entry-door.spec.ts',
    ]) {
      const entry = allowed.find((e) => e.file === file);
      expect(entry, file).toBeTruthy();
      expect(entry?.reason).toContain('#12640');
    }
  });
});
