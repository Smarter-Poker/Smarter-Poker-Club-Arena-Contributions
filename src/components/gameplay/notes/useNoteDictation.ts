/**
 * VOICE TO TEXT FOR A NOTE (2026-12-03)
 *
 * Dictation through the browser's own speech recognition
 * (`window.SpeechRecognition`, or WebKit's prefixed one). Where the browser
 * has neither, `supported` is false and the editor renders no microphone key
 * at all: a key that can only fail is worse than no key.
 *
 * What it hands back is TEXT, one finished phrase at a time. It never touches
 * the draft itself and it never saves: the editor decides where the phrase
 * goes, and nothing reaches the database until the player presses Save.
 *
 * A refusal of the microphone, or any recognition error, is told to the
 * caller once per listening session, and listening stops. Stopping it
 * ourselves (the key, or the dialog closing) is not an error.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

interface RecognitionAlternative {
  transcript: string;
}
interface RecognitionResult {
  isFinal: boolean;
  0: RecognitionAlternative;
  length: number;
}
interface RecognitionEvent {
  resultIndex: number;
  results: ArrayLike<RecognitionResult>;
}
interface RecognitionErrorEvent {
  error?: string;
}
/** The part of the Web Speech API this hook uses. */
export interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: RecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
type RecognitionConstructor = new () => SpeechRecognitionLike;

/** The browser's recognition constructor, or null where it has none. */
export function speechRecognitionConstructor(): RecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const host = window as unknown as {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return host.SpeechRecognition || host.webkitSpeechRecognition || null;
}

export type DictationProblem = 'refused' | 'failed';

export interface NoteDictation {
  /** False where the browser has no speech recognition: render no key. */
  supported: boolean;
  listening: boolean;
  start: () => void;
  stop: () => void;
}

export function useNoteDictation(options: {
  /** One finished phrase, trimmed and never empty. */
  onText: (text: string) => void;
  /** Told once per listening session. */
  onProblem: (problem: DictationProblem) => void;
}): NoteDictation {
  // Read once: the constructor does not appear or vanish while a dialog is open.
  const [Recognition] = useState(speechRecognitionConstructor);
  const [listening, setListening] = useState(false);
  const activeRef = useRef<SpeechRecognitionLike | null>(null);
  const onTextRef = useRef(options.onText);
  const onProblemRef = useRef(options.onProblem);
  onTextRef.current = options.onText;
  onProblemRef.current = options.onProblem;

  const release = useCallback((recognition: SpeechRecognitionLike) => {
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
    if (activeRef.current === recognition) activeRef.current = null;
  }, []);

  /* Asks the browser to finish: the phrase being spoken still arrives, then
     `onend` lets go. The key reads as stopped at once. */
  const stop = useCallback(() => {
    const recognition = activeRef.current;
    if (!recognition) return;
    setListening(false);
    try {
      recognition.stop();
    } catch {
      release(recognition);
    }
  }, [release]);

  const start = useCallback(() => {
    if (!Recognition || activeRef.current) return;
    let told = false;
    const problem = (kind: DictationProblem, recognition: SpeechRecognitionLike) => {
      release(recognition);
      setListening(false);
      try {
        recognition.abort();
      } catch {
        /* already stopped */
      }
      if (told) return;
      told = true;
      onProblemRef.current(kind);
    };
    let recognition: SpeechRecognitionLike;
    try {
      recognition = new Recognition();
    } catch {
      onProblemRef.current('failed');
      return;
    }
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
    recognition.onresult = (event) => {
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (!result?.isFinal) continue;
        const text = (result[0]?.transcript ?? '').replace(/\s+/g, ' ').trim();
        if (text) onTextRef.current(text);
      }
    };
    recognition.onerror = (event) => {
      const code = event?.error ?? '';
      // Our own stop, or a pause with nothing said, is not a failure.
      if (code === 'aborted' || code === 'no-speech') return;
      problem(
        code === 'not-allowed' || code === 'service-not-allowed' ? 'refused' : 'failed',
        recognition
      );
    };
    recognition.onend = () => {
      release(recognition);
      setListening(false);
    };
    activeRef.current = recognition;
    try {
      recognition.start();
      setListening(true);
    } catch {
      problem('failed', recognition);
    }
  }, [Recognition, release]);

  // The dialog closing ends the session: the microphone is never left open.
  useEffect(
    () => () => {
      const recognition = activeRef.current;
      if (!recognition) return;
      release(recognition);
      try {
        recognition.abort();
      } catch {
        /* already stopped */
      }
    },
    [release]
  );

  return { supported: !!Recognition, listening, start, stop };
}

/**
 * Where a dictated phrase goes in a draft: at the caret (or the end when the
 * field has not been touched), with a space on either side where the text
 * would otherwise run together. It is always an insertion: nothing typed is
 * replaced, a selection included. The phrase is cut to the room left under
 * `max`; `text` is unchanged when there is no room at all.
 */
export function insertDictation(
  draft: string,
  phrase: string,
  caret: number | null,
  max: number
): { text: string; caret: number; fitted: boolean } {
  const at = caret === null ? draft.length : Math.max(0, Math.min(caret, draft.length));
  const before = draft.slice(0, at);
  const after = draft.slice(at);
  const lead = before !== '' && !/\s$/.test(before) ? ' ' : '';
  const trail = after !== '' && !/^\s/.test(after) ? ' ' : '';
  const room = max - draft.length - lead.length - trail.length;
  if (room <= 0) return { text: draft, caret: at, fitted: false };
  const piece = phrase.length > room ? phrase.slice(0, room).trimEnd() : phrase;
  if (!piece) return { text: draft, caret: at, fitted: false };
  const inserted = `${lead}${piece}${trail}`;
  return {
    text: `${before}${inserted}${after}`,
    caret: at + lead.length + piece.length,
    fitted: piece.length === phrase.length,
  };
}
