/**
 * SHARED HAND REPLAY PAGE, CLIP MODE (Phase 9.1, 2026-09-30; the arena's own
 * replayer since 2026-10-07).
 *
 * `/replay?clip=1` with `window.__SP_CLIP__` injected renders the hand
 * replayer as the arena shows it, from the payload, pixel for pixel (owner
 * decision, Dan, 2026-10-07): every screen name, the table name and the hand
 * number in the header, the transport and the seat strip, the camera
 * contract on top, and NO share footer, because the arena's replayer has
 * none. No `h=`, no database read. Without the payload the page is exactly
 * what it is today: a link renders the replayer with the footer under it,
 * and an unreadable link says so.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ClipRow } from '@/lib/clipMode';
import { resolveSkin } from '@/lib/tableTheme';
import { encodeHand, decodeHandFromUrl } from '@/components/table/ShareHand';
import { shareableFromModel } from '@/lib/shareHandModel';
import { buildReplay, replayInputFromRow } from '@/utils/handReplay';

vi.mock('@/services/SoundService', () => ({
  soundService: new Proxy({}, { get: () => vi.fn() }),
  haptic: new Proxy({}, { get: () => vi.fn() }),
}));
vi.mock('@/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: null }) }));
const getHand = vi.fn();
vi.mock('@/services/HandHistoryService', () => ({ handHistoryService: { getHand } }));

const pageCss = readFileSync(
  resolve(__dirname, '../../src/pages/share/SharedHandReplayPage.css'),
  'utf8'
);

const HERO = 'hero-uuid';
const VILLAIN = 'villain-uuid';

const ROW: ClipRow = {
  id: 'hand-uuid',
  hand_number: 77,
  game_variant: 'nlh',
  small_blind: 1,
  big_blind: 2,
  pot_size: 20,
  button_seat: 1,
  started_at: '2026-09-30T12:00:00.000Z',
  community_cards: ['7c', '2c', '9h'],
  players: [
    { userId: HERO, username: 'kingfish', seat: 1, stack: 110, cards: [] },
    { userId: VILLAIN, username: 'Emerson', seat: 2, stack: 90, cards: [] },
  ],
  actions: [
    { seat: 1, userId: HERO, action: 'raise', amount: 6, stage: 'preflop' },
    { seat: 2, userId: VILLAIN, action: 'call', amount: 4, stage: 'preflop' },
    { seat: 2, userId: VILLAIN, action: 'check', amount: 0, stage: 'flop' },
    { seat: 1, userId: HERO, action: 'bet', amount: 8, stage: 'flop' },
    { seat: 2, userId: VILLAIN, action: 'fold', amount: 0, stage: 'flop' },
  ],
  winners: [{ userId: HERO, amount: 20, potIndex: 0 }],
  winner_name: 'kingfish',
  hole_cards: null,
  showdown: null,
};

const win = window as unknown as { __SP_CLIP__?: unknown };

function inject(payload: unknown) {
  win.__SP_CLIP__ = payload;
}

async function openPage(search: string) {
  const { default: SharedHandReplayPage } = await import('@/pages/share/SharedHandReplayPage');
  render(
    <MemoryRouter initialEntries={[`/replay${search}`]}>
      <SharedHandReplayPage />
    </MemoryRouter>
  );
}

afterEach(() => {
  cleanup();
  delete win.__SP_CLIP__;
  getHand.mockClear();
});

describe('/replay?clip=1 with the injected payload', () => {
  it('centres only the unchanged arena replayer in the portrait camera frame', () => {
    expect(pageCss).toMatch(
      /\.shared-replay--clip\s*\{[^}]*min-height:\s*100dvh;[^}]*padding-block:\s*16px;[^}]*display:\s*grid;[^}]*align-items:\s*center;/s
    );
    expect(pageCss).toMatch(/\.shared-replay--clip\s*>\s*\.hand-replay\s*\{[^}]*min-height:\s*0;/s);
    expect(pageCss).not.toMatch(/\.hand-replay--clip/);
  });

  it("renders the arena's replayer from the payload: every screen name, the table name and hand number in the header, no footer, no h=, no database read", async () => {
    inject({
      v: 1,
      style: 'felt-720p',
      heroId: HERO,
      row: ROW,
      tableName: 'Kingfish Club',
      privateHoleCards: { [HERO]: ['Ac', 'Kc'] },
      discardedCards: {},
      minMs: 15000,
      maxMs: 40000,
    });
    await openPage('?clip=1');
    await waitFor(() =>
      expect(document.querySelector('.hand-replay')?.getAttribute('data-clip-state')).toBe('ready')
    );
    /* The column the arena's by-id page holds the replayer in, centred only
       for the 4:5 camera without changing the replayer itself. */
    expect(document.querySelector('.shared-replay')).not.toBeNull();
    expect(document.querySelector('.shared-replay')?.children).toHaveLength(1);
    expect(document.querySelector('.shared-replay > .hand-replay')).not.toBeNull();
    expect(document.querySelector('.shared-replay--clip')).not.toBeNull();
    expect(document.querySelector('.hand-replay--clip')).toBeNull();
    expect(document.querySelector('.hand-replay__clip-eyebrow')).toBeNull();
    /* The header the arena prints: the table name, the blinds, the hand number. */
    const header = document.querySelector('.hand-replay__header');
    expect(header).not.toBeNull();
    expect(header?.querySelector('.hand-replay__eyebrow')?.textContent).toContain('Kingfish Club');
    expect(header?.querySelector('.hand-replay__title')?.textContent).toBe('Hand #77');
    /* The transport and the seat strip the arena shows. */
    expect(document.querySelector('.hand-replay__controls')).not.toBeNull();
    expect(document.querySelector('.hand-replay__seats')).not.toBeNull();
    /* Clip mode never renders the interactive tap-to-play cue or share button. */
    expect(document.querySelector('.hr-play-cue')).toBeNull();
    expect(document.querySelector('.hr-share-btn')).toBeNull();
    /* Every screen name; nobody is a seat number. */
    expect(document.body.textContent).toContain('kingfish');
    expect(document.body.textContent).toContain('Emerson');
    expect(document.body.textContent).not.toContain('Seat 2');
    /* No share footer: the arena's replayer has none. Nothing but the replayer. */
    expect(document.querySelector('.shared-replay__footer')).toBeNull();
    expect(document.body.textContent).not.toContain('Shared From');
    expect(document.body.textContent).not.toContain('Smarter Poker');
    expect(document.body.textContent).not.toContain('Not Readable');
    /* No h= was given and nothing asked the database for the hand. */
    expect(getHand).not.toHaveBeenCalled();
    /* The camera contract is on top of it all. */
    const handle = (window as unknown as { __spClip?: { v: number; frames: number } }).__spClip;
    expect(handle?.v).toBe(1);
    expect(handle?.frames).toBeGreaterThan(0);
    expect(document.querySelector('.hand-replay')?.getAttribute('data-clip-step')).toBe('0');
  });

  it('a malformed payload is not a clip: the link reads as today', async () => {
    inject({ v: 1, style: 'felt-720p', heroId: HERO, row: { id: 'x' } });
    await openPage('?clip=1');
    expect(await screen.findByText('This Replay Link Is Not Readable')).toBeTruthy();
    expect(document.querySelector('.hand-replay')).toBeNull();
    expect((window as unknown as { __spClip?: unknown }).__spClip).toBeUndefined();
  });
});

