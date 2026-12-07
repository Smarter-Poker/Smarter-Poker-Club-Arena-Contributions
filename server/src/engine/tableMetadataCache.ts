/**
 * Shared engine-wide metadata caches for low-churn club and cluster settings.
 *
 * Phase 3 Stream 3:
 * - `clubDefaultsCache` (60s TTL): shares `clubs(default_rake_percent, rake_cap, union_id)`
 *   across all tables belonging to the same club so PGRST200 fallback reads do not
 *   issue duplicate `from('clubs')` queries per table.
 * - `clusterLightningEnabledCache` (15s TTL): shares `cash_games.lightning_enabled`
 *   across all tables in the same cluster so 5s dealing-halt polls can skip the
 *   repeated `cash_games` join while staying immediately consistent via
 *   `invalidateClusterMetadata(clusterId)` on `lightning_operator_changed` events.
 */

export const CLUB_DEFAULTS_TTL_MS = 60_000;
export const CLUSTER_LIGHTNING_TTL_MS = 15_000;
const MAX_CACHE_ENTRIES = 10_000;

export interface CachedClubDefaults {
  default_rake_percent: number | null;
  rake_cap: number | null;
  union_id: string | null;
}

interface CacheEntry<T> {
  value: T;
  cachedAt: number;
  expiresAt: number;
}

const clubDefaultsCache = new Map<string, CacheEntry<CachedClubDefaults>>();
const clusterLightningEnabledCache = new Map<string, CacheEntry<boolean>>();

function evictOldestIfNeeded<T>(map: Map<string, CacheEntry<T>>): void {
  if (map.size < MAX_CACHE_ENTRIES) return;
  const oldestKey = map.keys().next().value;
  if (oldestKey !== undefined) map.delete(oldestKey);
}

export function getClubDefaults(clubId: string, now = Date.now()): CachedClubDefaults | null {
  if (!clubId) return null;
  const entry = clubDefaultsCache.get(clubId);
  if (!entry) return null;
  if (now >= entry.expiresAt || now < entry.cachedAt) {
    clubDefaultsCache.delete(clubId);
    return null;
  }
  return entry.value;
}

export function setClubDefaults(
  clubId: string,
  defaults: CachedClubDefaults,
  now = Date.now()
): void {
  if (!clubId) return;
  if (!clubDefaultsCache.has(clubId)) evictOldestIfNeeded(clubDefaultsCache);
  clubDefaultsCache.set(clubId, {
    value: {
      default_rake_percent: defaults.default_rake_percent ?? null,
      rake_cap: defaults.rake_cap ?? null,
      union_id: defaults.union_id ?? null,
    },
    cachedAt: now,
    expiresAt: now + CLUB_DEFAULTS_TTL_MS,
  });
}

export function invalidateClubDefaults(clubId: string): void {
  clubDefaultsCache.delete(clubId);
}

export function getClusterLightningEnabled(clusterId: string, now = Date.now()): boolean | null {
  if (!clusterId) return null;
  const entry = clusterLightningEnabledCache.get(clusterId);
  if (!entry) return null;
  if (now >= entry.expiresAt || now < entry.cachedAt) {
    clusterLightningEnabledCache.delete(clusterId);
    return null;
  }
  return entry.value;
}

export function setClusterLightningEnabled(
  clusterId: string,
  enabled: boolean,
  now = Date.now()
): void {
  if (!clusterId) return;
  if (!clusterLightningEnabledCache.has(clusterId))
    evictOldestIfNeeded(clusterLightningEnabledCache);
  clusterLightningEnabledCache.set(clusterId, {
    value: enabled,
    cachedAt: now,
    expiresAt: now + CLUSTER_LIGHTNING_TTL_MS,
  });
}

export function invalidateClusterMetadata(clusterId: string): void {
  clusterLightningEnabledCache.delete(clusterId);
}

export function clearTableMetadataCaches(): void {
  clubDefaultsCache.clear();
  clusterLightningEnabledCache.clear();
}
