import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { headingForOrder, orderForHeading } from '../src/components/lobby/lobbySortBridge';
import {
  PRODUCTION_LACKS_FIXTURE,
  SELECTOR_MISSED_FIXTURE,
  FIXTURE_ABSENCE_UNPROVEN,
  liveCashGameIds,
  missingFixtureError,
  proveCashGameCountAbsence,
} from './e2e/support/productionFixture';

/**
 * THE PHONE LOBBY SPEC READS THE STREAMLINED CHROME (Post-Deploy E2E
 * 47247083652, 2026-12-04).
 *
 * The approved Streamlined Chrome lobby (#12582) put a visible Sort line above
 * the game list and, on a phone, visually hid the table's column strip it
 * replaces. tests/e2e/production-mobile-lobby-chrome.spec.ts still centred the
 * Players counts under that hidden strip and clicked its Players heading, so
 * two tests failed in both engines (one after a 300 s click retry). A third
 * demanded four live cash games and went red whenever the floor ran three.
 *
 * Each decision is pinned here, without a browser:
 *   - the strip is hidden on a phone by the approved stylesheet, and the Sort
 *     line's Most Players is the Players heading sort the spec persists;
 *   - the spec measures the Players column against its own cells and sorts
 *     from the Sort line, never from the hidden heading;
 *   - fewer than four live cash games is a proved PRODUCTION_LACKS_FIXTURE
 *     non-verdict, and a lobby that shows fewer than the catalogue holds stays
 *     red as a selector miss.
 */

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const SPEC = read('tests/e2e/production-mobile-lobby-chrome.spec.ts');

describe('the approved phone lobby', () => {
  it('hides the column strip on a phone and offers Most Players on the Sort line', () => {
    const css = read('src/components/lobby/LobbyStreamlinedChrome.css');
    expect(css).toMatch(
      /@media \(max-width: 900px\)\s*\{[^}]*\.compact-lobby\s+thead\s*\{[^}]*clip-path:\s*inset\(50%\)/
    );
    const page = read('src/pages/ClubHomePage.tsx');
    expect(page).toContain('ariaLabel="Sort Games"');
    expect(page).toContain('triggerClassName="lobby-sortline__trigger"');
    expect(page).toMatch(/\{ key: 'players', label: 'Most Players' \}/);
    // Most Players IS the Players heading sort, so the account key the spec
    // reads back (lobby:headingSort:HOLDEM) is written by the Sort line too.
    expect(headingForOrder('HOLDEM', 'players')).toEqual({ key: 'players', dir: 'desc' });
    expect(orderForHeading('HOLDEM', 'players', 'desc')).toBe('players');
  });
});

describe('production-mobile-lobby-chrome.spec.ts follows it', () => {
  it('measures the Players column against its own cells, not the hidden strip', () => {
    expect(SPEC).not.toContain("querySelector('thead th:nth-child(3)')");
    expect(SPEC).toContain("closest('td')");
    expect(SPEC).toContain('expect(rowLayout.stripHidden).toBe(true);');
  });

  it('sorts by Players from the Sort line, never by clicking the hidden heading', () => {
    expect(SPEC).not.toMatch(
      /columnheader', \{ name: \/\^Players\/ \}\)\s*\.filter\(\{ visible: true \}\)/
    );
    expect(SPEC).toContain("getByRole('group', { name: 'Sort Games Options', exact: true })");
    expect(SPEC).toContain("getByRole('button', { name: 'Most Players', exact: true })");
  });

  it('classifies fewer than four live cash games honestly', () => {
    expect(SPEC).toContain('proveCashGameCountAbsence(4, shown, await cashCatalogue)');
    expect(SPEC).not.toMatch(
      /expect\.poll\(\(\) => cards\.count\(\)\)\.toBeGreaterThanOrEqual\(4\);/
    );
  });
});

describe('proveCashGameCountAbsence', () => {
  const row = (id: string, players: number, cluster: string | null = null, status = 'active') => ({
    id,
    cluster_id: cluster,
    current_players: players,
    status,
    club_id: 'club',
  });

  it('counts one game per cluster and per standalone table, live only', () => {
    expect(
      liveCashGameIds([
        row('a', 3, 'g1'),
        row('b', 2, 'g1'),
        row('c', 0, 'g2'),
        row('d', 4),
        row('e', 5, null, 'closed'),
        row('f', 0),
      ]).sort()
    ).toEqual(['d', 'g1']);
  });

  it('is a non-verdict only when the catalogue also lacks the games', () => {
    const three = [row('a', 2, 'g1'), row('b', 2, 'g2'), row('c', 2)];
    const absent = missingFixtureError(proveCashGameCountAbsence(4, ['a', 'b', 'c'], three));
    expect(
      absent.message.startsWith(`${PRODUCTION_LACKS_FIXTURE} cash/4+live-games/running:`)
    ).toBe(true);

    const five = [...three, row('d', 2, 'g3'), row('e', 6)];
    const missed = missingFixtureError(proveCashGameCountAbsence(4, ['a', 'b', 'c'], five));
    expect(missed.message.startsWith(SELECTOR_MISSED_FIXTURE)).toBe(true);

    const unread = missingFixtureError(proveCashGameCountAbsence(4, [], null));
    expect(unread.message.startsWith(FIXTURE_ABSENCE_UNPROVEN)).toBe(true);
  });
});
