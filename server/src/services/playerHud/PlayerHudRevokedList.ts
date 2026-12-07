/**
 * THE SMARTER HUD: THE REVOKED LIST (2026-12-06, wave 3 lane A).
 *
 * Platform staff can take the HUD away from one account (fn_player_hud_staff_set_revoked, migration
 * 20261207014051; every change audited in player_hud_staff_audit). The engine reads the list through the
 * service-role function fn_player_hud_revoked_users() and the entitlement (PlayerHudEntitlement.ts) answers a listed
 * viewer EXACTLY like a viewer with no HUD access: 'locked', no trial, nothing metered. The answer carries no sign
 * that the account was revoked rather than simply not entitled.
 *
 * THE READ is the beta list's, to the letter (PlayerHudBetaList.ts: the same class): kept in memory, read at most
 * once a minute, one read at a time, given up after two seconds, a stale list refreshed behind the caller, and on a
 * failed read the LAST GOOD LIST stays in charge.
 *
 * WHAT "NO LIST YET" MEANS. Before any read has ever succeeded nobody can be told apart, so every viewer is treated
 * as revoked (no HUD) until the first good read, exactly as the beta list serves nobody until its first good read.
 * Both lists come from the same database; when it cannot be read the membership read fails too. Never throws.
 */
import { PlayerHudBetaList, type PlayerHudBetaListDeps } from './PlayerHudBetaList.js';

export type PlayerHudRevokedListDeps = PlayerHudBetaListDeps;

export class PlayerHudRevokedList {
  private readonly list: PlayerHudBetaList;

  constructor(deps: PlayerHudRevokedListDeps) {
    this.list = new PlayerHudBetaList(deps);
  }

  /** Is this viewer's HUD access revoked. True while no list has ever been read. Never throws. */
  async isRevoked(userId: string): Promise<boolean> {
    try {
      const listed = await this.list.has(userId);
      if (this.list.stats().listed === null) return true;
      return listed;
    } catch {
      return true;
    }
  }

  stats(): { listed: number | null; reads: number; failed: number } {
    return this.list.stats();
  }
}

/** The production read: the one service-role function, given up when `signal` aborts. */
export function playerHudRevokedListRead(client: {
  rpc(fn: string): {
    abortSignal(signal: AbortSignal): PromiseLike<{ data: unknown; error: unknown }>;
  };
}): PlayerHudRevokedListDeps['read'] {
  return async (signal) => {
    const { data, error } = await client
      // the literal name, so tests/every-rpc-the-engine-calls-is-one-the-engine-may-execute.law.test.ts reads it
      .rpc('fn_player_hud_revoked_users')
      .abortSignal(signal);
    // any error, a database without the function included, is a failed read: the last good list, or no HUD
    if (error) throw error;
    return data;
  };
}
