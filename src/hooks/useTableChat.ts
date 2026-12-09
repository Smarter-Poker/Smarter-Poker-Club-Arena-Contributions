import { isThrowableEventId } from '../throwables/identity';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  useTableChat — Chat State & Handlers
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Extracted from TablePage.tsx to reduce monolith size.
 * Manages chat messages, mute/collapse state, RoomService integration,
 * and reaction message parsing for TableReactions.
 */

import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { supabase } from '../lib/supabase';
import { triggerHaptic } from '../services/HapticService';
import { masterBus } from '../core/MasterBus';
import { soundService } from '../services/SoundService';
import type { ChatMessage } from '../components/table/TableChat';
import { reportError } from '../utils/errorReporter';
import { PLAYER_NAME_COLUMNS, playerDisplayName } from '../utils/playerDisplayName';

// Reaction event type (shared with TableReactions)
export interface ReactionEvent {
  id: string;
  emoji: string;
  seatIndex: number;
  timestamp: number;
}

const REACTION_MSG_REGEX = /^\[REACTION:(.+):(\d+)\]$/;
const THROW_MSG_REGEX = /^\[THROW:(.+):(\d+)\]$/;
const REACTION_LIFETIME_MS = 2500;
/**
 * 1 message per second. `SEND_COOLDOWN_MS` in TableChat must be >= this, or the
 * compose box clears the input for a message this limiter then discards.
 */
const RATE_LIMIT_MS = 1000;
/** How long a message that failed to send stays visible before it is removed. */
const FAILED_MESSAGE_LINGER_MS = 4000;
/** Shown only when a sender's public name genuinely cannot be read. */
const UNREADABLE_SENDER_NAME = 'Player';

/**
 * ═══════════════════════════════════════════════════════════════════════
 *  A CHAT LINE NAMES ITS SENDER WHEN IT IS READ, NOT WHEN IT ARRIVES
 * ═══════════════════════════════════════════════════════════════════════
 *
 * 2026-11-28: every line in Table Chat said "Player" (avatar "P") at a table
 * full of named seats. The name was looked up ONCE, in the seat list, at the
 * moment the row arrived, and `|| 'Player'` was frozen into the message:
 *
 *  - history loads before the seat list does, so every historical line found
 *    no seat and kept "Player" for ever;
 *  - a sender who has left the table, or an observer who chatted, is never in
 *    the seat list, so their lines were "Player" from the start.
 *
 * A PLAYER line now keeps only `playerId`. Its name is resolved here, on every
 * read: the current seat name first (so it fills in the moment seats arrive),
 * then the sender's public handle read once from `profiles` with the same
 * public columns and resolver every other surface uses (PLAYER_NAME_COLUMNS,
 * playerDisplayName 'arena': alias -> username, never a real name). The
 * neutral label is used only when that read failed or found no row.
 *
 * Horses are players: a horse is named exactly like anyone else, by its seat
 * or its profile. Nothing here reads is_horse.
 */
export function resolveChatSenderNames(
  messages: ReadonlyArray<ChatMessage>,
  players: ReadonlyArray<{ id?: string; name?: string } | null | undefined>,
  profileNames: ReadonlyMap<string, string | null>
): ChatMessage[] {
  const seatNames = new Map<string, string>();
  for (const p of players) {
    const name = typeof p?.name === 'string' ? p.name.trim() : '';
    if (p?.id && name) seatNames.set(p.id, name);
  }
  let changed = false;
  const resolved = messages.map((m) => {
    if (m.type !== 'PLAYER' || !m.playerId) return m;
    const name =
      seatNames.get(m.playerId) ||
      profileNames.get(m.playerId) ||
      m.playerName ||
      UNREADABLE_SENDER_NAME;
    if (name === m.playerName) return m;
    changed = true;
    return { ...m, playerName: name };
  });
  return changed ? resolved : (messages as ChatMessage[]);
}

