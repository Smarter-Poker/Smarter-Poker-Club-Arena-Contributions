/**
 * A "LAST PLAYED" STAMP COSTS THE SEATS NOTHING (2026-12-02)
 *
 * Stamping `player_notes.last_seen_at` is an UPDATE of the viewer's own row,
 * so the realtime leg of the note feed hears it. It carries the colour the
 * seat already shows: the feed must hand its readers the SAME map (no
 * re-render of any table) and must not read the noted set again. A table of
 * noted opponents would otherwise pay one read per stamp.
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
  __closePlayerNoteFeedsForTests,
  usePlayerNoteMarkers,
} from '../../src/hooks/usePlayerNoteMarkers';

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

describe('the realtime echo of a last-seen stamp', () => {
  it('publishes nothing and reads nothing when the colour is unchanged', async () => {
    mocks.rows = [
      { target_user_id: 'villain-1', color_label: 'red' },
      { target_user_id: 'villain-2' },
    ];
    const renders: Array<ReadonlyMap<string, string>> = [];
    const hook = renderHook(() => {
      const noted = usePlayerNoteMarkers('hero');
      renders.push(noted);
      return noted;
    });
    await waitFor(() => expect(hook.result.current.get('villain-1')).toBe('red'));
    await act(async () => {
      realtime.subscribed[0]('SUBSCRIBED');
    });
    await settle();
    expect(mocks.reads).toBe(1);
    const before = hook.result.current;
    const rendersBefore = renders.length;
    // The feed holds two channels since 2026-12-03 (the player's notes, and
    // the ids-only removals of notes deleted on another device). What this
    // pins is unchanged: a stamp's echo opens no channel.
    const channelsBefore = realtime.channels;
    expect(channelsBefore).toBe(2);

    // The UPDATE events a stamp of each opponent produces: the full new row,
    // colour as it was, last_seen_at moved.
    act(() => {
      realtime.handlers[1]({
        eventType: 'UPDATE',
        new: {
          user_id: 'hero',
          target_user_id: 'villain-1',
          color_label: 'red',
          last_seen_at: '2026-12-02T18:00:00.000Z',
        },
      });
      realtime.handlers[1]({
        eventType: 'UPDATE',
        new: {
          user_id: 'hero',
          target_user_id: 'villain-2',
          color_label: 'none',
          last_seen_at: '2026-12-02T18:00:00.000Z',
        },
      });
    });
    await settle();

    expect(hook.result.current).toBe(before);
    expect(renders.length).toBe(rendersBefore);
    expect(mocks.reads).toBe(1);
    expect(realtime.channels).toBe(channelsBefore);
  });
});
