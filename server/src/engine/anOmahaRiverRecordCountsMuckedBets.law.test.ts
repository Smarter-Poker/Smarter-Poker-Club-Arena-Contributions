/**
 * LAW: THE RIVER RECORD COUNTS THE RIVER BETS HE HAD CALLED AND MUCKED (omahaRiverRecordCountsMuckedBets, default
 * OFF; PLO-OWNER lead-9 lane RV 2026-11-27, ported & forensically hardened 2026-12-07).
 *
 * The bettor's own river record inside the people-measured price counted only the river bets he SHOWED. A bettor
 * whose called river bets end in a muck (public: the showdown lists him as mucked) was read from his shown winners
 * alone, as value-heavy, and the Horses folded more to him than to a stranger. With the option on, a river bet that
 * was called and mucked counts as a shown bet that was not value. Public events only; a bet he won uncontested and a
 * bet he folded to a raise are not counted; the people cell is unchanged; raises and re-raised pots are untouched.
 */
import { describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import { enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { saveFastRandom, seedFastRandom } from './HorseEval.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
  handOptionReceiptsOf,
} from './HorseHandOptionReceipts.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  omahaBetReadIncrementsOf,
  omahaBetReadLearn,
  omahaBetReadOwnCellOf,
  omahaBetReadRecencyBlendedMark,
  omahaBetReadReset,
  omahaBetReadWithRecency,
  omahaOwnRecordIncludedHidden,
  omahaOwnRecordKeyOf,
  omahaOwnRecordOf,
} from './HorseOmahaBetRead.js';
import { omahaPeoplePriorShare } from './HorseOmahaFacingBetPeoplePrior.js';
import { FLOP_RAISE_FIXTURE } from './HorseOmahaFlopRaisePriced.test-support.js';
import { omahaRiverRecordCountsMuckedBets } from './HorseOmahaPeoplePriorHidden.js';
import {
  decideRiver,
  learnMuckedRiverBets,
  riverBetHand,
  riverStatesTheOptionReads,
} from './HorseOmahaRiverRecordMuckedBets.test-support.js';
import { OPTION_SHADOW_STAGE, optionShadowStageInScope } from './HorseOptionShadowStage.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import {
  ownReferenceOf,
  potFraction,
  recordKeyDifferences,
  withRecordCensus,
} from './HorseRecordKey.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (text: string): Card[] => {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2)
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1]] });
  return out;
};

const pre = (seat: number, action: string, amount: number) => ({
  stage: 'preflop',
  seat,
  action,
  amount,
});
const SINGLE = [pre(1, 'sb', 1), pre(2, 'bb', 2), pre(1, 'raise', 6), pre(2, 'call', 4)];
const RERAISED = [
  pre(1, 'sb', 1),
  pre(2, 'bb', 2),
  pre(1, 'raise', 6),
  pre(2, 'raise', 18),
  pre(1, 'call', 12),
];

function shownRiverValueHand(
  handKey: string,
  variant: string,
  bettor: string,
  frac: number,
  isValue: boolean,
  handTimestampMs: number
): Record<string, unknown> {
  const board = cards('KhQs8d7c3h');
  const hole = isValue
    ? variant === 'plo4'
      ? cards('KdKcAs4d')
      : cards('KdKcAs4d2h')
    : variant === 'plo4'
      ? cards('Js9c6h5d')
      : cards('Js9c6h5d2s');
  const caller = `caller-${handKey}`;
  const potR = 20;
  const r = Math.round(potR * frac * 100) / 100;
  const act = (userId: string, stage: string, action: string, amount: number, pot: number) => ({
    userId,
    stage,
    action,
    amount,
    origin: 'player',
    timestamp: handTimestampMs,
    publicNode: { pot, toCall: action === 'call' ? amount : 0 },
  });
  return {
    handKey,
    variant,
    mode: 'cash',
    board,
    shown: new Map([[bettor, hole]]),
    handTimestampMs,
    showdown: [
      { user_id: caller, mucked: false },
      { user_id: bettor, mucked: false },
    ],
    actions: [
      act(bettor, 'flop', 'check', 0, 20),
      act(caller, 'flop', 'check', 0, 20),
      act(bettor, 'turn', 'check', 0, 20),
      act(caller, 'turn', 'check', 0, 20),
      act(bettor, 'river', 'bet', r, potR),
      act(caller, 'river', 'call', r, potR + r),
    ],
  };
}

