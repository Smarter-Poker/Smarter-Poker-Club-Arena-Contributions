import {
  getAdminSeatCashoutReceipt,
  getSeatCashoutReceipt,
  type AdminDepartureAuthority,
} from '../services/supabase/seats.js';
/**
 * Admin handlers — Bible V8 §6.17: pause / resume table dealing.
 *
 * Extracted Phase U3.3 (2026-04-23). Byte-identical.
 *
 * `POST /admin/pause`  — Body: `{ tableId, reason? }`
 * `POST /admin/resume` — Body: `{ tableId }`
 * `POST /admin/kick`   — Body: `{ tableId, userId, reason? }` (Round 68)
 */

import type { IncomingMessage, ServerResponse } from 'http';
import { sendJSON } from '../http/respond.js';
import { authenticateRequest } from '../http/auth.js';
import { readBody } from '../http/body.js';
import { reportError } from '../services/errorReporter.js';
import { supabase } from '../services/supabase.js';

export interface AdminDeps {
  gameServer: {
    getTableEngine(tableId: string):
      | {
          adminPause(reason?: string): unknown;
          adminResume(): unknown;
          leaveTable(
            userId: string,
            opts?: {
              forced?: boolean;
              occupancyId?: string;
              seatNumber?: number;
              admin?: AdminDepartureAuthority;
            }
          ):
            | { success: boolean; [k: string]: unknown }
            | Promise<{ success: boolean; [k: string]: unknown }>;
        }
      | null
      | undefined;
  };
}

/**
 * Platform staff, exactly as the database answers it: fn_is_platform_admin()
 * is profiles.role in ('admin', 'superadmin', 'god'). The engine reads the
 * caller's role with the service client, so it states the same list here.
 */
const PLATFORM_STAFF_ROLES = ['admin', 'superadmin', 'god'];

/**
 * A staff role counts only on a membership that is in force (review F4.7,
 * 2026-12-08). The role lookups below read `club_members.role` with no status
 * filter, so a suspended, removed or left member whose row kept its role could
 * still pause, resume and kick. The same two statuses the observer gate
 * (TableViewerAccess) accepts; a read error still refuses.
 */
const ACTIVE_MEMBER_STATUSES = ['active', 'approved'];

/**
 * A table in the Diamond Arena, by the arena its club row names. Anything that
 * says Diamonds is treated as the arena: at such a table the club-role checks
 * below must never be the authority, so an arena row that is not the platform
 * shape is refused by the staff check rather than handed to a club role.
 */
function isDiamondArenaTable(tableRow: { arena?: unknown }): boolean {
  const arena = tableRow.arena as { asset?: unknown } | null | undefined;
  return !!arena && typeof arena === 'object' && arena.asset === 'diamonds';
}

/**
 * SECURITY (Audit 2026-08-04, finding S1): shared authorization gate for all
 * table-admin actions. Previously pause/resume only checked that the caller
 * held a valid JWT — ANY authenticated user could freeze/unfreeze dealing on
 * ANY table by id. This resolves the caller's club role the same way kick does
 * (owner / admin / super_agent in the club that owns the table).
 *
 * Returns the verified caller + club on success, or a ready-to-send error.
 */
async function authorizeTableAdmin(
  req: IncomingMessage,
  tableId: string | undefined,
  verifiedAuth?: { userId: string }
): Promise<
  | { ok: true; userId: string; clubId: string; tournamentId: string | null }
  | { ok: false; status: number; error: string }
