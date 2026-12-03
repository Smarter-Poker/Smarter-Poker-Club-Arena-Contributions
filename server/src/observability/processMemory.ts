/**
 * PROCESS MEMORY OBSERVATIONS (2026-09-14)
 *
 * The incident recorded engine RSS growth and refused on-host image builds.
 * Main-isolate V8 usage, whole-process RSS and the [heap] virtual mapping are
 * separate measurements. Their correlation can guide investigation but cannot
 * identify a specific native allocator, thread or allocation owner.
 *
 * The sampler reads process.memoryUsage(), /proc/self/status and /proc/self/maps.
 * It never invokes inspector APIs, queryObjects, heap snapshots or smaps.
 * These synchronous reads are cached for five seconds; that limits frequency,
 * not worst-case duration. Node documents that memoryUsage() can iterate pages.
 * Measure sampler and event-loop latency on a representative replica before
 * claiming a cost bound; never use a live heap traversal to investigate it.
 */

import { closeSync, openSync, readFileSync, readSync } from 'node:fs';
import { getHeapStatistics } from 'node:v8';
import { totalmem } from 'node:os';

/** Bounded chunk size for streaming `/proc/self/maps` until `[heap]` is found. */
export const PROC_MAPS_READ_CHUNK_BYTES = 8_192;
/** Hard byte ceiling so a non-brk allocator without `[heap]` cannot stall the loop. */
export const PROC_MAPS_SCAN_LIMIT_BYTES = 512 * 1024;

export interface ProcessMemorySample {
  /** Resident set size of the whole process, every isolate and every arena. */
  rssBytes: number;
  /** V8 main-isolate heap, committed and used. */
  heapTotalBytes: number;
  heapUsedBytes: number;
  /** Actual main-isolate limit, distinct from allocated heapTotal. */
  heapLimitBytes: number;
  hostTotalBytes: number;
  /** Node/libuv OS-imposed constraint; -1 means unknown or unconstrained. */
  constrainedBytes: number;
  /** Node/libuv available process memory; -1 if unavailable. */
  availableBytes: number;
  /** Memory V8 knows about outside its heap (Buffers, bound C++ objects). */
  externalBytes: number;
  arrayBuffersBytes: number;
  /**
   * Virtual extent of the Linux [heap] mapping, commonly the brk heap.
   * This is not per-mapping RSS, allocated bytes, a historical maximum, or
   * proof of main-thread/TLS ownership. It can shrink and resident pages
   * can change without a matching extent change. -1 when unavailable.
   * The public metric name is retained for compatibility.
   */
  nativeMainArenaBytes: number;
  /** Anonymous RSS (everything that is not file-backed). -1 when unreadable. */
  rssAnonBytes: number;
  /** OS threads in the process (worker isolates, libuv, V8 helpers). -1 when unreadable. */
  threads: number;
  sampledAt: number;
}

function readProcStatus(): { rssAnon: number; threads: number } {
  try {
    const text = readFileSync('/proc/self/status', 'utf8');
    const anon = /^RssAnon:\s+(\d+)\s+kB/m.exec(text);
    const threads = /^Threads:\s+(\d+)/m.exec(text);
    return {
      rssAnon: anon ? Number(anon[1]) * 1024 : -1,
      threads: threads ? Number(threads[1]) : -1,
    };
  } catch {
    return { rssAnon: -1, threads: -1 };
  }
}

/**
 * Current [heap] virtual mapping extent from the VMA list in /proc/self/maps.
 * Avoid smaps and its per-mapping page accounting. The whole-process RSS
 * series must be read separately; this extent cannot stand in for RSS.
 *
 * STREAMED IN BOUNDED CHUNKS (incident 1e532243 Phase 6):
 * Live production /proc/self/maps with 8 worker isolates + 42 threads grows to
 * ~40,000 VMAs (~1.93 MB). Reading the whole file synchronously blocked the
 * main event loop for ~24 ms every 5 seconds even though `[heap]` sits near
 * line 9 (~500 bytes in). Reading 8 KB chunks and stopping immediately on
 * `[heap]` (with a bounded 512 KB ceiling and trailing-line carryover across
 * chunk boundaries) reduces this to <0.05 ms while returning the exact same
 * byte extent.
 */
