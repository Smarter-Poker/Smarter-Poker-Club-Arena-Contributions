import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ALL_STATUS_FILTERS,
  CASH_TYPES,
  GAME_SECTION_LABELS,
  GAME_STATUS_MENU_LABEL,
  allStatusesLabel,
  GAME_TYPE_TABS,
  TOURNAMENT_TYPES,
  gameSectionOf,
  gameTypeTabLabel,
  tabsInSection,
} from '../src/components/lobby/gameTypeTabs';

/**
 * A LOBBY TAB IS NAMED IN ONE PLACE (incident 838c2142, 2026-12-03).
 *
 * The Streamlined Chrome redesign (#12582) relabelled the lobby's game-type
 * tabs (ALL -> All Games, MTT'S -> MTTs, LIMIT -> Limit, SPINS -> Spins,
 * SIT N GO'S -> Sit & Go, SATELLITES -> Satellites). Fifteen production
 * browser specs had typed their own copies of the old lettering; they run
 * only after deploy, so the rename passed its pull request and every
 * Post-Deploy E2E run afterwards failed at getByRole('tab', { name: 'ALL' }).
 * One absence check (diamond-arena-route) turned silently vacuous, and the
 * first repair (#12636) re-typed the new lettering, ready to break again.
 *
 * The labels now live only in src/components/lobby/gameTypeTabs.ts. The page
 * renders from it and every spec names a tab by game type through
 * tests/e2e/support/lobbyGameTabs.ts, so a rename moves both together.
 */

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

// Every lettering a game-type tab has carried: today's, and what #12582 retired.
const RETIRED = ['ALL', "MTT'S", 'LIMIT', 'SPINS', "SIT N GO'S", 'SATELLITES', 'HEADS UP'];
const LETTERING = [...new Set([...GAME_TYPE_TABS.map((t) => t.label), ...RETIRED])];
const KEYS = new Set<string>(GAME_TYPE_TABS.map((t) => t.key));
const STRIP_ONLY = LETTERING.filter((l) => !KEYS.has(l) && !['NLH', 'PLO', 'Satellites'].includes(l));

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The label as a single- or double-quoted string literal. */
const quoted = (s: string) => `(?:'${escapeRe(s)}'|"${escapeRe(s)}")`;

