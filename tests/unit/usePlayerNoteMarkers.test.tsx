/**
 * THE POST-IT ON THE SEAT (Dan 2026-11-04): "add a post it note style icon
 * any time a user adds a note about another player, they should be able to
 * see that they added a note about a player."
 *
 * Pins the three things that make the marker trustworthy:
 *  - it is loaded from the viewer's own notes (ids only) and keyed on the
 *    signed-in user, so a sign-out or account switch empties it;
 *  - a save or delete flips exactly that opponent's bit without a re-read;
 *  - a change announced for another account is ignored (notes are private);
 *  - the live channel recovers after a failure and re-reads once on the rejoin;
 *  - one signed-in session reads the set once, however many tables come and go.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  rows: [] as Array<{ target_user_id: string | null; color_label?: string }>,
  error: null as null | { message: string },
  reads: 0,
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => {
      const builder: Record<string, any> = {};
      builder.select = () => builder;
      builder.eq = () => builder;
      builder.not = () => builder;
      builder.limit = () => {
        mocks.reads += 1;
        return Promise.resolve({ data: mocks.rows, error: mocks.error });
      };
      return builder;
    },
  },
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
/* The realtime leg (2026-11-04): a channel on the player's own rows. The bus
   hands out one channel per key; the test drives its handler directly. */
const realtime = vi.hoisted(() => ({
  handlers: [] as Array<(payload: any) => void>,
  events: [] as string[],
  released: [] as string[],
  subscribed: [] as Array<(status: string, error?: Error) => void>,
  channels: 0,
  factories: new Map<string, () => void>(),
}));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    getOrCreateChannel: () => {
      realtime.channels += 1;
      return {
        on: (_type: string, filter: { event?: string }, handler: (payload: any) => void) => {
          realtime.events.push(String(filter?.event));
          realtime.handlers.push(handler);
        },
      };
    },
    removeRegisteredChannel: (key: string) => {
      realtime.released.push(key);
    },
    /* The channel health monitor's side of recovery: it evicts a dead channel
       and calls the factory its owner registered. The tests call it by hand. */
    registerChannelFactory: (key: string, factory: () => void) => {
      realtime.factories.set(key, factory);
    },
    removeChannelFactory: (key: string) => {
      realtime.factories.delete(key);
    },
  },
}));
vi.mock('../../src/lib/subscribeRealtime', () => ({
  subscribeRealtime: (_channel: unknown, callback: (status: string, error?: Error) => void) => {
    realtime.subscribed.push(callback);
    return Promise.resolve();
  },
}));
vi.mock('../../src/utils/retryAsync', () => ({
  retryAsync: <T,>(fn: () => Promise<T>) => fn(),
}));

import {
  NOTE_FEED_LINGER_MS,
  __closePlayerNoteFeedsForTests,
  usePlayerNoteMarkers,
} from '../../src/hooks/usePlayerNoteMarkers';
import { playerNotesService } from '../../src/services/PlayerNotesService';

/** Let the mocked read and its handlers settle without real timers. */
const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
};

afterEach(() => {
  cleanup();
  // The feed outlives its last reader; a test must not inherit one.
  __closePlayerNoteFeedsForTests();
  vi.useRealTimers();
  mocks.rows = [];
  mocks.error = null;
  mocks.reads = 0;
  realtime.handlers = [];
  realtime.events = [];
  realtime.released = [];
  realtime.subscribed = [];
  realtime.channels = 0;
  realtime.factories.clear();
});

