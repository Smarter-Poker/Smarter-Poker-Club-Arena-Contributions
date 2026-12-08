/**
 * THE BOOT LOADS EVERY FAMILY ON ITS OWN CHAIN (2026-12-08, PLO lead-16, worker hud-boot).
 * Root cause and measurements: docs/horse-root-causes.d/hud-boot-families-load-independently.md.
 *
 * PR #12873 added the NLH family to the boot prewarm as a third step of one sequential chain (PLO4, then PLO5, then
 * NLH), with no option and no per-family measurement. These tests hold the properties that chain did not have:
 *   1. a family's boot never depends on another family's read (a hung or slow family delays itself only);
 *   2. a table's own seats are ready inside the budget whatever the boot pages are doing;
 *   3. the boot is bounded: one page in flight per family, HUD_BOOT_PAGE_ROWS rows, HUD_BOOT_MAX_PAGES pages;
 *   4. what is loaded is the same whichever family answers first (packets identical, also to the seat-event load);
 *   5. the load is counted per family, so the next family added shows up as its own line in the flush receipts.
 *
 * The clock is virtual: a read costs a round trip plus its bytes at a fixed rate, and nothing here sleeps.
 */
import { describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry } from '../engine/BrainTelemetry.js';
import {
  HUD_BOOT_MAX_PAGES,
  HUD_BOOT_PAGE_ROWS,
  OpponentHudStore,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from './OpponentHudStore.js';
import {
  applyHudHand,
  emptyHudProfile,
  handRecordFromRow,
  type HudFamily,
  type HudHandRecord,
} from '../engine/opponentHud/OpponentHudProfile.js';

const FAMILIES: readonly HudFamily[] = ['plo4', 'plo5', 'nlh'];
const T0 = 1_800_000_000_000;
const FAMILY_DIGIT: Record<HudFamily, number> = { plo4: 4, plo5: 5, nlh: 1 } as Record<
  HudFamily,
  number
>;
const U = (family: HudFamily, n: number) =>
  `${FAMILY_DIGIT[family]}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/**
 * PRODUCTION SHAPE, read on 2026-12-08 (opponent_hud_profiles, SELECT only): rows per family and the mean JSON
 * bytes of one stored profile. The whole table is used, not the six-hour boot window (about 700 rows on a normal
 * boot), so the budget holds on the worst boot the table can produce today.
 */
const PRODUCTION: Record<string, { rows: number; bytes: number }> = {
  plo4: { rows: 1120, bytes: 46_618 },
  plo5: { rows: 1067, bytes: 47_979 },
  nlh: { rows: 1216, bytes: 57_039 },
};
/** One request: a round trip plus its bytes at 6 MB/s (the measured boots: about 230 PLO rows inside 5 s and about
 *  750 NLH rows after them inside 15 s is 4 to 8 MB/s). */
const ROUND_TRIP_MS = 60;
const BYTES_PER_MS = 6_000;
/** HUD ready under five seconds at boot: the behaviour before #12873 (opponent_hud_ready_boot_ms_le5000). */
const BOOT_READY_BUDGET_MS = 5_000;

interface World {
  deps: OpponentHudStoreDeps;
  now(): number;
  /** run every queued read in due order until nothing is queued */
  drain(): Promise<void>;
  calls: { family: HudFamily; limit: number; rows: number; at: number }[];
  maxInFlight: Record<string, number>;
  maxInFlightAll: number;
}
function world(
  stored: Record<string, HudStoredRow[]>,
  bytes: Record<string, number>,
  opts: { hang?: readonly HudFamily[]; order?: readonly HudFamily[] } = {}
): World {
  let now = T0;
  const queue: { due: number; seq: number; run: () => void }[] = [];
  let seq = 0;
  const inFlight: Record<string, number> = {};
  let inFlightAll = 0;
  const w: World = {
    deps: undefined as unknown as OpponentHudStoreDeps,
    now: () => now,
    calls: [],
    maxInFlight: {},
    maxInFlightAll: 0,
    async drain() {
      for (;;) {
        await new Promise((r) => setImmediate(r));
        if (!queue.length) return;
        queue.sort((a, b) => a.due - b.due || a.seq - b.seq);
        const next = queue.shift()!;
        now = Math.max(now, next.due);
        next.run();
      }
    },
  };
  const cost = (family: HudFamily, rows: number) => {
    // `order`: the named families answer first to last whatever their size (an adversarial arrival order)
    if (opts.order) return 1 + opts.order.indexOf(family);
    return ROUND_TRIP_MS + Math.ceil((rows * (bytes[family] ?? 0)) / BYTES_PER_MS);
  };
  // `hang` is the family's BOOT read (recent): its priors and seat reads (read) answer as usual
  const answer = <T>(family: HudFamily, rows: T[], bootRead = false): Promise<T[]> =>
    new Promise<T[]>((resolve) => {
      if (bootRead && opts.hang?.includes(family)) return;
      queue.push({ due: now + cost(family, rows.length), seq: seq++, run: () => resolve(rows) });
    });
  w.deps = {
    handsPage: undefined,
    async read(ids, family) {
      const set = new Set(ids);
      return answer(
        family,
        (stored[family] ?? []).filter((r) => set.has(r.user_id))
      );
    },
    async recent(family, _since, after, limit) {
      const rows = (stored[family] ?? []).filter((r) => r.user_id > (after ?? '')).slice(0, limit);
      w.calls.push({ family, limit, rows: rows.length, at: now });
      inFlight[family] = (inFlight[family] ?? 0) + 1;
      inFlightAll += 1;
      w.maxInFlight[family] = Math.max(w.maxInFlight[family] ?? 0, inFlight[family]);
      w.maxInFlightAll = Math.max(w.maxInFlightAll, inFlightAll);
      return answer(family, rows, true).then((out) => {
        inFlight[family] -= 1;
        inFlightAll -= 1;
        return out;
      });
    },
    async upsert() {
      return [];
    },
    now: () => now,
    sleep: async () => undefined,
    schedule: () => undefined,
  };
  return w;
}

function emptyRows(family: HudFamily, n: number): HudStoredRow[] {
  const out: HudStoredRow[] = [];
  for (let i = 1; i <= n; i++)
    out.push({
      user_id: U(family, i),
      family,
      version: 1,
      hands: 0,
      wm_ms: -1,
      rev: 1,
      profile: emptyHudProfile(U(family, i), family),
    });
  return out.sort((a, b) => (a.user_id < b.user_id ? -1 : 1));
}
function productionShape(only?: HudFamily): Record<string, HudStoredRow[]> {
  const out: Record<string, HudStoredRow[]> = {};
  for (const f of FAMILIES) out[f] = !only || only === f ? emptyRows(f, PRODUCTION[f].rows) : [];
  return out;
}
const BYTES = Object.fromEntries(FAMILIES.map((f) => [f, PRODUCTION[f].bytes]));

/** the production arming: the Omaha HUD on and an NLH river consumer on (holdemRiverBluffIsPricedOnPeople) */
function boot(w: World): OpponentHudStore {
  const store = new OpponentHudStore(w.deps);
  store.setOmahaConsumer(true);
  store.setNlhRiverConsumer(true);
  store.setArmed(true);
  return store;
}
const allReady = (store: OpponentHudStore, family: HudFamily, n: number) => {
  for (let i = 1; i <= n; i++) if (!store.ready(U(family, i), family)) return false;
  return true;
};

describe('opponent HUD boot: every family loads on its own chain', () => {
  it('the production arming boots PLO4, PLO5 and NLH', () => {
    const w = world(productionShape(), BYTES);
    const store = boot(w);
    expect([...store.bootFamilies()].sort()).toEqual(['nlh', 'plo4', 'plo5']);
  });

  it.each(FAMILIES.map((f) => [f]))(
    'GUARD: with the %s read hung, every other family is fully ready',
    async (hung) => {
      const w = world(productionShape(), BYTES, { hang: [hung] });
      const store = boot(w);
      await w.drain();
      for (const f of FAMILIES)
        expect([f, allReady(store, f, PRODUCTION[f].rows)]).toEqual([f, f !== hung]);
    }
  );

  it('BUDGET: a family takes exactly as long with the other families as alone, and its first page is ready inside five seconds', async () => {
    const together = world(productionShape(), BYTES);
    const store = boot(together);
    await together.drain();
    const all = store.lastBoot!;
    expect(all).not.toBeNull();
    for (const f of FAMILIES) {
      const alone = world(productionShape(f), BYTES);
      const solo = boot(alone);
      await alone.drain();
      const a = all.families[f]!;
      const s = solo.lastBoot!.families[f]!;
      expect([f, a.loaded]).toEqual([f, PRODUCTION[f].rows]);
      // independence, as a number: the other 2,187 (or 2,283) rows add nothing to this family's boot
      expect([f, a.firstReadyMs, a.doneMs]).toEqual([f, s.firstReadyMs, s.doneMs]);
      expect(a.failed).toBe(false);
      expect(a.firstReadyMs!).toBeLessThanOrEqual(BOOT_READY_BUDGET_MS);
    }
    expect(all.firstReadyMs!).toBeLessThanOrEqual(BOOT_READY_BUDGET_MS);
    // the sequential chain this replaces finished NLH after PLO4 and PLO5; the sum must not come back
    const { plo4, plo5, nlh } = all.families;
    expect(nlh!.doneMs!).toBeLessThan(plo4!.doneMs! + plo5!.doneMs!);
  });

  it.each(FAMILIES.map((f) => [f]))(
    "BUDGET: a %s table's nine seats are ready inside five seconds while every boot read is still hung",
    async (family) => {
      // the table's seats are loaded by their own seat event; no boot page of any family ever answers here
      const stored = productionShape();
      const w = world(stored, BYTES);
      const hungRecent: OpponentHudStoreDeps['recent'] = () => new Promise(() => {});
      w.deps.recent = hungRecent;
      const store = boot(w);
      const seats = Array.from({ length: 9 }, (_, i) => U(family, 100 + i));
      store.warm(seats, family, 'sit');
      await w.drain();
      for (const u of seats) expect(store.ready(u, family)).toBe(true);
      expect(w.now() - T0).toBeLessThanOrEqual(BOOT_READY_BUDGET_MS);
      // and nothing else of that family came from anywhere
      expect(store.ready(U(family, 1), family)).toBe(false);
    }
  );

  it('BOUNDED: one page in flight per family, never more rows than HUD_BOOT_PAGE_ROWS, never more pages than the cap', async () => {
    const w = world(productionShape(), BYTES);
    const store = boot(w);
    await w.drain();
    expect(HUD_BOOT_PAGE_ROWS).toBeLessThanOrEqual(100);
    expect(HUD_BOOT_PAGE_ROWS * HUD_BOOT_MAX_PAGES).toBe(20_000);
    for (const f of FAMILIES) {
      expect([f, w.maxInFlight[f]]).toEqual([f, 1]);
      const calls = w.calls.filter((c) => c.family === f);
      expect(calls.every((c) => c.limit === HUD_BOOT_PAGE_ROWS)).toBe(true);
      expect(calls.length).toBe(Math.ceil(PRODUCTION[f].rows / HUD_BOOT_PAGE_ROWS));
      // the largest page, in bytes: about 5.7 MB (it was about 28 MB at 500 rows)
      expect(HUD_BOOT_PAGE_ROWS * PRODUCTION[f].bytes).toBeLessThan(6_000_000);
    }
    expect(w.maxInFlightAll).toBeLessThanOrEqual(FAMILIES.length);
    expect(store.lastBoot!.families.nlh!.pages).toBe(13);
  });

  it('BOUNDED: a database that answers the same full page for ever is read twice, not for ever', async () => {
    const stored = productionShape();
    const w = world(stored, BYTES);
    let pages = 0;
    w.deps.recent = async (family) => {
      pages += 1;
      return stored[family].slice(0, HUD_BOOT_PAGE_ROWS);
    };
    enableBrainTelemetry();
    drainFires();
    boot(w);
    await w.drain();
    expect(pages).toBe(2 * FAMILIES.length);
    const fires = new Map(drainFires().map((f) => [f.feature, f.fires]));
    expect(fires.get('opponent_hud_prewarm_cursor_stalled_seen')).toBe(FAMILIES.length);
  });

  it('COUNTED: the flush receipts carry the profiles loaded and the readiness of every family', async () => {
    const w = world(productionShape(), BYTES);
    enableBrainTelemetry();
    drainFires();
    const store = boot(w);
    await w.drain();
    const fires = new Map(drainFires().map((f) => [f.feature, f.fires]));
    let readyAll = 0;
    for (const f of FAMILIES) {
      expect([f, fires.get(`opponent_hud_boot_loaded_${f}_seen`)]).toEqual([f, PRODUCTION[f].rows]);
      const perFamily = [...fires].filter(([k]) =>
        k.startsWith(`opponent_hud_ready_boot_${f}_ms_`)
      );
      expect(perFamily.reduce((a, [, n]) => a + n, 0)).toBe(PRODUCTION[f].rows);
      expect(
        [...fires.keys()].filter((k) => k.startsWith(`opponent_hud_boot_done_${f}_ms_`))
      ).toHaveLength(1);
      expect(
        [...fires.keys()].filter((k) => k.startsWith(`opponent_hud_boot_first_ready_${f}_ms_`))
      ).toHaveLength(1);
      readyAll += PRODUCTION[f].rows;
    }
    // the all-family line that was the only one before is unchanged in meaning: one per profile
    const total = [...fires]
      .filter(([k]) => /^opponent_hud_ready_boot_ms_/.test(k))
      .reduce((a, [, n]) => a + n, 0);
    expect(total).toBe(readyAll);
    expect(
      [...fires.keys()].filter((k) => /^opponent_hud_boot_first_ready_ms_/.test(k))
    ).toHaveLength(1);
    // every per-boot key this change adds is an occurrence counter (a quiet bucket or family is normal): *_seen
    const added = [...fires.keys()].filter((k) =>
      /^opponent_hud_(boot_(loaded|done|first_ready)_|ready_boot_(plo4|plo5|nlh)_)/.test(k)
    );
    expect(added.length).toBeGreaterThanOrEqual(13);
    for (const k of added) expect(k.endsWith('_seen')).toBe(true);
    expect(fires.get('opponent_hud_event_boot')).toBe(1);
    expect(fires.get('opponent_hud_prewarm_failed')).toBeUndefined();
    expect(store.lastBoot!.families.plo4!.loaded).toBe(PRODUCTION.plo4.rows);
  });

  it('COUNTED: a family whose read fails is named, and the others are untouched', async () => {
    const stored = productionShape();
    const w = world(stored, BYTES);
    const real = w.deps.recent;
    w.deps.recent = (family, since, after, limit, signal) =>
      family === 'plo5'
        ? Promise.reject(new Error('down'))
        : real(family, since, after, limit, signal);
    enableBrainTelemetry();
    drainFires();
    const store = boot(w);
    await w.drain();
    const fires = new Map(drainFires().map((f) => [f.feature, f.fires]));
    expect(fires.get('opponent_hud_prewarm_failed_plo5_seen')).toBe(1);
    expect(fires.get('opponent_hud_prewarm_failed')).toBe(1);
    expect(store.lastBoot!.families.plo5).toMatchObject({ loaded: 0, failed: true });
    expect(allReady(store, 'plo4', PRODUCTION.plo4.rows)).toBe(true);
    expect(allReady(store, 'nlh', PRODUCTION.nlh.rows)).toBe(true);
  });
});

describe('opponent HUD boot: what is loaded does not depend on which family answers first', () => {
  function hand(family: HudFamily, id: number, a: string, b: string) {
    return {
      id: `30000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
      created_at: new Date(T0 - 86_400_000 + id * 1000).toISOString(),
      game_variant: family,
      tournament_id: null,
      big_blind: 2,
      button_seat: 1,
      players: [
        { seat: 1, userId: a, stack: 400 },
        { seat: 2, userId: b, stack: 400 },
      ],
      actions: [
        { seat: 1, userId: a, stage: 'preflop', action: 'sb', amount: 1 },
        { seat: 2, userId: b, stage: 'preflop', action: 'bb', amount: 2 },
        { seat: 1, userId: a, stage: 'preflop', action: 'raise', amount: 6 },
        id % 3 === 0
          ? { seat: 2, userId: b, stage: 'preflop', action: 'call', amount: 4 }
          : { seat: 2, userId: b, stage: 'preflop', action: 'fold', amount: 0 },
      ],
      community_cards: [],
      showdown: [],
      winners: [{ userId: a, amount: 8 }],
    };
  }
  /** 230 players a family (three boot pages), each with his own number of real applied hands */
  function played(): Record<string, HudStoredRow[]> {
    const out: Record<string, HudStoredRow[]> = {};
    let id = 1;
    for (const f of FAMILIES) {
      out[f] = [];
      for (let i = 1; i <= 230; i++) {
        const p = emptyHudProfile(U(f, i), f);
        for (let h = 0; h < 1 + (i % 7); h++) {
          const rec = handRecordFromRow(hand(f, id++, U(f, i), U(f, 9000 + (i % 5))));
          expect(typeof rec).not.toBe('string');
          applyHudHand(p, rec as HudHandRecord);
        }
        out[f].push({
          user_id: U(f, i),
          family: f,
          version: 1,
          hands: p.hands,
          wm_ms: p.wm,
          rev: 1,
          profile: p,
        });
      }
      out[f].sort((a, b) => (a.user_id < b.user_id ? -1 : 1));
    }
    return out;
  }
  const packets = (store: OpponentHudStore) =>
    FAMILIES.flatMap((f) =>
      (['preflop', 'flop', 'turn', 'river'] as const).map((street) =>
        JSON.stringify(
          store.packetFor({
            family: f,
            cash: true,
            heroId: U(f, 9999),
            opponentIds: Array.from({ length: 230 }, (_, i) => U(f, i + 1)),
            street,
            atMs: T0,
            bigBlind: 2,
          })
        )
      )
    );

  it('IDENTICAL: the packets of every family are the same for every arrival order and for the seat-event load', async () => {
    const orders: (readonly HudFamily[])[] = [
      ['plo4', 'plo5', 'nlh'],
      ['nlh', 'plo5', 'plo4'],
      ['plo5', 'nlh', 'plo4'],
    ];
    const seen: string[][] = [];
    for (const order of orders) {
      const w = world(played(), {}, { order });
      const store = boot(w);
      await w.drain();
      for (const f of FAMILIES) expect(store.lastBoot!.families[f]!.loaded).toBe(230);
      seen.push(packets(store));
    }
    // the load a seat event makes (deps.read), with no boot page ever answering
    const w = world(played(), {});
    w.deps.recent = () => new Promise(() => {});
    const store = boot(w);
    for (const f of FAMILIES)
      store.warm(
        Array.from({ length: 230 }, (_, i) => U(f, i + 1)),
        f,
        'sit'
      );
    await w.drain();
    seen.push(packets(store));
    expect(seen[0]).toHaveLength(12);
    // a packet that names its opponents (not the empty one a cold store gives)
    expect(seen[0][0].length).toBeGreaterThan(5_000);
    for (const other of seen.slice(1)) expect(other).toEqual(seen[0]);
  });
});
