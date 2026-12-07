/**
 * THE SMARTER HUD: TODAY AND BY POSITION (2026-12-06, wave 3 lane D).
 *
 * Two small sections of the player sheet, built from the engine's `today` and `byPosition` blocks:
 *   Today      VPIP, PFR, 3-Bet and WTSD since midnight Chicago time, in a column beside Lifetime (the same figures
 *              from the packet's own groups), with today's hands above them;
 *   By Position VPIP, PFR and 3-Bet for Early, Middle, Cutoff, Button, Small Blind and Big Blind.
 * Every seat gets the same layout from the same fields. A count the engine sends at the shared sample cap prints
 * with a plus ("200+", "500+"). Rates only: nothing here suggests an action. Either section is left out while the
 * engine has not sent it.
 */
import type {
  PlayerHudPlayerPacket,
  PlayerHudPositionId,
  PlayerHudRate,
} from '../../services/playerHud/playerHudTypes';
import { hudCount, hudRate } from '../../services/playerHud/playerHudText';
import './PlayerHud.css';
import './HudPositionToday.css';

/** the shared sample bands: a count at the cap means "at least this many" */
export const HUD_HANDS_SHOWN_CAP = 500;
export const HUD_SAMPLE_SHOWN_CAP = 200;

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

/** A count with the cap's plus. */
export function hudCappedCount(n: number | null | undefined, cap: number): string {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
  return v >= cap ? `${hudCount(cap)}+` : hudCount(v);
}

function RateCell({ rate }: { rate: PlayerHudRate | null | undefined }) {
  const pct = rate?.pct ?? null;
  return (
    <td className="hud-pt__cell">
      <span className="hud-pt__rate">
        {hudRate(pct)}
        {pct !== null && <span className="hud-pt__unit">%</span>}
      </span>
      <span className="hud-pt__n">{hudCappedCount(rate?.n ?? 0, HUD_SAMPLE_SHOWN_CAP)}</span>
    </td>
  );
}

/** The lifetime figure of a statistic, from whichever group of the packet carries it. */
function lifetimeOf(packet: PlayerHudPlayerPacket, id: string): PlayerHudRate | null {
  for (const g of packet.groups ?? [])
    for (const s of g.stats ?? []) if (s.id === id) return { pct: s.pct, n: s.n };
  return null;
}

export function HudToday({ packet }: { packet: PlayerHudPlayerPacket }) {
  const today = packet.today;
  if (!today) return null;
  return (
    <section className="hud-group hud-pt" aria-label="Today">
      <h3 className="hud-group__title">Today</h3>
      <p className="hud-pt__line">
        {hudCappedCount(today.hands, HUD_HANDS_SHOWN_CAP)} Hands Since Midnight Chicago Time
      </p>
      <table className="hud-pt__table">
        <thead>
          <tr>
            <th scope="col" />
            <th scope="col">Today</th>
            <th scope="col">Lifetime</th>
          </tr>
        </thead>
        <tbody>
          {TODAY_ROWS.map(([id, label]) => (
            <tr key={id}>
              <th scope="row">{label}</th>
              <RateCell rate={today[id]} />
              <RateCell rate={lifetimeOf(packet, id)} />
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function HudByPosition({ packet }: { packet: PlayerHudPlayerPacket }) {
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
              <RateCell rate={row.vpip} />
              <RateCell rate={row.pfr} />
              <RateCell rate={row.threeBet} />
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Both sections, in a scrolling panel of their own. Renders nothing when the engine sent neither. */
export function HudPositionToday({ packet }: { packet: PlayerHudPlayerPacket }) {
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
      <HudToday packet={packet} />
      <HudByPosition packet={packet} />
    </div>
  );
}

export default HudPositionToday;
