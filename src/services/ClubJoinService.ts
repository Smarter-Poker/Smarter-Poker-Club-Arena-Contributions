import type { ArenaAccessContext } from '../../server/src/domain/ArenaContext';
import { supabase } from '../lib/supabase';
import { SHARK_CLUB_ID } from '../lib/constants';
import { masterBus } from '../core/MasterBus';
import { ClubEntryTrustService } from './ClubEntryTrustService';
import { publicOrigin, WEB_ORIGIN } from '../lib/appBase';
import { normalizeInviteCode } from '../lib/inviteCode';
import { claimInvite, readPendingInviteCode, resolveInviteCode } from './ClubInviteService';
import { isJoinableClubCode } from '../utils/clubCode';
import { isEntityId } from '../utils/entityId';
import { reportError } from '../utils/errorReporter';

const PENDING_JOIN_KEY = 'club-arena:pending-join:v1';
const CLUB_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/i;

export interface ClubJoinPreview {
  found: boolean;
  arena_context?: ArenaAccessContext;
  automatic_membership?: boolean;
  id?: string;
  club_id?: number;
  slug?: string;
  name?: string;
  description?: string | null;
  logo_url?: string | null;
  member_count?: number;
  member_display_total?: number | null;
  active_display_total?: number | null;
  requires_approval?: boolean;
  membership_status?: string | null;
  invite?: JoinInvitation;
}

export interface ClubJoinResult {
  success: boolean;
  arena_context?: ArenaAccessContext;
  automatic_membership?: boolean;
  code?: string;
  error?: string;
  club?: { id: string; club_id: number; slug?: string; name: string; logo_url?: string | null };
  membership?: Record<string, unknown>;
  status?: string;
  invitation_redeemed?: boolean;
}

/** Identifiers accepted by the authoritative join RPC: code, UUID, or safe slug. */
export function isClubJoinIdentifier(value: string | null | undefined): value is string {
  const normalized = value?.trim() || '';
  return isJoinableClubCode(normalized) || isEntityId(normalized) || CLUB_SLUG_RE.test(normalized);
}

export interface JoinInvitation {
  code: string;
  firstSeen: number;
}

interface PendingJoin {
  invite?: JoinInvitation;
  accountId?: string;
  identifier: string;
  referralCode: string | null;
  requestId: string;
  createdAt: number;
}

interface JoinTarget {
  identifier: string;
  referralCode: string | null;
}

type JoinInput = JoinTarget | { inviteCode: string };

function readJoinTarget(url: URL): JoinTarget | null {
  const match = /^\/(?:hub\/club-arena\/)?invite\/([^/]+)\/?$/i.exec(url.pathname);
  if (!match) return null;
  const identifier = decodeURIComponent(match[1]);
  return isClubJoinIdentifier(identifier)
    ? { identifier, referralCode: url.searchParams.get('ref') }
    : null;
}

export function parseClubJoinInput(input: string): JoinInput | null {
  const value = input.trim();
  if (isJoinableClubCode(value)) return { identifier: value, referralCode: null };
  if (!value || value.includes('\\')) return null;
  try {
    const url = new URL(value, publicOrigin());
    if (
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      url.username ||
      url.password ||
      (url.origin !== WEB_ORIGIN && url.origin !== publicOrigin())
    )
      return null;
    const short = /^\/(?:hub\/club-arena\/)?i\/([^/]+)\/?$/i.exec(url.pathname);
    const target = readJoinTarget(url);
    if (short || (target && url.searchParams.has('i'))) {
      const inviteCode = normalizeInviteCode(short ? short[1] : url.searchParams.get('i'));
      return inviteCode ? { inviteCode } : null;
    }
    if (target) return target;
    const code = url.searchParams.get('c');
    // The old owner share used /clubs?join=true&c=, and the list uses /clubs-list.
    // Also accept a bare query or an explicit join/invite route inside either app base.
    const queryEntry = /^(?:\/hub\/club-arena)?(?:\/(?:clubs(?:-list)?|join|invite))?\/?$/i;
    if (code && isJoinableClubCode(code) && queryEntry.test(url.pathname)) {
      return { identifier: code, referralCode: url.searchParams.get('ref') };
    }
  } catch {
    return null;
  }
  return null;
}

