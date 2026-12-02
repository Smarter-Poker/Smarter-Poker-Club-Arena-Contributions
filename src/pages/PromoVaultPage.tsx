import { usePlayerPreference } from '../hooks/usePlayerPreference';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  PROMO VAULT - Requirement 6
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan 2026-08-23:
 *   "next is 'backpack' in reference image, but call it the 'Promo Vault' on
 *    smarter.poker. Union and club owners can buy features, VIP cards and all
 *    other things from the marketplace with their diamonds, store them here,
 *    and send them to any player."
 *
 * THE SHAPE, FROM THE REFERENCE. Two tabs, Items and Records. Items opens on a
 * hint line, then a Features section and a VIP Cards section, each a grid of
 * tiles carrying a quantity badge and a plus control to buy more. Records is the
 * history: what was bought, what was sent out, and to whom. A help control
 * explains the one thing the screen cannot show by itself -- that an item sits
 * on the shelf until you choose to send it.
 *
 * WHY A TILE DOES TWO DIFFERENT THINGS. The plus buys; the tile itself grants.
 * That is the reference's own division and it is the right one: buying spends
 * the club's diamonds and touches nobody, granting spends nothing and touches a
 * named player. Merging them into one tap would make the more dangerous action
 * the easier one. A tile holding zero cannot be granted from, so tapping it
 * points at the plus instead of opening a picker onto an empty shelf.
 *
 * WHY THE ROSTER LOADS ON MOUNT AND NOT WHEN THE PICKER OPENS. It answers two
 * questions, not one: who can be sent to, and what the person reading is
 * allowed to do. The viewer's own role comes out of the same array, so the
 * read-only variant of this screen costs no extra round trip -- and the picker
 * opens instantly rather than showing a spinner over a modal.
 *
 * NO GREEN AND NO PURPLE, per the same instruction that rebuilt the Players tab
 * today. Arena cyan for features, the three VIP tiers in bronze, club blue and
 * gold, and diamonds in cyan throughout. Every user-visible string is Title
 * Case, and every message to the user goes through the Toast layer.
 *
 * NOTHING IS WRITTEN FROM HERE. The three vault tables grant SELECT to clients
 * and nothing else; ca_promo_vault_buy and ca_promo_vault_grant are SECURITY
 * DEFINER and carry the role check, the balance check and the ledger write
 * together. This page is a view over them, so a hostile client gains nothing by
 * calling them differently.
 */

import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useAuthUser } from '../hooks/useAuthUser';
import { useToast } from '../components/common/Toast';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import PageBar from '../components/help/PageBar';
import { ArenaState } from '../components/ops/ArenaOps';
import RoleBadge from '../components/club/RoleBadge';
import { resolveClubUUIDStrict } from '../utils/strictClubIdResolver';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useIsMounted } from '../hooks/useIsMounted';
import { holdUnsavedWork } from '../lib/navigationGuard';
import { reportError } from '../utils/errorReporter';
import { toTitleCase } from '../utils/titleCase';
import { normaliseRole, type ClubRole } from '../types/clubRoles';
import ClubRosterService, { type RosterMember } from '../services/ClubRosterService';
import './PromoVaultPage.css';

/* ═══════════════════════════════════════════════════════════════════════════════
   TYPES
   ═══════════════════════════════════════════════════════════════════════════════ */

interface VaultItem {
  item_key: string;
  category: 'feature' | 'vip_card';
  label: string;
  description: string | null;
  duration_days: number | null;
  pack_size: number | null;
  tier: string | null;
  diamond_cost: number;
  icon_key: string | null;
  sort_order: number;
  quantity: number;
}

interface VaultRecord {
  id: string;
  created_at: string;
  action: 'purchase' | 'grant' | 'revoke';
  item_key: string;
  item_label: string;
  quantity: number;
  diamonds_spent: number;
  actor_name: string | null;
  recipient_name: string | null;
  recipient_player_number: string | null;
  note: string | null;
}

