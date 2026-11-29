/**
 * CLUB OPERATIONS IS NOT ON PLAYER MANAGEMENT (Dan 2026-11-29, BINDING)
 *
 * Dan, verbatim: "CLUB OPERATIONS, IS NOT SUPPOSED TO APPEAR ON TOP OF THE
 * PLAYER MANAGEMENT PAGE, ITS SUPPOSED TO BE INSIDE THE HAMBURGER MENU. REMOVE
 * THE LINK AT THE TOP AND PLACE IT THERE."
 *
 * The Club Operations strip (aria-label "Club Operations Sections") mounts in
 * AppLayout for every operator route, and /members is one of them, so the
 * strip sat on top of Player Management. On 2026-10-12 Player Management's
 * Simple mode kept it off; the #SmarterDesign rebuild dropped that mode and
 * the strip came back. This pins the route rule in the rail itself and the
 * hamburger door that replaces it.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isPlayerManagementRoute } from '../src/components/navigation/ClubOperationsRail';
import { getClubArenaNavigation } from '../src/config/clubArenaNavigation';

describe('Club Operations is not on Player Management', () => {
  it.each([
    '/clubs/kings-club/members',
    '/clubs/kings-club/members/',
    '/clubs/kings-club/members/user-1',
    '/clubs/kings-club/members/user-1/statistics',
  ])('the rail stays off Player Management at %s', (path) => {
    expect(isPlayerManagementRoute(path)).toBe(true);
  });

  it.each([
    '/clubs/kings-club/operations',
    '/clubs/kings-club/reports',
    '/clubs/kings-club/members-export',
  ])('the rail is still allowed on the operations page %s', (path) => {
    expect(isPlayerManagementRoute(path)).toBe(false);
  });

  it('the rail decides before it asks for any club access', () => {
    const rail = readFileSync('src/components/navigation/ClubOperationsRail.tsx', 'utf8');
    expect(rail).toMatch(/isPlayerManagementRoute\(location\.pathname\)\s*\?\s*null/);
  });

  it.each(['owner', 'admin', 'agent'])(
    'the hamburger gives a club %s a Club Operations link to the Operations Center',
    (clubRole) => {
      const groups = getClubArenaNavigation({ clubId: 'kings-club', clubRole });
      const group = groups.find((g) => g.label === 'Club Operations');
      const link = group?.items.find((item) => item.label === 'Club Operations');
      expect(link?.path).toBe('/clubs/kings-club/operations');
    }
  );
});
