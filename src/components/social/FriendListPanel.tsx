import { usePlayerPreference } from '../../hooks/usePlayerPreference';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  FRIEND LIST PANEL — Social Friends Component
 * Displays friend list with online status and quick actions
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { NotedPlayerMark } from '../common/PlayerNoteMarker';
import { useState, useEffect, useRef, memo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useIsMounted } from '../../hooks/useIsMounted';
import { supabase } from '../../lib/supabase';
import { useMasterBusSubscription } from '../../hooks/useMasterBusSubscription';
import { useAuthUser } from '../../hooks/useAuthUser';
import { useProfilePresence } from '../../hooks/useProfilePresence';
import { PlayerAvatar } from '../avatars/PlayerAvatar';
import { haptic } from '../../services/HapticService';
import type { VipTier, PresenceStatus } from '../avatars/PlayerAvatar';
import styles from './FriendListPanel.module.css';
import { reportError } from '../../utils/errorReporter';
import { sanitizePostgrestFilterValue } from '../../utils/postgrestFilter';
import { playerDisplayName, PLAYER_NAME_COLUMNS } from '../../utils/playerDisplayName';
import { resolveVipStatus, type VipColumns } from '../../utils/vipStatus';
import { InviteLinkIcon } from '../table/TableMenuIcons';

/**
 * The avatar's status ring, from the only VIP truth there is.
 *
 * Dan, 2026-09-04: "THERE IS NO SUCH THING AS 'PLATINUM VIP' BTW. JUST VIP,
 * AND LIFETIME VIP." So this is a two-state fact rendered in the ring
 * vocabulary `PlayerAvatar.css` already paints - it is NOT a revived ladder,
 * and nothing here derives a tier from points, level or diamonds.
 *
 * Before this, the panel passed `profiles.tier` through an `as VipTier` cast.
 * That column reads 'Newcomer' on all 1,310 production rows, so every friend
 * got `tier-Newcomer` - a class with no colour - and no player ever saw a
 * ring, VIP or not. The cast is what hid it from the compiler.
 */
const ringTier = (row: VipColumns | null | undefined): VipTier | undefined => {
  const status = resolveVipStatus(row);
  if (status === 'lifetime') return 'diamond';
  if (status === 'vip') return 'gold';
  return undefined;
};

interface Friend {
  id: string;
  friendId: string;
  displayName: string;
  username: string;
  avatarUrl?: string;
  isOnline: boolean;
  status?: PresenceStatus;
  tableName?: string;
  level?: number;
  vipTier?: VipTier;
  xpProgress?: number;
}

interface FriendListPanelProps {
  onMessageClick?: (friendId: string, friendName: string) => void;
  onProfileClick?: (friendId: string) => void;
  onInviteClick?: (friendId: string) => void;
}

