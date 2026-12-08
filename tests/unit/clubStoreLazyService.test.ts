import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const store = readFileSync(path.resolve(__dirname, '../../src/stores/useClubStore.ts'), 'utf8');

describe('the global club store does not pull club queries into startup', () => {
  it('uses only the create payload type at module evaluation', () => {
    expect(store).toContain("import type { CreateClubData } from '@/services/ClubsService'");
    expect(store).not.toContain("import { ClubsService } from '@/services/ClubsService'");
  });

  it('loads the service when an action actually needs it', () => {
    expect(store).toContain("import('@/services/ClubsService')");
    expect(store).toContain('await getClubsService()');
  });

  it('defers the join and referral services until the store joins a club', async () => {
    const loaded = vi.fn();
    const join = vi.fn().mockResolvedValue({ success: true });
    vi.doMock('../../src/services/ClubJoinService', () => {
      loaded();
      return { ClubJoinService: { join } };
    });
    try {
      const { useClubStore } = await import('../../src/stores/useClubStore');
      const loadMemberships = vi.fn().mockResolvedValue(undefined);
      useClubStore.setState({ loadMemberships });
      expect(loaded).not.toHaveBeenCalled();
      await useClubStore.getState().joinClub('example-club');
      expect(loaded).toHaveBeenCalledTimes(1);
      expect(join).toHaveBeenCalledWith({ identifier: 'example-club' });
      expect(loadMemberships).toHaveBeenCalledOnce();
    } finally {
      vi.doUnmock('../../src/services/ClubJoinService');
      vi.resetModules();
    }
  });
});
