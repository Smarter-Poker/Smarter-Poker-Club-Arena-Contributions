import { expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({
  club: vi.fn(),
  status: vi.fn(),
  unClub: vi.fn(),
  unStatus: vi.fn(),
  event: (_event: any) => undefined as void,
  connection: (_status: string) => undefined as void,
}));
vi.mock('../../src/services/RealtimeChannelService', () => ({
  realtimeChannelService: { subscribeToClub: state.club },
}));
vi.mock('../../src/services/EngineStateClient', () => ({
  engineChannelClient: { onStatusChange: state.status },
}));
import {
  LIGHTNING_OPERATOR_ROUTINE_KINDS,
  LIGHTNING_OPERATOR_ROUTINE_WINDOW_MS,
  watchLightningOperator,
} from '../../src/lightning/lightningOperatorEvents';
it('uses the retained club scope, wakes only the chosen cluster and reconnects, then releases both listeners', () => {
  state.club.mockImplementation((_club, _user, _info, callbacks) => {
    state.event = callbacks.onEvent;
    return state.unClub;
  });
  state.status.mockImplementation((callback) => {
    state.connection = callback;
    return state.unStatus;
  });
  const changed = vi.fn();
  const stop = watchLightningOperator('club-a', 'cluster-a', changed);
  expect(state.club.mock.calls[0][0]).toBe('club-a');
  state.event({ type: 'lightning_operator_changed', clusterId: 'cluster-b' });
  state.event({ type: 'other', clusterId: 'cluster-a' });
  state.connection('disconnected');
  expect(changed).not.toHaveBeenCalled();
  state.event({ type: 'lightning_operator_changed', clusterId: 'cluster-a' });
  state.event({ type: 'lightning_operator_resync' });
  state.connection('connected');
  expect(changed).toHaveBeenCalledTimes(3);
  stop();
  expect(state.unClub).toHaveBeenCalledOnce();
  expect(state.unStatus).toHaveBeenCalledOnce();
});

function watch(cluster: string | null = 'cluster-a') {
  state.club.mockImplementation((_club, _user, _info, callbacks) => {
    state.event = callbacks.onEvent;
    return state.unClub;
  });
  state.status.mockImplementation((callback) => {
    state.connection = callback;
    return state.unStatus;
  });
  const changed = vi.fn();
  const stop = watchLightningOperator('club-a', cluster, changed);
  const routine = (kind: string, clusterId = 'cluster-a') =>
    state.event({ type: 'lightning_operator_changed', clusterId, kind });
  return { changed, stop, routine };
}

it('twenty routine hand events in one burst cost two snapshot reads, the first of them at once', () => {
  vi.useFakeTimers();
  try {
    const { changed, stop, routine } = watch();
    const kinds = [...LIGHTNING_OPERATOR_ROUTINE_KINDS];
    for (let i = 0; i < 20; i++) routine(kinds[i % kinds.length]);
    // The first is never held.
    expect(changed).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(LIGHTNING_OPERATOR_ROUTINE_WINDOW_MS);
    // One read answers the other nineteen.
    expect(changed).toHaveBeenCalledTimes(2);
    // Nothing was waiting, so a quiet game costs nothing more.
    vi.advanceTimersByTime(10 * LIGHTNING_OPERATOR_ROUTINE_WINDOW_MS);
    expect(changed).toHaveBeenCalledTimes(2);
    // After the quiet, the next routine event is immediate again.
    routine('hand_settled');
    expect(changed).toHaveBeenCalledTimes(3);
    stop();
  } finally {
    vi.useRealTimers();
  }
});

it('a steady stream of routine events reads at most once per window and never starves', () => {
  vi.useFakeTimers();
  try {
    const { changed, stop, routine } = watch();
    for (let ms = 0; ms < 10 * LIGHTNING_OPERATOR_ROUTINE_WINDOW_MS; ms += 100) {
      routine('fast_fold');
      vi.advanceTimersByTime(100);
    }
    // 100 events over ten windows: the immediate one plus one per window.
    expect(changed.mock.calls.length).toBeGreaterThanOrEqual(10);
    expect(changed.mock.calls.length).toBeLessThanOrEqual(11);
    stop();
  } finally {
    vi.useRealTimers();
  }
});

it('an operator control, a resync, a reconnect and an unlisted kind are never held, and answer what was waiting', () => {
  vi.useFakeTimers();
  try {
    const { changed, stop, routine } = watch();
    routine('hand_created');
    routine('fast_fold'); // waiting
    expect(changed).toHaveBeenCalledTimes(1);
    for (const kind of [
      'operator_pause',
      'lightning_pending_off',
      'pool_player_joined',
      'pool_player_left',
      'lightning_top_up_completed',
      'a_kind_added_next_year',
    ]) {
      routine(kind);
    }
    expect(changed).toHaveBeenCalledTimes(7);
    state.event({ type: 'lightning_operator_changed', clusterId: 'cluster-a' }); // no kind at all
    state.event({ type: 'lightning_operator_resync' });
    state.connection('connected');
    expect(changed).toHaveBeenCalledTimes(10);
    // The immediate reads answered the waiting fold: no trailing read follows.
    vi.advanceTimersByTime(5 * LIGHTNING_OPERATOR_ROUTINE_WINDOW_MS);
    expect(changed).toHaveBeenCalledTimes(10);
    stop();
  } finally {
    vi.useRealTimers();
  }
});

it('another game does not wake or hold this one, and a stopped watcher never reads', () => {
  vi.useFakeTimers();
  try {
    const { changed, stop, routine } = watch();
    routine('hand_settled', 'cluster-b');
    expect(changed).not.toHaveBeenCalled();
    routine('hand_settled');
    routine('hand_settled');
    expect(changed).toHaveBeenCalledTimes(1);
    stop();
    vi.advanceTimersByTime(5 * LIGHTNING_OPERATOR_ROUTINE_WINDOW_MS);
    routine('operator_pause');
    expect(changed).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
