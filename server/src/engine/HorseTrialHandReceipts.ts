/**
 * THE TRIAL'S PER-DECISION RECEIPTS, HAND SIDE (2026-12-03, PLO-OWNER lead-14 worker TRIAL; HorseOptionTrial.ts).
 *
 * A worker's reply carries one trial receipt for a decision inside a running trial (arm, the option's verdict before
 * and after, applied: action kinds only). The table keeps it when the decision's action is ACCEPTED, with two public
 * numbers read at that moment: the action's ordinal in the hand's full action list (the list hand_history.actions
 * saves) and the chips the hand's Horses had put in before it. After the hand is saved the rows are written to
 * public.ca_horse_trial_receipts (services/HorseTrialReceipts.ts), for a hand a person was dealt into only, with
 *   from_node_chips = sum over the hand's Horses of (paid to them - put in by them over the hand) + put in before the node
 * i.e. the Horses' summed net from that action to the end of the hand: the trial's outcome per eligible node.
 * No card, equity, seat or person id reaches a row. Nothing here is read to decide or to act.
 */
import {
  OPTION_TRIAL_KINDS,
  type OptionTrialKind,
  type OptionTrialReceipt,
} from './HorseOptionTrial.js';

export interface HandTrialReceipt extends OptionTrialReceipt {
  /** Index of the accepted action in the hand's full action list. */
  readonly actionOrdinal: number;
  /** Chips the hand's Horses had put in before the action (blinds and antes included). */
  readonly horseInvestedBefore: number;
}

/** At most this many receipts per hand (a hand has far fewer Horse decisions). */
export const HAND_TRIAL_RECEIPTS_MAX = 128;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PLAIN = /^[A-Za-z][A-Za-z0-9]{0,62}$/;
const KINDS: ReadonlySet<string> = new Set<string>([...OPTION_TRIAL_KINDS, 'other']);

/** A reply's receipt rebuilt from its closed fields, or null when it is not exactly one. Never throws. */
export function trialReceiptFrom(value: unknown): OptionTrialReceipt | null {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const v = value as Record<string, unknown>;
    if (
      typeof v.trialId !== 'string' ||
      !UUID.test(v.trialId) ||
      typeof v.option !== 'string' ||
      !PLAIN.test(v.option) ||
      (v.arm !== 'on' && v.arm !== 'off') ||
      typeof v.before !== 'string' ||
      !KINDS.has(v.before) ||
      typeof v.after !== 'string' ||
      !KINDS.has(v.after) ||
      typeof v.sizeChanged !== 'boolean' ||
      typeof v.applied !== 'boolean' ||
      typeof v.unread !== 'boolean'
    )
      return null;
    return {
      trialId: v.trialId,
      option: v.option,
      arm: v.arm,
      before: v.before as OptionTrialKind,
      after: v.after as OptionTrialKind,
      sizeChanged: v.sizeChanged,
      applied: v.applied,
      unread: v.unread,
    };
  } catch {
    return null;
  }
}

/** Keeps an accepted decision's receipt with its node. Total: a malformed receipt or node is dropped. */
export function noteHandTrialReceipt(
  list: HandTrialReceipt[],
  receipt: unknown,
  node: { actionOrdinal: number; horseInvestedBefore: number } | null
): void {
  try {
    const r = trialReceiptFrom(receipt);
    if (!r || !node || list.length >= HAND_TRIAL_RECEIPTS_MAX) return;
    if (!Number.isSafeInteger(node.actionOrdinal) || node.actionOrdinal < 0) return;
    if (!Number.isFinite(node.horseInvestedBefore) || node.horseInvestedBefore < 0) return;
    list.push({
      ...r,
      actionOrdinal: node.actionOrdinal,
      horseInvestedBefore: node.horseInvestedBefore,
    });
  } catch {
    /* evidence only */
  }
}

/** Chips the listed Horses have put in so far (a missing entry is 0). */
export function horsesInvested(
  contributions: ReadonlyMap<string, number>,
  horseIds: Iterable<string>
): number {
  let sum = 0;
  for (const id of horseIds) {
    const v = Number(contributions.get(id) ?? 0);
    if (Number.isFinite(v)) sum += v;
  }
  return sum;
}

export interface TrialReceiptRow {
  hand_id: string;
  trial_id: string;
  option: string;
  arm: 'on' | 'off';
  action_ordinal: number;
  verdict_before: string;
  verdict_after: string;
  size_changed: boolean;
  applied: boolean;
  unread: boolean;
  from_node_chips: number;
  big_blind: number;
}

const cents = (v: number): number => Math.round(v * 100) / 100;

/**
 * The rows of one saved hand. `paid`: each player's total paid from the pots (hand_history winners), `contributions`:
 * each player's total put in over the hand (blinds and antes included), `roster`: who is a Horse. Empty when the hand
 * has no Horse, no person, no receipt, or numbers that cannot be read.
 */
export function trialReceiptRows(
  handId: string,
  receipts: readonly HandTrialReceipt[] | null | undefined,
  hand: {
    paid: ReadonlyArray<{ userId: string; amount: number }>;
    contributions: ReadonlyMap<string, number> | null | undefined;
    roster: ReadonlyArray<{ userId: string; isHorse: boolean }> | null | undefined;
    bigBlind: number;
  }
): TrialReceiptRow[] {
  try {
    if (typeof handId !== 'string' || !UUID.test(handId.toLowerCase())) return [];
    if (!receipts?.length || !hand.contributions || !hand.roster) return [];
    const horses = hand.roster.filter((p) => p.isHorse === true).map((p) => p.userId);
    if (horses.length === 0 || !hand.roster.some((p) => p.isHorse === false)) return [];
    const isHorse = new Set(horses);
    let paid = 0;
    for (const w of hand.paid)
      if (isHorse.has(w.userId) && Number.isFinite(Number(w.amount))) paid += Number(w.amount);
    const net = paid - horsesInvested(hand.contributions, horses);
    const bb = Number(hand.bigBlind);
    if (!Number.isFinite(net) || !(bb > 0)) return [];
    const seen = new Set<string>();
    const rows: TrialReceiptRow[] = [];
    for (const r of receipts) {
      const key = `${r.trialId}:${r.actionOrdinal}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({
        hand_id: handId.toLowerCase(),
        trial_id: r.trialId,
        option: r.option,
        arm: r.arm,
        action_ordinal: r.actionOrdinal,
        verdict_before: r.before,
        verdict_after: r.after,
        size_changed: r.sizeChanged,
        applied: r.applied,
        unread: r.unread,
        from_node_chips: cents(net + r.horseInvestedBefore),
        big_blind: bb,
      });
    }
    return rows;
  } catch {
    return [];
  }
}
