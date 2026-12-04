/**
 * THE REALTIME PROOF OPENS TOOLS THE PAGE STILL HAS (2026-12-04).
 *
 * club-data-deep.spec.ts keeps Cashier, Players and Club Data subscribed with
 * their tools open and closed. Its Players trigger was the "Metric
 * Definitions" disclosure; that moved to the Roster Export page, the Players
 * page kept no such element, and the post-deploy certificate failed every run
 * waiting 60 seconds for it. A browser spec only learns this on production,
 * so this pins each trigger the spec names to the page source it targets.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const spec = readFileSync('tests/e2e/club-data-deep.spec.ts', 'utf8');
const players = readFileSync('src/pages/ClubMembersPage.tsx', 'utf8');
const cashier = readFileSync('src/pages/CashierTradePage.tsx', 'utf8');
const report = readFileSync('src/pages/club/ClubDataSimplePage.tsx', 'utf8');

describe('the realtime proof opens tools the page still has', () => {
  it('names the Players page Columns disclosure that the page renders', () => {
    expect(spec).toMatch(/summary`\)\.filter\(\{ hasText: \/\^Columns\$\/ \}\)/);
    expect(players).toContain('<summary>Columns</summary>');
    expect(players).toContain('data-players-mode="simple"');
  });

  it('never looks for Metric Definitions on the Players page', () => {
    expect(spec).not.toMatch(/hasText: \/\^Metric Definitions\$\//);
    expect(players).not.toContain('Metric Definitions</summary>');
  });

  it('keeps the other two triggers on the surfaces it opens', () => {
    expect(spec).toContain('/^Requests, Tickets And Tools/');
    expect(cashier).toContain('Requests, Tickets And Tools');
    expect(spec).toContain('/^Close Club Report$/');
    expect(report).toContain('Close Club Report');
  });
});
