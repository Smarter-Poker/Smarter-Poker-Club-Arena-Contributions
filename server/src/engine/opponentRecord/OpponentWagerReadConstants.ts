/**
 * AGGREAD v2 people constants (opponentWagerFrequencyPricesTheCall): fitted on PEOPLE ONLY, cash, Nov 4-20 2026
 * (before every grade window) by l14-aggread/v2/src/fit2.mts from the production HUD extraction with the one-record
 * sections on; checked in as OpponentWagerReadConstants.json (the version names the fit).
 */
import type { WagerReadConstants } from './OpponentWagerRead.js';
import fitted from './OpponentWagerReadConstants.json' with { type: 'json' };

export const OWF2_CONSTANTS: WagerReadConstants = fitted as unknown as WagerReadConstants;
