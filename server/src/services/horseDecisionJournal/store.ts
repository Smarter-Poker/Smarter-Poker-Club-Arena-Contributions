import { createRequire } from 'node:module';
import type { DatabaseSync as Database, SQLOutputValue } from 'node:sqlite';
// Native Node resolution also works with the repository's older Vite builtin
// inventory; this is the bundled Node implementation, not an added dependency.
const { DatabaseSync } = createRequire(import.meta.url)(
  'node:sqlite'
) as typeof import('node:sqlite');
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  existsSync,
  readFileSync,
  writeFileSync,
  fsyncSync,
  linkSync,
  unlinkSync,
  constants,
  readSync,
  readdirSync,
  statfsSync,
  type Stats,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import {
  HORSE_JOURNAL_ARCHIVE_CATALOG_BYTES,
  HORSE_JOURNAL_ARCHIVE_RECORDS,
  HORSE_JOURNAL_ARCHIVE_SEGMENTS,
  HORSE_JOURNAL_DECLARED_HOLD_FILE_BYTES,
  HORSE_JOURNAL_DECLARED_HOLD_REFRESH_MS,
  HORSE_JOURNAL_DECLARED_HOLDS_MAX,
  archiveRecordCap,
  horseJournalDeclaredHoldsDirectory,
  horseJournalHoldBudget,
  horseJournalByteQuotaVerdict,
  HORSE_JOURNAL_DRAIN_MIN_FREE_BYTES,
  HORSE_JOURNAL_MAX_DISK_FLOOR_INODE_PCT,
  parseHorseJournalDeclaredHold,
  type HorseJournalArchiveOptions,
  type HorseJournalDeclaredHold,
} from './config.js';
import { isAbsolute, join } from 'node:path';
import { horseJournalJson, validateHorseJournalRecord, type HorseJournalRecord } from './record.js';

/** Private host-local spool. Its synchronous I/O belongs ONLY in the dedicated
 * journal worker, never the engine or HorseLogic event loop. SQLite supplies
 * transactions and restart/competing-writer recovery without a PID lockfile.
 * No read or local write is a Supabase acknowledgement or complete population. */
