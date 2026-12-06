#!/usr/bin/env node
// Horse journal cold archive (migration 20261205185658).
//
// MODE=archive (default): moves public.horse_adaptive_observation_journal rows
// older than 32 days (past every reader's 30-day horizon) into gzip JSONL
// objects in the private Storage bucket horse-cold-archive, one page at a time:
//   1. smarter_private.horse_journal_cold_page(PAGE_ROWS)   read-only page + SHA-256
//   2. gzip, upload (never overwrite), download again, verify both digests
//   3. smarter_private.horse_journal_cold_commit(...)       deletes exactly that
//      key range and writes the manifest row, only if the deleted rows hash to
//      the uploaded bytes; otherwise it undoes the delete and answers 'changed'
// It stops when no page is left or MAX_MINUTES elapse. Its schedule is the
// product (retention, CLAUDE.md 10.12); it repairs nothing.
//
// MODE=read: downloads OBJECT_PATH (or the newest manifest object when empty)
// and re-verifies it against its manifest row: proof an archived row is still
// retrievable.
//
// Exit 0: done or time cap. Exit 1: refused before any write (configuration).
// Exit 3: an outcome this script cannot classify; nothing is retried blindly.
import { readFileSync, appendFileSync } from 'node:fs';
import { BUCKET, MAX_PAGE_ROWS, commitArgs, packPage, pauseAfterMs, sha256Hex, verifyObject } from './horse-cold-archive-lib.mjs';

const MODE = process.env.MODE || 'archive';
const CONN = process.env.DATABASE_URL;
const STORAGE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const MAX_MINUTES = Number(process.env.MAX_MINUTES || 120);
const PAGE_ROWS = Number(process.env.PAGE_ROWS || 10000);
const OBJECT_PATH = process.env.OBJECT_PATH || '';
const SSL_ROOT = process.env.PGSSLROOTCERT || 'scripts/ci/certificates/supabase-prod-ca-2021.crt';

function say(line) {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
}
function finish(code, line) {
  say(line);
  process.exit(code);
}

if (!['archive', 'read'].includes(MODE)) finish(1, '[cold-archive] REFUSED: mode must be archive or read');
if (!CONN) finish(1, '[cold-archive] REFUSED: DATABASE_URL is not configured');
if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(STORAGE_URL)) finish(1, '[cold-archive] REFUSED: SUPABASE_URL is not configured');
if (!KEY) finish(1, '[cold-archive] REFUSED: SUPABASE_SERVICE_ROLE_KEY is not configured');
if (!Number.isInteger(MAX_MINUTES) || MAX_MINUTES < 1 || MAX_MINUTES > 340)
  finish(1, '[cold-archive] REFUSED: max_minutes must be an integer from 1 to 340');
if (!Number.isInteger(PAGE_ROWS) || PAGE_ROWS < 1 || PAGE_ROWS > MAX_PAGE_ROWS)
  finish(1, `[cold-archive] REFUSED: page_rows must be an integer from 1 to ${MAX_PAGE_ROWS}`);
if (OBJECT_PATH && !/^journal\/\d{4}-\d{2}-\d{2}\/[a-f0-9]{64}\.jsonl\.gz$/.test(OBJECT_PATH))
  finish(1, '[cold-archive] REFUSED: object_path is not an archive object path');

let url;
try { url = new URL(CONN); } catch { finish(1, '[cold-archive] REFUSED: database connection syntax is invalid'); }
if (!['postgres:', 'postgresql:'].includes(url.protocol)) finish(1, '[cold-archive] REFUSED: database protocol is invalid');
for (const key of ['sslmode', 'ssl', 'sslrootcert']) url.searchParams.delete(key);
let ca;
try { ca = readFileSync(SSL_ROOT, 'utf8'); } catch { finish(1, '[cold-archive] REFUSED: provider CA certificate is unavailable'); }

const headers = { Authorization: `Bearer ${KEY}`, apikey: KEY };
const objectUrl = (path, authenticated) =>
  `${STORAGE_URL}/storage/v1/object/${authenticated ? 'authenticated/' : ''}${BUCKET}/${path}`;

