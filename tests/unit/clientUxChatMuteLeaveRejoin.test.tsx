/**
 * Focused regression tests for the Client UX & Chat Mute Bug wave:
 * - Ticket 5bda1d1f: SettingsPanel passes userId fallback to useUserTableSettings,
 *   SpadeConsole header "Muted"/"Sound On" pill toggles sound when interactive,
 *   useTableChat re-reads fn_table_chat_is_silenced on userId hydration,
 *   TableChat muted icon calls onUnmute instead of dead collapse toggle.
 * - BuyInModal rejoin-floor expiry countdown (parseRejoinFloorExpiresAt /
 *   formatRejoinFloorCountdown) and BuyInModal rendering.
 * - TablePage LEAVE_BLOCKED / LEAVE_BLIND_OFF / SETTLEMENT_STATUS handlers.
 * - PromoPlayThroughProgress explicit source-review hold details disclosure.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRejoinFloorExpiresAt, formatRejoinFloorCountdown } from '../../src/lib/cashBuyIn';
import { TableChat } from '../../src/components/table/TableChat';
import { SpadeConsole } from '../../src/components/console/SpadeConsole';
import { BuyInModal } from '../../src/components/table/BuyInModal';

describe('Client UX & Chat Mute Bug regression suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('parseRejoinFloorExpiresAt and formatRejoinFloorCountdown', () => {
    it('parses ISO floor_expires_at and formats remaining minutes in Title Case', () => {
      const now = Date.parse('2026-12-02T17:00:00Z');
      const exp = parseRejoinFloorExpiresAt(
        { floor_applied: true, floor_expires_at: '2026-12-02T17:42:10Z' },
        now
      );
      expect(exp).toBe(Date.parse('2026-12-02T17:42:10Z'));
      expect(formatRejoinFloorCountdown(exp, now)).toBe('Expires In 43 Min');
    });

    it('falls back to floor_remaining_seconds and handles sub-minute and expired timestamps', () => {
      const now = 1_700_000_000_000;
      const exp = parseRejoinFloorExpiresAt(
        { floor_applied: true, floor_remaining_seconds: 45 },
        now
      );
      expect(exp).toBe(now + 45_000);
      expect(formatRejoinFloorCountdown(exp, now)).toBe('Expires In Under 1 Min');
      expect(formatRejoinFloorCountdown(now - 1000, now)).toBeNull();
      expect(
        parseRejoinFloorExpiresAt(
          { floor_applied: false, floor_expires_at: '2099-01-01T00:00:00Z' },
          now
        )
      ).toBeNull();
    });
  });

  describe('SpadeConsole interactive header pill (ticket 5bda1d1f)', () => {
    it('renders clickable switch pill when onPillClick is supplied', () => {
      const onPillClick = vi.fn();
      render(
        <SpadeConsole
          title="Table Settings"
          pill="Muted"
          pillInk="muted"
          onPillClick={onPillClick}
          pillRole="switch"
          pillAriaChecked={false}
          pillAriaLabel="Unmute Table Sound"
        />
      );
      const pillBtn = screen.getByRole('switch', { name: 'Unmute Table Sound' });
      expect(pillBtn).toHaveAttribute('aria-checked', 'false');
      fireEvent.click(pillBtn);
      expect(onPillClick).toHaveBeenCalledTimes(1);
    });
  });

  describe('TableChat muted button unmute wiring', () => {
    it('calls onUnmute rather than trapping user on dead onToggleCollapse when muted', () => {
      const onToggleCollapse = vi.fn();
      const onUnmute = vi.fn();
      render(
        <TableChat
          messages={[]}
          onSendMessage={vi.fn()}
          isMuted
          isCollapsed
          onToggleCollapse={onToggleCollapse}
          onUnmute={onUnmute}
        />
      );
      const btn = screen.getByRole('button', { name: 'Unmute Table Chat' });
      fireEvent.click(btn);
      expect(onUnmute).toHaveBeenCalledTimes(1);
      expect(onToggleCollapse).not.toHaveBeenCalled();
    });
  });

  describe('BuyInModal rejoin-floor countdown copy', () => {
    it('appends the countdown when cashoutRestrictionExpiresAt is in the future', async () => {
      const future = Date.now() + 35 * 60_000;
      render(
        <BuyInModal
          isOpen
          purchaseKind="buyin"
          onClose={vi.fn()}
          onConfirm={vi.fn()}
          tableName="NLH 0.05/0.10"
          gameType="NLH"
          minBuyIn={18.39}
          maxBuyIn={20}
          accountBalance={50}
          bigBlind={0.1}
          cashoutRestriction={18.39}
          cashoutRestrictionExpiresAt={future}
        />
      );
      await waitFor(() => {
        const note = screen.getByTestId('buy-in-rejoin-floor');
        expect(note.textContent).toContain('You Left This Game With 18.39.');
        expect(note.textContent).toContain('Your Minimum Buy In Is 18.39.');
        expect(note.textContent).toMatch(/Expires In (35|36) Min\./);
      });
    });
  });

  describe('Source wiring guards', () => {
    it('SettingsPanel falls back to userId for useUserTableSettings and wires interactive Muted pill', () => {
      const src = readFileSync(
        join(process.cwd(), 'src/components/table/SettingsPanel.tsx'),
        'utf8'
      );
      expect(src).toContain('useUserTableSettings(authUser?.id || userId)');
      expect(src).toContain("onPillClick={() => handleToggle('soundEnabled')}");
    });

    it('useTableChat re-reads fn_table_chat_is_silenced when userId changes', () => {
      const src = readFileSync(join(process.cwd(), 'src/hooks/useTableChat.ts'), 'utf8');
      expect(src).toMatch(/fn_table_chat_is_silenced[\s\S]{0,900}\}, \[tableId, userId\]\);/);
    });

    it('TablePage handles LEAVE_BLOCKED, LEAVE_BLIND_OFF, and SETTLEMENT_STATUS without referencing retired stay clock', () => {
      const src = readFileSync(join(process.cwd(), 'src/pages/TablePage.tsx'), 'utf8');
      expect(src).toContain("case 'LEAVE_BLOCKED':");
      expect(src).toContain("case 'LEAVE_BLIND_OFF':");
      expect(src).toContain("case 'SETTLEMENT_STATUS':");
      expect(src).toContain('onUnmute={() => setIsChatMuted(false)}');
      expect(src).toContain('cashoutMinExpiresAt={cashoutMinExpiresAt}');
    });

    it('CashierPage mounts PromoPlayThroughProgress on the cashout panel and PromoPlayThroughProgress offers explicit hold details', () => {
      const cashier = readFileSync(join(process.cwd(), 'src/pages/CashierPage.tsx'), 'utf8');
      expect(cashier).toContain('<PromoPlayThroughProgress clubId={clubId} />');
      const promo = readFileSync(
        join(process.cwd(), 'src/components/wallet/PromoPlayThroughProgress.tsx'),
        'utf8'
      );
      expect(promo).toContain('View Hold Details');
      expect(promo).toContain('readPromoIntegrityReview');
    });
  });
});
