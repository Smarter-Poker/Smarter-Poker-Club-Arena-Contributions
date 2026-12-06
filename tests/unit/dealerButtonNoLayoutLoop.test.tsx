/**
 * REGRESSION: DealerButton never triggers React error #185 (maximum update depth)
 * from synchronous useLayoutEffect setScalerSize loops (client_crash_log #3479,
 * 2026-12-05 02:20:54 America/Chicago).
 */
import React from 'react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { DealerButton } from '../../src/components/table/DealerButton';

const SEATS = [
  { x: 50, y: 100 },
  { x: 10, y: 75 },
  { x: 10, y: 25 },
  { x: 50, y: 6 },
  { x: 90, y: 25 },
  { x: 90, y: 75 },
];

describe('DealerButton layout-effect loop hardening (crash #3479 / React #185)', () => {
  let observeCalls = 0;
  let roCallback: ResizeObserverCallback | null = null;
  const origRO = globalThis.ResizeObserver;

  beforeEach(() => {
    observeCalls = 0;
    roCallback = null;
    globalThis.ResizeObserver = class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        roCallback = cb;
      }
      observe() {
        observeCalls += 1;
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    cleanup();
    globalThis.ResizeObserver = origRO;
    vi.restoreAllMocks();
  });

  it('skips ResizeObserver and synchronous useLayoutEffect setState when TablePage provides scalerSize', () => {
    const scalerSize = { w: 390, h: 644, railBets: true, portraitTags: true };
    const { rerender, container } = render(
      <DealerButton
        dealerVisualIndex={0}
        seatPositions={SEATS}
        isVisible={true}
        playSounds={false}
        scalerSize={scalerSize}
      />
    );
    expect(container.querySelector('.dealer-button')).not.toBeNull();
    expect(observeCalls).toBe(0);

    // 60 rapid visibility & seat flips must never attach a ResizeObserver or throw #185.
    for (let i = 0; i < 60; i++) {
      rerender(
        <DealerButton
          dealerVisualIndex={i % SEATS.length}
          seatPositions={SEATS}
          isVisible={i % 2 === 0}
          playSounds={false}
          scalerSize={scalerSize}
        />
      );
    }
    expect(observeCalls).toBe(0);
  });

  it('fallback measurement deduplicates via ref and never loops on burst ResizeObserver callbacks', () => {
    const host = document.createElement('div');
    Object.defineProperty(host, 'offsetWidth', { value: 605, configurable: true });
    Object.defineProperty(host, 'offsetHeight', { value: 1000, configurable: true });
    document.body.appendChild(host);

    const origOffsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent');
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
      get: () => host,
      configurable: true,
    });

    try {
      const { container } = render(
        <DealerButton
          dealerVisualIndex={1}
          seatPositions={SEATS}
          isVisible={true}
          playSounds={false}
        />
      );
      expect(container.querySelector('.dealer-button')).not.toBeNull();
      expect(observeCalls).toBe(1);
      expect(roCallback).not.toBeNull();

      // Burst 100 ResizeObserver callbacks synchronously; rAF coalescing + ref dedupe prevents #185.
      for (let i = 0; i < 100; i++) {
        roCallback!([], {} as ResizeObserver);
      }
      expect(container.querySelector('.dealer-button')).not.toBeNull();
    } finally {
      if (origOffsetParent) {
        Object.defineProperty(HTMLElement.prototype, 'offsetParent', origOffsetParent);
      }
      host.remove();
    }
  });
});
