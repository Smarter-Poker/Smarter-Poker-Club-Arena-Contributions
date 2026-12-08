/**
 * LAW (bar G, opponentWagerFrequencyPricesTheCall v2; PLO-OWNER lead-15 2026-12-05): A PLAYER'S FIRST HAND IN A GAME IS
 * READ FROM HIS RECORD IN HIS OTHER GAMES.
 *
 * Owner rule (Dec 3): Horses' shared memory of a player applies from his very first hand at any table on every decision
 * worker. A player with a record only in another game (a PLO4 regular sitting his first PLO5 hand) is read from that
 * record on his first decision in this game: the read's evidence receipt names his other game (owf2_evidence_other_game)
 * and the read moves off people's; with no record of his anywhere the read is people's (owf2_evidence_people); with the
 * option off nothing changes. Real recorded nodes (PLO4, PLO5, NLH; tables and Lightning), the deciding Horse's own cards
 * only. The store side: the decision's record field carries his cells of EVERY loaded game, so a hand he plays in one
 * game is in the next decision of another game.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from '../HorseComplaintReplay.js';
import {
  clearDecisionRecord,
  installDecisionRecord,
  recordWagerCellsOf,
} from './OpponentRecordDecision.js';
import { opponentRecordRead, type RecordReadContext } from './OpponentRecordRead.js';
import { OPPONENT_RECORD_CONSTANTS } from './OpponentRecordConstants.js';
import { opponentWagerRead, type WagerCells } from './OpponentWagerRead.js';
import { OWF2_CONSTANTS } from './OpponentWagerReadConstants.js';
import {
  clearDecisionHud,
  HUD_PACKET_VERSION,
  installDecisionHud,
} from '../opponentHud/OpponentHud.js';
import {
  HUD_PROFILE_VERSION,
  setOpponentRecordSections,
} from '../opponentHud/OpponentHudProfile.js';
import {
  OpponentHudStore,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from '../../services/OpponentHudStore.js';

const OPTION = 'opponentWagerFrequencyPricesTheCall';
type Game = 'plo4' | 'plo5' | 'nlh';
interface FixNode {
  hand: ExtractedHand;
  ord: number;
  street: 'turn' | 'river';
  kind: 'bet' | 'raise';
  expect: 'high_record_call' | 'low_record_fold' | 'untouched';
  offAction: string;
  lightning: boolean;
  tag: string;
  game: Game;
  bettorSeat: number;
}
const FIX = JSON.parse(
  readFileSync(new URL('../HorseOpponentWagerFrequency.fixture.json', import.meta.url), 'utf8')
) as { nodes: FixNode[]; productionOpts: Record<string, unknown> };
const PROD = FIX.productionOpts;
const prof = replayProfiles('cash')[0];
const SEEDS = [1, 7, 42];
const OTHER: Record<Game, Game> = { plo4: 'plo5', plo5: 'plo4', nlh: 'plo4' };
const stateOf = (n: FixNode) =>
  stateAt(n.hand, n.hand.actions.find((a) => a.ord === n.ord) as ComplaintAction);
const bettorOf = (n: FixNode) =>
  (stateOf(n).gs as unknown as { players: Array<{ seat: number; user_id: string }> }).players.find(
    (p) => p.seat === n.bettorSeat
  )!.user_id;

/** a pure bluffer's record (every resolved called wager non-value, wagers every opportunity) */
function bluffer(opps: number): WagerCells {
  const f: WagerCells['f'] = {};
  const s: WagerCells['s'] = {};
  const r: WagerCells['r'] = {};
  for (const st of ['t', 'r']) {
    for (const pl of ['hu', 'mw']) {
      for (const ln of ['stab', 'lead', 'raise']) f[`${st}.${ln}.${pl}`] = [opps, opps];
      r[`${st}.${pl}`] = [opps, Math.round(opps * 0.8)];
    }
    for (const ln of ['stab', 'lead', 'raise']) s[`${st}.${ln}`] = [opps / 2, opps / 2];
  }
  return { f, s, r };
}
/** production's HUD packet at the node (no line statistics of his in this game: his first hand here) */
function installHud(n: FixNode): void {
  installDecisionHud({
    v: HUD_PACKET_VERSION,
    family: n.game,
    pv: HUD_PROFILE_VERSION,
    pri: {},
    opp: { [bettorOf(n)]: { hands: 0, eff: {}, rc: {}, lc: {} } },
  });
}
/** the decision's record field: his read, and his wager cells in the given games only */
function run(
  n: FixNode,
  wag: Partial<Record<Game, WagerCells>> | null,
  opts: Record<string, unknown>
): { kinds: string[]; receipts: Record<string, number> } {
  const uid = bettorOf(n);
  const ctx = {
    family: n.game,
    mode: 'cash',
    size: 'hu',
    speed: n.lightning ? 'lightning' : 'table',
  } as RecordReadContext;
  installHud(n);
  if (wag)
    installDecisionRecord({
      v: 1,
      ctx,
      constants: OPPONENT_RECORD_CONSTANTS.version,
      opponents: { [uid]: opponentRecordRead({}, ctx, OPPONENT_RECORD_CONSTANTS) },
      wag: { [uid]: wag },
    });
  try {
    const r = replayAt(stateOf(n), prof, SEEDS, opts);
    return { kinds: Object.keys(r.kinds).sort(), receipts: r.receipts };
  } finally {
    clearDecisionRecord();
    clearDecisionHud();
  }
}
const owf2 = (rc: Record<string, number>) =>
  Object.fromEntries(Object.entries(rc).filter(([k]) => k.startsWith('owf2_')));

