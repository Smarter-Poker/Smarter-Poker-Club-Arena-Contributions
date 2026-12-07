import { build } from 'esbuild';

export async function lobbyGameSectionsFixture() {
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import LobbyGameSections from './src/components/lobby/LobbyGameSections';
        import LobbyFilterLabel from './src/components/lobby/LobbyFilterLabel';
        import {GAME_STATUS_MENU_LABEL, allStatusesLabel, gameTypeTabLabel, tabsInSection} from './src/components/lobby/gameTypeTabs';
        import {
          IconFavoriteStar,
          IconFilterSliders,
          LobbyMenu,
          sortKeyShortLabel,
        } from './src/components/lobby/LobbyBrowseControls';

        function Fixture() {
          const [selected, setSelected] = React.useState<'cash' | 'tournaments' | null>(null);
          const [activeTab, setActiveTab] = React.useState(gameTypeTabLabel('ALL'));
          const [status, setStatus] = React.useState('ALL');
          const [favoritesOnly, setFavoritesOnly] = React.useState(false);
          const [sortKey, setSortKey] = React.useState('stakes_high');
          const showsCash = selected !== 'tournaments';
          const defaultStatusLabel = allStatusesLabel(showsCash ? 'cash' : 'tournaments');
          // The lobby's own tab list (incident 838c2142), never a typed copy.
          const tabs = tabsInSection(showsCash ? 'cash' : 'tournaments').map(gameTypeTabLabel);
          const statuses = showsCash
            ? [
                { key: 'ALL', label: allStatusesLabel('cash') },
                { key: 'RUNNING', label: 'Running' },
              ]
            : [
                { key: 'ALL', label: allStatusesLabel('tournaments') },
                { key: 'REGISTERING', label: 'Registering' },
                { key: 'LATE_REG', label: 'Late Reg' },
                { key: 'RUNNING', label: 'Running' },
              ];
          const sortOptions = showsCash
            ? [
                { key: 'stakes_high', label: 'Stakes: High To Low' },
                { key: 'stakes_low', label: 'Stakes: Low To High' },
                { key: 'players', label: 'Most Players' },
              ]
            : [
                { key: 'starting_soon', label: 'Starting Time' },
                { key: 'stakes_high', label: 'Buy-In: High To Low' },
                { key: 'players', label: 'Most Players' },
              ];
          return (
            <div className="club-home club-home--unified-mobile">
              <section className="club-lobby-machine" aria-label="Game Lobby">
                <div className="club-lobby-command-top">
                  <div className="club-lobby-command-top__controls">
                    <section className="lobby-controls" data-layout="streamlined" aria-label="Browse Games">
                      <div className="lobby-controls__heading">
                        <strong className="lobby-controls__title">Find Your Game</strong>
                      </div>
                      <LobbyGameSections
                        selected={selected}
                        onToggle={(section) => {
                          if (selected === section) return;
                          setSelected(section);
                          setStatus('ALL');
                          setActiveTab(gameTypeTabLabel(section === 'cash' ? 'ALL' : 'MTT'));
                          setSortKey(section === 'cash' ? 'stakes_high' : 'starting_soon');
                        }}
                      />
                      {selected && (
                        <div id="lobby-game-section-controls">
                          <div className="game-bar">
                            <div className="game-bar__types" role="tablist" aria-label="Game Type">
                              {tabs.map((tab) => (
                                <button
                                  key={tab}
                                  type="button"
                                  role="tab"
                                  aria-selected={activeTab === tab}
                                  className={\`game-bar__type \${activeTab === tab ? 'is-active' : ''}\`}
                                  onClick={() => setActiveTab(tab)}
                                >
                                  <span className="game-bar__type-label">{tab}</span>
                                </button>
                              ))}
                            </div>
                          </div>
                          <div className="lobby-refinements">
                            <div className="quickprefs">
                              <div className="quickprefs__row quickprefs__row--status" aria-label={GAME_STATUS_MENU_LABEL}>
                                <LobbyMenu
                                  ariaLabel={GAME_STATUS_MENU_LABEL}
                                  triggerClassName="lobby-status-menu__trigger"
                                  closeOnSelect={showsCash}
                                  active={status !== 'ALL'}
                                  label={
                                    statuses.find((s) => s.key === status)?.label ?? defaultStatusLabel
                                  }
                                >
                                  {statuses.map((s) => (
                                    <button
                                      key={s.key}
                                      type="button"
                                      className={\`quickprefs__chip \${status === s.key ? 'is-on' : ''}\`}
                                      aria-pressed={status === s.key}
                                      onClick={() => setStatus(s.key)}
                                    >
                                      <LobbyFilterLabel>{s.label}</LobbyFilterLabel>
                                    </button>
                                  ))}
                                </LobbyMenu>
                                <button
                                  type="button"
                                  className="lobby-controls__favorites"
                                  aria-pressed={favoritesOnly}
                                  onClick={() => setFavoritesOnly((v) => !v)}
                                >
                                  <IconFavoriteStar filled={favoritesOnly} />
                                  <LobbyFilterLabel>Favorites</LobbyFilterLabel>
                                </button>
                                <button
                                  type="button"
                                  className="game-bar__filter-btn"
                                  aria-label="Filters And Sort"
                                >
                                  <IconFilterSliders />
                                  <LobbyFilterLabel>Filters</LobbyFilterLabel>
                                </button>
                              </div>
                            </div>
                          </div>
                          <div className="lobby-sortline">
                            <strong className="lobby-sortline__title">
                              {showsCash ? 'Cash Games' : 'Tournaments'}
                            </strong>
                            {showsCash &&
                              ['Active Now', 'All Games', 'Quick Seat'].map((label) => (
                                <button
                                  key={label}
                                  type="button"
                                  className={\`quickprefs__chip \${label === 'Active Now' ? '' : 'is-on'}\`}
                                >
                                  <LobbyFilterLabel>{label}</LobbyFilterLabel>
                                </button>
                              ))}
                            <span className="lobby-sortline__rule" aria-hidden="true" />
                            <LobbyMenu
                              ariaLabel="Sort Games"
                              triggerClassName="lobby-sortline__trigger"
                              align="end"
                              closeOnSelect
                              label={
                                <>
                                  <span className="lobby-sortline__prefix">Sort:</span>{' '}
                                  <span className="lobby-sortline__value">
                                    {sortKeyShortLabel(sortKey, showsCash)}
                                  </span>
                                </>
                              }
                            >
                              {sortOptions.map((opt) => (
                                <button
                                  key={opt.key}
                                  type="button"
                                  className={\`quickprefs__chip \${sortKey === opt.key ? 'is-on' : ''}\`}
                                  aria-pressed={sortKey === opt.key}
                                  onClick={() => setSortKey(opt.key)}
                                >
                                  <span className="lobby-menu__item-label">{opt.label}</span>
                                </button>
                              ))}
                            </LobbyMenu>
                          </div>
                        </div>
                      )}
                    </section>
                  </div>
                </div>
                <div
                  className="club-home__games club-home__games--v2"
                  style={{ position: 'relative', zIndex: 1, padding: '8px' }}
                >
                  <div
                    className="probe-game-card"
                    style={{
                      height: '120px',
                      borderRadius: '10px',
                      border: '2px solid #596573',
                      background: 'linear-gradient(180deg, #1b222b 0%, #0a0e13 100%)',
                      padding: '12px',
                      color: '#e4e7ec',
                    }}
                  >
                    {showsCash ? 'NLH 1/2 · 100 - 400 Buy-In · 3 Tables' : 'Nightly 20K · 20,000 Guarantee · Registering'}
                  </div>
                </div>
              </section>
            </div>
          );
        }
        createRoot(document.getElementById('root')!).render(<Fixture />);
      `,
    },
    // The test loads these exact sheets in cascade order itself.
    plugins: [
      {
        name: 'styles-loaded-by-fixture',
        setup(b) {
          b.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' }));
        },
      },
    ],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
  });
  return result.outputFiles[0].text;
}
