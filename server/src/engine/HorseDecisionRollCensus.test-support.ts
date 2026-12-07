/**
 * Scanner for the all-games Horse roll census (read by everyHorseDecisionRollIsDeclared.law.test.ts and by the
 * generator that wrote HorseDecisionRollSites.census.json). Test-support only: never part of the runtime build.
 *
 * A DRAW is any call that produces a random or pseudo-random number in the Horse decision code:
 *   fastRandom(), Math.random(), crypto randomInt / randomBytes / getRandomValues, an injected generator called as
 *   rand() / rng() / random() / nextRandom() (also as x.rand() / this.random()), every hash-to-unit draw
 *   (any function whose name ends in Hash01 / hash01 / SpotUnit / SlowplayUnit / MixUnit / KeepUnit, unitHash, unit87),
 *   hourly clock-drift mood (moodOf in engine/), per-hand hash-gate helpers (wantsStraddle, followsSolver), and
 *   personaHash(...) decision/dial calls in engine/, lightning/ or tournament/.
 * A HANDOFF is the generator itself passed on as a value (fastRandom or Math.random used without being called),
 * which lets another function draw from it.
 * A POSITION READ (2026-12-05, lead-15 MCSEED2) is a call that returns the live stream STATE without drawing
 * (saveFastRandom(), estimateStreamStart(), estimateNodeUnitState()) whose value is used for anything but putting
 * the stream back: hashed into a unit (`omahaSlowplayUnit(saveFastRandom(), ...)`) it is a coin flip exactly like
 * fastRandom() (the position depends on how many dice were thrown before), and a draw-only scan never saw it. The
 * one exempt form is the isolation pair `const s = saveFastRandom(); ... restoreFastRandom(s)` where s is used
 * for nothing else.
 * The key of a draw is: file | enclosing named functions (outer > inner) | the squashed source line. Moving code
 * keeps the key; changing the drawing line or moving it into another function changes it.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

export type DrawKind = 'draw' | 'handoff' | 'position';
export interface FoundDraw {
  file: string;
  fn: string;
  text: string;
  kind: DrawKind;
  line: number;
}
export const drawKey = (d: { file: string; fn: string; text: string; kind: DrawKind }): string =>
  `${d.file} | ${d.fn} | ${d.kind} | ${d.text}`;

const DRAW_NAMES = new Set([
  'fastRandom',
  'rand',
  'rng',
  'random',
  'nextRandom',
  'secureRandom',
  'secureRandomInt',
  'randomInt',
  'randomBytes',
  'getRandomValues',
  'unitHash',
  'unit87',
  'wantsStraddle',
  'followsSolver',
]);
/** Any other generator by name: ...Random() / ...Hash01() / hash-unit helpers (not the seed / save / restore helpers of a stream). */
const isDrawName = (nm: string): boolean =>
  DRAW_NAMES.has(nm) ||
  /(?:Hash01|hash01|SpotUnit|SlowplayUnit|MixUnit|KeepUnit)$/.test(nm) ||
  (/[a-z0-9]Random$/.test(nm) && !/^(?:seed|save|restore)/.test(nm));
const DECISION_ROOT_HASH_OR_CLOCK_NAMES = new Set(['personaHash', 'moodOf']);
const isDecisionRootFile = (file: string): boolean =>
  file.startsWith('engine/') || file.startsWith('lightning/') || file.startsWith('tournament/');
const HANDOFF_NAMES = new Set(['fastRandom']);
/** Calls that return the live stream state without drawing (see POSITION READ above). */
export const POSITION_READERS = new Set([
  'saveFastRandom',
  'estimateStreamStart',
  'estimateNodeUnitState',
]);

function isPositionCall(c: ts.CallExpression): boolean {
  const e = c.expression;
  if (ts.isIdentifier(e)) return POSITION_READERS.has(e.text);
  if (ts.isPropertyAccessExpression(e)) return POSITION_READERS.has(e.name.text);
  return false;
}

/** True when `node` lies inside a `finally` block of the same function. */
function isInsideFinallyBlock(node: ts.Node): boolean {
  for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
    if (ts.isFunctionLike(p)) return false;
    if (p.parent && ts.isTryStatement(p.parent) && p.parent.finallyBlock === p) return true;
  }
  return false;
}

