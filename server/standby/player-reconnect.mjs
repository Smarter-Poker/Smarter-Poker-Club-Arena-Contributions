// Installed only on the isolated Backup host. Never log a bearer or a snapshot.
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const [mode, table, user, seat, from, to] = process.argv.slice(2);
const engine = 'club-arena-engine-standby:8080';
const kong = 'http://supabase_kong_standby:8000';
// THE WITNESS LASTS AS LONG AS THE REHEARSAL IT WATCHES (2026-11-26, O30c).
// trial_swap (standby-trials.sh) allows the break up to t0 + 1800 s to thaw and
// then up to 1200 s for the successor to deal. A fixed 12-minute witness gave up
// first on a 207-seat copy whose last-hand drain alone took 483 s (run
// 45918356098): the engine thawed and dealt, and the rehearsal was refused.
export const WITNESS_BUDGET_MS = (1800 + 1200) * 1000;
const deadline = Date.now() + WITNESS_BUDGET_MS;

// THE FIXTURE SIGN-IN OUTLASTS AN AUTH SERVICE THAT IS STILL WARMING (2026-11-29).
// Run 46307999770 certified on a copy restored two minutes earlier. The engine
// was live in 11 seconds and dealing; the copy's own auth service answered the
// fixture's first request with 500 and the whole rehearsal was refused as
// "player_session_unavailable", 14 seconds in. A 5xx or a dropped connection
// from the isolated auth service is "not ready yet", so it is asked again for
// a bounded time. Any other answer (4xx) is a real refusal and is not retried.
// The whole wait fits inside start_player_witness's 45 seconds.
export const FIXTURE_AUTH_BUDGET_MS = 30000;
export const FIXTURE_AUTH_RETRY_MS = 2000;
export async function fixtureAuthRequest(
  url,
  init,
  { fetchImpl = fetch, wait = delay, now = Date.now, budgetMs = FIXTURE_AUTH_BUDGET_MS } = {}
) {
  const giveUpAt = now() + budgetMs;
  for (;;) {
    let response = null;
    try {
      response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(10000) });
    } catch {
      response = null;
    }
    if (response && response.status < 500) return response;
    if (now() + FIXTURE_AUTH_RETRY_MS >= giveUpAt) return response ?? { ok: false, status: 0 };
    await wait(FIXTURE_AUTH_RETRY_MS);
  }
}

