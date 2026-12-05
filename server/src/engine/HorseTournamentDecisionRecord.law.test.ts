/**
 * LAW: A TOURNAMENT DECISION SAYS WHAT DECIDED IT (PLO-OWNER lead-14 worker MTTBET 2026-12-04; the NLH tournament
 * audit could not read the deciding roll / rule / option, the bubble factor or the payout ladder). A tournament
 * decision's record (HorseTournamentDecisionRecord, written by workerRuntime onto the decision journal record) names its
 * sources in order (the v57 tournament rolls, holdemTournamentFirstBetIsPricedOnPeople, receipted rules), its payout
 * state, the bubble factor an engine reader used, and a pointer to the payout ladder; a cash decision has none; the
 * record changes no decision. Each part is mutation-checked: a roll site that stops noting fails here, an option that
 * stops noting fails here, the journal field that is dropped fails here.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  enableBrainTelemetry,
  noteDecisionBubbleFactor,
  noteDecisionSource,
  decisionTournamentNoteSoFar,
  withDecisionFireScope,
  withSecondLookFireCapture,
} from './BrainTelemetry.js';
import {
  horseTournamentDecisionRecord,
  payoutLadderDigest,
} from './HorseTournamentDecisionRecord.js';
import {
  holdemTourneyFirstBetDecide,
  loadHoldemTourneyFirstBetNodes,
} from './HorseHoldemTournamentFirstBetIsPricedOnPeople.test-support.js';

const ON = { holdemTournamentFirstBetIsPricedOnPeople: true };

describe('LAW: a tournament decision says what decided it (HorseTournamentDecisionRecord)', () => {
  const nodes = loadHoldemTourneyFirstBetNodes();
  it('the note is scoped: nothing outside a decision scope; a second look keeps its own; bounded', () => {
    enableBrainTelemetry();
    noteDecisionSource('outside');
    expect(decisionTournamentNoteSoFar()).toBeUndefined();
    const r = withDecisionFireScope(() => {
      noteDecisionSource('fast');
      noteDecisionBubbleFactor(1.4, 120);
      withSecondLookFireCapture(() => noteDecisionSource('deep'));
      for (let i = 0; i < 40; i++) noteDecisionSource(`x${i}`);
      return 0;
    });
    expect(r.tournamentNote.sources[0]).toBe('fast');
    expect(r.tournamentNote.sources).not.toContain('deep');
    expect(r.tournamentNote.sources.length).toBe(16);
    expect(r.tournamentNote.bubbleFactor).toBe(1.4);
    expect(r.tournamentNote.bubbleRiskChips).toBe(120);
  });
  it('real tournament decisions note their sources: the v57 barrel-intent roll (option off, mind on) and the priced first bet (on)', () => {
    const sources = new Set<string>();
    for (const n of nodes)
      for (const s of [1, 2, 3, 4, 5]) {
        const off = holdemTourneyFirstBetDecide(n, n.tag === 'roll' ? { mind: true } : {}, s);
        for (const x of off.note?.sources ?? []) sources.add(x);
        if (n.tag.startsWith('bet_') && n.tag !== 'bet_river') {
          const on = holdemTourneyFirstBetDecide(n, ON, s);
          expect(on.note?.sources, `${n.k}`).toContain('holdem_tourney_first_bet_priced_bet');
        }
      }
    expect(
      [...sources].some((x) => x.startsWith('v57_')),
      [...sources].join(',')
    ).toBe(true);
  }, 300_000);
  it('each v57 tournament roll site notes itself right after its draw (source)', () => {
    const src = readFileSync(join(__dirname, 'HorseLogic.ts'), 'utf8');
    expect(src).toMatch(
      /intent = fastRandom\(\) < \(tourneyAggro \? 0\.5 : 0\.35\);\s*if \(tourneyAggro && tele15\) noteDecisionSource\('v57_barrel_intent_roll'\);/
    );
    expect(src).toMatch(
      /const continues39 = roll39 < continueP39 \* outlookMul39;\s*if \(tourneyAggro && tele15\) noteDecisionSource\('v57_continuation_roll'\);/
    );
    expect(src).toMatch(
      /fastRandom\(\) < \(tourneyAggro \? 0\.65 : 0\.8\)\) \{\s*if \(tourneyAggro && tele15\) noteDecisionSource\('v57_give_up_roll'\);/
    );
  });
  it('the record: tournament only; sources, then receipted rules; payout state; ladder pointer', () => {
    const n = nodes.find((x) => x.tag.startsWith('bet_') && x.tag !== 'bet_river')!;
    const rec = horseTournamentDecisionRecord(
      n.gs,
      n.player,
      { sources: ['v57_give_up_roll'], bubbleFactor: null, bubbleRiskChips: null },
      [
        {
          receipt: 'holdem_tourney_first_bet_priced_bet',
          before: { action: 'check', amount: null },
          after: { action: 'bet', amount: 9 },
        },
      ]
    )!;
    expect(rec.decidedBy).toEqual(['v57_give_up_roll', 'holdem_tourney_first_bet_priced_bet']);
    expect(['chips', 'pay_jump', 'unknown']).toContain(rec.payout);
    expect(rec.ladder.spotsPaid).toBe(n.gs.tournament?.spotsPaid ?? null);
    expect(rec.ladder.payoutDigest).toBe(payoutLadderDigest(n.gs.tournament?.payoutPct ?? null));
    const cash = { ...structuredClone(n.gs), gameMode: 'cash' as const, tournament: undefined };
    expect(
      horseTournamentDecisionRecord(cash as never, n.player, undefined, undefined)
    ).toBeUndefined();
    expect(payoutLadderDigest([50, 30, 20])).toBe(payoutLadderDigest([50, 30, 20]));
    expect(payoutLadderDigest([50, 30, 20])).not.toBe(payoutLadderDigest([50, 20, 30]));
    expect(payoutLadderDigest([])).toBeNull();
  });
  it('the record changes no decision: the same decide with and without a scope plays the same action', () => {
    for (const n of nodes)
      for (const opts of [{}, ON]) {
        const scoped = holdemTourneyFirstBetDecide(n, opts, 3);
        const plain = holdemTourneyFirstBetDecide(n, opts, 3, false, false);
        expect({ a: scoped.decision.action, x: scoped.decision.amount }).toEqual({
          a: plain.decision.action,
          x: plain.decision.amount,
        });
      }
  }, 300_000);
  it('the worker journals the record on tournament decisions only (source)', () => {
    const src = readFileSync(join(__dirname, 'horseDecision', 'workerRuntime.ts'), 'utf8');
    expect(src).toMatch(
      /const tournamentDecision = horseTournamentDecisionRecord\(\s*request\.gameState,\s*request\.player,\s*decisionTournamentNoteSoFar\(\),\s*ruleReceipts\s*\)/
    );
    expect(src).toMatch(/\.\.\.\(tournamentDecision \? \{ tournamentDecision \} : \{\}\)/);
  });
});
