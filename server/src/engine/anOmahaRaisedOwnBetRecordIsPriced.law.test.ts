/**
 * LAW: A RAISE OF THE HORSE'S OWN BET IS PRICED ON THE RAISER'S OWN RECORD (PLO-OWNER lead-12 worker FACERAISE
 * 2026-12-01, omahaRaisedOwnBetReadsRaiserRecord, default OFF, read `=== true`).
 *
 * After a small heads-up Horse bet is raised the Horses fold 69.2% (n 406) against a zero-equity break-even of 52.7%,
 * and fold as often to a player who raises one bet in five as to one who raises one in twenty. With the option on, a
 * heads-up flop/turn fold facing a raise of the Horse's own first wager is priced by the street's verdict against the
 * raiser's non-value share from his own public raise rate at that size (narrow side, shrunk toward people's cell),
 * bounded by his shown raise record and by the call's bluff-catcher indifference share.
 *
 * The laws, on real recorded decisions through the engine's own decide (tables and Lightning, fast and second look):
 * the option turns folds into calls; every change is a fold that becomes a call, never a raise, never a new fold; off
 * or explicitly false nothing changes and no receipt fires; the raiser's own record moves the price in its direction
 * (a raiser who raises far more often than people is called at least as often as one who never raises); the
 * raiser's name never enters (the same counts under another id give the same decision); game scope 5 leaves PLO4 as
 * off.
 */
import { describe, expect, it } from 'vitest';
import { flopCapKey } from './HorseOmahaFlopPressureCap.test-support.js';
import {
  loadRaisedOwnBetNodes,
  raisedOwnBetDecide as decideWith,
  raisedOwnBetPacket as packetWith,
  type RaisedOwnBetNode,
} from './HorseOmahaRaisedOwnBetRecord.test-support.js';
import { HUD_PACKET_VERSION, installDecisionHud } from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import type { SeatPlayer } from '../types.js';

const V = { v: HUD_PACKET_VERSION, pv: HUD_PROFILE_VERSION };
const raisedOwnBetPacket = (
  n: RaisedOwnBetNode,
  hud?: Record<string, [number, number]>,
  id?: string
) => packetWith(n, V, hud ?? n.hud, id);
const raisedOwnBetDecide = (
  n: RaisedOwnBetNode,
  opts: Record<string, unknown>,
  packet: unknown = raisedOwnBetPacket(n),
  telemetry = true,
  state: { gs: HorseGameStateV2; player: SeatPlayer } = n
) => decideWith(n, opts, installDecisionHud, packet, telemetry, state);
import { omahaRaisedOwnBetSpotOf } from './HorseOmahaRaisedOwnBetRecord.js';

const OPTION = 'omahaRaisedOwnBetReadsRaiserRecord';
const CALL = 'omaha_raised_own_bet_record_call';
const FOLD = 'omaha_raised_own_bet_record_fold';
const LOOKS = { fast: {}, second: { deepEquity: 6 } } as const;
const MIN_CHANGED = 8;

