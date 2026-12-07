/**
 * THE HUD TABLE TILE'S ART (2026-12-07). Dan: the HUD key is the same size and colours as the other table
 * buttons (Lobby, chat, previous hand, time bank). Those are painted chrome tiles in the player's chosen skin
 * (black or blue, `blue_buttons_enabled`); the HUD tile is painted on the same 256px chrome frame as the
 * time bank's bundled masters (public/assets/club-buttons/timebank-centered-*-v1.webp), with the word HUD
 * and its state lettered in the same silver (black skin) or ice blue (blue skin). One file per state, so the
 * tile is one image like every other tile and nothing is drawn over it.
 */
import { useAuthUser } from '../../hooks/useAuthUser';
import { useBlueButtonsEnabled } from '../../hooks/useTableButtonStyle';

export type HudKeyArtState = 'on' | 'off' | 'vip' | 'live';

export function hudKeyArtUrl(state: HudKeyArtState, skin: 'black' | 'blue'): string {
  return `${import.meta.env.BASE_URL}assets/club-buttons/hud-key-${state}-${skin}-v1.webp`;
}

export function useHudKeyArt(state: HudKeyArtState): string {
  const { user } = useAuthUser();
  return hudKeyArtUrl(state, useBlueButtonsEnabled(user?.id) ? 'blue' : 'black');
}
