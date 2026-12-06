/**
 * THE TRIAL'S OWN DELIVERY (2026-12-03, PLO-OWNER lead-14 worker TRIAL; HorseOptionTrial.ts).
 *
 *   main thread: fn_ca_horse_option_trial_effective  (read every OPTION_TRIAL_DELIVERY_MS)
 *     -> OPTION_TRIAL_STATE message to every decision worker
 *       -> worker inbox -> OptionTrialSource -> OptionTrialHolder (validates, fails safe to NO trial)
 *
 * WHY ITS OWN MESSAGE AND CALL. The switch answer is parsed strictly (parseOptionSwitchConfig voids the whole option
 * set on an extra key, optionSwitchStatesFrom on an unknown state): a trial carried inside it would switch every ON
 * option to its release default on any build that does not know the trial (a rollback included). A build that does
 * not know this message never asks for it; a worker that gets an OPTION_TRIAL_STATE it cannot read ignores it.
 *
 * EVERY FAILURE READS AS NO TRIAL: nothing delivered; a database without the function (the migration not installed:
 * PGRST202 / 42883) is delivered as an empty answer; two failed reads in a row deliver `unreadable`; a delivery older
 * than OPTION_TRIAL_STALE_MS; a message off the documented shape. Freshness is measured from the database read, as for
 * the switch (styleSwitchDelivery.ts).
 */
import { OPTION_TRIAL_STALE_MS, type OptionTrialSource } from '../HorseOptionTrial.js';

export interface OptionTrialStateMessage {
  type: 'OPTION_TRIAL_STATE';
  seq: number;
  status: 'ok' | 'unreadable';
  readAtEpochMs: number;
  config: unknown;
}

export function optionTrialMessageValid(value: unknown): value is OptionTrialStateMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    v.type === 'OPTION_TRIAL_STATE' &&
    Object.keys(v).sort().join(',') === 'config,readAtEpochMs,seq,status,type' &&
    typeof v.readAtEpochMs === 'number' &&
    Number.isFinite(v.readAtEpochMs) &&
    v.readAtEpochMs > 0 &&
    Number.isSafeInteger(v.seq) &&
    (v.seq as number) >= 0 &&
    (v.status === 'ok' || (v.status === 'unreadable' && v.config === null))
  );
}

/** The worker side: takes OPTION_TRIAL_STATE messages and serves the last one as an OptionTrialSource. */
export function createOptionTrialWorkerInbox(
  clock: () => number = () => performance.now(),
  wallClock: () => number = () => Date.now()
): { receive(input: unknown): boolean; source: OptionTrialSource } {
  let last:
    | { kind: 'ok'; raw: unknown; receivedAtMs: number }
    | { kind: 'unreadable' }
    | { kind: 'invalid' }
    | null = null;
  let highestSeq = -1;
  return {
    receive(input: unknown): boolean {
      if ((input as { type?: unknown } | null)?.type !== 'OPTION_TRIAL_STATE') return false;
      if (!optionTrialMessageValid(input)) {
        last = { kind: 'invalid' };
        return true;
      }
      if (input.seq <= highestSeq) return true;
      highestSeq = input.seq;
      const ageMs = Math.max(0, wallClock() - input.readAtEpochMs);
      last =
        input.status === 'ok'
          ? { kind: 'ok', raw: input.config, receivedAtMs: clock() - ageMs }
          : { kind: 'unreadable' };
      return true;
    },
    source: () => {
      if (!last) return { kind: 'absent' };
      if (last.kind === 'unreadable') throw new Error('option_trial_unreadable');
      if (last.kind === 'invalid') return { kind: 'present', raw: null, receivedAtMs: clock() };
      return { kind: 'present', raw: last.raw, receivedAtMs: last.receivedAtMs };
    },
  };
}

