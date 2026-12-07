/**
 * THE CLUB'S SMARTER HUD SWITCH (2026-12-03, lane CLUB-SWITCH).
 *
 * A club can turn the Smarter HUD off for a cash game (every table it opens) or for one table. The switch is its own
 * row in `player_hud_table_switches`, keyed by the cash game id, else the table id; no table-creation path and no
 * `tables` row is written for it. The browser reaches it only through two functions, each refused unless the
 * caller may run that club's games (`fn_can_create_games`, the authority of the game's own create and edit doors):
 *
 *   fn_player_hud_set_table_switch(p_key, p_hud_off)  ->  { ok, key, hud_off } | { ok: false, reason }
 *   fn_player_hud_get_table_switch(p_key)             ->  { ok, key, hud_off } | { ok: false, reason }
 *
 * `p_key` may be a cash game id or a table id: the database answers a table of a cash game's cluster for its game.
 * The engine reads the same row (server/src/services/playerHud/PlayerHudTableSwitch.ts) within a minute.
 */
import { supabase } from '../lib/supabase';

export const PLAYER_HUD_SET_SWITCH_RPC = 'fn_player_hud_set_table_switch' as const;
export const PLAYER_HUD_GET_SWITCH_RPC = 'fn_player_hud_get_table_switch' as const;
export const PLAYER_HUD_SWITCH_LABEL = 'Allow Smarter HUD At This Table' as const;
export const PLAYER_HUD_CLUB_SWITCH_LABEL = 'Allow Smarter HUD In This Club' as const;
export const PLAYER_HUD_TOURNAMENT_SWITCH_LABEL = 'Allow Smarter HUD In This Tournament' as const;
/**
 * The owner notice beside the club and tournament HUD switches (2026-12-06, wave 3): what the HUD is, that
 * it is being introduced gradually, and that the owner can switch it off right here.
 */
export const PLAYER_HUD_OWNER_NOTICE =
  'The Smarter HUD Shows VIP Members How The Players Seated With Them Have Played, Right On Their Seats. It Is Being Introduced Gradually, A Few Players At A Time. You Can Switch It Off Here Whenever You Like.' as const;

export type PlayerHudSwitchAnswer =
  | { ok: true; key: string; hudOff: boolean; clubHudOff: boolean }
  | { ok: false; message: string; reason?: string };

const REFUSALS: Record<string, string> = {
  not_signed_in: 'Sign In Again To Change The HUD Setting',
  invalid_request: 'The HUD Setting Could Not Be Saved',
  game_not_found: 'This Game Was Not Found',
  not_authorized: 'You Cannot Change This Smarter HUD Setting',
};
const FAILED = 'The HUD Setting Could Not Be Saved';
const UNREAD = 'The HUD Setting Could Not Be Read';

function answerOf(data: unknown, fallback: string): PlayerHudSwitchAnswer {
  const row = (data ?? {}) as {
    ok?: unknown;
    key?: unknown;
    hud_off?: unknown;
    club_hud_off?: unknown;
    reason?: unknown;
  };
  if (row.ok === true && typeof row.key === 'string') {
    return {
      ok: true,
      key: row.key,
      hudOff: row.hud_off === true,
      clubHudOff: row.club_hud_off === true,
    };
  }
  const reason = typeof row.reason === 'string' && row.reason ? row.reason : undefined;
  return {
    ok: false,
    message: (reason ? REFUSALS[reason] : undefined) ?? fallback,
    ...(reason ? { reason } : {}),
  };
}

/** Turn the HUD off (`hudOff` true) or allow it, for a cash game id or a table id. Never throws. */
export async function setPlayerHudTableSwitch(
  key: string,
  hudOff: boolean
): Promise<PlayerHudSwitchAnswer> {
  try {
    const { data, error } = await supabase.rpc(PLAYER_HUD_SET_SWITCH_RPC, {
      p_key: key,
      p_hud_off: hudOff,
    });
    if (error) return { ok: false, message: FAILED };
    return answerOf(data, FAILED);
  } catch {
    return { ok: false, message: FAILED };
  }
}

/** The current switch for a cash game id or a table id (no row reads as allowed). Never throws. */
export async function getPlayerHudTableSwitch(key: string): Promise<PlayerHudSwitchAnswer> {
  try {
    const { data, error } = await supabase.rpc(PLAYER_HUD_GET_SWITCH_RPC, { p_key: key });
    if (error) return { ok: false, message: UNREAD };
    return answerOf(data, UNREAD);
  } catch {
    return { ok: false, message: UNREAD };
  }
}
