import { useEffect, useRef, type MutableRefObject } from 'react';
import ClubRosterService, {
  MemberAccessDeniedError,
  type MemberDetail,
  type RosterMember,
} from '../services/ClubRosterService';
import { reportError } from '../utils/errorReporter';
import { lastDaysRange } from '../lib/clubDataDay';

type WalletRow = Pick<
  RosterMember,
  | 'user_id'
  | 'chip_balance'
  | 'chip_balance_text'
  | 'player_wallet'
  | 'player_wallet_text'
  | 'agent_wallet'
  | 'agent_wallet_text'
  | 'promo_wallet'
  | 'promo_wallet_text'
  | 'can_view_financials'
>;
type WalletPatch = Omit<WalletRow, 'user_id'>;
type FieldPatchEntry = { revision: number; value: WalletPatch[keyof WalletPatch] };
type FieldPatchMap = Partial<Record<keyof WalletPatch, FieldPatchEntry>>;
type Pending = { controller: AbortController; queued: boolean };

function sameId(a: string | null | undefined, b: string | null | undefined): boolean {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase());
}

/** Wallet signals update only authorized loaded rows, without restarting pagination. */
export function useRosterWalletUpdates<T extends WalletRow>(
  scopeKey: string,
  clubId: string | null,
  rows: MutableRefObject<T[]>,
  publish: (rows: T[]) => void,
  onFailure: () => void,
  onAccessDenied?: (detail: MemberDetail | null, userId: string) => void
) {
  const scopeRef = useRef({
    key: scopeKey,
    revision: 0,
    patches: new Map<string, FieldPatchMap>(),
    pending: new Map<string, Pending>(),
  });
  if (scopeRef.current.key !== scopeKey) {
    for (const request of scopeRef.current.pending.values()) request.controller.abort();
    scopeRef.current = { key: scopeKey, revision: 0, patches: new Map(), pending: new Map() };
  }
  const scope = scopeRef.current;
  useEffect(
    () => () => {
      for (const request of scope.pending.values()) request.controller.abort();
    },
    [scope]
  );
  const current = () => scopeRef.current === scope;
  const patch = (userId: string, values: Partial<WalletPatch>) => {
    if (!current()) return;
    const member = rows.current.find(
      (row) => sameId(row.user_id, userId) && row.can_view_financials
    );
    if (!member) return;
    const canonicalId = member.user_id;
    const revision = ++scope.revision;
    const previous = scope.patches.get(canonicalId) ?? {};
    const nextFields: FieldPatchMap = { ...previous };
    for (const [field, value] of Object.entries(values) as Array<
      [keyof WalletPatch, WalletPatch[keyof WalletPatch]]
    >) {
      nextFields[field] = { revision, value };
    }
    scope.patches.set(canonicalId, nextFields);
    rows.current = rows.current.map((row) =>
      row.user_id === canonicalId && row.can_view_financials ? { ...row, ...values } : row
    );
    publish(rows.current);
  };
  /* ONE NAMED PLAYER, ONE READ (Dan 2026-11-29, Player Management "KEEPS
     RESETTING"). This used to read every loaded wallet when it was given no
     player, one member read each: a club-wide balance signal or a channel
     rejoin sent 80 reads in a second. A signal that names no player is a
     reason to re-read the page, which the page does on its own floor; it is
     never a reason to fan out here. The id is required, and an absent or
     empty one reads nothing. A hidden tab reads nothing either: tab return
     re-reads the window on the floor. */
  const refresh = (userId: string | null | undefined) => {
    if (!clubId || !current() || !userId) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    for (const member of rows.current) {
      if (!member.can_view_financials || !sameId(member.user_id, userId)) continue;
      const id = member.user_id;
      const existing = scope.pending.get(id);
      if (existing) {
        existing.queued = true;
        continue;
      }
      const request = { controller: new AbortController(), queued: false };
      scope.pending.set(id, request);
      const deadline = setTimeout(() => {
        request.controller.abort();
        if (current()) onFailure();
      }, 40_000);
      const clearDeadline = () => clearTimeout(deadline);
      request.controller.signal.addEventListener('abort', clearDeadline, { once: true });
      void (async () => {
        try {
          // One active read per member, coalescing event bursts within one 40s bound.
          do {
            request.queued = false;
            const revision = scope.revision;
            // Wallets and capabilities do not depend on the range, so one
            // Chicago day is asked for. An omitted range meant RANGE_OVERALL:
            // every wallet signal computed the member's all-history totals
            // only to read one balance (2026-11-29 sweep).
            const detail = await ClubRosterService.getMemberDetail(
              clubId,
              id,
              lastDaysRange(1),
              request.controller.signal
            );
            if (!current() || request.controller.signal.aborted) return;
            if (!detail.capabilities.can_view_financials || !detail.wallets) {
              patch(id, {
                can_view_financials: false,
                chip_balance: null,
                chip_balance_text: undefined,
                player_wallet: null,
                player_wallet_text: undefined,
                agent_wallet: null,
                agent_wallet_text: undefined,
                promo_wallet: null,
                promo_wallet_text: undefined,
              });
              onAccessDenied?.(detail, id);
              request.queued = false;
              continue;
            }
            // A membership event may supply a newer absolute player balance
            // while this detail read is running. Keep it, but print the agent
            // wallet answer and perform one coalesced read for newer signals.
            const newer = scope.patches.get(id);
            const playerRev = Math.max(
              newer?.chip_balance?.revision ?? 0,
              newer?.player_wallet?.revision ?? 0
            );
            const playerChanged = playerRev > revision;
            patch(id, {
              agent_wallet: detail.wallets.agent_wallet,
              agent_wallet_text: detail.wallets.agent_wallet_text ?? undefined,
              promo_wallet: detail.wallets.promo_wallet,
              promo_wallet_text: detail.wallets.promo_wallet_text ?? undefined,
              ...(playerChanged
                ? {}
                : {
                    chip_balance: detail.wallets.chip_balance,
                    chip_balance_text: detail.wallets.chip_balance_text ?? undefined,
                    player_wallet: detail.wallets.player_wallet,
                    player_wallet_text: detail.wallets.player_wallet_text ?? undefined,
                  }),
            });
          } while (
            request.queued &&
            current() &&
            !(typeof document !== 'undefined' && document.visibilityState === 'hidden')
          );
        } catch (error) {
          if (!current() || request.controller.signal.aborted) return;
          if (error instanceof MemberAccessDeniedError) {
            patch(id, {
              can_view_financials: false,
              chip_balance: null,
              chip_balance_text: undefined,
              player_wallet: null,
              player_wallet_text: undefined,
              agent_wallet: null,
              agent_wallet_text: undefined,
              promo_wallet: null,
              promo_wallet_text: undefined,
            });
            onAccessDenied?.(null, id);
            return;
          }
          reportError(error, 'ClubMembersPage.walletRefresh');
          onFailure();
        } finally {
          clearTimeout(deadline);
          request.controller.signal.removeEventListener('abort', clearDeadline);
          if (scope.pending.get(id) === request) scope.pending.delete(id);
        }
      })();
    }
  };
  return {
    snapshot: () => ({ scope: scopeRef.current, revision: scopeRef.current.revision }),
    reconcile: (incoming: T[], startedAt: { scope: typeof scope; revision: number }) =>
      incoming.map((row) => {
        if (scopeRef.current !== startedAt.scope || !row.can_view_financials) return row;
        const fields = startedAt.scope.patches.get(row.user_id);
        if (!fields) return row;
        let updated: Partial<WalletPatch> | null = null;
        for (const [field, entry] of Object.entries(fields) as Array<
          [keyof WalletPatch, FieldPatchEntry]
        >) {
          if (entry && entry.revision > startedAt.revision) {
            updated ??= {};
            (updated as Record<string, unknown>)[field] = entry.value;
          }
        }
        return updated ? { ...row, ...updated } : row;
      }),
    membership: (record: Record<string, unknown>) => {
      if (record.club_id !== clubId || typeof record.user_id !== 'string') return;
      const raw = record.chip_balance;
      const text = typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
      const balance = text !== undefined ? Number(text) : raw;
      if (typeof balance !== 'number' || !Number.isFinite(balance)) return;
      patch(record.user_id, {
        chip_balance: balance,
        chip_balance_text: text,
        player_wallet: balance,
        player_wallet_text: text,
      });
    },
    refresh,
  };
}
