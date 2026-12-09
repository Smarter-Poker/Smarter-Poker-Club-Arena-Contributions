import {
  satelliteAwardLabel,
  satelliteAwardTotalLabel,
} from '../../src/components/tournament/details/useSatelliteAwards';
import { describe, expect, it } from 'vitest';
import {
  recordedSatelliteAward,
  type RecordedSatelliteAward,
  type SatellitePayoutEvidence,
} from '../../src/components/tournament/details/satelliteAwardEvidence';
const target = '22222222-2222-4222-8222-222222222222';
const receipt: SatellitePayoutEvidence = {
  id: 'r1',
  tournament_id: 'event',
  user_id: 'winner',
  source: 'satellite_seat',
  amount: 35,
  recorded_by: 'settlement',
  metadata: { satellite_target_id: target },
};
const kind = (rows = [receipt], amount: unknown = 35) =>
  recordedSatelliteAward(rows, 'event', target, 'winner', amount).kind;
describe('recorded satellite delivery evidence', () => {
  it('recognizes a delivered seat and a stored ticket, preserving numeric strings', () => {
    expect(kind()).toBe('seat');
    expect(
      kind([
        {
          ...receipt,
          amount: '35',
          source: 'satellite_ticket',
          metadata: {
            satellite_target_id: target,
            delivery_kind: 'ticket',
            ticket_id: '33333333-3333-4333-8333-333333333333',
          },
        },
      ])
    ).toBe('ticket');
  });
  it('recognizes the maintained cash writer and bubble remainder', () => {
    expect(
      kind([
        { ...receipt, source: 'satellite_ticket', recorded_by: 'credit_and_log', metadata: null },
      ])
    ).toBe('cash');
    expect(kind([{ ...receipt, source: 'satellite_remainder', metadata: null }])).toBe('remainder');
  });
  it.each([
    { tournament_id: 'other' },
    { user_id: 'other' },
    { amount: 30 },
    { metadata: { satellite_target_id: target, delivery_kind: 'ticket' } },
    {
      source: 'satellite_ticket',
      recorded_by: 'credit_and_log',
      metadata: { delivery_kind: 'ticket' },
    },
    { source: 'satellite_remainder', metadata: { delivery_kind: 'seat' } },
    { metadata: { satellite_target_id: 'other' } },
    { metadata: null },
    {
      source: 'satellite_ticket',
      metadata: { satellite_target_id: target, delivery_kind: 'ticket', ticket_id: 'missing' },
    },
    {
      source: 'satellite_ticket',
      metadata: { satellite_target_id: target, delivery_kind: 'cash' },
    },
  ])('does not infer a ticket from missing or mismatched evidence %j', (patch) => {
    expect(kind([{ ...receipt, ...patch }])).toBe('unknown');
  });
  it('keeps missing, conflicting and invalid amounts unknown', () => {
    expect(kind([])).toBe('unknown');
    expect(kind([receipt, { ...receipt, id: 'r2', source: 'satellite_remainder' }])).toBe(
      'unknown'
    );
    for (const value of [0, -1, 'bad', Infinity, null])
      expect(kind([receipt], value)).toBe('unknown');
  });
});

const single = (kind: RecordedSatelliteAward['kind'], amount: number): RecordedSatelliteAward =>
  kind === 'unknown' ? { kind } : { kind, amount, remainderAmount: 0 };

it('keeps ticket and bounty separate while totaling the result', () => {
  expect(satelliteAwardTotalLabel(single('ticket', 35), 35, 4, String, '')).toBe(
    '1 Ticket (35) + Cash 4'
  );
  expect(satelliteAwardTotalLabel(single('cash', 3), 3, 2, String, '')).toBe('Cash 5');
  expect(satelliteAwardTotalLabel(single('unknown', 35), 35, 2, String, '')).toBe('Value 37');
  expect(satelliteAwardTotalLabel(single('unknown', 0), 0, 5, String, '')).toBe('Cash 5');
});

it.each([
  ['seat', 2000, 'Registered Seat (2,000 Diamonds)'],
  ['ticket', 2000, '1 Ticket (2,000 Diamonds)'],
  ['cash', 160, '160 Diamonds'],
  ['remainder', 160, 'Left Over 160 Diamonds'],
  ['unknown', 160, 'Value 160 Diamonds'],
] as const)('uses the event asset for a %s delivery', (kind, value, expected) => {
  expect(
    satelliteAwardLabel(single(kind, value), value, (n) => n.toLocaleString('en-US'), ' Diamonds')
  ).toBe(expected);
});

