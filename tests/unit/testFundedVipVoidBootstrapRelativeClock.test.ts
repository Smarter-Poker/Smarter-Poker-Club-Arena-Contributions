import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BOOTSTRAP_PATH = resolve(
  REPO_ROOT,
  'tests',
  'fixtures',
  'test-funded-vip-void',
  'bootstrap.sql'
);

describe('test-funded-vip-void fixture uses relative now() timestamps so it never expires on wall clock', () => {
  it('contains no hardcoded ISO date literals that can expire against now() in fn_ca_void_test_funded_vip_purchase', () => {
    const sql = readFileSync(BOOTSTRAP_PATH, 'utf8');
    // Strip SQL line comments so historical incident notes do not trigger the literal check.
    const codeOnly = sql
      .split('\n')
      .map((line) => line.replace(/--.*$/, ''))
      .join('\n');

    expect(codeOnly).not.toMatch(/\b20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}/);
    expect(codeOnly).toContain("reference_id='vip-f'");
    expect(codeOnly).toMatch(/vip-f[\s\S]*now\(\)\s*\+\s*interval/i);
  });
});