/** Half the staleness: a worker's trial reading is at most about 30 s old. */
export const OPTION_TRIAL_DELIVERY_MS = 30_000;
export const OPTION_TRIAL_READ_TIMEOUT_MS = 10_000;
export const OPTION_TRIAL_FAILURES_BEFORE_UNREADABLE = 2;
// the staleness the holder applies must leave room for a missed delivery
if (OPTION_TRIAL_STALE_MS < 2 * OPTION_TRIAL_DELIVERY_MS)
  throw new Error('trial delivery slower than its staleness');

export interface OptionTrialDeliveryDeps {
  read: () => Promise<unknown>;
  broadcast: (message: OptionTrialStateMessage) => void;
  intervalMs?: number;
  readTimeoutMs?: number;
  now?: () => number;
  warn?: (message: string) => void;
}

/** The main-thread side. start() reads at once and then every intervalMs; the timer never holds the process. */
export function createOptionTrialDelivery(deps: OptionTrialDeliveryDeps): {
  start(): Promise<void>;
  stop(): void;
  tick(): Promise<void>;
} {
  const intervalMs = deps.intervalMs ?? OPTION_TRIAL_DELIVERY_MS;
  const readTimeoutMs = deps.readTimeoutMs ?? OPTION_TRIAL_READ_TIMEOUT_MS;
  const now = deps.now ?? (() => Date.now());
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  let seq = 0;
  let failures = 0;
  let inFlight = false;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  const post = (message: OptionTrialStateMessage): void => {
    try {
      deps.broadcast(message);
    } catch {
      /* a worker that missed it ages its last reading out: no trial */
    }
  };
  const tick = async (): Promise<void> => {
    if (inFlight || stopped) return;
    inFlight = true;
    let deadline: ReturnType<typeof setTimeout> | null = null;
    const readAt = now();
    try {
      const config = await Promise.race([
        deps.read(),
        new Promise<never>((_, reject) => {
          deadline = setTimeout(
            () => reject(new Error('option trial read timed out')),
            readTimeoutMs
          );
          deadline.unref?.();
        }),
      ]);
      if (stopped) return;
      failures = 0;
      post({ type: 'OPTION_TRIAL_STATE', seq: ++seq, status: 'ok', readAtEpochMs: readAt, config });
    } catch (error) {
      if (stopped) return;
      failures += 1;
      if (failures >= OPTION_TRIAL_FAILURES_BEFORE_UNREADABLE)
        post({
          type: 'OPTION_TRIAL_STATE',
          seq: ++seq,
          status: 'unreadable',
          readAtEpochMs: now(),
          config: null,
        });
      if (failures === 1)
        warn(
          `[HorseOptionTrial] the trial could not be read; no trial applies until it is read again: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
    } finally {
      if (deadline) clearTimeout(deadline);
      inFlight = false;
    }
  };
  return {
    start(): Promise<void> {
      if (timer || stopped) return Promise.resolve();
      const first = tick();
      timer = setInterval(() => void tick(), intervalMs);
      timer.unref?.();
      return first;
    },
    stop(): void {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
    tick,
  };
}

/** The answer of a database without the function: no trial. */
export const OPTION_TRIAL_NONE = Object.freeze({ version: 1, trials: Object.freeze([]) });

type TrialRpc = (
  fn: 'fn_ca_horse_option_trial_effective'
) => PromiseLike<{ data: unknown; error: { message?: string; code?: string } | null }>;

/** Over any RPC caller: the function's answer; a database without it answers no trial; any other failure rejects. */
export async function readOptionTrialThrough(rpc: TrialRpc): Promise<unknown> {
  const { data, error } = await rpc('fn_ca_horse_option_trial_effective');
  if (!error) return data;
  if (
    error.code === 'PGRST202' ||
    error.code === '42883' ||
    /could not find the function|function .* does not exist/i.test(error.message ?? '')
  )
    return OPTION_TRIAL_NONE;
  throw new Error(error.message || 'fn_ca_horse_option_trial_effective failed');
}

/** The production read: the service-role RPC, imported lazily so the engine module graph does not change. */
export async function readOptionTrialFromDatabase(): Promise<unknown> {
  const { supabase } = await import('../../services/supabase/client.js');
  return readOptionTrialThrough((fn) => supabase.rpc(fn));
}
