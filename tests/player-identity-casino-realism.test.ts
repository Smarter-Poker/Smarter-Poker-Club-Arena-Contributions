/**
 * PLAYER IDENTITY SURFACES — #SmarterCasinoRealism audit, 2026-09-04
 *
 * Profile, public profile, settings and notifications. Each assertion below
 * pins a bug that was live on 2026-09-04 or a rule Dan stated that day:
 *
 *   - "THERE IS NO SUCH THING AS 'PLATINUM VIP'. JUST VIP, AND LIFETIME VIP."
 *   - unlimited gameplay copy belongs only to the exact Lifetime VIP state;
 *   - the profile printed ROI as +1.6500000000000001% (no truncation);
 *   - the alias editor wrote `username` but the arena resolves `alias` first;
 *   - the edit dialog offered six dicebear avatars that were never saved;
 *   - the public profile showed `display_name` (can be a legal name) and the
 *     social photo, and drew its QR through api.qrserver.com;
 *   - settings wrote profiles.settings on every save and never read it back;
 *   - "Delete Account" signed the player out and deleted nothing.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolveVipStatus, vipStatusLabel } from '../src/utils/vipStatus';
import { aliasProblem } from '../src/utils/aliasRules';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const PROFILE = read('src/pages/ProfilePage.tsx');
const PROFILE_CODE = strip(PROFILE);
const PUBLIC = read('src/pages/PublicProfilePage.tsx');
const PUBLIC_CODE = strip(PUBLIC);
const SETTINGS = read('src/pages/SettingsPage.tsx');
const SETTINGS_CODE = strip(SETTINGS);
const NOTIFICATIONS = read('src/pages/NotificationsPage.tsx');
const EDIT = read('src/components/social/UserProfileEdit.tsx');
const PROFILE_SERVICE = read('src/services/ProfileService.ts');
const GAUGE = strip(read('src/components/common/CircularGauge.tsx'));

describe('VIP is VIP or Lifetime VIP, nothing else', () => {
  it('resolves the three real states from the three real columns', () => {
    expect(resolveVipStatus({ is_vip: false })).toBe('none');
    expect(resolveVipStatus(null)).toBe('none');
    expect(resolveVipStatus({ is_vip: true, vip_tier: 'lifetime' })).toBe('lifetime');
    expect(resolveVipStatus({ is_vip: true, vip_tier: 'Lifetime' })).toBe('vip');
    // A lifetime row with a stale expiry is still lifetime.
    expect(
      resolveVipStatus({
        is_vip: true,
        vip_tier: 'lifetime',
        vip_expires_at: '2020-01-01T00:00:00Z',
      })
    ).toBe('lifetime');
    expect(
      resolveVipStatus(
        { is_vip: true, vip_tier: 'monthly', vip_expires_at: '2030-01-01T00:00:00Z' },
        Date.parse('2026-09-04T00:00:00Z')
      )
    ).toBe('vip');
    expect(
      resolveVipStatus(
        { is_vip: true, vip_tier: 'monthly', vip_expires_at: '2026-01-01T00:00:00Z' },
        Date.parse('2026-09-04T00:00:00Z')
      )
    ).toBe('none');
    expect(vipStatusLabel('lifetime')).toBe('Lifetime VIP');
    expect(vipStatusLabel('vip')).toBe('VIP');
  });

  it('draws no tier ladder and gates unlimited copy on exact Lifetime VIP', () => {
    for (const ghost of [
      'VIP_TIERS',
      'VIPProgressRing',
      'VIPStatusCard',
      'Auto Time Bank',
      "'platinum'",
      "'bronze'",
    ]) {
      expect(PROFILE_CODE, `${ghost} is back on the profile`).not.toContain(ghost);
    }
    /* The benefits it does show are the VIP page's own constants, renamed on
       2026-09-05: there is no Gold, and the three entries with nothing behind
       them (leaderboardBoost, themes, clubCreation) went with the ladder. */
    expect(PROFILE).toContain('VIP_MONTHLY_ALLOWANCES.rabbitHunts');
    expect(PROFILE).toContain('VIP_MONTHLY_ALLOWANCES.timeBankSeconds');
    expect(PROFILE).toContain("user.vipStatus === 'lifetime'");
    expect(PROFILE).toContain("? 'Lifetime VIP Digital Benefits'");
    expect(PROFILE).toContain("? 'Digital Emoji Packs' : 'Emojis / Mo'");
    expect(PROFILE).toContain("? 'Digital Player Tag Packs' : 'Player Tags / Mo'");
    expect(PROFILE).toContain("? 'Unlimited'");
    expect(PROFILE_CODE).not.toContain('VIP_GOLD_LIMITS');
    expect(PROFILE_CODE).not.toContain('leaderboardBoost');
    expect(PROFILE).toContain('resolveVipStatus(profile)');
    expect(PUBLIC_CODE).not.toContain('VIP_LABELS');
    expect(PUBLIC).toContain('vipStatusLabel(profile.vipStatus)');
    expect(PROFILE_SERVICE).toContain('vipStatus: resolveVipStatus(data)');
  });
});

