// Opponent packets are built from one directed pair of dealt players in one game family and
// format. No aggregate from a player's other tables, viewers, or the population is an input.
import {
  emptyHudProfile,
  extractHandDeltas,
  isHudFamily,
  type HudHandRecord,
  type HudHandDelta,
} from '../../engine/opponentHud/OpponentHudProfile.js';
import { PLAYER_HUD_STAT_SPECS, playerHudConfidence } from './PlayerHudBuilder.js';
import type { PlayerHudFormat, PlayerHudPlayerPacket, PlayerHudSeat } from './PlayerHudContract.js';
import {
  addPlayerHudCountValues,
  emptyPlayerHudCounters,
  PLAYER_HUD_RECENT_IDS,
  playerHudHandKey,
  validPlayerHudCounters,
  type PlayerHudCount,
  type PlayerHudCounters,
} from './PlayerHudFormatCounters.js';
import {
  extractPlayerHudFormatCounts,
  isPlayerHudFormatGroup,
  playerHudFormatCounterKeys,
  playerHudFormatCountRows,
  playerHudFormatGroup,
  PLAYER_HUD_FORMAT_GROUPS,
  type PlayerHudFormatGroup,
  type PlayerHudSpinSize,
} from './PlayerHudFormatProfile.js';
import {
  buildPlayerHudFormatGroups,
  buildPlayerHudFormatSeat,
  buildPlayerHudFormatOnlyGroups,
  buildPlayerHudFormatOnlySeat,
} from './PlayerHudFormatBuilder.js';
import {
  isPlayerHudFamily,
  playerHudPreflopDeltas,
  type PlayerHudFamily,
  type PlayerHudHandRecord,
} from './PlayerHudGames.js';
import {
  extractPlayerHudPositionTodayCounts,
  playerHudPositionCountRows,
  PLAYER_HUD_POSITION_KEYS,
  playerHudChicagoDay,
  PLAYER_HUD_TODAY_STATS,
  PLAYER_HUD_TODAY_LABELS,
} from './PlayerHudPositionToday.js';
import {
  buildPlayerHudPositionRows,
  buildPlayerHudToday,
} from './PlayerHudPositionTodayBuilder.js';
import {
  extractPlayerHudVersusCounts,
  playerHudVersusCountRows,
  PLAYER_HUD_VERSUS_KEYS,
} from './PlayerHudVersusProfile.js';

export interface ObservedIdentity {
  viewer: string;
  opponent: string;
  family: PlayerHudFamily;
  format: PlayerHudFormatGroup;
}
export interface ObservedCounts {
  common: ReadonlyMap<string, PlayerHudCount>;
  direct?: ReadonlyMap<string, PlayerHudCount>;
}
type ObservedReceipt = [id: string, at: number];
export type ObservedProfile = ObservedIdentity &
  PlayerHudCounters & {
    receipts: ObservedReceipt[];
    floor: ObservedReceipt | null;
  };
export const observedKey = (p: ObservedIdentity) =>
  [p.family, p.format, p.viewer, p.opponent].join('|');
export const emptyObservedProfile = (id: ObservedIdentity): ObservedProfile => ({
  ...id,
  ...emptyPlayerHudCounters(),
  receipts: [],
  floor: null,
});

const statKeys = new Set<string>();
const exactKeys = new Set<string>();
for (const { source } of PLAYER_HUD_STAT_SPECS) {
  if (source.kind === 'stat') statKeys.add(source.stat);
  else if (source.kind === 'pool') for (const k of source.stats) statKeys.add(k);
  else for (const k of [...source.opps, ...source.hits]) exactKeys.add(k);
}
const keys = new Set([
  ...[...statKeys].map((k) => 's:' + k),
  ...[...exactKeys].map((k) => 'x:' + k),
  ...PLAYER_HUD_FORMAT_GROUPS.flatMap((g) => playerHudFormatCounterKeys(g).map((k) => 'f:' + k)),
  ...PLAYER_HUD_POSITION_KEYS.map((k) => 'p:' + k),
  ...PLAYER_HUD_VERSUS_KEYS.map((k) => 'v:' + k),
]);

const handUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function validReceipt(x: unknown): x is ObservedReceipt {
  return (
    Array.isArray(x) &&
    x.length === 2 &&
    typeof x[0] === 'string' &&
    handUuid.test(x[0]) &&
    Number.isSafeInteger(x[1]) &&
    x[1] >= 0
  );
}