export function readMainArenaBytesFromPath(
  mapsPath = '/proc/self/maps',
  chunkBytes = PROC_MAPS_READ_CHUNK_BYTES,
  scanLimitBytes = PROC_MAPS_SCAN_LIMIT_BYTES
): number {
  let fd: number | null = null;
  try {
    fd = openSync(mapsPath, 'r');
    const buf = Buffer.allocUnsafe(Math.max(256, chunkBytes));
    let totalRead = 0;
    let carry = '';
    const heapLineRe = /^([0-9a-f]+)-([0-9a-f]+) .*\[heap\]\s*$/;
    while (totalRead < scanLimitBytes) {
      const toRead = Math.min(buf.length, scanLimitBytes - totalRead);
      const n = readSync(fd, buf, 0, toRead, null);
      if (n <= 0) break;
      totalRead += n;
      const text = carry + buf.toString('utf8', 0, n);
      let lineStart = 0;
      for (;;) {
        const nl = text.indexOf('\n', lineStart);
        if (nl === -1) break;
        const line = text.slice(lineStart, nl);
        if (line.includes('[heap]')) {
          const match = heapLineRe.exec(line);
          if (match) {
            const bytes = Number.parseInt(match[2], 16) - Number.parseInt(match[1], 16);
            return Number.isFinite(bytes) && bytes >= 0 ? bytes : -1;
          }
        }
        lineStart = nl + 1;
      }
      carry = text.slice(lineStart);
      if (carry.length > 4096) carry = carry.slice(-4096);
    }
    if (carry.includes('[heap]')) {
      const match = heapLineRe.exec(carry);
      if (match) {
        const bytes = Number.parseInt(match[2], 16) - Number.parseInt(match[1], 16);
        return Number.isFinite(bytes) && bytes >= 0 ? bytes : -1;
      }
    }
    return -1;
  } catch {
    return -1;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* ignore close failure on /proc descriptor */
      }
    }
  }
}

function readMainArenaBytes(): number {
  return readMainArenaBytesFromPath('/proc/self/maps');
}

function memoryScalar(read: () => number, zeroIsUnknown = false): number {
  try {
    const value = read();
    return Number.isSafeInteger(value) && value >= 0 && (!zeroIsUnknown || value > 0) ? value : -1;
  } catch {
    return -1;
  }
}

let last: ProcessMemorySample | null = null;
const CACHE_MS = 5_000;

/**
 * One sample, cached for five seconds so a burst of /health and /metrics
 * readers shares a single /proc read.
 */
export function sampleProcessMemory(now: () => number = Date.now): ProcessMemorySample {
  const at = now();
  if (last && at >= last.sampledAt && at - last.sampledAt < CACHE_MS) return last;
  const mu = process.memoryUsage();
  const status = readProcStatus();
  last = {
    rssBytes: mu.rss,
    heapTotalBytes: mu.heapTotal,
    heapUsedBytes: mu.heapUsed,
    heapLimitBytes: memoryScalar(() => getHeapStatistics().heap_size_limit, true),
    hostTotalBytes: memoryScalar(() => totalmem(), true),
    constrainedBytes: memoryScalar(() => process.constrainedMemory(), true),
    availableBytes: memoryScalar(() => process.availableMemory()),
    externalBytes: mu.external,
    arrayBuffersBytes: mu.arrayBuffers,
    nativeMainArenaBytes: readMainArenaBytes(),
    rssAnonBytes: status.rssAnon,
    threads: status.threads,
    sampledAt: at,
  };
  return last;
}

/** Test seam: forget the cached sample. */
export function resetProcessMemorySampleForTests(): void {
  last = null;
}

/** The /health block: megabytes, rounded, because a human reads this one. */
export interface ProcessMemoryHealth {
  rssMb: number;
  heapUsedMb: number;
  heapTotalMb: number;
  externalMb: number;
  arrayBuffersMb: number;
  nonHeapRssMb: number;
  heapLimitMb: number | null;
  hostTotalMb: number | null;
  constrainedMb: number | null;
  availableMb: number | null;
  nodeVersion: string;
  nativeMainArenaMb: number | null;
  rssAnonMb: number | null;
  threads: number | null;
}

export interface ProcessMemoryHealthBreakdown extends ProcessMemoryHealth {
  /** Sum of V8 isolate heapTotalBytes reported by live Horse decision worker shards (MB). */
  workerPoolEstimatedMb: number | null;
  /** Sum of V8 isolate heapUsedBytes reported by live Horse decision worker shards (MB). */
  workerPoolHeapUsedMb: number | null;
  /** Number of decision worker shards contributing valid isolateMemory samples. */
  workerPoolSampledShards: number;
  /**
   * Informational on-disk Horse decision journal SQLite catalog size (MB), when enabled.
   * Retained for backwards compatibility; NOT resident RAM and never subtracted from
   * `unattributedNonHeapMb`.
   */
  horseJournalCatalogMb: number | null;
  /** Explicit alias for `horseJournalCatalogMb` clarifying on-disk storage (not RSS). */
  horseJournalCatalogDiskMb: number | null;
  /** Remaining non-heap RSS after resident/estimated RAM (`externalMb` and `workerPoolEstimatedMb`) (MB). */
  unattributedNonHeapMb: number;
}

