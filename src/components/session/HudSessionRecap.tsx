/**
 * THE SMARTER HUD SESSION RECAP: a short block on the Session Complete card (lane 3, 2026-12-05).
 *
 * Shown only when src/services/playerHud/hudSessionRecap.ts holds a record for this viewer at the table
 * he just left, which exists only if the engine answered him with HUD access ('vip' or 'trial') and the
 * plates were showing for at least one hand. Everyone else gets nothing: no block, no offer.
 *
 * It says two counts, both the same for every seat: how many opponents the HUD tracked and how many hands
 * he played with it on. A viewer on the free trial also sees how many trial hands are left and the VIP
 * offer, which sends him to the one VIP purchase flow every upgrade prompt uses
 * (VIP_MEMBERSHIP_PURCHASE_PATH). The first-month price line is the server's own answer
 * (useVipIntroEligibility); no answer, no price. Copy is Title Case with no em dashes.
 *
 * The host (SessionSummaryHost) reads the record when the card opens and ends it when the card closes,
 * so switching between the short and the full card shows the same numbers.
 */
import type { HudSessionRecap as Recap } from '../../services/playerHud/hudSessionRecap';
import { useVipIntroEligibility } from '../../hooks/useVipIntroEligibility';
import './HudSessionRecap.css';

export interface HudSessionRecapProps {
  /** The record the host read when the card opened; null renders nothing. */
  recap: Recap | null;
  /** Close the card and go to the VIP purchase flow. */
  onGoVip: () => void;
}

export function HudSessionRecap({ recap, onGoVip }: HudSessionRecapProps) {
  const onTrial = recap?.access === 'trial';
  const vipIntro = useVipIntroEligibility(onTrial);
  if (!recap) return null;
  const handsLeft = recap.trialHandsLeft;
  return (
    <section className="hud-recap" aria-label="Smarter HUD This Session">
      <h3 className="hud-recap__title">Smarter HUD This Session</h3>
      <dl className="hud-recap__stats">
        <div>
          <dt>Opponents Tracked</dt>
          <dd>{recap.opponentsTracked.toLocaleString('en-US')}</dd>
        </div>
        <div>
          <dt>Hands With HUD</dt>
          <dd>{recap.handsWithHud.toLocaleString('en-US')}</dd>
        </div>
        {onTrial && handsLeft !== null ? (
          <div>
            <dt>Free Trial Hands Left</dt>
            <dd>{handsLeft.toLocaleString('en-US')}</dd>
          </div>
        ) : null}
      </dl>
      {onTrial ? (
        <div className="hud-recap__offer">
          <p className="hud-recap__pitch">
            {handsLeft === 0
              ? 'Your Free HUD Trial Is Complete. Keep The Smarter HUD With VIP.'
              : 'Keep The Smarter HUD After Your Trial With VIP.'}
          </p>
          {vipIntro.priceLine ? <p className="hud-recap__price">{vipIntro.priceLine}</p> : null}
          {vipIntro.reasonLine ? <p className="hud-recap__price">{vipIntro.reasonLine}</p> : null}
          <button type="button" className="hud-recap__cta" onClick={onGoVip}>
            Go VIP
          </button>
        </div>
      ) : null}
    </section>
  );
}

export default HudSessionRecap;
