/**
 * The process publishes its own weight (2026-09-14). Before this the engine
 * exported 1,134 metric lines and none of them said how much memory it used;
 * the release train was refused 11 of 14 times overnight on host memory and
 * the only witness was an SSH session. These tests pin the sampler, its
 * cache, the /health block, and - the part that matters for an alert - that
 * the always-on registry carries every memory gauge from the first scrape.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  buildMemoryHealthBreakdown,
  sampleProcessMemory,
  processMemoryHealth,
  readMainArenaBytesFromPath,
  resetProcessMemorySampleForTests,
  type ProcessMemorySample,
} from './processMemory.js';
import { alwaysOnPrometheusLines, alwaysOnRegistry } from './engineInstruments.js';

const MEMORY_GAUGES = [
  'poker_engine_process_rss_bytes',
  'poker_engine_heap_used_bytes',
  'poker_engine_heap_total_bytes',
  'poker_engine_heap_limit_bytes',
  'poker_engine_memory_constraint_bytes',
  'poker_engine_available_memory_bytes',
  'poker_engine_external_bytes',
  'poker_engine_array_buffers_bytes',
  'poker_engine_native_main_arena_bytes',
  'poker_engine_rss_anon_bytes',
  'poker_engine_threads',
] as const;

describe('sampleProcessMemory', () => {
  beforeEach(() => resetProcessMemorySampleForTests());

  it('reads the V8 numbers from the live process', () => {
    const s = sampleProcessMemory();
    expect(s.rssBytes).toBeGreaterThan(0);
    expect(s.heapLimitBytes).toBeGreaterThan(s.heapUsedBytes);
    expect(s.hostTotalBytes).toBeGreaterThan(0);
    expect(s.availableBytes).toBeGreaterThanOrEqual(-1);
    expect(s.constrainedBytes === -1 || s.constrainedBytes > 0).toBe(true);
    expect(s.heapTotalBytes).toBeGreaterThan(0);
    expect(s.heapUsedBytes).toBeGreaterThan(0);
    expect(s.heapUsedBytes).toBeLessThanOrEqual(s.heapTotalBytes);
    expect(s.rssBytes).toBeGreaterThan(s.heapUsedBytes);
    expect(s.externalBytes).toBeGreaterThanOrEqual(0);
    expect(s.arrayBuffersBytes).toBeGreaterThanOrEqual(0);
  });

  it('the /proc numbers are either real or -1, never absent and never NaN', () => {
    const s = sampleProcessMemory();
    for (const k of ['nativeMainArenaBytes', 'rssAnonBytes', 'threads'] as const) {
      expect(Number.isFinite(s[k]), k).toBe(true);
      expect(s[k] === -1 || s[k] > 0, `${k}=${s[k]}`).toBe(true);
    }
    if (process.platform === 'linux') {
      // On Linux /proc/self/status is always readable by the process itself.
      expect(s.rssAnonBytes).toBeGreaterThan(0);
      expect(s.threads).toBeGreaterThan(0);
      expect(s.nativeMainArenaBytes).toBeGreaterThan(0);
    }
  });

  it('caches for five seconds so a burst of readers shares one /proc read', () => {
    let t = 1_000_000;
    const first = sampleProcessMemory(() => t);
    t += 4_999;
    expect(sampleProcessMemory(() => t)).toBe(first);
    t += 1;
    const second = sampleProcessMemory(() => t);
    expect(second).not.toBe(first);
    expect(second.sampledAt).toBe(t);
  });

  it('refreshes after a backward wall-clock correction instead of retaining a future sample', () => {
    const first = sampleProcessMemory(() => 3_600_000);
    const corrected = sampleProcessMemory(() => 1_000);
    expect(corrected).not.toBe(first);
    expect(corrected.sampledAt).toBe(1_000);
    expect(sampleProcessMemory(() => 5_999)).toBe(corrected);
    expect(sampleProcessMemory(() => 6_000)).not.toBe(corrected);
  });

  it('the test seam forgets the cached sample', () => {
    const first = sampleProcessMemory(() => 5);
    resetProcessMemorySampleForTests();
    expect(sampleProcessMemory(() => 5)).not.toBe(first);
  });
});

describe('processMemoryHealth', () => {
  it('rounds to megabytes and turns -1 into null', () => {
    const sample: ProcessMemorySample = {
      rssBytes: 2_147_000_000,
      heapTotalBytes: 900_400_000,
      heapUsedBytes: 650_600_000,
      externalBytes: 40_000_000,
      arrayBuffersBytes: 1_000,
      nativeMainArenaBytes: -1,
      rssAnonBytes: -1,
      threads: -1,
      heapLimitBytes: 4_000_000_000,
      hostTotalBytes: 64_000_000_000,
      constrainedBytes: -1,
      availableBytes: 0,
      sampledAt: 0,
    };
    expect(processMemoryHealth(sample)).toEqual({
      rssMb: 2147,
      heapUsedMb: 651,
      heapTotalMb: 900,
      externalMb: 40,
      arrayBuffersMb: 0,
      nonHeapRssMb: 1247,
      heapLimitMb: 4000,
      hostTotalMb: 64000,
      constrainedMb: null,
      availableMb: 0,
      nodeVersion: process.version,
      nativeMainArenaMb: null,
      rssAnonMb: null,
      threads: null,
    });
  });

  it('keeps the /proc numbers when they are real', () => {
    const sample: ProcessMemorySample = {
      rssBytes: 1_000_000,
      heapTotalBytes: 1_000_000,
      heapUsedBytes: 1_000_000,
      externalBytes: 0,
      arrayBuffersBytes: 0,
      nativeMainArenaBytes: 501_000_000,
      rssAnonBytes: 1_900_000_000,
      threads: 41,
      heapLimitBytes: 4_000_000_000,
      hostTotalBytes: 64_000_000_000,
      constrainedBytes: -1,
      availableBytes: 0,
      sampledAt: 0,
    };
    const h = processMemoryHealth(sample);
    expect(h.nativeMainArenaMb).toBe(501);
    expect(h.rssAnonMb).toBe(1900);
    expect(h.threads).toBe(41);
  });

  it('defaults to a live sample', () => {
    const h = processMemoryHealth();
    expect(h.rssMb).toBeGreaterThan(0);
    expect(h.heapUsedMb).toBeGreaterThan(0);
    expect(h.nonHeapRssMb).toBeGreaterThanOrEqual(0);
    expect(h.arrayBuffersMb).toBeGreaterThanOrEqual(0);
  });

  it('attributes non-heap RSS across resident RAM only and keeps on-disk Horse journal catalog informational', () => {
    const base = processMemoryHealth({
      rssBytes: 8_146_000_000,
      heapTotalBytes: 1_411_000_000,
      heapUsedBytes: 998_000_000,
      externalBytes: 286_000_000,
      arrayBuffersBytes: 64_000_000,
      nativeMainArenaBytes: 470_000_000,
      rssAnonBytes: 8_026_000_000,
      threads: 42,
      heapLimitBytes: 13_086_000_000,
      hostTotalBytes: 65_839_000_000,
      constrainedBytes: -1,
      availableBytes: 51_676_000_000,
      sampledAt: 0,
    });
    const breakdown = buildMemoryHealthBreakdown(
      base,
      [
        { isolateMemory: { heapTotalBytes: 510_000_000, heapUsedBytes: 380_000_000 } },
        { isolateMemory: { heapTotalBytes: 490_000_000, heapUsedBytes: 320_000_000 } },
        { isolateMemory: null },
      ],
      1_375_000_000
    );
    expect(breakdown.arrayBuffersMb).toBe(64);
    expect(breakdown.nonHeapRssMb).toBe(6735);
    expect(breakdown.workerPoolEstimatedMb).toBe(1000);
    expect(breakdown.workerPoolHeapUsedMb).toBe(700);
    expect(breakdown.workerPoolSampledShards).toBe(2);
    expect(breakdown.horseJournalCatalogMb).toBe(1375);
    expect(breakdown.horseJournalCatalogDiskMb).toBe(1375);
    // On-disk SQLite catalog bytes must NEVER be subtracted from process RAM nonHeapRssMb.
    expect(breakdown.unattributedNonHeapMb).toBe(6735 - 286 - 1000);

    // Even when the on-disk journal catalog exceeds total nonHeapRssMb (e.g. 12 GB on disk),
    // unattributedNonHeapMb must NOT be clamped to 0 and hide native memory leaks.
    const largeDiskJournal = buildMemoryHealthBreakdown(
      base,
      [{ isolateMemory: { heapTotalBytes: 1_000_000_000, heapUsedBytes: 700_000_000 } }],
      12_000_000_000
    );
    expect(largeDiskJournal.horseJournalCatalogMb).toBe(12_000);
    expect(largeDiskJournal.horseJournalCatalogDiskMb).toBe(12_000);
    expect(largeDiskJournal.unattributedNonHeapMb).toBe(6735 - 286 - 1000);
  });
});

describe('the always-on registry carries the memory gauges', () => {
  it('every memory gauge has a series from import, before any scrape', () => {
    const rendered = alwaysOnRegistry.renderPrometheus();
    for (const name of MEMORY_GAUGES) {
      expect(rendered, name).toMatch(new RegExp(`^# TYPE ${name} gauge$`, 'm'));
      expect(rendered, name).toMatch(new RegExp(`^${name} -?\\d+$`, 'm'));
    }
  });

  it('a scrape refreshes them and the V8 numbers are the live ones', () => {
    resetProcessMemorySampleForTests();
    const lines = alwaysOnPrometheusLines();
    const value = (name: string): number => {
      const line = lines.find((l) => l.startsWith(`${name} `));
      expect(line, name).toBeDefined();
      return Number(line!.split(' ')[1]);
    };
    const rss = value('poker_engine_process_rss_bytes');
    const heapUsed = value('poker_engine_heap_used_bytes');
    const heapTotal = value('poker_engine_heap_total_bytes');
    expect(rss).toBeGreaterThan(0);
    expect(heapUsed).toBeGreaterThan(0);
    expect(heapUsed).toBeLessThanOrEqual(heapTotal);
    // The sampler and the gauges agree: the scrape published the cached sample.
    const s = sampleProcessMemory();
    expect(rss).toBe(s.rssBytes);
    expect(heapUsed).toBe(s.heapUsedBytes);
    expect(value('poker_engine_heap_limit_bytes')).toBe(s.heapLimitBytes);
    expect(value('poker_engine_memory_constraint_bytes')).toBe(s.constrainedBytes);
    expect(value('poker_engine_available_memory_bytes')).toBe(s.availableBytes);
    expect(value('poker_engine_threads')).toBe(s.threads);
    expect(value('poker_engine_native_main_arena_bytes')).toBe(s.nativeMainArenaBytes);
  });
});

describe('readMainArenaBytesFromPath bounded chunked /proc/self/maps reader (1e532243 Phase 6)', () => {
  it('parses [heap] even when split across a chunk boundary and returns -1 when absent or unreadable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'proc-maps-test-'));
    try {
      // Pad before [heap] so chunkBytes=256 splits the [heap] line itself across chunks.
      const padLines = Array.from(
        { length: 6 },
        (_, i) => `0040${i}000-0040${i + 1}000 r-xp 00000000 08:01 12345 /usr/bin/node\n`
      ).join('');
      const heapLine = '55a000000000-55a038000000 rw-p 00000000 00:00 0          [heap]\n';
      const tail = '7f0000000000-7f0000100000 rw-p 00000000 00:00 0\n'.repeat(20_000);
      const mapsFile = join(dir, 'maps');
      writeFileSync(mapsFile, padLines + heapLine + tail, 'utf8');

      // Exact extent: 0x38000000 = 939,524,096 bytes, found even with a 256-byte chunk split.
      expect(readMainArenaBytesFromPath(mapsFile, 256)).toBe(0x38000000);
      expect(readMainArenaBytesFromPath(mapsFile, 8192)).toBe(0x38000000);

      const noHeapFile = join(dir, 'maps-no-heap');
      writeFileSync(noHeapFile, padLines + tail.slice(0, 4096), 'utf8');
      expect(readMainArenaBytesFromPath(noHeapFile, 256, 2048)).toBe(-1);

      expect(readMainArenaBytesFromPath(join(dir, 'missing-maps'))).toBe(-1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