describe('bar G: his first hand in a game is read from his record in his other games', () => {
  it('the pure read: other-game evidence is used (receipt count) and moves the read; none anywhere is people', () => {
    for (const g of ['plo4', 'plo5', 'nlh'] as const)
      for (const st of ['turn', 'river'] as const) {
        const people = opponentWagerRead({}, g, st, 'stab', 'hu', OWF2_CONSTANTS, 0.4)!;
        expect(people.n).toEqual([0, 0, 0, 0]);
        const other = opponentWagerRead(
          { [OTHER[g]]: bluffer(200) },
          g,
          st,
          'stab',
          'hu',
          OWF2_CONSTANTS,
          0.4
        )!;
        expect(other.n[3], `${g} ${st}`).toBeGreaterThan(0);
        expect(other.n.slice(0, 3)).toEqual([0, 0, 0]);
        expect(other.q, `${g} ${st}`).toBeGreaterThan(people.q);
        // a cold or recordless player reads people's exactly
        expect(
          opponentWagerRead(
            { [OTHER[g]]: { f: {}, s: {}, r: {} } },
            g,
            st,
            'stab',
            'hu',
            OWF2_CONSTANTS,
            0.4
          )
        ).toEqual(people);
      }
  });
  const applicable = FIX.nodes.filter((n) => n.expect !== 'untouched');
  it('the real nodes cover PLO4, PLO5, NLH and Lightning', () => {
    for (const g of ['plo4', 'plo5', 'nlh'])
      expect(
        applicable.some((n) => n.game === g),
        g
      ).toBe(true);
    expect(applicable.some((n) => n.lightning)).toBe(true);
  });
  for (const n of applicable)
    it(`${n.tag}: first decision in ${n.game} with a record only in ${OTHER[n.game]}`, () => {
      const on = { ...PROD, [OPTION]: true };
      const other = run(n, { [OTHER[n.game]]: bluffer(200) }, on);
      // read from his other game: the evidence receipt names it, never people's
      expect(
        other.receipts.owf2_evidence_other_game ?? 0,
        JSON.stringify(owf2(other.receipts))
      ).toBeGreaterThan(0);
      expect(other.receipts.owf2_evidence_people ?? 0).toBe(0);
      expect(other.receipts.owf2_evidence_own_shown ?? 0).toBe(0);
      // no record of his anywhere: people's read
      const none = run(n, {}, on);
      expect(none.receipts.owf2_evidence_people ?? 0).toBeGreaterThan(0);
      expect(none.receipts.owf2_evidence_other_game ?? 0).toBe(0);
      // flag-off: the other-game record changes nothing and no v2 receipt fires
      for (const v of [undefined, false, 'true', 1]) {
        const o = v === undefined ? PROD : { ...PROD, [OPTION]: v };
        const offOther = run(n, { [OTHER[n.game]]: bluffer(200) }, o);
        const offNone = run(n, {}, o);
        expect(offOther.kinds).toEqual(offNone.kinds);
        expect(owf2(offOther.receipts)).toEqual({});
      }
    });
});

