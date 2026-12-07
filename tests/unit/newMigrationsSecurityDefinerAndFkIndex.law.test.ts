/**
 * LAW: NEW MIGRATIONS (20261206000000+) HARDEN SECURITY DEFINER ROUTINES AND
 * INDEX FOREIGN-KEY COLUMNS ON NEW TABLES
 *
 * Complements existing migration laws without duplicating them:
 *   - tests/a-definer-function-pins-its-search-path.law.test.ts checks SET search_path
 *     from 2026-09-01 onward, but does not enforce explicit REVOKE FROM PUBLIC / anon
 *     or foreign-key indexing on newly created tables.
 *   - scripts/ci/check-definer-authorization.mjs checks writer/anon exposure on
 *     changed PR files, not FK indexes across the new-migration corpus.
 *
 * From BINDS_FROM (20261206000000) onward, every migration must:
 *   1. For every CREATE [OR REPLACE] FUNCTION/PROCEDURE declared SECURITY DEFINER:
 *      - set an explicit SET search_path clause (`SET search_path = ...` or `TO ...`), AND
 *      - explicitly REVOKE EXECUTE/ALL from both PUBLIC and anon (unless trigger/event_trigger).
 *   2. For every newly created table (CREATE TABLE ...) with foreign-key columns
 *      (inline REFERENCES or table-level FOREIGN KEY (...)):
 *      - cover the leading FK column with a PRIMARY KEY, UNIQUE constraint, or
 *        CREATE [UNIQUE] INDEX in the same migration, OR
 *      - document why an index is intentionally omitted via:
 *        `-- @fk-index-exempt: <schema.table.column> <reason (>=10 chars)>`
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const BINDS_FROM = '20261206000000';

/**
 * Shrink-only list of pre-existing migrations from 2026-12-06 merged before
 * this law existed. Never add new entries; remove if an index is later added.
 */
const GRANDFATHERED_UNINDEXED_FKS = new Set<string>([
  '20261206045003_owner_wallet_claims_settle_available_chips.sql::smarter_private.owner_wallet_claim_installments.claim_op',
]);

const ROOT = resolve(__dirname, '../..');
const MIG_DIR = join(ROOT, 'supabase/migrations');

const IDENT = String.raw`(?:"[^"]+"|[A-Za-z_][\w$]*)`;
const QUAL_NAME = String.raw`${IDENT}(?:\s*\.\s*${IDENT})?`;

function stripSqlComments(sql: string): string {
  // Remove -- line comments and /* ... */ block comments while preserving newlines.
  let out = '';
  let i = 0;
  let inSingle = false;
  let dollarTag: string | null = null;
  while (i < sql.length) {
    if (dollarTag !== null) {
      if (sql.startsWith(dollarTag, i)) {
        out += dollarTag;
        i += dollarTag.length;
        dollarTag = null;
        continue;
      }
      out += sql[i];
      i += 1;
      continue;
    }
    if (inSingle) {
      out += sql[i];
      if (sql[i] === "'") {
        if (sql[i + 1] === "'") {
          out += sql[i + 1];
          i += 2;
          continue;
        }
        inSingle = false;
      }
      i += 1;
      continue;
    }
    if (sql[i] === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (sql[i] === '/' && sql[i + 1] === '*') {
      let depth = 1;
      out += '  ';
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth += 1;
          out += '  ';
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth -= 1;
          out += '  ';
          i += 2;
        } else {
          out += sql[i] === '\n' ? '\n' : ' ';
          i += 1;
        }
      }
      continue;
    }
    if (sql[i] === "'") {
      inSingle = true;
      out += sql[i];
      i += 1;
      continue;
    }
    if (sql[i] === '$') {
      const m = /^\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/.exec(sql.slice(i));
      if (m) {
        dollarTag = m[0];
        out += dollarTag;
        i += dollarTag.length;
        continue;
      }
    }
    out += sql[i];
    i += 1;
  }
  return out;
}

