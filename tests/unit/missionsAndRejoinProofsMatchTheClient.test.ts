import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * Post-Deploy E2E run 47247083652 (2026-12-04) failed two production specs
 * that pinned behavior the client had deliberately retired. The client was
 * right both times. These pins keep each spec agreeing with the client it
 * observes, without a browser.
 * docs/changelog/2026-12-04-missions-and-rejoin-proofs-follow-the-client.md
 */
const root = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

describe('Daily Missions cold load: the spec allows the mast the page wears', () => {
  const header = read('src/components/lobby/ArenaWorkspaceHeader.tsx');
  const spec = read('tests/e2e/production-daily-missions.spec.ts');
  const scene = header.match(/challenges:\s*'([^']+)'/)?.[1];
  const pinned = spec.match(/const DAILY_MISSIONS_MAST_SCENE = '([^']+)'/)?.[1];
  const budget = Number(
    spec.match(/const INITIAL_MISSION_ART_BUDGET_BYTES = ([\d_]+);/)?.[1].replace(/_/g, '')
  );

  it('names the same panorama the Challenges mast renders', () => {
    expect(scene).toBeTruthy();
    expect(pinned).toBe(scene!.split('/').pop());
  });

  it('never forbids that panorama again', () => {
    expect(spec).not.toMatch(/\.not\.toContain\(\s*'daily-missions-casino-v2\.webp'\s*\)/);
    expect(spec).toContain(
      "expect(['daily-missions-diamond-96-v1.webp', DAILY_MISSIONS_MAST_SCENE]).toContain(name);"
    );
  });

  it('keeps the panorama and the diamond mark inside the cold-load art budget', () => {
    expect(budget).toBe(180_000);
    const bytes =
      statSync(resolve(root, 'public/images', scene!)).size +
      statSync(resolve(root, 'public/images/challenges/daily-missions-diamond-96-v1.webp')).size;
    expect(bytes).toBeLessThan(budget);
  });
});

describe('Table Studio realtime: a rejoin proves the wallet, not a redundant re-read', () => {
  const hooks = read('src/services/PostgresSyncHooks.ts');
  const spec = read('tests/e2e/production-customization-realtime.spec.ts');

  it('the client announces a balance after a rejoin only when it moved', () => {
    expect(hooks).toContain('if (balanceMoved) announceBalance();');
  });

  it('the spec demands the balance re-read only when the rows moved while the channel was down', () => {
    const guard = spec.indexOf('if (balancesMovedWhileDown) {');
    const reread = spec.indexOf('.toBeGreaterThan(beforeReconnect.balanceReads)');
    expect(guard).toBeGreaterThan(0);
    expect(reread).toBeGreaterThan(guard);
    expect(spec.split('.toBeGreaterThan(beforeReconnect.balanceReads)')).toHaveLength(2);
  });

  it('the spec still requires the rejoin row read and a wallet that equals the authorized rows', () => {
    expect(spec).toContain('.toBeGreaterThan(beforeReconnect.membershipReads);');
    expect(spec).toContain('.toEqual(authoritativeWallet);');
  });
});
