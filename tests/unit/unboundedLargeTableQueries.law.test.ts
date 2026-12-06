/**
 * PERMANENT STATIC LAW: UNBOUNDED LARGE-TABLE CLIENT QUERIES (Wave M).
 *
 * Client queries against high-cardinality tables (`hand_history`,
 * `agent_commissions`, `v_agent_commissions`, `chip_ledger`, `notifications`,
 * `messages`, `cashout_requests`, `credit_transactions`) MUST carry an explicit
 * row bound so a growing club or player history never triggers a full-table
 * PostgREST scan, memory spike, or gateway timeout.
 *
 * Accepted bounds:
 *   - `.limit(...)` or `.range(...)` on the query chain (or on the local
 *     query builder variable within the same block)
 *   - `.single()` or `.maybeSingle()`
 *   - `head: true` (including `{ count: 'exact', head: true }`) in `.select()`
 *
 * Pre-existing legacy occurrences are locked in `LEGACY_UNBOUNDED_ALLOWLIST`
 * with exact per-file ceilings: counts may ONLY go down (as legacy sites are
 * bounded), NEVER up, and no unlisted file may introduce an unbounded query.
 */
import ts from 'typescript';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const SRC_DIR = join(ROOT, 'src');

export const LARGE_TABLES = new Set([
  'hand_history',
  'agent_commissions',
  'v_agent_commissions',
  'chip_ledger',
  'notifications',
  'messages',
  'cashout_requests',
  'credit_transactions',
]);

const BOUND_METHODS = new Set(['limit', 'range', 'single', 'maybeSingle']);
const MUTATION_METHODS = new Set(['insert', 'update', 'upsert', 'delete']);

/**
 * Legacy pre-existing unbounded selects in `src/` (2026-12-06 baseline).
 * Ratchet policy: per-file counts may ONLY stay equal or decrease; adding a
 * new file or exceeding any listed ceiling fails CI immediately.
 */
const LEGACY_UNBOUNDED_ALLOWLIST: Record<string, number> = {
  // AdminDashboardPage: 30-day cashout_requests count/status summary without head: true or .limit()
  'src/pages/AdminDashboardPage.tsx': 1,
  // AgentDashboardPage: pending cashout_requests for a club without .limit()
  'src/pages/AgentDashboardPage.tsx': 1,
  // CashierPage: player pending/processing cashout_requests without .limit()
  'src/pages/CashierPage.tsx': 1,
  // ClubsService: player pending cashout_requests check before leave-club without .limit()
  'src/services/ClubsService.ts': 1,
  // HandHistoryService: getHandsByIds & chunked .in('id', chunk) lookups without explicit .limit()
  'src/services/HandHistoryService.ts': 2,
};

export interface UnboundedQueryFinding {
  file: string;
  line: number;
  table: string;
  methods: string[];
}

function walkTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTsFiles(full, out);
    } else if (/\.(?:ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

function extractChainMethods(fromCall: ts.CallExpression): {
  methods: Array<{ name: string; call: ts.CallExpression }>;
  rootExpr: ts.Expression;
} {
  const methods: Array<{ name: string; call: ts.CallExpression }> = [];
  let node: ts.Expression = fromCall;
  while (
    node.parent &&
    ts.isPropertyAccessExpression(node.parent) &&
    node.parent.expression === node &&
    node.parent.parent &&
    ts.isCallExpression(node.parent.parent) &&
    node.parent.parent.expression === node.parent
  ) {
    const call = node.parent.parent;
    methods.push({ name: node.parent.name.text, call });
    node = call;
  }
  return { methods, rootExpr: node };
}

function isHeadOnlySelect(selectCall: ts.CallExpression): boolean {
  if (selectCall.arguments.length < 2) return false;
  const opts = selectCall.arguments[1];
  if (!ts.isObjectLiteralExpression(opts)) return false;
  for (const prop of opts.properties) {
    if (
      ts.isPropertyAssignment(prop) &&
      (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) &&
      prop.name.text === 'head' &&
      prop.initializer.kind === ts.SyntaxKind.TrueKeyword
    ) {
      return true;
    }
  }
  return false;
}

function callTargetsVariable(expr: ts.Expression, varName: string): boolean {
  let cur: ts.Expression | undefined = expr;
  while (cur) {
    if (ts.isIdentifier(cur)) return cur.text === varName;
    if (ts.isCallExpression(cur) && ts.isPropertyAccessExpression(cur.expression)) {
      cur = cur.expression.expression;
    } else if (ts.isPropertyAccessExpression(cur)) {
      cur = cur.expression;
    } else if (ts.isParenthesizedExpression(cur)) {
      cur = cur.expression;
    } else {
      return false;
    }
  }
  return false;
}

function variableHasBoundInBlock(varName: string, declNode: ts.VariableDeclaration): boolean {
  let block: ts.Node | undefined = declNode.parent;
  while (block && !ts.isBlock(block) && !ts.isSourceFile(block)) {
    block = block.parent;
  }
  if (!block) return false;
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (n.pos <= declNode.end) {
      ts.forEachChild(n, visit);
      return;
    }
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      BOUND_METHODS.has(n.expression.name.text) &&
      callTargetsVariable(n.expression.expression, varName)
    ) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(block);
  return found;
}

const LARGE_TABLE_PATTERN = new RegExp(`['"\`](?:${[...LARGE_TABLES].join('|')})['"\`]`);

export function findUnboundedLargeTableQueries(
  sourceText: string,
  fileLabel: string
): UnboundedQueryFinding[] {
  if (!sourceText.includes('.from(') || !LARGE_TABLE_PATTERN.test(sourceText)) return [];
  const kind = fileLabel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(fileLabel, sourceText, ts.ScriptTarget.Latest, true, kind);
  const findings: UnboundedQueryFinding[] = [];

  const visit = (n: ts.Node): void => {
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      n.expression.name.text === 'from' &&
      n.arguments.length >= 1 &&
      ts.isStringLiteralLike(n.arguments[0]) &&
      LARGE_TABLES.has(n.arguments[0].text)
    ) {
      const table = n.arguments[0].text;
      const { methods, rootExpr } = extractChainMethods(n);
      const selectMethod = methods.find((m) => m.name === 'select');
      const isMutation = methods.some((m) => MUTATION_METHODS.has(m.name));
      if (selectMethod && !isMutation) {
        const directBound =
          methods.some((m) => BOUND_METHODS.has(m.name)) || isHeadOnlySelect(selectMethod.call);
        let indirectBound = false;
        if (!directBound && rootExpr.parent) {
          if (
            ts.isVariableDeclaration(rootExpr.parent) &&
            rootExpr.parent.initializer === rootExpr &&
            ts.isIdentifier(rootExpr.parent.name)
          ) {
            indirectBound = variableHasBoundInBlock(rootExpr.parent.name.text, rootExpr.parent);
          }
        }
        if (!directBound && !indirectBound) {
          const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
          findings.push({
            file: fileLabel,
            line,
            table,
            methods: methods.map((m) => m.name),
          });
        }
      }
    }
    ts.forEachChild(n, visit);
  };

  visit(sf);
  return findings;
}

describe('unbounded large-table client queries static law', () => {
  it('detector catches unbounded selects and accepts bounded selects and mutations', () => {
    const sample = `
      async function f(supabase: any) {
        await supabase.from('hand_history').select('*').eq('table_id', 't1');
        await supabase.from('cashout_requests').select('id', { count: 'exact' }).eq('club_id', 'c1');
        let q = supabase.from('chip_ledger').select('*').eq('club_id', 'c1');
        await q.order('created_at');

        // All of these are bounded or non-selects and must NOT be flagged:
        await supabase.from('hand_history').select('*').limit(50);
        await supabase.from('v_agent_commissions').select('id').range(0, 49);
        await supabase.from('agent_commissions').select('id').single();
        await supabase.from('notifications').select('id').maybeSingle();
        await supabase.from('notifications').select('*', { count: 'exact', head: true });
        await supabase.from('messages').select('id', { head: true });
        await supabase.from('credit_transactions').insert({ amount: 10 }).select('id');
        let paged = supabase.from('messages').select('id').eq('club_id', 'c1');
        if (true) paged = paged.order('created_at');
        await paged.limit(25);
      }
    `;
    const findings = findUnboundedLargeTableQueries(sample, 'synthetic.ts');
    expect(findings.map((f) => f.table)).toEqual([
      'hand_history',
      'cashout_requests',
      'chip_ledger',
    ]);
  });

  it('allows no new unbounded large-table selects anywhere in src/ and ratchets legacy counts down-only', () => {
    const files = walkTsFiles(SRC_DIR).sort();
    const byFile = new Map<string, UnboundedQueryFinding[]>();

    for (const full of files) {
      const rel = relative(ROOT, full).replace(/\\/g, '/');
      const source = readFileSync(full, 'utf8');
      const found = findUnboundedLargeTableQueries(source, rel);
      if (found.length > 0) byFile.set(rel, found);
    }

    const violations: string[] = [];
    for (const [file, items] of [...byFile.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const allowed = LEGACY_UNBOUNDED_ALLOWLIST[file] ?? 0;
      if (items.length > allowed) {
        const detail = items
          .map(
            (item) =>
              `  - ${item.file}:${item.line} .from('${item.table}').${item.methods.join('().')}()`
          )
          .join('\n');
        violations.push(
          `${file}: found ${items.length} unbounded large-table select(s), baseline ceiling is ${allowed}:\n${detail}`
        );
      }
    }

    expect(
      violations,
      'Unbounded client queries on large tables can full-scan PostgREST and stall the UI. ' +
        'Add .limit(), .range(), .single(), .maybeSingle(), or { head: true }:\n\n' +
        violations.join('\n\n')
    ).toEqual([]);
  });
});
