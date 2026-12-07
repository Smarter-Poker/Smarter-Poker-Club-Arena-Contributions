import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SUPABASE_ORIGIN,
  extractStorageAssetPath,
  getStorageCdnBaseUrl,
  getSupabaseOrigin,
  isAllowedCustomAvatarUrl,
  publicStorageUrl,
  resolveStorageCdnUrl,
} from '../../src/lib/storageUrl';
import { sharedAvatar } from '../../src/lib/sharedTableAppearance';
import { clubAssetPathFromPublicUrl } from '../../src/utils/clubSettingsRules';

const R2_CDN = 'https://cdn.smarter.poker';
const CUSTOM_SUPABASE = 'https://db.smarter.poker';

describe('Phase 5 storage URL and endpoint parity', () => {
  describe('getSupabaseOrigin and getStorageCdnBaseUrl', () => {
    it('falls back to DEFAULT_SUPABASE_ORIGIN and empty CDN base when env is unset', () => {
      expect(getSupabaseOrigin({})).toBe(DEFAULT_SUPABASE_ORIGIN);
      expect(getStorageCdnBaseUrl({})).toBe('');
    });

    it('trims whitespace and strips trailing slashes from configured URLs', () => {
      expect(getSupabaseOrigin({ VITE_SUPABASE_URL: '  https://db.smarter.poker///  ' })).toBe(
        CUSTOM_SUPABASE
      );
      expect(
        getStorageCdnBaseUrl({ VITE_STORAGE_CDN_URL: '  https://cdn.smarter.poker///  ' })
      ).toBe(R2_CDN);
    });
  });

  describe('publicStorageUrl', () => {
    it('is byte-identical to default Supabase storage URLs when VITE_STORAGE_CDN_URL is unset', () => {
      expect(publicStorageUrl('assets', 'buttons/black/icon-chat.webp', {})).toBe(
        `${DEFAULT_SUPABASE_ORIGIN}/storage/v1/object/public/assets/buttons/black/icon-chat.webp`
      );
      expect(publicStorageUrl('/assets/', '/buttons/blue/icon-stats.webp', {})).toBe(
        `${DEFAULT_SUPABASE_ORIGIN}/storage/v1/object/public/assets/buttons/blue/icon-stats.webp`
      );
    });

    it('uses custom VITE_SUPABASE_URL when VITE_STORAGE_CDN_URL is unset', () => {
      expect(
        publicStorageUrl('assets', 'buttons/black/icon-chat.webp', {
          VITE_SUPABASE_URL: `${CUSTOM_SUPABASE}/`,
        })
      ).toBe(`${CUSTOM_SUPABASE}/storage/v1/object/public/assets/buttons/black/icon-chat.webp`);
    });

    it('routes public asset URLs to Cloudflare R2 when VITE_STORAGE_CDN_URL is set', () => {
      expect(
        publicStorageUrl('assets', 'buttons/black/icon-chat.webp', {
          VITE_SUPABASE_URL: CUSTOM_SUPABASE,
          VITE_STORAGE_CDN_URL: `${R2_CDN}/`,
        })
      ).toBe(`${R2_CDN}/assets/buttons/black/icon-chat.webp`);
    });
  });

  describe('resolveStorageCdnUrl', () => {
    const supabaseAsset = `${DEFAULT_SUPABASE_ORIGIN}/storage/v1/object/public/club-assets/club-logos/abc.png`;

    it('returns the original URL untouched when VITE_STORAGE_CDN_URL is unset', () => {
      expect(resolveStorageCdnUrl(supabaseAsset, {})).toBe(supabaseAsset);
    });

    it('rewrites Supabase public storage URLs to the R2 CDN when configured', () => {
      expect(resolveStorageCdnUrl(supabaseAsset, { VITE_STORAGE_CDN_URL: R2_CDN })).toBe(
        `${R2_CDN}/club-assets/club-logos/abc.png`
      );
    });

    it('leaves non-storage URLs untouched even when VITE_STORAGE_CDN_URL is set', () => {
      expect(
        resolveStorageCdnUrl('https://smarter.poker/avatars/table/free_fox@2x.webp', {
          VITE_STORAGE_CDN_URL: R2_CDN,
        })
      ).toBe('https://smarter.poker/avatars/table/free_fox@2x.webp');
    });
  });

  describe('extractStorageAssetPath', () => {
    it('extracts bucket paths from Supabase storage URLs and strips query/hash suffixes', () => {
      expect(
        extractStorageAssetPath(
          `${DEFAULT_SUPABASE_ORIGIN}/storage/v1/object/public/club-assets/club-logos/a.png?v=2`,
          'club-assets',
          {}
        )
      ).toBe('club-logos/a.png');
      expect(
        extractStorageAssetPath(
          `${CUSTOM_SUPABASE}/storage/v1/object/public/club-assets/club-logos/b.webp#top`,
          'club-assets',
          { VITE_SUPABASE_URL: CUSTOM_SUPABASE }
        )
      ).toBe('club-logos/b.webp');
    });

    it('extracts bucket paths from R2 CDN URLs when VITE_STORAGE_CDN_URL is set', () => {
      expect(
        extractStorageAssetPath(`${R2_CDN}/club-assets/club-logos/r2.png?v=3`, 'club-assets', {
          VITE_STORAGE_CDN_URL: R2_CDN,
        })
      ).toBe('club-logos/r2.png');
    });

    it('returns null for mismatched buckets or unrecognized hosts', () => {
      expect(
        extractStorageAssetPath(`${R2_CDN}/club-assets/club-logos/r2.png`, 'club-assets', {})
      ).toBeNull();
      expect(
        extractStorageAssetPath(
          `${DEFAULT_SUPABASE_ORIGIN}/storage/v1/object/public/other-bucket/club-logos/a.png`,
          'club-assets',
          {}
        )
      ).toBeNull();
      expect(extractStorageAssetPath('https://example.com/logo.png', 'club-assets', {})).toBeNull();
    });
  });

  describe('isAllowedCustomAvatarUrl and sharedAvatar parity', () => {
    const defaultAvatar = `${DEFAULT_SUPABASE_ORIGIN}/storage/v1/object/public/custom-avatars/generated/player-1.png`;
    const customSupabaseAvatar = `${CUSTOM_SUPABASE}/storage/v1/object/public/custom-avatars/generated/player-2.webp`;
    const r2Avatar = `${R2_CDN}/custom-avatars/generated/player-3.jpeg`;

    it('preserves default custom-avatars allowlist when env is unset', () => {
      expect(isAllowedCustomAvatarUrl(defaultAvatar, {})).toBe(true);
      expect(sharedAvatar(defaultAvatar, {})).toBe(defaultAvatar);
      expect(isAllowedCustomAvatarUrl(r2Avatar, {})).toBe(false);
      expect(sharedAvatar(r2Avatar, {})).toBeUndefined();
    });

    it('accepts custom VITE_SUPABASE_URL and historical default origin during transition', () => {
      const env = { VITE_SUPABASE_URL: CUSTOM_SUPABASE };
      expect(isAllowedCustomAvatarUrl(customSupabaseAvatar, env)).toBe(true);
      expect(sharedAvatar(customSupabaseAvatar, env)).toBe(customSupabaseAvatar);
      expect(isAllowedCustomAvatarUrl(defaultAvatar, env)).toBe(true);
      expect(sharedAvatar(defaultAvatar, env)).toBe(defaultAvatar);
    });

    it('accepts R2 CDN custom-avatars URLs when VITE_STORAGE_CDN_URL is set', () => {
      const env = { VITE_SUPABASE_URL: CUSTOM_SUPABASE, VITE_STORAGE_CDN_URL: R2_CDN };
      expect(isAllowedCustomAvatarUrl(r2Avatar, env)).toBe(true);
      expect(sharedAvatar(r2Avatar, env)).toBe(r2Avatar);
      expect(isAllowedCustomAvatarUrl(defaultAvatar, env)).toBe(true);
    });

    it('refuses path traversal, wrong buckets, invalid extensions, and arbitrary hosts', () => {
      const env = { VITE_SUPABASE_URL: CUSTOM_SUPABASE, VITE_STORAGE_CDN_URL: R2_CDN };
      for (const bad of [
        `${R2_CDN}/custom-avatars/../secret.png`,
        `${R2_CDN}/other-bucket/player.png`,
        `${R2_CDN}/custom-avatars/player.svg`,
        'https://evil.example/custom-avatars/player.png',
      ]) {
        expect(isAllowedCustomAvatarUrl(bad, env), bad).toBe(false);
        expect(sharedAvatar(bad, env), bad).toBeUndefined();
      }
    });
  });

  describe('clubAssetPathFromPublicUrl parity', () => {
    it('extracts club-logos paths from default Supabase, custom Supabase, and R2 CDN URLs', () => {
      expect(
        clubAssetPathFromPublicUrl(
          `${DEFAULT_SUPABASE_ORIGIN}/storage/v1/object/public/club-assets/club-logos/abc-123.png`,
          {}
        )
      ).toBe('club-logos/abc-123.png');

      expect(
        clubAssetPathFromPublicUrl(
          `${CUSTOM_SUPABASE}/storage/v1/object/public/club-assets/club-logos/custom.png?v=1`,
          { VITE_SUPABASE_URL: CUSTOM_SUPABASE }
        )
      ).toBe('club-logos/custom.png');

      expect(
        clubAssetPathFromPublicUrl(`${R2_CDN}/club-assets/club-logos/r2-logo.webp?v=5`, {
          VITE_STORAGE_CDN_URL: R2_CDN,
        })
      ).toBe('club-logos/r2-logo.webp');
    });

    it('refuses traversal and paths outside club-logos even on R2 CDN', () => {
      const env = { VITE_STORAGE_CDN_URL: R2_CDN };
      expect(clubAssetPathFromPublicUrl(`${R2_CDN}/club-assets/other/evil.png`, env)).toBeNull();
      expect(
        clubAssetPathFromPublicUrl(`${R2_CDN}/club-assets/club-logos/../../secret.png`, env)
      ).toBeNull();
    });
  });
});
