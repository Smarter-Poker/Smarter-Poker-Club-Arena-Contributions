// The original transaction already owns release admission, replacement and sealing.
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  readNotObserved,
  SPECTATOR_NOT_OBSERVED_EXIT,
  SPECTATOR_NOT_OBSERVED_FILE,
} from './cutover-spectator-admission.mjs';

export const SPECTATOR_NOT_OBSERVED_SETUP = 'not-observed-setup';
export const SPECTATOR_NOT_OBSERVED_INTERRUPTED = 'not-observed-interrupted';
export const SPECTATOR_SETUP_COMPLETE_FILE = 'cutover-spectator-setup-complete.json';
export const SPECTATOR_WITNESS_FILE = 'cutover-spectator.json';
const RUN_ID_RE = /^[1-9]\d*-[1-9]\d*$/;
const SHA_RE = /^[0-9a-f]{40}$/;

/**
 * Classify a spectator Playwright globalSetup / boot failure from its
 * `[global-setup-observation]` snapshot (if captured) or error text.
 * Never fabricates a passing witness; always yields an honest non-verdict reason.
 */
export function classifySpectatorSetupFailure(observation, errorMessage = '') {
  const stage =
    observation && typeof observation === 'object' && typeof observation.stage === 'string'
      ? observation.stage
      : null;
  const events =
    observation && typeof observation === 'object' && Array.isArray(observation.events)
      ? observation.events
      : [];

  let detectedStatus = null;
  // Prefer navigation/document HTTP 402 or 5xx responses, then any HTTP 402/5xx response.
  for (const preferredNav of [true, false]) {
    for (const ev of events) {
      if (!ev || typeof ev !== 'object' || ev.event !== 'response') continue;
      if (preferredNav && ev.kind !== 'navigation') continue;
      const status = ev.status;
      if (typeof status !== 'number' || !Number.isInteger(status)) continue;
      if (status === 402 || (status >= 500 && status <= 599)) {
        detectedStatus = status;
        break;
      }
    }
    if (detectedStatus !== null) break;
  }

  if (detectedStatus === null && typeof errorMessage === 'string' && errorMessage.length > 0) {
    const match =
      errorMessage.match(/\bHTTP\s*(402|5\d\d)\b/i) ||
      errorMessage.match(/\bstatus(?:\s+code)?\s*[:=]?\s*(402|5\d\d)\b/i) ||
      errorMessage.match(
        /\b(502|503|504)\s+(?:Bad\s+Gateway|Service\s+Unavailable|Gateway\s+Time-?out)\b/i
      );
    if (match) detectedStatus = Number(match[1]);
  }

  if (detectedStatus === 402) {
    return { reason: 'spectator_boot_http_402', httpStatus: 402, stage };
  }
  if (detectedStatus !== null && detectedStatus >= 500 && detectedStatus <= 599) {
    return { reason: `spectator_boot_http_${detectedStatus}`, httpStatus: detectedStatus, stage };
  }
  return { reason: 'spectator_setup_failed', httpStatus: null, stage };
}

/** Durable structured NOT OBSERVED record for spectator boot/setup failures. Never a witness. */
export function setupNotObservedRecord({
  runId,
  target,
  reason,
  httpStatus = null,
  stage = null,
  servingSha = null,
  at = Date.now(),
}) {
  assert.match(String(runId ?? ''), RUN_ID_RE);
  assert.ok(typeof reason === 'string' && reason.length > 0);
  return {
    runId,
    outcome: SPECTATOR_NOT_OBSERVED_SETUP,
    target: typeof target === 'string' && SHA_RE.test(target) ? target : null,
    reason,
    httpStatus: Number.isInteger(httpStatus) ? httpStatus : null,
    setupStage: typeof stage === 'string' && stage.length > 0 ? stage : null,
    servingSha: typeof servingSha === 'string' && SHA_RE.test(servingSha) ? servingSha : null,
    maintenancePhase: 'unknown',
    at: Number.isSafeInteger(at) && at > 0 ? at : Date.now(),
  };
}

/** Durable structured NOT OBSERVED record when the spectator process was interrupted. Never a witness. */
export function interruptedNotObservedRecord({
  runId,
  target = null,
  reason,
  servingSha = null,
  at = Date.now(),
}) {
  assert.match(String(runId ?? ''), RUN_ID_RE);
  assert.ok(typeof reason === 'string' && reason.trim().length > 0);
  return {
    runId,
    outcome: SPECTATOR_NOT_OBSERVED_INTERRUPTED,
    target: typeof target === 'string' && SHA_RE.test(target) ? target : null,
    reason: reason.trim(),
    servingSha: typeof servingSha === 'string' && SHA_RE.test(servingSha) ? servingSha : null,
    maintenancePhase: 'unknown',
    at: Number.isSafeInteger(at) && at > 0 ? at : Date.now(),
  };
}

