/**
 * THE SMARTER HUD: THE FORMAT AND VERSUS ADAPTER (2026-12-03, lane ENGINE-INTEGRATE). Pure: no I/O, no clock of its
 * own, no store. It joins the three sources the lanes built separately into the one plate and the one popup:
 *
 *   the lifetime public profile   PlayerHudBuilder.ts (per player and game family; cash and tournaments together)
 *   the format profile rows       PlayerHudFormatProfile.ts (per player, family and format group; raw counts)
 *   the versus rows               PlayerHudVersusProfile.ts (one opponent against one entitled viewer; raw counts)
 *
 * WHAT IT MAY READ. The lifetime profile through PlayerHudBuilder.ts only, and rows of raw counts
 * (PlayerHudCountRow: id, label, opportunities, hits). No input says anything about who the player is: every seat
 * goes through the same code.
 *
 * CASH STAYS AS IT IS. For format 'cash' the plate and the popup are exactly PlayerHudBuilder.ts's.
 *
 * TOURNAMENT, SIT AND GO, SATELLITE AND SPIN TABLES
 * - The plate is VPIP, PFR, 3-Bet and the OPEN-SHOVE rate (id `shove`).
 * - VPIP, PFR, 3-Bet and Fold To 3-Bet are the FORMAT profile's counts SHRUNK TOWARD THE PLAYER'S OWN LIFETIME RATE
 *   (lane ENGINE-FIX, review H2). With format opportunities n and hits h, the player's own lifetime rate L for the
 *   same statistic (PlayerHudBuilder.ts: his lifetime counts shrunk toward the population) and the statistic's
 *   weight k:
 *       rate = (h + k * L) / (n + k)
 *   So a player with 5,000 lifetime hands who has played one tournament hand since the format profile began prints
 *   his lifetime figure nudged by that hand, not the population average; as his tournament sample grows the
 *   tournament figure takes over. With no format evidence (n = 0, or the format profile not loaded) the lifetime
 *   statistic stands as it is. The TONE is still judged against the population prior p0, and `mid` is p0.
 *   THE PRINTED n is the larger of his lifetime opportunities and his format opportunities: every one of the
 *   lifetime opportunities is in the rate (through L), and the format's are among them. NO DOUBLE COUNTING: the
 *   counts are never added together. If his lifetime rate cannot be printed (no population prior and fewer than
 *   PLAYER_HUD_RAW_RATE_MIN_N lifetime opportunities) the format's raw rate is printed under the same floor.
 * - A spin reads the three-handed or the heads-up split of the format profile, whichever matches the number of
 *   players at the table; the caller picks the split when it asks the store for the rows.
 * - The popup gains the group `shortStack`: open shove, call shove, resteal shove and fold the big blind to a raise,
 *   each as its total and once more for every effective-stack band in which the player has had an opportunity. The
 *   group is left out when he has had no short-stack opportunity at all, or the format profile is not loaded.
 * - While the format profile is not loaded the lifetime numbers stand and the open-shove rate prints as unknown
 *   (pct null, n 0): the plate keeps its four places and nothing is invented.
 *
 * VERSUS YOU. The group `versusYou` is made from the versus rows of (viewer, this opponent). The caller passes rows
 * only for an entitled viewer; the group is left out when there are none or the two have played no hand together.
 *
 * ONE SHRINKAGE RULE FOR THE REST. Short-stack and versus rows are raw counts. Where the game family's population
 * has a prior for the SAME event the builder's own rule is applied (buildPlayerHudCountStat: (hits + k * p0) /
 * (n + k), tone against p0). Where it has none (every short-stack row, the two showdown rows and Fold To Your
 * C-Bet, see VERSUS below) the raw rate is printed, and ONLY from PLAYER_HUD_RAW_RATE_MIN_N opportunities up: below
 * that the rate is null and n is still sent, so "Shove 100%" from one hand never prints (review L1).
 */
