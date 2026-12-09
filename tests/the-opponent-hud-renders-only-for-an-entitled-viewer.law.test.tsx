/**
 * LAW: THE SMARTER HUD RENDERS ONLY FOR AN ENTITLED VIEWER, AND SAYS NOTHING ABOUT WHO A SEAT IS.
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * Owner order, December 3, 2026 (docs/player-hud/BRIEF.md): a built-in HUD for VIP card holders, default
 * OFF until he has seen and verified it, with "NOTHING THAT SAYS, 'IM A HORSE'. ANYWHERE." It reverses the
 * October 28 removal of the opponent HUD for one kind of viewer only: a viewer the ENGINE answered with access
 * 'vip' or 'trial'. tests/opponent-hud-is-never-rendered.law.test.ts keeps the retired HUD retired.
 *
 * What this pins:
 *   1. The seat plate and the player sheet put no DOM in the document unless the table packet's access is
 *      'vip' or 'trial': not while the engine answers 404 (the option is off), not for 'locked', not before
 *      an answer. A locked viewer gets one key and no statistic.
 *   2. No HUD source (src/components/hud, src/services/playerHud, src/hooks/usePlayerHud.ts) carries, in
 *      executable code, a word that could mark a seat as anything but a player.
 *   3. No HUD source reads a hole-card field or the hand history, except Hands Vs You (2026-12-05), which
 *      reaches the history through one RLS-bound service method and prints no card itself.
 *   4. The retired `showHUD` setting stays forced off and the keyboard cannot toggle a HUD; the new on/off
 *      switch lives under its own key.
 *   5. The seat mounts the plate with a user id and a name and nothing else, and no HUD source touches the
 *      approved phone avatar sizes.
 *   6. A locked viewer can open their OWN numbers (My Stats is free for everyone) and is never shown an
 *      opponent's: the panel behind the locked key prints no figure and asks the engine for no player.
 *   7. The client names each statistic itself, so an engine label can never put a dollar sign in front of
 *      a player (scripts/ci/check-ui-text.mjs forbids the sign in player-facing text).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { HudSeatPlate } from '../src/components/hud/HudSeatPlate';
import { PlayerHudDock } from '../src/components/hud/PlayerHudDock';
import {
  __resetPlayerHudForTests,
  PLAYER_HUD_HINT_STORAGE_KEY,
  PLAYER_HUD_SWITCH_STORAGE_KEY,
  playerHudRenders,
} from '../src/services/playerHud/PlayerHudService';
import { hudPlateLabel, hudStatLabel } from '../src/services/playerHud/playerHudText';
import { OPPONENT_ID, standInEngine } from './helpers/playerHudTestKit';
import { HudHarness } from './helpers/PlayerHudTestHarness';

const root = join(__dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
/** Comments are prose; the law is about what runs and what a player can be shown. */
const executable = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
function sources(path: string): string[] {
  return readdirSync(join(root, path), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sources(`${path}/${entry.name}`)
      : /\.(tsx?|css)$/.test(entry.name)
        ? [`${path}/${entry.name}`]
        : []
  );
}
/** The Hands Vs You list: the one HUD source allowed a door to the hand history (see its law below). */
const HANDS_VS_YOU = 'src/components/hud/HudHandsVsYou.tsx';
const HUD_SOURCES = [
  ...sources('src/components/hud'),
  ...sources('src/services/playerHud'),
  'src/hooks/usePlayerHud.ts',
];

/** Every word of the code: identifiers split at camelCase, snake_case and kebab-case joins. */
function words(code: string): Set<string> {
  const out = new Set<string>();
  for (const token of code.match(/[A-Za-z][A-Za-z0-9]*/g) ?? []) {
    for (const part of token.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/\s+/)) {
      out.add(part.toLowerCase());
    }
  }
  return out;
}
const SEAT_KIND_WORDS = [
  'horse',
  'horses',
  'bot',
  'bots',
  'ai',
  'house',
  'sim',
  'sims',
  'simulated',
];

function Table() {
  return (
    <HudHarness>
      <div className="seat">
        <div className="seat__info">Opponent</div>
        <HudSeatPlate playerId={OPPONENT_ID} playerName="Opponent" />
      </div>
      <PlayerHudDock />
    </HudHarness>
  );
}

