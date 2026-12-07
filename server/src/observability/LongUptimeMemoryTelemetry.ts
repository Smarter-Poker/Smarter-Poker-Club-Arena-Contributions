/**
 * ═══════════════════════════════════════════════════════════════════════════
 * LONG-UPTIME MEMORY TELEMETRY (/health, read-only, bounded O(1))
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Tracks process RSS and V8 heap growth from boot baseline across multi-day
 * engine uptimes. Uses O(1) memory (scalar counters only, no sample history
 * arrays or background timers) and samples on demand when /health is scraped.
 *
 * Read-only diagnostic; never throws and never alters dealer routing readiness.
 */

export interface MemoryUsageReading {
  readonly rss: number;
  readonly heapUsed: number;
  readonly heapTotal: number;
  readonly external: number;
  readonly arrayBuffers?: number;
}

export interface LongUptimeMemorySnapshot {
  readonly bootAtMs: number;
  readonly sampledAtMs: number;
  readonly uptimeHours: number;
  readonly sampleCount: number;
  readonly baselineRssMb: number;
  readonly baselineHeapUsedMb: number;
  readonly currentRssMb: number;
  readonly currentHeapUsedMb: number;
  readonly currentHeapTotalMb: number;
  readonly currentExternalMb: number;
  readonly peakRssMb: number;
  readonly peakHeapUsedMb: number;
  readonly rssDeltaMb: number;
  readonly heapDeltaMb: number;
}

export interface LongUptimeMemoryTelemetryOptions {
  readonly now?: () => number;
  readonly readMemory?: () => MemoryUsageReading;
}

const BYTES_PER_MB = 1024 * 1024;
const MS_PER_HOUR = 3_600_000;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function bytesToMb(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return round2(bytes / BYTES_PER_MB);
}

export class LongUptimeMemoryTelemetry {
  private readonly now: () => number;
  private readonly readMemory: () => MemoryUsageReading;

  private bootAtMs = 0;
  private sampledAtMs = 0;
  private sampleCount = 0;
  private baselineRssMb = 0;
  private baselineHeapUsedMb = 0;
  private currentRssMb = 0;
  private currentHeapUsedMb = 0;
  private currentHeapTotalMb = 0;
  private currentExternalMb = 0;
  private peakRssMb = 0;
  private peakHeapUsedMb = 0;

  constructor(options: LongUptimeMemoryTelemetryOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.readMemory = options.readMemory ?? (() => process.memoryUsage());
    this.initBaseline();
  }

  private initBaseline(): void {
    const ts = this.now();
    const mem = this.readMemory();
    const rssMb = bytesToMb(mem.rss);
    const heapUsedMb = bytesToMb(mem.heapUsed);
    this.bootAtMs = ts;
    this.sampledAtMs = ts;
    this.sampleCount = 1;
    this.baselineRssMb = rssMb;
    this.baselineHeapUsedMb = heapUsedMb;
    this.currentRssMb = rssMb;
    this.currentHeapUsedMb = heapUsedMb;
    this.currentHeapTotalMb = bytesToMb(mem.heapTotal);
    this.currentExternalMb = bytesToMb(mem.external);
    this.peakRssMb = rssMb;
    this.peakHeapUsedMb = heapUsedMb;
  }

  sample(): LongUptimeMemorySnapshot {
    const ts = this.now();
    const mem = this.readMemory();
    const rssMb = bytesToMb(mem.rss);
    const heapUsedMb = bytesToMb(mem.heapUsed);
    this.sampledAtMs = ts;
    this.sampleCount += 1;
    this.currentRssMb = rssMb;
    this.currentHeapUsedMb = heapUsedMb;
    this.currentHeapTotalMb = bytesToMb(mem.heapTotal);
    this.currentExternalMb = bytesToMb(mem.external);
    if (rssMb > this.peakRssMb) this.peakRssMb = rssMb;
    if (heapUsedMb > this.peakHeapUsedMb) this.peakHeapUsedMb = heapUsedMb;
    return this.buildSnapshot();
  }

  snapshot(): LongUptimeMemorySnapshot {
    return this.buildSnapshot();
  }

  resetForTest(): void {
    this.initBaseline();
  }

  private buildSnapshot(): LongUptimeMemorySnapshot {
    const uptimeMs = Math.max(0, this.sampledAtMs - this.bootAtMs);
    return Object.freeze({
      bootAtMs: this.bootAtMs,
      sampledAtMs: this.sampledAtMs,
      uptimeHours: round2(uptimeMs / MS_PER_HOUR),
      sampleCount: this.sampleCount,
      baselineRssMb: this.baselineRssMb,
      baselineHeapUsedMb: this.baselineHeapUsedMb,
      currentRssMb: this.currentRssMb,
      currentHeapUsedMb: this.currentHeapUsedMb,
      currentHeapTotalMb: this.currentHeapTotalMb,
      currentExternalMb: this.currentExternalMb,
      peakRssMb: this.peakRssMb,
      peakHeapUsedMb: this.peakHeapUsedMb,
      rssDeltaMb: round2(this.currentRssMb - this.baselineRssMb),
      heapDeltaMb: round2(this.currentHeapUsedMb - this.baselineHeapUsedMb),
    });
  }
}

export const longUptimeMemoryTelemetry = new LongUptimeMemoryTelemetry();

export function longUptimeMemoryHealth(): LongUptimeMemorySnapshot {
  return longUptimeMemoryTelemetry.sample();
}

export function resetLongUptimeMemoryForTest(): void {
  longUptimeMemoryTelemetry.resetForTest();
}
