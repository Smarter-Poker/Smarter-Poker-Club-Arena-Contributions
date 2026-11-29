/**
 * Supabase service-role client — env config + the one shared `supabase` instance.
 *
 * Split out of the 1,474-line `src/services/supabase.ts` module on 2026-08-08
 * (deploy tooling caps a single file at ~50 KB). This is a pure move: function
 * bodies are byte-identical to the original — the only edits are module
 * boundaries and the import of the shared client from `./client.js`.
 * `src/services/supabase.ts` remains as a barrel re-exporting every submodule,
 * so no import anywhere else in the codebase changed.
 *
 * Every other `src/services/supabase/*` submodule imports the client from
 * here, and nothing imports back from the barrel — that is what keeps the
 * module graph acyclic.
 */

import { resolveMaintenanceClientTimeoutMs } from '../maintenanceClientTimeout.js';
import { resolveClientTimeoutMs } from '../cashAccountingBatchBudget.js';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { reportError } from '../errorReporter.js';
import { stampOwnedDataActorHeaders } from './dataActorContext.js';
import { currentTournamentIdOrNull } from './dataActorContext.js';
import { bindRealtimeCallbacksToRegistration } from './realtimeCallbackContext.js';
import { observeFenceInResponse } from './tournamentManagerFence.js';
import { measureLightningFoldFetch } from '../../lightning/LightningFoldTiming.js';
import { recordDbAttemptFailure, recordDbResponseStatus } from './dbReplyMetrics.js';
import {
  classifyEventDbFailure,
  classifyEventDbOutcome,
  classifyEventDbPriority,
  eventDatabaseBulkhead,
  getEventDbPriorityOverride,
  type EventDbOutcome,
  type EventDbPermit,
} from './eventDatabaseBulkhead.js';

// ═══════════════════════════════════════════════════════════════════════════════
// CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════════

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

if (!SUPABASE_SERVICE_ROLE_KEY) {
  reportError(
    new Error('[Supabase] FATAL: SUPABASE_SERVICE_ROLE_KEY is not set!'),
    'Supabase.FATAL'
  );
  // Under the test runner the service-role key is intentionally absent (handlers
  // are exercised with mocked Supabase); exiting the process aborts the whole
  // suite. Only hard-exit in a real runtime.
  if (!process.env.VITEST) {
    process.exit(1);
  }
}

// createClient throws if the key is falsy; supply a harmless placeholder under
// the test runner so module import doesn't blow up before mocks are applied.
const EFFECTIVE_SERVICE_ROLE_KEY =
  SUPABASE_SERVICE_ROLE_KEY || (process.env.VITEST ? 'test-placeholder-key' : '');

// ═══════════════════════════════════════════════════════════════════════════════
// SERVICE ROLE CLIENT — Full DB access, bypasses RLS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * 2026-08-15 FREEZE FIX. There was no fetch timeout anywhere in the server —
 * no AbortController, no Promise.race, nothing. The dealing loop awaits several
 * Supabase calls per hand (loadSeatedPlayers, refreshBlinds, postHandTasks,
 * recoverBustedSeatedHorses), so ONE hung socket stalled that table forever with
 * no error, no retry and nothing to observe. Ten tables dropping out inside a
 * 48-second window on 2026-08-15 is the signature of a degrading shared
 * transport, not ten independent logic bugs.
 *
 * A hard deadline turns a hung request into a rejection the loop's existing
 * catch can back off and retry on.
 */
const DB_TIMEOUT_MS = resolveClientTimeoutMs();
/* Maintenance boundary writers may legitimately wait behind a guarded entry
 * transaction for up to 30 seconds. They use a dedicated client whose HTTP
 * deadline is longer than the database function's 45-second hard ceiling;
 * widening the ordinary game-data client would let a hung hand stall longer. */
