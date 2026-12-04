/**
 * THE PLAYER'S OWN HUD PACKET (2026-12-03, lane STUDY of the Smarter HUD build).
 *
 * POST /hud/me on the engine answers the signed-in player's OWN statistics in the popup packet shape
 * (`PlayerHudPlayerPacket`). A player's own numbers are free: no entitlement is checked here and none is
 * needed. The engine serves the route only while its option `playerVipHud` is armed; with the option off it
 * answers 404, which this service reports as 'unavailable' so the Leaks section does not render at all.
 *
 * The request is made the way every engine HTTP call from the client is made (src/services/GameServerAPI.ts):
 * the same engine base URL, a JSON POST, and the player's Supabase access token as a Bearer header. It is a
 * read, it is asked once per page view, and it is never retried: a study section must not add load.
 *
 * The engine accepts exactly this body, `{ format, family? }` (handlers/playerHud.ts, handlePlayerHudMe), and
 * each statistic of the packet carries `mid`, the engine's live population middle, which detectLeaks.ts uses in
 * place of its written reference figures.
 *
 * Three outcomes, never folded together (CLAUDE.md 10.86):
 *   'ok'           the engine answered with a packet
 *   'unavailable'  the engine says the feature is not there (404), or there is no signed-in player
 *   'unknown'      the answer could not be read (network, timeout, another status, a malformed body)
 * The section hides on both of the last two; they stay distinct so a caller or a test can tell them apart.
 */
import {
  PLAYER_HUD_PACKET_VERSION,
  type PlayerHudFormat,
  type PlayerHudPlayerPacket,
} from '../playerHudTypes';

export type OwnHudPacketResult =
  | { status: 'ok'; packet: PlayerHudPlayerPacket }
  | { status: 'unavailable' }
  | { status: 'unknown' };

export interface OwnHudPacketRequest {
  format: PlayerHudFormat;
  /** game family ('nlh', 'plo4', 'plo5'); omitted, the engine answers Hold'em ('nlh') */
  family?: string;
}

export interface OwnHudPacketDeps {
  fetchImpl?: typeof fetch;
  getToken?: () => Promise<string | null>;
  baseUrl?: string;
  timeoutMs?: number;
}

export const OWN_HUD_TIMEOUT_MS = 8_000;

function engineBaseUrl(): string {
  return (
    import.meta.env.VITE_GAME_SERVER_URL ||
    (import.meta.env.PROD ? 'https://engine.smarter.poker' : 'http://localhost:8080')
  );
}

async function freshToken(): Promise<string | null> {
  // Lazy for the same reason GameServerAPI imports it lazily: authToken.ts stays out of first paint.
  const { getFreshAccessToken } = await import('../../../lib/authToken');
  return getFreshAccessToken();
}

/** The shape check a packet must pass before the section reads it. */
export function isOwnHudPacket(value: unknown): value is PlayerHudPlayerPacket {
  if (!value || typeof value !== 'object') return false;
  const packet = value as Partial<PlayerHudPlayerPacket>;
  return (
    packet.v === PLAYER_HUD_PACKET_VERSION &&
    typeof packet.family === 'string' &&
    typeof packet.format === 'string' &&
    typeof packet.hands === 'number' &&
    typeof packet.confidence === 'number' &&
    Array.isArray(packet.groups)
  );
}

export async function fetchOwnHudPacket(
  request: OwnHudPacketRequest,
  deps: OwnHudPacketDeps = {}
): Promise<OwnHudPacketResult> {
  const doFetch = deps.fetchImpl ?? fetch;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const token = await (deps.getToken ?? freshToken)();
    if (!token) return { status: 'unavailable' };
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? OWN_HUD_TIMEOUT_MS);
    const response = await doFetch(`${deps.baseUrl ?? engineBaseUrl()}/hud/me`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(
        request.family
          ? { format: request.format, family: request.family }
          : { format: request.format }
      ),
      signal: controller.signal,
    });
    if (response.status === 404) return { status: 'unavailable' };
    if (!response.ok) return { status: 'unknown' };
    const body: unknown = await response.json().catch(() => null);
    return isOwnHudPacket(body) ? { status: 'ok', packet: body } : { status: 'unknown' };
  } catch {
    return { status: 'unknown' };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
