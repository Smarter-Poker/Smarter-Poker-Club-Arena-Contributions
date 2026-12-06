import { usePlayerPreference } from '../hooks/usePlayerPreference';
import { NotedPlayerMark } from '../components/common/PlayerNoteMarker';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import PageBar from '../components/help/PageBar';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import '../components/ops/ArenaOps.css';
import ConfirmModal from '../components/common/ConfirmModal';
import { useToast } from '../components/common/Toast';
import FriendActivityFeed from '../components/social/FriendActivityFeed';
import FriendChallengeModal from '../components/social/FriendChallengeModal';
import FriendChallengesPanel from '../components/social/FriendChallengesPanel';
import FriendSuggestions from '../components/social/FriendSuggestions';
import { masterBus } from '../core/MasterBus';
import { useAuthUser } from '../hooks/useAuthUser';
import { useProfilePresence } from '../hooks/useProfilePresence';
import { useIsMounted } from '../hooks/useIsMounted';
import { useMasterBusChannel } from '../hooks/useMasterBusChannel';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { exportToCSV } from '../lib/export';
import { holdUnsavedWork, mayLeaveCurrentPage } from '../lib/navigationGuard';
import { supabase } from '../lib/supabase';
import { readPresence } from '../lib/ownProfile';
import { generateAvatarSvg, sizedStorageUrl } from '../utils/avatarGenerator';
import { reportError } from '../utils/errorReporter';
import { sanitizePostgrestFilterValue } from '../utils/postgrestFilter';
import { fetchAllRows, type PagedResult } from '../utils/fetchAllRows';
import { PLAYER_NAME_COLUMNS } from '../utils/playerDisplayName';
import { retryFetch } from '../utils/retryFetch';
import {
  chunkSocialProfileIds,
  isSocialProfileOnline,
  resolveSocialProfile,
  type SocialGraphProfile,
} from '../utils/socialGraph';
import './FriendsPage.css';

interface Friend {
  id: string;
  user_id: string;
  username: string;
  avatar_url?: string;
  is_online: boolean;
  /** The presence door's answer: online now by a fresh heartbeat. */
  source_online: boolean;
  profile_available: boolean;
}

interface FriendshipEdge {
  id: string;
  friend_id?: string;
  user_id?: string;
}

interface ConnectionDiagnostics {
  unavailableProfiles: number;
}

type FriendsTab = 'friends' | 'requests' | 'activity' | 'challenges';

const FRIEND_TABS: Array<{ id: FriendsTab; label: string }> = [
  { id: 'friends', label: 'Friends' },
  { id: 'requests', label: 'Requests' },
  { id: 'activity', label: 'Activity' },
  { id: 'challenges', label: 'Challenges' },
];

const FR_CACHE_PREFIX = 'fr_cache_v2_';
const FR_CACHE_TS_PREFIX = 'fr_cache_v2_ts_';
const FR_CACHE_TTL = 5 * 60 * 1000;
const FRIENDS_PAGE_SIZE = 40;
const SOCIAL_GRAPH_FETCH_SIZE = 500;

