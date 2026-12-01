import { describe, expect, it } from 'vitest';
import { hasLiveTables, holdLiveTables } from '../../src/lib/liveTableHold';
import {
  hasUnsavedWork,
  holdInAppNavigation,
  holdUnsavedWork,
  mayLeaveCurrentPage,
} from '../../src/lib/navigationGuard';

describe('liveTableHold', () => {
  it('is held while any hold is open and each release frees only its own hold', () => {
    expect(hasLiveTables()).toBe(false);
    const a = holdLiveTables();
    const b = holdLiveTables();
    expect(hasLiveTables()).toBe(true);
    a();
    expect(hasLiveTables()).toBe(true);
    a();
    expect(hasLiveTables()).toBe(true);
    b();
    expect(hasLiveTables()).toBe(false);
  });
});

describe('navigationGuard unsaved work', () => {
  it('answers without prompting and releases per hold', () => {
    expect(hasUnsavedWork()).toBe(false);
    const a = holdUnsavedWork();
    const b = holdUnsavedWork();
    expect(hasUnsavedWork()).toBe(true);
    b();
    b();
    expect(hasUnsavedWork()).toBe(true);
    a();
    expect(hasUnsavedWork()).toBe(false);
  });

  it('a page holding the in-app navigation door holds unsaved work, and is not asked', () => {
    let asked = 0;
    const release = holdInAppNavigation(() => {
      asked += 1;
      return false;
    });
    expect(hasUnsavedWork()).toBe(true);
    expect(asked).toBe(0);
    expect(mayLeaveCurrentPage()).toBe(false);
    expect(asked).toBe(1);
    release();
    expect(hasUnsavedWork()).toBe(false);
    expect(mayLeaveCurrentPage()).toBe(true);
  });
});
