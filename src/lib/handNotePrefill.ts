/**
 * THE LINE A NOTE TAKEN FROM A HAND STARTS WITH (2026-12-03).
 *
 * A player reviewing a hand can take a note on an opponent from it
 * (components/handdetail/HandNotePlayers). The editor opens with one line
 * that says which hand the note came from and what that opponent did in it,
 * in words the player can read months later:
 *
 *   Dec 3, 2026, NLH 1/2, Hand #48213. BTN: PreFlop Raised, Flop Bet,
 *   River Called. Showed As Kd, Two Pair. Lost 45.00.
 *
 * Every word is the hand record's own: the model's date, game, blinds and
 * hand number, the opponent's own action rows, the cards they tabled and the
 * model's net for them. Nothing is inferred (no "bluffed", no "tilted"); a
 * fact the record does not carry is left out. Cards print as rank and suit
 * letter (As, Td), which any poker player reads and no font can drop.
 *
 * The line is a draft: the editor writes nothing until the player saves, and
 * the player can edit or delete it first. It is kept to HAND_NOTE_PREFILL_MAX
 * characters so a note that collects several hands stays readable; when the
 * full line is too long the action list is shortened first (the last action
 * on each street, then the last action of the hand), because the hand's
 * identity and the showdown are what the player cannot rebuild from memory.
 *
 * The caller never asks for a line on a hand from an anonymous table or for
 * the viewer's own seat; this file has no opinion on either and names nobody
 * (the player's name is the note's own subject, so the line leaves it out).
 */

import type { ReplayModel, ReplayVerb } from '../utils/handReplay';
import { blindLabel, gameTypeLabel, moneyForHand } from '../utils/handFormat';

export const HAND_NOTE_PREFILL_MAX = 160;

/** The player's own decisions. Forced posts, returns and discards say nothing about them. */
const DECISION_WORD: Partial<Record<ReplayVerb, string>> = {
  fold: 'Folded',
  check: 'Checked',
  call: 'Called',
  bet: 'Bet',
  raise: 'Raised',
  all_in: 'All In',
};

function dateWords(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function cardWords(cards: ReadonlyArray<{ rank: string; suit: string }>): string {
  return cards.map((card) => `${card.rank}${card.suit}`).join(' ');
}

type ActionDetail = 'all' | 'last-per-street' | 'last';

function actionWords(model: ReplayModel, userId: string, detail: ActionDetail): string {
  const streets: string[] = [];
  for (const street of model.streets) {
    const words: string[] = [];
    for (const row of street.rows) {
      if (row.userId !== userId) continue;
      const word = DECISION_WORD[row.verb];
      // "Checked, Checked" on one street is one fact.
      if (word && words[words.length - 1] !== word) words.push(word);
    }
    if (!words.length) continue;
    const kept = detail === 'all' ? words : words.slice(-1);
    streets.push(`${street.label} ${kept.join(', ')}`);
  }
  return (detail === 'last' ? streets.slice(-1) : streets).join(', ');
}

/**
 * One line identifying the hand and what `userId` did in it, at most
 * HAND_NOTE_PREFILL_MAX characters. Empty when the player was not in the hand.
 */
export function handNotePrefill(model: ReplayModel, userId: string): string {
  const player = model.players.find((p) => p.userId === userId);
  if (!player) return '';
  const money = moneyForHand(model);

  const game = gameTypeLabel(model.gameVariant);
  const stakes = `${blindLabel(model.smallBlind)}/${blindLabel(model.bigBlind)}`;
  const handNumber =
    model.handNumber === null || model.handNumber === '' ? '' : `Hand #${model.handNumber}`;
  const head = [dateWords(model.playedAt), game ? `${game} ${stakes}` : stakes, handNumber]
    .filter(Boolean)
    .join(', ');

  /* What they tabled, as the record has it: shown cards with the hand they
     made on the first board, or a muck at showdown. A player who folded has
     neither, and their last action already says so. */
  const showdownRow = model.showdown.find((row) => row.userId === userId && !row.low);
  let ending = '';
  if (player.hole?.length) {
    const made = showdownRow?.hole ? showdownRow.handName : '';
    ending = `Showed ${cardWords(player.hole)}${made ? `, ${made}` : ''}`;
  } else if (showdownRow) {
    ending = 'Mucked At Showdown';
  }
  const result =
    player.net > 0
      ? `Won ${money(player.net)}`
      : player.net < 0
        ? `Lost ${money(-player.net)}`
        : '';

  const build = (detail: ActionDetail | 'none') => {
    const actions = detail === 'none' ? '' : actionWords(model, userId, detail);
    const did = actions
      ? `${player.position ? `${player.position}: ` : ''}${actions}`
      : player.position;
    return [head, did, ending, result].filter(Boolean).join('. ') + '.';
  };

  for (const detail of ['all', 'last-per-street', 'last', 'none'] as const) {
    const line = build(detail);
    if (line.length <= HAND_NOTE_PREFILL_MAX) return line;
  }
  return build('none').slice(0, HAND_NOTE_PREFILL_MAX).trimEnd();
}

export default handNotePrefill;