export function processMemoryHealth(
  sample: ProcessMemorySample = sampleProcessMemory()
): ProcessMemoryHealth {
  const mb = (b: number) => Math.round(b / 1e6);
  const rssMb = mb(sample.rssBytes);
  const heapTotalMb = mb(sample.heapTotalBytes);
  return {
    rssMb,
    heapUsedMb: mb(sample.heapUsedBytes),
    heapTotalMb,
    externalMb: mb(sample.externalBytes),
    arrayBuffersMb: mb(sample.arrayBuffersBytes),
    nonHeapRssMb: Math.max(0, rssMb - heapTotalMb),
    heapLimitMb: sample.heapLimitBytes >= 0 ? mb(sample.heapLimitBytes) : null,
    hostTotalMb: sample.hostTotalBytes >= 0 ? mb(sample.hostTotalBytes) : null,
    constrainedMb: sample.constrainedBytes >= 0 ? mb(sample.constrainedBytes) : null,
    availableMb: sample.availableBytes >= 0 ? mb(sample.availableBytes) : null,
    nodeVersion: process.version,
    nativeMainArenaMb: sample.nativeMainArenaBytes >= 0 ? mb(sample.nativeMainArenaBytes) : null,
    rssAnonMb: sample.rssAnonBytes >= 0 ? mb(sample.rssAnonBytes) : null,
    threads: sample.threads >= 0 ? sample.threads : null,
  };
}

/**
 * Enrich `processMemoryHealth()` with zero-syscall attribution from already-sampled
 * worker isolate heaps and Horse decision journal catalog size so operators can
 * immediately explain non-heap RSS without SSHing into the host.
 */
export function buildMemoryHealthBreakdown(
  base: ProcessMemoryHealth,
  workers:
    | ReadonlyArray<{
        isolateMemory?: { heapTotalBytes?: number; heapUsedBytes?: number } | null;
      }>
    | null
    | undefined,
  journalCatalogBytes: number | null | undefined
): ProcessMemoryHealthBreakdown {
  let workerHeapTotalBytes = 0;
  let workerHeapUsedBytes = 0;
  let sampledShards = 0;
  if (Array.isArray(workers)) {
    for (const w of workers) {
      const im = w?.isolateMemory;
      if (
        im &&
        typeof im.heapTotalBytes === 'number' &&
        Number.isFinite(im.heapTotalBytes) &&
        im.heapTotalBytes >= 0
      ) {
        workerHeapTotalBytes += im.heapTotalBytes;
        workerHeapUsedBytes +=
          typeof im.heapUsedBytes === 'number' &&
          Number.isFinite(im.heapUsedBytes) &&
          im.heapUsedBytes >= 0
            ? im.heapUsedBytes
            : 0;
        sampledShards++;
      }
    }
  }
  const workerPoolEstimatedMb = sampledShards > 0 ? Math.round(workerHeapTotalBytes / 1e6) : null;
  const workerPoolHeapUsedMb = sampledShards > 0 ? Math.round(workerHeapUsedBytes / 1e6) : null;
  const horseJournalCatalogMb =
    typeof journalCatalogBytes === 'number' &&
    Number.isFinite(journalCatalogBytes) &&
    journalCatalogBytes >= 0
      ? Math.round(journalCatalogBytes / 1e6)
      : null;
  // On-disk SQLite catalog bytes reside on disk (and OS page cache), not in
  // process RSS. Subtract only resident/estimated process RAM (`externalMb`,
  // `workerPoolEstimatedMb`) so multi-GB journal files never clamp
  // `unattributedNonHeapMb` to 0 and hide real native memory leaks.
  const unattributedNonHeapMb = Math.max(
    0,
    base.nonHeapRssMb - base.externalMb - (workerPoolEstimatedMb ?? 0)
  );
  return {
    ...base,
    workerPoolEstimatedMb,
    workerPoolHeapUsedMb,
    workerPoolSampledShards: sampledShards,
    horseJournalCatalogMb,
    horseJournalCatalogDiskMb: horseJournalCatalogMb,
    unattributedNonHeapMb,
  };
}
