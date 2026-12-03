/**
 * LAW: A WEEKLY RAKEBACK RECEIPT SHOWS ONLY WHAT THE PLAYER RECEIVED
 *
 * Owner rule, Dan 2026-12-03: "DO NOT ADD A LINE FOR THE RAKE THEY PAID, ONLY
 * WHAT THEY RECEIVED IN RAKE BACK." The receipt reader returned the rake the
 * player generated and their rate, and the receipt printed both. The newest
 * definition of public.fn_my_weekly_rakeback_receipt returns neither, and the
 * receipt component prints neither.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { migrationCorpus } from './helpers/migrationCorpus';

const ROOT = resolve(__dirname, '..');
const DEF_RE =
  /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_my_weekly_rakeback_receipt\s*\([\s\S]*?AS\s+\$function\$([\s\S]*?)\$function\$/i;

describe('weekly rakeback receipts show only what the player received', () => {
  it('the newest receipt reader returns no rake paid and no rate', () => {
    const defs = migrationCorpus()
      .map((m) => ({ name: m.name, body: DEF_RE.exec(m.sql)?.[1] }))
      .filter((d): d is { name: string; body: string } => typeof d.body === 'string');
    expect(defs.length).toBeGreaterThan(0);
    const latest = defs[defs.length - 1];
    expect(latest.body).toContain('RECEIPTS SHOW ONLY WHAT THE PLAYER RECEIVED');
    expect(latest.body).not.toMatch(/rake_generated|rakeback_pct|rate_pct/);
    expect(latest.body).toMatch(/'amount'/);
  });

  it('the receipt component prints the rakeback received and never the rake paid or the rate', () => {
    const src = readFileSync(
      resolve(ROOT, 'src/components/wallet/WeeklyRakebackReceipt.tsx'),
      'utf8'
    );
    expect(src).toContain('Rakeback Received');
    expect(src).not.toMatch(/Rake You Generated|Rakeback Rate|rake_generated|rate_pct/);
  });
});
