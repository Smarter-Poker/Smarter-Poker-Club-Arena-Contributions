/**
 * PlayerHudUsageMeter: the pending bound and the unsaved trial count (Wave K, 2026-12-06).
 *
 * `add` dropped the oldest count past PLAYER_HUD_USAGE_PENDING_MAX without taking a dropped TRIAL count out of
 * `trialUnsaved`, so it stayed there for the life of the process (a leak) and the viewer read those hands as spent
 * for ever. A failed save put its rows back without holding the bound at all. The unsaved trial count must reflect
 * only the trial rows that are still pending (or in flight), both after `add` overflows and after a failed save.
 */
import { describe, expect, it } from 'vitest';
import {
  PLAYER_HUD_TRIAL_FEATURE,
  PLAYER_HUD_USAGE_FEATURE,
  PLAYER_HUD_USAGE_PENDING_MAX,
  PlayerHudUsageMeter,
  type PlayerHudUsageDeps,
  type PlayerHudUsageRow,
} from './PlayerHudUsageMeter.js';

const NOW = Date.UTC(2026, 11, 6, 12);

/** A distinct lower-case uuid per index. */
function viewer(i: number): string {
  return `00000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`;
}

function meterWith(add: PlayerHudUsageDeps['add']): {
  meter: PlayerHudUsageMeter;
  unsaved: () => Map<string, number>;
  pending: () => Map<string, number>;
} {
  const meter = new PlayerHudUsageMeter({ add, trialHandsUsed: async () => 0, now: () => NOW });
  const inner = meter as unknown as {
    trialUnsaved: Map<string, number>;
    pending: Map<string, number>;
  };
  return { meter, unsaved: () => inner.trialUnsaved, pending: () => inner.pending };
}

/** trialUnsaved rebuilt from the trial rows actually pending. */
function trialFromPending(pending: Map<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [key, amount] of pending) {
    const [userId, feature] = key.split('|');
    if (feature === PLAYER_HUD_TRIAL_FEATURE) out.set(userId, (out.get(userId) ?? 0) + amount);
  }
  return out;
}

describe('add() past PLAYER_HUD_USAGE_PENDING_MAX', () => {
  it('a dropped trial count leaves trialUnsaved and read() answers only what survives', async () => {
    const { meter, unsaved, pending } = meterWith(async () => undefined);
    const extra = 25;
    for (let i = 0; i < PLAYER_HUD_USAGE_PENDING_MAX + extra; i++) {
      meter.add(viewer(i), PLAYER_HUD_TRIAL_FEATURE, 2);
    }
    expect(pending().size).toBe(PLAYER_HUD_USAGE_PENDING_MAX);
    expect(unsaved().size).toBe(PLAYER_HUD_USAGE_PENDING_MAX);
    expect(unsaved()).toEqual(trialFromPending(pending()));
    expect(meter.stats().dropped).toBe(2 * extra);
    expect(meter.stats().trialViewers).toBe(PLAYER_HUD_USAGE_PENDING_MAX);

    const read = meter.trialPersistence().read;
    for (let i = 0; i < extra; i++) expect(await read(viewer(i))).toBe(0);
    expect(await read(viewer(extra))).toBe(2);
    expect(await read(viewer(PLAYER_HUD_USAGE_PENDING_MAX + extra - 1))).toBe(2);
  });

  it('a dropped usage count leaves the same viewer\u2019s pending trial count alone', async () => {
    const { meter, unsaved, pending } = meterWith(async () => undefined);
    meter.add(viewer(0), PLAYER_HUD_USAGE_FEATURE, 1); // oldest: will be dropped
    meter.add(viewer(0), PLAYER_HUD_TRIAL_FEATURE, 3);
    for (let i = 1; i < PLAYER_HUD_USAGE_PENDING_MAX; i++)
      meter.add(viewer(i), PLAYER_HUD_USAGE_FEATURE, 1);
    expect(pending().size).toBe(PLAYER_HUD_USAGE_PENDING_MAX);
    expect(unsaved().get(viewer(0))).toBe(3);
    expect(await meter.trialPersistence().read(viewer(0))).toBe(3);
  });
});

describe('a failed save holds the bound and the unsaved trial count', () => {
  it('rows put back after a failed save are trimmed to the bound, and trialUnsaved follows', async () => {
    let fail = true;
    let metering: (() => void) | null = null;
    const saved: PlayerHudUsageRow[] = [];
    const { meter, unsaved, pending } = meterWith(async (rows) => {
      // hands keep arriving while the save is out
      if (metering) {
        const m = metering;
        metering = null;
        m();
      }
      if (fail) throw new Error('player hud usage add failed');
      saved.push(...rows);
      return rows.length;
    });
    for (let i = 0; i < PLAYER_HUD_USAGE_PENDING_MAX; i++)
      meter.add(viewer(i), PLAYER_HUD_TRIAL_FEATURE, 1);
    const fresh = 300;
    metering = () => {
      for (let i = 0; i < fresh; i++)
        meter.add(viewer(PLAYER_HUD_USAGE_PENDING_MAX + i), PLAYER_HUD_TRIAL_FEATURE, 1);
    };

    expect(await meter.flush()).toBe(false);
    expect(pending().size).toBe(PLAYER_HUD_USAGE_PENDING_MAX);
    expect(unsaved()).toEqual(trialFromPending(pending()));
    expect(meter.stats().dropped).toBe(fresh);
    // the hands metered while the save ran are the newest and are kept
    for (let i = 0; i < fresh; i++)
      expect(
        pending().has(
          `${viewer(PLAYER_HUD_USAGE_PENDING_MAX + i)}|${PLAYER_HUD_TRIAL_FEATURE}|2026-12`
        )
      ).toBe(true);

    // once the database answers, everything that survived is saved and nothing is left counted as unsaved
    fail = false;
    expect(await meter.flush()).toBe(true);
    expect(pending().size).toBe(0);
    expect(unsaved().size).toBe(0);
    expect(saved.length).toBe(PLAYER_HUD_USAGE_PENDING_MAX);
    expect(await meter.trialPersistence().read(viewer(0))).toBe(0);
  });

  it('a schema-missing save puts everything back, bounded, and keeps the counts consistent', async () => {
    const { meter, unsaved, pending } = meterWith(async () => {
      throw new Error('player hud usage schema missing');
    });
    for (let i = 0; i < 450; i++) meter.add(viewer(i), PLAYER_HUD_TRIAL_FEATURE, 1);
    for (let i = 0; i < 450; i++) meter.add(viewer(i), PLAYER_HUD_USAGE_FEATURE, 1);
    expect(await meter.flush()).toBe(false);
    expect(pending().size).toBe(900);
    expect(unsaved()).toEqual(trialFromPending(pending()));
    expect(unsaved().size).toBe(450);
  });
});
