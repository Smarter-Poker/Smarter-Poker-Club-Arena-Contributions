import { subscribeRealtime } from '../lib/subscribeRealtime';
import { supabase } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { decideFieldEcho, acceptNonEmptyString, type EchoFields } from './realtimeFieldEcho';

const USER_TABLE_SETTING_COLUMNS = [
  'highlight_active_players',
  'show_avatars',
  'show_badges',
  'cards_pre_sort',
  'gestures_enabled',
  'card_slide',
  'card_squeeze',
  'show_stack_in_bb',
  'auto_time_bank',
  'enhanced_view',
  'voice_message',
  'text_message',
  'emoji_enabled',
  'blue_buttons_enabled',
  'skip_animations',
  'use_alias',
  'table_alias',
  'multi_auto_switch',
  'multi_action_queue',
  'multi_desktop_alerts',
  'multi_shared_socket',
  'rabbit_hunt_button',
  'auto_rabbit_hunt',
  'all_in_squeeze',
  'show_ticker',
  /* The Table Settings panel's own keys, moved onto this row 2026-08-28 (Dan:
     "THEY NEED TO SAVE GLOBALLY IN REAL TIME ON ALL TABLES, AND ALL PAGES").
     Listing them here is what makes a change on one device arrive on another:
     the subscription below only relays columns named in this array, and
     useTableSettings translates the column back to its camelCase key. */
  'sound_enabled',
  'sound_volume',
  'haptic_enabled',
  'animation_speed',
  'color_theme',
  'four_color_deck',
  'show_pot_odds',
  'show_bet_size_presets',
  'auto_muck',
  'auto_muck_explicit',
  'auto_muck_winners',
  'auto_post_blinds',
  'confirm_all_in',
  'card_back',
] as const;

/* The five columns the table-artwork mirror carries. The changed-field
   decision itself lives in ./realtimeFieldEcho: `payload.old` on this table is
   the primary key alone, and the comparison that used to need it has to be
   provable on its own. */
const THEME_SETTING_COLUMNS = [
  'theme_id',
  'table_id',
  'button_id',
  'background_id',
  'cards_id',
] as const;

/* What a club_members row is compared on. The balances decide BALANCE_UPDATED;
   the rest decide CLUB_UPDATED, which every open club page reads as "your
   access in this club may have changed". */
const MEMBERSHIP_BALANCE_COLUMNS = ['chip_balance', 'promo_balance', 'locked_chips'] as const;
const MEMBERSHIP_ACCESS_COLUMNS = [
  'role',
  'status',
  'is_active',
  'agent_id',
  'parent_agent_id',
  'membership_lifecycle_status',
  'departed_at',
  'nickname',
  'display_name',
  'credit_limit',
  'credit_used',
  'commission_rate',
  'rakeback_rate',
] as const;
/** The authoritative read of the viewer's own rows, every column above. */
const MEMBERSHIP_BASELINE_SELECT = [
  'club_id',
  ...MEMBERSHIP_BALANCE_COLUMNS,
  ...MEMBERSHIP_ACCESS_COLUMNS,
].join(',');
/** A baseline read that has not answered by then is an unknown answer. */
const MEMBERSHIP_BASELINE_TIMEOUT_MS = 10_000;

interface MembershipSnapshot {
  balances: string;
  membership: string;
}

/* One spelling for one value, whichever door it came through. PostgREST and
   the realtime feed do not agree on how a numeric or a timestamptz is written
   ("1500" or 1500, "...+00:00" or "... +00"), and a comparison of the raw
   values would read every reconnect as a changed membership: the exact false
   alarm this baseline exists to stop. */
function canonicalMembershipValue(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  const stamp = text.match(
    /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*(Z|z|[+-]\d{2}(?::?\d{2})?)?$/
  );
  if (stamp) {
    let zone = stamp[3] ?? 'Z';
    if (/^[+-]\d{2}$/.test(zone)) zone += ':00';
    else if (/^[+-]\d{4}$/.test(zone)) zone = `${zone.slice(0, 3)}:${zone.slice(3)}`;
    const at = Date.parse(`${stamp[1]}T${stamp[2]}${zone.toUpperCase()}`);
    if (Number.isFinite(at)) return `@${at}`;
  }
  return value;
}

