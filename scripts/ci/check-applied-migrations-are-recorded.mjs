#!/usr/bin/env node
/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  A MIGRATION THE DATABASE HAS APPLIED MUST HAVE A FILE IN THIS REPO
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * WHY THIS EXISTS (2026-08-31)
 *
 * check-migrations-applied.mjs asks one direction: does every migration THIS
 * BRANCH ADDS exist in the live schema. It exists because a committed file that
 * never ran is a feature the code believes in and the database has never heard
 * of.
 *
 * Nothing has ever asked the other direction, and the other direction is worse.
 * Measured the day this was written:
 *
 *     89 migrations applied since 14:00 UTC
 *     49 of them had no file on origin/main
 *
 * Among those 49 were all THIRTEEN zero-drift ledger-hardening migrations - the
 * append-only chip_ledger, the auto-journal triggers, the incident system. They
 * sat unrecorded for hours because that session's GitHub token was refused, and
 * nothing anywhere noticed the repo had stopped matching the database.
 *
 * A Midway Union master reset rebuilds from these files. An applied migration
 * with no file is a hardening the production database has and the rebuild does
 * not - which is the one difference nobody would find until the money moved.
 *
 * SCOPE. The estate's own rule (see check-migrations-applied.mjs) is that older
 * migration files are history rather than truth, and auditing all 2,862 of them
 * is archaeology. So this defaults to a SEVEN DAY window: what has been applied
 * recently, and is it written down. Widen with --since for a deliberate audit.
 *
 * REPORTS BY DEFAULT, DOES NOT BLOCK. There are ~36 outstanding gaps from other
 * agents' in-flight work on the day this shipped, and failing every PR until
 * somebody else's branch lands would be an outage of its own. Run it with
 * --fail in a scheduled job or once the backlog is clear.
 *
 * Usage:
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
 *     node scripts/ci/check-applied-migrations-are-recorded.mjs [--since 20260825000000] [--fail] [--json]
 *
 * Exit: 0 clean (or gaps found without --fail) · 1 gaps found with --fail · 2 script error
 */
import { readdirSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { supabaseServerHeaders } from './supabase-auth-headers.mjs';
import { loadAliases } from './migration-aliases.mjs';

const DIR = 'supabase/migrations';
const args = process.argv.slice(2);
const FAIL_ON_GAP = args.includes('--fail');
const AS_JSON = args.includes('--json');

function argValue(name, dflt) {
  const i = args.indexOf(name);
  return i === -1 || !args[i + 1] ? dflt : args[i + 1];
}

/** Default floor: seven days ago, as a YYYYMMDD000000 version stamp. */
function defaultSince() {
  const d = new Date(Date.now() - 7 * 86400000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}000000`;
}

const SINCE = argValue('--since', defaultSince());

/**
 * IN FLIGHT IS NOT MISSING, FOR A WHILE (2026-09-27).
 *
 * This check used to be scheduled-only, because an agent applies a migration
 * and its pull request lands minutes or hours later, and failing every other
 * branch in that window would be an outage of its own. The price was that a
 * gap was reported twice a day to an issue nobody read, and 1,270 of them
 * accumulated. So it now also runs on every pull request and every push to
 * main (.github/workflows/migration-ledger-reconciled.yml) with a GRACE: a gap
 * younger than --grace-hours is listed as in flight and does not fail; an
 * older one fails. The applied version is the apply time the Supabase MCP
 * stamped, in UTC, so its age is read from the version itself.
 */
const GRACE_HOURS = Number(argValue('--grace-hours', '0'));

/**
 * A pull request that ADDS the missing file must be able to pass. The trusted
 * PR-time job checks out main, never the branch, so the branch's own new
 * migration filenames are passed in as data (names only - nothing from the
 * branch is executed) and indexed alongside main's.
 */
function extraFiles() {
  const raw = [argValue('--extra-files', ''), process.env.MIGRATION_EXTRA_FILES || '']
    .join('\n')
    .split(/[\n,]/)
    .map((s) => s.trim().split('/').pop())
    .filter(Boolean);
  return raw.filter((f) => /^[0-9A-Za-z_.-]+\.sql$/.test(f));
}

/** `20260927153827` -> the Date it names, in UTC. Anything else -> null. */
export function appliedAt(version) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(version));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Split gaps into those still inside the grace window and those past it. */
export function splitByGrace(missing, graceHours, now = Date.now()) {
  const inFlight = [];
  const overdue = [];
  for (const m of missing) {
    const at = appliedAt(m.version);
    if (graceHours > 0 && at && now - at.getTime() < graceHours * 3600000) inFlight.push(m);
    else overdue.push(m);
  }
  return { inFlight, overdue };
}
const URL_BASE = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

/**
 * THE PRECONDITIONS BELONG TO THE RUN, NOT TO THE IMPORT (2026-09-01).
 *
 * These two checks used to sit at module scope and call process.exit(2) there.
 * That is correct for the script and fatal for anything that wants to READ it:
 * a test importing the pure halves below never gets past the import, because a
 * missing SUPABASE_URL kills the process before the first assertion. Moved into
 * requireEnvironment(), which main() calls first, so the behaviour of running
 * the script is identical and the file can also be opened.
 */
function requireEnvironment() {
  if (!URL_BASE || !KEY) {
    console.error(
      'check-applied-migrations-are-recorded: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.'
    );
    process.exit(2);
  }

  if (!existsSync(DIR)) {
    console.error(
      `check-applied-migrations-are-recorded: ${DIR} not found - run from the repo root.`
    );
    process.exit(2);
  }
}

/**
 * What the repo records, indexed BY NAME as well as by version.
 *
 * Matching on the version stamp alone does not work here. Filenames are not
 * uniform - `20260831_ca_leak_fixes.sql` and `20260831144826_...` both exist -
 * and 28 files share the bare `20260831` stamp. Treating a shorter stamp as a
 * prefix match would let any one of them "record" every migration applied that
 * day, which is precisely the blindness this check exists to remove: measured,
 * it hid 47 of 49 real gaps.
 *
 * So the key is the NAME. `20260831144826_ca_leak_fixes.sql` records the
 * applied migration named `ca_leak_fixes` whatever stamp the file carries, and
 * an exact version match counts too. Naming is policed by
 * check-new-migration-version-collisions.mjs, not here.
 */
/**
 * THE DATE PREFIX BELONGS TO THE FILE, SOMETIMES TO THE NAME, AND SOMETIMES TO
 * BOTH (2026-09-01).
 *
 * The regex below strips a leading stamp off the FILE to get its name. But the
 * applied migration's own `name` is whatever the author typed, and a great many
 * of them typed the date into it: production holds an applied migration called
 * `20260825_perf_rakeback_stats_batch_set_based`, and the file recording it is
 * `20260825_perf_rakeback_stats_batch_set_based.sql`. Stripping one side and
 * not the other made those two different strings, and this check reported a
 * file that is sitting right there as missing.
 *
 * Measured 2026-09-01 before the fix: of 426 applied migrations reported as
 * unrecorded, 87 -- one in five -- had a file whose name contained the applied
 * name exactly. An alarm that is wrong a fifth of the time is an alarm people
 * learn to scroll past, and the 339 real gaps underneath it are the ones that
 * matter.
 *
 * Both sides are normalised now: a file is indexed under its stem AND under
 * that stem with the stamp removed, and an applied name is looked up as given
 * AND with its own leading stamp removed. Matching a name to a file carrying a
 * different stamp is already this check's stated philosophy - the name is the
 * key, the stamp is not - so this only completes it.
 */
const withoutStamp = (s) => s.replace(/^\d+[_-]/, '');

export function indexFrom(files) {
  const versions = new Set();
  const names = new Set();
  for (const f of files) {
    if (!f.endsWith('.sql')) continue;
    const stem = f.slice(0, -'.sql'.length);
    // The whole stem, for an applied name that carries its own date.
    names.add(stem.toLowerCase());
    const m = /^(\d+)[_-]?(.*)$/.exec(stem);
    if (!m) continue;
    versions.add(m[1]);
    if (m[2]) names.add(m[2].toLowerCase());
  }
  return { versions, names };
}

/**
 * Club Arena, World Hub and Club Commander install migrations into the same
 * database. Read both sibling directories from their protected main branches.
 * If a sibling cannot be read, report the index as unknown.
 */
const DEFAULT_SIBLINGS = 'Smarter-Poker/Smarter-Poker-World-Hub,Smarter-Poker/smarter-poker-commander';
const SIBLING_REPOS = (process.env.MIGRATION_SIBLING_REPOS || DEFAULT_SIBLINGS)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

export async function siblingMigrationFiles(
  repos = SIBLING_REPOS,
  token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || ''
) {
  const out = [];
  if (repos.length > 0 && !token) {
    throw new Error('sibling migration index is UNKNOWN: no estate read token was provided');
  }
  for (const repo of repos) {
    try {
      // NOT the Contents API for the migration listing: it caps a directory at
      // 1,000 entries. Resolve the directory through Contents, then use its
      // Git Trees endpoint to list every file.
      const headers = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
      };
      const parent = await fetch(`https://api.github.com/repos/${repo}/contents/supabase?ref=main`, { headers });
      if (!parent.ok) {
        throw new Error(`could not read ${repo}/supabase (${parent.status})`);
      }
      const dir = (await parent.json()).find((e) => e && e.type === 'dir' && e.name === 'migrations');
      if (!dir) {
        throw new Error(`${repo} has no readable supabase/migrations directory`);
      }
      const tree = await fetch(`https://api.github.com/repos/${repo}/git/trees/${dir.sha}`, { headers });
      if (!tree.ok) {
        throw new Error(`could not list ${repo}/supabase/migrations tree (${tree.status})`);
      }
      const body = await tree.json();
      if (!Array.isArray(body.tree)) throw new Error(`${repo} returned no migrations tree`);
      if (body.truncated) {
        throw new Error(`${repo} migrations tree was truncated by the API`);
      }
      for (const e of body.tree) if (e && e.type === 'blob') out.push(e.path);
    } catch (err) {
      throw new Error(
        `sibling migration index is UNKNOWN for ${repo}: ${err?.message || err}`
      );
    }
  }
  return out;
}

