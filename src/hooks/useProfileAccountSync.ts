import { whenActionLaneClear } from '../lib/actionLane';
import { useCallback, useEffect, useRef } from 'react';
import { clearClubPrivateReadCaches } from '../lib/clubPrivateReadCaches';
import { ownProfile } from '../lib/ownProfile';
import { readSettingsPageCache, writeSettingsPageCache } from '../lib/settingsPageCache';
import { PROFILE_PREFERENCE_DEFAULTS as defaults } from '../lib/profilePreferenceDefaults';
import { masterBus } from '../core/MasterBus';
import { useUserStore } from '../stores/useUserStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { PLAYER_NAME_COLUMNS } from '../utils/playerDisplayName';
import { resolveVipStatus } from '../utils/vipStatus';
import { reportError } from '../utils/errorReporter';
import { useMasterBusBroadcastChannel } from './useMasterBusBroadcastChannel';

type Domain = 'metadata' | 'settings' | 'diamonds';
const DOMAINS: Domain[] = ['metadata', 'settings', 'diamonds'];
const SOURCE = 'profile-account';
const COLUMNS: Record<Domain, string> = {
  metadata: `${PLAYER_NAME_COLUMNS},bio,player_tags,login_streak,is_vip,vip_tier,vip_expires_at`,
  settings:
    'profile_theme:settings->theme,achievement_notifications:settings->achievementNotifications,settlement_alerts:settings->settlementAlerts',
  diamonds: 'diamonds',
};

