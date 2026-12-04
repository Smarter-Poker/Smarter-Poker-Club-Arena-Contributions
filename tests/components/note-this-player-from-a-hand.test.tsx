/**
 * NOTE THIS PLAYER, FROM A HAND (2026-12-03).
 *
 * In hand review (the rundown every hand surface draws through
 * HandDetailView, and both tabs of Previous Hand) the viewer can take a note
 * on an opponent from the hand. One row per opponent carries one key, Note
 * This Player, or Add To Note when the viewer already holds a note on them.
 * It opens the one app-level editor through usePlayerNoteDialogStore with a
 * first line that identifies the hand and says what the opponent did.
 *
 *  - the right player and the hand's line reach the store;
 *  - never the viewer's own seat, and the viewer is the signed-in player,
 *    not the player whose rows are lit;
 *  - never on a hand from an anonymous table, by the caller's flag or the
 *    model's own, and never beside a seat-named row;
 *  - never for a signed-out reader;
 *  - the key is not inside another button or a link;
 *  - Previous Hand shows the section once on each tab;
 *  - the line is the record's own words and at most 160 characters.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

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
import { HAND_NOTE_PREFILL_MAX, handNotePrefill } from '@/lib/handNotePrefill';
import { usePlayerNoteDialogStore } from '@/stores/usePlayerNoteDialogStore';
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
        { player_id: NOTED, action: 'check', amount: 0, street: 'flop', timestamp: 4 },
        { player_id: PLAIN, action: 'check', amount: 0, street: 'flop', timestamp: 5 },
        { player_id: HERO, action: 'bet', amount: 54, street: 'flop', timestamp: 6 },
        { player_id: NOTED, action: 'call', amount: 54, street: 'flop', timestamp: 7 },
        { player_id: PLAIN, action: 'call', amount: 54, street: 'flop', timestamp: 8 },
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

const store = () => usePlayerNoteDialogStore.getState();
const section = () => screen.queryByTestId('hand-note-players');
const keyFor = (name: string) =>
  within(section()!).getByRole('button', { name: new RegExp(`: ${name}$`) });

afterEach(() => {
  cleanup();
  notes.map = new Map();
  useUserStore.setState({ user: null });
  usePlayerNoteDialogStore.setState({ target: null, library: false });
});

describe('the hand detail offers a note on each opponent', () => {
  it('lists every opponent once, never the viewer, with Note This Player', () => {
    useUserStore.setState({ user: { id: HERO } as never });
    render(<HandDetailView model={hand().replay} currentUserId={HERO} />);
    const rows = within(section()!).getAllByRole('button');
    expect(rows.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Note This Player: NotedVillain',
      'Note This Player: PlainVillain',
    ]);
    expect(rows.map((button) => button.textContent)).toEqual([
      'Note This Player',
      'Note This Player',
    ]);
    expect(section()!.textContent).not.toContain('HeroPlayer');
    expect(section()).toHaveAccessibleName('Take A Note');
  });

  it('opens the editor on that player with the line that identifies the hand', () => {
    useUserStore.setState({ user: { id: HERO } as never });
    const model = hand().replay;
    render(<HandDetailView model={model} currentUserId={HERO} />);
    expect(store().target).toBeNull();
    fireEvent.click(keyFor('NotedVillain'));
    const target = store().target!;
    expect(target.targetUserId).toBe(NOTED);
    expect(target.targetName).toBe('NotedVillain');
    expect(target.prefill).toBe(handNotePrefill(model, NOTED));
    expect(target.prefill).toContain('Hand #7');
    // The library is a different door.
    expect(store().library).toBe(false);

    fireEvent.click(keyFor('PlainVillain'));
    expect(store().target!.targetUserId).toBe(PLAIN);
    expect(store().target!.prefill).toBe(handNotePrefill(model, PLAIN));
  });

  it('reads Add To Note, with the post-it, for a player the viewer already noted', () => {
    useUserStore.setState({ user: { id: HERO } as never });
    notes.map = new Map([[NOTED, 'red']]);
    const model = hand().replay;
    render(<HandDetailView model={model} currentUserId={HERO} />);
    const key = keyFor('NotedVillain');
    expect(key).toHaveTextContent('Add To Note');
    expect(key).toHaveAttribute('aria-label', 'Add To Note: NotedVillain');
    expect(
      key.closest('.hnp__row')!.querySelector('[data-testid="player-note-marker"]')?.className
    ).toContain('player-note-marker--red');
    expect(keyFor('PlainVillain')).toHaveTextContent('Note This Player');
    // The same line goes with it: the editor appends it to the note.
    fireEvent.click(key);
    expect(store().target).toMatchObject({
      targetUserId: NOTED,
      prefill: handNotePrefill(model, NOTED),
    });
  });

  it('the viewer is the signed-in player, not the player whose rows are lit', () => {
    // A shared replay lights the SENDER's rows; the reader may note the sender
    // and is never offered a note on themselves.
    useUserStore.setState({ user: { id: PLAIN } as never });
    render(<HandDetailView model={hand().replay} currentUserId={HERO} />);
    expect(
      within(section()!)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label'))
    ).toEqual(['Note This Player: HeroPlayer', 'Note This Player: NotedVillain']);
  });

  it('offers nothing to a signed-out reader', () => {
    render(<HandDetailView model={hand().replay} currentUserId={null} />);
    expect(section()).toBeNull();
    expect(screen.queryByRole('button', { name: /Note This Player|Add To Note/ })).toBeNull();
  });

  it('offers nothing on a hand from an anonymous table, by flag or by the model', () => {
    useUserStore.setState({ user: { id: HERO } as never });
    notes.map = new Map([[NOTED, 'red']]);
    const flagged = render(
      <HandDetailView model={hand().replay} currentUserId={HERO} anonymousTable />
    );
    expect(section()).toBeNull();
    expect(screen.queryByRole('button', { name: /Note This Player|Add To Note/ })).toBeNull();
    flagged.unmount();

    render(
      <HandDetailView model={{ ...hand().replay, anonymousTable: true }} currentUserId={HERO} />
    );
    expect(section()).toBeNull();
    expect(screen.queryByRole('button', { name: /Note This Player|Add To Note/ })).toBeNull();
  });

  it('skips a row that carries a seat name even when no flag came with the hand', () => {
    useUserStore.setState({ user: { id: HERO } as never });
    const model = hand().replay;
    const scrubbed = {
      ...model,
      players: model.players.map((player) =>
        player.userId === NOTED ? { ...player, username: 'Player 2' } : player
      ),
    };
    render(<HandDetailView model={scrubbed} currentUserId={HERO} />);
    expect(
      within(section()!)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label'))
    ).toEqual(['Note This Player: PlainVillain']);
  });

  it('never puts the key inside another button or a link, and gives it a full tap target', () => {
    useUserStore.setState({ user: { id: HERO } as never });
    render(<HandDetailView model={hand().replay} currentUserId={HERO} />);
    for (const key of within(section()!).getAllByRole('button')) {
      expect(key.getAttribute('type')).toBe('button');
      expect(key.parentElement!.closest('button, a, [role="button"], [role="link"]')).toBeNull();
      expect(key.querySelector('button, a')).toBeNull();
    }
    const css = readFileSync(
      join(__dirname, '../../src/components/handdetail/HandNotePlayers.css'),
      'utf8'
    );
    expect(css).toMatch(/\.hnp \.hnp__key \{[^}]*min-height: 44px;/);
    expect(css).not.toContain(':hover');
  });
});

describe('previous hand offers it once on each tab', () => {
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

  it('summary tab: one section, opponents only, and it opens the editor', () => {
    useUserStore.setState({ user: { id: HERO } as never });
    notes.map = new Map([[PLAIN, 'green']]);
    open();
    expect(screen.getAllByTestId('hand-note-players')).toHaveLength(1);
    expect(keyFor('NotedVillain')).toHaveTextContent('Note This Player');
    expect(keyFor('PlainVillain')).toHaveTextContent('Add To Note');
    expect(section()!.textContent).not.toContain('HeroPlayer');
    fireEvent.click(keyFor('PlainVillain'));
    expect(store().target).toMatchObject({ targetUserId: PLAIN, targetName: 'PlainVillain' });
    expect(store().target!.prefill).toContain('Hand #7');
  });

  it('detail tab: still one section', () => {
    useUserStore.setState({ user: { id: HERO } as never });
    open();
    fireEvent.click(screen.getByRole('tab', { name: /Detail/ }));
    expect(screen.getAllByTestId('hand-note-players')).toHaveLength(1);
    expect(keyFor('NotedVillain')).toBeInTheDocument();
  });

  it('offers nothing when the table is anonymous, on either tab', () => {
    useUserStore.setState({ user: { id: HERO } as never });
    open(true);
    expect(section()).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /Detail/ }));
    expect(section()).toBeNull();
    expect(screen.queryByRole('button', { name: /Note This Player|Add To Note/ })).toBeNull();
  });
});

describe('the line a note taken from a hand starts with', () => {
  it("is the record's own words: date, game, hand, seat, actions, cards, result", () => {
    const model = hand().replay;
    const line = handNotePrefill(model, NOTED);
    expect(line).toBe(
      'Nov 27, 2026, NLH 1/2, Hand #7. SB: PreFlop Called, Flop Checked, Called. Showed Kc Jc, Pair. Lost 60.00.'
    );
    expect(line.length).toBeLessThanOrEqual(HAND_NOTE_PREFILL_MAX);
    // It names nobody: the note's subject is the player already.
    expect(line).not.toMatch(/NotedVillain|HeroPlayer|PlainVillain/);
    // No em dash, and no symbol a font could drop.
    expect(line).toMatch(/^[\x20-\x7e]+$/);
  });

  it('says nothing for somebody who was not in the hand', () => {
    expect(handNotePrefill(hand().replay, 'nobody')).toBe('');
  });

  it('leaves out what the record does not carry', () => {
    const model = hand().replay;
    const bare = {
      ...model,
      playedAt: null,
      handNumber: null,
      showdown: [],
      players: model.players.map((player) => ({ ...player, hole: null, net: 0 })),
    };
    expect(handNotePrefill(bare, NOTED)).toBe('NLH 1/2. SB: PreFlop Called, Flop Checked, Called.');
  });

  it('shortens the action list before anything else and never passes the limit', () => {
    const model = hand().replay;
    const busy = {
      ...model,
      streets: model.streets.map((street) => ({
        ...street,
        rows: [
          ...street.rows,
          ...(['check', 'raise', 'call', 'raise', 'call', 'raise', 'all_in'] as const).map(
            (verb, index) => ({
              ...street.rows[0],
              key: `${street.key}-extra-${index}`,
              userId: NOTED,
              verb,
            })
          ),
        ],
      })),
    };
    const line = handNotePrefill(busy, NOTED);
    expect(line.length).toBeLessThanOrEqual(HAND_NOTE_PREFILL_MAX);
    expect(line.startsWith('Nov 27, 2026, NLH 1/2, Hand #7. SB: ')).toBe(true);
    expect(line).toContain('Showed Kc Jc, Pair. Lost 60.00.');
    // The last action of each street survives the cut.
    expect(line).toContain('All In');
  });
});
