/**
 * POSTGREST FILTER SANITIZATION & BOUNDED QUERY LAW (Wave M)
 *
 * 1. Verifies `sanitizePostgrestFilterValue()` strips PostgREST logic-tree
 *    syntax characters, wildcards, quotes, backslashes, and control characters
 *    while preserving UUIDs, ISO timestamps, emails, numeric IDs, and handles.
 * 2. Static law across `src/`: no `.or(...)` call may interpolate an unsanitized
 *    dynamic `${...}` expression or `+` string concatenation.
 * 3. Static law across `src/`: every client `.from(...)` `.select(...)` query on
 *    large/growing tables (`hand_history`, `agent_commissions`, `transactions`,
 *    `wallet_transactions`, `chip_transactions`, `diamond_transactions`,
 *    `notifications`, `messages`, `chip_ledger`) must bound its result set with
 *    `.limit()`, `.range()`, `.single()`, `.maybeSingle()`, or `head: true`.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sanitizePostgrestFilterValue } from '../../src/utils/postgrestFilter';

const ROOT = join(__dirname, '..', '..');
const SRC = join(ROOT, 'src');

function walkSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(full));
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

/**
 * Closed-grammar PostgREST `.or(...)` sites whose interpolated values are
 * already enforced by a strict UUID/ISO grammar or static `as const` tuple
 * immediately above the call (and/or live in the entry chunk where extra module
 * imports are forbidden by `entry-chunk-delta.mjs`).
 */
const CLOSED_GRAMMAR_OR_ALLOWLIST = new Set<string>([
  'src/hooks/useDiamondLedger.ts',
  'src/services/ClubWeeklyAccountingReader.ts',
  'src/services/FinancialExportService.ts',
  'src/services/TableService.ts',
]);

const BOUNDED_GROWTH_TABLES = new Set<string>([
  'hand_history',
  'agent_commissions',
  'v_agent_commissions',
  'transactions',
  'wallet_transactions',
  'chip_transactions',
  'diamond_transactions',
  'union_wallet_transactions',
  'notifications',
  'messages',
  'chip_ledger',
]);

function extractBalancedParenArg(source: string, openParenIdx: number): string {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;
  for (let i = openParenIdx; i < source.length; i++) {
    const ch = source[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (!inDouble && !inTemplate && ch === "'") {
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && !inTemplate && ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && ch === '`') {
      inTemplate = !inTemplate;
      continue;
    }
    if (!inSingle && !inDouble && !inTemplate) {
      if (ch === '/' && source[i + 1] === '/') {
        const nl = source.indexOf('\n', i + 2);
        if (nl === -1) break;
        i = nl;
        continue;
      }
      if (ch === '/' && source[i + 1] === '*') {
        const end = source.indexOf('*/', i + 2);
        if (end === -1) break;
        i = end + 1;
        continue;
      }
    }
    if (inSingle || inDouble || inTemplate) continue;
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return source.slice(openParenIdx + 1, i);
    }
  }
  return source.slice(openParenIdx + 1);
}

