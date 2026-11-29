/**
 * Share & Invite (Dan 2026-10-15): the link is the sender's own short code,
 * a signed-out recipient is sent to Create Account first, and the code survives
 * to the join page, which claims it before joining so the sender is credited
 * and the player lands in the sender's downline.
 *
 * The database half (first-wins attribution, self-referral blocks, credit on
 * phone verification, downline placement, routing to the owner) is pinned by
 * scripts/ci/test-club-invite-attribution.sql against a disposable Postgres.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: vi.fn() } }));

import { parseAppUrl } from '../../src/lib/native/deepLinks';
import {
  CLUB_INVITE_COOKIE_NAME,
  CLUB_INVITE_STORAGE_KEY,
  CLUB_INVITE_TTL_MS,
  clearPendingInviteCode,
  normalizeInviteCode,
  readPendingInviteCode,
  rememberInviteCode,
  inviteShareText,
  inviteSignupMetadata,
  getPendingClubInvite,
  toInAppJoinPath,
} from '../../src/services/ClubInviteService';
import { supabase } from '../../src/lib/supabase';
import {
  inviteCodeFromLocation,
  inviteSignupUrl,
} from '../../src/components/auth/InviteSignupRedirect';

const src = (p: string) => readFileSync(resolve(__dirname, '../..', p), 'utf8');

describe('pending invite lookup is a read', () => {
  beforeEach(() => vi.mocked(supabase.rpc).mockReset());

  it('uses GET for the stable RPC and preserves its validated destination', async () => {
    vi.mocked(supabase.rpc).mockResolvedValue({
      data: {
        pending: true,
        club: { id: 'club-1', name: 'Club One' },
        join_path: '/hub/club-arena/invite/club-1',
      },
      error: null,
    } as never);
    expect(await getPendingClubInvite()).toMatchObject({
      clubId: 'club-1',
      inAppPath: '/invite/club-1',
    });
    expect(supabase.rpc).toHaveBeenCalledWith('fn_club_invite_pending', undefined, { get: true });
  });

  it('keeps absent or invalid invites absent and exposes lookup failures', async () => {
    for (const data of [
      null,
      { pending: false },
      { pending: true, club: { id: 'club-1' }, join_path: 'https://evil.example' },
    ]) {
      vi.mocked(supabase.rpc).mockResolvedValue({ data, error: null } as never);
      expect(await getPendingClubInvite()).toBeNull();
    }
    vi.mocked(supabase.rpc).mockResolvedValue({
      data: null,
      error: { message: 'Lookup Refused' },
    } as never);
    await expect(getPendingClubInvite()).rejects.toThrow('Lookup Refused');
  });
});

describe('invite codes', () => {
  it('accepts only the 7-character database alphabet', () => {
    expect(normalizeInviteCode(' abc2345 ')).toBe('ABC2345');
    for (const bad of ['ABC234', 'ABCI234', 'ABCO234', 'ABC0234', 'ABC1234', '', null, 7]) {
      expect(normalizeInviteCode(bad)).toBeNull();
    }
  });

  it('turns only a Club Arena web path into an in-app path', () => {
    expect(toInAppJoinPath('/hub/club-arena/invite/c1?ref=9&i=ABC2345')).toBe(
      '/invite/c1?ref=9&i=ABC2345'
    );
    expect(toInAppJoinPath('https://evil.example/hub/club-arena/x')).toBeNull();
    expect(toInAppJoinPath('//evil.example')).toBeNull();
    expect(toInAppJoinPath(null)).toBeNull();
  });
});

describe('the stored invite: first link wins for 30 days', () => {
  beforeEach(() => clearPendingInviteCode());

  it('keeps the first code and ignores a second, writing both localStorage and sp_club_invite cookie', () => {
    const t = Date.now();
    rememberInviteCode('ABC2345', t - 2000);
    rememberInviteCode('XYZ6789', t - 1000);
    expect(readPendingInviteCode()).toEqual({ code: 'ABC2345', firstSeen: Math.trunc(t - 2000) });
    expect(document.cookie).toContain(`${CLUB_INVITE_COOKIE_NAME}=ABC2345.${Math.trunc(t - 2000)}`);
  });

  it('reads sp_club_invite cookie when localStorage is empty (World Hub -> Club Arena handoff)', () => {
    const t = Math.trunc(Date.now() - 5000);
    rememberInviteCode('ABC2345', t);
    window.localStorage.removeItem(CLUB_INVITE_STORAGE_KEY);
    expect(readPendingInviteCode()).toEqual({ code: 'ABC2345', firstSeen: t });
  });

  it('expires after 30 days, and then a new link may replace it', () => {
    window.localStorage.setItem(
      CLUB_INVITE_STORAGE_KEY,
      JSON.stringify({ code: 'ABC2345', firstSeen: Date.now() - CLUB_INVITE_TTL_MS - 1 })
    );
    expect(readPendingInviteCode()).toBeNull();
    rememberInviteCode('XYZ6789');
    expect(readPendingInviteCode()?.code).toBe('XYZ6789');
  });
});

describe('a signed-out recipient goes to Create Account first', () => {
  it('carries the code, the referral number and the way back', () => {
    const url = inviteSignupUrl('/invite/c1', '?ref=300&i=ABC2345');
    const q = new URLSearchParams(url.split('?')[1]);
    expect(url.startsWith('/auth/signup?')).toBe(true);
    expect(q.get('invite')).toBe('ABC2345');
    expect(q.get('ref')).toBe('300');
    expect(q.get('redirect')).toBe('/hub/club-arena/invite/c1?ref=300&i=ABC2345');
  });

  it('an older ?ref= link still reaches signup with its way back', () => {
    const q = new URLSearchParams(inviteSignupUrl('/invite/jaqk', '?ref=77').split('?')[1]);
    expect(q.get('invite')).toBeNull();
    expect(q.get('ref')).toBe('77');
    expect(q.get('redirect')).toBe('/hub/club-arena/invite/jaqk?ref=77');
  });

  it('the invite route renders the signup redirect instead of the login bounce', () => {
    const app = src('src/App.tsx');
    const route = app.slice(
      app.indexOf('path="invite/:clubId"'),
      app.indexOf('path="invite/:clubId"') + 200
    );
    expect(route).toContain('<AuthGuard publicFallback={<InviteSignupRedirect />}>');
  });
});

describe('the short link opens in the app', () => {
  it('smarter.poker/i/<CODE> and clubarena://i/<CODE> reach the in-app /i/:code route', () => {
    expect(parseAppUrl('https://smarter.poker/i/ABC2345')?.path).toBe('/i/ABC2345');
    expect(parseAppUrl('https://www.smarter.poker/i/ABC2345/')?.path).toBe('/i/ABC2345');
    expect(parseAppUrl('clubarena://i/ABC2345')?.path).toBe('/i/ABC2345');
    expect(parseAppUrl('https://smarter.poker/i/../../x')).toBeNull();
  });

  it('the route is registered', () => {
    const app = src('src/App.tsx');
    const route = app.slice(app.indexOf('path="/i/:code"'), app.indexOf('path="/i/:code"') + 200);
    // Signed out, the short link goes to Create Account first, like /invite.
    expect(route).toContain('<AuthGuard publicFallback={<InviteSignupRedirect />}>');
    expect(route).toContain('<InviteCodePage />');
  });
});

describe('the lobby button shares the sender’s own link', () => {
  it('opens the share sheet rather than building a ?ref= URL', () => {
    const home = src('src/pages/ClubHomePage.tsx');
    expect(home).toContain('setShowShareSheet(true)');
    expect(home).toContain('<ShareInviteSheet');
    expect(home).not.toContain('/hub/club-arena/invite/${club.id}${refQuery}');
  });

  it('the sheet uses the short link, a QR code and the sender’s stats', () => {
    const sheet = src('src/components/club/ShareInviteSheet.tsx');
    expect(sheet).toContain('getMyInviteLink(clubId)');
    expect(sheet).toContain('<QRCodeSVG value={link.shortUrl}');
    expect(sheet).toContain('getMyInviteStats(clubId)');
    expect(sheet).toContain('getClubInviteStats(clubId)');
    expect(sheet).toContain("reportError(err, 'ShareInviteSheet.link')");
  });

  it('the share text is signed with the alias', () => {
    expect(inviteShareText('KingFish', 'Club JAQK', 77777)).toBe(
      'KingFish Invited You To Join Club JAQK On Smarter.Poker!'
    );
  });
});

describe('the join page claims before it joins', () => {
  it('claims the short code (or the stored one) and joins with the claimed inviter', () => {
    const page = src('src/pages/InvitePage.tsx');
    expect(page).toContain("normalizeInviteCode(searchParams.get('i'))");
    expect(page).toContain('await claimInvite(');
    expect(page.indexOf('await claimInvite(')).toBeLessThan(page.indexOf(".from('club_members')"));
    expect(page).toContain('referralCode: effectiveRef');
  });

  it('a player who still owes a join is forwarded to it from the arena home', () => {
    expect(src('src/pages/HomePage.tsx')).toContain('<PendingInviteForward />');
    expect(src('src/components/home/PendingInviteForward.tsx')).toContain('getPendingClubInvite()');
  });
  it('the share sheet renders at the document root, above the club header and footer', () => {
    // Inside the club page it sat in a z-index:1 stacking context: the header
    // covered its close control and the footer covered Share and Close.
    const sheet = src('src/components/club/ShareInviteSheet.tsx');
    expect(sheet).toContain("import { createPortal } from 'react-dom';");
    expect(sheet).toMatch(/return createPortal\(\s*<div className="referral-overlay"/);
    expect(sheet).toMatch(/<\/div>,\s*document\.body\s*\);/);
  });
});

/* Deep sweep, 2026-10-15. */
describe('share & invite deep sweep', () => {
  beforeEach(() => window.localStorage.clear());

  it('asks the database about a pending invite at most once per browser session', () => {
    const fwd = src('src/components/home/PendingInviteForward.tsx');
    // The slot is spent on a real answer (pending or not), never on a failed read.
    const spend = fwd.indexOf(
      "window.sessionStorage.setItem(PENDING_INVITE_SHOWN_KEY, pending ? pending.clubId : 'checked')"
    );
    expect(spend).toBeGreaterThan(fwd.indexOf('getPendingClubInvite()'));
    expect(spend).toBeLessThan(fwd.indexOf('.catch('));
    // A pending invite is still forwarded to.
    expect(fwd).toContain('navigate(pending.inAppPath)');
  });

  it('offers no Share & Invite in the automatic Diamond Arena', () => {
    const home = src('src/pages/ClubHomePage.tsx');
    expect(home).toMatch(/onShare=\{[\s\S]{0,400}?isAutomaticArena\s*\?\s*undefined/);
    expect(home).toContain('{club && !isAutomaticArena && (\n        <ShareInviteSheet');
    const card = src('src/components/club-buttons/ClubIdentityCard.tsx');
    expect(card).toContain('{!onShare ? null : arenaStats ? (');
  });

  it('opens the system share sheet on the app build', () => {
    const sheet = src('src/components/club/ShareInviteSheet.tsx');
    /* 2026-11-14: src/lib/share.ts owns the ladder (native sheet, Web Share,
       then the copy); the sheet names its source and its exact copied form. */
    expect(sheet).toContain("source: 'ShareInviteSheet.share',");
    expect(sheet).toContain('clipboardText: `${shareText}\\n\\n${link.shortUrl}`,');
    const door = src('src/lib/share.ts');
    expect(door).toContain("const { nativeShareText } = await import('./native/share');");
    expect(door).toContain('if (IS_NATIVE_BUILD && isNativePlatform()) {');
    expect(door).toContain("if (n && typeof n.share === 'function') {");
    expect(src('src/lib/native/share.ts')).toContain('export async function nativeShareText(');
  });

  it('every remaining share surface hands out the sender’s short link, ref as fallback', () => {
    const modal = src('src/components/agent/PlayerInviteModal.tsx');
    expect(modal).toContain('link = (await getMyInviteLink(resolvedClubId)).shortUrl;');
    // Only for the agent's own link: the RPC credits the caller.
    expect(modal).toContain('sessionData.session?.user?.id === agentUserId');
    expect(modal).toContain('/hub/club-arena/invite/${resolvedClubId}?ref=${ref}');

    const settings = src('src/pages/ClubSettingsPage.tsx');
    expect(settings).toContain('.then((uuid) => getMyInviteLink(uuid))');
    expect(settings).toContain('shortInvite && shortInvite.scope === ownerScope');
    expect(settings).toContain('/hub/club-arena/invite/${clubId}?ref=${playerNumber}');

    const promos = src('src/pages/PromotionsPage.tsx');
    expect(promos).toContain('.then((uuid) => getMyInviteLink(uuid))');
    expect(promos).toContain('shortInvite && shortInvite.scope === inviteScope');
    expect(promos).toContain('/hub/club-arena/invite/${clubId}?ref=${referralCode}');
  });

  it('reads the code from the short-link path as well as ?i=', () => {
    expect(inviteCodeFromLocation('/i/abc2345', '')).toBe('ABC2345');
    expect(inviteCodeFromLocation('/hub/club-arena/i/ABC2345/', '')).toBe('ABC2345');
    expect(inviteCodeFromLocation('/invite/c1', '?i=XYZ6789')).toBe('XYZ6789');
    expect(inviteCodeFromLocation('/invite/c1', '?ref=9')).toBeNull();
    const q = new URLSearchParams(inviteSignupUrl('/i/ABC2345', '').split('?')[1]);
    expect(q.get('invite')).toBe('ABC2345');
    expect(q.get('redirect')).toBe('/hub/club-arena/i/ABC2345');
  });

  it('sends a signed-out player in the app to Create Account, not Sign In', () => {
    const redirect = src('src/components/auth/InviteSignupRedirect.tsx');
    expect(redirect).toContain(
      'signInUrl(`${location.pathname}${location.search}`, { signup: true })'
    );
    expect(src('src/lib/signIn.ts')).toContain("if (opts.signup) params.push('mode=signup');");
    const auth = src('src/pages/AuthPage.tsx');
    expect(auth).toContain("requested === 'signup' ? 'signup' : 'login'");
    expect(auth).toContain('...inviteSignupMetadata(afterSignIn),');
  });

  it('the in-app sign-up carries the invite like the web sign-up does', () => {
    clearPendingInviteCode();
    const fromPath = inviteSignupMetadata('/i/ABC2345');
    expect(fromPath.club_invite_code).toBe('ABC2345');
    expect(Number.isNaN(Date.parse(fromPath.club_invite_first_seen))).toBe(false);
    expect(fromPath.club_join_path).toBe('/hub/club-arena/i/ABC2345');

    const t = Date.now() - 5000;
    rememberInviteCode('XYZ6789', t);
    const fromQuery = inviteSignupMetadata('/invite/c1?ref=9&i=XYZ6789');
    expect(fromQuery).toEqual({
      club_invite_code: 'XYZ6789',
      club_invite_first_seen: new Date(t).toISOString(),
      club_join_path: '/hub/club-arena/invite/c1?ref=9&i=XYZ6789',
    });

    // Not an invite page: only the code this device is carrying, no join path.
    expect(inviteSignupMetadata('/')).toEqual({
      club_invite_code: 'XYZ6789',
      club_invite_first_seen: new Date(t).toISOString(),
    });
    clearPendingInviteCode();
    expect(inviteSignupMetadata('/')).toEqual({});
  });
});