> {
  const auth = verifiedAuth ?? (await authenticateRequest(req));
  if (!auth) return { ok: false, status: 401, error: 'Authentication required' };
  if (!tableId) return { ok: false, status: 400, error: 'Missing tableId' };

  const { data: tableRow, error: tErr } = await supabase
    .from('tables')
    .select(
      'club_id, union_id, tournament_id, arena:clubs!fk_tables_club_id(id, asset, is_platform, union_id)'
    )
    .eq('id', tableId)
    .maybeSingle();
  if (tErr || !tableRow?.club_id) {
    return { ok: false, status: 404, error: 'Table or club not found' };
  }

  // DIAMOND PHASE 10 (2026-09-29): the Diamond Arena has no club operators.
  // Its only club_members rows are automatic players, so the club-role checks
  // below refused everyone at a Diamond table, staff included, and pause,
  // resume and kick did nothing in the arena. Platform staff run the arena and
  // nobody else does: at a Diamond table the caller's platform role is the
  // whole answer, and a club role (which the arena cannot have) never is.
  if (isDiamondArenaTable(tableRow)) {
    const { data: profile, error: pErr } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', auth.userId)
      .maybeSingle();
    if (pErr || !profile || !PLATFORM_STAFF_ROLES.includes(String(profile.role))) {
      return { ok: false, status: 403, error: 'Platform staff required' };
    }
    return {
      ok: true,
      userId: auth.userId,
      clubId: tableRow.club_id,
      tournamentId: tableRow.tournament_id ?? null,
    };
  }

  // P2-4 (2026-08-20): union-owned tables carry the union's container club as
  // club_id (UNION LAW), so a member club's admin has no club_members row for
  // that club and every admin action returned 403. For union tables,
  // authorize the union owner, union admins, and admin-tier members of ANY
  // member club of that union.
  if (tableRow.union_id) {
    const { data: unionRow } = await supabase
      .from('unions')
      .select('owner_id')
      .eq('id', tableRow.union_id)
      .maybeSingle();
    if (unionRow?.owner_id === auth.userId) {
      return {
        ok: true,
        userId: auth.userId,
        clubId: tableRow.club_id,
        tournamentId: tableRow.tournament_id ?? null,
      };
    }
    const { data: unionAdmin } = await supabase
      .from('union_admins')
      .select('user_id')
      .eq('union_id', tableRow.union_id)
      .eq('user_id', auth.userId)
      .maybeSingle();
    if (unionAdmin) {
      return {
        ok: true,
        userId: auth.userId,
        clubId: tableRow.club_id,
        tournamentId: tableRow.tournament_id ?? null,
      };
    }
    /* THIS IS AN AUTHORIZATION READ, AND IT WAS CAPPED (fixed 2026-08-27).
       It lists the clubs in a union so the caller's role in one of them can
       grant access. At `.limit(100)` a union with 101 clubs would silently
       drop the last one, and a legitimate admin of that club would be DENIED
       - a permission failure that looks like a bug in their account rather
       than a truncated query, and one that only appears once a union grows.
       Unions hold 2 clubs today, so this was latent; an auth path is the last
       place to leave a "big enough for now" number. Ordered because paging an
       unordered read can skip a row, and skipping a row here is the denial
       this is fixing. */
    const memberClubs: Array<{ club_id?: string }> = [];
    for (let page = 0; ; page++) {
      if (page > 1000) {
        reportError(
          new Error('[admin] union club paging did not terminate'),
          'admin.union_clubs_paging_runaway'
        );
        break;
      }
      const { data: chunk } = await supabase
        .from('union_clubs')
        .select('club_id')
        .eq('union_id', tableRow.union_id)
        .order('club_id', { ascending: true })
        .range(page * 1000, page * 1000 + 999);
      if (!chunk || chunk.length === 0) break;
      memberClubs.push(...chunk);
      if (chunk.length < 1000) break;
    }
    const clubIds = memberClubs.map((r) => r.club_id).filter(Boolean);
    if (clubIds.length > 0) {
      const { data: roles } = await supabase
        .from('club_members')
        .select('club_id, role')
        .eq('user_id', auth.userId)
        .in('status', ACTIVE_MEMBER_STATUSES)
        .in('club_id', clubIds);
      const adminRow = (roles ?? []).find((r) =>
        ['owner', 'co_owner', 'admin', 'super_agent'].includes(String(r.role))
      );
      if (adminRow) {
        return {
          ok: true,
          userId: auth.userId,
          clubId: tableRow.club_id,
          tournamentId: tableRow.tournament_id ?? null,
        };
      }
    }
    return { ok: false, status: 403, error: 'Union admin role required' };
  }

  const { data: membership, error: mErr } = await supabase
    .from('club_members')
    .select('role')
    .eq('club_id', tableRow.club_id)
    .eq('user_id', auth.userId)
    .in('status', ACTIVE_MEMBER_STATUSES)
    .maybeSingle();
  if (mErr || !membership) {
    return { ok: false, status: 403, error: 'Not a club member' };
  }
  // Admin tier = owner OR co_owner OR admin OR super_agent (matches kick /
  // waitlist / lobby). co_owner was missing from both lists in this file, which
  // made it the only role in the seven that a promotion could grant and the
  // engine would then refuse - a co-owner could not pause, resume or kick.
  if (!['owner', 'co_owner', 'admin', 'super_agent'].includes(String(membership.role))) {
    return { ok: false, status: 403, error: 'Admin role required' };
  }
  return {
    ok: true,
    userId: auth.userId,
    clubId: tableRow.club_id,
    tournamentId: tableRow.tournament_id ?? null,
  };
}

