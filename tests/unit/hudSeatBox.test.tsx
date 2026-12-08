/**
 * The Smarter HUD seat box (owner request, December 7, 2026): who sees it, what it asks the engine for, how it
 * names a player's type, and that everyone else keeps the seat plate exactly as before.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HudSeatBox, useHudSeatBoxSeat } from '../../src/components/hud/HudSeatBox';
import { HudSeatPlate } from '../../src/components/hud/HudSeatPlate';
import {
  __resetPlayerHudForTests,
  playerHudTablePlate,
  PLAYER_HUD_PLATE_STORAGE_KEY,
  PLAYER_HUD_SWITCH_STORAGE_KEY,
  readPlayerHudPlateChoice,
  requestPlayerHudTable,
  writePlayerHudPlateChoice,
} from '../../src/services/playerHud/PlayerHudService';
import {
  HUD_SEAT_BOX_IDS,
  HUD_SEAT_BOX_VIEWERS,
  hudSeatBoxFor,
  hudSeatBoxIdsFrom,
  hudSeatBoxLabel,
  hudSeatBoxType,
} from '../../src/services/playerHud/hudSeatBox';
import type { PlayerHudStat } from '../../src/services/playerHud/playerHudTypes';
import { playerNotesService } from '../../src/services/PlayerNotesService';
import {
  OPPONENT_ID,
  standInEngine,
  TABLE_ID,
  tablePacket,
  VIEWER_ID,
} from '../helpers/playerHudTestKit';
import { HudHarness } from '../helpers/PlayerHudTestHarness';

const OWNER = '47965354-0e56-43ef-931c-ddaab82af765';

beforeEach(() => {
  vi.spyOn(playerNotesService, 'getTagsForTargets').mockResolvedValue(new Map());
});
afterEach(() => {
  vi.restoreAllMocks();
  __resetPlayerHudForTests();
  localStorage.removeItem(PLAYER_HUD_SWITCH_STORAGE_KEY);
  localStorage.removeItem(PLAYER_HUD_PLATE_STORAGE_KEY);
});

describe('who sees the seat box', () => {
  it("is the owner's account alone until he approves it for others (Dan, 2026-12-07)", () => {
    expect([...HUD_SEAT_BOX_VIEWERS]).toEqual([OWNER]);
    expect(hudSeatBoxFor(OWNER)).toBe(true);
    expect(hudSeatBoxFor(VIEWER_ID)).toBe(false);
    expect(hudSeatBoxFor(null)).toBe(false);
    expect(hudSeatBoxFor(undefined)).toBe(false);
  });
});

describe('what the box asks the engine for', () => {
  it("the six where the game keeps them, the game's own list where it does not", () => {
    expect(
      hudSeatBoxIdsFrom(['vpip', 'pfr', 'threeBet', 'foldTo3Bet', 'af', 'cbetFlop', 'wtsd'])
    ).toEqual([...HUD_SEAT_BOX_IDS]);
    expect(hudSeatBoxIdsFrom(['vpip', 'pfr', 'threeBet', 'foldTo3Bet'])).toEqual([
      'vpip',
      'pfr',
      'threeBet',
      'foldTo3Bet',
    ]);
    expect(hudSeatBoxIdsFrom([])).toBeUndefined();
  });

  it("the owner's reads carry the box's six; everyone else's carry his own saved choice", () => {
    writePlayerHudPlateChoice('cash', ['wtsd', 'vpip']);
    expect(playerHudTablePlate(OWNER, 'nlh', 'cash')).toEqual([...HUD_SEAT_BOX_IDS]);
    expect(playerHudTablePlate(VIEWER_ID, 'nlh', 'cash')).toEqual(['wtsd', 'vpip']);
  });

  it('an engine that refuses six never costs the owner his saved plate choice', async () => {
    writePlayerHudPlateChoice('cash', ['wtsd', 'vpip']);
    const engine = standInEngine('vip', { viewerId: OWNER });
    const answer = engine.deps.fetchImpl!;
    __resetPlayerHudForTests({
      ...engine.deps,
      fetchImpl: async (input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { plate?: string[] };
        if ((body.plate?.length ?? 0) > 4)
          return new Response(JSON.stringify({ error: 'Too Many Plate Statistics' }), {
            status: 400,
          });
        return answer(input, init);
      },
    });
    requestPlayerHudTable(OWNER, TABLE_ID);
    await waitFor(() => expect(engine.calls.length).toBeGreaterThanOrEqual(1));
    // The first packet names the game; the follow-up read asks for the box's six and is refused.
    await waitFor(() => expect(engine.calls.length).toBeGreaterThanOrEqual(2), { timeout: 3000 });
    expect(readPlayerHudPlateChoice('cash')).toEqual(['wtsd', 'vpip']);
  });
});

const stat = (id: string, pct: number, n = 400): PlayerHudStat => ({
  id,
  label: id,
  pct,
  n,
  tone: null,
  trend: null,
});
const seat = (hands: number, vpip: number, pfr: number, agg = 40) => ({
  hands,
  plate: [stat('vpip', vpip), stat('pfr', pfr), stat('threeBet', 6), stat('af', agg)],
});

describe("the player's type", () => {
  it('reads from the same bands that colour the numbers', () => {
    expect(hudSeatBoxType(seat(40, 30, 20))).toBe('NEW');
    expect(hudSeatBoxType(seat(1000, 45, 8))).toBe('FISH');
    expect(hudSeatBoxType(seat(1000, 45, 30))).toBe('LAG');
    expect(hudSeatBoxType(seat(1000, 12, 8))).toBe('NIT');
    expect(hudSeatBoxType(seat(1000, 14, 13))).toBe('TAG');
    expect(hudSeatBoxType(seat(1000, 24, 19))).toBe('TAG');
    expect(hudSeatBoxType(seat(1000, 26, 9))).toBe('FISH');
  });

  it('names every cell in four characters at most, so it fits its cell beside its arrow', () => {
    for (const id of [
      'vpip',
      'pfr',
      'threeBet',
      'af',
      'cbetFlop',
      'wtsd',
      'shove',
      'somethingNewAndLong',
    ])
      expect(hudSeatBoxLabel({ id, label: 'Something New And Long' }).length).toBeLessThanOrEqual(
        4
      );
  });
});

/** The seat as SeatSlot draws it: the box for a viewer who sees it, the plate for everyone else. */
function Seat({ id, name }: { id: string; name: string }) {
  const box = useHudSeatBoxSeat(id);
  return (
    <div className={`seat${box ? ' seat--hud-box' : ''}`}>
      <div className="seat__info">{name}</div>
      {box ? (
        <HudSeatBox playerId={id} playerName={name} seat={box} />
      ) : (
        <HudSeatPlate playerId={id} playerName={name} />
      )}
    </div>
  );
}

