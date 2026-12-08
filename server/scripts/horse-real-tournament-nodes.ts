/**
 * REAL TOURNAMENT DECISION NODES FOR THE HORSE FLAG-OFF CHECK (2026-12-08, PLO lead-16 worker pko-bounty).
 *
 * Turns recorded Horse decisions of real tournaments into replayable `HorseLogic.decide` states
 * (`states-journal_<name>.ndjson` rows of scripts/ops/horse-decision-crossbuild-replay.mjs). It exists because the
 * generated state set has no bounty event, no rebuy or add-on period, no satellite, no sit and go and no spin, so a
 * change that only acts there (#12873, IcmModel.bountyChipEquivalence) showed "0 differences"
 * (docs/horse-root-causes.d/an-ungated-pko-bounty-change-passed-the-flag-off-check.md).
 *
 * Inputs (both read-only extracts, one JSON object per line; nothing here opens a database):
 *   --hands <file>        hand rows: handId, tournamentId, variant, hasHuman, players [{seat,userId,stack,isHorse}],
 *                         horseHoleCards, actions (preflop; a Horse decision carries the recorded `publicNode`)
 *   --tournaments <file>  per tournament: `t` (the tournaments row), `receipts` (entry / rebuy / addon with the pool
 *                         totals after each), `kos` (knockouts with the head taken), `players`
 * Output: --out <states-journal_<name>.ndjson>, plus a summary on stdout.
 *
 * What a row carries and where it comes from (input fidelity, docs/HORSE-DECISION-CHANGE-EVIDENCE.md row 2):
 *   - the table: seats, stacks, bets, pot, legal actions, blinds, the action history and the recorded tournament
 *     stage, exactly as HorseComplaintReplay.stateAt rebuilds them from the recorded public node;
 *   - the money: prize pool and bounty pool after the last purchase before the decision, chips in play (purchases
 *     times their chips), every live head (rebuilt from the knockout record; `headMismatch` counts knockouts whose
 *     recorded head differs from the rebuilt one), run through the production derivation
 *     TournamentBrainContext.deriveContext;
 *   - the field's stacks away from the table: each live player's last recorded stack, scaled so the field sums to
 *     the chips in play. This is an approximation; the table's own stacks are exact.
 *   NOT carried: opponent memory, the worker runtime, the level clock within the level, per-player rebuy wallets.
 *
 * `--cards real` keeps the deciding Horse's own recorded cards (a lane's private measurement; never commit that
 * output). `--cards synthetic` (the default, for a committed fixture) deals the hero a seeded hand instead, drops
 * every id (seats are p<seat>, the key is a hash) and keeps public state only.
 */
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import {
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from '../src/engine/HorseComplaintReplay.js';
import { buildTournamentMState } from '../src/engine/HorseTournamentPreflop.js';
import { deriveContext } from '../src/services/TournamentBrainContext.js';
import type { Card } from '../src/types.js';

interface Args {
  hands: string;
  tournaments: string;
  out: string;
  group: string;
  cards: 'real' | 'synthetic';
  perTournament: number;
  facingOnly: boolean;
  meta: boolean;
  ownCards: string | null;
}
function parseArgs(argv: string[]): Args {
  const a: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) throw new Error(`unexpected argument ${k}`);
    const v = argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
    a[k.slice(2)] = v;
  }
  for (const need of ['hands', 'tournaments', 'out', 'group'])
    if (!a[need]) throw new Error(`--${need} is required`);
  if (!a.group.startsWith('journal_')) throw new Error('--group must start with journal_');
  return {
    hands: a.hands,
    tournaments: a.tournaments,
    out: a.out,
    group: a.group,
    cards: a.cards === 'real' ? 'real' : 'synthetic',
    perTournament: a['per-tournament'] ? Number(a['per-tournament']) : 0,
    facingOnly: a['facing-only'] === 'true',
    meta: a.meta === 'true',
    ownCards: a['own-cards'] ?? null,
  };
}

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const ms = (v: unknown) => (typeof v === 'string' ? Date.parse(v) : NaN);
const hash32 = (s: string) => createHash('sha256').update(s).digest().readUInt32BE(0);

