import { cashActivityScaleAt } from './HorseCashSchedule.js';
/**
 * OPERATION STABLE HAND - the floor planner.
 *
 * Reads a snapshot of the floor, returns the orders to execute. The planner
 * is PURE: same snapshot in, same plan out, no clock and no IO. The fleet
 * manager does the seating; this decides what seating should happen.
 *
 * That split is deliberate. The seating path already exists, is exercised
 * every 30 seconds against real money, and survived three separate incidents
 * to get where it is. Rewriting it to add a shape controller would put all of
 * Sections 5 and 11 inside the one function nobody can test without a
 * database. A planner can be tested exhaustively and executed cautiously.
 */

import {
  occupancyTargetForHost,
  shapeTargets,
  seatsForBucket,
  bucketOf,
  neediestStakeBand,
  stakeBandOf,
  emptyBandSeats,
  yieldDelayMs,
  yieldCount,
  pickYieldVictims,
  SEAT_HOLD_MS,
  planExoticTrim,
  planLimitGames,
  isExotic,
  isLimitGame,
  canonicalExotic,
  seatsPerHorseBand,
  hostSeatCeiling,
  peakCap,
  nightCap,
  isNightWindow,
  STAKE_LADDER,
  NIGHT_MIN_PLAYERS,
  nightTablesNeeded,
  MIDWAY_UNION_ID,
  type ShapeBucket,
  type StakeBand,
  type YieldCandidate,
} from './StableHand.js';

/**
 * The dwell protects a table a person has LEFT, not one a person is playing at:
 * while anyone is seated the ordinary rule (a table with a person keeps at
 * least NIGHT_MIN_PLAYERS) decides, and the dwell starts when the last one goes.
 */
export function humanDepartureDwellApplies(humansSeated: number, withinDwell: boolean): boolean {
  return humansSeated === 0 && withinDwell;
}

export interface TableSnapshot {
  tableId: string;
  hostId: string;
  variant: string;
  sb: number;
  bb: number;
  maxPlayers: number;
  /** Every seated player, horse or human. */
  occupied: number;
  humansSeated: number;
  humansWaiting: number;
  /**
   * When the LONGEST-WAITING human at this table joined the list, in ms.
   *
   * The planner does not read it - a plan is a decision, not a schedule. The
   * executor does: a yield's 2-5 minute delay is measured from the moment the
   * human joined, never from the moment a 30-second cycle first noticed them,
   * or the window Dan specified quietly becomes 2 to 5-and-a-half.
   */
  waitlistOldestJoinedAtMs?: number;
  /** Horses currently in the seats, for yield selection. */
  seatedHorses: YieldCandidate[];
  status: string;
  /**
   * A person played here within the table's own 30-60 minute dwell (Dan
   * 2026-11-11: "a game never breaks right away after a human leaves").
   * Wind-down leaves such a table alone; undefined reads as not in dwell.
   */
  inHumanDwell?: boolean;
  waitlistId?: string;
  /**
   * The must-move game this table belongs to (Operation Table Stakes, R9),
   * or null for a fleet table. A CLUSTER TABLE'S LIFE IS THE
   * CLUSTERCONTROLLER'S: it opens, feeds, breaks, sleeps and reopens Main 1
   * itself (R3). The Stable Hand still shapes WHO sits there - a horse is a
   * player everywhere (10.5) - but it never closes, parks or duplicates one.
   *
   * Found live 2026-09-05 00:10 UTC: the exotic/limit trim marked 25 enabled
   * cluster Main 1s (PLO8, Short Deck, Pineapple, FLH, FLO8 - Dan's ladder of
   * two rungs x three templates is six per variant against this cap of two)
   * `retire_when_empty`. The fleet then refused to seed them, the rotator
   * walked their horses out, the (now deleted) retireSurplusTables closed
   * them, and the controller reopened them on its next tick, forever.
   */
  clusterId?: string | null;
}

/** One enabled cash game on a host: what the host deals, as configured. */
export interface EnabledGame {
  variant: string;
  sb: number;
  bb: number;
}

export interface HostSnapshot {
  hostId: string;
  /** Unique BODIES eligible for this host. Union 584, DSS 416. */
  n: number;
  /** Unique bodies currently seated anywhere on this host. */
  uniqueLive: number;
  tables: TableSnapshot[];
  /**
   * The games the operator has ENABLED on this host (`cash_games.enabled`,
   * not closed), or undefined when that read failed.
   *
   * THE OPEN ORDER NAMES A GAME THE HOST HAS (2026-09-11). Without this the
   * planner reasoned about the platform ladder: `neediestStakeBand` found the
   * `high` band at zero seats on Midway Union - the operator closed every
   * game above 2/5 on 2026-09-04 - and asked for it on every under-curve
   * cycle, and the seeder refused the same 25/50 order 328 times in 90
   * minutes ("switched off by an operator"). An order that can never be
   * filled is not an order. Undefined (unreadable) keeps the old behaviour,
   * which the seeder's own disabled-game check still refuses safely.
   */
  enabledGames?: EnabledGame[];
}