import type { HudPriors } from '../../engine/opponentHud/OpponentHud.js';
import type { OpponentHudProfile } from '../../engine/opponentHud/OpponentHudProfile.js';
import {
  PLAYER_HUD_RAW_RATE_MIN_N,
  buildPlayerHudCountStat,
  buildPlayerHudGroups,
  buildPlayerHudSeat,
  buildPlayerHudStat,
  buildPlayerHudStatDetail,
  playerHudConfidence,
  playerHudPct,
  playerHudPlateIds,
  playerHudPriorOf,
  playerHudStatSpec,
  playerHudTone,
  type PlayerHudStatDetail,
} from './PlayerHudBuilder.js';
import type {
  PlayerHudFormat,
  PlayerHudGroup,
  PlayerHudSeat,
  PlayerHudStat,
} from './PlayerHudContract.js';
import type { PlayerHudCountRow } from './PlayerHudFormatCounters.js';
import { isPlayerHudFormatOnlyFamily, type PlayerHudFamily } from './PlayerHudFamilies.js';

type Rows = readonly PlayerHudCountRow[] | null | undefined;

/** format row id -> the population prior it is shrunk toward (the lifetime registry's statistic of the same event) */
const BASE_PRIOR: Readonly<Record<string, string>> = Object.freeze({
  vpip: 'pf.vpip',
  pfr: 'pf.pfr',
  threeBet: 'pf.3bet',
  foldTo3Bet: 'pf.f3bet',
});

export const PLAYER_HUD_SHOVE_ID = 'shove';
export const PLAYER_HUD_SHOVE_LABEL = 'Shove';

/** format row id of a short-stack total -> the id the packet prints it under */
const SHORT_ID: Readonly<Record<string, string>> = Object.freeze({
  openShove: PLAYER_HUD_SHOVE_ID,
  callShove: 'callShove',
  restealShove: 'restealShove',
  foldBbToRaise: 'foldBbToRaise',
});
const SHORT_ORDER = ['openShove', 'callShove', 'restealShove', 'foldBbToRaise'] as const;
/** the effective-stack bands of PlayerHudFormatProfile.ts, as the suffix of a packet id */
const BAND_ID: Readonly<Record<string, string>> = Object.freeze({
  b10: 'Under10',
  b15: '10To15',
  b25: '15To25',
  b40: '25To40',
  b40p: '40Plus',
});
const BAND_ORDER = ['b10', 'b15', 'b25', 'b40', 'b40p'] as const;

/**
 * versus row id -> [packet id, the population prior it is shrunk toward (absent: raw rate under the floor)].
 * Fold To Your C-Bet has NO prior (review L8): the population keeps a figure for folding to ANY flop bet (f.fBet),
 * which is a different event with a different rate, and none for folding to a continuation bet.
 */
const VERSUS: readonly (readonly [string, string, string | undefined])[] = [
  ['vs.threeBet', 'vsThreeBet', 'pf.3bet'],
  ['vs.foldTo3Bet', 'vsFoldTo3Bet', 'pf.f3bet'],
  ['vs.cbet', 'vsCbet', 'f.cbet'],
  ['vs.foldToCbet', 'vsFoldToCbet', undefined],
  ['vs.showdownWon', 'vsShowdownWon', undefined],
  ['vs.showdownLost', 'vsShowdownLost', undefined],
];
export const PLAYER_HUD_VERSUS_HANDS_ID = 'vsHands';

const byId = (rows: Rows): Map<string, PlayerHudCountRow> => {
  const out = new Map<string, PlayerHudCountRow>();
  if (Array.isArray(rows))
    for (const r of rows)
      if (r && typeof r.id === 'string' && Number.isFinite(r.n) && Number.isFinite(r.hits))
        out.set(r.id, r);
  return out;
};

/** The four ids of a seat plate, in display order. Cash: the lifetime four of the game family. */
export function playerHudFormatPlateIds(
  lifetimeIds: readonly string[],
  format: PlayerHudFormat
): readonly string[] {
  return format === 'cash' ? lifetimeIds : ['vpip', 'pfr', 'threeBet', PLAYER_HUD_SHOVE_ID];
}

/**
 * A lifetime statistic with the format profile's counts shrunk toward it (see the header). With no format
 * evidence, or for a statistic the format profile does not keep, the lifetime statistic stands.
 */
