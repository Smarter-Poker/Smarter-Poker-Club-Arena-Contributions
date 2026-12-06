/**
 * DailyBonusSheet - every tile is claimed by hand, the sheet shows only what
 * the server says, and it is the spade console, not the shark's plaques.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getStatus: vi.fn(),
  claim: vi.fn(),
  claimAll: vi.fn(),
  markShown: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('../../src/components/common/Toast', () => ({ useToast: () => mocks.toast }));
vi.mock('../../src/services/HapticService', () => ({ triggerHaptic: () => true }));
vi.mock('../../src/utils/playPremiumSfx', () => ({ playPremiumSfx: () => undefined }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: () => undefined }));
vi.mock('../../src/components/table/ThrowableImage', () => ({
  ThrowableImage: ({ throwableId }: { throwableId: string }) => (
    <img alt="" data-testid="throwable-render" data-id={throwableId} />
  ),
}));
vi.mock('../../src/services/DailyBonusService', async () => {
  const actual = await vi.importActual<typeof import('../../src/services/DailyBonusService')>(
    '../../src/services/DailyBonusService'
  );
  return {
    ...actual,
    dailyBonusService: {
      getStatus: mocks.getStatus,
      claim: mocks.claim,
      claimAll: mocks.claimAll,
      markShown: mocks.markShown,
      requestIdFor: () => 'req',
    },
  };
});

import { applyClaim } from '../../src/components/daily-bonus/useDailyBonus';
import DailyBonusSheet, {
  granted,
  shouldAutoCloseAfterClaim,
  weekDayDisplay,
} from '../../src/components/daily-bonus/DailyBonusSheet';

const tile = (over: Record<string, unknown>) => ({
  slot: 1,
  kind: 'diamonds',
  label: 'Diamonds',
  vip_only: false,
  quantity: 0,
  base_diamonds: 5,
  diamonds: 5,
  claimed: false,
  claimed_at: null,
  granted: null,
  locked: false,
  capped: false,
  ...over,
});

const status = {
  eligible: true,
  today: '2026-09-08',
  reset_at: '2026-09-09T05:00:00+00:00',
  seconds_to_reset: 5025,
  streak: 2,
  cycle_day: 2,
  streak_day: null,
  multiplier: 1,
  is_vip: false,
  claimed_today: false,
  shown_today: false,
  unclaimed: 2,
  tiles: [
    tile({ slot: 1 }),
    tile({
      slot: 2,
      kind: 'rabbit_hunts',
      label: 'Rabbit Hunt',
      quantity: 1,
      base_diamonds: 0,
      diamonds: 0,
    }),
    tile({
      slot: 5,
      label: 'VIP Bonus',
      vip_only: true,
      base_diamonds: 10,
      diamonds: 10,
      locked: true,
    }),
  ],
  week: [1, 2, 3, 4, 5, 6, 7].map((day) => ({
    day,
    streak: day,
    diamonds: day * 7,
    extras: null,
    state: day < 2 ? 'done' : day === 2 ? 'today' : 'upcoming',
  })),
  tomorrow: [{ kind: 'diamonds', label: 'Diamonds', vip_only: false, quantity: 0, diamonds: 10 }],
  caps: {
    daily_cap: 110,
    daily_used: 0,
    daily_remaining: 110,
    monthly_cap: 3300,
    monthly_used: 0,
    monthly_remaining: 3300,
    bonus_monthly_cap: 3750,
    bonus_monthly_used: 0,
    bonus_monthly_remaining: 3750,
    frozen: false,
  },
  cents_per_diamond: 1,
  shield: { held: 0, expires_at: null },
  boost: { active: false },
  streak_protected: false,
};

const phase3Tiles = [
  tile({ slot: 1 }),
  tile({ slot: 2, kind: 'mystery', label: 'Mystery Tile', base_diamonds: 0, diamonds: 0 }),
  tile({
    slot: 3,
    kind: 'shield',
    label: 'Streak Shield',
    quantity: 1,
    base_diamonds: 0,
    diamonds: 0,
  }),
  tile({
    slot: 4,
    kind: 'boost',
    label: 'Mission Boost',
    quantity: 24,
    base_diamonds: 0,
    diamonds: 0,
  }),
];

/** The copy of one note under the tiles, by its label, whole - the clock and
 *  the diamonds-so-far sit in their own spans inside it. */
function noteText(container: HTMLElement, label: string): string {
  const note = Array.from(container.querySelectorAll('.dbs__note')).find(
    (n) => n.querySelector('dt')?.textContent?.trim() === label
  );
  return note?.querySelector('dd')?.textContent ?? '';
}

