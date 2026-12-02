/**
 * ONE TAB READS, EVERY TAB OF THE SAME ACCOUNT KNOWS (2026-12-01).
 *
 * Measured 2026-12-01: with several Club Arena tabs open, EACH tab asked
 * `ca_club_live_seats` and `fn_profile_presence` about once a minute. The law:
 * two tabs of the same signed-in account watching the same club (or the same
 * accounts) make one read per interval between them; an answer is never
 * taken across accounts or clubs, never when stale or malformed; an explicit
 * recheck always reads; a hidden tab takes answers but never reads; and with
 * no BroadcastChannel every tab reads exactly as before.
 *
 * Each "tab" is a fresh module instance (vi.resetModules + dynamic import)
 * with its own signed-in account; the tabs share one fake BroadcastChannel
 * bus, one mocked supabase.rpc and one mocked readPresence.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  readPresence: vi.fn(),
}));

vi.mock('../src/lib/supabase', () => ({ supabase: { rpc: h.rpc } }));
vi.mock('../src/lib/ownProfile', () => ({ readPresence: h.readPresence }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

type SeatsLib = typeof import('../src/lib/clubLiveSeats');
type PresenceLib = typeof import('../src/lib/profilePresence');

interface Tab {
  seats: SeatsLib;
  presence: PresenceLib;
  signIn(id: string | null): void;
}

const INTERVAL = 60_000;

/* ── A fake BroadcastChannel: same-name instances, never the sender itself. ── */
class FakeChannel {
  static open = new Set<FakeChannel>();
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(public name: string) {
    FakeChannel.open.add(this);
  }
  postMessage(data: unknown): void {
    const copy = JSON.parse(JSON.stringify(data)) as unknown;
    for (const other of [...FakeChannel.open]) {
      if (other !== this && other.name === this.name) {
        other.onmessage?.({ data: copy } as MessageEvent);
      }
    }
  }
  close(): void {
    FakeChannel.open.delete(this);
  }
}

/** Post on a channel as if from a third tab. */
function sendFromElsewhere(name: string, data: unknown): void {
  const outsider = new FakeChannel(name);
  outsider.postMessage(data);
  outsider.close();
}

const tabs: Tab[] = [];
async function openTab(viewer: string | null): Promise<Tab> {
  vi.resetModules();
  const seats = await import('../src/lib/clubLiveSeats');
  const presence = await import('../src/lib/profilePresence');
  // Each module instance has its own real store: one signed-in account per tab.
  const { useUserStore } = await import('../src/stores/useUserStore');
  const tab: Tab = {
    seats,
    presence,
    signIn(id) {
      useUserStore.setState({
        user: id ? ({ id } as ReturnType<typeof useUserStore.getState>['user']) : null,
      });
    },
  };
  tab.signIn(viewer);
  tabs.push(tab);
  return tab;
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

let visibility: DocumentVisibilityState = 'visible';
/** The database's live seats per club right now. */
let seatRows: Record<string, unknown[]> = {};

function row(user: string, table = 't1') {
  return {
    user_id: user,
    table_id: table,
    tournament_id: null,
    name: 'Table One',
    stakes: '1/2',
    is_tournament: false,
    alias: user.toUpperCase(),
    username: user,
    avatar_url: null,
    joined_at: null,
  };
}

const seatReads = () => h.rpc.mock.calls.filter((c) => c[0] === 'ca_club_live_seats').length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-01T12:00:00Z'));
  vi.stubGlobal('BroadcastChannel', FakeChannel);
  FakeChannel.open.clear();
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  });
  seatRows = { c1: [row('a')], c2: [row('z')] };
  h.rpc.mockReset();
  h.rpc.mockImplementation(async (_fn: string, args: { p_club_id: string }) => ({
    data: seatRows[args.p_club_id] ?? [],
    error: null,
  }));
  h.readPresence.mockReset();
  h.readPresence.mockImplementation(async (ids: readonly string[]) => {
    const out = new Map<string, boolean>();
    for (const id of ids) out.set(id, id !== 'off');
    return out;
  });
});