class LegacyHorseJournalStore {
  protected readonly db: Database;
  readonly maxBytes: number;
  readonly maxRecords: number;
  private readonly readOnly: boolean;
  constructor(
    directory: string,
    limits: { maxBytes?: number; maxRecords?: number; readOnly?: boolean } = {}
  ) {
    this.readOnly = limits.readOnly === true;
    this.maxBytes = limits.maxBytes ?? 64 * 1024 * 1024;
    this.maxRecords = limits.maxRecords ?? 100000;
    if (
      !isAbsolute(directory) ||
      !Number.isSafeInteger(this.maxBytes) ||
      this.maxBytes < 1 ||
      this.maxBytes > 64 * 1024 * 1024 ||
      !Number.isSafeInteger(this.maxRecords) ||
      this.maxRecords < 1 ||
      this.maxRecords > 100000
    )
      throw Error('Invalid Horse journal configuration');
    if (!this.readOnly) mkdirSync(directory, { recursive: true, mode: 0o700 });
    const info = lstatSync(directory);
    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      (info.mode & 0o077) !== 0 ||
      (process.getuid && info.uid !== process.getuid())
    )
      throw Error('Horse journal directory is not private');
    const path = join(realpathSync(directory), 'horse-decisions.sqlite');
    if (!this.readOnly) {
      try {
        closeSync(openSync(path, 'wx', 0o600));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
    const file = lstatSync(path);
    if (
      !file.isFile() ||
      file.isSymbolicLink() ||
      file.nlink !== 1 ||
      (file.mode & 0o077) !== 0 ||
      (process.getuid && file.uid !== process.getuid())
    )
      throw Error('Horse journal file is not private');
    this.db = new DatabaseSync(path, {
      enableForeignKeyConstraints: true,
      allowExtension: false,
      readOnly: this.readOnly,
    });
    try {
      if (this.readOnly) {
        this.db.exec('PRAGMA busy_timeout=250; PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;');
        if (this.db.prepare('PRAGMA user_version').get()!.user_version !== 1)
          throw Error('Unknown Horse journal schema');
        return;
      }
      this.db.exec(
        'PRAGMA busy_timeout=250; PRAGMA journal_mode=DELETE; PRAGMA synchronous=EXTRA; PRAGMA fullfsync=ON; PRAGMA trusted_schema=OFF; PRAGMA max_page_count=32768;'
      );
      const version = this.db.prepare('PRAGMA user_version').get()!.user_version;
      if (version !== 0 && version !== 1) throw Error('Unknown Horse journal schema');
      if (
        version === 0 &&
        this.db
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
          .all().length
      )
        throw Error('Foreign Horse journal schema');
      if (
        this.db.prepare('PRAGMA journal_mode').get()!.journal_mode !== 'delete' ||
        this.db.prepare('PRAGMA synchronous').get()!.synchronous !== 3 ||
        this.db.prepare('PRAGMA fullfsync').get()!.fullfsync !== 1 ||
        this.db.prepare('PRAGMA page_size').get()!.page_size !== 4096 ||
        this.db.prepare('PRAGMA max_page_count').get()!.max_page_count !== 32768
      )
        throw Error('Horse journal durability settings unavailable');
      this.db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS horse_journal_events(
          event_id TEXT PRIMARY KEY, producer_id TEXT NOT NULL, sequence INTEGER NOT NULL,
          hand_key TEXT NOT NULL, turn_key TEXT NOT NULL, record_json TEXT NOT NULL,
          record_bytes INTEGER NOT NULL CHECK(record_bytes > 0), UNIQUE(producer_id,sequence)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS horse_journal_hand ON horse_journal_events(hand_key,producer_id,sequence);
        CREATE TABLE IF NOT EXISTS horse_journal_usage(id INTEGER PRIMARY KEY CHECK(id=1), bytes INTEGER NOT NULL, records INTEGER NOT NULL) STRICT;
        INSERT OR IGNORE INTO horse_journal_usage VALUES(1,0,0);
        PRAGMA user_version=1;
        COMMIT;`);
    } catch (e) {
      this.db.close();
      throw e;
    }
  }

  append(record: HorseJournalRecord): 'recorded' | 'replayed' {
    return this.appendBatch([record])[0]!;
  }

  appendBatch(records: readonly HorseJournalRecord[]): Array<'recorded' | 'replayed'> {
    if (this.readOnly) throw Error('Horse journal is read only');
    if (!Array.isArray(records) || records.length < 1 || records.length > 16)
      throw Error('Horse journal batch exceeds bounds');
    for (const record of records) validateHorseJournalRecord(record);
    if (records.reduce((n, r) => n + Buffer.byteLength(horseJournalJson(r)), 0) > 4 * 1024 * 1024)
      throw Error('Horse journal batch exceeds bounds');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const outcomes = records.map((record) => this.appendInTransaction(record));
      this.db.exec('COMMIT');
      return outcomes;
    } catch (e) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* SQLite can roll back disk-full itself. */
      }
      throw e;
    }
  }

  private appendInTransaction(record: HorseJournalRecord): 'recorded' | 'replayed' {
    validateHorseJournalRecord(record);
    const json = horseJournalJson(record),
      bytes = Buffer.byteLength(json);
    const existing = this.db
      .prepare(
        'SELECT record_json FROM horse_journal_events WHERE event_id=? OR (producer_id=? AND sequence=?)'
      )
      .all(record.eventId, record.producerId, record.sequence);
    if (existing.length) {
      if (existing.length !== 1 || existing[0]!.record_json !== json)
        throw Error('Horse journal identity conflict');
      return 'replayed';
    }
    const usage = this.db
      .prepare('SELECT bytes,records FROM horse_journal_usage WHERE id=1')
      .get()!;
    if (Number(usage.bytes) + bytes > this.maxBytes || Number(usage.records) + 1 > this.maxRecords)
      throw Error('Horse journal capacity exhausted');
    this.db
      .prepare('INSERT INTO horse_journal_events VALUES(?,?,?,?,?,?,?)')
      .run(
        record.eventId,
        record.producerId,
        record.sequence,
        record.handKey,
        record.turnKey,
        json,
        bytes
      );
    this.db
      .prepare('UPDATE horse_journal_usage SET bytes=bytes+?,records=records+1 WHERE id=1')
      .run(bytes);
    return 'recorded';
  }

  /** One bounded statement snapshot. Missing records are returned as missing,
   * never an assertion that every decision for this hand was captured. */
  readHand(handKey: string): readonly HorseJournalRecord[] {
    if (!/^[0-9a-f]{64}$/.test(handKey)) throw Error('Invalid Horse journal hand key');
    this.db.exec('BEGIN');
    try {
      const sizes = this.db
        .prepare(
          'SELECT record_bytes,length(CAST(record_json AS BLOB)) AS actual_bytes FROM horse_journal_events WHERE hand_key=? ORDER BY producer_id,sequence LIMIT 257'
        )
        .all(handKey);
      if (sizes.some((r) => r.record_bytes !== r.actual_bytes))
        throw Error('Horse journal storage corruption');
      if (
        sizes.length > 256 ||
        sizes.reduce((n, r) => n + Number(r.actual_bytes), 0) > 8 * 1024 * 1024
      )
        throw Error('Horse journal read exceeds bounds');
      const rows = this.db
        .prepare(
          'SELECT record_json,record_bytes FROM horse_journal_events WHERE hand_key=? ORDER BY producer_id,sequence LIMIT 257'
        )
        .all(handKey);
      if (
        rows.length > 256 ||
        rows.reduce((n, r) => n + Number(r.record_bytes), 0) > 8 * 1024 * 1024
      )
        throw Error('Horse journal read exceeds bounds');
      const records = rows.map((row) => {
        if (
          typeof row.record_json !== 'string' ||
          Buffer.byteLength(row.record_json) !== row.record_bytes
        )
          throw Error('Horse journal storage corruption');
        const record: unknown = JSON.parse(row.record_json);
        validateHorseJournalRecord(record);
        if (record.handKey !== handKey) throw Error('Horse journal key corruption');
        return Object.freeze(record);
      });
      this.db.exec('COMMIT');
      return records;
    } catch (e) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* a failed read transaction has nothing left to roll back */
      }
      throw e;
    }
  }
  close(): void {
    this.db.close();
  }
}

const DECODE_BYTES = 4 * 1024 * 1024;
const CATALOG_PAGE_BYTES = 4096;
const CATALOG_PAGES = HORSE_JOURNAL_ARCHIVE_CATALOG_BYTES / CATALOG_PAGE_BYTES;
/** Pages a reservation may need before the writer commits anything. The
 * catalog used to reach its ceiling only as SQLITE_FULL inside finishPending,
 * after the batch had been reserved; the estimate below refuses first, by name.
 * A record touches the events table and its three indexes, each of which may
 * split one leaf, so four pages per record is a ceiling, not a measurement
 * (~639 bytes/record observed). The reserved compressed blob lives in overflow
 * pages until finishPending deletes it, so it is charged in full. The fixed
 * margin covers meta rows, the segments table and interior b-tree growth. */
const CATALOG_PAGES_PER_RECORD = 4;
const CATALOG_MARGIN_PAGES = 64;
const CATALOG_OVERFLOW_BYTES = CATALOG_PAGE_BYTES - 4;
/** THE ARCHIVE IS A RING (2026-09-26). Published segments the ring may retire
 * inside one append. Retirement runs in the reservation transaction, so it is
 * bounded to keep an append well inside the publisher's five-second progress
 * fence; an archive further over its allocation than this converges over the
 * following appends. Steady state retires one or two segments per batch. */
const RING_RETIRE_LIMIT = 1024;
/** Files whose catalog rows are gone are unlinked after that commit, at most
 * this many per pass. A death between the two leaves their names in
 * archive_retired, finished at the next open or append, never by a timer. */
const RING_UNLINK_LIMIT = 4096;
type RingRefusal = 'archive_bytes' | 'archive_segments' | 'archive_catalog_capacity';
/* A RETIREMENT MUST NOT SCAN THE CATALOG (2026-09-28). archive_events names
   its segment in `segment_sha REFERENCES archive_segments(sha)`, and there is
   no index on segment_sha (building one on a five-million-row catalog at open
   would outlast the writer's start fence). With SQLite foreign-key enforcement
   on, every `DELETE FROM archive_segments` therefore made SQLite look for
   child rows by a FULL SCAN of archive_events: EXPLAIN QUERY PLAN reads
   `SCAN archive_events`, linear in the catalog (about 0.13 s per million rows
   measured locally, so about 0.7 s a retirement at production's 5.4 million
   rows, more when two writers share the page cache). On 41b91390 the archive
   reached its 8 GiB byte bound at 01:03:30 UTC on 2026-09-28; from that append
   on every batch retired at least one segment, each append held the shared
   catalog's write lock for seconds, the other shard's writer met BUSY a dozen
   times in a row, its replacements met the same lock while opening, and at
   01:04:07 that shard stopped for good at retry_exhausted; the surviving shard
   captured about 400 records a minute (from about 4,000) and stopped at
   termination_unverified at 01:20:19, a writer still inside a retirement scan
   when the publisher's one-second termination fence ran out. The previous
   release (cfe8a739) did the same at 00:06. The evidence hold was not the
   cause: 486,011 unheld segments were still retirable.
   The catalog connection now opens with foreign-key enforcement OFF, and the
   invariant the constraint guarded is enforced by the one code path that can
   break it: an event row is inserted only in finishPending, in the same
   transaction as its segment row, and retireSegment deletes exactly the
   segment's `records` rows before its catalog row, refusing as index
   corruption otherwise (unchanged). Every statement of the ring is a rowid or
   primary-key search; RING_STATEMENTS lists them so the suite can prove that
   none scans archive_events under the connection options the writer uses. */
export const HORSE_ARCHIVE_CATALOG_CONNECTION = Object.freeze({
  allowExtension: false,
  enableForeignKeyConstraints: false,
});
const SQL_OLDEST_EVENT = 'SELECT min(rowid) AS n FROM archive_events';
const SQL_COUNT_SEGMENT_RUN =
  'SELECT count(*) AS n FROM archive_events WHERE rowid>=? AND rowid<? AND segment_sha=?';
const SQL_DELETE_SEGMENT_RUN =
  'DELETE FROM archive_events WHERE rowid>=? AND rowid<? AND segment_sha=?';
const SQL_DELETE_SEGMENT_EVENT = 'DELETE FROM archive_events WHERE event_id=? AND segment_sha=?';
const SQL_DELETE_SEGMENT = 'DELETE FROM archive_segments WHERE sha=?';
const SQL_RETIRABLE_COLUMNS =
  'SELECT sha,compressed_sha,bytes,decoded_bytes,records FROM archive_segments';
const SQL_OLDEST_BELOW_HOLD = SQL_RETIRABLE_COLUMNS + ' WHERE rowid<? ORDER BY rowid LIMIT 1';
const SQL_OLDEST_ABOVE_HOLD = SQL_RETIRABLE_COLUMNS + ' WHERE rowid>? ORDER BY rowid LIMIT 1';
/** With a declared capture hold the held rowids are at most two runs (the
 * configured hold's and the declared windows'); the oldest retirable segment
 * is searched below, between and above them, one rowid seek each. */
const SQL_OLDEST_BETWEEN_HOLDS =
  SQL_RETIRABLE_COLUMNS + ' WHERE rowid>? AND rowid<? ORDER BY rowid LIMIT 1';
/** Every catalog statement a retirement runs, for the no-scan proof. */
export const RING_STATEMENTS: readonly string[] = Object.freeze([
  SQL_OLDEST_EVENT,
  SQL_COUNT_SEGMENT_RUN,
  SQL_DELETE_SEGMENT_RUN,
  SQL_DELETE_SEGMENT_EVENT,
  SQL_DELETE_SEGMENT,
  SQL_OLDEST_BELOW_HOLD,
  SQL_OLDEST_ABOVE_HOLD,
  SQL_OLDEST_BETWEEN_HOLDS,
  'INSERT OR REPLACE INTO archive_retired VALUES(?,?)',
  'UPDATE archive_meta SET bytes=bytes-?,segments=segments-1,records=records-? WHERE id=1',
]);
const SHA = /^[0-9a-f]{64}$/;
const digest = (bytes: Uint8Array | string): string =>
  createHash('sha256').update(bytes).digest('hex');
const rollback = (db: Database): void => {
  try {
    db.exec('ROLLBACK');
  } catch {
    /* no open transaction, or SQLite rolled it back itself */
  }
};
function privatePath(path: string, directory = false): Stats {
  const s = lstatSync(path);
  if (
    s.isSymbolicLink() ||
    (directory ? !s.isDirectory() : !s.isFile() || s.nlink !== 1) ||
    (s.mode & 0o077) !== 0 ||
    (process.getuid && s.uid !== process.getuid())
  )
    throw Error('Horse archive path is not private');
  return s;
}
function syncDirectory(path: string): void {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function legacyIdentity(path: string): { sha256: string; stamp: string } {
  const before = privatePath(path);
  if (before.size > 128 * 1024 * 1024) throw Error('Horse legacy file exceeds bounds');
  const hash = createHash('sha256'),
    chunk = Buffer.alloc(64 * 1024);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    let offset = 0;
    while (offset < before.size) {
      const n = readSync(fd, chunk, 0, Math.min(chunk.length, before.size - offset), offset);
      if (!n) throw Error('Horse legacy file changed');
      hash.update(chunk.subarray(0, n));
      offset += n;
    }
  } finally {
    closeSync(fd);
  }
  const stamp = legacyStamp(path);
  if (stamp !== stampOf(before)) throw Error('Horse legacy file changed');
  return { sha256: hash.digest('hex'), stamp };
}
const stampOf = (s: Stats): string => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':');
const legacyStamp = (path: string): string => stampOf(privatePath(path));
interface Segment {
  sha: string;
  compressedSha: string;
  bytes: number;
  decodedBytes: number;
  records: HorseJournalRecord[];
  /** The canonical JSON of each record: the bytes the digest covers. */
  lines: string[];
  compressed: Buffer;
}
/* A SEGMENT'S BYTES ARE VALIDATED ONCE (2026-09-29). On the serving release
   (fa480b9b) each Horse decision-shard writer ran at about a tenth of a core
   and shed 8-18% of decisions at queue_capacity in steady state, because one
   16-record batch cost about 20 ms of CPU and a writer that has to win the CPU
   from a busier box could not spend that 130 times a second. Almost all of it
   was the same check repeated: decodeSegment parses every line, validates the
   record (which re-parses and re-canonicalises its body) and re-serialises it,
   and one append decoded the very same segment five times - as built, as
   reserved in the catalog, as staged, as published, and once more in the
   catalog - measured 15 canonical serialisations and 5 record validations per
   record. Validating a line is a pure function of its bytes, and `sha` is the
   sha256 of exactly those bytes, so a segment whose digest has already passed
   the full validation cannot fail it again. The digest is still recomputed
   from the bytes actually read on EVERY decode (the readback proves the disk
   returned what was staged); only the per-record re-validation of bytes that
   were already validated is skipped. A segment never seen before, including
   every one read from disk after a restart or by a review tool, is validated
   in full. The set is bounded, so it is a cache of recent work and never a
   record of what is valid. */
const VALIDATED_SEGMENTS_LIMIT = 256;
const validatedSegments = new Set<string>();
const rememberValidated = (sha: string): void => {
  validatedSegments.delete(sha);
  validatedSegments.add(sha);
  if (validatedSegments.size > VALIDATED_SEGMENTS_LIMIT)
    validatedSegments.delete(validatedSegments.values().next().value as string);
};
/** Test seam: forget every validated digest. */
export const forgetValidatedHorseSegments = (): void => validatedSegments.clear();
function decodeSegment(
  compressed: Buffer,
  sha: string,
  compressedSha: string,
  bytes: number,
  decodedBytes: number
): Segment {
  if (
    !SHA.test(sha) ||
    !SHA.test(compressedSha) ||
    !Number.isSafeInteger(bytes) ||
    bytes < 1 ||
    bytes > DECODE_BYTES + 65536 ||
    !Number.isSafeInteger(decodedBytes) ||
    decodedBytes < 1 ||
    decodedBytes > DECODE_BYTES ||
    compressed.length !== bytes ||
    digest(compressed) !== compressedSha
  )
    throw Error('Horse archive segment corruption');
  const decoded = gunzipSync(compressed, { maxOutputLength: DECODE_BYTES });
  if (decoded.length !== decodedBytes || digest(decoded) !== sha || decoded.at(-1) !== 10)
    throw Error('Horse archive segment corruption');
  const text = decoded.toString('utf8');
  if (!Buffer.from(text).equals(decoded)) throw Error('Horse archive original bytes changed');
  const lines = text.slice(0, -1).split('\n');
  if (!lines.length || lines.length > 16) throw Error('Horse archive segment corruption');
  const alreadyValidated = validatedSegments.has(sha);
  const records = lines.map((line) => {
    const record: unknown = JSON.parse(line);
    if (!alreadyValidated) {
      validateHorseJournalRecord(record);
      if (horseJournalJson(record) !== line) throw Error('Horse archive original bytes changed');
    }
    return record as HorseJournalRecord;
  });
  rememberValidated(sha);
  return { sha, compressedSha, bytes, decodedBytes, records, lines, compressed };
}
function segmentsFor(records: HorseJournalRecord[], canonical?: readonly string[]): Segment[] {
  const groups: string[][] = [];
  let lines: string[] = [],
    size = 0;
  for (const [index, record] of records.entries()) {
    const line = (canonical?.[index] ?? horseJournalJson(record)) + '\n',
      bytes = Buffer.byteLength(line);
    if (size + bytes > DECODE_BYTES) {
      groups.push(lines);
      lines = [];
      size = 0;
    }
    lines.push(line);
    size += bytes;
  }
  if (lines.length) groups.push(lines);
  return groups.map((group) => {
    const decoded = Buffer.from(group.join('')),
      compressed = gzipSync(decoded);
    // Every line is the canonical JSON of a record the caller has just
    // validated (appendBatch and capacityRefusal both validate first), so this
    // digest is already validated: see VALIDATED_SEGMENTS_LIMIT.
    rememberValidated(digest(decoded));
    return decodeSegment(
      compressed,
      digest(decoded),
      digest(compressed),
      compressed.length,
      decoded.length
    );
  });
}

/** SHARD WRITERS SHARE ONE BASE DIRECTORY'S LEGACY DATABASE, DELIBERATELY
 * (2026-09-28): it is pre-archive history every shard's reader must still see
 * (readonlyHorseJournalStoreOptions), so it stays one file rather than being
 * copied or split per shard. Before sharding, exactly one HorseDecisionJournalStore
 * ever opened a given directory in its process's lifetime, so "create the v1
 * legacy database if it is missing" could never run twice at once. Two decision-
 * worker shards constructing their stores concurrently against a brand-new
 * directory (a fresh host, a wiped test fixture - never the already-bootstrapped
 * production archive this change ships onto) broke that assumption: both saw the
 * file missing, both independently bootstrapped it, and whichever's construction
 * captured legacyIdentity() before the other's later-settling write finished
 * persisted a since-stale hash into its own catalog's archive_meta.legacy_sha -
 * failing assertLegacy() on its very next append and then every future open of
 * that catalog for good, since the mismatch is written down. That is a startup
 * race, not the write contention this file's sharding removes, and unlike a
 * lock-retry it never recovers on its own (fail() has no restart path for a
 * mismatch this deterministic). Fixed by making the bootstrap itself single-
 * writer again, with the same exclusive-create primitive this file already
 * uses for the sqlite files themselves: whichever construction wins a short
 * lock file performs the one bootstrap; every other one waits for that lock to
 * clear and the database to exist, then reads the one settled result. Never
 * taken at all once the legacy database exists, which is every production
 * open. */
function bootstrapLegacyJournalOnce(
  directory: string,
  limits: { maxBytes?: number; maxRecords?: number; readOnly?: boolean }
): void {
  const legacyPath = join(directory, 'horse-decisions.sqlite');
  const lockPath = `${legacyPath}.bootstrap-lock`;
  // The legacy file EXISTS the instant its bootstrapper creates it, seconds
  // before its schema and user_version are written, so "the file exists" is not
  // "the file is ready": only "the file exists and nobody holds the lock" is.
  // (The first version of this function returned on existsSync alone, and a
  // sibling shard that arrived in that window opened a half-written database
  // and captured its identity before the owner's schema write settled - the
  // intermittent 'writer_unavailable' this fix exists for.)
  if (existsSync(legacyPath) && !existsSync(lockPath)) return;
  // The lock lives inside the directory, so the directory must exist before the
  // lock can be taken - the legacy constructor used to be what created it, and
  // it now runs only after this bootstrap. A relative path is refused here with
  // the constructor's own message rather than creating a directory under cwd.
  if (!isAbsolute(directory)) throw Error('Invalid Horse journal configuration');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  let owner = false;
  try {
    closeSync(openSync(lockPath, 'wx', 0o600));
    owner = true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  if (owner) {
    try {
      // Re-check under the lock: a sibling may have finished the whole
      // bootstrap between the check above and taking the lock. A ready legacy
      // database is never re-opened for writing by a second bootstrapper.
      if (!existsSync(legacyPath)) {
        const initial = new LegacyHorseJournalStore(directory, limits);
        initial.close();
      }
    } finally {
      try {
        unlinkSync(lockPath);
      } catch {
        /* best effort: a lock file that is already gone is not a failure */
      }
    }
    return;
  }
  // Another construction (this process or a sibling shard's) is bootstrapping
  // right now. Block this synchronous constructor path on it rather than
  // racing it: Atomics.wait works on Node's main thread as well as a worker's.
  const idle = new Int32Array(new SharedArrayBuffer(4));
  const deadlineMs = Date.now() + 5000;
  while ((existsSync(lockPath) || !existsSync(legacyPath)) && Date.now() < deadlineMs) {
    Atomics.wait(idle, 0, 0, 20);
  }
  if (existsSync(lockPath) || !existsSync(legacyPath))
    throw Error('Horse archive legacy bootstrap timed out');
}

/** Archive records retain the original v1 envelope. The legacy database is
 * immutable in this mode; quota reservation precedes file creation. At most one
 * pending batch is completed by startup/append, never a timer or directory scan.
 * A successful append proves local fsynced custody, not off-host export. */
export class HorseDecisionJournalStore extends LegacyHorseJournalStore {
  private catalog: Database | undefined;
  private archive: Readonly<HorseJournalArchiveOptions> | undefined;
  private readonly archiveReadOnly: boolean;
  private readonly legacyPath: string;
  private legacyStamp: string | undefined;
  private catalogPath: string | undefined;
  private appliedCatalogPages: number | undefined;
  /** One log line per writer lifetime, the first time the ring retires. */
  private ringAnnounced = false;
  /** RETENTION BY TIME (2026-11-15; config.ts says why). The oldest retirable
   * segment's file time, remembered by digest so the byte check is one rowid
   * seek per append and one lstat per new oldest segment; the filesystem's
   * free bytes, read at most once a second; and the breaches of the time
   * guarantee since this writer opened (each named once a minute at most). */
  private oldestAge: { sha: string; mtimeMs: number | null } | null = null;
  private freeRead: {
    atMs: number;
    bytes: number | null;
    freeInodes: number | null;
    totalInodes: number | null;
  } | null = null;
  private retentionBreaches = 0;
  private retentionBreachLoggedAtMs = Number.NEGATIVE_INFINITY;
  /** A breach is counted once per append (Hand Analysis N4), not once per
   * retirement inside it; the capacity probe never counts. */
  private appendBreachCounted = false;
  /** The archive_segments rowids the evidence hold keeps, resolved by this
   * writer at open; [1, 0] holds nothing. */
  private held: { first: number; last: number } = { first: 1, last: 0 };
  /** Segments, records and bytes of the configured hold's run, from resolveHold. */
  private envHeld = { segments: 0, records: 0, bytes: 0 };
  /** DECLARED CAPTURE HOLDS (2026-11-15; config.ts says why and the file
   * rules). This writer's own view, never written to the catalog: where it
   * reads declarations, when it last did, the valid set it applied, and the
   * one run of segment rowids they keep. first is null until a segment of the
   * earliest window exists; last is null while the latest window is still
   * being captured, so segments appended in it are held as they arrive. The
   * totals are exact at each refresh and grow by each appended batch between
   * refreshes, for the budget. */
  private declaredDirectory: string | null = null;
  private declaredCheckedAtMs = Number.NEGATIVE_INFINITY;
  private readonly declaredRefusals = new Map<string, string>();
  private declaredHolds: HorseJournalDeclaredHold[] = [];
  private declared: {
    key: string;
    fromMs: number;
    untilMs: number;
    first: number | null;
    last: number | null;
    segments: number;
    records: number;
    bytes: number;
    scannedTo: number;
    pendingSegments: number;
    pendingRecords: number;
    pendingBytes: number;
    trimmed: number;
    budgetClosed: boolean;
  } | null = null;
  /** The held rowid runs, sorted and merged, when a declared hold applies;
   * null leaves retirement exactly as before (the configured hold alone). */
  private heldRuns: Array<{ first: number; last: number }> | null = null;
  /** MEMORY GOVERNOR (Phase 6, 2026-10-31): while process RSS is over the
   * soft ceiling the ring is bounded to this many segments instead of its
   * configured allocation, so appends retire the oldest published segments
   * (RING_RETIRE_LIMIT per append) until the archive is back inside it. Null:
   * the configured allocation applies. Never touches the evidence hold. */
  private pressureRetentionSegments: number | null = null;
  /** Bound the ring under memory pressure; null lifts the bound. */
  setPressureRetention(segments: number | null): void {
    this.pressureRetentionSegments =
      segments !== null && Number.isSafeInteger(segments) && segments >= 1 ? segments : null;
  }
  /** Published segments the evidence hold keeps (contiguous rowids). */
  heldSegmentCount(): number {
    return Math.max(0, this.held.last - this.held.first + 1) + (this.declared?.segments ?? 0);
  }
  /** The ring's effective segment bound: the allocation, or the pressure one. */
  private effectiveMaxSegments(): number {
    const max = this.archive!.maxSegments;
    return this.pressureRetentionSegments === null
      ? max
      : Math.min(max, this.pressureRetentionSegments);
  }
  /** Soft per-shard segment inode target (2026-12-01), or null when off. */
  private effectiveTargetMaxSegments(): number | null {
    const target = this.archive?.targetMaxSegments;
    if (target === undefined || target <= 0) return null;
    return Math.min(target, this.effectiveMaxSegments());
  }
  constructor(
    directory: string,
    limits: {
      maxBytes?: number;
      maxRecords?: number;
      readOnly?: boolean;
      archive?: HorseJournalArchiveOptions;
    } = {}
  ) {
    const archive = limits.archive && {
      ...limits.archive,
      hold: limits.archive.hold ? { ...limits.archive.hold } : null,
    };
    if (
      archive &&
      (!isAbsolute(archive.directory) ||
        !Number.isSafeInteger(archive.maxBytes) ||
        archive.maxBytes < 1 ||
        !Number.isSafeInteger(archive.maxSegments) ||
        archive.maxSegments < 1 ||
        archive.maxSegments > HORSE_JOURNAL_ARCHIVE_SEGMENTS ||
        (archive.hold != null &&
          !(
            Number.isSafeInteger(archive.hold.fromMs) &&
            Number.isSafeInteger(archive.hold.untilMs) &&
            archive.hold.fromMs >= 0 &&
            archive.hold.fromMs < archive.hold.untilMs
          )) ||
        (archive.minRetentionMs !== undefined &&
          (!Number.isSafeInteger(archive.minRetentionMs) || archive.minRetentionMs < 0)) ||
        (archive.diskFloorBytes !== undefined &&
          (!Number.isSafeInteger(archive.diskFloorBytes) || archive.diskFloorBytes < 0)) ||
        (archive.targetMaxSegments !== undefined &&
          (!Number.isSafeInteger(archive.targetMaxSegments) ||
            archive.targetMaxSegments < 0 ||
            archive.targetMaxSegments > HORSE_JOURNAL_ARCHIVE_SEGMENTS)) ||
        (archive.diskFloorInodePct !== undefined &&
          (!Number.isSafeInteger(archive.diskFloorInodePct) ||
            archive.diskFloorInodePct < 0 ||
            archive.diskFloorInodePct > HORSE_JOURNAL_MAX_DISK_FLOOR_INODE_PCT)) ||
        (archive.ringRetireLimit !== undefined &&
          (!Number.isSafeInteger(archive.ringRetireLimit) ||
            archive.ringRetireLimit < 1 ||
            archive.ringRetireLimit > RING_RETIRE_LIMIT)) ||
        archive.directory === directory)
    )
      throw Error('Invalid Horse archive configuration');
    // A fresh installation gets the same empty v1 legacy database once. Existing
    // spools, including a full spool, are opened read-only without a migration.
    if (archive && !limits.readOnly) bootstrapLegacyJournalOnce(directory, limits);
    super(directory, { ...limits, readOnly: archive ? true : limits.readOnly });
    this.archiveReadOnly = limits.readOnly === true;
    this.legacyPath = join(realpathSync(directory), 'horse-decisions.sqlite');
    if (!archive) return;
    this.archive = Object.freeze(archive);
    try {
      const identity = legacyIdentity(this.legacyPath);
      this.legacyStamp = identity.stamp;
      if (!this.archiveReadOnly) mkdirSync(archive.directory, { recursive: true, mode: 0o700 });
      privatePath(archive.directory, true);
      if (!this.archiveReadOnly) syncDirectory(directory);
      const segmentDir = join(archive.directory, 'segments');
      if (!this.archiveReadOnly) mkdirSync(segmentDir, { mode: 0o700, recursive: true });
      privatePath(segmentDir, true);
      this.catalogPath = join(archive.directory, 'horse-journal-archive.sqlite');
      if (!this.archiveReadOnly) {
        try {
          closeSync(openSync(this.catalogPath, 'wx', 0o600));
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        }
      }
      privatePath(this.catalogPath);
      const db = (this.catalog = new DatabaseSync(this.catalogPath, {
        ...HORSE_ARCHIVE_CATALOG_CONNECTION,
        readOnly: this.archiveReadOnly,
      }));
      db.exec(
        'PRAGMA busy_timeout=250; PRAGMA trusted_schema=OFF; PRAGMA cache_size=-2048; PRAGMA temp_store=FILE;'
      );
      const version = db.prepare('PRAGMA user_version').get()!.user_version;
      if (
        version !== 1 &&
        (version !== 0 ||
          this.archiveReadOnly ||
          db.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all().length)
      )
        throw Error('Unknown Horse archive schema');
      if (this.archiveReadOnly) db.exec('PRAGMA query_only=ON;');
      else {
        db.exec(
          `PRAGMA journal_mode=DELETE; PRAGMA synchronous=EXTRA; PRAGMA fullfsync=ON; PRAGMA max_page_count=${CATALOG_PAGES};`
        );
        // The ceiling this connection actually applied, read back rather than
        // assumed, so diagnostics report the writer's pragma and not the source.
        this.appliedCatalogPages = Number(
          db.prepare('PRAGMA max_page_count').get()!.max_page_count
        );
        if (
          db.prepare('PRAGMA page_size').get()!.page_size !== CATALOG_PAGE_BYTES ||
          this.appliedCatalogPages !== CATALOG_PAGES ||
          db.prepare('PRAGMA journal_mode').get()!.journal_mode !== 'delete' ||
          db.prepare('PRAGMA synchronous').get()!.synchronous !== 3 ||
          db.prepare('PRAGMA fullfsync').get()!.fullfsync !== 1
        )
          throw Error('Horse archive durability settings unavailable');
        db.exec(`BEGIN IMMEDIATE;
          CREATE TABLE IF NOT EXISTS archive_meta(id INTEGER PRIMARY KEY CHECK(id=1), legacy_sha TEXT NOT NULL,
            bytes INTEGER NOT NULL, segments INTEGER NOT NULL, records INTEGER NOT NULL,
            max_bytes INTEGER NOT NULL, max_segments INTEGER NOT NULL) STRICT;
          CREATE TABLE IF NOT EXISTS archive_segments(sha TEXT PRIMARY KEY, compressed_sha TEXT NOT NULL,
            bytes INTEGER NOT NULL, decoded_bytes INTEGER NOT NULL, records INTEGER NOT NULL) STRICT;
          CREATE TABLE IF NOT EXISTS archive_events(event_id TEXT PRIMARY KEY, producer_id TEXT NOT NULL,
            sequence INTEGER NOT NULL, hand_key TEXT NOT NULL, record_sha TEXT NOT NULL,
            record_bytes INTEGER NOT NULL, segment_sha TEXT NOT NULL REFERENCES archive_segments(sha),
            ordinal INTEGER NOT NULL, UNIQUE(producer_id,sequence)) STRICT;
          CREATE INDEX IF NOT EXISTS archive_hand ON archive_events(hand_key,producer_id,sequence);
          CREATE TABLE IF NOT EXISTS archive_pending(id INTEGER PRIMARY KEY CHECK(id IN(1,2)), sha TEXT NOT NULL,
            compressed_sha TEXT NOT NULL, bytes INTEGER NOT NULL, decoded_bytes INTEGER NOT NULL,
            records INTEGER NOT NULL, compressed BLOB NOT NULL) STRICT;
          CREATE TABLE IF NOT EXISTS archive_retired(sha TEXT PRIMARY KEY, bytes INTEGER NOT NULL) STRICT;
          CREATE TABLE IF NOT EXISTS archive_ring(id INTEGER PRIMARY KEY CHECK(id=1), retired_segments INTEGER NOT NULL,
            retired_records INTEGER NOT NULL, retired_bytes INTEGER NOT NULL, last_retired_at_ms INTEGER NOT NULL) STRICT;
          INSERT OR IGNORE INTO archive_ring VALUES(1,0,0,0,0);
          CREATE TABLE IF NOT EXISTS archive_hold(id INTEGER PRIMARY KEY CHECK(id=1), from_ms INTEGER NOT NULL,
            until_ms INTEGER NOT NULL, first_rowid INTEGER NOT NULL, last_rowid INTEGER NOT NULL,
            segments INTEGER NOT NULL, records INTEGER NOT NULL) STRICT;`);
        // The hold's bytes and the segments its budget trimmed (2026-09-28).
        // Added in place to a hold table an earlier writer created; no rewrite
        // of existing rows and no version bump.
        const holdColumns = new Set(
          db
            .prepare('PRAGMA table_info(archive_hold)')
            .all()
            .map((c) => String(c.name))
        );
        for (const column of ['bytes', 'trimmed_segments'])
          if (!holdColumns.has(column))
            db.exec(`ALTER TABLE archive_hold ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`);
        db.prepare('INSERT OR IGNORE INTO archive_meta VALUES(1,?,0,0,0,?,?)').run(
          identity.sha256,
          archive.maxBytes,
          archive.maxSegments
        );
        if (
          db.prepare('SELECT legacy_sha FROM archive_meta WHERE id=1').get()?.legacy_sha !==
          identity.sha256
        )
          throw Error('Horse archive legacy identity changed');
        db.prepare('UPDATE archive_meta SET max_bytes=?,max_segments=? WHERE id=1').run(
          archive.maxBytes,
          archive.maxSegments
        );
        db.exec('PRAGMA user_version=1; COMMIT;');
        syncDirectory(archive.directory);
      }
      if (
        db.prepare('SELECT legacy_sha FROM archive_meta WHERE id=1').get()?.legacy_sha !==
        identity.sha256
      )
        throw Error('Horse archive legacy identity changed');
      if (!this.archiveReadOnly) {
        this.finishRetired();
        this.finishPending();
        this.resolveHold();
        this.declaredDirectory = horseJournalDeclaredHoldsDirectory(archive.directory);
        this.refreshDeclaredHolds(true);
      }
    } catch (e) {
      if (this.catalog) {
        rollback(this.catalog);
        this.catalog.close();
      }
      super.close();
      throw e;
    }
  }
  private assertLegacy(): void {
    if (this.archive && legacyStamp(this.legacyPath) !== this.legacyStamp)
      throw Error('Horse archive legacy file changed');
  }
  private readSegment(row: Record<string, unknown>): Segment {
    const sha = String(row.sha);
    if (!SHA.test(sha)) throw Error('Horse archive segment corruption');
    const path = join(this.archive!.directory, 'segments', sha + '.ndjson.gz');
    const s = privatePath(path);
    if (s.size !== row.bytes || s.size > DECODE_BYTES + 65536)
      throw Error('Horse archive segment corruption');
    const segment = decodeSegment(
      readFileSync(path),
      sha,
      String(row.compressed_sha),
      Number(row.bytes),
      Number(row.decoded_bytes)
    );
    if (segment.records.length !== row.records) throw Error('Horse archive segment corruption');
    return segment;
  }
  private publishSegment(segment: Segment): void {
    const dir = join(this.archive!.directory, 'segments'),
      final = join(dir, segment.sha + '.ndjson.gz');
    const stage = join(dir, segment.sha + '.pending');
    if (!existsSync(final)) {
      // Only this pending-slot-owned scratch file is replaceable. Its complete
      // bytes remain in the committed catalog until verified custody finishes.
      if (existsSync(stage)) privatePath(stage);
      const fd = openSync(
        stage,
        constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
        0o600
      );
      try {
        writeFileSync(fd, segment.compressed);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      const staged = readFileSync(stage);
      decodeSegment(
        staged,
        segment.sha,
        segment.compressedSha,
        segment.bytes,
        segment.decodedBytes
      );
      linkSync(stage, final);
      // Recovery after the link but before unlink checks the shared inode first.
    }
    if (existsSync(stage)) {
      const a = lstatSync(stage),
        b = lstatSync(final);
      if (
        a.isSymbolicLink() ||
        b.isSymbolicLink() ||
        a.ino !== b.ino ||
        a.dev !== b.dev ||
        b.nlink !== 2
      )
        throw Error('Horse archive staging identity changed');
      unlinkSync(stage);
    }
    syncDirectory(dir);
    this.readSegment({
      sha: segment.sha,
      compressed_sha: segment.compressedSha,
      bytes: segment.bytes,
      decoded_bytes: segment.decodedBytes,
      records: segment.records.length,
    });
  }
  /** Copy at most one pending batch while the caller holds its catalog snapshot.
   * Decode/hashing may then run outside a read transaction without changing the
   * pending custody observed by that snapshot. */
  private capturePendingRows() {
    const db = this.catalog!;
    const sizes = db
      .prepare('SELECT length(compressed) AS bytes FROM archive_pending LIMIT 3')
      .all();
    if (
      sizes.length > 2 ||
      sizes.some((s) => Number(s.bytes) < 1 || Number(s.bytes) > DECODE_BYTES + 65536) ||
      sizes.reduce((n, s) => n + Number(s.bytes), 0) > DECODE_BYTES + 131072
    )
      throw Error('Horse archive pending exceeds bounds');
    const pending = db.prepare('SELECT * FROM archive_pending ORDER BY id LIMIT 3').all();
    if (pending.length > 2) throw Error('Horse archive pending exceeds bounds');
    return pending;
  }
  /** Validate every captured pending segment before publishing or deciding
   * whether a selected hand is affected; never authorize from a partial batch. */
  private readPendingSegments(pending = this.capturePendingRows()): Segment[] {
    const segments: Segment[] = [];
    let total = 0,
      records = 0;
    for (const row of pending) {
      if (!(row.compressed instanceof Uint8Array)) throw Error('Horse archive pending corruption');
      const segment = decodeSegment(
        Buffer.from(row.compressed),
        String(row.sha),
        String(row.compressed_sha),
        Number(row.bytes),
        Number(row.decoded_bytes)
      );
      total += segment.decodedBytes;
      records += segment.records.length;
      if (records > 16 || total > DECODE_BYTES + 16 || segment.records.length !== row.records)
        throw Error('Horse archive pending exceeds bounds');
      segments.push(segment);
    }
    return segments;
  }
  private finishPending(inTransaction = false): void {
    const db = this.catalog!;
    if (!inTransaction) db.exec('BEGIN IMMEDIATE');
    try {
      for (const segment of this.readPendingSegments()) {
        this.publishSegment(segment);
        db.prepare('INSERT INTO archive_segments VALUES(?,?,?,?,?)').run(
          segment.sha,
          segment.compressedSha,
          segment.bytes,
          segment.decodedBytes,
          segment.records.length
        );
        segment.records.forEach((record, ordinal) => {
          // The segment's own line: validated equal to the canonical JSON of
          // this record when its bytes were first validated.
          const json = segment.lines[ordinal]!;
          db.prepare('INSERT INTO archive_events VALUES(?,?,?,?,?,?,?,?)').run(
            record.eventId,
            record.producerId,
            record.sequence,
            record.handKey,
            digest(json),
            Buffer.byteLength(json),
            segment.sha,
            ordinal
          );
        });
      }
      db.exec('DELETE FROM archive_pending;');
      if (!inTransaction) db.exec('COMMIT');
    } catch (e) {
      if (!inTransaction) rollback(db);
      throw e;
    }
  }
  override appendBatch(records: readonly HorseJournalRecord[]): Array<'recorded' | 'replayed'> {
    if (!this.archive) return super.appendBatch(records);
    if (this.archiveReadOnly) throw Error('Horse journal is read only');
    this.assertLegacy();
    if (!Array.isArray(records) || records.length < 1 || records.length > 16)
      throw Error('Horse journal batch exceeds bounds');
    for (const record of records) validateHorseJournalRecord(record);
    // The canonical JSON of each record, computed once: a record's canonical
    // form is its own canonical form (the capture is a parse of it), so the
    // identity comparison and the segment reuse these strings.
    const capturedJson = records.map((r) => horseJournalJson(r));
    const captured = capturedJson.map((json) => JSON.parse(json) as HorseJournalRecord);
    if (capturedJson.reduce((n, json) => n + Buffer.byteLength(json), 0) > DECODE_BYTES)
      throw Error('Horse journal batch exceeds bounds');
    this.finishRetired();
    this.finishPending();
    // Outside the write transaction: at most one directory read per refresh
    // interval, and a binary search only when a declaration first applies.
    this.refreshDeclaredHolds();
    const db = this.catalog!;
    db.exec('BEGIN IMMEDIATE');
    let outcomes: Array<'recorded' | 'replayed'>;
    try {
      // A competing connection may have reserved a batch after finishPending.
      if (db.prepare('SELECT id FROM archive_pending LIMIT 1').get()) this.finishPending(true);
      const fresh: HorseJournalRecord[] = [];
      const freshJson: string[] = [];
      outcomes = captured.map((record, index) => {
        const json = capturedJson[index]!;
        const old = this.db
          .prepare(
            'SELECT record_json FROM horse_journal_events WHERE event_id=? OR (producer_id=? AND sequence=?)'
          )
          .all(record.eventId, record.producerId, record.sequence);
        const archived = db
          .prepare(
            'SELECT * FROM archive_events WHERE event_id=? OR (producer_id=? AND sequence=?)'
          )
          .all(record.eventId, record.producerId, record.sequence);
        const local = fresh.filter(
          (r) =>
            r.eventId === record.eventId ||
            (r.producerId === record.producerId && r.sequence === record.sequence)
        );
        if (old.length + archived.length + local.length) {
          if (
            old.length + archived.length + local.length !== 1 ||
            (old.length && old[0]!.record_json !== json) ||
            (local.length && horseJournalJson(local[0]) !== json)
          )
            throw Error('Horse journal identity conflict');
          if (archived.length) {
            const row = archived[0]!;
            if (row.record_sha !== digest(json)) throw Error('Horse journal identity conflict');
            const meta = db
              .prepare('SELECT * FROM archive_segments WHERE sha=?')
              .get(row.segment_sha!);
            if (
              !meta ||
              horseJournalJson(this.readSegment(meta).records[Number(row.ordinal)]) !== json
            )
              throw Error('Horse archive replay custody unavailable');
          }
          return 'replayed';
        }
        fresh.push(record);
        freshJson.push(json);
        return 'recorded';
      });
      const segments = segmentsFor(fresh, freshJson),
        usage = db.prepare('SELECT * FROM archive_meta WHERE id=1').get()!;
      if (
        !usage ||
        [usage.bytes, usage.segments, usage.records].some(
          (n) => !Number.isSafeInteger(n) || Number(n) < 0
        ) ||
        Number(usage.segments) > HORSE_JOURNAL_ARCHIVE_SEGMENTS ||
        Number(usage.records) > HORSE_JOURNAL_ARCHIVE_RECORDS
      )
        throw Error('Horse archive usage corruption');
      if (
        usage.max_bytes !== this.archive.maxBytes ||
        usage.max_segments !== this.archive.maxSegments
      )
        throw Error('Horse archive writer allocation changed');
      const bytes = segments.reduce((n, s) => n + s.bytes, 0);
      // The ring makes room here, inside the reservation transaction, before
      // anything is written: the oldest published segments are retired until
      // this batch fits every named quota. Only when nothing published is left
      // to retire does a quota still refuse, by name, and the publisher pauses.
      this.noteDeclaredBatch(fresh, bytes, segments.length);
      const quota = this.makeRoom(bytes, segments, fresh.length);
      if (quota) {
        // Whatever the ring retired stays retired: the refusal is this batch's
        // only. A rolled-back retirement would repeat, unchanged, at every
        // probe of a catalog ceiling, which frees pages only as whole leaves
        // empty; committed, each attempt brings that room nearer.
        db.exec('COMMIT');
        this.finishRetired();
        throw Error(
          quota === 'archive_bytes'
            ? 'horse_archive_byte_capacity'
            : quota === 'archive_segments'
              ? 'horse_archive_segment_capacity'
              : 'horse_archive_catalog_capacity'
        );
      }
      segments.forEach((s, i) =>
        db
          .prepare('INSERT INTO archive_pending VALUES(?,?,?,?,?,?,?)')
          .run(
            i + 1,
            s.sha,
            s.compressedSha,
            s.bytes,
            s.decodedBytes,
            s.records.length,
            s.compressed
          )
      );
      db.prepare(
        'UPDATE archive_meta SET bytes=bytes+?,segments=segments+?,records=records+? WHERE id=1'
      ).run(bytes, segments.length, fresh.length);
      this.assertLegacy();
      db.exec('COMMIT');
    } catch (e) {
      rollback(db);
      throw e;
    }
    this.finishRetired();
    this.finishPending();
    return outcomes;
  }
  /** The ring. Runs inside the reservation transaction with nothing written
   * yet. While a named archive quota (bytes, segments and records, or catalog
   * pages) would refuse this batch, the oldest PUBLISHED segment is retired,
   * oldest first, until the batch fits. Only rows of archive_segments are
   * candidates: a reserved batch in archive_pending has not been published and
   * is never touched, so when nothing published remains the same named refusal
   * comes back and the publisher pauses on it. A batch that could not fit an
   * empty archive is refused before anything is retired. The filesystem's free
   * space is not a ring quota: the archive retires within its own allocation,
   * never to make room for whatever else filled the disk; free space enters only
   * through the time guarantee's floor (byteQuotaYieldsToAge) and the drain
   * below. Page counts are read on every pass rather than remembered: an
   * operator connection can lower the catalog ceiling, and the freelist changes
   * with every retirement.
   * DRAIN (2026-11-15, Hand Analysis B1 on f38ca7b7): an archive far above its
   * byte allocation (the time guarantee turned off or lowered, or the disk
   * floor reached) used to retire RING_RETIRE_LIMIT segments and then refuse
   * the batch, so capture dropped records for as long as the drain lasted. Now,
   * after RING_RETIRE_LIMIT retirements, a batch refused ONLY by the byte quota
   * is accepted while segments, records and catalog pages fit and the
   * filesystem keeps more than the drain minimum after it; the next appends keep
   * draining, RING_RETIRE_LIMIT at a time, until the bytes fit again.
   * (archive.ringRetireLimit lowers that bound in tests only.) */
  private makeRoom(bytes: number, segments: readonly Segment[], fresh: number): RingRefusal | null {
    if (!fresh) return null;
    this.appendBreachCounted = false;
    const db = this.catalog!;
    const empty = this.archiveQuotaRefusal(
      { bytes: 0, segments: 0, records: 0 },
      bytes,
      segments.length,
      fresh
    );
    if (empty) return empty;
    for (let retired = 0; ; retired++) {
      const usage = db.prepare('SELECT * FROM archive_meta WHERE id=1').get()!;
      const refusal: RingRefusal | null =
        this.archiveQuotaRefusal(usage, bytes, segments.length, fresh) ??
        (this.catalogHasRoom(fresh, segments) ? null : 'archive_catalog_capacity');
      const target = this.effectiveTargetMaxSegments();
      const softTargetExceeded =
        !refusal && target !== null && Number(usage.segments) + segments.length > target;
      if (!refusal && !softTargetExceeded) return null;
      if (retired >= (this.archive!.ringRetireLimit ?? RING_RETIRE_LIMIT)) {
        if (softTargetExceeded) return null;
        return refusal === 'archive_bytes' && this.drainMayAccept(usage, bytes, segments, fresh)
          ? null
          : refusal;
      }
      const oldest = this.oldestRetirable();
      if (!oldest) return refusal;
      // A hard quota (segments, records, catalog pages) or the per-shard inode
      // target retiring a segment the time guarantee covers is a named breach.
      if (refusal && refusal !== 'archive_bytes') this.noteHardQuotaRetirement(oldest);
      else if (softTargetExceeded) this.noteSoftTargetRetirement(oldest);
      this.retireSegment(oldest);
    }
  }
  /** The oldest published segment outside the evidence hold: first below the
   * held rowids, then above them. Two rowid seeks, never a scan across the
   * held segments. */
  private oldestRetirable(): Record<string, SQLOutputValue> | undefined {
    const db = this.catalog!;
    const runs = this.heldRuns;
    if (!runs)
      return (
        db.prepare(SQL_OLDEST_BELOW_HOLD).get(this.held.first) ??
        db.prepare(SQL_OLDEST_ABOVE_HOLD).get(this.held.last)
      );
    // Below, between and above at most two held runs: a rowid seek each.
    let previous = 0;
    for (const run of runs) {
      if (run.first > previous + 1) {
        const row = db.prepare(SQL_OLDEST_BETWEEN_HOLDS).get(previous, run.first);
        if (row) return row;
      }
      previous = run.last;
    }
    return previous >= Number.MAX_SAFE_INTEGER
      ? undefined
      : db.prepare(SQL_OLDEST_ABOVE_HOLD).get(previous);
  }
  /** Re-read the declared holds, at most once per refresh interval (always at
   * open). Never throws: a hold is never worth a stopped capture, so on any
   * failure the last applied run stays and the writer says so once. */
  private refreshDeclaredHolds(force = false): void {
    if (!this.declaredDirectory || this.archiveReadOnly || !this.catalog) return;
    const now = Date.now();
    if (!force && now - this.declaredCheckedAtMs < HORSE_JOURNAL_DECLARED_HOLD_REFRESH_MS) return;
    this.declaredCheckedAtMs = now;
    try {
      this.declaredHolds = this.readDeclaredHolds(now);
      this.applyDeclaredHolds();
    } catch {
      this.refuseDeclared('*', 'unavailable');
    }
  }
  /** One log line per file and reason; names only, never contents. */
  private refuseDeclared(name: string, reason: string): void {
    if (this.declaredRefusals.get(name) === reason) return;
    this.declaredRefusals.set(name, reason);
    const shown = name.replace(/[^A-Za-z0-9._*-]/g, '?').slice(0, 80);
    console.warn(
      `[HorseDecisionJournal] declared capture hold refused: ${shown} (${reason}); capture continues without it`
    );
  }
  /** The valid, unexpired declarations, at most HORSE_JOURNAL_DECLARED_HOLDS_MAX
   * of them, first by file name. Every other file is refused by name. */
  private readDeclaredHolds(now: number): HorseJournalDeclaredHold[] {
    const dir = this.declaredDirectory!;
    let names: string[];
    try {
      privatePath(dir, true);
      names = readdirSync(dir).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.declaredRefusals.clear();
        return [];
      }
      this.refuseDeclared('holds', 'directory_not_private');
      return [];
    }
    const valid: HorseJournalDeclaredHold[] = [];
    for (const name of names) {
      let reason: string | null = null;
      try {
        const path = join(dir, name);
        const s = lstatSync(path);
        if (
          s.isSymbolicLink() ||
          !s.isFile() ||
          s.nlink !== 1 ||
          (s.mode & 0o077) !== 0 ||
          (process.getuid && s.uid !== process.getuid())
        )
          reason = 'not_private';
        else if (s.size > HORSE_JOURNAL_DECLARED_HOLD_FILE_BYTES) reason = 'too_large';
        else {
          const hold = parseHorseJournalDeclaredHold(name, readFileSync(path, 'utf8'));
          if (typeof hold === 'string') reason = hold;
          else if (now > hold.expiresAtMs) reason = 'expired';
          else if (valid.length >= HORSE_JOURNAL_DECLARED_HOLDS_MAX) reason = 'too_many';
          else valid.push(hold);
        }
      } catch {
        reason = 'unreadable';
      }
      if (reason) this.refuseDeclared(name, reason);
      else this.declaredRefusals.delete(name);
    }
    for (const name of [...this.declaredRefusals.keys()])
      if (name !== '*' && name !== 'holds' && !names.includes(name))
        this.declaredRefusals.delete(name);
    return valid;
  }
  private segmentAt(rowid: number): Record<string, SQLOutputValue> | undefined {
    return this.catalog!.prepare(
      'SELECT rowid AS id,sha,compressed_sha,bytes,decoded_bytes,records FROM archive_segments WHERE rowid>=? ORDER BY rowid LIMIT 1'
    ).get(rowid);
  }
  private segmentTimes(segment: Record<string, SQLOutputValue>): { min: number; max: number } {
    const t = this.readSegment(segment).records.map((r) => r.atMs);
    return { min: Math.min(...t), max: Math.max(...t) };
  }
  /** The first rowid in [lo, hi] whose segment satisfies a predicate that is
   * false then true in rowid order (segments are appended in capture order);
   * hi + 1 when none does. One decoded segment per probe. */
  private firstSegmentWhere(
    lo: number,
    hi: number,
    ok: (segment: Record<string, SQLOutputValue>) => boolean
  ): number {
    let a = lo,
      b = hi + 1;
    while (a < b) {
      const segment = this.segmentAt(Math.floor((a + b) / 2));
      if (!segment || ok(segment)) b = Math.floor((a + b) / 2);
      else a = Number(segment.id) + 1;
    }
    return Number(this.segmentAt(a)?.id ?? hi + 1);
  }
  /** What the declared windows may keep: the hold budget less the configured
   * hold's run, which keeps its priority. */
  private declaredBudget(): { bytes: number; segments: number; records: number } {
    const b = horseJournalHoldBudget(this.archive!.maxBytes, this.effectiveMaxSegments());
    return {
      bytes: Math.max(0, b.bytes - this.envHeld.bytes),
      segments: Math.max(0, b.segments - this.envHeld.segments),
      records: Math.max(0, b.records - this.envHeld.records),
    };
  }
  /** Resolve the declared windows into one run of rowids: from the first
   * segment with a record at or after the earliest start, to the last segment
   * before the first one wholly after the latest end (open while that end has
   * not been passed). Totals are summed only over rowids not yet counted. */
  private applyDeclaredHolds(): void {
    const holds = this.declaredHolds;
    if (!holds.length) {
      if (this.declared)
        console.info(
          `[HorseDecisionJournal] declared capture holds released; the ring may retire their ${this.declared.segments} segments`
        );
      this.declared = null;
      this.rebuildHeldRuns();
      return;
    }
    const key = holds.map((h) => `${h.id}:${h.fromMs}:${h.untilMs}`).join('|');
    const fromMs = Math.min(...holds.map((h) => h.fromMs)),
      untilMs = Math.max(...holds.map((h) => h.untilMs));
    if (!this.declared || this.declared.key !== key)
      this.declared = {
        key,
        fromMs,
        untilMs,
        first: null,
        last: null,
        segments: 0,
        records: 0,
        bytes: 0,
        scannedTo: 0,
        pendingSegments: 0,
        pendingRecords: 0,
        pendingBytes: 0,
        trimmed: 0,
        budgetClosed: false,
      };
    const d = this.declared,
      db = this.catalog!;
    const bounds = db
      .prepare(
        'SELECT coalesce(min(rowid),1) AS lo,coalesce(max(rowid),0) AS hi FROM archive_segments'
      )
      .get()!;
    const lo = Number(bounds.lo),
      hi = Number(bounds.hi);
    if (d.first === null && hi >= lo) {
      const newest = this.segmentAt(hi);
      if (newest && this.segmentTimes(newest).max >= fromMs) {
        d.first = this.firstSegmentWhere(lo, hi, (s) => this.segmentTimes(s).max >= fromMs);
        d.scannedTo = d.first - 1;
        console.info(
          `[HorseDecisionJournal] declared capture hold applied from segment ${d.first} (${holds.length} declaration(s))`
        );
      }
    }
    if (d.first !== null && d.last === null && hi >= d.first) {
      const newest = this.segmentAt(hi);
      if (newest && this.segmentTimes(newest).min > untilMs) {
        const after = this.firstSegmentWhere(
          d.first,
          hi,
          (s) => this.segmentTimes(s).min > untilMs
        );
        d.last = Number(
          db
            .prepare('SELECT coalesce(max(rowid),0) AS n FROM archive_segments WHERE rowid<?')
            .get(after)!.n
        );
      }
    }
    if (d.first !== null) {
      const end = d.last ?? hi;
      if (end > d.scannedTo) {
        const t = this.rangeTotals(d.scannedTo + 1, end);
        d.segments += t.segments;
        d.records += t.records;
        d.bytes += t.bytes;
        d.scannedTo = end;
      }
      d.pendingSegments = d.pendingRecords = d.pendingBytes = 0;
      const budget = this.declaredBudget();
      if (d.segments > budget.segments || d.bytes > budget.bytes || d.records > budget.records) {
        const kept = this.lastWithin(d.first, end, budget);
        const keptTotals = this.rangeTotals(d.first, kept);
        const released = d.segments - keptTotals.segments;
        d.trimmed += released;
        d.segments = keptTotals.segments;
        d.records = keptTotals.records;
        d.bytes = keptTotals.bytes;
        d.last = kept;
        d.scannedTo = Math.max(kept, d.first - 1);
        d.budgetClosed = true;
        console.warn(
          `[HorseDecisionJournal] declared capture hold exceeds its budget of half the archive less the configured hold; kept its oldest ${d.segments} segments (${d.bytes} bytes) and released ${released} to the ring so capture keeps running`
        );
      }
    }
    this.rebuildHeldRuns();
  }
  /** Inside the reservation transaction, before the ring makes room, with the
   * batch's own record times (nothing decoded): the first batch wholly after
   * the latest window ends the open run at the segment before it, and a batch
   * that would carry the run past its budget ends it there too, keeping the
   * oldest. Window segments the budget turned away are counted as trimmed. */
  private noteDeclaredBatch(
    fresh: readonly HorseJournalRecord[],
    bytes: number,
    segments: number
  ): void {
    const d = this.declared;
    if (!d || d.first === null || !fresh.length) return;
    let earliest = Number.POSITIVE_INFINITY;
    for (const r of fresh) if (r.atMs < earliest) earliest = r.atMs;
    if (d.budgetClosed && earliest <= d.untilMs) d.trimmed += segments;
    if (d.last !== null) return;
    const newest = () =>
      Number(
        this.catalog!.prepare('SELECT coalesce(max(rowid),0) AS n FROM archive_segments').get()!.n
      );
    if (earliest > d.untilMs) {
      d.last = newest();
      this.rebuildHeldRuns();
      return;
    }
    const budget = this.declaredBudget();
    if (
      d.segments + d.pendingSegments + segments > budget.segments ||
      d.bytes + d.pendingBytes + bytes > budget.bytes ||
      d.records + d.pendingRecords + fresh.length > budget.records
    ) {
      d.last = newest();
      d.budgetClosed = true;
      d.trimmed += segments;
      console.warn(
        `[HorseDecisionJournal] declared capture hold reached its budget of half the archive less the configured hold; it keeps its oldest segments and the rest of its window is the ring's so capture keeps running`
      );
      this.rebuildHeldRuns();
      return;
    }
    d.pendingSegments += segments;
    d.pendingRecords += fresh.length;
    d.pendingBytes += bytes;
  }
  private rebuildHeldRuns(): void {
    const d = this.declared;
    if (!d || d.first === null || (d.last !== null && d.last < d.first)) {
      this.heldRuns = null;
      return;
    }
    const runs = [{ first: d.first, last: d.last ?? Number.MAX_SAFE_INTEGER }];
    if (this.held.last >= this.held.first) runs.push({ ...this.held });
    runs.sort((a, b) => a.first - b.first);
    const merged: Array<{ first: number; last: number }> = [];
    for (const run of runs) {
      const previous = merged[merged.length - 1];
      if (previous && run.first <= previous.last + 1)
        previous.last = Math.max(previous.last, run.last);
      else merged.push({ ...run });
    }
    this.heldRuns = merged;
  }
  /** Resolve the evidence hold at open, once per window. The published
   * segments whose records fall inside [fromMs, untilMs] are a contiguous run
   * of archive_segments rowids, because one writer appends batches in capture
   * order; the run is found by two binary searches that decode one segment per
   * probe (about forty in all on a full catalog), never a scan. It is recorded
   * with its counts in archive_hold, so every later open with the same window
   * keeps exactly that set, and it does not grow: segments appended after it
   * are the ring's. A released hold ("none") deletes the row. */
  private resolveHold(): void {
    const db = this.catalog!,
      hold = this.archive!.hold;
    const row = db.prepare('SELECT * FROM archive_hold WHERE id=1').get();
    let first = 1,
      last = 0,
      trimmedBefore = 0;
    if (
      hold &&
      row &&
      Number(row.from_ms) === hold.fromMs &&
      Number(row.until_ms) === hold.untilMs
    ) {
      first = Number(row.first_rowid);
      last = Number(row.last_rowid);
      trimmedBefore = Number(row.trimmed_segments ?? 0);
    } else if (hold) {
      const at = (rowid: number) =>
        db
          .prepare(
            'SELECT rowid AS id,sha,compressed_sha,bytes,decoded_bytes,records FROM archive_segments WHERE rowid>=? ORDER BY rowid LIMIT 1'
          )
          .get(rowid);
      const times = (segment: Record<string, SQLOutputValue>) => {
        const t = this.readSegment(segment).records.map((r) => r.atMs);
        return { min: Math.min(...t), max: Math.max(...t) };
      };
      const bounds = db
        .prepare(
          'SELECT coalesce(min(rowid),1) AS lo,coalesce(max(rowid),0) AS hi FROM archive_segments'
        )
        .get()!;
      const lo = Number(bounds.lo),
        hi = Number(bounds.hi);
      // The first rowid whose segment satisfies a predicate that is false then
      // true in rowid order; hi + 1 when none does.
      const firstWhere = (ok: (s: Record<string, SQLOutputValue>) => boolean): number => {
        let a = lo,
          b = hi + 1;
        while (a < b) {
          const segment = at(Math.floor((a + b) / 2));
          if (!segment || ok(segment)) b = Math.floor((a + b) / 2);
          else a = Number(segment.id) + 1;
        }
        return Number(at(a)?.id ?? hi + 1);
      };
      first = firstWhere((s) => times(s).max >= hold.fromMs);
      const after = firstWhere((s) => times(s).min > hold.untilMs);
      last = Number(
        db
          .prepare('SELECT coalesce(max(rowid),0) AS n FROM archive_segments WHERE rowid<?')
          .get(after)!.n
      );
      if (last < first) {
        first = 1;
        last = 0;
      }
    }
    // The hold's own budget: see horseJournalHoldBudget. Checked at every
    // open, against this writer's allocation, so a lowered allocation trims a
    // hold that fitted the old one. A trim keeps the oldest held segments.
    let trimmed = 0,
      totals = this.rangeTotals(first, last);
    if (hold) {
      const budget = horseJournalHoldBudget(this.archive!.maxBytes, this.archive!.maxSegments);
      if (
        totals.bytes > budget.bytes ||
        totals.segments > budget.segments ||
        totals.records > budget.records
      ) {
        const kept = this.lastWithin(first, last, budget);
        trimmed = totals.segments - this.rangeTotals(first, kept).segments;
        last = kept;
        if (last < first) {
          first = 1;
          last = 0;
        }
        totals = this.rangeTotals(first, last);
        // Counts only; no paths, digests or record bodies.
        console.warn(
          `[HorseDecisionJournal] evidence hold exceeds its budget of half the archive; kept its oldest ${totals.segments} segments (${totals.bytes} bytes) and released ${trimmed} to the ring so capture keeps running`
        );
      }
    }
    const unchanged =
      hold &&
      row &&
      Number(row.from_ms) === hold.fromMs &&
      Number(row.until_ms) === hold.untilMs &&
      Number(row.first_rowid) === first &&
      Number(row.last_rowid) === last &&
      Number(row.segments) === totals.segments &&
      Number(row.records) === totals.records &&
      Number(row.bytes ?? -1) === totals.bytes &&
      trimmed === 0;
    if (!unchanged) {
      db.exec('BEGIN IMMEDIATE');
      try {
        if (hold)
          db.prepare(
            'INSERT OR REPLACE INTO archive_hold(id,from_ms,until_ms,first_rowid,last_rowid,segments,records,bytes,trimmed_segments) VALUES(1,?,?,?,?,?,?,?,?)'
          ).run(
            hold.fromMs,
            hold.untilMs,
            first,
            last,
            totals.segments,
            totals.records,
            totals.bytes,
            trimmedBefore + trimmed
          );
        else db.exec('DELETE FROM archive_hold');
        db.exec('COMMIT');
      } catch (e) {
        rollback(db);
        throw e;
      }
    }
    this.held = { first, last };
    this.envHeld = totals;
  }
  /** Published segments, records and bytes in a rowid range: one rowid range
   * read of archive_segments (about 240,000 rows for the default hold). */
  private rangeTotals(
    first: number,
    last: number
  ): { segments: number; records: number; bytes: number } {
    const t = this.catalog!.prepare(
      'SELECT count(*) AS n,coalesce(sum(records),0) AS r,coalesce(sum(bytes),0) AS b FROM archive_segments WHERE rowid>=? AND rowid<=?'
    ).get(first, last)!;
    return { segments: Number(t.n), records: Number(t.r), bytes: Number(t.b) };
  }
  /** The last rowid in [first, last] such that the segments from first up to
   * it fit the budget; first - 1 when not even the first one does. Walks the
   * range once in rowid order, in bounded pages. */
  private lastWithin(
    first: number,
    last: number,
    budget: { bytes: number; segments: number; records: number }
  ): number {
    const page = this.catalog!.prepare(
      'SELECT rowid AS id,bytes,records FROM archive_segments WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT 4096'
    );
    let kept = first - 1,
      bytes = 0,
      records = 0,
      segments = 0;
    for (;;) {
      const rows = page.all(kept, last);
      if (!rows.length) return kept;
      for (const r of rows) {
        bytes += Number(r.bytes);
        records += Number(r.records);
        segments += 1;
        if (bytes > budget.bytes || records > budget.records || segments > budget.segments)
          return kept;
        kept = Number(r.id);
      }
    }
  }
  /** Retire one published segment inside the caller's transaction: its index
   * rows, its catalog row and its usage leave together, and its file name is
   * kept in archive_retired so the unlink after COMMIT is finished by the next
   * open or append if this process dies in between. The rows of the oldest
   * segment are the lowest rowids in archive_events, because each batch is
   * indexed in one transaction in ordinal order; that is checked by count
   * before the delete (there is no index on segment_sha, and building one on
   * a four-million-row catalog at open would outlast the writer's start
   * fence). A segment indexed any other way is deleted by event identity from
   * its own published file instead, and a mismatch on either path is the same
   * index corruption every reader refuses. */
  private retireSegment(row: Record<string, SQLOutputValue>): void {
    const db = this.catalog!;
    const sha = String(row.sha),
      records = Number(row.records),
      bytes = Number(row.bytes);
    if (
      !SHA.test(sha) ||
      !Number.isSafeInteger(records) ||
      records < 1 ||
      records > 16 ||
      !Number.isSafeInteger(bytes) ||
      bytes < 1
    )
      throw Error('Horse archive segment corruption');
    const first = Number(db.prepare(SQL_OLDEST_EVENT).get()!.n);
    const contiguous =
      Number.isSafeInteger(first) &&
      Number(db.prepare(SQL_COUNT_SEGMENT_RUN).get(first, first + records, sha)!.n) === records;
    let deleted = 0;
    if (contiguous)
      deleted = Number(db.prepare(SQL_DELETE_SEGMENT_RUN).run(first, first + records, sha).changes);
    else
      for (const record of this.readSegment(row).records)
        deleted += Number(db.prepare(SQL_DELETE_SEGMENT_EVENT).run(record.eventId, sha).changes);
    if (deleted !== records) throw Error('Horse archive index corruption');
    // No foreign-key scan here: see HORSE_ARCHIVE_CATALOG_CONNECTION.
    db.prepare(SQL_DELETE_SEGMENT).run(sha);
    db.prepare('INSERT OR REPLACE INTO archive_retired VALUES(?,?)').run(sha, bytes);
    db.prepare(
      'UPDATE archive_meta SET bytes=bytes-?,segments=segments-1,records=records-? WHERE id=1'
    ).run(bytes, records);
    db.prepare(
      'UPDATE archive_ring SET retired_segments=retired_segments+1,retired_records=retired_records+?,retired_bytes=retired_bytes+?,last_retired_at_ms=? WHERE id=1'
    ).run(records, bytes, Date.now());
    if (!this.ringAnnounced) {
      this.ringAnnounced = true;
      // Counts only; no paths, digests or record bodies.
      console.warn(
        '[HorseDecisionJournal] archive ring retired its oldest published segment so capture keeps running'
      );
    }
  }
  /** Unlink the files of segments whose catalog rows were retired by a
   * committed transaction, then forget their names. Runs at open and on every
   * append, bounded; a missing file is already gone and is not an error. */
  private finishRetired(): void {
    const db = this.catalog!;
    const rows = db
      .prepare('SELECT sha FROM archive_retired ORDER BY rowid LIMIT ?')
      .all(RING_UNLINK_LIMIT);
    if (!rows.length) return;
    const dir = join(this.archive!.directory, 'segments');
    for (const row of rows) {
      const sha = String(row.sha);
      if (!SHA.test(sha)) throw Error('Horse archive segment corruption');
      try {
        unlinkSync(join(dir, sha + '.ndjson.gz'));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
    }
    syncDirectory(dir);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of rows)
        db.prepare('DELETE FROM archive_retired WHERE sha=?').run(String(row.sha));
      db.exec('COMMIT');
    } catch (e) {
      rollback(db);
      throw e;
    }
  }
  /** Whether the ring could make room for this batch by retiring published
   * segments: the batch fits an empty archive and at least one published
   * segment exists. Shared by the probe, so a paused publisher is told there
   * is room exactly when the next append would retire to make it. */
  private ringCanMakeRoom(bytes: number, segments: number, fresh: number): boolean {
    if (this.archiveQuotaRefusal({ bytes: 0, segments: 0, records: 0 }, bytes, segments, fresh))
      return false;
    return Boolean(this.oldestRetirable());
  }
  /** The byte and segment/record quotas, shared by the writer and the probe so
   * the two cannot disagree. A batch with nothing new reserves nothing. */
  private archiveQuotaRefusal(
    usage: Record<string, SQLOutputValue>,
    bytes: number,
    segments: number,
    fresh: number,
    options: { byteQuota?: boolean; probe?: boolean } = {}
  ): 'archive_bytes' | 'archive_segments' | null {
    const archive = this.archive!;
    const maxSegments = this.effectiveMaxSegments();
    if (
      options.byteQuota !== false &&
      fresh &&
      Number(usage.bytes) + bytes > archive.maxBytes &&
      !(
        Number(usage.bytes) > 0 &&
        this.byteQuotaYieldsToAge(bytes, segments, options.probe === true)
      )
    )
      return 'archive_bytes';
    if (
      fresh &&
      (Number(usage.segments) + segments > maxSegments ||
        Number(usage.records) + fresh > archiveRecordCap(maxSegments))
    )
      return 'archive_segments';
    return null;
  }
  /** True while the oldest retirable segment is younger than the minimum
   * retention and the filesystem keeps more than the disk byte and inode floors
   * after this batch: the byte allocation then yields and nothing is retired for
   * it. Hard quotas (segments, records, catalog pages) never yield. */
  private byteQuotaYieldsToAge(
    incomingBytes: number,
    incomingSegments: number,
    probe = false
  ): boolean {
    const archive = this.archive!;
    const minRetentionMs = archive.minRetentionMs ?? 0;
    if (!(minRetentionMs > 0)) return false;
    const oldest = this.oldestRetirable();
    if (!oldest) return false;
    const ageMs = this.segmentAgeMs(oldest);
    const disk = this.freeDisk();
    const diskFloorBytes = archive.diskFloorBytes ?? 0;
    const diskFloorInodePct = archive.diskFloorInodePct ?? 0;
    const verdict = horseJournalByteQuotaVerdict({
      minRetentionMs,
      oldestAgeMs: ageMs,
      freeBytes: disk.bytes,
      incomingBytes,
      diskFloorBytes,
      ...(diskFloorInodePct > 0
        ? {
            freeInodes: disk.freeInodes,
            totalInodes: disk.totalInodes,
            incomingSegments,
            diskFloorInodePct,
          }
        : {}),
    });
    if (verdict === 'breach' && !probe) {
      const byteBreach =
        disk.bytes === null || disk.bytes - Math.max(0, incomingBytes) <= diskFloorBytes;
      this.noteRetentionBreach(
        disk.bytes === null ? 'disk_unreadable' : byteBreach ? 'disk_floor' : 'inode_floor'
      );
    }
    return verdict === 'keep';
  }
  /** Age of a published segment from its file time (a segment file is written
   * once and never touched again), remembered by digest; null when unreadable. */
  private segmentAgeMs(segment: Record<string, SQLOutputValue>): number | null {
    const sha = String(segment.sha);
    if (this.oldestAge?.sha !== sha) {
      let mtimeMs: number | null = null;
      try {
        mtimeMs = lstatSync(join(this.archive!.directory, 'segments', sha + '.ndjson.gz')).mtimeMs;
      } catch {
        mtimeMs = null;
      }
      this.oldestAge = { sha, mtimeMs };
    }
    const m = this.oldestAge.mtimeMs;
    return m === null ? null : Math.max(0, Date.now() - m);
  }
  /** The archive filesystem's free bytes and inode counts, read at most once a
   * second; nulls when statfs fails. */
  private freeDisk(): {
    bytes: number | null;
    freeInodes: number | null;
    totalInodes: number | null;
  } {
    const now = Date.now();
    if (!this.freeRead || now - this.freeRead.atMs >= 1000) {
      let free: number | null = null;
      let freeInodes: number | null = null;
      let totalInodes: number | null = null;
      try {
        const fs = statfsSync(this.archive!.directory);
        free = Number(fs.bavail) * Number(fs.bsize);
        if (!Number.isFinite(free)) free = null;
        const ffree = Number(fs.ffree);
        const files = Number(fs.files);
        if (Number.isFinite(ffree) && Number.isFinite(files) && files > 0) {
          freeInodes = ffree;
          totalInodes = files;
        }
      } catch {
        free = null;
        freeInodes = null;
        totalInodes = null;
      }
      this.freeRead = { atMs: now, bytes: free, freeInodes, totalInodes };
    }
    return this.freeRead;
  }
  private freeBytes(): number | null {
    return this.freeDisk().bytes;
  }
  /** B1: whether a batch the byte quota alone refuses after RING_RETIRE_LIMIT
   * retirements may be written while the ring keeps draining. Every other
   * quota must fit, and the filesystem must keep more than the drain minimum
   * (1 GiB, or the disk floor when that is configured lower) after the batch;
   * an unreadable filesystem refuses, as before. */
  private drainMayAccept(
    usage: Record<string, SQLOutputValue>,
    bytes: number,
    segments: readonly Segment[],
    fresh: number
  ): boolean {
    if (this.archiveQuotaRefusal(usage, bytes, segments.length, fresh, { byteQuota: false }))
      return false;
    if (!this.catalogHasRoom(fresh, segments)) return false;
    const free = this.freeBytes();
    if (free === null) return false;
    const floor = this.archive!.diskFloorBytes;
    const minimum =
      floor !== undefined && floor > 0
        ? Math.min(HORSE_JOURNAL_DRAIN_MIN_FREE_BYTES, floor)
        : HORSE_JOURNAL_DRAIN_MIN_FREE_BYTES;
    return free - Math.max(0, bytes) > minimum;
  }
  private noteHardQuotaRetirement(segment: Record<string, SQLOutputValue>): void {
    const minRetentionMs = this.archive!.minRetentionMs ?? 0;
    if (!(minRetentionMs > 0)) return;
    const ageMs = this.segmentAgeMs(segment);
    if (ageMs !== null && ageMs < minRetentionMs) this.noteRetentionBreach('hard_quota');
  }
  private noteSoftTargetRetirement(segment: Record<string, SQLOutputValue>): void {
    const minRetentionMs = this.archive!.minRetentionMs ?? 0;
    if (!(minRetentionMs > 0)) return;
    const ageMs = this.segmentAgeMs(segment);
    if (ageMs !== null && ageMs < minRetentionMs) this.noteRetentionBreach('inode_target');
  }
  /** Counts a breach once per append and names it at most once a minute.
   * Counts and causes only; no paths, digests or record bodies. */
  private noteRetentionBreach(
    cause: 'disk_floor' | 'disk_unreadable' | 'inode_floor' | 'inode_target' | 'hard_quota'
  ): void {
    if (this.appendBreachCounted) return;
    this.appendBreachCounted = true;
    this.retentionBreaches++;
    const now = Date.now();
    if (now - this.retentionBreachLoggedAtMs < 60_000) return;
    this.retentionBreachLoggedAtMs = now;
    const hours = Math.round((this.archive!.minRetentionMs ?? 0) / 3_600_000);
    const why =
      cause === 'disk_floor'
        ? 'free disk is at the floor'
        : cause === 'disk_unreadable'
          ? 'free disk is unreadable'
          : cause === 'inode_floor'
            ? 'free inodes are at the floor'
            : cause === 'inode_target'
              ? 'the per-shard segment inode target is full'
              : 'a segment, record or catalog quota is full';
    console.warn(
      `[HorseDecisionJournal] journal_retention_guarantee_breached: ${why}, so the ring retires segments younger than ${hours} h (breaches since open: ${this.retentionBreaches})`
    );
  }
  private catalogPagesNeeded(records: number, segments: readonly Segment[]): number {
    return (
      records * CATALOG_PAGES_PER_RECORD +
      segments.reduce((n, s) => n + Math.ceil(s.bytes / CATALOG_OVERFLOW_BYTES) + 1, 0) +
      CATALOG_MARGIN_PAGES
    );
  }
  private catalogHasRoom(records: number, segments: readonly Segment[]): boolean {
    const db = this.catalog!;
    const pages = Number(db.prepare('PRAGMA page_count').get()!.page_count),
      max = Number(db.prepare('PRAGMA max_page_count').get()!.max_page_count),
      free = Number(db.prepare('PRAGMA freelist_count').get()!.freelist_count);
    if (![pages, max, free].every((n) => Number.isSafeInteger(n) && n >= 0))
      throw Error('Horse archive catalog state unavailable');
    if (max === 0) return true;
    return max - pages + free >= this.catalogPagesNeeded(records, segments);
  }
  /** Read-only answer to one question from a publisher paused at a quota:
   * would this exact batch be refused by a named quota now? It reads the usage
   * row, the catalog page counts and the filesystem's free space, and never
   * reserves, writes, finishes pending work or deletes anything; no quota
   * grants permission to delete records. Conservative: every probed record is
   * counted as new, and any reserved batch still pending is charged too. An
   * answer of room is an estimate; if the append is still refused the
   * publisher pauses again and asks at its next probe. */
  capacityRefusal(
    records: readonly HorseJournalRecord[]
  ):
    | 'archive_bytes'
    | 'archive_segments'
    | 'archive_catalog_capacity'
    | 'archive_storage_capacity'
    | null {
    if (!Array.isArray(records) || records.length < 1 || records.length > 16)
      throw Error('Horse journal batch exceeds bounds');
    for (const record of records) validateHorseJournalRecord(record);
    const captured = records.map((r) => JSON.parse(horseJournalJson(r)) as HorseJournalRecord);
    if (captured.reduce((n, r) => n + Buffer.byteLength(horseJournalJson(r)), 0) > DECODE_BYTES)
      throw Error('Horse journal batch exceeds bounds');
    // The legacy spool has no named quota; the publisher never pauses on it.
    if (!this.archive) return null;
    if (this.archiveReadOnly) throw Error('Horse journal is read only');
    this.assertLegacy();
    const db = this.catalog!;
    const usage = db.prepare('SELECT * FROM archive_meta WHERE id=1').get();
    if (
      !usage ||
      [usage.bytes, usage.segments, usage.records].some(
        (n) => !Number.isSafeInteger(n) || Number(n) < 0
      )
    )
      throw Error('Horse archive usage corruption');
    const segments = segmentsFor(captured);
    const bytes = segments.reduce((n, s) => n + s.bytes, 0);
    const pending = Number(
      db.prepare('SELECT coalesce(sum(records),0) AS n FROM archive_pending').get()!.n
    );
    if (!Number.isSafeInteger(pending) || pending < 0)
      throw Error('Horse archive pending exceeds bounds');
    // A ring quota answers room when the append would retire published
    // segments to make it; a reserved (unpublished) batch is never room.
    const quota: RingRefusal | null =
      this.archiveQuotaRefusal(usage, bytes, segments.length, captured.length, { probe: true }) ??
      (this.catalogHasRoom(captured.length + pending, segments)
        ? null
        : 'archive_catalog_capacity');
    if (quota && !this.ringCanMakeRoom(bytes, segments.length, captured.length)) return quota;
    // ENOSPC and a full disk under SQLite: the segment file, the catalog pages
    // and their rollback copy must all fit in what the filesystem will give us.
    const fs = statfsSync(this.archive.directory);
    const free = Number(fs.bavail) * Number(fs.bsize);
    const needed =
      bytes +
      2 * this.catalogPagesNeeded(captured.length + pending, segments) * CATALOG_PAGE_BYTES +
      1024 * 1024;
    if (!Number.isFinite(free) || free < needed) return 'archive_storage_capacity';
    return null;
  }
  override readHand(handKey: string): readonly HorseJournalRecord[] {
    this.assertLegacy();
    const old = super.readHand(handKey);
    if (!this.archive) return old;
    const oldBytes = old.reduce((n, r) => n + Buffer.byteLength(horseJournalJson(r)), 0);
    const db = this.catalog!;
    let snapshot: {
      pending: ReturnType<HorseDecisionJournalStore['capturePendingRows']>;
      segments: Array<{
        meta: Record<string, SQLOutputValue>;
        rows: Array<Record<string, SQLOutputValue>>;
      }>;
    };
    db.exec('BEGIN');
    try {
      const pending = this.capturePendingRows();
      const rows = db
        .prepare(
          'SELECT * FROM archive_events WHERE hand_key=? ORDER BY producer_id,sequence LIMIT 257'
        )
        .all(handKey);
      if (
        old.length + rows.length > 256 ||
        oldBytes + rows.reduce((n, r) => n + Number(r.record_bytes), 0) > 8 * 1024 * 1024
      )
        throw Error('Horse journal read exceeds bounds');
      const grouped = new Map<string, typeof rows>();
      for (const row of rows) {
        const key = String(row.segment_sha);
        const group = grouped.get(key) ?? [];
        group.push(row);
        grouped.set(key, group);
      }
      const segments = [...grouped].map(([sha, rows]) => {
        const meta = db.prepare('SELECT * FROM archive_segments WHERE sha=?').get(sha);
        if (!meta) throw Error('Horse archive index corruption');
        return { meta, rows };
      });
      db.exec('COMMIT');
      snapshot = { pending, segments };
    } catch (e) {
      rollback(db);
      throw e;
    }
    // Immutable segments and copied pending bytes remain bound to that one
    // snapshot. Release the SQLite shared lock before file I/O, decompression
    // and hashing, so an observer cannot hold up the writer's durable COMMIT.
    const pending = this.readPendingSegments(snapshot.pending);
    let decodedBytes = pending.reduce((total, segment) => total + segment.decodedBytes, 0);
    if (pending.some((segment) => segment.records.some((record) => record.handKey === handKey)))
      throw Error('Horse archive custody pending');
    const records = [...old],
      seen = new Set(old.map((r) => r.eventId));
    for (const { meta, rows } of snapshot.segments) {
      // Keep the cumulative bound independent of selected-record bytes.
      decodedBytes += Number(meta.decoded_bytes);
      if (!Number.isSafeInteger(decodedBytes) || decodedBytes > 32 * 1024 * 1024)
        throw Error('Horse journal archive read exceeds decode bounds');
      let segment: Segment;
      try {
        segment = this.readSegment(meta);
      } catch (e) {
        // The ring may have retired this segment between the snapshot and the
        // file read. Its records are then missing, as any retired record is;
        // a file that is gone while its catalog row remains is corruption.
        if (
          (e as NodeJS.ErrnoException).code === 'ENOENT' &&
          !db.prepare('SELECT 1 AS n FROM archive_segments WHERE sha=?').get(String(meta.sha))
        )
          continue;
        throw e;
      }
      for (const row of rows) {
        const record = segment.records[Number(row.ordinal)];
        if (
          !record ||
          record.eventId !== row.event_id ||
          record.producerId !== row.producer_id ||
          record.sequence !== row.sequence ||
          record.handKey !== handKey ||
          digest(horseJournalJson(record)) !== row.record_sha ||
          Buffer.byteLength(horseJournalJson(record)) !== row.record_bytes ||
          seen.has(record.eventId)
        )
          throw Error('Horse archive index corruption');
        seen.add(record.eventId);
        records.push(Object.freeze(record));
      }
    }
    this.assertLegacy();
    return records.sort(
      (a, b) => a.producerId.localeCompare(b.producerId) || a.sequence - b.sequence
    );
  }
  /** Aggregate-only private operational output. Reserved includes the sole
   * pending batch; no IDs, cards, paths or record bodies are returned. */
  storageStats(): {
    legacy: { bytes: number; records: number; maxBytes: number; maxRecords: number };
    archive: null | {
      compressedBytes: number;
      segments: number;
      records: number;
      pendingSegments: number;
      /** Segments whose file and index rows are committed: the ring's
       * candidates. segments minus pendingSegments. */
      publishedSegments: number;
      /** Retired by the ring since the catalog was created. */
      retiredSegments: number;
      retiredRecords: number;
      /** Published segments the evidence hold keeps from the ring. */
      heldSegments: number;
      heldRecords: number;
      /** Compressed bytes of the held segments, the hold's budget (half the
       * byte allocation), and the window's segments the budget released to
       * the ring. */
      heldBytes: number;
      holdBudgetBytes: number;
      holdTrimmedSegments: number;
      /** Declared capture holds this writer applies, and files it refuses. */
      declaredHolds: number;
      declaredHoldRefusals: number;
      /** The time guarantee in force (0: off) and its breaches since open. */
      minRetentionMs: number;
      retentionBreaches: number;
      catalogBytes: number;
      maxRowid: number;
      maxBytes: number;
      maxSegments: number;
      maxRecords: number;
      maxCatalogBytes: number;
      appliedMaxCatalogBytes: number | null;
    };
  } {
    this.assertLegacy();
    const legacy = this.db
      .prepare('SELECT bytes,records FROM horse_journal_usage WHERE id=1')
      .get()!;
    let archive = null;
    if (this.catalog) {
      this.catalog.exec('BEGIN');
      try {
        const usage = this.catalog.prepare('SELECT * FROM archive_meta WHERE id=1').get()!;
        if (
          !usage ||
          [usage.bytes, usage.segments, usage.records].some(
            (n) => !Number.isSafeInteger(n) || Number(n) < 0
          ) ||
          !Number.isSafeInteger(usage.max_bytes) ||
          Number(usage.max_bytes) < 1 ||
          !Number.isSafeInteger(usage.max_segments) ||
          Number(usage.max_segments) < 1 ||
          Number(usage.max_segments) > HORSE_JOURNAL_ARCHIVE_SEGMENTS
        )
          throw Error('Horse archive usage corruption');
        const pendingSegments = Number(
          this.catalog.prepare('SELECT count(*) AS n FROM archive_pending').get()!.n
        );
        // A catalog written before the ring existed has no archive_ring row
        // until a writer opens it; a read-only observer then reports zero.
        const ring = this.catalog
          .prepare("SELECT 1 AS n FROM sqlite_master WHERE type='table' AND name='archive_ring'")
          .get()
          ? this.catalog
              .prepare('SELECT retired_segments,retired_records FROM archive_ring WHERE id=1')
              .get()
          : undefined;
        // Absent before a hold-aware writer opened the catalog, or released.
        const hold = this.catalog
          .prepare("SELECT 1 AS n FROM sqlite_master WHERE type='table' AND name='archive_hold'")
          .get()
          ? this.catalog.prepare('SELECT * FROM archive_hold WHERE id=1').get()
          : undefined;
        archive = {
          compressedBytes: Number(usage.bytes),
          segments: Number(usage.segments),
          records: Number(usage.records),
          pendingSegments,
          publishedSegments: Math.max(0, Number(usage.segments) - pendingSegments),
          retiredSegments: Number(ring?.retired_segments ?? 0),
          retiredRecords: Number(ring?.retired_records ?? 0),
          // The configured hold's row plus this writer's declared capture holds.
          heldSegments: Number(hold?.segments ?? 0) + (this.declared?.segments ?? 0),
          heldRecords: Number(hold?.records ?? 0) + (this.declared?.records ?? 0),
          // Absent from a hold row an earlier writer made until a writer of
          // this release opens the catalog.
          heldBytes: Number(hold?.bytes ?? 0) + (this.declared?.bytes ?? 0),
          holdBudgetBytes: horseJournalHoldBudget(
            Number(usage.max_bytes),
            Number(usage.max_segments)
          ).bytes,
          holdTrimmedSegments: Number(hold?.trimmed_segments ?? 0) + (this.declared?.trimmed ?? 0),
          declaredHolds: this.declaredHolds.length,
          declaredHoldRefusals: [...this.declaredRefusals.keys()].length,
          minRetentionMs: this.archive?.minRetentionMs ?? 0,
          retentionBreaches: this.retentionBreaches,
          catalogBytes:
            Number(this.catalog.prepare('PRAGMA page_count').get()!.page_count) *
            CATALOG_PAGE_BYTES,
          // The rowid b-tree answers max() from its rightmost leaf; no scan.
          maxRowid: Number(
            this.catalog.prepare('SELECT coalesce(max(rowid),0) AS n FROM archive_events').get()!.n
          ),
          maxBytes: Number(usage.max_bytes),
          maxSegments: Number(usage.max_segments),
          // The record cap the writer enforces alongside the segment cap.
          maxRecords: archiveRecordCap(Number(usage.max_segments)),
          // Source policy of this reader's release, not the connection-local
          // pragma default of a read-only observer or another running writer.
          maxCatalogBytes: HORSE_JOURNAL_ARCHIVE_CATALOG_BYTES,
          // What this writer's connection applied and read back at open; null
          // for a read-only observer, which applies no ceiling of its own.
          appliedMaxCatalogBytes:
            this.appliedCatalogPages === undefined
              ? null
              : this.appliedCatalogPages * CATALOG_PAGE_BYTES,
        };
        this.catalog.exec('COMMIT');
      } catch (e) {
        rollback(this.catalog);
        throw e;
      }
    }
    return {
      legacy: {
        bytes: Number(legacy.bytes),
        records: Number(legacy.records),
        maxBytes: this.maxBytes,
        maxRecords: this.maxRecords,
      },
      archive,
    };
  }
  override close(): void {
    try {
      this.catalog?.close();
    } finally {
      super.close();
    }
  }
}

/** Deliberately finite public diagnostics; never forward arbitrary SQLite or
 * filesystem messages. BUSY/LOCKED retry classification stays unchanged. */
export function horseJournalCapacityReason(
  error: unknown
):
  | 'archive_bytes'
  | 'archive_segments'
  | 'archive_catalog_capacity'
  | 'archive_storage_capacity'
  | undefined {
  if (error instanceof Error && error.message === 'horse_archive_byte_capacity')
    return 'archive_bytes';
  if (error instanceof Error && error.message === 'horse_archive_segment_capacity')
    return 'archive_segments';
  // The named pre-reservation refusal; SQLITE_FULL below is the same limit
  // reached after a reservation, which the writer recovers at reopen.
  if (error instanceof Error && error.message === 'horse_archive_catalog_capacity')
    return 'archive_catalog_capacity';
  const e = error as { code?: unknown; errcode?: unknown } | null;
  if (e?.code === 'ENOSPC') return 'archive_storage_capacity';
  if (e?.code === 'ERR_SQLITE_ERROR' && typeof e.errcode === 'number' && (e.errcode & 255) === 13)
    return 'archive_storage_capacity';
  return undefined;
}
