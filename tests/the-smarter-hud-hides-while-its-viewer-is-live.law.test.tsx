/**
 * LAW: THE SMARTER HUD HIDES WHILE ITS VIEWER IS LIVE ON SMARTER.POKER (2026-12-06, wave 3).
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * A streamer's screen is shown to an audience. Opponent numbers on it would hand the HUD to every viewer of
 * the stream. So while the signed-in player's own row in public.live_streams says 'live', the HUD draws
 * NOTHING: no seat plate, no sheet, no number. Hidden means hidden, whatever the on/off switch says.
 *
 * What this pins:
 *   1. With a live row the plate is not drawn, the sheet does not open and the key says Live.
 *   2. When the stream ends the plates come back.
 *   3. A read that fails keeps a hidden HUD hidden (it never flips on because the network blinked).
 *   4. The hook decides it once for every surface: showPlates includes the stream, seatFor answers null,
 *      and the player sheet renders nothing while showPlates is false.
 *   5. The hide reads the viewer's own row through the existing RLS; it never widens a grant.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '../src/lib/supabase';
import { HudSeatPlate } from '../src/components/hud/HudSeatPlate';
import { PlayerHudDock } from '../src/components/hud/PlayerHudDock';
import {
  __resetPlayerHudForTests,
  PLAYER_HUD_HINT_STORAGE_KEY,
  PLAYER_HUD_SWITCH_STORAGE_KEY,
} from '../src/services/playerHud/PlayerHudService';
import { checkHudStreamHidden } from '../src/services/playerHud/hudStreamerHide';
import { OPPONENT_ID, standInEngine, VIEWER_ID } from './helpers/playerHudTestKit';
import { HudHarness } from './helpers/PlayerHudTestHarness';

const root = join(__dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const executable = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const from = vi.mocked(supabase.from);
const originalFrom = from.getMockImplementation();

/** A PostgREST-shaped chain that answers `rows` (or an error) for live_streams, [] for anything else. */
function liveStreamsAnswer(rows: unknown[] | 'error') {
  from.mockImplementation(((table: string) => {
    const result =
      table === 'live_streams'
        ? rows === 'error'
          ? { data: null, error: { message: 'down' } }
          : { data: rows, error: null }
        : { data: [], error: null };
    const builder: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'is', 'limit', 'order', 'in', 'neq', 'gte']) {
      builder[m] = vi.fn(() => builder);
    }
    builder.maybeSingle = vi.fn(() => Promise.resolve({ data: null, error: null }));
    builder.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
    return builder;
  }) as never);
}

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
const plate = () => document.querySelector<HTMLButtonElement>('.hud-plate');
const waitForPlate = () => waitFor(() => expect(plate()).not.toBeNull(), { timeout: 3000 });
const waitForLive = () =>
  waitFor(() => expect(document.querySelector('.hud-key[data-live]')).not.toBeNull(), {
    timeout: 3000,
  });

beforeEach(() => {
  localStorage.setItem(PLAYER_HUD_HINT_STORAGE_KEY, '1');
});
afterEach(() => {
  __resetPlayerHudForTests();
  localStorage.removeItem(PLAYER_HUD_SWITCH_STORAGE_KEY);
  localStorage.removeItem(PLAYER_HUD_HINT_STORAGE_KEY);
  from.mockImplementation(originalFrom as never);
});

describe('the Smarter HUD hides while its viewer is live', () => {
  it('draws no plate, opens no sheet and says Live while the viewer has a live stream', async () => {
    standInEngine('vip');
    liveStreamsAnswer([{ id: 'stream-1' }]);
    render(<Table />);
    await waitForLive();
    expect(plate()).toBeNull();
    expect(document.querySelector('.hud-sheet, .hud-tile')).toBeNull();
    // One HUD tile (2026-12-07): it reads Live and a tap explains instead of switching anything on.
    expect(document.querySelectorAll('.hud-key')).toHaveLength(1);
    expect(document.querySelector('.hud-key')?.getAttribute('data-state')).toBe('live');
    expect(document.querySelector('.hud-key__img')?.getAttribute('src')).toMatch(/hud-key-live-/);
    fireEvent.click(document.querySelector('.hud-key')!);
    expect(screen.getByRole('status').textContent).toMatch(/Hidden While You Are Live/);
    expect(document.querySelector('.hud-tile')).toBeNull();
    expect(from).toHaveBeenCalledWith('live_streams');
  });

  it('draws the plates again once the stream has ended', async () => {
    standInEngine('vip');
    liveStreamsAnswer([{ id: 'stream-1' }]);
    render(<Table />);
    await waitForLive();
    liveStreamsAnswer([]);
    await checkHudStreamHidden(VIEWER_ID, { force: true });
    await waitForPlate();
  });

  it('a read that fails keeps a hidden HUD hidden', async () => {
    standInEngine('vip');
    liveStreamsAnswer([{ id: 'stream-1' }]);
    await checkHudStreamHidden(VIEWER_ID, { force: true });
    liveStreamsAnswer('error');
    await checkHudStreamHidden(VIEWER_ID, { force: true });
    render(<Table />);
    await waitForLive();
    expect(plate()).toBeNull();
  });

  it('is decided once, in the hook every HUD surface reads', () => {
    const hook = executable(read('src/hooks/usePlayerHud.ts'));
    expect(hook).toContain('showPlates: entitled && switchedOn && !streamHidden');
    expect(hook).toMatch(/if \(streamHidden\) return null;/);
    const sheet = executable(read('src/components/hud/HudPlayerSheet.tsx'));
    expect(sheet).toContain('if (!context.hud.showPlates) return null;');
  });

  it("reads only the viewer's own live row", () => {
    const store = executable(read('src/services/playerHud/hudStreamerHide.ts'));
    expect(store).toContain(".from('live_streams')");
    expect(store).toContain(".eq('broadcaster_id', viewerId)");
    expect(store).toContain(".eq('status', 'live')");
    // A failed read never turns a hidden HUD back on.
    expect(store).not.toMatch(/error[^\n]*live:\s*false,\s*checkedAt:\s*Date\.now/);
  });
});