async function resolveInvitationTarget(code: string): Promise<JoinTarget | null> {
  const resolved = await resolveInviteCode(code, false);
  return resolved && readJoinTarget(new URL(resolved.inAppPath, WEB_ORIGIN));
}

async function previewClubInvitation(invite: JoinInvitation): Promise<ClubJoinPreview> {
  const target = await resolveInvitationTarget(invite.code);
  if (!target) return { found: false };
  const preview = await previewClubJoin(target.identifier);
  if (!preview.found || preview.id !== target.identifier) return { found: false };

  // A first touch may still live only in the World Hub cookie on this browser.
  // It has priority only for its own club. Freeze the choice in the confirmed request.
  const pending = readPendingInviteCode();
  if (pending && pending.code !== invite.code && pending.firstSeen <= invite.firstSeen) {
    const earlier = await resolveInvitationTarget(pending.code);
    if (earlier?.identifier === target.identifier) return { ...preview, invite: pending };
  }
  return { ...preview, invite };
}

export async function previewClubJoin(identifier: string): Promise<ClubJoinPreview> {
  const startedAt = performance.now();
  const { data, error } = await supabase.rpc('fn_preview_club_join', {
    p_identifier: identifier.trim(),
  });
  ClubEntryTrustService.track('join', 'previewed', {
    outcome: error || !data?.found ? 'failed' : 'succeeded',
    durationMs: Math.round(performance.now() - startedAt),
    metadata: error ? { error_code: error.code || 'unknown' } : undefined,
  });
  if (error) throw new Error(error.message || 'Could not look up that club.');
  const preview = (data || { found: false }) as ClubJoinPreview;
  if (Number(preview.club_id) !== SHARK_CLUB_ID) return preview;

  const totals = await import('./KingsClubDisplayService')
    .then(({ readKingsClubDisplayTotals }) => readKingsClubDisplayTotals())
    .catch((error) => {
      reportError(error, 'ClubJoinService.kingsDisplayTotals');
      return null;
    });
  return {
    ...preview,
    member_display_total: totals?.member_total ?? null,
    active_display_total: totals?.active_total ?? null,
  };
}

function savePending(value: PendingJoin | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (value) window.localStorage.setItem(PENDING_JOIN_KEY, JSON.stringify(value));
    else window.localStorage.removeItem(PENDING_JOIN_KEY);
  } catch {
    // Storage can be unavailable in private browsing; the RPC remains idempotent
    // for the lifetime of the current call even when recovery cannot persist.
  }
}

