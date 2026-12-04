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
 *  - the rejoin is asked for at once (not at the monitor's next 30 s look),
 *    backs off on repeated failure and waits while the tab is hidden;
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
  /* The removals leg (2026-12-03) rides its own channel, so everything above
     still counts the notes channel alone and the cases written before it
     read exactly as they did. */
  removals: {
    handlers: [] as Array<(payload: any) => void>,
    events: [] as string[],
    tables: [] as string[],
    filters: [] as string[],
    released: [] as string[],
    subscribed: [] as Array<(status: string, error?: Error) => void>,
    channels: 0,
  },
}));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    getOrCreateChannel: (key: string) => {
      const removals = key.startsWith('player-note-removals:');
      if (removals) realtime.removals.channels += 1;
      else realtime.channels += 1;
      return {
        __removals: removals,
        on: (
          _type: string,
          filter: { event?: string; table?: string; filter?: string },
          handler: (payload: any) => void
        ) => {
          if (removals) {
            realtime.removals.events.push(String(filter?.event));
            realtime.removals.tables.push(String(filter?.table));
            realtime.removals.filters.push(String(filter?.filter));
            realtime.removals.handlers.push(handler);
            return;
          }
          realtime.events.push(String(filter?.event));
          realtime.handlers.push(handler);
        },
      };
    },
    removeRegisteredChannel: (key: string) => {
      if (key.startsWith('player-note-removals:')) realtime.removals.released.push(key);
      else realtime.released.push(key);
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
  subscribeRealtime: (
    channel: { __removals?: boolean },
    callback: (status: string, error?: Error) => void
  ) => {
    if (channel?.__removals) realtime.removals.subscribed.push(callback);
    else realtime.subscribed.push(callback);
    return Promise.resolve();
  },
}));
vi.mock('../../src/utils/retryAsync', () => ({
  retryAsync: <T,>(fn: () => Promise<T>) => fn(),
}));