interface TournamentRecord {
  t: Record<string, unknown>;
  receipts: Array<{
    at: string;
    op: string;
    user: string;
    prize_pool: number;
    bounty_pool: number;
  }>;
  kos: Array<{ at: string; victim: string; collector: string; head: number; added: number }>;
  players: Array<{ user: string; registered_at: string | null; eliminated_at: string | null }>;
  /** Mystery bounty chests: a chest is in the box from its creation until it is reserved for a knockout. */
  chests?: Array<{
    amount_cents: number;
    void: boolean;
    created_at: string | null;
    reserved_at: string | null;
  }>;
}

/** The money and the field of one tournament, advanced in time order. */
class TournamentTimeline {
  readonly t: Record<string, unknown>;
  private readonly events: Array<{ at: number; apply: () => void }> = [];
  private next = 0;
  prizePool = 0;
  bountyPool = 0;
  chips = 0;
  lastPurchaseAt = 0;
  readonly heads = new Map<string, number>();
  readonly lastStack = new Map<string, number>();
  readonly eliminatedAt = new Map<string, number>();
  headMismatch = 0;
  knockouts = 0;
  private readonly chestRows: NonNullable<TournamentRecord['chests']>;
  /** The chest inventory as the context read it at `at` (TournamentBrainContext.deriveBountyLandscape). */
  chestsAt(at: number) {
    return this.chestRows
      .filter((c) => !(ms(c.created_at) > at))
      .map((c) => ({
        amount_cents: num(c.amount_cents),
        status: c.void ? 'void' : c.reserved_at && ms(c.reserved_at) <= at ? 'paid' : 'available',
      }));
  }
  constructor(rec: TournamentRecord) {
    this.t = rec.t;
    this.chestRows = rec.chests ?? [];
    const base = num(rec.t.bounty_amount);
    const startChips = num(rec.t.starting_chips);
    const rebuyChips = num(rec.t.rebuy_chips) || startChips;
    const addOnChips = num(rec.t.addon_chips);
    const started = ms(rec.t.started_at);
    for (const r of rec.receipts) {
      // an entry bought before the start is in play at the start
      const at = Math.max(ms(r.at), r.op === 'entry' ? Math.min(ms(r.at), started) : ms(r.at));
      this.lastPurchaseAt = Math.max(this.lastPurchaseAt, at);
      this.events.push({
        at,
        apply: () => {
          this.prizePool = num(r.prize_pool);
          this.bountyPool = num(r.bounty_pool);
          if (r.op === 'addon') this.chips += addOnChips;
          else {
            this.chips += r.op === 'rebuy' ? rebuyChips : startChips;
            if (base > 0) this.heads.set(r.user, base);
            if (r.op === 'entry') this.lastStack.set(r.user, startChips);
            else this.lastStack.set(r.user, rebuyChips);
          }
        },
      });
    }
    for (const k of rec.kos) {
      this.events.push({
        at: ms(k.at),
        apply: () => {
          this.knockouts++;
          if (Math.abs((this.heads.get(k.victim) ?? 0) - num(k.head)) > 0.005) this.headMismatch++;
          this.heads.set(k.victim, 0);
          this.heads.set(k.collector, (this.heads.get(k.collector) ?? 0) + num(k.added));
        },
      });
    }
    // a knockout row and the rebuy that follows it can carry the same instant: knockouts first
    this.events.sort((x, y) => x.at - y.at);
    for (const p of rec.players)
      if (p.eliminated_at) this.eliminatedAt.set(p.user, ms(p.eliminated_at));
  }
  advance(to: number) {
    while (this.next < this.events.length && this.events[this.next].at <= to)
      this.events[this.next++].apply();
  }
  live(user: string, at: number) {
    const out = this.eliminatedAt.get(user);
    return (this.heads.has(user) || this.lastStack.has(user)) && (out === undefined || out > at);
  }
}