/**
 * Atomically write a structured NOT OBSERVED fallback record ONLY when neither
 * a witness file nor a not-observed record already exists. Never overwrites a
 * witness or an existing not-observed record, and never leaves a half-written file.
 */
export function writeInterruptedFallback({
  outPath = SPECTATOR_NOT_OBSERVED_FILE,
  witnessPath,
  runId,
  target = null,
  reason,
  servingSha = null,
  at = Date.now(),
}) {
  assert.ok(typeof outPath === 'string' && outPath.trim().length > 0, 'outPath is required');
  const resolvedWitnessPath = siblingWitnessPath(outPath, witnessPath);
  if (existsSync(resolvedWitnessPath)) {
    return { written: false, skippedReason: 'witness_exists', record: null };
  }
  if (existsSync(outPath)) {
    return { written: false, skippedReason: 'not_observed_exists', record: null };
  }
  const record = interruptedNotObservedRecord({ runId, target, reason, servingSha, at });
  return writeNotObservedExclusive({ outPath, witnessPath: resolvedWitnessPath, record });
}

/**
 * The witness that belongs to a not-observed record is its SIBLING: the file
 * named SPECTATOR_WITNESS_FILE in the record's own directory, never one
 * resolved against whatever directory the process happens to run in.
 */
export function siblingWitnessPath(outPath, witnessPath) {
  return witnessPath || join(dirname(outPath), SPECTATOR_WITNESS_FILE);
}

/**
 * Write `record` to `outPath` atomically and exclusively: a temp file written
 * with `wx`, then published with `linkSync` (or a `wx` create where links are
 * unsupported). Never overwrites a witness or an existing not-observed record,
 * and never leaves a half-written file at `outPath`. Shared by every writer of
 * a not-observed record (Wave K, 2026-12-06: `--record-setup-failure` used a
 * plain overwriting `writeFileSync`).
 */
export function writeNotObservedExclusive({ outPath, witnessPath, record }) {
  assert.ok(typeof outPath === 'string' && outPath.trim().length > 0, 'outPath is required');
  const resolvedWitnessPath = siblingWitnessPath(outPath, witnessPath);
  const payload = `${JSON.stringify(record)}\n`;
  const parentDir = dirname(outPath);
  if (parentDir && parentDir !== '.') {
    mkdirSync(parentDir, { recursive: true });
  }
  const tmpPath = `${outPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}`;
  writeFileSync(tmpPath, payload, { encoding: 'utf8', flag: 'wx' });
  try {
    if (existsSync(resolvedWitnessPath)) {
      return { written: false, skippedReason: 'witness_exists', record: null };
    }
    if (existsSync(outPath)) {
      return { written: false, skippedReason: 'not_observed_exists', record: null };
    }
    try {
      linkSync(tmpPath, outPath);
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        return { written: false, skippedReason: 'not_observed_exists', record: null };
      }
      if (err && (err.code === 'EXDEV' || err.code === 'ENOTSUP' || err.code === 'EPERM')) {
        try {
          writeFileSync(outPath, payload, { encoding: 'utf8', flag: 'wx' });
        } catch (wxErr) {
          if (wxErr && wxErr.code === 'EEXIST') {
            return { written: false, skippedReason: 'not_observed_exists', record: null };
          }
          throw wxErr;
        }
      } else {
        throw err;
      }
    }
    return { written: true, skippedReason: null, record };
  } finally {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Temp file already cleaned up or never created.
    }
  }
}

/** Accept a late arrival, setup/boot failure, or interrupted fallback record for this exact run. */
export function readSpectatorNotObserved(raw, runId) {
  const late = readNotObserved(raw, runId);
  if (late) return late;
  if (!raw || !RUN_ID_RE.test(String(runId))) return null;
  let record;
  try {
    record = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
  const allowedOutcome =
    record?.outcome === SPECTATOR_NOT_OBSERVED_SETUP ||
    record?.outcome === SPECTATOR_NOT_OBSERVED_INTERRUPTED;
  if (
    !record ||
    !allowedOutcome ||
    record.runId !== runId ||
    typeof record.reason !== 'string' ||
    record.reason.trim().length === 0
  ) {
    return null;
  }
  return record;
}

/** Parse the last `[global-setup-observation] <json>` line from a Playwright log, if present. */
export function extractGlobalSetupObservation(logText) {
  if (typeof logText !== 'string' || logText.length === 0) return null;
  const marker = '[global-setup-observation]';
  let found = null;
  for (const line of logText.split('\n')) {
    const idx = line.indexOf(marker);
    if (idx === -1) continue;
    const raw = line.slice(idx + marker.length).trim();
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') found = parsed;
    } catch {
      // Malformed observation line is ignored cleanly.
    }
  }
  return found;
}