export interface FloorSnapshot {
  cashActivityScale?: number;
  chicagoHour: number;
  chicagoMinute: number;
  hosts: HostSnapshot[];
  killed: boolean;
  /** Active America/Chicago hour designed minimum tables from fn_cash_hourly_table_range. */
  designedMinTables?: number | null;
  /**
   * Hosts whose floor could not be read COMPLETELY, and which are therefore
   * absent from `hosts` rather than present with short numbers.
   *
   * A host that cannot be measured must not be managed. See
   * StableHandSnapshot: on 2026-09-04 the population read returned 0 for both
   * hosts because of an ambiguous PostgREST embed, and n is the denominator of
   * every cap, so a floor of 188 live horses read as 188 over the cap and the
   * plan asked for 170 stands.
   */
  unreadableHosts?: string[];
}

export interface SeatOrder {
  tableId: string;
  hostId: string;
  seats: number;
  reason: 'shape_full' | 'shape_joinable' | 'occupancy_ramp';
}
export interface StandOrder {
  tableId: string;
  horseId: string;
  reason: 'human_yield' | 'shape_adjust' | 'occupancy_wind_down';
  delayMs: number;
  holdSeatMs?: number;
}
export interface OpenOrder {
  hostId: string;
  variant: string;
  band: StakeBand;
  count: number;
  /**
   * The rung to open at, chosen from the host's OWN enabled ladder when the
   * snapshot carried one. Absent when it did not, and the seeder falls back
   * to `stakeForBand` (the platform ladder's top rung of the band).
   */
  stake?: { sb: number; bb: number };
}

export interface FloorPlan {
  seat: SeatOrder[];
  stand: StandOrder[];
  open: OpenOrder[];
  /**
   * Tables to close PERMANENTLY: the exotic and limit excess, which is a
   * standing rule about how many of each game the fleet can support and not a
   * time-of-day one. Executed by marking `settings.retire_when_empty`, which
   * drains the table and closes it once genuinely empty - and which the fleet
   * deliberately never reopens.
   */
  close: string[];
  /**
   * Tables to park for the NIGHT and reopen in the morning. Dan 2026-09-04:
   * "fewer tables, more players at each table. late night shouldn't have any
   * 2-3 handed games."
   *
   * A separate list from `close` because the two have opposite lifetimes, and
   * confusing them is how one quiet night would permanently delete a floor:
   * `retire_when_empty` is checked by ensureAllTablesExist specifically SO
   * THAT a retired table is never reopened. A park must come back at 08:00.
   */
  park: string[];
  alerts: string[];
  metrics: HostMetrics[];
}

export interface HostMetrics {
  hostId: string;
  n: number;
  uniqueLive: number;
  target: number;
  min: number;
  max: number;
  peakCap: number;
  nightCap: number;
  liveSeats: number;
  avgSeatsPerHorse: number;
  full: number;
  oneOpen: number;
  joinable: number;
  targetFull: number;
  targetOneOpen: number;
  targetJoinable: number;
  humansWaiting: number;
  onePlayerTablesListed: number;
}

/**
 * Tables that count toward shape: LIVE cash tables inside the phase clamp.
 *
 * ── WHY THIS IS NOT `status === 'running'` (2026-09-04) ────────────────────
 *
 * It was, and the first live reading of the floor found the consequence.
 * Measured at 03:58, minutes after an hourly engine restart:
 *
 *   Midway Union       80 open tables, 74 of them with players, 362 seats
 *   Deep Stack Society 167 open tables, 128 with players, 350 seats
 *   tables with status 'running'                                          0
 *
 * Every live cash table on the platform read `waiting`. `status` is not a
 * statement about whether a game is being played - HorseFleetManager sets it
 * to 'running' as a SIDE EFFECT once a second player sits, and the hourly
 * maintenance restart leaves the whole floor back at 'waiting'. So for part of
 * every hour the entire shape half of the planner - the buckets, the seat
 * orders, the joinable guarantee, the occupancy wind-down - was reasoning
 * about an EMPTY list and confidently reporting a floor of nothing.
 *
 * CLAUDE.md section 13 rule 3 says the same thing about the other status
 * string: never gate a table on `tables.status`. Occupancy is a fact about
 * SEATS, and seats are what this reads. The snapshot has already excluded
 * closed and tournament tables, so anything reaching here is a real, open,
 * playable cash table whether or not a hand happens to be in progress.
 *
 * Human yield never depended on this - it loops every table on the host - so
 * a waiting player was always served. Everything else was blind.
 */
