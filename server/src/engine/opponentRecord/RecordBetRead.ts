/**
 * THE ONE OPPONENT RECORD's bet-read section (option opponentRecordIsOnePerPlayer, default OFF; lane SEATJOIN
 * 2026-12-05; bars SJ13, SJ16, SJ17). Replaces the per-worker, 72-hour BetRead stores (A-TRACE R7/R8/R9) as the
 * source of a player's OWN shown-wager record.
 *
 * What one accepted hand adds to each player: the bet-read learners' own increments (HorseOmahaBetRead /
 * HorseHoldemBetRead, the same functions and the same value class, beats80 of the shown holding on the board at the
 * wager's street), applied by the learners' own arithmetic to a scratch store, so a record row and a worker row are
 * one definition. Only DERIVED counts leave this function (SJ17): no card is returned or stored.
 *
 * The only card input is ShowdownReveal.showdownRevealOf (SJ16). The learners' scope is kept: cash, one board, no
 * bomb pot. Action origins are not read (the hands page does not carry them), so the live update and the boot
 * catch-up compute the same rows; a player's OWN row never depended on them.
 */
import { showdownRevealOf } from './ShowdownReveal.js';
import {
  omahaBetReadIncrementsOf,
  omahaBetReadRecordRowsOf,
  omahaBetReadSpeedOf,
  type OmahaBetReadHand,
  type OmahaBetReadRecordRow,
} from '../HorseOmahaBetRead.js';
import {
  holdemBetReadBarrelIncrementOf,
  holdemBetReadIncrementOf,
  holdemBetReadRaiseIncrementsOf,
  holdemBetReadRecordRowsOf,
  holdemBetReadTurnIncrementOf,
  holdemBetReadTurnLineIncrementOf,
  type HoldemBetReadRecordRow,
} from '../HorseHoldemBetRead.js';

/** A player's bet-read rows in his record: Omaha rows by `${variant}` / `${variant}|${speed}`, the Hold'em row. */
export interface RecordBetRows {
  o?: Record<string, OmahaBetReadRecordRow>;
  h?: HoldemBetReadRecordRow;
}

function rec(x: unknown): Record<string, unknown> | null {
  return x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
}
const nonEmpty = (x: unknown): boolean =>
  Array.isArray(x) ? x.length > 0 : x !== null && x !== undefined && rec(x) !== null;

/** One accepted hand's derived rows per player (lower-case id), or null outside the learners' scope. Never throws. */
export function recordBetRowsOfHand(row: unknown): Record<string, RecordBetRows> | null {
  try {
    const r = rec(row);
    if (!r) return null;
    const variant = String(r.game_variant ?? '').toLowerCase();
    if (variant !== 'plo4' && variant !== 'plo5' && variant !== 'nlh') return null;
    if (r.tournament_id) return null;
    if (nonEmpty(r.bomb_pot) || nonEmpty(r.community_cards2) || nonEmpty(r.community_cards3))
      return null;
    if (nonEmpty(r.rit_boards)) return null;
    const shown = showdownRevealOf(r);
    const actions = (Array.isArray(r.actions) ? r.actions : []).map((a) => {
      const o = rec(a) ?? {};
      const pn = rec(o.publicNode);
      return {
        userId: typeof o.userId === 'string' ? o.userId : undefined,
        action: String(o.action ?? ''),
        amount: typeof o.amount === 'number' ? o.amount : Number(o.amount ?? 0),
        stage: String(o.stage ?? ''),
        ...(pn ? { publicNode: { pot: Number(pn.pot), toCall: Number(pn.toCall) } } : {}),
      };
    });
    const showdown = (Array.isArray(r.showdown) ? r.showdown : [])
      .map((e) => rec(e))
      .filter((e): e is Record<string, unknown> => !!e && typeof e.user_id === 'string')
      .map((e) => ({ user_id: e.user_id as string, mucked: e.mucked === false ? false : true }));
    const hand: OmahaBetReadHand = {
      handKey: String(r.id ?? ''),
      variant,
      mode: 'cash',
      actions,
      board: Array.isArray(r.community_cards) ? r.community_cards : null,
      shown,
      showdown,
      boardCount: 1,
      speed: rec(r.public_memory_domain)?.speed as string | null | undefined,
    };
    const out: Record<string, RecordBetRows> = {};
    if (variant === 'nlh') {
      const rows = holdemBetReadRecordRowsOf({
        river: holdemBetReadIncrementOf(hand),
        turn: holdemBetReadTurnIncrementOf(hand),
        barrel: holdemBetReadBarrelIncrementOf(hand),
        turnLine: holdemBetReadTurnLineIncrementOf(hand),
        raises: holdemBetReadRaiseIncrementsOf(hand),
      });
      for (const [u, h] of rows) out[u.toLowerCase()] = { h };
    } else {
      const rows = omahaBetReadRecordRowsOf(
        omahaBetReadIncrementsOf(hand),
        variant,
        omahaBetReadSpeedOf(hand.speed)
      );
      for (const [u, o] of rows) out[u.toLowerCase()] = { o };
    }
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}