describe('without the payload, the page is what it is today', () => {
  it('a link renders the replayer with the footer under it', async () => {
    const hand = shareableFromModel(buildReplay(replayInputFromRow(ROW)), {
      id: ROW.id,
      tableName: 'Kingfish Club',
      heroUserId: HERO,
    });
    await openPage(`?h=${encodeHand(hand)}`);
    await screen.findByText('Hand #77');
    expect(document.querySelector('.shared-replay > .hand-replay')).not.toBeNull();
    expect(document.querySelectorAll('.shared-table-stage .seat-wrapper').length).toBe(
      hand.players.length
    );
    expect(document.querySelector('.shared-table-stage .table-art')).not.toBeNull();
    expect(document.querySelector('.hr-felt__oval')).toBeNull();
    expect(document.querySelector('.shared-replay--clip')).toBeNull();
    expect(document.querySelector('.shared-replay__footer')?.textContent).toBe(
      "Shared From kingfish's Hand History · Smarter Poker"
    );
    expect(document.querySelector('.hand-replay')?.hasAttribute('data-clip-state')).toBe(false);
    expect((window as unknown as { __spClip?: unknown }).__spClip).toBeUndefined();
    expect(getHand).not.toHaveBeenCalled();
  });

  it('round-trips the recorded table skin and character through the public link', async () => {
    const hand = shareableFromModel(buildReplay(replayInputFromRow(ROW)), {
      id: ROW.id,
      tableName: 'Kingfish Club',
      heroUserId: HERO,
    });
    hand.players[0].avatar = '/avatars/free/sample.webp';
    hand.players[0].frame = 'frame-gold';
    hand.players[0].aura = 'aura-fire';
    hand.appearance = {
      skin: 'ocean_blue',
      buttonSkin: 'gray-d-gear',
      boardTiming: { flop: 8920 },
      animationSpeed: 1.5,
      background: 'royal_indigo',
      cardBack: 'classic_blue',
      maxPlayers: 9,
      fourColor: true,
      faceDeck: 'house-classic',
      showAvatars: true,
    };
    hand.preflop[0].atMs = 725;
    const encoded = encodeHand(hand);
    expect(decodeHandFromUrl(encoded)?.preflop[0]).toEqual(hand.preflop[0]);
    expect(decodeHandFromUrl(encoded)?.appearance).toMatchObject({
      boardTiming: { flop: 8920 },
      animationSpeed: 1.5,
    });
    await openPage(`?h=${encoded}`);
    await screen.findByText('Hand #77');
    expect(document.querySelector('.shared-table-stage')?.getAttribute('data-seats')).toBe('9');
    expect(
      document.querySelector('.shared-table-stage .table-surface .community-area')
    ).not.toBeNull();
    expect(document.querySelector('.shared-table-stage .frame-gold')).not.toBeNull();
    expect(document.querySelector('.shared-table-stage .table-art')?.getAttribute('src')).toBe(
      resolveSkin('ocean_blue')
    );
    expect(
      document.querySelector('.shared-table-stage .seat__avatar-img')?.getAttribute('src')
    ).toContain('/avatars/table/free_sample');
  });

  it('keeps empty multi-run deal frames clean and badges Run 1..N once boards deal', async () => {
    const multiRunRow: ClipRow = {
      ...ROW,
      community_cards: ['7c', '2c', '9h', 'Kd', 'Tc'],
      rit_boards: [
        ['7c', '2c', '9h', '6d', '5h'],
        ['7c', '2c', '9h', '7h', '9s'],
      ],
    };
    const hand = shareableFromModel(buildReplay(replayInputFromRow(multiRunRow)), {
      id: ROW.id,
      tableName: 'Kingfish Club',
      heroUserId: HERO,
    });
    await openPage(`?h=${encodeHand(hand)}`);
    await screen.findByText('Hand #77');
    // On DEAL (frame 0) no community cards are out yet: no floating Run 1/2/3 labels.
    expect(document.querySelectorAll('.community-area__run-badge')).toHaveLength(0);
    expect(document.querySelector('.shared-table-stage')?.getAttribute('data-boards')).toBeNull();
    // Jump to Flop: all three runs are visible and use the styled run badge.
    fireEvent.click(screen.getByRole('button', { name: 'Flop' }));
    const badges = [...document.querySelectorAll('.community-area__run-badge')].map(
      (b) => b.textContent
    );
    expect(badges).toEqual(['Run 1', 'Run 2', 'Run 3']);
    expect(document.querySelector('.shared-table-stage')?.getAttribute('data-boards')).toBe('3');
  });

  it('supports tap-to-play cue, swipe stepping, facing pot odds, made-hand labels, and one-tap share', async () => {
    const showdownRow: ClipRow = {
      ...ROW,
      hole_cards: { [HERO]: ['Ah', 'Ad'], [VILLAIN]: ['Kh', 'Kd'] },
      showdown: [
        { user_id: HERO, seat: 1, mucked: false, reveal_order: 0, hand_name: 'Pair Of Aces' },
        { user_id: VILLAIN, seat: 2, mucked: false, reveal_order: 1, hand_name: 'Pair Of Kings' },
      ],
    };
    const hand = shareableFromModel(buildReplay(replayInputFromRow(showdownRow)), {
      id: ROW.id,
      tableName: 'Kingfish Club',
      heroUserId: HERO,
    });
    const writeText = vi.fn(async () => {});
    const origClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const origShare = Object.getOwnPropertyDescriptor(navigator, 'share');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: undefined,
    });
    try {
      await openPage(`?h=${encodeHand(hand)}`);
      await screen.findByText('Hand #77');

      // TableFelt prioritizes skin art loading on slow mobile networks.
      const art = document.querySelector('.shared-table-stage .table-art');
      expect(art?.getAttribute('loading')).toBe('eager');

      // Frame 0 shows the tap-to-play discovery cue and Share button.
      expect(document.querySelector('.hr-play-cue')).not.toBeNull();
      const shareBtn = screen.getByRole('button', { name: 'Share Replay Link' });
      fireEvent.click(shareBtn);
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect((await screen.findByRole('button', { name: 'Link Copied' })).textContent).toBe(
        'Copied'
      );

      // Swiping left on the stage advances one frame and dismisses the play cue.
      const hit = document.querySelector('.hand-replay__stage-hit')!;
      fireEvent.touchStart(hit, { touches: [{ clientX: 240, clientY: 200 }] });
      fireEvent.touchEnd(hit, { changedTouches: [{ clientX: 160, clientY: 205 }] });
      expect(document.querySelector('.hr-play-cue')).toBeNull();
      expect(document.querySelector('.hand-replay__scrub-label')?.textContent).toMatch(/^2\s*\//);

      // Swiping right steps back to frame 1.
      fireEvent.touchStart(hit, { touches: [{ clientX: 140, clientY: 200 }] });
      fireEvent.touchEnd(hit, { changedTouches: [{ clientX: 230, clientY: 204 }] });
      expect(document.querySelector('.hand-replay__scrub-label')?.textContent).toMatch(/^1\s*\//);

      // Stepping onto a call decision displays To Call / Pot Odds in the caption.
      const scrub = screen.getByLabelText('Replay Position') as HTMLInputElement;
      let sawFacing = false;
      const total = Number(scrub.max);
      for (let i = 0; i <= total; i++) {
        fireEvent.change(scrub, { target: { value: String(i) } });
        if (document.querySelector('.hand-replay__caption-facing')) {
          sawFacing = true;
          break;
        }
      }
      expect(sawFacing).toBe(true);

      // Showdown renders made-hand pills on revealed seats right on the table.
      fireEvent.change(scrub, { target: { value: String(total) } });
      expect(document.querySelectorAll('.shared-table-stage__made').length).toBeGreaterThanOrEqual(
        1
      );
    } finally {
      if (origClipboard) Object.defineProperty(navigator, 'clipboard', origClipboard);
      else delete (navigator as { clipboard?: unknown }).clipboard;
      if (origShare) Object.defineProperty(navigator, 'share', origShare);
      else delete (navigator as { share?: unknown }).share;
    }
  });

  it('clip=1 alone still needs h=', async () => {
    await openPage('?clip=1');
    expect(await screen.findByText('This Replay Link Is Not Readable')).toBeTruthy();
    expect(document.querySelector('.hand-replay')).toBeNull();
    expect((window as unknown as { __spClip?: unknown }).__spClip).toBeUndefined();
  });

  it('an ordinary link with no readable payload says so, with the lobby link', async () => {
    await openPage('?h=not-a-hand');
    expect(await screen.findByText('This Replay Link Is Not Readable')).toBeTruthy();
    expect(screen.getByText('Go To The Lobby')).toBeTruthy();
  });

  it('a payload that is present without clip=1 is ignored', async () => {
    inject({
      v: 1,
      style: 'felt-720p',
      heroId: HERO,
      row: ROW,
      tableName: 'Kingfish Club',
      privateHoleCards: {},
      discardedCards: {},
      minMs: 15000,
      maxMs: 40000,
    });
    await openPage('');
    expect(await screen.findByText('This Replay Link Is Not Readable')).toBeTruthy();
    expect(document.querySelector('.hand-replay')).toBeNull();
    expect((window as unknown as { __spClip?: unknown }).__spClip).toBeUndefined();
  });
});
