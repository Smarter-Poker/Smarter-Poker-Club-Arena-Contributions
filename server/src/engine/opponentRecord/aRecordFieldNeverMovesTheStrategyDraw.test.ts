/** SJ0 (stage 1, zero decision change): the one-record decision field is bound in the request key but never in the
 *  sampling key, so attaching it (option on, no reader) cannot move any mixed-strategy draw. */
import { describe, expect, it } from 'vitest';
import {
  buildHorseDecisionKey,
  validatedHorsePolicySamplingKey,
} from '../horseDecision/protocol.js';

describe('the record field never moves the strategy draw', () => {
  it('sampling key with the field === sampling key without it; the request key binds it', () => {
    const base = {
      fence: 't:1:1:x:1',
      decisionTimeMs: 1_800_000_000_000,
      player: { user_id: 'h', seat: 1 },
      gameState: { gameVariant: 'plo5', players: [] },
    } as never as Parameters<typeof buildHorseDecisionKey>[0];
    const k0 = buildHorseDecisionKey(base);
    const withRecord = {
      ...(base as object),
      opponentRecord: {
        v: 1,
        ctx: { family: 'plo5', mode: 'cash', size: 'hu', speed: 'table' },
        constants: 'test',
        opponents: { o: null },
      },
    } as never as Parameters<typeof buildHorseDecisionKey>[0];
    const k1 = buildHorseDecisionKey(withRecord);
    expect(k1).not.toBe(k0);
    expect(
      validatedHorsePolicySamplingKey({ ...(withRecord as object), decisionKey: k1 } as never)
    ).toBe(validatedHorsePolicySamplingKey({ ...(base as object), decisionKey: k0 } as never));
  });
});
