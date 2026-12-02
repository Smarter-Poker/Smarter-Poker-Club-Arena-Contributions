/* INODE BUDGET, INODE FLOOR, AND MICRO-BATCH COALESCING (2026-12-01).
   On engine-01 (22M root inodes), eight shards with maxSegments=2,000,000 and
   immediate 1-2 record flushes accumulated ~1.5M tiny .ndjson.gz files per
   shard (~12-15M inodes, 73% of root, growing +0.5M/day toward check-host-posture's
   85% cutover abort ceiling) even with plentiful free bytes (>100 GiB).
   These tests pin the three-part permanent root-cause fix:
     1. Live-writer micro-batch coalescing (default 250ms, immediate flush at
        16 records / 256 KiB / stop()) packs ~8-10x more records per segment.
     2. Live-writer soft per-shard segment target (500K for legacy shards 0-1
        preserving shard 0's 237,613 Phase 6A/6B hold; 350K for shards 2+;
        3.1M max across 8 shards = 14.1% of 22M inodes) drains existing excess
        via the B1 non-dropping ring drain (RING_RETIRE_LIMIT per append) with
        zero dropped capture and zero hold starvation.
     3. Filesystem inode floor (40% free inodes default) causes the 72h byte
        guarantee to yield alongside diskFloorBytes if host inodes ever tighten. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HORSE_JOURNAL_ARCHIVE_SEGMENTS,
  HORSE_JOURNAL_BATCH_COALESCE_BYTES,
  HORSE_JOURNAL_BATCH_COALESCE_MS,
  HORSE_JOURNAL_MAX_BATCH_COALESCE_MS,
  HORSE_JOURNAL_RETENTION_DISK_FLOOR_INODE_PCT,
  HORSE_JOURNAL_WRITER_ADDITIONAL_TARGET_SEGMENTS,
  HORSE_JOURNAL_WRITER_TARGET_SEGMENTS,
  archiveRecordCap,
  horseJournalByteQuotaVerdict,
  horseJournalHoldBudget,
  runtimeHorseJournalArchiveOptions,
  runtimeHorseJournalBatchCoalesceMs,
  runtimeHorseJournalWriterArchiveOptions,
} from './config.js';
import { HorseDecisionJournalStore } from './store.js';
import { journalHash, makeHorseJournalRecord, type HorseJournalRecord } from './record.js';
import { HorseDecisionJournalPublisher, type HorseJournalWorker } from '../HorseDecisionJournal.js';

const H = 3_600_000;
const GiB = 1024 * 1024 * 1024;
const folders: string[] = [];
const stores: HorseDecisionJournalStore[] = [];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const s of stores.splice(0))
    try {
      s.close();
    } catch {
      /* closed */
    }
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true });
});

const rec = (sequence: number, atMs = 1_000 + sequence): HorseJournalRecord =>
  makeHorseJournalRecord(
    {
      producerId: '10000000-0000-4000-8000-000000000091',
      sequence,
      atMs,
      sourceRelease: null,
      kind: 'decision',
      handKey: journalHash(`inode-hand-${sequence}`),
      turnKey: journalHash(`inode-turn-${sequence}`),
    },
    { pad: 'x'.repeat(180 + (sequence % 50)) }
  );

class FakeWorker implements HorseJournalWorker {
  readonly sent: unknown[] = [];
  private readonly listeners = new Map<string, (value: unknown) => void>();
  readonly terminate = vi.fn(async () => 0);
  postMessage(message: unknown) {
    this.sent.push(message);
  }
  on(event: string, callback: (value: unknown) => void) {
    this.listeners.set(event, callback);
  }
  emit(message: unknown) {
    this.listeners.get('message')?.(message);
  }
}