import {
  NOTE_FEED_LINGER_MS,
  __closePlayerNoteFeedsForTests,
  NOTE_DELETE_ECHO_MS,
  usePlayerNoteFeed,
  usePlayerNoteMarkers,
} from '../../src/hooks/usePlayerNoteMarkers';
import { useHasAnyPlayerNote } from '../../src/hooks/useHasAnyPlayerNote';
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
  vi.restoreAllMocks();
  mocks.rows = [];
  mocks.error = null;
  mocks.reads = 0;
  realtime.handlers = [];
  realtime.events = [];
  realtime.released = [];
  realtime.subscribed = [];
  realtime.channels = 0;
  realtime.factories.clear();
  realtime.removals.handlers = [];
  realtime.removals.events = [];
  realtime.removals.tables = [];
  realtime.removals.filters = [];
  realtime.removals.released = [];
  realtime.removals.subscribed = [];
  realtime.removals.channels = 0;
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

  /* THE ECHO OF A DELETED NOTE (2026-12-03). The table stamps last_seen_at on
     the row; that update's realtime echo can land after the player deleted
     the note here, and used to paint the post-it back until a reload. */
  it('a realtime echo for a note just deleted on this device does not bring the post-it back', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    mocks.rows = [{ target_user_id: 'villain-4', color_label: 'red' }];
    const hook = renderHook(() => usePlayerNoteMarkers('hero'));
    await waitFor(() => expect(hook.result.current.get('villain-4')).toBe('red'));

    act(() => {
      playerNotesService.notifyChanged({
        userId: 'hero',
        targetUserId: 'villain-4',
        hasNote: false,
      });
    });
    expect(hook.result.current.has('villain-4')).toBe(false);
    act(() => {
      realtime.handlers[1]({
        new: { user_id: 'hero', target_user_id: 'villain-4', color_label: 'red' },
      });
    });
    expect(hook.result.current.has('villain-4')).toBe(false);

    // Saving a note on them again from this device is believed at once.
    act(() => {
      playerNotesService.notifyChanged({
        userId: 'hero',
        targetUserId: 'villain-4',
        hasNote: true,
        colorLabel: 'blue',
      });
    });
    expect(hook.result.current.get('villain-4')).toBe('blue');

    // And after the window, a row for a deleted note is another device writing it.
    act(() => {
      playerNotesService.notifyChanged({
        userId: 'hero',
        targetUserId: 'villain-4',
        hasNote: false,
      });
    });
    vi.setSystemTime(Date.now() + NOTE_DELETE_ECHO_MS + 1);
    act(() => {
      realtime.handlers[1]({
        new: { user_id: 'hero', target_user_id: 'villain-4', color_label: 'green' },
      });
    });
    expect(hook.result.current.get('villain-4')).toBe('green');
  });

  /* THE LIVE FEED USED TO DIE SILENTLY (2026-12-02). subscribeRealtime
     retires a binding on CHANNEL_ERROR / TIMED_OUT and leaves the replacement
     to its owner; this owner handled SUBSCRIBED only. */
  it.each(['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'])(
    'after %s the feed binds a fresh channel at once, without the health monitor, and re-reads once on the rejoin',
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
      // A note written elsewhere while the channel was down.
      mocks.rows = [{ target_user_id: 'villain-1' }, { target_user_id: 'villain-2' }];
      // The failure itself reads nothing, and the owner has already asked for
      // the replacement: nobody waited for the monitor's next look.
      expect(mocks.reads).toBe(1);
      expect(realtime.channels).toBe(2);
      expect(realtime.released).toEqual(['player-notes:hero']);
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
    });
    expect(realtime.subscribed).toHaveLength(2);
    await act(async () => {
      realtime.subscribed[1]('SUBSCRIBED');
    });
    await waitFor(() => expect(mocks.reads).toBe(2));
  });

  /* THE REJOIN IS PROMPT (2026-12-02, round two). Recovery used to wait for
     the MasterBus health monitor, which looks every 30 seconds. */
  describe('recovery timing', () => {
    const fail = async (status = 'CHANNEL_ERROR') => {
      await act(async () => {
        realtime.subscribed[realtime.subscribed.length - 1](status, new Error('refused'));
      });
    };
    const open = async () => {
      renderHook(() => usePlayerNoteMarkers('hero'));
      await waitFor(() => expect(mocks.reads).toBe(1));
      await act(async () => {
        realtime.subscribed[0]('SUBSCRIBED');
      });
      vi.useFakeTimers();
      vi.spyOn(Math, 'random').mockReturnValue(1);
    };

    it('the first rejoin needs no timer; repeated failure backs off 1 s, 2 s, 4 s and is capped at 30 s', async () => {
      await open();
      await fail();
      // First loss: the replacement is bound with no time passing at all.
      expect(realtime.subscribed).toHaveLength(2);

      // Each later failure waits the shared backoff (jitter pinned to its top).
      const waits = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000];
      let attempts = 2;
      for (const wait of waits) {
        await fail();
        expect(realtime.subscribed).toHaveLength(attempts);
        // Never sooner than half the step (the fixed half of the jitter) ...
        await act(async () => {
          vi.advanceTimersByTime(wait / 2 - 1);
        });
        expect(realtime.subscribed).toHaveLength(attempts);
        // ... and never later than the whole step.
        await act(async () => {
          vi.advanceTimersByTime(wait / 2 + 1);
        });
        attempts += 1;
        expect(realtime.subscribed).toHaveLength(attempts);
      }
      // Eight failures, eight rejoin attempts, and not one read of the set.
      expect(mocks.reads).toBe(1);

      // The rejoin lands: one read. The next loss starts from "at once" again.
      await act(async () => {
        realtime.subscribed[realtime.subscribed.length - 1]('SUBSCRIBED');
      });
      await settle();
      expect(mocks.reads).toBe(2);
      await fail();
      expect(realtime.subscribed).toHaveLength(attempts + 1);
    });

    it('one failure reported twice asks for one rejoin', async () => {
      await open();
      await act(async () => {
        realtime.subscribed[0]('CHANNEL_ERROR');
        realtime.subscribed[0]('CLOSED');
      });
      expect(realtime.subscribed).toHaveLength(2);
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(realtime.subscribed).toHaveLength(2);
    });

    it('the monitor and the owner asking together bind one channel, and a waiting rejoin absorbs the monitor', async () => {
      await open();
      // The monitor evicts and calls the factory in the same turn the owner
      // hears of the loss: one replacement, not two.
      await act(async () => {
        realtime.subscribed[0]('CLOSED');
        realtime.factories.get('player-notes:hero')?.();
      });
      expect(realtime.subscribed).toHaveLength(2);

      // A second failure is waiting out its backoff when the monitor looks.
      await fail();
      await act(async () => {
        realtime.factories.get('player-notes:hero')?.();
        realtime.factories.get('player-notes:hero')?.();
      });
      expect(realtime.subscribed).toHaveLength(2);
      await act(async () => {
        vi.advanceTimersByTime(1_000);
      });
      expect(realtime.subscribed).toHaveLength(3);
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(realtime.subscribed).toHaveLength(3);
    });

    it('a hidden tab does not rejoin on its own; the monitor recovers it when it looks', async () => {
      await open();
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      await fail();
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(realtime.subscribed).toHaveLength(1);

      visibility.mockReturnValue('visible');
      await act(async () => {
        realtime.factories.get('player-notes:hero')?.();
      });
      expect(realtime.subscribed).toHaveLength(2);
      await act(async () => {
        realtime.subscribed[1]('SUBSCRIBED');
      });
      await settle();
      expect(mocks.reads).toBe(2);
    });

    it('a feed that closed before the rejoin ran binds nothing', async () => {
      await open();
      act(() => {
        realtime.subscribed[0]('CHANNEL_ERROR');
        __closePlayerNoteFeedsForTests();
      });
      await settle();
      expect(realtime.subscribed).toHaveLength(1);
    });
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
  /* A NOTE DELETED ON ANOTHER DEVICE (2026-12-03). The database writes an
     ids-only row to player_note_removals; the feed hears it on a second
     channel of its own and takes the post-it off the seat. */
  describe('a note deleted on another device', () => {
    const T0 = Date.parse('2026-12-03T12:00:00Z');
    const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();

    it('subscribes to its own removal rows on a second channel, inserts and updates only', async () => {
      renderHook(() => usePlayerNoteMarkers('hero'));
      await waitFor(() => expect(mocks.reads).toBe(1));
      expect(realtime.channels).toBe(1);
      expect(realtime.removals.channels).toBe(1);
      expect(realtime.removals.events).toEqual(['INSERT', 'UPDATE']);
      expect(new Set(realtime.removals.tables)).toEqual(new Set(['player_note_removals']));
      expect(new Set(realtime.removals.filters)).toEqual(new Set(['user_id=eq.hero']));
      // The notes channel still carries the notes bindings and nothing else.
      expect(realtime.events).toEqual(['INSERT', 'UPDATE']);
    });

    it('a removal takes the post-it off and forgets the cached text, without a read', async () => {
      mocks.rows = [{ target_user_id: 'villain-1', color_label: 'red' }];
      const invalidate = vi.spyOn(playerNotesService, 'invalidate');
      const hook = renderHook(() => usePlayerNoteMarkers('hero'));
      await waitFor(() => expect(hook.result.current.get('villain-1')).toBe('red'));

      act(() => {
        realtime.removals.handlers[0]({
          eventType: 'INSERT',
          new: { user_id: 'hero', target_user_id: 'villain-1', removed_at: at(10) },
        });
      });
      expect(hook.result.current.has('villain-1')).toBe(false);
      expect(invalidate).toHaveBeenCalledWith('hero', 'villain-1');
      expect(mocks.reads).toBe(1);
    });

    it('a second removal of the same opponent arrives as an update and is heard too', async () => {
      mocks.rows = [{ target_user_id: 'villain-1', color_label: 'red' }];
      const hook = renderHook(() => usePlayerNoteMarkers('hero'));
      await waitFor(() => expect(hook.result.current.has('villain-1')).toBe(true));
      act(() => {
        realtime.removals.handlers[1]({
          eventType: 'UPDATE',
          new: { user_id: 'hero', target_user_id: 'villain-1', removed_at: at(10) },
        });
      });
      expect(hook.result.current.has('villain-1')).toBe(false);
    });

    it('a note written again after the removal puts the post-it back', async () => {
      mocks.rows = [{ target_user_id: 'villain-1', color_label: 'red' }];
      const hook = renderHook(() => usePlayerNoteMarkers('hero'));
      await waitFor(() => expect(hook.result.current.has('villain-1')).toBe(true));
      act(() => {
        realtime.removals.handlers[0]({
          new: { user_id: 'hero', target_user_id: 'villain-1', removed_at: at(10) },
        });
      });
      expect(hook.result.current.has('villain-1')).toBe(false);
      act(() => {
        realtime.handlers[0]({
          new: {
            user_id: 'hero',
            target_user_id: 'villain-1',
            color_label: 'green',
            created_at: at(20),
          },
        });
      });
      expect(hook.result.current.get('villain-1')).toBe('green');
    });

    it('a removal that arrives after the note that replaced it does not take the new note off', async () => {
      const hook = renderHook(() => usePlayerNoteMarkers('hero'));
      await waitFor(() => expect(mocks.reads).toBe(1));
      // The re-created note (created at +20 s) is heard first ...
      act(() => {
        realtime.handlers[0]({
          new: {
            user_id: 'hero',
            target_user_id: 'villain-1',
            color_label: 'green',
            created_at: at(20),
          },
        });
      });
      // ... and then the removal of the note it replaced (removed at +10 s).
      act(() => {
        realtime.removals.handlers[0]({
          new: { user_id: 'hero', target_user_id: 'villain-1', removed_at: at(10) },
        });
      });
      expect(hook.result.current.get('villain-1')).toBe('green');
      // A removal that is newer than that note does take it off.
      act(() => {
        realtime.removals.handlers[1]({
          new: { user_id: 'hero', target_user_id: 'villain-1', removed_at: at(30) },
        });
      });
      expect(hook.result.current.has('villain-1')).toBe(false);
    });

    it('a late echo of the removed row (a stamp from before the removal) does not bring it back', async () => {
      mocks.rows = [{ target_user_id: 'villain-1', color_label: 'red' }];
      const hook = renderHook(() => usePlayerNoteMarkers('hero'));
      await waitFor(() => expect(hook.result.current.has('villain-1')).toBe(true));
      act(() => {
        realtime.removals.handlers[0]({
          new: { user_id: 'hero', target_user_id: 'villain-1', removed_at: at(10) },
        });
        realtime.handlers[1]({
          new: {
            user_id: 'hero',
            target_user_id: 'villain-1',
            color_label: 'red',
            created_at: at(-3600),
          },
        });
      });
      expect(hook.result.current.has('villain-1')).toBe(false);
    });

    it('a removal for an opponent with no post-it changes nothing and reads nothing', async () => {
      mocks.rows = [{ target_user_id: 'villain-1', color_label: 'red' }];
      const hook = renderHook(() => usePlayerNoteMarkers('hero'));
      await waitFor(() => expect(hook.result.current.has('villain-1')).toBe(true));
      const before = hook.result.current;
      act(() => {
        realtime.removals.handlers[0]({
          new: { user_id: 'hero', target_user_id: 'stranger', removed_at: at(10) },
        });
        realtime.removals.handlers[0]({ new: { user_id: 'hero' } });
        realtime.removals.handlers[0]({});
      });
      expect(hook.result.current).toBe(before);
      expect(mocks.reads).toBe(1);
    });

    it("the echo of this device's own delete does not undo a note saved again straight after", async () => {
      mocks.rows = [{ target_user_id: 'villain-1', color_label: 'red' }];
      const hook = renderHook(() => usePlayerNoteMarkers('hero'));
      await waitFor(() => expect(hook.result.current.has('villain-1')).toBe(true));
      act(() => {
        playerNotesService.notifyChanged({
          userId: 'hero',
          targetUserId: 'villain-1',
          hasNote: false,
        });
        playerNotesService.notifyChanged({
          userId: 'hero',
          targetUserId: 'villain-1',
          hasNote: true,
          colorLabel: 'blue',
        });
      });
      // The removal row written by the delete above comes back to this device.
      act(() => {
        realtime.removals.handlers[0]({
          new: { user_id: 'hero', target_user_id: 'villain-1', removed_at: at(1) },
        });
      });
      expect(hook.result.current.get('villain-1')).toBe('blue');
      // Only that one echo is dropped: the next removal is another device's.
      act(() => {
        realtime.removals.handlers[0]({
          new: { user_id: 'hero', target_user_id: 'villain-1', removed_at: at(60) },
        });
      });
      expect(hook.result.current.has('villain-1')).toBe(false);
    });

    /* THE TABLE IS NOT THERE YET. The client ships with the migration but may
       be served before it is installed, and a publication can lose a table.
       Whatever the removals channel does, the notes channel is untouched:
       no rejoin, no extra read, one quiet report, and notes still arrive. */
    it('a removals channel that is refused leaves the notes channel alone', async () => {
      const { reportError } = await import('../../src/utils/errorReporter');
      const hook = renderHook(() => usePlayerNoteMarkers('hero'));
      await waitFor(() => expect(mocks.reads).toBe(1));
      await act(async () => {
        realtime.subscribed[0]('SUBSCRIBED');
      });
      const refusal = new Error(
        'Unable to subscribe to changes with given parameters. Please check Realtime is enabled for the given connect parameters: [schema: public, table: player_note_removals]'
      );
      await act(async () => {
        realtime.removals.subscribed[0]('CHANNEL_ERROR', refusal);
        realtime.removals.subscribed[0]('CLOSED');
        realtime.removals.subscribed[0]('TIMED_OUT');
      });
      await settle();
      // No new notes channel, no new removals channel, no read.
      expect(realtime.channels).toBe(1);
      expect(realtime.subscribed).toHaveLength(1);
      expect(realtime.removals.channels).toBe(1);
      expect(mocks.reads).toBe(1);
      // Let go at once (a dead channel in the registry is announced as a lost
      // connection), and reported once however many statuses followed.
      expect(realtime.removals.released).toEqual(['player-note-removals:hero']);
      expect(realtime.released).toEqual([]);
      const reports = vi
        .mocked(reportError)
        .mock.calls.filter(([, source]) =>
          String(source).startsWith('usePlayerNoteMarkers.removals')
        );
      expect(reports).toHaveLength(1);
      expect(reports[0][0]).toBe(refusal);

      // Notes written on another device still arrive.
      act(() => {
        realtime.handlers[0]({
          new: { user_id: 'hero', target_user_id: 'villain-9', color_label: 'blue' },
        });
      });
      expect(hook.result.current.get('villain-9')).toBe('blue');
    });

    it('a socket loss seen on the removals channel is left to the notes channel to report and recover', async () => {
      const { reportError } = await import('../../src/utils/errorReporter');
      renderHook(() => usePlayerNoteMarkers('hero'));
      await waitFor(() => expect(mocks.reads).toBe(1));
      await act(async () => {
        realtime.subscribed[0]('SUBSCRIBED');
      });
      vi.mocked(reportError).mockClear();
      await act(async () => {
        // A bare CHANNEL_ERROR is the shared socket dropping.
        realtime.removals.subscribed[0]('CHANNEL_ERROR');
      });
      await settle();
      expect(realtime.channels).toBe(1);
      expect(reportError).not.toHaveBeenCalled();
      expect(mocks.reads).toBe(1);

      // The notes channel's own recovery opens BOTH channels again.
      await act(async () => {
        realtime.subscribed[0]('CHANNEL_ERROR');
        realtime.factories.get('player-notes:hero')?.();
      });
      await settle();
      expect(realtime.channels).toBe(2);
      expect(realtime.removals.channels).toBe(2);
    });

    it('closing the feed lets both channels go', async () => {
      vi.useFakeTimers();
      const hook = renderHook(() => usePlayerNoteMarkers('hero'));
      await settle();
      hook.unmount();
      act(() => {
        vi.advanceTimersByTime(NOTE_FEED_LINGER_MS);
      });
      expect(realtime.released).toEqual(['player-notes:hero']);
      expect(realtime.removals.released).toEqual(['player-note-removals:hero']);
    });
  });

  /* ONE READ, NOT TWO, WHEN THE CHANNEL JOINS FIRST (2026-12-03). Production
     edge logs: about half of all reads of the set came in pairs inside two
     seconds, because SUBSCRIBED found the first read still in flight and
     queued it again. */
  describe('the first join and the first read', () => {
    it('a join that lands while the first read is in flight does not read again', async () => {
      mocks.rows = [{ target_user_id: 'villain-1', color_label: 'red' }];
      const hook = renderHook(() => usePlayerNoteMarkers('hero'));
      // Sent, not yet answered.
      expect(mocks.reads).toBe(1);
      act(() => {
        realtime.subscribed[0]('SUBSCRIBED');
      });
      await settle();
      expect(hook.result.current.get('villain-1')).toBe('red');
      expect(mocks.reads).toBe(1);
    });

    it('if that first read then fails, it is repeated once, not looped', async () => {
      mocks.error = { message: 'offline' };
      const hook = renderHook(() => usePlayerNoteMarkers('hero'));
      expect(mocks.reads).toBe(1);
      act(() => {
        realtime.subscribed[0]('SUBSCRIBED');
      });
      await settle();
      // The one repeat has been sent and has failed too: nothing loops.
      expect(mocks.reads).toBe(2);
      await settle();
      expect(mocks.reads).toBe(2);
      expect(hook.result.current.size).toBe(0);
    });

    it('a join after a first read that already failed still reads', async () => {
      mocks.error = { message: 'offline' };
      const hook = renderHook(() => usePlayerNoteMarkers('hero'));
      await settle();
      expect(mocks.reads).toBe(1);
      mocks.error = null;
      mocks.rows = [{ target_user_id: 'villain-1' }];
      await act(async () => {
        realtime.subscribed[0]('SUBSCRIBED');
      });
      await waitFor(() => expect(hook.result.current.has('villain-1')).toBe(true));
      expect(mocks.reads).toBe(2);
    });
  });
});

