import { useLayoutEffect } from 'react';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { PlayerHudProvider } from '../../src/components/hud/PlayerHudContext';
import { usePlayerHudContext } from '../../src/components/hud/playerHudContextValue';
import { usePlayerHud } from '../../src/hooks/usePlayerHud';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '../../src/lib/supabase';
import {
  __resetPlayerHudForTests,
  readPlayerHudTable,
  refreshPlayerHudTable,
  requestPlayerHudTable,
} from '../../src/services/playerHud/PlayerHudService';
import { HUD_SEAT_BOX_IDS } from '../../src/services/playerHud/hudSeatBox';
import {
  checkHudStreamHidden,
  readHudStreamStatus,
} from '../../src/services/playerHud/hudStreamerHide';
import {
  OPPONENT_ID,
  TABLE_ID,
  VIEWER_ID,
  standInEngine,
  tablePacket,
} from '../helpers/playerHudTestKit';

const OWNER = '47965354-0e56-43ef-931c-ddaab82af765';
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

type StreamResult = { data: { id: string }[] | null; error: { message: string } | null };

function stubStreamRead(read: (viewer: string) => Promise<StreamResult>) {
  vi.spyOn(supabase, 'from').mockImplementation((() => {
    let viewer = '';
    const query = {
      select: () => query,
      eq: (column: string, value: string) => {
        if (column === 'broadcaster_id') viewer = value;
        return query;
      },
      is: () => query,
      limit: () => read(viewer),
    };
    return query;
  }) as never);
}

afterEach(() => {
  __resetPlayerHudForTests();
  vi.restoreAllMocks();
});

describe('HUD account changes at the same table', () => {
  it('a late refusal for the previous viewer cannot pause the owner after a four-stat fallback', async () => {
    const refusal = deferred<Response>();
    const ownerPlates: unknown[] = [];
    let token = 'previous';
    __resetPlayerHudForTests({
      getToken: async () => token,
      baseUrl: 'https://engine.test',
      fetchImpl: async (_url, init) => {
        if (new Headers(init?.headers).get('Authorization') === 'Bearer previous') {
          return refusal.promise;
        }
        const { plate } = JSON.parse(String(init?.body));
        ownerPlates.push(plate ?? null);
        if (plate?.length === 6) return new Response(null, { status: 400 });
        return Response.json(tablePacket('vip'));
      },
    });
    requestPlayerHudTable(VIEWER_ID, TABLE_ID);
    token = 'owner';
    requestPlayerHudTable(OWNER, TABLE_ID);
    await vi.waitFor(() => expect(ownerPlates).toEqual([null, [...HUD_SEAT_BOX_IDS], null]));
    refusal.resolve(new Response(null, { status: 404 }));
    await vi.waitFor(() =>
      expect(readPlayerHudTable(VIEWER_ID, TABLE_ID).status).toBe('unavailable')
    );
    refreshPlayerHudTable(OWNER, TABLE_ID);
    await vi.waitFor(() => expect(ownerPlates).toHaveLength(5));
    expect(readPlayerHudTable(OWNER, TABLE_ID).status).toBe('ok');
    expect(readPlayerHudTable(VIEWER_ID, TABLE_ID).packet).toBeNull();
  });

  it('holds opponent numbers until the current viewer has a confirmed broadcast status', async () => {
    standInEngine('vip');
    const lookup = deferred<{ data: { id: string }[]; error: null }>();
    stubStreamRead(() => lookup.promise);
    const { result } = renderHook(() => usePlayerHud(TABLE_ID, { viewerId: OWNER }));
    await waitFor(() => expect(result.current.entitled).toBe(true));
    expect(result.current.showPlates).toBe(false);
    expect(result.current.seatFor(OPPONENT_ID)).toBeNull();
    expect(result.current.streamHidden).toBe(false);
    await act(async () => {
      lookup.resolve({ data: [], error: null });
      await lookup.promise;
    });
    await waitFor(() => expect(result.current.showPlates).toBe(true));
    expect(result.current.seatFor(OPPONENT_ID)).not.toBeNull();
  });

  it('recovers after a failed first broadcast lookup as soon as the browser reconnects', async () => {
    standInEngine('vip');
    const responses = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { message: 'offline' } })
      .mockResolvedValue({ data: [], error: null });
    stubStreamRead(responses);
    const { result } = renderHook(() => usePlayerHud(TABLE_ID, { viewerId: OWNER }));
    await waitFor(() => expect(responses).toHaveBeenCalledTimes(1));
    expect(result.current.showPlates).toBe(false);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(result.current.showPlates).toBe(true));
    expect(responses).toHaveBeenCalledTimes(2);
  });

  it('an open sheet never reaches the first painted frame for a different signed-in viewer', async () => {
    standInEngine('vip');
    for (const viewer of [VIEWER_ID, OWNER]) {
      requestPlayerHudTable(viewer, TABLE_ID);
      await checkHudStreamHidden(viewer);
      await waitFor(() => expect(readPlayerHudTable(viewer, TABLE_ID).status).toBe('ok'));
    }
    const painted: string[] = [];
    function SheetProbe() {
      const context = usePlayerHudContext();
      useLayoutEffect(() => {
        if (context?.sheet) painted.push(context.viewerId);
      });
      return (
        <button onClick={() => context?.openSheet({ userId: OPPONENT_ID, name: 'Opponent' })}>
          Open
        </button>
      );
    }
    const table = (viewer: string) => (
      <PlayerHudProvider viewerId={viewer} tableId={TABLE_ID}>
        <SheetProbe />
      </PlayerHudProvider>
    );
    const view = render(table(VIEWER_ID));
    fireEvent.click(view.getByRole('button', { name: 'Open' }));
    expect(painted).toContain(VIEWER_ID);
    view.rerender(table(OWNER));
    expect(painted).not.toContain(OWNER);
  });

  it('the new broadcaster gets an independent check even while the old read is outstanding', async () => {
    const first = deferred<StreamResult>();
    const second = deferred<StreamResult>();
    const lookups: string[] = [];
    stubStreamRead((viewer) => {
      lookups.push(viewer);
      return viewer === OWNER ? second.promise : first.promise;
    });
    const previous = checkHudStreamHidden(VIEWER_ID);
    const owner = checkHudStreamHidden(OWNER);
    expect(lookups).toEqual([VIEWER_ID, OWNER]);
    expect(readHudStreamStatus(OWNER)).toBe('unknown');
    second.resolve({ data: [{ id: 'stream' }], error: null });
    await owner;
    first.resolve({ data: [], error: null });
    await previous;
    expect(readHudStreamStatus(OWNER)).toBe('live');
    expect(readHudStreamStatus(VIEWER_ID)).toBe('offline');
  });
});
