import { describe, expect, it } from 'vitest';
import {
  INITIAL_SLOW_CONNECTION_STATE,
  SLOW_CONNECTION_MESSAGE,
  SLOW_CONNECTION_MIN_GAP_MS,
  STILL_HERE_MESSAGE,
  noteHeroTapped,
  noteHeroTimeout,
  stepSlowConnection,
} from '../../src/lib/tablePresenceNotices';

describe('slow-connection warning (2026-12-06)', () => {
  it('warns once when frames turn late, and not again while they stay late', () => {
    let s = INITIAL_SLOW_CONNECTION_STATE;
    let r = stepSlowConnection(s, 400, 0);
    expect(r.warn).toBe(false);
    r = stepSlowConnection(r.state, 3_000, 1_000);
    expect(r.warn).toBe(true);
    s = r.state;
    r = stepSlowConnection(s, 7_000, 2_000);
    expect(r.warn).toBe(false);
  });

  it('a link hovering between the two thresholds does not flap', () => {
    let r = stepSlowConnection(INITIAL_SLOW_CONNECTION_STATE, 2_000, 0);
    expect(r.warn).toBe(true);
    r = stepSlowConnection(r.state, 1_000, 1_000);
    expect(r.state.slow).toBe(true);
    r = stepSlowConnection(r.state, 1_600, 2_000);
    expect(r.warn).toBe(false);
  });

  it('a recovered then slow link warns again only after the spacing', () => {
    let r = stepSlowConnection(INITIAL_SLOW_CONNECTION_STATE, 2_000, 0);
    r = stepSlowConnection(r.state, 100, 1_000);
    r = stepSlowConnection(r.state, 2_000, 2_000);
    expect(r.warn).toBe(false);
    r = stepSlowConnection(r.state, 100, 3_000);
    r = stepSlowConnection(r.state, 2_000, SLOW_CONNECTION_MIN_GAP_MS + 1);
    expect(r.warn).toBe(true);
  });
});

describe('are-you-still-here (2026-12-06)', () => {
  it('warns on the first timeout, the last turn before the engine sits the player out', () => {
    const a = noteHeroTimeout(0);
    expect(a.warn).toBe(true);
    // The second sits them out; the sitting-out bar takes over from here.
    expect(noteHeroTimeout(a.streak).warn).toBe(false);
  });

  it('any tap starts the streak again, so the next timeout warns again', () => {
    const a = noteHeroTimeout(noteHeroTimeout(0).streak);
    expect(a.streak).toBe(2);
    expect(noteHeroTimeout(noteHeroTapped()).warn).toBe(true);
  });
});

describe('the words obey the popup rule (CLAUDE.md 5.7)', () => {
  for (const msg of [SLOW_CONNECTION_MESSAGE, STILL_HERE_MESSAGE]) {
    it(msg, () => {
      expect(msg).not.toContain('—');
      for (const word of msg.split(/\s+/)) {
        const first = word.replace(/^[^A-Za-z]+/, '').charAt(0);
        if (first) expect(first).toBe(first.toUpperCase());
      }
    });
  }
});