// ── Basic profanity filter (client-side, additive safety net) ──
const PROFANITY_LIST = [
  'fuck',
  'shit',
  'bitch',
  'asshole',
  'bastard',
  'dick',
  'pussy',
  'cunt',
  'nigger',
  'faggot',
  'retard',
  'whore',
  'slut',
];
const PROFANITY_REGEX = new RegExp(`\\b(${PROFANITY_LIST.join('|')})\\b`, 'gi');
function censorMessage(text: string): string {
  return text.replace(PROFANITY_REGEX, (match) => match[0] + '*'.repeat(match.length - 1));
}

export interface UseTableChatReturn {
  chatMessages: ChatMessage[];
  setChatMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  isChatCollapsed: boolean;
  setIsChatCollapsed: React.Dispatch<React.SetStateAction<boolean>>;
  isChatMuted: boolean;
  setIsChatMuted: React.Dispatch<React.SetStateAction<boolean>>;
  handleSendChatMessage: (message: string) => void;
  /**
   * True when this player may not post here: the host switched chat off, the
   * parent tournament has chat off, or this player is muted at this table.
   * The RLS policy refuses the insert either way - this is so the composer can
   * say so instead of swallowing the message.
   */
  isChatBanned: boolean;
  // Reaction parsing
  activeReactions: ReactionEvent[];
  parseIncomingMessage: (content: string, senderId: string, throwId?: unknown) => boolean;
  // Unread tracking
  unreadCount: number;
  clearUnread: () => void;
}

