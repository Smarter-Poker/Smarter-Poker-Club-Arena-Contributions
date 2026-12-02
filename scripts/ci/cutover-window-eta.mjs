#!/usr/bin/env node
/**
 * Advisory Cutover Window ETA helper for server/** pull requests.
 *
 * Strictly read-only and non-blocking: computes exact minutes until the next
 * 3-hourly :30 America/Chicago cutover cutoff (DST-aware) compared against the
 * typical Prequalification + Backup cycle time (~52m), writes a concise
 * GitHub Job Summary table, and ALWAYS exits 0 (never a merge gate).
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const CHICAGO_TIME_ZONE = 'America/Chicago';
export const DEFAULT_START_HOURS = Object.freeze([1, 4, 7, 10, 13, 16, 19, 22]);
export const DAILY_START_HOUR = 4;
export const CUTOFF_LEAD_MINUTES = 30;
export const DEFAULT_TYPICAL_CYCLE_MINUTES = 52;
export const THIS_CYCLE_THRESHOLD_MINUTES = 55;
export const NEXT_CYCLE_THRESHOLD_MINUTES = 40;
const HOUR_MS = 3600_000;

const POLICY_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../server/src/maintenance/maintenanceSchedulePolicy.json'
);

const CHICAGO_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: CHICAGO_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function pad2(n) {
  return String(n).padStart(2, '0');
}

function chicagoParts(epochMs) {
  const map = {};
  for (const part of CHICAGO_FMT.formatToParts(new Date(epochMs))) {
    if (part.type !== 'literal') map[part.type] = Number(part.value);
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour === 24 ? 0 : map.hour,
    minute: map.minute,
  };
}

function formatWallClock(parts) {
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)} ${pad2(parts.hour)}:${pad2(parts.minute)} ${CHICAGO_TIME_ZONE}`;
}

export function loadStartHours(read = () => readFileSync(POLICY_PATH, 'utf8')) {
  try {
    const parsed = JSON.parse(read());
    if (
      parsed?.frequency === 'daily' ||
      (parsed?.schema === 'engine-maintenance-schedule/v1' && parsed?.phase1Status !== 'active')
    ) {
      return [DAILY_START_HOUR];
    }
    if (
      Array.isArray(parsed?.startHours) &&
      parsed.startHours.length > 0 &&
      parsed.startHours.every((h) => Number.isInteger(h) && h >= 0 && h <= 23)
    ) {
      return [...parsed.startHours].sort((a, b) => a - b);
    }
  } catch {
    // Fall back cleanly to the canonical 3-hourly start hours.
  }
  return [...DEFAULT_START_HOURS];
}

export function computeCutoverWindowEta(
  nowMs = Date.now(),
  { startHours = loadStartHours(), typicalCycleMinutes = DEFAULT_TYPICAL_CYCLE_MINUTES } = {}
) {
  if (!Number.isFinite(nowMs)) {
    throw new Error('nowMs must be a finite epoch millisecond timestamp');
  }
  const startHourSet = new Set(startHours);
  const nowChicago = chicagoParts(nowMs);
  const candidates = [];
  // Enumerate REAL UTC epoch hours identically to server/src/maintenance/maintenanceSchedule.ts:
  // Chicago's offset is always a whole number of hours, so minute 0 UTC is minute 0 Chicago.
  // Nonexistent spring-forward hours are never invented, and repeated fall-back hours yield
  // ONLY their first occurrence (CDT), skipping the second occurrence (CST).
  const baseHourUtc = Math.floor(nowMs / HOUR_MS) * HOUR_MS;
  for (let offset = -2; offset <= 52; offset += 1) {
    const cycleUtcMs = baseHourUtc + offset * HOUR_MS;
    const cycleParts = chicagoParts(cycleUtcMs);
    if (!startHourSet.has(cycleParts.hour)) continue;
    // Second occurrence of a repeated Fall-Back local hour: not a new slot.
    if (chicagoParts(cycleUtcMs - HOUR_MS).hour === cycleParts.hour) continue;
    const cutoffUtcMs = cycleUtcMs - CUTOFF_LEAD_MINUTES * 60_000;
    const cutoffParts = chicagoParts(cutoffUtcMs);
    candidates.push({
      cycleUtcMs,
      cutoffUtcMs,
      cycleChicago: formatWallClock({
        year: cycleParts.year,
        month: cycleParts.month,
        day: cycleParts.day,
        hour: cycleParts.hour,
        minute: 0,
      }),
      cutoffChicago: formatWallClock(cutoffParts),
    });
  }

  candidates.sort((a, b) => a.cutoffUtcMs - b.cutoffUtcMs);
  const nextIdx = candidates.findIndex((c) => c.cutoffUtcMs > nowMs);
  if (nextIdx === -1) {
    throw new Error('no upcoming cutover window found');
  }
  const next = candidates[nextIdx];
  const following = candidates[nextIdx + 1] || next;
  const minutesUntilCutoff = Math.floor((next.cutoffUtcMs - nowMs) / 60_000);

  let status;
  let guidance;
  if (minutesUntilCutoff >= THIS_CYCLE_THRESHOLD_MINUTES) {
    status = 'THIS CYCLE';
    guidance = `Enough time (${minutesUntilCutoff}m >= ${THIS_CYCLE_THRESHOLD_MINUTES}m) for Prequal + Backup (~${typicalCycleMinutes}m) to certify before ${next.cutoffChicago}.`;
  } else if (minutesUntilCutoff >= NEXT_CYCLE_THRESHOLD_MINUTES) {
    status = 'TIGHT';
    guidance = `Tight margin (${minutesUntilCutoff}m vs ~${typicalCycleMinutes}m typical Prequal + Backup); merging now may miss ${next.cutoffChicago} and ride ${following.cycleChicago}.`;
  } else {
    status = 'NEXT CYCLE';
    guidance = `Under ${NEXT_CYCLE_THRESHOLD_MINUTES}m left before ${next.cutoffChicago}; merging now will target ${following.cycleChicago} (cutoff ${following.cutoffChicago}).`;
  }

  return {
    status,
    nowUtc: new Date(nowMs).toISOString(),
    nowChicago: formatWallClock(nowChicago),
    minutesUntilCutoff,
    typicalCycleMinutes,
    nextCutoffChicago: next.cutoffChicago,
    nextCutoffUtc: new Date(next.cutoffUtcMs).toISOString(),
    targetCycleChicago: next.cycleChicago,
    followingCycleChicago: following.cycleChicago,
    followingCutoffChicago: following.cutoffChicago,
    guidance,
  };
}

export function formatCutoverEtaMarkdown(eta) {
  return [
    '## Cutover Window ETA (Advisory)',
    '',
    '> Non-blocking advisory estimate for `server/**` changes (always exits `0`; never a merge gate).',
    '',
    '| Field | Value |',
    '| --- | --- |',
    `| Window Status | \`${eta.status}\` |`,
    `| Current Time (Chicago) | \`${eta.nowChicago}\` |`,
    `| Next :30 Cutoff (Chicago) | \`${eta.nextCutoffChicago}\` |`,
    `| Target Cutover Cycle | \`${eta.targetCycleChicago}\` |`,
    `| Minutes Until Cutoff | \`${eta.minutesUntilCutoff}m\` |`,
    `| Typical Prequal + Backup | \`~${eta.typicalCycleMinutes}m\` |`,
    `| Following Cycle (Fallback) | \`${eta.followingCycleChicago}\` |`,
    '',
    `- Guidance: ${eta.guidance}`,
    `- Thresholds: \`THIS CYCLE\` >= ${THIS_CYCLE_THRESHOLD_MINUTES}m, \`TIGHT\` ${NEXT_CYCLE_THRESHOLD_MINUTES}-${THIS_CYCLE_THRESHOLD_MINUTES - 1}m, \`NEXT CYCLE\` < ${NEXT_CYCLE_THRESHOLD_MINUTES}m.`,
    '',
  ].join('\n');
}

function parseCliArgs(argv) {
  const opts = { now: '', json: false, summaryFile: process.env.GITHUB_STEP_SUMMARY || '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--now' && i + 1 < argv.length) opts.now = argv[++i];
    else if (arg === '--summary-file' && i + 1 < argv.length) opts.summaryFile = argv[++i];
  }
  return opts;
}

export function runCli(argv = process.argv.slice(2)) {
  const wantsJson = Array.isArray(argv) && argv.includes('--json');
  try {
    const opts = parseCliArgs(argv);
    const nowMs = opts.now ? Date.parse(opts.now) : Date.now();
    const eta = computeCutoverWindowEta(nowMs);
    const md = formatCutoverEtaMarkdown(eta);
    if (opts.summaryFile) {
      appendFileSync(opts.summaryFile, `${md}\n`, 'utf8');
    }
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(eta, null, 2)}\n`);
    } else {
      process.stdout.write(md);
    }
  } catch (err) {
    const message = String(err?.message || err).slice(0, 120);
    if (wantsJson) {
      process.stdout.write(
        `${JSON.stringify({ error: message, advisory: true, available: false }, null, 2)}\n`
      );
    } else {
      const note = `Cutover Window ETA advisory unavailable (${message}); exiting 0 (non-blocking).\n`;
      process.stdout.write(note);
    }
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = runCli();
}