describe('live writer inode budget and coalescing configuration', () => {
  it('bounds 8 shards well below 30% of a 22M-inode filesystem while preserving holds and record cap', () => {
    expect(HORSE_JOURNAL_ARCHIVE_SEGMENTS).toBe(2_000_000);
    expect(HORSE_JOURNAL_WRITER_TARGET_SEGMENTS).toBe(500_000);
    expect(HORSE_JOURNAL_WRITER_ADDITIONAL_TARGET_SEGMENTS).toBe(350_000);
    expect(HORSE_JOURNAL_RETENTION_DISK_FLOOR_INODE_PCT).toBe(40);

    const shardTargets = Array.from({ length: 8 }, (_, index) =>
      runtimeHorseJournalWriterArchiveOptions('/j', {}, { index })
    );
    expect(shardTargets[0]!.targetMaxSegments).toBe(500_000);
    expect(shardTargets[1]!.targetMaxSegments).toBe(500_000);
    for (let i = 2; i < 8; i++) expect(shardTargets[i]!.targetMaxSegments).toBe(350_000);
    for (const s of shardTargets) {
      expect(s.maxSegments).toBe(HORSE_JOURNAL_ARCHIVE_SEGMENTS);
      expect(s.diskFloorInodePct).toBe(40);
    }

    const totalEightShardSegments = shardTargets.reduce(
      (n, s) => n + (s.targetMaxSegments ?? 0),
      0
    );
    expect(totalEightShardSegments).toBe(3_100_000);
    expect(totalEightShardSegments / 22_000_000).toBeLessThan(0.15);

    // Shard 0's 237,613 Phase 6A/6B held segments fit comfortably inside shard 0's target and hold budget.
    expect(
      horseJournalHoldBudget(shardTargets[0]!.maxBytes, shardTargets[0]!.maxSegments).segments
    ).toBeGreaterThanOrEqual(237_613);
    expect(shardTargets[0]!.targetMaxSegments!).toBeGreaterThan(237_613 * 2);
    expect(archiveRecordCap(shardTargets[0]!.targetMaxSegments!)).toBe(8_000_000);

    // Readers, tools and tests keep runtimeHorseJournalArchiveOptions free of writer-only knobs.
    const reader = runtimeHorseJournalArchiveOptions('/j', {});
    expect(reader.targetMaxSegments).toBeUndefined();
    expect(reader.diskFloorInodePct).toBeUndefined();
  });

  it('supports environment overrides and rejects malformed inode/coalesce settings', () => {
    expect(
      runtimeHorseJournalWriterArchiveOptions('/j', {
        HORSE_DECISION_JOURNAL_ARCHIVE_TARGET_SEGMENTS: '0',
      }).targetMaxSegments
    ).toBe(0);
    expect(
      runtimeHorseJournalWriterArchiveOptions('/j', {
        HORSE_DECISION_JOURNAL_ARCHIVE_TARGET_SEGMENTS: '250000',
      }).targetMaxSegments
    ).toBe(250_000);
    for (const bad of ['-1', '2000001', '1.5', 'abc'])
      expect(() =>
        runtimeHorseJournalWriterArchiveOptions('/j', {
          HORSE_DECISION_JOURNAL_ARCHIVE_TARGET_SEGMENTS: bad,
        })
      ).toThrow('Invalid Horse archive resource allocation');

    expect(
      runtimeHorseJournalWriterArchiveOptions('/j', {
        HORSE_DECISION_JOURNAL_ARCHIVE_DISK_FLOOR_INODE_PCT: '0',
      }).diskFloorInodePct
    ).toBe(0);
    expect(
      runtimeHorseJournalWriterArchiveOptions('/j', {
        HORSE_DECISION_JOURNAL_ARCHIVE_DISK_FLOOR_INODE_PCT: '35',
      }).diskFloorInodePct
    ).toBe(35);
    for (const bad of ['-1', '96', '1.5', 'abc'])
      expect(() =>
        runtimeHorseJournalWriterArchiveOptions('/j', {
          HORSE_DECISION_JOURNAL_ARCHIVE_DISK_FLOOR_INODE_PCT: bad,
        })
      ).toThrow('Invalid Horse archive resource allocation');

    expect(HORSE_JOURNAL_BATCH_COALESCE_MS).toBe(250);
    expect(HORSE_JOURNAL_MAX_BATCH_COALESCE_MS).toBe(1_000);
    expect(HORSE_JOURNAL_BATCH_COALESCE_BYTES).toBe(256 * 1024);
    expect(runtimeHorseJournalBatchCoalesceMs({})).toBe(250);
    expect(
      runtimeHorseJournalBatchCoalesceMs({ HORSE_DECISION_JOURNAL_BATCH_COALESCE_MS: '0' })
    ).toBe(0);
    expect(
      runtimeHorseJournalBatchCoalesceMs({ HORSE_DECISION_JOURNAL_BATCH_COALESCE_MS: '1000' })
    ).toBe(1000);
    for (const bad of ['-1', '1001', '12.5', 'fast'])
      expect(() =>
        runtimeHorseJournalBatchCoalesceMs({ HORSE_DECISION_JOURNAL_BATCH_COALESCE_MS: bad })
      ).toThrow('Invalid Horse archive resource allocation');
  });
});

