/**
 * Screenshot harness for the Leaks section of Player Stats (Smarter HUD study lane, 2026-12-03).
 * Not imported by the app and not part of the bundle: Vite serves it only from the dev server.
 *
 *   ?state=leaks | help | thin | clear | tournament
 *
 * It mounts the real section view inside a `.stats-page.arena-workspace` root with the stylesheets the
 * Player Stats route loads, fed by fixture packets through the real detector. See README.md.
 */
import { createRoot } from 'react-dom/client';
import '../../../src/styles/club-engine.css';
import '../../../src/styles/animations.css';
import '../../../src/styles/metallic-popups.css';
import '../../../src/styles/reducedMotion.css';
import '../../../src/components/lobby/ArenaWorkspace.css';
import '../../../src/pages/PlayerStatsPage.css';
import { LeaksSectionView } from '../../../src/components/stats/leaks/LeaksSection';
import { detectLeaks } from '../../../src/services/playerHud/leaks/detectLeaks';
import type {
  PlayerHudPlayerPacket,
  PlayerHudStat,
  PlayerHudTone,
} from '../../../src/services/playerHud/playerHudTypes';

const stat = (
  id: string,
  pct: number,
  n: number,
  tone: PlayerHudTone | null = null
): PlayerHudStat => ({ id, label: id, pct, n, tone, trend: null });

const packet = (
  hands: number,
  format: PlayerHudPlayerPacket['format'],
  stats: PlayerHudStat[]
): PlayerHudPlayerPacket => ({
  v: 1,
  userId: 'fixture',
  family: 'nlh',
  format,
  access: 'locked',
  hands,
  confidence: hands >= 300 ? 3 : 1,
  groups: [{ id: 'fixture', label: 'Fixture', stats }],
});

const FIXTURES: Record<string, PlayerHudPlayerPacket> = {
  leaks: packet(12480, 'cash', [
    stat('vpip', 41.2, 12480),
    stat('pfr', 9.8, 12480),
    stat('threeBet', 2.1, 5104),
    stat('foldToThreeBet', 78.4, 264),
    stat('foldToCbetFlop', 66.0, 1120),
    stat('wtsd', 38.3, 4410),
  ]),
  tournament: packet(3260, 'tournament', [
    stat('vpip', 22.0, 3260),
    stat('pfr', 16.5, 3260),
    stat('wtsd', 17.5, 940),
    stat('shove', 11.3, 212, 'low'),
  ]),
  thin: packet(120, 'cash', [stat('vpip', 60, 120)]),
  clear: packet(2040, 'cash', [stat('vpip', 24.5, 2040), stat('pfr', 19.1, 2040)]),
};

const params = new URLSearchParams(window.location.search);
const state = params.get('state') ?? 'leaks';
const report = detectLeaks(FIXTURES[state === 'help' ? 'leaks' : state] ?? FIXTURES.leaks);

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="stats-page arena-workspace" data-card={`leaks-${state}`}>
    <LeaksSectionView report={report} onTrain={() => {}} />
  </div>
);

if (state === 'help') {
  window.setTimeout(() => {
    document.querySelector<HTMLButtonElement>('.stats-leaks__help')?.click();
  }, 300);
}
