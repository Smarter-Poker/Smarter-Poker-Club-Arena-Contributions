/**
 * THE TOURNAMENT DECISION RECORD (PLO-OWNER lead-14 worker MTTBET, 2026-12-04). The NLH tournament audit
 * (plo-lead7-01TLQer8/l14-nlh-mtt/AUDIT.md A2) could read every public fact of a Horse's tournament decision but not
 * (1) which roll, rule or option decided it, (2) the bubble factor the engine used, (3) the payout ladder. This is
 * the one definition of what a tournament decision's journal record now carries about them:
 *
 *   decidedBy     the sources the decision noted, in order (BrainTelemetry.noteDecisionSource: the v57 tournament
 *                 barrel-intent, continuation and give-up rolls, holdemTournamentFirstBetIsPricedOnPeople), then the
 *                 receipted rules that changed it (rule receipts, already on the record, named again here so one
 *                 field answers "what decided this tournament decision"). Empty: the brain's own path, no listed
 *                 source fired.
 *   payout        'chips' (no pay jump live: chip EV is the measure), 'pay_jump' (live and priceable), 'unknown'
 *                 (live and not priceable: satellite / PKO / mystery at a pay jump, or inputs missing) — the
 *                 engine's own reading (HorseLogic.postflopWagerPayoutPrice), never a new model.
 *   bubbleFactor  the factor an engine reader computed in this decision (payJumpBubbleFactor), with the risk it was
 *                 read at; null when none was read. Never computed only to be recorded.
 *   ladder        a pointer: tournament id, players left, places paid and a digest of the payout percentages the
 *                 decision saw (the ladder itself is tournaments.payout_structure and the journaled snapshot).
 *
 * PRIVATE: the decision journal only (and, for options that change an action, the per-hand option receipts). Never the
 * public hand_history node, which every player dealt into the hand can read. Pure and total: never throws, reads
 * nothing but its arguments, changes no decision.
 */
import type { SeatPlayer } from '../types.js';
import type { DecisionRuleReceipt, DecisionTournamentNote } from './BrainTelemetry.js';
import { postflopWagerPayoutPrice, type HorseGameStateV2 } from './HorseLogic.js';

export interface HorseTournamentDecisionRecord {
  decidedBy: string[];
  payout: 'chips' | 'pay_jump' | 'unknown';
  bubbleFactor: number | null;
  bubbleRiskChips: number | null;
  ladder: {
    tournamentId: string | null;
    playersLeft: number | null;
    spotsPaid: number | null;
    payoutDigest: string | null;
  };
}

/** FNV-1a 32-bit of the payout percentages, in order: equal ladders give equal digests. */
export function payoutLadderDigest(pct: readonly unknown[] | null | undefined): string | null {
  if (!Array.isArray(pct) || pct.length === 0) return null;
  let h = 0x811c9dc5;
  const text = pct
    .map((x) => (typeof x === 'number' && Number.isFinite(x) ? String(x) : '?'))
    .join(',');
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `fnv1a32:${h.toString(16).padStart(8, '0')}:${pct.length}`;
}

/** The record of one tournament decision, or undefined for a decision that is not in a tournament. */
export function horseTournamentDecisionRecord(
  gs: HorseGameStateV2 | null | undefined,
  player: SeatPlayer | null | undefined,
  note: DecisionTournamentNote | undefined,
  ruleReceipts: readonly DecisionRuleReceipt[] | undefined
): HorseTournamentDecisionRecord | undefined {
  try {
    if (!gs || !player) return undefined;
    // a tournament decision: the mode the table states, else a tournament context present
    if (gs.gameMode ? gs.gameMode !== 'tournament' : gs.tournament == null) return undefined;
    const t = gs.tournament;
    let payout: HorseTournamentDecisionRecord['payout'] = 'unknown';
    if (gs.bigBlind > 0 && Number.isFinite(player.stack)) {
      const p = postflopWagerPayoutPrice(gs, player.stack / gs.bigBlind, player.user_id);
      payout = p === 'chips' ? 'chips' : p === 'unknown' ? 'unknown' : 'pay_jump';
    }
    const decidedBy = [...(note?.sources ?? []), ...(ruleReceipts ?? []).map((r) => r.receipt)];
    return {
      decidedBy,
      payout,
      bubbleFactor: note?.bubbleFactor ?? null,
      bubbleRiskChips: note?.bubbleRiskChips ?? null,
      ladder: {
        tournamentId: typeof t?.tournamentId === 'string' ? t.tournamentId : null,
        playersLeft: typeof t?.playersLeft === 'number' ? t.playersLeft : null,
        spotsPaid: typeof t?.spotsPaid === 'number' ? t.spotsPaid : null,
        payoutDigest: payoutLadderDigest(t?.payoutPct as readonly unknown[] | undefined),
      },
    };
  } catch {
    return undefined;
  }
}