function towardOwnLifetime(
  lifetime: PlayerHudStatDetail,
  rows: Map<string, PlayerHudCountRow>,
  priors: HudPriors
): PlayerHudStat {
  const priorStat = BASE_PRIOR[lifetime.stat.id];
  const row = priorStat ? rows.get(lifetime.stat.id) : undefined;
  if (!row || !(row.n > 0)) return lifetime.stat;
  const n = Math.max(0, Math.round(row.n));
  const h = Math.min(n, Math.max(0, Math.round(row.hits)));
  const { prior, k } = playerHudPriorOf(priors, priorStat);
  const rate =
    lifetime.rate !== null
      ? (h + k * lifetime.rate) / (n + k)
      : n >= PLAYER_HUD_RAW_RATE_MIN_N
        ? h / n
        : null;
  const sample = Math.max(lifetime.stat.n, n);
  return {
    ...lifetime.stat,
    pct: rate === null ? null : playerHudPct(rate),
    n: sample,
    tone: rate !== null && prior !== null && sample > 0 ? playerHudTone(rate, prior) : null,
    mid: prior === null ? null : playerHudPct(prior),
  };
}

/** One lifetime statistic by id with its exact figures, or null when the profile cannot hold it. */
function lifetimeDetail(
  profile: OpponentHudProfile,
  priors: HudPriors,
  id: string,
  at: number,
  label: 'label' | 'title'
): PlayerHudStatDetail | null {
  const spec = playerHudStatSpec(id);
  return spec ? buildPlayerHudStatDetail(profile, priors, spec, at, label) : null;
}

/** The open-shove rate: a raw rate (the population keeps no prior for it), null below the sample floor. */
function shoveStat(rows: Map<string, PlayerHudCountRow>, label: string): PlayerHudStat {
  const row = rows.get('openShove');
  return buildPlayerHudCountStat(PLAYER_HUD_SHOVE_ID, label, row?.n ?? 0, row?.hits ?? 0, {});
}

/**
 * The seat plate of one player at a table of `format`. `formatRows` are his rows in the table's format group
 * (playerHudFormatCountRows; for a spin, the split that matches the table), or null while they are not loaded.
 */
export function buildPlayerHudFormatSeat(
  profile: OpponentHudProfile,
  priors: HudPriors,
  format: PlayerHudFormat,
  at: number,
  formatRows: Rows,
  /** the viewer's plate choice, already checked against playerHudPlateAllowList (absent: the default plate) */
  plateChoice?: readonly string[] | null
): PlayerHudSeat {
  const seat = buildPlayerHudSeat(profile, priors, format, at);
  if (plateChoice && plateChoice.length > 0)
    return {
      hands: seat.hands,
      confidence: seat.confidence,
      plate: plateChoice.map((id) =>
        chosenLifetimeStat(profile, priors, format, at, byId(formatRows), id)
      ),
    };
  if (format === 'cash') return seat;
  const rows = byId(formatRows);
  const plate: PlayerHudStat[] = [];
  for (const stat of seat.plate) {
    if (plate.length >= 3) break;
    const detail = lifetimeDetail(profile, priors, stat.id, at, 'label');
    plate.push(detail ? towardOwnLifetime(detail, rows, priors) : stat);
  }
  plate.push(shoveStat(rows, PLAYER_HUD_SHOVE_LABEL));
  return { hands: seat.hands, confidence: seat.confidence, plate };
}

/** The popup group `shortStack` from the format rows; null when there is no short-stack opportunity in them. */
export function buildPlayerHudShortStackGroup(formatRows: Rows): PlayerHudGroup | null {
  const rows = byId(formatRows);
  const stats: PlayerHudStat[] = [];
  let seen = 0;
  for (const s of SHORT_ORDER) {
    const total = rows.get(s);
    if (!total) continue;
    seen += Math.max(0, total.n);
    stats.push(buildPlayerHudCountStat(SHORT_ID[s], total.label, total.n, total.hits, {}));
    for (const b of BAND_ORDER) {
      const band = rows.get(`${s}.${b}`);
      if (band && band.n > 0)
        stats.push(
          buildPlayerHudCountStat(`${SHORT_ID[s]}${BAND_ID[b]}`, band.label, band.n, band.hits, {})
        );
    }
  }
  return seen > 0 ? { id: 'shortStack', label: 'Short Stack', stats } : null;
}