function shapedTables(h: HostSnapshot): TableSnapshot[] {
  /* THE STAKE FILTER IS GONE (2026-09-05). It read `stakeIsLegalThisPhase`,
     the invented 1/2 clamp, so every 2/5 and above table on the host was
     invisible to the shape half of the planner: its seats counted toward
     nothing, its buckets were never shaped and its humans were served only
     by the yield pass. Occupancy is a fact about SEATS, and a seat at 2/5 is
     a body in a chair exactly as a seat at 0.25/0.50 is. Anything reaching
     here is already a real, open, playable cash table. */
  return h.tables.filter((t) => t.status !== 'closed');
}

/**
 * PURE. The open order for the band furthest below its share on this host,
 * or null when no band the host deals a game in is worth opening.
 *
 * With an enabled ladder in hand, the order names the highest enabled rung of
 * that band (nlh first, the same preference `stakeForBand` has for the top of
 * a band), so `fn_cash_game_ensure` is asked for a game the operator has
 * switched on. Without one it is the old order - band only - and the seeder's
 * own disabled-game check is the last line.
 */
export function openOrderFor(
  host: HostSnapshot,
  running: TableSnapshot[],
  count: number
): OpenOrder | null {
  const bandSeats = emptyBandSeats();
  running.forEach((t) => {
    bandSeats[stakeBandOf(t.bb)] += t.occupied;
  });
  const games = host.enabledGames;
  if (!games) {
    const band = neediestStakeBand(bandSeats);
    return band === null ? null : { hostId: host.hostId, variant: 'nlh', band, count };
  }
  const eligible = new Set<StakeBand>(games.map((g) => stakeBandOf(g.bb)));
  const band = neediestStakeBand(bandSeats, eligible);
  if (band === null) return null;
  const inBand = games.filter((g) => stakeBandOf(g.bb) === band);
  const variant = inBand.some((g) => g.variant.toLowerCase() === 'nlh')
    ? 'nlh'
    : inBand[0].variant.toLowerCase();
  const rung = inBand
    .filter((g) => g.variant.toLowerCase() === variant)
    .sort((a, b) => b.bb - a.bb)[0];
  return { hostId: host.hostId, variant, band, count, stake: { sb: rung.sb, bb: rung.bb } };
}

