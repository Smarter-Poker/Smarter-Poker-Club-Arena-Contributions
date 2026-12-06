import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TableSettingsPanel } from '../../src/components/table/TableSettingsPanel';
import { DEFAULT_USER_TABLE_SETTINGS } from '../../src/hooks/useUserTableSettings';

describe('TableSettingsPanel background refresh', () => {
  it('keeps cached controls usable while the canonical row is loading', async () => {
    const onToggle = vi.fn();
    render(
      <TableSettingsPanel
        settings={DEFAULT_USER_TABLE_SETTINGS}
        loading
        onToggle={onToggle}
        mode="inline"
      />
    );

    expect(screen.getByText('Refreshing Settings In Background...')).toBeInTheDocument();
    const showStack = screen.getByRole('switch', { name: 'Show Stack In Big Blinds' });
    await waitFor(() => expect(showStack).toBeVisible());
    fireEvent.click(showStack);
    expect(onToggle).toHaveBeenCalledWith('show_stack_in_bb');
  });

  it('inline mode is not a dialog and ignores Escape (its host owns it)', () => {
    const onClose = vi.fn();
    const { container } = render(
      <TableSettingsPanel
        settings={DEFAULT_USER_TABLE_SETTINGS}
        loading={false}
        onToggle={vi.fn()}
        mode="inline"
        onClose={onClose}
      />
    );
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('TableSettingsPanel overlay', () => {
  it('is a modal dialog named by its title, closes on Escape, and keeps its Close button', () => {
    const onClose = vi.fn();
    render(
      <TableSettingsPanel
        settings={DEFAULT_USER_TABLE_SETTINGS}
        loading={false}
        onToggle={vi.fn()}
        mode="overlay"
        onClose={onClose}
      />
    );
    const dialog = screen.getByRole('dialog', { name: 'Table Settings' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBe('table-settings-title');
    expect(document.getElementById('table-settings-title')).not.toBeNull();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    const close = screen.getByRole('button', { name: 'Close Settings' });
    expect(close.classList.contains('tsp-close')).toBe(true);
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