export async function handleAdminPause(
  req: IncomingMessage,
  res: ServerResponse,
  deps: AdminDeps
): Promise<void> {
  try {
    const body = JSON.parse(await readBody(req));
    const authz = await authorizeTableAdmin(req, body.tableId);
    if (!authz.ok) return sendJSON(res, authz.status, { success: false, error: authz.error });
    const engine = deps.gameServer.getTableEngine(body.tableId);
    if (!engine) return sendJSON(res, 404, { success: false, error: 'Table engine not found' });
    return sendJSON(res, 200, engine.adminPause(body.reason));
  } catch (err: unknown) {
    reportError(err, 'HTTP.admin_pause_error');
    return sendJSON(res, 500, { success: false, error: 'Invalid request body' });
  }
}

export async function handleAdminResume(
  req: IncomingMessage,
  res: ServerResponse,
  deps: AdminDeps
): Promise<void> {
  try {
    const body = JSON.parse(await readBody(req));
    const authz = await authorizeTableAdmin(req, body.tableId);
    if (!authz.ok) return sendJSON(res, authz.status, { success: false, error: authz.error });
    const engine = deps.gameServer.getTableEngine(body.tableId);
    if (!engine) return sendJSON(res, 404, { success: false, error: 'Table engine not found' });
    return sendJSON(res, 200, engine.adminResume());
  } catch (err: unknown) {
    reportError(err, 'HTTP.admin_resume_error');
    return sendJSON(res, 500, { success: false, error: 'Invalid request body' });
  }
}

/**
 * Round 68: POST /admin/kick — Admin removes a player from a table.
 * Body: { tableId, userId, reason? }
 *
 * Auth flow:
 *  1. Caller's JWT is valid
 *  2. Caller is an owner / admin / manager in the club that owns the table
 *
 * Cash-table side effect: calls engine.leaveTable(targetUserId), which
 * auto-folds mid-hand, cashes out between hands, and writes the seat_left
 * event so all clients re-render. Tournament entries are deliberately refused:
 * before start they leave through the exact unregister/ticket-return authority,
 * and after start they remain in the field and blind out.
 *
 * Audit: verified authority is persisted with the accepted departure before
 * cashout; the original occupancy receipt proves the financial outcome.
 */
