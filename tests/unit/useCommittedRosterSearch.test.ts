/** The roster's search as its own unit (2026-12-01). */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  ROSTER_SEARCH_DEBOUNCE_MS,
  useCommittedRosterSearch,
} from '../../src/hooks/useCommittedRosterSearch';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const view = (search: string, hydrated: string | null = '') =>
  renderHook(({ q, h }) => useCommittedRosterSearch(q, h), {
    initialProps: { q: search, h: hydrated },
  });

it('commits typing once it pauses, and settles until then', () => {
  const { result, rerender } = view('');
  rerender({ q: 'Kin', h: '' });
  expect(result.current.debouncedSearch).toBe('');
  expect(result.current.settlingRef.current).toBe(true);
  act(() => {
    vi.advanceTimersByTime(ROSTER_SEARCH_DEBOUNCE_MS);
  });
  expect(result.current.debouncedSearch).toBe('Kin');
  expect(result.current.settlingRef.current).toBe(false);
});

it('commits a restored search at once', () => {
  const { result } = view('KingFish', 'KingFish');
  expect(result.current.debouncedSearch).toBe('KingFish');
  expect(result.current.settlingRef.current).toBe(false);
});

it('asks the server the trimmed, bounded form', () => {
  const { result } = view('  King ', '  King ');
  expect(result.current.querySearch).toBe('King');
  const long = view('x'.repeat(200), 'x'.repeat(200));
  expect(long.result.current.querySearch).toHaveLength(120);
});

it('undoing typing inside the debounce is settled on the committed search', () => {
  const { result, rerender } = view('');
  rerender({ q: 'x', h: '' });
  expect(result.current.settlingRef.current).toBe(true);
  rerender({ q: '', h: '' });
  expect(result.current.settlingRef.current).toBe(false);
  expect(result.current.debouncedSearch).toBe('');
});
