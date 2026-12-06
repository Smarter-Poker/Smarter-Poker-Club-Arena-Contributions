import { arenaDisplayText } from '../lib/arenaDisplay/text';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  PUBLIC PROFILE PAGE — View Another Player's Profile
 * ═══════════════════════════════════════════════════════════════════════════════
 * Shows: arena avatar, poker alias, bio, VIP tier, level, player number,
 * mutual friends, and action buttons (Add Friend, Message, Block, Report,
 * Share). The name and the face are the ones the felt shows: alias and
 * library art, never a legal name or the social photo (playerDisplayName.ts,
 * arenaAvatarSeparation.test.ts).
 *
 * 2026-09-04 #SmarterCasinoRealism audit: the QR code is rendered locally
 * (qrcode.react, already a dependency) instead of by api.qrserver.com, which
 * put every profile URL through a third party and drew a blank on a phone
 * with no route to it. The share button reports a clipboard refusal instead
 * of celebrating one. The "Achievement Showcase" that read a field no profile
 * ever carried is gone.
 *
 * 2026-11-28 #SmarterDesign (player pages batch P7): wears the arena workspace
 * (visual twin of ProfilePage): chrome mast with the chrome "?", credential
 * plate on a thin chrome case, four arena-meter record tiles, chrome-stat
 * action keys with the primary lit, mutual friends and QR on chrome cases.
 * Every className stays module-composed (tests/unit/profileCredential.test.ts).
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { useIsMounted } from '../hooks/useIsMounted';
import { useParams, useNavigate } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import { profileService } from '../services/ProfileService';
import type { UserProfile } from '../services/ProfileService';
import { friendSuggestionService } from '../services/FriendSuggestionService';
import { blockService } from '../services/BlockService';
import { sanitizePostgrestFilterValue } from '../utils/postgrestFilter';
import { playerStatusService } from '../services/PlayerStatusService';
import type { PlayerStatus } from '../services/PlayerStatusService';
import { useAuthUser } from '../hooks/useAuthUser';
import { NotedPlayerMark } from '../components/common/PlayerNoteMarker';
import PageBar from '../components/help/PageBar';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import '../components/ops/ArenaOps.css';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { useToast } from '../components/common/Toast';
import { supabase } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import { PlayerAvatar } from '../components/avatars/PlayerAvatar';
import PlayerBlockModal from '../components/social/PlayerBlockModal';
import styles from './PublicProfilePage.module.css';
import PageSkeleton from '../components/common/PageSkeleton';
import { generateDefaultAvatar } from '../utils/avatarGenerator';
import { reportError } from '../utils/errorReporter';
import { vipStatusLabel } from '../utils/vipStatus';
import type { ArenaRecord } from '../utils/arenaRecord';
import { readSeparatedPublicArenaRecord } from '../services/PublicArenaRecordRead';
import { formatCount, formatPct, formatMemberSince } from '../utils/format';
import { shareButtonLabel, shareLink } from '../lib/share';

const PUBLIC_PROFILE_SUMMARY =
  "A Player's Public Credential: Their Arena Name, Record And Where They Are Playing, With Ways To Add Them As A Friend Or Share Their Profile.";