export function useTableChat(
  tableId: string | undefined,
  userId: string,
  players: any[],
  // VISIBLE FIX 2026-08-15: throws were send-only. The thrower rendered a local
  // animation and broadcast `[THROW:id:seat]` over chat, but the ONLY inbound
  // consumer matched the message and dropped it, so nobody else ever saw the
  // throw they had just paid a diamond for. This callback hands a parsed throw
  // to the animation layer.
  onThrowReceived?: (
    fromSeat: number,
    toSeat: number,
    throwableId: string,
    throwId?: string
  ) => void,
  /**
   * ═══════════════════════════════════════════════════════════════════════
   *  THE EMOJI REACTIONS SWITCH IS A RECEIVE GATE, NOT JUST A SEND GATE
   * ═══════════════════════════════════════════════════════════════════════
   *
   * Dan 2026-11-12: "IF A USER WANTS TO TURN THEM OFF AND NOT SEE IT, THEY
   * SHOULD JUST TURN OFF, BUT THE BUTTON DOESN'T SEEM TO WORK, IT'S SILENTLY
   * FAILING."
   *
   * It was not failing to save. `emoji_enabled` gated the OUTBOUND half only
   * — the throwable selector, the Hero Hub's throwables tab and the
   * TableReactions overlay — while this function, the single inbound door for
   * both `[REACTION:...]` and `[THROW:...]`, accepted everything
   * unconditionally. So a player who switched Emoji Reactions off lost the
   * ability to send one and kept watching every tomato in the room land on
   * their felt: the switch moved, persisted, and changed nothing they could
   * see. That is worse than a switch that fails loudly.
   *
   * A getter, not a boolean: `parseIncomingMessage` is memoized and is called
   * from a long-lived realtime subscription, so a captured value would freeze
   * at whatever the setting was when the table was joined — which is the same
   * class of bug, one layer down. The getter is read at delivery time, so
   * flipping the switch mid-session takes effect on the very next message
   * with no reload and no re-subscribe.
   *
   * Absent (undefined) means enabled: a caller that does not know about the
   * setting must never silently mute a player's table.
   */
  isEmojiEnabled?: () => boolean
): UseTableChatReturn {
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const chatTableIdRef = useRef(tableId);
  const [isChatBanned, setIsChatBanned] = useState(false);
  const [isChatCollapsed, setIsChatCollapsed] = useState(true);
  const [isChatMuted, setIsChatMuted] = useState(false);
  const [activeReactions, setActiveReactions] = useState<ReactionEvent[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const reactionIdRef = useRef(0);
  const pendingTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const lastSendTimestampRef = useRef(0);
  const isChatBannedRef = useRef(false);

  /* Dan 2026-08-25: `tables.ban_chat` was read only by the tournament screens.
     A cash host could switch chat off and every player kept talking. The rule
     is enforced in the table_chat INSERT policy, because the send is a direct
     PostgREST call from the browser and there is no server hop to gate; this
     read exists purely so the UI can hide the composer rather than accept a
     message and drop it.

     2026-08-26: this used to read `tables.ban_chat` directly, which is one of
     THREE ways a player can be silenced and the only one it could see. It now
     asks `fn_table_chat_is_silenced`, the same SECURITY DEFINER function the
     RLS policy calls, so the composer and the policy can never disagree:

       - the table's own ban_chat switch;
       - the parent TOURNAMENT's ban_chat, which reached nothing before today
         (3 live tables sat under ban_chat tournaments with the flag unset on
         the table row, and every one of them chatted);
       - this player's own unexpired `table_chat_mutes` row, which was
         enforced nowhere at all.

     The last two cannot be read directly from the browser by the player they
     apply to: `table_chat_mutes` is admin-read-only, so a muted player sees
     zero rows and would conclude they are not muted. */
  useEffect(() => {
    if (!tableId) {
      isChatBannedRef.current = false;
      setIsChatBanned(false);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const { data, error } = await supabase.rpc('fn_table_chat_is_silenced', {
          p_table_id: tableId,
        });
        if (cancelled) return;
        /* An unreadable answer is UNKNOWN, not "not banned" - but the composer
           is a courtesy and the policy is the enforcement, so unknown leaves
           chat enabled rather than silencing a table nobody muted. A refused
           send is then caught below and the player is told. */
        if (error) return;
        const banned = data === true;
        isChatBannedRef.current = banned;
        setIsChatBanned(banned);
      } catch {
        /* a failed read leaves chat enabled - the policy is the enforcement */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tableId, userId]);
  const onThrowReceivedRef = useRef(onThrowReceived);
  useEffect(() => {
    onThrowReceivedRef.current = onThrowReceived;
  }, [onThrowReceived]);
  /* Read at delivery time — see the note on the parameter. Assigned on every
     render rather than in an effect so a flip is live for the message that
     arrives in the same tick, not one commit later. */
  const isEmojiEnabledRef = useRef(isEmojiEnabled);
  isEmojiEnabledRef.current = isEmojiEnabled;
  const emojiReactionsAllowed = useCallback(
    () => (isEmojiEnabledRef.current ? isEmojiEnabledRef.current() !== false : true),
    []
  );
  const isChatCollapsedRef = useRef(isChatCollapsed);
  const isChatMutedRef = useRef(isChatMuted);

  // Keep refs in sync with state for use in subscription callbacks
  useEffect(() => {
    isChatCollapsedRef.current = isChatCollapsed;
    // When user opens chat, clear unread
    if (!isChatCollapsed) setUnreadCount(0);
  }, [isChatCollapsed]);
  useEffect(() => {
    isChatMutedRef.current = isChatMuted;
  }, [isChatMuted]);

  const clearUnread = useCallback(() => setUnreadCount(0), []);

  const playersRef = useRef(players);
  useEffect(() => {
    playersRef.current = players;
  }, [players]);

  // Fetch history and listen to Supabase real-time chat (Unified architecture)
  useEffect(() => {
    // Only a different table owns a fresh history. StrictMode can replay
    // this effect for the same room after a local notice was appended.
    if (chatTableIdRef.current !== tableId) {
      chatTableIdRef.current = tableId;
      setChatMessages([]);
    }
    if (!tableId) return;
    let isMounted = true;
    /**
     * 2026-10-12: a table_chat row is shown ONCE, keyed by its primary key.
     * Realtime delivery is at-least-once (a channel rejoin replays, and a
     * stacked listener emits one TABLE_CHAT_INSERT per listener), and this
     * handler used to append every delivery - one "Good Luck" row in the
     * database was drawn three times. A row already on screen (from history
     * or an earlier delivery) is ignored entirely: no second line, no second
     * unread tick, no second chime.
     */
    const shownRowIds = new Set<string>();

    const loadMessages = async () => {
      const { data } = await supabase
        .from('table_chat')
        .select('id, table_id, user_id, message, created_at, message_type')
        .eq('table_id', tableId)
        .order('created_at', { ascending: false })
        .limit(50);

      if (!isMounted) return;
      if (data) {
        for (const m of data as any[]) if (m?.id) shownRowIds.add(String(m.id));
        const formatted = data.reverse().map((m: any) => {
          // No name is frozen here: the seat list may not have arrived yet.
          // resolveChatSenderNames names the line on every read.
          return {
            id: m.id,
            type: (m.message_type === 'dealer'
              ? 'DEALER'
              : m.message_type === 'system'
                ? 'SYSTEM'
                : 'PLAYER') as 'DEALER' | 'SYSTEM' | 'PLAYER',
            playerId: m.user_id,
            content: m.message,
            timestamp: new Date(m.created_at),
          } as ChatMessage;
        });
        setChatMessages((previous) => {
          if (!isMounted) return previous;
          // History may finish after a committed move notice or realtime row.
          // Hydrate by identity rather than replacing those intervening lines.
          const merged = new Map<string, ChatMessage>(
            formatted.map((message) => [message.id, message])
          );
          for (const message of previous) merged.set(message.id, message);
          return [...merged.values()]
            .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime())
            .slice(-50);
        });
      }
    };
    loadMessages();

    // The persistent chat listener multiplexed off the master table channel
    const unsub = masterBus.subscribe('TABLE_CHAT_INSERT', (event) => {
      const payload = event.payload;
      if (payload.tableId !== tableId) return;

      const m = payload.newRow as any;
      if (!isMounted) return;
      if (m?.id) {
        const rowId = String(m.id);
        if (shownRowIds.has(rowId)) return;
        shownRowIds.add(rowId);
      }

      /**
       * SIDE EFFECTS LIVE OUTSIDE THE UPDATER 2026-08-28.
       *
       * The unread bump and the incoming-message chime used to run INSIDE the
       * `setChatMessages` updater. Under React 18 concurrent rendering an
       * updater can be re-invoked on a discarded or rebased render, so one
       * arriving message could tick the badge twice and play the chime twice.
       * A state updater must be pure; these are effects, so they happen here,
       * once, on the event itself.
       */
      if (isChatCollapsedRef.current && m.user_id !== userId) {
        setUnreadCount((c) => c + 1);
      }
      // Warm notification ping for incoming messages from other players
      // (skip our own echoes, system/dealer injections, and reaction/throw encodings)
      const isRealPlayerMsg =
        m.user_id !== userId &&
        m.message_type !== 'system' &&
        m.message_type !== 'dealer' &&
        !REACTION_MSG_REGEX.test(m.message || '') &&
        !THROW_MSG_REGEX.test(m.message || '');
      if (isRealPlayerMsg && !isChatMutedRef.current) {
        soundService.playChatMessage();
      }

      setChatMessages((prev) => {
        if (m?.id && prev.some((msg) => msg.id === m.id)) return prev;
        // Deduplicate: remove the optimistic local clone, and append the real Supabase record
        let removedOne = false;
        const filtered = prev.filter((msg) => {
          if (
            !removedOne &&
            msg.id.startsWith('msg_') &&
            msg.playerId === m.user_id &&
            msg.content === m.message
          ) {
            removedOne = true;
            return false;
          }
          return true;
        });

        const newMsg: ChatMessage = {
          id: m.id,
          type: (m.message_type === 'dealer'
            ? 'DEALER'
            : m.message_type === 'system'
              ? 'SYSTEM'
              : 'PLAYER') as 'DEALER' | 'SYSTEM' | 'PLAYER',
          playerId: m.user_id,
          content: m.message,
          timestamp: new Date(m.created_at),
        };
        return [...filtered.slice(-49), newMsg];
      });
    });

    return () => {
      isMounted = false;
      unsub();
      pendingTimersRef.current.forEach(clearTimeout);
      pendingTimersRef.current.clear();
    };
  }, [tableId]);

  // ── Bus listeners: receive incoming system events representing game actions ──
  useEffect(() => {
    let isMounted = true;

    const unsubPreAction = masterBus.subscribe('PRE_ACTION_EXECUTED', (event) => {
      const data = event.payload as any;
      if (!isMounted || !data || (tableId && data.tableId !== tableId)) return;

      const actionText =
        data.action === 'fold'
          ? 'auto-folded'
          : data.action === 'check'
            ? 'auto-checked'
            : 'auto-called';

      setChatMessages((prev) => {
        const sysMsg: ChatMessage = {
          id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          type: 'SYSTEM',
          playerId: data.playerId,
          playerName: 'System',
          content: `Player ${data.playerId.substring(0, 4)} ${actionText}`,
          timestamp: new Date(),
        };
        return [...prev.slice(-49), sysMsg];
      });
    });

    const unsubStraddle = masterBus.subscribe('STRADDLE_TOGGLED', (event) => {
      const data = event.payload as any;
      if (!isMounted || !data || (tableId && data.tableId !== tableId)) return;

      setChatMessages((prev) => {
        const sysMsg: ChatMessage = {
          id: `sys-straddle-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          type: 'SYSTEM',
          playerId: data.playerId,
          playerName: 'System',
          content: `Player ${data.playerId.substring(0, 4)} turned ${data.enabled ? 'ON' : 'OFF'} Auto-Straddle`,
          timestamp: new Date(),
        };
        return [...prev.slice(-49), sysMsg];
      });
    });

    const unsubTimeBank = masterBus.subscribe('TIME_BANK_ACTIVATED', (event) => {
      const data = event.payload;
      if (!isMounted || !data || (tableId && data.tableId !== tableId)) return;

      setChatMessages((prev) => {
        const sysMsg: ChatMessage = {
          id: `sys-timebank-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          type: 'SYSTEM',
          playerId: data.playerId,
          playerName: 'System',
          // An anonymous table's broadcast carries an alias, never an account
          // id, and names its seat (review E2): say the seat, as the felt does.
          content: `Player ${
            data.anonymous === true && typeof data.seat === 'number' && data.seat > 0
              ? data.seat
              : String(data.playerId ?? '').substring(0, 4)
          } activated Time Bank (+${data.secondsGranted}s)`,
          timestamp: new Date(),
        };
        return [...prev.slice(-49), sysMsg];
      });
    });

    // ── Dealer Narration: announce hand winners ──
    const unsubHandWon = masterBus.subscribe('HAND_WON', (event) => {
      const data = event.payload as any;
      if (!isMounted || !data || (tableId && data.tableId && data.tableId !== tableId)) return;
      const winnerNames = (data.winners || []).map((wId: string) => {
        const p = playersRef.current.find((pl) => pl && pl.id === wId);
        return p?.name || wId.substring(0, 6);
      });
      const potStr = typeof data.pot === 'number' ? ` - pot ${data.pot.toLocaleString()}` : '';
      const msg =
        winnerNames.length > 1
          ? `${winnerNames.join(' & ')} split the pot${potStr}`
          : `${winnerNames[0] || 'Unknown'} wins${potStr}`;
      setChatMessages((prev) => [
        ...prev.slice(-49),
        {
          id: `dealer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          type: 'DEALER',
          playerName: 'Dealer',
          content: msg,
          timestamp: new Date(),
        },
      ]);
    });

    const unsubShowdown = masterBus.subscribe('SHOWDOWN_START', (event) => {
      const data = event.payload as any;
      if (!isMounted || !data || (tableId && data.tableId && data.tableId !== tableId)) return;
      const showdownPlayers = (data.players || [])
        .filter((p: any) => p.isWinner)
        .map((p: any) => `${p.username || 'Player'} (${p.handName || 'Unknown'})`);
      if (showdownPlayers.length > 0) {
        setChatMessages((prev) => [
          ...prev.slice(-49),
          {
            id: `dealer-sd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            type: 'DEALER',
            playerName: 'Dealer',
            content: `Showdown: ${showdownPlayers.join(' vs ')}`,
            timestamp: new Date(),
          },
        ]);
      }
    });

    return () => {
      isMounted = false;
      unsubPreAction();
      unsubStraddle();
      unsubTimeBank();
      unsubHandWon();
      unsubShowdown();
    };
  }, [tableId]);

  // Parse incoming messages — returns true if message was a special command (reaction/throw)
  const parseIncomingMessage = useCallback(
    (content: string, senderId: string, throwId?: unknown): boolean => {
      // Check for reaction messages
      const reactionMatch = content.match(REACTION_MSG_REGEX);
      if (reactionMatch) {
        /* Emoji Reactions OFF: consume and drop. `true` is load-bearing —
           returning false would push the raw `[REACTION:x:3]` wire text into
           the chat feed as a normal message, which is a louder version of the
           thing the player just switched off. */
        if (!emojiReactionsAllowed()) return true;
        // DoS Protection: Cap max concurrent animations to 20
        if (pendingTimersRef.current.size >= 20) return true;

        const emoji = reactionMatch[1];
        const seatIndex = parseInt(reactionMatch[2], 10);
        const reactionId = `rx_${++reactionIdRef.current}`;

        setActiveReactions((prev) => [
          ...prev,
          { id: reactionId, emoji, seatIndex, timestamp: Date.now() },
        ]);

        // Auto-remove after lifetime (tracked for cleanup)
        const timerId = setTimeout(() => {
          setActiveReactions((prev) => prev.filter((r) => r.id !== reactionId));
          pendingTimersRef.current.delete(timerId);
        }, REACTION_LIFETIME_MS);
        pendingTimersRef.current.add(timerId);

        return true; // Don't add to chat
      }

      // Throw messages: render the incoming throw for everyone EXCEPT the
      // thrower, who already animated it locally when they sent it.
      const throwMatch = content.match(THROW_MSG_REGEX);
      if (throwMatch) {
        /* Emoji Reactions OFF: consume and drop, as above. The thrower is
           still charged and every other seat still sees it — one player's
           preference never changes what the table does, only what this
           client renders. */
        if (!emojiReactionsAllowed()) return true;
        if (senderId && senderId !== userId) {
          // Throw playback has its own active limit and FIFO backlog.
          // Reaction timers must never discard an incoming throw.
          const throwableId = throwMatch[1];
          const toSeat = parseInt(throwMatch[2], 10);
          // players[] is seat-ordered (index 0 = seat 1), matching the rest of
          // the table; resolve the thrower's seat from their id.
          const fromIdx = players.findIndex((pl) => pl && pl.id === senderId);
          const fromSeat = fromIdx >= 0 ? fromIdx + 1 : 0;
          if (Number.isFinite(toSeat) && toSeat > 0) {
            onThrowReceivedRef.current?.(
              fromSeat,
              toSeat,
              throwableId,
              isThrowableEventId(throwId) ? throwId.toLowerCase() : undefined
            );
          }
        }
        return true; // Don't add to chat
      }

      return false; // Normal message — add to chat
      // players/userId are read through refs where they must stay fresh.
    },
    [players, userId, emojiReactionsAllowed]
  );

  /**
   * The send was refused. Say so, then clean up.
   *
   * This used to be `prev.filter(m => m.id !== tempId)` — the message the
   * player had just watched appear simply vanished, with nothing anywhere to
   * say it had not been sent. `club_chat` already marked a failed row and let
   * it linger before removing it; table chat did not, and the difference was
   * the difference between "the network dropped that one" and "this chat is
   * broken".
   *
   * FAILED_MESSAGE_LINGER_MS is long enough to read and short enough that the
   * transcript does not accumulate corpses.
   */
  const markFailed = useCallback((tempId: string) => {
    setChatMessages((prev) => prev.map((m) => (m.id === tempId ? { ...m, isFailed: true } : m)));
    const timer = setTimeout(() => {
      setChatMessages((prev) => prev.filter((m) => m.id !== tempId));
      pendingTimersRef.current.delete(timer);
    }, FAILED_MESSAGE_LINGER_MS);
    pendingTimersRef.current.add(timer);
  }, []);

  const handleSendChatMessage = useCallback(
    async (message: string) => {
      if (!tableId || !userId) return;

      // Rate limiter: enforce 1 message/second
      const now = Date.now();
      // The policy would refuse this anyway; returning here keeps the message
      // in the box instead of optimistically rendering one that never lands.
      if (isChatBannedRef.current) return;
      if (now - lastSendTimestampRef.current < RATE_LIMIT_MS) return;
      lastSendTimestampRef.current = now;

      // Apply profanity filter
      const cleanMessage = censorMessage(message);

      const tempId = `msg_${now}`;

      // Optimistically add to local state
      setChatMessages((prev) => [
        ...prev.slice(-49),
        {
          id: tempId,
          type: 'PLAYER' as const,
          playerId: userId,
          content: cleanMessage,
          timestamp: new Date(),
        },
      ]);

      triggerHaptic('light');

      // Persist to Supabase so mobile and desktop components stay synced
      try {
        const { error } = await supabase.from('table_chat').insert({
          table_id: tableId,
          user_id: userId,
          message: cleanMessage,
          message_type: 'player',
        });

        if (error) {
          reportError(error, 'useTableChat.Failed_to_send_chat');
          markFailed(tempId);
          /* 42501 is the RLS refusal. A player muted or banned AFTER the
             composer read its answer would otherwise sit there watching every
             message fail with no reason given, so adopt the policy's verdict
             and close the box. The mount read cannot catch this case: a mute
             arrives mid-session and there is no realtime feed for one. */
          if ((error as { code?: string }).code === '42501') {
            isChatBannedRef.current = true;
            setIsChatBanned(true);
          }
        }
      } catch (err) {
        reportError(err, 'useTableChat.Failed_to_send_chat');
        markFailed(tempId);
      }
    },
    [tableId, userId, markFailed]
  );

  /* Public names of senders who are not in the seat list (left the table, or
     observed and chatted), read once per table session and held in memory
     only. `null` records a read that failed or found no row: the line then
     shows the neutral label, and the read is not repeated in a loop. */
  const [profileNames, setProfileNames] = useState<ReadonlyMap<string, string | null>>(
    () => new Map()
  );
  const profileNamesTableRef = useRef(tableId);
  const profileReadsRef = useRef<Set<string>>(new Set());
  if (profileNamesTableRef.current !== tableId) {
    profileNamesTableRef.current = tableId;
    profileReadsRef.current = new Set();
  }
  useEffect(() => {
    setProfileNames(new Map());
  }, [tableId]);

  const unseatedSenderIds = useMemo(() => {
    const seated = new Set<string>();
    for (const p of players) {
      if (p?.id && typeof p.name === 'string' && p.name.trim()) seated.add(p.id);
    }
    const ids = new Set<string>();
    for (const m of chatMessages) {
      if (m.type === 'PLAYER' && m.playerId && !seated.has(m.playerId)) ids.add(m.playerId);
    }
    return [...ids].sort();
  }, [chatMessages, players]);

  useEffect(() => {
    const wanted = unseatedSenderIds.filter((id) => !profileReadsRef.current.has(id));
    if (!tableId || wanted.length === 0) return;
    for (const id of wanted) profileReadsRef.current.add(id);
    const readForTable = tableId;
    void (async () => {
      const names = new Map<string, string | null>(wanted.map((id) => [id, null]));
      try {
        const { data, error } = await supabase
          .from('profiles')
          .select(`id, ${PLAYER_NAME_COLUMNS}`)
          .in('id', wanted);
        if (error) reportError(error, 'useTableChat.senderNames');
        else if (Array.isArray(data)) {
          for (const row of data as Array<Record<string, unknown>>) {
            const id = typeof row?.id === 'string' ? row.id : '';
            if (id && names.has(id)) names.set(id, playerDisplayName(row as any, 'arena'));
          }
        }
      } catch (error) {
        reportError(error, 'useTableChat.senderNames');
      }
      if (profileNamesTableRef.current !== readForTable) return;
      setProfileNames((previous) => {
        const next = new Map(previous);
        for (const [id, name] of names) next.set(id, name);
        return next;
      });
    })();
  }, [tableId, unseatedSenderIds]);

  const namedChatMessages = useMemo(
    () => resolveChatSenderNames(chatMessages, players, profileNames),
    [chatMessages, players, profileNames]
  );

  return {
    chatMessages: namedChatMessages,
    setChatMessages,
    isChatCollapsed,
    setIsChatCollapsed,
    isChatMuted,
    setIsChatMuted,
    handleSendChatMessage,
    isChatBanned,
    activeReactions,
    parseIncomingMessage,
    unreadCount,
    clearUnread,
  };
}