function extractStatementTail(source: string, startIdx: number): string {
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;
  for (let i = startIdx; i < source.length; i++) {
    const ch = source[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (!inDouble && !inTemplate && ch === "'") {
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && !inTemplate && ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && ch === '`') {
      inTemplate = !inTemplate;
      continue;
    }
    if (!inSingle && !inDouble && !inTemplate) {
      if (ch === '/' && source[i + 1] === '/') {
        const nl = source.indexOf('\n', i + 2);
        if (nl === -1) break;
        i = nl;
        continue;
      }
      if (ch === '/' && source[i + 1] === '*') {
        const end = source.indexOf('*/', i + 2);
        if (end === -1) break;
        i = end + 1;
        continue;
      }
    }
    if (inSingle || inDouble || inTemplate) continue;
    if (ch === '(') parenDepth++;
    else if (ch === ')') {
      if (parenDepth === 0) return source.slice(startIdx, i);
      parenDepth--;
    } else if (ch === '{') braceDepth++;
    else if (ch === '}') {
      if (braceDepth === 0) return source.slice(startIdx, i);
      braceDepth--;
    } else if (ch === '[') bracketDepth++;
    else if (ch === ']') {
      if (bracketDepth === 0) return source.slice(startIdx, i);
      bracketDepth--;
    } else if (
      parenDepth === 0 &&
      braceDepth === 0 &&
      bracketDepth === 0 &&
      (ch === ';' || ch === ',')
    ) {
      return source.slice(startIdx, i + 1);
    }
  }
  return source.slice(startIdx);
}

function collectSafeSanitizedVars(content: string): Set<string> {
  const safeVars = new Set<string>();
  for (const m of content.matchAll(
    /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*sanitizePostgrestFilterValue\s*\(/g
  )) {
    safeVars.add(m[1]);
  }
  // Also recognize object literals whose properties are each assigned via
  // `sanitizePostgrestFilterValue(...)`, e.g. `const cursor = { createdAt: sanitizePostgrestFilterValue(...) }`.
  for (const m of content.matchAll(/\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*\{([^}]+)\}/g)) {
    const objName = m[1];
    const body = m[2];
    for (const prop of body.matchAll(
      /\b([A-Za-z_$][\w$]*)\s*:\s*sanitizePostgrestFilterValue\s*\(/g
    )) {
      safeVars.add(`${objName}.${prop[1]}`);
    }
  }
  return safeVars;
}

function isSafeInterpolationExpr(expr: string, localSafeVars: Set<string>): boolean {
  const trimmed = expr.trim();
  if (/^sanitizePostgrestFilterValue\s*\(/.test(trimmed)) return true;
  if (/^(Math\.trunc|Math\.floor|Math\.round|Number)\s*\(/.test(trimmed)) return true;
  if (/\.toISOString\s*\(\s*\)$/.test(trimmed)) return true;
  if (localSafeVars.has(trimmed)) return true;
  return false;
}

describe('sanitizePostgrestFilterValue', () => {
  it('strips PostgREST logic delimiters, wildcards, quotes, backslashes, and control chars', () => {
    expect(sanitizePostgrestFilterValue('alice,role.eq.admin')).toBe('alicerole.eq.admin');
    expect(sanitizePostgrestFilterValue('bob(1) *%\\\'"\r\n\0')).toBe('bob1');
    expect(sanitizePostgrestFilterValue('  %admin*,or(id.neq.0)  ')).toBe('adminorid.neq.0');
  });

  it('preserves UUIDs, ISO timestamps, handles, and emails', () => {
    expect(sanitizePostgrestFilterValue('550e8400-e29b-41d4-a716-446655440000')).toBe(
      '550e8400-e29b-41d4-a716-446655440000'
    );
    expect(sanitizePostgrestFilterValue('2026-12-06T19:00:00.000Z')).toBe(
      '2026-12-06T19:00:00.000Z'
    );
    expect(sanitizePostgrestFilterValue('smarter.poker_hero')).toBe('smarter.poker_hero');
    expect(sanitizePostgrestFilterValue('player@example.com')).toBe('player@example.com');
  });

  it('returns empty string for null, undefined, or delimiter-only input', () => {
    expect(sanitizePostgrestFilterValue(null)).toBe('');
    expect(sanitizePostgrestFilterValue(undefined)).toBe('');
    expect(sanitizePostgrestFilterValue(',()*%')).toBe('');
  });
});

describe('PostgREST .or() filter sanitization law', () => {
  it('forbids unsanitized dynamic interpolation inside .or(...) across src/', () => {
    const violations: string[] = [];
    for (const file of walkSourceFiles(SRC)) {
      const rel = relative(ROOT, file).replace(/\\/g, '/');
      if (CLOSED_GRAMMAR_OR_ALLOWLIST.has(rel)) continue;
      const content = readFileSync(file, 'utf8');

      // Collect local variables and object fields initialized from sanitizePostgrestFilterValue(...)
      const localSafeVars = collectSafeSanitizedVars(content);

      const orCallRe = /\.or\s*\(/g;
      let match: RegExpExecArray | null;
      while ((match = orCallRe.exec(content)) !== null) {
        const openIdx = match.index + match[0].length - 1;
        const arg = extractBalancedParenArg(content, openIdx);
        const line = content.slice(0, match.index).split('\n').length;

        // Disallow raw string concatenation inside .or(...)
        if (/['"`]\s*\+/.test(arg) || /\+\s*['"`]/.test(arg)) {
          violations.push(`${rel}:${line} uses raw string concatenation in .or(...)`);
          continue;
        }

        // Check every `${...}` interpolation inside template literals passed to .or(...)
        for (const interp of arg.matchAll(/\$\{([^}]+)\}/g)) {
          const expr = interp[1];
          if (!isSafeInterpolationExpr(expr, localSafeVars)) {
            violations.push(
              `${rel}:${line} interpolates unsanitized expression \${${expr.trim()}} in .or(...)`
            );
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });
});

describe('Bounded query law on large/growing tables', () => {
  it('requires every client .select(...) on growing tables to bound rows', () => {
    const violations: string[] = [];
    const fromRe = /\.from\(\s*['"]([^'"]+)['"]\s*\)/g;

    for (const file of walkSourceFiles(SRC)) {
      const rel = relative(ROOT, file).replace(/\\/g, '/');
      const content = readFileSync(file, 'utf8');
      let match: RegExpExecArray | null;
      while ((match = fromRe.exec(content)) !== null) {
        const table = match[1];
        if (!BOUNDED_GROWTH_TABLES.has(table)) continue;

        const stmt = extractStatementTail(content, match.index);
        if (/^\.from\([^)]+\)\s*\.(insert|update|upsert|delete)\s*\(/.test(stmt)) continue;
        if (!stmt.includes('.select(')) continue;
        if (/\bhead\s*:\s*true\b/.test(stmt)) continue;
        if (/\.(limit|range|single|maybeSingle)\s*\(/.test(stmt)) continue;

        // Also check when `let query = supabase.from(...).select(...)` is chained on
        // subsequent statements inside the same function body before `await query`.
        const prevStmtBoundary = Math.max(
          content.lastIndexOf(';', match.index),
          content.lastIndexOf('{', match.index)
        );
        const beforeFrom = content.slice(prevStmtBoundary + 1, match.index);
        const varDecl = beforeFrom.match(/\b(?:let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*[\w$.\s]*$/);
        if (varDecl) {
          const varName = varDecl[1];
          const enclosingTail = extractStatementTail(content, match.index + stmt.length);
          // Search up to the enclosing block's closing brace for `<varName>.limit(` / `.range(` / etc.
          let depth = 0;
          let blockEnd = content.length;
          for (let j = match.index; j < content.length; j++) {
            const c = content[j];
            if (c === '{') depth++;
            else if (c === '}') {
              if (depth === 0) {
                blockEnd = j;
                break;
              }
              depth--;
            }
          }
          const blockSlice = content.slice(match.index, blockEnd);
          const boundedVarRe = new RegExp(
            `\\b${varName}\\b[\\s\\S]*?\\.(limit|range|single|maybeSingle)\\s*\\(`
          );
          if (
            boundedVarRe.test(blockSlice) ||
            /\.(limit|range|single|maybeSingle)\s*\(/.test(enclosingTail)
          ) {
            continue;
          }
        }

        const line = content.slice(0, match.index).split('\n').length;
        violations.push(`${rel}:${line} queries "${table}" without .limit()/.range()`);
      }
    }

    expect(violations).toEqual([]);
  });
});
