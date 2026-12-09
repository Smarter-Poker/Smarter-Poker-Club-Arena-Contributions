import { isSatelliteEvent } from '../../../../server/src/tournament/isSatelliteEvent';
import rewardChips from '../../lobby/console-art/reward-chips.webp';
import { payoutSharePercent, pendingHouseShare } from '../../../utils/tournamentPrizeFunding';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  REWARDS — what this event pays, and what is left to be pulled out of it
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan 2026-08-25, verbatim: "REWARDS PAGE SHOULD SHOW ALL THE PAYOUTS IN ORDER
 * ONLY. IF ITS A BOUNTY SHOW THE BOUNTY POOL. IF ITS A MYSTERY BOUNTY SHOW THE
 * TOTAL BOUNTY POOL AND WHATS LEFT OR 'STILL AVAILABLE' IN THE MYSTERY BOUNTY
 * POOL."
 *
 * The block this replaces (TournamentDetails.tsx:1628-1827) printed the payout
 * list and then printed THE FIRST TEN LEVELS OF THE BLIND STRUCTURE underneath
 * it. The Blinds tab already owns that table in full, so the lobby showed the
 * same levels twice, disagreeing on how many. There is no blind structure in
 * this file and there must never be one again: a tab that answers two questions
 * answers neither, and the duplicate is what Dan actually complained about.
 *
 * ── WHERE EVERY NUMBER COMES FROM (checked against production, not assumed) ──
 *
 *   prize pool          tournaments.prize_pool          (numeric, server owns
 *                       it: recalculated on every registration / rebuy / add-on
 *                       with the fee stripped; every player included)
 *   guarantee           tournaments.guaranteed_prize    (numeric)
 *   settled or not      tournaments.prize_pool_finalized (boolean, 20,880 rows
 *                       set) - the ONLY honest way to know whether these
 *                       figures are final or still moving
 *   payout structure    tournaments.payout_structure    (TEXT holding JSON)
 *   bounty flags        tournaments.is_bounty / is_pko / is_mystery_bounty
 *   funded bounty pool  tournaments.bounty_pool / bounty_pool_paid (numeric,
 *                       457 / 449 rows populated - these are real money columns
 *                       maintained by fn_collect_bounty)
 *   base head value     tournaments.bounty_amount
 *   live heads          tournament_players.current_bounty (9,011 rows > 0)
 *   claimed heads       tournament_bounties.bounty_amount (6,790 rows)
 *
 * ── THE MYSTERY LADDER LIVES IN MysteryBountyPanel, NOT IN THIS FILE ────────
 *
 * CORRECTED 2026-08-25. An earlier draft of this file built its own "top
 * prizes" ladder by grouping tournament_players.current_bounty, and printed
 * the advertised mystery_bounty_min / mystery_bounty_max range above it. That
 * was right for the world it was written against, in which every head was drawn
 * AT REGISTRATION and the chest inventory
 * (tournament_bounty_chests + fn_mystery_bounty_inventory) held zero rows with
 * nothing calling it.
 *
 * The chest inventory shipped the same day. The draw now happens ONCE, when the
 * mystery phase opens, and produces a real tiered ladder;
 * `services/MysteryBountyService` reads it, `hooks/useMysteryBounty` keeps it
 * live, and `components/tournament/MysteryBountyPanel` renders it with the
 * awards feed and the leaderboard beside it. The engine does not read
 * mystery_bounty_min / mystery_bounty_max at all any more, so advertising them
 * would quote a player a number nothing will ever pay.
 *
 * So this tab keeps what the panel does NOT carry - the funded pool, what has
 * been claimed out of it, and what is still available, which is exactly what
 * Dan asked Rewards for. The ladder itself is on the Bounties tab beside this
 * one (Dan 2026-10-25: "CREATE ANOTHER TAB, FOR 'BOUNTIES' ... INSTEAD OF
 * PLACING IT AT THE BOTTOM OF REWARDS"), see BountiesTab. One fetch feeds
 * both, because the page passes the hook result in through `mysteryBounty` on
 * the tab contract.
 *
 * ── THE TOTAL PRIZE POOL IS EVERYTHING THE FIELD PUT IN ────────────────────
 *
 * Dan 2026-10-24, verbatim: "REWARDS PAGE SHOULD HAVE THE TOTAL PRIZE POOL
 * INSIDE OF IT. THE TOTAL OF ALL THE BUY IN'S REBUYS AND ADD ON'S."
 *
 * The headline used to print `prize_pool` alone. On a bounty event that is only
 * the PLACE half: fn_ca_process_tournament_chip_purchase_money_v1 splits every
 * purchase, net of the fee, into `prize_pool` (places) and `bounty_pool`
 * (heads). Friday Fight Night PKO (827A1B52) read 10,050 while the field had
 * put 14,325 in: 276 buy-ins and 9 rebuys at 27, plus 221 add-ons at 30 (an
 * add-on carries no fee). 10,050 + 4,275 = 14,325 exactly.
 *
 * So the headline is now places + bounties, and a "Where It Comes From" strip
 * underneath shows the buy-ins, rebuys and add-ons that make it up and the split
 * between place prizes and the bounty pool. The per-line amounts are priced off
 * the event's own costs by the server's rule and are printed ONLY when they
 * reconcile with the server's pool to the chip; an event with free entries
 * (satellite seats, free buys) shows the counts without inventing amounts.
 *
 * ── ONE QUERY, AND ONLY WHEN IT IS NEEDED ──────────────────────────────────
 *
 * types.ts asks tabs to prefer props. The props carry the tournament row, so
 * ordinary payout side is computed with no query. Completed satellites read
 * existing RLS-protected payout receipts to distinguish tickets from cash.
 * Missing evidence never becomes a ticket claim. The two bounty queries fire ONLY for a bounty event, are cancelled on unmount, and
 * tolerate an empty result: a bounty panel that never resolves is worse than
 * one that says the pool has not been funded yet.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../../../lib/supabase';
import { runWithRequestDeadline } from '../../../utils/requestDeadline';
import { reportError } from '../../../utils/errorReporter';
import { subscribeTournamentStandings } from '../../../services/tournamentStandingsUpdates';
import { useTournamentPrizeFunding } from '../../../hooks/useTournamentPrizeFunding';
import type { TournamentTabProps, PayoutPlace, TournamentEntry } from './types';
import { isRecordedSatelliteQualifier } from '../../../utils/satelliteQualification';
import { useSatelliteAwards, satelliteAwardLabel } from './useSatelliteAwards';
import {
  satelliteBustNowLabel,
  satelliteNextSeatLine,
  satellitePlanMoney,
  satelliteSeatAndRemainder,
  useSatelliteAwardPlan,
} from './useSatelliteAwardPlan';
import { tournamentChipRanks } from '../../../utils/tournamentChipRanks';
import { useMyPlayers } from './useMyPlayers';
import MyPlayersCard from './MyPlayersCard';
import { heroFirst } from './myPlayersSummary';
import {
  chips,
  effectivePlaceLadderPool,
  effectivePrizePool,
  isBountyOnlyPko,
  isPlayerLive,
  isPlayerOut,
  lastPaidPlace,
  ordinal,
  placePrize,
  resolvePayoutStructure,
  tournamentRowUnitCents,
  type PayoutSubject,
} from './types';
import { formatPrizeAtUnit, moneySuffixAtUnit } from '../../../utils/format';
import {
  CHIP_UNIT_CENTS,
  normalizeUnitCents,
} from '../../../../server/src/tournament/tournamentUnit';
import '../../../styles/tournament-lobby-3d.css';
import { exactChips as sharedExactChips } from '../../../utils/format';
import './HeroPin.css';
import './RewardsTab.css';
import { chipCents } from '../../../utils/cashierAmount';
import { PlayerNoteMarker } from '../../common/PlayerNoteMarker';
import { useNoteMarkerLookup } from '../../../hooks/useNoteMarkerLookup';

/** A source line keeps its cents when it has any: a 31.50 net entry rounded to
 *  32 prints lines that no longer add up to the figure beside them. */
const exactChips = (value: number): string =>
  Number.isInteger(value) ? chips(value) : sharedExactChips(value);

/* ═══════════════════════════════════════════════════════════════════════════
   PAYOUT STRUCTURE
   ═══════════════════════════════════════════════════════════════════════════ */

/**
 * A run of consecutive places paying the same percentage: 1st, 2nd, 3rd, then
 * 4-6, 7-9. Dan asked for the ranges "exactly as the structure defines", so a
 * band is only formed where the STORED structure gives neighbouring places an
 * identical percentage. Nothing is merged for tidiness.
 */
interface PayoutBand {
  fromPlace: number;
  toPlace: number;
  percentage: number;
}

/** Coerce anything the column might hold into a finite number. */
function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/* The parser that used to live here now lives in `types.ts` and is shared with
   Detail (podium prizes, the hand-for-hand bubble count) and Ranking (distance
   to the money). Three copies of it disagreed about how many places a range row
   pays; see the note above `parsePayoutStructure` in types.ts. */

/** Collapse consecutive places paying the same percentage into one band. */
function toBands(places: PayoutPlace[]): PayoutBand[] {
  const bands: PayoutBand[] = [];
  for (const p of places) {
    const last = bands[bands.length - 1];
    if (last && last.percentage === p.percentage && last.toPlace === p.place - 1) {
      last.toPlace = p.place;
    } else {
      bands.push({ fromPlace: p.place, toPlace: p.place, percentage: p.percentage });
    }
  }
  return bands;
}

/** "1st" for a single place, "4-6" for a band. A hyphen, never a dash. */
function bandLabel(band: PayoutBand): string {
  return band.fromPlace === band.toPlace
    ? ordinal(band.fromPlace)
    : `${band.fromPlace}-${band.toPlace}`;
}

/** Percentages print without a trailing ".0" but keep a real decimal. */
function pct(n: number): string {
  if (!Number.isFinite(n)) return '0%';
  return `${Number.isInteger(n) ? n : Number(n.toFixed(2))}%`;
}

/* ═══════════════════════════════════════════════════════════════════════════
   BOUNTY POOL
   ═══════════════════════════════════════════════════════════════════════════ */

interface BountyLedger {
  tournamentId?: string;
  /** Heads still sitting on live players, i.e. prizes nobody has pulled. */
  liveHeads: number[];
  /** Every head already claimed, from the tournament_bounties ledger. */
  claimedHeads: number[];
  loaded: boolean;
  /**
   * The read FAILED, as distinct from returning nothing.
   *
   * Without this the two are the same state and the panel renders "The Bounty
   * Pool Is Not Funded Yet" -- a confident factual claim about a funded pool --
   * whenever RLS, a network error or a bad column stopped the query. See the
   * loader for why the failure was invisible.
   */
  failed: boolean;
}

const EMPTY_LEDGER: BountyLedger = {
  liveHeads: [],
  claimedHeads: [],
  loaded: false,
  failed: false,
};

/** Round money to cents so 20.000000001 and 20 are the same rung. */
function cents(n: number): number {
  return Math.round(num(n) * 100) / 100;
}

/** PostgREST's default ceiling. A request without `.range()` stops here. */
const PAGE = 1000;
/** 100k heads is far past any real field; the cap stops a runaway loop. */
const MAX_PAGES = 100;

/**
 * Read every row, not the first thousand.
 *
 * Both bounty queries were unbounded, which does not mean unlimited: PostgREST
 * caps a request with no range at 1,000 rows and says nothing about it. This
 * tab's own header cites 9,011 rows in `tournament_players.current_bounty` and
 * 6,790 in `tournament_bounties`, and the branch these arrays exist to serve is
 * exactly the one where `bounty_pool` is 0 and the totals are derived from the
 * heads themselves. On a large mystery bounty the pool was silently understated
 * and "Still Available" was simply wrong.
 *
 * Throwing on `error` is the other half of the fix, and the more important one:
 * a query builder resolves with `{data: null, error}` rather than rejecting, so
 * a caller that destructures only `.data` turns every failure into an empty
 * result. See the catch in the loader.
 */
async function fetchAllRows<T extends { id: string }>(
  page: (cursor: string | null) => PromiseLike<{ data: unknown; error: unknown }>,
  isCurrent: () => boolean
): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < MAX_PAGES; i++) {
    if (!isCurrent()) throw new Error('Bounty ledger read retired');
    const { data, error } = await page(cursor);
    if (!isCurrent()) throw new Error('Bounty ledger read retired');
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error('Bounty ledger response is not an array');
    const rows = data as T[];
    for (const row of rows) {
      if (typeof row.id !== 'string' || !row.id || (cursor !== null && row.id <= cursor))
        throw new Error('Bounty ledger cursor did not advance');
      cursor = row.id;
    }
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
  throw new Error('Bounty ledger exceeded the complete-read limit');
}

