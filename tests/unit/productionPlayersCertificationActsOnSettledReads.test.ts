/**
 * The production Players certification acts on a settled page (2026-12-01).
 * Its helper asserts that no directory read was aborted; a step that acts
 * while the page's own first read is under way cancels that read on purpose
 * and fails the run for the app doing the right thing. The helper therefore
 * waits for pending directory reads before it acts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('completeNextPageRead waits for pending directory reads before acting', () => {
  const spec = readFileSync(
    join(__dirname, '..', 'e2e', 'production-club-members.spec.ts'),
    'utf8'
  );
  const start = spec.indexOf('async function completeNextPageRead(');
  expect(start).toBeGreaterThan(-1);
  const body = spec.slice(start, spec.indexOf('await action();', start));
  expect(body).toMatch(/\.poll\(\(\) => probe\.pageRpcPending[\s\S]*?\.toBe\(0\);/);
});