afterEach(() => {
  for (const tab of tabs.splice(0)) {
    tab.seats.resetClubLiveSeatsForTests();
    tab.presence.resetProfilePresenceForTests();
  }
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

/*
 * A tab hears only while it watches (its channel opens with its first watch),
 * so a newly opened tab reads once; from then on the tabs share. Real tabs
 * never start their minute clocks in the same millisecond, so every test
 * staggers the second tab.
 */
describe('club live seats: one read per club per interval across tabs', () => {
  it('two tabs of the same account and club make one read per interval', async () => {
    const one = await openTab('viewer-1');
    const two = await openTab('viewer-1');
    const heardOne = vi.fn();
    const heardTwo = vi.fn();
    one.seats.watchClubLiveSeats('c1', heardOne);
    await flush();
    vi.advanceTimersByTime(10_000);
    two.seats.watchClubLiveSeats('c1', heardTwo);
    await flush();
    expect(seatReads()).toBe(2);

    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(INTERVAL);
      await flush();
    }
    // Ten minutes, two tabs: ten reads, not twenty.
    expect(seatReads()).toBe(12);
    // Both tabs still follow every answer that was read.
    seatRows.c1 = [row('b')];
    await vi.advanceTimersByTimeAsync(INTERVAL);
    await flush();
    expect(seatReads()).toBe(13);
    expect([...heardOne.mock.calls.at(-1)![0].keys()]).toEqual(['b']);
    expect([...heardTwo.mock.calls.at(-1)![0].keys()]).toEqual(['b']);
  });

  it('never takes another account or another club', async () => {
    const one = await openTab('viewer-1');
    const other = await openTab('viewer-2');
    const sameViewerOtherClub = await openTab('viewer-1');
    const sameViewerSameClub = await openTab('viewer-1');
    one.seats.watchClubLiveSeats('c1', vi.fn());
    const heardOther = vi.fn();
    const heardOtherClub = vi.fn();
    const heardSame = vi.fn();
    other.seats.watchClubLiveSeats('c1', heardOther);
    sameViewerOtherClub.seats.watchClubLiveSeats('c2', heardOtherClub);
    sameViewerSameClub.seats.watchClubLiveSeats('c1', heardSame);
    await flush();
    for (const f of [heardOther, heardOtherClub, heardSame]) f.mockClear();
    vi.advanceTimersByTime(1);
    seatRows.c1 = [row('n')];
    one.seats.recheckClubLiveSeats('c1');
    await flush();
    expect(heardOther).not.toHaveBeenCalled();
    expect(heardOtherClub).not.toHaveBeenCalled();
    // The control: the same account on the same club takes it.
    expect([...heardSame.mock.calls.at(-1)![0].keys()]).toEqual(['n']);
  });

  it('an explicit recheck always reads the server', async () => {
    const one = await openTab('viewer-1');
    const two = await openTab('viewer-1');
    one.seats.watchClubLiveSeats('c1', vi.fn());
    await flush();
    vi.advanceTimersByTime(10_000);
    const heardTwo = vi.fn();
    two.seats.watchClubLiveSeats('c1', heardTwo);
    await flush();
    vi.advanceTimersByTime(5_000);
    seatRows.c1 = [row('r')];
    one.seats.recheckClubLiveSeats('c1');
    await flush();
    expect(seatReads()).toBe(3);
    // The second tab holds that fresh answer, and its recheck still reads.
    expect([...heardTwo.mock.calls.at(-1)![0].keys()]).toEqual(['r']);
    two.seats.recheckClubLiveSeats('c1');
    await flush();
    expect(seatReads()).toBe(4);
  });

  it('a fresh answer stands in for a due read; a stale one does not', async () => {
    const one = await openTab('viewer-1');
    const two = await openTab('viewer-1');
    one.seats.watchClubLiveSeats('c1', vi.fn());
    await flush();
    vi.advanceTimersByTime(10_000);
    two.seats.watchClubLiveSeats('c1', vi.fn());
    await flush();
    vi.advanceTimersByTime(5_000);
    one.seats.recheckClubLiveSeats('c1');
    await flush();
    expect(seatReads()).toBe(3);
    // The tabs come back seconds later: each stands on the other's answer.
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(seatReads()).toBe(3);
    // One interval later what each holds is too old: both read.
    vi.setSystemTime(Date.now() + INTERVAL);
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(seatReads()).toBe(5);
  });

  it('a malformed message is ignored', async () => {
    const one = await openTab('viewer-1');
    const heard = vi.fn();
    one.seats.watchClubLiveSeats('c1', heard);
    await flush();
    heard.mockClear();
    const good = {
      kind: 'club-live-seats',
      v: 1,
      viewer: 'viewer-1',
      clubId: 'c1',
      readAt: Date.now() + 1,
      seats: [row('x')],
    };
    vi.advanceTimersByTime(5);
    for (const bad of [
      null,
      'nope',
      { ...good, v: 2 },
      { ...good, viewer: '' },
      { ...good, clubId: 7 },
      { ...good, readAt: 'soon' },
      { ...good, seats: 'x' },
      { ...good, seats: [{ ...good.seats[0], user_id: 5 }] },
      { ...good, seats: [{ ...good.seats[0], is_tournament: 'no' }] },
      { ...good, viewer: 'viewer-2' },
      { ...good, readAt: Date.now() - INTERVAL },
    ]) {
      sendFromElsewhere('club-arena-live-seats-v1', bad);
    }
    expect(heard).not.toHaveBeenCalled();
    // The well-formed one lands, which proves the others were refused.
    sendFromElsewhere('club-arena-live-seats-v1', good);
    expect(heard).toHaveBeenCalledTimes(1);
    expect([...heard.mock.calls[0][0].keys()]).toEqual(['x']);
  });

  it('a hidden tab takes answers but never reads', async () => {
    const one = await openTab('viewer-1');
    const two = await openTab('viewer-1');
    one.seats.watchClubLiveSeats('c1', vi.fn());
    await flush();
    vi.advanceTimersByTime(10_000);
    const heardTwo = vi.fn();
    two.seats.watchClubLiveSeats('c1', heardTwo);
    await flush();
    expect(seatReads()).toBe(2);

    // A read starts while visible and lands after the tabs are hidden.
    let land!: () => void;
    h.rpc.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          land = () => resolve({ data: [row('late')], error: null });
        })
    );
    vi.advanceTimersByTime(1);
    one.seats.recheckClubLiveSeats('c1');
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    heardTwo.mockClear();
    land();
    await flush();
    expect([...heardTwo.mock.calls.at(-1)![0].keys()]).toEqual(['late']);
    const before = seatReads();
    await vi.advanceTimersByTimeAsync(INTERVAL * 5);
    await flush();
    expect(seatReads()).toBe(before);
  });

  it('without BroadcastChannel each tab reads exactly as before', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const one = await openTab('viewer-1');
    const two = await openTab('viewer-1');
    one.seats.watchClubLiveSeats('c1', vi.fn());
    await flush();
    vi.advanceTimersByTime(10_000);
    two.seats.watchClubLiveSeats('c1', vi.fn());
    await flush();
    expect(seatReads()).toBe(2);
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(INTERVAL);
      await flush();
    }
    expect(seatReads()).toBe(22);
  });
});