/**
 * Tournament columns this tab reads that `Tournament` does not declare by name.
 * The interface carries an index signature so these resolve, but naming them
 * here is what makes the tab readable.
 */
interface RewardColumns {
  prize_pool?: number | null;
  guaranteed_prize?: number | null;
  prize_pool_finalized?: boolean | null;
  payout_structure?: unknown;
  payout_depth_percent?: number | string | null;
  payout_percent?: number | string | null;
  spin_multiplier?: number | null;
  is_bounty?: boolean | null;
  is_pko?: boolean | null;
  is_mystery_bounty?: boolean | null;
  mystery_bounty_regular_pool_percent?: number | string | null;
  bounty_amount?: number | null;
  bounty_pool?: number | null;
  bounty_pool_paid?: number | null;
  total_rake?: number | null;
  status?: string | null;
  current_players?: number | null;
  bubble_protection?: boolean | null;
  buy_in_amount?: number | null;
  buy_in_fee?: number | null;
  rebuy_cost?: number | null;
  addon_cost?: number | null;
  variant?: string | null;
  tournament_type?: string | null;
  satellite_target_id?: string | null;
  satellite_target?: string | null;
  satellite_seats?: number | null;
}

/* Still holding chips, by the lobby's ONE definition of "in". This tab used to
   define it as `registered | playing`, which excludes a winner, while Ranking
   counted anyone not out - so the money bubble here could be measured against a
   different field size than the "To The Money" line Ranking prints
   (2026-08-26 audit). */
const isStillIn = isPlayerLive;

