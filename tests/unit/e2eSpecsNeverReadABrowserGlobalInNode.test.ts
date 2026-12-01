/**
 * AN E2E SPEC NEVER READS A BROWSER GLOBAL IN NODE (2026-12-01)
 *
 * #12404 removed `const history = page.locator('.player-history')` from the
 * production Players certification but left the lines that used it. The spec
 * still type-checked, because with the DOM library a bare `history` is the
 * browser's `window.history`, but Playwright runs the spec in Node, where it
 * is a ReferenceError: "loads the real roster once" failed on every
 * Post-Deploy E2E run once earlier failures stopped masking it.
 *
 * A DOM global whose name is also an ordinary variable name (history, status,
 * name, screen, ...) is therefore only allowed in code that runs in the
 * browser: a function handed to page.evaluate, addInitScript and their kin.
 * Anywhere else in a spec it is a missing declaration.
 */
import { ESLint, type Rule } from 'eslint';
import tsParser from '@typescript-eslint/parser';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');

/** DOM globals that collide with names a spec would use for its own locals. */
export const COLLIDING_GLOBALS = new Set([
  'history',
  'name',
  'status',
  'parent',
  'top',
  'self',
  'origin',
  'event',
  'screen',
  'closed',
  'frames',
  'length',
  'external',
  'opener',
  'menubar',
  'toolbar',
  'statusbar',
  'scrollbars',
  'locationbar',
  'personalbar',
  'caches',
  'print',
  'close',
  'stop',
  'focus',
  'blur',
  'open',
  'find',
]);

/** Calls whose function argument is serialised and run in the page. */
const BROWSER_CALLS = new Set([
  'evaluate',
  'evaluateHandle',
  'evaluateAll',
  'addInitScript',
  'waitForFunction',
  '$eval',
  '$$eval',
  'exposeFunction',
]);

function runsInBrowser(node: Rule.Node): boolean {
  for (
    let child: Rule.Node = node, parent = node.parent;
    parent;
    child = parent, parent = parent.parent
  ) {
    const isFunction =
      child.type === 'ArrowFunctionExpression' || child.type === 'FunctionExpression';
    if (
      isFunction &&
      parent.type === 'CallExpression' &&
      parent.arguments.includes(child as never)
    ) {
      const callee = parent.callee;
      const method =
        callee.type === 'MemberExpression' && callee.property.type === 'Identifier'
          ? callee.property.name
          : callee.type === 'Identifier'
            ? callee.name
            : '';
      if (BROWSER_CALLS.has(method)) return true;
    }
  }
  return false;
}

const rule: Rule.RuleModule = {
  create(context) {
    return {
      'Program:exit'(program) {
        const scope = context.sourceCode.getScope(program);
        for (const reference of scope.through) {
          const name = reference.identifier.name;
          if (!COLLIDING_GLOBALS.has(name)) continue;
          const node = reference.identifier as Rule.Node;
          if (runsInBrowser(node)) continue;
          context.report({
            node,
            message: `'${name}' is a browser global; in Node it is undeclared`,
          });
        }
      },
    };
  },
};

async function findings(patterns: string[], cwd = ROOT): Promise<string[]> {
  const eslint = new ESLint({
    cwd,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ['**/*.ts'],
        languageOptions: { parser: tsParser },
        plugins: { e2e: { rules: { 'browser-global-in-node': rule } } },
        rules: { 'e2e/browser-global-in-node': 'error' },
      },
    ],
  });
  const results = await eslint.lintFiles(patterns);
  return results.flatMap((result) =>
    result.messages.map(
      (message) => `${result.filePath.split('/tests/')[1]}:${message.line} ${message.message}`
    )
  );
}

describe('e2e specs and browser globals', () => {
  it(
    'no spec reads a colliding browser global outside the browser',
    { timeout: 180_000 },
    async () => {
      expect(await findings(['tests/e2e/**/*.ts'])).toEqual([]);
    }
  );

  it(
    'catches the #12404 shape and spares code handed to the page',
    { timeout: 60_000 },
    async () => {
      const eslint = new ESLint({
        cwd: ROOT,
        overrideConfigFile: true,
        overrideConfig: [
          {
            files: ['**/*.ts'],
            languageOptions: { parser: tsParser },
            plugins: { e2e: { rules: { 'browser-global-in-node': rule } } },
            rules: { 'e2e/browser-global-in-node': 'error' },
          },
        ],
      });
      const [result] = await eslint.lintText(
        [
          "test('x', async ({ page }) => {",
          "  await expect(history.getByRole('status')).toBeVisible();",
          '  await page.evaluate(() => history.length + screen.width);',
          "  await page.waitForFunction(() => status === '');",
          '  const own = page.locator("x"); await own.click();',
          '});',
        ].join('\n'),
        { filePath: join(ROOT, 'tests/e2e/__probe__.spec.ts') }
      );
      expect(result.messages.map((m) => `${m.line}:${m.message}`)).toEqual([
        "2:'history' is a browser global; in Node it is undeclared",
      ]);
    }
  );
});
