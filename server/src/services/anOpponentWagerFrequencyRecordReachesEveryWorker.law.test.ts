/**
 * LAW: THE WAGER-FREQUENCY RECORD IS ONE RECORD FOR EVERY DECISION WORKER, CURRENT WITHIN ONE HAND
 * (opponentWagerFrequencyPricesTheCall; PLO-OWNER lead-14 2026-12-04 lane AGGREAD).
 *
 * Root cause it guards: the per-worker exploit counters reach the 7 non-owner workers through the mirror, which sheds
 * past HORSE_MIND_MIRROR_MAX_PENDING; a record read from them can differ between workers and lag. The option reads
 * ONLY the decision's OPPONENT-HUD packet, built by the ONE main-thread store (services/OpponentHudStore.ts) that the
 * accepted hand updates synchronously (handHistory.ts, before the hand's observation is enqueued for any worker).
 *  (i)  eight packets built for eight decisions (any table, any shard) hold the same counts of the same opponent, and
 *       the worker-side read of each is identical;
 * (ii)  the hand the store accepts is in every packet built after it: the next hand of any table reads it;
 * (iii) the mirror is not on the path: no OWF read touches HorseMind's counters, and the store's apply is not behind
 *       the mirror queue (so a mirror backlog, which sheds observations, cannot delay or drop the record);
 * (iv)  NLH heads-up turn/river packets ride while the option's row is on, shadow or on_shadow, and not while off.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  OpponentHudStore,
  armOpponentHudFromSwitch,
  setOpponentHudStoreForTest,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from './OpponentHudStore.js';
import {
  clearDecisionHud,
  hudLifetimeCountOf,
  installDecisionHud,
} from '../engine/opponentHud/OpponentHud.js';
import {
  clearDecisionRecord,
  installDecisionRecord,
  recordWagerCellsOf,
} from '../engine/opponentRecord/OpponentRecordDecision.js';
import { setOpponentRecordSections } from '../engine/opponentHud/OpponentHudProfile.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1_800_000_000_000;
/** heads-up: seat 2 checks every street to seat 1, who bets the river and is folded to (a bet nobody sees). */
function riverStab(id: number, at = T0 + id * 1000) {
  const a = U(1);
  const b = U(2);
  const act = (seat: number, stage: string, action: string, amount: number) => ({
    seat,
    userId: seat === 1 ? a : b,
    stage,
    action,
    amount,
  });
  return {
    id: H(id),
    created_at: new Date(at).toISOString(),
    game_variant: 'plo5',
    tournament_id: null,
    big_blind: 2,
    button_seat: 1,
    players: [
      { seat: 1, userId: a, stack: 400 },
      { seat: 2, userId: b, stack: 400 },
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
    winners: [{ userId: a, amount: 8 }],
  };
}
function deps(): OpponentHudStoreDeps {
  const stored = new Map<string, HudStoredRow>();
  stored.set('plo5|*', {
    user_id: '*',
    family: 'plo5',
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
const packetOf = (store: OpponentHudStore, hero: number) =>
  store.packetFor({
    family: 'plo5',
    cash: true,
    heroId: U(hero),
    opponentIds: [U(1)],
    street: 'river',
    atMs: T0 + 600_000,
  }).opponentHud;
const workerRead = (pk: unknown) => {
  installDecisionHud(pk);
  try {
    return hudLifetimeCountOf(U(1), 'plo5', 'r.stab.hu');
  } finally {
    clearDecisionHud();
  }
};

describe('one record for every worker, current within one hand', () => {
  it('a new player is counted from his first opportunity (a bet folded to included), in every packet, identically', async () => {
    const store = new OpponentHudStore(deps());
    store.setArmed(true);
    for (let i = 0; i < 50 && !store.lastActivation; i++) await flush();
    store.warm([U(1), U(2)], 'plo5', 'sit');
    for (let i = 0; i < 20 && !store.profile(U(1), 'plo5'); i++) await flush();
    expect(store.profile(U(1), 'plo5')).toBeTruthy();
    expect(workerRead(packetOf(store, 9))).toEqual({ n: 0, hits: 0 });
    for (let k = 1; k <= 3; k++) {
      store.onAcceptedHand(riverStab(k));
      // (ii) the very next packet holds hand k; (i) eight workers' packets read the same counts
      const reads = [9, 10, 11, 12, 13, 14, 15, 16].map((hero) =>
        workerRead(packetOf(store, hero))
      );
      for (const r of reads) expect(r).toEqual({ n: k, hits: k });
    }
  });
  it('(iii) the record path is not the mirror: OWF reads only the packet, and the store applies before the observation is enqueued', () => {
    const logic = readFileSync(new URL('../engine/HorseLogic.ts', import.meta.url), 'utf8');
    for (const fn of ['function owfOmahaReads(', 'private static holdemWagerFrequencyPriced(']) {
      const at = logic.indexOf(fn);
      expect(at, fn).toBeGreaterThan(0);
      const body = logic.slice(
        at,
        logic.indexOf(fn.startsWith('private') ? '\n  }\n' : '\n}\n', at)
      );
      // v2: his cells come only from the decision's ONE record field (packet.wag), built by the same store
      expect(body).toMatch(/recordWagerCellsOf\(/);
      expect(body).not.toMatch(/hudLifetimeCountOf\(/);
      expect(body).not.toMatch(/HorseMind\.|opponentRead|readCounters|mirror/);
    }
    const hh = readFileSync(new URL('./supabase/handHistory.ts', import.meta.url), 'utf8');
    const apply = hh.indexOf('opponentHudOnAcceptedHand({');
    const observe = hh.indexOf('Observe only after the authoritative transaction');
    expect(apply).toBeGreaterThan(0);
    expect(observe).toBeGreaterThan(apply);
    const store = readFileSync(new URL('./OpponentHudStore.ts', import.meta.url), 'utf8');
    const on = store.slice(store.indexOf('  onAcceptedHand(row: unknown): number {'));
    expect(on.slice(0, on.indexOf('\n  }\n'))).not.toMatch(/await |setTimeout|mirror/);
  });
  it('(iv) NLH heads-up turn/river packets ride while the option is switched, not while off', () => {
    const store = new OpponentHudStore(deps());
    setOpponentHudStoreForTest(store);
    try {
      for (const [state, on] of [
        ['on', true],
        ['shadow', true],
        ['on_shadow', true],
        ['off', false],
      ] as const) {
        armOpponentHudFromSwitch({
          status: 'ok',
          config: {
            version: 2,
            style: { version: 1, options: {} },
            options: { omahaOpponentLifetimeHud: 'on', opponentWagerFrequencyPricesTheCall: state },
          },
        });
        expect(store.nlhRiverConsumer(), state).toBe(on);
        expect(store.nlhTurnConsumer(), state).toBe(on);
      }
    } finally {
      setOpponentHudStoreForTest(null);
    }
  });
  it('(v) v2: the ONE record field carries his wager cells, current within one hand, identically for every worker', async () => {
    const store = new OpponentHudStore(deps());
    try {
      store.setArmed(true);
      store.setRecordReason(true);
      for (let i = 0; i < 50 && !store.lastActivation; i++) await flush();
      store.warm([U(1), U(2)], 'plo5', 'sit');
      for (let i = 0; i < 20 && !store.profile(U(1), 'plo5'); i++) await flush();
      const v2Read = (hero: number) => {
        installDecisionRecord(
          store.recordPacketFor({
            family: 'plo5',
            mode: 'cash',
            size: 'hu',
            speed: 'table',
            heroId: U(hero),
            opponentIds: [U(1), U(hero)],
          }).opponentRecord
        );
        try {
          return recordWagerCellsOf(U(1))?.plo5?.f['r.stab.hu'] ?? [0, 0];
        } finally {
          clearDecisionRecord();
        }
      };
      expect(v2Read(9)).toEqual([0, 0]);
      for (let k = 1; k <= 3; k++) {
        store.onAcceptedHand(riverStab(k));
        for (const hero of [9, 10, 11, 12, 13, 14, 15, 16]) expect(v2Read(hero)).toEqual([k, k]);
      }
    } finally {
      setOpponentRecordSections(false);
    }
  });
});
