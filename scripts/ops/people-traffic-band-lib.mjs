/**
 * THE OPPONENT'S TRAFFIC BAND (PLO lead-16 worker people-tables, 2026-12-08; adapt-audit design, build 1).
 *
 * WHY. Every live Omaha people table was fitted by pooling hands over a population in which one person supplied most of
 * them (PLO5: the top person is 60-77% of every cell). A grade that pools the changed decisions the same way answers
 * "is it good against him", not "is it good against people". Every grade must split mechanically into "against the
 * dominant player" and "against everyone else", without anyone naming a player.
 *
 * WHAT. A person's TRAFFIC BAND in one game is his rank by contribution to that game's Omaha people fit data:
 *   top1  the person who contributed the most;
 *   top3  the second and third;
 *   rest  everyone else (including a person who contributed nothing in the window).
 * Two more labels exist for a decision or a hand that faces no banded person: `horse` (no person in the hand, or none
 * left in it) and `unbanded` (no band file was supplied, so the split cannot be read: never counted as `rest`).
 * A contribution is one observation a people table is fitted from: a person's FIRST wager on a postflop street (bet,
 * raise or all-in when no one wagered before him on that street: the facing-bet tables) and a person's first answer to
 * a first wager on a postflop street (the fold, multiway-fold and raise-fold tables).
 *
 * Measurement only. Nothing in the engine reads a band; identities live only in memory and in the band file a grader
 * writes OUTSIDE the repository (people-traffic-bands.mjs refuses a path inside it). Pure functions; deterministic.
 * The band of a REPLAYED decision is server/src/benchmark/ReplayTrafficBand.ts (same definition; parity in
 * tests/unit/peopleTrafficBand.test.ts).
 */
export const TRAFFIC_BANDS = Object.freeze(['top1', 'top3', 'rest']);
export const NODE_BANDS = Object.freeze(['top1', 'top3', 'rest', 'horse', 'unbanded']);
const RANK = { top1: 0, top3: 1, rest: 2 };
export const OMAHA_BAND_GAMES = Object.freeze(['plo4', 'plo5']);
const POSTFLOP = new Set(['flop', 'turn', 'river']);
const WAGERS = new Set(['bet', 'raise', 'all_in']);
const ANSWERS = new Set(['fold', 'call', 'raise', 'all_in']);

/**
 * Bands of one game from each person's contribution count: Map<person, number> (or [person, n] pairs). Ties broken by
 * the person key (deterministic). Returns { bands: Map<person, band>, total, top1Share, top3Share, people }.
 */
export function trafficBandsOf(counts) {
  const xs = [...(counts instanceof Map ? counts.entries() : counts)]
    .filter(([, n]) => Number.isFinite(n) && n > 0)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const total = xs.reduce((s, [, n]) => s + n, 0);
  const bands = new Map();
  xs.forEach(([p], i) => bands.set(p, i === 0 ? 'top1' : i < 3 ? 'top3' : 'rest'));
  const share = (k) => (total > 0 ? xs.slice(0, k).reduce((s, [, n]) => s + n, 0) / total : 0);
  return { bands, total, top1Share: share(1), top3Share: share(3), people: xs.length };
}

/** The band of a person in one game's band map (Map or plain object); `rest` when he is not in it. */
export function bandOfPerson(gameBands, person) {
  if (!gameBands) return 'unbanded';
  const b = gameBands instanceof Map ? gameBands.get(person) : gameBands[person];
  return b === 'top1' || b === 'top3' ? b : 'rest';
}

/** The highest band among people (top1 before top3 before rest); `horse` for none; `unbanded` without a map. */
export function bandOfPeople(gameBands, people) {
  if (!gameBands) return 'unbanded';
  let best = null;
  for (const p of people) {
    const b = bandOfPerson(gameBands, p);
    if (best === null || RANK[b] < RANK[best]) best = b;
  }
  return best ?? 'horse';
}