describe('usePlayerNoteMarkers', () => {
  it("loads the viewer's noted opponents once and empties on sign-out", async () => {
    mocks.rows = [
      { target_user_id: 'villain-1', color_label: 'red' },
      { target_user_id: 'villain-2' },
      { target_user_id: null },
    ];
    const hook = renderHook(({ userId }) => usePlayerNoteMarkers(userId), {
      initialProps: { userId: 'hero' as string | null },
    });
    await waitFor(() => expect(hook.result.current.has('villain-1')).toBe(true));
    expect(hook.result.current.get('villain-1')).toBe('red');
    expect(hook.result.current.get('villain-2')).toBe('none');
    expect(hook.result.current.size).toBe(2);
    expect(mocks.reads).toBe(1);

    vi.useFakeTimers();
    hook.rerender({ userId: null });
    expect(hook.result.current.size).toBe(0);
    expect(mocks.reads).toBe(1);
    // The channel is let go when the linger runs out with nobody reading.
    expect(realtime.released).toEqual([]);
    act(() => {
      vi.advanceTimersByTime(NOTE_FEED_LINGER_MS);
    });
    expect(realtime.released).toEqual(['player-notes:hero']);
    expect(realtime.factories.has('player-notes:hero')).toBe(false);
  });

  it('flips one opponent on a save or delete without re-reading', async () => {
    mocks.rows = [{ target_user_id: 'villain-1' }];
    const hook = renderHook(() => usePlayerNoteMarkers('hero'));
    await waitFor(() => expect(hook.result.current.has('villain-1')).toBe(true));

    act(() => {
      playerNotesService.notifyChanged({
        userId: 'hero',
        targetUserId: 'villain-3',
        hasNote: true,
        colorLabel: 'green',
      });
    });
    expect(hook.result.current.get('villain-3')).toBe('green');

    act(() => {
      playerNotesService.notifyChanged({
        userId: 'hero',
        targetUserId: 'villain-1',
        hasNote: false,
      });
    });
    expect(hook.result.current.has('villain-1')).toBe(false);
    expect(mocks.reads).toBe(1);
  });

  it('ignores a change announced for another account', async () => {
    const hook = renderHook(() => usePlayerNoteMarkers('hero'));
    await waitFor(() => expect(mocks.reads).toBe(1));
    act(() => {
      playerNotesService.notifyChanged({
        userId: 'someone-else',
        targetUserId: 'v',
        hasNote: true,
      });
    });
    expect(hook.result.current.size).toBe(0);
  });

  it('leaves every seat unmarked when the read fails, rather than guessing', async () => {
    mocks.error = { message: 'offline' };
    const hook = renderHook(() => usePlayerNoteMarkers('hero'));
    await waitFor(() => expect(mocks.reads).toBe(1));
    expect(hook.result.current.size).toBe(0);
  });

  it('never reads for a guest', () => {
    const hook = renderHook(() => usePlayerNoteMarkers('guest'));
    expect(hook.result.current.size).toBe(0);
    expect(mocks.reads).toBe(0);
  });

  it('a note written on another device arrives over realtime', async () => {
    const hook = renderHook(() => usePlayerNoteMarkers('hero'));
    await waitFor(() => expect(mocks.reads).toBe(1));
    // INSERT and UPDATE only. Never DELETE: Supabase does not apply RLS to
    // delete events, so subscribing to them would need a replica identity
    // that broadcasts deleted note text to every subscriber.
    expect(realtime.events).toEqual(['INSERT', 'UPDATE']);
    expect(realtime.handlers).toHaveLength(2);

    act(() => {
      realtime.handlers[0]({
        eventType: 'INSERT',
        new: { user_id: 'hero', target_user_id: 'villain-9', color_label: 'blue' },
      });
    });
    expect(hook.result.current.get('villain-9')).toBe('blue');

    act(() => {
      realtime.handlers[1]({
        eventType: 'UPDATE',
        new: { user_id: 'hero', target_user_id: 'villain-9', color_label: 'red' },
      });
    });
    expect(hook.result.current.get('villain-9')).toBe('red');
  });

  /* THE LIVE FEED USED TO DIE SILENTLY (2026-12-02). subscribeRealtime
     retires a binding on CHANNEL_ERROR / TIMED_OUT and leaves the replacement
     to its owner; this owner handled SUBSCRIBED only. */
  it.each(['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'])(
    'after %s the feed binds a fresh channel through the health monitor factory and re-reads once on the rejoin',
    async (failure) => {
      mocks.rows = [{ target_user_id: 'villain-1' }];
      const hook = renderHook(() => usePlayerNoteMarkers('hero'));
      await waitFor(() => expect(hook.result.current.has('villain-1')).toBe(true));
      await act(async () => {
        realtime.subscribed[0]('SUBSCRIBED');
      });
      expect(mocks.reads).toBe(1);
      expect(realtime.factories.has('player-notes:hero')).toBe(true);

      await act(async () => {
        realtime.subscribed[0](failure, new Error('refused'));
      });
      // The failure itself reads nothing and binds nothing: the monitor asks.
      expect(mocks.reads).toBe(1);
      expect(realtime.channels).toBe(1);

      // A note written elsewhere while the channel was down.
      mocks.rows = [{ target_user_id: 'villain-1' }, { target_user_id: 'villain-2' }];
      await act(async () => {
        realtime.factories.get('player-notes:hero')?.();
      });
      expect(realtime.channels).toBe(2);
      expect(realtime.subscribed).toHaveLength(2);
      expect(realtime.events).toEqual(['INSERT', 'UPDATE', 'INSERT', 'UPDATE']);
      // Not before the replacement has actually joined.
      expect(mocks.reads).toBe(1);

      await act(async () => {
        realtime.subscribed[1]('SUBSCRIBED');
      });
      await waitFor(() => expect(hook.result.current.has('villain-2')).toBe(true));
      expect(mocks.reads).toBe(2);

      // The replacement delivers; the retired binding is deaf.
      act(() => {
        realtime.handlers[0]({ new: { target_user_id: 'ghost' } });
        realtime.handlers[2]({ new: { target_user_id: 'villain-3', color_label: 'green' } });
      });
      expect(hook.result.current.has('ghost')).toBe(false);
      expect(hook.result.current.get('villain-3')).toBe('green');
      await act(async () => {
        realtime.subscribed[0]('SUBSCRIBED');
      });
      expect(mocks.reads).toBe(2);
    }
  );

  it('a first join that fails is recovered the same way', async () => {
    renderHook(() => usePlayerNoteMarkers('hero'));
    await waitFor(() => expect(mocks.reads).toBe(1));
    await act(async () => {
      realtime.subscribed[0]('TIMED_OUT');
      realtime.factories.get('player-notes:hero')?.();
    });
    expect(realtime.subscribed).toHaveLength(2);
    await act(async () => {
      realtime.subscribed[1]('SUBSCRIBED');
    });
    await waitFor(() => expect(mocks.reads).toBe(2));
  });

  /* THE RELOAD STORM (2026-12-02): production showed the whole set being read
     about once a minute by one seated player, sometimes several times in a
     second. Each case below failed on the old feed. */
  it('a table move (the only reader unmounts, its replacement mounts) does not read the set again', async () => {
    mocks.rows = [{ target_user_id: 'villain-1', color_label: 'red' }];
    const first = renderHook(() => usePlayerNoteMarkers('hero'));
    await waitFor(() => expect(first.result.current.has('villain-1')).toBe(true));
    expect(mocks.reads).toBe(1);

    // MultiTablePage keys TablePage on the table id: a move is an unmount ...
    first.unmount();
    expect(realtime.released).toEqual([]);
    // ... and the new table resolves its user a moment later.
    await settle();
    const second = renderHook(() => usePlayerNoteMarkers('hero'));
    await settle();

    // Painted from the open feed at once: no second read, no second channel.
    expect(second.result.current.get('villain-1')).toBe('red');
    expect(mocks.reads).toBe(1);
    expect(realtime.channels).toBe(1);
    expect(realtime.subscribed).toHaveLength(1);

    // And it is still the live feed.
    act(() => {
      realtime.handlers[0]({ new: { target_user_id: 'villain-4', color_label: 'blue' } });
    });
    expect(second.result.current.get('villain-4')).toBe('blue');
  });

  it('a reader that returns inside the linger keeps the feed open past the original deadline', async () => {
    const first = renderHook(() => usePlayerNoteMarkers('hero'));
    await waitFor(() => expect(mocks.reads).toBe(1));
    vi.useFakeTimers();
    first.unmount();
    act(() => {
      vi.advanceTimersByTime(NOTE_FEED_LINGER_MS - 1);
    });
    renderHook(() => usePlayerNoteMarkers('hero'));
    act(() => {
      vi.advanceTimersByTime(NOTE_FEED_LINGER_MS);
    });
    expect(realtime.released).toEqual([]);
    expect(mocks.reads).toBe(1);
  });

  it('SUBSCRIBED repeated on a healthy binding reads nothing', async () => {
    renderHook(() => usePlayerNoteMarkers('hero'));
    await waitFor(() => expect(mocks.reads).toBe(1));
    await act(async () => {
      realtime.subscribed[0]('SUBSCRIBED');
      realtime.subscribed[0]('SUBSCRIBED');
      realtime.subscribed[0]('SUBSCRIBED');
    });
    await settle();
    expect(mocks.reads).toBe(1);
  });

  it('a burst of rejoins shares one read in flight and one after it', async () => {
    renderHook(() => usePlayerNoteMarkers('hero'));
    await waitFor(() => expect(mocks.reads).toBe(1));
    await act(async () => {
      realtime.subscribed[0]('SUBSCRIBED');
    });
    // Three losses and rejoins before the first re-read has answered.
    act(() => {
      for (let i = 0; i < 3; i += 1) {
        realtime.subscribed[realtime.subscribed.length - 1]('CHANNEL_ERROR');
        realtime.factories.get('player-notes:hero')?.();
        realtime.subscribed[realtime.subscribed.length - 1]('SUBSCRIBED');
      }
    });
    await settle();
    expect(mocks.reads).toBe(3);
  });

  it('a change that lands while a read is in flight survives that read', async () => {
    mocks.rows = [{ target_user_id: 'villain-1' }];
    const hook = renderHook(() => usePlayerNoteMarkers('hero'));
    // The read has been sent and not yet answered.
    expect(mocks.reads).toBe(1);
    act(() => {
      playerNotesService.notifyChanged({
        userId: 'hero',
        targetUserId: 'villain-5',
        hasNote: true,
        colorLabel: 'purple',
      });
      playerNotesService.notifyChanged({
        userId: 'hero',
        targetUserId: 'villain-1',
        hasNote: false,
      });
    });
    await settle();
    expect(hook.result.current.get('villain-5')).toBe('purple');
    expect(hook.result.current.has('villain-1')).toBe(false);
  });

  it('a first read that failed is tried again by the next table, not left for the session', async () => {
    mocks.error = { message: 'offline' };
    const first = renderHook(() => usePlayerNoteMarkers('hero'));
    await waitFor(() => expect(mocks.reads).toBe(1));
    await settle();
    first.unmount();

    mocks.error = null;
    mocks.rows = [{ target_user_id: 'villain-1' }];
    const second = renderHook(() => usePlayerNoteMarkers('hero'));
    await waitFor(() => expect(second.result.current.has('villain-1')).toBe(true));
    expect(mocks.reads).toBe(2);
  });

  it('several tables on one screen share one load and one channel', async () => {
    const a = renderHook(() => usePlayerNoteMarkers('hero'));
    const b = renderHook(() => usePlayerNoteMarkers('hero'));
    await waitFor(() => expect(mocks.reads).toBe(1));
    expect(realtime.handlers).toHaveLength(2);
    expect(realtime.subscribed).toHaveLength(1);

    act(() => {
      playerNotesService.notifyChanged({
        userId: 'hero',
        targetUserId: 'villain-7',
        hasNote: true,
        colorLabel: 'red',
      });
    });
    expect(a.result.current.get('villain-7')).toBe('red');
    expect(b.result.current.get('villain-7')).toBe('red');

    vi.useFakeTimers();
    a.unmount();
    act(() => {
      vi.advanceTimersByTime(NOTE_FEED_LINGER_MS * 2);
    });
    // A table is still reading: the feed does not close under it.
    expect(realtime.released).toEqual([]);
    b.unmount();
    act(() => {
      vi.advanceTimersByTime(NOTE_FEED_LINGER_MS);
    });
    expect(realtime.released).toEqual(['player-notes:hero']);
  });
});
