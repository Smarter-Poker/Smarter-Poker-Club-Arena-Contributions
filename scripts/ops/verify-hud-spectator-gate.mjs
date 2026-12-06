#!/usr/bin/env node
/**
 * Read-only verification of the Smarter HUD authentication and seated-player gate
 * against a live engine (default: https://engine.smarter.poker).
 *
 * Probes POST /hud/table, POST /hud/player, and POST /hud/me for:
 *   (a) unauthenticated caller -> 401 or 404, zero opponent stats (seats / groups)
 *   (b) malformed / invalid bearer token -> 401 or 404, zero opponent stats
 *   (c) optional --spectator-token + --table-id -> watching-only caller not seated
 *       at tableId receives 403 or 404 on /hud/table and /hud/player with zero
 *       seats / groups stats (and /hud/me never leaks a seats map).
 *
 * Security rule: never prints, logs, or echoes any bearer token value.
 */
import { pathToFileURL } from 'node:url';

export const DEFAULT_ENGINE_URL = 'https://engine.smarter.poker';
export const DEFAULT_PROBE_TABLE_ID = '00000000-0000-4000-8000-000000000001';
export const DEFAULT_PROBE_TARGET_USER_ID = '00000000-0000-4000-8000-000000000002';
export const HUD_ROUTES = Object.freeze(['/hud/table', '/hud/player', '/hud/me']);

/**
 * Parse CLI arguments without ever echoing secret values on error.
 * @param {readonly string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 */
export function parseArgs(argv, env = process.env) {
  let baseUrl = DEFAULT_ENGINE_URL;
  let spectatorToken =
    typeof env.HUD_SPECTATOR_TOKEN === 'string' ? env.HUD_SPECTATOR_TOKEN.trim() : '';
  let tableId = '';
  let targetUserId = DEFAULT_PROBE_TARGET_USER_ID;
  let timeoutMs = 10_000;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base-url' && typeof argv[i + 1] === 'string') {
      baseUrl = argv[++i].trim();
    } else if (arg === '--spectator-token' && typeof argv[i + 1] === 'string') {
      spectatorToken = argv[++i].trim();
    } else if (arg === '--table-id' && typeof argv[i + 1] === 'string') {
      tableId = argv[++i].trim();
    } else if (arg === '--target-user-id' && typeof argv[i + 1] === 'string') {
      targetUserId = argv[++i].trim();
    } else if (arg === '--timeout-ms' && typeof argv[i + 1] === 'string') {
      const parsed = Number(argv[++i]);
      if (Number.isFinite(parsed) && parsed > 0) timeoutMs = Math.floor(parsed);
    } else if (arg === '--json') {
      json = true;
    } else {
      throw new Error(`Unknown or incomplete flag: ${String(arg).split('=')[0]}`);
    }
  }

  if (spectatorToken && !tableId) {
    throw new Error('--table-id is required when --spectator-token is provided');
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    hasSpectatorToken: Boolean(spectatorToken),
    spectatorToken: spectatorToken || null,
    tableId: tableId || DEFAULT_PROBE_TABLE_ID,
    targetUserId,
    timeoutMs,
    json,
  };
}

/**
 * Inspect a parsed JSON response body for any non-empty seats or groups payload.
 * @param {unknown} parsed
 */
export function inspectHudLeak(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { seatsCount: 0, groupsCount: 0, hasSeatsField: false, hasGroupsField: false };
  }
  const rec = /** @type {Record<string, unknown>} */ (parsed);
  const seats = rec.seats;
  const groups = rec.groups;
  const seatsCount =
    seats && typeof seats === 'object' && !Array.isArray(seats) ? Object.keys(seats).length : 0;
  const groupsCount = Array.isArray(groups) ? groups.length : 0;
  return {
    seatsCount,
    groupsCount,
    hasSeatsField: seats !== undefined,
    hasGroupsField: groups !== undefined,
  };
}

/**
 * Send one read-only POST probe to a HUD route.
 * @param {{
 *   baseUrl: string;
 *   route: string;
 *   body: Record<string, unknown>;
 *   authorization?: string | null;
 *   timeoutMs: number;
 *   fetchImpl: typeof fetch;
 * }} opts
 */
