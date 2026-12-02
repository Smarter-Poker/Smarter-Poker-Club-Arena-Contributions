import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { TERMS_REVISION } from '../../src/components/legal/legalDates';

const ROOT = resolve(__dirname, '../..');
const E2E_DIR = join(ROOT, 'tests', 'e2e');
const CODE_FILE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SKIP_DIRS = new Set(['node_modules', '.auth', 'fixtures']);
const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.mjs', '.js', '.cjs', '.json'];

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkFiles(join(dir, entry.name), out);
    } else if (CODE_FILE.test(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

function extractRelativeSpecifiers(filePath: string, source: string): string[] {
  const scriptKind = filePath.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : filePath.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : /\.(?:js|mjs|cjs)$/.test(filePath)
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, scriptKind);
  const specifiers: string[] = [];

  function visit(node: ts.Node): void {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const spec = node.moduleSpecifier.text;
      if (spec.startsWith('./') || spec.startsWith('../')) specifiers.push(spec);
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const first = node.arguments[0];
      if (
        ts.isStringLiteral(first) &&
        (first.text.startsWith('./') || first.text.startsWith('../'))
      ) {
        const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
        const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
        if (isDynamicImport || isRequire) specifiers.push(first.text);
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return specifiers;
}

function resolvesRelativeModule(fromFile: string, specifier: string): boolean {
  const base = resolve(dirname(fromFile), specifier);
  if (existsSync(base) && statSync(base).isFile()) return true;

  for (const ext of RESOLVE_EXTENSIONS) {
    if (existsSync(`${base}${ext}`)) return true;
  }

  // TypeScript ESM allows importing .ts/.tsx modules using .js/.jsx/.mjs extensions.
  const tsMapped = base.replace(/\.(?:js|jsx|mjs|cjs)$/, '');
  if (tsMapped !== base) {
    for (const ext of ['.ts', '.tsx', '.mts', '.cts']) {
      if (existsSync(`${tsMapped}${ext}`)) return true;
    }
  }

  if (existsSync(base) && statSync(base).isDirectory()) {
    for (const ext of RESOLVE_EXTENSIONS) {
      if (existsSync(join(base, `index${ext}`))) return true;
    }
  }

  return false;
}

describe('every relative import in tests/e2e resolves to a real repository module', () => {
  const files = walkFiles(E2E_DIR);

  it('discovers E2E specs including production-session-hand-stats.spec.ts', () => {
    expect(files.length).toBeGreaterThan(20);
    expect(files.map((f) => relative(ROOT, f).replace(/\\/g, '/'))).toContain(
      'tests/e2e/production-session-hand-stats.spec.ts'
    );
  });

  it('has zero unresolved relative module imports across tests/e2e', () => {
    const unresolved: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      for (const specifier of extractRelativeSpecifiers(file, source)) {
        if (!resolvesRelativeModule(file, specifier)) {
          unresolved.push(`${relative(ROOT, file).replace(/\\/g, '/')} -> ${specifier}`);
        }
      }
    }
    expect(unresolved).toEqual([]);
  });

  it('production-session-hand-stats.spec.ts imports TERMS_REVISION from src/components/legal/legalDates', () => {
    const spec = readFileSync(join(E2E_DIR, 'production-session-hand-stats.spec.ts'), 'utf8');
    expect(spec).toContain(
      "import { TERMS_REVISION } from '../../src/components/legal/legalDates'"
    );
    expect(spec).not.toContain('../../src/config/legalDates');
    expect(typeof TERMS_REVISION).toBe('string');
    expect(TERMS_REVISION.length).toBeGreaterThan(0);
  });
});
