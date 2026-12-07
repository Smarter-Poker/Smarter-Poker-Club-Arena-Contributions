/**
 * THE SMARTER HUD TABLE KEY (2026-12-03): ONE small chrome key on the table, never one per seat.
 *
 *   access 'vip'     a key showing On or Off that opens a short panel: the on/off switch for the seat
 *                    plates, "Choose Plate Stats" (HudPlatePicker) and My Stats
 *   access 'trial'   the same, with "Trial: N Hands Left" beside the key
 *   access 'locked'  a key that opens a short panel with two ways on: My Stats, the viewer's own numbers,
 *                    which are free for everyone, and the existing VIP membership sheet (VIPCardsModal),
 *                    which carries the first-month price itself from the server's answer; no price is
 *                    written here and no opponent's number is ever printed for a locked viewer
 *   anything else    nothing at all (the engine has not answered, or the HUD is not available)
 *
 * HIDE HUD / SHOW HUD (2026-12-06, wave 3). An entitled viewer gets a second chrome key above the HUD key:
 * one tap hides every plate (the same switch the panel holds, PLAYER_HUD_SWITCH_STORAGE_KEY), one tap
 * shows them again. A streamer needs it in one tap, not two. While the viewer's own Smarter.Poker live
 * stream is on, the HUD hides itself (usePlayerHud streamHidden): the key reads "Live", the hide key
 * stands down, and the panel says why.
 *
 * WHAT IS THE SMARTER HUD. Both panels carry a link to the help page, opened in a new browser tab so the
 * table keeps running.
 *
 * THE FIRST-TIME HINT. The first time an entitled viewer sees plates on this device, one small line
 * stands under the key: "Tap A Player's Numbers For More". A tap dismisses it, opening any plate
 * dismisses it, and it is never shown on this device again (PlayerHudService records it).
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import {
  markPlayerHudHintShown,
  playerHudHintIsDue,
  playerHudRenders,
} from '../../services/playerHud/PlayerHudService';
import {
  HUD_FIRST_HINT,
  HUD_LOCKED_LINE,
  HUD_LOCKED_MINE,
  HUD_PANEL_LINE,
  hudTrialLine,
} from '../../services/playerHud/playerHudText';
import { usePlayerHudContext } from './playerHudContextValue';
import { HudMyStats } from './HudMyStats';
import { HudSheetFrame } from './HudSheetFrame';
import { HudPlatePicker } from './HudPlatePicker';
import { HudHelpLink, HUD_HELP_PATH } from './HudHelpLink';
import { useHudKeyArt, type HudKeyArtState } from './useHudKeyArt';
import './PlayerHud.css';

export { HUD_HELP_PATH };
export const HUD_LIVE_LINE =
  'The Smarter HUD Is Hidden While You Are Live On Smarter.Poker, So Your Viewers Never See It. It Comes Back When Your Stream Ends.';

// The membership sheet is large; a table carries it only once a locked viewer asks for it.
const VIPCardsModal = lazy(() =>
  import('../vip/VIPCardsModal').then((module) => ({ default: module.VIPCardsModal }))
);

type LockedPanel = 'closed' | 'menu' | 'mine' | 'membership' | 'picker';

export function HudTableKey() {
  const context = usePlayerHudContext();
  const [panel, setPanel] = useState<LockedPanel>('closed');
  const [hintOpen, setHintOpen] = useState(false);
  const hud = context?.hud;
  const active = context?.active ?? true;
  const access = hud?.packet?.access ?? null;
  const seatCount = hud?.packet ? Object.keys(hud.packet.seats).length : 0;
  const platesShowing = !!hud && playerHudRenders(access) && hud.showPlates && seatCount > 0;
  const sheetOpen = !!context?.sheet;
  const artState: HudKeyArtState =
    access === 'locked' ? 'vip' : hud?.streamHidden ? 'live' : hud?.switchedOn ? 'on' : 'off';
  const art = useHudKeyArt(artState);

  useEffect(() => {
    if (!platesShowing || !playerHudHintIsDue()) return;
    // Recorded the moment it is shown: once per device means once, whatever happens next.
    markPlayerHudHintShown();
    setHintOpen(true);
  }, [platesShowing]);
  // The hint has done its work once a plate is opened, and it goes with the plates.
  useEffect(() => {
    if (sheetOpen || !platesShowing) setHintOpen(false);
  }, [sheetOpen, platesShowing]);
  // A panel belongs to the answer and foreground table it was opened under.
  const entitledNow = access === 'vip' || access === 'trial';
  useEffect(() => {
    setPanel('closed');
  }, [entitledNow]);
  useEffect(() => {
    if (!active) {
      setPanel('closed');
      setHintOpen(false);
    }
  }, [active]);

  if (!context || !hud || !access) return null;
  const openPanel = active ? panel : 'closed';

  if (access === 'locked') {
    return (
      <>
        <div className="hud-dock">
          <button
            type="button"
            className="hud-key hud-key--locked"
            aria-haspopup="dialog"
            aria-label="Smarter HUD, A VIP Feature. Open My Stats And VIP Membership"
            data-state="vip"
            onClick={() => setPanel('menu')}
          >
            <img className="hud-key__img" src={art} alt="" draggable={false} />
          </button>
        </div>
        {openPanel === 'menu' && (
          <HudSheetFrame
            compact
            eyebrow="VIP Feature"
            title="Smarter HUD"
            onClose={() => setPanel('closed')}
            closeLabel="Close Smarter HUD"
          >
            <div className="hud-locked">
              <p className="hud-locked__line">{HUD_LOCKED_LINE}</p>
              <p className="hud-locked__line hud-locked__line--soft">{HUD_LOCKED_MINE}</p>
              <div className="hud-keys hud-keys--stacked">
                <button type="button" className="hud-key-button" onClick={() => setPanel('mine')}>
                  My Stats
                </button>
                <button
                  type="button"
                  className="hud-key-button hud-key-button--primary"
                  onClick={() => setPanel('membership')}
                >
                  See VIP Membership
                </button>
                <HudHelpLink />
              </div>
            </div>
          </HudSheetFrame>
        )}
        {openPanel === 'mine' && (
          <HudMyStats
            viewerId={context.viewerId}
            format={hud.packet?.format ?? 'cash'}
            family={hud.packet?.family}
            onClose={() => setPanel('closed')}
            onBack={() => setPanel('menu')}
            backLabel="Back"
          />
        )}
        {openPanel === 'membership' && (
          <Suspense fallback={null}>
            <VIPCardsModal isOpen onClose={() => setPanel('closed')} vipStatus="none" />
          </Suspense>
        )}
      </>
    );
  }

  if (access !== 'vip' && access !== 'trial') return null;
  const on = hud.switchedOn;
  const live = hud.streamHidden;
  const trial = access === 'trial' && hud.trialHandsLeft !== null;
  const switchName = trial
    ? `Smarter HUD ${on ? 'On' : 'Off'}. ${hudTrialLine(hud.trialHandsLeft ?? 0)}`
    : `Smarter HUD ${on ? 'On' : 'Off'}`;
  const packet = hud.packet;
  return (
    <div className="hud-dock">
      {/* ONE TILE, ONE TAP (Dan 2026-12-07): the HUD key is the HUD's on/off button, painted like the other
          table buttons and standing top left, opposite the chat tile. A tap switches the seat numbers on or
          off (it is also the streamer's hide). While the viewer is live on Smarter.Poker the HUD is hidden
          and the tap says why instead. The plate choice and the help page are in My Stats. */}
      <button
        type="button"
        className="hud-key"
        data-state={artState}
        data-on={on && !live ? '' : undefined}
        data-live={live ? '' : undefined}
        aria-pressed={live ? undefined : on}
        aria-haspopup={live ? 'dialog' : undefined}
        aria-label={live ? 'Smarter HUD Hidden While You Are Live. Open Smarter HUD' : switchName}
        onClick={() => {
          setHintOpen(false);
          if (live) setPanel('menu');
          else hud.setSwitchedOn(!on);
        }}
      >
        <img className="hud-key__img" src={art} alt="" draggable={false} />
      </button>
      {openPanel === 'menu' && (
        <HudSheetFrame
          compact
          eyebrow={access === 'trial' ? 'Trial' : 'VIP'}
          title="Smarter HUD"
          onClose={() => setPanel('closed')}
          closeLabel="Close Smarter HUD"
        >
          <div className="hud-locked">
            <p className="hud-locked__line hud-locked__line--soft">{HUD_PANEL_LINE}</p>
            {live && (
              <p className="hud-locked__line" role="status">
                {HUD_LIVE_LINE}
              </p>
            )}
            <button
              type="button"
              className={on ? 'hud-key-button hud-key-button--primary' : 'hud-key-button'}
              role="switch"
              aria-checked={on}
              aria-label={switchName}
              onClick={() => hud.setSwitchedOn(!on)}
            >
              {on ? 'Seat Numbers On' : 'Seat Numbers Off'}
            </button>
            <div className="hud-keys hud-keys--stacked">
              <button type="button" className="hud-key-button" onClick={() => setPanel('picker')}>
                Choose Plate Stats
              </button>
              <button type="button" className="hud-key-button" onClick={() => setPanel('mine')}>
                My Stats
              </button>
              <HudHelpLink />
            </div>
          </div>
        </HudSheetFrame>
      )}
      {openPanel === 'picker' && packet && (
        <HudPlatePicker
          family={packet.family}
          format={packet.format}
          onBack={() => setPanel('menu')}
          onClose={() => setPanel('closed')}
        />
      )}
      {openPanel === 'mine' && (
        <HudMyStats
          viewerId={context.viewerId}
          format={packet?.format ?? 'cash'}
          family={packet?.family}
          onClose={() => setPanel('closed')}
          onBack={() => setPanel('menu')}
          backLabel="Back"
        />
      )}
      {/* The trial count stands beside the key, in its own words; the hint takes the place first. */}
      {trial && !hintOpen && (
        <span className="hud-key__trial" aria-hidden="true">
          {hudTrialLine(hud.trialHandsLeft ?? 0)}
        </span>
      )}
      {hintOpen && (
        <button
          type="button"
          className="hud-hint"
          aria-label={`${HUD_FIRST_HINT}. Dismiss`}
          onClick={() => setHintOpen(false)}
        >
          {HUD_FIRST_HINT}
        </button>
      )}
    </div>
  );
}

export default HudTableKey;
