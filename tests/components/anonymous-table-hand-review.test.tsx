/**
 * A HAND FROM AN ANONYMOUS TABLE STAYS ANONYMOUS IN REVIEW, ON SCREEN
 * (2026-12-02).
 *
 * The record comes out of the real HandHistoryService, fed a stored row with
 * real usernames and a profiles read with arena names and avatars, exactly
 * what production holds. It is then drawn by the surfaces a player reviews a
 * hand on: the hand detail (archive, replayer rundown, Previous Hand detail
 * tab) and the Previous Hand summary. Nothing in the document may say who
 * another seat was: no name, no avatar address, no link, no note marker.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import {
  AVATAR_URLS,
  HAND_ID,
  HERO,
  REAL_NAMES,
  THIRD,
  VILLAIN,
  tableRow,
  type TablesRead,
} from '../support/anonymousHandFixture';

const state = vi.hoisted(() => ({
  tables: { data: [], error: null } as { data: unknown; error: unknown },
  notes: new Map<string, string>(),
}));

vi.mock('@/lib/supabase', async () => {
  const fixture = await import('../support/anonymousHandFixture');
  return {
    supabase: fixture.supabaseAnswering({
      hand: fixture.storedHandRow,
      tables: () => state.tables as TablesRead,
    }),
  };
});
vi.mock('@/utils/retryAsync', () => ({ retryAsync: <T,>(fn: () => Promise<T>) => fn() }));
vi.mock('@/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('@/hooks/usePlayerNoteMarkers', () => ({
  usePlayerNoteMarkers: (viewerId: string | null | undefined) =>
    viewerId ? state.notes : new Map<string, string>(),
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
import { handHistoryService } from '@/services/HandHistoryService';
import { useUserStore } from '@/stores/useUserStore';

const MARK = '[data-testid="player-note-marker"]';

const panelHand = async () => {
  const record = await handHistoryService.getHand(HAND_ID);
  if (!record) throw new Error('fixture hand did not load');
  return adaptServiceHandToPanel(record, HERO);
};

/** Everything a reader, a screen reader or a scraper of the page could take. */
const everythingInTheDocument = () => document.documentElement.outerHTML;

const expectNobodyNamed = () => {
  const html = everythingInTheDocument();
  /* Compared as booleans so a failure prints the name, not the page. */
  for (const name of REAL_NAMES) expect([name, html.includes(name)]).toEqual([name, false]);
  for (const url of AVATAR_URLS) expect([url, html.includes(url)]).toEqual([url, false]);
  /* A user id in an address is a profile link by another name. */
  for (const id of [VILLAIN, THIRD]) {
    for (const el of Array.from(document.querySelectorAll('a[href], [data-profile-id]'))) {
      expect([id, el.outerHTML.includes(id)]).toEqual([id, false]);
    }
  }
  expect(document.querySelector(MARK)).toBeNull();
  /* Note This Player (2026-12-03): a note door beside a seat would be a way
     to find out who the seat is. */
  expect(document.querySelector('[data-testid="hand-note-players"]')).toBeNull();
  expect(document.body.textContent).not.toMatch(/Note This Player|Add To Note|Take A Note/);
};

beforeEach(() => {
  useUserStore.setState({ user: { id: HERO } as never });
  /* The viewer has a note on both opponents: a marker would name the seat. */
  state.notes = new Map([
    [VILLAIN, 'red'],
    [THIRD, 'none'],
  ]);
});

afterEach(() => {
  cleanup();
  useUserStore.setState({ user: null });
});

describe('the hand detail of an anonymous-table hand', () => {
  beforeEach(() => {
    state.tables = { data: [tableRow(true)], error: null };
  });

  it('prints every seat as Player <seat> and nobody by name, with no prop to remember', async () => {
    const hand = await panelHand();
    /* No `anonymousTable` prop: the model says so itself. */
    render(<HandDetailView model={hand.replay} currentUserId={HERO} />);
    const names = Array.from(document.querySelectorAll('.hdv__name')).map((el) =>
      el.textContent?.trim()
    );
    expect(names.some((n) => n?.startsWith('Player 4'))).toBe(true);
    expect(names.some((n) => n?.startsWith('Player 6'))).toBe(true);
    expect(names.some((n) => n?.startsWith('Player 1'))).toBe(true);
    expectNobodyNamed();
  });

  it('an operator-style read of the same model (nobody lit) names nobody either', async () => {
    const hand = await panelHand();
    render(<HandDetailView model={hand.replay} currentUserId={null} />);
    expectNobodyNamed();
  });
});

describe('the previous hand summary of an anonymous-table hand', () => {
  beforeEach(() => {
    state.tables = { data: [tableRow(true)], error: null };
  });

  it('names nobody, reviewed away from its table (no flag from the page)', async () => {
    const hand = await panelHand();
    render(<HandDetailModal isOpen onClose={() => {}} hands={[hand]} heroId={HERO} />);
    expect(screen.getByLabelText('Showdown')).toBeInTheDocument();
    const rows = Array.from(document.querySelectorAll('.hdm-sd__name')).map((el) =>
      el.textContent?.trim()
    );
    expect(rows.some((n) => n?.startsWith('Player 4'))).toBe(true);
    expect(rows.some((n) => n?.startsWith('Player 6'))).toBe(true);
    expectNobodyNamed();
  });

  it('still names nobody when the live table passes its own flag', async () => {
    const hand = await panelHand();
    render(
      <HandDetailModal isOpen onClose={() => {}} hands={[hand]} heroId={HERO} anonymousTable />
    );
    expectNobodyNamed();
  });
});

describe('the same hand at an ordinary table', () => {
  beforeEach(() => {
    state.tables = { data: [tableRow(false)], error: null };
  });

  it('is drawn with its names and its note markers, as it always was', async () => {
    const hand = await panelHand();
    render(<HandDetailView model={hand.replay} currentUserId={HERO} />);
    /* The model prints the name the row stored (the record's own list
       carries the current arena name); either way it is a real name. */
    const text = document.body.textContent ?? '';
    expect(text.includes('VillainStored')).toBe(true);
    expect(text.includes('ThirdStored')).toBe(true);
    expect(text.includes('Player 4')).toBe(false);
    expect(document.querySelectorAll(MARK).length).toBeGreaterThan(0);
  });
});