async function session() {
  if (process.env.ENGINE_STANDBY_CLONE !== '1' || process.env.SUPABASE_URL !== kong)
    throw Error('Backup qualification requires isolated authentication');
  const password = randomBytes(32).toString('hex');
  const email = 'standby-' + user + '@example.invalid';
  const admin = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const update = await fixtureAuthRequest(kong + '/auth/v1/admin/users/' + user, {
    method: 'PUT',
    headers: {
      apikey: admin,
      authorization: 'Bearer ' + admin,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  if (!update.ok) throw Error('Backup fixture identity initialization failed ' + update.status);
  const response = await fixtureAuthRequest(kong + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { apikey: process.env.SUPABASE_ANON_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) throw Error('Backup fixture sign-in failed ' + response.status);
  const auth = await response.json();
  if (auth.user?.id !== user || !auth.access_token) throw Error('unexpected fixture identity');
  process.stdout.write(auth.access_token);
}

async function identity() {
  const health = await fetch('http://' + engine + '/health', { signal: AbortSignal.timeout(3000) });
  if (!health.ok) throw Error('Backup health ' + health.status);
  return (await health.json()).releaseSha;
}

// THE WITNESS NAMES WHAT IT SAW (2026-12-07, run 47763676598). The swap had
// passed and the witness sat until its budget ran out, then said only "player
// snapshot deadline". Nothing told the rehearsal whether the successor never
// answered, the table stopped dealing, or the witness player had left the seat.
// The deadline now names its case from counts alone. Per the first line of this
// file it never carries a bearer, a snapshot, a table id or a user id.
export function deadlineCase({
  predecessor,
  proved,
  tableSnapshots,
  seatedSnapshots,
  lastSeated,
  deltas = 0,
}) {
  const prefix = 'player snapshot deadline: ';
  const engine = predecessor ? 'predecessor' : 'successor';
  const seen = '(' + seatedSnapshots + ' of ' + tableSnapshots + ' snapshots)';
  if (tableSnapshots === 0) return prefix + engine + ' sent no snapshot for the table';
  if (!proved) return prefix + 'the player was not at the seat on the ' + engine + ' ' + seen;
  if (predecessor) return prefix + 'seat seen on the predecessor, its connection never closed';
  if (!lastSeated)
    return prefix + 'seat recovered, then the player was no longer at the seat ' + seen;
  const updates = deltas > 0 ? ', the table kept sending updates' : ', the table sent no update';
  return prefix + 'seat recovered, the table dealt no further hand ' + seen + updates;
}

// Only these messages leave the witness. Anything else (a parse error can
// quote the frame it choked on) is reduced to the error's class name.
const NAMED_FAILURES = [
  'player snapshot deadline',
  'Backup table socket error',
  'socket closed before player snapshot',
  'predecessor unavailable',
  'successor unavailable',
  'successor changed during snapshot',
];
export function namedFailure(error) {
  const message = String(error?.message ?? '');
  if (NAMED_FAILURES.some((known) => message.startsWith(known))) return message.slice(0, 200);
  return (
    'unexpected ' +
    String(error?.name || 'Error')
      .replace(/[^A-Za-z]/g, '')
      .slice(0, 40)
  );
}

export async function observe({ url, token, predecessor, table, user, seat, connected, deadline }) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, ['bearer', token]);
    let proved = false;
    let firstHand;
    let lastResync = 0;
    // Counts only: what the deadline needs to name its case.
    const seen = { tableSnapshots: 0, seatedSnapshots: 0, lastSeated: false, deltas: 0 };
    // One budget for the whole witness: a per-phase cap shorter than the
    // rehearsal's own waits refuses a swap that is still inside them.
    const timer = setTimeout(
      () => finish(Error(deadlineCase({ predecessor, proved, ...seen }))),
      Math.max(0, deadline - Date.now())
    );
    function finish(error) {
      clearTimeout(timer);
      socket.onclose = null;
      socket.close();
      if (error) reject(error);
      else resolve();
    }
    socket.onmessage = ({ data }) => {
      try {
        const frame = JSON.parse(data);
        if (frame.type === 'PING') socket.send(JSON.stringify({ type: 'PONG', ts: frame.ts }));
        if (frame.type === 'DELTA' && frame.tableId === table) seen.deltas++;
        if (
          !predecessor &&
          proved &&
          frame.type === 'DELTA' &&
          frame.tableId === table &&
          Date.now() - lastResync >= 2000
        ) {
          lastResync = Date.now();
          socket.send(JSON.stringify({ type: 'RESYNC' }));
        }
        if ((predecessor && proved) || frame.type !== 'SNAPSHOT' || frame.tableId !== table) return;
        seen.tableSnapshots++;
        seen.lastSeated = false;
        const players = frame.state?.players;
        if (!Array.isArray(players)) return;
        const matching = players.filter(
          (player) => player.user_id === user && player.seat === Number(seat)
        );
        if (matching.length !== 1 || !Number.isFinite(matching[0].stack)) return;
        const hand = frame.state.hand_number;
        if (!Number.isSafeInteger(hand) || hand < 0) return;
        seen.seatedSnapshots++;
        seen.lastSeated = true;
        const nextHand = proved && hand > firstHand;
        if (!proved) firstHand = hand;
        proved = true;
        if (predecessor) connected();
        else if (nextHand) finish();
      } catch (error) {
        finish(error);
      }
    };
    socket.onerror = () => finish(Error('Backup table socket error'));
    socket.onclose = () => {
      clearTimeout(timer);
      if (predecessor && proved) resolve();
      else reject(Error('socket closed before player snapshot'));
    };
  });
}

async function witness() {
  const token = readFileSync(0, 'utf8').trim();
  if (!token || (await identity()) !== from) throw Error('predecessor unavailable');
  const connection = {
    url: 'ws://' + engine + '/ws/table/' + table + '?v=1',
    token,
    table,
    user,
    seat,
    deadline,
    connected: () => writeFileSync('/proof/connected', 'connected\n', { flag: 'wx' }),
  };
  await observe({ ...connection, predecessor: true });
  while (Date.now() < deadline) {
    let active;
    try {
      active = await identity();
    } catch {
      /* Engine is changing. */
    }
    if (active === to) {
      await observe({ ...connection, predecessor: false });
      if ((await identity()) !== to) throw Error('successor changed during snapshot');
      console.log(
        JSON.stringify({ from, to, sameSession: true, seatRecovered: true, nextHandObserved: true })
      );
      return;
    }
    await delay(500);
  }
  throw Error('successor unavailable');
}
// The session issuer is fed to node on stdin inside the predecessor.
if (
  process.argv[1] === '-' ||
  (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
) {
  if (mode === 'session') await session();
  else if (mode === 'witness') {
    try {
      await witness();
    } catch (error) {
      // One line for the rehearsal's verdict, one for the job log; both named.
      const witnessFailed = namedFailure(error);
      console.log(JSON.stringify({ from, to, witnessFailed }));
      console.error('Error: ' + witnessFailed);
      process.exit(1);
    }
  } else throw Error('unknown qualification mode');
}