async function repoFiles() {
  return [...readdirSync(DIR), ...extraFiles(), ...(await siblingMigrationFiles())];
}

/**
 * RECORDED UNDER A DIFFERENT VERSION (2026-10-25).
 *
 * The Supabase MCP `apply_migration` stamps the history row with the time of
 * the apply, not the version in the file name. On 2026-10-24
 * `20261024195842_cashier_transaction_history_scope.sql` was recorded as
 * `20261024203917 cashier_transaction_history_scope`, and
 * `20261024200548_plo5_one_two_madness_without_lightning.sql` as
 * `20261024204032`. Every check that keys on the version - the applier's
 * history lookup, the recording manifest, a reader comparing versions by hand -
 * then sees one migration as two: a file that never ran and a run with no file.
 *
 * recordedBy() already forgives an EXACT name with a different stamp, so the
 * gaps that reach the report here are the ones it cannot see: the history
 * stores a long name TRUNCATED (55 characters is the documented length; 60 has
 * been observed), and a truncated name equals no file. This names the file the
 * gap actually belongs to, so the fix is a rename and not an export of SQL the
 * repository already holds. It never clears the gap: a version the file does
 * not carry is still a disagreement, and --fail still fails on it.
 *
 * Returns the filenames (basename only) whose NAME part - everything after the
 * leading 14-digit version and its underscore, minus `.sql` - is the applied
 * row's name, or begins with it when the name is long enough to have been
 * truncated. A file already carrying the applied version is not "another"
 * version and is never returned.
 */
export const TRUNCATED_NAME_LENGTH = 55;

export function fileNamePart(file) {
  const base = String(file).split('/').pop();
  const m = /^(\d{14})_(.+)\.sql$/.exec(base);
  return m ? { version: m[1], name: m[2].toLowerCase(), file: base } : null;
}

export function recordedUnderAnotherVersion(migration, files) {
  const version = String(migration?.version || '');
  const name = String(migration?.name || '')
    .toLowerCase()
    .replace(/\.sql$/, '');
  if (name.length === 0) return [];
  const wanted = [name, withoutStamp(name)].filter((n, i, a) => n.length > 0 && a.indexOf(n) === i);
  const out = new Set();
  for (const f of files || []) {
    const part = fileNamePart(f);
    if (!part || part.version === version) continue;
    for (const n of wanted) {
      if (part.name === n || (n.length >= TRUNCATED_NAME_LENGTH && part.name.startsWith(n))) {
        out.add(part.file);
      }
    }
  }
  return [...out].sort();
}

/** The one line a reader acts on, for a gap whose file is here under another version. */
export function differentVersionHint(migration, file) {
  return (
    `RECORDED UNDER A DIFFERENT VERSION: applied ${migration.version} ${migration.name}; ` +
    `file ${file} - rename the file to ${migration.version}_${migration.name}.sql ` +
    `(the database is the truth) or install through Apply Merged Migration`
  );
}

/**
 * THREE SHAPES THIS USED TO MISS (2026-09-27), all measured against the full
 * history rather than the seven-day window:
 *
 *   - a name stored WITH its extension (`20260311_bbj_player_id_column.sql`),
 *     which never equals a file stem;
 *   - a version that is not a stamp at all but the whole stem
 *     (`20260819_ca_player_stats_full_rpc`, recorded with an empty name);
 *   - a migration recorded under an apply-time version AND name, whose file
 *     carries the author's - see scripts/ci/migration-aliases.mjs.
 */
export function recordedBy(index, migration, aliases) {
  const version = String(migration.version || '');
  if (index.versions.has(version)) return true;
  if (index.names.has(version.toLowerCase())) return true;
  if (aliases?.byVersion?.has(version)) return true;
  const name = String(migration.name || '').toLowerCase().replace(/\.sql$/, '');
  if (name.length === 0) return false;
  if (index.names.has(name)) return true;
  const bare = withoutStamp(name);
  return bare.length > 0 && index.names.has(bare);
}

