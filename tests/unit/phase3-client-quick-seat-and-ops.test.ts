import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { pickQuickSeatTable } from '../../src/components/lobby/quickSeatPicker';
import type { LobbyTableRow } from '../../src/components/lobby/lobbyEntries';
import { parseLightningLobbyState } from '../../src/lightning/lightningLobby';

const ROOT = path.resolve(__dirname, '../..');

const makeTable = (extra: Partial<LobbyTableRow> = {}): LobbyTableRow => ({
  id: 'table-1',
  name: '1/2 NLH',
  game_variant: 'nlh',
  small_blind: 1,
  big_blind: 2,
  min_buy_in: 40,
  max_buy_in: 200,
  max_players: 6,
  current_players: 0,
  status: 'running',
  ...extra,
});

describe('Phase 3 Quick Seat picker and Ops Platform Headroom UI', () => {
  describe('pickQuickSeatTable', () => {
    it('prefers active cash tables with an open seat, breaking ties by highest players then input order', () => {
      const empty = makeTable({ id: 'empty', current_players: 0 });
      const full = makeTable({ id: 'full', current_players: 6, max_players: 6 });
      const activeLow = makeTable({ id: 'active-2', current_players: 2, max_players: 6 });
      const activeHighFirst = makeTable({ id: 'active-4-a', current_players: 4, max_players: 6 });
      const activeHighSecond = makeTable({ id: 'active-4-b', current_players: 4, max_players: 6 });

      const picked = pickQuickSeatTable([
        empty,
        full,
        activeLow,
        activeHighFirst,
        activeHighSecond,
      ]);
      expect(picked?.id).toBe('active-4-a');
    });

    it('treats active cluster and Lightning games as having open seats', () => {
      const standalone = makeTable({ id: 'standalone-3', current_players: 3, max_players: 6 });
      const lightning = makeTable({
        id: 'lightning-front',
        cluster_id: 'cluster-lightning',
        lifecycle: 'live',
        cluster_enabled: true,
        cluster_front: true,
        cluster_template: 'madness',
        cluster_handedness: 6,
        cluster_mode: 'lightning',
        cluster_players: 0,
        cluster_tables: 2,
        current_players: 0,
        cluster_lightning: parseLightningLobbyState({
          cluster_mode: 'lightning',
          thresholds: { on: 18, off: 12 },
          verdict: { live_eligible: 22 },
        }),
      });

      const picked = pickQuickSeatTable([standalone, lightning]);
      expect(picked?.id).toBe('lightning-front');
    });

    it('excludes tables the player is already seated at and closed or deleted rows', () => {
      const seated = makeTable({ id: 'seated-5', current_players: 5, max_players: 6 });
      const closed = makeTable({ id: 'closed-4', current_players: 4, status: 'closed' });
      const deleted = makeTable({ id: 'deleted-4', current_players: 4, is_deleted: true });
      const eligible = makeTable({ id: 'open-2', current_players: 2, max_players: 6 });

      const picked = pickQuickSeatTable([seated, closed, deleted, eligible], new Set(['seated-5']));
      expect(picked?.id).toBe('open-2');
    });

    it('falls back to the first available table for instant-open when none are active with an open seat', () => {
      const closed = makeTable({ id: 'closed', current_players: 0, status: 'closed' });
      const emptyFirst = makeTable({ id: 'empty-first', current_players: 0 });
      const emptySecond = makeTable({ id: 'empty-second', current_players: 0 });

      const picked = pickQuickSeatTable([closed, emptyFirst, emptySecond]);
      expect(picked?.id).toBe('empty-first');
    });

    it('returns null for an empty list or when every table is excluded', () => {
      expect(pickQuickSeatTable([])).toBeNull();
      const seatedOnly = makeTable({ id: 'only-seated', current_players: 3 });
      expect(pickQuickSeatTable([seatedOnly], new Set(['only-seated']))).toBeNull();
    });
  });

  describe('ClubHomePage Quick Seat wiring', () => {
    const clubHomeSrc = readFileSync(path.join(ROOT, 'src/pages/ClubHomePage.tsx'), 'utf8');

    it('computes quickSeatTarget via pickQuickSeatTable and guards Quick Seat with arenaSeatsClosedLabel', () => {
      expect(clubHomeSrc).toContain(
        "import { pickQuickSeatTable } from '../components/lobby/quickSeatPicker';"
      );
      expect(clubHomeSrc).toContain(
        'pickQuickSeatTable(filteredTables as unknown as LobbyTableRow[], seatedTableIds)'
      );
      expect(clubHomeSrc).toContain('{!arenaSeatsClosedLabel && quickSeatTarget && (');
      expect(clubHomeSrc).toContain('disabled={preparingCashScope === gameEntryScope}');
      expect(clubHomeSrc).toContain('handleJoinTable(quickSeatTarget.id)');
      expect(clubHomeSrc).toContain('<LobbyFilterLabel>Quick Seat</LobbyFilterLabel>');
    });
  });
});
