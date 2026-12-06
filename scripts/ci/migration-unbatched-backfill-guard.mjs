/**
 * UNBATCHED HOT-TABLE BACKFILL GUARD BEFORE MERGE
 * (2026-12-05, incident run 47147675534: 20261203060615 exceeded 10s
 * statement_timeout / ERROR 57014 in production after passing PR CI).
 *
 * Schema-only CI rehearsal databases hold 0 rows (or 1 seeded probe row), so
 * an unbounded full-table UPDATE or INSERT ... SELECT against a multi-million-
 * row hot table finishes in ~1 ms on the empty copy and then times out in
 * production (ERROR 57014), jamming the migration queue and engine cutover.
 *
 * This static guard inspects candidate migration SQL (top-level statements and
 * install-time DO blocks — never comments, string literals, CREATE VIEW, or
 * CREATE FUNCTION/PROCEDURE definitions) for unbounded full-table UPDATE or
 * INSERT ... SELECT statements touching hot tables:
 *   chip_ledger, profiles, table_seats, hand_history, hand_histories,
 *   rakeback_period_payouts, rakeback_periods, rakeback_daily_user,
 *   rakeback_distributions (plus legacy aliases rakeback_payouts, rakeback_ledger)
 * that lack a non-tautological WHERE predicate, LIMIT / FETCH FIRST, cursor
 * batching, OR an explicit `-- @offline-budget:` / `-- @bounded-backfill:`
 * annotation.
 */

export const HOT_BACKFILL_TABLES = Object.freeze([
  'chip_ledger',
  'profiles',
  'table_seats',
  'hand_history',
  'hand_histories',
  'rakeback_period_payouts',
  'rakeback_periods',
  'rakeback_daily_user',
  'rakeback_distributions',
  'rakeback_payouts',
  'rakeback_ledger',
]);

const HOT_BACKFILL_TABLE_SET = new Set(HOT_BACKFILL_TABLES);

export const BACKFILL_GUARD_NAME =
  'unbatched hot-table backfill guard (migration-unbatched-backfill-guard.mjs)';

const BACKFILL_EXEMPTION_RE =
  /^[ \t]*--[ \t]*(@(?:offline-budget|bounded-backfill)):[ \t]*(\S[^\n]*)$/im;

const INLINE_SET_SOURCES = new Set([
  'unnest',
  'jsonb_array_elements',
  'jsonb_array_elements_text',
  'json_array_elements',
  'json_array_elements_text',
  'jsonb_to_recordset',
  'json_to_recordset',
  'jsonb_each',
  'jsonb_each_text',
  'json_each',
  'json_each_text',
  'generate_series',
  'regexp_split_to_table',
  'string_to_table',
]);

/**
 * Return the explicit backfill exemption annotation (`@offline-budget` or
 * `@bounded-backfill`) if declared with a non-empty reason, else null.
 */
export function backfillExemptionAnnotation(sql) {
  const m = BACKFILL_EXEMPTION_RE.exec(String(sql));
  return m ? { tag: m[1].toLowerCase(), reason: m[2].trim() } : null;
}

