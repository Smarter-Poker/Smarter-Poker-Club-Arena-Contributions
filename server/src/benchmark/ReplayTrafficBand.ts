/**
 * THE OPPONENT'S TRAFFIC BAND OF A REPLAYED DECISION (PLO lead-16 worker people-tables, 2026-12-08; adapt-audit
 * design, build 1). Measurement only: the replay writes it on each output line so every grade splits mechanically into
 * "against the dominant player" and "against everyone else"; no decision reads it.
 *
 * A person's band in a game is his rank by contribution to that game's Omaha people fit data (top1, top3 = ranks 2-3,
 * rest), computed by scripts/ops/people-traffic-band-lib.mjs into a band file a grader keeps OUTSIDE the repository
 * (identities never enter the repository). This module reads that file and labels one recorded decision:
 *   - the opponent is the person who made the last wager on the decision's street before it;
 *   - when that wager is a Horse's, or there is none, the people still in the hand (not folded before the decision) are
 *     the opponents and the highest band among them is the decision's band;
 *   - `horse` when no person is left in the hand; `unbanded` when no band file was given (never read as `rest`).
 * Same definition as the scripts library (parity: tests/unit/peopleTrafficBand.test.ts).
 */
export type TrafficBand = 'top1' | 'top3' | 'rest';
export type NodeTrafficBand = TrafficBand | 'horse' | 'unbanded';
export type TrafficBandMaps = Record<string, ReadonlyMap<string, TrafficBand>>;

const RANK: Record<TrafficBand, number> = { top1: 0, top3: 1, rest: 2 };
const WAGERS = new Set(['bet', 'raise', 'all_in']);

/** The band file (scripts/ops/people-traffic-bands.mjs output) as maps per game; throws on any other shape. */
export function trafficBandMapsOf(file: unknown): TrafficBandMaps {
  const f = file as {
    version?: unknown;
    kind?: unknown;
    games?: Record<string, { bands?: Record<string, unknown> }>;
  } | null;
  if (!f || f.version !== 1 || f.kind !== 'omaha-people-traffic-bands' || !f.games)
    throw new Error('not an omaha-people-traffic-bands file (version 1)');
  const out: Record<string, Map<string, TrafficBand>> = {};
  for (const [g, v] of Object.entries(f.games)) {
    const m = new Map<string, TrafficBand>();
    for (const [u, b] of Object.entries(v?.bands ?? {})) {
      if (b !== 'top1' && b !== 'top3')
        throw new Error(`band ${String(b)} of ${g}: only top1 / top3 are listed`);
      m.set(u, b);
    }
    if ([...m.values()].filter((b) => b === 'top1').length > 1) throw new Error(`${g}: two top1`);
    out[g.toLowerCase()] = m;
  }
  return out;
}

/** The opponent band of the decision at `ord` by the seat `deciderSeat` (see the module comment). */
export function decisionTrafficBand(
  maps: TrafficBandMaps | null,
  game: string,
  players: ReadonlyArray<{ seat: number; userId: string; isHorse: boolean }>,
  actions: ReadonlyArray<{ ord: number; seat: number; stage: string; action: string }>,
  ord: number,
  deciderSeat: number
): { band: NodeTrafficBand; people: number } {
  const node = actions.find((a) => a.ord === ord);
  const folded = new Set<number>();
  let wagerSeat: number | null = null;
  for (const a of actions) {
    if (a.ord === ord) break;
    if (a.action === 'fold') folded.add(a.seat);
    if (node && a.stage === node.stage && WAGERS.has(a.action) && a.seat !== deciderSeat)
      wagerSeat = a.seat;
  }
  const live = players.filter((p) => !p.isHorse && !folded.has(p.seat) && p.seat !== deciderSeat);
  if (!maps) return { band: 'unbanded', people: live.length };
  const m = maps[game.toLowerCase()] ?? new Map<string, TrafficBand>();
  const bettor = wagerSeat === null ? undefined : players.find((p) => p.seat === wagerSeat);
  if (bettor && !bettor.isHorse)
    return { band: m.get(bettor.userId) ?? 'rest', people: live.length };
  let best: TrafficBand | null = null;
  for (const p of live) {
    const b = m.get(p.userId) ?? 'rest';
    if (best === null || RANK[b] < RANK[best]) best = b;
  }
  return { band: best ?? 'horse', people: live.length };
}
