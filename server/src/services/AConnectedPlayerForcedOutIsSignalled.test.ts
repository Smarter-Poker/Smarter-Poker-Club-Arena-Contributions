/**
 * A CONNECTED PLAYER FORCED OUT IS SIGNALLED THE MOMENT IT HAPPENS (Dan 2026-12-06)
 *
 * Coachtim68 was force-sat-out in a satellite while his phone was still
 * connected and trying to act; twelve hands were folded for him and nobody
 * knew until he complained. These pins hold the engine half of the incident
 * door: the RPC shape, that a repeat inside the window is not resent, that a
 * failing and a resolving signal are different signals, and that it never
 * throws on a gameplay path.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const rpc = vi.fn();
vi.mock('./supabase.js', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));

import {
  PLAYER_TIMEOUT_SIGNAL_REPEAT_MS,
  _resetPlayerTimeoutSignalsForTests,
  isRepeatedPlayerTimeoutSignal,
  playerTimeoutSignalArgs,
  signalPlayerTimeout,
} from './playerTimeoutSignal.js';

const base = {
  kind: 'forced_sit_out' as const,
  failing: true,
  userId: '33132d71-11ad-4d8d-b6ba-291026f90690',
  tableId: 'd596b428-747d-4394-8fa9-1c3a09bd64b7',
  tournamentId: 'bea2dd83-e019-45eb-9797-f63e77f12c16',
  handNumber: 62128648,
};

describe('playerTimeoutSignal', () => {
  beforeEach(() => {
    rpc.mockReset();
    rpc.mockResolvedValue({ error: null });
    _resetPlayerTimeoutSignalsForTests();
  });

  it('calls fn_ca_player_timeout_signal with every argument named', () => {
    expect(playerTimeoutSignalArgs({ ...base, detail: { consecutiveTimeouts: 3 } })).toEqual({
      p_kind: 'forced_sit_out',
      p_failing: true,
      p_user_id: base.userId,
      p_table_id: base.tableId,
      p_tournament_id: base.tournamentId,
      p_hand_number: 62128648,
      p_detail: { consecutiveTimeouts: 3 },
    });
    signalPlayerTimeout(base);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][0]).toBe('fn_ca_player_timeout_signal');
  });

  it('does not resend the same signal inside the repeat window', () => {
    signalPlayerTimeout(base);
    signalPlayerTimeout(base);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('treats firing and resolving as different signals', () => {
    signalPlayerTimeout(base);
    signalPlayerTimeout({ ...base, failing: false });
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('sends again once the window has passed', () => {
    const t0 = 1_000_000;
    expect(isRepeatedPlayerTimeoutSignal(base, t0)).toBe(false);
    expect(isRepeatedPlayerTimeoutSignal(base, t0 + 1)).toBe(true);
    expect(isRepeatedPlayerTimeoutSignal(base, t0 + PLAYER_TIMEOUT_SIGNAL_REPEAT_MS)).toBe(false);
  });

  it('never throws when the RPC throws or rejects', async () => {
    rpc.mockImplementationOnce(() => {
      throw new Error('socket gone');
    });
    expect(() => signalPlayerTimeout(base)).not.toThrow();
    rpc.mockRejectedValueOnce(new Error('rejected'));
    expect(() => signalPlayerTimeout({ ...base, tableId: 'other' })).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
  });

  it('sends nothing without a player or a table', () => {
    signalPlayerTimeout({ ...base, userId: '' });
    signalPlayerTimeout({ ...base, tableId: '' });
    expect(rpc).not.toHaveBeenCalled();
  });
});
