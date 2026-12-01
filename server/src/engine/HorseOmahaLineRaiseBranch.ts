/**
 * omahaFlopTurnBluffIsLinePriced L4 (PLO-OWNER lead-12 lane line2, 2026-12-01; default OFF with the option).
 *
 * THE RAISE OF A LINE-PRICED BET. The line price (HorseOmahaV38PeopleFold.ts THE LINE) priced every heads-up flop or
 * turn bet as a fold or a call; people's answers to those first wagers also RAISE (HorseOmahaV38PeopleFoldTables.json
 * raise counts: e.g. PLO4 turn, single-raised pot, the bettor's line, under 40% pot: 18 raises of 173 answers), and a
 * raise of a hand that is behind ends the line, it does not keep a call's later value. Each bet size s gets the third
 * branch of the engine's existing form (HorseEvEngine raiseBranch, as omahaFlopBetPricesTheRaise /
 * omahaCbetRaiseIsPriced price the flop c-bet):
 *     EV(bet s) = f P + (cont - rho) EV_band + rho max(-s, EV_facing_raise)
 *  - rho: PEOPLE's measured raise share of the answers in the cell the line price reads
 *    (HorseOmahaV38PeopleFold.omahaV38PeopleRaiseShare: game | street | his line | pot type | size, shrunk by k);
 *  - his raising range: the strongest omahaCbetRaiseRangeShare(rho) of his range (the fitted width W of the c-bet
 *    raise branch); the Horse's equity against it by the engine's own identity for a range that keeps its strongest
 *    share (HorseEvEngine.continuingEquity(equity, 1 - share), the same identity the called branch uses), so the
 *    branch adds no sampling (the exact samplers cost 9-11x the decision: cost law);
 *  - the Horse's answer: HorseOmahaPricedSites.omahaPricedSitesFlopRaiseAnswer (the pot raise or all in; the better of
 *    the call and the fold; the one fitted realization owner; the engine's marginal rake).
 * An all-in bet is not raised. Pure apart from the samplers' caches; a failure returns null (the bet keeps two
 * branches). No size, hand-class or identity rule.
 */
import type { EvRaiseBranch } from './HorseEvEngine.js';
import { continuingEquity } from './HorseEvEngine.js';
import { omahaCbetRaiseRangeShare } from './HorseOmahaCbetRaisePriced.js';
import {
  omahaPricedSitesFlopRaiseAnswer,
  omahaPricedSitesFlopRealization,
} from './HorseOmahaPricedSites.js';
import {
  omahaV38PeopleRaiseShare,
  type OmahaV38FoldLine,
  type OmahaV38FoldStreet,
  type OmahaV38PotType,
} from './HorseOmahaV38PeopleFold.js';

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export interface OmahaLineRaiseBranch {
  branch: (wager: number) => EvRaiseBranch | null;
  /** the raise share's error per unit of dEV/drho, by cell (HorseEvEngine lineGate.raiseErr) */
  err: (potFacing: number, wager: number) => Record<string, number>;
}

export function omahaLineRaiseBranchOf(
  equity: number,
  variant: string,
  street: OmahaV38FoldStreet,
  line: OmahaV38FoldLine,
  potType: OmahaV38PotType,
  pot: number,
  effective: number,
  inPosition: boolean,
  rake: number
): OmahaLineRaiseBranch | null {
  try {
    if (!fin(pot) || !(pot > 0) || !fin(effective) || !(effective > 0) || !fin(equity)) return null;
    const rk = fin(rake) ? Math.max(0, Math.min(0.5, rake)) : 0;
    return {
      branch: (w: number): EvRaiseBranch | null => {
        if (!fin(w) || !(w > 0)) return null;
        const b = Math.min(w, effective);
        const r = omahaV38PeopleRaiseShare(variant, street, line, potType, b / pot);
        if (r === null) return null;
        const equityRaise = continuingEquity(
          Math.max(0, Math.min(1, equity)),
          1 - omahaCbetRaiseRangeShare(r.rho)
        );
        if (!fin(equityRaise)) return null;
        if (b >= effective - 0.005) return { share: 0, equityRaise, evFacingRaise: -b };
        const real = omahaPricedSitesFlopRealization(inPosition, pot, b, effective);
        const answer = omahaPricedSitesFlopRaiseAnswer(pot, b, effective, equityRaise, real, rk);
        return { share: r.rho, equityRaise, evFacingRaise: answer.ev };
      },
      err: (potFacing: number, w: number): Record<string, number> => {
        const r = omahaV38PeopleRaiseShare(variant, street, line, potType, w / potFacing);
        return r && r.se > 0 ? { [r.key]: r.se } : {};
      },
    };
  } catch {
    return null;
  }
}
