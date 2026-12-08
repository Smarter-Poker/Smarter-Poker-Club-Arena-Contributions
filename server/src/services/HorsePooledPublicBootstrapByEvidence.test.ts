/** THE BOOT READ THAT WAS ALL OR NOTHING (lane SEATJOIN 2026-12-05): 4 of 72 worker boots kept no saved profile. */
import { describe, expect, it } from 'vitest';
import {
  HORSE_POOLED_BOOTSTRAP_PAGE,
  readHorsePooledPublicBootstrap,
  readHorsePooledPublicBootstrapByEvidence,
} from './HorsePooledPublicBootstrap.js';
import { EXPLOIT_COUNTER_FIELDS } from '../engine/HorseOpponentExploit.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DOMAIN = { version: 1, speed: 'table', ante: 'none' };
function profile(n: number, obs: number) {
  const counters = Object.fromEntries(EXPLOIT_COUNTER_FIELDS.map((f) => [f, 0]));
  counters.hands = obs;
  const r = {
    user_id: U(n),
    variant: 'plo5',
    mode: 'cash',
    size: 'full',
    counters,
    observed_hands: obs,
    initialized: true,
    public_memory_domain: DOMAIN,
  };
  return { ...r, boot_key: `${r.user_id}|plo5|cash|full|${JSON.stringify(DOMAIN)}` };
}
// 2,500 saved rows, most evidence first as the database function orders them
const ROWS = Array.from({ length: 2500 }, (_, i) => profile(i + 1, 3000 - i));

describe('the boot read keeps what it read, best-known players first, and says why it stopped', () => {
  it('a budget that runs out after two pages keeps those 2,000 most-observed rows (the old read kept none)', async () => {
    let calls = 0;
    const page = async (after: { obs: number; key: string } | null) => {
      calls++;
      if (calls === 3)
        throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
      const start = after
        ? ROWS.findIndex((r) => r.observed_hands === after.obs && r.boot_key === after.key) + 1
        : 0;
      return { data: ROWS.slice(start, start + HORSE_POOLED_BOOTSTRAP_PAGE), error: null };
    };
    const got = await readHorsePooledPublicBootstrapByEvidence(
      page as never,
      30_000,
      async () => null
    );
    expect(got?.complete).toBe(false);
    expect(got?.failure).toBe('http');
    expect(got?.profiles.length).toBe(2000);
    expect(got?.profiles[0]!.observed_hands).toBe(3000);
    // the legacy whole-table read, same failure on its third page: nothing at all (the 4-of-72 boots)
    let legacyCalls = 0;
    const legacyPage = async (afterUser: string | null) => {
      legacyCalls++;
      if (legacyCalls === 3) throw new Error('aborted');
      const sorted = [...ROWS].sort((a, b) => (a.user_id < b.user_id ? -1 : 1));
      const start = afterUser ? sorted.findIndex((r) => r.user_id > afterUser) : 0;
      return { data: sorted.slice(start, start + HORSE_POOLED_BOOTSTRAP_PAGE), error: null };
    };
    expect(await readHorsePooledPublicBootstrap(legacyPage as never)).toBeNull();
  });
  it('a complete read returns every row, marked complete', async () => {
    const page = async (after: { obs: number; key: string } | null) => {
      const start = after
        ? ROWS.findIndex((r) => r.observed_hands === after.obs && r.boot_key === after.key) + 1
        : 0;
      return { data: ROWS.slice(start, start + HORSE_POOLED_BOOTSTRAP_PAGE), error: null };
    };
    const got = await readHorsePooledPublicBootstrapByEvidence(
      page as never,
      30_000,
      async () => null
    );
    expect(got).toMatchObject({ complete: true });
    expect(got!.profiles.length).toBe(2500);
  });
  it('one malformed row is skipped, never the whole boot; a page out of order stops it with the reason', async () => {
    const bad = ROWS.map((r, i) => (i === 10 ? { ...r, counters: { hands: -1 } } : r));
    const page = async (after: { obs: number; key: string } | null) => {
      const start = after
        ? bad.findIndex((r) => r.observed_hands === after.obs && r.boot_key === after.key) + 1
        : 0;
      return { data: bad.slice(start, start + HORSE_POOLED_BOOTSTRAP_PAGE), error: null };
    };
    const got = await readHorsePooledPublicBootstrapByEvidence(
      page as never,
      30_000,
      async () => null
    );
    expect(got!.profiles.length).toBe(2499);
    const disorder = async () => ({ data: [ROWS[5], ROWS[1]], error: null });
    const got2 = await readHorsePooledPublicBootstrapByEvidence(
      disorder as never,
      30_000,
      async () => null
    );
    expect(got2).toMatchObject({ complete: false, failure: 'order' });
  });
  it('before the function is installed the legacy read answers', async () => {
    const missing = async () => ({ data: null, error: { code: 'PGRST202' } });
    const legacy = { availableAtMs: 1, profiles: [] };
    expect(
      await readHorsePooledPublicBootstrapByEvidence(missing as never, 30_000, async () => legacy)
    ).toBe(legacy);
  });
});