export function planFloor(snap: FloorSnapshot): FloorPlan {
  const plan: FloorPlan = {
    seat: [],
    stand: [],
    open: [],
    close: [],
    park: [],
    alerts: [],
    metrics: [],
  };

  for (const hostId of snap.unreadableHosts ?? []) {
    plan.alerts.push(`host_unreadable host=${hostId}`);
  }

  for (const host of snap.hosts) {
    const running = shapedTables(host);
    const targets = shapeTargets(running.length);
    const occ = occupancyTargetForHost(
      host.n,
      snap.chicagoHour,
      snap.chicagoMinute,
      snap.cashActivityScale
    );

    const buckets = {
      FULL: [] as TableSnapshot[],
      ONE_OPEN: [] as TableSnapshot[],
      JOINABLE: [] as TableSnapshot[],
      UNDER: [] as TableSnapshot[],
      OVER: [] as TableSnapshot[],
    };
    running.forEach((t) => buckets[bucketOf(t.occupied, t.maxPlayers)].push(t));

    const liveSeats = host.tables.reduce((s, t) => s + t.occupied, 0);
    const humansWaiting = host.tables.reduce((s, t) => s + t.humansWaiting, 0);

    /* ── A ZERO POPULATION IS NOT A SMALL FLEET (2026-09-04) ───────────────
       `n` is the denominator of peakCap, nightCap and the whole occupancy
       curve. At n = 0 every cap is 0, so ANY live horse reads as over the cap
       and the wind-down branch below asks for a stand at every table on the
       host. That is not hypothetical: the first live run of the dashboard
       reported n = 0 for both hosts against a fleet of 1,000, and the plan
       asked for 170 stands.

       The snapshot now leaves an unreadable host out entirely, so this should
       be unreachable. It is here anyway, because the cost of the two being
       wrong at once is the cash floor, and because a caller building its own
       snapshot deserves the same protection. Human yield is deliberately NOT
       gated on it - a yield does not depend on the population and a waiting
       human is not made to wait for a failed read. */
    const populationKnown = host.n > 0;
    if (!populationKnown) {
      plan.alerts.push(`host_population_unknown host=${host.hostId} live=${host.uniqueLive}`);
    }

    /* ── HUMAN YIELD RUNS FIRST, AND RUNS EVEN WHEN KILLED ─────────────
       Section 5.5 and the kill-switch contract both. A kill switch that
       strands a waiting human is not a safety feature, it is a second
       outage. */
    for (const t of host.tables) {
      if (t.humansWaiting <= 0) continue;
      const want = yieldCount(t.humansWaiting);
      const victims = pickYieldVictims(t.seatedHorses, want);
      for (const horseId of victims) {
        plan.stand.push({
          tableId: t.tableId,
          horseId,
          reason: 'human_yield',
          delayMs: yieldDelayMs(horseId, t.tableId, t.waitlistId ?? t.tableId),
          holdSeatMs: SEAT_HOLD_MS,
        });
      }
      if (victims.length > 0 && victims.length > t.humansWaiting + 1) {
        plan.alerts.push(
          `yield_overshoot table=${t.tableId} victims=${victims.length} waiting=${t.humansWaiting}`
        );
      }
    }

    // A one-player table must never be listed as joinable (Section 5.2).
    const onePlayer = running.filter((t) => t.occupied === 1).length;
    if (onePlayer > 0)
      plan.alerts.push(`one_player_table_listed host=${host.hostId} count=${onePlayer}`);

    if (!snap.killed && populationKnown) {
      const roomForMore = host.uniqueLive < occ.max;

      // 1. Fill the FULL bucket to target.
      const needFull = targets.full - buckets.FULL.length;
      if (needFull > 0 && roomForMore) {
        const fillable = [
          ...buckets.ONE_OPEN,
          ...buckets.OVER,
          ...buckets.JOINABLE,
          ...buckets.UNDER,
        ]
          .sort((a, b) => b.occupied - a.occupied)
          .slice(0, needFull);
        fillable.forEach((t) =>
          plan.seat.push({
            tableId: t.tableId,
            hostId: host.hostId,
            seats: t.maxPlayers - t.occupied,
            reason: 'shape_full',
          })
        );
      }

      // A FULL table in its human dwell is not reshaped by either step below.
      // Filtered ONCE, so the ONE_OPEN tables and the JOINABLE offset are the
      // same list (audit 2026-11-14: a per-step filter let ONE_OPEN thin a
      // dwelling table and shifted JOINABLE onto the wrong one).
      const fullOutOfDwell = buckets.FULL.filter((t) => t.inHumanDwell !== true);

      // 2. Convert a FULL table down to ONE_OPEN by standing exactly one horse.
      const needOneOpen = targets.oneOpen - buckets.ONE_OPEN.length;
      if (needOneOpen > 0) {
        fullOutOfDwell.slice(0, needOneOpen).forEach((t) => {
          const victim = pickYieldVictims(t.seatedHorses, 1)[0];
          if (victim) {
            plan.stand.push({
              tableId: t.tableId,
              horseId: victim,
              reason: 'shape_adjust',
              delayMs: 0,
            });
          }
        });
      }

      // 3. Make a JOINABLE table. Prefer CONVERTING when occupancy is near the
      //    cap - opening a new table there would breach it.
      const needJoinable = targets.joinable - buckets.JOINABLE.length;
      if (needJoinable > 0) {
        const nearCap = host.uniqueLive >= occ.target;
        if (nearCap || !roomForMore) {
          fullOutOfDwell
            .slice(
              needOneOpen > 0 ? needOneOpen : 0,
              (needOneOpen > 0 ? needOneOpen : 0) + needJoinable
            )
            .forEach((t) => {
              const j = seatsForBucket('JOINABLE', t.maxPlayers);
              const toStand = Math.max(0, t.occupied - j.max);
              pickYieldVictims(t.seatedHorses, toStand).forEach((horseId, i) =>
                plan.stand.push({
                  tableId: t.tableId,
                  horseId,
                  reason: 'shape_adjust',
                  // Staggered 2-5 min so a table does not empty in one tick.
                  delayMs: yieldDelayMs(horseId, t.tableId, `shape-${i}`),
                })
              );
            });
        } else {
          const order = openOrderFor(host, running, needJoinable);
          if (order) plan.open.push(order);
          else plan.alerts.push(`open_suppressed_no_enabled_game host=${host.hostId}`);
        }
      }

      // 4. Occupancy ramp / wind-down against the curve.
      if (host.uniqueLive < occ.min) {
        /* SECTION 5.3 RULE 6: an add-seat may never push a table OUT of its
           bucket. A ramp that reaches for "any table with a free seat" fills
           the ONE_OPEN tables first - they are the ones with a free seat by
           definition - and quietly destroys the 20% of the floor a human is
           supposed to be able to sit down at. Only tables that are already
           outside a target bucket can absorb a ramp seat; everything else
           needs a NEW table. */
        const short = occ.min - host.uniqueLive;
        const absorbable = [...buckets.UNDER, ...buckets.OVER]
          .filter((t) => t.occupied < t.maxPlayers - 1)
          .slice(0, short);
        absorbable.forEach((t) =>
          plan.seat.push({
            tableId: t.tableId,
            hostId: host.hostId,
            seats: 1,
            reason: 'occupancy_ramp',
          })
        );
        const stillShort = short - absorbable.length;
        if (stillShort > 0 && roomForMore) {
          const order = openOrderFor(host, running, Math.max(1, Math.ceil(stillShort / 6)));
          if (order) plan.open.push(order);
          else plan.alerts.push(`open_suppressed_no_enabled_game host=${host.hostId}`);
        }
      } else if (host.uniqueLive > occ.max) {
        const over = host.uniqueLive - occ.max;
        plan.alerts.push(
          `occupancy_over host=${host.hostId} live=${host.uniqueLive} max=${occ.max} clamped_by=${occ.clampedBy}`
        );
        running
          .slice()
          /* NEVER LEAVE A PERSON SHORT-HANDED TO MEET A NUMBER. The wind-down
             takes from the thinnest tables first, and now that humans count
             toward occupancy it is the tables humans are sitting at that are
             most likely to be thin. A table with a human on it is only
             wound down while it would still be a real game afterwards. */
          .filter(
            (t) =>
              t.inHumanDwell !== true &&
              (t.humansSeated === 0 || t.occupied - 1 >= NIGHT_MIN_PLAYERS)
          )
          .sort((a, b) => a.occupied - b.occupied)
          .slice(0, over)
          .forEach((t) => {
            const victim = pickYieldVictims(t.seatedHorses, 1)[0];
            if (victim)
              plan.stand.push({
                tableId: t.tableId,
                horseId: victim,
                reason: 'occupancy_wind_down',
                delayMs: 0,
              });
          });
      }
    }

    /* 4b. SEATS AGAINST THE CURVE (Dan 2026-11-13). Bodies can be on the
       curve while the room is not: 234 bodies held 823 seats at 11:44 against
       a body cap of 185. A host over its seat ceiling stands horses up from
       the thinnest tables, multi-tabled horses first, so each stand removes a
       chair a player sees without removing a body the curve still wants. The
       executor rate-limits it per host, the seeder will not refill past the
       same ceiling, and a table with a human on it is only thinned while it
       stays a real game. Counted after the stands already planned above. */
    if (!snap.killed && populationKnown) {
      const seatCeiling = hostSeatCeiling(occ.max, snap.chicagoHour, snap.chicagoMinute);
      const hostTableIds = new Set(host.tables.map((t) => t.tableId));
      const planned = plan.stand.filter((o) => hostTableIds.has(o.tableId));
      const seatsOver = liveSeats - planned.length - seatCeiling;
      if (seatsOver > 0) {
        plan.alerts.push(
          `seats_over host=${host.hostId} seats=${liveSeats} ceiling=${seatCeiling} over=${seatsOver}`
        );
        const seatsOf = new Map<string, number>();
        for (const t of host.tables)
          for (const c of t.seatedHorses) seatsOf.set(c.horseId, (seatsOf.get(c.horseId) ?? 0) + 1);
        // One stand per table per cycle, whichever branch planned it.
        const tablesTaken = new Set(planned.map((o) => o.tableId));
        let left = seatsOver;
        for (const t of running
          .filter(
            (t) =>
              t.inHumanDwell !== true &&
              (t.humansSeated === 0 || t.occupied - 1 >= NIGHT_MIN_PLAYERS)
          )
          .sort((a, b) => a.occupied - b.occupied)) {
          if (left <= 0) break;
          if (tablesTaken.has(t.tableId)) continue;
          const free = t.seatedHorses;
          if (free.length === 0) continue;
          const most = Math.max(...free.map((c) => seatsOf.get(c.horseId) ?? 1));
          const victim = pickYieldVictims(
            free.filter((c) => (seatsOf.get(c.horseId) ?? 1) === most),
            1
          )[0];
          if (!victim) continue;
          plan.stand.push({
            tableId: t.tableId,
            horseId: victim,
            reason: 'occupancy_wind_down',
            delayMs: 0,
          });
          tablesTaken.add(t.tableId);
          seatsOf.set(victim, (seatsOf.get(victim) ?? 1) - 1);
          left--;
        }
      }
    }

    // 5. Exotic and limit caps, per variant - FLEET tables only. A cluster
    //    table (a must-move game's Main, feeder or extra Main) is the
    //    ClusterController's: it is never closed here, and while a variant
    //    has a cluster the fleet opens nothing of its own beside it - the
    //    cluster is that variant's supply and opens its own feeders.
    const byVariant = new Map<string, TableSnapshot[]>();
    const clusteredVariants = new Set<string>();
    host.tables.forEach((t) => {
      const key = isLimitGame(t.variant)
        ? t.variant.toLowerCase()
        : (canonicalExotic(t.variant) ?? '');
      if (!key) return;
      if (t.clusterId) {
        clusteredVariants.add(key);
        return;
      }
      if (!byVariant.has(key)) byVariant.set(key, []);
      byVariant.get(key)!.push(t);
    });
    for (const [variant, ts] of byVariant) {
      const rows = ts.map((t) => ({ tableId: t.tableId, variant, bb: t.bb, seated: t.occupied }));
      const p = isLimitGame(variant) ? planLimitGames(rows, host.n) : planExoticTrim(rows, host.n);
      plan.close.push(...p.close);
      if (p.mayOpen > 0 && !snap.killed && !clusteredVariants.has(variant)) {
        plan.open.push({ hostId: host.hostId, variant, band: 'low', count: p.mayOpen });
      }
      /* A LIMIT GAME ABOVE 1/2 IS NOT AN ALERT (owner 2026-11-29): the <= 1/2
         ceiling is the non-limit exotics' and never applies to a limit game. */
      if (!isLimitGame(variant))
        ts.filter((t) => t.bb > 2).forEach((t) =>
          plan.alerts.push(
            `exotic_above_half host=${host.hostId} variant=${variant} table=${t.tableId} bb=${t.bb}`
          )
        );
    }

    /* ── LATE NIGHT: FEWER TABLES, MORE PLAYERS AT EACH ────────────────
       Dan 2026-09-04: "fewer tables, more players at each table. late night
       shouldn't have any 2-3 handed games."

       At 5% of the population there are about sixty seats to place on Midway
       Union overnight. Spread across eighty open tables that is one player a
       table; the head count would be right and the room would look dead. So
       the thin tables are PARKED - drained of horses and closed once empty -
       and the seats concentrate onto the ones that stay.

       PARKED IS NOT CLOSED. It is written to a different settings flag with a
       different lifetime, it is lifted every morning, and nothing here can
       reach `retire_when_empty`. See FloorPlan.park.

       THREE THINGS ARE NEVER PARKED, and each is a way this could go wrong:
         - a table with a HUMAN seated. Parking it stops the seeder refilling
           it, which is how a person ends up alone at a table nobody can join.
         - a table with a human WAITING. They are queuing for that game.
         - the fullest tables the host still NEEDS, whatever their count. The
           wind-down thins tables as it runs, so without a floor the parking
           cascades: every table drops under the minimum, every table is
           parked, and the host has nowhere to seat anybody. The number is
           derived from the cap rather than fixed - 29 bodies at up to 1.3
           seats each is 38 seats and needs seven full rings, not six. */
    if (isNightWindow(snap.chicagoHour)) {
      /* ...and never a cluster table: a must-move game thins itself (its
         controller breaks the newest table when everyone fits in the rest)
         and Main 1 is always open while the game is enabled (R3). */
      const parkable = running
        .filter(
          (t) =>
            t.humansSeated === 0 && t.humansWaiting === 0 && !t.clusterId && t.inHumanDwell !== true
        )
        .sort((a, b) => b.occupied - a.occupied);
      const keepOpen = nightTablesNeeded(occ.max, snap.chicagoHour, snap.designedMinTables);
      const keep = new Set(parkable.slice(0, keepOpen).map((t) => t.tableId));
      let parkedHere = 0;
      for (const t of parkable) {
        if (keep.has(t.tableId)) continue;
        if (t.occupied >= NIGHT_MIN_PLAYERS) continue;
        plan.park.push(t.tableId);
        parkedHere++;
      }
      if (parkedHere > 0) {
        plan.alerts.push(
          `night_parking host=${host.hostId} parking=${parkedHere} of=${running.length}`
        );
      }
    }

    if (populationKnown) {
      if (host.uniqueLive > peakCap(host.n, snap.cashActivityScale))
        plan.alerts.push(`over_peak_cap host=${host.hostId}`);
      if (
        isNightWindow(snap.chicagoHour) &&
        host.uniqueLive > nightCap(host.n, snap.cashActivityScale)
      ) {
        plan.alerts.push(`over_night_cap host=${host.hostId}`);
      }
    }
    const band = seatsPerHorseBand(snap.chicagoHour, snap.chicagoMinute);
    const avg = host.uniqueLive > 0 ? liveSeats / host.uniqueLive : 0;
    if (host.uniqueLive > 0 && (avg < band.min || avg > band.max)) {
      plan.alerts.push(`seats_per_horse_out_of_band host=${host.hostId} avg=${avg.toFixed(2)}`);
    }
    const shapeError =
      Math.abs(buckets.FULL.length - targets.full) +
      Math.abs(buckets.ONE_OPEN.length - targets.oneOpen) +
      Math.abs(buckets.JOINABLE.length - targets.joinable);
    if (shapeError > 10) plan.alerts.push(`shape_error host=${host.hostId} error=${shapeError}`);

    plan.metrics.push({
      hostId: host.hostId,
      n: host.n,
      uniqueLive: host.uniqueLive,
      target: occ.target,
      min: occ.min,
      max: occ.max,
      peakCap: occ.peakCap,
      nightCap: occ.nightCap,
      liveSeats,
      avgSeatsPerHorse: Number(avg.toFixed(2)),
      full: buckets.FULL.length,
      oneOpen: buckets.ONE_OPEN.length,
      joinable: buckets.JOINABLE.length,
      targetFull: targets.full,
      targetOneOpen: targets.oneOpen,
      targetJoinable: targets.joinable,
      humansWaiting,
      onePlayerTablesListed: onePlayer,
    });
  }

  /* A table already being closed for good is never also parked. The two
     flags have opposite lifetimes and writing both to one row is how a
     permanent retirement gets lifted by the morning unpark. */
  if (plan.park.length > 0 && plan.close.length > 0) {
    const closing = new Set(plan.close);
    plan.park = plan.park.filter((id) => !closing.has(id));
  }

  return plan;
}

