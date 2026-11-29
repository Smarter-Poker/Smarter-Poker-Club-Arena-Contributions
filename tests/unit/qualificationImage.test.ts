/**
 * The census qualification's container image is fetched before the proof's clock
 * starts, with bounded retries (2026-11-29). Before this, `docker run` pulled the
 * image from the public registry inside the proof's 190-second budget on every
 * hosted run: a slow or refused registry would have failed prequalification as if
 * the census had not qualified.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ensureQualificationImage,
  QUALIFICATION_IMAGE_PULL,
  QUALIFICATION_IMAGE_WORST_CASE_MS,
} from '../operations/qualification-image.mjs';

const image = `node:22-slim@sha256:${'a'.repeat(64)}`;

/** A fake docker: `inspect` answers follow `present`, `pull` answers follow `pulls`. */
function docker(present: boolean[], pulls: Array<{ status: number; stderr?: string }>) {
  const calls: string[] = [];
  const waits: number[] = [];
  const run = (_: string, args: string[], options: { timeout: number }) => {
    calls.push(args.slice(0, 2).join(' '));
    expect(args.at(-1)).toBe(image);
    expect(options.timeout).toBeGreaterThan(0);
    if (args[0] === 'image') return { status: present.shift() ? 0 : 1 };
    return pulls.shift() ?? { status: 1, stderr: 'no answer scripted' };
  };
  return { calls, waits, run, wait: (ms: number) => void waits.push(ms) };
}

describe('the qualification image is fetched before the clock', () => {
  it('pulls nothing when the image is already on the host', () => {
    const d = docker([true], []);
    expect(ensureQualificationImage(image, d)).toEqual({ image, pulled: false, attempts: 0 });
    expect(d.calls).toEqual(['image inspect']);
  });

  it('pulls once when the registry answers', () => {
    const d = docker([false, true], [{ status: 0 }]);
    expect(ensureQualificationImage(image, d)).toEqual({ image, pulled: true, attempts: 1 });
    expect(d.waits).toEqual([]);
  });

  it('outlasts two refused pulls and waits between them', () => {
    const d = docker(
      [false, true],
      [{ status: 1, stderr: 'toomanyrequests' }, { status: 1, stderr: 'timeout' }, { status: 0 }]
    );
    expect(ensureQualificationImage(image, d)).toEqual({ image, pulled: true, attempts: 3 });
    expect(d.waits).toEqual([
      QUALIFICATION_IMAGE_PULL.backoffMs,
      QUALIFICATION_IMAGE_PULL.backoffMs,
    ]);
  });

  it('stops after the bounded attempts and names the registry, not the census', () => {
    const d = docker(
      [false],
      Array.from({ length: 9 }, () => ({ status: 1, stderr: 'toomanyrequests' }))
    );
    expect(() => ensureQualificationImage(image, d)).toThrow(
      /unavailable after 3 pull attempts \(registry, not the census\): toomanyrequests/
    );
    expect(d.calls.filter((c) => c.startsWith('pull'))).toHaveLength(
      QUALIFICATION_IMAGE_PULL.attempts
    );
  });

  it('a pull that reports success without the image on the host is not believed', () => {
    const d = docker([false, false, false, false], [{ status: 0 }, { status: 0 }, { status: 0 }]);
    expect(() => ensureQualificationImage(image, d)).toThrow(/unavailable after 3 pull attempts/);
  });

  it('refuses an image that is not pinned by digest', () => {
    expect(() => ensureQualificationImage('node:22-slim', docker([], []))).toThrow(
      /pinned by digest/
    );
  });

  it('is wired: the census container fetches first, never pulls on the clock, and the wrapper allows for it', () => {
    const container = readFileSync('tests/operations/legacy-census-container.mjs', 'utf8');
    const fetchAt = container.indexOf('ensureQualificationImage(image);');
    const runAt = container.indexOf("'run',");
    expect(fetchAt).toBeGreaterThan(0);
    expect(runAt).toBeGreaterThan(fetchAt);
    expect(container).toMatch(/'--pull',\s+'never',/);
    // The proof's own budgets are unchanged.
    expect(container).toContain('timeout: 190000');
    expect(container).toContain('const deadline=Date.now()+170000;');
    const wrapper = readFileSync(
      'server/src/maintenance/legacyCensusNativeQualification.test.ts',
      'utf8'
    );
    const allowance = Number(/const IMAGE_FETCH_ALLOWANCE_MS = (\d+);/.exec(wrapper)?.[1]);
    expect(allowance).toBeGreaterThanOrEqual(QUALIFICATION_IMAGE_WORST_CASE_MS);
    expect(wrapper).toContain('timeout: 215000 + IMAGE_FETCH_ALLOWANCE_MS');
    expect(wrapper).toContain('225000 + IMAGE_FETCH_ALLOWANCE_MS');
  });
});
