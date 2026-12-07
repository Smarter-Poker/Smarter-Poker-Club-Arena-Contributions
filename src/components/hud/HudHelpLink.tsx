/**
 * The key to the help page "What Is The Smarter HUD", opened in a new browser tab so the table keeps running.
 * Shared by the locked key's panel and My Stats (2026-12-07: the table key itself only switches the HUD).
 */
import { APP_BASE_URL } from '../../lib/appBase';

/** The help page's route. */
export const HUD_HELP_PATH = 'smarter-hud' as const;

export function HudHelpLink() {
  return (
    <a
      className="hud-key-button hud-key-button--link"
      href={`${APP_BASE_URL}${HUD_HELP_PATH}`}
      target="_blank"
      rel="noopener noreferrer"
    >
      What Is The Smarter HUD
    </a>
  );
}
