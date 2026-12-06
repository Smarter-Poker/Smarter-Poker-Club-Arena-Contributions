/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  POSTGREST FILTER SANITIZATION
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Strips PostgREST logic-tree syntax characters, ILIKE/LIKE wildcards, quotes,
 * backslashes, and control characters from dynamic values before they are
 * interpolated into `.or(...)` filter expressions.
 *
 * Preserves safe characters used in UUIDs, ISO timestamps, numeric IDs, emails,
 * and player handles (`-`, `_`, `.`, `:`, `@`, spaces, alphanumerics).
 */

const POSTGREST_FILTER_UNSAFE_RE = /[,()*%\\'"\r\n\0]/g;

/**
 * Sanitize a dynamic value for safe interpolation inside a PostgREST `.or(...)`
 * filter expression.
 */
export function sanitizePostgrestFilterValue(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return '';
  return String(raw).replace(POSTGREST_FILTER_UNSAFE_RE, '').trim();
}
