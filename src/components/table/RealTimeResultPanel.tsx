import { isFixedLimitVariant } from '../../lib/bettingStructure';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  REAL TIME RESULT — the in-game stats card (2026-08-20)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan, with a reference screenshot: "the stats card when you click the in game
 * stats card should look more like this and have these stats inside of it."
 *
 * The reference is a dense label/value ledger, not a dashboard, and that is the
 * point of it: a player opens this mid-session to answer flat factual questions
 * — how long has this table been running, what are the actual blinds, what have
 * I put in, what am I up or down — and every one of those is a row you can read
 * in a glance without parsing a chart.
 *
 * WHAT REPLACED WHAT
 *
 * SESSION_STATS used to open SessionAnalytics: a four-tab PokerCraft-style
 * panel with a P&L trajectory, position breakdowns and action-frequency pies.
 * That panel is good and it is still reachable — the "Detailed Analytics"
 * button at the foot of this card opens it. It is simply not the thing you want
 * first. This is.
 *
 * LIVE VALUES
 *
 * The clock, the running time and the extension countdown tick every second off
 * a single interval that only runs while the card is open. Everything else is
 * either static table metadata (fetched once on open) or session stats that
 * arrive on the bus.
 *
 * #ClubArenaConsole (2026-09-14): the drawer keeps Dan's 2026-08-22 shape
 * (a sheet over 3/4 of the RIGHT side, never the full width) and its chassis
 * is now a SpadeConsole: the clock in the eyebrow, the title engraved, the
 * arena asset in the painted pill slot, every fact a row on the black glass
 * (label lit blue, value silver, an engraved rule between), and the two
 * actions on the painted plates - Close on steel, Detailed Analytics on the
 * blue glass. With no detailed panel to open, the foot is the flat cap and
 * Close is a lit word on the glass (two actions or none). Chips on the felt
 * are never abbreviated: formatTableChips.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { readLocalSession } from '../../lib/authUtils';
import { getLightningPoolSession } from '../../lightning/lightningSession';
import { reportError } from '../../utils/errorReporter';
import { randomPresenceKey } from '../../lib/presenceKey';
import { sessionStatsService, type SessionStats } from '../../services/SessionStatsService';
import { useMasterBusSubscription } from '../../hooks/useMasterBusSubscription';
import { useSessionHandStats } from '../../hooks/useSessionHandStats';
import { SpadeConsole } from '../console/SpadeConsole';
import { formatTableChips } from '../../utils/format';
import { titleCase } from '../../utils/titleCase';
import './RealTimeResultPanel.css';

export interface RealTimeResultPanelProps {
  isOpen: boolean;
  refreshRevision?: string;
  onClose: () => void;
  tableId: string;
  userId: string;
  initialStack: number;
  bigBlind: number;
  arenaAsset?: 'chips' | 'diamonds';
  /** Opens the deeper PokerCraft-style panel. Omit to hide the button. */
  onOpenDetailed?: () => void;
}

interface TableMeta {
  createdAt: number | null;
  variant: string;
  smallBlind: number;
  bigBlind: number;
  maxPlayers: number;
  minBuyIn: number;
  maxBuyIn: number;
  gpsRestricted: boolean;
  ipRestricted: boolean;
  deviceRestricted: boolean;
  /** Scheduled table length in hours. null = runs until it empties. */
  lengthHours: number | null;
}