describe('LAW: a raise of the Horse own bet is priced on the raiser own record', () => {
  const nodes = loadRaisedOwnBetNodes();
  const runs = Object.entries(LOOKS).flatMap(([look, extra]) =>
    nodes.map((n) => ({
      n,
      look,
      extra,
      off: raisedOwnBetDecide(n, { ...extra }),
      on: raisedOwnBetDecide(n, { ...extra, [OPTION]: true }),
    }))
  );
  const changed = (r: (typeof runs)[number]) =>
    flopCapKey(r.on.decision) !== flopCapKey(r.off.decision);

  it('the fixture is real heads-up flop/turn decisions facing a raise of the Horse own first wager', () => {
    expect(nodes.length).toBeGreaterThanOrEqual(30);
    for (const n of nodes) {
      expect(['flop', 'turn']).toContain(n.gs.stage);
      expect(omahaRaisedOwnBetSpotOf(n.player, n.gs)).not.toBeNull();
      for (const p of n.gs.players) if (p.seat !== n.player.seat) expect(p.cards).toBeUndefined();
    }
    expect(nodes.some((n) => n.tag.includes('.lightning.'))).toBe(true);
    expect(nodes.some((n) => n.tag.startsWith('turn.'))).toBe(true);
  });

  it('on, real folds become calls through the engine decide, in the fast look and the second look; the turn is priced', () => {
    for (const look of Object.keys(LOOKS))
      expect(runs.filter((r) => r.look === look && changed(r)).length).toBeGreaterThanOrEqual(
        MIN_CHANGED
      );
    expect(runs.some((r) => r.n.gs.stage === 'flop' && changed(r))).toBe(true);
    // the turn is priced too (people's turn raises are rarely non-value, so the turn fold mostly stands): the verdict
    // is reached on real turn folds and answers with its own receipt
    expect(
      runs.some(
        (r) =>
          r.n.gs.stage === 'turn' &&
          r.off.decision.action === 'fold' &&
          (r.on.fired.has(FOLD) || r.on.fired.has(CALL))
      )
    ).toBe(true);
    expect(runs.some((r) => r.n.tag.includes('.lightning.') && changed(r))).toBe(true);
  });

  it('every change is a fold that becomes a call; never a raise, never a new fold', () => {
    for (const r of runs) {
      if (!changed(r)) continue;
      expect(r.off.decision.action).toBe('fold');
      // a call short of the whole stack: never a raise, never a whole-stack call
      expect(r.on.decision.action).toBe('call');
      expect(r.n.player.stack).toBeGreaterThan((r.n.gs.toCall ?? 0) + 0.005);
      expect(r.on.fired.has(CALL)).toBe(true);
    }
    for (const r of runs.filter((x) => x.off.decision.action !== 'fold')) {
      expect(flopCapKey(r.on.decision)).toBe(flopCapKey(r.off.decision));
      expect(r.on.fired.has(CALL) || r.on.fired.has(FOLD)).toBe(false);
    }
  });

  it('off or explicitly false, nothing changes and its receipts never fire', () => {
    for (const r of runs) {
      const f = raisedOwnBetDecide(r.n, { ...r.extra, [OPTION]: false });
      expect(flopCapKey(f.decision)).toBe(flopCapKey(r.off.decision));
      for (const x of [f, r.off]) expect(x.fired.has(CALL) || x.fired.has(FOLD)).toBe(false);
    }
  });

  it('the raiser record moves the price in its direction: a frequent raiser is called at least as often as a never-raiser', () => {
    const many = (n: (typeof nodes)[number]) =>
      Object.fromEntries(
        ['f', 't'].flatMap((s) => ['s', 'm', 'l', 'o'].map((b) => [`${s}.rBet.${b}`, [2000, 900]]))
      ) as Record<string, [number, number]>;
    const never = (n: (typeof nodes)[number]) =>
      Object.fromEntries(
        ['f', 't'].flatMap((s) => ['s', 'm', 'l', 'o'].map((b) => [`${s}.rBet.${b}`, [2000, 0]]))
      ) as Record<string, [number, number]>;
    let callsMany = 0;
    let callsNever = 0;
    for (const n of nodes) {
      const a = raisedOwnBetDecide(n, { [OPTION]: true }, raisedOwnBetPacket(n, many(n)));
      const b = raisedOwnBetDecide(n, { [OPTION]: true }, raisedOwnBetPacket(n, never(n)));
      const ca = a.decision.action !== 'fold';
      const cb = b.decision.action !== 'fold';
      if (cb) expect(ca).toBe(true);
      callsMany += ca ? 1 : 0;
      callsNever += cb ? 1 : 0;
    }
    expect(callsMany).toBeGreaterThan(callsNever);
  });

  it('identity never enters: the same counts under another id decide the same', () => {
    for (const r of runs.filter(changed)) {
      const gs = structuredClone(r.n.gs);
      const old = gs.players.find((p) => p.seat === r.n.raiserSeat)!.user_id;
      for (const p of gs.players) if (p.user_id === old) p.user_id = 'someone-else';
      const d = raisedOwnBetDecide(
        r.n,
        { ...r.extra, [OPTION]: true },
        raisedOwnBetPacket(r.n, r.n.hud, 'someone-else'),
        true,
        {
          gs,
          player: r.n.player,
        }
      );
      expect(flopCapKey(d.decision)).toBe(flopCapKey(r.on.decision));
    }
  });

  it('game scope 5 (horse.omahaGameScope.omahaRaisedOwnBetReadsRaiserRecord = 5): PLO4 decides as off', () => {
    const plo4 = runs.filter((r) => (r.n.player.cards ?? []).length === 4);
    for (const r of plo4) {
      const d = raisedOwnBetDecide(r.n, {
        ...r.extra,
        [OPTION]: true,
        omahaOptionGameScope: { [OPTION]: 5 },
      });
      expect(flopCapKey(d.decision)).toBe(flopCapKey(r.off.decision));
    }
  });
}, 600_000);