describe('DailyBonusSheet', () => {
  beforeEach(() => {
    mocks.getStatus.mockReset();
    mocks.claim.mockReset();
    mocks.claimAll.mockReset();
    mocks.claimAll.mockImplementation(async (today: string) => {
      const base = await mocks.getStatus();
      const result = await mocks.claim(today, undefined);
      if (!result?.success) return result;
      // Preserve phase-three render cases with an authoritative batch status.
      const next = applyClaim(base, result.slot, result);
      return { success: true, results: [result], status: next };
    });
    mocks.markShown.mockReset();
    mocks.markShown.mockResolvedValue(undefined);
    mocks.toast.success.mockReset();
    mocks.toast.error.mockReset();
    mocks.getStatus.mockResolvedValue(status);
  });

  it('renders the server tiles without cash equivalents, the streak, the countdown and the week', async () => {
    const { container } = render(<DailyBonusSheet mode="inline" />);
    expect(await screen.findByText('+5')).toBeTruthy();
    expect(screen.queryByText(/¢|Value/)).toBeNull();
    expect(
      container.querySelector('.dbs-row[data-kind="rabbit_hunts"] .dbs-row__figure')?.textContent
    ).toBe('×1');
    expect(screen.getByText('01:23:45')).toBeTruthy();
    expect(screen.getByLabelText('Day 2 Streak')).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(7);
    // No decimal where there is nothing after it: a 1x streak prints as x1.
    expect(screen.getByText('Multiplier').nextElementSibling?.textContent).toBe('×1');
  });

  it('is the spade console wearing the diamond crest, with every tile a row printed on the glass', async () => {
    mocks.getStatus.mockResolvedValue({
      ...status,
      tiles: [
        tile({ slot: 1 }),
        tile({
          slot: 2,
          kind: 'throwables',
          label: 'Throwables',
          quantity: 2,
          base_diamonds: 0,
          diamonds: 0,
        }),
        tile({
          slot: 3,
          kind: 'rabbit_hunts',
          label: 'Rabbit Hunt',
          quantity: 1,
          base_diamonds: 0,
          diamonds: 0,
        }),
        tile({ slot: 4, kind: 'mystery', label: 'Mystery Tile', base_diamonds: 0, diamonds: 0 }),
        tile({ slot: 5, label: 'VIP Bonus', vip_only: true, base_diamonds: 10, diamonds: 10 }),
      ],
    });
    const { container } = render(<DailyBonusSheet mode="inline" />);
    await screen.findByText('+5');
    // The chassis is the console master with the diamond crest; nothing of the shark's.
    expect(container.querySelector('.sc.sc--crest-diamond .sc__head')).toBeTruthy();
    expect(container.querySelector('.sc__foot')).toBeTruthy();
    expect(container.querySelectorAll('[class*="shark"], .dbs-plaque, .dbs-btn')).toHaveLength(0);
    // The head prints the sheet's words in the master's zones. A zone closes
    // its own text with a space (2026-09-23) so the head's four zones, which
    // are absolutely positioned and so adjacent in the DOM with nothing
    // between them, do not read as one run-on word. The printed line is the
    // fitted span; the zone's own text carries that separator.
    expect(container.querySelector('.sc__title > span')?.textContent).toBe('Daily Bonus');
    expect(container.querySelector('.sc__pill > span')?.textContent).toBe('Day 2');
    // Every icon is a painted render; no line icons anywhere on the sheet.
    const srcs = Array.from(
      container.querySelectorAll<HTMLImageElement>('.dbs-row__render img')
    ).map((img) => img.getAttribute('src') ?? '');
    expect(srcs.some((s) => s.endsWith('images/daily-bonus/blue-diamond-v1.webp'))).toBe(true);
    expect(srcs.some((s) => s.endsWith('game-card-icons/rabbit-hunt.png'))).toBe(true);
    expect(srcs.some((s) => s.endsWith('game-card-icons/mystery-bounty.png'))).toBe(true);
    expect(srcs.some((s) => s.endsWith('images/global-header/vip.png'))).toBe(true);
    expect(screen.getByTestId('throwable-render').getAttribute('data-id')).toBe('tomato');
    expect(container.querySelectorAll('.dbs-row__render svg')).toHaveLength(0);
    // Every claim control is a lit word in the master's ink, nothing drawn.
    for (const b of screen.getAllByRole('button', { name: 'Claim All' })) {
      expect(b.className).toContain('dbs-word');
      expect(b.className).toContain('sc-ink--white');
    }
    expect(container.querySelectorAll('.dbs-row')).toHaveLength(5);
    // Inline, the console closes flat: no plates under a page section.
    expect(container.querySelector('.sc--foot')).toBeTruthy();
    expect(container.querySelectorAll('.sc-plate')).toHaveLength(0);
  });

  it('a VIP tile is locked for a non-VIP and has no claim control', async () => {
    render(<DailyBonusSheet mode="inline" />);
    await screen.findByText('+5');
    expect(screen.getByText('VIP Members Only')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Claim All' })).toHaveLength(1);
    expect(document.querySelectorAll('.dbs-row button')).toHaveLength(0);
  });

  it('claims through one daily batch request and shows what the ledger actually granted', async () => {
    mocks.claim.mockResolvedValue({
      success: true,
      slot: 1,
      granted: { kind: 'diamonds', diamonds: 5, quantity: 0, balance_after: 505 },
      streak: 2,
      first_claim_of_day: true,
    });
    render(<DailyBonusSheet mode="inline" />);
    await screen.findByText('+5');
    fireEvent.click(screen.getByRole('button', { name: 'Claim All' }));
    await waitFor(() => expect(mocks.claimAll).toHaveBeenCalledWith('2026-09-08'));
    expect(await screen.findByText('Claimed')).toBeTruthy();
    expect(screen.getByText('Diamonds Credited')).toBeTruthy();
    expect(mocks.toast.success).toHaveBeenCalledWith('All Rewards Collected');
    expect(screen.getByText('Streak Locked In For Today.')).toBeTruthy();
  });

  it('closes the modal after successful Claim All and the full reward animation', async () => {
    const close = vi.fn();
    mocks.claimAll.mockResolvedValue({
      success: true,
      results: [{ success: true, idempotent: false }],
      status: {
        ...status,
        unclaimed: 0,
        claimed_today: true,
        tiles: status.tiles.map((t) => ({ ...t, claimed: !t.locked })),
      },
    });
    render(<DailyBonusSheet mode="modal" open onClose={close} />);
    await screen.findByText('+5');
    fireEvent.click(screen.getByRole('button', { name: 'Claim All' }));
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalled());
    expect(close).not.toHaveBeenCalled();
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1), { timeout: 2500 });
  });

  it('keeps a partial Claim All receipt open', async () => {
    const close = vi.fn();
    mocks.claimAll.mockResolvedValue({
      success: true,
      results: [{ success: true }, { success: false, reason: 'daily_cap' }],
      status,
    });
    render(<DailyBonusSheet mode="modal" open onClose={close} />);
    await screen.findByText('+5');
    fireEvent.click(screen.getByRole('button', { name: 'Claim All' }));
    await waitFor(() => expect(mocks.toast.info).toHaveBeenCalled());
    expect(close).not.toHaveBeenCalled();
  });

  it('a claim in flight cannot be dismissed by Escape, the backdrop, the X or Not Now, and each works once it settles', async () => {
    const close = vi.fn();
    let settle!: (value: unknown) => void;
    mocks.claimAll.mockImplementation(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        })
    );
    render(<DailyBonusSheet mode="modal" open onClose={close} />);
    await screen.findByText('+5');
    fireEvent.click(screen.getByRole('button', { name: 'Claim All' }));
    await waitFor(() => expect(mocks.claimAll).toHaveBeenCalledWith('2026-09-08'));
    await screen.findAllByText('Claiming');
    const notNow = () =>
      screen
        .getAllByRole('button', { name: 'Close' })
        .find((b) => b.className.includes('sc-plate')) as HTMLButtonElement;
    const x = () => screen.getByTestId('sc-close') as HTMLButtonElement;
    expect(notNow().disabled).toBe(true);
    expect(x().disabled).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(document.querySelector('.dbs-overlay')!);
    fireEvent.click(x());
    fireEvent.click(notNow());
    expect(close).not.toHaveBeenCalled();

    // A partial receipt keeps the sheet open, so the dismiss paths are
    // observable after settlement.
    settle({
      success: true,
      results: [{ success: true }, { success: false, reason: 'daily_cap' }],
      status,
    });
    await waitFor(() => expect(notNow().disabled).toBe(false));
    expect(x().disabled).toBe(false);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(close).toHaveBeenCalledTimes(1);
    fireEvent.click(document.querySelector('.dbs-overlay')!);
    expect(close).toHaveBeenCalledTimes(2);
    fireEvent.click(x());
    expect(close).toHaveBeenCalledTimes(3);
    fireEvent.click(notNow());
    expect(close).toHaveBeenCalledTimes(4);
  });

  it('a host passing a fresh onClose each render does not pull focus back to the first control', async () => {
    const first = vi.fn();
    const { rerender } = render(<DailyBonusSheet mode="modal" open onClose={() => first()} />);
    await screen.findByText('+5');
    const claim = screen.getByRole('button', { name: 'Claim All' });
    claim.focus();
    expect(document.activeElement).toBe(claim);
    rerender(<DailyBonusSheet mode="modal" open onClose={() => first()} />);
    expect(document.activeElement).toBe(claim);
    // The latest handler is the one Escape calls.
    const latest = vi.fn();
    rerender(<DailyBonusSheet mode="modal" open onClose={latest} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(latest).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it('surfaces a server refusal in the server’s words and leaves the tile claimable', async () => {
    mocks.claim.mockResolvedValue({ success: false, reason: 'daily_cap' });
    render(<DailyBonusSheet mode="inline" />);
    await screen.findByText('+5');
    fireEvent.click(screen.getByRole('button', { name: 'Claim All' }));
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith('Daily Diamond Cap Reached')
    );
    expect(screen.queryByText('Claimed')).toBeNull();
  });

  it('the modal renders on <body>, outside any host container that could trap a fixed overlay, with the plates as its controls', async () => {
    const onClose = vi.fn();
    render(
      <div style={{ perspective: '1200px', overflow: 'hidden' }}>
        <DailyBonusSheet mode="modal" open onClose={onClose} />
      </div>
    );
    await screen.findByText('+5');
    const overlay = document.querySelector('.dbs-overlay');
    expect(overlay?.parentElement).toBe(document.body);
    // The two painted plates: NOT NOW closes, CLAIM ALL collects the open rewards.
    /* Two controls close it since 2026-09-23: the X in the head's corner
       (Dan: every popup closes from its top right) and the foot plate. This
       is the plate. */
    const notNow = screen
      .getAllByRole('button', { name: 'Close' })
      .find((b) => b.className.includes('sc-plate'))!;
    expect(document.activeElement).toBe(screen.getByTestId('sc-close'));
    expect(notNow.className).toContain('sc-plate');
    expect(notNow.textContent).toBe('Not Now');
    fireEvent.click(notNow);
    expect(onClose).toHaveBeenCalledTimes(1);
    mocks.claim.mockResolvedValue({
      success: true,
      slot: 1,
      granted: { kind: 'diamonds', diamonds: 5, quantity: 0, balance_after: 505 },
      streak: 2,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Claim All' }));
    await waitFor(() => expect(mocks.claimAll).toHaveBeenCalledWith('2026-09-08'));
  });

  it('says so when the account is not eligible instead of showing an empty sheet', async () => {
    mocks.getStatus.mockResolvedValue({ ...status, eligible: false, reason: 'fixture', tiles: [] });
    render(<DailyBonusSheet mode="inline" />);
    expect(
      await screen.findByText('The Daily Bonus Is Not Available On This Account.')
    ).toBeTruthy();
  });

  it('tells the server the sheet was shown, once, and not when today was already shown elsewhere', async () => {
    render(<DailyBonusSheet mode="inline" />);
    await screen.findByText('+5');
    await waitFor(() => expect(mocks.markShown).toHaveBeenCalledTimes(1));

    mocks.markShown.mockClear();
    mocks.getStatus.mockResolvedValue({ ...status, shown_today: true });
    render(<DailyBonusSheet mode="inline" />);
    await waitFor(() => expect(screen.getAllByText('+5').length).toBeGreaterThan(1));
    expect(mocks.markShown).not.toHaveBeenCalled();
  });

  it('on a host console (the /bonuses page) it prints only its content on the glass', async () => {
    const { container } = render(<DailyBonusSheet mode="inline" chassis="glass" />);
    await screen.findByText('+5');
    expect(container.querySelector('.sc__head')).toBeNull();
    expect(container.querySelector('.dbs--glass')).toBeTruthy();
    expect(container.querySelectorAll('.dbs-row')).toHaveLength(3);
  });

  // ── Phase 3: the shield, the boost and the lucky roll ──────────────────

  it('a Streak Shield tile claims into a held shield, and the sheet says what it covers', async () => {
    mocks.getStatus.mockResolvedValue({ ...status, tiles: phase3Tiles, unclaimed: 4 });
    mocks.claim.mockResolvedValue({
      success: true,
      slot: 3,
      granted: {
        kind: 'shield',
        feature: 'streak_shield',
        quantity: 1,
        diamonds: 0,
        expires_at: '2026-10-08T05:00:00+00:00',
        balance_after: 500,
      },
      streak: 2,
    });
    const { container } = render(<DailyBonusSheet mode="inline" />);
    await screen.findByText('Covers One Missed Day');
    const row = container.querySelector('.dbs-row[data-kind="shield"]');
    expect(row?.querySelector('.dbs-row__render img')?.getAttribute('src')).toContain(
      'images/challenges/daily-missions-streak-freeze-v1.webp'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Claim All' }));
    await waitFor(() => expect(mocks.claimAll).toHaveBeenCalledWith('2026-09-08'));
    expect(await screen.findByText('Held For 30 Days')).toBeTruthy();
    expect(screen.getByText(/One Shield Held\. It Covers One Missed Day/)).toBeTruthy();
    expect(mocks.toast.success).toHaveBeenCalledWith('All Rewards Collected');
  });

  it('a Mission Boost tile is printed as 2×, claims into a running boost with its own clock, and is refused while one runs', async () => {
    mocks.getStatus.mockResolvedValue({ ...status, tiles: phase3Tiles, unclaimed: 4 });
    mocks.claim.mockResolvedValue({
      success: true,
      slot: 4,
      granted: {
        kind: 'boost',
        factor: 2,
        hours: 24,
        quantity: 24,
        diamonds: 0,
        ends_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
        balance_after: 500,
      },
      streak: 2,
    });
    const { container } = render(<DailyBonusSheet mode="inline" />);
    await screen.findByText('Double Daily Mission Diamonds');
    const row = container.querySelector('.dbs-row[data-kind="boost"]');
    // the render slot carries the DURATION and the figure the MULTIPLIER, so
    // neither number is printed on the row twice
    expect(row?.querySelector('.dbs-row__render--print')?.textContent).toBe('24H');
    expect(row?.querySelector('.dbs-row__figure')?.textContent).toBe('2×');
    expect(row?.querySelector('.dbs-row__render img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Claim All' }));
    await waitFor(() => expect(mocks.claimAll).toHaveBeenCalledWith('2026-09-08'));
    expect(await screen.findByText('Boost Is Running')).toBeTruthy();
    // The boost readout is live the moment it is claimed, not a tick later.
    expect(noteText(container, 'Boost')).toContain('2× Daily Mission Diamonds For Another');
    expect(noteText(container, 'Boost')).toMatch(/2[34]:\d\d:\d\d/);
    expect(mocks.toast.success).toHaveBeenCalledWith('All Rewards Collected');
  });

  it('a running boost from the ledger shows its countdown, and a second boost claim is refused in the server’s words', async () => {
    mocks.getStatus.mockResolvedValue({
      ...status,
      tiles: phase3Tiles,
      unclaimed: 4,
      boost: {
        active: true,
        factor: 2,
        kind: 'mission_diamonds',
        ends_at: new Date(Date.now() + 3725 * 1000).toISOString(),
        seconds_left: 3725,
        applied_diamonds: 12,
      },
    });
    mocks.claim.mockResolvedValue({ success: false, reason: 'boost_already_live' });
    const { container } = render(<DailyBonusSheet mode="inline" />);
    await screen.findByText('Double Daily Mission Diamonds');
    expect(screen.getByText('01:02:05')).toBeTruthy();
    expect(noteText(container, 'Boost')).toContain('+12 Diamonds So Far');
    fireEvent.click(screen.getByRole('button', { name: 'Claim All' }));
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith('A Mission Boost Is Already Running')
    );
  });

  it('a mystery tile reveals what the server rolled, lucky multiplier and all, and rolls nothing itself', async () => {
    mocks.getStatus.mockResolvedValue({ ...status, tiles: phase3Tiles, unclaimed: 4 });
    mocks.claim.mockResolvedValue({
      success: true,
      slot: 2,
      granted: { kind: 'diamonds', diamonds: 20, quantity: 0, balance_after: 520, lucky: 2 },
      revealed: { kind: 'diamonds', diamonds: 20, quantity: 0, lucky: 2 },
      streak: 2,
    });
    const { container } = render(<DailyBonusSheet mode="inline" />);
    await screen.findByText('Claim To Reveal, With A Lucky Roll Up To 5×');
    expect(screen.getByText('?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Claim All' }));
    await waitFor(() => expect(mocks.claimAll).toHaveBeenCalledWith('2026-09-08'));
    expect(await screen.findByText('+20')).toBeTruthy();
    expect(screen.getByText('Diamonds Credited')).toBeTruthy();
    expect(screen.getByText('Lucky Roll ×2')).toBeTruthy();
    expect(container.querySelector('.dbs-row[data-kind="mystery"][data-revealed]')).toBeTruthy();
    expect(mocks.toast.success).toHaveBeenCalledWith('All Rewards Collected');
  });

  it('a day a shield covered says so on the streak readout, and a chest day lights the pill gold', async () => {
    mocks.getStatus.mockResolvedValue({
      ...status,
      streak: 14,
      streak_day: 14,
      streak_protected: true,
      shield: { held: 1, expires_at: '2026-10-01T05:00:00+00:00' },
      week: status.week.map((d) => (d.state === 'today' ? { ...d, chest: true } : d)),
    });
    const { container } = render(<DailyBonusSheet mode="inline" />);
    await screen.findByText('+5');
    expect(screen.getByText('Shield Covered Yesterday')).toBeTruthy();
    expect(screen.getByText('Chest')).toBeTruthy();
    const pill = container.querySelector('.sc__pill');
    // The fitted span is the line that prints; see the zone separator note above.
    expect(pill?.querySelector('span')?.textContent).toBe('Day 14');
    expect(pill?.className).toContain('sc-ink--gold');
    expect(screen.getByText(/One Shield Held/)).toBeTruthy();
  });
});

