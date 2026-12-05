import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { LIGHTNING_LOBBY_ROW_SELECTOR, proveLightningRowAbsence } from './lightningLobbyRowProof';
import { recordNonVerdict } from './nonVerdict';
import { missingFixtureError } from './productionFixture';

export { LIGHTNING_LOBBY_ROW_SELECTOR, proveLightningRowAbsence };

/**
 * lightningLobbyRows.ts - THE ONE WAY A PRODUCTION SPEC FINDS A LIGHTNING GAME
 * IN THE MEMBER LOBBY, AND SAYS SO HONESTLY WHEN PRODUCTION HAS NONE (2026-12-04).
 *
 * Post-Deploy E2E run 47247083652 failed four tests on "the member lobby lists
 * a Lightning game". The selector had not drifted: LobbyTable still marks a
 * live Lightning row `data-lightning="on"`. Production had no Lightning game.
 * #12640 (merged 22:11 UTC on 2026-12-03, Dan's Supabase cost order) made a
 * Lightning pool stand down to must-move once no person is in it, and the last
 * Lightning hand was dealt at 22:14:59 UTC. A spec that needs a live Lightning
 * game now has one only while a person is playing one.
 *
 * So the selector is built from the lobby's own constants
 * (src/components/lobby/lobbyLightningMarker.ts), and when no row appears the
 * helper reads the catalogue before it answers (support/productionFixture.ts):
 *
 *   absent    no cash game anywhere is in `lightning` mode (service-role read
 *             of cash_games): a recorded non-verdict (support/nonVerdict.ts:
 *             warning, job summary, annotation, evidence) and the test skips.
 *             This test only, never the whole client lane: Lightning is now
 *             usually absent, and a lane-wide non-verdict would stop the
 *             client certificate closing anything. Both spec files are in
 *             scripts/ci/e2e-may-skip-entirely.json for that reason.
 *   missed    a game this lobby's own `tables` read lists IS in Lightning mode
 *             and no row is marked: SELECTOR_MISSED_FIXTURE, red.
 *   unproven  the read failed, the lobby read was not seen, or Lightning runs
 *             somewhere this lobby does not list: FIXTURE_ABSENCE_UNPROVEN, red.
 *
 * Pinned by tests/a-lightning-lobby-row-is-marked-in-one-place.law.test.tsx.
 */

export interface LightningLobbyWatch {
  clusterIds: Set<string>;
  observed: boolean;
  errors: string[];
}

/** Call BEFORE page.goto: records the cluster ids of the lobby's own `tables` read. */
export function watchLightningLobby(page: Page): LightningLobbyWatch {
  const watch: LightningLobbyWatch = { clusterIds: new Set(), observed: false, errors: [] };
  page.on('response', async (response) => {
    const url = new URL(response.url());
    if (!url.pathname.endsWith('/rest/v1/tables')) return;
    if (!(url.searchParams.get('select') ?? '').includes('cluster_mode')) return;
    if (response.request().method() !== 'GET') return;
    if (!response.ok()) {
      watch.errors.push(`tables read answered ${response.status()}`);
      return;
    }
    try {
      const rows: unknown = await response.json();
      if (!Array.isArray(rows)) {
        watch.errors.push('tables read answered a non-array body');
        return;
      }
      for (const row of rows) {
        const id = (row as { cluster_id?: unknown } | null)?.cluster_id;
        if (typeof id === 'string') watch.clusterIds.add(id);
      }
      watch.observed = true;
    } catch (error) {
      watch.errors.push(`tables read body unreadable: ${String(error)}`);
    }
  });
  return watch;
}

/** Independent service-role read: every cash game in `lightning` mode now. */
async function readLightningClusters(): Promise<{ ids: string[] | null; error: string | null }> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return { ids: null, error: 'service-role catalogue access is not configured' };
  try {
    const res = await fetch(`${url}/rest/v1/cash_games?select=id&cluster_mode=eq.lightning`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { ids: null, error: `cash_games answered ${res.status}` };
    const body: unknown = await res.json();
    if (!Array.isArray(body)) return { ids: null, error: 'cash_games answered a non-array body' };
    return {
      ids: body.flatMap((r) => (typeof r?.id === 'string' ? [r.id as string] : [])),
      error: null,
    };
  } catch (error) {
    return { ids: null, error: String(error) };
  }
}

/**
 * The visible Lightning rows. A proved absence records a non-verdict and skips
 * this test; a missed or unproven one throws and stays red.
 */
export async function expectLightningLobbyRows(
  page: Page,
  watch: LightningLobbyWatch,
  testInfo: TestInfo,
  { timeout = 30_000 }: { timeout?: number } = {}
): Promise<Locator> {
  const rows = page.locator(LIGHTNING_LOBBY_ROW_SELECTOR);
  try {
    await expect(rows.first(), 'the member lobby lists a Lightning game').toBeVisible({ timeout });
    return rows;
  } catch (error) {
    const read = await readLightningClusters();
    const proof = proveLightningRowAbsence({
      lightningClusters: read.ids,
      lightningReadError: read.error,
      lobbyClusterIds: watch.observed ? watch.clusterIds : null,
    });
    const evidence = {
      proof,
      waited: String(error),
      lobbyReadObserved: watch.observed,
      lobbyReadErrors: watch.errors,
      lobbyClusterCount: watch.clusterIds.size,
      lightningClusters: read.ids,
    };
    if (proof.verdict === 'absent') {
      const description = await recordNonVerdict(testInfo, {
        title: `${testInfo.title} could not be tested`,
        detail: proof.detail,
        evidence,
        tag: 'production-lacks-lightning',
      });
      test.skip(true, description);
    }
    throw missingFixtureError(proof, evidence);
  }
}
