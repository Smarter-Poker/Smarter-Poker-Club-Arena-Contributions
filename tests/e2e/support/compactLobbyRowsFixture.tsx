import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import LobbyTable from '../../../src/components/lobby/LobbyTable';
import { cashEntry } from '../../../src/components/lobby/lobbyEntries';

const floorRules = { big_blind_ante_enabled: true, nit_game: true, maintain_percent_min: 50 };
const games = [
  { id: 'classic', template: 'classic', variant: 'plo6', rules: floorRules },
  { id: 'plain-classic', template: 'classic', variant: 'plo4' },
  { id: 'action', template: 'action', variant: 'plo6' },
  { id: 'madness', template: 'madness', variant: 'plo4', smallBlind: 0.25, bigBlind: 0.5 },
  // Ordinary Madness is stored as a Classic cluster with a floor, ante and bomb pots.
  {
    id: 'straight-madness',
    template: 'classic',
    variant: 'plo5',
    rules: { ...floorRules, maintain_percent_min: 40, bomb_pot_enabled: true },
  },
];
const entries = games.map((game, index) =>
  cashEntry({
    id: `fixture-${game.id}`,
    name: game.template,
    game_variant: game.variant,
    small_blind: game.smallBlind ?? 1,
    big_blind: game.bigBlind ?? 2,
    min_buy_in: 80,
    max_buy_in: 400,
    current_players: 6 - index,
    max_players: 6,
    status: 'active',
    cluster_id: `cluster-${game.id}`,
    cluster_template: game.template,
    cluster_players: 12 - index,
    cluster_tables: 2,
    ...game.rules,
  })
);
createRoot(document.getElementById('root')!).render(
  <MemoryRouter>
    <main className="club-home">
      <div className="club-lobby-machine">
        <LobbyTable
          entries={entries}
          category="OMAHA"
          selectedId={null}
          onSelect={() => {
            document.body.dataset.selected = 'true';
          }}
          onActivate={() => {}}
          ctx={{
            waitlistedIds: new Set(['fixture-classic']),
            seatedIds: new Set(['fixture-straight-madness']),
            notedSeatColours: (entry) => (entry.id === 'fixture-classic' ? ['green', 'blue'] : []),
            taggedSeatHere: (entry) => entry.id === 'fixture-classic',
            registeredIds: new Set(),
            favoriteIds: new Set(),
          }}
        />
      </div>
    </main>
  </MemoryRouter>
);
