/**
 * Phase 4 Stream 1: Club Arena Client Resilience & Ops Control Sheet
 *
 * Verifies:
 * 1. ErrorBoundary and RouteErrorBoundary suppress fallback UI (return null)
 *    when claimChunkErrorForBoundary reports 'recovering', report exhausted
 *    chunk loads, and delegate manual reload clicks to hardReload().
 * 2. LightningSessionSummaryHost in src/App.tsx uses lazyWithRetry.
 * 3. TableWebSocket skips reconnect scheduling when navigator.onLine === false
 *    and applies bounded jitter (50-300ms) on online wake, guarded against
 *    duplicate timers and cleared on disconnect().
 * 4. docs/COST-AND-CAPACITY-CONTROL-SHEET.md exists, has zero em dashes, and
 *    every cited repository path exists on disk.
 */
import React from 'react';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const claimChunkErrorForBoundaryMock = vi.fn();
const reportExhaustedChunkLoadMock = vi.fn();
const hardReloadMock = vi.fn(async () => undefined);

vi.mock('../../src/utils/lazyWithRetry', () => ({
  claimChunkErrorForBoundary: (...args: unknown[]) => claimChunkErrorForBoundaryMock(...args),
  reportExhaustedChunkLoad: (...args: unknown[]) => reportExhaustedChunkLoadMock(...args),
  hardReload: (...args: unknown[]) => hardReloadMock(...args),
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: vi.fn(),
}));

const getSessionMock = vi.fn().mockResolvedValue({ data: { session: null } });
const removeChannelMock = vi.fn().mockResolvedValue('ok');
const channelMock = vi.fn().mockReturnValue({
  on: vi.fn().mockReturnThis(),
  subscribe: vi.fn().mockImplementation((cb: (status: string) => void) => cb('TIMED_OUT')),
  track: vi.fn().mockResolvedValue(undefined),
  unsubscribe: vi.fn().mockResolvedValue(undefined),
  send: vi.fn().mockResolvedValue(undefined),
  presenceState: vi.fn().mockReturnValue({}),
});

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: { getSession: (...args: unknown[]) => getSessionMock(...args) },
    channel: (...args: unknown[]) => channelMock(...args),
    removeChannel: (...args: unknown[]) => removeChannelMock(...args),
    getChannels: vi.fn().mockReturnValue([]),
  },
}));

import ErrorBoundary from '../../src/components/common/ErrorBoundary';
import RouteErrorBoundary from '../../src/components/common/RouteErrorBoundary';
import { TableWebSocket } from '../../src/services/TableWebSocket';

const ROOT = join(__dirname, '..', '..');

function Thrower({ error }: { error: Error }): never {
  throw error;
}

describe('Phase 4 client resilience: ErrorBoundary & RouteErrorBoundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('ErrorBoundary returns null while chunkRecovering', () => {
    claimChunkErrorForBoundaryMock.mockReturnValue('recovering');

    const { container } = render(
      React.createElement(
        ErrorBoundary,
        null,
        React.createElement(Thrower, { error: new TypeError('Importing a module script failed.') })
      )
    );

    expect(claimChunkErrorForBoundaryMock).toHaveBeenCalledTimes(1);
    expect(container.innerHTML).toBe('');
  });

  it('ErrorBoundary reports exhausted chunk loads and delegates Reload Page click to hardReload()', () => {
    claimChunkErrorForBoundaryMock.mockReturnValue('exhausted');

    render(
      React.createElement(
        ErrorBoundary,
        null,
        React.createElement(Thrower, { error: new TypeError('Importing a module script failed.') })
      )
    );

    expect(reportExhaustedChunkLoadMock).toHaveBeenCalledWith(
      expect.any(TypeError),
      'ErrorBoundary'
    );
    const reloadButton = screen.getByRole('button', { name: /Reload Page/i });
    fireEvent.click(reloadButton);
    expect(hardReloadMock).toHaveBeenCalledTimes(1);
    expect(hardReloadMock).toHaveBeenCalledWith(undefined, { force: true });
  });

  it('RouteErrorBoundary returns null while chunkRecovering', () => {
    claimChunkErrorForBoundaryMock.mockReturnValue('recovering');

    const { container } = render(
      React.createElement(
        RouteErrorBoundary,
        null,
        React.createElement(Thrower, { error: new TypeError('Importing a module script failed.') })
      )
    );

    expect(claimChunkErrorForBoundaryMock).toHaveBeenCalledTimes(1);
    expect(container.innerHTML).toBe('');
  });

  it('RouteErrorBoundary reports exhausted chunk loads and delegates Reload Page click to hardReload()', () => {
    claimChunkErrorForBoundaryMock.mockReturnValue('exhausted');

    render(
      React.createElement(
        RouteErrorBoundary,
        null,
        React.createElement(Thrower, { error: new TypeError('Importing a module script failed.') })
      )
    );

    expect(reportExhaustedChunkLoadMock).toHaveBeenCalledWith(
      expect.any(TypeError),
      'RouteErrorBoundary'
    );
    const reloadButton = screen.getByRole('button', { name: /Reload Page/i });
    fireEvent.click(reloadButton);
    expect(hardReloadMock).toHaveBeenCalledTimes(1);
    expect(hardReloadMock).toHaveBeenCalledWith(undefined, { force: true });
  });
});

