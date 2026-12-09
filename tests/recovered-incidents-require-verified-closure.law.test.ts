import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');
const file = 'supabase/migrations/20261209070941_recovered_incidents_need_verified_closure.sql';
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

describe('automatic recovery and explicit incident closure', () => {
  it('the migration uses the same policy in candidate selection and the locked transition', () => {
    const sql = read(file);
    expect(sql).toContain(
      'smarter_private.reliability_close_permitted(i.source, \'{"kind":"closed"}\'::jsonb)'
    );
    expect(sql).toContain(
      "p_to_status = 'closed' AND NOT smarter_private.reliability_close_permitted(v_source, v_detail)"
    );
    expect(sql).toContain(
      'SELECT status, source INTO v_from, v_source FROM smarter_private.reliability_incidents'
    );
    expect(sql).not.toMatch(
      /(?:UPDATE|DELETE FROM)\s+smarter_private\.reliability_incidents\s+(?:SET|WHERE)/i
    );
  });

  it('a migration edit triggers the PostgreSQL intake, recurrence and closure proof', () => {
    expect(read('.github/workflows/reliability-controller-stage-b.yml')).toContain(file);
    const test = read('scripts/ci/test-reliability-controller-stage-b.py');
    expect(test).toContain(file);
    expect(test).toContain("incident('CloseBudget60') == 'closed'");
    expect(test).toContain("incident(name, 'id') == tracked");
  });
});
