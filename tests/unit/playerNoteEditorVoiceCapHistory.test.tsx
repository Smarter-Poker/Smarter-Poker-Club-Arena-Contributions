/**
 * THE NOTE EDITOR: VOICE, THE CAP, HISTORY, AND A SELECTED KEY THAT IS LIT
 * (2026-12-03)
 *
 *  - a microphone key dictates into the draft where the browser has speech
 *    recognition, and is not rendered where it has none; dictated text is
 *    inserted, never replaces what is typed, and nothing is saved until Save;
 *  - the note's text is capped, with a count as the draft nears the cap;
 *  - "History" lists earlier versions and restores one into the draft, and
 *    is absent entirely when its table cannot be read;
 *  - a selected tag is the skin's lit key in every document.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ db: null as null | import('../support/notesFakeDb').FakeDb }));
vi.mock('../../src/lib/supabase', async () => {
  const { createFakeDb, fakeSupabase } = await import('../support/notesFakeDb');
  fake.db = createFakeDb();
  return { supabase: fakeSupabase(fake.db) };
});
const mocks = vi.hoisted(() => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
  reportError: vi.fn(),
}));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: { id: 'me' } }) }));
vi.mock('../../src/hooks/useStaggerAnimation', () => ({
  useStaggerAnimation: () => ({ style: () => ({}) }),
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => mocks.toast }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: mocks.reportError }));

import PlayerNotesPanel from '../../src/components/gameplay/PlayerNotesPanel';
import { resetNoteHistoryReport } from '../../src/components/gameplay/notes/NoteHistory';
import {
  insertDictation,
  type SpeechRecognitionLike,
} from '../../src/components/gameplay/notes/useNoteDictation';
import { NOTE_TEXT_MAX, playerNotesService } from '../../src/services/PlayerNotesService';

const db = () => fake.db!;
const field = () =>
  screen.getByRole('textbox', { name: 'Notes About This Player' }) as HTMLTextAreaElement;
const ready = async () => {
  await waitFor(() => expect(field()).toBeEnabled());
  return field();
};
const seedNote = (extra: Record<string, unknown> = {}) => {
  db().tables.player_notes = [
    {
      id: 'note-1',
      user_id: 'me',
      target_user_id: 'villain',
      notes: 'Folds To Pressure',
      tags: ['Tight'],
      color_label: 'red',
      created_at: '2026-11-27T12:00:00.000Z',
      updated_at: '2026-12-01T12:00:00.000Z',
      last_seen_at: null,
      ...extra,
    },
  ];
};
const noteWrites = () =>
  db().calls.filter((call) => call.table === 'player_notes' && call.op !== 'select');

/** A stand-in for the browser's recognition object. */
class FakeRecognition implements SpeechRecognitionLike {
  static last: FakeRecognition | null = null;
  static made = 0;
  continuous = false;
  interimResults = true;
  lang = '';
  onresult: SpeechRecognitionLike['onresult'] = null;
  onerror: SpeechRecognitionLike['onerror'] = null;
  onend: SpeechRecognitionLike['onend'] = null;
  started = 0;
  stopped = 0;
  aborted = 0;
  constructor() {
    FakeRecognition.last = this;
    FakeRecognition.made += 1;
  }
  start() {
    this.started += 1;
  }
  stop() {
    this.stopped += 1;
    this.onend?.();
  }
  abort() {
    this.aborted += 1;
    this.onend?.();
  }
  say(text: string, isFinal = true) {
    const result = Object.assign([{ transcript: text }], { isFinal }) as never;
    this.onresult?.({ resultIndex: 0, results: [result] });
  }
  fail(error: string) {
    this.onerror?.({ error });
  }
}
const host = window as unknown as Record<string, unknown>;
const withSpeech = () => {
  host.SpeechRecognition = FakeRecognition;
};