describe('bar G, store side: a hand in one game is in the next decision of another game', () => {
  const U = (k: number) => `00000000-0000-4000-8000-${String(k).padStart(12, '0')}`;
  const T0 = 1_800_000_000_000;
  function plo4RiverStab(id: number) {
    const act = (seat: number, stage: string, action: string, amount: number) => ({
      seat,
      userId: U(seat),
      stage,
      action,
      amount,
    });
    return {
      id: `30000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
      created_at: new Date(T0 + id * 1000).toISOString(),
      game_variant: 'plo4',
      tournament_id: null,
      big_blind: 2,
      button_seat: 1,
      players: [
        { seat: 1, userId: U(1), stack: 400 },
        { seat: 2, userId: U(2), stack: 400 },
      ],
      actions: [
        act(1, 'preflop', 'sb', 1),
        act(2, 'preflop', 'bb', 2),
        act(1, 'preflop', 'call', 1),
        act(2, 'preflop', 'check', 0),
        act(2, 'flop', 'check', 0),
        act(1, 'flop', 'check', 0),
        act(2, 'turn', 'check', 0),
        act(1, 'turn', 'check', 0),
        act(2, 'river', 'check', 0),
        act(1, 'river', 'bet', 4),
        act(2, 'river', 'fold', 0),
      ],
      community_cards: [],
      showdown: [],
      winners: [{ userId: U(1), amount: 8 }],
    };
  }
  function deps(): OpponentHudStoreDeps {
    const stored = new Map<string, HudStoredRow>();
    for (const fam of ['plo4', 'plo5', 'nlh'])
      stored.set(`${fam}|*`, {
        user_id: '*',
        family: fam as never,
        version: 1,
        hands: 0,
        wm_ms: T0,
        profile: { family: {}, stakes: {} },
      });
    return {
      handsPage: async () => [],
      async read(ids, family) {
        return ids.flatMap((u) => {
          const r = stored.get(`${family}|${u}`);
          return r ? [r] : [];
        });
      },
      async recent() {
        return [...stored.values()];
      },
      async upsert() {
        return [];
      },
      now: () => T0 + 600_000,
    };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));
  it('his PLO4 hands are in the record field of his first PLO5 decision, at once', async () => {
    const store = new OpponentHudStore(deps());
    try {
      store.setArmed(true);
      store.setRecordReason(true);
      for (let i = 0; i < 50 && !store.lastActivation; i++) await flush();
      store.warm([U(1), U(2)], 'plo4', 'sit');
      store.warm([U(1), U(2)], 'plo5', 'sit');
      for (let i = 0; i < 40 && !(store.profile(U(1), 'plo4') && store.profile(U(1), 'plo5')); i++)
        await flush();
      const read = () => {
        installDecisionRecord(
          store.recordPacketFor({
            family: 'plo5',
            mode: 'cash',
            size: 'hu',
            speed: 'table',
            heroId: U(9),
            opponentIds: [U(1)],
          }).opponentRecord
        );
        try {
          const c = recordWagerCellsOf(U(1));
          return {
            plo4: c?.plo4?.f['r.stab.hu'] ?? [0, 0],
            plo5: c?.plo5?.f['r.stab.hu'] ?? [0, 0],
          };
        } finally {
          clearDecisionRecord();
        }
      };
      expect(read()).toEqual({ plo4: [0, 0], plo5: [0, 0] });
      for (let k = 1; k <= 2; k++) {
        store.onAcceptedHand(plo4RiverStab(k));
        expect(read()).toEqual({ plo4: [k, k], plo5: [0, 0] });
      }
    } finally {
      setOpponentRecordSections(false);
    }
  });
});