/** America/Chicago wall clock without pulling in a tz library. */
export function chicagoNow(d: Date = new Date()): {
  hour: number;
  minute: number;
  weekday: number;
  cashActivityScale: number;
} {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
    hour12: false,
  });
  const parts = Object.fromEntries(f.formatToParts(d).map((p) => [p.type, p.value]));
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return {
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    cashActivityScale: cashActivityScaleAt(d.getTime()),
    weekday: Math.max(0, days.indexOf(String(parts.weekday))),
  };
}

/* One host: every horse club is in Midway Union (2026-10-18). */
export const STABLE_HAND_HOSTS = [MIDWAY_UNION_ID];
export type { ShapeBucket };

/* ══════════════════════════════════════════════════════════════════════════
   THE SEEDING SIDE OF THE CURVE

   The planner can stand horses up all it likes; if the fleet manager refills
   the seat thirty seconds later, all that happens is churn - a cash-out and a
   buy-in per horse per cycle, which is both expensive and the single loudest
   tell a floor can have. So the curve has to be visible to the seeder too, and
   this is the whole of what it needs to know.

   IT ONLY EVER REFUSES A NEW BODY. It cannot stand anybody up, it cannot
   shorten a session, and a horse already seated on the host may still open
   another table - that is what makes it a UNIQUE-OCCUPANCY cap rather than a
   seat cap, and it is why multi-tabling is unaffected. Nothing here can empty
   a floor: an unreadable population yields no cap at all, which is exactly
   today's behaviour.
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * The blinds a new table of this band opens at.
 *
 * The HIGHEST rung inside the band, because the alternative - the lowest - puts
 * every new micro table at 0.01/0.02, and a floor whose new games are always
 * its cheapest is not a floor anybody grows into.
 *
 * Since 2026-09-05 the ladder runs to 25/50 and the bands are the canonical
 * four, so the rung a band opens at is: micro 0.25/0.50, low 1/2, mid 2/5,
 * high 25/50. Nothing here can reach above the ladder's top rung, and the
 * open path itself is still the most cautious thing in the fleet - one table
 * per host per cycle, never at the occupancy cap, never at night, and only
 * when the host has no game of that variant at that stake at all.
 */