afterEach(() => {
  __resetPlayerHudForTests();
  localStorage.removeItem(PLAYER_HUD_SWITCH_STORAGE_KEY);
  localStorage.removeItem(PLAYER_HUD_HINT_STORAGE_KEY);
});

describe('the Smarter HUD renders only for an entitled viewer', () => {
  it('only the answers vip and trial open the gate', () => {
    expect(playerHudRenders('vip')).toBe(true);
    expect(playerHudRenders('trial')).toBe(true);
    expect(playerHudRenders('locked')).toBe(false);
    expect(playerHudRenders(null)).toBe(false);
    expect(playerHudRenders(undefined)).toBe(false);
  });

  it('puts no HUD element in the document while the engine answers 404 (the option is off)', async () => {
    const engine = standInEngine(null);
    const { container } = render(<Table />);
    await waitFor(() => expect(engine.calls.length).toBe(1), { timeout: 3000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(container.querySelector('[class*="hud-"]')).toBeNull();
    expect(document.querySelector('.hud-plate, .hud-key, .hud-sheet')).toBeNull();
  });

  it('puts no HUD element in the document before the engine has answered', () => {
    standInEngine('vip');
    const { container } = render(<Table />);
    expect(container.querySelector('[class*="hud-"]')).toBeNull();
  });

  it('shows a locked viewer one key and no statistic, plate or sheet', async () => {
    standInEngine('locked');
    render(<Table />);
    await waitFor(() => expect(document.querySelector('.hud-key')).not.toBeNull(), {
      timeout: 3000,
    });
    expect(document.querySelectorAll('.hud-key')).toHaveLength(1);
    expect(document.querySelector('.hud-plate, .hud-sheet, .hud-tile')).toBeNull();
    expect(document.body.textContent ?? '').not.toMatch(/\d+\.\d/);
  });

  it("lets a locked viewer open their own numbers and never an opponent's", async () => {
    const engine = standInEngine('locked');
    render(<Table />);
    await waitFor(() => expect(document.querySelector('.hud-key')).not.toBeNull(), {
      timeout: 3000,
    });
    fireEvent.click(document.querySelector('.hud-key')!);
    // The panel behind the key: two ways on, no figure, no price.
    expect(screen.getByRole('dialog', { name: 'Smarter HUD' }).textContent ?? '').not.toMatch(/\d/);
    fireEvent.click(screen.getByRole('button', { name: 'My Stats' }));
    await waitFor(() => expect(document.querySelector('.hud-tile')).not.toBeNull(), {
      timeout: 3000,
    });
    expect(engine.calls.map((call) => call.path).sort()).toEqual(['/hud/me', '/hud/table']);
    expect(document.querySelector('.hud-plate')).toBeNull();
  });

  it.each(['vip', 'trial'] as const)('draws the plate for the answer %s', async (access) => {
    standInEngine(access, { trialHandsLeft: 9 });
    render(<Table />);
    await waitFor(() => expect(document.querySelector('.hud-plate')).not.toBeNull(), {
      timeout: 3000,
    });
    expect(screen.getByRole('button', { name: /Opponent Smarter HUD/ })).toBeInTheDocument();
  });

  it('draws no plate once an entitled viewer switches the HUD off', async () => {
    standInEngine('vip');
    localStorage.setItem(PLAYER_HUD_SWITCH_STORAGE_KEY, '0');
    render(<Table />);
    await waitFor(() => expect(document.querySelector('.hud-key')).not.toBeNull(), {
      timeout: 3000,
    });
    expect(document.querySelector('.hud-plate')).toBeNull();
  });
});

describe('the Smarter HUD says nothing about who a seat is', () => {
  it('finds the HUD sources it is meant to read', () => {
    expect(HUD_SOURCES.length).toBeGreaterThan(8);
    expect(HUD_SOURCES).toContain('src/components/hud/HudSeatPlate.tsx');
    expect(HUD_SOURCES).toContain('src/services/playerHud/PlayerHudService.ts');
  });

  it.each(HUD_SOURCES)('%s carries no word that marks a seat as anything but a player', (path) => {
    const found = [...words(executable(read(path)))].filter((word) =>
      SEAT_KIND_WORDS.includes(word)
    );
    expect(found, path).toEqual([]);
  });

  it.each(HUD_SOURCES.filter((path) => path !== HANDS_VS_YOU))(
    '%s reads no hole card and no hand history',
    (path) => {
      expect(executable(read(path)), path).not.toMatch(
        /holeCards?|hole_cards?|table_hole_cards|hand_history|handHistory|\.cards\b/
      );
    }
  );

  /*
   * THE ONE DOOR TO THE HAND HISTORY (owner list, 2026-12-05: "Hands Vs You", the viewer's recent hands
   * with an opponent, each opening the hand replayer). The statistics still never read the hand history;
   * this list is not a statistic. It reaches the history through exactly one service method,
   * HandHistoryService.getHandsTogether (hand_history RLS: only hands the viewer was dealt into; the
   * common mapper: an opponent's cards only where the table saw them), touches no card field itself, and
   * hands a chosen hand to the app's own replayer. Nothing else in the HUD may read the history.
   */
  it('Hands Vs You reads the hand history through one door and prints no card', () => {
    const code = executable(read(HANDS_VS_YOU));
    expect(code).not.toMatch(/holeCards?|hole_cards?|table_hole_cards|hand_history|\.cards\b/);
    expect(code).not.toMatch(/from\(|\.rpc\(|supabase/);
    const calls = [...code.matchAll(/handHistoryService\.(\w+)/g)].map((match) => match[1]);
    expect(new Set(calls)).toEqual(new Set(['getHandsTogether']));
    const together = read('src/services/HandHistoryService.ts');
    const method = together.slice(together.indexOf('async getHandsTogether('));
    const body = method.slice(0, method.indexOf('\n  }\n') + 4);
    expect(body).toMatch(/\.from\('hand_history_for_viewer'\)/);
    expect(body).toMatch(/mapPlayerHandRows/);
    expect(body).toMatch(/anonymous_table/);
    expect(body).not.toMatch(/service_role|\.rpc\(/);
  });

  it('the seat hands the plate a user id and a name, and nothing else', () => {
    const seat = executable(read('src/components/table/SeatSlot.tsx'));
    const mounts = seat.match(/<HudSeatPlate\b[^>]*\/>/g) ?? [];
    expect(mounts).toHaveLength(1);
    const props = [...mounts[0].matchAll(/\b([A-Za-z]+)=/g)].map((match) => match[1]).sort();
    expect(props).toEqual(['playerId', 'playerName']);
  });

  it('no HUD source reads or changes the approved phone avatar sizes', () => {
    for (const path of HUD_SOURCES) {
      expect(executable(read(path)), path).not.toMatch(
        /mobileAvatarSize|mobileAvatarEnlargement|--sp-bust-scale|--sp-seat-rail-bust|--seat-avatar/
      );
    }
  });
});

describe('the client owns its wording', () => {
  it('never prints a dollar sign from an engine label, on the plate or in the sheet', () => {
    for (const id of ['wsd', 'somethingTheClientHasNotMet']) {
      for (const label of ['W$SD', '$ Won', 'Won At SD']) {
        expect(hudStatLabel({ id, label })).not.toContain('$');
        expect(hudPlateLabel({ id, label })).not.toContain('$');
      }
    }
    expect(hudStatLabel({ id: 'wsd', label: 'W$SD' })).toBe('Won At SD');
  });
});

describe('the retired HUD setting stays retired', () => {
  it('the keyboard cannot toggle a HUD and the page reads no retired setting', () => {
    expect(executable(read('src/hooks/useTableKeyboard.ts'))).not.toMatch(
      /onToggleStats|onToggleHud|toggleHud/i
    );
    expect(executable(read('src/pages/TablePage.tsx'))).not.toMatch(
      /userSettings\.showHUD|onToggleStats/
    );
  });

  it('showHUD is still forced off, and the new switch is not that key', () => {
    const settings = executable(read('src/hooks/useTableSettings.ts'));
    expect(settings).toMatch(/merged\.showHUD = false/);
    expect(settings).toMatch(/next\.showHUD = false/);
    expect(PLAYER_HUD_SWITCH_STORAGE_KEY).not.toMatch(/showHUD/i);
    for (const path of HUD_SOURCES) expect(executable(read(path)), path).not.toMatch(/showHUD/);
  });
});