/* 2026-12-03: the opponent menu's first-use hint asked the database for the
   viewer's whole set of noted players on every mount, beside the shared feed
   that had already read the same rows. It answers from the feed now, which
   has to say whether it has been read: an empty set before a read is not
   "no notes". */
describe('usePlayerNoteFeed says whether the set has been read', () => {
  it('is not loaded until the read answers, then loaded with the set', async () => {
    mocks.rows = [{ target_user_id: 'villain-1', color_label: 'red' }];
    const { result } = renderHook(() => usePlayerNoteFeed('me'));
    expect(result.current).toEqual({ noted: new Map(), loaded: false });
    await settle();
    expect(result.current.loaded).toBe(true);
    expect([...result.current.noted]).toEqual([['villain-1', 'red']]);
  });

  it('is loaded with an empty set for a viewer with no notes', async () => {
    const { result } = renderHook(() => usePlayerNoteFeed('me'));
    await settle();
    expect(result.current.loaded).toBe(true);
    expect(result.current.noted.size).toBe(0);
  });

  it('stays not loaded when the read fails', async () => {
    mocks.error = { message: 'permission denied' };
    const { result } = renderHook(() => usePlayerNoteFeed('me'));
    await settle();
    expect(result.current.loaded).toBe(false);
    expect(result.current.noted.size).toBe(0);
  });

  it('shares the one feed with usePlayerNoteMarkers: one read, one channel', async () => {
    mocks.rows = [{ target_user_id: 'villain-1', color_label: 'none' }];
    const markers = renderHook(() => usePlayerNoteMarkers('me'));
    const feed = renderHook(() => usePlayerNoteFeed('me'));
    await settle();
    expect(mocks.reads).toBe(1);
    expect(realtime.channels).toBe(1);
    expect(feed.result.current.noted).toBe(markers.result.current);
    // A reader that arrives after the read is told at once, with no new read.
    const late = renderHook(() => usePlayerNoteFeed('me'));
    expect(late.result.current.loaded).toBe(true);
    expect(mocks.reads).toBe(1);
  });

  it('answers nothing for a signed-out viewer or a guest, and reads nothing', () => {
    expect(renderHook(() => usePlayerNoteFeed(null)).result.current.loaded).toBe(false);
    expect(renderHook(() => usePlayerNoteFeed('guest')).result.current.loaded).toBe(false);
    expect(mocks.reads).toBe(0);
  });

  it("never shows one account's answer to the next", async () => {
    mocks.rows = [{ target_user_id: 'villain-1', color_label: 'red' }];
    const { result, rerender } = renderHook(({ id }) => usePlayerNoteFeed(id), {
      initialProps: { id: 'me' as string | null },
    });
    await settle();
    expect(result.current.loaded).toBe(true);
    mocks.rows = [];
    rerender({ id: 'someone-else' });
    // The very render of the switch: not the previous account's set.
    expect(result.current.noted.size).toBe(0);
    await settle();
    expect(result.current).toMatchObject({ loaded: true });
    expect(result.current.noted.size).toBe(0);
    rerender({ id: null });
    expect(result.current.loaded).toBe(false);
  });
});