/** True when a block contains a `restoreFastRandom(...)` call (excluding nested functions). */
function blockRestoresFastRandom(block: ts.Block): boolean {
  let found = false;
  const walk = (n: ts.Node) => {
    if (found) return;
    if (n !== block && ts.isFunctionLike(n)) return;
    if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === 'restoreFastRandom' &&
      n.arguments.length === 1
    ) {
      found = true;
      return;
    }
    ts.forEachChild(n, walk);
  };
  walk(block);
  return found;
}

/**
 * True when `restoreCall` (`restoreFastRandom(saved)`) is a counterfactual rewind whose surrounding
 * or immediately following `try { ... } finally { restoreFastRandom(...); }` guarantees stream restoration.
 */
function isCounterfactualRewindUnderFinally(restoreCall: ts.CallExpression): boolean {
  // Case 1: inside a `try` body whose own `finally` block calls `restoreFastRandom(...)`.
  for (let p: ts.Node | undefined = restoreCall.parent; p; p = p.parent) {
    if (ts.isFunctionLike(p)) break;
    if (
      p.parent &&
      ts.isTryStatement(p.parent) &&
      p.parent.tryBlock === p &&
      p.parent.finallyBlock &&
      blockRestoresFastRandom(p.parent.finallyBlock)
    ) {
      return true;
    }
  }
  // Case 2: `restoreFastRandom(before); try { ... } finally { restoreFastRandom(after); }`
  const stmt = restoreCall.parent;
  if (stmt && ts.isExpressionStatement(stmt) && stmt.parent && ts.isBlock(stmt.parent)) {
    const stmts = stmt.parent.statements;
    const idx = stmts.indexOf(stmt);
    const next = idx >= 0 ? stmts[idx + 1] : undefined;
    if (
      next &&
      ts.isTryStatement(next) &&
      next.finallyBlock &&
      blockRestoresFastRandom(next.finallyBlock)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * `const s = saveFastRandom()` whose every use is `restoreFastRandom(s)` inside a `finally` block
 * (or a counterfactual rewind guarded by a paired `finally { restoreFastRandom(...); }`): an isolation pair, not a read.
 */
function isIsolationSave(c: ts.CallExpression): boolean {
  const p = c.parent;
  if (p && ts.isExpressionStatement(p)) return true; // value discarded: reads nothing
  if (!p || !ts.isVariableDeclaration(p) || p.initializer !== c || !ts.isIdentifier(p.name))
    return false;
  const name = p.name.text;
  let scope: ts.Node = p;
  while (scope.parent && !ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
  let uses = 0;
  let restoreOnly = true;
  let hasGuardedRestore = false;
  const walk = (n: ts.Node) => {
    if (ts.isIdentifier(n) && n.text === name && n !== p.name) {
      const q = n.parent;
      if (!(q && ts.isPropertyAccessExpression(q) && q.name === n)) {
        uses++;
        const restored =
          q !== undefined &&
          ts.isCallExpression(q) &&
          ts.isIdentifier(q.expression) &&
          q.expression.text === 'restoreFastRandom' &&
          q.arguments.length === 1 &&
          q.arguments[0] === n;
        if (!restored) {
          restoreOnly = false;
        } else if (isInsideFinallyBlock(q) || isCounterfactualRewindUnderFinally(q)) {
          hasGuardedRestore = true;
        } else {
          restoreOnly = false;
        }
      }
    }
    ts.forEachChild(n, walk);
  };
  walk(scope);
  return uses > 0 && restoreOnly && hasGuardedRestore;
}

/** Names of the functions in a source whose return value reads `rngState` (the stream's own module). */
export function streamStateReturnersIn(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const names = new Set<string>();
  const mentions = (n: ts.Node): boolean =>
    (ts.isIdentifier(n) && n.text === 'rngState') || (ts.forEachChild(n, mentions) ?? false);
  const visit = (n: ts.Node) => {
    if (ts.isReturnStatement(n) && n.expression && mentions(n.expression)) names.add(enclosing(n));
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return [...names].sort();
}

const FNV_OFFSET_RE = /\b(?:0x811c9dc5|2166136261)\b/i;
const FNV_PRIME_RE = /\b(?:0x01000193|16777619)\b/i;

/**
 * Collects functions (both file-local and exported) whose body implements an FNV-1a hash loop.
 * Seed-only helpers (`seedOf`, `hashSeed`, etc.) are never flagged on their own — a call is only flagged
 * as a draw when its result is bucketed with `%` (directly or via an intermediate variable in decision-root files,
 * e.g. `const h = hash(...); h % 10`) or the helper name ends in `bucket` / `Bucket`. This closes the blind spot
 * where local or exported hash gates slipped past name-only draw matching while keeping zero false positives on RNG
 * seeders and static personas.
 */
function collectLocalFnvHelpers(sf: ts.SourceFile): Set<string> {
  const out = new Set<string>();
  const checkBody = (name: string, body: ts.Node | undefined) => {
    if (!body) return;
    const txt = body.getText(sf);
    if (FNV_OFFSET_RE.test(txt) && FNV_PRIME_RE.test(txt)) out.add(name);
  };
  const walk = (n: ts.Node) => {
    if (ts.isFunctionDeclaration(n) && n.name) {
      checkBody(n.name.text, n.body);
    } else if (ts.isVariableStatement(n)) {
      for (const d of n.declarationList.declarations) {
        if (
          ts.isIdentifier(d.name) &&
          d.initializer &&
          (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))
        ) {
          checkBody(d.name.text, d.initializer.body);
        }
      }
    }
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return out;
}

function isModuloBucketedExpr(node: ts.Node): boolean {
  let cur: ts.Node = node;
  while (cur.parent) {
    const p = cur.parent;
    if (ts.isParenthesizedExpression(p)) {
      cur = p;
      continue;
    }
    if (
      ts.isBinaryExpression(p) &&
      p.left === cur &&
      p.operatorToken.kind === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken
    ) {
      cur = p;
      continue;
    }
    if (
      ts.isBinaryExpression(p) &&
      p.left === cur &&
      p.operatorToken.kind === ts.SyntaxKind.PercentToken
    ) {
      return true;
    }
    break;
  }
  return false;
}

function isLocalFnvBucketDraw(
  c: ts.CallExpression,
  localFnv: ReadonlySet<string>,
  file: string
): boolean {
  if (!ts.isIdentifier(c.expression) || !localFnv.has(c.expression.text)) return false;
  const nm = c.expression.text;
  if (/(?:bucket|Bucket)$/.test(nm)) return true;
  if (isModuloBucketedExpr(c)) return true;
  if (!isDecisionRootFile(file)) return false;
  // Also catch intermediate variable hash draws in decision files: `const h = hash(...); h % ...`
  let cur: ts.Node = c;
  while (cur.parent) {
    const p = cur.parent;
    if (ts.isParenthesizedExpression(p)) {
      cur = p;
      continue;
    }
    if (
      ts.isBinaryExpression(p) &&
      p.left === cur &&
      p.operatorToken.kind === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken
    ) {
      cur = p;
      continue;
    }
    if (ts.isVariableDeclaration(p) && p.initializer === cur && ts.isIdentifier(p.name)) {
      const varName = p.name.text;
      let scope: ts.Node = p;
      while (
        scope.parent &&
        !ts.isBlock(scope) &&
        !ts.isFunctionLike(scope) &&
        !ts.isSourceFile(scope)
      ) {
        scope = scope.parent;
      }
      let bucketed = false;
      const scanVar = (n: ts.Node) => {
        if (bucketed) return;
        if (ts.isIdentifier(n) && n.text === varName && n !== p.name) {
          const q = n.parent;
          if (!(q && ts.isPropertyAccessExpression(q) && q.name === n)) {
            if (isModuloBucketedExpr(n)) {
              bucketed = true;
              return;
            }
          }
        }
        ts.forEachChild(n, scanVar);
      };
      scanVar(scope);
      return bucketed;
    }
    break;
  }
  return false;
}

const squash = (s: string) => s.split(/\s+/).filter(Boolean).join(' ');

function nameOf(n: ts.Node): string | undefined {
  if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isGetAccessor(n)) && n.name)
    return n.name.getText();
  if (ts.isConstructorDeclaration(n)) return 'constructor';
  if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) {
    if (ts.isFunctionExpression(n) && n.name) return n.name.text;
    const p = n.parent;
    if (p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
    if (p && ts.isPropertyAssignment(p)) return p.name.getText();
    if (p && ts.isPropertyDeclaration(p)) return p.name.getText();
    return undefined;
  }
  return undefined;
}

function enclosing(n: ts.Node): string {
  const names: string[] = [];
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    const nm = nameOf(p);
    if (nm) names.unshift(nm);
  }
  return names.length ? names.join(' > ') : '(top)';
}

function isDrawCall(c: ts.CallExpression, file: string): boolean {
  const e = c.expression;
  if (ts.isIdentifier(e)) {
    if (isDrawName(e.text)) return true;
    return isDecisionRootFile(file) && DECISION_ROOT_HASH_OR_CLOCK_NAMES.has(e.text);
  }
  if (ts.isPropertyAccessExpression(e)) {
    const nm = e.name.text;
    if (nm === 'random' && ts.isIdentifier(e.expression) && e.expression.text === 'Math')
      return true;
    if (isDrawName(nm)) return true;
    return isDecisionRootFile(file) && DECISION_ROOT_HASH_OR_CLOCK_NAMES.has(nm);
  }
  return false;
}

function isHandoff(id: ts.Identifier): boolean {
  if (!HANDOFF_NAMES.has(id.text)) return false;
  const p = id.parent;
  if (!p) return false;
  if (ts.isCallExpression(p) && p.expression === id) return false;
  if (ts.isFunctionDeclaration(p) || ts.isImportSpecifier(p) || ts.isExportSpecifier(p))
    return false;
  if (ts.isVariableDeclaration(p) && p.name === id) return false;
  if (ts.isPropertyAccessExpression(p) && p.name === id) return false;
  if (ts.isTypeQueryNode(p) || ts.isTypeReferenceNode(p)) return false;
  return true;
}

/** Every draw and generator handoff in one source text. */
export function drawsIn(file: string, source: string): FoundDraw[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const localFnv = collectLocalFnvHelpers(sf);
  const lines = source.split('\n');
  const out: FoundDraw[] = [];
  const lineText = (pos: number) => {
    const ln = sf.getLineAndCharacterOfPosition(pos).line;
    const raw = lines[ln] ?? '';
    return { ln, text: squash(raw.replace(/\s\/\/.*$/, '')) };
  };
  const visit = (n: ts.Node) => {
    if (
      (ts.isCallExpression(n) &&
        (isDrawCall(n, file) || isLocalFnvBucketDraw(n, localFnv, file))) ||
      (ts.isNewExpression(n) &&
        ts.isIdentifier(n.expression) &&
        n.expression.text === 'SeededRandom')
    ) {
      const { ln, text } = lineText(n.getStart(sf));
      out.push({ file, fn: enclosing(n), text, kind: 'draw', line: ln + 1 });
    } else if (ts.isCallExpression(n) && isPositionCall(n) && !isIsolationSave(n)) {
      const { ln, text } = lineText(n.getStart(sf));
      out.push({ file, fn: enclosing(n), text, kind: 'position', line: ln + 1 });
    } else if (ts.isIdentifier(n) && isHandoff(n)) {
      const { ln, text } = lineText(n.getStart(sf));
      out.push({ file, fn: enclosing(n), text, kind: 'handoff', line: ln + 1 });
    } else if (
      ts.isPropertyAccessExpression(n) &&
      n.name.text === 'random' &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === 'Math' &&
      !(n.parent && ts.isCallExpression(n.parent) && n.parent.expression === n)
    ) {
      const { ln, text } = lineText(n.getStart(sf));
      out.push({ file, fn: enclosing(n), text, kind: 'handoff', line: ln + 1 });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** The census scope: every runtime .ts under these roots of server/src (tests and test support excluded). */
export const CENSUS_ROOTS = ['engine', 'lightning', 'tournament'] as const;
/** Plus the Horse services (fleet, sessions, top-ups, corrective review): files and folders under services/ by name. */
export const CENSUS_SERVICE_ENTRIES = /^(?:Horse|horse|Stable)/;

const EXCLUDED = /\.test\.ts$|\.spec\.ts$|\.d\.ts$|\.test-support\.ts$|test-support|TestKit\.ts$/;

export function censusFiles(srcDir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) {
        if (!/^(?:__tests__|testing|fixtures)$/.test(n)) walk(p);
      } else if (n.endsWith('.ts') && !EXCLUDED.test(n)) out.push(p);
    }
  };
  for (const r of CENSUS_ROOTS) walk(join(srcDir, r));
  for (const n of readdirSync(join(srcDir, 'services')).sort()) {
    if (!CENSUS_SERVICE_ENTRIES.test(n)) continue;
    const p = join(srcDir, 'services', n);
    if (statSync(p).isDirectory()) walk(p);
    else if (n.endsWith('.ts') && !EXCLUDED.test(n)) out.push(p);
  }
  return out.map((p) => relative(srcDir, p));
}

export function scanCensusScope(srcDir: string): FoundDraw[] {
  return censusFiles(srcDir).flatMap((f) => drawsIn(f, readFileSync(join(srcDir, f), 'utf8')));
}
