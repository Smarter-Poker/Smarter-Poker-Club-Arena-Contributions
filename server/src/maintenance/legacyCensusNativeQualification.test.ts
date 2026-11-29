import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

// The proof itself keeps its 215 seconds. The extra 210 cover the bounded image
// fetch that now happens before it (tests/operations/qualification-image.mjs,
// worst case 208 seconds), so a slow registry cannot eat the proof's time.
const IMAGE_FETCH_ALLOWANCE_MS = 210000;

// The existing required Linux server shards must execute the production runtime.
// macOS prechecks cannot substitute their native timing for this qualification.
it.skipIf(process.platform !== 'linux')(
  'qualifies retained-owner census identities, interruption safety and loaded production runtime',
  () => {
    const run = spawnSync(process.execPath, ['tests/operations/legacy-census-container.mjs'], {
      cwd: resolve('..'),
      encoding: 'utf8',
      timeout: 215000 + IMAGE_FETCH_ALLOWANCE_MS,
      killSignal: 'SIGKILL',
      maxBuffer: 524288,
    });
    expect(run.error?.message ?? null, run.stderr).toBeNull();
    expect(run.signal, run.stderr).toBeNull();
    expect(run.status, run.stderr).toBe(0);
    const receipt = JSON.parse(run.stdout.trim());
    expect(receipt).toMatchObject({
      ok: true,
      nativeVersion: 'v22.23.2',
      platform: 'linux',
      image: 'node:22-slim@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5',
    });
    expect(Object.keys(receipt.results).sort()).toEqual(['interruption', 'loaded', 'projection']);
  },
  225000 + IMAGE_FETCH_ALLOWANCE_MS
);