/** PostgREST hands `numeric` back as a string. Make it a number, exactly once. */
function num(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

/** Diamonds, quantities and costs all read the same way. Never padStart. */
function count(value: number): string {
  return (value ?? 0).toLocaleString();
}

/**
 * Unicode geometry, never emoji -- emoji break the SWC compiler (code safety
 * rule 3) and render differently on every platform. An unknown key still gets a
 * mark rather than an empty tile.
 */
const ITEM_GLYPH: Record<string, string> = {
  'time-bank': '◔',
  'rabbit-hunt': '◈',
  'mystery-card': '◇',
  multiplier: '×',
  'vip-bronze': '▣',
  'vip-sapphire': '▣',
  'vip-gold': '▣',
};

/** Chrome silver, club blue and gold: the smarter.poker inks only (no brown,
 *  no green, no purple). */
const TIER_COLOR: Record<string, string> = {
  bronze: '#9fbacc',
  sapphire: '#45adff',
  gold: '#ffd700',
};

function itemColor(item: VaultItem): string {
  if (item.category === 'vip_card' && item.tier) return TIER_COLOR[item.tier] ?? '#74dfff';
  return '#74dfff';
}

/** The club's name as the route spells it; a raw UUID names nothing. */
function clubContext(clubId?: string): string | undefined {
  if (!clubId || /^[0-9a-f]{8}-/i.test(clubId)) return undefined;
  return clubId.replace(/[-_]/g, ' ');
}

/**
 * The line under a tile's name. A Time Bank pack has a size and no duration, a
 * Mystery Card a duration and no size, and the multiplier carries both -- so
 * whichever parts exist are joined rather than assumed.
 */
function itemMeta(item: VaultItem): string {
  const parts: string[] = [];
  if (item.pack_size) parts.push(`x${item.pack_size.toLocaleString()}`);
  if (item.duration_days) parts.push(`${item.duration_days.toLocaleString()} Days`);
  return parts.join(' · ');
}

const ACTION_LABEL: Record<VaultRecord['action'], string> = {
  purchase: 'Bought',
  grant: 'Sent Out',
  revoke: 'Taken Back',
};

const MANAGER_ROLES: ClubRole[] = ['owner', 'co_owner', 'admin'];

/* ═══════════════════════════════════════════════════════════════════════════════
   MAIN PAGE
   ═══════════════════════════════════════════════════════════════════════════════ */

export default function PromoVaultPage() {
  const { clubId: routeClubId } = useParams();
  const [searchParams] = useSearchParams();
  const clubId = routeClubId || searchParams.get('club') || undefined;
  const preselectedPlayer = searchParams.get('player');
  const { user } = useAuthUser();
  const toast = useToast();
  const navigate = useNavigate();
  const isMountedRef = useIsMounted();

  const [resolvedClubId, setResolvedClubId] = useState<string | null>(null);
  const [items, setItems] = useState<VaultItem[]>([]);
  const [records, setRecords] = useState<VaultRecord[]>([]);
  const [roster, setRoster] = useState<RosterMember[]>([]);
  const [diamonds, setDiamonds] = useState<number | null>(null);
  const [userRole, setUserRole] = useState<ClubRole>('player');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [tab, setTab] = useState<'items' | 'records'>('items');
  const itemsTabRef = useRef<HTMLButtonElement>(null);
  const recordsTabRef = useRef<HTMLButtonElement>(null);
  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    let next: 'items' | 'records';
    if (event.key === 'Home') next = 'items';
    else if (event.key === 'End') next = 'records';
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
      next = tab === 'items' ? 'records' : 'items';
    else return;
    event.preventDefault();
    setTab(next);
    (next === 'items' ? itemsTabRef : recordsTabRef).current?.focus();
  };
  const [helpOpen, setHelpOpen] = useState(false);
  const [buyTarget, setBuyTarget] = useState<VaultItem | null>(null);
  const [grantTarget, setGrantTarget] = useState<VaultItem | null>(null);
  const grantDialogOwnerRef = useRef<object | null>(null);
  const buyDialogOwnerRef = useRef<object | null>(null);
  const buyInFlightRef = useRef(false);
  const grantInFlightRef = useRef(false);
  useEffect(
    () => (buyTarget || grantTarget ? holdUnsavedWork() : undefined),
    [buyTarget, grantTarget]
  );
  const openBuyDialog = useCallback((item: VaultItem) => {
    buyDialogOwnerRef.current = {};
    setBuyTarget(item);
  }, []);

  const recordsLoadedRef = useRef(false);
  const vaultRequest = useRef<AbortController | null>(null);
  const recordsRequest = useRef<AbortController | null>(null);
  const [recordsError, setRecordsError] = useState<string | null>(null);

  /* One retry key per (item, recipient, quantity) attempt. Held until the send
     either succeeds or is refused, so pressing Send again after a lost
     response replays rather than sends twice. */
  const grantOpIds = useRef<Map<string, string>>(new Map());

  // Navigation changes ownership immediately, even before effect cleanup.
  const vaultScope = `${clubId ?? ''}:${user?.id ?? ''}`;
  const vaultScopeRef = useRef({ key: vaultScope });
  if (vaultScopeRef.current.key !== vaultScope) vaultScopeRef.current = { key: vaultScope };

  const canManage = MANAGER_ROLES.includes(userRole);

  /* ── Load ─────────────────────────────────────────────────────────────── */

  const loadVault = useCallback(
    async (getIsMounted?: () => boolean) => {
      vaultRequest.current?.abort();
      const controller = new AbortController();
      vaultRequest.current = controller;
      const live = () =>
        !controller.signal.aborted &&
        vaultRequest.current === controller &&
        (getIsMounted ? getIsMounted() : true) &&
        isMountedRef.current;
      if (live()) {
        setLoading(true);
        setLoadError(null);
        setItems([]);
        setRoster([]);
        setUserRole('player');
        setDiamonds(null);
        setResolvedClubId(null);
        setBuyTarget(null);
        setGrantTarget(null);
      }
      try {
        const result = await runWithRequestDeadline(
          async (signal) => {
            if (!clubId) throw new Error('Choose A Club To Read Its Vault.');
            const uuid = await resolveClubUUIDStrict(clubId, signal);
            if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
            const [catalog, wallet, list] = await Promise.all([
              supabase.rpc('ca_promo_vault_catalog', { p_club_id: uuid }).abortSignal(signal),
              supabase
                .from('club_diamond_wallets')
                .select('balance')
                .eq('club_id', uuid)
                .abortSignal(signal)
                .maybeSingle(),
              ClubRosterService.getRoster(uuid, signal),
            ]);
            if (catalog.error) throw catalog.error;
            if (wallet.error) throw wallet.error;
            const data = catalog.data;
            if (!Array.isArray(data)) throw new Error('The Vault Catalog Response Was Incomplete.');
            let role: ClubRole = 'player';
            if (user?.id) {
              const me = list.find((member) => member.user_id === user.id);
              if (me) role = me.role;
              else {
                const { data: memberData, error } = await supabase
                  .from('club_members')
                  .select('role')
                  .eq('club_id', uuid)
                  .eq('user_id', user.id)
                  .abortSignal(signal)
                  .maybeSingle();
                if (error) throw error;
                if (memberData) role = normaliseRole(memberData.role);
              }
            }
            return {
              uuid,
              list,
              role,
              diamonds: num(wallet.data?.balance),
              items: (data as Record<string, unknown>[]).map((row) => ({
                item_key: String(row.item_key ?? ''),
                category: (row.category as VaultItem['category']) ?? 'feature',
                label: (row.label as string) ?? '',
                description: (row.description as string) ?? null,
                duration_days: row.duration_days == null ? null : num(row.duration_days),
                pack_size: row.pack_size == null ? null : num(row.pack_size),
                tier: (row.tier as string) ?? null,
                diamond_cost: num(row.diamond_cost),
                icon_key: (row.icon_key as string) ?? null,
                sort_order: num(row.sort_order),
                quantity: num(row.quantity),
              })),
            };
          },
          { timeoutMs: 40_000, signal: controller.signal }
        );
        if (!live()) return;
        setResolvedClubId(result.uuid);
        setItems(result.items);
        setRoster(result.list);
        setDiamonds(result.diamonds);
        setUserRole(result.role);
      } catch (error) {
        if (live()) {
          reportError(error, 'PromoVaultPage.loadVault');
          setLoadError('The Live Vault Catalog Could Not Be Loaded. No Diamonds Were Spent.');
          toast.error('Failed To Load The Promo Vault');
        }
      } finally {
        if (live()) setLoading(false);
      }
    },
    [clubId, user?.id, isMountedRef, toast]
  );

  useEffect(() => {
    let mounted = true;
    recordsRequest.current?.abort();
    recordsLoadedRef.current = false;
    setRecords([]);
    setRecordsError(null);
    setRecordsLoading(false);
    void loadVault(() => mounted);
    return () => {
      mounted = false;
      vaultRequest.current?.abort();
      recordsRequest.current?.abort();
    };
  }, [clubId, loadVault]);

  const loadRecords = useCallback(async () => {
    if (!resolvedClubId) return;
    recordsRequest.current?.abort();
    const controller = new AbortController();
    recordsRequest.current = controller;
    const live = () =>
      !controller.signal.aborted && recordsRequest.current === controller && isMountedRef.current;
    setRecordsLoading(true);
    setRecordsError(null);
    setRecords([]);
    try {
      const { data, error } = await runWithRequestDeadline(
        (signal) =>
          supabase
            .rpc('ca_promo_vault_records', {
              p_club_id: resolvedClubId,
              p_limit: 100,
            })
            .abortSignal(signal),
        { timeoutMs: 40_000, signal: controller.signal }
      );
      if (error) throw error;
      if (!live()) return;
      if (!Array.isArray(data)) throw new Error('The Vault Records Response Was Incomplete.');
      setRecords(
        ((data ?? []) as Record<string, unknown>[]).map((row) => ({
          id: String(row.id ?? ''),
          created_at: (row.created_at as string) ?? '',
          action: (row.action as VaultRecord['action']) ?? 'purchase',
          item_key: String(row.item_key ?? ''),
          item_label: (row.item_label as string) ?? '',
          quantity: num(row.quantity),
          diamonds_spent: num(row.diamonds_spent),
          actor_name: (row.actor_name as string) ?? null,
          recipient_name: (row.recipient_name as string) ?? null,
          recipient_player_number: (row.recipient_player_number as string) ?? null,
          note: (row.note as string) ?? null,
        }))
      );
      recordsLoadedRef.current = true;
    } catch (error) {
      if (live()) {
        reportError(error, 'PromoVaultPage.loadRecords');
        setRecordsError('The Live Vault Records Could Not Be Loaded.');
        toast.error('Failed To Load The Vault Records');
      }
    } finally {
      if (live()) setRecordsLoading(false);
    }
  }, [resolvedClubId, isMountedRef, toast]);

  // Records are the second tab and most sessions never open it, so they are
  // fetched the first time it is asked for rather than on every page load.
  useEffect(() => {
    if (tab === 'records' && resolvedClubId && !recordsLoadedRef.current) {
      void loadRecords();
    }
  }, [tab, resolvedClubId, loadRecords]);

  /* ── Buy ──────────────────────────────────────────────────────────────── */

  const handleBuy = useCallback(
    async (item: VaultItem, quantity: number) => {
      if (!resolvedClubId || buyInFlightRef.current) return;
      buyInFlightRef.current = true;
      const scope = vaultScopeRef.current;
      const dialogOwner = buyDialogOwnerRef.current;
      const live = () => isMountedRef.current && vaultScopeRef.current === scope;
      try {
        const { data, error } = await runWithRequestDeadline(
          (signal) =>
            supabase
              .rpc('ca_promo_vault_buy', {
                p_club_id: resolvedClubId,
                p_item_key: item.item_key,
                p_quantity: quantity,
              })
              .abortSignal(signal),
          { timeoutMs: 40_000 }
        );
        if (error) throw error;
        if (!live()) return;
        const result = (data ?? {}) as Record<string, unknown>;
        if (result.success !== true) {
          toast.error(String(result.error ?? 'That Purchase Could Not Be Completed'));
          return;
        }
        // The RPC returns the authoritative new numbers, so the screen updates
        // from the answer rather than guessing and re-fetching.
        setItems((prev) =>
          prev.map((i) =>
            i.item_key === item.item_key ? { ...i, quantity: num(result.quantity) } : i
          )
        );
        setDiamonds(num(result.diamond_balance));
        recordsLoadedRef.current = false;
        if (tab === 'records') void loadRecords();
        if (buyDialogOwnerRef.current === dialogOwner) {
          buyDialogOwnerRef.current = null;
          setBuyTarget(null);
        }
        toast.success(
          `Bought ${count(quantity)} ${item.label} For ${count(num(result.diamonds_spent))} Diamonds`
        );
      } catch (err) {
        reportError(err, 'PromoVaultPage.handleBuy');
        if (live()) toast.error('That Purchase Could Not Be Completed');
      } finally {
        buyInFlightRef.current = false;
      }
    },
    [resolvedClubId, tab, loadRecords, toast, vaultScope, isMountedRef]
  );

  /* ── Grant ────────────────────────────────────────────────────────────── */

  const handleGrant = useCallback(
    async (item: VaultItem, recipient: RosterMember, quantity: number) => {
      if (!resolvedClubId || grantInFlightRef.current) return;
      grantInFlightRef.current = true;
      /* ONE KEY PER ATTEMPT, HELD ACROSS RETRIES. The send is idempotent on it
         (20260905083005), so a response lost on the wire can be pressed again
         without sending twice: the second call returns the first record with
         `replayed` set and touches neither the stock nor the player. Keyed on
         the item and recipient so a DIFFERENT send is never mistaken for a
         retry of this one. */
      const scope = vaultScopeRef.current;
      const live = () => isMountedRef.current && vaultScopeRef.current === scope;
      const dialogOwner = grantDialogOwnerRef.current;
      const attemptKey = `${scope.key}:${resolvedClubId}:${item.item_key}:${recipient.user_id}:${quantity}`;
      let opId = grantOpIds.current.get(attemptKey);
      if (!opId) {
        opId = crypto.randomUUID();
        grantOpIds.current.set(attemptKey, opId);
      }
      try {
        const { data, error } = await runWithRequestDeadline(
          (signal) =>
            supabase
              .rpc('ca_promo_vault_grant', {
                p_club_id: resolvedClubId,
                p_item_key: item.item_key,
                p_recipient_user_id: recipient.user_id,
                p_quantity: quantity,
                p_note: null,
                p_op_id: opId,
              })
              .abortSignal(signal),
          { timeoutMs: 40_000 }
        );
        if (error) throw error;
        if (!live()) return;
        const result = (data ?? {}) as Record<string, unknown>;
        if (result.success !== true) {
          toast.error(String(result.error ?? 'That Item Could Not Be Sent'));
          /* An undeliverable item is not a failed attempt to retry - the stock
             was never touched. Drop the key so a later, fixed attempt is its
             own send rather than a replay of this refusal. */
          grantOpIds.current.delete(attemptKey);
          return;
        }
        grantOpIds.current.delete(attemptKey);
        setItems((prev) =>
          prev.map((i) =>
            i.item_key === item.item_key ? { ...i, quantity: num(result.remaining) } : i
          )
        );
        recordsLoadedRef.current = false;
        if (tab === 'records') void loadRecords();
        // Apply the receipt to inventory, but only dismiss the dialog that submitted it.
        if (grantDialogOwnerRef.current === dialogOwner) {
          grantDialogOwnerRef.current = null;
          setGrantTarget(null);
        }
        /* Say what the player actually received, not that a button was
           pressed. Before 20260905083005 this said "Sent" and the recipient
           got nothing at all. */
        const uses = num(result.delivered_uses);
        toast.success(
          result.replayed === true
            ? `Already Sent To ${recipient.alias}. Nothing Was Sent Twice.`
            : uses > 0
              ? `Sent ${count(quantity)} ${item.label} To ${recipient.alias}. ${count(uses)} Now On Their Account.`
              : `Sent ${count(quantity)} ${item.label} To ${recipient.alias}`
        );
      } catch (err) {
        reportError(err, 'PromoVaultPage.handleGrant');
        if (live()) toast.error('That Item Could Not Be Sent');
      } finally {
        grantInFlightRef.current = false;
      }
    },
    [resolvedClubId, tab, loadRecords, toast, vaultScope, isMountedRef]
  );

  /* ── Sections ─────────────────────────────────────────────────────────── */

  const features = useMemo(() => items.filter((i) => i.category === 'feature'), [items]);
  const vipCards = useMemo(() => items.filter((i) => i.category === 'vip_card'), [items]);

  const openTile = useCallback(
    (item: VaultItem) => {
      if (item.quantity > 0) {
        grantDialogOwnerRef.current = {};
        setGrantTarget(item);
        return;
      }
      if (canManage) {
        openBuyDialog(item);
        return;
      }
      toast.info('The Vault Holds None Of This Item Yet');
    },
    [canManage, toast, openBuyDialog]
  );

  /* ── Render ───────────────────────────────────────────────────────────── */

  const heldCount = items.reduce((sum, item) => sum + (item.quantity > 0 ? item.quantity : 0), 0);

  return (
    <div className="promo-vault-page arena-workspace">
      {/* #SmarterDesign (Dan 2026-11-27): the way back sits above the chrome
          mast, the club's diamonds and stock read as chrome meters, the two
          sections are a chrome switch and every item and record is a chrome
          ledger row inside a thin chrome case. */}
      <div className="arena-switch pv-back-row">
        <button
          type="button"
          onClick={() => navigate(clubId ? `/clubs/${clubId}` : '/clubs')}
          aria-label="Go Back"
        >
          <span aria-hidden="true">‹</span> Back
        </button>
      </div>

      <ArenaWorkspaceHeader
        area="control"
        title="Promo Vault"
        context={clubContext(clubId)}
        summary="The Club's Stock Of Promo Items: Buy Them With Club Diamonds, Send Them To A Member, And Read Every Purchase And Send In Records."
      />
      <PageBar
        title="Promo Vault"
        titleAs={false}
        showHelp={false}
        metrics={[
          {
            label: 'Club Diamonds',
            tone: 'live',
            value: (
              <span title="Club Diamond Balance">
                {diamonds === null ? (loading ? 'Loading' : 'Unavailable') : count(diamonds)}
                <span className="sr-only">Diamonds In The Club Wallet</span>
              </span>
            ),
          },
          { label: 'Items Held', value: loading || loadError ? '-' : count(heldCount) },
          { label: 'Item Types', value: loading || loadError ? '-' : count(items.length) },
        ]}
      />

      <div
        className="arena-switch arena-ops-keys pv-tabs"
        role="tablist"
        aria-label="Promo Vault Sections"
      >
        <button
          type="button"
          role="tab"
          id="pv-items-tab"
          ref={itemsTabRef}
          aria-controls="pv-items-panel"
          tabIndex={tab === 'items' ? 0 : -1}
          onKeyDown={handleTabKeyDown}
          aria-selected={tab === 'items'}
          className={tab === 'items' ? 'active' : ''}
          onClick={() => setTab('items')}
        >
          Items
        </button>
        <button
          type="button"
          role="tab"
          id="pv-records-tab"
          ref={recordsTabRef}
          aria-controls="pv-records-panel"
          tabIndex={tab === 'records' ? 0 : -1}
          onKeyDown={handleTabKeyDown}
          aria-selected={tab === 'records'}
          className={tab === 'records' ? 'active' : ''}
          onClick={() => setTab('records')}
        >
          Records
        </button>
      </div>
      <div className="arena-switch pv-help-row">
        <button
          type="button"
          onClick={() => setHelpOpen(true)}
          aria-label="How The Promo Vault Works"
        >
          How It Works
        </button>
      </div>

      <div
        id="pv-items-panel"
        role="tabpanel"
        aria-labelledby="pv-items-tab"
        hidden={tab !== 'items'}
      >
        {tab === 'items' &&
          (loading ? (
            <section className="arena-case arena-ops-case">
              <ArenaState tone="loading" title="Reading The Vault" />
            </section>
          ) : loadError ? (
            <section className="arena-case arena-ops-case">
              <ArenaState
                tone="error"
                title="Vault Unavailable"
                message={loadError}
                actions={
                  <button type="button" onClick={() => void loadVault()}>
                    Try Again
                  </button>
                }
              />
            </section>
          ) : (
            <div className="pv-body">
              <p className="arena-ops-live">Click An Item To Grant</p>

              {!canManage && (
                <p className="arena-ops-copy">
                  Only Owners And Admins Can Buy Or Send Items From This Vault.
                </p>
              )}

              <ItemSection
                heading="Features"
                items={features}
                canManage={canManage}
                onOpen={openTile}
                onBuy={openBuyDialog}
              />
              <ItemSection
                heading="VIP Cards"
                items={vipCards}
                canManage={canManage}
                onOpen={openTile}
                onBuy={openBuyDialog}
              />
            </div>
          ))}
      </div>
      <div
        id="pv-records-panel"
        role="tabpanel"
        aria-labelledby="pv-records-tab"
        hidden={tab !== 'records'}
      >
        {tab === 'records' && (
          <section className="arena-case arena-ops-case" aria-label="Vault Records">
            <h2 className="arena-section-title">
              Records<small>Purchases And Sends</small>
            </h2>
            {loading ? (
              <ArenaState tone="loading" title="Reading The Vault" />
            ) : loadError ? (
              <ArenaState
                tone="error"
                title="Vault Unavailable"
                message={loadError}
                actions={
                  <button type="button" onClick={() => void loadVault()}>
                    Try Again
                  </button>
                }
              />
            ) : recordsError ? (
              <ArenaState
                tone="error"
                title="Records Unavailable"
                message={recordsError}
                actions={
                  <button type="button" onClick={() => void loadRecords()}>
                    Try Again
                  </button>
                }
              />
            ) : (
              <RecordsList records={records} loading={recordsLoading} />
            )}
          </section>
        )}
      </div>

      {helpOpen && <HelpDialog onClose={() => setHelpOpen(false)} />}

      {buyTarget && diamonds !== null && (
        <BuyDialog
          item={buyTarget}
          diamonds={diamonds}
          onCancel={() => {
            buyDialogOwnerRef.current = null;
            setBuyTarget(null);
          }}
          onConfirm={handleBuy}
        />
      )}

      {grantTarget && (
        <GrantDialog
          item={grantTarget}
          roster={roster}
          canManage={canManage}
          preselectedPlayerId={preselectedPlayer}
          onCancel={() => {
            grantDialogOwnerRef.current = null;
            setGrantTarget(null);
          }}
          onConfirm={handleGrant}
        />
      )}
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════════
   ONE SECTION OF TILES
   ═══════════════════════════════════════════════════════════════════════════════ */

function ItemSection({
  heading,
  items,
  canManage,
  onOpen,
  onBuy,
}: {
  heading: string;
  items: VaultItem[];
  canManage: boolean;
  onOpen: (item: VaultItem) => void;
  onBuy: (item: VaultItem) => void;
}) {
  if (items.length === 0) return null;

  return (
    <section className="arena-case arena-ops-case pv-section" aria-label={heading}>
      <h2 className="arena-section-title">
        {heading}
        <small>{count(items.length)} Items</small>
      </h2>
      <ul className="arena-ops-rows pv-grid">
        {items.map((item) => (
          <ItemTile
            key={item.item_key}
            item={item}
            canManage={canManage}
            onOpen={onOpen}
            onBuy={onBuy}
          />
        ))}
      </ul>
    </section>
  );
}

function ItemTile({
  item,
  canManage,
  onOpen,
  onBuy,
}: {
  item: VaultItem;
  canManage: boolean;
  onOpen: (item: VaultItem) => void;
  onBuy: (item: VaultItem) => void;
}) {
  const color = itemColor(item);
  const meta = itemMeta(item);
  const tileAction = item.quantity > 0 ? 'Grant' : canManage ? 'Buy' : 'Check Availability For';

  return (
    <li
      className={`pv-tile arena-ledger-row${item.quantity > 0 ? ' pv-tile--held' : ''}`}
      style={{ '--tile-color': color } as React.CSSProperties}
    >
      <button
        type="button"
        className="pv-tile__face"
        onClick={() => onOpen(item)}
        aria-label={`${tileAction} ${item.label}${meta ? `, ${meta}` : ''}`}
      >
        <span className="pv-tile__icon" aria-hidden="true">
          {ITEM_GLYPH[item.icon_key ?? ''] ?? '◇'}
        </span>
        <span className="pv-tile__copy">
          <span className="pv-tile__label">{item.label}</span>
          {meta && <span className="pv-tile__meta">{meta}</span>}
        </span>
        {item.quantity > 0 && <span className="pv-tile__badge">{count(item.quantity)}</span>}
      </button>

      <span className="pv-tile__foot">
        <span className="pv-tile__cost">
          <span className="pv-tile__cost-glyph" aria-hidden="true">
            ◆
          </span>
          {count(item.diamond_cost)}
        </span>
        {canManage && (
          <span className="arena-switch pv-tile__buy">
            <button type="button" onClick={() => onBuy(item)} aria-label={`Buy More ${item.label}`}>
              +
            </button>
          </span>
        )}
      </span>
    </li>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════════
   BUY
   ═══════════════════════════════════════════════════════════════════════════════ */

function BuyDialog({
  item,
  diamonds,
  onCancel,
  onConfirm,
}: {
  item: VaultItem;
  diamonds: number;
  onCancel: () => void;
  onConfirm: (item: VaultItem, quantity: number) => Promise<void>;
}) {
  const [quantity, setQuantity] = useState(1);
  const [busy, setBusy] = useState(false);
  const dialogMounted = useIsMounted();

  const total = item.diamond_cost * quantity;
  const affordable = total <= diamonds;

  const step = (delta: number) => setQuantity((q) => Math.min(999, Math.max(1, q + delta)));

  return (
    <Overlay onClose={onCancel} labelledBy="pv-buy-title">
      <h2 id="pv-buy-title" className="pv-dialog__title">
        Buy {item.label}
      </h2>
      {itemMeta(item) && <p className="pv-dialog__sub">{itemMeta(item)}</p>}

      <div className="arena-switch pv-stepper">
        <button type="button" onClick={() => step(-1)} aria-label="Fewer" disabled={quantity <= 1}>
          −
        </button>
        <input
          type="number"
          inputMode="numeric"
          min={1}
          max={999}
          value={quantity}
          aria-label="Quantity To Buy"
          onChange={(e) => {
            const next = Number(e.target.value);
            setQuantity(Number.isFinite(next) ? Math.min(999, Math.max(1, Math.floor(next))) : 1);
          }}
        />
        <button type="button" onClick={() => step(1)} aria-label="More" disabled={quantity >= 999}>
          +
        </button>
      </div>

      <div className="pv-dialog__totals">
        <span>Total Cost</span>
        <span className={affordable ? 'pv-total' : 'pv-total pv-total--short'}>
          <span aria-hidden="true">◆</span> {count(total)}
        </span>
      </div>
      <div className="pv-dialog__totals pv-dialog__totals--quiet">
        <span>Club Balance</span>
        <span>
          <span aria-hidden="true">◆</span> {count(diamonds)}
        </span>
      </div>

      {!affordable && <p className="pv-dialog__warn">Not Enough Diamonds For This Purchase.</p>}

      <div className="arena-switch pv-dialog__actions">
        <button type="button" className="pv-btn--ghost" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="pv-btn--primary active"
          disabled={busy || !affordable}
          onClick={async () => {
            if (busy) return;
            setBusy(true);
            try {
              await onConfirm(item, quantity);
            } finally {
              if (dialogMounted.current) setBusy(false);
            }
          }}
        >
          {busy ? 'Buying...' : 'Confirm'}
        </button>
      </div>
    </Overlay>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════════
   GRANT - pick a player, then a quantity
   ═══════════════════════════════════════════════════════════════════════════════ */

function GrantDialog({
  item,
  roster,
  canManage,
  preselectedPlayerId,
  onCancel,
  onConfirm,
}: {
  item: VaultItem;
  roster: RosterMember[];
  canManage: boolean;
  preselectedPlayerId: string | null;
  onCancel: () => void;
  onConfirm: (item: VaultItem, recipient: RosterMember, quantity: number) => Promise<void>;
}) {
  // Arriving from a member's page with ?player= means the recipient is already
  // decided, so the picker is skipped and the dialog opens on the quantity.
  const preselected = useMemo(
    () =>
      preselectedPlayerId ? (roster.find((m) => m.user_id === preselectedPlayerId) ?? null) : null,
    [preselectedPlayerId, roster]
  );

  const [recipient, setRecipient] = useState<RosterMember | null>(preselected);
  const recipientFocusPendingRef = useRef(false);
  const recipientSearchRef = useRef<HTMLInputElement>(null);
  const sendQuantityRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    // Both recipient transitions remove the focused control. Transfer focus
    // after the replacement mounts, without restarting the dialog's trap.
    if (!recipientFocusPendingRef.current) return;
    recipientFocusPendingRef.current = false;
    (recipient ? sendQuantityRef : recipientSearchRef).current?.focus();
  }, [recipient]);
  const [search, setSearch] = usePlayerPreference('PromoVaultPage:search', '');
  const [quantity, setQuantity] = useState(1);
  const [busy, setBusy] = useState(false);
  const grantDialogMounted = useIsMounted();

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? roster.filter(
          (m) =>
            m.alias.toLowerCase().includes(q) ||
            m.username.toLowerCase().includes(q) ||
            (m.player_number ?? '').toLowerCase().includes(q)
        )
      : roster;
    return list.slice(0, 60);
  }, [roster, search]);

  const maxQuantity = Math.max(1, Math.min(999, item.quantity));
  const step = (delta: number) => setQuantity((q) => Math.min(maxQuantity, Math.max(1, q + delta)));

  if (!canManage) {
    return (
      <Overlay onClose={onCancel} labelledBy="pv-grant-title">
        <h2 id="pv-grant-title" className="pv-dialog__title">
          {item.label}
        </h2>
        <p className="pv-dialog__body">Only Owners And Admins Can Send Items From This Vault.</p>
        <div className="arena-switch pv-dialog__actions">
          <button type="button" className="pv-btn--primary active" onClick={onCancel}>
            Close
          </button>
        </div>
      </Overlay>
    );
  }

  return (
    <Overlay onClose={onCancel} labelledBy="pv-grant-title">
      <h2 id="pv-grant-title" className="pv-dialog__title">
        Send {item.label}
      </h2>
      <p className="pv-dialog__sub">
        {count(item.quantity)} In The Vault
        {itemMeta(item) ? ` · ${itemMeta(item)}` : ''}
      </p>

      {!recipient ? (
        <>
          <input
            type="text"
            className="pv-search arena-ops-well"
            ref={recipientSearchRef}
            placeholder={toTitleCase('search by name, username or player number')}
            aria-label="Search Players"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="pv-picker">
            {matches.length === 0 ? (
              <p className="pv-picker__empty">No Players Match That Search.</p>
            ) : (
              matches.map((m) => (
                <button
                  key={m.user_id}
                  type="button"
                  className="pv-picker__row arena-ledger-row"
                  onClick={() => {
                    recipientFocusPendingRef.current = true;
                    setRecipient(m);
                  }}
                >
                  <RoleBadge role={m.role} size="sm" />
                  <span className="pv-picker__names">
                    <span className="pv-picker__alias">{m.alias}</span>
                    {m.username && m.username.toLowerCase() !== m.alias.toLowerCase() && (
                      <span className="pv-picker__username">{m.username}</span>
                    )}
                  </span>
                  {m.player_number && (
                    <span className="pv-picker__number">No. {m.player_number}</span>
                  )}
                </button>
              ))
            )}
          </div>
          <div className="arena-switch pv-dialog__actions">
            <button type="button" className="pv-btn--ghost" onClick={onCancel}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="pv-chosen arena-ledger-row">
            <RoleBadge role={recipient.role} size="sm" />
            <span className="pv-chosen__alias">{recipient.alias}</span>
            {recipient.player_number && (
              <span className="pv-chosen__number">No. {recipient.player_number}</span>
            )}
            <button
              type="button"
              className="pv-chosen__change"
              onClick={() => {
                recipientFocusPendingRef.current = true;
                setRecipient(null);
              }}
            >
              Change
            </button>
          </div>

          <div className="arena-switch pv-stepper">
            <button
              type="button"
              onClick={() => step(-1)}
              aria-label="Fewer"
              disabled={quantity <= 1}
            >
              −
            </button>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={maxQuantity}
              value={quantity}
              aria-label="Quantity To Send"
              ref={sendQuantityRef}
              onChange={(e) => {
                const next = Number(e.target.value);
                setQuantity(
                  Number.isFinite(next) ? Math.min(maxQuantity, Math.max(1, Math.floor(next))) : 1
                );
              }}
            />
            <button
              type="button"
              onClick={() => step(1)}
              aria-label="More"
              disabled={quantity >= maxQuantity}
            >
              +
            </button>
          </div>

          <div className="arena-switch pv-dialog__actions">
            <button type="button" className="pv-btn--ghost" onClick={onCancel}>
              Cancel
            </button>
            <button
              type="button"
              className="pv-btn--primary active"
              disabled={busy || item.quantity < 1}
              onClick={async () => {
                if (busy) return;
                setBusy(true);
                try {
                  await onConfirm(item, recipient, quantity);
                } finally {
                  if (grantDialogMounted.current) setBusy(false);
                }
              }}
            >
              {busy ? 'Sending...' : 'Confirm'}
            </button>
          </div>
        </>
      )}
    </Overlay>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════════
   RECORDS
   ═══════════════════════════════════════════════════════════════════════════════ */

function RecordsList({ records, loading }: { records: VaultRecord[]; loading: boolean }) {
  if (loading && records.length === 0)
    return <ArenaState tone="loading" title="Reading The Records" />;

  if (records.length === 0) {
    return (
      <ArenaState
        tone="empty"
        title="No Records Yet"
        message="Purchases And Items You Send Out Will Be Listed Here."
      />
    );
  }

  return (
    <ul className="arena-ops-rows arena-ops-rows--single pv-records">
      {records.map((r) => (
        <li key={r.id} className={`pv-record arena-ledger-row pv-record--${r.action}`}>
          <div className="pv-record__head">
            <span className="pv-record__action">{ACTION_LABEL[r.action]}</span>
            <span className="pv-record__date">{formatWhen(r.created_at)}</span>
          </div>
          <div className="pv-record__main">
            <span className="pv-record__item">{r.item_label}</span>
            {/* &times; not a literal "x": check-title-case reads a bare JsxText
                "x" as a word and upper-cases it to "X3". An HTML entity is
                exempt by that script's own rule, and renders better anyway. */}
            <span className="pv-record__qty">&times;{count(r.quantity)}</span>
          </div>
          <div className="pv-record__foot">
            {r.recipient_name ? (
              <span className="pv-record__to">
                To {r.recipient_name}
                {r.recipient_player_number ? ` · No. ${r.recipient_player_number}` : ''}
              </span>
            ) : (
              <span className="pv-record__to">Into The Vault</span>
            )}
            {r.diamonds_spent > 0 && (
              <span className="pv-record__cost">
                <span aria-hidden="true">◆</span> {count(r.diamonds_spent)}
              </span>
            )}
          </div>
          {r.note && <p className="pv-record__note">{r.note}</p>}
        </li>
      ))}
    </ul>
  );
}

function formatWhen(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/* ═══════════════════════════════════════════════════════════════════════════════
   HELP
   ═══════════════════════════════════════════════════════════════════════════════ */

function HelpDialog({ onClose }: { onClose: () => void }) {
  return (
    <Overlay onClose={onClose} labelledBy="pv-help-title">
      <h2 id="pv-help-title" className="pv-dialog__title">
        How The Promo Vault Works
      </h2>

      <h3 className="pv-help__heading">Buy Now, Send Later</h3>
      <p className="pv-help__body">
        Items You Buy From The Marketplace With Club Diamonds Are Stored Here Until You Need Them.
        It Is Up To You When To Send Them To Your Downline Or To Yourself.
      </p>

      <h3 className="pv-help__heading">Event Packs Are The Exception</h3>
      <p className="pv-help__body">
        Event Packs Cannot Be Stored. They Must Be Sent Out As Soon As They Are Bought.
      </p>

      <h3 className="pv-help__heading">Sending An Item</h3>
      <p className="pv-help__body">
        Tap An Item You Hold To Open The List Of Players You Can Send It To, Choose How Many, Then
        Confirm. Only Owners And Admins Can Buy Or Send.
      </p>

      <h3 className="pv-help__heading">Records</h3>
      <p className="pv-help__body">
        The Records Tab Keeps Your Purchase History Along With Every Item Received And Sent Out.
      </p>

      <div className="arena-switch pv-dialog__actions">
        <button type="button" className="pv-btn--primary active" onClick={onClose}>
          Got It
        </button>
      </div>
    </Overlay>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════════
   OVERLAY
   ═══════════════════════════════════════════════════════════════════════════════ */

function Overlay({
  children,
  onClose,
  labelledBy,
  disabled = false,
}: {
  children: React.ReactNode;
  onClose: () => void;
  labelledBy: string;
  disabled?: boolean;
}) {
  const dialogRef = useFocusTrap(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  // Escape closes, because on a phone the backdrop is often entirely covered by
  // the sheet and there is nothing left to tap outside it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !disabledRef.current) onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Escape the isolated page stage so the dialog and backdrop cover navigation.
  return createPortal(
    <div
      className="pv-overlay arena-workspace"
      onClick={() => {
        if (!disabledRef.current) onClose();
      }}
      role="presentation"
    >
      <div
        ref={dialogRef}
        className="pv-dialog arena-case arena-ops-case"
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>,
    document.body
  );
}
