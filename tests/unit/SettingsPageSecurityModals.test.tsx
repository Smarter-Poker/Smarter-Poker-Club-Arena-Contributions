/**
 * SETTINGS SECURITY MODALS (Wave K, 2026-12-05)
 *
 * Four defects in the Security section, each pinned here against the real
 * SettingsPage with synthetic Supabase reads:
 *
 *  1. Cancelling 2FA setup left an unverified "Club Arena Authenticator"
 *     factor behind. Supabase refuses a second enroll under the same friendly
 *     name, so the player could never enable 2FA again. Enable now clears
 *     stale unverified Club Arena factors first, and Cancel discards the
 *     pending one.
 *  2. Escape closed the security dialogs even while a request was in flight,
 *     and closing left typed passwords / TOTP secrets in state.
 *  3. An invalid email address was a silent no-op.
 *  4. The confirm dialog unmounted before its async action ran, so the
 *     loading state it was handed was never visible.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  totp: [] as Array<{ id: string; status: string }>,
  all: [] as Array<{ id: string; status: string; factor_type: string; friendly_name?: string }>,
  listFactors: vi.fn(),
  enroll: vi.fn(),
  unenroll: vi.fn(),
  challenge: vi.fn(),
  verify: vi.fn(),
  updateUser: vi.fn(),
  confirmProps: null as null | Record<string, any>,
  tableSettings: {
    isSoundEnabled: true,
    soundVolume: 70,
    animationSpeed: 1,
    cardBack: 'classic_blue',
    fourColorDeck: false,
    showPotOdds: false,
    showTicker: true,
    confirmAllIn: true,
  },
  updateTableSettings: vi.fn(),
  settingsStoreState: {
    interfaceThemeScopeReady: true,
    interfaceThemeUserId: 'account-a' as string | null,
    themePreference: 'dark' as 'dark' | 'light' | 'auto',
    bindInterfaceThemeScope: vi.fn(),
    setTheme: vi.fn(),
  },
  authUser: { user: { id: 'account-a' } },
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => mocks.authUser,
}));
vi.mock('../../src/lib/authUtils', () => ({
  readLocalSession: () => ({ userId: 'account-a' }),
}));
vi.mock('../../src/hooks/useTableSettings', () => ({
  // Stable references: a fresh object per render re-fires the page's effects.
  useTableSettings: () => ({
    settings: mocks.tableSettings,
    updateSettings: mocks.updateTableSettings,
  }),
}));
vi.mock('../../src/stores/useSettingsStore', () => ({
  effectiveInterfaceTheme: (theme: string) => (theme === 'auto' ? 'dark' : theme),
  useSettingsStore: { getState: () => mocks.settingsStoreState },
}));
vi.mock('../../src/lib/persistAccountSettings', () => ({
  persistAccountSettings: vi.fn(async () => ({ ok: true })),
}));
vi.mock('../../src/lib/settingsPageCache', () => ({
  readSettingsPageCache: vi.fn(() => null),
  removeSettingsPageCache: vi.fn(),
  retireLegacyGlobalSettingsPageCache: vi.fn(),
  writeSettingsPageCache: vi.fn(() => true),
}));
vi.mock('../../src/lib/supabase', () => {
  const from = () => {
    const builder: Record<string, any> = {};
    builder.select = () => builder;
    builder.eq = () => builder;
    builder.maybeSingle = () => Promise.resolve({ data: null, error: null });
    builder.upsert = () => Promise.resolve({ data: null, error: null });
    return builder;
  };
  const user = { id: 'account-a', email: 'owner@kings.club' };
  return {
    getAuthUser: () => Promise.resolve({ data: { user } }),
    supabase: {
      from,
      auth: {
        getSession: () => Promise.resolve({ data: { session: { user } }, error: null }),
        getUser: () => Promise.resolve({ data: { user }, error: null }),
        updateUser: mocks.updateUser,
        mfa: {
          listFactors: mocks.listFactors,
          enroll: mocks.enroll,
          unenroll: mocks.unenroll,
          challenge: mocks.challenge,
          verify: mocks.verify,
        },
      },
    },
  };
});
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { emit: vi.fn(), subscribeDebounced: () => () => {} },
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => mocks.toast }));
vi.mock('../../src/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: vi.fn() }));
vi.mock('../../src/lib/pushClient', () => ({
  disablePush: vi.fn(),
  enablePush: vi.fn(),
  hasLocalSubscription: () => Promise.resolve(false),
  isIos: () => false,
  isIosStandalonePwa: () => false,
  isWebPushSupported: () => true,
  notificationPermission: () => 'default',
  sendTestPush: vi.fn(),
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/components/layouts/StandardContentLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock('../../src/components/common/ConfirmModal', () => ({
  default: (props: Record<string, any>) => {
    mocks.confirmProps = props;
    if (!props.isOpen) return null;
    return (
      <div role="alertdialog" aria-label={props.title} aria-busy={props.loading || undefined}>
        <button type="button" onClick={props.onCancel}>
          Cancel Confirm
        </button>
        <button type="button" onClick={props.onConfirm} disabled={props.loading}>
          {props.loading ? 'Working' : props.confirmText}
        </button>
      </div>
    );
  },
}));
vi.mock('../../src/components/table/ThemeSettingsModal', () => ({
  ThemeSettingsModal: () => null,
}));

import SettingsPage from '../../src/pages/SettingsPage';

async function flush() {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

async function mount() {
  const view = render(
    <MemoryRouter initialEntries={['/settings']}>
      <SettingsPage />
    </MemoryRouter>
  );
  await flush();
  return view;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

// Push notifications print an Enable key too; the 2FA one comes after it.
function enable2FAButton() {
  const keys = screen.getAllByRole('button', { name: 'Enable' });
  return keys[keys.length - 1];
}

function changeButtons() {
  return screen.getAllByRole('button', { name: 'Change' });
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  mocks.totp = [];
  mocks.all = [];
  mocks.confirmProps = null;
  mocks.listFactors.mockImplementation(() =>
    Promise.resolve({ data: { totp: mocks.totp, all: mocks.all }, error: null })
  );
  mocks.enroll.mockResolvedValue({
    data: { id: 'factor-new', totp: { secret: 'SECRETSECRET', qr_code: 'data:image/png;x' } },
    error: null,
  });
  mocks.unenroll.mockResolvedValue({ data: {}, error: null });
  mocks.updateUser.mockResolvedValue({ data: {}, error: null });
});

afterEach(() => cleanup());

describe('2FA setup never locks the player out', () => {
  it('clears a stale unverified Club Arena factor before enrolling', async () => {
    mocks.all = [
      {
        id: 'stale-1',
        status: 'unverified',
        factor_type: 'totp',
        friendly_name: 'Club Arena Authenticator',
      },
      // Not ours, and verified ones are never touched.
      { id: 'other-1', status: 'unverified', factor_type: 'totp', friendly_name: 'Other App' },
      {
        id: 'verified-1',
        status: 'verified',
        factor_type: 'totp',
        friendly_name: 'Club Arena Authenticator',
      },
    ];
    await mount();
    fireEvent.click(enable2FAButton());
    await flush();

    expect(mocks.unenroll).toHaveBeenCalledTimes(1);
    expect(mocks.unenroll).toHaveBeenCalledWith({ factorId: 'stale-1' });
    expect(mocks.enroll).toHaveBeenCalledWith({
      factorType: 'totp',
      friendlyName: 'Club Arena Authenticator',
    });
    // Stale cleanup happens strictly before the enroll.
    expect(mocks.unenroll.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.enroll.mock.invocationCallOrder[0]
    );
    const dialog = screen.getByRole('dialog', { name: 'Set Up Two-Factor Authentication' });
    const secret = dialog.querySelector('code') as HTMLElement;
    expect(secret.textContent).toBe('SECRETSECRET');
    // A long base32 secret wraps instead of overflowing the dialog.
    expect(secret.style.wordBreak).toBe('break-all');
  });

  it('Cancel discards the pending factor and the secret, so Enable works again', async () => {
    await mount();
    fireEvent.click(enable2FAButton());
    await flush();
    expect(screen.getByRole('dialog', { name: 'Set Up Two-Factor Authentication' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await flush();
    expect(screen.queryByRole('dialog', { name: 'Set Up Two-Factor Authentication' })).toBeNull();
    expect(mocks.unenroll).toHaveBeenCalledWith({ factorId: 'factor-new' });

    // Re-opening starts clean: a fresh enroll, no carried-over code.
    fireEvent.click(enable2FAButton());
    await flush();
    expect(mocks.enroll).toHaveBeenCalledTimes(2);
    const code = screen.getByRole('textbox', { name: 'Six-Digit Authenticator Code' });
    expect((code as HTMLInputElement).value).toBe('');
  });

  it('a failed stale-factor read is reported, not silently enrolled over', async () => {
    mocks.listFactors.mockResolvedValueOnce({ data: { totp: [], all: [] }, error: null });
    await mount();
    mocks.listFactors.mockResolvedValueOnce({ data: null, error: new Error('down') });
    fireEvent.click(enable2FAButton());
    await flush();
    expect(mocks.enroll).not.toHaveBeenCalled();
    expect(mocks.toast.error).toHaveBeenCalledWith('Failed to set up 2FA. Please try again.');
    expect(enable2FAButton()).not.toBeDisabled();
  });
});

describe('Escape and close never drop an in-flight request or keep secrets', () => {
  it('Escape is ignored while the email update is in flight', async () => {
    const pending = deferred<{ data: object; error: null }>();
    mocks.updateUser.mockReturnValueOnce(pending.promise);
    await mount();
    fireEvent.click(changeButtons()[0]);
    fireEvent.change(screen.getByLabelText('New Email Address'), {
      target: { value: 'new@kings.club' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Update Email' }));
    await flush();
    expect(screen.getByRole('button', { name: 'Updating...' })).toBeDisabled();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Change Email' })).toBeTruthy();

    await act(async () => pending.resolve({ data: {}, error: null }));
    await flush();
    expect(screen.queryByRole('dialog', { name: 'Change Email' })).toBeNull();
    expect(mocks.updateUser).toHaveBeenCalledWith({ email: 'new@kings.club' });
  });

  it('Escape closes an idle password dialog and clears the typed password', async () => {
    await mount();
    fireEvent.click(changeButtons()[1]);
    fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'Secret123' } });
    fireEvent.change(screen.getByLabelText('Confirm New Password'), {
      target: { value: 'Secret123' },
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Change Password' })).toBeNull();

    fireEvent.click(changeButtons()[1]);
    expect((screen.getByLabelText('New Password') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Confirm New Password') as HTMLInputElement).value).toBe('');
  });
});

describe('an invalid email address says so', () => {
  it('toasts instead of doing nothing', async () => {
    await mount();
    fireEvent.click(changeButtons()[0]);
    fireEvent.change(screen.getByLabelText('New Email Address'), {
      target: { value: 'not-an-email' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Update Email' }));
    await flush();
    expect(mocks.toast.error).toHaveBeenCalledWith('Please Enter A Valid Email Address');
    expect(mocks.updateUser).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Change Email' })).toBeTruthy();
  });
});

describe('the confirm dialog stays up with its spinner until the action settles', () => {
  it('disable-2fa keeps the dialog mounted and loading, then closes', async () => {
    mocks.totp = [{ id: 'verified-1', status: 'verified' }];
    const pending = deferred<{ data: object; error: null }>();
    mocks.unenroll.mockReturnValueOnce(pending.promise);
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Disable' }));
    expect(screen.getByRole('alertdialog')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await flush();
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.getAttribute('aria-busy')).toBe('true');
    expect(mocks.confirmProps?.loading).toBe(true);

    // Cancel is a no-op while the action is in flight.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Confirm' }));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    // A second confirm does not send a second unenroll.
    mocks.confirmProps?.onConfirm();
    expect(mocks.unenroll).toHaveBeenCalledTimes(1);

    await act(async () => pending.resolve({ data: {}, error: null }));
    await flush();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(mocks.unenroll).toHaveBeenCalledWith({ factorId: 'verified-1' });
    expect(mocks.toast.success).toHaveBeenCalledWith('Two-factor authentication disabled.');
  });
});
