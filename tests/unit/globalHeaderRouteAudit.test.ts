/**
 * Global-header route audit.
 *
 * This is intentionally manifest-based: representative screenshots cannot
 * prove that a nested or legacy route inherits the shared shell. Every literal
 * React Router path in App.tsx is classified here, including dynamic paths and
 * redirects, so a new route cannot silently land outside the header system.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const APP = read('../../src/App.tsx');
const APP_LAYOUT = read('../../src/components/layouts/AppLayout.tsx');
const APP_LAYOUT_CSS = read('../../src/components/layouts/AppLayout.module.css');
const HOME = read('../../src/pages/HomePage.tsx');

const routePaths = (source: string) =>
  [...source.matchAll(/<Route\s+path="([^"]+)"/g)].map((match) => match[1]);

const shellStart = APP.indexOf('<Route element={<AppLayout />}>');
const shellEnd = APP.indexOf('</Routes>', shellStart);
const shellPaths = routePaths(APP.slice(shellStart, shellEnd));
const allPaths = routePaths(APP);

const INTENTIONAL_EXCEPTIONS = [
  '/auth',
  '/share/hand/:handId',
  '/bonus-replay/:shareId',
  '/replay',
  // The short shared-hand link (2026-11-06): the same full-screen replay as
  // /replay, opened by someone outside the app, often signed out.
  '/h/:token',
  '/sim',
  '/dev/footer',
  '/dev/customization',
  '/dev/financial-decisions',
  'table/:tableId',
  // Share & Invite short link opened in the app (2026-10-15): it resolves the
  // code and immediately replaces itself with the club's join page, which is
  // where the header lives. It never renders a page of its own.
  '/i/:code',
] as const;
const intentionalExceptions = new Set<string>(INTENTIONAL_EXCEPTIONS);

describe('the complete route manifest inherits one global header', () => {
  it('discovers every current route, including dynamic and legacy redirect paths', () => {
    // 127 since phase 7 added clubs/:clubId/anti-cheat, the club-scoped door
    // onto AntiCheatPage that the operations rail links.
    // +1 again for unions/:unionId/data - the union lead's own rake page,
    // which until now could only be reached by walking into a member club.
    // +1 for clubs/:clubId/hand-review (Previous Hand phase 6): the flagged-hand
    // queue and the audited hole-card lookup, beside Reports and Disputes.
    // +1 for clubs/:clubId/advertise - the club owner's own door onto the ad
    // surfaces they buy with diamonds. It is a shell route on purpose: a page
    // that spends a club's money should carry the same header, and the same
    // way back, as every other operator page.
    // +1 for advertise (2026-09-13): the outside sponsor's door, no club in
    // the path, same page in sponsor mode. Same header, same way back.
    // +6 for the Diamond Games player pages and operator consoles.
    // +2 for clubs/:clubId/diamond-costs and unions/:unionId/diamond-costs
    // (2026-09-22): the operator's own Club And Union Diamond Costs console.
    // Both spend the operator's diamonds, so both carry the shared header.
    // +1 for commerce-desk (2026-09-24): platform staff decide diamond refunds
    // and run the catalog. A staff page, behind PlatformStaffGuard, in the shell.
    // +1 for diamond-staff-desk (2026-09-29): platform staff run Diamond games,
    // incidents, books and adjustments. Behind PlatformStaffGuard, in the shell.
    // +2: scoped and global Custom Welcome Message creation, both in AppLayout.
    // +2 (2026-11-28): clubs/:clubId/roster-export and clubs/:clubId/change-history
    // moved off Player Management into the Hamburger Menu under Club Operations.
    expect(allPaths).toHaveLength(166); // +2: the Smarter HUD Desk (hud-staff-desk) and What Is The Smarter HUD (smarter-hud) (2026-12-06), Includes the public, explicitly shared bonus replay. +1: cashier statements, +1: the Lightning route, +1: the Lightning operator dashboard, +1: the Club Data full report (2026-10-15), +1: the Share & Invite short link /i/:code (2026-10-15), +1: the rabbit hunt desk (2026-11-02), +1: the short shared-hand link /h/:token (2026-11-06), +2: club roster export & change history (2026-11-28), +1: the bankroll challenge rules page (2026-12-02)
    expect(allPaths).toContain('unions/:unionId/data/advanced');
    expect(allPaths).toContain('clubs/:clubId/applicants');
    expect(allPaths).toContain('clubs/:clubId/create-table/:gameType');
    expect(allPaths).toContain('messages/clubs/:conversationId');
    expect(allPaths).toContain('*');
  });

  it('puts every shell route under AppLayout', () => {
    expect(shellPaths).toHaveLength(154); // +2: the Smarter HUD Desk and What Is The Smarter HUD (2026-12-06), +1: the bankroll challenge rules page (2026-12-02), +1: the Club Data full report at clubs/:clubId/data/advanced (2026-10-15), +1: cashier statements, +2: club and union table-management consoles, +1: union data, +1: hand review, +1: club advertise, +1: sponsor advertise, +6: diamond games, +2: club and union diamond costs, +1: commerce desk, +1: diamond staff desk, +1: the Lightning route, +1: the Lightning operator dashboard, +1: the rabbit hunt desk, +2: club roster export & change history (2026-11-28)
    // Banner Displays is an owner page in the same shared header shell.
    expect(shellPaths).toContain('unions/:unionId/data/advanced');
    expect(shellPaths).toContain('clubs/:clubId/banner-displays');
    expect(shellPaths).toContain('clubs/:clubId/roster-export');
    expect(shellPaths).toContain('clubs/:clubId/change-history');
    expect(shellPaths).toContain('welcome-messages');
    expect(shellPaths).toContain('bankroll-challenge');
    expect(shellPaths).toContain('hud-staff-desk');
    expect(shellPaths).toContain('smarter-hud');
    expect(shellPaths).toContain('clubs/:clubId/welcome-message');
    expect(APP_LAYOUT).toContain('{showGlobalHeader && <GlobalHeader />}');
  });

  it('gives the standalone authenticated lobby the same shared component', () => {
    expect(HOME).toContain('<GlobalHeader />');
  });

  it('leaves only explicit public or immersive-table exceptions outside the header', () => {
    const applicable = new Set(['/', ...shellPaths]);
    const unclassified = allPaths.filter(
      (path) => !applicable.has(path) && !intentionalExceptions.has(path)
    );

    expect(applicable.size).toBe(155); // +2: the Smarter HUD Desk and What Is The Smarter HUD (2026-12-06), +1: the bankroll challenge rules page (2026-12-02), +1: the Club Data full report (2026-10-15), +1: cashier statements, +2: club and union table-management consoles, +1: union data, +1: hand review, +1: club advertise, +1: sponsor advertise, +6: diamond games, +2: club and union diamond costs, +1: commerce desk, +1: diamond staff desk, +1: the Lightning route, +1: the Lightning operator dashboard, +1: the rabbit hunt desk, +2: club roster export & change history (2026-11-28)
    expect(unclassified).toEqual([]);
  });

  it("has removed AppLayout's unreachable legacy header CSS", () => {
    for (const selector of [
      '.header {',
      '.headerContent {',
      '.mobileMenuToggle {',
      '.mobileNav {',
    ]) {
      expect(APP_LAYOUT_CSS).not.toContain(selector);
    }
  });
});
