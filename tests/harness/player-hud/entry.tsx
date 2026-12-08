/**
 * Smarter HUD render harness entry. <html data-hud="vip|trial|locked|none"> picks what the stand-in engine
 * answers; "none" answers 404, which is the state every player is in until the owner turns the option on.
 */
import { createRoot } from 'react-dom/client';
import { ToastProvider } from '../../../src/components/common/Toast';
import { ConsoleSkinProvider } from '../../../src/components/console/consoleSkin';
import { PlayerHudProvider } from '../../../src/components/hud/PlayerHudContext';
import {
  __resetPlayerHudForTests,
  PLAYER_HUD_HINT_STORAGE_KEY,
} from '../../../src/services/playerHud/PlayerHudService';
import { HUD_SEAT_BOX_VIEWERS } from '../../../src/services/playerHud/hudSeatBox';
import type {
  PlayerHudAccess,
  PlayerHudFormat,
} from '../../../src/services/playerHud/playerHudTypes';
import {
  FIXTURE_TABLE_ID,
  FIXTURE_VIEWER_ID,
  fixtureExtraStat,
  fixturePlayerPacket,
  fixtureTablePacket,
} from './fixtures';
import { HudScene } from './scene';

const data = document.documentElement.dataset;
// data-box="true": the viewer is the owner's account, which sees the Smarter HUD seat box (hudSeatBox.ts).
const viewerId = data.box === 'true' ? [...HUD_SEAT_BOX_VIEWERS][0] : FIXTURE_VIEWER_ID;
const seats = Number(data.seats || 9);
const answer = data.hud || 'vip';
const format = (data.format || 'cash') as PlayerHudFormat;
// data-hint="first" leaves the device as new, so the one-time line shows; anything else has seen it.
if (data.hint === 'first') localStorage.removeItem(PLAYER_HUD_HINT_STORAGE_KEY);
else localStorage.setItem(PLAYER_HUD_HINT_STORAGE_KEY, '1');

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

__resetPlayerHudForTests({
  getToken: async () => 'fixture-token',
  baseUrl: 'https://engine.fixture',
  fetchImpl: async (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as { userId?: string; plate?: string[] };
    if (answer === 'none') return json({ error: 'Not Found' }, 404);
    if (url.endsWith('/hud/table')) {
      const packet = fixtureTablePacket(
        answer as PlayerHudAccess,
        seats,
        Number(data.trialLeft || 12),
        format
      );
      // A plate choice is answered in its own order, as the engine does; an id the default plate does not
      // carry is made up from the seat's style.
      if (body.plate?.length) {
        for (const [id, seat] of Object.entries(packet.seats)) {
          const index = Number(id.replace(/\D/g, '')) || 1;
          seat.plate = body.plate.map(
            (want) => seat.plate.find((s) => s.id === want) ?? fixtureExtraStat(want, index)
          );
        }
      }
      return json({ ...packet, opponentSampleScope: 'shared_dealt_hands', viewerId });
    }
    if (url.endsWith('/hud/player')) {
      const index = Number(String(body.userId ?? 'p1').replace(/\D/g, '')) || 1;
      return json({
        ...fixturePlayerPacket(index, String(body.userId), format),
        opponentSampleScope: 'shared_dealt_hands',
        viewerId,
      });
    }
    if (url.endsWith('/hud/me')) return json(fixturePlayerPacket(0, FIXTURE_VIEWER_ID, format));
    return json({ error: 'Not Found' }, 404);
  },
});

createRoot(document.getElementById('root')!).render(
  <ToastProvider>
    <ConsoleSkinProvider value="smarterdesign">
      <PlayerHudProvider
        tableId={FIXTURE_TABLE_ID}
        viewerId={viewerId}
        handNumber={1001}
        connected={data.connected !== 'false'}
      >
        <HudScene />
      </PlayerHudProvider>
    </ConsoleSkinProvider>
  </ToastProvider>
);
