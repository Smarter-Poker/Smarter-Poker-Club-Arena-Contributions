/**
 * Centralized public storage URL resolution for Supabase Storage and optional
 * Cloudflare R2 / custom CDN parity.
 *
 * When `VITE_STORAGE_CDN_URL` is unset (the default), every helper emits the
 * exact Supabase Storage public URL byte-for-byte.
 */

export const DEFAULT_SUPABASE_ORIGIN = 'https://kuklfnapbkmacvwxktbh.supabase.co';

export interface StorageUrlEnv {
  VITE_SUPABASE_URL?: string;
  VITE_STORAGE_CDN_URL?: string;
}

const SUPABASE_PUBLIC_STORAGE_RE = /^https?:\/\/[^/]+\/storage\/v1\/object\/public\/(.+)$/;
const CUSTOM_AVATAR_SUFFIX_RE = /^[A-Za-z0-9_\-/]{1,200}\.(png|webp|jpe?g)$/;

function resolveEnv(env?: StorageUrlEnv): StorageUrlEnv | undefined {
  if (env && typeof env === 'object') {
    return env;
  }
  return (import.meta as { env?: StorageUrlEnv }).env;
}

function normalizeBaseUrl(raw?: string): string {
  return typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
}

function matchesCustomAvatarPrefix(url: string, prefix: string): boolean {
  return url.startsWith(prefix) && CUSTOM_AVATAR_SUFFIX_RE.test(url.slice(prefix.length));
}

export function getSupabaseOrigin(env?: StorageUrlEnv): string {
  const configured = normalizeBaseUrl(resolveEnv(env)?.VITE_SUPABASE_URL);
  return configured || DEFAULT_SUPABASE_ORIGIN;
}

export function getStorageCdnBaseUrl(env?: StorageUrlEnv): string {
  return normalizeBaseUrl(resolveEnv(env)?.VITE_STORAGE_CDN_URL);
}

export function publicStorageUrl(bucket: string, path: string, env?: StorageUrlEnv): string {
  const cleanBucket = bucket.replace(/^\/+|\/+$/g, '');
  const cleanPath = path.replace(/^\/+/, '');
  const cdnBase = getStorageCdnBaseUrl(env);
  if (cdnBase) {
    return `${cdnBase}/${cleanBucket}/${cleanPath}`;
  }
  return `${getSupabaseOrigin(env)}/storage/v1/object/public/${cleanBucket}/${cleanPath}`;
}

export function resolveStorageCdnUrl(url: string, env?: StorageUrlEnv): string {
  if (!url) return url;
  const cdnBase = getStorageCdnBaseUrl(env);
  if (!cdnBase) return url;
  const match = url.match(SUPABASE_PUBLIC_STORAGE_RE);
  return match ? `${cdnBase}/${match[1]}` : url;
}

export function extractStorageAssetPath(
  url: string,
  bucket: string,
  env?: StorageUrlEnv
): string | null {
  if (!url || !bucket) return null;
  const cleanBucket = bucket.replace(/^\/+|\/+$/g, '');
  if (!cleanBucket) return null;

  const supabaseMarker = `/storage/v1/object/public/${cleanBucket}/`;
  const markerIndex = url.indexOf(supabaseMarker);
  if (markerIndex !== -1) {
    const rawPath = url.slice(markerIndex + supabaseMarker.length).split(/[?#]/)[0];
    return rawPath || null;
  }

  const cdnBase = getStorageCdnBaseUrl(env);
  if (cdnBase) {
    const cdnPrefix = `${cdnBase}/${cleanBucket}/`;
    if (url.startsWith(cdnPrefix)) {
      const rawPath = url.slice(cdnPrefix.length).split(/[?#]/)[0];
      return rawPath || null;
    }
  }

  return null;
}

export function isAllowedCustomAvatarUrl(url: string, env?: StorageUrlEnv): boolean {
  if (typeof url !== 'string' || !url || url.includes('..')) return false;

  const supabaseOrigin = getSupabaseOrigin(env);
  if (
    matchesCustomAvatarPrefix(url, `${supabaseOrigin}/storage/v1/object/public/custom-avatars/`)
  ) {
    return true;
  }

  if (
    supabaseOrigin !== DEFAULT_SUPABASE_ORIGIN &&
    matchesCustomAvatarPrefix(
      url,
      `${DEFAULT_SUPABASE_ORIGIN}/storage/v1/object/public/custom-avatars/`
    )
  ) {
    return true;
  }

  const cdnBase = getStorageCdnBaseUrl(env);
  if (cdnBase && matchesCustomAvatarPrefix(url, `${cdnBase}/custom-avatars/`)) {
    return true;
  }

  return false;
}
