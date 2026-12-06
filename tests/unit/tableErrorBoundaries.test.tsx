/**
 * SCOPED TABLE SUB-PANEL ERROR BOUNDARY TESTS (Wave M)
 *
 * Proves that a render failure in an isolated live-table sub-panel (HUD, chat,
 * hand replayer/overlays) renders compact recovery UI without crashing sibling
 * poker table content, supports one-tap retry recovery, and verifies live table
 * fallback surfaces offer both Reload and Return To Lobby controls.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TableErrorBoundary } from '../../src/components/common/TableErrorBoundary';

const ROOT = join(__dirname, '..', '..');

function ThrowingPanel({ shouldThrow, label }: { shouldThrow: boolean; label: string }) {
  if (shouldThrow) {
    throw new Error(`${label} render failure`);
  }
  return <div data-testid={`panel-ok-${label}`}>{label} Live</div>;
}

describe('TableErrorBoundary sub-panel isolation', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it('isolates a throwing TableChat sub-panel without crashing sibling live table content', () => {
    const onFold = vi.fn();

    render(
      <div>
        <main data-testid="live-poker-felt">
          <button type="button" onClick={onFold}>
            Fold
          </button>
        </main>
        <TableErrorBoundary componentName="TableChat" subPanel>
          <ThrowingPanel shouldThrow={true} label="TableChat" />
        </TableErrorBoundary>
      </div>
    );

    // Sibling live table felt and action button remain intact and interactive
    expect(screen.getByTestId('live-poker-felt')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fold' }));
    expect(onFold).toHaveBeenCalledTimes(1);

    // Sub-panel fallback renders compact recovery UI
    const fallback = screen.getByTestId('table-subpanel-fallback-TableChat');
    expect(fallback.textContent).toContain('TableChat Unavailable');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('recovers the sub-panel when Retry is clicked after the fault clears', () => {
    let broken = true;
    function FlakyHud() {
      if (broken) throw new Error('HUD exploded');
      return <div data-testid="hud-recovered">HUD Active</div>;
    }

    render(
      <div>
        <div data-testid="live-hand-pot">Pot: 250</div>
        <TableErrorBoundary componentName="TableHUD" subPanel>
          <FlakyHud />
        </TableErrorBoundary>
      </div>
    );

    expect(screen.getByTestId('live-hand-pot')).toBeTruthy();
    expect(screen.getByTestId('table-subpanel-fallback-TableHUD')).toBeTruthy();

    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(screen.getByTestId('hud-recovered')).toBeTruthy();
    expect(screen.queryByTestId('table-subpanel-fallback-TableHUD')).toBeNull();
  });

  it('supports render-prop fallback with Reload and Return To Lobby recovery actions', () => {
    const onReturnToLobby = vi.fn();

    render(
      <TableErrorBoundary
        componentName="TablePage"
        fallback={({ retry }) => (
          <div role="alert">
            <button type="button" onClick={retry}>
              Reload
            </button>
            <button type="button" onClick={onReturnToLobby}>
              Return To Lobby
            </button>
          </div>
        )}
      >
        <ThrowingPanel shouldThrow={true} label="TablePage" />
      </TableErrorBoundary>
    );

    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Return To Lobby' }));
    expect(onReturnToLobby).toHaveBeenCalledTimes(1);
  });

  it('wires scoped sub-panel boundaries in TablePage, TableModalsLayer, and table recovery fallbacks', () => {
    const tablePage = readFileSync(join(ROOT, 'src/pages/TablePage.tsx'), 'utf8');
    const cashClusterHud = readFileSync(
      join(ROOT, 'src/components/table/CashClusterHUD.tsx'),
      'utf8'
    );
    const modalsLayer = readFileSync(
      join(ROOT, 'src/components/table/TableModalsLayer.tsx'),
      'utf8'
    );
    const multiTable = readFileSync(join(ROOT, 'src/pages/MultiTablePage.tsx'), 'utf8');
    const persistentLayer = readFileSync(
      join(ROOT, 'src/components/table/PersistentTableLayer.tsx'),
      'utf8'
    );

    expect(tablePage).toContain('<TableErrorBoundary componentName="TableHUD" subPanel>');
    expect(cashClusterHud).toContain(
      '<TableErrorBoundary componentName="CashClusterHUD" subPanel>'
    );
    expect(tablePage).toContain('<TableErrorBoundary componentName="TournamentHUD" subPanel>');
    expect(tablePage).toContain('<TableErrorBoundary componentName="TableChat" subPanel>');
    expect(tablePage).toContain('<TableErrorBoundary componentName="HandDetailModal" subPanel>');

    expect(modalsLayer).toContain('<TableErrorBoundary componentName="HandReplay" subPanel>');
    expect(modalsLayer).toContain('<TableErrorBoundary componentName="HandHistoryPanel" subPanel>');
    expect(modalsLayer).toContain(
      '<TableErrorBoundary componentName="PlayerNotesDialog" subPanel>'
    );
    expect(modalsLayer).toContain('<TableErrorBoundary componentName="ShareHand" subPanel>');

    expect(multiTable).toContain("label: 'Return To Lobby'");
    expect(multiTable).toContain("label: 'Reload'");
    expect(persistentLayer).toContain('Return To Lobby');
    expect(persistentLayer).toContain('Reload');
  });
});