describe('useHasAnyPlayerNote answers from the shared feed', () => {
  it('is null until the read answers, then true with a note', async () => {
    mocks.rows = [{ target_user_id: 'villain-1', color_label: 'none' }];
    const { result } = renderHook(() => useHasAnyPlayerNote('me'));
    expect(result.current).toBeNull();
    await settle();
    expect(result.current).toBe(true);
  });

  it('is false only after a read that succeeded and found nothing', async () => {
    const { result } = renderHook(() => useHasAnyPlayerNote('me'));
    expect(result.current).toBeNull();
    await settle();
    expect(result.current).toBe(false);
  });

  it('stays null when the read fails: unknown is never "no notes"', async () => {
    mocks.error = { message: 'permission denied' };
    const { result } = renderHook(() => useHasAnyPlayerNote('me'));
    await settle();
    expect(result.current).toBeNull();
  });

  it('makes no read of its own beside the seat markers, on any number of mounts', async () => {
    renderHook(() => usePlayerNoteMarkers('me'));
    await settle();
    expect(mocks.reads).toBe(1);
    for (let i = 0; i < 3; i += 1) {
      const menu = renderHook(() => useHasAnyPlayerNote('me'));
      expect(menu.result.current).toBe(false); // already known: no wait, no read
      menu.unmount();
    }
    await settle();
    expect(mocks.reads).toBe(1);
  });

  it('turns true the moment a note is saved on this device, without a read', async () => {
    const { result } = renderHook(() => useHasAnyPlayerNote('me'));
    await settle();
    expect(result.current).toBe(false);
    act(() => {
      playerNotesService.notifyChanged({
        userId: 'me',
        targetUserId: 'villain-9',
        hasNote: true,
        colorLabel: 'blue',
      });
    });
    expect(result.current).toBe(true);
    expect(mocks.reads).toBe(1);
  });

  it('is null for no viewer and asks for nothing', () => {
    expect(renderHook(() => useHasAnyPlayerNote(null)).result.current).toBeNull();
    expect(mocks.reads).toBe(0);
  });
});
