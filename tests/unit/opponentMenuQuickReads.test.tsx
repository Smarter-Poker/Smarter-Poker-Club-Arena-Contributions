/**
 * ONE-TAP READS IN THE OPPONENT MENU (2026-12-03)
 *
 * A row of reads under the colour tag: one tap adds a dated line to the note
 * without opening the editor. The writer is covered in
 * playerNoteQuickReads.test.ts; here it is a mock, and the cases pin what the
 * menu shows and does around it: the row, its gate, the latch it shares with
 * the colour tag, the lit read, the toasts, and the dress.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getNote: vi.fn(),
  addRead: vi.fn(),
  quickTag: vi.fn(),
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

vi.mock('../../src/services/ThrowableFavoritesService', () => ({
  getThrowableFavorites: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../src/services/ThrowableService', () => ({
  throwableService: {
    getThrowablesByCategory: () => ({
      reactions: [],
      throws: [],
      sports: [],
      cheers: [],
      premium: [],
    }),
    getThrowAllowance: vi.fn().mockResolvedValue({
      isVip: false,
      unlimited: false,
      freeThrowsRemaining: 3,
      packThrowsRemaining: 0,
      diamondCost: 1,
    }),
    useThrowable: vi.fn(),
  },
}));
vi.mock('../../src/components/table/ThrowableImage', () => ({
  ThrowableImage: () => null,
  preloadThrowableImages: vi.fn(),
}));
vi.mock('../../src/throwables/artwork', () => ({
  prepareThrowableArtwork: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => mocks.toast }));
vi.mock('../../src/components/common/DiamondTopUpToast', () => ({ showDiamondTopUp: vi.fn() }));
vi.mock('../../src/services/SoundService', () => ({ haptic: { light: vi.fn() } }));
vi.mock('../../src/core/MasterBus', () => ({ masterBus: { subscribe: vi.fn(() => () => {}) } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { from: vi.fn() } }));
vi.mock('../../src/hooks/useHasAnyPlayerNote', () => ({ useHasAnyPlayerNote: () => true }));

vi.mock('../../src/services/PlayerNotesService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/PlayerNotesService')>();
  actual.playerNotesService.getNote = ((...args: unknown[]) =>
    mocks.getNote(...args)) as typeof actual.playerNotesService.getNote;
  return actual;
});
vi.mock('../../src/services/playerNoteQuickTag', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/playerNoteQuickTag')>();
  return { ...actual, quickTagPlayerColor: (...args: unknown[]) => mocks.quickTag(...args) };
});
vi.mock('../../src/services/notes/playerNoteQuickReads', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/services/notes/playerNoteQuickReads')>();
  return { ...actual, addQuickRead: (...args: unknown[]) => mocks.addRead(...args) };
});
vi.mock('react-router-dom', async (importOriginal) => {
  const original = await importOriginal<typeof import('react-router-dom')>();
  return { ...original, useNavigate: () => vi.fn() };
});

import { ThrowableSelector } from '../../src/components/table/ThrowableSelector';
import { PlayerNoteRuleError } from '../../src/services/PlayerNotesService';
import { QUICK_READS, quickReadLine } from '../../src/services/notes/playerNoteQuickReads';

function menu(props: Partial<React.ComponentProps<typeof ThrowableSelector>> = {}) {
  return (
    <ThrowableSelector
      userId="me"
      targetUserId="villain"
      targetName="Villain"
      throwsEnabled={false}
      onOpenNotes={vi.fn()}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      {...props}
    />
  );
}
const row = () => screen.getByRole('group', { name: 'Quick Reads' });
const readKey = (read: string) =>
  within(row()).getByRole('button', { name: `Add The Read ${read} To Your Note` });
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe('the quick reads row', () => {
  it('offers the six reads, each a button of its own, under the colour tag', () => {
    render(menu());
    const keys = within(row()).getAllByRole('button');
    expect(keys.map((key) => key.textContent)).toEqual([...QUICK_READS]);
    for (const key of keys) {
      expect(key).toHaveAttribute('type', 'button');
      expect(key).toHaveAttribute('aria-pressed', 'false');
    }
    const tag = screen.getByRole('group', { name: 'Color Tag' });
    expect(tag.compareDocumentPosition(row()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is not offered at an anonymous table, or with no player to note', () => {
    // An anonymous table hands the menu no note door (TableModalsLayer).
    const first = render(menu({ onOpenNotes: undefined }));
    expect(screen.queryByRole('group', { name: 'Quick Reads' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Color Tag' })).toBeNull();
    first.unmount();
    render(menu({ targetUserId: undefined }));
    expect(screen.queryByRole('group', { name: 'Quick Reads' })).toBeNull();
  });

  it('one tap adds the read: the door becomes Edit Note, the text prints and the read is lit', async () => {
    mocks.addRead.mockResolvedValue({
      hasNote: true,
      added: true,
      colorLabel: 'none',
      tags: [],
      text: quickReadLine('Folds To Pressure'),
    });
    render(menu());
    expect(screen.getByRole('button', { name: 'Add A Note On This Player' })).toBeTruthy();
    fireEvent.click(readKey('Folds To Pressure'));
    expect(mocks.addRead).toHaveBeenCalledWith('me', 'villain', 'Folds To Pressure');
    const lit = await screen.findByRole('button', {
      name: 'Folds To Pressure, Added To Your Note Today',
    });
    expect(lit).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Edit Your Note On This Player' })).toBeTruthy();
    expect(screen.getByTestId('note-text-preview')).toHaveTextContent(
      quickReadLine('Folds To Pressure')
    );
    expect(mocks.toast.success).toHaveBeenCalledWith('Read Added To Your Note');
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });

  it('a read already added today says nothing new: no second toast', async () => {
    mocks.getNote.mockResolvedValue({
      note: `Sticky\n${quickReadLine('Bluffs Rivers')}`,
      color: '#6b7280',
      tags: [],
    });
    mocks.addRead.mockResolvedValue({
      hasNote: true,
      added: false,
      colorLabel: 'none',
      tags: [],
      text: `Sticky\n${quickReadLine('Bluffs Rivers')}`,
    });
    render(menu({ hasNote: true }));
    const lit = await screen.findByRole('button', {
      name: 'Bluffs Rivers, Added To Your Note Today',
    });
    fireEvent.click(lit);
    await waitFor(() => expect(lit).toBeEnabled());
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });

  it('both rows are disabled for the round trip and a second tap cannot race the first', async () => {
    const pending = deferred<unknown>();
    mocks.addRead.mockReturnValue(pending.promise);
    render(menu());
    fireEvent.click(readKey('Bluffs Rivers'));
    fireEvent.click(readKey('Calls Down Light'));
    expect(mocks.addRead).toHaveBeenCalledTimes(1);
    for (const key of within(row()).getAllByRole('button')) {
      expect(key).toBeDisabled();
      expect(key).toHaveAttribute('aria-busy', 'true');
    }
    for (const key of within(screen.getByRole('group', { name: 'Color Tag' })).getAllByRole(
      'button'
    )) {
      expect(key).toBeDisabled();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Tag This Player Red' }));
    expect(mocks.quickTag).not.toHaveBeenCalled();
    await act(async () => {
      pending.resolve({ hasNote: true, added: true, colorLabel: 'none', tags: [], text: 'x' });
      await pending.promise;
    });
    await waitFor(() => expect(readKey('Calls Down Light')).toBeEnabled());
  });

  it('a failure toasts once through the Toast layer and changes nothing', async () => {
    mocks.getNote.mockResolvedValue({
      note: 'Sticky Postflop',
      color: '#ef4444',
      tags: ['Station'],
    });
    mocks.addRead.mockRejectedValue({ message: 'offline' });
    render(menu({ hasNote: true }));
    await screen.findByText('Sticky Postflop');
    fireEvent.click(readKey('Bluffs Rivers'));
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith('Could Not Add This Read. Please Try Again.')
    );
    expect(mocks.toast.error).toHaveBeenCalledTimes(1);
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(screen.getByTestId('note-text-preview')).toHaveTextContent('Sticky Postflop');
    expect(within(row()).queryByRole('button', { pressed: true })).toBeNull();
    expect(readKey('Bluffs Rivers')).toBeEnabled();
  });

  it('a full note says so, and how to make room', async () => {
    mocks.addRead.mockRejectedValue(new PlayerNoteRuleError('too_long', 'full'));
    render(menu());
    fireEvent.click(readKey('Bluffs Rivers'));
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith('This Note Is Full. Open It To Make Room.')
    );
  });
});

describe('the quick reads dress', () => {
  const css = readFileSync(
    resolve(process.cwd(), 'src/components/table/ThrowableSelector.css'),
    'utf8'
  );
  const rule = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    expect(start, selector).toBeGreaterThan(-1);
    return css.slice(start, css.indexOf('}', start));
  };

  it('wears the colour tag row and the menu lit word, in 44px cells two to a line', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src/components/table/ThrowableSelector.tsx'),
      'utf8'
    );
    expect(source).toContain(
      'className="throwable-selector__quick-tag throwable-selector__quick-read"'
    );
    expect(source).toContain(
      'className={`throwable-selector__tab throwable-selector__quick-read-btn${'
    );
    expect(rule('.throwable-selector__quick-read-row')).toContain(
      'grid-template-columns: repeat(2, minmax(0, 1fr));'
    );
    const key = rule('.throwable-selector.sc .throwable-selector__quick-read-btn');
    expect(key).toContain('min-height: 44px;');
    expect(key).toContain('white-space: normal;');
  });

  it('a read added today is lit in every document, and nothing here hovers', () => {
    const lit = rule(
      '.throwable-selector.sc.sc--sd.sc--sd > .sc__body .throwable-selector__quick-read-btn--on'
    );
    expect(lit).toContain('var(--sd-cobalt-top, #087cfa)');
    expect(lit).toContain('var(--sd-cobalt-mid, #0044ac) 55%');
    expect(lit).toContain('var(--sd-cobalt-deep, #002b68)');
    expect(css.slice(css.indexOf('ONE-TAP READS (2026-12-03)'))).not.toMatch(/:hover/);
  });

  it('this file still sends no telemetry of its own', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src/components/table/ThrowableSelector.tsx'),
      'utf8'
    );
    expect(source).not.toContain('reportError');
  });
});