function stripComments(sql) {
  const s = String(sql);
  let out = '';
  let i = 0;
  let blockDepth = 0;
  while (i < s.length) {
    if (blockDepth > 0) {
      if (s[i] === '/' && s[i + 1] === '*') {
        blockDepth += 1;
        out += '  ';
        i += 2;
      } else if (s[i] === '*' && s[i + 1] === '/') {
        blockDepth -= 1;
        out += '  ';
        i += 2;
      } else {
        out += s[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }
    if (s[i] === "'") {
      out += s[i++];
      while (i < s.length) {
        out += s[i];
        if (s[i] === "'") {
          if (s[i + 1] === "'") {
            out += s[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (s[i] === '$') {
      const m = /^\$[A-Za-z_0-9]*\$/.exec(s.slice(i));
      if (m) {
        const tag = m[0];
        const close = s.indexOf(tag, i + tag.length);
        if (close >= 0) {
          out += s.slice(i, close + tag.length);
          i = close + tag.length;
          continue;
        }
      }
    }
    if (s[i] === '-' && s[i + 1] === '-') {
      while (i < s.length && s[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (s[i] === '/' && s[i + 1] === '*') {
      blockDepth = 1;
      out += '  ';
      i += 2;
      continue;
    }
    out += s[i++];
  }
  return out;
}

function skipToStatementEnd(text, pos) {
  let i = pos;
  while (i < text.length) {
    if (text[i] === "'") {
      i += 1;
      while (i < text.length) {
        if (text[i] === "'") {
          if (text[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (text[i] === '$') {
      const m = /^\$[A-Za-z_0-9]*\$/.exec(text.slice(i));
      if (m) {
        const tag = m[0];
        const close = text.indexOf(tag, i + tag.length);
        if (close >= 0) {
          i = close + tag.length;
          continue;
        }
      }
    }
    if (text[i] === ';') return i + 1;
    i += 1;
  }
  return text.length;
}

function skipRoutineDefinition(text, start) {
  let i = start;
  let atomicDepth = 0;
  while (i < text.length) {
    if (text[i] === "'") {
      i += 1;
      while (i < text.length) {
        if (text[i] === "'") {
          if (text[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (text[i] === '$') {
      const m = /^\$[A-Za-z_0-9]*\$/.exec(text.slice(i));
      if (m) {
        const tag = m[0];
        const close = text.indexOf(tag, i + tag.length);
        if (close >= 0) {
          i = close + tag.length;
          continue;
        }
      }
    }
    if (/[A-Za-z_]/.test(text[i])) {
      const prev = i > 0 ? text[i - 1] : ' ';
      if (!/[A-Za-z_0-9$]/.test(prev)) {
        const rest = text.slice(i);
        const atomic = /^BEGIN\s+ATOMIC\b/i.exec(rest);
        if (atomic) {
          atomicDepth += 1;
          i += atomic[0].length;
          continue;
        }
        if (atomicDepth > 0) {
          const endKw = /^END\b/i.exec(rest);
          if (endKw) {
            atomicDepth -= 1;
            i += endKw[0].length;
            continue;
          }
        }
      }
    }
    if (text[i] === ';' && atomicDepth === 0) return i + 1;
    i += 1;
  }
  return text.length;
}

function stripInnerDollarAndSingleQuotes(body, outerTag) {
  const s = stripComments(body);
  let out = '';
  let i = 0;
  while (i < s.length) {
    if (s[i] === "'") {
      i += 1;
      while (i < s.length) {
        if (s[i] === "'") {
          if (s[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out += "''";
      continue;
    }
    if (s[i] === '$') {
      const m = /^\$[A-Za-z_0-9]*\$/.exec(s.slice(i));
      if (m && m[0] !== outerTag) {
        const tag = m[0];
        const close = s.indexOf(tag, i + tag.length);
        if (close >= 0) {
          out += "''";
          i = close + tag.length;
          continue;
        }
      }
    }
    out += s[i++];
  }
  return out;
}

/**
 * Extract install-time executable SQL chunks (top-level statements + DO block
 * bodies), excluding comments, string literals, CREATE FUNCTION/PROCEDURE, and
 * CREATE VIEW definitions.
 */
function extractExecutableChunks(sql) {
  const text = stripComments(sql);
  let topLevel = '';
  const doBlocks = [];
  let i = 0;

  while (i < text.length) {
    if (text[i] === "'") {
      i += 1;
      while (i < text.length) {
        if (text[i] === "'") {
          if (text[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      topLevel += "''";
      continue;
    }
    if (/[A-Za-z_]/.test(text[i]) && (i === 0 || !/[A-Za-z_0-9$."]/.test(text[i - 1]))) {
      const rest = text.slice(i);
      if (/^create\s+(?:or\s+replace\s+)?(?:function|procedure)\b/i.test(rest)) {
        i = skipRoutineDefinition(text, i);
        topLevel += ' ; ';
        continue;
      }
      if (
        /^create\s+(?:or\s+replace\s+)?(?:(?:temp|temporary)\s+)?(?:recursive\s+)?(?:materialized\s+)?view\b/i.test(
          rest
        )
      ) {
        i = skipToStatementEnd(text, i);
        topLevel += ' ; ';
        continue;
      }
      const doMatch = /^do\b(?:\s+language\s+[a-z_0-9"']+)?\s*(\$[A-Za-z_0-9]*\$)/i.exec(rest);
      if (doMatch) {
        const tag = doMatch[1];
        const bodyStart = i + doMatch[0].length;
        const bodyEnd = text.indexOf(tag, bodyStart);
        if (bodyEnd >= 0) {
          doBlocks.push(stripInnerDollarAndSingleQuotes(text.slice(bodyStart, bodyEnd), tag));
          topLevel += ' ; ';
          i = bodyEnd + tag.length;
          continue;
        }
      }
      const doSingle = /^do\b(?:\s+language\s+[a-z_0-9"']+)?\s*'/i.exec(rest);
      if (doSingle) {
        let j = i + doSingle[0].length;
        let rawBody = '';
        while (j < text.length) {
          if (text[j] === "'") {
            if (text[j + 1] === "'") {
              rawBody += "'";
              j += 2;
              continue;
            }
            j += 1;
            break;
          }
          rawBody += text[j++];
        }
        doBlocks.push(stripInnerDollarAndSingleQuotes(rawBody, null));
        topLevel += ' ; ';
        i = j;
        continue;
      }
    }
    if (text[i] === '$') {
      const m = /^\$[A-Za-z_0-9]*\$/.exec(text.slice(i));
      if (m) {
        const tag = m[0];
        const close = text.indexOf(tag, i + tag.length);
        if (close >= 0) {
          topLevel += "''";
          i = close + tag.length;
          continue;
        }
      }
    }
    topLevel += text[i++];
  }

  return { topLevel, doBlocks };
}

function splitStatements(chunk) {
  const stmts = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < chunk.length; i++) {
    const ch = chunk[i];
    if (ch === '(') depth += 1;
    else if (ch === ')' && depth > 0) depth -= 1;
    if (ch === ';' && depth === 0) {
      if (cur.trim()) stmts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) stmts.push(cur.trim());
  return stmts;
}

/** Replace every parenthesized group with `( )` so depth-0 SQL keywords can be inspected cleanly. */
function collapseParens(sql) {
  let out = '';
  let depth = 0;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === '(') {
      if (depth === 0) out += ' ( ';
      depth += 1;
    } else if (ch === ')') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0) out += ' ) ';
      }
    } else if (depth === 0) {
      out += ch;
    }
  }
  return out;
}

function readBalancedParen(sql, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < sql.length; i++) {
    if (sql[i] === '(') depth += 1;
    else if (sql[i] === ')') {
      depth -= 1;
      if (depth === 0) return { inner: sql.slice(openIdx + 1, i), nextIdx: i + 1 };
    }
  }
  return { inner: sql.slice(openIdx + 1), nextIdx: sql.length };
}

/**
 * Strip leading PL/pgSQL control-flow prefixes inside a DO block statement
 * (`BEGIN`, `LOOP`, `ELSE`, `IF ... THEN`, `ELSIF ... THEN`, `EXCEPTION WHEN ... THEN`).
 */
function stripPlpgsqlPrefix(stmt) {
  let s = stmt.trim();
  for (let guard = 0; guard < 12; guard++) {
    const prev = s;
    s = s.replace(/^(?:DECLARE[\s\S]*?\bBEGIN\b|BEGIN|LOOP|ELSE)\b\s*/i, '').trim();
    const ifMatch = /^(?:ELSIF|ELSEIF|IF)\b/i.exec(s);
    if (ifMatch) {
      // Find matching depth-0 THEN
      let depth = 0;
      let thenEnd = -1;
      for (let i = ifMatch[0].length; i < s.length; i++) {
        if (s[i] === '(') depth += 1;
        else if (s[i] === ')' && depth > 0) depth -= 1;
        else if (
          depth === 0 &&
          /^THEN\b/i.test(s.slice(i)) &&
          !/[A-Za-z0-9_$]/.test(s[i - 1] ?? ' ')
        ) {
          thenEnd = i + 4;
          break;
        }
      }
      if (thenEnd > 0) s = s.slice(thenEnd).trim();
    }
    const whenMatch = /^(?:EXCEPTION\s+)?WHEN\b/i.exec(s);
    if (whenMatch) {
      const tm = /\bTHEN\b/i.exec(s);
      if (tm) s = s.slice(tm.index + tm[0].length).trim();
    }
    if (s === prev) break;
  }
  return s;
}

/**
 * Normalize a schema-qualified or unqualified table identifier.
 * Returns the lowercase bare hot table name if it is a public/unqualified hot
 * table, or null otherwise.
 */
function hotTableName(rawIdent) {
  if (!rawIdent) return null;
  const parts = String(rawIdent)
    .split('.')
    .map((p) => p.replace(/"/g, '').trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 1) {
    return HOT_BACKFILL_TABLE_SET.has(parts[0]) ? parts[0] : null;
  }
  if (parts.length === 2 && parts[0] === 'public') {
    return HOT_BACKFILL_TABLE_SET.has(parts[1]) ? parts[1] : null;
  }
  return null;
}

function normalizeBareIdent(rawIdent) {
  return String(rawIdent || '')
    .replace(/"/g, '')
    .trim()
    .toLowerCase();
}

function isTautologyPredicate(whereBody) {
  let s = whereBody.trim();
  // Strip outer redundant parentheses like `(true)` or `(1 = 1)`
  while (s.startsWith('(') && s.endsWith(')')) {
    const { inner, nextIdx } = readBalancedParen(s, 0);
    if (nextIdx === s.length) s = inner.trim();
    else break;
  }
  return /^(?:true|1\s*=\s*1)$/i.test(s);
}

/**
 * Extract the raw text of the depth-0 WHERE clause from a SQL segment, stopping
 * at the next depth-0 trailing clause keyword (RETURNING, GROUP BY, ORDER BY,
 * HAVING, LIMIT, FETCH, WINDOW, UNION, INTERSECT, EXCEPT, ON CONFLICT, FOR).
 * Returns null when no depth-0 WHERE exists.
 */
function extractDepth0WhereBody(sqlSegment) {
  let depth = 0;
  let whereEnd = -1;
  for (let i = 0; i < sqlSegment.length; i++) {
    const ch = sqlSegment[i];
    if (ch === '(') depth += 1;
    else if (ch === ')' && depth > 0) depth -= 1;
    else if (
      depth === 0 &&
      /^WHERE\b/i.test(sqlSegment.slice(i)) &&
      !/[A-Za-z0-9_$]/.test(sqlSegment[i - 1] ?? ' ')
    ) {
      whereEnd = i + 5;
      break;
    }
  }
  if (whereEnd < 0) return null;

  depth = 0;
  for (let i = whereEnd; i < sqlSegment.length; i++) {
    const ch = sqlSegment[i];
    if (ch === '(') depth += 1;
    else if (ch === ')' && depth > 0) depth -= 1;
    else if (
      depth === 0 &&
      !/[A-Za-z0-9_$]/.test(sqlSegment[i - 1] ?? ' ') &&
      /^(?:GROUP\s+BY|HAVING|ORDER\s+BY|LIMIT|FETCH\s+(?:FIRST|NEXT)|WINDOW|UNION|INTERSECT|EXCEPT|RETURNING|ON\s+CONFLICT|FOR\s+(?:UPDATE|NO\s+KEY\s+UPDATE|SHARE|KEY\s+SHARE))\b/i.test(
        sqlSegment.slice(i)
      )
    ) {
      return sqlSegment.slice(whereEnd, i).trim();
    }
  }
  return sqlSegment.slice(whereEnd).trim();
}

/**
 * True when a SQL query/clause has a non-tautological depth-0 WHERE predicate
 * or a depth-0 LIMIT / FETCH FIRST|NEXT bound.
 */
function hasQueryBound(sqlSegment) {
  const flat = collapseParens(sqlSegment);
  if (/\bLIMIT\b/i.test(flat) || /\bFETCH\s+(?:FIRST|NEXT)\b/i.test(flat)) {
    return true;
  }
  const whereBody = extractDepth0WhereBody(sqlSegment);
  if (!whereBody) return false;
  if (isTautologyPredicate(whereBody)) return false;
  return true;
}

/**
 * Extract leading WITH [RECURSIVE] CTEs from a statement, returning each CTE's
 * lowercase name and raw body plus the remaining main statement SQL.
 */
function extractLeadingCtes(stmt) {
  const ctes = new Map();
  let s = stmt.trim();
  const withMatch = /^WITH\s+(?:RECURSIVE\s+)?/i.exec(s);
  if (!withMatch) return { ctes, mainSql: s };

  let i = withMatch[0].length;
  for (;;) {
    const rest = s.slice(i);
    const nameMatch =
      /^\s*("?[A-Za-z_][A-Za-z0-9_$]*"?)(?:\s*\([^)]*\))?\s+AS\s+(?:(?:NOT\s+)?MATERIALIZED\s+)?\(/i.exec(
        rest
      );
    if (!nameMatch) break;
    const cteName = normalizeBareIdent(nameMatch[1]);
    const openIdx = i + nameMatch[0].length - 1;
    const { inner, nextIdx } = readBalancedParen(s, openIdx);
    ctes.set(cteName, inner);
    i = nextIdx;
    // Skip optional SEARCH / CYCLE clauses before comma or main statement
    const commaMatch = /^\s*,/.exec(s.slice(i));
    if (commaMatch) {
      i += commaMatch[0].length;
      continue;
    }
    break;
  }

  return { ctes, mainSql: s.slice(i).trim() };
}

const IDENT_RE = String.raw`((?:"?[A-Za-z_][A-Za-z0-9_$]*"?\s*\.\s*)?"?[A-Za-z_][A-Za-z0-9_$]*"?)`;

/**
 * Extract FROM / JOIN relation references from a SELECT clause at depth 0,
 * recognizing inline constant drivers (`FROM (VALUES ...) [INNER] JOIN ... ON`
 * or `FROM unnest(...) [INNER] JOIN ... ON`) and inspecting non-VALUES
 * subqueries `FROM (SELECT ...)`.
 */
function extractFromSources(selectSql) {
  const flat = collapseParens(selectSql);
  const tables = [];
  let inlineDriver = false;
  let outerOrCrossJoin = false;
  let firstSourceSeen = false;

  // Inspect raw FROM (...) subqueries so we distinguish `(VALUES ...)` from `(SELECT ...)`
  const subqueryHotTables = [];
  const rawFromParenRe = /\b(FROM|JOIN)\s+(?:LATERAL\s+)?\(/gi;
  let pm;
  while ((pm = rawFromParenRe.exec(selectSql))) {
    // Only inspect parens at depth 0 of selectSql
    let depthBefore = 0;
    for (let k = 0; k < pm.index; k++) {
      if (selectSql[k] === '(') depthBefore += 1;
      else if (selectSql[k] === ')' && depthBefore > 0) depthBefore -= 1;
    }
    if (depthBefore !== 0) continue;
    const openIdx = pm.index + pm[0].length - 1;
    const { inner } = readBalancedParen(selectSql, openIdx);
    const trimmed = inner.trim();
    if (/^VALUES\b/i.test(trimmed)) {
      if (pm[1].toUpperCase() === 'FROM') inlineDriver = true;
    } else if (/^SELECT\b/i.test(trimmed) && !hasQueryBound(trimmed)) {
      const innerSources = extractFromSources(trimmed);
      for (const t of innerSources.tables) {
        const h = hotTableName(t);
        if (h) subqueryHotTables.push(h);
      }
      for (const h of innerSources.subqueryHotTables) subqueryHotTables.push(h);
    }
  }

  const re = new RegExp(
    String.raw`\b(?:(LEFT|RIGHT|FULL|CROSS)\s+(?:OUTER\s+)?)?(FROM|JOIN)\s+(?:LATERAL\s+)?(?:ONLY\s+)?(\(|${IDENT_RE})`,
    'gi'
  );
  let m;
  while ((m = re.exec(flat))) {
    const joinKind = (m[1] || '').toUpperCase();
    const kw = m[2].toUpperCase();
    if (joinKind) outerOrCrossJoin = true;
    if (m[3] === '(') {
      firstSourceSeen = true;
      continue;
    }
    const raw = m[4].replace(/\s+/g, '');
    const after = flat.slice(m.index + m[0].length);
    if (/^\s*\(/.test(after)) {
      const fnBare = normalizeBareIdent(raw.split('.').pop());
      if (kw === 'FROM' && !firstSourceSeen && INLINE_SET_SOURCES.has(fnBare)) {
        inlineDriver = true;
      }
      firstSourceSeen = true;
      continue;
    }
    firstSourceSeen = true;
    tables.push(raw);
  }

  const boundedByInlineDriver = inlineDriver && !outerOrCrossJoin && subqueryHotTables.length === 0;
  return {
    tables,
    subqueryHotTables: [...new Set(subqueryHotTables)],
    hasRealTable: tables.length > 0 || subqueryHotTables.length > 0,
    boundedByInlineDriver,
  };
}

function analyzeCteMap(ctes) {
  const info = new Map();
  for (const [name, body] of ctes.entries()) {
    const sources = extractFromSources(body);
    const bounded = hasQueryBound(body);
    const directHot = sources.tables.map(hotTableName).filter(Boolean);
    info.set(name, { body, sources, bounded, directHot });
  }
  return info;
}

function summarizeSnippet(stmt) {
  return stmt.replace(/\s+/g, ' ').trim().slice(0, 140);
}

/**
 * Inspect candidate migration SQL for unbounded full-table UPDATE or
 * INSERT ... SELECT against hot tables.
 *
 * @param {string} sql
 * @returns {{ findings: Array<{ guard: string, kind: 'update' | 'insert-select', table: string, snippet: string, reason: string }>, exemptedBy: { tag: string, reason: string } | null }}
 */
export function unbatchedHotTableBackfillFindings(sql) {
  const exemption = backfillExemptionAnnotation(sql);
  if (exemption) {
    return { findings: [], exemptedBy: exemption };
  }

  const { topLevel, doBlocks } = extractExecutableChunks(sql);
  const findings = [];

  const inspectChunk = (chunk) => {
    for (const rawStmt of splitStatements(chunk)) {
      const stmt = stripPlpgsqlPrefix(rawStmt);
      if (!stmt) continue;
      const { ctes, mainSql } = extractLeadingCtes(stmt);
      if (!mainSql) continue;
      const cteInfo = analyzeCteMap(ctes);

      // 1. Top-level UPDATE on a hot table
      const updMatch = new RegExp(String.raw`^UPDATE\s+(?:ONLY\s+)?${IDENT_RE}\b`, 'i').exec(
        mainSql
      );
      if (updMatch) {
        const target = updMatch[1].replace(/\s+/g, '');
        const hot = hotTableName(target);
        if (hot) {
          // Locate depth-0 SET in raw mainSql so WHERE body keeps inner tokens (e.g. `WHERE (1 = 1)`).
          let rawSetEnd = -1;
          let depth = 0;
          for (let k = updMatch[0].length; k < mainSql.length; k++) {
            const ch = mainSql[k];
            if (ch === '(') depth += 1;
            else if (ch === ')' && depth > 0) depth -= 1;
            else if (
              depth === 0 &&
              /^SET\b/i.test(mainSql.slice(k)) &&
              !/[A-Za-z0-9_$]/.test(mainSql[k - 1] ?? ' ')
            ) {
              rawSetEnd = k + 3;
              break;
            }
          }
          if (rawSetEnd > 0) {
            const whereBody = extractDepth0WhereBody(mainSql.slice(rawSetEnd));
            const bounded = Boolean(whereBody) && !isTautologyPredicate(whereBody);
            if (!bounded) {
              findings.push({
                guard: BACKFILL_GUARD_NAME,
                kind: 'update',
                table: `public.${hot}`,
                snippet: summarizeSnippet(rawStmt),
                reason:
                  `unbounded full-table UPDATE on hot table public.${hot} lacks a WHERE predicate / cursor batching ` +
                  `(risks ERROR 57014 statement_timeout in production; add a bounded WHERE / LIMIT / cursor batch or declare ` +
                  `-- @bounded-backfill: <reason> / -- @offline-budget: <reason>): ${summarizeSnippet(rawStmt)}`,
              });
            }
          }
        }
        continue;
      }

      // 2. Top-level INSERT ... SELECT involving a hot table
      const insMatch = new RegExp(String.raw`^INSERT\s+INTO\s+${IDENT_RE}\b`, 'i').exec(mainSql);
      if (insMatch) {
        const target = insMatch[1].replace(/\s+/g, '');
        const targetHot = hotTableName(target);
        const afterTarget = mainSql.slice(insMatch[0].length);
        const flatAfter = collapseParens(afterTarget);
        const selectMatch = /\bSELECT\b/i.exec(flatAfter);
        // INSERT INTO ... VALUES (...) or DEFAULT VALUES is not an INSERT ... SELECT
        const valuesMatch = /\bVALUES\b/i.exec(flatAfter);
        if (!selectMatch || (valuesMatch && valuesMatch.index < selectMatch.index)) {
          continue;
        }
        // Locate the matching depth-0 SELECT in raw afterTarget so subquery bodies remain readable
        let rawSelectIdx = -1;
        {
          let depth = 0;
          for (let k = 0; k < afterTarget.length; k++) {
            const ch = afterTarget[k];
            if (ch === '(') depth += 1;
            else if (ch === ')' && depth > 0) depth -= 1;
            else if (
              depth === 0 &&
              /^SELECT\b/i.test(afterTarget.slice(k)) &&
              !/[A-Za-z0-9_$]/.test(afterTarget[k - 1] ?? ' ')
            ) {
              rawSelectIdx = k;
              break;
            }
          }
        }
        const rawSelectFull =
          rawSelectIdx >= 0 ? afterTarget.slice(rawSelectIdx) : flatAfter.slice(selectMatch.index);
        // Trim trailing depth-0 ON CONFLICT / RETURNING from rawSelectFull
        let selectCut = rawSelectFull.length;
        {
          let depth = 0;
          for (let k = 0; k < rawSelectFull.length; k++) {
            const ch = rawSelectFull[k];
            if (ch === '(') depth += 1;
            else if (ch === ')' && depth > 0) depth -= 1;
            else if (
              depth === 0 &&
              /^(?:ON\s+CONFLICT|RETURNING)\b/i.test(rawSelectFull.slice(k)) &&
              !/[A-Za-z0-9_$]/.test(rawSelectFull[k - 1] ?? ' ')
            ) {
              selectCut = k;
              break;
            }
          }
        }
        const selectSegment = rawSelectFull.slice(0, selectCut);
        const sources = extractFromSources(selectSegment);

        // Determine hot tables read directly, via unbounded subqueries, or through unbounded CTEs
        const directHotSources = [
          ...sources.tables.map(hotTableName).filter(Boolean),
          ...sources.subqueryHotTables,
        ];
        const unboundedCteHotSources = [];
        let allSourcesAreBoundedCtes =
          sources.tables.length > 0 && sources.subqueryHotTables.length === 0;
        for (const src of sources.tables) {
          const bare = normalizeBareIdent(src);
          if (!src.includes('.') && cteInfo.has(bare)) {
            const ci = cteInfo.get(bare);
            if (!ci.bounded) {
              allSourcesAreBoundedCtes = false;
              for (const h of ci.directHot) unboundedCteHotSources.push(h);
            }
          } else {
            allSourcesAreBoundedCtes = false;
          }
        }

        const hotSourceTables = [...new Set([...directHotSources, ...unboundedCteHotSources])];
        const touchesHotSource = hotSourceTables.length > 0;
        const touchesHotTargetWithTableSource = Boolean(targetHot) && sources.hasRealTable;

        if (!touchesHotSource && !touchesHotTargetWithTableSource) {
          continue;
        }

        const queryBounded =
          hasQueryBound(selectSegment) || allSourcesAreBoundedCtes || sources.boundedByInlineDriver;
        if (!queryBounded) {
          const namedTable = hotSourceTables[0] ?? targetHot;
          findings.push({
            guard: BACKFILL_GUARD_NAME,
            kind: 'insert-select',
            table: `public.${namedTable}`,
            snippet: summarizeSnippet(rawStmt),
            reason:
              `unbounded INSERT ... SELECT involving hot table public.${namedTable} lacks a WHERE predicate / LIMIT / cursor batching ` +
              `(risks ERROR 57014 statement_timeout in production; add a bounded WHERE / LIMIT / cursor batch or declare ` +
              `-- @bounded-backfill: <reason> / -- @offline-budget: <reason>): ${summarizeSnippet(rawStmt)}`,
          });
        }
      }
    }
  };

  inspectChunk(topLevel);
  for (const block of doBlocks) inspectChunk(block);

  return { findings, exemptedBy: null };
}
