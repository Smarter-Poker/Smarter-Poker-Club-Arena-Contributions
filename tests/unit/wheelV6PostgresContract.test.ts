import { beforeEach, describe, expect, it, vi } from 'vitest';
import fixture from '../fixtures/diamond-spins/wheel-v6-postgres-receipts.json';
import { wheelV6MainWeights } from '../../src/utils/wheelV6Model';
import { verifyWheelCardPick, verifyWheelReceiptFairness } from '../../src/utils/wheelFairness';
import { assertWheelAward, assertWheelCardPick } from '../../src/utils/wheelAward';
import {
  assertWheelReceipt,
  saveWheelPending,
  readWheelPending,
} from '../../src/utils/wheelPendingSpin';
import { verifyCrashRound } from '../../src/utils/diamondGamesFairness';
import { validateCrashSettlement } from '../../src/utils/crashReceipt';
import { earnedWheelMinimum } from '../../src/utils/diamondBonusPayout';
const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
import service, {
  type WheelCardPick,
  type WheelSpinResult,
  type WheelPreviousOutcome,
} from '../../src/services/DiamondWheelService';
import { normaliseCrash } from '../../src/services/DiamondGamesService';

beforeEach(() => {
  rpc.mockReset();
  localStorage.clear();
});
const receipts = fixture.receipts as Record<string, Record<string, unknown>>;
const spins = Object.entries(receipts).filter(
  ([key]) => key !== 'quote' && !key.startsWith('cards-') && !key.startsWith('crash-')
);

describe('actual PostgreSQL contract 6 receipts (Diamond Spins never return more than they take in)', () => {
  it('matches all 17 server predecessor rows byte for byte', () => {
    expect(fixture.weights).toHaveLength(17);
    for (const row of fixture.weights) {
      const previous: WheelPreviousOutcome | null =
        row.previous === 0
          ? null
          : {
              spin_id: 'fixture',
              ord: row.previous,
              tier: row.super_game ? 'super' : 'main',
              game: row.super_game as WheelPreviousOutcome['game'],
            };
      expect(wheelV6MainWeights(previous)).toEqual(row.weights);
    }
  });

  it('reads the contract 6 quote the server advertises', async () => {
    rpc.mockResolvedValueOnce({ data: receipts.quote, error: null });
    const state = await service.getStateV2('d1000000-0000-4000-8000-000000000003', 3);
    expect(state.contract_version).toBe(6);
  });

  it.each(spins)('verifies actual $0 through the contract 6 endpoint', async (_key, raw) => {
    const receipt = raw as unknown as WheelSpinResult & { entry_value_diamonds: number };
    const attempt = {
      userId: 'test',
      clubId: receipt.club_id,
      mode: 'paid' as const,
      commitId: receipt.fairness.commit_id,
      commitHash: receipt.fairness.server_seed_hash,
      clientSeed: receipt.fairness.client_seed,
      ticketId: null,
      contractVersion: 6 as const,
      entryDiamonds: receipt.entry_value_diamonds,
    };
    saveWheelPending(attempt);
    expect(readWheelPending('test', receipt.club_id)).toEqual(attempt);
    rpc.mockResolvedValueOnce({ data: raw, error: null });
    const parsed = await service.spinV2(attempt);
    expect(rpc.mock.calls[0][0]).toBe('fn_wheel_spin_v6');
    assertWheelAward(parsed);
    assertWheelReceipt(parsed, attempt);
    expect((await verifyWheelReceiptFairness(parsed)).fair).toBe(true);
    // A contract 6 receipt is never verified against contract 5's weights.
    const relabelled = structuredClone(parsed);
    relabelled.contract_version = 5;
    expect((await verifyWheelReceiptFairness(relabelled)).fair).toBe(false);
  });

  it('verifies contract 6 card picks only with the half rounded down', async () => {
    for (const key of ['cards-0', 'cards-1']) {
      const pick = receipts[key] as unknown as WheelCardPick;
      expect(pick.contract_version).toBe(6);
      assertWheelCardPick(pick, pick.award_id, pick.picked);
      expect((await verifyWheelCardPick(pick)).fair).toBe(true);
    }
    const odd = structuredClone(receipts['cards-1']) as unknown as WheelCardPick;
    expect(odd.risk_diamonds % 2).toBe(1);
    // The same set with the half rounded up is what contract 5 dealt: refused here.
    const up = Math.ceil(odd.risk_diamonds / 2);
    odd.cards = odd.cards.map((v) => (v === Math.floor(odd.risk_diamonds / 2) ? up : v));
    odd.paid_diamonds = odd.cards[odd.picked - 1];
    expect(() => assertWheelCardPick(odd, odd.award_id, odd.picked)).toThrow();
  });

  it('verifies both Crash v7 award kinds the server sealed and settled', async () => {
    for (const key of ['crash-v7-1', 'crash-v7-2']) {
      const result = receipts[key] as Record<string, unknown> & {
        sealed: Record<string, number | string>;
      };
      const sealed = result.sealed;
      const guarantee = earnedWheelMinimum(result);
      expect(guarantee).toBe(
        Math.floor(
          Number(result.bonus && (result.bonus as { base_diamonds: number }).base_diamonds) * 1.5
        ) / 100
      );
      const verdict = await verifyCrashRound({
        serverSeed: String(sealed.server_seed),
        serverSeedHash: String(sealed.server_seed_hash),
        clientSeed: String(sealed.client_seed),
        nonce: Number(sealed.nonce),
        roll: Number(sealed.roll),
        crashCents: Number(sealed.crash_cents),
        betChips: Number(sealed.bet_chips),
        minimumPayoutChips: Number(sealed.minimum_payout_chips),
        payoutVersion: Number(sealed.payout_version),
        guaranteeChips: guarantee,
      });
      expect(verdict.fair).toBe(true);
      const settled: Record<string, unknown> = { ...result };
      delete settled.sealed;
      expect(() => validateCrashSettlement(settled, String(settled.round_id))).not.toThrow();
      const round = normaliseCrash(settled);
      expect(round.payout_version).toBe(7);
      expect(round.crash_floor_cents).toBe(result.crash_floor_cents);
    }
  });
});