const SUITS = ['clubs', 'diamonds', 'hearts', 'spades'] as const;
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'] as const;
function syntheticCards(key: string, count: number): Card[] {
  const deck: Card[] = [];
  for (const rank of RANKS) for (const suit of SUITS) deck.push({ rank, suit } as Card);
  let s = hash32(key) || 1;
  const rnd = () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 0x100000000;
  };
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck.slice(0, count);
}

/** Hole cards per variant, for the seeded hand a committed fixture deals the hero. */
const HOLE_COUNT: Record<string, number> = { nlh: 2, plo4: 4, plo5: 5, plo6: 6 };

const PER_USER_KEYS = [
  'reloadsByUser',
  'horseRebuyCapByUser',
  'addOnTakenByUser',
  'rebuyAffordableByUser',
  'addOnAffordableByUser',
  'stackByUser',
  'bountyByUser',
];

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const timelines = new Map<string, TournamentTimeline>();
  for (const line of readFileSync(args.tournaments, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const rec = JSON.parse(line) as TournamentRecord;
    timelines.set(String(rec.t.id), new TournamentTimeline(rec));
  }
  // --own-cards <file>: {handId, cards: {userId: ["As","Jh"]}} per line, the deciding Horses' own dealt cards as the
  // audits read them (scripts/ops/horse-audit-own-cards.mjs). Kept only for seats the hand marks as Horses, and used
  // only as the hero's cards of that Horse's own decision. A lane's private measurement: never a committed fixture.
  const ownCards = new Map<string, Record<string, string[]>>();
  if (args.ownCards) {
    if (args.cards !== 'real') throw new Error('--own-cards needs --cards real');
    for (const line of readFileSync(args.ownCards, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const r = JSON.parse(line);
      if (r.cards) ownCards.set(r.handId, r.cards);
    }
  }
  const SUIT_OF: Record<string, string> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
  const profile = replayProfiles('tournament').find((p) => p.live)!;
  const rows: string[] = [];
  const rowLabel: string[] = [];
  const per: Record<
    string,
    { hands: number; nodes: number; kept: number; person: number; scale: number[] }
  > = {};
  let unbuildable = 0;
  const rl = createInterface({ input: createReadStream(args.hands), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    const raw = JSON.parse(line);
    const tl = timelines.get(String(raw.tournamentId));
    if (!tl) continue;
    const label = String(tl.t.name ?? raw.tournamentId);
    const stat = (per[label] ??= { hands: 0, nodes: 0, kept: 0, person: 0, scale: [] });
    stat.hands++;
    const hand: ExtractedHand = {
      handId: raw.handId,
      tournamentId: raw.tournamentId,
      variant: raw.variant,
      hasHuman: raw.hasHuman,
      bigBlind: num(raw.bigBlind),
      smallBlind: num(raw.smallBlind),
      buttonSeat: raw.buttonSeat,
      publicMemoryDomain: raw.publicMemoryDomain ?? null,
      players: raw.players,
      horseHoleCards: raw.horseHoleCards ?? {},
      actions: raw.actions,
    };
    const own = ownCards.get(raw.handId);
    if (own)
      for (const p of raw.players)
        if (p.isHorse === true && !hand.horseHoleCards[p.userId] && Array.isArray(own[p.userId]))
          hand.horseHoleCards[p.userId] = own[p.userId].map(
            (c: string) => ({ rank: c[0], suit: SUIT_OF[c[1]] }) as Card
          );
    const userOfSeat = new Map<number, string>(raw.players.map((p: any) => [p.seat, p.userId]));
    const nodes = (hand.actions as ComplaintAction[]).filter(
      (a) =>
        a.origin === 'horse_policy' &&
        a.stage === 'preflop' &&
        (a.publicNode as { status?: string } | undefined)?.status === 'captured'
    );
    for (const node of nodes) {
      stat.nodes++;
      const pn = node.publicNode as any;
      if (args.facingOnly && !(pn.toCall > 0)) continue;
      const at = num((node as any).timestamp);
      tl.advance(at);
      const realCards = hand.horseHoleCards[(node as any).userId];
      const holeCount = HOLE_COUNT[String(pn.variant ?? raw.variant)] ?? realCards?.length ?? 0;
      if (
        (args.cards === 'real' ? !realCards : holeCount === 0) ||
        !pn.tournamentStage ||
        pn.tournamentStage.status !== 'captured'
      ) {
        unbuildable++;
        continue;
      }
      const key = createHash('sha256')
        .update(`${raw.handId}:${node.ord}`)
        .digest('hex')
        .slice(0, 16);
      const hole = args.cards === 'real' ? realCards : syntheticCards(key, holeCount);
      let st: ReturnType<typeof stateAt>;
      try {
        st = stateAt({ ...hand, horseHoleCards: { [(node as any).userId]: hole } }, node);
      } catch {
        unbuildable++;
        continue;
      }
      const ts = pn.tournamentStage;
      // the field: the table exactly, everyone else from his last recorded stack, scaled to the chips in play
      const tableUsers = new Set<string>();
      const tableStacks: number[] = [];
      const bountyByUser: Record<string, number> = {};
      const stackByUser: Record<string, number> = {};
      for (const s of pn.seats as number[][]) {
        const user = userOfSeat.get(s[0]);
        if (user) tableUsers.add(user);
        const stack = Math.max(0, s[1] + s[3]);
        tableStacks.push(stack);
        stackByUser[`p${s[0]}`] = stack;
        const head = Math.round((user ? (tl.heads.get(user) ?? 0) : 0) * 100);
        if (head > 0) bountyByUser[`p${s[0]}`] = head;
      }
      const remote: number[] = [];
      const liveHeads: number[] = [];
      for (const [user, head] of tl.heads) {
        if (!tl.live(user, at) && !tableUsers.has(user)) continue;
        if (head > 0) liveHeads.push(Math.round(head * 100));
        if (!tableUsers.has(user)) remote.push(Math.max(1, tl.lastStack.get(user) ?? 0));
      }
      const tableSum = tableStacks.reduce((x, y) => x + y, 0);
      const remoteSum = remote.reduce((x, y) => x + y, 0);
      const scale = remoteSum > 0 && tl.chips > tableSum ? (tl.chips - tableSum) / remoteSum : 1;
      stat.scale.push(scale);
      const liveStacks = [
        ...tableStacks,
        ...remote.map((v) => Math.max(1, Math.round(v * scale))),
      ].filter((v) => v > 0);
      const row = {
        ...tl.t,
        status: 'RUNNING',
        prize_pool: tl.prizePool,
        bounty_pool: tl.bountyPool,
        prize_pool_finalized: tl.t.prize_pool_finalized === true && at >= tl.lastPurchaseAt,
        current_level: ts.currentLevel,
        mystery_bounty_stage: ts.mysteryBountyStage,
        level_started_at: null,
        on_break: ts.onBreak === true,
      };
      const ctx = deriveContext(
        row as never,
        ts.playersLeft,
        ts.entrants,
        liveStacks.reduce((x, y) => x + y, 0),
        liveStacks,
        tl.chestsAt(at),
        liveHeads,
        0,
        {},
        at
      ) as unknown as Record<string, unknown>;
      for (const k of PER_USER_KEYS) delete ctx[k];
      delete ctx.previousLevel;
      const recorded = (st.gs as any).tournament;
      const players = st.gs.players;
      const m = buildTournamentMState({
        stackChips: Math.max(0, st.hero.stack ?? 0),
        smallBlind: pn.smallBlind,
        bigBlind: pn.bigBlind,
        ante: pn.ante ?? 0,
        anteType: pn.anteType === 'big_blind' ? 'big_blind' : 'per_player',
        playersAtTable: pn.seats.length,
        nextSmallBlind: (ctx.nextSmallBlind as number | null) ?? null,
        nextBigBlind: (ctx.nextBigBlind as number | null) ?? null,
        nextAnte: (ctx.nextAnte as number | null) ?? null,
        minutesToNextLevel: null,
        opponentStacks: players
          .filter((p) => p.seat !== st.hero.seat && !p.is_folded && !p.is_sitting_out)
          .map((p) => ({ userId: p.user_id, stackChips: Math.max(0, p.stack ?? 0) })),
        previousZone: null,
      } as never);
      (st.gs as any).tournament = {
        schemaVersion: 1,
        contextStatus: 'complete',
        contextIssues: [],
        ...ctx,
        ...recorded,
        m,
        stackByUser,
        bountyByUser,
        reloadsUsed: null,
        addOnTaken: null,
        rebuyAffordable: null,
        addOnAffordable: null,
      };
      const out: Record<string, unknown> = {
        k: `${args.group}:${key}`,
        group: args.group,
        sub: String(tl.t.game_type ?? '').toLowerCase() + ':' + String(tl.t.variant ?? ''),
        seed: hash32(key),
        player: st.hero,
        gs: st.gs,
        style: profile.style,
        mods: profile.mods,
      };
      if (args.meta)
        out.meta = {
          handId: raw.handId,
          ord: node.ord,
          tournament: label,
          hasHuman: raw.hasHuman === true,
          recorded: node.action,
          recordedAmount: node.amount ?? null,
          at,
          chips: tl.chips,
          prizePool: tl.prizePool,
          bountyPool: tl.bountyPool,
          liveHeadsCents: liveHeads.reduce((x, y) => x + y, 0),
          scale,
        };
      stat.kept++;
      if (raw.hasHuman === true) stat.person++;
      rows.push(JSON.stringify(out));
      rowLabel.push(label);
    }
    // this hand's starting stacks become the last recorded stacks for the hands after it
    for (const p of raw.players)
      if (p.userId && Number.isFinite(Number(p.stack))) tl.lastStack.set(p.userId, num(p.stack));
  }
  let kept = rows;
  if (args.perTournament > 0) {
    // an even thinning per tournament, in recorded order: every n-th row
    kept = [];
    for (const label of Object.keys(per)) {
      const list = rows.filter((_, i) => rowLabel[i] === label);
      const step = Math.max(1, Math.floor(list.length / args.perTournament));
      for (let j = 0; j < list.length; j += step) kept.push(list[j]);
    }
  }
  writeFileSync(args.out, kept.join('\n') + (kept.length ? '\n' : ''));
  const summary = Object.fromEntries(
    Object.entries(per).map(([l, s]) => {
      const sc = s.scale.slice().sort((x, y) => x - y);
      return [
        l,
        {
          hands: s.hands,
          nodes: s.nodes,
          kept: s.kept,
          withPerson: s.person,
          remoteStackScaleMedian: sc.length ? sc[sc.length >> 1] : null,
          remoteStackScaleP5: sc.length ? sc[Math.floor(sc.length * 0.05)] : null,
          remoteStackScaleP95: sc.length ? sc[Math.floor(sc.length * 0.95)] : null,
        },
      ];
    })
  );
  const tls = [...timelines.values()].map((tl) => ({
    name: tl.t.name,
    knockouts: tl.knockouts,
    headMismatch: tl.headMismatch,
  }));
  console.log(
    JSON.stringify(
      { group: args.group, cards: args.cards, written: kept.length, unbuildable, summary, tls },
      null,
      1
    )
  );
}
// An engine import keeps a handle open (the database client): leave when the file is written.
main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