function membershipSnapshot(row: Record<string, unknown>): MembershipSnapshot {
  const pick = (columns: readonly string[]) =>
    JSON.stringify(columns.map((column) => canonicalMembershipValue(row[column])));
  return {
    balances: pick(MEMBERSHIP_BALANCE_COLUMNS),
    membership: pick(MEMBERSHIP_ACCESS_COLUMNS),
  };
}

/** A recipient-addressed club_identity_changed that is NOT a retirement. */
function isClubPresentationEdit(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const detail = payload as Record<string, unknown>;
  if (detail.lifecycle_status === 'retired' || detail.operation === 'retire') return false;
  return detail.operation === 'insert' || detail.operation === 'update';
}

/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * POSTGRES SYNC HOOKS (Phase 7: Absolute Sync Perfection + Phase 11 Optimizations)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Ensures that external agents (Cron Jobs, Stripe Webhooks, Supabase Admin Dashboard,
 * Edge Functions) that mutate the database outside the user's React session still trigger
 * instant UI updates via the MasterBus.
 *
 * Phase 11 enhancements:
 *  - Internal debouncing: batches rapid-fire events (e.g., admin bulk-updating 50 members)
 *  - Health monitoring: logs connection status changes for observability
 *
 * RLS automatically ensures the client only receives data they are authorized to see.
 */
class PostgresSyncHooksService {
  private channel: RealtimeChannel | null = null;
  private initialized: boolean = false;
  private _userId: string | null = null; // FIX: Track current user for re-init detection
  private generation = 0;
  private admission: AbortController | null = null;
  /* WHAT THIS CLIENT LAST SAW OF EACH OF ITS OWN MEMBERSHIPS (2026-11-29).
     It outlives a reconnect of the same account on purpose. It used to be
     cleared on every SUBSCRIBED, and a rejoin happens on every tab return, so
     the very next ordinary club_members write - a buy-in moving the balance -
     was a "first sighting" and went out as CLUB_UPDATED: every open tab then
     re-verified the club, wiped its cashier statement and re-read its
     operations figures. Now a rejoin reads this account's own rows once and
     reports only what differs from this baseline (reconcileMembershipBaseline).
     It is forgotten when the account changes. */
  private lastSeenMemberships = new Map<string, MembershipSnapshot>();
  private membershipBaselineUserId: string | null = null;
  /** True once an authoritative read of this account's rows has answered. */
  private membershipBaselineComplete = false;
  private membershipBaselineRead = 0;
  /** Clubs a live event touched while the current baseline read was out. */
  private membershipTouchedDuringRead: Set<string> | null = null;

  // Phase 11: Internal debounce timers to batch rapid-fire events
  /* What this client last saw for each mirrored row, keyed by primary key.
     `payload.old` carries the primary key and nothing else on both of these
     tables, so the previous values have to be remembered here or not known at
     all. Cleared on teardown with everything else — a fresh subscription is a
     fresh first sighting, which correctly re-sends a row it has not seen. */
  private lastSeenThemeFields = new Map<string, EchoFields>();
  private lastSeenTableSettings = new Map<string, EchoFields>();

  private debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private static readonly DEBOUNCE_MS = 300;

  // Phase 16: Auto-reconnect on CHANNEL_ERROR / TIMED_OUT
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private retryCount = 0;
  private static readonly MAX_RETRIES = 5;
  private static readonly BACKOFF_DELAYS = [2000, 4000, 8000, 16000, 30000];
  private cleanupWakeListeners: (() => void) | null = null;

