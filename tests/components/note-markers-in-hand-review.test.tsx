/**
 * THE POST-IT IN HAND REVIEW (2026-12-02).
 *
 * The viewer's private note on a player shows beside that player's name in
 * the hand detail (the action log and the showdown, which the club Hand
 * Review page, the hand archive and Previous Hand all draw through
 * HandDetailView) and on the Previous Hand summary's showdown rows.
 *
 *  - a noted player is marked, in the note colour; an un-noted one is not;
 *  - the viewer's own rows are never marked;
 *  - the viewer is the signed-in player, not `currentUserId` (which on a
 *    shared replay is the sender whose rows are lit);
 *  - an anonymous table's hand marks nobody.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const notes = vi.hoisted(() => ({ map: new Map<string, string>() }));
vi.mock('@/hooks/usePlayerNoteMarkers', () => ({
  usePlayerNoteMarkers: (viewerId: string | null | undefined) =>
    viewerId ? notes.map : new Map<string, string>(),
}));
vi.mock('@/hooks/useHandReviewDetails', () => ({
  useHandReviewDetails: (hand: unknown) => ({ hand, privateState: 'ready', refresh: vi.fn() }),
}));
vi.mock('@/services/HandNotesService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/HandNotesService')>()),
  handNotesService: {
    listFor: vi.fn().mockResolvedValue(new Map()),
    getOne: vi.fn().mockResolvedValue({ ok: true, note: null }),
    save: vi.fn().mockResolvedValue({ ok: true }),
    remove: vi.fn().mockResolvedValue({ ok: true }),
  },
}));
vi.mock('@/services/HandFlagService', () => ({
  FLAG_NOTE_MAX: 500,
  FLAG_NOTE_MIN: 10,
  FLAG_STATUS_LABEL: {
    open: 'Open',
    under_review: 'Under Review',
    resolved: 'Resolved',
    dismissed: 'Dismissed',
  },
  handFlagService: {
    mineFor: vi.fn().mockResolvedValue(new Map()),
    flag: vi.fn().mockResolvedValue({ ok: true }),
  },
}));
vi.mock('@/services/SoundService', () => ({
  soundService: new Proxy({}, { get: () => vi.fn() }),
  haptic: new Proxy({}, { get: () => vi.fn() }),
}));
vi.mock('@/hooks/useSenderInviteCode', () => ({ useSenderInviteCode: () => null }));
vi.mock('@/hooks/useSharedHandShortLink', () => ({
  useSharedHandShortLink: () => ({
    url: null,
    token: null,
    pending: false,
    sent: false,
    views: 0,
    ready: async () => null,
    markSent: () => {},
    revoke: async () => true,
  }),
}));

import { HandDetailView } from '@/components/handdetail/HandDetailView';
import { HandDetailModal } from '@/components/table/HandDetailModal';
import { adaptServiceHandToPanel } from '@/lib/handHistoryAdapter';
import { useUserStore } from '@/stores/useUserStore';

const HERO = '11111111-1111-4111-8111-111111111111';
const NOTED = '33333333-3333-4333-8333-333333333333';
const PLAIN = '55555555-5555-4555-8555-555555555555';

const hand = () =>
  adaptServiceHandToPanel(
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
      serial_number: '7',
      table_id: '44444444-4444-4444-8444-444444444444',
      table_name: 'Midway 1/2',
      played_at: '2026-11-27T10:00:00.000Z',
      hand_number: 7,
      total_hands: 0,
      main_pot: 180,
      side_pots: [],
      community_cards: ['Ah', 'Kd', '7c', '2s', '9h'],
      players: [
        {
          seat: 1,
          user_id: HERO,
          username: 'HeroPlayer',
          avatar_url: null,
          position: 'BTN',
          hole_cards: [
            { rank: 'A', suit: 'spades' },
            { rank: 'Q', suit: 'spades' },
          ],
          result: 120,
          is_winner: true,
          showdown_reveal: { reveal_order: 1, mucked: false, hand_name: 'Pair' },
        },
        {
          seat: 2,
          user_id: NOTED,
          username: 'NotedVillain',
          avatar_url: null,
          position: 'SB',
          hole_cards: [
            { rank: 'K', suit: 'clubs' },
            { rank: 'J', suit: 'clubs' },
          ],
          result: -60,
          is_winner: false,
          showdown_reveal: { reveal_order: 2, mucked: false, hand_name: 'Pair' },
        },
        {
          seat: 3,
          user_id: PLAIN,
          username: 'PlainVillain',
          avatar_url: null,
          position: 'BB',
          hole_cards: [
            { rank: '7', suit: 'hearts' },
            { rank: '7', suit: 'diamonds' },
          ],
          result: -60,
          is_winner: false,
          showdown_reveal: { reveal_order: 3, mucked: false, hand_name: 'Set' },
        },
      ],
      actions: [
        { player_id: HERO, action: 'raise', amount: 6, street: 'preflop', timestamp: 1 },
        { player_id: NOTED, action: 'call', amount: 5, street: 'preflop', timestamp: 2 },
        { player_id: PLAIN, action: 'call', amount: 4, street: 'preflop', timestamp: 3 },
      ],
      winners: [{ user_id: HERO, amount: 180, pot_index: 0, hand_name: 'Pair' }],
      winners_by_board: [],
      rake: 0,
      bbj_fee: 0,
      game_type: 'NLH',
      stakes: '1/2',
    } as unknown as Parameters<typeof adaptServiceHandToPanel>[0],
    HERO
  );

const MARK = '[data-testid="player-note-marker"]';
/** Every name cell of one kind that prints `name`. */
const cells = (selector: string, name: string) =>
  Array.from(document.querySelectorAll(selector)).filter((el) => el.textContent?.includes(name));