export default function PublicProfilePage() {
  const { userId } = useParams<{ userId: string }>();
  const navigate = useNavigate();
  const { user } = useAuthUser();
  const toast = useToast();
  const isMounted = useIsMounted();

  const [profile, setProfile] = useState<UserProfile | null>(null);
  /* Cash behavior and finalized tournament results are read independently.
     Only recorded nonfinancial fields are public; no club identity, private
     cards, wallet, profit or note data is requested. */
  const [record, setRecord] = useState<ArenaRecord | null>(null);
  const [mutualFriends, setMutualFriends] = useState<
    { id: string; arenaName: string; avatarUrl?: string }[]
  >([]);
  const [friendStatus, setFriendStatus] = useState<
    'none' | 'pending_sent' | 'pending_received' | 'friends'
  >('none');
  const [isBlocked, setIsBlocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showBlockModal, setShowBlockModal] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [playerStatus, setPlayerStatus] = useState<PlayerStatus | null>(null);

  const loadingRef = useRef<string | null>(null);
  const activeRecordScope = `${user?.id ?? ''}:${userId ?? ''}`;
  const activeRecordScopeRef = useRef(activeRecordScope);
  activeRecordScopeRef.current = activeRecordScope;

  // Clear previous player's data synchronously when navigating /profile/A -> /profile/B.
  useEffect(() => {
    setProfile(null);
    setRecord(null);
    setMutualFriends([]);
    setFriendStatus('none');
    setIsBlocked(false);
    setPlayerStatus(null);
    setShowBlockModal(false);
    setLoadError(null);
    setLoading(Boolean(userId && user?.id && userId !== user?.id));
    loadingRef.current = null;
  }, [activeRecordScope, userId, user?.id]);

  useEffect(() => {
    document.title = profile
      ? `${arenaDisplayText(profile.displayName || 'Player')} | Smarter Poker`
      : 'Player Profile | Smarter Poker';
  }, [profile]);

  useVisibilityRefresh(() => loadProfile({ silent: true }));
  const loadProfile = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!userId || !user?.id) return;

      // If viewing own profile, redirect
      if (userId === user.id) {
        navigate('/profile', { replace: true });
        return;
      }

      const isSilent = options?.silent === true;
      const requestScope = `${user?.id ?? ''}:${userId ?? ''}`;
      if (loadingRef.current === requestScope) return;
      loadingRef.current = requestScope;
      if (!isSilent) {
        setLoading(true);
        setLoadError(null);
      }
      try {
        const [profileData, mutuals, blocked, friendship, status, arenaRecord] = await Promise.all([
          profileService.getPublicProfile(userId),
          friendSuggestionService.getMutualFriends(user.id, userId),
          blockService.isBlocked(user.id, userId),
          checkFriendship(user.id, userId).catch((error) => {
            reportError(error, 'PublicProfilePage.Friendship_check_failed');
            return null;
          }),
          playerStatusService.getPlayerStatus(userId),
          readSeparatedPublicArenaRecord(userId).catch((error) => {
            reportError(error, 'PublicProfilePage.record');
            return null;
          }),
        ]);

        if (!isMounted.current || activeRecordScopeRef.current !== requestScope) return;
        setProfile(profileData);
        setRecord(arenaRecord);
        setMutualFriends(mutuals);
        setIsBlocked(blocked);
        if (friendship !== null) setFriendStatus(friendship);
        setPlayerStatus(status);
        setLoadError(null);
      } catch (err) {
        reportError(err, 'PublicProfilePage.Load_error');
        if (isMounted.current && activeRecordScopeRef.current === requestScope && !isSilent) {
          setLoadError('Could Not Load This Player Profile Right Now.');
          toast.error('Failed to load profile');
        }
      } finally {
        if (loadingRef.current === requestScope) {
          loadingRef.current = null;
          if (isMounted.current) setLoading(false);
        }
      }
    },
    [isMounted, navigate, toast, userId, user?.id]
  );

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  // Bus listeners: real-time friend/block state sync (guarded on visibility + active scope)
  useEffect(() => {
    const scopeAtMount = activeRecordScope;
    const stillCurrent = () => isMounted.current && activeRecordScopeRef.current === scopeAtMount;
    const unsubFriend = masterBus.subscribeDebounced(
      'FRIEND_REQUEST_ACCEPTED',
      () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        if (user?.id && userId && stillCurrent()) {
          checkFriendship(user.id, userId)
            .then((next) => {
              if (stillCurrent()) setFriendStatus(next);
            })
            .catch((e) => console.warn('[PublicProfile] Friendship check failed:', e));
        }
      },
      300
    );
    const unsubFriendSent = masterBus.subscribeDebounced(
      'FRIEND_REQUEST_SENT',
      (event) => {
        if (stillCurrent() && event.payload?.toUserId === userId) {
          setFriendStatus('pending_sent');
        }
      },
      300
    );
    const unsubBlock = masterBus.subscribeDebounced(
      'USER_BLOCKED',
      (event) => {
        if (stillCurrent() && event.payload?.blockedUserId === userId) {
          setIsBlocked(true);
        }
      },
      300
    );
    const unsubUnblock = masterBus.subscribeDebounced(
      'USER_UNBLOCKED',
      (event) => {
        if (stillCurrent() && event.payload?.unblockedUserId === userId) {
          setIsBlocked(false);
        }
      },
      300
    );
    // Q3 Phase 10: Refresh player status when profile is updated
    const unsubProfile = masterBus.subscribeDebounced(
      'PROFILE_UPDATED',
      (event) => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        if (stillCurrent() && event.payload?.userId === userId) {
          playerStatusService
            .getPlayerStatus(userId)
            .then((next) => {
              if (stillCurrent()) setPlayerStatus(next);
            })
            .catch((e) => console.warn('[PublicProfile] Player status refresh failed:', e));
        }
      },
      500
    );
    return () => {
      unsubFriend();
      unsubFriendSent();
      unsubBlock();
      unsubUnblock();
      unsubProfile();
    };
  }, [activeRecordScope, isMounted, userId, user?.id]);

  // Check friendship status (propagates DB error to caller instead of fabricating 'none')
  async function checkFriendship(
    myId: string,
    theirId: string
  ): Promise<'none' | 'pending_sent' | 'pending_received' | 'friends'> {
    const safeMyId = sanitizePostgrestFilterValue(myId);
    const safeTheirId = sanitizePostgrestFilterValue(theirId);
    const { data: friendshipRows, error } = await supabase
      .from('friendships')
      .select('status, user_id')
      .or(
        `and(user_id.eq.${safeMyId},friend_id.eq.${safeTheirId}),and(user_id.eq.${safeTheirId},friend_id.eq.${safeMyId})`
      )
      // Accepted relationships can be stored in both directions. Asking
      // PostgREST for maybeSingle() turns that valid reciprocal pair into a
      // PGRST116 error, so inspect the bounded pair instead.
      .limit(2);
    if (error) {
      throw error;
    }

    if (!friendshipRows?.length) return 'none';
    if (friendshipRows.some((row) => row.status === 'accepted')) return 'friends';

    const pending = friendshipRows.find((row) => row.status === 'pending');
    if (pending) {
      return pending.user_id === myId ? 'pending_sent' : 'pending_received';
    }
    return 'none';
  }

  // Send friend request
  const handleAddFriend = async () => {
    if (!user?.id || !userId) return;
    setActionLoading(true);
    try {
      const { error } = await supabase.from('friendships').insert({
        user_id: user.id,
        friend_id: userId,
        status: 'pending',
      });
      if (error) throw error;
      if (!isMounted.current) return;
      setFriendStatus('pending_sent');
      masterBus.emit('FRIEND_REQUEST_SENT', { fromUserId: user.id, toUserId: userId });
      if (isMounted.current) toast.success('Friend request sent!');
    } catch (err) {
      reportError(err, 'PublicProfilePage.Add_friend_error');
      if (isMounted.current) toast.error('Failed to send friend request');
    }
    if (isMounted.current) setActionLoading(false);
  };

  // Accept friend request
  const handleAcceptFriend = async () => {
    if (!user?.id || !userId) return;
    setActionLoading(true);
    try {
      const { data: pending, error: lookupError } = await supabase
        .from('friendships')
        .select('id')
        .eq('user_id', userId)
        .eq('friend_id', user.id)
        .eq('status', 'pending')
        .limit(1);
      if (lookupError) throw lookupError;
      const pendingId = pending?.[0]?.id;
      if (!pendingId) throw new Error('Friend request is no longer pending');
      const { data, error } = await supabase.rpc('accept_friendship', {
        p_friendship_id: pendingId,
      });
      if (error) throw error;
      if (data?.success !== true) throw new Error(data?.error || 'Friend request was not accepted');
      if (!isMounted.current) return;
      setFriendStatus('friends');
      masterBus.emit('FRIEND_REQUEST_ACCEPTED', { userId: user.id, friendId: userId });
      if (isMounted.current) toast.success('Friend request accepted!');
    } catch (err) {
      reportError(err, 'PublicProfilePage.Accept_friend_error');
      if (isMounted.current) toast.error('Failed to accept request');
    }
    if (isMounted.current) setActionLoading(false);
  };

  // Message this player — uses compose deep-link into the embedded messenger.
  // The messenger already has full 'start or resume conversation' logic internally
  // (router.query.uid path in messenger.js line 2721), so no pre-flight Supabase
  // call is needed. This saves a round-trip and eliminates the old broken
  // navigate('/messages/:convId') pattern that pointed at a non-existent route.
  const handleMessage = () => {
    if (!userId) return;
    navigate(`/messages?compose=${userId}`);
  };

  // Block confirmed
  const handleBlockConfirm = async (reason?: string) => {
    if (!user?.id || !userId) return;
    const success = await blockService.blockUser(user.id, userId, reason);
    if (!isMounted.current) return;
    if (success) {
      setIsBlocked(true);
      setShowBlockModal(false);
      if (isMounted.current) toast.success('Player blocked');
    } else {
      if (isMounted.current) toast.error('Failed to block player');
    }
  };

  // Unblock
  const handleUnblock = async () => {
    if (!user?.id || !userId) return;
    setActionLoading(true);
    const success = await blockService.unblockUser(user.id, userId);
    if (!isMounted.current) return;
    setActionLoading(false);
    if (success) {
      setIsBlocked(false);
      toast.success('Player unblocked');
    } else {
      toast.error('Failed to unblock player');
    }
  };

  /* The clipboard write is a promise that can be refused (no permission,
     insecure context, a WebView with no clipboard). The old handler fired the
     success toast before the promise settled, so a refused copy still said
     "Profile link copied!". */
  const handleShare = async () => {
    if (!userId) return;
    const link = playerStatusService.generateProfileLink(userId);
    const outcome = await shareLink({
      source: 'PublicProfilePage.share',
      title: 'Smarter Poker Player',
      url: link,
    });
    if (outcome === 'copied') toast.success('Profile Link Copied');
    if (outcome === 'failed') toast.error('Could Not Copy The Link. Scan The QR Code Instead.');
  };

  if (loading) {
    return (
      <div className={`${styles.publicProfilePage} arena-workspace`}>
        <ArenaWorkspaceHeader
          area="settings"
          title="Player Profile"
          summary={PUBLIC_PROFILE_SUMMARY}
        />
        <div className={`${styles.publicProfileLoading} arena-case arena-ops-case`}>
          <PageSkeleton variant="default" />
          <p>Loading Profile...</p>
        </div>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className={`${styles.publicProfilePage} arena-workspace`}>
        <ArenaWorkspaceHeader
          area="settings"
          title="Player Profile"
          summary={PUBLIC_PROFILE_SUMMARY}
        />
        <div
          className={`${styles.publicProfileEmpty} arena-case arena-ops-case`}
          role={loadError ? 'alert' : undefined}
        >
          {!loadError && (
            <span className={styles.emptyIcon} aria-hidden="true">
              ◉
            </span>
          )}
          <h2 className={`${styles.emptyTitle} arena-section-title`}>
            {loadError || 'Player Not Found'}
          </h2>
          <div className={`${styles.emptyActions} arena-switch arena-ops-primary`}>
            {loadError ? (
              <button type="button" className={styles.actionBtn} onClick={() => void loadProfile()}>
                Retry
              </button>
            ) : (
              <button
                type="button"
                className={styles.actionBtn}
                onClick={() => navigate('/search')}
              >
                Find Players
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  /* Shared with the owner's credential (utils/format). These two surfaces
     formatted the same join date differently - "October 2025" here, "Oct 25"
     there - and neither guarded a null created_at. */
  const memberSince = formatMemberSince(profile.createdAt);
  /* `getPublicProfile` resolves this through playerDisplayName(data,'arena'),
     which never returns an empty string - it falls back to 'Player'. The
     `|| profile.username` that used to sit here was therefore unreachable, and
     a raw username is not the arena name: it skips the alias. */
  const arenaName = profile.displayName || 'Player';
  const profileLink = userId ? playerStatusService.generateProfileLink(userId) : '';

  return (
    <article className={`${styles.publicProfilePage} arena-workspace`}>
      {/* #SmarterDesign (Dan 2026-11-27): the chrome mast carries the page
          title and the chrome "?" (the description behind it). The player's
          own name and bio stay on the credential below. */}
      <ArenaWorkspaceHeader
        area="settings"
        title="Player Profile"
        summary={PUBLIC_PROFILE_SUMMARY}
      />
      <PageBar
        title="Player Profile"
        titleAs={false}
        showHelp={false}
        className={styles.emptyPageBar}
      />

      {/* Header with avatar & name */}
      <header className={`${styles.publicProfileHeader} arena-case arena-ops-case`}>
        <div className={styles.profileHero}>
          <PlayerAvatar
            src={profile.avatarUrl || generateDefaultAvatar()}
            name={arenaName}
            size="xl"
            showPresence={false}
            showLevelBadge={true}
            level={profile.level}
            showVipRing={false}
          />
          <h1 className={styles.profileUsername}>
            {arenaName}
            <NotedPlayerMark
              playerId={profile.id}
              viewerId={user?.id ?? null}
              size={18}
              className={styles.profileNoteMark}
              opensNote
              playerName={arenaName}
              playerAvatar={profile.avatarUrl}
            />
          </h1>
          {profile.playerNumber && (
            <span className={styles.profileHandle}>Player #{profile.playerNumber}</span>
          )}
          {profile.bio && <p className={styles.profileBio}>{profile.bio}</p>}
          <div className={styles.profileBadges}>
            {/* VIP or Lifetime VIP. There is no tier ladder (utils/vipStatus). */}
            {profile.vipStatus && profile.vipStatus !== 'none' && (
              <span
                className={`${styles.vipBadge}${profile.vipStatus === 'lifetime' ? ` ${styles.vipBadge_Lifetime}` : ''}`}
              >
                {vipStatusLabel(profile.vipStatus)}
              </span>
            )}
            {/* profiles.level is 1 on every row; a "Level 1" badge said
                nothing. The club count is a real fact about the player. */}
            {record && record.clubs > 0 && (
              <span className={styles.levelBadge}>
                {formatCount(record.clubs)} {record.clubs === 1 ? 'Cash Club' : 'Cash Clubs'}
              </span>
            )}
            <span className={styles.memberSince}>Member Since {memberSince}</span>
          </div>

          <span className={styles.memberSince}>
            Recorded Chip Cash Play / Finalized Chip Tournaments
          </span>
          <dl className={styles.publicProfileRecord} aria-label="Arena Record">
            <div className={`${styles.recordCell} arena-meter`}>
              <dt>Cash Hands</dt>
              <dd>{record ? formatCount(record.hands) : '-'}</dd>
            </div>
            <div className={`${styles.recordCell} arena-meter`}>
              <dt>Cash VPIP / PFR</dt>
              <dd>
                {record && record.hands > 0
                  ? `${formatPct(record.vpip, 0)} / ${formatPct(record.pfr, 0)}`
                  : '-'}
              </dd>
            </div>
            <div className={`${styles.recordCell} arena-meter`}>
              <dt>Tourneys</dt>
              <dd>{record ? formatCount(record.tournamentsPlayed) : '-'}</dd>
            </div>
            <div className={`${styles.recordCell} arena-meter`}>
              <dt>Titles</dt>
              <dd>{record ? formatCount(record.tournamentsWon) : '-'}</dd>
            </div>
          </dl>

          {/* Q3: Playing-At & Status */}
          {playerStatus?.playingAt && playerStatus.playingAtTableId ? (
            <button
              type="button"
              className={styles.playingAtBadge}
              onClick={() => navigate(`/table/${playerStatus.playingAtTableId}`)}
            >
              <span className={styles.playingAtDot} aria-hidden="true" />
              Playing At <strong>{playerStatus.playingAt}</strong>
            </button>
          ) : playerStatus?.playingAt ? (
            <div className={`${styles.playingAtBadge} ${styles.playingAtBadge_Static}`}>
              <span className={styles.playingAtDot} aria-hidden="true" />
              Playing At <strong>{playerStatus.playingAt}</strong>
            </div>
          ) : null}
          {playerStatus?.statusText && (
            <p className={styles.playerStatusText}>{playerStatus.statusText}</p>
          )}
        </div>
      </header>

      {/* Action Buttons */}
      <div
        className={`${styles.profileActions} arena-switch arena-ops-keys${
          isBlocked || friendStatus === 'none' || friendStatus === 'pending_received'
            ? ' arena-ops-primary'
            : ''
        }`}
        role="group"
        aria-label="Player Actions"
      >
        {isBlocked ? (
          <button
            type="button"
            className={`${styles.actionBtn} ${styles.unblockBtn}`}
            onClick={handleUnblock}
            disabled={actionLoading}
          >
            {actionLoading ? 'Working...' : 'Unblock'}
          </button>
        ) : (
          <>
            {friendStatus === 'none' && (
              <button
                type="button"
                className={`${styles.actionBtn} ${styles.addFriendBtn}`}
                onClick={handleAddFriend}
                disabled={actionLoading}
              >
                Add Friend
              </button>
            )}
            {friendStatus === 'pending_sent' && (
              <button type="button" className={`${styles.actionBtn} ${styles.pendingBtn}`} disabled>
                Request Sent
              </button>
            )}
            {friendStatus === 'pending_received' && (
              <button
                type="button"
                className={`${styles.actionBtn} ${styles.acceptBtn}`}
                onClick={handleAcceptFriend}
                disabled={actionLoading}
              >
                ✓ Accept Request
              </button>
            )}
            {friendStatus === 'friends' && (
              <button type="button" className={`${styles.actionBtn} ${styles.friendsBtn}`} disabled>
                ✓ Friends
              </button>
            )}
            <button
              type="button"
              className={`${styles.actionBtn} ${styles.messageBtn}`}
              onClick={handleMessage}
              disabled={actionLoading}
            >
              Message
            </button>
            <button
              type="button"
              className={`${styles.actionBtn} ${styles.blockBtn}`}
              onClick={() => setShowBlockModal(true)}
              aria-label={`Block ${arenaName}`}
            >
              Block
            </button>
          </>
        )}
        {/*
          PHASE 7 — the review queue could never receive anything.
          ReportPlayerPage has always written to user_reports, and
          clubs/:clubId/reports has always read it, but nothing anywhere
          linked to the form: user_reports held ZERO rows. This is the
          missing half - staff could review reports no player could file.
          Report stays reachable while the player is BLOCKED too: staff
          review needs the report regardless of who can see whom.
        */}
        <button
          type="button"
          className={`${styles.actionBtn} ${styles.reportBtn}`}
          onClick={() => navigate(`/report/${userId}`)}
          aria-label={`Report ${arenaName}`}
        >
          Report
        </button>
        {/* No `share-btn` class: this page never styled one, and the bare global
            `.share-btn` in the hand-replayer is `position: absolute` - with that
            stylesheet loaded, Share left the grid and floated. `actionBtn` is
            its real styling. */}
        <button type="button" className={styles.actionBtn} onClick={handleShare}>
          {shareButtonLabel()}
        </button>
      </div>

      {/* Mutual Friends */}
      {mutualFriends.length > 0 && (
        <section
          className={`${styles.mutualFriendsSection} arena-case arena-ops-case`}
          aria-labelledby="mutual-friends-heading"
        >
          <h3
            id="mutual-friends-heading"
            className={`${styles.sectionHeading} arena-section-title`}
          >
            {mutualFriends.length} Mutual Friend{mutualFriends.length !== 1 ? 's' : ''}
          </h3>
          <div className={styles.mutualFriendsList}>
            {mutualFriends.slice(0, 6).map((friend) => (
              <button
                type="button"
                key={friend.id}
                className={styles.mutualFriendChip}
                onClick={() => navigate(`/profile/${friend.id}`)}
              >
                <img
                  src={friend.avatarUrl || generateDefaultAvatar()}
                  alt=""
                  className={styles.mutualAvatar}
                  loading="lazy"
                  onError={(e) => {
                    (e.target as HTMLImageElement).src = generateDefaultAvatar();
                  }}
                />
                <span>{friend.arenaName}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Q3: Profile QR Code, rendered locally. */}
      {profileLink && (
        <section
          className={`${styles.profileQrSection} arena-case arena-ops-case`}
          aria-labelledby="profile-qr-heading"
        >
          <h3 id="profile-qr-heading" className={`${styles.sectionHeading} arena-section-title`}>
            Scan To Connect
          </h3>
          <div className={styles.profileQrImage} role="img" aria-label={`QR Code For ${arenaName}`}>
            <QRCodeSVG value={profileLink} size={160} level="M" marginSize={1} />
          </div>
          <p className={styles.qrHint}>Scan At The Table To Add As Friend</p>
        </section>
      )}

      {/* Block Modal */}
      {showBlockModal && (
        <PlayerBlockModal
          playerName={arenaName}
          onConfirm={handleBlockConfirm}
          onCancel={() => setShowBlockModal(false)}
        />
      )}
    </article>
  );
}