const MAINTENANCE_DB_TIMEOUT_MS = resolveMaintenanceClientTimeoutMs();
/* The horse fleet's SEEDING calls get their own, much shorter deadline.
 *
 * The 15-second default above is right for a hand in progress, where giving up
 * on a write is worse than waiting. Seeding is the opposite: a horse that
 * cannot take a seat in a few seconds simply takes one on the next cycle, and
 * nothing is lost by saying so early.
 *
 * Measured 2026-09-11. An uncontended atomic_table_buyin, timed in a
 * self-aborting probe against production, is 132 ms. Its recorded mean across
 * 9,767 calls in 44 hours is 1,336 ms with a 27.3-second maximum, so the
 * middle is fast and the tail is very long. The seeding loop is sequential by
 * construction - each seat updates the exposure and per-host body counts the
 * NEXT decision reads - so one call in that tail stalls every table behind it.
 * A single cycle on 2026-09-11 spent 33 of its 109 seconds on five buy-ins
 * that timed out 5.8 to 11.7 seconds apart, one after another.
 *
 * 5 seconds is 38x the uncontended cost. A call slower than that is abandoned,
 * the chair is freed, and the loop moves on - which is the path the code
 * already takes for a refused buy-in. Nothing is at risk that was not already:
 * the 15-second deadline abandoned the same way, less often, and a seat that
 * committed after the client gave up is read back as taken on the next cycle.
 */
const SEEDING_DB_TIMEOUT_MS = Number(process.env.SEEDING_SUPABASE_TIMEOUT_MS ?? 5_000);

/**
 * PERSISTENT HTTP/TLS KEEP-ALIVE POOL FOR SUPABASE (incident 1e532243 Phase 6).
 *
 * Node's default global undici dispatcher closes idle sockets after 4,000 ms.
 * Across 70+ concurrent engine connections to PostgREST, sockets go idle for
 * >4 s between hands/bursts, leaving ~210 sockets in TIME_WAIT and forcing
 * ~3.65 fresh TLS 1.3 handshakes/sec on the main thread (+22 ms RTT + OpenSSL
 * CPU per re-opened socket). Keeping warm sockets alive for 30 s (max 60 s)
 * across up to 128 connections eliminates TLS churn without adding any external
 * dependency.
 */
export const SUPABASE_KEEP_ALIVE_TIMEOUT_MS = 30_000;
export const SUPABASE_KEEP_ALIVE_MAX_TIMEOUT_MS = 60_000;
export const SUPABASE_MAX_CONNECTIONS = 128;

type UndiciDispatcherCtor = new (opts: {
  keepAliveTimeout: number;
  keepAliveMaxTimeout: number;
  connections: number;
}) => unknown;

export function createSupabaseKeepAliveDispatcher(
  globalObj: Record<PropertyKey, unknown> = globalThis as unknown as Record<PropertyKey, unknown>
): unknown | undefined {
  try {
    const existing = globalObj[Symbol.for('undici.globalDispatcher.1')] as
      | { constructor?: unknown }
      | undefined;
    const ctor = existing?.constructor;
    if (typeof ctor !== 'function') return undefined;
    return new (ctor as UndiciDispatcherCtor)({
      keepAliveTimeout: SUPABASE_KEEP_ALIVE_TIMEOUT_MS,
      keepAliveMaxTimeout: SUPABASE_KEEP_ALIVE_MAX_TIMEOUT_MS,
      connections: SUPABASE_MAX_CONNECTIONS,
    });
  } catch {
    return undefined;
  }
}

let sharedSupabaseDispatcher: unknown | undefined;
let supabaseDispatcherAttempted = false;

function resolveSupabaseKeepAliveDispatcher(): unknown | undefined {
  if (process.env.VITEST) return undefined;
  if (sharedSupabaseDispatcher !== undefined) return sharedSupabaseDispatcher;
  const created = createSupabaseKeepAliveDispatcher();
  if (created !== undefined) {
    sharedSupabaseDispatcher = created;
    supabaseDispatcherAttempted = true;
    return sharedSupabaseDispatcher;
  }
  // Node initializes `undici.globalDispatcher.1` lazily on the first `fetch()`.
  // Allow one retry on the next call once the global dispatcher exists, then
  // stop probing if running in a runtime without undici.
  if (supabaseDispatcherAttempted) return undefined;
  return undefined;
}

function preserveResponseMetadata(buffered: Response, original: Response): Response {
  const clone = buffered.clone.bind(buffered);
  Object.defineProperties(buffered, {
    url: { value: original.url },
    redirected: { value: original.redirected },
    type: { value: original.type },
    clone: { value: () => preserveResponseMetadata(clone(), original) },
  });
  return buffered;
}

/** What one answered attempt says about its event's lane. Only an error
 * answer is parsed, and its body is already buffered. Never throws. */
