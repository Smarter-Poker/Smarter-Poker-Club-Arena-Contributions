import type { DeckCard } from './deckCards';
import type { ReplayModel } from './handReplay';
import type { ReplayFrame } from './replayFrames';
import { preflopHoleLabel } from './replayMotion';

/**
 * "Run 1 Two Pair · Run 2 Flush" for a seat on a multi-board hand, from the
 * showdown rows (one per board and half). Null when the seat has no rows.
 */
export function perRunHandLabel(model: ReplayModel, userId: string): string | null {
  const rows = model.showdown
    .filter((r) => r.userId === userId && !r.low && r.handName)
    .sort((a, b) => a.boardIndex - b.boardIndex);
  if (rows.length === 0) return null;
  return rows
    .map((r) => {
      const low = model.showdown.find(
        (x) => x.userId === userId && x.low && x.boardIndex === r.boardIndex && x.handName
      );
      return `Run ${r.boardIndex + 1} ${r.handName}${low ? ` · ${low.handName}` : ''}`;
    })
    .join(' · ');
}

/**
 * The made hand a seat's cards show on THIS frame's street: the model's own
 * per-street evaluation (the same evaluator that names the showdown), the
 * showdown's name on the final frame, and before the flop the holding itself.
 */
export function madeLabelFor(
  model: ReplayModel,
  frame: ReplayFrame,
  userId: string,
  hole: DeckCard[] | null
): string | null {
  if (!hole || hole.length === 0) return null;
  if (frame.key === 'deal' || frame.streetKey === 'preflop') return preflopHoleLabel(hole);
  /* EVERY BOARD ON THE SHOWDOWN FRAME (2026-09-13). The per-street evaluation
     is against board one, which is every board until the all-in - the runs
     share that prefix. On the frame that shows the runs side by side a seat
     that reads one board's hand under three boards is a mislabel; there the
     per-board record names each run. */
  if (frame.isShowdown && model.boards.length > 1) {
    const perRun = perRunHandLabel(model, userId);
    if (perRun) return perRun;
  }
  const street = model.streets.find((st) => st.key === frame.streetKey);
  const made = street?.madeHands.find((m) => m.userId === userId)?.name;
  if (made) return made;
  if (frame.isShowdown) {
    const row = model.showdown.find((r) => r.userId === userId && r.boardIndex === 0 && !r.low);
    return row?.handName ?? null;
  }
  return null;
}

/**
 * Winner callout for one board of a multi-run showdown (e.g. "Rake710 · Full House").
 * Returns null when showdown rows do not name a winner for `boardIndex`.
 */
export function runWinnerLabel(model: ReplayModel, boardIndex: number): string | null {
  const winners = model.showdown.filter((r) => r.boardIndex === boardIndex && r.isWinner);
  if (winners.length === 0) return null;
  const high = winners.filter((r) => !r.low);
  const low = winners.filter((r) => r.low);
  const formatGroup = (group: typeof winners, tag?: string): string => {
    const names = [
      ...new Set(
        group
          .map((r) => r.name || model.players?.find((p) => p.userId === r.userId)?.username || '')
          .filter(Boolean)
      ),
    ];
    const hand = group.find((r) => r.handName)?.handName;
    const prefix = tag ? `${tag}: ` : '';
    if (names.length === 0) return hand ? `${prefix}${hand}` : '';
    return hand && names.length === 1
      ? `${prefix}${names[0]} · ${hand}`
      : `${prefix}${names.join(' / ')}`;
  };
  if (high.length > 0 && low.length > 0) {
    return [formatGroup(high, 'Hi'), formatGroup(low, 'Lo')].filter(Boolean).join(' · ') || null;
  }
  return formatGroup(high.length > 0 ? high : low) || null;
}
