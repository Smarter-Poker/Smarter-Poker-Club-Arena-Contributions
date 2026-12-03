/**
 * Hand review: the real HandDetailModal (Previous Hand), whose Hand Summary
 * tab prints the showdown rows and whose Hand Detail tab is the real
 * HandDetailView (action rows and showdown rows).
 */
import { HandDetailModal } from '../../../../src/components/table/HandDetailModal';
import { adaptServiceHandToPanel } from '../../../../src/lib/handHistoryAdapter';
import { LONG_NAME, SHORT_NAME, idFor, type FamilyProps } from './shared';

const HERO = 'hero';

export default function HandFamily({ noted }: FamilyProps) {
  const long = idFor(noted, 1);
  const short = idFor(noted, 2);
  const hand = adaptServiceHandToPanel(
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
      serial_number: '7',
      table_id: '44444444-4444-4444-8444-444444444444',
      table_name: 'Midway 1/2',
      played_at: '2026-11-27T10:00:00.000Z',
      hand_number: 7,
      total_hands: 0,
      main_pot: 180,
      side_pots: [],
      community_cards: ['Ah', 'Kd', '7c', '2s', '9h'],
      players: [
        {
          seat: 1,
          user_id: HERO,
          username: 'HeroPlayer',
          avatar_url: null,
          position: 'BTN',
          hole_cards: [
            { rank: 'A', suit: 'spades' },
            { rank: 'Q', suit: 'spades' },
          ],
          result: 120,
          is_winner: true,
          showdown_reveal: { reveal_order: 1, mucked: false, hand_name: 'Pair' },
        },
        {
          seat: 2,
          user_id: long,
          username: LONG_NAME,
          avatar_url: null,
          position: 'SB',
          hole_cards: [
            { rank: 'K', suit: 'clubs' },
            { rank: 'J', suit: 'clubs' },
          ],
          result: -60,
          is_winner: false,
          showdown_reveal: { reveal_order: 2, mucked: false, hand_name: 'Pair' },
        },
        {
          seat: 3,
          user_id: short,
          username: SHORT_NAME,
          avatar_url: null,
          position: 'BB',
          hole_cards: [
            { rank: '7', suit: 'hearts' },
            { rank: '7', suit: 'diamonds' },
          ],
          result: -60,
          is_winner: false,
          showdown_reveal: { reveal_order: 3, mucked: false, hand_name: 'Set' },
        },
      ],
      actions: [
        { player_id: long, action: 'call', amount: 60, street: 'preflop', timestamp: 2 },
        { player_id: short, action: 'call', amount: 60, street: 'preflop', timestamp: 3 },
      ],
      winners: [{ user_id: HERO, amount: 180, pot_index: 0, hand_name: 'Pair' }],
      winners_by_board: [],
      rake: 0,
      bbj_fee: 0,
      game_type: 'NLH',
      stakes: '1/2',
    } as unknown as Parameters<typeof adaptServiceHandToPanel>[0],
    HERO
  );
  return <HandDetailModal isOpen onClose={() => {}} hands={[hand]} heroId={HERO} />;
}