describe('a lobby tab is named in one place', () => {
  it('the module is consistent: every tab is in exactly one section, ALL with cash', () => {
    const cash = tabsInSection('cash');
    const tournaments = tabsInSection('tournaments');
    expect(cash[0]).toBe('ALL');
    expect([...cash, ...tournaments].sort()).toEqual(GAME_TYPE_TABS.map((t) => t.key).sort());
    for (const key of cash) expect(gameSectionOf(key)).toBe('cash');
    for (const key of tournaments) expect(gameSectionOf(key)).toBe('tournaments');
    for (const key of tournaments) expect(TOURNAMENT_TYPES).toContain(key);
    for (const key of cash.slice(1)) expect(CASH_TYPES).toContain(key);
    expect(new Set(GAME_TYPE_TABS.map((t) => t.label)).size).toBe(GAME_TYPE_TABS.length);
    expect(() => gameTypeTabLabel('MIXED' as never)).toThrow();
  });

  it('the lobby page renders the shared list and types no tab label of its own', () => {
    const page = read('src/pages/ClubHomePage.tsx');
    expect(page).toMatch(/from '\.\.\/components\/lobby\/gameTypeTabs'/);
    expect(page).not.toMatch(/const GAME_TYPE_TABS\b/);
    expect(page).toContain('tabsInSection(');
    for (const label of GAME_TYPE_TABS.map((t) => t.label))
      expect(page, `ClubHomePage types the tab label ${label}`).not.toMatch(
        new RegExp(`label:\\s*${quoted(label)}`)
      );
    const sections = read('src/components/lobby/LobbyGameSections.tsx');
    expect(sections).toContain('GAME_SECTION_LABELS.cash');
    expect(sections).toContain('GAME_SECTION_LABELS.tournaments');
    for (const label of Object.values(GAME_SECTION_LABELS))
      expect(sections).not.toContain(`label="${label}"`);
  });

  it('the spec helpers read the shared list', () => {
    const helper = read('tests/e2e/support/lobbyGameTabs.ts');
    expect(helper).toContain("from '../../../src/components/lobby/gameTypeTabs'");
    for (const label of LETTERING) expect(helper).not.toContain(`'${label}'`);
    expect(read('tests/e2e/support/lobbyPreferenceProof.ts')).toContain('GAME_TYPE_TABS.map');
    expect(read('tests/e2e/helpers/lobby-game-sections-fixture.mjs')).toContain('tabsInSection(');
  });

  it('no browser spec names a game-type tab by a literal', () => {
    const offenders: string[] = [];
    for (const file of walk('tests/e2e')) {
      if (file.endsWith('support/lobbyGameTabs.ts')) continue;
      const text = read(file);
      for (const label of LETTERING) {
        const locator = new RegExp(
          `getByRole\\(\\s*'tab',\\s*\\{\\s*name:\\s*${quoted(label)}`,
          'g'
        );
        if (locator.test(text)) offenders.push(`${relative(ROOT, join(ROOT, file))}: tab named ${label}`);
      }
      // A literal tab strip: two or more letterings in one array that can only
      // mean a lobby tab. Excluded: game-type KEYS (ALL, LIMIT are stored
      // values too), NLH/PLO (also the table tab bar's variant names) and
      // Satellites (also a tournament-detail tab).
      for (const m of text.matchAll(/\[([^\[\]]{0,200})\]/g)) {
        const hits = STRIP_ONLY.filter((l) => new RegExp(quoted(l)).test(m[1]));
        if (hits.length >= 2) offenders.push(`${file}: literal tab strip [${m[1].trim()}]`);
      }
    }
    expect(offenders, 'use lobbyTabLabel / lobbySectionTabLabels from tests/e2e/support/lobbyGameTabs.ts').toEqual([]);
  });

  it('the Game Status menu is named in one place too (it stopped Post-Deploy E2E next)', () => {
    // After the tab rename was fixed, the seat-move proof stopped at
    // getByLabel('Game Status').getByRole('button', { name: 'All' }): #12582
    // turned the chips into a LobbyMenu whose all-option reads All Tables /
    // All Statuses and exists only while the menu is open.
    const page = read('src/pages/ClubHomePage.tsx');
    expect(page).not.toMatch(/'All Tables'|'All Statuses'/);
    expect(page).not.toContain('"Game Status"');
    expect(page).not.toMatch(/const ALL_STATUS_FILTERS\b/);
    expect(allStatusesLabel('cash')).not.toBe(allStatusesLabel('tournaments'));
    expect(ALL_STATUS_FILTERS[0].key).toBe('ALL');
    const offenders: string[] = [];
    for (const file of walk('tests/e2e')) {
      if (file.endsWith('support/lobbyGameTabs.ts')) continue;
      const text = read(file);
      for (const label of [allStatusesLabel('cash'), allStatusesLabel('tournaments'), GAME_STATUS_MENU_LABEL])
        if (text.includes(`'${label}'`) || text.includes(`"${label}"`))
          offenders.push(`${file}: literal ${label}`);
      if (/getByLabel\(\s*'Game Status'[\s\S]{0,120}name:\s*'All'/.test(text))
        offenders.push(`${file}: the retired Game Status "All" chip`);
    }
    expect(offenders, 'use lobbyStatusOption / selectLobbyAllStatuses from tests/e2e/support/lobbyGameTabs.ts').toEqual([]);
  });

  it('the guard catches the exact lines that broke Post-Deploy E2E', () => {
    const broken = "page.getByRole('tab', { name: 'ALL', exact: true })";
    expect(new RegExp(`getByRole\\(\\s*'tab',\\s*\\{\\s*name:\\s*${quoted('ALL')}`).test(broken)).toBe(true);
    const mtt = `page.getByRole('tab', { name: "MTT'S", exact: true })`;
    expect(new RegExp(`getByRole\\(\\s*'tab',\\s*\\{\\s*name:\\s*${quoted("MTT'S")}`).test(mtt)).toBe(true);
  });
});
