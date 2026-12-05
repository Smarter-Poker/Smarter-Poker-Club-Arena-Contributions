/**
 * LAW: THE PAY-JUMP READER RECORDS THE BUBBLE FACTOR IT USED (PLO-OWNER lead-15 HARDEN15, 2026-12-05; follow-up to
 * #12663). The tournament decision record (HorseTournamentDecisionRecord) names the bubble factor an engine reader
 * used in a decision. That number reaches the record only because payJumpBubbleFactor (HorseLogic) copies it into the
 * open decision's note (BrainTelemetry.noteDecisionBubbleFactor). #12663's law checked the note's scoping with a
 * hand-made call and the roll sites by source text; nothing failed if the real reader stopped recording. This law
 * runs the real reader and a real decision that reads it:
 *  1. a live pay jump (an 86-entrant final table, in the money): the reader returns a factor above 1, and the open
 *     decision's note holds exactly that factor and the risk it was read at;
 *  2. no pay jump live (far from the money): the reader returns null and the note holds no factor (a factor is never
 *     computed only to be recorded);
 *  3. a real decision that reads it (the call against a jam, nashPushFoldIcm on) leaves the factor on its note, and
 *     the record built from that note carries it;
 *  4. outside a decision scope the reader still prices and records nothing.
 * Mutation-checked: removing the note call from payJumpBubbleFactor fails 1 and 3; recording the raw factor instead
 * of the payout-weighted one fails 1.
 */
import { describe, expect, it } from 'vitest';
import {
  decisionTournamentNoteSoFar,
  enableBrainTelemetry,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import { payJumpBubbleFactor } from './HorseLogic.js';
import { withIcmBustPaysPlace } from './IcmModel.js';
import { horseTournamentDecisionRecord } from './HorseTournamentDecisionRecord.js';
import { buildSpot, callSpot, decideSeeds } from './AShortStackJamPricesThePayJump.test-support.js';

const RISK = 25_000;

describe('LAW: the pay-jump reader records the bubble factor it used', () => {
  it('a live pay jump: the note holds exactly the factor the reader returned, and its risk', () => {
    enableBrainTelemetry();
    const { gs, hero } = buildSpot();
    const r = withDecisionFireScope(() =>
      withIcmBustPaysPlace(true, () =>
        payJumpBubbleFactor(gs, hero.stack / gs.bigBlind, hero.user_id, RISK)
      )
    );
    expect(r.value).not.toBeNull();
    expect(r.value!).toBeGreaterThan(1);
    expect(r.tournamentNote.bubbleFactor).toBe(r.value);
    expect(r.tournamentNote.bubbleRiskChips).toBe(RISK);
  });

  it('no pay jump live: no factor is read and none is recorded', () => {
    enableBrainTelemetry();
    const { gs, hero } = buildSpot({
      tournament: {
        playersLeft: 80,
        spotsPaid: 13,
        inMoney: false,
        nearBubble: false,
        handForHand: false,
        handForHandExpected: false,
      },
    });
    const r = withDecisionFireScope(() =>
      withIcmBustPaysPlace(true, () =>
        payJumpBubbleFactor(gs, hero.stack / gs.bigBlind, hero.user_id, RISK)
      )
    );
    expect(r.value).toBeNull();
    expect(r.tournamentNote.bubbleFactor).toBeNull();
    expect(r.tournamentNote.bubbleRiskChips).toBeNull();
  });

  it('a real decision that reads the pay jump leaves its factor on the note and on the record', () => {
    enableBrainTelemetry();
    let seen = 0;
    for (const hand of ['AKo', 'T9s', '77o', 'A8o', 'KQo']) {
      const { gs, hero } = buildSpot(callSpot(hand));
      // one seeded decision of the real engine (decideSeeds builds the same spot), inside a decision scope
      const r = withDecisionFireScope(() =>
        decideSeeds(callSpot(hand), 1, { nashPushFoldIcm: true, icmBustPaysPlace: true })
      );
      expect(r.value[0], hand).not.toMatch(/^throw/);
      const f = r.tournamentNote.bubbleFactor;
      if (f === null) continue;
      seen++;
      expect(f, hand).toBeGreaterThan(1);
      const rec = horseTournamentDecisionRecord(gs, hero, r.tournamentNote, r.ruleReceipts)!;
      expect(rec.bubbleFactor, hand).toBe(f);
      expect(rec.ladder.spotsPaid, hand).toBe(gs.tournament?.spotsPaid ?? null);
    }
    expect(seen).toBeGreaterThan(0);
  });

  it('outside a decision scope the reader prices and records nothing', () => {
    enableBrainTelemetry();
    const { gs, hero } = buildSpot();
    const f = withIcmBustPaysPlace(true, () =>
      payJumpBubbleFactor(gs, hero.stack / gs.bigBlind, hero.user_id, RISK)
    );
    expect(f).not.toBeNull();
    expect(decisionTournamentNoteSoFar()).toBeUndefined();
  });
});
