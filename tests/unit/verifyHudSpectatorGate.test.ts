import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ENGINE_URL,
  HUD_ROUTES,
  inspectHudLeak,
  parseArgs,
  probeHudSpectatorGate,
} from '../../scripts/ops/verify-hud-spectator-gate.mjs';

function mockResponse(status: number, body: unknown): Response {
  return {
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response;
}

describe('verify-hud-spectator-gate', () => {
  it('parses CLI flags cleanly and requires --table-id when --spectator-token is provided', () => {
    const defaults = parseArgs([], {});
    expect(defaults.baseUrl).toBe(DEFAULT_ENGINE_URL);
    expect(defaults.hasSpectatorToken).toBe(false);
    expect(defaults.spectatorToken).toBeNull();

    expect(() => parseArgs(['--spectator-token', 'secret-jwt'], {})).toThrow(/--table-id/);

    const withSpectator = parseArgs(
      [
        '--base-url',
        'https://engine.smarter.poker/',
        '--spectator-token',
        'tok',
        '--table-id',
        'tbl-1',
        '--json',
      ],
      {}
    );
    expect(withSpectator.baseUrl).toBe('https://engine.smarter.poker');
    expect(withSpectator.hasSpectatorToken).toBe(true);
    expect(withSpectator.tableId).toBe('tbl-1');
    expect(withSpectator.json).toBe(true);
  });

  it('detects leaked seats or groups in JSON payloads', () => {
    expect(inspectHudLeak({ error: 'Not Found' })).toEqual({
      seatsCount: 0,
      groupsCount: 0,
      hasSeatsField: false,
      hasGroupsField: false,
    });
    expect(
      inspectHudLeak({ seats: { 'u-2': { hands: 50 } }, groups: [{ id: 'preflop' }] })
    ).toEqual({
      seatsCount: 1,
      groupsCount: 1,
      hasSeatsField: true,
      hasGroupsField: true,
    });
  });

  it('passes at rollout 0 / beta-gated rollout 1 when unauthenticated and invalid bearer receive 404 with zero stats', async () => {
    const seen: Array<{ url: string; auth: string | undefined }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seen.push({ url: String(url), auth: headers.authorization });
      return mockResponse(404, { error: 'Not Found' });
    }) as typeof fetch;

    const report = await probeHudSpectatorGate({
      baseUrl: 'https://engine.smarter.poker',
      fetchImpl,
    });

    expect(report.ok).toBe(true);
    expect(report.checks).toHaveLength(HUD_ROUTES.length * 2);
    expect(seen).toHaveLength(6);
    expect(seen.filter((s) => !s.auth)).toHaveLength(3);
    expect(seen.filter((s) => s.auth === 'Bearer malformed.invalid.token')).toHaveLength(3);
  });

  it('passes in --spectator-token mode when watching-only caller gets 403 on /hud/table and /hud/player and own-only /hud/me', async () => {
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (!headers.authorization || headers.authorization.includes('malformed')) {
        return mockResponse(401, { success: false, error: 'Authentication required' });
      }
      if (u.endsWith('/hud/table') || u.endsWith('/hud/player')) {
        return mockResponse(403, { success: false, error: 'You Must Be Seated At This Table' });
      }
      return mockResponse(200, {
        v: 1,
        userId: 'spectator-self-id',
        family: 'nlh',
        format: 'cash',
        access: 'vip',
        hands: 12,
        confidence: 1,
        groups: [],
      });
    }) as typeof fetch;

    const report = await probeHudSpectatorGate({
      baseUrl: 'https://engine.smarter.poker',
      spectatorToken: 'valid-spectator-jwt',
      tableId: '11111111-1111-4111-8111-111111111111',
      targetUserId: '22222222-2222-4222-8222-222222222222',
      fetchImpl,
    });

    expect(report.ok).toBe(true);
    expect(report.spectatorMode).toBe(true);
    expect(report.checks).toHaveLength(9);
    // Token never appears anywhere in serialized output
    expect(JSON.stringify(report)).not.toContain('valid-spectator-jwt');
  });

  it('fails closed if any unauthenticated or spectator probe returns 200 or leaks opponent seats/groups', async () => {
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (headers.authorization?.includes('spectator') && u.endsWith('/hud/table')) {
        return mockResponse(200, {
          seats: { '22222222-2222-4222-8222-222222222222': { hands: 100 } },
        });
      }
      return mockResponse(404, { error: 'Not Found' });
    }) as typeof fetch;

    const report = await probeHudSpectatorGate({
      baseUrl: 'https://engine.smarter.poker',
      spectatorToken: 'spectator-jwt',
      tableId: '11111111-1111-4111-8111-111111111111',
      fetchImpl,
    });

    expect(report.ok).toBe(false);
    const failed = report.checks.filter((c) => !c.ok);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.route).toBe('/hud/table');
    expect(failed[0]?.seatsCount).toBe(1);
  });
});