describe('LAW: the river record counts the river bets he had called and mucked', () => {
  it('ships dark: release default off, per-hand receipt registered, shadow stage PLO4/PLO5 river only with parent companions', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain('omahaRiverRecordCountsMuckedBets');
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain('omahaRiverRecordCountsMuckedBets');
    expect(HAND_OPTION_RULE_RECEIPTS.omaha_river_mucked_bets_record_changed).toBe(
      'omahaRiverRecordCountsMuckedBets'
    );
    const stage = OPTION_SHADOW_STAGE.omahaRiverRecordCountsMuckedBets;
    expect(stage).toBeDefined();
    expect(stage!.games).toEqual([4, 5]);
    expect(stage!.streets).toEqual(['river']);
    expect(stage!.companions).toEqual(['omahaFacingBetEv', 'omahaFacingBetPriorIsPeopleMeasured']);
    const p4 = { cards: cards('AsKsQhJd') };
    const p5 = { cards: cards('AsKsQhJd9c') };
    const p6 = { cards: cards('AsKsQhJd9c8s') };
    const p2 = { cards: cards('AsKs') };
    const cashGs = (gameVariant: string, stage: string) => ({
      gameVariant,
      stage,
      gameMode: 'cash',
      boardCount: 1,
      bombPot: false,
    });
    expect(
      optionShadowStageInScope(['omahaRiverRecordCountsMuckedBets'], p4, cashGs('plo4', 'river'))
    ).toEqual(['omahaRiverRecordCountsMuckedBets']);
    expect(
      optionShadowStageInScope(['omahaRiverRecordCountsMuckedBets'], p5, cashGs('plo5', 'river'))
    ).toEqual(['omahaRiverRecordCountsMuckedBets']);
    expect(
      optionShadowStageInScope(['omahaRiverRecordCountsMuckedBets'], p5, cashGs('plo5', 'turn'))
    ).toEqual([]);
    expect(
      optionShadowStageInScope(['omahaRiverRecordCountsMuckedBets'], p5, cashGs('plo5', 'flop'))
    ).toEqual([]);
    expect(
      optionShadowStageInScope(['omahaRiverRecordCountsMuckedBets'], p6, cashGs('plo6', 'river'))
    ).toEqual([]);
    expect(
      optionShadowStageInScope(['omahaRiverRecordCountsMuckedBets'], p2, cashGs('nlh', 'river'))
    ).toEqual([]);
  });

  it('reads only a PLO4 / PLO5 river bet outside a re-raised pot', () => {
    expect(omahaRiverRecordCountsMuckedBets('plo5', 'river', false, SINGLE)).toBe(true);
    expect(omahaRiverRecordCountsMuckedBets('plo4', 'river', false, SINGLE)).toBe(true);
    expect(omahaRiverRecordCountsMuckedBets('plo5', 'river', true, SINGLE)).toBe(false);
    expect(omahaRiverRecordCountsMuckedBets('plo5', 'turn', false, SINGLE)).toBe(false);
    expect(omahaRiverRecordCountsMuckedBets('plo5', 'flop', false, SINGLE)).toBe(false);
    expect(omahaRiverRecordCountsMuckedBets('plo5', 'river', false, RERAISED)).toBe(false);
    expect(omahaRiverRecordCountsMuckedBets('plo6', 'river', false, SINGLE)).toBe(false);
    expect(omahaRiverRecordCountsMuckedBets('nlh', 'river', false, SINGLE)).toBe(false);
  });

  it('a called and mucked river bet is hidden; one won uncontested or folded to a raise is not', () => {
    const riverBet = (outcome: 'mucked' | 'uncontested' | 'folded_to_raise') =>
      omahaBetReadIncrementsOf(riverBetHand('x', 'plo5', 'p', 0.8, outcome) as never).find(
        (i) => i.userId === 'p' && i.street === 'river' && i.bet
      )?.bet;
    expect(riverBet('mucked')?.hidden).toBe(true);
    expect(riverBet('mucked')?.shown).toBe(false);
    expect(riverBet('uncontested')?.hidden).toBe(false);
    expect(riverBet('folded_to_raise')?.hidden).toBe(false);
  });

  it('his river record counts them only when the option asks, as bets that were not value', () => {
    omahaBetReadReset();
    for (let i = 0; i < 5; i++)
      omahaBetReadLearn(riverBetHand(`m${i}`, 'plo5', 'p', 1, 'mucked') as never);
    for (let i = 0; i < 3; i++)
      omahaBetReadLearn(riverBetHand(`u${i}`, 'plo5', 'p', 1, 'uncontested') as never);
    for (const laterBarrel of [false, true]) {
      const off = omahaBetReadOwnCellOf('p', 'plo5', 'river', 1, laterBarrel)!;
      const on = omahaBetReadOwnCellOf('p', 'plo5', 'river', 1, laterBarrel, true)!;
      expect(off.shown).toBe(0);
      expect(omahaOwnRecordIncludedHidden(off)).toBe(false);
      expect(on.shown).toBeCloseTo(5, 6);
      expect(on.value).toBe(0);
      expect(omahaOwnRecordIncludedHidden(on)).toBe(true);
    }
    omahaBetReadReset();
  });

  it('the price: mucked called bets raise his non-core share; the people cell is the same', () => {
    const input = {
      street: 'river' as const,
      potFrac: 0.8,
      isRaise: false,
      multiway: false,
      paid: 8,
      winnable: 18,
      rake: 0,
      twoStreet: false,
    };
    const none = omahaPeoplePriorShare({ ...input, record: null })!;
    const shownOnly = omahaPeoplePriorShare({ ...input, record: { shown: 2, value: 2 } })!;
    const withMucked = omahaPeoplePriorShare({ ...input, record: { shown: 25, value: 2 } })!;
    const nonCore = (r: typeof none) => r.regions!.middle + r.regions!.bottom;
    // today: two shown winners read him as stronger than a stranger
    expect(nonCore(shownOnly)).toBeLessThan(nonCore(none));
    // counted: 23 mucked called bets read him as weaker than a stranger
    expect(nonCore(withMucked)).toBeGreaterThan(nonCore(none));
    expect(withMucked.share).toBeGreaterThan(none.share);
    for (const r of [shownOnly, withMucked]) {
      expect(r.people).toBe(none.people);
      expect(r.peopleN).toBe(none.peopleN);
      expect(r.prior).toBe(none.prior);
    }
  });

  describe('forensic co-activation hardening (recency, own-cell, census, memo, telemetry neutrality)', () => {
    it('co-activation with omahaOwnRecordIsRecencyWeighted: fast-decay tracks mucked river bets with zero OFF/cross-street contamination', () => {
      omahaBetReadReset();
      const t0 = Date.UTC(2026, 11, 1, 0, 0, 0);
      // Phase 1 (old): 8 shown river VALUE bets (so without mucked bets, opponent looks 100% value)
      for (let i = 0; i < 8; i++) {
        omahaBetReadLearn(
          shownRiverValueHand(`old-val-${i}`, 'plo5', 'shifter', 1, true, t0 + i * 60_000) as never
        );
      }
      // Phase 2 (recent, +36h): 10 called-and-mucked river bets (12h half-life decays old value bets heavily)
      const t1 = t0 + 36 * 3_600_000;
      for (let i = 0; i < 10; i++) {
        omahaBetReadLearn(
          riverBetHand(`rec-muck-${i}`, 'plo5', 'shifter', 1, 'mucked', t1 + i * 60_000) as never
        );
      }
      const keyOff = omahaOwnRecordKeyOf({
        game: 'plo5',
        street: 'river',
        size: potFraction(1),
        line: 'any',
        countsHidden: false,
      })!;
      const keyOn = omahaOwnRecordKeyOf({
        game: 'plo5',
        street: 'river',
        size: potFraction(1),
        line: 'any',
        countsHidden: true,
      })!;
      const decisionAtMs = t1 + 15 * 60_000;
      // Flag OFF + recency ON: zero mucked-bet contamination (value/shown remains 1.0)
      const recOff = omahaBetReadWithRecency(
        true,
        () => omahaOwnRecordOf('shifter', keyOff),
        decisionAtMs
      )!;
      expect(recOff.shown).toBeCloseTo(8, 6);
      expect(recOff.value).toBeCloseTo(8, 6);
      expect(omahaOwnRecordIncludedHidden(recOff)).toBe(false);

      // Flag ON + recency OFF (72h undecayed): 8 value / 18 total (~0.444)
      const fullOn = omahaOwnRecordOf('shifter', keyOn)!;
      expect(fullOn.shown).toBeCloseTo(18, 6);
      expect(fullOn.value).toBeCloseTo(8, 6);
      expect(omahaOwnRecordIncludedHidden(fullOn)).toBe(true);

      // Flag ON + recency ON: fast layer sees recent mucked river bets -> strictly lower value share than undecayed 72h
      const recOn = omahaBetReadWithRecency(
        true,
        () => omahaOwnRecordOf('shifter', keyOn),
        decisionAtMs
      )!;
      expect(omahaOwnRecordIncludedHidden(recOn)).toBe(true);
      expect(recOn.value / recOn.shown).toBeLessThan(fullOn.value / fullOn.shown - 0.1);
      omahaBetReadReset();
    });

    it('street-scoped pooledZ2: flop/turn hidden bets never leak into a river read when bettor has 0 mucked river bets', () => {
      omahaBetReadReset();
      const t0 = Date.UTC(2026, 11, 1, 0, 0, 0);
      // Learn 6 old shown river value bets + 4 recent shown river bluffs (0 mucked river bets)
      for (let i = 0; i < 6; i++) {
        omahaBetReadLearn(
          shownRiverValueHand(`rv-old-${i}`, 'plo5', 'clean', 1, true, t0 + i * 60_000) as never
        );
      }
      const t1 = t0 + 24 * 3_600_000;
      for (let i = 0; i < 4; i++) {
        omahaBetReadLearn(
          shownRiverValueHand(`rv-new-${i}`, 'plo5', 'clean', 1, false, t1 + i * 60_000) as never
        );
      }
      // Also learn 15 recent TURN give-up hidden bets (flop/turn hidden, NEVER river!)
      for (let i = 0; i < 15; i++) {
        const ts = t1 + (10 + i) * 60_000;
        omahaBetReadLearn({
          handKey: `turn-gu-${i}`,
          variant: 'plo5',
          mode: 'cash',
          board: null,
          shown: new Map(),
          handTimestampMs: ts,
          showdown: [],
          actions: [
            {
              userId: 'clean',
              stage: 'flop',
              action: 'check',
              amount: 0,
              origin: 'player',
              timestamp: ts,
            },
            {
              userId: 'other',
              stage: 'flop',
              action: 'check',
              amount: 0,
              origin: 'player',
              timestamp: ts,
            },
            {
              userId: 'clean',
              stage: 'turn',
              action: 'bet',
              amount: 16,
              origin: 'player',
              timestamp: ts,
              publicNode: { pot: 20, toCall: 0 },
            },
            {
              userId: 'other',
              stage: 'turn',
              action: 'call',
              amount: 16,
              origin: 'player',
              timestamp: ts,
              publicNode: { pot: 36, toCall: 16 },
            },
            {
              userId: 'clean',
              stage: 'river',
              action: 'check',
              amount: 0,
              origin: 'player',
              timestamp: ts,
            },
            {
              userId: 'other',
              stage: 'river',
              action: 'bet',
              amount: 30,
              origin: 'player',
              timestamp: ts,
              publicNode: { pot: 52, toCall: 0 },
            },
            {
              userId: 'clean',
              stage: 'river',
              action: 'fold',
              amount: 0,
              origin: 'player',
              timestamp: ts,
              publicNode: { pot: 82, toCall: 30 },
            },
          ],
        } as never);
      }
      const keyOff = omahaOwnRecordKeyOf({
        game: 'plo5',
        street: 'river',
        size: potFraction(1),
        line: 'any',
        countsHidden: false,
      })!;
      const keyOn = omahaOwnRecordKeyOf({
        game: 'plo5',
        street: 'river',
        size: potFraction(1),
        line: 'any',
        countsHidden: true,
      })!;
      const decisionAtMs = t1 + 30 * 60_000;
      const rOff = omahaBetReadWithRecency(
        true,
        () => omahaOwnRecordOf('clean', keyOff),
        decisionAtMs
      )!;
      const rOn = omahaBetReadWithRecency(
        true,
        () => omahaOwnRecordOf('clean', keyOn),
        decisionAtMs
      )!;
      expect(rOn.shown).toBe(rOff.shown);
      expect(rOn.value).toBe(rOff.value);
      expect(omahaOwnRecordIncludedHidden(rOn)).toBe(false);
      omahaBetReadReset();
    });

    it('co-activation with omahaRecordReadsItsOwnCell + record census: exact like-with-like shownAndHidden agreement and zero orphan keys', () => {
      omahaBetReadReset();
      const t0 = Date.UTC(2026, 11, 1, 0, 0, 0);
      const { census } = withRecordCensus(() => {
        // Population of other persons: 14 shown river bets (8 value, 6 bluff) + 4 mucked river bets -> 18 total
        for (let i = 0; i < 14; i++) {
          omahaBetReadLearn(
            shownRiverValueHand(
              `pop-s-${i}`,
              'plo5',
              `pop-${i % 5}`,
              1,
              i < 8,
              t0 + i * 60_000
            ) as never
          );
        }
        for (let i = 0; i < 4; i++) {
          omahaBetReadLearn(
            riverBetHand(
              `pop-m-${i}`,
              'plo5',
              `pop-${i}`,
              1,
              'mucked',
              t0 + (20 + i) * 60_000
            ) as never
          );
        }
        // Bettor: 2 shown value + 10 mucked river bets
        for (let i = 0; i < 2; i++) {
          omahaBetReadLearn(
            shownRiverValueHand(
              `bet-s-${i}`,
              'plo5',
              'mucker',
              1,
              true,
              t0 + (30 + i) * 60_000
            ) as never
          );
        }
        for (let i = 0; i < 10; i++) {
          omahaBetReadLearn(
            riverBetHand(
              `bet-m-${i}`,
              'plo5',
              'mucker',
              1,
              'mucked',
              t0 + (40 + i) * 60_000
            ) as never
          );
        }
        const key = omahaOwnRecordKeyOf({
          game: 'plo5',
          street: 'river',
          size: potFraction(1),
          line: 'any',
          countsHidden: true,
        })!;
        const rec = omahaOwnRecordOf('mucker', key, true)!;
        const ownRef = ownReferenceOf(rec)!;
        expect(ownRef).not.toBeNull();
        // Exact like-with-like key match (including counts: 'shownAndHidden')
        expect(ownRef.key.counts).toBe('shownAndHidden');
        expect(recordKeyDifferences(rec.key, ownRef.key)).toEqual([]);
        // Population cell counts other persons' shown (14) + mucked (4) = 18; value = 8 -> non-value = 10/18
        expect(ownRef.value).toBeCloseTo(10 / 18, 6);
        // Bettor's cell counts shown (2) + mucked (10) = 12; value = 2 -> non-value = 10/12 > 10/18
        expect(rec.shown).toBeCloseTo(12, 6);
        expect(rec.value).toBeCloseTo(2, 6);
        const priced = omahaPeoplePriorShare({
          street: 'river',
          potFrac: 1,
          isRaise: false,
          multiway: false,
          paid: 10,
          winnable: 20,
          rake: 0,
          twoStreet: false,
          record: rec,
        })!;
        expect(priced.ownCellRead).toBe(true);
        expect(priced.shown).toBeCloseTo(12, 6);
      });
      // Every read key has a written key class (zero orphans)
      const classOf = (k: string) => {
        const [store, , street, line, , , , counts] = k.split('|');
        return `${store}|${street}|${line}|${counts}`;
      };
      const written = new Set([...census.written].map(classOf));
      const orphans = [...census.read].map(classOf).filter((k) => !written.has(k));
      expect(orphans).toEqual([]);
      // Every comparison in this run was like-with-like
      expect(
        census.comparisons.filter(
          (c) => !c.record || recordKeyDifferences(c.record, c.reference).length > 0
        )
      ).toEqual([]);
      omahaBetReadReset();
    });
  });

  describe('the engine, on committed real heads-up river facing-bet states', () => {
    enableBrainTelemetry();
    const states = riverStatesTheOptionReads(12);

    it('there are states the option reads', () => {
      expect(states.length).toBeGreaterThanOrEqual(6);
    });

    it('with no mucked bet in his record the option changes nothing and names nothing', () => {
      for (const s of states) {
        const off = withDecisionFireScope(() => decideRiver(s, false, true, 0));
        const on = withDecisionFireScope(() => decideRiver(s, true, true, 0));
        expect(on.value.action).toBe(off.value.action);
        expect(on.value.amount).toBe(off.value.amount);
        expect(on.fired.has('omaha_river_mucked_bets_record_read')).toBe(false);
        expect(on.fired.has('omaha_river_mucked_bets_record_changed')).toBe(false);
      }
    });

    it('off never reads them; on only ever moves a fold to a call, names per-hand receipts on changes, stays memo-safe & telemetry-neutral', () => {
      let moved = 0;
      for (const s of states) {
        const off = withDecisionFireScope(() => decideRiver(s, false, true, 6));
        const on = withDecisionFireScope(() => decideRiver(s, true, true, 6));
        expect(off.fired.has('omaha_river_mucked_bets_record_read')).toBe(false);
        expect(off.fired.has('omaha_river_mucked_bets_record_changed')).toBe(false);
        expect(on.fired.has('omaha_river_mucked_bets_record_read')).toBe(true);
        const handReceipts = handOptionReceiptsOf(on.ruleReceipts) ?? [];
        if (on.value.action !== off.value.action) {
          moved++;
          expect(off.value.action).toBe('fold');
          expect(on.value.action).toBe('call');
          expect(on.fired.has('omaha_river_mucked_bets_record_changed')).toBe(true);
          expect(handReceipts.some((r) => r.option === 'omahaRiverRecordCountsMuckedBets')).toBe(
            true
          );
        } else {
          expect(on.fired.has('omaha_river_mucked_bets_record_changed')).toBe(false);
        }
      }
      // Telemetry neutrality & RNG preservation & memo isolation on the same player/gs objects
      const sample = states[0]!;
      const pObj = structuredClone(sample.player);
      const gsObj = structuredClone(sample.gs) as HorseGameStateV2;
      const bettor = (gsObj.players ?? []).find(
        (p) => p.seat !== (pObj as SeatPlayer).seat && !p.is_folded
      )!;
      HorseMind.reset();
      omahaBetReadReset();
      learnMuckedRiverBets(String(gsObj.gameVariant ?? '').toLowerCase(), bettor.user_id, 6);
      const baseOpts = {
        ...FLOP_RAISE_FIXTURE.opts,
        omahaFacingBetPriorIsPeopleMeasured: true,
        omahaOwnRecordIsRecencyWeighted: true,
      };
      // Memo check: off then on with identical object references must not leak stale memo
      seedFastRandom(7);
      const dOffSameRef = HorseLogic.decide(
        pObj,
        gsObj,
        'grinder' as never,
        { tightness: 0.98, aggression: 1.18, bluffFreq: 0.91, sizingMultiplier: 0.94 } as never,
        {
          ...baseOpts,
          omahaRiverRecordCountsMuckedBets: false,
          telemetry: false,
        } as never
      );
      seedFastRandom(7);
      const markBeforeSilent = omahaBetReadRecencyBlendedMark();
      const dOnSilent = HorseLogic.decide(
        pObj,
        gsObj,
        'grinder' as never,
        { tightness: 0.98, aggression: 1.18, bluffFreq: 0.91, sizingMultiplier: 0.94 } as never,
        {
          ...baseOpts,
          omahaRiverRecordCountsMuckedBets: true,
          telemetry: false,
        } as never
      );
      const rngSilent = saveFastRandom();
      const markDeltaSilent = omahaBetReadRecencyBlendedMark() - markBeforeSilent;
      // Re-run with fresh objects + telemetry=true: decision, RNG state, and recency blend count must match
      seedFastRandom(7);
      const markBeforeLoud = omahaBetReadRecencyBlendedMark();
      const loud = withDecisionFireScope(() =>
        HorseLogic.decide(
          structuredClone(sample.player),
          structuredClone(sample.gs) as HorseGameStateV2,
          'grinder' as never,
          { tightness: 0.98, aggression: 1.18, bluffFreq: 0.91, sizingMultiplier: 0.94 } as never,
          {
            ...baseOpts,
            omahaRiverRecordCountsMuckedBets: true,
            telemetry: true,
          } as never
        )
      );
      const rngLoud = saveFastRandom();
      const markDeltaLoud = omahaBetReadRecencyBlendedMark() - markBeforeLoud;
      expect(loud.value.action).toBe(dOnSilent.action);
      expect(loud.value.amount).toBe(dOnSilent.amount);
      expect(rngLoud).toBe(rngSilent);
      expect(markDeltaLoud).toBe(markDeltaSilent);
      expect(loud.fired.has('omaha_river_mucked_bets_record_read')).toBe(true);
      expect(dOffSameRef.action === 'fold' || dOffSameRef.action === 'call').toBe(true);
      console.info(`[river mucked bets] ${states.length} states, ${moved} folds became calls`);
    });
  });
});