async function postHudProbe(opts) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();

  /** @type {Record<string, string>} */
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
  };
  if (opts.authorization) {
    headers.authorization = opts.authorization;
  }

  try {
    const res = await opts.fetchImpl(`${opts.baseUrl}${opts.route}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(opts.body),
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    return { status: res.status, parsed };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run all read-only HUD gate checks against `baseUrl`.
 * @param {{
 *   baseUrl?: string;
 *   spectatorToken?: string | null;
 *   tableId?: string;
 *   targetUserId?: string;
 *   timeoutMs?: number;
 *   fetchImpl?: typeof fetch;
 * }} [options]
 */
export async function probeHudSpectatorGate(options = {}) {
  const baseUrl = (options.baseUrl ?? DEFAULT_ENGINE_URL).replace(/\/+$/, '');
  const spectatorToken = options.spectatorToken ?? null;
  const tableId = options.tableId || DEFAULT_PROBE_TABLE_ID;
  const targetUserId = options.targetUserId || DEFAULT_PROBE_TARGET_USER_ID;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  if (typeof fetchImpl !== 'function') {
    throw new Error('global fetch is unavailable');
  }

  /** @param {string} route */
  const bodyFor = (route) =>
    route === '/hud/player' ? { tableId, userId: targetUserId } : { tableId };

  /**
   * @type {Array<{
   *   caseId: string;
   *   route: string;
   *   status: number;
   *   allowedStatuses: number[];
   *   seatsCount: number;
   *   groupsCount: number;
   *   ok: boolean;
   *   reason: string | null;
   * }>}
   */
  const checks = [];

  // (a) Unauthenticated caller & (b) Malformed/invalid bearer token across all 3 HUD routes
  const authCases = [
    { caseId: 'unauthenticated', authorization: null, allowedStatuses: [401, 404] },
    {
      caseId: 'invalid_bearer',
      authorization: 'Bearer malformed.invalid.token',
      allowedStatuses: [401, 404],
    },
  ];

  for (const authCase of authCases) {
    for (const route of HUD_ROUTES) {
      const { status, parsed } = await postHudProbe({
        baseUrl,
        route,
        body: bodyFor(route),
        authorization: authCase.authorization,
        timeoutMs,
        fetchImpl,
      });
      const leak = inspectHudLeak(parsed);
      const statusOk = authCase.allowedStatuses.includes(status);
      const statsOk = leak.seatsCount === 0 && leak.groupsCount === 0;
      const ok = statusOk && statsOk;
      checks.push({
        caseId: authCase.caseId,
        route,
        status,
        allowedStatuses: authCase.allowedStatuses,
        seatsCount: leak.seatsCount,
        groupsCount: leak.groupsCount,
        ok,
        reason: !statusOk
          ? `expected HTTP ${authCase.allowedStatuses.join('/')} but got ${status}`
          : !statsOk
            ? `response leaked stats (seats=${leak.seatsCount}, groups=${leak.groupsCount})`
            : null,
      });
    }
  }

  // (c) Optional authenticated watching-only spectator check (not seated at tableId)
  if (spectatorToken) {
    const authHeader = spectatorToken.toLowerCase().startsWith('bearer ')
      ? spectatorToken
      : `Bearer ${spectatorToken}`;

    for (const route of HUD_ROUTES) {
      const { status, parsed } = await postHudProbe({
        baseUrl,
        route,
        body: bodyFor(route),
        authorization: authHeader,
        timeoutMs,
        fetchImpl,
      });
      const leak = inspectHudLeak(parsed);
      if (route === '/hud/table' || route === '/hud/player') {
        const allowedStatuses = [403, 404];
        const statusOk = allowedStatuses.includes(status);
        const statsOk = leak.seatsCount === 0 && leak.groupsCount === 0;
        const ok = statusOk && statsOk;
        checks.push({
          caseId: 'spectator_not_seated',
          route,
          status,
          allowedStatuses,
          seatsCount: leak.seatsCount,
          groupsCount: leak.groupsCount,
          ok,
          reason: !statusOk
            ? `expected HTTP 403/404 for non-seated spectator on ${route} but got ${status}`
            : !statsOk
              ? `spectator response leaked stats (seats=${leak.seatsCount}, groups=${leak.groupsCount})`
              : null,
        });
      } else {
        // /hud/me returns 404 at rollout 0 (or non-beta rollout 1), or 200 with caller's OWN profile at rollout 1(beta)/2.
        // In all cases /hud/me must never include a `seats` opponent map or answer for targetUserId.
        const allowedStatuses = [200, 403, 404];
        const statusOk = allowedStatuses.includes(status);
        const targetMismatchOk =
          !parsed ||
          typeof parsed !== 'object' ||
          /** @type {Record<string, unknown>} */ (parsed).userId !== targetUserId;
        const noSeatsLeak = !leak.hasSeatsField && leak.seatsCount === 0;
        const ok = statusOk && noSeatsLeak && targetMismatchOk;
        checks.push({
          caseId: 'spectator_me_no_opponent_seats',
          route,
          status,
          allowedStatuses,
          seatsCount: leak.seatsCount,
          groupsCount: status === 200 ? 0 : leak.groupsCount,
          ok,
          reason: !statusOk
            ? `unexpected HTTP ${status} on /hud/me`
            : !noSeatsLeak
              ? 'response on /hud/me carried opponent seats field'
              : !targetMismatchOk
                ? 'response on /hud/me returned targetUserId instead of caller'
                : null,
        });
      }
    }
  }

  const ok = checks.every((c) => c.ok);
  return {
    ok,
    checkedAt: new Date().toISOString(),
    baseUrl,
    spectatorMode: Boolean(spectatorToken),
    tableId,
    checks,
  };
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  const report = await probeHudSpectatorGate({
    baseUrl: parsed.baseUrl,
    spectatorToken: parsed.spectatorToken,
    tableId: parsed.tableId,
    targetUserId: parsed.targetUserId,
    timeoutMs: parsed.timeoutMs,
  });

  if (parsed.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `[verify-hud-spectator-gate] target=${report.baseUrl} spectatorMode=${report.spectatorMode} checkedAt=${report.checkedAt}`
    );
    for (const c of report.checks) {
      console.log(
        `  [${c.ok ? 'PASS' : 'FAIL'}] ${c.caseId} POST ${c.route} -> HTTP ${c.status} (seats=${c.seatsCount}, groups=${c.groupsCount})${c.reason ? `: ${c.reason}` : ''}`
      );
    }
    console.log(
      `[verify-hud-spectator-gate] verdict=${report.ok ? 'PASS' : 'FAIL'} (${report.checks.length} checks)`
    );
  }

  if (!report.ok) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(
      `[verify-hud-spectator-gate] ERROR: ${err instanceof Error ? err.message : 'probe failed'}`
    );
    process.exitCode = 1;
  });
}