export function stakeForBand(band: StakeBand): { sb: number; bb: number } | null {
  const inBand = STAKE_LADDER.filter((s) => stakeBandOf(s.bb) === band);
  return inBand.length === 0 ? null : inBand[inBand.length - 1];
}

/**
 * The most unique BODIES each host may carry right now, from the 24-hour
 * curve. A host with no readable population gets no entry, and a caller with
 * no entry applies no cap.
 */
export function stableHandHostCaps(
  eligibleByHost: ReadonlyMap<string, number>,
  now: { hour: number; minute: number; cashActivityScale?: number }
): Map<string, number> {
  const caps = new Map<string, number>();
  for (const [hostId, n] of eligibleByHost) {
    if (!Number.isFinite(n) || n <= 0) continue;
    caps.set(hostId, occupancyTargetForHost(n, now.hour, now.minute, now.cashActivityScale).max);
  }
  return caps;
}

/**
 * The most SEATS each host may carry right now: its body cap times the
 * band's seats-per-horse ceiling (hostSeatCeiling). Keyed like the caps.
 */
export function stableHandHostSeatCeilings(
  caps: ReadonlyMap<string, number>,
  chicagoHour: number,
  minute = 0
): Map<string, number> {
  const out = new Map<string, number>();
  for (const [hostId, cap] of caps) out.set(hostId, hostSeatCeiling(cap, chicagoHour, minute));
  return out;
}

