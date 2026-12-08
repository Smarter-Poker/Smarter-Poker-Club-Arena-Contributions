/**
 * THE SMARTER HUD: TODAY AND BY POSITION (2026-12-06, wave 3 lane D).
 *
 * Two small sections of the player sheet, built from the engine's `today` and `byPosition` blocks:
 *   Today      VPIP, PFR, 3-Bet and WTSD since midnight Chicago time, in a column beside Lifetime (the same figures
 *              from the packet's own groups), with today's hands above them;
 *   By Position VPIP, PFR and 3-Bet for Early, Middle, Cutoff, Button, Small Blind and Big Blind.
 * Every seat gets the same layout from the same fields. An opponent's count the engine sends at the shared sample
 * band prints with a plus ("200+", "500+", hudSampleBands.ts); the viewer's own numbers on My Stats (`own`) are true
 * counts and print whole, the split HudStatBoard makes. Rates only: nothing here suggests an action. Either section is left out while the
 * engine has not sent it.
 */
import type {
  PlayerHudPlayerPacket,
  PlayerHudPositionId,
  PlayerHudRate,
} from '../../services/playerHud/playerHudTypes';
import { hudCount, hudRate } from '../../services/playerHud/playerHudText';
import { hudHandsShown, hudSampleShown } from '../../services/playerHud/hudSampleBands';
import './PlayerHud.css';
import './HudPositionToday.css';

export const HUD_POSITION_NAMES: Readonly<Record<PlayerHudPositionId, string>> = Object.freeze({
  EP: 'Early',
  MP: 'Middle',
  CO: 'Cutoff',
  BTN: 'Button',
  SB: 'Small Blind',
  BB: 'Big Blind',
});

const TODAY_ROWS = [
  ['vpip', 'VPIP'],
  ['pfr', 'PFR'],
  ['threeBet', '3-Bet'],
  ['wtsd', 'WTSD'],
] as const;

function RateCell({ rate, own }: { rate: PlayerHudRate | null | undefined; own: boolean }) {
  const pct = rate?.pct ?? null;
  return (
    <td className="hud-pt__cell">
      <span className="hud-pt__rate">
        {hudRate(pct)}
        {pct !== null && <span className="hud-pt__unit">%</span>}
      </span>
      <span className="hud-pt__n">
        {own ? hudCount(rate?.n ?? 0) : hudSampleShown(rate?.n ?? 0)}
      </span>
    </td>
  );
}

/** The lifetime figure of a statistic, from whichever group of the packet carries it. */
function lifetimeOf(packet: PlayerHudPlayerPacket, id: string): PlayerHudRate | null {
  for (const g of packet.groups ?? [])
    for (const s of g.stats ?? []) if (s.id === id) return { pct: s.pct, n: s.n };
  return null;
}

interface SectionProps {
  packet: PlayerHudPlayerPacket;
  /** The viewer's own numbers (My Stats): true counts, never the opponent band. */
  own?: boolean;
}

export function HudToday({ packet, own = false }: SectionProps) {
  const today = packet.today;
  if (!today) return null;
  return (
    <section className="hud-group hud-pt" aria-label="Today">
      <h3 className="hud-group__title">Today</h3>
      <p className="hud-pt__line">
        {own ? hudCount(today.hands) : hudHandsShown(today.hands)}{' '}
        {own ? 'Hands' : 'Hands Together'} Since Midnight Chicago Time
      </p>
      <table className="hud-pt__table">
        <thead>
          <tr>
            <th scope="col" />
            <th scope="col">Today</th>
            <th scope="col">{own ? 'Lifetime' : 'All Hands Together'}</th>
          </tr>
        </thead>
        <tbody>
          {TODAY_ROWS.map(([id, label]) => (
            <tr key={id}>
              <th scope="row">{label}</th>
              <RateCell rate={today[id]} own={own} />
              <RateCell rate={lifetimeOf(packet, id)} own={own} />
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function HudByPosition({ packet, own = false }: SectionProps) {
  const rows = packet.byPosition;
  if (!rows || rows.length === 0) return null;
  return (
    <section className="hud-group hud-pt" aria-label="By Position">
      <h3 className="hud-group__title">By Position</h3>
      <table className="hud-pt__table">
        <thead>
          <tr>
            <th scope="col" />
            <th scope="col">VPIP</th>
            <th scope="col">PFR</th>
            <th scope="col">3-Bet</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row">{HUD_POSITION_NAMES[row.id] ?? row.id}</th>
              <RateCell rate={row.vpip} own={own} />
              <RateCell rate={row.pfr} own={own} />
              <RateCell rate={row.threeBet} own={own} />
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Both sections, in a scrolling panel of their own. Renders nothing when the engine sent neither. */
export function HudPositionToday({ packet, own = false }: SectionProps) {
  if (!packet.today && !(packet.byPosition && packet.byPosition.length > 0))
    return (
      <div className="hud-sheet__scroll">
        <p className="hud-board__empty" role="status">
          No Numbers Yet
        </p>
      </div>
    );
  return (
    <div className="hud-sheet__scroll hud-pt__panel">
      <HudToday packet={packet} own={own} />
      <HudByPosition packet={packet} own={own} />
    </div>
  );
}

export default HudPositionToday;
