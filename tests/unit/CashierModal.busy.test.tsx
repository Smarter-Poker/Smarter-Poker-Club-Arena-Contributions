import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CashierModal } from '../../src/components/table/CashierModal';

const BASE_PROPS = {
  isOpen: true,
  currentStack: 100,
  accountBalance: 1000,
  maxBuyIn: 200,
  maxStack: 400,
};

describe('CashierModal busy and isProcessing dismiss guards', () => {
  it('blocks Escape, backdrop click, X button, and Close plate while parent isProcessing is true', () => {
    const onClose = vi.fn();
    const { container, rerender } = render(
      <CashierModal
        {...BASE_PROPS}
        isProcessing={true}
        onClose={onClose}
        onAddChips={vi.fn().mockResolvedValue(true)}
      />
    );

    // Escape must not dismiss while parent isProcessing is true.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    // Backdrop click must not dismiss while isProcessing is true.
    const overlay = container.querySelector('.cashier-overlay') as HTMLElement;
    fireEvent.click(overlay);
    expect(onClose).not.toHaveBeenCalled();

    // Close plate and corner X button must be disabled and not call onClose.
    const closePlate = screen.getByRole('button', { name: 'Close Cashier' });
    const cornerClose = screen.getByRole('button', { name: 'Close Purchase' });
    expect(closePlate).toBeDisabled();
    expect(cornerClose).toBeDisabled();
    fireEvent.click(closePlate);
    fireEvent.click(cornerClose);
    expect(onClose).not.toHaveBeenCalled();

    // Once isProcessing clears, Escape dismisses normally.
    rerender(
      <CashierModal
        {...BASE_PROPS}
        isProcessing={false}
        onClose={onClose}
        onAddChips={vi.fn().mockResolvedValue(true)}
      />
    );
    expect(screen.getByRole('button', { name: 'Close Cashier' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Close Purchase' })).toBeEnabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
