import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  REVEAL_RECEIPT_POLL_MS,
  REVEAL_RECEIPT_SETTLE_MS,
  waitForRevealReceipt,
} from '../../scripts/ci/certify-rabbit-hunt.mjs';

const ROOT = resolve(__dirname, '../..');

describe('Rabbit Hunt certification detached reveal receipt settle', () => {
  it('returns immediately when the reveal receipt is already committed', async () => {
    let reads = 0;
    let waits = 0;
    const rows = await waitForRevealReceipt(
      async () => {
        reads++;
        return [{ hand_number: 62062407 }];
      },
      {
        wait: async () => {
          waits++;
        },
      }
    );
    expect(rows).toEqual([{ hand_number: 62062407 }]);
    expect(reads).toBe(1);
    expect(waits).toBe(0);
  });

  it('waits across bounded polls when detached rabbit_hunt_reveal_log commits after the HTTP reply', async () => {
    let clock = 0;
    let reads = 0;
    const rows = await waitForRevealReceipt(
      async () => {
        reads++;
        return reads >= 3 ? [{ hand_number: 62062407 }] : [];
      },
      {
        timeoutMs: REVEAL_RECEIPT_SETTLE_MS,
        intervalMs: REVEAL_RECEIPT_POLL_MS,
        now: () => clock,
        wait: async (ms) => {
          clock += ms;
        },
      }
    );
    expect(rows).toEqual([{ hand_number: 62062407 }]);
    expect(reads).toBe(3);
    expect(clock).toBe(2 * REVEAL_RECEIPT_POLL_MS);
  });

  it('fails closed once the bounded settle ceiling elapses if no reveal receipt ever lands', async () => {
    let clock = 0;
    let reads = 0;
    const rows = await waitForRevealReceipt(
      async () => {
        reads++;
        return [];
      },
      {
        timeoutMs: 450,
        intervalMs: 150,
        now: () => clock,
        wait: async (ms) => {
          clock += ms;
        },
      }
    );
    expect(rows).toEqual([]);
    expect(clock).toBe(450);
    expect(reads).toBe(4);
  });

  it('certify-rabbit-hunt.mjs awaits waitForRevealReceipt and reports exact facts on mismatch', () => {
    const src = readFileSync(resolve(ROOT, 'scripts/ci/certify-rabbit-hunt.mjs'), 'utf8');
    expect(src).toContain("const rv = await waitForRevealReceipt(() => reveals('vip', h1.hand));");
    expect(src).toContain(
      'diamondsBefore: vd, diamondsAfter: vd1, usageBefore: vu, usageAfter: vuAfter'
    );
  });
});