describe('no figure on the credential is rounded or fabricated', () => {
  it('truncates every percentage and amount', () => {
    expect(PROFILE_CODE).not.toMatch(/\.toFixed\(/);
    expect(PROFILE).toContain('Math.trunc(value * factor) / factor');
    expect(PROFILE).toContain('statsAvailable ? `${fixedTrunc(stats.vpip, 1)}%` : NO_DATA');
    expect(GAUGE).not.toContain('Math.round(animatedValue)');
  });

  it('shows the arena handle, not the raw username, as the credential title', () => {
    expect(PROFILE).toContain('{user.displayName}');
    expect(PROFILE_CODE).not.toMatch(/styles\.displayName\}>\s*\{user\.username\}/);
  });
});

describe('the alias editor writes what the arena reads', () => {
  it('updates alias and username together, and reports a taken handle', () => {
    expect(PROFILE).toContain('alias: data.username,');
    expect(PROFILE).toContain("error.code === '23505'");
  });

  it('shares one alias rule with the first-run modal', () => {
    expect(aliasProblem('ab')).toMatch(/at least 3/);
    expect(aliasProblem('a'.repeat(17))).toMatch(/16 characters/);
    expect(aliasProblem('king fish')).toMatch(/letters, numbers/i);
    expect(aliasProblem('KingFish')).toBeNull();
    expect(EDIT).toContain("from '../../utils/aliasRules'");
    expect(EDIT).not.toContain('api.dicebear.com');
    expect(PROFILE).toContain('<AvatarGallery');
    expect(PROFILE_CODE).not.toContain("window.open('https://smarter.poker/hub/avatars'");
  });
});

describe('the public credential is the felt view of a player', () => {
  it('resolves the arena name and arena avatar in the data layer', () => {
    expect(PROFILE_SERVICE).toContain("displayName: playerDisplayName(data, 'arena')");
    expect(PROFILE_SERVICE).toMatch(/arena_avatar_url as string \| null\) \|\|/);
  });

  it('renders the QR locally and reports a refused clipboard', () => {
    expect(PUBLIC).toContain("from 'qrcode.react'");
    expect(PUBLIC_CODE).not.toContain('qrserver');
    expect(PUBLIC).toContain("source: 'PublicProfilePage.share'");
    expect(PUBLIC).toContain("if (outcome === 'failed') toast.error(");
    expect(PUBLIC_CODE).not.toContain('(profile as any).achievements');
    expect(read('src/services/MessagingService.ts')).not.toContain('generateProfileQRData(');
  });
});

describe('settings round-trip and the account door', () => {
  it('reads the server copy back before it can overwrite it', () => {
    expect(SETTINGS).toContain('const ownerId = authUser.id');
    expect(SETTINGS).toContain(".select('settings').eq('id', ownerId)");
    expect(SETTINGS).toContain(".select('tournament_reminders, friend_activity, club_updates')");
  });

  it('closes the account through the platform endpoint or not at all', () => {
    expect(SETTINGS).toContain("fetch('/api/auth/delete-account'");
    expect(SETTINGS).toContain("method: 'DELETE'");
    // Only a confirmed success signs the player out.
    const block = SETTINGS_CODE.slice(
      SETTINGS_CODE.indexOf("if (actionType === 'delete-account')"),
      SETTINGS_CODE.indexOf("} else if (actionType === 'disable-2fa')")
    );
    expect(block.indexOf('if (!res.ok')).toBeGreaterThan(-1);
    expect(block.indexOf('identityDNA.logout()')).toBeGreaterThan(block.indexOf('if (!res.ok'));
    expect(SETTINGS_CODE).not.toContain('Contact support@smarter.poker for full account deletion');
    expect(SETTINGS).toContain('onClick={handleSignOut}');
  });

  it('never leaves the export button stuck on a signed-out tab', () => {
    const exportFn = SETTINGS_CODE.slice(
      SETTINGS_CODE.indexOf('const handleExportData = async () => {'),
      SETTINGS_CODE.indexOf('const [confirmAction, setConfirmAction]')
    );
    expect(exportFn).toContain('} finally {');
    expect(exportFn).toContain('setActionLoading(false);');
  });
});

