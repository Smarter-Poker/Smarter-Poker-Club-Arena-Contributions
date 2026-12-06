/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  PLAYER INVITE MODAL — Add Players to Agent
 * Allows agents to invite new players under their hierarchy
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * THE CONSOLE (#ClubArenaConsole). This was a rounded sheet with a header bar,
 * a square close button, two rounded tab pills, a filled search well, a round
 * avatar disc and a bordered card per result, a rounded "+ Add" lozenge, a
 * gradient "Generate" button and a boxed code display.
 *
 * It is now Dan's approved spade master: ADD PLAYER is engraved in the header
 * well, the two modes are lit words, the search box is a groove cut in the
 * glass, each player is a ROW (name and handle on the left, ADD in lit white
 * on the right, an engraved rule between), and CLOSE is a lit word on the flat
 * cap - a surface with one action never leaves a painted plate empty.
 *
 * ONE DEFECT FIXED ON THE WAY. The search button's label was the empty string
 * (`{searching ? '...' : ''}`), so the control a person has to press to run a
 * search had no word in it at all. It says SEARCH now.
 *
 * NOTHING ELSE MOVED. The profiles search and its `.or()` filter, the
 * already-in-club exclusion, AgentService.attachPlayerToAgent, the invite link
 * built from player_number, the clipboard copy, the mount timer and the
 * open-reset effect are all exactly as they were.
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import { copyText } from '../../lib/share';
import { useIsMounted } from '../../hooks/useIsMounted';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { supabase } from '../../lib/supabase';
import { referralIdFor } from '../../lib/referralId';
import { resolveClubUUID } from '../../utils/clubIdResolver';
import { sanitizePostgrestFilterValue } from '../../utils/postgrestFilter';
import { AgentService } from '../../services/AgentService';
import styles from './PlayerInviteModal.module.css';
import { reportError } from '../../utils/errorReporter';
import { playerDisplayName, PLAYER_NAME_COLUMNS } from '../../utils/playerDisplayName';
import { publicOrigin } from '../../lib/appBase';
import { getMyInviteLink } from '../../services/ClubInviteService';
import { SpadeConsole } from '../console/SpadeConsole';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

interface PlayerInviteModalProps {
  isOpen: boolean;
  onClose: () => void;
  /**
   * The agent's USER id (Agent.userId), NOT the agents-table primary key.
   *
   * The caller used to pass `agent.id` here, which is the agents row's PK. It
   * was then written into columns that hold user ids, so even the writes that
   * did not fail outright were storing the wrong identifier.
   */
  agentUserId: string;
  clubId: string;
  onPlayerAdded?: () => void;
}

interface ExistingPlayer {
  id: string;
  username: string;
  displayName: string;
  avatarUrl?: string;
  email?: string;
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT
// ═══════════════════════════════════════════════════════════════════════════════

export default function PlayerInviteModal({
  isOpen,
  onClose,
  agentUserId,
  clubId,
  onPlayerAdded,
}: PlayerInviteModalProps) {
  const isMounted = useIsMounted();
  const trapRef = useFocusTrap<HTMLDivElement>(isOpen);
  const addingRef = useRef<string | null>(null);
  const invitingRef = useRef(false);
  const searchSeqRef = useRef(0);
  const inviteSeqRef = useRef(0);
  const [mode, setMode] = useState<'search' | 'invite'>('search');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ExistingPlayer[]>([]);
  const [searching, setSearching] = useState(false);
  // `inviteCode` holds the shareable invite LINK. The name is kept because the
  // styles and the copy button are keyed to it; what it contains changed when
  // the dead club_invites code was replaced by a link that actually redeems.
  const [inviteCode, setInviteCode] = useState('');
  const [inviting, setInviting] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [mounted, setMounted] = useState(false);
  const isBusy = adding !== null || inviting;

  const handleSafeClose = useCallback(() => {
    if (addingRef.current !== null || invitingRef.current) return;
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (addingRef.current !== null || invitingRef.current) return;
        e.preventDefault();
        handleSafeClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, handleSafeClose]);

  useEffect(() => {
    if (isOpen) {
      // BUG FIX (mount-timer): track timer so it cancels on unmount — prevents stale setState
      const _mountTimer = setTimeout(() => setMounted(true), 50);
      return () => clearTimeout(_mountTimer);
    } else {
      setMounted(false);
    }
  }, [isOpen]);

  useEffect(() => {
    searchSeqRef.current += 1;
    inviteSeqRef.current += 1;
    addingRef.current = null;
    invitingRef.current = false;
    setAdding(null);
    setInviting(false);
    setSearching(false);
    if (isOpen) {
      setSearchQuery('');
      setSearchResults([]);
      setInviteCode('');
      setMessage(null);
    }
  }, [isOpen]);

  // Search for existing players
  const handleSearch = async () => {
    // Strip PostgREST `.or()` logic/filter delimiters and wildcards so input
    // containing commas or parentheses cannot trigger HTTP 400 parse errors.
    const sanitizedQuery = sanitizePostgrestFilterValue(searchQuery);
    if (!sanitizedQuery) {
      setSearchResults([]);
      setMessage(null);
      return;
    }
    const seq = ++searchSeqRef.current;
    setSearching(true);
    setMessage(null);

    try {
      // Search profiles by username or display name
      const { data, error } = await supabase
        .from('profiles')
        /* No email: it is its owner's and platform staff's alone (ruling 25),
           and `authenticated` was never granted it, so naming it refused this
           whole search. */
        .select(`id, ${PLAYER_NAME_COLUMNS}, avatar_url:arena_avatar_url`)
        /* Searching by real name stays: a lookup is not a disclosure, and an
           owner inviting someone they know by name needs it. What comes BACK
           is the arena name. */
        .or(
          `username.ilike.%${sanitizedQuery}%,display_name.ilike.%${sanitizedQuery}%,alias.ilike.%${sanitizedQuery}%`
        )
        .limit(10);

      if (error) throw error;
      if (!isMounted.current || seq !== searchSeqRef.current) return;

      // Filter out players already in club
      const { data: existingMembers } = await supabase
        .from('club_members')
        .select('user_id')
        .eq('club_id', await resolveClubUUID(clubId));

      if (!isMounted.current || seq !== searchSeqRef.current) return;

      const existingIds = new Set(existingMembers?.map((m) => m.user_id) || []);

      setSearchResults(
        (data || [])
          .filter((p) => !existingIds.has(p.id))
          .map((p) => ({
            id: p.id,
            username: p.username,
            displayName: playerDisplayName(p),
            avatarUrl: p.avatar_url,
          }))
      );
    } catch (err) {
      reportError(err, 'PlayerInviteModal.Search_failed');
      if (isMounted.current && seq === searchSeqRef.current) {
        setMessage({ type: 'error', text: 'Search failed' });
      }
    } finally {
      if (isMounted.current && seq === searchSeqRef.current) {
        setSearching(false);
      }
    }
  };

  // Add existing player to agent
  const handleAddPlayer = async (player: ExistingPlayer) => {
    if (addingRef.current !== null) return;
    addingRef.current = player.id;
    setAdding(player.id);
    if (isMounted.current) setMessage(null);

    try {
      // ONE permission-checked call that both creates the membership (at zero
      // chips, enforced by the BEFORE INSERT guard on club_members) and writes
      // agent_id, which is the column the hierarchy is built from.
      //
      // What this replaces: a direct insert carrying `referrer_id: agentId`.
      // club_members has no referrer_id column, so PostgREST rejected the whole
      // statement and this button had never once worked. It then wrote the
      // agent link into credit_assignments only, which the hierarchy does not
      // read, so even a hypothetical success would not have built a downline.
      const res = await AgentService.attachPlayerToAgent(clubId, agentUserId, player.id);

      if (!res.success) {
        if (isMounted.current) {
          setMessage({
            type: 'error',
            text: res.error || 'Failed to add player',
          });
        }
        return;
      }

      if (isMounted.current) {
        setMessage({ type: 'success', text: `${player.displayName} added successfully!` });
        setSearchResults((prev) => prev.filter((p) => p.id !== player.id));
        onPlayerAdded?.();
      }
    } catch (err) {
      reportError(err, 'PlayerInviteModal.Failed_to_add_player');
      if (isMounted.current) setMessage({ type: 'error', text: 'Failed to add player' });
    } finally {
      if (addingRef.current === player.id) {
        addingRef.current = null;
      }
      if (isMounted.current) {
        setAdding(null);
      }
    }
  };

  // Build the agent's shareable invite link.
  //
  // This used to write a row into `club_invites` and show a code like
  // "a414-X7QP". Nothing in the codebase has ever READ club_invites — the table
  // holds zero rows — so that code could not be redeemed by any path, and an
  // agent who shared it was sending a stranger a string that did nothing.
  //
  // The link below is the one the rest of the app already understands:
  // fn_redeem_club_invite_code resolves `ref` to the agent, attaches the new
  // player to their downline, and admits them to the club.
  const generateInviteCode = async () => {
    if (invitingRef.current) return;
    invitingRef.current = true;
    const seq = ++inviteSeqRef.current;
    setInviting(true);
    if (isMounted.current) setMessage(null);

    try {
      const resolvedClubId = await resolveClubUUID(clubId);
      if (!isMounted.current || seq !== inviteSeqRef.current) return;

      // player_number is what the redemption RPC matches on; the raw user id
      // works too and is the fallback when a profile has no number yet.
      const { data: profile } = await supabase
        .from('profiles')
        .select('player_number')
        .eq('id', agentUserId)
        .maybeSingle();

      if (!isMounted.current || seq !== inviteSeqRef.current) return;

      const ref = referralIdFor(profile?.player_number) || agentUserId;
      let link = `${publicOrigin()}/hub/club-arena/invite/${resolvedClubId}?ref=${ref}`;

      // SHARE & INVITE (Dan 2026-10-15): an agent inviting for THEMSELVES
      // gets their own short link (smarter.poker/i/<CODE>), which carries a
      // signed-out friend through signup and credits the sender.
      // fn_club_invite_link always credits the CALLER, so an owner opening
      // this for another agent keeps the ref link naming that agent. If the
      // RPC fails, the ref link above is used unchanged.
      try {
        const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) throw sessionError;
        if (sessionData.session?.user?.id === agentUserId) {
          link = (await getMyInviteLink(resolvedClubId)).shortUrl;
        }
      } catch (err) {
        reportError(err, 'PlayerInviteModal.shortLink');
      }

      if (isMounted.current && seq === inviteSeqRef.current) {
        setInviteCode(link);
        setMessage({ type: 'success', text: 'Invite link ready!' });
      }
    } catch (err) {
      reportError(err, 'PlayerInviteModal.Failed_to_generate_invite');
      if (isMounted.current && seq === inviteSeqRef.current) {
        setMessage({ type: 'error', text: 'Failed to generate invite link' });
      }
    } finally {
      invitingRef.current = false;
      if (isMounted.current && seq === inviteSeqRef.current) {
        setInviting(false);
      }
    }
  };

  // Copy the invite link
  const copyCode = () => {
    if (!inviteCode) return;
    void copyText(inviteCode, 'PlayerInviteModal.copy').then((ok) => {
      if (!isMounted.current) return;
      setMessage(
        ok
          ? { type: 'success', text: 'Link Copied' }
          : { type: 'error', text: 'Could Not Copy. Select The Link To Copy It.' }
      );
    });
  };

  if (!isOpen) return null;

  return (
    <div className={styles.overlay} onClick={handleSafeClose}>
      <div
        ref={trapRef}
        className={styles.modal}
        role="dialog"
        aria-modal="true"
        aria-labelledby="player-invite-title"
        onClick={(e) => e.stopPropagation()}
        style={{
          opacity: mounted ? 1 : 0,
          transform: mounted ? 'translateY(0)' : 'translateY(8px)',
          transition: 'all 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
        }}
      >
        <SpadeConsole
          onClose={handleSafeClose}
          closeDisabled={isBusy}
          as="div"
          eyebrow="Downline"
          title="Add Player"
          titleId="player-invite-title"
          foot="foot"
        >
          {/* Two modes, as lit words on the glass. */}
          <div className={styles.tabs} role="group" aria-label="Add Player Mode">
            <button
              type="button"
              className={`${styles.tab} ${mode === 'search' ? styles.tabOn : ''}`}
              aria-pressed={mode === 'search'}
              onClick={() => setMode('search')}
            >
              Find Existing
            </button>
            <button
              type="button"
              className={`${styles.tab} ${mode === 'invite' ? styles.tabOn : ''}`}
              aria-pressed={mode === 'invite'}
              onClick={() => setMode('invite')}
            >
              Invite New
            </button>
          </div>

          {/* Message */}
          {message && (
            <div
              className={`${styles.message} ${
                message.type === 'success' ? 'sc-ink--green' : 'sc-ink--red'
              }`}
              role={message.type === 'error' ? 'alert' : 'status'}
            >
              {message.text}
            </div>
          )}

          {/* Search Mode */}
          {mode === 'search' && (
            <div className={styles.searchSection}>
              <div className={styles.searchBar}>
                <input
                  type="text"
                  className={styles.searchInput}
                  placeholder="Search By Username..."
                  aria-label="Search By Username"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
                />
                {/* This button's label used to be the empty string. */}
                <button
                  type="button"
                  className={styles.searchGo}
                  onClick={handleSearch}
                  disabled={searching || !searchQuery.trim()}
                >
                  {searching ? 'Searching' : 'Search'}
                </button>
              </div>

              <div className={styles.results}>
                {searchResults.length === 0 ? (
                  <div className={`${styles.noResults} sc-copy sc-copy--center`}>
                    {searchQuery ? 'No Players Found' : 'Search For Players To Add'}
                  </div>
                ) : (
                  searchResults.map((player) => (
                    <div key={player.id} className={styles.resultRow}>
                      <span className={styles.playerFace} aria-hidden="true">
                        {player.avatarUrl ? (
                          <img
                            loading="lazy"
                            decoding="async"
                            src={player.avatarUrl}
                            alt=""
                            className={styles.playerFaceImg}
                          />
                        ) : (
                          <span className={styles.playerInitial}>
                            {player.displayName.charAt(0)}
                          </span>
                        )}
                      </span>
                      <span className={styles.playerInfo}>
                        <span className={`${styles.playerName} sc-ink--silver`}>
                          {player.displayName}
                        </span>
                        <span className={styles.playerUsername}>@{player.username}</span>
                      </span>
                      <button
                        type="button"
                        className={styles.addWord}
                        onClick={() => handleAddPlayer(player)}
                        disabled={adding !== null}
                      >
                        {adding === player.id ? 'Adding' : 'Add'}
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Invite Mode */}
          {mode === 'invite' && (
            <div className={styles.inviteSection}>
              {!inviteCode ? (
                <button
                  type="button"
                  className={styles.generateWord}
                  onClick={generateInviteCode}
                  disabled={inviting}
                >
                  {inviting ? 'Generating' : 'Generate Invite Link'}
                </button>
              ) : (
                <div className={styles.codeDisplay}>
                  <span className={styles.code}>{inviteCode}</span>
                  <button type="button" className={styles.copyWord} onClick={copyCode}>
                    Copy
                  </button>
                </div>
              )}

              <div className={styles.inviteInfo}>
                <p className="sc-copy">Share This Link With New Players</p>
                <p className="sc-copy">Anyone Who Joins Through It Is Added To Your Downline</p>
                <p className="sc-copy">New Players Always Start With Zero Chips</p>
              </div>
            </div>
          )}

          {/* ONE action for the whole sheet, so the foot stays the flat cap. */}
          <div className={styles.close}>
            <button
              type="button"
              className={styles.closeWord}
              onClick={handleSafeClose}
              disabled={isBusy}
            >
              Close
            </button>
          </div>
        </SpadeConsole>
      </div>
    </div>
  );
}