export default function RewardsTab({
  tournament,
  entries,
  tables,
  currentUserId,
  viewerLinkClub,
  onWatchPlayer,
  satelliteAwards: providedAwards,
}: TournamentTabProps) {
  const t = (tournament || {}) as unknown as RewardColumns;
  const tournamentId = tournament?.id;
  /* An agent's own players (Dan 2026-11-08: "IT SHOULD SHOW UP ON THE DETAILS
     PAGE AND REWARDS"). Same derivation as Ranking, so the two agree. */
  const myPlayers = useMyPlayers(tournament, entries, tables || [], currentUserId, viewerLinkClub);
  /* The viewer's private note post-it beside a noted player's name; never
     beside the viewer's own (the lookup refuses its own id). */
  const noteColorFor = useNoteMarkerLookup();
  const noteMark = (userId: string | null | undefined) => {
    const color = noteColorFor(userId);
    return color === null ? null : <PlayerNoteMarker color={color} />;
  };

  /* One read of fn_ca_tournament_prize_funding, shared with every other
     surface that projects a place (2026-11-07): the lobby panel, the
     table-side Prizes tab and the arena tournaments page price their ladders
     off the same hook, so the guaranteed minimum under first place is the
     same number on all four. */
  const currentFunding = useTournamentPrizeFunding(
    tournamentId,
    t,
    'RewardsTab.prize_funding_load_failed'
  );

  const isPko = !!t.is_pko;
  const isMystery = !!t.is_mystery_bounty;
  const isBountyEvent = !!t.is_bounty || isPko || isMystery;

  const isSatellite = isSatelliteEvent(t);
  const unitCents = useMemo(() => tournamentRowUnitCents(tournament), [tournament]);
  const unitSuffix = moneySuffixAtUnit(unitCents);
  const planMoney = useMemo(() => satellitePlanMoney(unitCents), [unitCents]);
  const unitMoney = useCallback(
    (n: number | null | undefined) => {
      if (isSatellite) return planMoney(n ?? 0);
      return normalizeUnitCents(unitCents) === CHIP_UNIT_CENTS
        ? chips(n)
        : formatPrizeAtUnit(n, unitCents);
    },
    [isSatellite, planMoney, unitCents]
  );

  const [ownedLedger, setLedger] = useState<BountyLedger>(EMPTY_LEDGER);
  const ledger = ownedLedger.tournamentId === tournamentId ? ownedLedger : EMPTY_LEDGER;

  /* Committed standings/lifecycle events invalidate the ledger even when the
     number of eliminated players stays unchanged (rebuy, bounty settlement,
     or reconnect). One in-flight read plus one trailing invalidation prevents
     concurrent responses from overwriting newer data. */
  useEffect(() => {
    if (!tournamentId || !isBountyEvent) {
      setLedger(EMPTY_LEDGER);
      return;
    }
    let cancelled = false;
    let inFlight = false;
    let requested = false;
    let activeRead: AbortController | null = null;
    const load = async () => {
      if (cancelled) return;
      if (inFlight) {
        requested = true;
        return;
      }
      inFlight = true;
      const controller = new AbortController();
      activeRead = controller;
      try {
        const [live, claimed] = await runWithRequestDeadline(
          (signal) =>
            Promise.all([
              fetchAllRows<{ id: string; current_bounty: unknown; status: string | null }>(
                (cursor) => {
                  let query = supabase
                    .from('tournament_players')
                    .select('id, current_bounty, status')
                    .eq('tournament_id', tournamentId)
                    .gt('current_bounty', 0)
                    .order('id', { ascending: true })
                    .limit(PAGE);
                  if (cursor !== null) query = query.gt('id', cursor);
                  return query.abortSignal(signal);
                },
                () => !cancelled && !signal.aborted
              ),
              fetchAllRows<{ id: string; bounty_amount: unknown }>(
                (cursor) => {
                  let query = supabase
                    .from('tournament_bounties')
                    .select('id, bounty_amount')
                    .eq('tournament_id', tournamentId)
                    .order('id', { ascending: true })
                    .limit(PAGE);
                  if (cursor !== null) query = query.gt('id', cursor);
                  return query.abortSignal(signal);
                },
                () => !cancelled && !signal.aborted
              ),
            ]),
          { signal: controller.signal }
        );
        if (cancelled) return;

        setLedger({
          tournamentId,
          /* A head belongs to a player still in (2026-10-26 audit). Before the
             money a mystery bust pays nothing and leaves its head on the row,
             so counting every row put 162 knocked-out players' heads back
             into "Still Available". */
          liveHeads: live
            .filter((r) => isStillIn({ status: r.status ?? '' } as Parameters<typeof isStillIn>[0]))
            .map((r) => cents(num(r.current_bounty))),
          claimedHeads: claimed.map((r) => cents(num(r.bounty_amount))),
          loaded: true,
          failed: false,
        });
      } catch (e) {
        if (!cancelled) {
          /* THE CATCH USED TO BE UNREACHABLE FOR A QUERY ERROR. A Supabase
             query builder RESOLVES with `{data: null, error}`; it does not
             reject. The old code destructured only `.data`, coalesced null to
             `[]`, set `loaded: true` and reported nothing -- so an RLS denial
             on a funded pool rendered "The Bounty Pool Is Not Funded Yet" as
             fact, with no trace in error reporting. fetchAllRows throws on `error`, so
             this branch now actually runs, and `failed` keeps the panel from
             making that claim. */
          /* A refresh that fails keeps the last ledger that was read: a
             network wobble during a knockout must not swap real figures for
             "Could Not Be Read". Only a first read that fails says so. */
          setLedger((prev) =>
            prev.tournamentId === tournamentId && prev.loaded && !prev.failed
              ? prev
              : { tournamentId, liveHeads: [], claimedHeads: [], loaded: true, failed: true }
          );
          reportError(e, 'RewardsTab.bounty_ledger_load_failed');
        }
      } finally {
        controller.abort();
        if (activeRead === controller) activeRead = null;
        inFlight = false;
        if (!cancelled && requested) {
          requested = false;
          void load();
        }
      }
    };
    const unsubscribe = subscribeTournamentStandings(tournamentId, () => void load());
    void load();
    return () => {
      cancelled = true;
      activeRead?.abort();
      unsubscribe();
    };
  }, [tournamentId, isBountyEvent]);

  /* ── FIELD STATE ──────────────────────────────────────────────────────── */

  const isRunning = String(t.status || '').toUpperCase() === 'RUNNING';
  const isComplete = String(t.status || '').toUpperCase() === 'COMPLETED';
  const isCancelled = String(t.status || '').toUpperCase() === 'CANCELLED';

  const entryCount = entries.length || num(t.current_players);
  const playersRemaining = useMemo(() => {
    const live = entries.filter(isStillIn).length;
    return live > 0 ? live : isRunning ? num(t.current_players) : entryCount;
  }, [entries, isRunning, t.current_players, entryCount]);

  /* ── THE POOL ─────────────────────────────────────────────────────────── */

  /* Rake is excluded from guarantee coverage (owner November 7). */
  const collectedPool = currentFunding
    ? (currentFunding.netCoverage ?? currentFunding.collected)
    : null;
  const guarantee = num(t.guaranteed_prize);
  const hasGuarantee = guarantee > 0;
  /* Places are what the field put into places (Dan, 2026-11-06: the total
     prize pool is the buy-ins net of rake and the bounty pool comes straight
     out of it). A pending overlay is never added here; once the pool is
     finalized the stored places already include whatever the house funded. */
  const effectivePool = effectivePrizePool(
    t.prize_pool,
    t.guaranteed_prize,
    t.bounty_pool,
    t.total_rake,
    t.prize_pool_finalized === true
  );
  /* The house share is H = max(0, guarantee - net), one total: once
     finalized, what was posted; before that, what will be owed if the field
     closes now. Never the guarantee minus the prize half. */
  const overlay = currentFunding
    ? currentFunding.houseRequired !== null
      ? t.prize_pool_finalized === true && currentFunding.housePosted !== null
        ? Math.max(0, currentFunding.housePosted)
        : currentFunding.houseRequired
      : Math.max(
          currentFunding.overlay,
          hasGuarantee ? Math.max(0, guarantee - currentFunding.collected) : 0
        )
    : 0;
  const houseInStoredPool = Math.max(0, overlay - (currentFunding?.houseSupplementPaid ?? 0));
  const guaranteeMet = hasGuarantee && collectedPool !== null && collectedPool >= guarantee;

  const isFinalised = !!t.prize_pool_finalized;

  /* ── THE LADDER OF PLACES ─────────────────────────────────────────────── */

  const parsedPlaces = useMemo(() => resolvePayoutStructure(tournament), [tournament]);
  const bountyOnly = isBountyOnlyPko(tournament as PayoutSubject | null);
  /**
   * WHO FINISHED IN EACH PAID PLACE (Dan 2026-10-24: "WHAT PLAYERS WON WHAT
   * PRIZES UNDER REWARDS").
   *
   * The ladder used to print place, percentage and amount and never the
   * player, even after the event ended: Friday Fight Night PKO (827A1B52)
   * finished with all 276 positions and 35 prizes recorded on
   * tournament_players, and Rewards still read "1st 17.32% 1,741" with no
   * name. A finishing position is written to the player's row when they bust,
   * and the champion's when the event ends, so the names fill in down the
   * ladder as the field plays into the money. A live player has no position
   * and claims no row.
   */
  const finisherByPlace = useMemo(() => {
    const byPlace = new Map<number, TournamentEntry>();
    for (const e of entries) {
      const place = Math.floor(num(e.position));
      if (place > 0 && (isPlayerOut(e) || e.status === 'winner')) byPlace.set(place, e);
    }
    return byPlace;
  }, [entries]);

  // A bounty can be earned while still playing or outside the place ladder.
  // The settled counter also includes PKO champion/residual awards, which a
  // knockout-only ledger would omit. Never count current_bounty as received.
  const bountyOnlyRecipients = useMemo(
    () =>
      entries
        .filter(
          (e) =>
            num(e.bounty_winnings) > 0 &&
            !parsedPlaces?.some((p) => finisherByPlace.get(p.place)?.id === e.id)
        )
        .sort(
          (a, b) =>
            (a.position || Infinity) - (b.position || Infinity) ||
            a.username.localeCompare(b.username)
        ),
    [entries, parsedPlaces, finisherByPlace]
  );
  /* The hero's own row leads the list (Dan 2026-11-08: "WHEN A PLAYER CHECKS
     'REWARDS' IT SHOULD DEFAULT THE HERO TO THE TOP, LIKE IT DOES WHEN YOU CLICK
     'RANKING'"). Order only; nothing it pays changes. */
  const bountyOnlyRows = useMemo(
    () => heroFirst(bountyOnlyRecipients, currentUserId),
    [bountyOnlyRecipients, currentUserId]
  );

  /* A band of places sharing one percentage reads as "4-6" until somebody in
     it finishes; then it opens into its single places so every name sits on
     its own prize. */
  const bands = useMemo(() => {
    if (!parsedPlaces) return [];
    return toBands(parsedPlaces).flatMap((band) => {
      if (band.fromPlace === band.toPlace) return [band];
      let decided = false;
      for (let place = band.fromPlace; place <= band.toPlace; place++) {
        if (finisherByPlace.has(place)) decided = true;
      }
      if (!decided) return [band];
      return Array.from({ length: band.toPlace - band.fromPlace + 1 }, (_, k) => ({
        fromPlace: band.fromPlace + k,
        toPlace: band.fromPlace + k,
        percentage: band.percentage,
      }));
    });
  }, [parsedPlaces, finisherByPlace]);
  const paidPlaces = parsedPlaces ? parsedPlaces.length : 0;
  /* The MTT's paid depth, as the database applies it
     (fn_ca_effective_payout_depth: the stored depth, else the legacy percent). */
  const paidDepth = useMemo(() => {
    const isMtt =
      String(t.tournament_type ?? '').toUpperCase() === 'MTT' &&
      !['spin', 'sng', 'satellite'].includes(String(t.variant ?? '').toLowerCase());
    if (!isMtt) return null;
    const depth = Number(t.payout_depth_percent);
    const legacy = Number(t.payout_percent);
    const value = depth > 0 && depth <= 100 ? depth : legacy > 0 && legacy <= 100 ? legacy : NaN;
    return Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
  }, [t.payout_depth_percent, t.payout_percent, t.tournament_type, t.variant]);

  const awardEvidence = useSatelliteAwards(tournament, entries, providedAwards, currentUserId);
  const awardTypesReady = awardEvidence.ready;

  /**
   * A SATELLITE PAYS SEATS, NOT THE PERCENTAGE LADDER (2026-10-04).
   *
   * `fn_ca_settle_satellite_cohort` never reads `payout_structure`. It awards
   * floor(prize_pool / (target buy-in + target fee)) seats, each worth one
   * target entry, and pays the remainder to the next finisher. This tab priced
   * the stored ladder anyway, so FE93D011 read "1st 63.52% 515, 2nd 36.48%
   * 295" when eight players had been awarded 100 each and a ninth 10.
   *
   * The seat count is NOT computed here: a finished satellite prints what was
   * recorded per player. Once entry closes, the plan the database froze (seats,
   * ticket value and the left over with the place it pays) is read through
   * fn_ca_satellite_award_plan and printed as it is (Dan 2026-12-08: "it doesn't
   * show how many places are paid out after the rebuy period ends"). Before
   * entry closes the plan the CURRENT pool would freeze to is read through
   * fn_ca_satellite_projected_plan and printed as Provisional ("Seats At
   * Current Pool"), with the pool still needed for the next seat; it is
   * re-read on every standings event. Before the event starts (no frozen
   * economics yet) the one figure quoted is `satellite_seats`, the advertised
   * count the settlement refuses to fall short of.
   */
  const satelliteAwards = useMemo(() => {
    if (!isSatellite || !isComplete) return null;
    const paid = entries.filter((e) => Number(e.prize) > 0);
    if (paid.length === 0) return null;
    const seatWinners = paid
      .filter((e) => isRecordedSatelliteQualifier(tournament, e))
      .sort((a, b) => a.username.localeCompare(b.username));
    const seatIds = new Set(seatWinners.map((e) => e.id));
    const finishers = paid
      .filter((e) => !seatIds.has(e.id))
      .sort((a, b) => (a.position || 99999) - (b.position || 99999));
    return { seatWinners, finishers, paidCount: paid.length };
  }, [isSatellite, isComplete, entries, tournament]);
  const advertisedSeats = isSatellite ? Math.floor(num(t.satellite_seats)) : 0;
  /* Entry is open until the pool is finalized; until then the plan is the
     provisional projection of the current pool (2026-12-09). */
  const satelliteEntryOpen = !isFinalised && !isComplete;
  const awardPlanView = useSatelliteAwardPlan(
    tournamentId,
    isSatellite && (isRunning || isFinalised || isComplete) && !isCancelled,
    satelliteEntryOpen
  );
  const awardPlan = awardPlanView.plan;
  const planProvisional = !!awardPlan && awardPlan.provisional;
  /* The left over is its own finishing place only when it sits below the last
     seat; a field smaller than the seats folds it into that seat's award. */
  const leftOverPlace =
    awardPlan && awardPlan.remainderValue > 0 && awardPlan.remainderPosition !== null
      ? awardPlan.remainderPosition
      : null;
  const leftOverIsOwnPlace =
    !!awardPlan && leftOverPlace !== null && leftOverPlace > awardPlan.seats;
  const planSeatBands: [number, number][] = !awardPlan
    ? []
    : leftOverPlace !== null && !leftOverIsOwnPlace
      ? [
          [1, leftOverPlace - 1],
          [leftOverPlace, leftOverPlace],
          [leftOverPlace + 1, awardPlan.seats],
        ]
      : [[1, awardPlan.seats]];
  const planAmountWithUnit = (amount: number) => planMoney(amount) + unitSuffix;

  /**
   * PROVISIONAL means the figures can still move. Two independent reasons, and
   * both matter: an unfinalised pool moves with every late registration and
   * rebuy, and a missing structure means nobody has decided how many places
   * get paid. Neither is presented as settled fact. A satellite has no place
   * ladder to be missing, so only the moving pool applies to it.
   */
  const provisionalReason =
    !parsedPlaces && !isSatellite
      ? 'No Payout Structure Has Been Published For This Event Yet'
      : !isFinalised && !isComplete && !isCancelled
        ? 'Provisional. The Prize Pool Is Still Moving With Entries, Rebuys And Add Ons'
        : null;

  /* ── THE BUBBLE ───────────────────────────────────────────────────────── */

  /* The stone bubble is one place AFTER the deepest paid place. Players still
     to bust before the money is still measured against the final paid place. */
  /**
   * A COUNT AND A PLACE NUMBER ARE NOT THE SAME THING.
   *
   * This was `paidPlaces`, the LENGTH of the parsed ladder. `parsePayoutStructure`
   * de-duplicates and sorts but does not require the places to run contiguously
   * from 1, so a structure paying 1, 2, 3 and 5 has length 4 -- a place that is
   * not paid at all. Three things then went wrong at once on such a structure:
   * the "Money Bubble" tile printed 4th, the highlighted row matched the wrong
   * band or none, and `toTheMoney` counted down to the wrong number.
   *
   * `paidPlaces` is still the right value for "N Paid Places" and for the
   * percentage-of-field figure. The final paid place comes from the deepest
   * structure position, and the stone bubble is exactly one place after it.
   */
  const finalPaidPlace = useMemo(() => lastPaidPlace(parsedPlaces), [parsedPlaces]);
  /* No stone bubble on a satellite: its ladder is not what gets paid. */
  const stoneBubblePlace = !isSatellite && finalPaidPlace > 0 ? finalPaidPlace + 1 : 0;
  const placeLadderPool = effectivePlaceLadderPool(
    t.prize_pool,
    t.guaranteed_prize,
    parsedPlaces,
    entryCount,
    t.bubble_protection === true,
    Math.max(0, num(t.buy_in_amount)),
    isSatellite,
    t.bounty_pool,
    t.total_rake,
    t.prize_pool_finalized === true
  );
  const bubbleProtectionReserve =
    placeLadderPool === null ? 0 : Math.max(0, effectivePool - placeLadderPool);
  /* What the house still adds at close if the field does not close the
     guarantee: the live overlay sentence under the guarantee meter. It is
     never added to a place (Dan, 2026-11-07: no projected payouts). A Free
     Buy's promo chips are already in prize_pool (house_posted); paid events
     post nothing before close, so for them this equals the overlay. */
  const pendingHouse = pendingHouseShare(currentFunding ? { ...currentFunding, overlay } : null);
  /* ONE STORY FOR A FREE BUY (2026-11-06). Its promo chips are house money
     already in the pool, so the house's whole share (house_required) and what
     it still adds at close (house_due) differ: 250 vs 95 on a 250 Free Buy
     holding 155 promo chips. Say both, so the headline and the payout floor
     never look contradictory. Paid events post nothing early and keep the
     single "Overlay" wording. */
  const housePostedNow = currentFunding ? Math.max(0, currentFunding.housePosted ?? 0) : 0;
  const housePostedEarly = !isFinalised && !isComplete && housePostedNow > 0 && overlay > 0;
  const toTheMoney = finalPaidPlace > 0 ? Math.max(0, playersRemaining - finalPaidPlace) : 0;
  const inTheMoney =
    finalPaidPlace > 0 && playersRemaining > 0 && playersRemaining <= finalPaidPlace;
  const onTheBubble = stoneBubblePlace > 0 && playersRemaining === stoneBubblePlace;

  /* ── THE HERO ─────────────────────────────────────────────────────────── */

  const hero = useMemo(
    () => (currentUserId ? entries.find((e) => e.user_id === currentUserId) : undefined),
    [entries, currentUserId]
  );
  const heroStillIn = !!hero && isStillIn(hero);
  const heroFinish = hero?.position && hero.position > 0 ? hero.position : null;

  /**
   * Which line belongs to the hero.
   *
   * Settled once they have a finishing position. While they are still playing
   * the only defensible projection is the place they would take if they busted
   * on the very next hand, which is exactly `playersRemaining` - and it is
   * labelled as that, not as a prediction of where they will finish.
   */
  const heroPlace = heroFinish ?? (heroStillIn && isRunning ? playersRemaining : null);
  const heroBandIndex = useMemo(() => {
    if (!heroPlace) return -1;
    return bands.findIndex((b) => heroPlace >= b.fromPlace && heroPlace <= b.toPlace);
  }, [bands, heroPlace]);

  /* ── THE HERO PIN ─────────────────────────────────────────────────────── */

  /* Live chip rank among the remaining field, by Ranking's own rule, so the
     pinned card here and the one on Ranking print the same place. */
  const heroQualified = !!hero && isRecordedSatelliteQualifier(tournament, hero);
  const heroLiveRank = useMemo(() => {
    if (!hero || !heroStillIn || heroQualified || isComplete) return null;
    const field = entries.filter(
      (e) => isStillIn(e) && !isRecordedSatelliteQualifier(tournament, e)
    );
    return tournamentChipRanks(field).get(hero.user_id) ?? null;
  }, [hero, heroStillIn, heroQualified, isComplete, entries, tournament]);
  const heroSettled = !!hero && (heroFinish !== null || heroQualified);
  /* "If You Bust Now" is the place the Payouts list already marks for the hero,
     priced exactly as that row prices it (first place of the band). */
  const heroBustNowPrize = useMemo(() => {
    /* A satellite does not pay its stored ladder; its line is below. */
    if (isSatellite || heroSettled || !isRunning || heroBandIndex < 0) return 0;
    if (placeLadderPool === null || placeLadderPool <= 0 || !parsedPlaces) return 0;
    return placePrize(placeLadderPool, parsedPlaces, bands[heroBandIndex].fromPlace, unitCents);
  }, [
    isSatellite,
    heroSettled,
    isRunning,
    heroBandIndex,
    placeLadderPool,
    parsedPlaces,
    bands,
    unitCents,
  ]);
  /* IF YOU BUST NOW, ON A SATELLITE (2026-12-09): the place a live player
     busts into is the number of players still in, priced from the FROZEN
     plan: a seat, the left over, or nothing. Never from a projection. */
  const heroSatelliteBustNow =
    isSatellite && !heroSettled && isRunning && heroStillIn
      ? satelliteBustNowLabel(awardPlan, playersRemaining, planAmountWithUnit)
      : null;

  /* ── BOUNTY MONEY ─────────────────────────────────────────────────────── */

  const bounty = useMemo(() => {
    if (!isBountyEvent) return null;

    const perKnockout = Math.max(0, num(t.bounty_amount));
    const fundedPool = Math.max(0, num(t.bounty_pool));
    const fundedPaid = Math.max(0, num(t.bounty_pool_paid));

    const liveTotal = chipCents(ledger.liveHeads.reduce((s, v) => s + v, 0));
    const claimedTotal = chipCents(ledger.claimedHeads.reduce((s, v) => s + v, 0));

    /* The funded columns are money the server maintains inside the same
       transaction that pays a bounty, so they win when they exist. The head
       ledger is the fallback for an event whose pool was never funded as a
       lump (bounty_pool = 0), where the heads themselves ARE the pool. */
    const total = cents(fundedPool > 0 ? fundedPool : claimedTotal + liveTotal);
    const claimed = cents(fundedPool > 0 ? fundedPaid : claimedTotal);
    const available = cents(Math.max(0, total - claimed));
    /* What is LEFT, as a percentage, so the meter empties as heads are pulled.
       It was called `drained`, which is the opposite of what it measures. */
    const rawPct = total > 0 ? (available / total) * 100 : 0;
    const remainingPct = Number.isFinite(rawPct) ? Math.min(100, Math.max(0, rawPct)) : 0;

    /* A "top rungs" ladder, derived by grouping `current_bounty` values, used
       to be built here. It is gone, and so is the advertised
       `mystery_bounty_min` / `mystery_bounty_max` range that sat above it: both
       described the pre-2026-08-25 world in which every head was drawn at
       REGISTRATION. The chest inventory shipped that day, the draw now happens
       once when the mystery phase opens, and `MysteryBountyPanel` renders the
       real ladder off `fn_mystery_bounty_inventory` - tiers, what is left, who
       pulled what. Two ladders on one tab, disagreeing, is worse than either.
       This memo keeps the FUNDED POOL figures, which the panel does not carry
       and which are what Dan asked this tab for. */

    return {
      perKnockout,
      total,
      claimed,
      available,
      remainingPct,
      knockoutsPaid: ledger.claimedHeads.length,
    };
  }, [isBountyEvent, t.bounty_amount, t.bounty_pool, t.bounty_pool_paid, ledger]);

  const bountyKind = isMystery ? 'Mystery Bounty' : isPko ? 'Progressive Knockout' : 'Bounty';

  /* ── THE TOTAL PRIZE POOL: EVERY BUY-IN, REBUY AND ADD-ON ─────────────── */

  /* The bounty half of what the field paid in. Zero on a non-bounty event. */
  const bountyShare = bounty ? Math.max(0, bounty.total) : 0;
  /* Places plus the bounty pool: every buy-in, rebuy and add-on net of rake.
     46 x 40-chip entries (26 / 10 / 4) read 1,656, never 1,656 + overlay. */
  const totalPrizePool = effectivePool + bountyShare;
  const poolFigure =
    normalizeUnitCents(unitCents) === CHIP_UNIT_CENTS
      ? exactChips(totalPrizePool)
      : unitMoney(totalPrizePool);

  const composition = useMemo(() => {
    let rebuyCount = 0;
    let addOnCount = 0;
    for (const e of entries) {
      rebuyCount += Math.max(0, Math.floor(num(e.rebuys)));
      if (num(e.add_ons) > 0) addOnCount += 1;
    }
    const buyInCount = entries.length;

    /* The server's own pricing rule
       (fn_ca_process_tournament_chip_purchase_money_v1): a rebuy costs
       `rebuy_cost` (or the buy-in when unset) and sheds the same fee RATIO as
       the buy-in; an add-on costs `addon_cost` (or the buy-in) and sheds no
       fee at all. What is left of each purchase is what reaches the pool. */
    const buyIn = Math.max(0, num(t.buy_in_amount));
    const fee = Math.max(0, num(t.buy_in_fee));
    const feeRatio = buyIn + fee > 0 ? fee / (buyIn + fee) : 0;
    const rebuyGross = num(t.rebuy_cost) > 0 ? num(t.rebuy_cost) : buyIn + fee;
    const perRebuy = cents(Math.max(0, rebuyGross * (1 - feeRatio)));
    const perAddOn = cents(Math.max(0, num(t.addon_cost) > 0 ? num(t.addon_cost) : buyIn));

    const buyInTotal = cents(buyInCount * buyIn);
    const rebuyTotal = cents(rebuyCount * perRebuy);
    const addOnTotal = cents(addOnCount * perAddOn);
    /* The lines below are priced net of the fee, so they are checked against
       the net figure the guarantee bar shows. `collected` is the gross payment:
       on the Nightly 20K of 2026-11-13 it read 13,755 against lines that sum
       to 12,705, and every amount printed as a dash. */
    const collected = currentFunding
      ? (currentFunding.netCoverage ?? currentFunding.collected)
      : hasGuarantee
        ? null
        : num(t.prize_pool) + bountyShare;
    /* A cent of rounding per purchase is the most the server's fee rounding can
       move it; anything wider means entries this rule did not price (free
       seats, satellite winners) and the amounts are withheld, not guessed. */
    const purchases = buyInCount + rebuyCount + addOnCount;
    const tolerance = Math.max(1, purchases * 0.01);
    const reconciles =
      collected !== null &&
      purchases > 0 &&
      Math.abs(buyInTotal + rebuyTotal + addOnTotal - collected) <= tolerance;

    return {
      buyInCount,
      rebuyCount,
      addOnCount,
      buyIn,
      perRebuy,
      perAddOn,
      buyInTotal,
      rebuyTotal,
      addOnTotal,
      reconciles,
    };
  }, [
    entries,
    t.buy_in_amount,
    t.buy_in_fee,
    t.rebuy_cost,
    t.addon_cost,
    t.prize_pool,
    bountyShare,
    currentFunding,
    hasGuarantee,
  ]);

  const showRebuyLine = composition.rebuyCount > 0;
  const showAddOnLine = composition.addOnCount > 0;
  const showComposition =
    totalPrizePool > 0 && (composition.buyInCount > 0 || showRebuyLine || showAddOnLine);

  /* ═════════════════════════════════════════════════════════════════════════
     RENDER
     ═════════════════════════════════════════════════════════════════════════ */

  const heroPrize = hero ? num(hero.prize) : 0;
  const heroBounties = hero ? num(hero.bounty_winnings) : 0;
  const heroAward = hero
    ? awardEvidence.awardFor(hero.user_id, hero.prize, hero.position)
    : { kind: 'unknown' as const };

  const FundingSection =
    hasGuarantee && !isSatellite && !isFinalised && !isComplete ? 'details' : 'section';
  return (
    <div className="rw">
      {/* ── YOUR RESULT: pinned first, like Ranking (Dan 2026-11-08) ──────── */}
      {hero && (
        <div
          className={`rk-hero rw-hero${
            heroSettled && !heroQualified && heroPrize + heroBounties <= 0 ? ' rk-hero--out' : ''
          }`}
        >
          <div className="rk-hero__head">
            <span className="rk-hero__label">
              {heroSettled ? 'Your Result' : 'Your Current Position'}
            </span>
            <span className="rk-hero__rank">
              {heroQualified
                ? 'Qualified'
                : heroFinish !== null
                  ? ordinal(heroFinish)
                  : heroLiveRank !== null
                    ? ordinal(heroLiveRank)
                    : isRunning || isComplete || isCancelled
                      ? '-'
                      : 'Registered'}
            </span>
          </div>
          <div className={`rk-hero__figures${isBountyEvent ? '' : ' rk-hero__figures--two'}`}>
            <span className="rk-hero__figure">
              <span className="tl-stat__label">
                {!heroSettled && (heroSatelliteBustNow !== null || heroBustNowPrize > 0)
                  ? 'If You Bust Now'
                  : 'Place Prize'}
              </span>
              <span className={heroSatelliteBustNow ? 'tl-num rw-bust-now' : 'tl-num'}>
                {heroSettled
                  ? isSatellite && heroPrize > 0
                    ? satelliteAwardLabel(heroAward, heroPrize, unitMoney, unitSuffix)
                    : unitMoney(heroPrize)
                  : heroSatelliteBustNow !== null
                    ? heroSatelliteBustNow
                    : heroBustNowPrize > 0
                      ? /* printed exactly as the Payouts row it mirrors */ chips(heroBustNowPrize)
                      : '-'}
              </span>
            </span>
            {isBountyEvent && (
              <span className="rk-hero__figure">
                <span className="tl-stat__label">Bounties</span>
                <span className="tl-num">
                  {unitMoney(heroBounties)}
                  {isSatellite && heroSettled ? unitSuffix : ''}
                </span>
              </span>
            )}
            <span className="rk-hero__figure">
              <span className="tl-stat__label">
                {isSatellite && !heroSettled ? 'Paid So Far' : 'Total'}
              </span>
              <span className="tl-num tl-num--accent">
                {unitMoney(cents((heroSettled ? heroPrize : 0) + heroBounties))}
                {isSatellite && heroSettled ? unitSuffix : ''}
              </span>
            </span>
          </div>
        </div>
      )}

      {/* ── YOUR PLAYERS: for an agent, under their own result ──────────── */}
      {myPlayers.ready && (
        <MyPlayersCard
          summary={myPlayers.summary}
          tournamentId={tournament.id}
          onWatchPlayer={onWatchPlayer}
        />
      )}

      {/* ── HEADLINE: the pool, the guarantee, the bubble ─────────────────── */}
      {hasGuarantee && !isSatellite && (
        <section
          className="mtt-rewards-summary"
          data-provisional={!isFinalised && !isComplete && !isCancelled}
        >
          <h3>
            Rewards <small>{isFinalised || isComplete ? 'Final' : 'Provisional'}</small>
          </h3>
          <div className="console-prize">
            <img src={rewardChips} alt="" />
            <div>
              <strong>{chips(guarantee)}</strong>
              <span>Guaranteed</span>
            </div>
          </div>
          <dl className="console-ledger">
            <div>
              <dt>Contributed (Prize Pool)</dt>
              <dd>{collectedPool === null ? '-' : chips(collectedPool)}</dd>
            </div>
            <div>
              <dt>Overlay</dt>
              <dd>{currentFunding ? chips(overlay) : '-'}</dd>
            </div>
            {isBountyEvent && (effectivePool > 0 || bountyShare > 0) && (
              <>
                <div>
                  <dt>Place Prize Pool</dt>
                  <dd>{effectivePool > 0 ? unitMoney(effectivePool) : '--'}</dd>
                </div>
                <div>
                  <dt>{isMystery ? 'Mystery Bounty Pool' : 'Bounty Pool'}</dt>
                  <dd>{bountyShare > 0 ? unitMoney(bountyShare) : '--'}</dd>
                </div>
              </>
            )}
          </dl>
        </section>
      )}
      <FundingSection className="tl-panel rw-head">
        {FundingSection === 'details' && <summary>Prize Funding Details</summary>}
        <div className="tl-section-head">
          <h3>Prizes</h3>
          {isSatellite ? (
            satelliteAwards ? (
              <span className="tl-section-note">
                {chips(satelliteAwards.paidCount)}{' '}
                {satelliteAwards.paidCount === 1 ? 'Player' : 'Players'} Awarded
              </span>
            ) : awardPlan ? (
              <span className="tl-section-note">
                {chips(awardPlan.seats)} {awardPlan.seats === 1 ? 'Seat' : 'Seats'}{' '}
                {planProvisional ? 'At Current Pool' : 'Into The Target Event'}
              </span>
            ) : (
              <span className="tl-section-note">Seats Into The Target Event</span>
            )
          ) : (
            paidPlaces > 0 && (
              <span className="tl-section-note">
                {chips(paidPlaces)} Paid {paidPlaces === 1 ? 'Place' : 'Places'}
              </span>
            )
          )}
        </div>

        <div className="tl-stat-grid">
          <div className="tl-stat tl-stat--feature rw-pool">
            <span className="tl-stat__label">Total Prize Pool</span>
            <span className="tl-stat__value tl-stat__value--accent rw-pool__value">
              {totalPrizePool > 0 ? poolFigure : 'Set By Entries'}
            </span>
            <span className="tl-stat__sub">
              {/* A cancelled event's pool is not "Still Growing". */}
              {isCancelled
                ? 'Event Cancelled'
                : isFinalised || isComplete
                  ? 'Final'
                  : 'Still Growing'}
            </span>
          </div>

          {isBountyEvent && (effectivePool > 0 || bountyShare > 0) && (
            <>
              <div className="tl-stat">
                <span className="tl-stat__label">Place Prize Pool</span>
                <span className="tl-stat__value">
                  {effectivePool > 0 ? unitMoney(effectivePool) : '--'}
                </span>
                <span className="tl-stat__sub">Paid By Finish Place</span>
              </div>
              <div className="tl-stat">
                <span className="tl-stat__label">
                  {isMystery ? 'Mystery Bounty Pool' : 'Bounty Pool'}
                </span>
                <span className="tl-stat__value">
                  {bountyShare > 0 ? unitMoney(bountyShare) : '--'}
                </span>
                <span className="tl-stat__sub">
                  {bounty && bounty.available > 0
                    ? `${unitMoney(bounty.available)} Still Available`
                    : 'Paid For Knockouts'}
                </span>
              </div>
            </>
          )}

          {hasGuarantee && (
            <div className="tl-stat">
              <span className="tl-stat__label">Guaranteed</span>
              <span className="tl-stat__value">{chips(guarantee)}</span>
              <span className={`tl-stat__sub ${guaranteeMet ? 'rw-sub--good' : 'rw-sub--warn'}`}>
                {!currentFunding
                  ? 'Funding Not Available'
                  : guaranteeMet
                    ? 'Covered By Entries'
                    : housePostedEarly
                      ? `${chips(overlay)} House Funded`
                      : `${chips(overlay)} Overlay`}
              </span>
            </div>
          )}

          <div className="tl-stat">
            <span className="tl-stat__label">Entries</span>
            <span className="tl-stat__value">{chips(entryCount)}</span>
            {isRunning && <span className="tl-stat__sub">{chips(playersRemaining)} Left</span>}
          </div>

          {satelliteAwards && satelliteAwards.seatWinners.length > 0 && (
            <div className="tl-stat">
              <span className="tl-stat__label">Qualified Players</span>
              <span className="tl-stat__value">{chips(satelliteAwards.seatWinners.length)}</span>
              <span className="tl-stat__sub">Qualified For The Target Event</span>
            </div>
          )}

          {isSatellite && !satelliteAwards && awardPlan && (
            <>
              <div className="tl-stat" data-provisional={planProvisional}>
                <span className="tl-stat__label">
                  {planProvisional ? 'Seats At Current Pool' : 'Seats Awarded'}
                </span>
                <span className="tl-stat__value">{chips(awardPlan.seats)}</span>
                <span className="tl-stat__sub">
                  {planProvisional
                    ? `Provisional. ${planMoney(awardPlan.ticketValue)} Each`
                    : `${planMoney(awardPlan.ticketValue)} Each, Into The Target Event`}
                </span>
              </div>
              {leftOverPlace !== null && (
                <div className="tl-stat" data-provisional={planProvisional}>
                  <span className="tl-stat__label">Left Over</span>
                  <span className="tl-stat__value">{planMoney(awardPlan.remainderValue)}</span>
                  <span className="tl-stat__sub">
                    {planProvisional ? 'Provisional. ' : ''}
                    {leftOverIsOwnPlace
                      ? `Paid To ${ordinal(leftOverPlace)} Place`
                      : `Added To The ${ordinal(leftOverPlace)} Place Award`}
                  </span>
                </div>
              )}
              {planProvisional && awardPlan.nextSeatGap !== null && (
                <div className="tl-stat" data-provisional="true">
                  <span className="tl-stat__label">Next Seat</span>
                  <span className="tl-stat__value">{planMoney(awardPlan.nextSeatGap)}</span>
                  <span className="tl-stat__sub">More In The Pool Adds Another Seat</span>
                </div>
              )}
            </>
          )}

          {isSatellite && !satelliteAwards && !awardPlan && advertisedSeats > 0 && (
            <div className="tl-stat">
              <span className="tl-stat__label">Seats Advertised</span>
              <span className="tl-stat__value">{chips(advertisedSeats)}</span>
              <span className="tl-stat__sub">Into The Target Event</span>
            </div>
          )}

          {stoneBubblePlace > 0 && (
            <div className="tl-stat">
              <span className="tl-stat__label">Money Bubble</span>
              <span className="tl-stat__value">{ordinal(stoneBubblePlace)}</span>
              <span className="tl-stat__sub">
                {!isRunning
                  ? 'First Place Outside The Money'
                  : inTheMoney
                    ? 'Field Is In The Money'
                    : onTheBubble
                      ? 'One Player To Go'
                      : `${chips(toTheMoney)} To Bust`}
              </span>
            </div>
          )}

          {bubbleProtectionReserve > 0 && (
            <div className="tl-stat">
              <span className="tl-stat__label">Bubble Protection</span>
              <span className="tl-stat__value">{chips(bubbleProtectionReserve)}</span>
              <span className="tl-stat__sub">
                From Prize Pool For {ordinal(stoneBubblePlace)} Place
              </span>
            </div>
          )}
        </div>

        {hasGuarantee && currentFunding && !guaranteeMet && effectivePool > 0 && (
          <div className="rw-gtd">
            <div className="rw-gtd__row">
              {/* A Free Buy's entries are paid with promo tickets, which are
                  house money, not player payments: "0 Of 250" credited read
                  as if nothing was happening. Say who paid what. */}
              <span className="rw-gtd__label">
                {housePostedEarly ? 'Paid By Players' : 'Credited Toward The Guarantee'}
              </span>
              <span className="rw-gtd__figure">
                {chips(collectedPool)} Of {chips(guarantee)}
                {housePostedEarly && ` · ${chips(housePostedNow)} Promo In The Pool`}
              </span>
            </div>
            <div className="tl-meter" aria-hidden="true">
              <div
                className="tl-meter__fill tl-meter__fill--under"
                style={{
                  width: `${
                    guarantee > 0
                      ? Math.min(100, Math.max(0, (num(collectedPool) / guarantee) * 100))
                      : 0
                  }%`,
                }}
              />
            </div>
            <p className="rw-gtd__note">
              {(currentFunding.houseSupplementPaid ?? 0) > 0
                ? `${chips(currentFunding.houseSupplementPaid)} Promo Paid Separately To The Finishers After Completion`
                : isFinalised || isComplete
                  ? `The House Funded ${chips(overlay)} Above Entry Contributions`
                  : housePostedEarly
                    ? `The House Has Already Put In ${chips(housePostedNow)} And Adds ${chips(pendingHouse)} More If The Field Does Not Close It`
                    : `The House Covers The ${chips(overlay)} Overlay If The Field Does Not Close It`}
            </p>
          </div>
        )}

        {showComposition && (
          <div className="rw-mix" aria-label="Where The Prize Pool Comes From">
            <div className="rw-mix__head">Where It Comes From</div>
            <ul className="rw-mix__list">
              <li className="rw-mix__row">
                <span className="rw-mix__label">
                  {chips(composition.buyInCount)}{' '}
                  {composition.buyInCount === 1 ? 'Buy-In' : 'Buy-Ins'}
                  {composition.reconciles && composition.buyIn > 0 && (
                    <span className="rw-mix__each"> × {exactChips(composition.buyIn)}</span>
                  )}
                </span>
                <span className="rw-mix__figure">
                  {composition.reconciles ? exactChips(composition.buyInTotal) : '-'}
                </span>
              </li>
              {showRebuyLine && (
                <li className="rw-mix__row">
                  <span className="rw-mix__label">
                    {chips(composition.rebuyCount)}{' '}
                    {composition.rebuyCount === 1 ? 'Rebuy' : 'Rebuys'}
                    {composition.reconciles && composition.perRebuy > 0 && (
                      <span className="rw-mix__each"> × {exactChips(composition.perRebuy)}</span>
                    )}
                  </span>
                  <span className="rw-mix__figure">
                    {composition.reconciles ? exactChips(composition.rebuyTotal) : '-'}
                  </span>
                </li>
              )}
              {showAddOnLine && (
                <li className="rw-mix__row">
                  <span className="rw-mix__label">
                    {chips(composition.addOnCount)}{' '}
                    {composition.addOnCount === 1 ? 'Add-On' : 'Add-Ons'}
                    {composition.reconciles && composition.perAddOn > 0 && (
                      <span className="rw-mix__each"> × {exactChips(composition.perAddOn)}</span>
                    )}
                  </span>
                  <span className="rw-mix__figure">
                    {composition.reconciles ? exactChips(composition.addOnTotal) : '-'}
                  </span>
                </li>
              )}
              {/* Only once funded: before close the overlay is not in the pool,
                  it is the house's pending share shown beside the guarantee. */}
              {houseInStoredPool > 0 && isFinalised && (
                <li className="rw-mix__row">
                  <span className="rw-mix__label">Club Overlay</span>
                  <span className="rw-mix__figure">{chips(houseInStoredPool)}</span>
                </li>
              )}
            </ul>
            {bountyShare > 0 && (
              <div className="rw-mix__split">
                <span className="rw-mix__part">
                  <span className="rw-mix__part-label">Place Prizes</span>
                  <span className="rw-mix__part-value">{chips(effectivePool)}</span>
                </span>
                <span className="rw-mix__part">
                  <span className="rw-mix__part-label">
                    {isMystery ? 'Mystery Bounty Pool' : 'Bounty Pool'}
                  </span>
                  <span className="rw-mix__part-value">{chips(bountyShare)}</span>
                </span>
              </div>
            )}
          </div>
        )}

        {provisionalReason && <p className="rw-provisional">{provisionalReason}</p>}
      </FundingSection>

      {/* Place prizes and every recorded bounty award. */}
      <section
        className="tl-panel rw-payouts"
        data-projected={!isFinalised && !isComplete && !isCancelled && !isSatellite && !isRunning}
      >
        <div className="tl-section-head">
          <h3>
            {isSatellite
              ? planProvisional && !satelliteAwards
                ? 'Provisional Satellite Awards'
                : 'Satellite Awards'
              : !isFinalised && !isComplete && !isCancelled
                ? 'Provisional Payouts'
                : 'Payouts'}
          </h3>
          {/* ONLY ONCE THE FIELD IS AT LEAST AS BIG AS THE LADDER (2026-10-04
              review pass). The share is paid places over entries, and while an
              event is still filling the ladder is longer than the field: nine
              paid places against two early entries printed "450% Of The Field
              Paid", and against none, "900%". No field can be more than
              entirely paid; until it outgrows the ladder the line says nothing. */}
          {/* THE PAID DEPTH IS A RULE, NOT A RATIO (Dan 2026-10-21): "it should
              100% always display it as 12.5% payout". An MTT pays its stored
              depth of the field; places over entries rounds up a place and
              drifts with every registration, so the line states the depth. */}
          {!isSatellite && effectivePool > 0 && paidPlaces > 0 && paidDepth !== null && (
            <span className="tl-section-note">{paidDepth}% Of The Field Paid</span>
          )}
          {!isSatellite &&
            effectivePool > 0 &&
            paidPlaces > 0 &&
            paidDepth === null &&
            entryCount >= paidPlaces && (
              <span className="tl-section-note">
                {entryCount > 0
                  ? Math.min(100, Math.max(0, Math.round((paidPlaces / entryCount) * 1000) / 10))
                  : 0}
                % Of The Field Paid
              </span>
            )}
        </div>

        {!isSatellite && bands.length > 0 && (
          <div className="payout-column-head">
            <span>Place</span>
            <span>Pool Share</span>
            <span>{isFinalised || isComplete ? 'Payout' : 'Current Payout'}</span>
          </div>
        )}
        {isSatellite && isComplete && satelliteAwards && (
          <p className="tl-empty__hint" role="status">
            {!awardTypesReady
              ? 'Reading Recorded Award Types'
              : awardEvidence.failed ||
                  [...satelliteAwards.seatWinners, ...satelliteAwards.finishers].some(
                    (e) => awardEvidence.awardFor(e.user_id, e.prize, e.position).kind === 'unknown'
                  )
                ? 'Award Details Are Unavailable In This View. Recorded Values Are Shown.'
                : null}
          </p>
        )}
        {isSatellite ? (
          satelliteAwards ? (
            <ul className="tl-list rw-list rw-list--satellite-results">
              {heroFirst(
                [
                  ...satelliteAwards.seatWinners.map((e) => ({ ...e, wonSeat: true })),
                  ...satelliteAwards.finishers.map((e) => ({ ...e, wonSeat: false })),
                ],
                currentUserId
              ).map((e) => {
                const wonSeat = e.wonSeat;
                const isHeroRow = !!currentUserId && e.user_id === currentUserId;
                const award = awardEvidence.awardFor(e.user_id, e.prize, e.position);
                const awardKind = award.kind;
                const isLeftOverRow = awardKind === 'remainder';
                const deliveryRank = {
                  seat: 'Seat',
                  ticket: 'Ticket',
                  cash: 'Win',
                  remainder: 'Win',
                  unknown: 'Win',
                }[awardKind];
                const deliveryBadge = {
                  seat: 'Registered',
                  ticket: 'Ticket Winner',
                  cash: unitSuffix ? 'Diamond Award' : 'Cash Award',
                  remainder: 'Left Over',
                  unknown: 'Qualified',
                }[awardKind];
                return (
                  <li
                    key={e.id}
                    className={['tl-row', 'rw-row', isHeroRow ? 'tl-row--hero' : '']
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <span className="tl-rank rw-rank">
                      {wonSeat ? deliveryRank : ordinal(e.position)}
                    </span>
                    <span className="rw-row__mid">
                      <span className="tl-name">
                        {noteMark(e.user_id)}
                        {e.username}
                      </span>
                      {isLeftOverRow && (
                        <span className="tl-badge rw-tag" data-testid="satellite-left-over-badge">
                          Left Over
                        </span>
                      )}
                      {!isLeftOverRow &&
                        (wonSeat || awardKind === 'seat' || awardKind === 'ticket') && (
                          <span className="tl-badge rw-tag">{deliveryBadge}</span>
                        )}
                      {isHeroRow && (
                        <span className="tl-badge tl-badge--action rw-tag">Your Finish</span>
                      )}
                    </span>
                    <span className="tl-num tl-num--accent rw-prize">
                      {isLeftOverRow
                        ? unitMoney(e.prize) + unitSuffix
                        : satelliteAwardLabel(award, e.prize ?? 0, unitMoney, unitSuffix)}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : awardPlan && !isComplete ? (
            /* The frozen plan, place by place: every seat, then the left over
               on its own line with the place it pays (Dan 2026-12-08). */
            <ul className="tl-list rw-list" data-testid="satellite-award-plan">
              {planSeatBands
                .filter(([first, last]) => first <= last)
                .map(([first, last]) => {
                  const count = last - first + 1;
                  const includesRemainder = first === leftOverPlace && last === leftOverPlace;
                  return (
                    <li
                      key={first}
                      className={[
                        'tl-row',
                        'rw-row',
                        includesRemainder ? 'rw-row--combined-plan' : '',
                        heroFinish !== null && heroFinish >= first && heroFinish <= last
                          ? 'tl-row--hero'
                          : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    >
                      <span className="tl-rank rw-rank">
                        {first === last ? ordinal(first) : `${ordinal(first)} - ${ordinal(last)}`}
                      </span>
                      <span className="rw-row__mid">
                        <span className="tl-name">
                          {includesRemainder
                            ? satelliteSeatAndRemainder(awardPlan, planAmountWithUnit)
                            : `${chips(count)} ${count === 1 ? 'Seat' : 'Seats'} ${planProvisional ? 'At Current Pool' : 'Into The Target Event'}`}
                        </span>
                      </span>
                      <span className="tl-num tl-num--accent rw-prize">
                        {includesRemainder
                          ? `${planAmountWithUnit(awardPlan.ticketValue + awardPlan.remainderValue)} Total`
                          : `${planMoney(awardPlan.ticketValue)} Ticket`}
                      </span>
                    </li>
                  );
                })}
              {leftOverIsOwnPlace && leftOverPlace !== null && (
                <li
                  className={[
                    'tl-row',
                    'rw-row',
                    heroFinish === leftOverPlace ? 'tl-row--hero' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <span className="tl-rank rw-rank">{ordinal(leftOverPlace)}</span>
                  <span className="rw-row__mid">
                    <span className="tl-name">Left Over Prize Pool</span>
                  </span>
                  <span className="tl-num tl-num--accent rw-prize">
                    {planMoney(awardPlan.remainderValue)}
                  </span>
                </li>
              )}
              {planProvisional && (
                <li className="tl-empty__hint rw-plan-note" role="status">
                  {[
                    'Provisional. The Plan Is Fixed When Late Registration And Rebuys Close.',
                    satelliteNextSeatLine(awardPlan, planMoney),
                  ]
                    .filter(Boolean)
                    .join(' ')}
                </li>
              )}
            </ul>
          ) : (
            <div className="tl-empty">
              This Satellite Awards Tickets Into The Target Event
              <span className="tl-empty__hint">
                {isComplete
                  ? 'No Award Was Recorded Per Player For This Event.'
                  : awardPlanView.failed
                    ? 'The Seat Count Could Not Be Read. Reopen Rewards To Try Again.'
                    : advertisedSeats > 0
                      ? `${chips(advertisedSeats)} ${
                          advertisedSeats === 1 ? 'Seat Is' : 'Seats Are'
                        } Advertised. The Final Number Is Set By The Prize Pool When Late Registration And Rebuys Close.`
                      : 'The Number Of Seats Is Set By The Prize Pool When Late Registration And Rebuys Close.'}
              </span>
            </div>
          )
        ) : bands.length === 0 &&
          bountyOnly &&
          tournament?.add_on_available === true &&
          tournament?.prize_pool_finalized !== true ? (
          <div className="tl-empty">
            Prize Pool Builds From Add-Ons
            <span className="tl-empty__hint">
              Entries And Rebuys Fund Knockouts. Add-Ons Fund The Regular Place Prize Pool. Paid
              Places Lock After The Add-On Break.
            </span>
          </div>
        ) : bands.length === 0 && bountyOnly ? (
          <div className="tl-empty">
            0 Places Paid. Bounties Only
            <span className="tl-empty__hint">
              Every Chip Is Paid For Knockouts. Half Of Each Bounty Goes To The Wallet Of The Player
              Who Wins It And Half Onto Their Head. The Event Ends With Two Players Left, And Both
              Keep The Bounty On Their Own Head.
            </span>
          </div>
        ) : bands.length === 0 ? (
          <div className="tl-empty">
            No Payout Structure Yet
            <span className="tl-empty__hint">
              The Places Are Set When The Field Closes. Check Back At The Start.
            </span>
          </div>
        ) : (
          <ul className="tl-list rw-list">
            {bands.map((band, i) => {
              const isPodium = band.fromPlace <= 3 && band.fromPlace === band.toPlace;
              const isLastPaidRow = band.toPlace === finalPaidPlace;
              const isHeroRow = i === heroBandIndex;
              // Priced from the WHOLE structure: the last paid place absorbs the
              // residual so the places sum to the pool, which a single
              // percentage cannot express. A band shares one percentage, so its
              // first place is representative of the band.
              const prize =
                placeLadderPool !== null && placeLadderPool > 0 && parsedPlaces
                  ? placePrize(placeLadderPool, parsedPlaces, band.fromPlace, unitCents)
                  : 0;
              /* The player who took this place, and what they were actually
                 paid. The recorded prize wins over the live pool price: a final
                 table deal or the residual on the last paid place makes them
                 differ, and the player's wallet holds the recorded one. */
              const finisher =
                band.fromPlace === band.toPlace ? finisherByPlace.get(band.fromPlace) : undefined;
              const hasRecordedPrize =
                finisher?.prize != null && Number.isFinite(Number(finisher.prize));
              const recordedPrize = finisher ? num(finisher.prize) : 0;

              return (
                <li
                  key={`${band.fromPlace}-${band.toPlace}`}
                  className={[
                    'tl-row',
                    'rw-row',
                    isPodium ? `rw-row--podium rw-row--p${band.fromPlace}` : '',
                    isHeroRow ? 'tl-row--hero' : '',
                    isLastPaidRow ? 'rw-row--bubble' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <span className={`tl-rank rw-rank ${isPodium ? 'tl-rank--podium' : ''}`}>
                    {bandLabel(band)}
                  </span>

                  <span className="rw-row__mid">
                    {finisher ? (
                      <span className="rw-who">
                        <span className="tl-name rw-who__name">
                          {noteMark(finisher.user_id)}
                          {finisher.username}
                        </span>
                        <span className="rw-pct">
                          {pct(payoutSharePercent(band.percentage, parsedPlaces ?? []))}
                        </span>
                      </span>
                    ) : (
                      <span className="rw-pct">
                        {pct(payoutSharePercent(band.percentage, parsedPlaces ?? []))}
                      </span>
                    )}
                    {isHeroRow && (
                      <span className="tl-badge tl-badge--action rw-tag">
                        {heroFinish ? 'Your Finish' : 'You If You Bust Now'}
                      </span>
                    )}
                    {isLastPaidRow && !isHeroRow && (
                      <span className="tl-badge tl-badge--mute rw-tag">Last Paid Place</span>
                    )}
                  </span>

                  {finisher && isBountyEvent ? (
                    <span className="rw-award" aria-label="Winnings Breakdown">
                      <span className="rw-pct">Place Prize {unitMoney(recordedPrize)}</span>
                      <span className="rw-pct">
                        Bounties {unitMoney(num(finisher.bounty_winnings))}
                      </span>
                      <span className="tl-num tl-num--accent rw-prize">
                        Total {unitMoney(cents(recordedPrize + num(finisher.bounty_winnings)))}
                      </span>
                    </span>
                  ) : (
                    <span className="tl-num tl-num--accent rw-prize">
                      {hasRecordedPrize ? unitMoney(recordedPrize) : prize > 0 ? chips(prize) : '-'}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {isBountyEvent && bountyOnlyRecipients.length > 0 && (
          <>
            <p className="rw-rule">Bounty Winnings Outside The Place Payouts</p>
            <ul className="tl-list rw-list">
              {bountyOnlyRows.map((e) => (
                <li
                  key={e.id}
                  className={`tl-row rw-row ${e.user_id === currentUserId ? 'tl-row--hero' : ''}`}
                >
                  <span className="tl-rank rw-rank">
                    {e.position ? ordinal(e.position) : 'In Play'}
                  </span>
                  <span className="rw-row__mid">
                    <span className="tl-name rw-who__name">
                      {noteMark(e.user_id)}
                      {e.username}
                    </span>
                  </span>
                  <span className="rw-award" aria-label="Winnings Breakdown">
                    <span className="rw-pct">Bounties {unitMoney(e.bounty_winnings)}</span>
                    <span className="tl-num tl-num--accent rw-prize">
                      Total {unitMoney(e.bounty_winnings)}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      {/* ── BOUNTY POOL ──────────────────────────────────────────────────── */}
      {isBountyEvent && bounty && (
        <section className="tl-panel rw-bounty">
          <div className="tl-section-head">
            <h3>{bountyKind} Pool</h3>
            <span className="tl-badge">{isMystery ? 'Mystery' : isPko ? 'PKO' : 'Knockout'}</span>
          </div>

          {bounty.total <= 0 && !ledger.loaded ? (
            <div className="tl-empty" role="status" aria-live="polite">
              Loading The Bounty Pool
            </div>
          ) : bounty.total <= 0 && ledger.failed ? (
            /* A FAILED READ IS NOT AN EMPTY POOL. Without this branch the tab
               told the player their bounty pool was unfunded whenever the query
               was refused. Say what is actually known. */
            <div className="tl-empty" role="alert">
              The Bounty Pool Could Not Be Read
              <span className="tl-empty__hint">
                This Is A Display Problem, Not A Missing Pool. Try Again Shortly.
              </span>
            </div>
          ) : bounty.total <= 0 ? (
            <div className="tl-empty">
              The Bounty Pool Is Not Funded Yet
              <span className="tl-empty__hint">
                Heads Are Set When Players Register. The Pool Fills As The Field Does.
              </span>
            </div>
          ) : (
            <>
              <div className="tl-stat-grid rw-bounty__stats">
                <div className="tl-stat">
                  <span className="tl-stat__label">Total Pool</span>
                  <span className="tl-stat__value">{unitMoney(bounty.total)}</span>
                </div>
                <div className="tl-stat">
                  <span className="tl-stat__label">Claimed</span>
                  <span className="tl-stat__value">{unitMoney(bounty.claimed)}</span>
                  <span className="tl-stat__sub">
                    {chips(bounty.knockoutsPaid)}{' '}
                    {bounty.knockoutsPaid === 1 ? 'Knockout' : 'Knockouts'}
                  </span>
                </div>
                <div className="tl-stat">
                  <span className="tl-stat__label">Still Available</span>
                  <span className="tl-stat__value tl-stat__value--accent">
                    {unitMoney(bounty.available)}
                  </span>
                </div>
                {bounty.perKnockout > 0 && !isMystery && (
                  <div className="tl-stat">
                    <span className="tl-stat__label">Per Knockout</span>
                    <span className="tl-stat__value">{unitMoney(bounty.perKnockout)}</span>
                  </div>
                )}
              </div>

              {/* The meter DRAINS: it shows what is left, not what has gone. */}
              <div className="rw-drain">
                <div className="rw-drain__row">
                  <span className="rw-drain__label">
                    {isMystery ? 'Still Available In The Mystery Pool' : 'Still In The Pool'}
                  </span>
                  <span className="rw-drain__figure">
                    {unitMoney(bounty.available)} Of {unitMoney(bounty.total)}
                  </span>
                </div>
                <div className="tl-meter" aria-hidden="true">
                  <div className="tl-meter__fill" style={{ width: `${bounty.remainingPct}%` }} />
                </div>
              </div>

              {isPko && (
                <p className="rw-rule">
                  Progressive Knockout. Half Of Every Head You Win Is Paid To You In Cash. The Other
                  Half Is Added To Your Own Head, So Every Knockout Makes You Worth More.
                </p>
              )}

              {!isPko && !isMystery && bounty.perKnockout > 0 && (
                <p className="rw-rule">
                  Every Player Carries A Head Worth {unitMoney(bounty.perKnockout)}
                  {unitSuffix}. Knock Them Out And It Is Paid To You Immediately.
                </p>
              )}

              {isMystery && (
                <p className="rw-rule">
                  {/* Chests only (Dan 2026-10-22): an unknown split reads as
                      the older terms, never as chests only. */}
                  {t.mystery_bounty_regular_pool_percent != null &&
                  Number(t.mystery_bounty_regular_pool_percent) === 0
                    ? 'No Bounties Are Paid Before The Money. Once The Tournament Reaches The Money, Every Knockout Picks 1 Of 3 Sealed Chests. '
                    : ''}
                  Every Chest Is Sealed Until It Is Pulled. The Full Ladder, And Who Has Pulled
                  What, Is On The Bounties Tab.
                </p>
              )}
            </>
          )}
        </section>
      )}

      {/* THE MYSTERY LADDER moved to its own Bounties tab (Dan 2026-10-25):
          see BountiesTab. Rewards keeps the pool totals above. */}
    </div>
  );
}