/**
 * PAGED (2026-09-03). PostgREST caps a response at 1,000 rows, and the RPC
 * orders oldest-first, so with 1,080 migrations applied since the window's
 * floor this check was silently blind to the NEWEST eighty - the ones most
 * likely to be unrecorded, including everything applied on the day it ran.
 * "5 of 1000" was read as a healthy report for days. Walk `limit`/`offset`
 * (a Range header is ignored on this RPC - verified live) until a page comes
 * back short.
 */
async function appliedMigrations() {
  const PAGE = 1000;
  const all = [];
  for (let from = 0; ; from += PAGE) {
    const res = await fetch(`${URL_BASE}/rest/v1/rpc/fn_ca_applied_migrations?limit=${PAGE}&offset=${from}`, {
      method: 'POST',
      headers: supabaseServerHeaders(KEY, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ p_since: SINCE }),
    });
    if (!res.ok && res.status !== 206) {
      const body = await res.text().catch(() => '');
      throw new Error(
        `fn_ca_applied_migrations returned ${res.status}. ` +
          `If it is missing, apply 20260831191832_the_repo_can_ask_what_the_database_has_applied. ${body.slice(0, 300)}`
      );
    }
    const page = await res.json();
    all.push(...page);
    if (page.length < PAGE) break;
  }
  return all;
}

async function main() {
  requireEnvironment();
  const applied = await appliedMigrations();
  const files = await repoFiles();
  const index = indexFrom(files);
  const aliases = loadAliases(undefined, { files: readdirSync(DIR) });
  if (aliases.error) {
    // COULD NOT TELL (10.86): without the alias table a known pair reads as a
    // gap, and a gap reported falsely is the alarm people learn to ignore.
    throw new Error(`the alias table is unreadable: ${aliases.error}`);
  }
  for (const r of aliases.rejected) console.error(`[applied-migrations-recorded] alias refused: ${r}`);
  const missing = applied.filter((m) => !recordedBy(index, m, aliases));
  const { inFlight, overdue } = splitByGrace(missing, GRACE_HOURS);
  // Still gaps, every one of them: this only names the file and the fix.
  const recordedElsewhere = missing
    .map((m) => ({ ...m, files: recordedUnderAnotherVersion(m, files) }))
    .filter((m) => m.files.length > 0);
  const elsewhereByVersion = new Map(recordedElsewhere.map((m) => [String(m.version), m.files]));

  if (AS_JSON) {
    console.log(
      JSON.stringify(
        { since: SINCE, applied: applied.length, missing, inFlight, overdue, recordedElsewhere },
        null,
        1
      )
    );
  } else if (missing.length === 0) {
    console.log(
      `[applied-migrations-recorded] OK — all ${applied.length} migration(s) applied since ${SINCE} have a file in ${DIR} or a sibling repo.`
    );
  } else {
    console.log('');
    console.log(
      `[applied-migrations-recorded] ${missing.length} of ${applied.length} migration(s) applied since ${SINCE} have NO FILE in this repo:`
    );
    console.log('');
    for (const m of missing) {
      console.log(`  ${m.version}  ${m.name}`);
      for (const f of elsewhereByVersion.get(String(m.version)) || []) {
        console.log(`    ${differentVersionHint(m, f)}`);
      }
    }
    console.log('');
    if (recordedElsewhere.length > 0) {
      console.log(
        `  ${recordedElsewhere.length} of them have a file here under ANOTHER version. The Supabase MCP`
      );
      console.log('  apply_migration records the apply time as the version, not the file\'s. They');
      console.log('  still count as gaps until the file carries the version the database holds.');
      console.log('');
    }
    console.log('  PUBLISHING.md installs migrations only from protected main, so each of these');
    console.log('  also needs its cause found: SQL applied from an unmerged branch or by hand.');
    console.log('  These ran against production and are not written down. A rebuild from this');
    console.log('  repo would not have them. Export each one and commit it — the applied SQL is');
    console.log('  in supabase_migrations.schema_migrations.statements, and the file should be');
    console.log('  named for the version it was applied under so the two can be tied together.');
    console.log('  If the same change is already here under its author\'s version and name,');
    console.log('  add a row to scripts/ci/applied-migration-aliases.json instead.');
    console.log('');
    if (GRACE_HOURS > 0) {
      console.log(
        `  ${inFlight.length} of them are younger than ${GRACE_HOURS}h (in flight; not failed), ` +
          `${overdue.length} are older (failed).`
      );
      for (const m of inFlight) console.log(`    in flight: ${m.version}  ${m.name}`);
      console.log('');
    }
  }

  if (overdue.length > 0 && FAIL_ON_GAP) process.exit(1);
}

/* Guarded so a test can import indexFrom/recordedBy without this script
   reaching for production. Same idiom as check-definer-authorization.mjs. */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('check-applied-migrations-are-recorded failed:', err.message);
    process.exit(2);
  });
}