export async function handleAdminKick(
  req: IncomingMessage,
  res: ServerResponse,
  deps: AdminDeps,
  occupancyBound = false
): Promise<void> {
  try {
    const body = JSON.parse(await readBody(req));
    if (!body || typeof body !== 'object' || Array.isArray(body))
      return sendJSON(res, 400, { success: false, error: 'Invalid Removal Request' });
    const {
      tableId,
      userId: targetUserId,
      occupancyId,
      seatNumber,
    } = body as {
      tableId?: string;
      userId?: string;
      reason?: string;
      occupancyId?: string;
      seatNumber?: number;
    };
    if (!tableId || !targetUserId) {
      return sendJSON(res, 400, { success: false, error: 'Missing tableId or userId' });
    }

    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (
      occupancyBound &&
      (!uuid.test(tableId) ||
        !uuid.test(targetUserId) ||
        typeof occupancyId !== 'string' ||
        !uuid.test(occupancyId) ||
        !Number.isInteger(seatNumber) ||
        seatNumber! < 0)
    ) {
      return sendJSON(res, 400, { success: false, error: 'Original Seat Identity Required' });
    }
    const identity = occupancyBound
      ? { protocol: 'seat-occupancy-v1', occupancyId, seatNumber }
      : {};
    const verifiedAuth = await authenticateRequest(req);
    if (!verifiedAuth)
      return sendJSON(res, 401, { success: false, error: 'Authentication required' });
    if (occupancyBound) {
      // A committed original action remains replayable after table deletion.
      // This lookup cannot authorize a new action or another actor's receipt.
      const previous = await getAdminSeatCashoutReceipt(
        verifiedAuth.userId,
        targetUserId,
        tableId,
        seatNumber!,
        occupancyId!
      );
      if (previous)
        return sendJSON(res, 200, {
          ...identity,
          success: true,
          immediate: true,
          cashout: previous,
          kicked_by: verifiedAuth.userId,
          target_user_id: targetUserId,
        });
    }
    // Every new action still requires current club-admin authorization.
    const authz = await authorizeTableAdmin(req, tableId, verifiedAuth);
    if (!authz.ok) return sendJSON(res, authz.status, { success: false, error: authz.error });
    const callerUserId = authz.userId;
    const clubId = authz.clubId;

    if (authz.tournamentId) {
      return sendJSON(res, 409, {
        success: false,
        error:
          'Tournament Players Can Only Be Removed Before The Tournament Starts Through Tournament Registration Management.',
      });
    }

    if (!occupancyBound) {
      return sendJSON(res, 200, {
        success: false,
        code: 'SEAT_OCCUPANCY_REQUIRED',
        error: 'Reload the table before removing a player.',
        reloadRequired: true,
      });
    }

    if (occupancyBound) {
      const previous = await getSeatCashoutReceipt(
        targetUserId,
        tableId,
        seatNumber!,
        occupancyId!
      );
      if (previous)
        return sendJSON(res, 200, {
          ...identity,
          success: true,
          immediate: true,
          cashout: previous,
          target_user_id: targetUserId,
        });
    }
    const engine = deps.gameServer.getTableEngine(tableId);
    if (!engine) {
      return sendJSON(res, 404, { success: false, error: 'Table engine not found' });
    }

    const reasonText = (body as { reason?: unknown }).reason ?? 'admin kick';
    if (typeof reasonText !== 'string' || !reasonText.trim() || reasonText.length > 2000)
      return sendJSON(res, 400, { success: false, error: 'Invalid Removal Reason' });

    // CHIP CONTINUITY: a kick is a system exit. The stay clock never blocks it;
    // the session still closes and the rejoin floor is still written.
    const result = await engine.leaveTable(targetUserId, {
      forced: true,
      admin: { actorId: callerUserId, clubId, reason: reasonText },
      ...(occupancyBound ? { occupancyId, seatNumber } : {}),
    });
    if (!result.success)
      return sendJSON(res, 400, { ...result, ...identity, target_user_id: targetUserId });
    const cashout =
      occupancyBound && result.immediate === true && result.tournament !== true
        ? await getSeatCashoutReceipt(targetUserId, tableId, seatNumber!, occupancyId!)
        : null;
    if (occupancyBound && result.immediate === true && result.tournament !== true && !cashout) {
      return sendJSON(res, 503, {
        ...identity,
        success: false,
        error: 'Cashout Outcome Could Not Be Confirmed',
      });
    }

    return sendJSON(res, result.success ? 200 : 400, {
      ...result,
      ...identity,
      ...(occupancyBound ? { cashout } : {}),
      kicked_by: callerUserId,
      target_user_id: targetUserId,
    });
  } catch (err: unknown) {
    reportError(err, 'HTTP.admin_kick_error');
    return sendJSON(res, 500, { success: false, error: 'Failed to kick player' });
  }
}

export async function handleAdminKickOccupancy(
  req: IncomingMessage,
  res: ServerResponse,
  deps: AdminDeps
): Promise<void> {
  return handleAdminKick(req, res, deps, true);
}