function FriendListPanelInner({
  onMessageClick,
  onProfileClick,
  onInviteClick,
}: FriendListPanelProps) {
  const { user } = useAuthUser();
  const navigate = useNavigate();
  /* TAPPING A FRIEND OPENS THEIR PROFILE (2026-10-19). The Profile page mounts
     this panel with no handlers, so the avatar tap only buzzed. The caller's
     handler still wins when one is given. */
  const openProfile = (friendId: string) =>
    onProfileClick ? onProfileClick(friendId) : navigate(`/profile/${friendId}`);
  const [friends, setFriends] = useState<Friend[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = usePlayerPreference('friendList.search', '', 'global');
  const [showAddFriend, setShowAddFriend] = useState(false);
  const [addFriendInput, setAddFriendInput] = useState('');
  const [addingFriend, setAddingFriend] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [visibleFriends, setVisibleFriends] = useState<Set<number>>(new Set());
  const loadFriendsRef = useRef<() => void>(() => {});
  const animTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const isMounted = useIsMounted();

  useEffect(() => {
    return () => {
      animTimers.current.forEach(clearTimeout);
      animTimers.current = [];
    };
  }, []);

  useEffect(() => {
    if (user?.id) {
      loadFriends();
    }
  }, [user?.id]);

  // Keep loadFriendsRef pointing to the latest loadFriends
  useEffect(() => {
    loadFriendsRef.current = loadFriends;
  });

  // ── Bus Listeners: cross-page friend list reactivity ──
  useMasterBusSubscription('FRIEND_REQUEST_ACCEPTED', () => {
    loadFriendsRef.current();
  });

  useMasterBusSubscription('FRIEND_REQUEST_SENT', () => {
    loadFriendsRef.current();
  });

  useMasterBusSubscription('TABLE_SEATED', () => {
    loadFriendsRef.current(); // Refresh to pick up "playing" status
  });

  useMasterBusSubscription('TABLE_LEFT', () => {
    loadFriendsRef.current();
  });

  const loadFriends = async () => {
    if (!user?.id) return;
    setLoading(true);

    try {
      // Get friends list — BIDIRECTIONAL: user may be user_id OR friend_id
      // Query 1: friendships where I am user_id (I sent the request)
      const { data: outbound, error: outErr } = await supabase
        .from('friendships')
        .select('id, friend_id')
        .eq('user_id', user.id)
        .eq('status', 'accepted');

      // Query 2: friendships where I am friend_id (they sent the request)
      const { data: inbound, error: inErr } = await supabase
        .from('friendships')
        .select('id, user_id')
        .eq('friend_id', user.id)
        .eq('status', 'accepted');

      if (outErr) throw outErr;
      if (inErr) throw inErr;

      // Batch-fetch all friend profiles (no FK hints needed)
      const outboundIds = (outbound || []).map((f: any) => f.friend_id);
      const inboundIds = (inbound || []).map((f: any) => f.user_id);
      const allFriendIds = [...new Set([...outboundIds, ...inboundIds])];
      const profileMap: Record<string, any> = {};
      if (allFriendIds.length > 0) {
        try {
          const { data: profiles } = await supabase
            .from('profiles')
            // `tier` is NOT a VIP column - it reads 'Newcomer' on every row.
            // VIP is the three columns utils/vipStatus resolves. See ringTier.
            .select(
              `id, ${PLAYER_NAME_COLUMNS}, avatar_url, level, is_vip, vip_tier, vip_expires_at`
            )
            .in('id', allFriendIds);
          if (profiles) {
            for (const p of profiles) profileMap[p.id] = p;
          }
        } catch (e) {
          reportError(e, 'FriendListPanel.inboundIds');
          /* non-critical */
        }
      }

      // Map outbound friends (friend_id is the other person)
      const outboundFriends: Friend[] = (outbound || []).map((f: any) => {
        const p = profileMap[f.friend_id];
        return {
          id: f.id,
          friendId: f.friend_id,
          displayName: playerDisplayName(p),
          username: p?.username || '',
          avatarUrl: p?.avatar_url,
          isOnline: false,
          status: 'offline' as PresenceStatus,
          tableName: undefined,
          level: p?.level || 1,
          vipTier: ringTier(p),
        };
      });

      // Map inbound friends (user_id is the other person)
      const inboundFriends: Friend[] = (inbound || []).map((f: any) => {
        const p = profileMap[f.user_id];
        return {
          id: f.id,
          friendId: f.user_id,
          displayName: playerDisplayName(p),
          username: p?.username || '',
          avatarUrl: p?.avatar_url,
          isOnline: false,
          status: 'offline' as PresenceStatus,
          tableName: undefined,
          level: p?.level || 1,
          vipTier: ringTier(p),
        };
      });

      // Merge and deduplicate by friendId
      const seen = new Set<string>();
      const friendList: Friend[] = [];
      for (const f of [...outboundFriends, ...inboundFriends]) {
        if (!seen.has(f.friendId)) {
          seen.add(f.friendId);
          friendList.push(f);
        }
      }

      // Sort by online status
      friendList.sort((a, b) => {
        if (a.isOnline && !b.isOnline) return -1;
        if (!a.isOnline && b.isOnline) return 1;
        return a.displayName.localeCompare(b.displayName);
      });

      if (isMounted.current) {
        setFriends(friendList);
        // Stagger entrance — tracked for cleanup
        animTimers.current.forEach(clearTimeout);
        animTimers.current = [];
        setVisibleFriends(new Set());
        friendList.forEach((_, i) => {
          const t = setTimeout(() => setVisibleFriends((prev) => new Set(prev).add(i)), i * 50);
          animTimers.current.push(t);
        });
      }
    } catch (err) {
      reportError(err, 'FriendListPanel.Failed_to_load_friends');
    }
    if (isMounted.current) setLoading(false);
  };

  const handleAddFriend = async () => {
    if (!addFriendInput.trim() || !user?.id) return;
    setAddingFriend(true);
    setError(null);

    try {
      // Find user by username
      const { data: targetUser, error: findError } = await supabase
        .from('profiles')
        .select('id, username, display_name')
        .ilike('username', addFriendInput.trim())
        .maybeSingle();

      if (!isMounted.current) return;

      if (findError || !targetUser) {
        setError('User Not Found');
        setAddingFriend(false);
        return;
      }

      if (targetUser.id === user.id) {
        setError("You Can't Add Yourself");
        setAddingFriend(false);
        return;
      }

      // Check if already friends
      const { data: existing, error: existingErr } = await supabase
        .from('friendships')
        .select('id')
        .eq('user_id', user.id)
        .eq('friend_id', targetUser.id)
        .maybeSingle();

      if (!isMounted.current) return;

      /* A FAILED CHECK IS NOT "NOT FRIENDS YET" (2026-08-29). Only `data` was
         destructured, and a Supabase builder resolves with {data: null, error}
         rather than rejecting -- so any failure of this lookup read as "no
         friendship" and fell through to the insert below. The unique
         constraint refuses the duplicate, so what the player actually saw was
         a raw database error where "Already friends" was the truth. */
      if (existingErr) {
        reportError(existingErr, 'FriendListPanel.friendship_check');
        setError('Could Not Check That Friendship. Try Again.');
        setAddingFriend(false);
        return;
      }

      if (existing) {
        setError('Already Friends');
        setAddingFriend(false);
        return;
      }

      // Create friendship request
      const { error: friendError } = await supabase.from('friendships').insert({
        user_id: user.id,
        friend_id: targetUser.id,
        status: 'pending',
      });

      if (friendError) throw friendError;

      // Notify target user (non-critical — don't throw)
      const { error: notifyError } = await supabase.from('notifications').insert({
        user_id: targetUser.id,
        type: 'friend_request',
        title: 'Friend Request',
        message: `${playerDisplayName(user)} wants to be your friend!`,
        data: { from_user_id: user.id },
      });
      if (notifyError) console.warn('[Friends] notification insert failed:', notifyError.message);

      if (isMounted.current) {
        setAddFriendInput('');
        setShowAddFriend(false);
        setError(null);
      }
    } catch (err) {
      if (isMounted.current) setError('Failed To Send Request');
    }
    if (isMounted.current) setAddingFriend(false);
  };

  const handleRemoveFriend = async (friendshipId: string) => {
    if (!user?.id) return;
    // SECURITY: Only allow deleting friendships the current user is part of
    const { error } = await supabase
      .from('friendships')
      .delete()
      .eq('id', friendshipId)
      .or(
        `user_id.eq.${sanitizePostgrestFilterValue(user.id)},friend_id.eq.${sanitizePostgrestFilterValue(user.id)}`
      );
    if (error) {
      reportError(error, 'FriendListPanel.Failed_to_remove_friend');
      return;
    }
    setFriends((prev) => prev.filter((f) => f.id !== friendshipId));
  };

  /* Online-now by the one definition (fn_profile_presence: the flag AND a
     heartbeat under five minutes old), re-asked every minute while shown.
     Until 2026-10-05 every friend here was hard-coded offline. */
  const livePresence = useProfilePresence(friends.map((f) => f.friendId));
  const friendsWithPresence: Friend[] = friends
    .map((f) => {
      const online = livePresence.get(f.friendId) === true;
      const status: PresenceStatus =
        f.status === 'playing' ? 'playing' : online ? 'online' : 'offline';
      return { ...f, isOnline: online, status };
    })
    .sort((a, b) => {
      if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
      return a.displayName.localeCompare(b.displayName);
    });

  const filteredFriends = friendsWithPresence.filter(
    (f) =>
      f.displayName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      f.username.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const onlineCount = friendsWithPresence.filter((f) => f.isOnline).length;

  const getStatusIcon = (status?: string): string => {
    switch (status) {
      case 'online':
        return '●';
      case 'playing':
        return '♠';
      case 'away':
        return '●';
      default:
        return '●';
    }
  };

  return (
    <div className={styles.panel}>
      {/* Header */}
      <div className={styles.header}>
        <h3> Friends</h3>
        <span className={styles.onlineCount}>{onlineCount} Online</span>
      </div>

      {/* Search */}
      <div className={styles.searchBar}>
        <input
          type="text"
          placeholder="Search Friends..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
        <button className={styles.addBtn} onClick={() => setShowAddFriend(!showAddFriend)}>
          +
        </button>
      </div>

      {/* Add Friend */}
      {showAddFriend && (
        <div className={styles.addFriendRow}>
          <input
            type="text"
            placeholder="Enter Username..."
            value={addFriendInput}
            onChange={(e) => setAddFriendInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleAddFriend()}
          />
          <button onClick={handleAddFriend} disabled={addingFriend}>
            {addingFriend ? '...' : 'Add'}
          </button>
        </div>
      )}

      {error && <div className={styles.error}>{error}</div>}

      {/* Friend List */}
      <div className={styles.list}>
        {loading ? (
          <div className={styles.loading}>Loading...</div>
        ) : filteredFriends.length === 0 ? (
          <div className={styles.empty}>
            {searchQuery ? 'No Friends Match Your Search' : 'No Friends Yet'}
          </div>
        ) : (
          filteredFriends.map((friend, idx) => (
            <div
              key={friend.id}
              className={styles.friendRow}
              style={{
                opacity: visibleFriends.has(idx) ? 1 : 0,
                transform: visibleFriends.has(idx) ? 'translateX(0)' : 'translateX(-8px)',
                transition: 'all 0.35s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
              }}
            >
              <PlayerAvatar
                src={friend.avatarUrl}
                name={friend.displayName}
                size="md"
                vipTier={friend.vipTier}
                level={friend.level}
                presenceStatus={friend.status}
                isPlaying={friend.status === 'playing'}
                showPresence={true}
                showLevelBadge={true}
                showVipRing={true}
                onClick={() => {
                  haptic.selection();
                  openProfile(friend.friendId);
                }}
              />

              <div className={styles.info}>
                <span className={styles.name}>
                  <NotedPlayerMark playerId={friend.friendId} />
                  {friend.displayName}
                </span>
                {friend.status === 'playing' && friend.tableName && (
                  <span className={styles.playing}>{friend.tableName}</span>
                )}
              </div>

              <div className={styles.actions}>
                {/* A Message control with nowhere to go is not shown: it
                    buzzed and did nothing (2026-10-19). Same rule as Invite. */}
                {onMessageClick && (
                  <button
                    className={styles.iconBtn}
                    onClick={() => {
                      haptic.light();
                      onMessageClick(friend.friendId, friend.displayName);
                    }}
                    title="Message"
                    aria-label="Message"
                  ></button>
                )}
                {friend.isOnline && onInviteClick && (
                  <button
                    type="button"
                    className={styles.iconBtn}
                    onClick={() => {
                      haptic.light();
                      onInviteClick(friend.friendId);
                    }}
                    title="Invite To Table"
                    aria-label="Invite To Table"
                  >
                    <InviteLinkIcon />
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
export default memo(FriendListPanelInner);
