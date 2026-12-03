import { readTournamentStandings } from '../../services/readTournamentStandings';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  TOURNAMENT INFO PANEL (2026-08-23)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan: "when you are in an MTT, spin or heads up and you click the stats
 * button in the upper right, it should show you the tournament details like
 * the attached images (tournament lobby and stats)."
 *
 * The button opened SESSION stats — stack, buy-in, hands played, VPIP. That is
 * the right card for a cash game and the wrong one for a tournament, where the
 * questions are "where am I", "what is left to play for", and "how long until
 * the blinds move".
 *
 * The reference lobby answers those with a header of standings numbers and
 * four tabs, so that is what this is: My Position / Entries / Prize Pool /
 * Bounty Pool / Level / Late Reg / Avg / Largest / Smallest stack, over
 * Ranking, Prizes, Tables and Blinds.
 *
 * Everything is derived from rows the client may already read — tournaments,
 * tournament_players, tables — so the panel adds no new privileged surface.
 * It is fully self-contained: one query on open, one light refresh while it is
 * open, and it unsubscribes on close.
 *
 * ─── THE CONSOLE (#ClubArenaConsole, 2026-09-08) ─────────────────────────────
 *
 * It was a rounded navy sheet with a grey title bar, a nine-tile stat grid, a
 * row of filled tab pills and four bordered tables. It is Dan's approved spade
 * master now: the event name is the eyebrow, TOURNAMENT is engraved in the
 * header well, the live level sits in the well's painted pill slot, and every
 * figure prints as a row on the black glass between the rails - label in the
 * master's lit blue on the left, value in silver on the right, an engraved
 * rule between rows. The tabs are lit words on the glass rather than drawn
 * pills, and Close is a lit word on the flat closing cap's glass, because the
 * foot paints two plates and this surface has one action.
 *
 * Figures follow the house rule: anything that is a TERM OF WHAT THE SERVER
 * CHARGES (the buy-in) stays exact; every browsing chip figure - pools, stacks,
 * prize previews - goes through compactChips.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { runWithRequestDeadline } from '../../utils/requestDeadline';
import { subscribeTournamentStandings } from '../../services/tournamentStandingsUpdates';
import { tournamentChipRanks } from '../../utils/tournamentChipRanks';
import { reportError } from '../../utils/errorReporter';
import { money } from '../../utils/buyIn';
import { compactChips } from '../../utils/format';
import { SpadeConsole } from '../console/SpadeConsole';
import {
  tournamentEntryWindow,
  tournamentEntryWindowOpen,
  type TournamentEntryWindowRow,
} from '../../utils/tournamentEntryWindow';
import {
  effectivePlaceLadderPool,
  effectivePrizePool,
  placePrize,
  resolvePayoutStructure,
  tournamentRowUnitCents,
  type TournamentArenaEmbed,
} from './details/types';
import './TournamentInfoPanel.css';
import { PlayerNoteMarker } from '../common/PlayerNoteMarker';
import { useNoteMarkerLookup } from '../../hooks/useNoteMarkerLookup';

type TabId = 'ranking' | 'prizes' | 'tables' | 'blinds';

interface Row {
  user_id: string;
  username: string | null;
  chips: number | null;
  status: string | null;
  position: number | null;
  prize: number | null;
  rebuys: number | null;
  bounties_collected: number | null;
  table_id: string | null;
}

interface TournamentRow extends TournamentEntryWindowRow, TournamentArenaEmbed {
  id: string;
  name: string;
  status: string;
  variant: string | null;
  tournament_type: string | null;
  buy_in_amount: number | null;
  buy_in_fee: number | null;
  prize_pool: number | null;
  guaranteed_prize: number | null;
  bubble_protection: boolean | null;
  satellite_target_id: string | null;
  satellite_target: string | null;
  bounty_pool: number | null;
  total_rake?: number | null;
  prize_pool_finalized?: boolean | null;
  current_players: number | null;
  max_players: number | null;
  starting_chips: number | null;
  current_level: number | null;
  level_started_at: string | null;
  late_reg_levels: number | null;
  add_on_available?: boolean | null;
  addon_period_started_at?: string | null;
  addon_period_ends_at?: string | null;
  blind_structure: unknown;
  payout_structure: unknown;
  spin_multiplier: number | null;
  is_bounty: boolean | null;
  is_pko?: boolean | null;
  start_time: string | null;
}

interface Props {
  tournamentId: string;
  heroUserId?: string;
  onClose: () => void;
}

function asArray(raw: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(raw)) return raw as Array<Record<string, unknown>>;
  if (typeof raw === 'string') {
    try {
      const p = JSON.parse(raw);
      return Array.isArray(p) ? p : [];
    } catch {
      return [];
    }
  }
  return [];
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const TAB_LABELS: Record<TabId, string> = {
  ranking: 'Ranking',
  prizes: 'Prizes',
  tables: 'Tables',
  blinds: 'Blinds',
};

export default function TournamentInfoPanel({ tournamentId, heroUserId, onClose }: Props) {
  const [tab, setTab] = useState<TabId>('ranking');
  // The signed-in viewer's own notes; the lookup refuses the viewer's own id.
  const noteColorFor = useNoteMarkerLookup();
  const [t, setT] = useState<TournamentRow | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [fieldSize, setFieldSize] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  /**
   * A FAILED QUERY IS NOT AN EMPTY TOURNAMENT (2026-08-25).
   *
   * This panel destructured only `data` from both queries. supabase-js does not
   * throw on a query error, it RETURNS one, so the try/catch never saw it: a
   * dropped connection, an RLS refusal or a bad column name all arrived here as
   * `data: null`, `setRows([])` ran, `loading` flipped false, and the panel
   * rendered "No Players Seated Yet." over a running tournament with the
   * masthead reading 0 entries and a prize pool of nothing.
   *
   * "We asked and the answer is none" and "we could not ask" now have separate
   * states, and the second one says so instead of impersonating the first.
   */
  const [failed, setFailed] = useState(false);

  const load = useCallback(
    async (owner: { active: boolean; controller: AbortController }) => {
      try {
        const [tRes, pRes] = await Promise.all([
          runWithRequestDeadline(
            (signal) =>
              supabase
                .from('tournaments')
                .select(
                  'id, name, status, variant, tournament_type, spin_multiplier, buy_in_amount, buy_in_fee, prize_pool, guaranteed_prize, bubble_protection, satellite_target_id, satellite_target, bounty_pool, total_rake, current_players, max_players, starting_chips, current_level, level_started_at, late_reg_levels, late_reg_mins, rebuy_levels, prize_pool_finalized, add_on_available, addon_from_start, addon_period_started_at, addon_period_ends_at, started_at, blind_structure, payout_structure, is_bounty, is_pko, start_time, arena:clubs!tournaments_club_id_fkey(id, asset, is_platform, union_id)'
                )
                .eq('id', tournamentId)
                .abortSignal(signal)
                .maybeSingle(),
            { signal: owner.controller.signal }
          ),
          readTournamentStandings(
            tournamentId,
            'id, user_id, username, chips, status, position, prize, rebuys, bounties_collected, table_id'
          ),
        ]);

        if (!owner.active) return;
        if (tRes.error || pRes.error) {
          reportError(tRes.error ?? pRes.error, 'TournamentInfoPanel.load');
          // Keep whatever was already on screen. A refresh tick that fails must
          // not blank a panel that was correct a moment ago.
          setFailed(true);
          return;
        }

        setFailed(false);
        if (tRes.data) setT(tRes.data as TournamentRow);
        setRows((pRes.data as unknown as Row[]) ?? []);
        setFieldSize(pRes.count);
      } catch (err) {
        if (!owner.active) return;
        reportError(err, 'TournamentInfoPanel.load');
        setFailed(true);
      } finally {
        if (owner.active) setLoading(false);
      }
    },
    [tournamentId]
  );

  useEffect(() => {
    const owner = { active: true, controller: new AbortController() };
    let inFlight = false;
    let pending = false;
    const refresh = async () => {
      if (!owner.active) return;
      if (inFlight) {
        pending = true;
        return;
      }
      inFlight = true;
      try {
        do {
          pending = false;
          await load(owner);
        } while (pending && owner.active);
      } finally {
        inFlight = false;
      }
    };
    setT(null);
    setRows([]);
    setFieldSize(null);
    setLoading(true);
    void refresh();
    const stop = subscribeTournamentStandings(tournamentId, () => void refresh());
    const onVisible = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      owner.active = false;
      owner.controller.abort();
      stop();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load, tournamentId]);

  // Close on Escape, the way every other dismissible surface here behaves.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const stats = useMemo(() => {
    const alive = rows.filter((r) => r.status === 'playing' || r.status === 'registered');
    const stacks = alive.map((r) => num(r.chips)).filter((n) => n > 0);
    const mine = heroUserId ? rows.find((r) => r.user_id === heroUserId) : undefined;
    const ranked = [...alive].sort((a, b) => num(b.chips) - num(a.chips));
    const ranks = tournamentChipRanks(alive);
    const myRank = mine ? (ranks.get(mine.user_id) ?? 0) : 0;
    const pool = effectivePrizePool(
      t?.prize_pool,
      t?.guaranteed_prize,
      t?.bounty_pool,
      t?.total_rake,
      t?.prize_pool_finalized === true
    );
    return {
      entriesAlive: alive.length,
      entriesTotal: fieldSize ?? rows.length,
      prizePool: pool,
      bountyPool: num(t?.bounty_pool),
      // Whole chips, truncated, never rounded up (Dan 2026-11-14).
      avg: stacks.length ? Math.trunc(stacks.reduce((a, b) => a + b, 0) / stacks.length) : 0,
      largest: stacks.length ? Math.max(...stacks) : 0,
      smallest: stacks.length ? Math.min(...stacks) : 0,
      rebuys: rows.reduce((n, r) => n + num(r.rebuys), 0),
      myRank,
      myPosition: mine?.position ?? null,
      myStatus: mine?.status ?? null,
      ranked,
      ranks,
    };
  }, [rows, t, heroUserId, fieldSize]);

  /**
   * The unit this event pays in, from the `arena` the select above embeds. A
   * cent-grid share of a Diamond pool floors to a different whole number than
   * a Diamond-grid one does, so the arithmetic, not the display, is what this
   * fixes.
   */
  const unitCents = useMemo(() => tournamentRowUnitCents(t), [t]);
  const blinds = useMemo(() => asArray(t?.blind_structure), [t]);
  const payouts = useMemo(() => resolvePayoutStructure(t) ?? [], [t]);
  const isSatellite =
    String(t?.variant ?? '').toLowerCase() === 'satellite' ||
    String(t?.tournament_type ?? '').toUpperCase() === 'SATELLITE' ||
    Boolean(t?.satellite_target_id || t?.satellite_target);
  const placeLadderPool = useMemo<number | null>(() => {
    if (!t) return 0;
    if (t.bubble_protection === true && !isSatellite && fieldSize === null) return null;
    return effectivePlaceLadderPool(
      t.prize_pool,
      t.guaranteed_prize,
      payouts,
      fieldSize ?? 0,
      t.bubble_protection === true,
      num(t.buy_in_amount),
      isSatellite,
      t.bounty_pool
    );
  }, [fieldSize, isSatellite, payouts, t]);
  /**
   * LEVEL DISPLAY IS 1-BASED, THE COLUMN IS NOT (2026-08-23).
   *
   * tournaments.current_level is a 0-BASED index into blind_structure — the
   * engine's TournamentManagerBase.currentLevel starts at 0 and indexes the
   * array directly, so blind_structure[current_level].level === current_level
   * + 1. TablePage already documents and honours this.
   *
   * This panel rendered the raw index as the level number, and `|| 1` on top
   * of it. So index 0 showed "Level 1" and index 1 ALSO showed "Level 1" —
   * the number visibly failed to go up when the blinds did — and from there on
   * the panel was permanently one behind the blinds actually being posted.
   * Part of "levels don't go up as they should" was this line: on a healthy
   * engine the masthead still lied.
   */
  const level = num(t?.current_level) + 1;
  /**
   * Late reg is closed once the level index REACHES the cap (indices 0..N-1
   * are the N advertised levels), the same instant
   * TournamentManagerBase.isLateRegClosed uses. This stat used to print the
   * configured cap forever, and only ever said "Closed" for a tournament that
   * had no late registration at all — so it never reported the thing it exists
   * to report.
   */
  const entryWindow = tournamentEntryWindow(t ?? {});
  const lateRegText =
    !t || !tournamentEntryWindowOpen(t, Date.now())
      ? 'Closed'
      : t.add_on_available === true
        ? 'Through Add-On'
        : entryWindow.mode === 'levels'
          ? `Through Level ${entryWindow.cap}`
          : entryWindow.mode === 'minutes'
            ? `${entryWindow.minutes} Minutes`
            : 'Closed';

  const tables = useMemo(() => {
    const byTable = new Map<string, number>();
    for (const r of rows) {
      if (r.status !== 'playing' || !r.table_id) continue;
      byTable.set(r.table_id, (byTable.get(r.table_id) ?? 0) + 1);
    }
    return [...byTable.entries()].sort((a, b) => b[1] - a[1]);
  }, [rows]);

  /**
   * Until the tournament row is actually in hand, every derived number here is
   * a zero we invented. `money(0)` and "0 / 0" read as facts about a real
   * tournament, so they print as "-" instead until there is something to print.
   */
  const known = t !== null;

  const stat = (label: string, value: string) => (
    <div className="tip__stat">
      <span className="tip__statLabel sc-label sc-ink--blue">{label}</span>
      <span className="tip__statValue sc-ink--silver">{known ? value : '-'}</span>
    </div>
  );

  return (
    <div className="tip__scrim" onClick={onClose} role="presentation">
      <section
        className="tip"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Tournament Information"
      >
        <SpadeConsole
          onClose={onClose}
          as="div"
          className="tip__console"
          eyebrow={t?.name || 'Tournament'}
          title="Tournament"
          pill={known ? `Lv ${level}` : undefined}
          pillInk="blue"
          foot="foot"
        >
          <div className="tip__stats">
            {stat(
              'My Position',
              stats.myStatus === 'eliminated'
                ? `Out ${stats.myPosition ? `(${stats.myPosition})` : ''}`.trim()
                : stats.myRank
                  ? `${stats.myRank} / ${stats.entriesAlive}`
                  : 'Not Entered'
            )}
            {stat('Entries', `${stats.entriesAlive} / ${stats.entriesTotal}`)}
            {stat('Prize Pool', compactChips(stats.prizePool))}
            {stat(
              t?.is_bounty ? 'Bounty Pool' : 'Buy-In',
              t?.is_bounty
                ? compactChips(stats.bountyPool)
                : /* A term of what the server charges: exact, never compacted. */
                  money(num(t?.buy_in_amount) + num(t?.buy_in_fee))
            )}
            {stat('Level', String(level))}
            {stat('Late Reg', lateRegText)}
            {stat('Avg Stack', compactChips(stats.avg))}
            {stat('Largest', compactChips(stats.largest))}
            {stat('Smallest', compactChips(stats.smallest))}
          </div>

          {/* Lit words on the glass, not drawn pills. The master paints the
              controls it has; a tab strip is not one of them, so it is type. */}
          <nav className="tip__tabs" role="tablist">
            {(['ranking', 'prizes', 'tables', 'blinds'] as TabId[]).map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                className={`tip__tab ${tab === id ? 'is-active' : ''}`}
                onClick={() => setTab(id)}
              >
                {TAB_LABELS[id]}
              </button>
            ))}
          </nav>

          <div className="tip__body">
            {loading && rows.length === 0 && !failed && (
              <div className="tip__empty sc-copy sc-copy--center">Loading...</div>
            )}

            {/* We could not ask. Never dressed up as "the answer is none". */}
            {failed && (
              <div className="tip__error sc-copy sc-copy--center" role="status">
                Could Not Load Tournament Details. Retrying.
              </div>
            )}

            {tab === 'ranking' && (
              <table className="tip__table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Player</th>
                    <th className="tip__num">Chips</th>
                    {t?.is_bounty && <th className="tip__num">KO</th>}
                  </tr>
                </thead>
                <tbody>
                  {stats.ranked.map((r) => (
                    <tr
                      key={r.user_id}
                      className={heroUserId && r.user_id === heroUserId ? 'is-me' : ''}
                    >
                      <td>{stats.ranks.get(r.user_id)}</td>
                      <td className="tip__name">
                        {noteColorFor(r.user_id) !== null && (
                          <PlayerNoteMarker color={noteColorFor(r.user_id)} size={12} />
                        )}
                        {r.username || 'Player'}
                      </td>
                      <td className="tip__num">{compactChips(num(r.chips))}</td>
                      {t?.is_bounty && <td className="tip__num">{num(r.bounties_collected)}</td>}
                    </tr>
                  ))}
                  {!loading && !failed && stats.ranked.length === 0 && (
                    <tr>
                      <td colSpan={4} className="tip__empty">
                        No Players Seated Yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}

            {tab === 'prizes' && (
              <table className="tip__table">
                <thead>
                  <tr>
                    <th>Place</th>
                    <th className="tip__num">Share</th>
                    <th className="tip__num">Prize</th>
                  </tr>
                </thead>
                <tbody>
                  {payouts.map((p, i) => {
                    const pct = p.percentage;
                    /* The shared place calculation (residual rule, bubble
                       reserve, satellite carve-out): a player is never shown
                       one number and paid another. The preview is a browsing
                       figure, so it prints through compactChips. */
                    const amount =
                      placeLadderPool === null
                        ? null
                        : placePrize(placeLadderPool, payouts, p.place, unitCents);
                    return (
                      <tr key={i}>
                        <td>{p.place}</td>
                        <td className="tip__num">{pct}%</td>
                        <td className="tip__num">
                          <span className="tip__prize">
                            {amount === null ? '-' : compactChips(amount)}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                  {!failed && payouts.length === 0 && (
                    <tr>
                      <td colSpan={3} className="tip__empty">
                        Payouts Are Set When Registration Closes.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}

            {tab === 'tables' && (
              <table className="tip__table">
                <thead>
                  <tr>
                    <th>Table</th>
                    <th className="tip__num">Players</th>
                  </tr>
                </thead>
                <tbody>
                  {tables.map(([id, n]) => (
                    <tr key={id}>
                      <td className="tip__name">Table {id.slice(0, 8)}</td>
                      <td className="tip__num">{n}</td>
                    </tr>
                  ))}
                  {!failed && tables.length === 0 && (
                    <tr>
                      <td colSpan={2} className="tip__empty">
                        Tables Are Built When The Tournament Starts.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}

            {tab === 'blinds' && (
              <table className="tip__table">
                <thead>
                  <tr>
                    <th>Level</th>
                    <th className="tip__num">Blinds</th>
                    <th className="tip__num">Ante</th>
                    <th className="tip__num">Mins</th>
                  </tr>
                </thead>
                <tbody>
                  {blinds.map((b, i) => {
                    const lvl = num(b.level) || i + 1;
                    const isBreak = Boolean(b.isBreak);
                    return (
                      <tr key={i} className={lvl === level ? 'is-me' : ''}>
                        <td>{isBreak ? 'Break' : lvl}</td>
                        <td className="tip__num">
                          {isBreak
                            ? '-'
                            : `${compactChips(num(b.smallBlind))}/${compactChips(num(b.bigBlind))}`}
                        </td>
                        <td className="tip__num">
                          {num(b.ante) ? compactChips(num(b.ante)) : '-'}
                        </td>
                        <td className="tip__num">
                          {num(b.durationMinutes) || num(b.duration) / 60 || '-'}
                        </td>
                      </tr>
                    );
                  })}
                  {!failed && blinds.length === 0 && (
                    <tr>
                      <td colSpan={4} className="tip__empty">
                        No Blind Structure Recorded.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>

          {/* ONE ACTION, SO NO PLATES. The foot paints both plates or neither,
              and a painted plate with nothing on it reads as broken. */}
          <button type="button" className="tip__close sc-ink--blue" onClick={onClose}>
            Close
          </button>
        </SpadeConsole>
      </section>
    </div>
  );
}
