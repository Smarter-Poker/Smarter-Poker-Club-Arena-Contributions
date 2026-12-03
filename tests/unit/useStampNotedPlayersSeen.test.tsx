/**
 * LAST PLAYED AGAINST: THE STAMP (2026-12-02)
 *
 * While the viewer holds a seat, each seated opponent the viewer has a note
 * on gets that note's `last_seen_at` stamped:
 *  - once, however many renders or engine frames follow;
 *  - never while the viewer is only watching, never at an anonymous table
 *    (the table hands the hook an empty noted map), never for the viewer's
 *    own id, never for a guest;
 *  - at most once per opponent per ten minutes, across every table on screen;
 *  - a refused write is reported once, never thrown, and tried again after
 *    the window.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  stamp: vi.fn<(viewer: string, target: string, iso: string) => Promise<void>>(),
  report: vi.fn(),
}));

vi.mock('../../src/services/playerNoteLastSeen', () => ({
  stampNotedPlayerSeen: mocks.stamp,
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: mocks.report }));

import {
  NOTED_PLAYER_SEEN_THROTTLE_MS,
  __resetNotedPlayerSeenForTests,
  useStampNotedPlayersSeen,
} from '../../src/hooks/useStampNotedPlayersSeen';

type Seat = { id?: string | null; isHero?: boolean } | null;
interface Props {
  viewer: string | null;
  seated: boolean;
  seats: Seat[];
  noted: ReadonlyMap<string, string>;
}

const noted = (...ids: string[]) => new Map(ids.map((id) => [id, 'none']));
const table = (...ids: Array<string | null>): Seat[] => ids.map((id) => (id ? { id } : null));
const mount = (initial: Props) =>
  renderHook(
    (props: Props) =>
      useStampNotedPlayersSeen(props.viewer, props.seated, props.seats, props.noted),
    { initialProps: initial }
  );
const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
};
const START = new Date(2026, 11, 2, 12).getTime();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  mocks.stamp.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  __resetNotedPlayerSeenForTests();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('useStampNotedPlayersSeen', () => {
  it('stamps a seated noted opponent once, with now, and not again on later renders', async () => {
    const props: Props = {
      viewer: 'hero',
      seated: true,
      seats: table('hero', 'villain', null, 'stranger'),
      noted: noted('villain'),
    };
    const hook = mount(props);
    await settle();
    expect(mocks.stamp).toHaveBeenCalledTimes(1);
    expect(mocks.stamp).toHaveBeenCalledWith('hero', 'villain', new Date(START).toISOString());
    // An engine frame: a new seat array and a new map with the same people.
    hook.rerender({ ...props, seats: table('hero', 'villain', null, 'stranger') });
    hook.rerender({ ...props, noted: noted('villain') });
    await settle();
    expect(mocks.stamp).toHaveBeenCalledTimes(1);
  });

  it('stamps every seated noted opponent, whoever they are, and nobody without a note', async () => {
    mount({
      viewer: 'hero',
      seated: true,
      seats: table('zed', 'hero', 'amy', 'stranger'),
      noted: noted('amy', 'zed', 'not-at-this-table'),
    });
    await settle();
    expect(mocks.stamp.mock.calls.map((call) => call[1])).toEqual(['amy', 'zed']);
  });

  it('does not stamp while the viewer is only watching, and does once the viewer sits', async () => {
    const props: Props = {
      viewer: 'hero',
      seated: false,
      seats: table('villain', 'other'),
      noted: noted('villain'),
    };
    const hook = mount(props);
    await settle();
    expect(mocks.stamp).not.toHaveBeenCalled();
    hook.rerender({ ...props, seated: true, seats: table('villain', 'other', 'hero') });
    await settle();
    expect(mocks.stamp).toHaveBeenCalledTimes(1);
  });

  it('does not stamp at an anonymous table, where the table passes an empty noted map', async () => {
    mount({ viewer: 'hero', seated: true, seats: table('hero', 'villain'), noted: new Map() });
    await settle();
    expect(mocks.stamp).not.toHaveBeenCalled();
  });

  it("never stamps the viewer's own id, a signed-out viewer or a guest", async () => {
    mount({ viewer: 'hero', seated: true, seats: table('hero'), noted: noted('hero') });
    mount({ viewer: null, seated: true, seats: table('villain'), noted: noted('villain') });
    mount({ viewer: 'guest', seated: true, seats: table('villain'), noted: noted('villain') });
    await settle();
    expect(mocks.stamp).not.toHaveBeenCalled();
  });

  it('is throttled to one write per opponent per ten minutes, across tables, and stamps again after', async () => {
    const props: Props = {
      viewer: 'hero',
      seated: true,
      seats: table('hero', 'villain'),
      noted: noted('villain'),
    };
    const first = mount(props);
    await settle();
    expect(mocks.stamp).toHaveBeenCalledTimes(1);

    // A second table on the same screen, and a table move, inside the window.
    mount(props);
    first.unmount();
    vi.setSystemTime(START + NOTED_PLAYER_SEEN_THROTTLE_MS - 1000);
    mount(props);
    await settle();
    expect(mocks.stamp).toHaveBeenCalledTimes(1);

    // The opponent leaves and returns after the window.
    cleanup();
    vi.setSystemTime(START + NOTED_PLAYER_SEEN_THROTTLE_MS + 1000);
    mount(props);
    await settle();
    expect(mocks.stamp).toHaveBeenCalledTimes(2);
    expect(mocks.stamp).toHaveBeenLastCalledWith(
      'hero',
      'villain',
      new Date(START + NOTED_PLAYER_SEEN_THROTTLE_MS + 1000).toISOString()
    );
  });

  it('refreshes the stamp once per window while the same opponent stays seated', async () => {
    mount({
      viewer: 'hero',
      seated: true,
      seats: table('hero', 'villain'),
      noted: noted('villain'),
    });
    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTED_PLAYER_SEEN_THROTTLE_MS - 1000);
    });
    expect(mocks.stamp).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(mocks.stamp).toHaveBeenCalledTimes(2);
  });

  it('a refused write is reported once, never thrown, and tried again after the window', async () => {
    mocks.stamp.mockRejectedValue({ message: 'refused' });
    const props: Props = {
      viewer: 'hero',
      seated: true,
      seats: table('hero', 'villain'),
      noted: noted('villain'),
    };
    expect(() => mount(props)).not.toThrow();
    await settle();
    expect(mocks.stamp).toHaveBeenCalledTimes(1);
    expect(mocks.report).toHaveBeenCalledTimes(1);
    expect(mocks.report).toHaveBeenCalledWith(
      { message: 'refused' },
      'useStampNotedPlayersSeen.stamp'
    );

    // Inside the window nothing is retried; after it the write is tried again
    // and a second refusal for the same opponent is not reported again.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTED_PLAYER_SEEN_THROTTLE_MS - 1000);
    });
    expect(mocks.stamp).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(mocks.stamp).toHaveBeenCalledTimes(2);
    expect(mocks.report).toHaveBeenCalledTimes(1);

    // A write that throws before it returns a promise is contained the same way.
    mocks.stamp.mockImplementation(() => {
      throw new Error('offline');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTED_PLAYER_SEEN_THROTTLE_MS);
    });
    expect(mocks.stamp).toHaveBeenCalledTimes(3);
  });
});
