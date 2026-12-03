/**
 * LAW: A HAND FROM AN ANONYMOUS TABLE STAYS ANONYMOUS IN REVIEW (2026-12-02).
 *
 * An anonymous table (`tables.is_anonymous`) shows every seat as
 * `Player <seat>` with no avatar, frame or aura (engine `seatIdentity`).
 * The archive used to undo that the moment the hand was reviewed: the stored
 * row carries real usernames and HandHistoryService resolved the arena name
 * and avatar from `profiles` on top, so Previous Hand, the Hand History page,
 * the replayer, the share link and both exports printed who the seats were.
 *
 * The behaviour is proved in tests/unit/anonymousTableHandIdentity.test.ts
 * and tests/components/anonymous-table-hand-review.test.tsx. This file pins
 * the STRUCTURE that makes it impossible to forget: one scrub, at the one
 * door, before anything is built, and every reader of a user id told so.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { anonymiseHandRow, anonymousSeatName, isAnonymousSeatName } from '../src/lib/anonymousHand';

const ROOT = join(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

describe('the seat name is the engine name', () => {
  it('matches what seatIdentity publishes at an anonymous table', () => {
    /* One server helper names the seat on the felt and in the stored hand
       (2026-12-02); the format below is that helper's, character for
       character, and the live serializer calls it. */
    const helper = read('server/src/engine/presentation/anonymousSeat.ts');
    expect(helper).toContain("return Number.isFinite(n) && n > 0 ? `Player ${n}` : 'Player';");
    const engine = read('server/src/engine/ServerTableEngine.ts');
    expect(engine).toContain('username: anonymousSeatName(p.seat ?? p.seat_number),');
    expect(anonymousSeatName(3)).toBe('Player 3');
    expect(anonymousSeatName(0)).toBe('Player');
    expect(isAnonymousSeatName(anonymousSeatName(9))).toBe(true);
  });

  it('scrubs every seat the same way and never asks what kind of player it is', () => {
    const source = read('src/lib/anonymousHand.ts');
    expect(source).not.toMatch(/is_horse|isHorse/);
    const scrubbed = anonymiseHandRow({
      players: [
        { userId: 'a', username: 'RealOne', seat: 2, avatar_url: '/a.webp', is_horse: true },
        { userId: 'b', username: 'RealTwo', seat: 5, equipped_frame: 'frame-x', is_horse: false },
      ],
    });
    expect(scrubbed.players.map((p) => p.username)).toEqual(['Player 2', 'Player 5']);
    expect(JSON.stringify(scrubbed)).not.toMatch(/RealOne|RealTwo|a\.webp|frame-x/);
    expect(scrubbed.players.map((p) => p.userId)).toEqual(['a', 'b']);
  });
});

describe('the archive scrubs at its one door', () => {
  const service = read('src/services/HandHistoryService.ts');
  const tablesRead = service.slice(
    service.indexOf('private async fetchTableNames'),
    service.indexOf('private async fetchOwnDiscards')
  );
  const mapper = service.slice(
    service.indexOf('private mapHandHistoryRow('),
    service.indexOf('private async fetchProfileMap(')
  );

  it('reads the flag in the table read it already makes', () => {
    expect(tablesRead).toContain(".from('tables')");
    expect(tablesRead).toMatch(/\.select\('[^']*\bis_anonymous\b[^']*'\)/);
    expect(tablesRead).toContain('row.is_anonymous === true');
  });

  it('treats a failed table read as could-not-tell, which names nobody', () => {
    expect(tablesRead.match(/return anonymityUnknown\(ids\);/g)).toHaveLength(2);
    expect(service).toContain('ids.map((id) => [id, { anonymous: true }])');
  });

  it('scrubs the row and drops the resolved profiles before anything is built', () => {
    const scrub = mapper.indexOf('anonymiseHandRow(storedRow)');
    expect(scrub).toBeGreaterThan(-1);
    expect(mapper).toContain('anonymousTable ? new Map() : resolvedProfiles');
    /* Nothing reads a player, builds the model or maps a name before it. */
    for (const later of ['row.players', 'buildReplay(', 'profileMap.get(']) {
      const at = mapper.indexOf(later);
      expect([later, at > scrub]).toEqual([later, true]);
    }
    /* The untouched row is used for exactly three things: the id check, the
       hand's own anonymous stamp and the table lookup that decide. */
    expect(mapper.match(/storedRow\b/g)).toHaveLength(6);
    expect(mapper).toContain('handRowIsStampedAnonymous(storedRow) ||');
  });

  it('every reader of a stored hand goes through that mapper', () => {
    /* One call site per read path: getHand and the list reads. */
    expect(service.match(/this\.mapHandHistoryRow\(/g)).toHaveLength(2);
    expect(service).toContain('if (anonymousTable) replay.anonymousTable = true;');
    expect(service).toContain('anonymous_table: anonymousTable,');
  });
});

describe('what is keyed by user id stays off', () => {
  it('note markers: the detail view and the summary read the flag off the model', () => {
    expect(read('src/components/handdetail/HandDetailView.tsx')).toContain(
      'anonymous: anonymousTable || model.anonymousTable === true'
    );
    expect(read('src/components/table/HandDetailModal.tsx')).toContain(
      'anonymousTable={anonymousTable || model.anonymousTable === true}'
    );
  });

  it('avatar lookups: a seat name is never looked up as a public profile', () => {
    const stage = read('src/components/replay/SharedTableStage.tsx');
    const lookup = stage.slice(0, stage.indexOf('publicReplayAvatar(name'));
    expect(lookup).toContain('if (model.anonymousTable) return;');
    expect(lookup).toContain('!isAnonymousSeatName(p.username)');
  });

  it('shares: art this device observed is not laid back over a scrubbed seat', () => {
    const adapter = read('src/lib/handHistoryAdapter.ts');
    const guard = adapter.indexOf('if (hand.replay.anonymousTable) continue;');
    expect(guard).toBeGreaterThan(-1);
    expect(adapter.indexOf('player.avatar = seat.avatar')).toBeGreaterThan(guard);
    expect(adapter).toContain('if (h.anonymous_table) replay.anonymousTable = true;');
  });

  it('the raw own-hands export scrubs the rows it downloads', () => {
    const exportModal = read('src/components/admin/StatsExport.tsx');
    expect(exportModal).toContain('return scrubAnonymousTableHands(data || []);');
    expect(exportModal).toContain('anonymiseHandRow(r)');
  });
});

describe('the one surface that keeps real identities', () => {
  it('is the audited owner or admin read, and nothing else builds from a raw row', () => {
    const operator = read('src/pages/ClubHandReviewPage.tsx');
    expect(operator).toContain('handFlagService.openHand(scope.clubUuid, hand, why)');
    expect(operator).not.toContain('handHistoryService');
    expect(read('src/services/HandFlagService.ts')).toContain("'fn_ca_operator_read_hand'");
  });
});