/**
 * The popup group `versusYou` from the versus rows of (viewer, this opponent); null when there are none or the two
 * have played no hand together. `Hands Together` is a count, not a rate: its pct is null and its n is the count.
 */
export function buildPlayerHudVersusGroup(
  versusRows: Rows,
  priors: HudPriors
): PlayerHudGroup | null {
  const rows = byId(versusRows);
  const hands = rows.get('vs.hands');
  if (!hands || !(hands.n > 0)) return null;
  const stats: PlayerHudStat[] = [
    {
      id: PLAYER_HUD_VERSUS_HANDS_ID,
      label: hands.label,
      pct: null,
      n: Math.round(hands.n),
      tone: null,
      trend: null,
      mid: null,
    },
  ];
  for (const [rowId, id, prior] of VERSUS) {
    const row = rows.get(rowId);
    if (!row || !(row.n > 0)) continue;
    stats.push(buildPlayerHudCountStat(id, row.label, row.n, row.hits, priors, prior));
  }
  return { id: 'versusYou', label: 'Versus You', stats };
}

/**
 * The popup of one player at a table of `format`: the lifetime groups (Preflop, Postflop, Showdown, Position), with
 * the format profile's VPIP, PFR, 3-Bet and Fold To 3-Bet in the Preflop group and the Short Stack group after it on
 * a tournament, sit and go, satellite or spin table, and Versus You last when `versusRows` has hands together.
 */
export function buildPlayerHudFormatGroups(
  profile: OpponentHudProfile,
  priors: HudPriors,
  format: PlayerHudFormat,
  at: number,
  formatRows: Rows,
  versusRows: Rows
): PlayerHudGroup[] {
  const groups = buildPlayerHudGroups(profile, priors, format, at);
  const out: PlayerHudGroup[] = [];
  if (format === 'cash') out.push(...groups);
  else {
    const rows = byId(formatRows);
    const short = buildPlayerHudShortStackGroup(formatRows);
    let placed = false;
    for (const g of groups) {
      if (g.id !== 'preflop') {
        out.push(g);
        continue;
      }
      out.push({
        ...g,
        stats: g.stats.map((s) => {
          if (!BASE_PRIOR[s.id]) return s;
          const detail = lifetimeDetail(profile, priors, s.id, at, 'title');
          return detail ? towardOwnLifetime(detail, rows, priors) : s;
        }),
      });
      if (short) out.push(short);
      placed = true;
    }
    if (short && !placed) out.unshift(short);
  }
  const versus = buildPlayerHudVersusGroup(versusRows, priors);
  if (versus) out.push(versus);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Lane ENGINE-GAMES (2026-12-03): the format-only families, and the viewer's plate choice
// ---------------------------------------------------------------------------------------------------------------

/**
 * THE FORMAT-ONLY FAMILIES (PlayerHudGames.ts: plo6, plo8, flh, flo8, pineapple, short_deck) have no lifetime
 * profile and no population prior. Their plate and popup are made from the format profile's counts alone:
 *   - every rate is the RAW rate under the builder's minimum-sample rule (buildPlayerHudCountStat with no prior:
 *     null below PLAYER_HUD_RAW_RATE_MIN_N opportunities, n still sent); tone and mid are null;
 *   - `hands` is the format profile's hand count and `confidence` is playerHudConfidence of it;
 *   - the default plate is VPIP, PFR, 3-Bet and, at a cash table, Fold To 3-Bet; at a tournament, sit and go,
 *     satellite or spin table, the open-shove rate (`shove`), as on every other tournament plate;
 *   - the popup is the group Preflop (VPIP, PFR, 3-Bet, Fold To 3-Bet) and, at a tournament table, Short Stack.
 *     No Postflop, Showdown, Position or Versus You group: those are not counted for these games.
 * While the format profile is not loaded every rate is null and hands is 0: nothing is invented.
 */
const FORMAT_ONLY_BASE: readonly (readonly [string, string, string])[] = [
  ['vpip', 'VPIP', 'VPIP'],
  ['pfr', 'PFR', 'PFR'],
  ['threeBet', '3-Bet', '3-Bet'],
  ['foldTo3Bet', 'F3B', 'Fold To 3-Bet'],
];
const SHORT_PLATE_LABEL: Readonly<Record<string, string>> = Object.freeze({
  shove: PLAYER_HUD_SHOVE_LABEL,
  callShove: 'Call Shove',
  restealShove: 'Resteal',
  foldBbToRaise: 'BB Fold',
});
/** packet id of a short-stack total -> its format row id */
const SHORT_ROW: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(Object.entries(SHORT_ID).map(([row, id]) => [id, row]))
);