it('requires a tenth-day bonus spin to be claimed before the club chooser appears', async () => {
  const offered = tile({
    slot: 7,
    kind: 'free_spin',
    label: '100 Diamond Bonus Spin',
    quantity: 1,
    base_diamonds: 0,
    diamonds: 0,
  });
  mocks.getStatus.mockResolvedValue({
    ...status,
    streak: 10,
    tiles: [offered],
    unclaimed: 1,
    bonus_spins_held: 0,
  });
  mocks.claim.mockResolvedValue({
    success: true,
    slot: 7,
    streak: 10,
    granted: {
      kind: 'free_spin',
      quantity: 1,
      diamonds: 0,
      entry_diamonds: 100,
      funded_by: 'mint',
      ticket_id: '10000000-0000-0000-0000-000000000001',
      balance_after: 0,
    },
  });
  render(<DailyBonusSheet mode="inline" />);
  await screen.findByText('100 Diamond Bonus Spin');
  expect(screen.queryByRole('button', { name: 'Use Bonus Spin' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Claim Reward' }));
  await screen.findByRole('button', { name: 'Use Bonus Spin' });
  expect(mocks.claimAll).toHaveBeenCalledWith('2026-09-08');
  expect(screen.getByText('100 Diamond Bonus Spin Claimed')).toBeTruthy();
});

it('keeps previously claimed bonus spins accessible on a later ordinary day', async () => {
  mocks.getStatus.mockResolvedValue({ ...status, streak: 11, bonus_spins_held: 1 });
  render(<DailyBonusSheet mode="inline" />);
  await screen.findByRole('button', { name: 'Use Bonus Spin' });
  expect(screen.getByText(/Your Welcome Spin Stays Separate/)).toBeTruthy();
});

it('does not offer a consumed spin merely because its reward was claimed today', async () => {
  mocks.getStatus.mockResolvedValue({
    ...status,
    streak: 10,
    bonus_spins_held: 0,
    tiles: [
      tile({
        slot: 7,
        kind: 'free_spin',
        label: '100 Diamond Bonus Spin',
        claimed: true,
        granted: {
          kind: 'free_spin',
          quantity: 1,
          diamonds: 0,
          balance_after: 0,
          ticket_id: '10000000-0000-0000-0000-000000000001',
        },
      }),
    ],
  });
  render(<DailyBonusSheet mode="inline" />);
  await screen.findByText('100 Diamond Bonus Spin');
  expect(screen.queryByRole('button', { name: 'Use Bonus Spin' })).toBeNull();
});
it('reports a refused batch without saying rewards were collected when nothing new was granted', async () => {
  mocks.toast.info.mockClear();
  mocks.toast.error.mockClear();
  mocks.toast.success.mockClear();
  const capped = { ...status, unclaimed: 1, tiles: [tile({ slot: 1, capped: true })] };
  mocks.getStatus.mockResolvedValue(capped);
  mocks.claimAll.mockResolvedValue({
    success: true,
    results: [{ success: false, reason: 'daily_cap' }],
    status: capped,
  });
  render(<DailyBonusSheet mode="inline" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Claim Reward' }));
  await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Daily Diamond Cap Reached'));
  expect(mocks.toast.info).not.toHaveBeenCalled();
  expect(mocks.toast.success).not.toHaveBeenCalled();
});

it('renders the progressive 7-day strip with actual rewards, next multiplier hint, and single-reward CTA', async () => {
  mocks.getStatus.mockResolvedValue({
    ...status,
    streak: 1,
    cycle_day: 1,
    multiplier: 1,
    unclaimed: 1,
    tiles: [tile({ slot: 1, base_diamonds: 10, diamonds: 10 })],
    week: [
      {
        day: 1,
        streak: 1,
        diamonds: 10,
        primary_kind: 'diamonds',
        primary_quantity: 0,
        extras: null,
        state: 'today',
      },
      {
        day: 2,
        streak: 2,
        diamonds: null,
        primary_kind: 'throwables',
        primary_quantity: 3,
        extras: 'Throwables',
        state: 'upcoming',
      },
      {
        day: 3,
        streak: 3,
        diamonds: 18,
        primary_kind: 'diamonds',
        primary_quantity: 0,
        extras: null,
        state: 'upcoming',
      },
      {
        day: 4,
        streak: 4,
        diamonds: null,
        primary_kind: 'rabbit_hunts',
        primary_quantity: 2,
        extras: 'Rabbit Hunts',
        state: 'upcoming',
      },
      {
        day: 5,
        streak: 5,
        diamonds: null,
        primary_kind: 'shield',
        primary_quantity: 1,
        extras: 'Streak Shield',
        state: 'upcoming',
      },
      {
        day: 6,
        streak: 6,
        diamonds: null,
        primary_kind: 'mystery',
        primary_quantity: 0,
        extras: 'Mystery Vault',
        state: 'upcoming',
      },
      {
        day: 7,
        streak: 7,
        diamonds: 60,
        primary_kind: 'diamonds',
        primary_quantity: 0,
        extras: 'Mission Boost',
        state: 'upcoming',
      },
    ],
    tomorrow: [
      { kind: 'throwables', label: 'Throwables', vip_only: false, quantity: 3, diamonds: 0 },
    ],
  });
  render(<DailyBonusSheet mode="inline" />);
  expect(await screen.findByRole('button', { name: 'Claim Reward' })).toBeTruthy();
  expect(screen.getByText('×1.2 On Day 3')).toBeTruthy();
  expect(screen.queryByText('New')).toBeNull();
  expect(screen.getByText('+18')).toBeTruthy();
  expect(screen.getByText('? 5×')).toBeTruthy();
  expect(screen.getByText('+60')).toBeTruthy();
  expect(screen.getByText('×3 Throwables')).toBeTruthy();
});

it('never duplicates top/bottom labels on Chest or Spin cells and marks Prestige Jackpot by streak', () => {
  const cases = [
    {
      input: {
        day: 7,
        streak: 7,
        diamonds: 60,
        primary_kind: 'diamonds' as const,
        extras: 'Mission Boost',
        state: 'upcoming' as const,
      },
      expected: { label: 'Day 7', value: '+60', sub: 'Jackpot', highlightGold: false },
    },
    {
      input: {
        day: 3,
        streak: 10,
        diamonds: null,
        primary_kind: 'throwables' as const,
        primary_quantity: 5,
        has_spin: true,
        extras: 'Throwables, 100 Diamond Bonus Spin',
        state: 'upcoming' as const,
      },
      expected: { label: 'Spin', value: '×5', sub: 'Throws', highlightGold: true },
    },
    {
      input: {
        day: 7,
        streak: 14,
        diamonds: 81,
        primary_kind: 'diamonds' as const,
        chest: true,
        extras: 'Streak Shield',
        state: 'upcoming' as const,
      },
      expected: { label: 'Chest', value: '+81', sub: 'Diamonds', highlightGold: true },
    },
    {
      input: {
        day: 2,
        streak: 30,
        diamonds: 110,
        primary_kind: 'diamonds' as const,
        chest: true,
        has_spin: true,
        extras: 'Streak Shield, 100 Diamond Bonus Spin',
        state: 'upcoming' as const,
      },
      expected: { label: 'Chest', value: '+110', sub: 'Spin+', highlightGold: true },
    },
    {
      // Prestige Step 7 (Day 37) sits on cycle_day = 2, NOT day === 7!
      input: {
        day: 2,
        streak: 37,
        diamonds: 110,
        primary_kind: 'diamonds' as const,
        extras: 'Mission Boost',
        state: 'upcoming' as const,
      },
      expected: { label: 'Day 37', value: '+110', sub: 'Jackpot', highlightGold: false },
    },
    {
      input: {
        day: 5,
        streak: 40,
        diamonds: null,
        primary_kind: 'rabbit_hunts' as const,
        primary_quantity: 8,
        has_spin: true,
        extras: 'Rabbit Hunts, 100 Diamond Bonus Spin',
        state: 'upcoming' as const,
      },
      expected: { label: 'Spin', value: '×8', sub: 'Rabbits', highlightGold: true },
    },
  ];
  for (const c of cases) {
    const cell = weekDayDisplay(c.input);
    expect(cell).toEqual(c.expected);
    expect(cell.label.toLowerCase()).not.toBe(cell.sub?.toLowerCase());
  }
});

it('explicitly names Throwables, Rabbit Hunts, and Time Bank seconds when granted (including Mystery Vault reveals)', () => {
  expect(granted({ kind: 'throwables', diamonds: 0, quantity: 10, balance_after: 500 })).toEqual({
    figure: '×10',
    sub: 'Throwables · 7 Days',
  });
  expect(granted({ kind: 'rabbit_hunts', diamonds: 0, quantity: 6, balance_after: 500 })).toEqual({
    figure: '×6',
    sub: 'Rabbit Hunts · 7 Days',
  });
  expect(granted({ kind: 'time_bank', diamonds: 0, quantity: 8, balance_after: 500 })).toEqual({
    figure: '×8',
    sub: '+160s In Your Bank',
  });
});

it('keeps the modal open on Mystery Vault reveal and 100 Diamond Bonus Spin claims, and uses singular toast on 1-reward days', async () => {
  expect(
    shouldAutoCloseAfterClaim('modal', true, [
      {
        success: true,
        granted: { kind: 'diamonds', diamonds: 10, quantity: 0, balance_after: 10 },
      },
    ])
  ).toBe(true);
  expect(
    shouldAutoCloseAfterClaim('modal', true, [
      {
        success: true,
        revealed: { kind: 'throwables', diamonds: 0, quantity: 10, lucky: 2 },
        granted: { kind: 'throwables', diamonds: 0, quantity: 10, balance_after: 10, lucky: 2 },
      },
    ])
  ).toBe(false);
  expect(
    shouldAutoCloseAfterClaim('modal', true, [
      {
        success: true,
        granted: {
          kind: 'free_spin',
          diamonds: 0,
          quantity: 1,
          balance_after: 10,
          ticket_id: 't1',
        },
      },
    ])
  ).toBe(false);
  expect(
    shouldAutoCloseAfterClaim('inline', true, [
      {
        success: true,
        granted: { kind: 'diamonds', diamonds: 10, quantity: 0, balance_after: 10 },
      },
    ])
  ).toBe(false);

  const close = vi.fn();
  const mysteryTile = tile({
    slot: 1,
    kind: 'mystery',
    label: 'Mystery Vault',
    base_diamonds: 0,
    diamonds: 0,
  });
  mocks.getStatus.mockResolvedValue({ ...status, unclaimed: 1, tiles: [mysteryTile] });
  mocks.claimAll.mockResolvedValue({
    success: true,
    results: [
      {
        success: true,
        idempotent: false,
        slot: 1,
        revealed: { kind: 'throwables', diamonds: 0, quantity: 10, lucky: 2 },
        granted: { kind: 'throwables', diamonds: 0, quantity: 10, balance_after: 500, lucky: 2 },
      },
    ],
    status: {
      ...status,
      unclaimed: 0,
      claimed_today: true,
      tiles: [
        {
          ...mysteryTile,
          claimed: true,
          revealed: { kind: 'throwables', diamonds: 0, quantity: 10, lucky: 2 },
          granted: { kind: 'throwables', diamonds: 0, quantity: 10, balance_after: 500, lucky: 2 },
        },
      ],
    },
  });
  render(<DailyBonusSheet mode="modal" open onClose={close} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Claim Reward' }));
  await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('Reward Collected'));
  expect(screen.getByText('Throwables · 7 Days')).toBeTruthy();
  expect(screen.getByText('Lucky Roll ×2')).toBeTruthy();
  await new Promise((r) => setTimeout(r, 1600));
  expect(close).not.toHaveBeenCalled();
});

it('uses compact typography for 3-digit Time Bank packs (+120s / +160s) so the print render fits cleanly', async () => {
  mocks.getStatus.mockResolvedValue({
    ...status,
    unclaimed: 1,
    tiles: [
      tile({
        slot: 1,
        kind: 'time_bank',
        label: 'Time Bank',
        quantity: 8,
        base_diamonds: 0,
        diamonds: 0,
      }),
    ],
  });
  const { container } = render(<DailyBonusSheet mode="inline" />);
  await screen.findByText('×8');
  const printEl = container.querySelector('.dbs-row__render--print');
  expect(printEl?.className).toContain('dbs-row__render--compact');
  expect(printEl?.textContent).toBe('+160Sec');
});