beforeEach(() => {
  db().reset();
  db().missing.add('player_note_revisions');
  playerNotesService.clearCache();
  resetNoteHistoryReport();
  FakeRecognition.last = null;
  FakeRecognition.made = 0;
});
afterEach(() => {
  cleanup();
  delete host.SpeechRecognition;
  delete host.webkitSpeechRecognition;
  window.localStorage.clear();
  vi.clearAllMocks();
});

const editor = (props: Partial<React.ComponentProps<typeof PlayerNotesPanel>> = {}) => (
  <PlayerNotesPanel targetUserId="villain" targetName="Villain" onClose={() => {}} {...props} />
);

describe('voice to text', () => {
  it('renders no microphone key at all where the browser has no speech recognition', async () => {
    render(editor());
    await ready();
    expect(screen.queryByRole('button', { name: 'Dictate This Note' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop Dictating' })).toBeNull();
  });

  it('uses the prefixed constructor where that is the one the browser has', async () => {
    host.webkitSpeechRecognition = FakeRecognition;
    render(editor());
    await ready();
    expect(screen.getByRole('button', { name: 'Dictate This Note' })).toBeTruthy();
  });

  it('listens, shows that it is listening, and adds what is said to the end of the draft', async () => {
    withSpeech();
    seedNote();
    render(editor());
    const input = await ready();
    await waitFor(() => expect(input).toHaveValue('Folds To Pressure'));
    const mic = screen.getByRole('button', { name: 'Dictate This Note' });
    expect(mic).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(mic);
    const recognition = FakeRecognition.last!;
    expect(recognition.started).toBe(1);
    expect(recognition.continuous).toBe(true);
    expect(recognition.interimResults).toBe(false);
    const stop = screen.getByRole('button', { name: 'Stop Dictating' });
    expect(stop).toHaveAttribute('aria-pressed', 'true');
    expect(stop).toHaveTextContent('Listening... Tap To Stop');

    act(() => recognition.say('half heard', false));
    expect(input).toHaveValue('Folds To Pressure');
    act(() => recognition.say('  raised the river with air  '));
    expect(input).toHaveValue('Folds To Pressure raised the river with air');
    act(() => recognition.say('twice'));
    expect(input).toHaveValue('Folds To Pressure raised the river with air twice');

    // Stoppable, and nothing was saved: dictation is draft text.
    fireEvent.click(stop);
    expect(recognition.stopped).toBe(1);
    expect(screen.getByRole('button', { name: 'Dictate This Note' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    expect(noteWrites()).toEqual([]);
    expect(db().tables.player_notes[0].notes).toBe('Folds To Pressure');
  });

  it('inserts at the caret and never replaces what is typed, a selection included', async () => {
    withSpeech();
    render(editor());
    const input = await ready();
    fireEvent.change(input, { target: { value: 'Folds To Pressure On The River' } });
    // The player selected "To Pressure" (6..17) and then tapped the microphone.
    input.setSelectionRange(6, 17);
    fireEvent.select(input);
    fireEvent.click(screen.getByRole('button', { name: 'Dictate This Note' }));
    act(() => FakeRecognition.last!.say('and calls light'));
    expect(input).toHaveValue('Folds To Pressure and calls light On The River');
    act(() => FakeRecognition.last!.say('too'));
    expect(input).toHaveValue('Folds To Pressure and calls light too On The River');
  });

  it('a refused microphone toasts once, stops listening and leaves the draft untouched', async () => {
    withSpeech();
    render(editor());
    const input = await ready();
    fireEvent.change(input, { target: { value: 'My Draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Dictate This Note' }));
    const recognition = FakeRecognition.last!;
    act(() => {
      recognition.fail('not-allowed');
      recognition.fail('not-allowed');
    });
    expect(mocks.toast.error).toHaveBeenCalledTimes(1);
    expect(mocks.toast.error).toHaveBeenCalledWith(
      'Microphone Access Was Refused. Your Draft Is Unchanged.'
    );
    expect(input).toHaveValue('My Draft');
    expect(screen.getByRole('button', { name: 'Dictate This Note' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    expect(noteWrites()).toEqual([]);
  });

  it('any other recognition error toasts once; our own stop and a silence are not errors', async () => {
    withSpeech();
    render(editor());
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Dictate This Note' }));
    act(() => {
      FakeRecognition.last!.fail('no-speech');
      FakeRecognition.last!.fail('aborted');
    });
    expect(mocks.toast.error).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Stop Dictating' })).toBeTruthy();
    act(() => FakeRecognition.last!.fail('network'));
    expect(mocks.toast.error).toHaveBeenCalledTimes(1);
    expect(mocks.toast.error).toHaveBeenCalledWith('Dictation Stopped. Your Draft Is Unchanged.');
  });

  it('recognition stops when the dialog closes', async () => {
    withSpeech();
    const view = render(editor());
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Dictate This Note' }));
    const recognition = FakeRecognition.last!;
    view.unmount();
    expect(recognition.aborted).toBe(1);
    // A phrase arriving after the close has nowhere to land and throws nothing.
    expect(() => recognition.say('late')).not.toThrow();
  });

  it('never dictates past the cap', () => {
    const full = 'a'.repeat(NOTE_TEXT_MAX);
    expect(insertDictation(full, 'more', null, NOTE_TEXT_MAX)).toEqual({
      text: full,
      caret: NOTE_TEXT_MAX,
      fitted: false,
    });
    const nearly = 'a'.repeat(NOTE_TEXT_MAX - 6);
    const cut = insertDictation(nearly, 'overflowing words', null, NOTE_TEXT_MAX);
    expect(cut.text.length).toBeLessThanOrEqual(NOTE_TEXT_MAX);
    expect(cut.text.startsWith(`${nearly} overf`)).toBe(true);
    expect(cut.fitted).toBe(false);
    expect(insertDictation('', 'first words', null, NOTE_TEXT_MAX)).toEqual({
      text: 'first words',
      caret: 11,
      fitted: true,
    });
    expect(insertDictation('ab', 'x', 1, NOTE_TEXT_MAX).text).toBe('a x b');
  });
});

describe('the cap', () => {
  it('the field stops at the cap and shows no count until the draft nears it', async () => {
    render(editor());
    const input = await ready();
    expect(input).toHaveAttribute('maxlength', String(NOTE_TEXT_MAX));
    expect(screen.queryByTestId('note-count')).toBeNull();
    fireEvent.change(input, { target: { value: 'b'.repeat(NOTE_TEXT_MAX * 0.8 - 1) } });
    expect(screen.queryByTestId('note-count')).toBeNull();
    fireEvent.change(input, { target: { value: 'b'.repeat(NOTE_TEXT_MAX * 0.8) } });
    expect(screen.getByTestId('note-count')).toHaveTextContent('1,600 Of 2,000 Characters');
    expect(input).toHaveAttribute('aria-describedby', 'player-note-count');
    fireEvent.change(input, { target: { value: 'b'.repeat(NOTE_TEXT_MAX) } });
    expect(screen.getByTestId('note-count')).toHaveTextContent('2,000 Of 2,000 Characters');
    expect(screen.getByTestId('note-count').className).toContain('countFull');
  });

  it('a draft over the cap (handed in from a hand) is refused at Save with the draft kept', async () => {
    render(editor({ initialDraft: 'c'.repeat(NOTE_TEXT_MAX + 40) }));
    const input = await ready();
    await waitFor(() => expect(input.value.length).toBe(NOTE_TEXT_MAX + 40));
    expect(screen.getByTestId('note-count').className).toContain('countOver');
    fireEvent.click(screen.getByRole('button', { name: 'Save Note' }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledTimes(1));
    expect(mocks.toast.error.mock.calls[0][0]).toBe(
      'A Note Holds 2,000 Characters. Shorten It To Save. Your Draft Is Still Here.'
    );
    expect(noteWrites()).toEqual([]);
    expect(input.value.length).toBe(NOTE_TEXT_MAX + 40);
  });
});

describe('note history', () => {
  const revision = (notes: string, saved_at: string, extra: Record<string, unknown> = {}) => ({
    user_id: 'me',
    target_user_id: 'villain',
    notes,
    tags: [],
    color_label: 'none',
    saved_at,
    ...extra,
  });
  const withHistory = () => {
    db().missing.delete('player_note_revisions');
    seedNote();
    db().tables.player_note_revisions = [
      revision('Seems Tight So Far', '2026-11-27T12:00:00.000Z', { tags: ['Tight'] }),
      revision('Folds To Pressure', '2026-12-01T12:00:00.000Z', {
        tags: ['Tight'],
        color_label: 'red',
      }),
      revision('Folds To Three Bets', '2026-11-29T12:00:00.000Z', { color_label: 'orange' }),
      // Another player's and another viewer's history never reach this list.
      revision('Not This Player', '2026-12-02T12:00:00.000Z', { target_user_id: 'somebody' }),
      revision('Not This Viewer', '2026-12-02T12:00:00.000Z', { user_id: 'them' }),
    ];
  };

  it('shows no History control, no message and no toast when the table cannot be read', async () => {
    seedNote();
    render(editor());
    const input = await ready();
    await waitFor(() => expect(input).toHaveValue('Folds To Pressure'));
    await waitFor(() =>
      expect(db().calls.some((call) => call.table === 'player_note_revisions')).toBe(true)
    );
    expect(screen.queryByTestId('note-history')).toBeNull();
    expect(screen.queryByText(/History/)).toBeNull();
    expect(mocks.toast.error).not.toHaveBeenCalled();
    expect(mocks.toast.info).not.toHaveBeenCalled();
    // Reported once, however many editors open in the session.
    expect(mocks.reportError).toHaveBeenCalledTimes(1);
    expect(mocks.reportError.mock.calls[0][1]).toBe('NoteHistory.read');
    cleanup();
    render(editor());
    await ready();
    await waitFor(() =>
      expect(db().calls.filter((call) => call.table === 'player_note_revisions').length).toBe(2)
    );
    expect(mocks.reportError).toHaveBeenCalledTimes(1);
    // The editor still saves.
    expect(screen.getByRole('button', { name: 'Save Note' })).toBeEnabled();
  });

  it('asks for this viewer and opponent only, newest first, twenty at most', async () => {
    withHistory();
    render(editor());
    await screen.findByTestId('note-history');
    const read = db().calls.find((call) => call.table === 'player_note_revisions')!;
    expect(read.columns).toBe('notes, tags, color_label, saved_at');
    expect(read.filters).toEqual(['user_id=eq.me', 'target_user_id=eq.villain']);
    expect(read.order).toEqual([['saved_at', { ascending: false }]]);
    expect(read.limit).toBe(20);
  });

  it('lists the earlier versions newest first, without repeating the stored one', async () => {
    withHistory();
    render(editor());
    const history = await screen.findByTestId('note-history');
    const toggle = within(history).getByRole('button', { name: 'Show History (2)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(history).queryByRole('list')).toBeNull();
    fireEvent.click(toggle);
    expect(within(history).getByRole('button', { name: 'Hide History' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    const items = within(history).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Folds To Three Bets');
    expect(within(items[0]).getByRole('img', { name: 'Color Orange' })).toBeTruthy();
    expect(items[1]).toHaveTextContent('Seems Tight So Far');
    expect(items[1]).toHaveTextContent('Tight');
    expect(history).not.toHaveTextContent('Not This Player');
    expect(history).not.toHaveTextContent('Not This Viewer');
  });

  it('Restore puts a past version into the draft and saves nothing until Save', async () => {
    withHistory();
    render(editor());
    const history = await screen.findByTestId('note-history');
    fireEvent.click(within(history).getByRole('button', { name: 'Show History (2)' }));
    fireEvent.click(
      within(history).getAllByRole('button', { name: /^Restore The Version Saved / })[1]
    );
    expect(field()).toHaveValue('Seems Tight So Far');
    expect(noteWrites()).toEqual([]);
    expect(db().tables.player_notes[0].notes).toBe('Folds To Pressure');
    expect(mocks.toast.info).toHaveBeenCalledWith(
      'Earlier Version Restored To Your Draft. Press Save Note To Keep It.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save Note' }));
    await waitFor(() => expect(db().tables.player_notes[0].notes).toBe('Seems Tight So Far'));
    // The tags and the colour the player has selected now are what is saved.
    expect(db().tables.player_notes[0]).toMatchObject({ tags: ['Tight'], color_label: 'red' });
  });

  it('shows no control for a player with no note, or with nothing earlier to show', async () => {
    db().missing.delete('player_note_revisions');
    render(editor());
    await ready();
    expect(screen.queryByTestId('note-history')).toBeNull();
    expect(db().calls.some((call) => call.table === 'player_note_revisions')).toBe(false);
    cleanup();
    seedNote();
    db().tables.player_note_revisions = [
      revision('Folds To Pressure', '2026-12-01T12:00:00.000Z', {
        tags: ['Tight'],
        color_label: 'red',
      }),
    ];
    render(editor());
    await waitFor(() => expect(field()).toHaveValue('Folds To Pressure'));
    await waitFor(() =>
      expect(db().calls.some((call) => call.table === 'player_note_revisions')).toBe(true)
    );
    expect(screen.queryByTestId('note-history')).toBeNull();
  });
});

describe('a selected key reads as selected', () => {
  const css = readFileSync(
    join(process.cwd(), 'src/components/gameplay/PlayerNotesPanel.module.css'),
    'utf8'
  );

  it('a selected tag carries aria-pressed, which is what the skin lights', async () => {
    seedNote();
    render(editor());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Tight' })).toHaveAttribute('aria-pressed', 'true')
    );
    expect(screen.getByRole('button', { name: 'Tight' }).className).toContain('selected');
    expect(screen.getByRole('button', { name: 'Loose' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Loose' }).className).not.toContain('selected');
  });

  it('the dialog states the lit cobalt fill itself, with the token values as fallbacks', () => {
    const selector =
      ":global(.sc.sc--sd.sc--sd) > :global(.sc__body) .word.word.selected[aria-pressed='true'] {";
    const start = css.indexOf(selector);
    expect(start).toBeGreaterThan(-1);
    const rule = css.slice(start, css.indexOf('}', start));
    expect(rule).toContain('border-image-source: var(--sd-active) !important;');
    expect(rule).toContain('var(--sd-cobalt-top, #087cfa)');
    expect(rule).toContain('var(--sd-cobalt-mid, #0044ac) 55%');
    expect(rule).toContain('var(--sd-cobalt-deep, #002b68)');
    expect(rule).toMatch(/\)\s*!important;/);
    // The fallbacks are the tokens' own values, so the two cannot drift apart.
    const tokens = readFileSync(join(process.cwd(), 'src/styles/design-tokens.css'), 'utf8');
    expect(tokens).toContain('--sd-cobalt-top: #087cfa;');
    expect(tokens).toContain('--sd-cobalt-mid: #0044ac;');
    expect(tokens).toContain('--sd-cobalt-deep: #002b68;');
  });

  it('the chrome-key dress of an unpressed word never claims a pressed one', () => {
    // A pressed toggle is dressed by the skin and the rule above, not by the
    // dark key meant for Edit, Delete and Close.
    expect(css).toContain(
      ':global(.sc.sc--sd.sc--sd) > :global(.sc__body) .word.word:not([aria-pressed]) {'
    );
    expect(css).not.toMatch(/:hover\s*[,{]/);
  });
});