describe('Phase 4 client resilience: App lazyWithRetry coverage', () => {
  it('LightningSessionSummaryHost uses lazyWithRetry in src/App.tsx', () => {
    const appSrc = readFileSync(join(ROOT, 'src/App.tsx'), 'utf8');
    expect(appSrc).toMatch(/const\s+LightningSessionSummaryHost\s*=\s*lazyWithRetry\(/);
    expect(appSrc).not.toMatch(/\blazy\(/);
  });
});

describe('Phase 4 client resilience: TableWebSocket offline guard and wake jitter', () => {
  const originalOnLineDescriptor = Object.getOwnPropertyDescriptor(navigator, 'onLine');

  function setNavigatorOnLine(value: boolean): void {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => value,
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    setNavigatorOnLine(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalOnLineDescriptor) {
      Object.defineProperty(navigator, 'onLine', originalOnLineDescriptor);
    } else {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    }
    vi.restoreAllMocks();
  });

  it('skips scheduling reconnect timer when navigator.onLine === false', async () => {
    setNavigatorOnLine(false);
    const ws = new TableWebSocket('table-offline', 'user-1', 'Player1');

    // connect() sees null session and calls scheduleReconnect(); offline short-circuit must skip timer.
    await ws.connect();
    expect(getSessionMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(getSessionMock).toHaveBeenCalledTimes(1);

    await ws.disconnect();
  });

  it('applies bounded 50-300ms jitter on online wake and guards against duplicate timers', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5); // 50 + 0.5 * 250 = 175ms
    const ws = new TableWebSocket('table-jitter', 'user-1', 'Player1');

    // Fire duplicate online events back-to-back
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('online'));

    // Immediately after wake: must NOT have called connect() yet
    expect(getSessionMock).toHaveBeenCalledTimes(0);

    // At 49ms (below 50ms floor): still not called
    await vi.advanceTimersByTimeAsync(49);
    expect(getSessionMock).toHaveBeenCalledTimes(0);

    // At 175ms (within 50-300ms bound): called exactly once
    await vi.advanceTimersByTimeAsync(126);
    expect(getSessionMock).toHaveBeenCalledTimes(1);

    await ws.disconnect();
  });

  it('clears pending wake reconnect timer on disconnect()', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.8); // 250ms
    const ws = new TableWebSocket('table-cancel', 'user-1', 'Player1');

    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(50);
    expect(getSessionMock).toHaveBeenCalledTimes(0);

    await ws.disconnect();
    await vi.advanceTimersByTimeAsync(500);
    expect(getSessionMock).toHaveBeenCalledTimes(0);
  });
});

describe('Phase 4 ops control sheet: docs/COST-AND-CAPACITY-CONTROL-SHEET.md', () => {
  const docPath = 'docs/COST-AND-CAPACITY-CONTROL-SHEET.md';
  const fullDocPath = join(ROOT, docPath);

  it('exists and carries zero em dashes', () => {
    expect(existsSync(fullDocPath)).toBe(true);
    const content = readFileSync(fullDocPath, 'utf8');
    expect(content.includes('\u2014')).toBe(false);
  });

  it('cites only repository paths that exist on disk', () => {
    const content = readFileSync(fullDocPath, 'utf8');
    const pathRef = /`((?:\.github|server|scripts|docs|tests|supabase|src|infra)\/[^`\s]+)`/g;
    const cited: string[] = [];
    for (const m of content.matchAll(pathRef)) {
      const raw = m[1];
      if (/[*?<>]/.test(raw)) continue;
      cited.push(raw.replace(/:\d+(-\d+)?$/, '').replace(/[),.;]+$/, ''));
    }

    expect(cited.length).toBeGreaterThanOrEqual(10);
    for (const rel of cited) {
      const target = join(ROOT, rel);
      expect(existsSync(target), `${docPath} cites missing path: ${rel}`).toBe(true);
      if (rel.endsWith('/')) {
        expect(statSync(target).isDirectory()).toBe(true);
      }
    }
  });
});