describe('horseJournalByteQuotaVerdict inode floor', () => {
  const base = {
    minRetentionMs: 72 * H,
    oldestAgeMs: 12 * H,
    freeBytes: 170 * GiB,
    incomingBytes: 4096,
    diskFloorBytes: 32 * GiB,
    diskFloorInodePct: 40,
    incomingSegments: 1,
  };

  it('keeps young segments when both free bytes and free inodes are above their floors', () => {
    expect(
      horseJournalByteQuotaVerdict({
        ...base,
        totalInodes: 22_000_000,
        freeInodes: 15_000_000, // 68% free (> 40% floor)
      })
    ).toBe('keep');
  });

  it('breaches when free inodes hit or drop below the floor even with 170 GiB free bytes', () => {
    expect(
      horseJournalByteQuotaVerdict({
        ...base,
        totalInodes: 22_000_000,
        freeInodes: 5_940_000, // 27% free (73% used) <= 40% floor
      })
    ).toBe('breach');
    // Boundary: exact floor after accounting for incomingSegments.
    expect(
      horseJournalByteQuotaVerdict({
        ...base,
        totalInodes: 1_000,
        freeInodes: 401, // (401 - 1) / 1000 = 0.40 -> breach
      })
    ).toBe('breach');
    expect(
      horseJournalByteQuotaVerdict({
        ...base,
        totalInodes: 1_000,
        freeInodes: 402, // (402 - 1) / 1000 = 0.401 -> keep
      })
    ).toBe('keep');
  });

  it('breaches fail-closed when inode counts are explicitly unreadable while floor is enabled', () => {
    expect(
      horseJournalByteQuotaVerdict({
        ...base,
        totalInodes: null,
        freeInodes: null,
      })
    ).toBe('breach');
  });
});

describe('HorseDecisionJournalStore soft targetMaxSegments B1 drain', () => {
  it('drains excess existing segments RING_RETIRE_LIMIT at a time without dropping capture or pausing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const dir = mkdtempSync(join(tmpdir(), 'horse-journal-inode-drain-'));
    folders.push(dir);
    const first = new HorseDecisionJournalStore(dir, {
      archive: {
        directory: join(dir, 'archive'),
        maxBytes: 1 << 30,
        maxSegments: 1_000,
        hold: null,
      },
    });
    for (let i = 1; i <= 40; i++) first.append(rec(i));
    expect(first.storageStats().archive!.segments).toBe(40);
    first.close();

    // Reopen with soft targetMaxSegments=10 and ringRetireLimit=8 while maxBytes is huge (1 GiB).
    const drained = new HorseDecisionJournalStore(dir, {
      archive: {
        directory: join(dir, 'archive'),
        maxBytes: 1 << 30,
        maxSegments: 1_000,
        targetMaxSegments: 10,
        minRetentionMs: 72 * H,
        diskFloorBytes: 1,
        ringRetireLimit: 8,
        hold: null,
      },
    });
    stores.push(drained);

    // Every append retires 8 oldest segments and STILL succeeds (net -7 segments/append).
    expect(() => drained.append(rec(41))).not.toThrow();
    expect(drained.storageStats().archive!.segments).toBe(33);
    expect(drained.storageStats().archive!.retiredSegments).toBe(8);
    expect(drained.storageStats().archive!.retentionBreaches).toBe(1);
    expect(
      warn.mock.calls.some((c) => String(c[0]).includes('journal_retention_guarantee_breached'))
    ).toBe(true);

    for (let i = 42; i <= 48; i++) expect(() => drained.append(rec(i))).not.toThrow();
    const after = drained.storageStats().archive!;
    expect(after.segments).toBeLessThanOrEqual(10);
    expect(readdirSync(join(dir, 'archive', 'segments')).length).toBeLessThanOrEqual(10);
    expect(drained.readHand(journalHash('inode-hand-48'))).toHaveLength(1);
  });

  it('never retires held segments and never pauses capture when only held segments exceed soft targetMaxSegments', () => {
    const dir = mkdtempSync(join(tmpdir(), 'horse-journal-inode-hold-'));
    folders.push(dir);
    const first = new HorseDecisionJournalStore(dir, {
      archive: {
        directory: join(dir, 'archive'),
        maxBytes: 1 << 30,
        maxSegments: 100,
        hold: null,
      },
    });
    for (let i = 1; i <= 6; i++) first.append(rec(i, 10_000 + i * 1_000));
    first.close();

    const s = new HorseDecisionJournalStore(dir, {
      archive: {
        directory: join(dir, 'archive'),
        maxBytes: 1 << 30,
        maxSegments: 100,
        targetMaxSegments: 4, // below the 6 held segments
        hold: { fromMs: 10_000, untilMs: 20_000 },
      },
    });
    stores.push(s);
    expect(s.storageStats().archive!.heldSegments).toBe(6);
    // Append still succeeds (soft target yields when nothing unheld can retire) and all 6 held segments survive.
    expect(() => s.append(rec(7, 30_000))).not.toThrow();
    expect(s.storageStats().archive!.heldSegments).toBe(6);
    expect(s.readHand(journalHash('inode-hand-1'))).toHaveLength(1);
    expect(s.readHand(journalHash('inode-hand-7'))).toHaveLength(1);
  });
});

