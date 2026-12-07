/**
 * The Smarter HUD, wave 3 lane D: Today beside Lifetime and By Position in the player sheet. The same layout for
 * every seat from the same fields, counts at the shared sample cap printed with a plus, nothing when the engine
 * sent neither block.
 */
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HudPositionToday, hudCappedCount } from '../../src/components/hud/HudPositionToday';
import type { PlayerHudPlayerPacket } from '../../src/services/playerHud/playerHudTypes';

const rate = (pct: number | null, n: number) => ({ pct, n });
const packet = (extra: Partial<PlayerHudPlayerPacket> = {}): PlayerHudPlayerPacket => ({
  v: 1,
  userId: 'u2',
  family: 'nlh',
  format: 'cash',
  access: 'vip',
  hands: 500,
  confidence: 3,
  groups: [
    {
      id: 'preflop',
      label: 'Preflop',
      stats: [
        { id: 'vpip', label: 'VPIP', pct: 24.5, n: 200, tone: 'mid', trend: null },
        { id: 'pfr', label: 'PFR', pct: 18.0, n: 200, tone: 'mid', trend: null },
      ],
    },
    {
      id: 'showdown',
      label: 'Showdown',
      stats: [{ id: 'wtsd', label: 'WTSD', pct: 28.1, n: 150, tone: 'mid', trend: null }],
    },
  ],
  ...extra,
});

describe('Today and By Position', () => {
  it('prints Today beside Lifetime and the six positions, with the cap plus', () => {
    render(
      <HudPositionToday
        packet={packet({
          today: {
            day: '2026-12-06',
            hands: 500,
            vpip: rate(30, 40),
            pfr: rate(null, 12),
            threeBet: rate(null, 3),
            wtsd: rate(null, 5),
          },
          byPosition: (['EP', 'MP', 'CO', 'BTN', 'SB', 'BB'] as const).map((id) => ({
            id,
            vpip: rate(id === 'BTN' ? 45 : null, id === 'BTN' ? 200 : 4),
            pfr: rate(null, 4),
            threeBet: rate(null, 0),
          })),
        })}
      />
    );
    const today = screen.getByRole('region', { name: 'Today' });
    expect(within(today).getByText('500+ Hands Since Midnight Chicago Time')).toBeTruthy();
    const vpipRow = within(today).getByRole('row', { name: /VPIP/ });
    expect(vpipRow.textContent).toContain('30.0');
    expect(vpipRow.textContent).toContain('24.5');
    expect(vpipRow.textContent).toContain('200+');
    const byPos = screen.getByRole('region', { name: 'By Position' });
    const names = within(byPos)
      .getAllByRole('rowheader')
      .map((h) => h.textContent);
    expect(names).toEqual(['Early', 'Middle', 'Cutoff', 'Button', 'Small Blind', 'Big Blind']);
    expect(within(byPos).getByRole('row', { name: /Button/ }).textContent).toContain('45.0');
  });

  it('says so when the engine sent neither block, and leaves out a block it did not send', () => {
    const { unmount } = render(<HudPositionToday packet={packet()} />);
    expect(screen.getByText('No Numbers Yet')).toBeTruthy();
    unmount();
    render(
      <HudPositionToday
        packet={packet({
          today: {
            day: '2026-12-06',
            hands: 0,
            vpip: rate(null, 0),
            pfr: rate(null, 0),
            threeBet: rate(null, 0),
            wtsd: rate(null, 0),
          },
        })}
      />
    );
    expect(screen.getByText('0 Hands Since Midnight Chicago Time')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'By Position' })).toBeNull();
  });

  it('a count at or past the cap prints with a plus', () => {
    expect(hudCappedCount(199, 200)).toBe('199');
    expect(hudCappedCount(200, 200)).toBe('200+');
    expect(hudCappedCount(4_000, 500)).toBe('500+');
  });
});
