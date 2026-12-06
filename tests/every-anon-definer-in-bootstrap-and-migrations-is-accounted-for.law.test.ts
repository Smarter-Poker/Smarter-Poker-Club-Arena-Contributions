/**
 * ===========================================================================
 *  LAW: EVERY ANON-EXECUTABLE DEFINER IN BOOTSTRAP AND POST-BASELINE
 *       MIGRATIONS IS ACCOUNTED FOR BEFORE MERGE
 * ===========================================================================
 *
 * WHY THIS EXISTS (2026-12-05).
 *
 * World Hub shipped two read-only capability-token SECURITY DEFINER functions
 * (`fn_staking_link_is_active(p_token uuid)` and `fn_staking_statement(p_token uuid)`)
 * into the shared `pokeriq` database. PR #12682 captured them into
 * `supabase/bootstrap/pokeriq-catalog-reference.json` without updating
 * `docs/security/anon-executable-definers.json` or
 * `scripts/ci/definer-exposure-baseline.json`, turning both `Production
 * Integrity Audit` and `Schema Integrity Audit` red on `main` after merge.
 *
 * Simultaneously, `check-definer-authorization.mjs` had structural blind spots
 * relative to `check-anon-definer-grants.mjs`:
 *   1. `pokeriq-catalog-reference.json` was never cross-checked against
 *      `docs/security/anon-executable-definers.json`.
 *   2. In Supabase `public`, `ALTER DEFAULT PRIVILEGES` grants `EXECUTE` on
 *      newly created functions directly to `anon` IN ADDITION TO PostgreSQL's
 *      built-in `PUBLIC` default. Revoking from `PUBLIC` alone leaves `anon`
 *      granted; revoking from `anon` alone leaves `PUBLIC` granted.
 *   3. `check-anon-definer-grants.mjs` inspects `pg_proc.prosecdef AND
 *      has_function_privilege('anon', oid, 'EXECUTE')` across ALL `public`
 *      functions with zero exemption for `auth.uid()` bodies or `RETURNS trigger`.
 *
 * This law closes every one of those pre-merge gaps deterministically with no
 * database connection and no credentials:
 *   1. Seeds all `public` routines from `supabase/bootstrap/pokeriq-catalog-reference.json`.
 *   2. Replays every `supabase/migrations/*.sql` added or edited after
 *      `supabase/bootstrap/source-history.json` (`repositories.arena.files`).
 *   3. Tracks `PUBLIC` and `anon` `EXECUTE` privileges independently across
 *      `CREATE [OR REPLACE] FUNCTION`, `ALTER FUNCTION`, `DROP FUNCTION`, and
 *      `GRANT` / `REVOKE` statements.
 *   4. Requires every resulting `public` `SECURITY DEFINER` routine executable
 *      by `PUBLIC` or `anon` to be explicitly listed in
 *      `docs/security/anon-executable-definers.json` (`allowed[]`).
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const CATALOG_PATH = join(ROOT, 'supabase/bootstrap/pokeriq-catalog-reference.json');
const SOURCE_HISTORY_PATH = join(ROOT, 'supabase/bootstrap/source-history.json');
const MIGRATIONS_DIR = join(ROOT, 'supabase/migrations');
const MANIFEST_PATH = join(ROOT, 'docs/security/anon-executable-definers.json');

interface CatalogAclEntry {
  grantee: string;
  privilege: string;
}

interface CatalogRoutine {
  schema: string;
  name: string;
  args: string;
  definer: boolean;
  acl: CatalogAclEntry[] | null;
}

interface RoutineState {
  key: string;
  name: string;
  displaySig: string;
  definer: boolean;
  publicExec: boolean;
  anonExec: boolean;
}

const TYPE_ALIASES: ReadonlyArray<[RegExp, string]> = [
  [/\bpg_catalog\./gi, ''],
  [/\bpublic\./gi, ''],
  [/\btimestamptz\b/gi, 'timestamp with time zone'],
  [/\btimestamp\s*\(\s*\d+\s*\)\s+with\s+time\s+zone\b/gi, 'timestamp with time zone'],
  [/\btimestamp\s*\(\s*\d+\s*\)\s+without\s+time\s+zone\b/gi, 'timestamp without time zone'],
  [/\btimetz\b/gi, 'time with time zone'],
  [/\bint8\b/gi, 'bigint'],
  [/\bint4\b/gi, 'integer'],
  [/\bint2\b/gi, 'smallint'],
  [/\bint\b/gi, 'integer'],
  [/\bfloat8\b/gi, 'double precision'],
  [/\bfloat4\b/gi, 'real'],
  [/\bbool\b/gi, 'boolean'],
  [/\bvarchar(?:\s*\([^)]*\))?/gi, 'character varying'],
  [/\bchar\s*\([^)]*\)/gi, 'character'],
  [/\bdecimal(?:\s*\([^)]*\))?/gi, 'numeric'],
  [/\bnumeric\s*\([^)]*\)/gi, 'numeric'],
];

function stripSqlCommentsAndLiteralsForDdl(sql: string): string {
  const out: string[] = [];
  for (let i = 0; i < sql.length; ) {
    if (sql.startsWith('--', i)) {
      const end = sql.indexOf('\n', i + 2);
      i = end < 0 ? sql.length : end;
      out.push('\n');
    } else if (sql.startsWith('/*', i)) {
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql.startsWith('/*', i)) {
          depth += 1;
          i += 2;
        } else if (sql.startsWith('*/', i)) {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      out.push(' ');
    } else if (sql[i] === "'" || sql[i] === '"') {
      const quote = sql[i];
      const start = i;
      i += 1;
      while (i < sql.length) {
        if (sql[i] === quote) {
          i += 1;
          if (sql[i] === quote) {
            i += 1;
          } else {
            break;
          }
        } else {
          i += 1;
        }
      }
      out.push(quote === '"' ? sql.slice(start, i) : "''");
    } else if (sql[i] === '$' && !/[\w$]/.test(sql[i - 1] ?? '')) {
      const tagMatch = /^\$(?:[A-Za-z_]\w*)?\$/.exec(sql.slice(i));
      if (tagMatch) {
        const tag = tagMatch[0];
        const end = sql.indexOf(tag, i + tag.length);
        if (end >= 0) {
          out.push(`${tag}${tag}`);
          i = end + tag.length;
          continue;
        }
      }
      out.push(sql[i]);
      i += 1;
    } else {
      out.push(sql[i]);
      i += 1;
    }
  }
  return out.join('');
}