/** HH:MM:SS from a millisecond span. Never negative. */
function hhmmss(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** "2026-08-20 14:53:31" — the reference's creation-timestamp format. */
function stamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** "20-Aug" */
function dayMon(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getDate()).padStart(2, '0')}-${d.toLocaleString('en-US', { month: 'short' })}`;
}

/**
 * A short, stable, numeric-looking id for a uuid-keyed table.
 *
 * The reference shows "Game ID: 45933317" — players quote these in support
 * threads and screenshots, so it has to be short enough to read aloud and the
 * SAME every time for a given table. A uuid is neither. FNV-1a over the uuid
 * gives a deterministic 8-digit number with no storage and no migration.
 */
function gameIdFor(uuid: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < uuid.length; i++) {
    h ^= uuid.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return String(10_000_000 + (h % 90_000_000));
}

/* Felt money is formatTableChips' law: whole chips read as whole chips, cents
   keep their two places, nothing is abbreviated. Diamonds are whole. */
function money(n: number): string {
  return formatTableChips(n);
}

export default function RealTimeResultPanel({
  isOpen,
  refreshRevision,
  onClose,
  tableId,
  userId,
  initialStack,
  bigBlind,
  arenaAsset,
  onOpenDetailed,
}: RealTimeResultPanelProps) {
  const [meta, setMeta] = useState<TableMeta | null>(null);
  const [stats, setStats] = useState<SessionStats | null>(null);
  const initialStackRef = useRef(initialStack);

  /* Same lifecycle contract SessionHUD had: TablePage owns the session while
     hero is seated, and this only reads. startSession is still called
     defensively when none exists — a panel opened from an observer seat should
     render honest zeros, not a null. */
  useEffect(() => {
    if (!isOpen || !tableId || !arenaAsset) return;
    if (!sessionStatsService.getStats(tableId)) {
      sessionStatsService.startSession(
        tableId,
        userId,
        initialStackRef.current,
        bigBlind,
        arenaAsset
      );
    }
    setStats(sessionStatsService.getStats(tableId));
  }, [isOpen, tableId, userId, bigBlind, arenaAsset]);

  /* The bus types SESSION_STATS_UPDATE.stats as Record<string, unknown> — it is
     a generic envelope shared by several producers. The only producer of this
     event is SessionStatsService, which puts a SessionStats in it, so read it
     back through the service rather than casting a Record into a shape it was
     never checked against. The payload is the signal; the service is the data. */
  useMasterBusSubscription('SESSION_STATS_UPDATE', (payload) => {
    if (isOpen && payload?.tableId === tableId) setStats(sessionStatsService.getStats(tableId));
  });

  useMasterBusSubscription('HAND_COMPLETED', (payload) => {
    if (isOpen && (payload as { tableId?: string })?.tableId === tableId) {
      setStats(sessionStatsService.getStats(tableId));
    }
  });
  const { stats: persistedHands } = useSessionHandStats(
    tableId,
    userId,
    isOpen,
    undefined,
    refreshRevision
  );
  const [now, setNow] = useState(() => Date.now());
  const [observers, setObservers] = useState<{ id: string; name: string }[]>([]);
  const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);

  // ── Table metadata: fetched once per open ──
  useEffect(() => {
    if (!isOpen || !tableId) return undefined;
    /* A Lightning room is a pool session with no `tables` row: this read found
       nothing and the panel's game details stayed blank. Its game comes from
       the Cluster the room already knows (2026-10-24). */
    const lightningMeta = getLightningPoolSession(tableId)?.meta;
    if (lightningMeta) {
      setMeta({
        createdAt: null,
        variant: String(lightningMeta.variant || '').toUpperCase() || 'NLH',
        smallBlind: Number(lightningMeta.smallBlind) || 0,
        bigBlind: Number(lightningMeta.bigBlind) || 0,
        maxPlayers: Number(lightningMeta.maxPlayers) || 0,
        minBuyIn: Number(lightningMeta.minBuyIn) || 0,
        maxBuyIn: Number(lightningMeta.maxBuyIn) || 0,
        gpsRestricted: false,
        ipRestricted: false,
        deviceRestricted: false,
        lengthHours: null,
      });
      return undefined;
    }
    let cancelled = false;
    (async () => {
      try {
        const { data, error } = await supabase
          .from('tables')
          .select(
            'created_at, game_variant, small_blind, big_blind, max_players, min_buy_in, max_buy_in, gps_restriction, ip_restriction, restrict_device, game_length_hours'
          )
          .eq('id', tableId)
          .maybeSingle();
        if (error) reportError(error, 'RealTimeResultPanel.loadMeta');
        if (cancelled || !data) return;
        setMeta({
          createdAt: data.created_at ? new Date(data.created_at).getTime() : null,
          variant: String(data.game_variant || '').toUpperCase() || 'NLH',
          smallBlind: Number(data.small_blind) || 0,
          bigBlind: Number(data.big_blind) || 0,
          maxPlayers: Number(data.max_players) || 0,
          minBuyIn: Number(data.min_buy_in) || 0,
          maxBuyIn: Number(data.max_buy_in) || 0,
          gpsRestricted: !!data.gps_restriction,
          ipRestricted: !!data.ip_restriction,
          deviceRestricted: !!data.restrict_device,
          lengthHours: data.game_length_hours != null ? Number(data.game_length_hours) : null,
        });
      } catch (e) {
        reportError(e, 'RealTimeResultPanel.loadMeta');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, tableId]);

  // ── One clock, only while the card is open ──
  useEffect(() => {
    if (!isOpen) return undefined;
    setNow(Date.now());
    const t = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setNow(Date.now());
    }, 1000);

    const onVisible = () => {
      if (!document.hidden) setNow(Date.now());
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isOpen]);

  /* ── Observers ──
     Realtime presence on the table channel. Anyone watching this table with the
     card open is tracked; the roster is whoever presence reports minus the
     player themselves. A complete roster of every silent watcher needs TablePage
     to join presence on mount for all viewers, which is a table-level change —
     until then this counts the watchers we can actually see, and never invents
     a number. */
  useEffect(() => {
    if (!isOpen || !tableId) return undefined;
    let cancelled = false;
    (async () => {
      try {
        // readLocalSession, not a GoTrue round trip: the house rule (enforced
        // by .husky/pre-push) is that no component blocks on the auth server
        // for an id the JWT already sitting in localStorage carries. Same
        // value, no network, no hang when GoTrue is slow.
        const uid = readLocalSession()?.userId;
        if (!uid || cancelled) return;
        /* A random key, never the account id (2026-12-08): this channel is
           public, and an account id here named every watcher of the table to
           anyone holding its id, anonymous tables included. */
        const key = randomPresenceKey('observer');
        const ch = supabase.channel(`table-observers-${tableId}`, {
          config: { presence: { key } },
        });
        ch.on('presence', { event: 'sync' }, () => {
          if (cancelled) return;
          const state = ch.presenceState() as Record<string, Array<{ name?: string }>>;
          const list = Object.entries(state)
            .filter(([id]) => id !== key)
            .map(([id, metas]) => ({ id, name: metas?.[0]?.name || 'Observer' }));
          setObservers(list);
        });
        /* THE REF IS CLAIMED BEFORE THE AWAIT (2026-09-10). It used to be
           assigned after `await ch.subscribe(...)`, and the cleanup below
           reads the ref - so closing the card mid-subscribe found the ref
           empty and leaked one live channel plus a presence track per
           open/close, on a table that stays mounted for hours. Now the
           cleanup always finds the channel, and a subscribe that completes
           after cancellation removes itself. */
        channelRef.current = ch;
        await ch.subscribe(async (status: string) => {
          if (cancelled) return;
          if (status === 'SUBSCRIBED') await ch.track({ name: 'Observer' });
        });
        if (cancelled && channelRef.current !== ch) {
          try {
            supabase.removeChannel(ch);
          } catch {
            /* already gone */
          }
        }
      } catch (e) {
        reportError(e, 'RealTimeResultPanel.presence');
      }
    })();
    return () => {
      cancelled = true;
      const ch = channelRef.current;
      channelRef.current = null;
      if (ch) {
        try {
          supabase.removeChannel(ch);
        } catch {
          /* already gone */
        }
      }
    };
  }, [isOpen, tableId]);

  // Escape closes, like every other panel here.
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const rows = useMemo(() => {
    const created = meta?.createdAt ?? null;

    // "20-Aug 50↓200↑ 7MAX"
    const gameName = [
      created ? dayMon(created) : dayMon(now),
      meta && (meta.minBuyIn || meta.maxBuyIn)
        ? isFixedLimitVariant(meta.variant)
          ? `${meta.minBuyIn} Min / No Maximum`
          : `${meta.minBuyIn}↓${meta.maxBuyIn}↑`
        : null,
      meta?.maxPlayers ? `${meta.maxPlayers}MAX` : null,
    ]
      .filter(Boolean)
      .join(' ');

    /* Extension: how much of the scheduled length is left, in minutes. A table
       with no scheduled length runs until it empties — say so rather than
       printing a countdown to a deadline that does not exist. */
    let extension = 'Unlimited';
    if (meta?.lengthHours && created) {
      const endsAt = created + meta.lengthHours * 3600_000;
      const minsLeft = Math.max(0, Math.ceil((endsAt - now) / 60000));
      extension = minsLeft > 0 ? `Remaining:(${minsLeft})` : 'Expired';
    }

    const restrictions =
      [
        meta?.gpsRestricted ? 'GPS' : null,
        meta?.ipRestricted ? 'IP' : null,
        meta?.deviceRestricted ? 'Device' : null,
      ]
        .filter(Boolean)
        .join('&') || 'None';

    return [
      { label: 'Game Name', value: gameName || '-' },
      { label: 'Game ID', value: tableId ? gameIdFor(tableId) : '-' },
      { label: 'Table Creation', value: created ? stamp(created) : '-' },
      { label: 'Running Time', value: created ? hhmmss(now - created) : '-' },
      { label: 'Extension Time', value: extension },
      { label: 'Table', value: meta?.variant || '-' },
      {
        label: 'Blinds',
        value: meta && meta.bigBlind ? `${meta.smallBlind}/${meta.bigBlind}` : '-',
      },
      { label: 'Restriction', value: restrictions },
    ];
  }, [meta, now, tableId]);

  const handleDetailed = useCallback(() => {
    onOpenDetailed?.();
  }, [onOpenDetailed]);

  if (!isOpen) return null;

  const winnings = stats?.profitLoss ?? 0;
  const clock = new Date(now).toLocaleTimeString('en-GB', { hour12: false });
  const assetWord = arenaAsset === 'diamonds' ? 'Diamonds' : arenaAsset === 'chips' ? 'Chips' : '';

  const profileRows = [
    { label: 'Buy-In', value: money(stats?.buyInTotal ?? 0), ink: 'silver' },
    {
      label: 'Winnings',
      value: `${winnings > 0 ? '+' : ''}${money(winnings)}`,
      ink: winnings > 0 ? 'green' : winnings < 0 ? 'red' : 'silver',
    },
    {
      label: 'Session VPIP',
      value: persistedHands?.vpipPercent == null ? '-' : `${persistedHands.vpipPercent}%`,
      ink: 'silver',
    },
    {
      label: 'Hands Played',
      value: persistedHands ? persistedHands.handsPlayed.toLocaleString() : '-',
      ink: 'silver',
    },
    {
      label: 'Hands/Hour',
      value: persistedHands
        ? Math.round(
            persistedHands.handsPlayed /
              Math.max(
                (Date.parse(persistedHands.throughAt ?? new Date(now).toISOString()) -
                  Date.parse(persistedHands.startedAt)) /
                  3_600_000,
                1 / 3600
              )
          ).toLocaleString()
        : '-',
      ink: 'silver',
    },
    { label: 'BB Won', value: (stats?.bigBlindsWon ?? 0).toFixed(1), ink: 'silver' },
  ];

  const body = (
    <>
      {/* Table facts */}
      <div className="rtr__rows">
        {rows.map((r) => (
          <div className="rtr__row" key={r.label}>
            <span className="rtr__label sc-label sc-ink--blue">{r.label}</span>
            <span className="rtr__value sc-ink--silver">{r.value}</span>
          </div>
        ))}
      </div>

      {/* Profile data */}
      <div className="rtr__section sc-label sc-ink--blue">
        Profile Data{assetWord ? ` (${assetWord})` : ''}
      </div>
      <div className="rtr__rows">
        {profileRows.map((r) => (
          <div className="rtr__row" key={r.label}>
            <span className="rtr__label sc-label sc-ink--blue">{r.label}</span>
            <span className={`rtr__value sc-ink--${r.ink}`}>{r.value}</span>
          </div>
        ))}
      </div>

      {/* Observers */}
      <div className="rtr__section sc-label sc-ink--blue">Observers ({observers.length})</div>
      <div className="rtr__observers">
        {observers.length === 0 ? (
          <span className="rtr__empty sc-ink--muted">No One Is Watching This Table</span>
        ) : (
          observers.map((o) => (
            <span className="rtr__observer sc-ink--silver" key={o.id}>
              {titleCase(o.name)}
            </span>
          ))
        )}
      </div>
    </>
  );

  return (
    <div className="rtr" role="dialog" aria-modal="true" aria-label="Real Time Result">
      <div className="rtr__backdrop" onClick={onClose} />

      <div className="rtr__panel">
        {onOpenDetailed ? (
          <SpadeConsole
            onClose={onClose}
            crest="flat"
            eyebrow={clock}
            title="Real Time Result"
            pill={assetWord || undefined}
            pillInk="blue"
            plates={{
              secondary: { label: 'Close', onClick: onClose, 'aria-label': 'Close' },
              primary: { label: 'Detailed Analytics', ink: 'white', onClick: handleDetailed },
            }}
          >
            {body}
          </SpadeConsole>
        ) : (
          <SpadeConsole
            onClose={onClose}
            crest="flat"
            eyebrow={clock}
            title="Real Time Result"
            pill={assetWord || undefined}
            pillInk="blue"
            foot="foot"
          >
            {body}
            <button
              type="button"
              className="rtr__word sc-ink--muted"
              onClick={onClose}
              aria-label="Close"
            >
              Close
            </button>
          </SpadeConsole>
        )}
      </div>
    </div>
  );
}
