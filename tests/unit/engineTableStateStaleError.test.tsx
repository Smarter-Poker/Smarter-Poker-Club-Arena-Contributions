/**
 * useEngineTableState - a retiring client's close error must not paint the
 * healthy table the player just switched to. Every other callback already
 * checked client ownership; onError did not.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const f = vi.hoisted(() => ({ clients: [] as any[] }));
vi.mock('../../src/lib/authToken', () => ({ getFreshAccessToken: vi.fn() }));
vi.mock('../../src/services/EngineStateClient', () => ({
  default: class {
    options: any;
    constructor(options: any) {
      this.options = options;
      f.clients.push(this);
    }
    connect = vi.fn();
    disconnect = vi.fn();
    noteScheduledRestart = vi.fn();
  },
}));
import { useEngineTableState } from '../../src/hooks/useEngineTableState';

beforeEach(() => {
  f.clients = [];
});

describe('useEngineTableState error ownership', () => {
  it('ignores an error from the previous table client after a switch', () => {
    const h = renderHook(({ room }) => useEngineTableState(room), {
      initialProps: { room: 'table-a' },
    });
    const [oldClient] = f.clients;
    h.rerender({ room: 'table-b' });
    expect(f.clients).toHaveLength(2);
    expect(oldClient.disconnect).toHaveBeenCalled();
    act(() => oldClient.options.onError({ code: 4001, reason: 'retired socket closed' }));
    expect(h.result.current.lastError).toBeNull();
  });

  it('still reports an error from the current table client', () => {
    const h = renderHook(({ room }) => useEngineTableState(room), {
      initialProps: { room: 'table-a' },
    });
    h.rerender({ room: 'table-b' });
    const current = f.clients[1];
    act(() => current.options.onError({ code: 4003, reason: 'forbidden' }));
    expect(h.result.current.lastError).toEqual({ code: 4003, reason: 'forbidden' });
  });
});