/** The default plate ids of a format-only family. */
export function playerHudFormatOnlyPlateIds(format: PlayerHudFormat): readonly string[] {
  return format === 'cash'
    ? ['vpip', 'pfr', 'threeBet', 'foldTo3Bet']
    : ['vpip', 'pfr', 'threeBet', PLAYER_HUD_SHOVE_ID];
}

/** One plate statistic of a format-only family from its format rows (raw rate, minimum-sample rule). */
function formatOnlyStat(
  rows: Map<string, PlayerHudCountRow>,
  id: string,
  title: boolean
): PlayerHudStat {
  const base = FORMAT_ONLY_BASE.find(([b]) => b === id);
  if (base) {
    const row = rows.get(id);
    return buildPlayerHudCountStat(id, title ? base[2] : base[1], row?.n ?? 0, row?.hits ?? 0, {});
  }
  const row = rows.get(SHORT_ROW[id] ?? '');
  return buildPlayerHudCountStat(
    id,
    title ? (row?.label ?? SHORT_PLATE_LABEL[id] ?? id) : (SHORT_PLATE_LABEL[id] ?? id),
    row?.n ?? 0,
    row?.hits ?? 0,
    {}
  );
}

/**
 * The seat plate of a format-only family. `formatRows` are his rows in the table's format group (null while not
 * loaded) and `hands` the format profile's hand count (null while not loaded). `plateChoice`, already checked
 * against playerHudPlateAllowList, replaces the default ids.
 */
export function buildPlayerHudFormatOnlySeat(
  format: PlayerHudFormat,
  formatRows: Rows,
  hands: number | null,
  plateChoice?: readonly string[] | null
): PlayerHudSeat {
  const rows = byId(formatRows);
  const ids =
    plateChoice && plateChoice.length > 0 ? plateChoice : playerHudFormatOnlyPlateIds(format);
  const h = hands !== null && Number.isFinite(hands) ? Math.max(0, Math.round(hands)) : 0;
  return {
    hands: h,
    confidence: playerHudConfidence(h),
    plate: ids.map((id) => formatOnlyStat(rows, id, false)),
  };
}

/** The popup groups of a format-only family: Preflop, and Short Stack at a tournament table. */
export function buildPlayerHudFormatOnlyGroups(
  format: PlayerHudFormat,
  formatRows: Rows
): PlayerHudGroup[] {
  const rows = byId(formatRows);
  const out: PlayerHudGroup[] = [
    {
      id: 'preflop',
      label: 'Preflop',
      stats: FORMAT_ONLY_BASE.map(([id]) => formatOnlyStat(rows, id, true)),
    },
  ];
  if (format !== 'cash') {
    const short = buildPlayerHudShortStackGroup(formatRows);
    if (short) out.push(short);
  }
  return out;
}

/**
 * THE PLATE CHOICE (lane ENGINE-GAMES). A viewer may name up to PLAYER_HUD_PLATE_MAX statistics for the seat plates
 * of one /hud/table request (`plate` in the body). Nothing is stored: the choice is the client's, sent with every
 * request, and an absent or empty choice is the default plate. Every id must be on the allow-list of the table's
 * family and format below, with no repeat; anything else is refused whole (400), never trimmed.
 *
 *   plo4, plo5, nlh, cash        vpip pfr threeBet foldTo3Bet fourBet open limp coldCall blindFoldToRaise af
 *                                cbetFlop foldToCbetFlop wtsd wsd
 *   plo4, plo5, nlh, tournament  the cash list plus shove callShove restealShove foldBbToRaise
 *   (sit and go, satellite, spin are tournament formats)
 *   plo6 plo8 flh flo8 pineapple short_deck, cash        vpip pfr threeBet foldTo3Bet
 *   plo6 plo8 flh flo8 pineapple short_deck, tournament  that list plus shove callShove restealShove foldBbToRaise
 *
 * At a tournament table vpip, pfr, threeBet and foldTo3Bet are the format numbers shrunk toward his own lifetime
 * rate, as on the default plate; the short-stack ids are raw rates under the minimum-sample rule; every other id is
 * his lifetime figure.
 */