function receiptOrder(a: ObservedReceipt, b: ObservedReceipt): number {
  return a[1] - b[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
}

function validReceipts(p: Partial<ObservedProfile>): boolean {
  if (
    !Array.isArray(p.receipts) ||
    !Array.isArray(p.ids) ||
    !Number.isSafeInteger(p.hands) ||
    p.receipts.length !== Math.min(p.hands!, PLAYER_HUD_RECENT_IDS) ||
    p.receipts.length !== p.ids.length
  )
    return false;
  if (p.hands! <= PLAYER_HUD_RECENT_IDS !== (p.floor === null)) return false;
  if (p.floor !== null && !validReceipt(p.floor)) return false;
  let prev = p.floor;
  const seen = new Set<string>();
  for (let i = 0; i < p.receipts.length; i++) {
    const r = p.receipts[i];
    if (
      !validReceipt(r) ||
      seen.has(r[0]) ||
      (prev && receiptOrder(prev, r) >= 0) ||
      playerHudHandKey(r[0]) !== p.ids[i]
    )
      return false;
    seen.add(r[0]);
    prev = r;
  }
  return (prev?.[1] ?? -1) === p.wm;
}

/** Accept each canonical committed ID once. Outside the retained receipt window a delayed hand cannot be proved new. */
export function applyObservedCounts(
  p: ObservedProfile,
  id: string,
  at: number,
  counts: ObservedCounts
): boolean {
  const receipt: ObservedReceipt = [id.toLowerCase(), at];
  if (
    !validReceipt(receipt) ||
    (p.floor && receiptOrder(receipt, p.floor) <= 0) ||
    p.receipts.some((r) => r[0] === receipt[0])
  )
    return false;
  let i = p.receipts.length;
  while (i > 0 && receiptOrder(p.receipts[i - 1], receipt) > 0) i--;
  p.receipts.splice(i, 0, receipt);
  p.ids.splice(i, 0, playerHudHandKey(id));
  if (p.receipts.length > PLAYER_HUD_RECENT_IDS) {
    p.floor = p.receipts.shift()!;
    p.ids.shift();
  }
  const isNewDay = p.hands > 0 && !p.c['d:' + playerHudChicagoDay(at) + ':hands'];
  p.wm = Math.max(p.wm, at);
  p.hands++;
  addPlayerHudCountValues(p, counts.common);
  if (counts.direct) addPlayerHudCountValues(p, counts.direct);
  if (isNewDay) compactObservedDay(p);
  return true;
}

export function validObservedProfile(x: unknown): x is ObservedProfile {
  const p = x as Partial<ObservedProfile> | null;
  if (
    !p ||
    typeof p.viewer !== 'string' ||
    !p.viewer ||
    typeof p.opponent !== 'string' ||
    !p.opponent ||
    p.viewer === p.opponent ||
    !isPlayerHudFamily(p.family) ||
    !isPlayerHudFormatGroup(p.format) ||
    !p.c
  )
    return false;
  const allowed = new Set(keys);
  for (const key of Object.keys(p.c))
    if (/^d:\d{4}-\d{2}-\d{2}:(hands|vpip|pfr|threeBet|wtsd)$/.test(key)) allowed.add(key);
  return validPlayerHudCounters(p, allowed) && validReceipts(p);
}

// The daily bucket has a date in its key so late hands and an overlapping save cannot add
// yesterday's counts to today's. Only the latest observed Chicago day's five counters survive.
export function compactObservedDay(p: ObservedProfile): void {
  const keep = 'd:' + playerHudChicagoDay(p.wm) + ':';
  for (const key of Object.keys(p.c))
    if (key.startsWith('d:') && !key.startsWith(keep)) delete p.c[key];
}

export function forEachObservedPair(
  raw: PlayerHudHandRecord,
  group: PlayerHudFormatGroup,
  dealt: ReadonlySet<string>,
  eligible: (user: string) => boolean,
  visit: (id: ObservedIdentity, counts: ObservedCounts) => void,
  precomputed?: {
    deltas: readonly HudHandDelta[];
    counts: ReturnType<typeof extractPlayerHudFormatCounts>;
    splits?: ReturnType<typeof extractPlayerHudPositionTodayCounts>;
    direct: ReturnType<typeof extractPlayerHudVersusCounts>;
  }
): void {
  const seats = raw.seats.filter((s) => dealt.has(s.userId));
  const users = new Set(seats.map((s) => s.userId));
  // Incomplete or ambiguous authoritative roster: this hand cannot establish a sample.
  if (
    users.size < 2 ||
    users.size !== dealt.size ||
    users.size !== seats.length ||
    new Set(seats.map((s) => s.seat)).size !== seats.length
  )
    return;
  const viewers = [...users].filter(eligible);
  if (!viewers.length) return;
  const rec = seats.length === raw.seats.length ? raw : { ...raw, seats };
  const shared = rec === raw ? precomputed : undefined;
  const lifetime = isHudFamily(rec.family) ? (rec as HudHandRecord) : null;
  const deltas = shared
    ? shared.deltas
    : lifetime
      ? extractHandDeltas(lifetime)
      : playerHudPreflopDeltas(rec);
  const format = shared?.counts ?? extractPlayerHudFormatCounts(rec, group, deltas);
  const splits = shared?.splits ?? extractPlayerHudPositionTodayCounts(rec, deltas);
  const day = 'd:' + playerHudChicagoDay(rec.at) + ':';
  const direct = new Map<string, ReadonlyMap<string, PlayerHudCount>>();
  if (lifetime)
    for (const pair of shared?.direct ??
      extractPlayerHudVersusCounts(lifetime, (u) => viewers.includes(u)))
      direct.set(pair.viewer + '|' + pair.opponent, pair.counts);
  for (const d of deltas) {
    if (!users.has(d.user)) continue;
    const common = new Map<string, PlayerHudCount>();
    for (const [k, v] of d.stats) if (statKeys.has(k)) common.set('s:' + k, v);
    for (const [k, v] of d.xc ?? []) if (exactKeys.has(k) && v > 0) common.set('x:' + k, [v, v]);
    for (const [k, v] of format.get(d.user) ?? []) common.set('f:' + k, v);
    for (const [k, v] of splits.position.get(d.user) ?? []) common.set('p:' + k, v);
    common.set(day + 'hands', [1, 1]);
    for (const [k, v] of splits.today.get(d.user) ?? []) common.set(day + k, v);
    for (const viewer of viewers) {
      if (viewer === d.user) continue;
      const pair = direct.get(viewer + '|' + d.user);
      const confrontation = pair?.size ? new Map<string, PlayerHudCount>() : undefined;
      if (pair && confrontation) for (const [k, v] of pair) confrontation.set('v:' + k, v);
      visit(
        { family: rec.family, format: group, viewer, opponent: d.user },
        { common, direct: confrontation }
      );
    }
  }
}

function observedInputs(p: ObservedProfile, size?: PlayerHudSpinSize) {
  const profile = isHudFamily(p.family) ? emptyHudProfile(p.opponent, p.family) : null;
  const formatCounts: Record<string, PlayerHudCount> = {};
  const needsFormat = !profile || p.format !== 'cash';
  // A table fetches all occupied seats on every hand. Read the two data sets a
  // plate can use in one pass, leaving the popup-only counters untouched.
  for (const k in p.c) {
    if (profile && k.startsWith('s:')) profile.life[k.slice(2)] = p.c[k];
    else if (profile && k.startsWith('x:')) profile.xc![k.slice(2)] = p.c[k][0];
    else if (needsFormat && k.startsWith('f:')) formatCounts[k.slice(2)] = p.c[k];
  }
  if (profile) profile.hands = p.hands;
  const rows = needsFormat
    ? playerHudFormatCountRows({ ...p, user: p.opponent, c: formatCounts }, size)
    : [];
  return { profile, rows };
}

// Check identifiers again at the serialization boundary; a wrong cache key must release nothing.
export function observedFor(
  p: ObservedProfile | null | undefined,
  viewer: string,
  opponent: string,
  family: PlayerHudFamily,
  format: PlayerHudFormat
): p is ObservedProfile {
  return (
    !!p &&
    p.viewer === viewer &&
    p.opponent === opponent &&
    p.viewer !== p.opponent &&
    p.family === family &&
    p.format === playerHudFormatGroup(format)
  );
}
export function observedSeat(
  p: ObservedProfile,
  format: PlayerHudFormat,
  at: number,
  choice: readonly string[] | null | undefined,
  size?: PlayerHudSpinSize
): PlayerHudSeat {
  const s = observedInputs(p, size);
  return s.profile
    ? buildPlayerHudFormatSeat(s.profile, {}, format, at, s.rows, choice)
    : buildPlayerHudFormatOnlySeat(format, s.rows, p.hands, choice);
}
export function addObservedDetail(
  packet: PlayerHudPlayerPacket,
  p: ObservedProfile,
  at: number,
  size?: PlayerHudSpinSize
): void {
  packet.hands = p.hands;
  packet.confidence = playerHudConfidence(p.hands);
  if (!p.hands) return;
  const s = observedInputs(p, size);
  const position: Record<string, PlayerHudCount> = {};
  const versus: Record<string, PlayerHudCount> = {};
  for (const k in p.c) {
    if (k.startsWith('p:')) position[k.slice(2)] = p.c[k];
    else if (k.startsWith('v:')) versus[k.slice(2)] = p.c[k];
  }
  packet.groups = s.profile
    ? buildPlayerHudFormatGroups(
        s.profile,
        {},
        packet.format,
        at,
        s.rows,
        playerHudVersusCountRows({ ...p, family: s.profile.family, c: versus })
      )
    : buildPlayerHudFormatOnlyGroups(packet.format, s.rows);
  const pos = buildPlayerHudPositionRows(
    playerHudPositionCountRows({ ...p, user: p.opponent, kind: 'position', c: position })
  );
  if (pos) packet.byPosition = pos;
  const day = playerHudChicagoDay(at);
  const prefix = 'd:' + day + ':';
  const today = buildPlayerHudToday(
    {
      hands: p.c[prefix + 'hands']?.[0] ?? 0,
      rows: PLAYER_HUD_TODAY_STATS.map((id) => {
        const counts = p.c[prefix + id];
        return {
          id,
          label: PLAYER_HUD_TODAY_LABELS[id],
          n: counts?.[0] ?? 0,
          hits: counts?.[1] ?? 0,
        };
      }),
    },
    day
  );
  if (today) packet.today = today;
}