afterEach(() => {
  cleanup();
  notes.map = new Map();
  useUserStore.setState({ user: null });
});

describe('the hand detail (hand review, archive, previous hand detail tab)', () => {
  it('marks a noted player on every row that prints the name, and nobody else', () => {
    useUserStore.setState({ user: { id: HERO } as never });
    notes.map = new Map([
      [NOTED, 'red'],
      [HERO, 'blue'],
    ]);
    render(<HandDetailView model={hand().replay} currentUserId={HERO} />);

    const noted = cells('.hdv__name', 'NotedVillain');
    expect(noted.length).toBeGreaterThanOrEqual(2); // an action row and a showdown row
    for (const cell of noted) {
      const marker = cell.querySelector(MARK);
      expect(marker).not.toBeNull();
      expect(marker).toHaveAttribute('aria-label', 'You Have A Note On This Player');
      expect(marker?.className).toContain('player-note-marker--red');
    }
    for (const name of ['PlainVillain', 'HeroPlayer']) {
      const plain = cells('.hdv__name', name);
      expect(plain.length).toBeGreaterThan(0);
      for (const cell of plain) expect(cell.querySelector(MARK)).toBeNull();
    }
  });

  it('the operator view marks the operator\'s own notes, with nobody lit as "you"', () => {
    // ClubHandReviewPage renders exactly this: currentUserId={null}.
    useUserStore.setState({ user: { id: 'operator-1' } as never });
    notes.map = new Map([[PLAIN, 'none']]);
    render(<HandDetailView model={hand().replay} currentUserId={null} badge="Operator View" />);
    const marked = cells('.hdv__name', 'PlainVillain');
    expect(marked.length).toBeGreaterThan(0);
    for (const cell of marked)
      expect(cell.querySelector(MARK)?.className).toBe('player-note-marker');
    for (const cell of cells('.hdv__name', 'NotedVillain')) {
      expect(cell.querySelector(MARK)).toBeNull();
    }
  });

  it('the viewer is the signed-in player, not the player whose rows are lit', () => {
    // A shared replay lights the SENDER's rows; the reader's notes still apply
    // and the reader's own row is the one never marked.
    useUserStore.setState({ user: { id: PLAIN } as never });
    notes.map = new Map([
      [HERO, 'green'],
      [PLAIN, 'red'],
    ]);
    render(<HandDetailView model={hand().replay} currentUserId={HERO} />);
    for (const cell of cells('.hdv__name', 'HeroPlayer')) {
      expect(cell.querySelector(MARK)?.className).toContain('player-note-marker--green');
    }
    for (const cell of cells('.hdv__name', 'PlainVillain')) {
      expect(cell.querySelector(MARK)).toBeNull();
    }
  });

  it('marks nobody for a signed-out reader', () => {
    notes.map = new Map([[NOTED, 'red']]);
    render(<HandDetailView model={hand().replay} currentUserId={null} />);
    expect(document.querySelector(MARK)).toBeNull();
  });

  it('marks nobody in a hand dealt at an anonymous table', () => {
    useUserStore.setState({ user: { id: HERO } as never });
    notes.map = new Map([[NOTED, 'red']]);
    render(<HandDetailView model={hand().replay} currentUserId={HERO} anonymousTable />);
    expect(cells('.hdv__name', 'NotedVillain').length).toBeGreaterThan(0);
    expect(document.querySelector(MARK)).toBeNull();
  });
});

describe('the previous hand summary', () => {
  const open = (anonymousTable = false) =>
    render(
      <HandDetailModal
        isOpen
        onClose={() => {}}
        hands={[hand()]}
        heroId={HERO}
        anonymousTable={anonymousTable}
      />
    );

  it('marks the noted player on the showdown and nobody else', () => {
    useUserStore.setState({ user: { id: HERO } as never });
    notes.map = new Map([
      [NOTED, 'purple'],
      [HERO, 'red'],
    ]);
    open();
    expect(screen.getByLabelText('Showdown')).toBeInTheDocument();

    const noted = cells('.hdm-sd__name', 'NotedVillain');
    expect(noted).toHaveLength(1);
    expect(noted[0].querySelector(MARK)?.className).toContain('player-note-marker--purple');
    for (const name of ['PlainVillain', 'HeroPlayer']) {
      const plain = cells('.hdm-sd__name', name);
      expect(plain.length).toBeGreaterThan(0);
      for (const cell of plain) expect(cell.querySelector(MARK)).toBeNull();
    }
  });

  it('marks nobody when the table is anonymous', () => {
    useUserStore.setState({ user: { id: HERO } as never });
    notes.map = new Map([[NOTED, 'purple']]);
    open(true);
    expect(cells('.hdm-sd__name', 'NotedVillain')).toHaveLength(1);
    expect(document.querySelector(MARK)).toBeNull();
  });
});