describe('HorseDecisionJournalPublisher micro-batch coalescing', () => {
  it('coalesces bursty records into a single batch within batchCoalesceMs and flushes immediately at 16 records or stop()', async () => {
    vi.useFakeTimers();
    const w = new FakeWorker();
    const p = new HorseDecisionJournalPublisher(w, () => {}, { batchCoalesceMs: 250 });
    w.emit({ type: 'READY' });

    // 5 records arrive within 250ms -> held in queue, 0 worker APPENDs yet.
    for (let i = 1; i <= 5; i++) p.record('decision', `h-${i}`, `t-${i}`, { i });
    expect(w.sent).toHaveLength(0);

    // After 250ms -> single coalesced 5-record batch (1 segment file instead of 5).
    await vi.advanceTimersByTimeAsync(250);
    expect(w.sent).toHaveLength(1);
    const batch1 = (w.sent[0] as { type: string; records: HorseJournalRecord[] }).records;
    expect(batch1).toHaveLength(5);
    w.emit({
      type: 'ACK',
      receipts: batch1.map((r) => ({ eventId: r.eventId, sha256: r.sha256, status: 'recorded' })),
    });

    // 16 records arrive -> full batch dispatches IMMEDIATELY with 0ms wait!
    for (let i = 6; i <= 21; i++) p.record('decision', `h-${i}`, `t-${i}`, { i });
    expect(w.sent).toHaveLength(2);
    const batch2 = (w.sent[1] as { type: string; records: HorseJournalRecord[] }).records;
    expect(batch2).toHaveLength(16);
    w.emit({
      type: 'ACK',
      receipts: batch2.map((r) => ({ eventId: r.eventId, sha256: r.sha256, status: 'recorded' })),
    });

    // 3 records buffered, then stop() -> flushes IMMEDIATELY without waiting 250ms.
    for (let i = 22; i <= 24; i++) p.record('decision', `h-${i}`, `t-${i}`, { i });
    expect(w.sent).toHaveLength(2);
    const stopping = p.stop();
    expect(w.sent).toHaveLength(3);
    const batch3 = (w.sent[2] as { type: string; records: HorseJournalRecord[] }).records;
    expect(batch3).toHaveLength(3);
    w.emit({
      type: 'ACK',
      receipts: batch3.map((r) => ({ eventId: r.eventId, sha256: r.sha256, status: 'recorded' })),
    });
    expect(w.sent[3]).toEqual({ type: 'STOP' });
    w.emit({ type: 'STOPPED' });
    await stopping;
  });

  it('rejects out-of-range or non-integer batchCoalesceMs in HorseDecisionJournalPublisher constructor', async () => {
    for (const bad of [
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      HORSE_JOURNAL_MAX_BATCH_COALESCE_MS + 1,
    ]) {
      const w = new FakeWorker();
      expect(
        () => new HorseDecisionJournalPublisher(w, () => {}, { batchCoalesceMs: bad }),
        `expected RangeError for batchCoalesceMs=${String(bad)}`
      ).toThrow(RangeError);
    }

    // Boundary valid values (0 and HORSE_JOURNAL_MAX_BATCH_COALESCE_MS) construct and stop cleanly.
    for (const valid of [0, HORSE_JOURNAL_MAX_BATCH_COALESCE_MS]) {
      const w = new FakeWorker();
      const p = new HorseDecisionJournalPublisher(w, () => {}, { batchCoalesceMs: valid });
      w.emit({ type: 'READY' });
      const stopping = p.stop();
      w.emit({ type: 'STOPPED' });
      await stopping;
    }
  });
});
