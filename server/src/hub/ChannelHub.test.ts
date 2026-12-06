import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChannelHub } from './ChannelHub.js';

function mkWs() {
  const sent: string[] = [];
  const ws = {
    readyState: 1,
    sent,
    close() {
      this.readyState = 3;
    },
    send(data: string) {
      sent.push(data);
    },
  };
  return ws as unknown as import('ws').WebSocket & { sent: string[] };
}

type HubInternals = {
  clubSubs: Map<string, Set<string>>;
  userClubSubs: Map<string, Set<string>>;
  tournamentSubs: Map<string, Set<string>>;
  userTournamentSubs: Map<string, Set<string>>;
  presence: Map<string, Map<string, unknown>>;
};

function internals(hub: ChannelHub): HubInternals {
  return hub as unknown as HubInternals;
}

const hubs: ChannelHub[] = [];
function createHub(): ChannelHub {
  const hub = new ChannelHub();
  hub.close(); // stop the 30s lobby interval in unit tests
  hubs.push(hub);
  return hub;
}

afterEach(() => {
  for (const h of hubs.splice(0)) h.close();
  vi.restoreAllMocks();
});

describe('ChannelHub subscription map lifecycle and O(user_subs) teardown', () => {
  it('deletes empty entries from tournamentSubs and userTournamentSubs on leaveTournament', () => {
    const hub = createHub();
    const state = internals(hub);
    const ws1 = mkWs();
    const ws2 = mkWs();
    hub.addConnection('u1', ws1);
    hub.addConnection('u2', ws2);

    hub.joinTournament('u1', 't-shared');
    hub.joinTournament('u2', 't-shared');
    hub.joinTournament('u1', 't-only-u1');

    expect(hub.isInTournament('u1', 't-shared')).toBe(true);
    expect(hub.userTournamentSubscriptionCount('u1')).toBe(2);
    expect(hub.userTournamentSubscriptionCount('u2')).toBe(1);

    // Leaving solo tournament removes the empty set from tournamentSubs
    hub.leaveTournament('u1', 't-only-u1');
    expect(state.tournamentSubs.has('t-only-u1')).toBe(false);
    expect(hub.isInTournament('u1', 't-only-u1')).toBe(false);
    expect(hub.userTournamentSubscriptionCount('u1')).toBe(1);

    // Leaving shared tournament keeps u2 subscribed and deletes u1's empty reverse-index set
    hub.leaveTournament('u1', 't-shared');
    expect(state.tournamentSubs.get('t-shared')?.has('u2')).toBe(true);
    expect(state.tournamentSubs.get('t-shared')?.size).toBe(1);
    expect(state.userTournamentSubs.has('u1')).toBe(false);
    expect(hub.userTournamentSubscriptionCount('u1')).toBe(0);

    // Last user leaving deletes the tournamentSubs entry and reverse-index entry completely
    hub.leaveTournament('u2', 't-shared');
    expect(state.tournamentSubs.size).toBe(0);
    expect(state.userTournamentSubs.size).toBe(0);
  });

  it('deletes empty entries from clubSubs and presence on leaveClub while notifying remaining members', () => {
    const hub = createHub();
    const state = internals(hub);
    const ws1 = mkWs();
    const ws2 = mkWs();
    hub.addConnection('u1', ws1);
    hub.addConnection('u2', ws2);

    hub.joinClub('u1', 'club-a');
    hub.joinClub('u2', 'club-a');
    hub.joinClub('u1', 'club-solo');

    // Solo club leave removes both clubSubs and presence entries
    hub.leaveClub('u1', 'club-solo');
    expect(state.clubSubs.has('club-solo')).toBe(false);
    expect(state.presence.has('club-solo')).toBe(false);

    // Shared club leave notifies u2 and keeps non-empty maps
    ws2.sent.length = 0;
    hub.leaveClub('u1', 'club-a');
    expect(state.clubSubs.get('club-a')?.size).toBe(1);
    expect(state.presence.get('club-a')?.size).toBe(1);
    expect(ws2.sent.map((s) => JSON.parse(s))).toContainEqual(
      expect.objectContaining({ type: 'CLUB_PRESENCE_UPDATE', clubId: 'club-a', event: 'leave' })
    );

    // Last member leaving removes both clubSubs and presence entries
    hub.leaveClub('u2', 'club-a');
    expect(state.clubSubs.size).toBe(0);
    expect(state.presence.size).toBe(0);
  });

  it('deletes all empty entries from clubSubs, presence, tournamentSubs, and userTournamentSubs on removeConnection', () => {
    const hub = createHub();
    const state = internals(hub);
    const ws1 = mkWs();
    const ws2 = mkWs();
    hub.addConnection('u1', ws1);
    hub.addConnection('u2', ws2);

    hub.joinClub('u1', 'club-solo');
    hub.joinClub('u1', 'club-shared');
    hub.joinClub('u2', 'club-shared');
    hub.joinTournament('u1', 't-solo');
    hub.joinTournament('u1', 't-shared');
    hub.joinTournament('u2', 't-shared');

    ws2.sent.length = 0;
    hub.removeConnection('u1', ws1);

    expect(state.clubSubs.has('club-solo')).toBe(false);
    expect(state.presence.has('club-solo')).toBe(false);
    expect(state.clubSubs.get('club-shared')?.size).toBe(1);
    expect(state.presence.get('club-shared')?.size).toBe(1);
    expect(ws2.sent.map((s) => JSON.parse(s))).toContainEqual(
      expect.objectContaining({
        type: 'CLUB_PRESENCE_UPDATE',
        clubId: 'club-shared',
        event: 'leave',
      })
    );

    expect(state.tournamentSubs.has('t-solo')).toBe(false);
    expect(state.tournamentSubs.get('t-shared')?.size).toBe(1);
    expect(state.userTournamentSubs.has('u1')).toBe(false);
    expect(hub.userTournamentSubscriptionCount('u1')).toBe(0);

    // Now disconnect u2: zero empty entries may remain in any map
    hub.removeConnection('u2', ws2);
    expect(state.clubSubs.size).toBe(0);
    expect(state.presence.size).toBe(0);
    expect(state.tournamentSubs.size).toBe(0);
    expect(state.userTournamentSubs.size).toBe(0);
  });

  it('cleans up disconnecting user tournaments via reverse index in O(user_subs) without scanning tournamentSubs', () => {
    const hub = createHub();
    const state = internals(hub);

    // Seed 200 unrelated users across 200 distinct tournaments
    for (let i = 0; i < 200; i++) {
      const otherWs = mkWs();
      hub.addConnection(`other-${i}`, otherWs);
      hub.joinTournament(`other-${i}`, `t-other-${i}`);
    }

    const victimWs = mkWs();
    hub.addConnection('victim', victimWs);
    hub.joinTournament('victim', 't-victim-1');
    hub.joinTournament('victim', 't-victim-2');
    hub.joinTournament('victim', 't-other-0'); // shared with other-0

    const valuesSpy = vi.spyOn(state.tournamentSubs, 'values');
    const entriesSpy = vi.spyOn(state.tournamentSubs, 'entries');
    const iterSpy = vi.spyOn(state.tournamentSubs, Symbol.iterator);

    hub.removeConnection('victim', victimWs);

    // Must NEVER iterate all tournamentSubs entries on disconnect
    expect(valuesSpy).not.toHaveBeenCalled();
    expect(entriesSpy).not.toHaveBeenCalled();
    expect(iterSpy).not.toHaveBeenCalled();

    // Victim's solo tournaments and reverse index are completely gone
    expect(state.tournamentSubs.has('t-victim-1')).toBe(false);
    expect(state.tournamentSubs.has('t-victim-2')).toBe(false);
    expect(state.userTournamentSubs.has('victim')).toBe(false);

    // Shared tournament keeps other-0; all 200 unrelated tournaments remain intact
    expect(state.tournamentSubs.get('t-other-0')?.has('victim')).toBe(false);
    expect(state.tournamentSubs.get('t-other-0')?.has('other-0')).toBe(true);
    expect(state.tournamentSubs.size).toBe(200);
    expect(state.userTournamentSubs.size).toBe(200);
  });

  it('preserves reverse-index tournament subscriptions across multi-tab partial disconnects', () => {
    const hub = createHub();
    const state = internals(hub);
    const tab1 = mkWs();
    const tab2 = mkWs();
    hub.addConnection('u1', tab1);
    hub.addConnection('u1', tab2);
    hub.joinTournament('u1', 't1');
    hub.joinTournament('u1', 't1'); // duplicate join is idempotent
    expect(hub.userTournamentSubscriptionCount('u1')).toBe(1);

    // Closing tab1 keeps subscriptions intact
    hub.removeConnection('u1', tab1);
    expect(hub.isInTournament('u1', 't1')).toBe(true);
    expect(hub.userTournamentSubscriptionCount('u1')).toBe(1);
    expect(state.tournamentSubs.get('t1')?.size).toBe(1);

    // Closing tab2 cleans up everything with zero empty entries
    hub.removeConnection('u1', tab2);
    expect(hub.isInTournament('u1', 't1')).toBe(false);
    expect(hub.userTournamentSubscriptionCount('u1')).toBe(0);
    expect(state.tournamentSubs.size).toBe(0);
    expect(state.userTournamentSubs.size).toBe(0);
  });

  it('cleans up disconnecting user clubs via userClubSubs reverse index in O(user_clubs) without scanning clubSubs', () => {
    const hub = createHub();
    const state = internals(hub);

    for (let i = 0; i < 200; i++) {
      const otherWs = mkWs();
      hub.addConnection(`other-${i}`, otherWs);
      hub.joinClub(`other-${i}`, `club-other-${i}`);
    }

    const victimWs = mkWs();
    hub.addConnection('victim', victimWs);
    hub.joinClub('victim', 'club-victim-1');
    hub.joinClub('victim', 'club-victim-2');
    hub.joinClub('victim', 'club-other-0');
    expect(hub.userClubSubscriptionCount('victim')).toBe(3);

    const valuesSpy = vi.spyOn(state.clubSubs, 'values');
    const entriesSpy = vi.spyOn(state.clubSubs, 'entries');
    const iterSpy = vi.spyOn(state.clubSubs, Symbol.iterator);

    hub.removeConnection('victim', victimWs);

    expect(valuesSpy).not.toHaveBeenCalled();
    expect(entriesSpy).not.toHaveBeenCalled();
    expect(iterSpy).not.toHaveBeenCalled();

    expect(state.clubSubs.has('club-victim-1')).toBe(false);
    expect(state.clubSubs.has('club-victim-2')).toBe(false);
    expect(state.presence.has('club-victim-1')).toBe(false);
    expect(state.presence.has('club-victim-2')).toBe(false);
    expect(state.userClubSubs.has('victim')).toBe(false);
    expect(hub.userClubSubscriptionCount('victim')).toBe(0);

    expect(state.clubSubs.get('club-other-0')?.has('victim')).toBe(false);
    expect(state.clubSubs.get('club-other-0')?.has('other-0')).toBe(true);
    expect(state.clubSubs.size).toBe(200);
    expect(state.userClubSubs.size).toBe(200);
  });

  it('does not broadcast spurious leave events when a non-member calls leaveClub', () => {
    const hub = createHub();
    const memberWs = mkWs();
    const strangerWs = mkWs();
    hub.addConnection('member', memberWs);
    hub.addConnection('stranger', strangerWs);
    hub.joinClub('member', 'club-private');
    memberWs.sent.length = 0;

    hub.leaveClub('stranger', 'club-private');

    expect(memberWs.sent).toEqual([]);
    expect(hub.clubSubscriberCount('club-private')).toBe(1);
    expect(hub.isInClub('member', 'club-private')).toBe(true);
  });

  it('normalizes UUID case across club and tournament subscriptions without duplicates', () => {
    const hub = createHub();
    const state = internals(hub);
    const ws = mkWs();
    hub.addConnection('u1', ws);
    const upper = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
    const lower = upper.toLowerCase();

    hub.joinClub('u1', upper);
    hub.joinClub('u1', lower);
    expect(hub.userClubSubscriptionCount('u1')).toBe(1);
    expect(hub.isInClub('u1', upper)).toBe(true);
    expect(hub.isInClub('u1', lower)).toBe(true);
    expect(state.clubSubs.size).toBe(1);
    hub.leaveClub('u1', upper);
    expect(hub.userClubSubscriptionCount('u1')).toBe(0);
    expect(state.clubSubs.size).toBe(0);

    hub.joinTournament('u1', upper);
    hub.joinTournament('u1', lower);
    expect(hub.userTournamentSubscriptionCount('u1')).toBe(1);
    expect(hub.isInTournament('u1', upper)).toBe(true);
    hub.leaveTournament('u1', upper);
    expect(hub.userTournamentSubscriptionCount('u1')).toBe(0);
    expect(state.tournamentSubs.size).toBe(0);
  });

  it('evicts backed-up channel sockets past WEBSOCKET_HARD_BACKPRESSURE_BYTES instead of growing send buffers', () => {
    const hub = createHub();
    const slow = Object.assign(mkWs(), { bufferedAmount: 4 * 1024 * 1024 + 1 });
    const fast = Object.assign(mkWs(), { bufferedAmount: 0 });
    const evictSlow = vi.fn(() => {
      hub.removeConnection('slow', slow);
      slow.close();
    });
    const evictFast = vi.fn();
    hub.addConnection('slow', slow, undefined, evictSlow);
    hub.addConnection('fast', fast, undefined, evictFast);
    hub.joinLobby('slow');
    hub.joinLobby('fast');

    hub.broadcastLobbyUpdate();

    expect(evictSlow).toHaveBeenCalledTimes(1);
    expect(slow.sent).toEqual([]);
    expect(evictFast).not.toHaveBeenCalled();
    expect(fast.sent).toHaveLength(1);
  });
});
