import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { readClubContextParam, withClubContext } from '../../utils/clubScopedPath';
import type { Award, Pilot } from './memberRewards';

const HANDS = [
  {
    board: ['K♠', 'K♥', '4♦', '2♣', '8♥'],
    prompt: 'What Changed When The Flop Paired?',
    analysis: 'Every Remaining Player Can Use At Least The Pair Of Kings.',
  },
  {
    board: ['8♠', '9♦', 'T♣', '2♥', 'A♣'],
    prompt: 'What Can J♣ Q♥ Make On This Flop?',
    analysis: 'A Queen-High Straight Using 8, 9, T, J And Q.',
  },
  {
    board: ['Q♣', '8♦', '8♥', 'Q♠', 'Q♦'],
    prompt: 'What Is The Best Five-Card Hand On The Final Board?',
    analysis: 'A Full House, Queens Full Of Eights.',
  },
];
const noteLabels: Record<string, string> = {
  'arena-pn': 'Position And Hand Context',
  'arena-on': 'Price Of The Call And Final Pot',
  'arena-annotation': 'Board, Action And Takeaway',
  'arena-session': 'Session Observation',
  'arena-bookmark': 'Hand Reference And Street',
  'mission-worksheet': 'Board, Position, Range And Alternative Lines',
};
const skins: ReadonlySet<string> = new Set([
  'arena-cobalt',
  'arena-midnight',
  'arena-blue',
  'arena-ice',
  'arena-carbon',
  'arena-steel',
  'arena-royal',
  'arena-sapphire',
  'arena-board',
  'arena-layout',
  'cosmetic-midnightdeck',
  'cosmetic-bluesteeldeck',
]);
export function StudyTool({
  item,
  state,
  busy,
  save,
  equip,
}: {
  item: Award;
  state: Pilot;
  busy: boolean;
  save: (s: string) => void;
  equip: () => void;
}) {
  const location = useLocation();
  const clubParam = readClubContextParam(location.search);
  const [text, setText] = useState(state.notes?.[item.id] || '');
  const [index, setIndex] = useState(0),
    [cards, setCards] = useState(3),
    [reveal, setReveal] = useState(false);
  const ent = state.entitlements?.find((r) => r.item === item.id);
  const owned = Boolean(ent || state.owned?.includes(item.id));
  if (!owned) return null;
  if (noteLabels[item.id])
    return (
      <section className="mr-task">
        <label>
          {noteLabels[item.id]}
          <textarea value={text} maxLength={4000} onChange={(e) => setText(e.target.value)} />
        </label>
        <button
          disabled={busy || !text.trim() || text === (state.notes?.[item.id] || '')}
          onClick={() => save(text)}
        >
          Save Private Note
        </button>
        {state.notes?.[item.id] === text && text && <p role="status">Saved To Your Account</p>}
        <Link className="mr-link" to={withClubContext('/hand-history', clubParam)}>
          Open Hand History
        </Link>
      </section>
    );
  if (item.id === 'mission-studypack' || item.id === 'arena-pack') {
    const hand = HANDS[index],
      max = item.id === 'arena-pack' ? 1 : 3;
    return (
      <section className="mr-task">
        <h3>
          Study Hand {index + 1} Of {max}
        </h3>
        <p>{hand.board.slice(0, cards).join(' · ')}</p>
        <p>{hand.prompt}</p>
        {cards < 5 && (
          <button onClick={() => setCards((c) => c + 1)}>
            {cards === 3 ? 'Reveal Turn' : 'Reveal River'}
          </button>
        )}
        {(index !== 2 || cards === 5) && (
          <button onClick={() => setReveal((v) => !v)}>
            {reveal ? 'Hide Analysis' : 'Show Analysis'}
          </button>
        )}
        {reveal && <p>{hand.analysis}</p>}
        {max > 1 && (
          <button
            onClick={() => {
              setIndex((i) => (i + 1) % max);
              setCards(3);
              setReveal(false);
            }}
          >
            Next Hand
          </button>
        )}
      </section>
    );
  }
  if (skins.has(item.id)) {
    const now = Date.now(),
      active = state.equipped?.some(
        (e) => e.item === item.id && (!e.expiresAt || Date.parse(e.expiresAt) > now)
      );
    const expired = ent?.expiresAt
      ? Date.parse(ent.expiresAt) <= now
      : !ent?.equippedAt && ent?.activateBy
        ? Date.parse(ent.activateBy) <= now
        : false;
    return (
      <section className="mr-task">
        <button disabled={busy || expired || active} onClick={equip}>
          {active ? 'Equipped' : expired ? 'Trial Expired' : 'Equip For My View'}
        </button>
        {ent?.expiresAt && <p>Ends {new Date(ent.expiresAt).toLocaleString('en-US')}</p>}
        {(item.id === 'arena-board' || item.id === 'arena-layout') && (
          <Link className="mr-link" to={withClubContext('/hand-history', clubParam)}>
            Open Hand History
          </Link>
        )}
      </section>
    );
  }
  return null;
}