async function readCompleteSocialSet<T>(
  label: string,
  makePageQuery: (from: number, to: number) => PromiseLike<PagedResult<T>>,
  isMounted: { current: boolean }
): Promise<T[]> {
  const result = await retryFetch(
    async () => {
      try {
        return {
          data: await fetchAllRows<T>(makePageQuery, {
            pageSize: SOCIAL_GRAPH_FETCH_SIZE,
            label,
          }),
          error: null,
        };
      } catch (error) {
        return {
          data: null,
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    },
    { maxRetries: 2, isMountedRef: isMounted }
  );

  if (result.error) throw new Error(result.error.message);
  return result.data || [];
}

function getFriendsTab(value: string | null): FriendsTab {
  if (value === 'pending') return 'requests';
  if (value === 'recent') return 'activity';
  return FRIEND_TABS.some((tab) => tab.id === value) ? (value as FriendsTab) : 'friends';
}

function getCachedFriends(userId: string): Friend[] | null {
  try {
    const tsRaw = sessionStorage.getItem(FR_CACHE_TS_PREFIX + userId);
    if (tsRaw && Date.now() - Number.parseInt(tsRaw, 10) > FR_CACHE_TTL) {
      sessionStorage.removeItem(FR_CACHE_PREFIX + userId);
      sessionStorage.removeItem(FR_CACHE_TS_PREFIX + userId);
      return null;
    }
    const raw = sessionStorage.getItem(FR_CACHE_PREFIX + userId);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function setCachedFriends(userId: string, data: Friend[]) {
  try {
    /* The cache keeps who your friends are, never who was online when it was
       written: an answer up to FR_CACHE_TTL old would show a stale "online"
       until the presence door is re-asked. Restored rows start offline and
       light up from the live answer (2026-10-05 audit). */
    const withoutPresence = data.map((friend) => ({
      ...friend,
      source_online: false,
      is_online: false,
    }));
    sessionStorage.setItem(FR_CACHE_PREFIX + userId, JSON.stringify(withoutPresence));
    sessionStorage.setItem(FR_CACHE_TS_PREFIX + userId, String(Date.now()));
  } catch {
    // A full session cache must never block the live friends experience.
  }
}

export default function FriendsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuthUser();
  const toast = useToast();
  const isMounted = useIsMounted();
  const activeTab = getFriendsTab(searchParams.get('tab'));
  const [friends, setFriends] = useState<Friend[]>([]);
  const [pendingRequests, setPendingRequests] = useState<Friend[]>([]);
  const [loading, setLoading] = useState(true);
  /* A failed load and an empty account used to render identically - both were
     "Build Your Poker Circle". This is what tells them apart. */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = usePlayerPreference('FriendsPage:searchQuery', '');
  const [visibleFriendCount, setVisibleFriendCount] = useState(FRIENDS_PAGE_SIZE);
  const [connectionDiagnostics, setConnectionDiagnostics] = useState<ConnectionDiagnostics>({
    unavailableProfiles: 0,
  });
  const [challengeTarget, setChallengeTarget] = useState<{ id: string; name: string } | null>(null);
  const [removeTarget, setRemoveTarget] = useState<Friend | null>(null);
  const [removingFriend, setRemovingFriend] = useState(false);
  const [busyRequestId, setBusyRequestId] = useState<string | null>(null);
  const loadFriendsRef = useRef(async () => {});
  const hasDataRef = useRef(false);
  const loadingRef = useRef(false);
  const requestSeqRef = useRef(0);
  const activeUserIdRef = useRef<string | null>(user?.id ?? null);
  activeUserIdRef.current = user?.id ?? null;

  useEffect(() => (challengeTarget ? holdUnsavedWork() : undefined), [challengeTarget]);

  useEffect(() => {
    document.title = 'Community Connections | Smarter Poker';
  }, []);

  useEffect(() => {
    setVisibleFriendCount(FRIENDS_PAGE_SIZE);
  }, [searchQuery]);

  useEffect(() => {
    const legacyTab = searchParams.get('tab');
    if (legacyTab !== 'pending' && legacyTab !== 'recent') return;
    const next = new URLSearchParams(searchParams);
    next.set('tab', getFriendsTab(legacyTab));
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const selectTab = (tab: FriendsTab) => {
    const next = new URLSearchParams(searchParams);
    if (tab === 'friends') next.delete('tab');
    else next.set('tab', tab);
    setSearchParams(next);
  };

  // Reset account-scoped state immediately when switching accounts or signing out.
  useEffect(() => {
    requestSeqRef.current += 1;
    loadingRef.current = false;
    hasDataRef.current = false;
    setFriends([]);
    setPendingRequests([]);
    setLoadError(null);
    setChallengeTarget(null);
    setRemoveTarget(null);
    setBusyRequestId(null);
    setConnectionDiagnostics({ unavailableProfiles: 0 });
    if (!user?.id) {
      setLoading(false);
      return;
    }
    const cached = getCachedFriends(user.id);
    if (cached && cached.length > 0) {
      setFriends(cached);
      setConnectionDiagnostics({
        unavailableProfiles: cached.filter((friend) => !friend.profile_available).length,
      });
      hasDataRef.current = true;
      setLoading(false);
    } else {
      setLoading(true);
    }
  }, [user?.id]);

  /* THE SKELETON WAITS FOR THE ANSWER, NOT FOR A CLOCK (2026-09-05).
     A mount-only `setTimeout(() => setLoading(false), 5000)` used to sit here.
     It was unconditional, so on any load slower than five seconds - and
     retryFetch alone can spend 1s + 2s of backoff before it returns - the
     skeleton was replaced by the "Build Your Poker Circle" empty state while
     the queries were still in flight. The page told a person with 1,309
     friends that they had none. Loading now ends when the load ends, in the
     `finally` of loadFriends, and a load that FAILS says so (loadError below)
     instead of impersonating an empty account. */

  useVisibilityRefresh(() => loadFriendsRef.current());

  useEffect(() => {
    if (user?.id) loadFriendsRef.current();
  }, [user?.id]);

  /* NO SECOND DEFINITION OF ONLINE (2026-10-05). A Realtime presence channel
     ('global-presence') used to mark a friend online whenever they had this
     page open, ahead of the presence door. Only people can ever join that
     channel - a house player never opens a browser - so "online here but
     offline everywhere else" said exactly who was a person. Online-now is the
     presence door's answer alone, re-asked every minute while shown
     (useProfilePresence; tests/presence-has-one-definition.law.test.ts). */

  /* THE ANNOUNCEMENT MATCHES WHAT HAPPENED (2026-09-05).
     This listened for INSERT only and toasted "New friend request received!"
     for every one of them - including the row written when somebody ACCEPTS
     you, which is an insert with status 'accepted'. It also never saw an
     UPDATE (your outgoing request being accepted) or a DELETE (being removed),
     so the list silently kept showing people who were no longer there until
     the tab was refocused. Now every change reloads, and only a genuinely
     pending row announces itself. */
  const handleFriendshipChange = useCallback(
    (payload?: { eventType?: string; new?: { status?: string | null } | null }) => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      loadFriendsRef.current();
      const isNewPendingRequest =
        payload?.eventType === 'INSERT' && payload?.new?.status === 'pending';
      if (isNewPendingRequest)
        toast.success('New Friend Request Received', undefined, () => {
          if (!mayLeaveCurrentPage()) return;
          navigate('/friends?tab=requests');
        });
    },
    [toast, navigate]
  );

  useMasterBusChannel({
    channelName: user?.id ? `friend-requests-${user.id}` : null,
    table: 'friendships',
    filter: user?.id ? `friend_id=eq.${user.id}` : null,
    event: '*',
    onPayload: handleFriendshipChange,
    enabled: !!user?.id,
  });

  useEffect(() => {
    let active = true;
    const handler = () => {
      if (!active) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      setIsRefreshing(true);
      loadFriendsRef.current().finally(() => {
        if (active) setIsRefreshing(false);
      });
    };
    const unsubs = [
      masterBus.subscribeDebounced('FRIEND_REQUEST_ACCEPTED', handler, 500),
      masterBus.subscribeDebounced('FRIEND_REQUEST_SENT', handler, 500),
      masterBus.subscribeDebounced('PROFILE_UPDATED', handler, 500),
      masterBus.subscribeDebounced('USER_BLOCKED', handler, 500),
      masterBus.subscribeDebounced('USER_UNBLOCKED', handler, 500),
    ];
    return () => {
      active = false;
      unsubs.forEach((unsubscribe) => unsubscribe());
    };
  }, []);

  const loadFriends = useCallback(
    async (getIsMounted?: () => boolean) => {
      const targetUserId = user?.id;
      if (!targetUserId || loadingRef.current) return;
      loadingRef.current = true;
      const reqSeq = ++requestSeqRef.current;
      const isCurrent = () =>
        (!getIsMounted || getIsMounted()) &&
        isMounted.current &&
        activeUserIdRef.current === targetUserId &&
        requestSeqRef.current === reqSeq;
      if (!hasDataRef.current) setLoading(true);

      try {
        const [sentRows, receivedRows, pendingRows] = await Promise.all([
          readCompleteSocialSet<FriendshipEdge>(
            'FriendsPage.accepted_sent',
            (from, to) =>
              supabase
                .from('friendships')
                .select('id, friend_id, status')
                .eq('user_id', user.id)
                .eq('status', 'accepted')
                .order('created_at', { ascending: false })
                /* A TOTAL ORDER, OR .range() LOSES ROWS (2026-09-05).
                   `created_at` is not unique here: on the founder's account
                   1,309 accepted rows carry only 485 distinct timestamps and
                   the largest tie group is 214. Postgres may order tied rows
                   differently for each OFFSET window, so a tie straddling a
                   500-row page boundary gets partly skipped and partly
                   repeated - the page displayed 1,274 of 1,309 friends, and
                   which 35 went missing changed between loads. The id makes
                   the sort total, so the windows partition the set exactly. */
                .order('id', { ascending: false })
                .range(from, to),
            isMounted
          ),
          readCompleteSocialSet<FriendshipEdge>(
            'FriendsPage.accepted_received',
            (from, to) =>
              supabase
                .from('friendships')
                .select('id, user_id, status')
                .eq('friend_id', user.id)
                .eq('status', 'accepted')
                .order('created_at', { ascending: false })
                /* A TOTAL ORDER, OR .range() LOSES ROWS (2026-09-05).
                   `created_at` is not unique here: on the founder's account
                   1,309 accepted rows carry only 485 distinct timestamps and
                   the largest tie group is 214. Postgres may order tied rows
                   differently for each OFFSET window, so a tie straddling a
                   500-row page boundary gets partly skipped and partly
                   repeated - the page displayed 1,274 of 1,309 friends, and
                   which 35 went missing changed between loads. The id makes
                   the sort total, so the windows partition the set exactly. */
                .order('id', { ascending: false })
                .range(from, to),
            isMounted
          ),
          readCompleteSocialSet<FriendshipEdge>(
            'FriendsPage.pending_received',
            (from, to) =>
              supabase
                .from('friendships')
                .select('id, user_id')
                .eq('friend_id', user.id)
                .eq('status', 'pending')
                .order('created_at', { ascending: false })
                /* A TOTAL ORDER, OR .range() LOSES ROWS (2026-09-05).
                   `created_at` is not unique here: on the founder's account
                   1,309 accepted rows carry only 485 distinct timestamps and
                   the largest tie group is 214. Postgres may order tied rows
                   differently for each OFFSET window, so a tie straddling a
                   500-row page boundary gets partly skipped and partly
                   repeated - the page displayed 1,274 of 1,309 friends, and
                   which 35 went missing changed between loads. The id makes
                   the sort total, so the windows partition the set exactly. */
                .order('id', { ascending: false })
                .range(from, to),
            isMounted
          ),
        ]);

        const sentFriendIds = sentRows.map((item) => item.friend_id).filter(Boolean) as string[];
        const receivedFriendIds = receivedRows
          .map((item) => item.user_id)
          .filter(Boolean) as string[];
        const pendingUserIds = pendingRows.map((item) => item.user_id).filter(Boolean) as string[];
        const allProfileIds = [
          ...new Set([...sentFriendIds, ...receivedFriendIds, ...pendingUserIds]),
        ];
        const profileMap = new Map<string, SocialGraphProfile>();

        if (allProfileIds.length > 0) {
          const batches = await Promise.all(
            chunkSocialProfileIds(allProfileIds).map((ids) =>
              retryFetch(
                () =>
                  supabase
                    .from('profiles')
                    /* Public columns only: a friend's last-seen time is
                       theirs (ruling 25). Online-now comes from the presence
                       door below. */
                    .select(`id, ${PLAYER_NAME_COLUMNS}, avatar_url:arena_avatar_url`)
                    .in('id', ids),
                { maxRetries: 2, isMountedRef: isMounted }
              )
            )
          );
          const presence = await readPresence(allProfileIds);
          for (const batch of batches) {
            if (batch.error) throw batch.error;
            for (const profile of batch.data || []) {
              profileMap.set(profile.id, {
                ...(profile as SocialGraphProfile),
                is_online: presence.get(profile.id) === true,
              });
            }
          }
        }

        const sentMapped = sentRows.map((friendship) => ({
          id: friendship.id,
          friendId: friendship.friend_id,
        }));
        const receivedMapped = receivedRows.map((friendship) => ({
          id: friendship.id,
          friendId: friendship.user_id,
        }));
        const unique = new Map<string, Friend>();

        [...sentMapped, ...receivedMapped].forEach((friendship) => {
          if (!friendship.friendId || unique.has(friendship.friendId)) return;
          const resolved = resolveSocialProfile(profileMap.get(friendship.friendId));
          unique.set(friendship.friendId, {
            id: friendship.id,
            user_id: friendship.friendId,
            username: resolved.name,
            avatar_url: resolved.avatarUrl,
            source_online: resolved.sourceOnline,
            profile_available: resolved.available,
            is_online: resolved.sourceOnline,
          });
        });

        if (!isCurrent()) return;
        const nextFriends = Array.from(unique.values());
        setFriends(nextFriends);
        setCachedFriends(targetUserId, nextFriends);
        setConnectionDiagnostics({
          unavailableProfiles: nextFriends.filter((friend) => !friend.profile_available).length,
        });
        /* TRUE MEANS "THIS PAGE HAS AN ANSWER", NOT "THE ANSWER WAS NOT
           EMPTY" (2026-09-05). It used to be `nextFriends.length > 0`, and the
           effect below only skips a reload when it is true - so for any
           account with zero friends the guard never latched and every presence
           `sync` (which builds a fresh Set each time, hence a fresh loadFriends
           identity) re-ran all three paged friendships queries, forever. */
        hasDataRef.current = true;
        setPendingRequests(
          pendingRows
            .filter((request) => request.user_id)
            .map((request) => {
              const requestUserId = request.user_id as string;
              const resolved = resolveSocialProfile(profileMap.get(requestUserId));
              return {
                id: request.id,
                user_id: requestUserId,
                username: resolved.name,
                avatar_url: resolved.avatarUrl,
                source_online: resolved.sourceOnline,
                profile_available: resolved.available,
                is_online: resolved.sourceOnline,
              };
            })
        );
        setLoadError(null);
      } catch (error) {
        reportError(error, 'FriendsPage.Failed_to_load_friends');
        if (isCurrent()) {
          toast.error('Failed to load friends');
          setLoadError('Your Connections Could Not Be Reached');
        }
      } finally {
        if (requestSeqRef.current === reqSeq) loadingRef.current = false;
        if (isCurrent()) setLoading(false);
      }
    },
    [isMounted, toast, user?.id]
  );

  useEffect(() => {
    loadFriendsRef.current = loadFriends;
  }, [loadFriends]);

  useEffect(() => {
    if (user?.id && !hasDataRef.current) loadFriends();
  }, [loadFriends, user?.id]);

  const acceptRequest = async (friendshipId: string) => {
    if (busyRequestId) return;
    setBusyRequestId(friendshipId);
    try {
      const { data, error } = await supabase.rpc('accept_friendship', {
        p_friendship_id: friendshipId,
      });
      if (error) throw error;
      if (data?.success !== true) throw new Error(data?.error || 'Friend request was not accepted');
      masterBus.emit('FRIEND_REQUEST_ACCEPTED', { friendshipId });
      await loadFriends();
      if (isMounted.current) toast.success('Friend request accepted!');
    } catch (error) {
      reportError(error, 'FriendsPage.Failed_to_accept_request');
      if (isMounted.current) toast.error('Failed to accept request');
    } finally {
      if (isMounted.current) setBusyRequestId(null);
    }
  };

  const declineRequest = async (friendshipId: string) => {
    if (busyRequestId) return;
    setBusyRequestId(friendshipId);
    try {
      const { error } = await supabase
        .from('friendships')
        .delete()
        .eq('id', friendshipId)
        .eq('friend_id', user?.id);
      if (error) throw error;
      await loadFriends();
      if (isMounted.current) toast.success('Friend request declined');
    } catch (error) {
      reportError(error, 'FriendsPage.Failed_to_decline_request');
      if (isMounted.current) toast.error('Failed to decline request');
    } finally {
      if (isMounted.current) setBusyRequestId(null);
    }
  };

  const removeFriend = async () => {
    if (!removeTarget) return;
    setRemovingFriend(true);
    try {
      /* BOTH DIRECTIONS, OR THE FRIEND COMES BACK (2026-09-05).
         Every friendship on this platform is stored as a reciprocal pair - one
         row each way - and the list dedupes them to a single entry keyed by the
         other person's id, so `removeTarget.id` is whichever row happened to be
         seen first. Deleting only that row left the mirror behind and the
         friend reappeared on the next load. Deleting by the PAIR removes the
         relationship; the user filter keeps it to relationships this account is
         actually part of, which is what RLS would enforce anyway. */
      const viewerId = user?.id;
      if (!viewerId) throw new Error('Not signed in');
      const otherId = removeTarget.user_id;
      const safeViewerId = sanitizePostgrestFilterValue(viewerId);
      const safeOtherId = sanitizePostgrestFilterValue(otherId);
      const { error } = await supabase
        .from('friendships')
        .delete()
        .or(
          `and(user_id.eq.${safeViewerId},friend_id.eq.${safeOtherId}),and(user_id.eq.${safeOtherId},friend_id.eq.${safeViewerId})`
        );
      if (error) throw error;
      setRemoveTarget(null);
      await loadFriends();
      toast.success('Friend removed');
    } catch (error) {
      reportError(error, 'FriendsPage.Failed_to_remove_friend');
      toast.error('Failed to remove friend');
    } finally {
      if (isMounted.current) setRemovingFriend(false);
    }
  };

  /* The load's presence answer, superseded by the same door re-asked every
     minute while shown, so a friend goes offline when their heartbeat does. */
  const livePresence = useProfilePresence([
    ...friends.map((friend) => friend.user_id),
    ...pendingRequests.map((request) => request.user_id),
  ]);
  const friendsWithStatus = friends.map((friend) => ({
    ...friend,
    is_online: isSocialProfileOnline(friend.user_id, livePresence, friend.source_online),
  }));
  const requestsWithStatus = pendingRequests.map((request) => ({
    ...request,
    is_online: isSocialProfileOnline(request.user_id, livePresence, request.source_online),
  }));
  const filteredFriends = friendsWithStatus.filter((friend) =>
    friend.username.toLowerCase().includes(searchQuery.trim().toLowerCase())
  );
  const onlineFriends = filteredFriends.filter((friend) => friend.is_online);
  const offlineFriends = filteredFriends.filter((friend) => !friend.is_online);
  const visibleFriends = [...onlineFriends, ...offlineFriends].slice(0, visibleFriendCount);
  const visibleOnlineFriends = visibleFriends.filter((friend) => friend.is_online);
  const visibleOfflineFriends = visibleFriends.filter((friend) => !friend.is_online);
  const onlineCount = friendsWithStatus.filter((friend) => friend.is_online).length;

  const exportFriends = () => {
    try {
      exportToCSV(filteredFriends, 'friends_list.csv', [
        { key: 'username', label: 'Username' },
        { key: 'is_online', label: 'Online' },
        { key: 'user_id', label: 'User ID' },
      ]);
      toast.success('Friends exported!');
    } catch (error) {
      reportError(error, 'FriendsPage.export');
      toast.error('Export failed');
    }
  };

  return (
    <main className="friends-page arena-workspace">
      {/* #SmarterDesign (Dan 2026-11-27): the chrome mast carries the title and
          the chrome "?" (the description behind it); the live counts ride
          under it as chrome readouts with the page's two keys. */}
      <ArenaWorkspaceHeader
        area="members"
        title="Your Poker Circle"
        summary="Manage Relationships, Respond To Players, Track Shared Activity, And Launch Friendly Competitions Without Losing The Game."
      />
      <PageBar
        titleAs={false}
        showHelp={false}
        title="Your Poker Circle"
        metrics={[
          { label: 'Friends', value: friends.length },
          { label: 'Online', value: onlineCount, tone: 'live' },
          {
            label: 'Requests',
            value: pendingRequests.length,
            tone: pendingRequests.length ? 'attention' : 'default',
          },
        ]}
      >
        <div className="friends-hero-keys arena-switch">
          <button
            className="friends-hero-action"
            type="button"
            onClick={() => navigate('/search?type=players')}
          >
            Find Players
          </button>
          <button
            className="friends-hero-action is-primary"
            type="button"
            onClick={() => navigate('/messages')}
          >
            Open Messenger
          </button>
        </div>
      </PageBar>

      <section
        className="friends-command arena-case arena-ops-case"
        aria-labelledby="friends-command-title"
      >
        <div className="friends-command-heading">
          <div>
            <p className="arena-ops-eyebrow">Relationship Command</p>
            <h2 id="friends-command-title" className="arena-section-title">
              Connections
            </h2>
          </div>
          {isRefreshing && (
            <span className="friends-refreshing" role="status">
              Syncing
            </span>
          )}
        </div>

        <div className="friends-tab-rail arena-switch" role="tablist" aria-label="Connection Views">
          {FRIEND_TABS.map((tab) => {
            const count =
              tab.id === 'friends'
                ? friends.length
                : tab.id === 'requests'
                  ? pendingRequests.length
                  : null;
            return (
              <button
                key={tab.id}
                id={`friends-tab-${tab.id}`}
                className={activeTab === tab.id ? 'is-active' : ''}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                aria-controls={`friends-panel-${tab.id}`}
                onClick={() => selectTab(tab.id)}
              >
                {tab.label}
                {count !== null && <span>{count}</span>}
              </button>
            );
          })}
        </div>

        {activeTab === 'friends' && (
          <div
            id="friends-panel-friends"
            className="friends-tabpanel"
            role="tabpanel"
            aria-labelledby="friends-tab-friends"
          >
            <div className="friends-toolbar">
              <label htmlFor="friends-search">Filter Your Friends</label>
              <div>
                <input
                  className="arena-ops-well"
                  id="friends-search"
                  type="search"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder="Search By Player Name"
                />
                {filteredFriends.length > 0 && (
                  <span className="friends-keys arena-switch">
                    <button type="button" onClick={exportFriends}>
                      Export CSV
                    </button>
                  </span>
                )}
              </div>
            </div>

            {connectionDiagnostics.unavailableProfiles > 0 && (
              <div className="friends-integrity-notice arena-ledger-row" role="status">
                {/* Each branch is a WHOLE phrase. Splitting the word across
                    the ternary ("Relationship" + "s Need") produced a browser
                    -painted fragment starting lower-case, which check-title-case
                    correctly refuses - and it was unreadable in the source
                    besides. */}
                <strong>
                  {connectionDiagnostics.unavailableProfiles}{' '}
                  {connectionDiagnostics.unavailableProfiles === 1
                    ? 'Relationship Needs Profile Repair'
                    : 'Relationships Need Profile Repair'}
                </strong>
                <span>
                  These Records Remain Removable, But Profile, Message, And Challenge Actions Stay
                  Disabled Until A Valid Player Profile Resolves.
                </span>
              </div>
            )}

            {loading ? (
              <div className="friends-skeleton-list" role="status" aria-label="Loading Friends">
                {Array.from({ length: 5 }).map((_, index) => (
                  <div className="friends-skeleton-row arena-ledger-row" key={index}>
                    <span />
                    <div>
                      <i />
                      <i />
                    </div>
                  </div>
                ))}
              </div>
            ) : loadError && friends.length === 0 ? (
              /* A LOAD THAT FAILED IS NOT AN EMPTY ACCOUNT (2026-09-05).
                 Both used to render "Build Your Poker Circle" with a Find
                 Players button, so a network error told the player their
                 friends were gone and offered to help them make some. */
              <div className="friends-empty" role="alert">
                <span aria-hidden="true">!</span>
                <h3>{loadError}</h3>
                <p>Your Connections Are Safe. This Is A Problem Reaching Them, Not Losing Them.</p>
                <div className="friends-keys arena-switch arena-ops-primary">
                  <button type="button" onClick={() => void loadFriends()}>
                    Try Again
                  </button>
                </div>
              </div>
            ) : filteredFriends.length === 0 ? (
              <div className="friends-empty">
                <span aria-hidden="true">◇</span>
                <h3>{searchQuery ? 'No Friends Match That Name' : 'Build Your Poker Circle'}</h3>
                <p>
                  {searchQuery
                    ? 'Clear The Filter Or Search The Wider Community.'
                    : 'Find Players You Trust, Then Message, Challenge, And Follow Their Activity Here.'}
                </p>
                <div className="friends-keys arena-switch arena-ops-primary">
                  <button type="button" onClick={() => navigate('/search?type=players')}>
                    Find Players
                  </button>
                </div>
              </div>
            ) : (
              <div className="friends-groups">
                {visibleOnlineFriends.length > 0 && (
                  <FriendGroup
                    label="Online Now"
                    friends={visibleOnlineFriends}
                    totalCount={onlineFriends.length}
                    navigate={navigate}
                    onMessage={(friend) => navigate(`/messages?compose=${friend.user_id}`)}
                    onChallenge={(friend) =>
                      setChallengeTarget({ id: friend.user_id, name: friend.username })
                    }
                    onRemove={setRemoveTarget}
                  />
                )}
                {visibleOfflineFriends.length > 0 && (
                  <FriendGroup
                    label="Offline"
                    friends={visibleOfflineFriends}
                    totalCount={offlineFriends.length}
                    navigate={navigate}
                    onMessage={(friend) => navigate(`/messages?compose=${friend.user_id}`)}
                    onChallenge={(friend) =>
                      setChallengeTarget({ id: friend.user_id, name: friend.username })
                    }
                    onRemove={setRemoveTarget}
                  />
                )}
                {visibleFriends.length < filteredFriends.length && (
                  <div className="friends-load-more">
                    <span aria-live="polite">
                      Showing {visibleFriends.length} Of {filteredFriends.length} Friends
                    </span>
                    <span className="friends-keys arena-switch">
                      <button
                        type="button"
                        onClick={() =>
                          setVisibleFriendCount((current) => current + FRIENDS_PAGE_SIZE)
                        }
                      >
                        Load{' '}
                        {Math.min(
                          FRIENDS_PAGE_SIZE,
                          filteredFriends.length - visibleFriends.length
                        )}{' '}
                        More
                      </button>
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {activeTab === 'requests' && (
          <div
            id="friends-panel-requests"
            className="friends-tabpanel"
            role="tabpanel"
            aria-labelledby="friends-tab-requests"
          >
            {loading && pendingRequests.length === 0 ? (
              <div className="friends-empty">
                <p>Loading Connection Requests...</p>
              </div>
            ) : loadError && pendingRequests.length === 0 ? (
              <div className="friends-empty" role="alert">
                <h3>{loadError}</h3>
                <div className="friends-keys arena-switch arena-ops-primary">
                  <button type="button" onClick={() => void loadFriends()}>
                    Retry
                  </button>
                </div>
              </div>
            ) : pendingRequests.length === 0 ? (
              <div className="friends-empty">
                <span aria-hidden="true">⌁</span>
                <h3>No Pending Requests</h3>
                <p>Incoming Connection Requests Will Appear Here With Clear Review Controls.</p>
                <div className="friends-keys arena-switch arena-ops-primary">
                  <button type="button" onClick={() => navigate('/search?type=players')}>
                    Discover Players
                  </button>
                </div>
              </div>
            ) : (
              <div className="friends-request-list">
                {requestsWithStatus.map((request) => (
                  <article className="friends-request-row arena-ledger-row" key={request.id}>
                    <button
                      className="friends-request-profile"
                      type="button"
                      disabled={!request.profile_available}
                      onClick={() =>
                        request.profile_available && navigate(`/profile/${request.user_id}`)
                      }
                    >
                      <FriendAvatar friend={request} />
                      <span>
                        <strong>
                          <NotedPlayerMark playerId={request.user_id} />
                          {request.username}
                        </strong>
                        <small>Wants To Connect</small>
                      </span>
                    </button>
                    <div className="friends-request-actions arena-switch">
                      <button
                        className="is-accept"
                        type="button"
                        disabled={!request.profile_available || busyRequestId !== null}
                        onClick={() => acceptRequest(request.id)}
                      >
                        {busyRequestId === request.id ? 'Working...' : 'Accept'}
                      </button>
                      <button
                        type="button"
                        disabled={busyRequestId !== null}
                        onClick={() => declineRequest(request.id)}
                      >
                        Decline
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'activity' && (
          <div
            id="friends-panel-activity"
            className="friends-tabpanel friends-activity"
            role="tabpanel"
            aria-labelledby="friends-tab-activity"
          >
            <div className="friends-panel-intro">
              <div>
                <p className="arena-ops-eyebrow">Network Pulse</p>
                <h3 className="arena-section-title">Activity & Discovery</h3>
              </div>
              <div className="friends-keys arena-switch arena-ops-primary">
                <button type="button" onClick={() => navigate('/search?type=players')}>
                  Search All Players
                </button>
              </div>
            </div>
            <FriendActivityFeed friends={friends} arena />
            <FriendSuggestions arena />
          </div>
        )}

        {activeTab === 'challenges' && (
          <div
            id="friends-panel-challenges"
            className="friends-tabpanel"
            role="tabpanel"
            aria-labelledby="friends-tab-challenges"
          >
            {user?.id ? (
              <FriendChallengesPanel userId={user.id} arena />
            ) : (
              <div className="friends-empty">
                <p>Sign In To View Friend Challenges.</p>
              </div>
            )}
          </div>
        )}
      </section>

      {user?.id && challengeTarget && (
        <FriendChallengeModal
          isOpen
          onClose={() => setChallengeTarget(null)}
          challengerId={user.id}
          challengeeId={challengeTarget.id}
          challengeeName={challengeTarget.name}
        />
      )}

      <ConfirmModal
        isOpen={!!removeTarget}
        onConfirm={removeFriend}
        onCancel={() => setRemoveTarget(null)}
        title="Remove Friend?"
        message={`Remove ${removeTarget?.username || 'this player'} from your poker circle? This does not block them.`}
        confirmText="Remove Friend"
        variant="danger"
        loading={removingFriend}
      />
    </main>
  );
}

interface FriendGroupProps {
  label: string;
  friends: Friend[];
  totalCount: number;
  navigate: (path: string) => void;
  onMessage: (friend: Friend) => void;
  onChallenge: (friend: Friend) => void;
  onRemove: (friend: Friend) => void;
}

function FriendGroup({
  label,
  friends,
  totalCount,
  navigate,
  onMessage,
  onChallenge,
  onRemove,
}: FriendGroupProps) {
  return (
    <section
      className="friend-group"
      aria-labelledby={`friend-group-${label.replace(/\s/g, '-').toLowerCase()}`}
    >
      <h3
        id={`friend-group-${label.replace(/\s/g, '-').toLowerCase()}`}
        className="arena-section-title"
      >
        {label}
        <span>{totalCount}</span>
      </h3>
      <div className="friend-group-list">
        {friends.map((friend) => (
          <article className="friend-row arena-ledger-row" key={friend.id}>
            <button
              className="friend-profile"
              type="button"
              disabled={!friend.profile_available}
              onClick={() => friend.profile_available && navigate(`/profile/${friend.user_id}`)}
            >
              <FriendAvatar friend={friend} />
              <span className="friend-copy">
                <strong>
                  <NotedPlayerMark playerId={friend.user_id} />
                  {friend.username}
                </strong>
                <small>
                  {!friend.profile_available
                    ? 'Connection Record Only'
                    : friend.is_online
                      ? 'Online Now'
                      : 'Offline'}
                </small>
              </span>
            </button>
            <div
              className={`friend-actions arena-switch ${friend.profile_available ? '' : 'is-unavailable'}`}
              aria-label={`Actions For ${friend.username}`}
            >
              {friend.profile_available && (
                <>
                  <button className="is-primary" type="button" onClick={() => onMessage(friend)}>
                    Message
                  </button>
                  <button type="button" onClick={() => onChallenge(friend)}>
                    Challenge
                  </button>
                </>
              )}
              <button className="is-danger" type="button" onClick={() => onRemove(friend)}>
                Remove
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

function FriendAvatar({ friend }: { friend: Friend }) {
  return (
    <span className="friend-avatar">
      {friend.avatar_url ? (
        <img
          src={sizedStorageUrl(friend.avatar_url, 56)}
          alt=""
          loading="lazy"
          onError={(event) => {
            event.currentTarget.onerror = null;
            event.currentTarget.src = generateAvatarSvg(
              friend.user_id || friend.username,
              friend.username
            );
          }}
        />
      ) : (
        <span aria-hidden="true">{friend.username[0]?.toUpperCase()}</span>
      )}
      {friend.is_online && <i aria-label="Online" />}
    </span>
  );
}
