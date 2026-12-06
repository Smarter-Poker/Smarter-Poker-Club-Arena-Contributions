import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  insert: vi.fn(),
  getSession: vi.fn(),
  limit: vi.fn(),
  reportError: vi.fn(),
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: mocks.getSession,
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          order: () => ({
            limit: mocks.limit,
          }),
        }),
      }),
      insert: mocks.insert,
    }),
  },
}));

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    getOrCreateChannel: () => {
      const ch: any = {};
      ch.on = () => ch;
      ch.subscribe = () => ch;
      return ch;
    },
    removeRegisteredChannel: vi.fn(),
    emit: vi.fn(),
  },
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: mocks.reportError,
}));

import ClubChat from '../../src/components/club/ClubChat';

async function flushMicrotasks() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
}

describe('ClubChat timer cleanup, cross-club ban isolation, and stale-write guards', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.insert.mockReset();
    mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u-1' } } } });
    mocks.limit.mockResolvedValue({ data: [], error: null });
    mocks.reportError.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('clears failed-message timers on unmount', async () => {
    mocks.insert.mockResolvedValue({ error: { message: 'boom' } });
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

    const { unmount } = render(<ClubChat clubId="club-a" userId="u-1" userName="Hero" />);
    await flushMicrotasks();

    fireEvent.click(screen.getByRole('button', { name: /Club Chat/i }));
    const input = screen.getByPlaceholderText('Type A Message...');
    fireEvent.change(input, { target: { value: 'hello world' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await flushMicrotasks();

    expect(screen.getByText(/Failed To Send/i)).toBeInTheDocument();
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    const clearsBefore = clearTimeoutSpy.mock.calls.length;
    unmount();

    expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThan(clearsBefore);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resets isBannedFromChat and clears failed timers when switching clubs', async () => {
    mocks.insert.mockResolvedValue({ error: { code: '42501', message: 'silenced' } });

    const { rerender } = render(<ClubChat clubId="club-a" userId="u-1" userName="Hero" />);
    await flushMicrotasks();

    fireEvent.click(screen.getByRole('button', { name: /Club Chat/i }));
    fireEvent.change(screen.getByPlaceholderText('Type A Message...'), {
      target: { value: 'banned msg' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await flushMicrotasks();

    expect(screen.getByPlaceholderText('You Cannot Post In This Club Chat')).toBeDisabled();
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    // Switch to club-b: ban state and pending failure timers must reset.
    rerender(<ClubChat clubId="club-b" userId="u-1" userName="Hero" />);
    await flushMicrotasks();

    expect(vi.getTimerCount()).toBe(0);
    const clubBInput = screen.getByPlaceholderText('Type A Message...');
    expect(clubBInput).toBeEnabled();
    expect(screen.queryByText(/Failed To Send/i)).toBeNull();
  });

  it('ignores a stale Club A send rejection that settles after switching to Club B', async () => {
    let resolveClubAInsert!: (res: { error: { code: string; message: string } }) => void;
    mocks.insert.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveClubAInsert = resolve;
        })
    );

    const { rerender } = render(<ClubChat clubId="club-a" userId="u-1" userName="Hero" />);
    await flushMicrotasks();

    fireEvent.click(screen.getByRole('button', { name: /Club Chat/i }));
    fireEvent.change(screen.getByPlaceholderText('Type A Message...'), {
      target: { value: 'slow club a message' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    // Switch to club-b BEFORE Club A's insert finishes.
    rerender(<ClubChat clubId="club-b" userId="u-1" userName="Hero" />);
    await flushMicrotasks();

    // Now Club A's insert returns a 42501 ban error.
    resolveClubAInsert({ error: { code: '42501', message: 'silenced in club A' } });
    await flushMicrotasks();

    // Club B must remain unbanned, with no leaked failed timer or Club A message.
    expect(screen.getByPlaceholderText('Type A Message...')).toBeEnabled();
    expect(screen.queryByText(/slow club a message/i)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});