async function download(path) {
  const res = await fetch(objectUrl(path, true), { headers });
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) throw new Error(`storage read answered ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Upload without overwrite. An object already at the path (a lost reply on
 * an earlier run) is accepted only if its bytes verify. */
async function upload(packed, page) {
  const res = await fetch(objectUrl(packed.objectPath, false), {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/gzip', 'x-upsert': 'false', 'Cache-Control': 'no-store' },
    body: packed.gzip,
  });
  if (res.ok) return 'uploaded';
  const body = await res.text().catch(() => '');
  if (!(res.status === 409 || /already exists|Duplicate/i.test(body)))
    throw new Error(`storage write answered ${res.status}`);
  const existing = await download(packed.objectPath);
  if (!existing) throw new Error('storage reported a duplicate it cannot return');
  verifyObject(existing, { contentSha256: page.content_sha256, rowCount: page.row_count });
  return 'already_stored';
}

const { default: pg } = await import('pg');
const client = new pg.Client({
  connectionString: url.toString(),
  ssl: { rejectUnauthorized: true, ca },
  application_name: 'horse-cold-archive',
});
client.on('error', (e) => finish(3, `[cold-archive] UNKNOWN: database transport disconnected (${e.code || e.message})`));
await client.connect();
await client.query("SET statement_timeout = '90s'");

if (MODE === 'read') {
  const { rows } = await client.query(
    `SELECT object_path, row_count, content_sha256, gzip_sha256, first_observation_id, last_observation_id
       FROM smarter_private.horse_cold_archive_manifest
      WHERE ($1 = '' OR object_path = $1)
      ORDER BY archived_at DESC LIMIT 1`, [OBJECT_PATH]);
  await client.end().catch(() => {});
  if (!rows.length) finish(3, '[cold-archive] UNKNOWN: no manifest row for that object');
  const m = rows[0];
  const bytes = await download(m.object_path);
  if (!bytes) finish(3, `[cold-archive] UNKNOWN: manifest names ${m.object_path} but Storage does not return it`);
  const { lines } = verifyObject(bytes, { contentSha256: m.content_sha256, gzipSha256: m.gzip_sha256, rowCount: m.row_count });
  const first = JSON.parse(lines[0]);
  const last = JSON.parse(lines[lines.length - 1]);
  if (first.observation_id !== m.first_observation_id || last.observation_id !== m.last_observation_id)
    finish(3, '[cold-archive] UNKNOWN: object key range differs from its manifest row');
  finish(0, `[cold-archive] READ OK ${m.object_path}: ${lines.length} rows, ${bytes.length} gzip bytes, digests match manifest; first ${first.observation_id} recorded ${first.recorded_at}`);
}

const started = Date.now();
const deadline = started + MAX_MINUTES * 60_000;
const totals = { pages: 0, rows: 0, contentBytes: 0, gzipBytes: 0, changed: 0, alreadyStored: 0 };
let consecutiveChanged = 0;
let outcome = 'time cap reached; the next run continues';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  while (Date.now() < deadline) {
    const { rows: fr } = await client.query('SELECT coalesce(public.fn_platform_frozen(), false) AS frozen');
    if (fr[0]?.frozen === true) { outcome = 'platform maintenance freeze active; stopping cleanly'; break; }
    const { rows } = await client.query('SELECT * FROM smarter_private.horse_journal_cold_page($1)', [PAGE_ROWS]);
    const page = rows[0];
    if (!page || page.row_count === 0) { outcome = 'no journal row older than 32 days is left'; break; }
    const packed = packPage(page);
    const alreadyStored = (await upload(packed, page)) === 'already_stored';
    if (alreadyStored) totals.alreadyStored++;
    const back = await download(packed.objectPath);
    if (!back) throw new Error('uploaded object is not readable');
    const storedGzipSha256 = alreadyStored ? sha256Hex(back) : packed.gzipSha256;
    verifyObject(back, { contentSha256: page.content_sha256, gzipSha256: storedGzipSha256, rowCount: page.row_count });
    const committedPack = alreadyStored ? { ...packed, gzip: back, gzipSha256: storedGzipSha256 } : packed;
    const t0 = Date.now();
    const { rows: c } = await client.query(
      'SELECT smarter_private.horse_journal_cold_commit($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS r',
      commitArgs(page, committedPack));
    const receipt = c[0].r;
    if (receipt.status === 'archived' || receipt.status === 'already_archived') {
      consecutiveChanged = 0;
      totals.pages++;
      totals.rows += receipt.deleted;
      totals.contentBytes += packed.content.length;
      totals.gzipBytes += packed.gzip.length;
    } else if (receipt.status === 'changed') {
      // A row of the page was retired or purged meanwhile; its object stays
      // (verified, harmless) and the next page rereads the range.
      totals.changed++;
      if (++consecutiveChanged > 5) throw new Error('six consecutive pages changed under the archiver');
    } else {
      throw new Error(`unexpected commit receipt ${JSON.stringify(receipt)}`);
    }
    if (totals.pages % 25 === 0)
      console.log(`[cold-archive] ${((Date.now() - started) / 60_000).toFixed(1)} min ${JSON.stringify(totals)}`);
    await sleep(pauseAfterMs(Date.now() - t0));
  }
} catch (e) {
  await client.end().catch(() => {});
  finish(3, `[cold-archive] UNKNOWN: ${e.code ? `${e.code}: ` : ''}${e.message}; totals ${JSON.stringify(totals)}`);
}
await client.end().catch(() => {});
finish(0, `[cold-archive] DONE (${outcome}) after ${((Date.now() - started) / 60_000).toFixed(1)} min: ${JSON.stringify(totals)}`);