export async function joinClubByIdentifier(options: {
  identifier: string;
  referralCode?: string | null;
  requestId?: string;
  invite?: JoinInvitation;
  accountId?: string;
}): Promise<ClubJoinResult> {
  const startedAt = performance.now();
  const pending: PendingJoin = {
    identifier: options.identifier.trim(),
    referralCode: options.referralCode?.trim() || null,
    requestId: options.requestId || crypto.randomUUID(),
    createdAt: Date.now(),
  };
  if (options.invite) {
    const { data, error } = await supabase.auth.getSession();
    if (error) throw error;
    const accountId = data.session?.user.id;
    if (!accountId || (options.accountId && accountId !== options.accountId)) {
      return { success: false, error: 'Sign In With The Account That Confirmed This Invitation.' };
    }
    pending.accountId = accountId;
    pending.invite = options.invite;
    savePending(pending);
  }
  const { getArenaContext } = await import('./ArenaContextService');
  const context = await getArenaContext(pending.identifier);
  if (context?.automaticMembership) {
    const preview = await previewClubJoin(context.arena.id);
    if (
      !preview.found ||
      preview.id !== context.arena.id ||
      !preview.name ||
      preview.club_id == null
    ) {
      throw new Error('Could Not Resolve Diamond Arena');
    }
    savePending(null);
    return {
      success: true,
      status: 'automatic',
      automatic_membership: true,
      arena_context: context,
      club: {
        id: preview.id,
        club_id: preview.club_id,
        slug: preview.slug,
        name: preview.name,
        logo_url: preview.logo_url,
      },
    };
  }
  if (pending.invite) {
    const claim = await claimInvite(pending.invite.code, pending.invite.firstSeen);
    if (!claim.success || claim.status === 'blocked') {
      savePending(null);
      return {
        success: false,
        code: claim.code || claim.status,
        error: claim.error || 'This Invitation Cannot Be Used.',
      };
    }
    if (claim.status === 'already_member') {
      savePending(null);
      if (claim.club?.id === pending.identifier && claim.club.name && claim.club.club_id != null) {
        return { success: true, status: 'already_member', club: claim.club };
      }
      return { success: false, error: 'Could Not Verify Your Existing Club Membership.' };
    }
    // The claim names the winning sender, even when another link was imported.
    const target = claim.joinPath && readJoinTarget(new URL(claim.joinPath, WEB_ORIGIN));
    if (target && target.identifier === pending.identifier && target.referralCode) {
      pending.referralCode = target.referralCode;
    } else {
      savePending(null);
      return { success: false, error: 'Could Not Verify The Club And Sender For This Invitation.' };
    }
  } else {
    savePending(pending);
  }
  const { data, error } = await supabase.rpc('fn_join_club_atomic', {
    p_identifier: pending.identifier,
    p_request_id: pending.requestId,
    p_referral_code: pending.referralCode,
  });
  if (error) {
    ClubEntryTrustService.track('join', 'completed', {
      outcome: 'failed',
      durationMs: Math.round(performance.now() - startedAt),
      metadata: { error_code: error.code || 'unknown' },
    });
    throw new Error(error.message || 'Could not join the club.');
  }
  const result = data as ClubJoinResult;
  savePending(null);
  ClubEntryTrustService.track('join', 'completed', {
    outcome: result?.success ? 'succeeded' : 'failed',
    durationMs: Math.round(performance.now() - startedAt),
    metadata: { status: result?.status || result?.code || 'unknown' },
  });
  if (!result?.success) return result || { success: false, error: 'Could not join the club.' };
  if (result.club?.id) {
    masterBus.emit('CLUB_JOINED', {
      clubId: result.club.id,
      clubName: result.club.name,
      action: 'member_joined',
    });
    // A meaningful moment for notifications: seat offers, tournament starts
    // and club messages now concern this player. The prompt host decides
    // whether an ask is allowed (cool-down, already on, blocked).
    // Loaded lazily: this service is in the entry chunk, the policy is not.
    void import('../lib/pushNudgePolicy')
      .then((m) => m.requestPushNudge('club_joined'))
      .catch(() => {
        /* a nudge is optional; joining the club already succeeded */
      });
  }
  return result;
}

export async function resumePendingClubJoin(): Promise<ClubJoinResult | null> {
  if (typeof window === 'undefined' || !navigator.onLine) return null;
  try {
    const raw = window.localStorage.getItem(PENDING_JOIN_KEY);
    if (!raw) return null;
    const pending = JSON.parse(raw) as PendingJoin;
    if (!pending.requestId || Date.now() - pending.createdAt > 24 * 60 * 60_000) {
      savePending(null);
      return null;
    }
    return joinClubByIdentifier({
      identifier: pending.identifier,
      referralCode: pending.referralCode,
      requestId: pending.requestId,
      invite: pending.invite,
      accountId: pending.accountId,
    });
  } catch {
    return null;
  }
}

export async function cancelClubJoinRequest(clubId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('fn_cancel_club_join_request', { p_club_id: clubId });
  if (error) throw new Error(error.message || 'Could not cancel the request.');
  return data === true;
}

export const ClubJoinService = {
  isValidIdentifier: isClubJoinIdentifier,
  parseInput: parseClubJoinInput,
  preview: previewClubJoin,
  previewInvite: previewClubInvitation,
  join: joinClubByIdentifier,
  resumePending: resumePendingClubJoin,
  cancelRequest: cancelClubJoinRequest,
};
