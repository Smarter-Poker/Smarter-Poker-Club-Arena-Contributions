import { afterEach, describe, expect, it, vi } from 'vitest';
import { TournamentRecurringService } from './TournamentRecurringService.js';
import { supabase } from './supabase.js';
vi.mock('../maintenance/freezeState.js', () => ({ isMaintenanceFrozen: () => false }));
afterEach(() => vi.restoreAllMocks());
describe('the existing SNG tick stands down from automatic Midway fixed SNG feeders (2026-12-08)', () => {
  it('ensureSatelliteHeadsUps creates no new automatic Midway fixed SNG feeders', async () => {
    const rpc = vi.spyOn(supabase, 'rpc').mockResolvedValue({ data: null, error: null } as any);
    const service = new TournamentRecurringService() as any;
    await service.ensureSatelliteHeadsUps(
      {
        clubId: 'fade0000-0000-0000-0000-000000000001',
        unionId: 'fade0000-0000-0000-0000-000000000001',
      },
      1
    );
    expect(rpc).not.toHaveBeenCalled();
  });
});