/**
 * Each person's contributions in one people-export hand (the format of omaha-facing-bet-people-prior-export.sql and
 * the replay's --betread days: { gv, players: [{ seat, userId, isHorse }], actions: [{ seat, stage, action, origin }] }).
 * Returns Map<userId, number>; empty for a game outside OMAHA_BAND_GAMES. A seat is a person when its player row says
 * isHorse false and the action's origin is not a Horse policy.
 */
export function contributionsOfHand(h) {
  const out = new Map();
  if (!h || !OMAHA_BAND_GAMES.includes(String(h.gv).toLowerCase())) return out;
  const bySeat = new Map((h.players ?? []).map((p) => [p.seat, p]));
  const personAt = (a) => {
    const p = bySeat.get(a.seat);
    return p && p.isHorse === false && a.origin !== 'horse_policy' ? p.userId : null;
  };
  const add = (u) => out.set(u, (out.get(u) ?? 0) + 1);
  let street = null;
  let wagerer = null;
  let answered = new Set();
  for (const a of h.actions ?? []) {
    if (a.stage !== street) {
      street = a.stage;
      wagerer = null;
      answered = new Set();
    }
    if (!POSTFLOP.has(street) || a.dead === true || a.origin === 'forced') continue;
    const u = personAt(a);
    if (wagerer === null) {
      if (WAGERS.has(a.action)) {
        wagerer = a.seat;
        if (u) add(u);
      }
      continue;
    }
    if (a.seat === wagerer || answered.has(a.seat)) continue;
    answered.add(a.seat);
    if (u && ANSWERS.has(a.action)) add(u);
  }
  return out;
}

/**
 * Band file of a window of people-export hands: { version: 1, kind: 'omaha-people-traffic-bands', from, to, unit,
 * games: { plo4: { top1Share, top3Share, people, total, bands: { userId: band } } } }. Only people in top1 / top3 are
 * listed (everyone else is `rest` by definition).
 */
export function bandsFileOf(hands, { from, to } = {}) {
  const per = new Map(OMAHA_BAND_GAMES.map((g) => [g, new Map()]));
  for (const h of hands) {
    const g = String(h?.gv ?? '').toLowerCase();
    if (!per.has(g)) continue;
    const m = per.get(g);
    for (const [u, n] of contributionsOfHand(h)) m.set(u, (m.get(u) ?? 0) + n);
  }
  const r4 = (x) => Math.round(x * 1e4) / 1e4;
  const games = {};
  for (const [g, m] of per) {
    const t = trafficBandsOf(m);
    games[g] = {
      top1Share: r4(t.top1Share),
      top3Share: r4(t.top3Share),
      people: t.people,
      total: t.total,
      bands: Object.fromEntries([...t.bands].filter(([, b]) => b !== 'rest')),
    };
  }
  return {
    version: 1,
    kind: 'omaha-people-traffic-bands',
    from: from ?? null,
    to: to ?? null,
    unit: 'postflop first wagers and first answers to a first wager, by people (Omaha people fit data)',
    games,
  };
}

/** A band file read back: { gameLowercase: Map<userId, band> }; throws on anything but the format above. */
export function bandMapsOf(file) {
  if (!file || file.version !== 1 || file.kind !== 'omaha-people-traffic-bands' || !file.games)
    throw new Error('not an omaha-people-traffic-bands file (version 1)');
  const out = {};
  for (const [g, v] of Object.entries(file.games)) {
    const m = new Map();
    for (const [u, b] of Object.entries(v?.bands ?? {})) {
      if (b !== 'top1' && b !== 'top3')
        throw new Error(`band ${b} of ${g}: only top1 / top3 are listed`);
      m.set(u, b);
    }
    if ([...m.values()].filter((b) => b === 'top1').length > 1) throw new Error(`${g}: two top1`);
    out[g.toLowerCase()] = m;
  }
  return out;
}