/** Every seat on each host, human and horse alike (a person in a chair is a
 *  player on that floor, exactly as bodiesOnHostFrom counts them). */
export function seatsOnHostFrom(
  seats: ReadonlyArray<{ user_id: string; table_id: string }>,
  hostOfTable: ReadonlyMap<string, string>
): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of seats) {
    const host = hostOfTable.get(s.table_id);
    if (!host) continue;
    out.set(host, (out.get(host) ?? 0) + 1);
  }
  return out;
}

/**
 * May this horse take a NEW seat on this host?
 *
 * Yes when the host has no cap, when the horse is already seated somewhere on
 * that host (it is already counted, so a second table costs nothing), when the
 * host is under its cap, or when a human at that table needs the game rescued.
 * A waiting person outranks the shape of the floor, every time.
 */
export function hostAllowsNewBody(opts: {
  hostId: string;
  horseId: string;
  caps: ReadonlyMap<string, number>;
  bodiesOnHost: ReadonlyMap<string, ReadonlySet<string>>;
  humanNeedsRescue: boolean;
  /** Seats held on each host (seatsOnHostFrom), with the ceilings from
   *  stableHandHostSeatCeilings. A host at its seat ceiling takes no new
   *  seat at all, not even a second table for a body already counted. */
  seatsOnHost?: ReadonlyMap<string, number>;
  seatCeilings?: ReadonlyMap<string, number>;
}): boolean {
  if (opts.humanNeedsRescue) return true;
  const cap = opts.caps.get(opts.hostId);
  if (cap === undefined) return true;
  const ceiling = opts.seatCeilings?.get(opts.hostId);
  if (
    ceiling !== undefined &&
    opts.seatsOnHost &&
    (opts.seatsOnHost.get(opts.hostId) ?? 0) >= ceiling
  )
    return false;
  const live = opts.bodiesOnHost.get(opts.hostId);
  if (live?.has(opts.horseId)) return true;
  return (live?.size ?? 0) < cap;
}