describe('the table', () => {
  it("the owner sees a box in place of the opponent's portrait, every number in its own cell", async () => {
    standInEngine('vip', { viewerId: OWNER });
    render(
      <HudHarness viewerId={OWNER}>
        <Seat id={OPPONENT_ID} name="RiverFox" />
      </HudHarness>
    );
    await waitFor(() => expect(document.querySelector('.hud-box')).not.toBeNull(), {
      timeout: 3000,
    });
    expect(document.querySelector('.hud-plate')).toBeNull();
    expect(document.querySelector('.seat--hud-box')).not.toBeNull();
    const cells = document.querySelectorAll('.hud-box__cell');
    expect(cells.length).toBe(tablePacket('vip').seats[OPPONENT_ID].plate.length);
    for (const cell of cells) {
      expect(cell.querySelector('.hud-box__label')?.textContent).toBeTruthy();
      expect(cell.querySelector('.hud-box__num')?.textContent).toMatch(/^\d+$|^--$/);
    }
    expect(document.querySelector('.hud-box')?.getAttribute('aria-label')).toContain(
      'RiverFox Smarter HUD'
    );
  });

  it('every other viewer keeps the seat plate exactly as before', async () => {
    standInEngine('vip');
    render(
      <HudHarness viewerId={VIEWER_ID}>
        <Seat id={OPPONENT_ID} name="RiverFox" />
      </HudHarness>
    );
    await waitFor(() => expect(document.querySelector('.hud-plate')).not.toBeNull(), {
      timeout: 3000,
    });
    expect(document.querySelector('.hud-box')).toBeNull();
    expect(document.querySelector('.seat--hud-box')).toBeNull();
  });

  it('with the HUD switched off the portrait is back and no box is drawn', async () => {
    localStorage.setItem(PLAYER_HUD_SWITCH_STORAGE_KEY, '0');
    const engine = standInEngine('vip', { viewerId: OWNER });
    render(
      <HudHarness viewerId={OWNER}>
        <Seat id={OPPONENT_ID} name="RiverFox" />
      </HudHarness>
    );
    // The table has answered (the first read is made even with the HUD off) and still no box is drawn.
    await waitFor(() => expect(engine.calls.some((c) => c.path === '/hud/table')).toBe(true), {
      timeout: 3000,
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(document.querySelector('.hud-box')).toBeNull();
    expect(document.querySelector('.seat--hud-box')).toBeNull();
  });
});

describe('the portrait is hidden, never resized (CLAUDE.md 10.7c)', () => {
  const css = readFileSync(join(process.cwd(), 'src/components/hud/HudSeatBox.css'), 'utf8');
  const seatSlot = readFileSync(join(process.cwd(), 'src/components/table/SeatSlot.tsx'), 'utf8');

  it('hides the art behind the box and changes no size', () => {
    expect(css).toMatch(/\.seat--hud-box \.seat__avatar \{\s*visibility: hidden;\s*\}/);
    expect(css).not.toMatch(/\.seat--hud-box[^{]*\{[^}]*(?:width|height|--seat-avatar|scale)/);
  });

  it('SeatSlot draws the box only for a viewer who sees it, the plate otherwise', () => {
    expect(seatSlot).toContain("if (hudBoxSeat) cls.push('seat--hud-box');");
    expect(seatSlot).toMatch(/hudBoxSeat \? \(\s*<HudSeatBox/);
  });
});
