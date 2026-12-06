/**
 * TIME BANK STORE: NOTHING DISMISSES OR EDITS AN ORDER IN FLIGHT.
 *
 * Wave K: the overlay, "Not Now", the console close and Escape all closed the
 * sheet while `fn_purchase_time_banks_v2` was still settling, and the quantity
 * presets stayed live so the printed total could disagree with what the server
 * actually billed. Reopening also kept the last quantity (say 500) selected.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { TimeBankStoreModal } from '../../src/components/table/TimeBankStoreModal';

function deferred() {
  let resolve!: (v: boolean) => void;
  const promise = new Promise<boolean>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const base = {
  diamondCost: 5,
  banksRemaining: 2,
  diamondBalance: 100_000,
};

describe('TimeBankStoreModal', () => {
  it('closes on Escape, the overlay and Not Now while idle', () => {
    const onClose = vi.fn();
    const { container } = render(
      <TimeBankStoreModal open onClose={onClose} onPurchase={vi.fn()} {...base} />
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(container.querySelector('.tbs-overlay')!);
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: /not now/i }));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('cannot be closed or edited while a purchase is in flight', async () => {
    const onClose = vi.fn();
    const pending = deferred();
    const onPurchase = vi.fn(() => pending.promise);
    const { container } = render(
      <TimeBankStoreModal open onClose={onClose} onPurchase={onPurchase} {...base} />
    );

    fireEvent.click(screen.getByRole('button', { name: '10' }));
    fireEvent.click(screen.getByRole('button', { name: /^buy$/i }));
    expect(onPurchase).toHaveBeenCalledWith(10);

    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(container.querySelector('.tbs-overlay')!);
    const notNow = screen.getByRole('button', { name: /not now/i }) as HTMLButtonElement;
    expect(notNow.disabled).toBe(true);
    fireEvent.click(notNow);
    expect(onClose).not.toHaveBeenCalled();

    for (const n of ['1', '10', '25', '100', '500']) {
      expect((screen.getByRole('button', { name: n }) as HTMLButtonElement).disabled).toBe(true);
    }
    // A second Buy tap in the same moment does not place a second order.
    fireEvent.click(screen.getByRole('button', { name: /buying/i }));
    expect(onPurchase).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve(true);
      await pending.promise;
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('a failed purchase re-enables the sheet and stays open', async () => {
    const onClose = vi.fn();
    const onPurchase = vi.fn().mockRejectedValueOnce(new Error('rpc'));
    render(<TimeBankStoreModal open onClose={onClose} onPurchase={onPurchase} {...base} />);
    fireEvent.click(screen.getByRole('button', { name: /^buy$/i }));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: /not now/i }) as HTMLButtonElement).disabled).toBe(
        false
      )
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it('every opening starts back at one bank', () => {
    const props = { onClose: vi.fn(), onPurchase: vi.fn(), ...base };
    const { rerender } = render(<TimeBankStoreModal open {...props} />);
    fireEvent.click(screen.getByRole('button', { name: '500' }));
    expect(screen.getByRole('button', { name: '500' }).getAttribute('aria-pressed')).toBe('true');

    rerender(<TimeBankStoreModal open={false} {...props} />);
    rerender(<TimeBankStoreModal open {...props} />);
    expect(screen.getByRole('button', { name: '1' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: '500' }).getAttribute('aria-pressed')).toBe('false');
  });
});