/**
 * EVERY body currently seated on each host - human and horse alike.
 *
 * ── IT COUNTED ONLY HORSES, AND THAT WAS WRONG (Dan, 2026-09-04) ───────────
 *
 * The first version filtered to horses, on the reasoning that the fleet only
 * ever seats horses so a human in the count is a number the cap could never
 * act on. Dan read that back and answered: correct, the fleet never seats
 * humans - so fix the code, not the wording.
 *
 * He is right, and it is a correctness bug rather than a style point. The
 * occupancy curve is a target for HOW BUSY THE FLOOR IS, and his instruction
 * that produced it was "there should not be 89 PEOPLE playing in the middle of
 * the night". A human at a table is a person on that floor. Counting only
 * horses meant the floor overshot the curve by exactly the number of real
 * players on it: a 29-body night cap with twenty humans in the room delivered
 * forty-nine.
 *
 * It is also the better behaviour and the one the fleet exists for. When real
 * people turn up, the room needs FEWER horses, not the same number. Counting
 * every body makes the fleet recede as humans arrive, automatically.
 *
 * The POPULATION the curve is a percentage of (`n`) is still the horse fleet -
 * that is fleet sizing, a different question. Target = 40% of 584 horses at
 * peak; measured against = everyone sitting down.
 *
 * Keyed by host so it can be updated in place as seats are taken during the
 * cycle - a cap read from the position the cycle STARTED with would let one
 * pass seat the whole floor past it.
 */
export function bodiesOnHostFrom(
  seats: ReadonlyArray<{ user_id: string; table_id: string }>,
  hostOfTable: ReadonlyMap<string, string>
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const s of seats) {
    const host = hostOfTable.get(s.table_id);
    if (!host) continue;
    if (!out.has(host)) out.set(host, new Set());
    out.get(host)!.add(s.user_id);
  }
  return out;
}