  private attachWakeListeners(userId: string): void {
    if (this.cleanupWakeListeners || typeof window === 'undefined') return;
    const recoverIfNeeded = () => {
      if (!this.initialized || this._userId !== userId) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const state = (this.channel as unknown as { state?: string } | null)?.state;
      const isLive = state === 'joined' || state === 'joining';
      if (!this.channel || !isLive || this.retryCount >= PostgresSyncHooksService.MAX_RETRIES) {
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        if (this.channel) {
          this.channel.unsubscribe();
          supabase.removeChannel(this.channel);
          this.channel = null;
        }
        this.initialized = false;
        this.retryCount = 0;
        this.init(userId, 0);
      }
    };
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        recoverIfNeeded();
      }
    };
    window.addEventListener('online', recoverIfNeeded);
    window.addEventListener('focus', recoverIfNeeded);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    this.cleanupWakeListeners = () => {
      window.removeEventListener('online', recoverIfNeeded);
      window.removeEventListener('focus', recoverIfNeeded);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
      this.cleanupWakeListeners = null;
    };
  }

  /**
   * Debounced emit — batches rapid-fire events into a single emission per key.
   * Prevents UI thrashing when external agents modify many rows at once.
   */
  private debouncedEmit<K extends Parameters<typeof masterBus.emit>[0]>(
    key: string,
    eventType: K,
    payload: Parameters<typeof masterBus.emit>[1]
  ): void {
    const generation = this.generation;
    const existing = this.debounceTimers.get(key);
    if (existing) clearTimeout(existing);

    this.debounceTimers.set(
      key,
      setTimeout(() => {
        if (this.initialized && generation === this.generation) {
          masterBus.emit(eventType, payload as any);
        }
        this.debounceTimers.delete(key);
      }, PostgresSyncHooksService.DEBOUNCE_MS)
    );
  }

  init(userId: string, reconnectAttempt = 0) {
    // Guard: If already initialized with a live channel FOR THE SAME USER, skip.
    // FIX: Also track userId to detect user switches (e.g., logout → login as different user)
    if (this.initialized && this.channel && this._userId === userId) return;

    // Clean up any prior stale channel before creating a new one (idempotent).
    // A reconnect of the same account keeps its membership baseline.
    this.teardown(this.membershipBaselineUserId === userId);
    if (this.membershipBaselineUserId !== userId) {
      this.forgetMembershipBaseline();
      this.membershipBaselineUserId = userId;
    }

    // FIX: Set initialized BEFORE any async work to prevent re-entrancy
    this.initialized = true;
    this._userId = userId;
    this.retryCount = reconnectAttempt;
    this.attachWakeListeners(userId);
    const generation = this.generation;
    const ownsSubscription = () =>
      this.initialized && this.generation === generation && this._userId === userId;

    // Use a deterministic global channel name scoped to the user to avoid leaks/re-subs
    this.admission = new AbortController();
    const signal = this.admission.signal;
    this.channel = supabase.channel(`global_db_sync:${userId}`);

    this.channel
      // Profiles intentionally stay outside row replication. Appearance and
      // own-account domains use their bounded private app-level carriers.
      // NOTE: Global unfiltered listeners REMOVED to prevent billing waste:
      //   - `tables` + `tournaments` REMOVED 2026-04-18: fired on every mutation globally,
      //     caused ~80% of the 86M realtime messages ($217/mo last cycle).
      //   - `clubs` + `unions` REMOVED 2026-04-19: same global fan-out pattern.
      //     CLUB_UPDATED already emitted by filtered club_members listener below.
      //     Club/union detail pages subscribe directly (page-scoped channel).
      // 7. User table settings — INSERT and UPDATE, applied field-by-field.
      // The prior SETTINGS_UPDATED payload had no consumer for these snake-
      // case keys, so another device's toggles never reached an open table.
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'user_table_settings',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          if (!ownsSubscription()) return;
          console.debug('[PostgresSync] External Settings mutation detected:', payload);
          if (payload.eventType === 'DELETE') return;
          const next = payload.new as Record<string, unknown>;
          /* `payload.old` used to be the comparison here, and it is the primary
             key alone — REPLICA IDENTITY FULL does not change that while RLS is
             on. So every one of the FORTY-EIGHT mirrored columns read as
             changed on every update, and one toggle became forty-eight
             SETTINGS_CHANGED events. useDeckStyle invalidates its cache on any
             of them. Compare against what this client last saw instead. */
          const rowKey = typeof next.user_id === 'string' && next.user_id ? next.user_id : userId;
          const { changed, seed } = decideFieldEcho({
            row: next,
            columns: USER_TABLE_SETTING_COLUMNS,
            remembered:
              payload.eventType === 'INSERT' ? undefined : this.lastSeenTableSettings.get(rowKey),
          });
          this.lastSeenTableSettings.set(rowKey, seed);
          for (const [setting, value] of Object.entries(changed)) {
            masterBus.emit('SETTINGS_CHANGED', {
              setting,
              value,
              userId,
              origin: 'postgres-sync:user-table-settings',
            });
          }
          /* Only when something actually moved. This used to run on every
             update, so a bare updated_at touch rebuilt the whole settings
             object for every listener. */
          if (Object.keys(changed).length) {
            this.debouncedEmit('settings', 'SETTINGS_UPDATED', { settings: payload.new });
          }
        }
      )
      // 8. Table artwork — account-scoped, cross-device, no polling. The
      // picker already emits optimistically; this is the durable database echo
      // for changes made in another browser or device.
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'user_theme_settings',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          if (!ownsSubscription()) return;
          const row = payload.new as Record<string, unknown>;
          /* An INSERT is always a first sighting, so `remembered` is undefined
             and every field comes back as news — which is what this handler
             did before, and is right: a row appearing is a change. */
          const { changed: value, seed } = decideFieldEcho({
            row,
            columns: THEME_SETTING_COLUMNS,
            accept: acceptNonEmptyString,
            remembered: undefined,
          });
          if (typeof row.id === 'string' && row.id) this.lastSeenThemeFields.set(row.id, seed);
          if (Object.keys(value).length) {
            masterBus.emit('UI_THEME_CHANGED', {
              key: typeof row.game_type === 'string' ? row.game_type : 'ALL',
              value,
              userId,
              updatedAt: typeof row.updated_at === 'string' ? row.updated_at : undefined,
            });
            if (value.cards_id) {
              masterBus.emit('SETTINGS_CHANGED', {
                setting: 'cardBack',
                value: value.cards_id,
                userId,
                origin: 'postgres-sync:user-theme-settings',
              });
            }
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'user_theme_settings',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          if (!ownsSubscription()) return;
          const row = payload.new as Record<string, unknown>;
          /* `payload.old` used to be the comparison here. It is the primary key
             and nothing else on this table (REPLICA IDENTITY DEFAULT), so every
             field read as changed on every update: a felt change dropped the
             deck cache and re-rendered every card on the table. Compare against
             what this client last saw instead — it knows that for certain. */
          const rowId = typeof row.id === 'string' && row.id ? row.id : null;
          const { changed: value, seed } = decideFieldEcho({
            row,
            columns: THEME_SETTING_COLUMNS,
            accept: acceptNonEmptyString,
            remembered: rowId ? this.lastSeenThemeFields.get(rowId) : undefined,
          });
          if (rowId) this.lastSeenThemeFields.set(rowId, seed);
          if (Object.keys(value).length) {
            masterBus.emit('UI_THEME_CHANGED', {
              key: typeof row.game_type === 'string' ? row.game_type : 'ALL',
              value,
              userId,
              updatedAt: typeof row.updated_at === 'string' ? row.updated_at : undefined,
            });
            if (value.cards_id) {
              masterBus.emit('SETTINGS_CHANGED', {
                setting: 'cardBack',
                value: value.cards_id,
                userId,
                origin: 'postgres-sync:user-theme-settings',
              });
            }
          }
        }
      )
      // 9. Club Memberships — DEBOUNCED (bulk operations protection)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'club_members', filter: `user_id=eq.${userId}` },
        (payload) => {
          if (!ownsSubscription()) return;
          // The live pools are club_members, not the retired wallets table.
          // Reuse this existing own-user stream; do not publish a hot table or
          // add a channel. Compare the latest complete row with our own baseline,
          // because an RLS old row carries only the composite primary key.
          const row = (payload.eventType === 'DELETE' ? payload.old : payload.new) as Record<
            string,
            unknown
          >;
          if (row?.user_id !== userId || typeof row.club_id !== 'string' || !row.club_id) return;
          const clubId = row.club_id;
          this.membershipTouchedDuringRead?.add(clubId);
          if (payload.eventType === 'DELETE') {
            // DELETE is unfilterable. The actual PK is (club_id,user_id), so
            // only this account's deletion may invalidate its access/balance.
            this.lastSeenMemberships.delete(clubId);
            masterBus.emit('CLUB_LEFT', { clubId });
            this.debouncedEmit('wallet_balance', 'BALANCE_UPDATED', {
              source: 'postgres_sync_membership',
              userId,
            });
            return;
          }
          const next = membershipSnapshot(row);
          const previous = this.lastSeenMemberships.get(clubId);
          this.lastSeenMemberships.set(clubId, next);
          if (!previous || previous.balances !== next.balances) {
            this.debouncedEmit('wallet_balance', 'BALANCE_UPDATED', {
              source: 'postgres_sync_membership',
              userId,
            });
          }
          /* A membership change is reported when it is KNOWN: the row differs
             from the one this client last saw, or the row is new (an INSERT,
             or a row the account's last full read did not hold). A row never
             compared only gets here before the first baseline read has
             answered, and is then reported, as a change it may be. */
          if (!previous || previous.membership !== next.membership) {
            this.debouncedEmit(`membership_${clubId}`, 'CLUB_UPDATED', { clubId });
          }
        }
      )
      // Recipient-filtered authorization invalidations. These remain readable
      // after a role is revoked, allowing an already-open management screen or
      // hamburger drawer to fail closed without waiting for navigation.
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'game_management_events',
          filter: `recipient_id=eq.${userId}`,
        },
        (payload) => {
          if (!ownsSubscription()) return;
          const row = (payload.new || {}) as Record<string, unknown>;
          if (row.event_type === 'club_identity_changed') {
            const clubId = typeof row.club_id === 'string' ? row.club_id : undefined;
            if (!clubId) return;
            /* WHAT THIS EVENT MEANS (read from supabase/migrations, 2026-11-29).
               The database writes club_identity_changed two ways. An edit of a
               club's tagline, lobby message or description (the clubs trigger,
               fn_emit_management_content_event) is a SCOPE event with no
               recipient, payload {operation: 'update'}: it never matches this
               recipient filter, and useGameManagementRealtime turns it into
               CLUB_UPDATED alone. Only a RETIREMENT addresses each member by
               recipient (20261002152925, 20261031184340), payload
               {operation: 'retire', lifecycle_status: 'retired'}, and that
               one does end the membership. So a presentation edit, should one
               ever be addressed here, is CLUB_UPDATED and nothing more; every
               other recipient event keeps retiring the club from the page. */
            if (isClubPresentationEdit(row.payload)) {
              this.debouncedEmit(`membership_${clubId}`, 'CLUB_UPDATED', { clubId });
              return;
            }
            this.lastSeenMemberships.delete(clubId);
            masterBus.emit('CLUB_LEFT', { clubId });
            this.debouncedEmit(`membership_${clubId}`, 'CLUB_UPDATED', { clubId });
            masterBus.emit('GAME_MANAGEMENT_ACCESS_CHANGED', {
              scope: 'club',
              scopeId: clubId,
              clubId,
              userId,
            });
            return;
          }
          if (row.event_type !== 'management_access_changed') return;
          masterBus.emit('GAME_MANAGEMENT_ACCESS_CHANGED', {
            scope: row.scope_kind === 'union' ? 'union' : 'club',
            scopeId: typeof row.scope_id === 'string' ? row.scope_id : undefined,
            clubId: typeof row.club_id === 'string' ? row.club_id : undefined,
            userId,
          });
        }
      );
    // 9. Chip Ledger — REALTIME transaction notifications
    // NOTE: chip_ledger listeners REMOVED to scoped hook useRealtimeFinancials (2026-04-19)

    // Phase 11: Health monitoring with reconnect logging
    // Phase 15: Emit bus events so ConnectionHUD and other UI elements can react
    // Phase 16: Auto-reconnect on CHANNEL_ERROR / TIMED_OUT
    void subscribeRealtime(
      this.channel,
      (status, err) => {
        if (!ownsSubscription()) return;
        const channelName = `global_db_sync:${userId}`;
        switch (status) {
          case 'SUBSCRIBED':
            if (this.reconnectTimer) {
              clearTimeout(this.reconnectTimer);
              this.reconnectTimer = null;
            }
            // Events may have been missed while the channel was down: compare
            // this account's rows with what was last seen, never forget it.
            void this.reconcileMembershipBaseline(userId, ownsSubscription, signal);
            console.info(`[PostgresSync] Realtime Hook Active for user ${userId}.`);
            masterBus.emit('REALTIME_CONNECTED', { channelName });
            this.retryCount = 0; // Reset on success
            break;
          case 'CHANNEL_ERROR':
            console.debug(`[PostgresSync] Channel error:`, err?.message || err || 'unknown');
            masterBus.emit('REALTIME_DISCONNECTED', {
              channelName,
              reason: `Channel error: ${err?.message || 'unknown'}`,
            });
            this.scheduleReconnect(userId);
            break;
          case 'TIMED_OUT':
            console.warn(`[PostgresSync] Channel timed out - scheduling reconnect.`);
            masterBus.emit('REALTIME_DISCONNECTED', {
              channelName,
              reason: 'Connection timed out',
            });
            this.scheduleReconnect(userId);
            break;
          case 'CLOSED':
            console.info(`[PostgresSync] Channel closed for user ${userId}.`);
            masterBus.emit('REALTIME_DISCONNECTED', { channelName, reason: 'Channel closed' });
            break;
        }
      },
      signal
    );
  }

  /**
   * Phase 16: Exponential backoff reconnect.
   * Tears down the dead channel and re-inits after a delay.
   */
  private scheduleReconnect(userId: string): void {
    if (this.retryCount >= PostgresSyncHooksService.MAX_RETRIES) {
      console.warn(
        `[PostgresSync] Max retries (${PostgresSyncHooksService.MAX_RETRIES}) reached - ` +
          `will rely on MasterBus health monitor or IdentityDNA token refresh for recovery.`
      );
      return;
    }

    const delay =
      PostgresSyncHooksService.BACKOFF_DELAYS[
        Math.min(this.retryCount, PostgresSyncHooksService.BACKOFF_DELAYS.length - 1)
      ];
    this.retryCount++;

    console.info(
      `[PostgresSync] Reconnect attempt ${this.retryCount}/${PostgresSyncHooksService.MAX_RETRIES} in ${delay}ms`
    );

    // Clear any pending reconnect timer
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      // Tear down the dead channel, reset initialized flag, and re-init
      if (this.channel) {
        this.channel.unsubscribe();
        supabase.removeChannel(this.channel);
        this.channel = null;
      }
      this.initialized = false;
      // init tears down the old owner. Preserve the bounded attempt count
      // across that teardown; only SUBSCRIBED or an actual new owner resets it.
      this.init(userId, this.retryCount);
    }, delay);
  }

  /**
   * Read this account's own club_members rows once and report only what
   * differs from the retained baseline. A first sighting seeds the baseline
   * (its balance is announced, because the client cannot tell whether it moved
   * while the channel was joining); a known row is announced only when its
   * balance or its membership fields changed; a known row that is gone is
   * announced as a membership change so the club pages ask again. A read that
   * fails or times out changes no baseline and announces only the balance
   * catch-up, as every SUBSCRIBED used to.
   */
  private async reconcileMembershipBaseline(
    userId: string,
    ownsSubscription: () => boolean,
    admission: AbortSignal
  ): Promise<void> {
    const read = ++this.membershipBaselineRead;
    const touched = new Set<string>();
    this.membershipTouchedDuringRead = touched;
    const current = () =>
      ownsSubscription() && read === this.membershipBaselineRead && !admission.aborted;
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), MEMBERSHIP_BASELINE_TIMEOUT_MS);
    const stop = () => deadline.abort();
    admission.addEventListener('abort', stop, { once: true });
    let rows: Record<string, unknown>[] | null = null;
    try {
      const { data, error } = await supabase
        .from('club_members')
        .select(MEMBERSHIP_BASELINE_SELECT)
        .eq('user_id', userId)
        .abortSignal(deadline.signal);
      if (!error && Array.isArray(data) && !deadline.signal.aborted) {
        rows = data as unknown as Record<string, unknown>[];
      }
    } catch {
      rows = null;
    } finally {
      clearTimeout(timer);
      admission.removeEventListener('abort', stop);
    }
    if (!current()) return;
    this.membershipTouchedDuringRead = null;

    const announceBalance = () =>
      this.debouncedEmit('wallet_balance', 'BALANCE_UPDATED', {
        source: 'postgres_sync_connected',
        userId,
      });
    if (!rows) {
      announceBalance();
      return;
    }

    let balanceMoved = false;
    const present = new Set<string>();
    for (const row of rows) {
      const clubId = typeof row.club_id === 'string' ? row.club_id : '';
      if (!clubId) continue;
      present.add(clubId);
      /* A live event for this club arrived while the read was out. It has
         already been compared and announced, and it is at least as new as
         what it saw; any later change brings its own event. */
      if (touched.has(clubId)) continue;
      const next = membershipSnapshot(row);
      const previous = this.lastSeenMemberships.get(clubId);
      this.lastSeenMemberships.set(clubId, next);
      if (!previous || previous.balances !== next.balances) balanceMoved = true;
      if (previous && previous.membership !== next.membership) {
        this.debouncedEmit(`membership_${clubId}`, 'CLUB_UPDATED', { clubId });
      }
    }
    for (const clubId of [...this.lastSeenMemberships.keys()]) {
      if (present.has(clubId) || touched.has(clubId)) continue;
      this.lastSeenMemberships.delete(clubId);
      balanceMoved = true;
      this.debouncedEmit(`membership_${clubId}`, 'CLUB_UPDATED', { clubId });
    }
    this.membershipBaselineComplete = true;
    if (balanceMoved) announceBalance();
  }

  private forgetMembershipBaseline(): void {
    this.lastSeenMemberships.clear();
    this.membershipBaselineComplete = false;
    this.membershipBaselineRead += 1;
    this.membershipTouchedDuringRead = null;
  }

  /**
   * Replace the channel for the same account, keeping what it last saw of its
   * memberships (a token refresh, CLAUDE.md: the old channel was joined with
   * the previous JWT). A different account starts from nothing, as init does.
   */
  reconnect(userId: string): void {
    this.initialized = false;
    this.init(userId);
  }

  /** Full shutdown: the account's baseline goes with it (sign-out, tests). */
  destroy() {
    this.teardown(false);
    this.forgetMembershipBaseline();
    this.membershipBaselineUserId = null;
  }

  private teardown(keepMembershipBaseline: boolean) {
    this.generation++;
    if (this.cleanupWakeListeners) {
      this.cleanupWakeListeners();
    }
    this.admission?.abort();
    this.admission = null;
    if (!keepMembershipBaseline) this.forgetMembershipBaseline();
    // A read still out belongs to the channel being replaced.
    this.membershipBaselineRead += 1;
    this.membershipTouchedDuringRead = null;
    // Clear any pending reconnect timer
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.channel) {
      this.channel.unsubscribe();
      supabase.removeChannel(this.channel);
      this.channel = null;
    }
    // Clear any pending debounce timers to prevent orphaned emissions
    this.debounceTimers.forEach((timer) => clearTimeout(timer));
    this.debounceTimers.clear();
    /* Forget the theme baseline too. The next subscription is a first sighting
       and SHOULD re-send the row: this client may have been away while it
       changed, and a stale baseline would suppress the catch-up. */
    this.lastSeenThemeFields.clear();
    this.lastSeenTableSettings.clear();
    this.initialized = false;
    this._userId = null;
    this.retryCount = 0;
  }
}

export const postgresSyncHooks = new PostgresSyncHooksService();
