/**
 * "ALL 19 SEATS AWARDED" (Dan 2026-12-08). The engine sends one
 * satellite_seats_awarded event when the satellite finish commits; the table
 * shows it in the announcement overlay, once per tournament on the page.
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import TournamentAnnouncementOverlay, {
  satelliteSeatsAwardedCopy,
} from '../../src/components/table/TournamentAnnouncementOverlay';

afterEach(() => cleanup());

describe('the All Seats Awarded announcement', () => {
  it('shows the seat count and the left-over place in Title Case', () => {
    const view = render(
      <TournamentAnnouncementOverlay
        type="satellite_seats_awarded"
        data={{ seats: 19, leftOverPlace: 20, leftOverValue: 2 }}
        onDismiss={() => undefined}
      />
    );
    expect(view.getByText('All 19 Seats Awarded')).toBeTruthy();
    expect(view.getByText('20th Place Receives The 2 Left Over')).toBeTruthy();
  });

  it('writes a fractional left over to the cent, and never with a currency sign or an em dash', () => {
    const copy = satelliteSeatsAwardedCopy({ seats: 17, leftOverPlace: 18, leftOverValue: 10.5 });
    expect(copy).toEqual({
      title: 'All 17 Seats Awarded',
      subtitle: '18th Place Receives The 10.50 Left Over',
    });
    const none = satelliteSeatsAwardedCopy({ seats: 5, leftOverPlace: null, leftOverValue: null });
    expect(none.title).toBe('All 5 Seats Awarded');
    for (const text of [copy.title, copy.subtitle, none.title, none.subtitle]) {
      expect(text).not.toMatch(/[$—]/);
    }
    expect(
      satelliteSeatsAwardedCopy({ seats: 21, leftOverPlace: 22, leftOverValue: 3 }).subtitle
    ).toBe('22nd Place Receives The 3 Left Over');
    expect(
      satelliteSeatsAwardedCopy({ seats: 10, leftOverPlace: 11, leftOverValue: 3 }).subtitle
    ).toBe('11th Place Receives The 3 Left Over');
  });

  it('is wired from the engine event to the overlay once per tournament', () => {
    const table = readFileSync('src/pages/TablePage.tsx', 'utf8');
    const branch = table.indexOf("data?.type === 'satellite_seats_awarded'");
    expect(branch).toBeGreaterThan(-1);
    const body = table.slice(
      branch,
      table.indexOf("data?.type === 'satellite_qualifiers'", branch)
    );
    expect(body).toContain('data.payload?.tournamentId === durableTournamentId');
    expect(body).toContain('!announcedSatelliteSeatAwards.has(durableTournamentId)');
    expect(body).toContain('announcedSatelliteSeatAwards.add(durableTournamentId)');
    expect(body).toContain(
      "setAnnouncement({ type: 'satellite_seats_awarded', data: data.payload })"
    );
    const engine = readFileSync('server/src/tournament/TournamentManagerEliminations.ts', 'utf8');
    expect(engine).toContain("broadcastCommittedOutcome('satellite_seats_awarded'");
  });
});
