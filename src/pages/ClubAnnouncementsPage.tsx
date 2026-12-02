/**
 *  CLUB ANNOUNCEMENTS PAGE - Live Updates
 */

import { useState, useEffect, useRef } from 'react';
import type { ClubRole } from '../types/clubRoles';
import { useNavigate, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import { useAuthUser } from '../hooks/useAuthUser';
import { useToast } from '../components/common/Toast';
import { sanitizeInput } from '../utils/sanitizeInput';
import ConfirmModal from '../components/common/ConfirmModal';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { holdUnsavedWork } from '../lib/navigationGuard';
import { resolveClubUUID } from '../utils/clubIdResolver';
import { formatDate } from '../utils/format';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import { ArenaState } from '../components/ops/ArenaOps';
import '../components/lobby/ArenaWorkspace.css';
import '../components/ops/ArenaOps.css';
import './ClubAnnouncementsPage.css';
import { reportError } from '../utils/errorReporter';

const announcementAnimationStyle = (index: number) => ({
  opacity: 0,
  transform: 'translateY(8px)',
  animation: `fadeInUp 0.5s ease-out ${index * 60}ms forwards`,
});

/* Whole-word plural, Title Case, for the count beside the section title. */
const postsPill = (n: number) => (n === 1 ? '1 Post' : `${n} Posts`);

interface Announcement {
  id: string;
  title: string;
  content: string;
  created_at: string;
  author_name: string;
  is_pinned: boolean;
}

export default function ClubAnnouncementsPage() {
  const navigate = useNavigate();
  const { clubId } = useParams();
  const { user } = useAuthUser();
  const toast = useToast();
  useVisibilityRefresh(() => loadAnnouncements(undefined, { silent: true }));

  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [clubName, setClubName] = useState('');
  const [loading, setLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);

  const [showComposer, setShowComposer] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');
  const [posting, setPosting] = useState(false);
  const [userRole, setUserRole] = useState<ClubRole>('player');
  const [loadError, setLoadError] = useState(false);
  const loadingRef = useRef(false);
  const scopeKey = `${clubId || ''}:${user?.id || ''}`;
  const activeScopeRef = useRef(scopeKey);
  activeScopeRef.current = scopeKey;
  const requestVersionRef = useRef(0);

  const hasComposerDraft = showComposer || Boolean(newTitle.trim() || newContent.trim());
  useEffect(() => (hasComposerDraft ? holdUnsavedWork() : undefined), [hasComposerDraft]);

  // ── CRITICAL: Reset per-club state when navigating between clubs ──
  useEffect(() => {
    activeScopeRef.current = scopeKey;
    requestVersionRef.current += 1;
    setLoading(true);
    setAnnouncements([]);
    setIsAdmin(false);
    setClubName('');
    setUserRole('player');
    setPosting(false);
    setShowComposer(false);
    setNewTitle('');
    setNewContent('');
    setDeleteTarget(null);
    setLoadError(false);
    loadingRef.current = false;
    return () => {
      requestVersionRef.current += 1;
      if (activeScopeRef.current === scopeKey) activeScopeRef.current = '';
    };
  }, [scopeKey]);

  useEffect(() => {
    if (clubId) {
      let isMounted = true;
      let acquiredChannel: ReturnType<typeof masterBus.getOrCreateChannel> | null = null;
      loadAnnouncements(() => isMounted);

      const channelKey = `announcements-${clubId}`;

      const setupRealtime = async () => {
        const resolvedId = await resolveClubUUID(clubId);
        if (!isMounted) return;

        const channel = masterBus.getOrCreateChannel(channelKey);
        acquiredChannel = channel;
        channel
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'club_announcements',
              filter: `club_id=eq.${resolvedId}`,
            },
            (payload) => {
              if (!isMounted) return;
              if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
              if (payload.eventType === 'INSERT') {
                toast.info(' New announcement posted!');
              } else if (payload.eventType === 'UPDATE') {
                toast.info(' Announcement updated!');
              } else if (payload.eventType === 'DELETE') {
                toast.info(' Announcement removed!');
              }
              void loadAnnouncements(() => isMounted, { silent: true });
            }
          )
          .subscribe((status: string, err?: Error) => {
            if (status === 'CHANNEL_ERROR') {
              if (err)
                reportError(err?.message || err, 'ClubAnnouncementsPage._Realtime_channel_error');
            }
            if (status === 'TIMED_OUT') {
              console.warn('[ClubAnnouncementsPage] Realtime channel timed out');
            }
          });
      };

      masterBus.registerChannelFactory?.(channelKey, () => {
        if (isMounted) void setupRealtime();
      });
      setupRealtime().catch((e) =>
        console.warn('[ClubAnnouncementsPage] Realtime setup failed:', e)
      );

      return () => {
        isMounted = false;
        masterBus.removeChannelFactory?.(channelKey);
        if (acquiredChannel) {
          masterBus.removeRegisteredChannel(channelKey, acquiredChannel);
        }
      };
    }
  }, [clubId, user?.id]);

  const resolvedClubIdRef = useRef<string | null>(null);
  useEffect(() => {
    resolvedClubIdRef.current = null;
  }, [clubId]);

  // ── Bus Listeners: cross-page event reactivity ──
  useEffect(() => {
    const matchesClub = (eventClub?: unknown) => {
      if (typeof eventClub !== 'string' || !eventClub) return true;
      return (
        eventClub === clubId ||
        (resolvedClubIdRef.current !== null && eventClub === resolvedClubIdRef.current)
      );
    };
    const unsubJoined = masterBus.subscribeDebounced(
      'CLUB_JOINED',
      (event) => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        if (!matchesClub(event?.payload?.clubId)) return;
        void loadAnnouncements(undefined, { silent: true });
      },
      500
    );
    // Cross-tab sync: reload when announcements are changed from another component
    const unsubAnnouncement = masterBus.subscribeDebounced(
      'ANNOUNCEMENT_CHANGED',
      (event) => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        if (matchesClub(event?.payload?.clubId)) {
          void loadAnnouncements(undefined, { silent: true });
        }
      },
      500
    );
    return () => {
      unsubJoined();
      unsubAnnouncement();
    };
  }, [clubId, user?.id]);

  const loadAnnouncements = async (
    getIsMounted?: () => boolean,
    options?: { silent?: boolean }
  ) => {
    if (!clubId) return;
    if (activeScopeRef.current !== scopeKey || (getIsMounted && !getIsMounted())) return;
    if (loadingRef.current) return;
    loadingRef.current = true;
    const isSilent = options?.silent === true;
    const requestScope = scopeKey;
    const requestId = ++requestVersionRef.current;
    const isCurrent = () =>
      activeScopeRef.current === requestScope &&
      requestVersionRef.current === requestId &&
      (!getIsMounted || getIsMounted());
    if (!isSilent) {
      setLoadError(false);
      if (isCurrent()) setLoading(true);
    }
    try {
      const resolvedId = await resolveClubUUID(clubId);
      if (!isCurrent()) return;
      resolvedClubIdRef.current = resolvedId;
      const swrKey = `ann_cache_${user?.id || 'signed-out'}_${resolvedId}`;

      // SWR: show cached announcements instantly
      try {
        const cached = sessionStorage.getItem(swrKey);
        if (cached) {
          const c = JSON.parse(cached);
          if (Array.isArray(c)) {
            setAnnouncements(c);
            setLoading(false);
          }
        }
      } catch (e) {
        reportError(e, 'ClubAnnouncementsPage.loadAnnouncements');
        /* corrupt cache */
      }

      const { data, error } = await supabase
        .from('club_announcements')
        .select('id, title, content, created_at, is_pinned, author_id')
        .eq('club_id', resolvedId)
        .order('is_pinned', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(200);

      if (!isCurrent()) return;
      if (error) throw error;
      if (data) {
        // Batch-fetch author profiles separately (safe, no FK hint)
        const authorIds = [...new Set(data.map((a: any) => a.author_id).filter(Boolean))];
        const authorMap: Record<string, string> = {};
        if (authorIds.length > 0) {
          try {
            const { data: profs, error: profileError } = await supabase
              .from('profiles')
              .select('id, username')
              .in('id', authorIds);
            if (profileError) reportError(profileError, 'ClubAnnouncementsPage.author_profiles');
            if (!isCurrent()) return;
            if (profs) for (const p of profs) authorMap[p.id] = p.username || 'Admin';
          } catch (e) {
            reportError(e, 'ClubAnnouncementsPage.Set');
            /* non-critical */
          }
        }
        const mappedAnnouncements = data.map((a: any) => ({
          id: a.id,
          title: a.title,
          content: a.content,
          created_at: a.created_at,
          author_name: authorMap[a.author_id] || 'Admin',
          is_pinned: a.is_pinned,
        }));
        setAnnouncements(mappedAnnouncements);

        // SWR: cache successful fetch
        try {
          sessionStorage.setItem(swrKey, JSON.stringify(mappedAnnouncements.slice(0, 20)));
        } catch {
          /* storage full */
        }
      }

      /* The club's name for the header well. Non-fatal: a page with no name
         still shows every announcement. */
      try {
        const { data: club, error: clubErr } = await supabase
          .from('clubs')
          .select('name')
          .eq('id', resolvedId)
          .maybeSingle();
        if (!isCurrent()) return;
        if (clubErr) reportError(clubErr, 'ClubAnnouncementsPage.club_name');
        if (club?.name) setClubName(club.name);
      } catch (e) {
        reportError(e, 'ClubAnnouncementsPage.club_name');
      }

      if (user?.id) {
        /* The error is read: a transient failure used to be identical to "you are
         not staff here", quietly removing the composer and the pin and delete
         controls with nothing said. It still fails closed - that is right - but
         it says so now. */
        const { data: membership, error: membershipErr } = await supabase
          .from('club_members')
          .select('role')
          .eq('club_id', resolvedId)
          .eq('user_id', user.id)
          .maybeSingle();

        if (!isCurrent()) return;
        const memberRole = membership?.role || '';
        if (membershipErr) {
          reportError(membershipErr, 'ClubAnnouncementsPage.role_lookup_failed');
          if (!isSilent) setIsAdmin(false);
        } else {
          setIsAdmin(['owner', 'co_owner', 'admin'].includes(memberRole));
          if (['owner', 'co_owner', 'admin', 'agent'].includes(memberRole)) {
            setUserRole(memberRole as 'owner' | 'admin' | 'agent');
          }
        }
      }
    } catch (error) {
      if (!isCurrent()) return;
      reportError(error, 'ClubAnnouncementsPage.Failed_to_load_announcements');
      if (!isSilent) {
        setLoadError(true);
        if (isCurrent()) toast.error('Failed to load announcements');
      }
    } finally {
      if (requestVersionRef.current === requestId) loadingRef.current = false;
      if (isCurrent()) setLoading(false);
    }
  };

  const handlePost = async () => {
    if (!newTitle.trim() || !newContent.trim() || !clubId || !user?.id) return;

    const actionScope = scopeKey;
    const isCurrent = () => activeScopeRef.current === actionScope;
    setPosting(true);
    try {
      const resolvedId = await resolveClubUUID(clubId);
      if (!isCurrent()) return;
      const { error } = await supabase.from('club_announcements').insert({
        club_id: resolvedId,
        author_id: user.id,
        title: sanitizeInput(newTitle.trim()),
        content: sanitizeInput(newContent.trim()),
        is_pinned: false,
      });

      if (!isCurrent()) return;
      if (!error && clubId) {
        setNewTitle('');
        setNewContent('');
        setShowComposer(false);
        loadAnnouncements(undefined, { silent: true });
        masterBus.emit('ANNOUNCEMENT_CHANGED', { clubId: resolvedId, action: 'created' });
        toast.success('Announcement posted!');
      } else if (error) {
        toast.error('Failed to post announcement');
      }
    } catch (error) {
      if (!isCurrent()) return;
      reportError(error, 'ClubAnnouncementsPage.Failed_to_post_announcement');
      // 2026-08-28: this catch was error reporting-only. A thrown failure (network,
      // resolveClubUUID) left the composer open with no success and no error
      // - the user could not tell whether the post landed. The in-band error
      // branch above already toasts; a thrown one must too.
      toast.error('Failed to post announcement');
    } finally {
      if (isCurrent()) setPosting(false);
    }
  };

  const handleTogglePin = async (id: string, currentlyPinned: boolean) => {
    const actionScope = scopeKey;
    const isCurrent = () => activeScopeRef.current === actionScope;
    try {
      /* `.select('id')`: an UPDATE that RLS refuses matches zero rows and
         returns 204 with no error, so this used to reload the list and toast
         "Announcement pinned" over a row whose pin had not moved - the reload
         then repainted the OLD state underneath the success message. */
      const { data: pinned, error } = await supabase
        .from('club_announcements')
        .update({ is_pinned: !currentlyPinned })
        .eq('id', id)
        .select('id');

      if (!isCurrent()) return;
      if (error) {
        toast.error('Failed to update pin status');
      } else if (!pinned || pinned.length === 0) {
        toast.error('That Pin Did Not Change. You May Not Have Permission To Change It.');
        loadAnnouncements();
      } else {
        loadAnnouncements();
        toast.success(currentlyPinned ? 'Announcement unpinned' : 'Announcement pinned');
      }
    } catch (err) {
      if (!isCurrent()) return;
      reportError(err, 'ClubAnnouncementsPage.Failed_to_toggle_pin');
      toast.error('Failed to update pin status');
    }
  };

  // Confirm modal state for deleting announcements
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);

  const handleDelete = async (id: string) => {
    setDeleteTarget(id);
  };

  const executeDelete = async () => {
    if (!deleteTarget) return;
    const id = deleteTarget;
    setDeleteTarget(null);
    const actionScope = scopeKey;
    const isCurrent = () => activeScopeRef.current === actionScope;
    try {
      // SECURITY: Scope delete to club to prevent cross-club deletion
      let delQuery = supabase.from('club_announcements').delete().eq('id', id);
      if (clubId) {
        const resolvedId = await resolveClubUUID(clubId);
        if (!isCurrent()) return;
        delQuery = delQuery.eq('club_id', resolvedId);
      }
      /* Same reason as the pin above, and worse here: the line that removed the
         announcement from local state ran on a refusal too, so the notice
         vanished from the operator's screen and stayed live for every player. */
      const { data: deleted, error } = await delQuery.select('id');

      if (!isCurrent()) return;
      if (error) {
        toast.error('Failed to delete announcement');
      } else if (!deleted || deleted.length === 0) {
        toast.error('That Announcement Was Not Deleted. It May Belong To Another Club.');
        loadAnnouncements();
      } else {
        setAnnouncements((prev) => prev.filter((a) => a.id !== id));
        toast.success('Announcement deleted');
        if (clubId)
          masterBus.emit('ANNOUNCEMENT_CHANGED', {
            clubId: resolvedClubIdRef.current || clubId,
            action: 'deleted',
          });
      }
    } catch (err) {
      if (!isCurrent()) return;
      reportError(err, 'ClubAnnouncementsPage.Failed_to_delete_announcement');
      toast.error('Failed to delete announcement');
    }
  };

  /* THE CONSOLE, NOW #SMARTERDESIGN (Dan 2026-11-27). The posts sat on the
     painted spade console; they now sit in the arena workspace every Club
     Operations page wears: the chrome mast with the club's name, one thin
     chrome case with the count as a gold figure, and every post a chrome
     ledger row - PINNED in gold, the title in white, who and when in muted
     ink. Staff get one chrome switch (Refresh and New Post, or Cancel and Post
     while writing) and chrome keys on each post for Pin and Delete. Every
     handler above is untouched. */
  const canPost = !posting && !!newTitle.trim() && !!newContent.trim();
  const showStaffKeys = isAdmin && !loading && !loadError;
  const countPill = loadError
    ? 'Offline'
    : loading
      ? undefined
      : announcements.length === 0
        ? 'Empty'
        : postsPill(announcements.length);

  return (
    <section
      className="announcements-page arena-workspace"
      aria-busy={loading || posting || undefined}
    >
      <nav className="arena-switch ann-back" aria-label="Announcements Navigation">
        <button type="button" onClick={() => navigate(`/clubs/${clubId}`)}>
          Back To Club
        </button>
      </nav>
      <ArenaWorkspaceHeader
        area="control"
        title="Announcements"
        context={clubName || undefined}
        summary="Read What The Club Has Posted For Its Members, Pinned Posts First."
      />
      <section className="arena-case arena-ops-case" aria-label="Announcements">
        <h2 className="arena-section-title">
          Announcements
          {countPill && (
            <small className="ann-pill" data-offline={loadError || undefined}>
              {countPill}
            </small>
          )}
        </h2>
        {loadError && !loading ? (
          <ArenaState
            tone="error"
            title="Could Not Load"
            message="Failed To Load Announcements."
            actions={
              <button type="button" onClick={() => loadAnnouncements()}>
                Retry
              </button>
            }
          />
        ) : loading ? (
          <ArenaState tone="loading" title="Loading Announcements" />
        ) : (
          <>
            {showComposer && (
              <div className="ann-composer">
                <input
                  type="text"
                  placeholder="Announcement Title"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  className="arena-ops-well"
                  maxLength={100}
                  aria-label="Announcement Title"
                />
                <textarea
                  placeholder="Write Your Announcement"
                  value={newContent}
                  onChange={(e) => setNewContent(e.target.value)}
                  rows={5}
                  className="arena-ops-well ann-textarea"
                  maxLength={2000}
                  aria-label="Announcement"
                />
              </div>
            )}

            {showStaffKeys &&
              (showComposer ? (
                <div className="arena-switch arena-ops-keys">
                  <button type="button" onClick={() => setShowComposer(false)} disabled={posting}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="active"
                    onClick={() => void handlePost()}
                    disabled={!canPost}
                  >
                    {posting ? 'Posting' : 'Post'}
                  </button>
                </div>
              ) : (
                <div className="arena-switch arena-ops-keys">
                  <button type="button" onClick={() => void loadAnnouncements()}>
                    Refresh
                  </button>
                  <button type="button" className="active" onClick={() => setShowComposer(true)}>
                    New Post
                  </button>
                </div>
              ))}

            {announcements.length === 0 ? (
              <ArenaState
                tone="empty"
                title="No Announcements Yet"
                message={
                  isAdmin
                    ? 'Post The First One For Your Members.'
                    : 'The Club Has Not Posted Anything Yet.'
                }
              />
            ) : (
              <ol className="arena-ops-rows arena-ops-rows--single">
                {announcements.map((announcement, idx) => (
                  <li
                    key={announcement.id}
                    style={announcementAnimationStyle(idx)}
                    className={`arena-ledger-row ann-post ${announcement.is_pinned ? 'ann-post--pinned' : ''}`.trim()}
                  >
                    {announcement.is_pinned && <span className="ann-post__pin">Pinned</span>}
                    <h3 className="ann-post__title">{announcement.title}</h3>
                    <p className="arena-ops-copy ann-post__content">{announcement.content}</p>
                    <div className="ann-post__meta">
                      <span>By {announcement.author_name}</span>
                      <span>{formatDate(announcement.created_at)}</span>
                    </div>
                    {isAdmin && (
                      <div className="arena-switch arena-ops-keys ann-post__actions">
                        <button
                          type="button"
                          onClick={() => handleTogglePin(announcement.id, announcement.is_pinned)}
                        >
                          {announcement.is_pinned ? 'Unpin' : 'Pin'}
                        </button>
                        <button
                          type="button"
                          className="ann-danger"
                          onClick={() => handleDelete(announcement.id)}
                        >
                          Delete
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </>
        )}
      </section>

      {/* Confirm Modal */}
      <ConfirmModal
        isOpen={!!deleteTarget}
        title="Delete Announcement"
        message="Are you sure you want to delete this announcement? This cannot be undone."
        variant="danger"
        confirmText="Delete"
        onConfirm={executeDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </section>
  );
}
