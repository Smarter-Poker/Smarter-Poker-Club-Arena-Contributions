// The qualification image is fetched BEFORE the qualification's clock starts.
//
// tests/operations/legacy-census-container.mjs used to let `docker run` pull
// the pinned node image itself. That pull happened on every hosted run (the
// runner never has the digest) and it happened inside the 190-second budget of
// the proof, so one slow or refused answer from the public registry would have
// read as a census that did not qualify and cost a cutover cycle.
//
// The image is named by digest, so a retry can only ever fetch the same bytes.
// Attempts and waits are bounded; a registry that stays unavailable is reported
// as exactly that, never as a census failure.
import { spawnSync } from 'node:child_process';

export const QUALIFICATION_IMAGE_PULL = Object.freeze({
  attempts: 3,
  pullTimeoutMs: 60000,
  backoffMs: 4000,
  inspectTimeoutMs: 5000,
});

/** Longest this can take: every inspect and pull at its limit, plus the waits between pulls. */
export const QUALIFICATION_IMAGE_WORST_CASE_MS =
  QUALIFICATION_IMAGE_PULL.inspectTimeoutMs * (QUALIFICATION_IMAGE_PULL.attempts + 1) +
  QUALIFICATION_IMAGE_PULL.pullTimeoutMs * QUALIFICATION_IMAGE_PULL.attempts +
  QUALIFICATION_IMAGE_PULL.backoffMs * (QUALIFICATION_IMAGE_PULL.attempts - 1);

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function ensureQualificationImage(image, { run = spawnSync, wait = pause } = {}) {
  if (typeof image !== 'string' || !/^[a-z0-9./:-]+@sha256:[0-9a-f]{64}$/.test(image))
    throw new Error('qualification image must be pinned by digest');
  const { attempts, pullTimeoutMs, backoffMs, inspectTimeoutMs } = QUALIFICATION_IMAGE_PULL;
  const present = () =>
    run('docker', ['image', 'inspect', '--format', '{{.Id}}', image], {
      encoding: 'utf8',
      timeout: inspectTimeoutMs,
      killSignal: 'SIGKILL',
    }).status === 0;
  if (present()) return { image, pulled: false, attempts: 0 };
  let last = '';
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const pull = run('docker', ['pull', '--quiet', image], {
      encoding: 'utf8',
      timeout: pullTimeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: 262144,
    });
    if (pull.status === 0 && present()) return { image, pulled: true, attempts: attempt };
    last = String(pull.error?.message ?? pull.stderr ?? '')
      .trim()
      .slice(-400);
    if (attempt < attempts) wait(backoffMs);
  }
  throw new Error(
    `qualification image unavailable after ${attempts} pull attempts (registry, not the census): ${last}`
  );
}
