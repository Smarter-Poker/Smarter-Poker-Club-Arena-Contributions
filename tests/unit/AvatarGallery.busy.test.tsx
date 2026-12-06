import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  close: vi.fn(),
  changed: vi.fn(),
  setUserAvatar: vi.fn(),
  setCosmetics: vi.fn(),
  getCosmeticCatalog: vi.fn(),
  getCosmetics: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('../../src/components/common/Toast', () => ({ useToast: () => mocks.toast }));
vi.mock('../../src/services/SoundService', () => ({
  haptic: { light: vi.fn(), medium: vi.fn() },
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { emit: vi.fn(), subscribe: vi.fn(() => () => undefined) },
}));
vi.mock('../../src/services/AvatarService', () => ({
  avatarService: {
    getAvatarLibraryResult: vi.fn().mockResolvedValue({
      avatars: [
        {
          id: 'free-people-001',
          name: 'Club Captain',
          imageUrl: 'https://example.test/captain.png',
          thumbUrl: 'https://example.test/captain-thumb.png',
          category: 'free',
        },
      ],
      presetsFailed: false,
      customFailed: false,
    }),
    getCosmeticCatalog: mocks.getCosmeticCatalog,
    getCosmetics: mocks.getCosmetics,
    setUserAvatar: mocks.setUserAvatar,
    setCosmetics: mocks.setCosmetics,
    openAvatarSelector: vi.fn(),
  },
}));

import { AvatarGallery } from '../../src/components/customization/AvatarGallery';
import { ALL_COSMETICS } from '../../src/cosmetics/avatarCosmetics';
import { useUserStore } from '../../src/stores/useUserStore';

function renderGallery() {
  return render(
    <AvatarGallery
      isOpen
      onClose={mocks.close}
      userId="user-1"
      currentAvatarUrl="https://example.test/current.png"
      onAvatarChanged={mocks.changed}
    />
  );
}

describe('AvatarGallery busy-dismiss guards', () => {
  beforeEach(() => {
    localStorage.clear();
    useUserStore.setState({ user: { id: 'user-1' } as any });
    mocks.close.mockReset();
    mocks.changed.mockReset();
    mocks.setUserAvatar.mockReset();
    mocks.setCosmetics.mockReset();
    mocks.getCosmeticCatalog.mockResolvedValue({
      cosmetics: ALL_COSMETICS.map((cosmetic) => ({ ...cosmetic, isOwned: true })),
      ok: true,
    });
    mocks.getCosmetics.mockResolvedValue({ frame: null, aura: null, ok: true });
    mocks.toast.success.mockReset();
    mocks.toast.error.mockReset();
    document.body.style.overflow = '';
  });

  it('blocks Escape, backdrop click, X button, and Done while avatar save is in flight', async () => {
    let resolveSave!: (ok: boolean) => void;
    mocks.setUserAvatar.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSave = resolve;
        })
    );

    renderGallery();
    fireEvent.click(await screen.findByRole('button', { name: 'Club Captain' }));

    const closeBtn = screen.getByRole('button', { name: 'Close' });
    await waitFor(() => expect(closeBtn).toBeDisabled());

    fireEvent.keyDown(document, { key: 'Escape' });
    const overlay = document.querySelector('.avatar-gallery-overlay') as HTMLElement;
    fireEvent.click(overlay);
    fireEvent.click(closeBtn);
    expect(mocks.close).not.toHaveBeenCalled();

    resolveSave(true);
    await waitFor(() => expect(closeBtn).toBeEnabled());

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(mocks.close).toHaveBeenCalledTimes(1);
  });

  it('blocks Escape, backdrop click, and X button while cosmetic save is in flight', async () => {
    let resolveCosmetic!: (res: { ok: boolean }) => void;
    mocks.setCosmetics.mockImplementation(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
          resolveCosmetic = resolve;
        })
    );

    renderGallery();
    fireEvent.click(await screen.findByRole('tab', { name: 'Style (20)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Obsidian Frame, Owned' }));

    const closeBtn = screen.getByRole('button', { name: 'Close' });
    await waitFor(() => expect(closeBtn).toBeDisabled());

    fireEvent.keyDown(document, { key: 'Escape' });
    const overlay = document.querySelector('.avatar-gallery-overlay') as HTMLElement;
    fireEvent.click(overlay);
    fireEvent.click(closeBtn);
    expect(mocks.close).not.toHaveBeenCalled();

    resolveCosmetic({ ok: true });
    await waitFor(() => expect(closeBtn).toBeEnabled());

    fireEvent.click(closeBtn);
    expect(mocks.close).toHaveBeenCalledTimes(1);
  });
});