async function eventOutcomeOf(answered: Response, elapsedMs: number): Promise<EventDbOutcome> {
  let code: unknown;
  if (answered.status >= 400) {
    try {
      code = ((await answered.clone().json()) as { code?: unknown } | null)?.code;
    } catch {
      code = undefined;
    }
  }
  return classifyEventDbOutcome(answered.status, code, elapsedMs);
}

function createBoundedServiceClient(
  timeoutMs: number,
  actorToken?: string,
  replacementSubject = false,
  /* One event's requests are bounded per event (eventDatabaseBulkhead.ts).
     The maintenance client opts out: the freeze's own writers and the
     terminal settlement doors must never park behind an event's hand traffic.
     A viewer-token or original-subject client carries no event at all. */
  eventBulkhead = true
): SupabaseClient {
  const bounded = eventBulkhead && !actorToken && !replacementSubject;
  const clientKey = replacementSubject
    ? 'sb_publishable__41LpJpzrfrb3hSUpEaYCA_tF53bBJx'
    : EFFECTIVE_SERVICE_ROLE_KEY;
  const client = createClient(SUPABASE_URL, clientKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      ...(replacementSubject ? { detectSessionInUrl: false } : {}),
    },
    global: {
      ...(actorToken ? { headers: { Authorization: `Bearer ${actorToken}` } } : {}),
      /**
       * Two layers here, both load-bearing:
       * 1. Per-attempt hard deadline (2026-08-15 freeze fix above) - a hung
       *    socket becomes a rejection the dealing loop can handle.
       * 2. Pre-execution-503 retry (2026-08-31 PGRST002 outage) - PostgREST
       *    returns 503 with code PGRST001/PGRST002/PGRST003 BEFORE the statement
       *    executes (no connection / schema cache loading / pool acquisition
       *    timed out). Replaying those is safe for any method, including the
       *    dealing RPCs - the statement never ran. Any other 503, non-JSON 503,
       *    or network throw is NOT retried here; the loop's existing catch and
       *    backoff still own those. Retries are short (300ms/1.2s) so worst case
       *    stays inside one dealing tick budget.
       */
      fetch: async (input: any, init: any = {}) => {
        const attemptOnce = async () => {
          const callerSignal: AbortSignal | undefined =
            init.signal ??
            (typeof Request !== 'undefined' && input instanceof Request ? input.signal : undefined);
          // Cancellation may precede this attempt, including during retry backoff.
          callerSignal?.throwIfAborted();
          // A Request object's body stream is consumed by fetch - clone per
          // attempt so a retry never replays a consumed stream. (supabase-js
          // passes a URL string + init in practice; this is belt-and-braces.)
          const attemptInput =
            typeof Request !== 'undefined' && input instanceof Request ? input.clone() : input;
          const ctl = new AbortController();
          let rejectBoundary!: (reason: unknown) => void;
          const boundary = new Promise<never>((_resolve, reject) => {
            rejectBoundary = reject;
          });
          /* A PARKED CALL'S DEADLINE IS NOT A FATAL (2026-11-19). The race
             below is the boundary's only reader, and an attempt parked behind
             its event's bound (eventDatabaseBulkhead) has not reached it yet.
             Its deadline then rejected a promise nobody watched, which
             index.ts drains the whole engine for. The parked caller still
             gets the same rejection through ctl.signal; this only marks the
             boundary handled. */
          boundary.catch(() => undefined);
          const refuse = (reason: unknown) => {
            rejectBoundary(reason);
            ctl.abort(reason);
          };
          const t = setTimeout(() => refuse(new Error('supabase_timeout')), timeoutMs);
          const onAbort = () => refuse(callerSignal!.reason);
          /* ONE EVENT'S REQUESTS ARE BOUNDED (2026-11-18). The slot is taken
             inside this attempt's own deadline and caller abort, so a parked
             request ends exactly as a slow one always has. Outside an event's
             authority there is no key and nothing here runs. */
          const eventKey = bounded ? currentTournamentIdOrNull() : null;
          let permit: EventDbPermit | null = null;
          let eventOutcome: EventDbOutcome = 'neutral';
          let sentAt = 0;
          try {
            callerSignal?.addEventListener('abort', onAbort, { once: true });
            callerSignal?.throwIfAborted();
            if (eventKey !== null) {
              const admitted = eventDatabaseBulkhead.acquire(
                eventKey,
                ctl.signal,
                getEventDbPriorityOverride() ?? classifyEventDbPriority(attemptInput)
              );
              // Under the bound the permit is returned synchronously: no await.
              permit = admitted instanceof Promise ? await admitted : admitted;
              sentAt = performance.now();
            }
            const operation = measureLightningFoldFetch(async (timing) => {
              const requestHeaders =
                typeof Request !== 'undefined' && attemptInput instanceof Request
                  ? attemptInput.headers
                  : undefined;
              const headers = new Headers(requestHeaders ?? init.headers);
              // Preserve caller headers, then stamp the immutable actor last.
              if (requestHeaders && init.headers) {
                new Headers(init.headers).forEach((value, name) => headers.set(name, value));
              }
              // The DB guard rejects server actor markers paired with a viewer JWT.
              let authoritativeHeaders: Headers;
              if (actorToken) {
                const url = new URL(
                  typeof Request !== 'undefined' && attemptInput instanceof Request
                    ? attemptInput.url
                    : String(attemptInput)
                );
                if (
                  url.origin !== new URL(SUPABASE_URL).origin ||
                  ![
                    '/rest/v1/rpc/ca_member_record_can_subscribe',
                    '/rest/v1/rpc/ca_club_roster_can_subscribe',
                  ].includes(url.pathname) ||
                  (init.method || 'GET').toUpperCase() !== 'POST'
                )
                  throw new Error('private_record_acl_request_boundary');
                authoritativeHeaders = headers;
                for (const name of [
                  'x-smarter-data-actor',
                  'x-smarter-data-protocol',
                  'x-smarter-tournament-id',
                  'x-smarter-tournament-lease-generation',
                ])
                  authoritativeHeaders.delete(name);
                authoritativeHeaders.set('Authorization', `Bearer ${actorToken}`);
              } else if (replacementSubject) {
                // This finite input device authenticates the original player,
                // never a service/tournament actor. It may use only the normal
                // join door and its own Auth session, with local cleanup only.
                const url = new URL(
                  typeof Request !== 'undefined' && attemptInput instanceof Request
                    ? attemptInput.url
                    : String(attemptInput)
                );
                const method = (
                  init.method ??
                  (typeof Request !== 'undefined' && attemptInput instanceof Request
                    ? attemptInput.method
                    : 'GET')
                ).toUpperCase();
                if (
                  url.origin !== new URL(SUPABASE_URL).origin ||
                  ![
                    'POST /auth/v1/verify',
                    'GET /auth/v1/user',
                    'POST /auth/v1/logout',
                    'POST /rest/v1/rpc/fn_join_club_atomic',
                  ].includes(`${method} ${url.pathname}`) ||
                  (url.pathname === '/auth/v1/logout' && url.searchParams.get('scope') !== 'local')
                )
                  throw new Error('original_subject_request_boundary');
                authoritativeHeaders = headers;
                for (const name of [
                  'x-smarter-data-actor',
                  'x-smarter-data-protocol',
                  'x-smarter-tournament-id',
                  'x-smarter-tournament-lease-generation',
                ])
                  authoritativeHeaders.delete(name);
              } else {
                authoritativeHeaders = stampOwnedDataActorHeaders(headers);
              }
              const dispatcher = resolveSupabaseKeepAliveDispatcher();
              const response = await fetch(attemptInput, {
                ...init,
                headers: authoritativeHeaders,
                signal: ctl.signal,
                ...(dispatcher !== undefined ? { dispatcher } : {}),
              });
              if (
                !process.env.VITEST &&
                sharedSupabaseDispatcher === undefined &&
                !supabaseDispatcherAttempted
              ) {
                const postInit = createSupabaseKeepAliveDispatcher();
                supabaseDispatcherAttempted = true;
                if (postInit !== undefined) sharedSupabaseDispatcher = postInit;
              }
              timing.headers(response);
              if (ctl.signal.aborted) {
                // Late completion cannot become success or start a replay.
                void response.body?.cancel(ctl.signal.reason).catch(() => {});
                ctl.signal.throwIfAborted();
              }
              // Consume the actual body under the deadline. Returning its
              // buffered bytes keeps later SDK decoding off the network stream.
              const bytes = response.body === null ? null : await response.arrayBuffer();
              timing.bodyComplete();
              ctl.signal.throwIfAborted();
              if (bytes === null) return response;
              return preserveResponseMetadata(
                new Response(bytes, {
                  status: response.status,
                  statusText: response.statusText,
                  headers: response.headers,
                }),
                response
              );
            });
            // Abort is cooperative; reject independently if transport stalls.
            // The race observes late failures without replaying ambiguous writes.
            try {
              const answered = await Promise.race([operation, boundary]);
              if (permit) eventOutcome = await eventOutcomeOf(answered, performance.now() - sentAt);
              return answered;
            } catch (error) {
              // A reply that never arrived is counted for DatabaseRepliesLost
              // (dbReplyMetrics.ts) and rethrown unchanged.
              recordDbAttemptFailure(error);
              if (permit) eventOutcome = classifyEventDbFailure(error, performance.now() - sentAt);
              throw error;
            }
          } finally {
            clearTimeout(t);
            callerSignal?.removeEventListener('abort', onAbort);
            if (permit) eventDatabaseBulkhead.release(permit, eventOutcome);
          }
        };

        const RETRYABLE = new Set(['PGRST001', 'PGRST002', 'PGRST003']);
        const DELAYS_MS = [300, 1200];
        let attempt = 0;
        for (;;) {
          const resp = await attemptOnce();
          // A fenced manager generation stands down at the boundary that saw
          // the fence (tournamentManagerFence.ts). The response itself is
          // still returned so the caller's own error handling runs once.
          if (resp.status === 403 && !replacementSubject) await observeFenceInResponse(resp);
          recordDbResponseStatus(resp.status);
          if (resp.status !== 503 || attempt >= DELAYS_MS.length) return resp;
          let code: unknown;
          try {
            code = ((await resp.clone().json()) as { code?: unknown } | null)?.code;
          } catch {
            return resp;
          }
          if (typeof code !== 'string' || !RETRYABLE.has(code)) return resp;
          await new Promise((r) => setTimeout(r, DELAYS_MS[attempt] + Math.random() * 200));
          attempt++;
        }
      },
    },
  });
  return bindRealtimeCallbacksToRegistration(client);
}