describe('presence: only the accounts another tab answered are taken', () => {
  const askedIds = () => h.readPresence.mock.calls.map((c) => [...(c[0] as string[])].sort());

  it('two tabs of the same account make one read per interval', async () => {
    const one = await openTab('viewer-1');
    const two = await openTab('viewer-1');
    const heardOne = vi.fn();
    one.presence.watchProfilePresence(['a', 'off'], heardOne);
    await flush();
    vi.advanceTimersByTime(5_000);
    two.presence.watchProfilePresence(['a', 'off'], vi.fn());
    await flush();
    expect(h.readPresence).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(INTERVAL);
      await flush();
    }
    expect(h.readPresence).toHaveBeenCalledTimes(12);
    const last = heardOne.mock.calls.at(-1)![0] as Map<string, boolean>;
    expect(last.get('a')).toBe(true);
    expect(last.get('off')).toBe(false);
  });

  it('asks only for the accounts no fresh answer covers', async () => {
    const one = await openTab('viewer-1');
    const two = await openTab('viewer-1');
    const heardOne = vi.fn();
    one.presence.watchProfilePresence(['a', 'c'], heardOne);
    await flush();
    vi.advanceTimersByTime(5_000);
    two.presence.watchProfilePresence(['a', 'b'], vi.fn());
    await flush();
    expect(askedIds()).toEqual([
      ['a', 'c'],
      ['a', 'b'],
    ]);
    // The first tab's minute: 'a' was answered 55 s ago by the second tab;
    // only 'c' is asked.
    await vi.advanceTimersByTimeAsync(INTERVAL - 5_000);
    await flush();
    expect(askedIds()[2]).toEqual(['c']);
    const last = heardOne.mock.calls.at(-1)![0] as Map<string, boolean>;
    expect(last.get('a')).toBe(true);
    expect(last.get('c')).toBe(true);
  });

  it('never takes another account, a stale or a malformed answer', async () => {
    const tab = await openTab('viewer-9');
    const heard = vi.fn();
    tab.presence.watchProfilePresence(['q'], heard);
    await flush();
    expect((heard.mock.calls.at(-1)![0] as Map<string, boolean>).get('q')).toBe(true);
    heard.mockClear();
    vi.advanceTimersByTime(5);
    const good = {
      kind: 'profile-presence',
      v: 1,
      viewer: 'viewer-9',
      readAt: Date.now(),
      answers: [['q', false]],
    };
    for (const bad of [
      null,
      { ...good, v: 2 },
      { ...good, answers: [['q', 'yes']] },
      { ...good, answers: [['q']] },
      { ...good, answers: 'q' },
      { ...good, readAt: Date.now() - INTERVAL },
      { ...good, viewer: 'viewer-8' },
    ]) {
      sendFromElsewhere('club-arena-presence-v1', bad);
    }
    expect(heard).not.toHaveBeenCalled();
    sendFromElsewhere('club-arena-presence-v1', good);
    expect((heard.mock.calls.at(-1)![0] as Map<string, boolean>).get('q')).toBe(false);
  });

  it('without BroadcastChannel each tab reads exactly as before', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const one = await openTab('viewer-1');
    const two = await openTab('viewer-1');
    one.presence.watchProfilePresence(['a'], vi.fn());
    await flush();
    vi.advanceTimersByTime(5_000);
    two.presence.watchProfilePresence(['a'], vi.fn());
    await flush();
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(INTERVAL);
      await flush();
    }
    expect(h.readPresence).toHaveBeenCalledTimes(22);
  });

  it('rejects future-skewed readAt without poisoning heard, isolates viewers, skips rapid tab-return re-reads, and skips hidden mount reads', async () => {
    // 1) Hidden initial mount reads nothing until visible
    visibility = 'hidden';
    const hiddenTab = await openTab('viewer-1');
    hiddenTab.seats.watchClubLiveSeats('c1', vi.fn());
    hiddenTab.presence.watchProfilePresence(['a'], vi.fn());
    await flush();
    expect(seatReads()).toBe(0);
    expect(h.readPresence).toHaveBeenCalledTimes(0);

    // 2) Becoming visible performs one initial read; rapid 2s return re-reads nothing
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(seatReads()).toBe(1);
    expect(h.readPresence).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2_000);
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(2_000);
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(seatReads()).toBe(1);
    expect(h.readPresence).toHaveBeenCalledTimes(1);

    // 3) Future-skewed readAt never poisons clubLiveSeats `heard`
    vi.advanceTimersByTime(5_000);
    sendFromElsewhere('club-arena-live-seats-v1', {
      kind: 'club-live-seats',
      v: 1,
      viewer: 'viewer-1',
      clubId: 'c1',
      readAt: Date.now() + 300_000,
      seats: [row('future-poison')],
    });
    // Another viewer's broadcast also never overwrites viewer-1's heard entry
    sendFromElsewhere('club-arena-live-seats-v1', {
      kind: 'club-live-seats',
      v: 1,
      viewer: 'viewer-1',
      clubId: 'c1',
      readAt: Date.now(),
      seats: [row('real-peer')],
    });
    sendFromElsewhere('club-arena-live-seats-v1', {
      kind: 'club-live-seats',
      v: 1,
      viewer: 'viewer-other',
      clubId: 'c1',
      readAt: Date.now(),
      seats: [row('other-viewer')],
    });
    // At the minute boundary, viewer-1 adopts its own peer's fresh answer instead of hitting the server
    await vi.advanceTimersByTimeAsync(INTERVAL - 9_000);
    await flush();
    expect(seatReads()).toBe(1);
  });
});
