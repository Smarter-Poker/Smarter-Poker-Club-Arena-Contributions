import { describe, expect, it } from 'vitest';
import { autoActionNote, buildReplay, replayInputFromRow } from '../../src/utils/handReplay';

describe('why the table acted for a seat, in words (2026-12-06)', () => {
  it('a player-made fold carries no note', () => {
    expect(autoActionNote({ verb: 'fold', origin: 'player' })).toBeNull();
    expect(autoActionNote({ verb: 'fold', origin: 'horse_policy' })).toBeNull();
    expect(autoActionNote({ verb: 'fold' })).toBeNull();
  });

  it('forced blinds and antes are ordinary forced money, never a timeout', () => {
    expect(autoActionNote({ verb: 'unknown', origin: 'forced' })).toBeNull();
    expect(autoActionNote({ verb: 'call', origin: 'forced' })).toBeNull();
  });

  it('names the reason the engine recorded', () => {
    expect(autoActionNote({ verb: 'check', origin: 'forced', autoReason: 'timeout' })).toBe(
      'Clock Ran Out'
    );
    expect(autoActionNote({ verb: 'fold', origin: 'forced', autoReason: 'sat_out' })).toBe(
      'Sitting Out'
    );
    expect(
      autoActionNote({ verb: 'check', origin: 'forced', autoReason: 'timeout', lateByMs: 7_514 })
    ).toBe('Clock Ran Out, Action Arrived 7.5 Seconds Late');
  });

  it('an older hand with no reason still says the table acted', () => {
    expect(autoActionNote({ verb: 'fold', origin: 'forced' })).toBe('Acted By The Table');
  });

  it('a hand_history row carries the note through to the drawn rows (Coachtim68, hand 62128648)', () => {
    const tim = '33132d71-11ad-4d8d-b6ba-291026f90690';
    const villain = 'a53766a4-b9bc-4321-b37c-f220b2877910';
    const model = buildReplay(
      replayInputFromRow({
        hand_number: 62128648,
        created_at: '2026-12-06T19:10:38Z',
        game_variant: 'nlh',
        small_blind: 75,
        big_blind: 150,
        pot_size: 3000,
        button_seat: 1,
        players: [
          { seat: 1, userId: villain, username: 'PapaOtis', stack: 9000 },
          { seat: 9, userId: tim, username: 'Coachtim68', stack: 3000 },
        ],
        actions: [
          {
            seat: 1,
            userId: villain,
            action: 'sb',
            amount: 75,
            stage: 'preflop',
            origin: 'forced',
          },
          { seat: 9, userId: tim, action: 'bb', amount: 150, stage: 'preflop', origin: 'forced' },
          {
            seat: 1,
            userId: villain,
            action: 'call',
            amount: 150,
            stage: 'preflop',
            origin: 'horse_policy',
          },
          {
            seat: 9,
            userId: tim,
            action: 'check',
            amount: 0,
            stage: 'flop',
            origin: 'forced',
            reason: 'timeout',
          },
          {
            seat: 9,
            userId: tim,
            action: 'fold',
            amount: 0,
            stage: 'turn',
            origin: 'forced',
            reason: 'sat_out',
          },
        ],
        winners: [{ userId: villain, amount: 300 }],
      } as never)
    );
    const timRows = model.streets.flatMap((s) => s.rows).filter((r) => r.userId === tim);
    expect(timRows.map((r) => r.autoNote)).toEqual([null, 'Clock Ran Out', 'Sitting Out']);
  });
});
