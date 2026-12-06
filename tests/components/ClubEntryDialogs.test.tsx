import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../src/components/common/Toast';
import CreateClubModal from '../../src/components/modals/CreateClubModal';
import FindPlayerModal from '../../src/components/modals/FindPlayerModal';
import JoinClubModal from '../../src/components/modals/JoinClubModal';
import { ClubJoinService } from '../../src/services/ClubJoinService';

function surface(node: React.ReactNode) {
  return render(
    <MemoryRouter>
      <ToastProvider>{node}</ToastProvider>
    </MemoryRouter>
  );
}

describe('Club Entry dialog runtime surfaces', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it('mounts and closes Create Club through its semantic control', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    surface(<CreateClubModal isOpen onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: 'Create A Club' })).toBeVisible();
    /* Two controls are named Close since 2026-09-23: the console's corner X
       and the foot plate. Either is the semantic control; this clicks the X. */
    await user.click(screen.getAllByRole('button', { name: 'Close' })[0]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('mounts Find Player, explains its access boundary, and closes on Escape', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    surface(<FindPlayerModal isOpen onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: 'Find A Player' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Access Rules' }));
    expect(screen.getByLabelText('Player Search Access Rules')).toBeVisible();
    await user.keyboard('{Escape}');
    expect(screen.queryByLabelText('Player Search Access Rules')).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('mounts Join Club with its import paths and closes on Escape', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    surface(<JoinClubModal isOpen onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: 'Join A Club' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Paste Invitation' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Scan QR Image' })).toBeVisible();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('blocks Join Club Escape, backdrop, header X, Close plate, and double-submit while joining', async () => {
    vi.spyOn(ClubJoinService, 'resumePending').mockResolvedValue(null);
    vi.spyOn(ClubJoinService, 'preview').mockResolvedValue({
      found: true,
      id: 'club-123',
      club_id: 48291,
      name: 'Royal Club',
      description: 'VIP club',
      member_count: 10,
      requires_approval: false,
      membership_status: null,
    });
    let resolveJoin!: (val: { success: boolean; error?: string }) => void;
    const joinSpy = vi.spyOn(ClubJoinService, 'join').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveJoin = resolve;
        })
    );

    const onClose = vi.fn();
    const { container } = surface(<JoinClubModal isOpen onClose={onClose} initialCode="48291" />);

    const confirmBtn = await screen.findByRole('button', { name: /Confirm Join Royal Club/i });
    fireEvent.click(confirmBtn);
    fireEvent.click(confirmBtn);
    expect(joinSpy).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(document.querySelector('[data-testid="sc-close"]')).toBeNull();
      expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    });

    // Escape, backdrop, and Close plate must all be blocked while joining (header X is hidden).
    fireEvent.keyDown(document, { key: 'Escape' });
    const overlay = container.firstElementChild as HTMLElement;
    fireEvent.click(overlay);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).not.toHaveBeenCalled();

    resolveJoin({ success: false, error: 'Club full' });
    await waitFor(() => {
      expect(document.querySelector('[data-testid="sc-close"]')).not.toBeNull();
      for (const closeBtn of screen.getAllByRole('button', { name: 'Close' })) {
        expect(closeBtn).toBeEnabled();
      }
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes ImageBitmap in finally when QR detection fails and blocks dismiss while scanning', async () => {
    vi.spyOn(ClubJoinService, 'resumePending').mockResolvedValue(null);
    const closeBitmap = vi.fn();
    const originalCreateImageBitmap = globalThis.createImageBitmap;
    const originalBarcodeDetector = (window as unknown as { BarcodeDetector?: unknown })
      .BarcodeDetector;

    let rejectDetect!: (err: Error) => void;
    globalThis.createImageBitmap = vi.fn().mockResolvedValue({
      close: closeBitmap,
    } as unknown as ImageBitmap);
    (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector = class {
      detect() {
        return new Promise((_resolve, reject) => {
          rejectDetect = reject;
        });
      }
    };

    try {
      const onClose = vi.fn();
      const { container } = surface(<JoinClubModal isOpen onClose={onClose} />);
      const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
      const file = new File(['qr-bytes'], 'invite.png', { type: 'image/png' });

      fireEvent.change(fileInput, { target: { files: [file] } });

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Scanning' })).toBeDisabled();
      });
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onClose).not.toHaveBeenCalled();

      rejectDetect(new Error('decode failed'));
      await waitFor(() => {
        expect(closeBitmap).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('button', { name: 'Scan QR Image' })).toBeEnabled();
      });
    } finally {
      globalThis.createImageBitmap = originalCreateImageBitmap;
      (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector =
        originalBarcodeDetector;
    }
  });
});
