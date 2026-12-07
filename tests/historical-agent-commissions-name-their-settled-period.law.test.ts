import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('the current weekly statement recognizes an evidenced prior-period agent commission', () => {
  const directory = 'supabase/migrations';
  const definitions = readdirSync(directory)
    .filter((name) => name >= '20261207224310_' && name.endsWith('.sql'))
    .sort()
    .reverse();
  const definition =
    /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_club_weekly_accounting_summary\s*\(/i;

  for (const name of definitions) {
    const source = readFileSync(join(directory, name), 'utf8');
    if (!definition.test(source)) continue;

    expect(source, name).toContain('prior-period-agent-commission:');
    expect(source, name).toContain('own-playing-agent-original-week:');
    expect(source, name).toContain("l.metadata->'approved_intent'");
    expect(source, name).toContain('source_period.end_at <= l.created_at');
    expect(source, name).toContain('source_period.id = period.id');
    expect(source, name).toContain('source_period.end_at <= period.start_at');
    return;
  }
  throw new Error('Missing current weekly accounting summary definition');
});