describe('notifications speak poker and load their own placeholder', () => {
  it('does not resolve the placeholder against the World Hub root', () => {
    expect(strip(NOTIFICATIONS)).not.toContain("'/default-avatar.png'");
    expect(NOTIFICATIONS).toContain('import.meta.env.BASE_URL');
    expect(NOTIFICATIONS).toContain('ca-notif__systemTile');
    expect(NOTIFICATIONS).not.toContain('When Someone Likes, Comments, Or Tags You');
    expect(NOTIFICATIONS).toContain('function dayBucket(');
    expect(NOTIFICATIONS).toContain('useVisibilityRefresh(() => refresh())');
  });
});

describe('no identity surface prints a page hero', () => {
  /* Dan 2026-10-17: "PAGES DON'T NEED TITLES LIKE THIS... REMOVE ALL
     DESCRIPTIONS THAT EXIST LIKE THIS ON ANY AND ALL PAGES. ADD A ? MARK ICON
     INSTEAD". This used to require each surface to reference its own hero
     render; the latest owner instruction removes the renders, the eyebrows
     and the hero rows. Each surface prints the page bar and its "?" instead,
     and the player's own name and bio (identity) stay where they were. */
  const surfaces = [
    ['ProfilePage', PROFILE, 'identity-vault-hero-v1.webp'],
    ['PublicProfilePage', PUBLIC, 'public-dossier-hero-v1.webp'],
    ['SettingsPage', SETTINGS, 'control-room-hero-v1.webp'],
    ['NotificationsPage', NOTIFICATIONS, 'signal-desk-hero-v1.webp'],
  ] as const;

  it.each(surfaces)('%s draws no hero art and no eyebrow', (_name, src, art) => {
    expect(src).not.toContain(art);
    expect(strip(src)).not.toMatch(
      /heroEyebrow|publicProfileEyebrow|heroArtwork|publicProfileArtwork|eyebrow=|artwork=/
    );
  });

  it('profile and public profile put the help beside the credential, and keep identity', () => {
    for (const src of [PROFILE, PUBLIC]) {
      expect(src).toContain("import PageBar from '../components/help/PageBar'");
      expect(src).toContain('titleAs={false}');
    }
    expect(PROFILE).toContain('<h1 id="profile-heading" className={styles.displayName}>');
    // The name still opens the heading; the viewer's own note post-it may
    // follow it inside the same heading (2026-12-02).
    expect(PUBLIC).toMatch(/<h1 className=\{styles\.profileUsername\}>\s*\{arenaName\}/);
    expect(PUBLIC).toContain('{profile.bio && <p className={styles.profileBio}>{profile.bio}</p>}');
    // Settings and Notifications pass no artwork: the shared header has none.
    expect(SETTINGS).not.toContain('artwork=');
    expect(NOTIFICATIONS).not.toContain('artwork=');
  });

  it('keeps the account palette tokenised for the brushed-silver light mode', () => {
    /* 2026-11-28: Profile and Settings wear the arena workspace
       (#SmarterDesign, Dan 2026-11-27), which reads dark in either theme like
       every other arena page. Settings keeps the light mode on its account
       dialogs, which are not part of the page dress. */
    expect(PROFILE).toContain('className={`${styles.page} arena-workspace`}');
    expect(SETTINGS).toContain('className={`${styles.page} arena-workspace`}');
    expect(read('src/pages/ProfilePage.module.css')).not.toContain("[data-theme='light']");
    expect(read('src/pages/SettingsPage.module.css')).toContain(
      ":global([data-theme='light']) .modal"
    );
    // The shared account header lost its hero, and its stylesheet with it.
    expect(
      existsSync(resolve(ROOT, 'src/components/account/AccountSurfaceHeader.module.css'))
    ).toBe(false);
    /* 2026-11-28: Public Profile wears the arena workspace (#SmarterDesign,
       Dan 2026-11-27), which reads dark in either theme like every other
       arena page; its brushed-silver mode went with the old obsidian plate. */
    expect(PUBLIC).toContain('className={`${styles.publicProfilePage} arena-workspace`}');
    expect(read('src/pages/PublicProfilePage.module.css')).not.toContain("[data-theme='light']");
    /* 2026-11-28: Notifications wears the arena workspace (#SmarterDesign,
       Dan 2026-11-27), which reads dark in either theme like every other
       arena page; its brushed-silver mode went with the Signal Desk dress. */
    expect(read('src/pages/NotificationsPage.tsx')).toContain(
      'className="ca-notif arena-workspace"'
    );
    expect(read('src/pages/NotificationsPage.css')).not.toContain("[data-theme='light']");
    // The dead sibling stylesheets are gone, not lingering as a second owner.
    expect(existsSync(resolve(ROOT, 'src/pages/ProfilePage.css'))).toBe(false);
    expect(existsSync(resolve(ROOT, 'src/pages/SettingsPage.css'))).toBe(false);
  });
});