const lastSeat = { ...receipt, id: 'seat', position: 33, amount: '10.00' };
const folded = {
  ...receipt,
  id: 'remainder',
  position: 33,
  amount: '407.00',
  source: 'satellite_remainder',
  metadata: null,
};
const award = (rows: SatellitePayoutEvidence[], amount: unknown = 417, place: number | null = 33) =>
  recordedSatelliteAward(rows, 'event', target, 'winner', amount, place);
const ticket = {
  ...lastSeat,
  source: 'satellite_ticket',
  metadata: {
    satellite_target_id: target,
    delivery_kind: 'ticket',
    ticket_id: '33333333-3333-4333-8333-333333333333',
  },
};
const substitute = {
  ...lastSeat,
  source: 'satellite_ticket',
  recorded_by: 'credit_and_log',
  metadata: null,
};

it.each([
  [lastSeat, 'seat', 'Registered Seat (10 Diamonds)'],
  [ticket, 'ticket', '1 Ticket (10 Diamonds)'],
  [substitute, 'cash', '10 Diamonds'],
] as const)(
  'reconciles the folded left over with its recorded primary delivery',
  (primary, kind, label) => {
    const result = award([folded, primary]);
    expect(result).toEqual({ kind, amount: 10, remainderAmount: 407 });
    expect(satelliteAwardLabel(result, 417, String, ' Diamonds')).toBe(
      label + ' + Left Over 407 Diamonds'
    );
    expect(satelliteAwardTotalLabel(result, 417, 0, String, ' Diamonds')).toBe('417 Diamonds');
    expect(satelliteAwardTotalLabel(result, 417, 3, String, ' Diamonds')).toBe('420 Diamonds');
  }
);

it('keeps a zero-seat award, a pure seat and a historical unranked receipt readable', () => {
  expect(award([{ ...folded, position: 1 }], 407, 1)).toEqual({
    kind: 'remainder',
    amount: 407,
    remainderAmount: 0,
  });
  expect(award([lastSeat], 10)).toEqual({ kind: 'seat', amount: 10, remainderAmount: 0 });
  expect(award([{ ...lastSeat, position: null }], 10, null)).toEqual({
    kind: 'seat',
    amount: 10,
    remainderAmount: 0,
  });
  expect(award([lastSeat, { ...folded, user_id: 'another' }], 10)).toEqual({
    kind: 'seat',
    amount: 10,
    remainderAmount: 0,
  });
  expect(award([lastSeat, { ...folded, tournament_id: 'another' }], 10)).toEqual({
    kind: 'seat',
    amount: 10,
    remainderAmount: 0,
  });
});

it.each([
  [lastSeat, { ...folded, position: 32 }],
  [lastSeat, { ...folded, position: null }],
  [lastSeat, { ...folded, user_id: 'other' }],
  [lastSeat, { ...folded, tournament_id: 'other' }],
  [lastSeat, { ...folded, metadata: { satellite_target_id: 'other' } }],
  [lastSeat, { ...folded, id: lastSeat.id }],
  [lastSeat, { ...folded, amount: '407.001' }],
  [lastSeat, { ...folded, amount: '406.99' }],
  [lastSeat, { ...folded, source: 'satellite_seat' }],
  [folded, { ...folded, id: 'another', amount: 10 }],
  [lastSeat],
  [folded],
  [lastSeat, folded, { ...folded, id: 'another' }],
])('refuses incomplete or conflicting receipts %#', (...rows) => {
  expect(award(rows)).toEqual({ kind: 'unknown' });
});

it('requires the receipt position when one is recorded and sums fractional amounts to the cent', () => {
  expect(award([lastSeat], 10, 32)).toEqual({ kind: 'unknown' });
  expect(award([lastSeat, folded], 417, null)).toEqual({ kind: 'unknown' });
  expect(
    award(
      [
        { ...lastSeat, amount: '0.10' },
        { ...folded, amount: '0.2000' },
      ],
      '0.30'
    )
  ).toEqual({ kind: 'seat', amount: 0.1, remainderAmount: 0.2 });
});