/**
 * Six since 2026-12-07: the plate picker still sends at most four, and the HUD seat box (owner request, December 7,
 * 2026; shown to the owner's account first) asks for six: VPIP, PFR, 3-Bet, Aggression, Flop C-Bet and Went To
 * Showdown where the game keeps them. A seventh id is still refused whole.
 */
export const PLAYER_HUD_PLATE_MAX = 6;
const LIFETIME_PLATE_IDS = [
  'vpip',
  'pfr',
  'threeBet',
  'foldTo3Bet',
  'fourBet',
  'open',
  'limp',
  'coldCall',
  'blindFoldToRaise',
  'af',
  'cbetFlop',
  'foldToCbetFlop',
  'wtsd',
  'wsd',
] as const;
const SHORT_PLATE_IDS = [
  PLAYER_HUD_SHOVE_ID,
  'callShove',
  'restealShove',
  'foldBbToRaise',
] as const;

/** The ids a plate may hold for this family and format (see above). */
export function playerHudPlateAllowList(
  family: PlayerHudFamily,
  format: PlayerHudFormat
): readonly string[] {
  const base: readonly string[] = isPlayerHudFormatOnlyFamily(family)
    ? FORMAT_ONLY_BASE.map(([id]) => id)
    : LIFETIME_PLATE_IDS;
  return format === 'cash' ? base : [...base, ...SHORT_PLATE_IDS];
}

/** The default plate of a family and format (what an absent choice means). */
export function playerHudDefaultPlateIds(
  family: PlayerHudFamily,
  format: PlayerHudFormat
): readonly string[] {
  if (isPlayerHudFormatOnlyFamily(family)) return playerHudFormatOnlyPlateIds(format);
  return playerHudFormatPlateIds(playerHudPlateIds(family, format), format);
}

export type PlayerHudPlateChoice =
  | { ok: true; ids: readonly string[] | null }
  | { ok: false; error: string };

/** Check a body's `plate` against the allow-list. Absent, null or empty: the default (ids null). */
export function playerHudPlateChoice(
  raw: unknown,
  family: PlayerHudFamily,
  format: PlayerHudFormat
): PlayerHudPlateChoice {
  if (raw === undefined || raw === null) return { ok: true, ids: null };
  if (!Array.isArray(raw)) return { ok: false, error: 'Invalid Plate Choice' };
  if (raw.length === 0) return { ok: true, ids: null };
  if (raw.length > PLAYER_HUD_PLATE_MAX) return { ok: false, error: 'Too Many Plate Statistics' };
  const allowed = playerHudPlateAllowList(family, format);
  const ids: string[] = [];
  for (const x of raw) {
    if (typeof x !== 'string' || !allowed.includes(x) || ids.includes(x))
      return { ok: false, error: 'Invalid Plate Choice' };
    ids.push(x);
  }
  return { ok: true, ids };
}

/** One chosen plate statistic of a lifetime family (see THE PLATE CHOICE). */
function chosenLifetimeStat(
  profile: OpponentHudProfile,
  priors: HudPriors,
  format: PlayerHudFormat,
  at: number,
  rows: Map<string, PlayerHudCountRow>,
  id: string
): PlayerHudStat {
  if (SHORT_ROW[id]) {
    const row = rows.get(SHORT_ROW[id]);
    return buildPlayerHudCountStat(
      id,
      SHORT_PLATE_LABEL[id] ?? id,
      row?.n ?? 0,
      row?.hits ?? 0,
      {}
    );
  }
  const detail = lifetimeDetail(profile, priors, id, at, 'label');
  if (detail) return format === 'cash' ? detail.stat : towardOwnLifetime(detail, rows, priors);
  const spec = playerHudStatSpec(id);
  const stat = spec ? buildPlayerHudStat(profile, priors, spec, at) : null;
  return (
    stat ?? { id, label: spec?.label ?? id, pct: null, n: 0, tone: null, trend: null, mid: null }
  );
}
