/**
 * THE RUNNING BUILD HAS ONE IDENTITY, READ IN ONE PLACE (2026-12-01).
 *
 * Both publish workflows (publish-club-arena-client.yml and
 * publish-club-arena-transaction.yml) build with VITE_APP_VERSION set to the
 * SHA they publish, and the same SHA is written to build-info.json (`ca_sha`)
 * and ca-provenance.json (`publication.admittedMain`). So the running
 * document's VITE_APP_VERSION equals the served build-info `ca_sha` exactly
 * when this tab runs the build production serves. A local or unpublished
 * build has no VITE_APP_VERSION and reports 'dev', which never equals a
 * published SHA.
 *
 * Chunk recovery (src/utils/lazyWithRetry.ts) and the New Version Available
 * banner (src/components/common/NewVersionBanner.tsx) both compare against
 * this one reader, so the two can never disagree about which build is running.
 */
export const DEV_BUILD_ID = 'dev';

export function runningBuildId(): string {
  try {
    const version: unknown = import.meta.env.VITE_APP_VERSION;
    return typeof version === 'string' && version.trim() !== '' ? version.trim() : DEV_BUILD_ID;
  } catch {
    return DEV_BUILD_ID;
  }
}
