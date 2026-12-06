/**
 * Horse journal cold archive (migration 20261205185658): the archiver only
 * compresses, names and re-verifies; the database owns the serialization and
 * the digest it accepts at delete time. These pin the archiver half: the path
 * the database recomputes, refusal of a page whose bytes do not hash to what
 * the database reported, and read-back verification of every digest.
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  commitArgs,
  objectPathFor,
  packPage,
  pauseAfterMs,
  verifyObject,
} from '../../scripts/ci/horse-cold-archive-lib.mjs';

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const content = '{"observation_id" : "a:1"}\n{"observation_id" : "a:2"}\n';
const page = {
  cutoff: '2026-11-03T19:00:00.000000Z',
  row_count: 2,
  first_recorded_at: '2026-10-04T04:44:29.466870Z',
  first_observation_id: 'a:1',
  last_recorded_at: '2026-10-04T04:44:30.000001Z',
  last_observation_id: 'a:2',
  content_sha256: sha(content),
  content,
};

describe('horse cold archive packing', () => {
  it('names the object by the first row day and the content digest, as the commit recomputes', () => {
    expect(objectPathFor(page.first_recorded_at, page.content_sha256)).toBe(
      `journal/2026-10-04/${page.content_sha256}.jsonl.gz`
    );
    expect(() => objectPathFor('2026-10-04 04:44:29', page.content_sha256)).toThrow();
  });

  it('refuses a page whose bytes do not hash to the digest the database reported', () => {
    expect(() => packPage({ ...page, content: content + 'x' })).toThrow(/digest/);
    expect(() => packPage({ ...page, row_count: 3 })).toThrow(/line count/);
  });

  it('packs deterministically and verifies what it read back', () => {
    const a = packPage(page);
    const b = packPage(page);
    expect(a.gzip.equals(b.gzip)).toBe(true);
    const { lines } = verifyObject(a.gzip, {
      contentSha256: page.content_sha256,
      gzipSha256: a.gzipSha256,
      rowCount: 2,
    });
    expect(lines).toHaveLength(2);
    expect(commitArgs(page, a)).toEqual([
      a.objectPath,
      page.first_recorded_at,
      'a:1',
      page.last_recorded_at,
      'a:2',
      2,
      page.content_sha256,
      Buffer.byteLength(content),
      a.gzipSha256,
      a.gzip.length,
      page.cutoff,
    ]);
  });

  it('rejects a stored object whose content, gzip bytes or row count differ', () => {
    const a = packPage(page);
    const other = gzipSync(Buffer.from('{"observation_id" : "a:1"}\n'));
    expect(() => verifyObject(other, { contentSha256: page.content_sha256 })).toThrow(
      /content digest/
    );
    expect(() =>
      verifyObject(a.gzip, { contentSha256: page.content_sha256, gzipSha256: sha('x') })
    ).toThrow(/gzip digest/);
    expect(() => verifyObject(a.gzip, { contentSha256: page.content_sha256, rowCount: 3 })).toThrow(
      /row count/
    );
  });

  it('rests at least as long as a commit held its rows', () => {
    expect(pauseAfterMs(10)).toBe(1000);
    expect(pauseAfterMs(4000)).toBe(4000);
    expect(pauseAfterMs(90000)).toBe(30000);
  });

  it('schedules daily archive outside the 04:00 Chicago maintenance window and stops cleanly on freeze or cross-OS 409', () => {
    const root = resolve(__dirname, '../..');
    const wf = readFileSync(resolve(root, '.github/workflows/horse-cold-archive.yml'), 'utf8');
    const script = readFileSync(resolve(root, 'scripts/ci/horse-cold-archive.mjs'), 'utf8');
    expect(wf).toContain("cron: '35 10 * * *'");
    expect(wf).not.toContain("cron: '41 8 * * *'");
    expect(wf).toContain("default: '45'");
    expect(script).toContain('public.fn_platform_frozen()');
    expect(script).toContain(
      'const storedGzipSha256 = alreadyStored ? sha256Hex(back) : packed.gzipSha256;'
    );
  });
});
