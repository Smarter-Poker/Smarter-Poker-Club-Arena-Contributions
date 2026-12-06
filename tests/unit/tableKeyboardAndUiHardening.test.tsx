import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useTableKeyboard } from '../../src/hooks/useTableKeyboard';

const ROOT = resolve(__dirname, '../..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('useTableKeyboard modifier, repeat, and modal safety on non-Lightning tables', () => {
  it('never fires fold/call/raise/all-in/mute on browser modifier chords or key repeat', () => {
    const onFold = vi.fn();
    const onCallCheck = vi.fn();
    const onRaise = vi.fn();
    const onAllIn = vi.fn();
    const onToggleSound = vi.fn();

    renderHook(() =>
      useTableKeyboard({
        isActive: true,
        isHeroTurn: true,
        isSpectator: false,
        isModalOpen: false,
        isSizingOpen: false,
        onFold,
        onCallCheck,
        onRaise,
        onAllIn,
        onToggleSound,
      })
    );

    const dispatch = (key: string, init: KeyboardEventInit) =>
      window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true, ...init }));

    // Cmd/Ctrl browser shortcuts must NOT act on the real-money hand
    dispatch('f', { metaKey: true });
    dispatch('f', { ctrlKey: true });
    dispatch('q', { metaKey: true });
    dispatch('c', { metaKey: true });
    dispatch('c', { ctrlKey: true });
    dispatch('w', { metaKey: true });
    dispatch('r', { metaKey: true });
    dispatch('r', { ctrlKey: true });
    dispatch('a', { metaKey: true });
    dispatch('a', { ctrlKey: true });
    dispatch('m', { metaKey: true });
    dispatch('f', { altKey: true });
    dispatch('a', { repeat: true });

    expect(onFold).not.toHaveBeenCalled();
    expect(onCallCheck).not.toHaveBeenCalled();
    expect(onRaise).not.toHaveBeenCalled();
    expect(onAllIn).not.toHaveBeenCalled();
    expect(onToggleSound).not.toHaveBeenCalled();

    // Plain unmodified single keypresses still work when it is hero's turn
    dispatch('f', {});
    dispatch('c', {});
    dispatch('r', {});
    dispatch('a', {});
    dispatch('m', {});
    expect(onFold).toHaveBeenCalledTimes(1);
    expect(onCallCheck).toHaveBeenCalledTimes(1);
    expect(onRaise).toHaveBeenCalledTimes(1);
    expect(onAllIn).toHaveBeenCalledTimes(1);
    expect(onToggleSound).toHaveBeenCalledTimes(1);
  });

  it('stands down on non-Lightning tables whenever any [aria-modal="true"] or open <dialog> is in DOM', () => {
    const onFold = vi.fn();
    const onCallCheck = vi.fn();

    renderHook(() =>
      useTableKeyboard({
        isActive: true,
        isHeroTurn: true,
        isSpectator: false,
        isModalOpen: false,
        isSizingOpen: false,
        onFold,
        onCallCheck,
      })
    );

    const modal = document.createElement('div');
    modal.setAttribute('aria-modal', 'true');
    document.body.appendChild(modal);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', cancelable: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', cancelable: true }));
    expect(onFold).not.toHaveBeenCalled();
    expect(onCallCheck).not.toHaveBeenCalled();
  });
});

describe('Track 5 dialog, offline-session, timer, and UI polish hardening contracts', () => {
  it('PrivateGameInviteModal blocks native dismiss while busy and restores top-layer dialog on unexpected close', () => {
    const src = read('src/components/table/PrivateGameInviteModal.tsx');
    expect(src).toContain("closedby: busy ? 'none' : 'any'");
    expect(src).toContain("dialog.addEventListener('cancel', handleCancel)");
    expect(src).toContain('if (busyRef.current) e.preventDefault()');
  });

  it('SessionStatsService re-queues sessions when Supabase insert promises reject', () => {
    const src = read('src/services/SessionStatsService.ts');
    const catches =
      src.match(/\.catch\(\(err\) => \{\s*reportError\(err,[\s\S]*?this\.queueOfflineSession\(/g) ??
      [];
    expect(catches.length).toBeGreaterThanOrEqual(2);
  });

  it('defines --accent-cyan in design-system.css with fallback in PositionWinRates.css', () => {
    expect(read('src/styles/design-system.css')).toContain('--accent-cyan:');
    expect(read('src/components/stats/PositionWinRates.css')).toContain(
      'var(--accent-cyan, #00d4ff)'
    );
  });

  it('UnionDetailPage never renders epoch date for null start_time and AnalyticsDashboard uses real useRef cleanup', () => {
    const unionSrc = read('src/pages/UnionDetailPage.tsx');
    expect(unionSrc).toContain('Starts When Full');
    const analyticsSrc = read('src/pages/admin/AnalyticsDashboard.tsx');
    expect(analyticsSrc).toContain('useRef<ReturnType<typeof setTimeout> | null>(null)');
    expect(analyticsSrc).not.toContain('const cleanupRef = { timer:');
  });
});