/** One owner-only carrier, never a row replication subscription or a polling loop. */
export function ProfileAccountSync() {
  const userId = useUserStore((state) => state.user?.id);
  const refreshRef = useRef<(domains: Domain[], notify?: boolean) => void>(() => {});
  /* EVERY ANNOUNCEMENT FROM THIS CARRIER IS A RECHECK.
     No club id: a tab return, the network coming back or this channel
     rejoining, where a signal MAY have been missed (2026-11-29: every tab
     return threw Player Management away and rebuilt it).
     A club id: the database's `member_scope_changed`, which
     fn_publish_club_member_scope sends to EVERY upline of a member whose row
     changed: a player joining, leaving or moving between agents anywhere
     below the viewer. For a club owner that is every membership change in the
     club, including each Post-Deploy check account joining and leaving
     (measured 2026-12-01: about 20 an hour on KINGS CLUB). Announced as an
     access change, each one threw away every open Player Management page,
     search, scroll and cards, in every tab. It says nothing about the
     viewer's own access: the club workspace re-verifies that on this same
     signal (and on the viewer's own club_members row through
     PostgresSyncHooks), and ClubPrivateDataBoundary restarts a page only
     when that verified answer changes. Pinned by
     tests/a-scope-change-below-you-never-restarts-player-management.law.test.tsx. */
  const announceScope = useCallback(
    (clubId?: string) => {
      if (!userId || useUserStore.getState().user?.id !== userId) return;
      clearClubPrivateReadCaches(userId, clubId);
      masterBus.emit(
        'GAME_MANAGEMENT_ACCESS_CHANGED',
        clubId
          ? {
              userId,
              clubId,
              scope: 'club' as const,
              scopeId: clubId,
              recheck: true as const,
              members: true as const,
            }
          : { userId, recheck: true as const }
      );
    },
    [userId]
  );

  useEffect(() => {
    const media =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: light)')
        : null;
    const changed = () => {
      const store = useSettingsStore.getState();
      if (store.themePreference === 'auto')
        store.receiveTheme('auto', useUserStore.getState().user?.id);
    };
    changed();
    media?.addEventListener('change', changed);
    return () => media?.removeEventListener('change', changed);
  }, []);

  useEffect(() => {
    if (!userId) return;
    let alive = true,
      epoch = 0,
      reading = false,
      scheduled = false,
      notifyMetadata = false;
    const pending = new Set<Domain>();
    const versions: Record<Domain, number> = { metadata: 0, settings: 0, diamonds: 0 };
    let controller: AbortController | null = null;
    const owns = () => alive && useUserStore.getState().user?.id === userId;

    const read = async () => {
      scheduled = false;
      if (!owns() || reading || document.visibilityState === 'hidden' || !pending.size) return;
      reading = true;
      /* THE ACTION LANE (2026-12-06): the account read waits while the
         viewer's own decision is up, so it never competes with their action
         on a weak connection. Domains requested meanwhile join this read. */
      await whenActionLaneClear();
      if (!owns()) {
        reading = false;
        return;
      }
      const domains = [...pending];
      pending.clear();
      const announce = notifyMetadata;
      notifyMetadata = false;
      const requestedEpoch = epoch;
      const requestedVersions = { ...versions };
      const request = new AbortController();
      controller = request;
      const timeout = window.setTimeout(() => {
        request.abort();
        if (owns() && epoch === requestedEpoch)
          reportError(
            new Error('Account profile read timed out'),
            'ProfileAccountSync.Read_failed'
          );
      }, 15_000);
      const current = (domain: Domain) =>
        owns() &&
        epoch === requestedEpoch &&
        versions[domain] === requestedVersions[domain] &&
        !request.signal.aborted;
      try {
        /* The player's own row, through the owner door (ruling 25): the
           `diamonds` domain is their balance, which only its owner reads, and
           a column grant is not per row. */
        const result = await ownProfile(userId)
          .select(`id,${domains.map((domain) => COLUMNS[domain]).join(',')}`)
          .abortSignal(request.signal)
          .maybeSingle();
        if (result.error) throw result.error;
        const row = result.data as unknown as Record<string, unknown> | null;
        if (!row || row.id !== userId) throw new Error('Account profile unavailable');
        if (domains.includes('metadata') && current('metadata')) {
          const owner = useUserStore.getState().user;
          if (owner?.id === userId) {
            const names = Object.fromEntries(
              PLAYER_NAME_COLUMNS.split(',').map((key) => {
                const column = key.trim();
                return [column, row[column]];
              })
            );
            useUserStore.setState({
              user: { ...owner, ...names, vip_status: resolveVipStatus(row) },
            });
            if (announce)
              masterBus.emit('PROFILE_UPDATED', { userId, updates: {}, source: SOURCE });
          }
        }
        if (domains.includes('settings') && current('settings')) {
          const saved = readSettingsPageCache(userId) || {};
          const next: Record<string, unknown> = { ...saved };
          const preference =
            row.profile_theme === 'light' ||
            row.profile_theme === 'dark' ||
            row.profile_theme === 'auto'
              ? row.profile_theme
              : defaults.theme;
          next.theme = preference;
          next.achievementNotifications =
            typeof row.achievement_notifications === 'boolean'
              ? row.achievement_notifications
              : defaults.achievementNotifications;
          next.settlementAlerts =
            typeof row.settlement_alerts === 'boolean'
              ? row.settlement_alerts
              : defaults.settlementAlerts;
          if (!writeSettingsPageCache(userId, next)) {
            reportError(
              new Error('Account settings cache is unavailable'),
              'ProfileAccountSync.Preference_cache_failed'
            );
          }
          useSettingsStore.getState().receiveTheme(preference, userId);
          masterBus.emit('SETTINGS_UPDATED', { userId, settings: next, source: SOURCE });
        }
        if (domains.includes('diamonds') && current('diamonds')) {
          if (!Number.isSafeInteger(row.diamonds) || Number(row.diamonds) < 0)
            throw new Error('Invalid account diamond balance');
          masterBus.emit('DIAMOND_BALANCE_CHANGED', {
            userId,
            newBalance: Number(row.diamonds),
            delta: 0,
            source: SOURCE,
          });
        }
      } catch (error) {
        if (owns() && epoch === requestedEpoch && !request.signal.aborted) {
          reportError(error, 'ProfileAccountSync.Read_failed');
        }
      } finally {
        window.clearTimeout(timeout);
        if (controller === request) controller = null;
        reading = false;
        if (owns() && pending.size) schedule();
      }
    };
    const schedule = () => {
      if (!scheduled && !reading && owns()) {
        scheduled = true;
        queueMicrotask(() => {
          void read();
        });
      }
    };
    const refresh = (domains: Domain[], notify = true) => {
      if (!owns()) return;
      for (const domain of domains) {
        versions[domain] += 1;
        pending.add(domain);
      }
      notifyMetadata ||= notify && domains.includes('metadata');
      schedule();
    };
    refreshRef.current = refresh;
    const visible = () => {
      if (document.visibilityState !== 'hidden') {
        announceScope();
        refresh(DOMAINS);
      }
    };
    const off = [
      masterBus.subscribe('PROFILE_UPDATED', ({ payload }) => {
        if (payload.userId === userId && payload.source !== SOURCE) refresh(['metadata'], false);
      }),
      masterBus.subscribe('UI_THEME_CHANGED', ({ payload }) => {
        if (payload.key === 'theme' && (!payload.userId || payload.userId === userId))
          versions.settings += 1;
      }),
      masterBus.subscribe('SETTINGS_UPDATED', ({ payload }) => {
        if (payload.source !== SOURCE && (!payload.userId || payload.userId === userId))
          versions.settings += 1;
      }),
      masterBus.subscribe('DIAMOND_BALANCE_CHANGED', ({ payload }) => {
        if (payload.source !== SOURCE && (!payload.userId || payload.userId === userId))
          versions.diamonds += 1;
      }),
      useUserStore.subscribe((next, previous) => {
        if (next.user?.id === previous.user?.id) return;
        epoch += 1;
        controller?.abort();
        pending.clear();
        if (next.user?.id === userId) refresh(DOMAINS);
      }),
    ];
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('online', visible);
    refresh(DOMAINS);
    return () => {
      alive = false;
      epoch += 1;
      controller?.abort();
      pending.clear();
      off.forEach((stop) => stop());
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('online', visible);
      if (refreshRef.current === refresh) refreshRef.current = () => {};
    };
  }, [announceScope, userId]);

  useMasterBusBroadcastChannel({
    channelName: userId ? `profile-account:${userId}` : null,
    event: 'account_changed',
    private: true,
    onPayload: (message) => {
      const payload = (
        message as {
          payload?: {
            user_id?: unknown;
            domains?: unknown;
            club_id?: unknown;
            cluster_id?: unknown;
            reason?: unknown;
          };
        }
      )?.payload;
      if (!userId || payload?.user_id !== userId || !Array.isArray(payload.domains)) return;
      /* The database opened a Lightning pool session for this player
         (20261025025154): relay it to the table that offers View Game. */
      if (
        payload.reason === 'lightning_room_opened' &&
        typeof payload.cluster_id === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(payload.cluster_id)
      )
        masterBus.emit('LIGHTNING_ROOM_OPENED', { userId, clusterId: payload.cluster_id });
      if (
        payload.reason === 'member_scope_changed' &&
        typeof payload.club_id === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(payload.club_id)
      )
        announceScope(payload.club_id);
      const domains = payload.domains.filter((domain): domain is Domain =>
        DOMAINS.includes(domain as Domain)
      );
      if (domains.length) refreshRef.current(domains);
    },
    onSubscriptionStatus: (status) => {
      if (status === 'SUBSCRIBED') {
        // A disconnected channel can miss an assignment. Clear every owned read
        // cache before mounted private routes recheck their current server scope.
        announceScope();
        refreshRef.current(DOMAINS);
        // A rejoin can follow a missed room signal: every mounted Lightning
        // anchor re-reads its session once.
        if (userId) masterBus.emit('LIGHTNING_ROOM_OPENED', { userId });
      }
    },
  });
  return null;
}
