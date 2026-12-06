// Pure helpers for scripts/ci/horse-cold-archive.mjs (no I/O, unit-tested in
// tests/unit/horseColdArchive.test.ts). The database owns the serialization
// (smarter_private.horse_journal_cold_line) and the digest it will accept at
// delete time; this side only compresses, names, uploads and re-verifies.
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

export const BUCKET = 'horse-cold-archive';
export const MAX_PAGE_ROWS = 20000;

export const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** journal/<UTC day of the first row>/<sha256 of the exact JSONL>.jsonl.gz —
 * the same path smarter_private.horse_journal_cold_commit recomputes. */
export function objectPathFor(firstRecordedAt, contentSha256) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(firstRecordedAt ?? ''))
    throw new Error('first_recorded_at must be the page function UTC microsecond text');
  if (!/^[a-f0-9]{64}$/.test(contentSha256 ?? '')) throw new Error('content sha256 must be 64 hex');
  return `journal/${firstRecordedAt.slice(0, 10)}/${contentSha256}.jsonl.gz`;
}

/** Compress one page. mtime 0 and level 9 make the gzip bytes a pure function
 * of the content, so a re-upload after a lost reply is byte identical. */
export function packPage(page) {
  const content = Buffer.from(page.content, 'utf8');
  if (sha256Hex(content) !== page.content_sha256)
    throw new Error('page content does not hash to the digest the database reported');
  const lines = page.content.split('\n');
  if (lines.pop() !== '' || lines.length !== page.row_count)
    throw new Error('page content line count differs from its row count');
  const gzip = gzipSync(content, { level: 9 });
  return {
    objectPath: objectPathFor(page.first_recorded_at, page.content_sha256),
    content,
    gzip,
    gzipSha256: sha256Hex(gzip),
  };
}

/** Verify bytes read back from Storage against what was packed (or against a
 * manifest row in read mode). Returns the decoded JSONL lines. */
export function verifyObject(gzipBytes, expect) {
  const gz = Buffer.from(gzipBytes);
  if (expect.gzipSha256 && sha256Hex(gz) !== expect.gzipSha256)
    throw new Error('stored object gzip digest differs');
  const content = gunzipSync(gz);
  if (sha256Hex(content) !== expect.contentSha256) throw new Error('stored object content digest differs');
  const lines = content.toString('utf8').split('\n');
  if (lines.pop() !== '') throw new Error('stored object does not end with a newline');
  if (expect.rowCount !== undefined && lines.length !== expect.rowCount)
    throw new Error('stored object row count differs');
  return { content, lines };
}

export function commitArgs(page, packed) {
  return [
    packed.objectPath,
    page.first_recorded_at,
    page.first_observation_id,
    page.last_recorded_at,
    page.last_observation_id,
    page.row_count,
    page.content_sha256,
    packed.content.length,
    packed.gzipSha256,
    packed.gzip.length,
    page.cutoff,
  ];
}

/** Rest after a commit at least as long as it held its rows, never under 1 s,
 * so the archiver never takes more than half of the journal's write time. */
export const pauseAfterMs = (elapsedMs) => Math.min(Math.max(1000, elapsedMs), 30000);