function splitTopLevelCommas(raw: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '(') depth += 1;
    else if (ch === ')' && depth > 0) depth -= 1;
    else if (ch === ',' && depth === 0) {
      parts.push(raw.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(raw.slice(start));
  return parts.map((s) => s.trim()).filter(Boolean);
}

function findMatchingParen(text: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const KNOWN_TYPE_STARTS = new Set([
  'uuid',
  'text',
  'integer',
  'int',
  'int2',
  'int4',
  'int8',
  'bigint',
  'smallint',
  'numeric',
  'decimal',
  'boolean',
  'bool',
  'json',
  'jsonb',
  'date',
  'time',
  'timetz',
  'timestamp',
  'timestamptz',
  'interval',
  'real',
  'float4',
  'float8',
  'double',
  'bytea',
  'inet',
  'cidr',
  'varchar',
  'char',
  'character',
  'void',
  'record',
  'regclass',
  'regtype',
  'regproc',
  'regprocedure',
  'oid',
  'name',
  'citext',
  'vector',
  'tsvector',
  'tsquery',
  'anyelement',
  'anyarray',
]);

function normalizeType(rawType: string): string {
  let t = rawType.trim().replace(/\s+/g, ' ');
  for (const [pattern, replacement] of TYPE_ALIASES) {
    t = t.replace(pattern, replacement);
  }
  t = t
    .replace(/\s*\[\s*\]/g, '[]')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return t;
}

function parseFunctionParams(rawArgs: string): { typeKey: string; identityArgs: string } {
  const items = splitTopLevelCommas(rawArgs);
  const types: string[] = [];
  const identityParts: string[] = [];

  for (const item of items) {
    let cleaned = item.replace(/\s+(?:DEFAULT|=)\s+[\s\S]*$/i, '').trim();
    if (!cleaned) continue;

    let mode = '';
    const modeMatch = /^(INOUT|OUT|VARIADIC|IN)\b\s+/i.exec(cleaned);
    if (modeMatch) {
      mode = modeMatch[1].toUpperCase();
      cleaned = cleaned.slice(modeMatch[0].length).trim();
    }
    if (mode === 'OUT') continue;

    let paramName = '';
    let typePart = cleaned;
    const tokens = cleaned.split(/\s+/);
    if (tokens.length >= 2) {
      const firstLower = tokens[0].replace(/^"|"$/g, '').toLowerCase();
      const firstIsSchemaQualified = tokens[0].includes('.');
      if (!firstIsSchemaQualified && !KNOWN_TYPE_STARTS.has(firstLower)) {
        paramName = tokens[0].replace(/^"|"$/g, '');
        typePart = cleaned.slice(tokens[0].length).trim();
      }
    }

    const normType = normalizeType(typePart);
    const prefix = mode === 'INOUT' || mode === 'VARIADIC' ? `${mode} ` : '';
    types.push(`${prefix}${normType}`);
    identityParts.push(paramName ? `${prefix}${paramName} ${normType}` : `${prefix}${normType}`);
  }

  return {
    typeKey: types.join(', '),
    identityArgs: identityParts.join(', '),
  };
}

function parseQualifiedName(raw: string): { schema: string; name: string } {
  const cleaned = raw.trim().replace(/"/g, '');
  const dot = cleaned.indexOf('.');
  if (dot < 0) {
    return { schema: 'public', name: cleaned.toLowerCase() };
  }
  return {
    schema: cleaned.slice(0, dot).toLowerCase(),
    name: cleaned.slice(dot + 1).toLowerCase(),
  };
}

export function replayMigrationSql(state: Map<string, RoutineState>, sql: string): void {
  const stripped = stripSqlCommentsAndLiteralsForDdl(sql);
  const statements = stripped.split(';');

  for (const rawStmt of statements) {
    const stmt = rawStmt.trim();
    if (!stmt) continue;

    // 1. CREATE [OR REPLACE] FUNCTION <name>(<args>) ...
    const createMatch = /^CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([A-Za-z0-9_."]+)\s*\(/i.exec(
      stmt
    );
    if (createMatch) {
      const openIdx = stmt.indexOf('(', createMatch[0].length - 1);
      const closeIdx = findMatchingParen(stmt, openIdx);
      if (closeIdx < 0) continue;
      const { schema, name } = parseQualifiedName(createMatch[1]);
      if (schema !== 'public') continue;
      const rawArgs = stmt.slice(openIdx + 1, closeIdx);
      const tail = stmt.slice(closeIdx + 1);
      const isDefiner = /\bSECURITY\s+DEFINER\b/i.test(tail);
      const { typeKey, identityArgs } = parseFunctionParams(rawArgs);
      const key = `${name}(${typeKey})`;
      const displaySig = `${name}(${identityArgs})`;
      const existing = state.get(key);
      if (existing) {
        existing.definer = isDefiner;
        if (identityArgs || !existing.displaySig.includes('(')) {
          existing.displaySig = displaySig;
        }
      } else {
        // In Supabase public schema, default privileges grant EXECUTE to BOTH PUBLIC and anon.
        state.set(key, {
          key,
          name,
          displaySig,
          definer: isDefiner,
          publicExec: true,
          anonExec: true,
        });
      }
      continue;
    }

    // 2. ALTER FUNCTION <name>(<args>) ... SECURITY DEFINER | INVOKER
    const alterMatch = /^ALTER\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?([A-Za-z0-9_."]+)\s*\(/i.exec(stmt);
    if (alterMatch) {
      const openIdx = stmt.indexOf('(', alterMatch[0].length - 1);
      const closeIdx = findMatchingParen(stmt, openIdx);
      if (closeIdx < 0) continue;
      const { schema, name } = parseQualifiedName(alterMatch[1]);
      if (schema !== 'public') continue;
      const { typeKey } = parseFunctionParams(stmt.slice(openIdx + 1, closeIdx));
      const tail = stmt.slice(closeIdx + 1);
      const entry = state.get(`${name}(${typeKey})`);
      if (entry) {
        if (/\bSECURITY\s+DEFINER\b/i.test(tail)) entry.definer = true;
        else if (/\bSECURITY\s+INVOKER\b/i.test(tail)) entry.definer = false;
      }
      continue;
    }

    // 3. DROP FUNCTION [IF EXISTS] <targets>
    const dropMatch = /^DROP\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?([\s\S]+)$/i.exec(stmt);
    if (dropMatch) {
      const body = dropMatch[1].replace(/\s+\b(?:CASCADE|RESTRICT)\b\s*$/i, '').trim();
      for (const target of splitTopLevelCommas(body)) {
        const openIdx = target.indexOf('(');
        if (openIdx < 0) {
          const { schema, name } = parseQualifiedName(target);
          if (schema !== 'public') continue;
          const matches = [...state.values()].filter((r) => r.name === name);
          if (matches.length === 1) state.delete(matches[0].key);
        } else {
          const closeIdx = findMatchingParen(target, openIdx);
          if (closeIdx < 0) continue;
          const { schema, name } = parseQualifiedName(target.slice(0, openIdx));
          if (schema !== 'public') continue;
          const { typeKey } = parseFunctionParams(target.slice(openIdx + 1, closeIdx));
          state.delete(`${name}(${typeKey})`);
        }
      }
      continue;
    }

    // 4. GRANT | REVOKE (ALL [PRIVILEGES] | EXECUTE) ON FUNCTION <targets> TO|FROM <roles>
    const aclMatch =
      /^(GRANT|REVOKE)\s+(?:GRANT\s+OPTION\s+FOR\s+)?([\s\S]+?)\s+ON\s+(?:FUNCTION|ROUTINES?|PROCEDURES?)\s+([\s\S]+?)\s+(TO|FROM)\s+([\s\S]+)$/i.exec(
        stmt
      );
    if (aclMatch) {
      const verb = aclMatch[1].toUpperCase();
      const privs = aclMatch[2].toUpperCase();
      if (!/\b(?:ALL|EXECUTE)\b/.test(privs)) continue;
      const targetsRaw = aclMatch[3].trim();
      const rolesRaw = aclMatch[5]
        .replace(/\s+WITH\s+GRANT\s+OPTION\b/i, '')
        .replace(/\s+\b(?:CASCADE|RESTRICT)\b/i, '')
        .trim();
      const roles = new Set(
        rolesRaw
          .split(',')
          .map((r) => r.trim().replace(/^"|"$/g, '').toLowerCase())
          .filter(Boolean)
      );
      const touchesPublic = roles.has('public');
      const touchesAnon = roles.has('anon');
      if (!touchesPublic && !touchesAnon) continue;

      for (const target of splitTopLevelCommas(targetsRaw)) {
        const openIdx = target.indexOf('(');
        let matched: RoutineState[] = [];
        if (openIdx < 0) {
          const { schema, name } = parseQualifiedName(target);
          if (schema !== 'public') continue;
          matched = [...state.values()].filter((r) => r.name === name);
        } else {
          const closeIdx = findMatchingParen(target, openIdx);
          if (closeIdx < 0) continue;
          const { schema, name } = parseQualifiedName(target.slice(0, openIdx));
          if (schema !== 'public') continue;
          const { typeKey } = parseFunctionParams(target.slice(openIdx + 1, closeIdx));
          const exact = state.get(`${name}(${typeKey})`);
          if (exact) matched = [exact];
        }
        for (const entry of matched) {
          if (verb === 'GRANT') {
            if (touchesPublic) entry.publicExec = true;
            if (touchesAnon) entry.anonExec = true;
          } else {
            if (touchesPublic) entry.publicExec = false;
            if (touchesAnon) entry.anonExec = false;
          }
        }
      }
    }
  }
}

function buildBaselineRoutineState(routines: CatalogRoutine[]): Map<string, RoutineState> {
  const state = new Map<string, RoutineState>();
  for (const r of routines) {
    if (r.schema !== 'public') continue;
    const rawArgs = (r.args || '').replace(/\bpublic\./g, '');
    const { typeKey } = parseFunctionParams(rawArgs);
    const key = `${r.name.toLowerCase()}(${typeKey})`;
    const displaySig = `${r.name}(${rawArgs})`;
    const publicExec =
      r.acl === null
        ? true
        : r.acl.some((a) => a.privilege === 'EXECUTE' && a.grantee === 'PUBLIC');
    const anonExec =
      r.acl === null ? true : r.acl.some((a) => a.privilege === 'EXECUTE' && a.grantee === 'anon');
    state.set(key, {
      key,
      name: r.name.toLowerCase(),
      displaySig,
      definer: Boolean(r.definer),
      publicExec,
      anonExec,
    });
  }
  return state;
}

function unaccountedAnonDefiners(
  state: Map<string, RoutineState>,
  allowedBySig: Set<string>,
  allowedByCanonicalKey: Set<string>
): string[] {
  const out: string[] = [];
  for (const r of state.values()) {
    if (!r.definer || (!r.publicExec && !r.anonExec)) continue;
    if (allowedBySig.has(r.displaySig) || allowedByCanonicalKey.has(r.key)) continue;
    out.push(r.displaySig);
  }
  return out.sort();
}

describe('every anon-executable SECURITY DEFINER in bootstrap and post-baseline migrations is accounted for', () => {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as {
    allowed: Array<{ fn: string; reason: string }>;
  };
  const allowedBySig = new Set(manifest.allowed.map((e) => e.fn));
  const allowedByCanonicalKey = new Set(
    manifest.allowed.map((e) => {
      const openIdx = e.fn.indexOf('(');
      const name = e.fn.slice(0, openIdx).trim().toLowerCase();
      const args = e.fn.slice(openIdx + 1, e.fn.lastIndexOf(')'));
      return `${name}(${parseFunctionParams(args).typeKey})`;
    })
  );

  it('accounts for every anon-executable public SECURITY DEFINER across pokeriq-catalog-reference.json and all forward migrations', () => {
    const catalog = JSON.parse(readFileSync(CATALOG_PATH, 'utf8')) as {
      routines: CatalogRoutine[];
    };
    const history = JSON.parse(readFileSync(SOURCE_HISTORY_PATH, 'utf8')) as {
      repositories: { arena: { files: Array<{ path: string; sha256: string }> } };
    };
    const baselineHashes = new Map(history.repositories.arena.files.map((f) => [f.path, f.sha256]));

    const state = buildBaselineRoutineState(catalog.routines);
    expect(state.size).toBeGreaterThan(2000);

    // First verify the captured shared catalog itself has zero unaccounted anon definers:
    const catalogUnaccounted = unaccountedAnonDefiners(state, allowedBySig, allowedByCanonicalKey);
    expect(
      catalogUnaccounted,
      'supabase/bootstrap/pokeriq-catalog-reference.json holds anon-executable SECURITY DEFINER ' +
        'functions missing from docs/security/anon-executable-definers.json'
    ).toEqual([]);

    // Now replay every forward or modified migration since source-history.json:
    const allSqlFiles = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    let replayedCount = 0;
    for (const file of allSqlFiles) {
      const relPath = `supabase/migrations/${file}`;
      const fullPath = join(MIGRATIONS_DIR, file);
      const raw = readFileSync(fullPath);
      const sha256 = createHash('sha256').update(raw).digest('hex');
      if (baselineHashes.get(relPath) === sha256) continue;
      replayedCount += 1;
      replayMigrationSql(state, raw.toString('utf8'));
    }
    expect(replayedCount).toBeGreaterThan(0);

    const forwardUnaccounted = unaccountedAnonDefiners(state, allowedBySig, allowedByCanonicalKey);
    expect(
      forwardUnaccounted,
      'A forward migration leaves a public SECURITY DEFINER function executable by PUBLIC or anon ' +
        'without revoking FROM PUBLIC, anon or recording it in docs/security/anon-executable-definers.json'
    ).toEqual([]);
  });

  it('catches auth.uid() definers, partial PUBLIC/anon revokes, standalone GRANT TO anon, and trigger definers', () => {
    // Case A: SECURITY DEFINER consulting auth.uid() with no REVOKE is STILL anon-executable in pg_proc
    const stateA = new Map<string, RoutineState>();
    replayMigrationSql(
      stateA,
      `
      CREATE OR REPLACE FUNCTION public.fn_leaky_auth_definer(p_club_id uuid)
      RETURNS boolean
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path = public
      AS $$
      BEGIN
        IF auth.uid() IS NULL THEN RETURN false; END IF;
        RETURN true;
      END;
      $$;
      `
    );
    expect(unaccountedAnonDefiners(stateA, allowedBySig, allowedByCanonicalKey)).toEqual([
      'fn_leaky_auth_definer(p_club_id uuid)',
    ]);

    // Case B: REVOKE FROM anon alone leaves PUBLIC open; REVOKE FROM PUBLIC alone leaves Supabase default anon open
    const stateB = new Map<string, RoutineState>();
    replayMigrationSql(
      stateB,
      `
      CREATE FUNCTION public.fn_only_revoked_anon(p_id integer) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1; $$;
      REVOKE ALL ON FUNCTION public.fn_only_revoked_anon(integer) FROM anon;
      CREATE FUNCTION public.fn_only_revoked_public(p_id integer) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1; $$;
      REVOKE ALL ON FUNCTION public.fn_only_revoked_public(integer) FROM PUBLIC;
      CREATE FUNCTION public.fn_properly_locked(p_id integer) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1; $$;
      REVOKE ALL ON FUNCTION public.fn_properly_locked(integer) FROM PUBLIC, anon;
      GRANT EXECUTE ON FUNCTION public.fn_properly_locked(integer) TO authenticated;
      `
    );
    expect(unaccountedAnonDefiners(stateB, allowedBySig, allowedByCanonicalKey)).toEqual([
      'fn_only_revoked_anon(p_id integer)',
      'fn_only_revoked_public(p_id integer)',
    ]);

    // Case C: Standalone GRANT EXECUTE ... TO anon on a previously locked SECURITY DEFINER function
    replayMigrationSql(stateB, `GRANT EXECUTE ON FUNCTION public.fn_properly_locked(int) TO anon;`);
    expect(unaccountedAnonDefiners(stateB, allowedBySig, allowedByCanonicalKey)).toContain(
      'fn_properly_locked(p_id integer)'
    );

    // Case D: RETURNS trigger SECURITY DEFINER missing REVOKE FROM PUBLIC, anon (checked by check-anon-definer-grants.mjs!)
    const stateD = new Map<string, RoutineState>();
    replayMigrationSql(
      stateD,
      `
      CREATE FUNCTION public.trg_unrevoked_definer()
      RETURNS trigger
      LANGUAGE plpgsql
      SECURITY DEFINER
      AS $$ BEGIN RETURN NEW; END; $$;
      `
    );
    expect(unaccountedAnonDefiners(stateD, allowedBySig, allowedByCanonicalKey)).toEqual([
      'trg_unrevoked_definer()',
    ]);
  });
});