function normalizeQualifiedName(raw: string): string {
  const cleaned = raw.replace(/\s+/g, '').replace(/"/g, '').toLowerCase();
  return cleaned.includes('.') ? cleaned : `public.${cleaned}`;
}

function normalizeColumnName(raw: string): string {
  return raw.trim().replace(/^"|"$/g, '').toLowerCase();
}

export interface DefinerFinding {
  routine: string;
  issue: 'missing_search_path' | 'missing_revoke_public' | 'missing_revoke_anon';
}

export interface FkIndexFinding {
  table: string;
  column: string;
  issue: 'unindexed_foreign_key';
}

/**
 * Extract all CREATE [OR REPLACE] FUNCTION/PROCEDURE blocks with SECURITY DEFINER
 * and check SET search_path + REVOKE FROM PUBLIC / anon.
 */
export function checkSecurityDefinerRoutines(sql: string): DefinerFinding[] {
  const clean = stripSqlComments(sql);
  const findings: DefinerFinding[] = [];

  // Collect REVOKE statements targeting routines: map normalized routine name -> revoked roles set.
  const revokedRoles = new Map<string, Set<string>>();
  const revokeRe = new RegExp(
    String.raw`\bREVOKE\s+(?:ALL(?:\s+PRIVILEGES)?|EXECUTE)\s+ON\s+(?:FUNCTION|PROCEDURE|ROUTINE)\s+([^;]+?)\s+FROM\s+([^;]+?);`,
    'gi'
  );
  for (const m of clean.matchAll(revokeRe)) {
    const targetsRaw = m[1];
    const rolesRaw = m[2];
    const roles = rolesRaw
      .split(',')
      .map((r) => r.trim().replace(/"/g, '').toLowerCase())
      .filter(Boolean);
    // Extract each routine name before its `(` argument list.
    const routineNameRe = new RegExp(String.raw`(${QUAL_NAME})\s*\(`, 'g');
    for (const tm of targetsRaw.matchAll(routineNameRe)) {
      const norm = normalizeQualifiedName(tm[1]);
      const set = revokedRoles.get(norm) ?? new Set<string>();
      for (const role of roles) set.add(role);
      revokedRoles.set(norm, set);
    }
  }

  const createHeadRe = new RegExp(
    String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?(FUNCTION|PROCEDURE)\s+(${QUAL_NAME})\s*\(`,
    'gi'
  );
  for (const head of clean.matchAll(createHeadRe)) {
    const rest = clean.slice(head.index);
    const tag = /\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/.exec(rest);
    if (!tag) continue;
    const bodyStart = tag.index + tag[0].length;
    const closeIdx = rest.indexOf(tag[0], bodyStart);
    if (closeIdx < 0) continue;
    const after = rest.slice(closeIdx + tag[0].length);
    const semiIdx = after.indexOf(';');
    const options = `${rest.slice(0, tag.index)} ${semiIdx < 0 ? after : after.slice(0, semiIdx)}`;

    if (!/\bSECURITY\s+DEFINER\b/i.test(options)) continue;

    const routine = normalizeQualifiedName(head[2]);
    const hasSearchPath = /\bSET\s+search_path\s*(?:=|TO\b)/i.test(options);
    if (!hasSearchPath) {
      findings.push({ routine, issue: 'missing_search_path' });
    }

    const isTrigger = /\bRETURNS\s+(?:event_)?trigger\b/i.test(options);
    if (isTrigger) continue;

    const roles = revokedRoles.get(routine) ?? new Set<string>();
    if (!roles.has('public')) {
      findings.push({ routine, issue: 'missing_revoke_public' });
    }
    if (!roles.has('anon')) {
      findings.push({ routine, issue: 'missing_revoke_anon' });
    }
  }

  return findings;
}

function splitTopLevelCommas(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inSingle = false;
  let start = 0;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (inSingle) {
      if (ch === "'") {
        if (body[i + 1] === "'") {
          i += 1;
          continue;
        }
        inSingle = false;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
    } else if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
    } else if (ch === ',' && depth === 0) {
      parts.push(body.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = body.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function extractBalancedParens(
  text: string,
  openIdx: number
): { content: string; endIdx: number } | null {
  let depth = 0;
  let inSingle = false;
  for (let i = openIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (inSingle) {
      if (ch === "'") {
        if (text[i + 1] === "'") {
          i += 1;
          continue;
        }
        inSingle = false;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
    } else if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return { content: text.slice(openIdx + 1, i), endIdx: i };
      }
    }
  }
  return null;
}

/**
 * Parse explicit exemptions documented in SQL comments:
 *   -- @fk-index-exempt: public.my_table.parent_id tiny lookup table (<50 rows)
 */
export function extractFkIndexExemptions(sql: string): Set<string> {
  const exempt = new Set<string>();
  const re = /^[ \t]*--\s*@fk-index-exempt:\s*([A-Za-z0-9_."]+)\s+(.+)$/gm;
  for (const m of sql.matchAll(re)) {
    const targetRaw = m[1].replace(/"/g, '').toLowerCase();
    const reason = m[2].trim();
    if (reason.length < 10) continue;
    const parts = targetRaw.split('.');
    if (parts.length === 2) {
      exempt.add(`public.${parts[0]}.${parts[1]}`);
    } else if (parts.length === 3) {
      exempt.add(`${parts[0]}.${parts[1]}.${parts[2]}`);
    }
  }
  return exempt;
}

/**
 * Flag foreign-key columns on newly created tables (CREATE TABLE ...) that lack
 * a covering PRIMARY KEY, UNIQUE constraint, or CREATE INDEX in the same file,
 * unless explicitly documented with `-- @fk-index-exempt: <table>.<col> <reason>`.
 */
export function checkNewTableForeignKeyIndexes(sql: string): FkIndexFinding[] {
  const exemptions = extractFkIndexExemptions(sql);
  const clean = stripSqlComments(sql);

  // Collect all CREATE [UNIQUE] INDEX leading columns per normalized table name.
  const indexedLeadingCols = new Map<string, Set<string>>();
  const addIndexed = (table: string, col: string) => {
    const set = indexedLeadingCols.get(table) ?? new Set<string>();
    set.add(normalizeColumnName(col));
    indexedLeadingCols.set(table, set);
  };

  const createIndexRe = new RegExp(
    String.raw`\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?:${IDENT}\s+)?ON\s+(?:ONLY\s+)?(${QUAL_NAME})\s*(?:USING\s+\w+\s*)?\(`,
    'gi'
  );
  for (const m of clean.matchAll(createIndexRe)) {
    const openIdx = m.index + m[0].length - 1;
    const parens = extractBalancedParens(clean, openIdx);
    if (!parens) continue;
    const firstItem = splitTopLevelCommas(parens.content)[0] ?? '';
    // Extract the leading column identifier (strip ASC/DESC/NULLS/opclass).
    const colMatch = /^\s*("[^"]+"|[A-Za-z_][\w$]*)/.exec(firstItem);
    if (colMatch) {
      addIndexed(normalizeQualifiedName(m[1]), colMatch[1]);
    }
  }

  const findings: FkIndexFinding[] = [];
  const createTableRe = new RegExp(
    String.raw`\bCREATE\s+(?:UNLOGGED\s+|TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${QUAL_NAME})\s*\(`,
    'gi'
  );

  for (const m of clean.matchAll(createTableRe)) {
    // Skip temporary tables (CREATE TEMP / TEMPORARY TABLE or pg_temp.*)
    if (/\bTEMP(?:ORARY)?\s+TABLE\b/i.test(m[0])) continue;
    const table = normalizeQualifiedName(m[1]);
    if (table.startsWith('pg_temp.')) continue;

    const openIdx = m.index + m[0].length - 1;
    const parens = extractBalancedParens(clean, openIdx);
    if (!parens) continue;

    const items = splitTopLevelCommas(parens.content);
    const fkCols = new Set<string>();

    for (const item of items) {
      // Table-level constraints: PRIMARY KEY (...), UNIQUE (...), FOREIGN KEY (...) REFERENCES ...
      if (
        /^(?:CONSTRAINT\s+\S+\s+)?(?:PRIMARY\s+KEY|UNIQUE|FOREIGN\s+KEY|CHECK|EXCLUDE)\b/i.test(
          item
        )
      ) {
        const pkOrUniq = /\b(?:PRIMARY\s+KEY|UNIQUE)\s*\(([^)]+)\)/i.exec(item);
        if (pkOrUniq) {
          const firstCol = pkOrUniq[1].split(',')[0];
          if (firstCol) addIndexed(table, firstCol);
        }
        const fkMatch = /\bFOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\b/i.exec(item);
        if (fkMatch) {
          const firstCol = fkMatch[1].split(',')[0];
          if (firstCol) fkCols.add(normalizeColumnName(firstCol));
        }
        continue;
      }

      // Column definition: <col_name> <type> ...
      const colHead = /^\s*("[^"]+"|[A-Za-z_][\w$]*)\s+/.exec(item);
      if (!colHead) continue;
      const colName = normalizeColumnName(colHead[1]);

      if (/\b(?:PRIMARY\s+KEY|UNIQUE)\b/i.test(item)) {
        addIndexed(table, colName);
      }
      if (/\bREFERENCES\b/i.test(item)) {
        fkCols.add(colName);
      }
    }

    const covered = indexedLeadingCols.get(table) ?? new Set<string>();
    for (const fkCol of fkCols) {
      if (covered.has(fkCol)) continue;
      if (exemptions.has(`${table}.${fkCol}`)) continue;
      findings.push({ table, column: fkCol, issue: 'unindexed_foreign_key' });
    }
  }

  return findings;
}

describe('new migrations (20261206000000+): SECURITY DEFINER hardening and FK indexes', () => {
  it('flags SECURITY DEFINER routines missing SET search_path or missing REVOKE FROM PUBLIC/anon', () => {
    const missingPath = `
      CREATE OR REPLACE FUNCTION public.fn_bad_path(p_id uuid)
      RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $fn$
      BEGIN NULL; END; $fn$;
      REVOKE ALL ON FUNCTION public.fn_bad_path(uuid) FROM PUBLIC, anon;
    `;
    expect(checkSecurityDefinerRoutines(missingPath)).toEqual([
      { routine: 'public.fn_bad_path', issue: 'missing_search_path' },
    ]);

    const missingRevokes = `
      CREATE OR REPLACE FUNCTION public.fn_open_definer(p_id uuid)
      RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
      BEGIN NULL; END; $fn$;
    `;
    expect(checkSecurityDefinerRoutines(missingRevokes)).toEqual([
      { routine: 'public.fn_open_definer', issue: 'missing_revoke_public' },
      { routine: 'public.fn_open_definer', issue: 'missing_revoke_anon' },
    ]);

    const missingAnonOnly = `
      CREATE OR REPLACE FUNCTION public.fn_only_public_revoked(p_id uuid)
      RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
      BEGIN NULL; END; $fn$;
      REVOKE ALL ON FUNCTION public.fn_only_public_revoked(uuid) FROM PUBLIC;
    `;
    expect(checkSecurityDefinerRoutines(missingAnonOnly)).toEqual([
      { routine: 'public.fn_only_public_revoked', issue: 'missing_revoke_anon' },
    ]);

    const hardened = `
      CREATE OR REPLACE FUNCTION public.fn_good_definer(p_id uuid)
      RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
      BEGIN NULL; END; $fn$;
      REVOKE ALL ON FUNCTION public.fn_good_definer(uuid) FROM PUBLIC, anon;
      GRANT EXECUTE ON FUNCTION public.fn_good_definer(uuid) TO authenticated;
    `;
    expect(checkSecurityDefinerRoutines(hardened)).toEqual([]);
  });

  it('flags unindexed foreign-key columns on new tables and accepts indexed or documented columns', () => {
    const unindexed = `
      CREATE TABLE public.agent_notes (
        id uuid PRIMARY KEY,
        club_id uuid NOT NULL REFERENCES public.clubs(id),
        author_id uuid NOT NULL,
        CONSTRAINT agent_notes_author_fk FOREIGN KEY (author_id) REFERENCES auth.users(id)
      );
    `;
    expect(checkNewTableForeignKeyIndexes(unindexed)).toEqual([
      { table: 'public.agent_notes', column: 'club_id', issue: 'unindexed_foreign_key' },
      { table: 'public.agent_notes', column: 'author_id', issue: 'unindexed_foreign_key' },
    ]);

    const indexedAndExempt = `
      -- @fk-index-exempt: public.agent_notes.author_id write-only audit column never joined on author_id
      CREATE TABLE public.agent_notes (
        id uuid PRIMARY KEY,
        club_id uuid NOT NULL REFERENCES public.clubs(id),
        unique_ref_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id),
        author_id uuid NOT NULL REFERENCES auth.users(id)
      );
      CREATE INDEX idx_agent_notes_club ON public.agent_notes (club_id, id);
    `;
    expect(checkNewTableForeignKeyIndexes(indexedAndExempt)).toEqual([]);

    const compositePkCoveringFk = `
      CREATE TABLE public.club_tags (
        club_id uuid NOT NULL REFERENCES public.clubs(id),
        tag text NOT NULL,
        PRIMARY KEY (club_id, tag)
      );
    `;
    expect(checkNewTableForeignKeyIndexes(compositePkCoveringFk)).toEqual([]);
  });

  it('passes cleanly across all migrations from 20261206000000 onward', () => {
    const files = readdirSync(MIG_DIR)
      .filter((f) => f.endsWith('.sql') && /^\d{14}_/.test(f) && f.slice(0, 14) >= BINDS_FROM)
      .sort();

    expect(files.length).toBeGreaterThan(0);

    const definerViolations: string[] = [];
    const fkViolations: string[] = [];

    for (const file of files) {
      const sql = readFileSync(join(MIG_DIR, file), 'utf8');

      for (const f of checkSecurityDefinerRoutines(sql)) {
        definerViolations.push(`${file}: ${f.routine} (${f.issue})`);
      }

      for (const f of checkNewTableForeignKeyIndexes(sql)) {
        const key = `${file}::${f.table}.${f.column}`;
        if (GRANDFATHERED_UNINDEXED_FKS.has(key)) continue;
        fkViolations.push(`${file}: ${f.table}.${f.column} (${f.issue})`);
      }
    }

    expect(definerViolations, 'SECURITY DEFINER hardening violations').toEqual([]);
    expect(fkViolations, 'Unindexed foreign-key columns on new tables').toEqual([]);
  });
});
