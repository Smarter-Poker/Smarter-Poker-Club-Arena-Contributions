/**
 * The stamp is one narrow update of the owner's own note row: `last_seen_at`
 * and nothing else (not `updated_at`, which "Recently Updated" sorts on), and
 * a refusal is thrown to the caller rather than swallowed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  calls: [] as unknown[][],
  error: null as null | { message: string },
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      mocks.calls.push(['from', table]);
      const builder: Record<string, any> = {};
      builder.update = (payload: unknown) => {
        mocks.calls.push(['update', payload]);
        return builder;
      };
      builder.eq = (column: string, value: unknown) => {
        mocks.calls.push(['eq', column, value]);
        return builder;
      };
      builder.then = (resolve: (value: unknown) => unknown) =>
        Promise.resolve({ error: mocks.error }).then(resolve);
      return builder;
    },
  },
}));

import { stampNotedPlayerSeen } from '../../src/services/playerNoteLastSeen';

afterEach(() => {
  mocks.calls.length = 0;
  mocks.error = null;
});

describe('stampNotedPlayerSeen', () => {
  it("writes last_seen_at alone, on the viewer's own row for that opponent", async () => {
    await stampNotedPlayerSeen('hero', 'villain', '2026-12-02T18:00:00.000Z');
    expect(mocks.calls).toEqual([
      ['from', 'player_notes'],
      ['update', { last_seen_at: '2026-12-02T18:00:00.000Z' }],
      ['eq', 'user_id', 'hero'],
      ['eq', 'target_user_id', 'villain'],
    ]);
  });

  it('rejects when the write is refused', async () => {
    mocks.error = { message: 'column does not exist' };
    await expect(stampNotedPlayerSeen('hero', 'villain', 'now')).rejects.toEqual({
      message: 'column does not exist',
    });
  });
});
