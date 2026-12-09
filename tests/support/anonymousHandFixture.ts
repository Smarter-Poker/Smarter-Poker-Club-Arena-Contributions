/**
 * One stored hand and the three reads HandHistoryService makes around it,
 * for the anonymous-table tests. The row is what the engine really writes:
 * `players[]` carries each player's real username.
 */
export const HERO = '11111111-1111-4111-8111-111111111111';
export const VILLAIN = '33333333-3333-4333-8333-333333333333';
export const THIRD = '55555555-5555-4555-8555-555555555555';
export const TABLE_ID = '44444444-4444-4444-8444-444444444444';
export const HAND_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';

/** Every string that would say who a seat is. None may reach an anonymous hand. */
export const REAL_NAMES = [
  'HeroStored',
  'VillainStored',
  'ThirdStored',
  'HeroAlias',
  'VillainAlias',
  'ThirdAlias',
];
export const AVATAR_URLS = [
  '/avatars/table/hero.webp',
  '/avatars/table/villain.webp',
  '/avatars/table/third.webp',
];

export const storedHandRow = () => ({
  id: HAND_ID,
  created_at: '2026-11-27T10:00:05.000Z',
  started_at: '2026-11-27T10:00:00.000Z',
  table_id: TABLE_ID,
  tournament_id: null,
  hand_number: 7,
  pot_size: 18,
  community_cards: ['Ah', 'Kd', '7c', '2s', '9h'],
  players: [
    { userId: HERO, username: 'HeroStored', seat: 1, stack: 212 },
    { userId: VILLAIN, username: 'VillainStored', seat: 4, stack: 194 },
    { userId: THIRD, username: 'ThirdStored', seat: 6, stack: 194 },
  ],
  actions: [
    { seat: 1, userId: HERO, action: 'raise', amount: 6, stage: 'preflop', timestamp: 1 },
    { seat: 4, userId: VILLAIN, action: 'call', amount: 6, stage: 'preflop', timestamp: 2 },
    { seat: 6, userId: THIRD, action: 'call', amount: 6, stage: 'preflop', timestamp: 3 },
    { seat: 1, userId: HERO, action: 'check', amount: 0, stage: 'river', timestamp: 4 },
    { seat: 4, userId: VILLAIN, action: 'check', amount: 0, stage: 'river', timestamp: 5 },
    { seat: 6, userId: THIRD, action: 'check', amount: 0, stage: 'river', timestamp: 6 },
  ],
  winners: [{ userId: HERO, amount: 18, potIndex: 0, hand: { name: 'Pair' } }],
  winners_by_board: [],
  game_variant: 'nlh',
  small_blind: 1,
  big_blind: 2,
  rake_amount: 0,
  bbj_amount: 0,
  button_seat: 1,
  hole_cards: {
    [HERO]: [
      { rank: 'A', suit: 'spades' },
      { rank: 'Q', suit: 'spades' },
    ],
    [VILLAIN]: [
      { rank: 'K', suit: 'clubs' },
      { rank: 'J', suit: 'clubs' },
    ],
    [THIRD]: [
      { rank: '7', suit: 'hearts' },
      { rank: '8', suit: 'diamonds' },
    ],
  },
  showdown: [
    { user_id: HERO, reveal_order: 1, mucked: false, hand_name: 'Pair' },
    { user_id: VILLAIN, reveal_order: 2, mucked: false, hand_name: 'Pair' },
    { user_id: THIRD, reveal_order: 3, mucked: false, hand_name: 'Pair' },
  ],
  pots: [{ amount: 18 }],
  bomb_pot: null,
  kill_pot: null,
});

export const profileRows = () => [
  { id: HERO, alias: 'HeroAlias', username: 'HeroAlias', avatar_url: AVATAR_URLS[0] },
  { id: VILLAIN, alias: 'VillainAlias', username: 'VillainAlias', avatar_url: AVATAR_URLS[1] },
  { id: THIRD, alias: 'ThirdAlias', username: 'ThirdAlias', avatar_url: AVATAR_URLS[2] },
];

export type TablesRead = { data: unknown; error: unknown };

export const tableRow = (isAnonymous: boolean) => ({
  id: TABLE_ID,
  name: 'Midway 1/2',
  max_players: 6,
  is_anonymous: isAnonymous,
  arena: { asset: 'chips' },
});

/**
 * A Supabase stand-in that answers by relation. Any chain of filters resolves
 * to the relation's canned answer, awaited directly or through maybeSingle.
 */
export function supabaseAnswering(reads: {
  hand: () => unknown;
  tables: () => TablesRead;
  selects?: Record<string, string[]>;
}) {
  const answerFor = (relation: string): { data: unknown; error: unknown } => {
    if (relation === 'hand_history_for_viewer') return { data: [reads.hand()], error: null };
    if (relation === 'profiles') return { data: profileRows(), error: null };
    if (relation === 'tables') return reads.tables();
    return { data: [], error: null };
  };
  const chain = (relation: string): unknown => {
    const proxy: unknown = new Proxy(
      {},
      {
        get: (_t, prop) => {
          if (prop === 'then')
            return (resolve: (v: unknown) => void) => resolve(answerFor(relation));
          if (prop === 'maybeSingle')
            return () => {
              const answer = answerFor(relation);
              const first = Array.isArray(answer.data) ? (answer.data[0] ?? null) : answer.data;
              return Promise.resolve({ data: first, error: answer.error });
            };
          if (prop === 'select')
            return (columns: string) => {
              if (reads.selects) (reads.selects[relation] ||= []).push(String(columns));
              return proxy;
            };
          return () => proxy;
        },
      }
    );
    return proxy;
  };
  return {
    from: (relation: string) => chain(relation),
    rpc: () => chain('rpc'),
  };
}