export function correlateSpectator(receipt, witness, runId) {
  assert.match(runId, /^[1-9]\d*-[1-9]\d*$/);
  assert.equal(receipt.runId, runId);
  assert.equal(witness.runId, runId);
  assert.equal(receipt.result, 'sealed');
  assert.match(receipt.sha, /^[0-9a-f]{40}$/);
  assert.equal(witness.target, receipt.sha);
  assert.match(witness.predecessor, /^[0-9a-f]{40}$/);
  assert.notEqual(witness.predecessor, receipt.sha);
  assert.match(receipt.instanceId, /^[1-9]\d*-[0-9a-f]{8}$/);
  assert.equal(receipt.completionRuntime?.instanceId, receipt.instanceId);
  assert.equal(witness.afterInstance, receipt.instanceId);
  assert.match(witness.beforeInstance, /^[1-9]\d*-[0-9a-f]{8}$/);
  assert.notEqual(witness.beforeInstance, receipt.instanceId);
  assert.equal(witness.sameAuthenticatedSpectator, true);
  // Armed while the predecessor dealt, or inside its announced last hand.
  // Either way the ordering below still requires armedAt before the freeze.
  assert.ok(['idle', 'last_hand'].includes(witness.armedPhase));
  assert.match(witness.tableId, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
  assert.ok(Number.isSafeInteger(witness.handNumber) && witness.handNumber > 0);
  const started = Date.parse(receipt.startedAt);
  const committed = Date.parse(witness.committedAt);
  for (const timestamp of [
    witness.armedAt,
    witness.freeze,
    witness.thaw,
    witness.restoredAt,
    started,
    committed,
  ]) {
    assert.ok(Number.isSafeInteger(timestamp) && timestamp > 0);
  }
  assert.ok(
    witness.armedAt < witness.freeze && witness.freeze <= started && started <= witness.thaw
  );
  assert.ok(
    started <= witness.restoredAt && witness.restoredAt <= committed && witness.thaw <= committed
  );
  return { ...witness, fixtureCleanupVerified: true, containerStartedAt: receipt.startedAt };
}

/**
 * Three outcomes, never two (CLAUDE.md 10.86):
 *   sealed        - a witness exists and matches the sealed receipt;
 *   not-observed  - no witness, and this attempt's spectator recorded that it
 *                   arrived after the freeze began or failed during boot/setup
 *                   (e.g. HTTP 402/5xx). Never a sealed artifact;
 *   (throws)      - anything else, including a witness beside a not-observed record.
 */
export function spectatorOutcome({ receipt, witness, notObserved, runId }) {
  const unverified = readSpectatorNotObserved(notObserved, runId);
  if (witness) {
    assert.equal(notObserved || '', '', 'a witness and a not-observed record contradict');
    return {
      outcome: 'sealed',
      sealed: correlateSpectator(JSON.parse(receipt), JSON.parse(witness), runId),
    };
  }
  assert.ok(unverified, 'the spectator left neither a witness nor a not-observed record');
  return { outcome: 'not-observed', record: unverified };
}

/** True when Playwright log confirms globalSetup finished before the spec started. */
export function hasGlobalSetupCompleted(logText) {
  if (typeof logText !== 'string' || logText.length === 0) return false;
  return /\[global-setup\]\s+(?:authenticated session saved|app did not require sign-in)/i.test(
    logText
  );
}

/**
 * True only when the log or observation carries affirmative evidence that
 * globalSetup failed before the spectator spec began.
 */
export function hasGlobalSetupFailureEvidence(observation, logText) {
  if (observation && typeof observation === 'object') return true;
  if (typeof logText !== 'string' || logText.length === 0) return false;
  return /\[global-setup-observation\]|\[global-setup\]|global-setup\.ts|direct Supabase login failed|browserType\.launch/i.test(
    logText
  );
}

/**
 * Guard for `--record-setup-failure` (F12): only record `not-observed-setup`
 * when globalSetup actually failed before the spec started. Never mask a
 * post-setup spectator continuity failure as `NOT OBSERVED (setup)`.
 */
export function canRecordSetupFailure({
  setupCompleteExists = false,
  observation = null,
  logText = '',
} = {}) {
  if (setupCompleteExists) return false;
  if (hasGlobalSetupCompleted(logText)) return false;
  return hasGlobalSetupFailureEvidence(observation, logText);
}

/**
 * `--record-setup-failure`: record `not-observed-setup` for this run when, and
 * only when, globalSetup failed before the spec started (canRecordSetupFailure)
 * and neither the sibling witness nor a not-observed record exists. The
 * witness is looked up beside `outPath` and the record is written through the
 * shared atomic exclusive writer (Wave K, 2026-12-06: the CLI used to look for
 * `cutover-spectator.json` in the working directory, so a witness beside a
 * non-CWD outPath was ignored, and it wrote with a plain overwriting
 * `writeFileSync`).
 */
export function recordSetupFailure({
  logPath = '',
  outPath = SPECTATOR_NOT_OBSERVED_FILE,
  setupCompletePath = SPECTATOR_SETUP_COMPLETE_FILE,
  witnessPath,
  env = process.env,
  at = Date.now(),
} = {}) {
  const resolvedWitnessPath = siblingWitnessPath(outPath, witnessPath);
  if (existsSync(resolvedWitnessPath)) {
    return { written: false, skippedReason: 'witness_exists', record: null };
  }
  if (existsSync(outPath)) {
    return { written: false, skippedReason: 'not_observed_exists', record: null };
  }
  let logText = '';
  if (logPath && existsSync(logPath)) {
    try {
      logText = readFileSync(logPath, 'utf8');
    } catch {
      logText = '';
    }
  }
  const observation = extractGlobalSetupObservation(logText);
  const setupCompleteExists = existsSync(setupCompletePath);
  if (!canRecordSetupFailure({ setupCompleteExists, observation, logText })) {
    return { written: false, skippedReason: 'post_setup_failure', record: null };
  }
  const classified = classifySpectatorSetupFailure(observation, logText);
  const record = setupNotObservedRecord({
    runId: `${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`,
    target: env.CUTOVER_SPECTATOR_TARGET || null,
    reason: classified.reason,
    httpStatus: classified.httpStatus,
    stage: classified.stage,
    servingSha: env.EXPECTED_ENGINE_SHA || null,
    at,
  });
  return writeNotObservedExclusive({ outPath, witnessPath: resolvedWitnessPath, record });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--write-interrupted-fallback') {
    const outPath = process.argv[3] || '';
    let reason = '';
    let witnessPath = '';
    for (let i = 4; i < process.argv.length; i++) {
      const arg = process.argv[i];
      if (arg === '--reason' && i + 1 < process.argv.length) {
        reason = process.argv[++i];
      } else if (arg.startsWith('--reason=')) {
        reason = arg.slice('--reason='.length);
      } else if (arg === '--witness' && i + 1 < process.argv.length) {
        witnessPath = process.argv[++i];
      } else if (arg.startsWith('--witness=')) {
        witnessPath = arg.slice('--witness='.length);
      } else {
        throw new Error(`unknown --write-interrupted-fallback argument: ${arg}`);
      }
    }
    const result = writeInterruptedFallback({
      outPath,
      witnessPath: witnessPath || undefined,
      runId: `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`,
      target: process.env.CUTOVER_SPECTATOR_TARGET || null,
      reason,
      servingSha: process.env.EXPECTED_ENGINE_SHA || null,
      at: Date.now(),
    });
    if (result.written) {
      console.log(JSON.stringify(result.record));
    }
  } else if (process.argv[2] === '--record-setup-failure') {
    const result = recordSetupFailure({
      logPath: process.argv[3] || '',
      outPath: process.argv[4] || SPECTATOR_NOT_OBSERVED_FILE,
      setupCompletePath: process.argv[5] || SPECTATOR_SETUP_COMPLETE_FILE,
      at: Date.now(),
    });
    if (result.skippedReason === 'post_setup_failure') {
      console.error(
        '[correlate-cutover-spectator] refusing to mask post-setup spec failure as not-observed-setup'
      );
    } else if (result.written) {
      console.log(JSON.stringify(result.record));
    }
  } else {
    const result = spectatorOutcome({
      receipt: process.env.SEALED_RECEIPT,
      witness: process.env.SPECTATOR,
      notObserved: process.env.SPECTATOR_NOT_OBSERVED,
      runId: `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`,
    });
    if (result.outcome === 'sealed') console.log(JSON.stringify(result.sealed));
    else {
      console.log(JSON.stringify(result.record));
      process.exitCode = SPECTATOR_NOT_OBSERVED_EXIT;
    }
  }
}