export const supabase: SupabaseClient = createBoundedServiceClient(DB_TIMEOUT_MS);

/** Only the serialized maintenance save/clear RPCs use this longer deadline. */
export const maintenanceSupabase: SupabaseClient = createBoundedServiceClient(
  MAINTENANCE_DB_TIMEOUT_MS,
  undefined,
  false,
  false
);

/* The horse fleet's seat-purchase client. See SEEDING_DB_TIMEOUT_MS. */
export const seedingSupabase: SupabaseClient = createBoundedServiceClient(SEEDING_DB_TIMEOUT_MS);

/** An isolated, ordinary player session for the original replacement join.
 * Constructor and bounded transport remain owned here, using the public key
 * without stamping service or tournament authority on player requests. */
export function createReplacementSubjectClient(url: string): SupabaseClient {
  if (url !== SUPABASE_URL) throw new Error('original_subject_configuration_mismatch');
  return createBoundedServiceClient(DB_TIMEOUT_MS, undefined, true);
}
/* Exported so callers can DERIVE their batch sizes from the budget that
   actually binds them, instead of writing a literal that cannot notice
   when its own per-item cost changes. See cashAccountingBatchBudget.ts. */
export { DB_TIMEOUT_MS };
export { SEEDING_DB_TIMEOUT_MS };

// ═══════════════════════════════════════════════════════════════════════════════
// REALTIME BROADCASTING — Push hand state to all connected clients
// ═══════════════════════════════════════════════════════════════════════════════

// Channel cache to avoid creating new channels for every broadcast
// Phase 1.1 PR-5 (NO-GO-2): broadcastHandState + channelCache + cleanup*
// deleted. The Supabase Realtime `hand-state:{tableId}` channel is no longer
// the game-state transport — engine WebSocket at /ws/table/:tableId is the
// sole path, served by TableStateHub in server/src/transport/.

/** Fixed read-only private-topic ACL, evaluated with the socket JWT/auth.uid(). */
export async function privateRecordTopicAllowed(token: string, topic: string): Promise<boolean> {
  const fn = topic.startsWith('member-record:')
    ? 'ca_member_record_can_subscribe'
    : 'ca_club_roster_can_subscribe';
  const actor = createBoundedServiceClient(DB_TIMEOUT_MS, token);
  const { data, error } = await actor.rpc(fn, { topic });
  if (error) throw error;
  return data === true;
}
