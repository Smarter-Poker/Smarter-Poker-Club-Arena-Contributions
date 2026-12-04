import { describe, expect, it } from 'vitest';
import { playerHudFormatOf } from './PlayerHudTable.js';

const t = (row: Record<string, unknown> | null) =>
  playerHudFormatOf({ tournament: true, tournamentRow: row });

describe('player HUD: the format of a table', () => {
  it('a table with no tournament is cash, whatever else is said', () => {
    expect(playerHudFormatOf({ tournament: false, tournamentRow: null })).toBe('cash');
    expect(
      playerHudFormatOf({ tournament: false, tournamentRow: { format_contract: 'spin-v1' } })
    ).toBe('cash');
  });
  it('the recorded contract names spins and sit and gos', () => {
    expect(t({ format_contract: 'spin-v1', variant: 'spin' })).toBe('spin');
    expect(t({ format_contract: 'sng-v1', variant: 'sng' })).toBe('sng');
    expect(t({ format_contract: 'mtt-v1', variant: 'freezeout' })).toBe('tournament');
    expect(t({ format_contract: 'mtt-v2', variant: 'bounty' })).toBe('tournament');
  });
  it("a satellite: variant 'satellite' OR type SATELLITE OR a target", () => {
    expect(t({ format_contract: 'mtt-v2', variant: 'satellite' })).toBe('satellite');
    expect(t({ format_contract: 'mtt-v1', tournament_type: 'satellite' })).toBe('satellite');
    expect(t({ format_contract: 'sng-v1', satellite_target_id: 'x' })).toBe('satellite');
    expect(t({ format_contract: 'sng-v1', satellite_target: 'x' })).toBe('satellite');
    expect(t({ format_contract: 'seat-first-satellite-v1' })).toBe('satellite');
    expect(t({ format_contract: 'sng-v1', satellite_target_id: null, satellite_target: '' })).toBe(
      'sng'
    );
  });
  it('a spin is never a satellite', () => {
    expect(t({ format_contract: 'spin-v1', satellite_target_id: 'x' })).toBe('spin');
  });
  it('a row with no recorded contract falls back on its labels; no row yet is a tournament', () => {
    expect(t({ variant: 'spin' })).toBe('spin');
    expect(t({ tournament_type: 'sng' })).toBe('sng');
    expect(t({})).toBe('tournament');
    expect(t(null)).toBe('tournament');
  });
});
