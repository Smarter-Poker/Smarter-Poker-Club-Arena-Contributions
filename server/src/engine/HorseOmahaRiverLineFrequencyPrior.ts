/**
 * THE BETTOR'S OWN RIVER BET FREQUENCY AFTER A CHECKED TURN (omahaRiverCheckedTurnBetReadsHisLineFrequency; PLO-OWNER
 * lead-11 lane LINEREC 2026-11-29). Pure arithmetic: no telemetry, no memory of its own (the caller passes his
 * public record), no draw.
 *
 * WHY. The largest heads-up river over-fold left is the river after a CHECKED TURN in single-raised and limped pots
 * (Horses fold ~80% where a pure bluff needs 42-44%). Against the average person those folds are right: people bet
 * that river 29% of the time, mostly for value. The bettor who profits is the one who bets it FAR more often than
 * people. His only public evidence is his own frequency on THAT line; the record #12305 reads
 * (omahaRiverBetPriorReadsHisFrequency) pools every river line and cannot tell him from an average person.
 *
 * THE RECORD. OPPONENT-HUD's lifetime raw counter r.probe: his first action on the river with no wager yet on it
 * AND no wager on the turn, and whether he made the first wager (players and pot types pooled; public actions only;
 * HorseMind.omahaCheckedLineRecordOf). People's rate on that counter is f0P (2,804 opportunities, 41 people,
 * Oct 27 - Nov 29; production lifetime profiles 0.256 / 0.266 PLO4 / PLO5), the spread between people k pseudo-
 * opportunities (method of moments).
 *
 * THE PRICE, IN ORDER OF EVIDENCE.
 *  1. His record, shrunk to people by k, and its LOWER bound at two standard errors: the option acts only where his
 *     record differs from people by the measured error (an average-frequency person is never touched).
 *  2. That lower bound mapped to the heads-up line by odds ratio against people's heads-up single-raised + limped
 *     line rate f0.
 *  3. The non-value share his frequency allows, value FIRST: people who bet this line more often do NOT show
 *     measurably more bluffs (shown bets, slope 0.18 +/- 0.39 in the record's unit across the people range), so
 *     his extra frequency is read as value until every value hand he can hold bets (h, measured on people's shown
 *     bets and checks of the line, taken at its upper two-standard-error bound); only frequency beyond what any
 *     holding can supply is non-value: q = 1 - min(h, v0 + f - f0) / f. This is the reading most favourable to
 *     his value, so the conservative one for a call.
 *  4. q against people's q0 = 1 - v0 / f0 as an odds ratio on the price's people share in the record's unit: the
 *     prior mean of his shown-bet record (#12116's step 1), exactly where #12305 puts its share. His shown bets
 *     still dominate as they grow. Not above people's: null (no change). The caller uses it fold -> call only.
 * WHERE. PLO4 / PLO5 cash, heads-up river, a BET (never a raise), single-raised and limped pots, the turn checked
 * through. People-only measurement; his record is his own public actions; no identity input; no hole card.
 */
import { omahaPeoplePriorFlopPotOf } from './HorseOmahaPeoplePriorHidden.js';

/** People's rate on the pooled record (r.probe): 741 first wagers in 2,804 opportunities, PLO4 + PLO5. */
export const OMAHA_RIVER_LINE_RECORD_PEOPLE_RATE = 0.264;
/** Pseudo-opportunities at people's rate behind his record (method of moments, 24 people with >= 10: 22.6). */
export const OMAHA_RIVER_LINE_PRIOR_OPPS = 23;
/** People's heads-up single-raised + limped rate on the line (333 of 1,146). */
export const OMAHA_RIVER_LINE_HU_RATE = 0.291;
/** People's value-bet rate per opportunity on the line (value = beats >= 80% of holdings; 0.439 of shown bets). */
export const OMAHA_RIVER_LINE_VALUE_BET_RATE = 0.128;
/** People's share of opportunities holding value (shown bets and checks of the line: 0.170) and its standard error. */
export const OMAHA_RIVER_LINE_VALUE_HELD = 0.17;
export const OMAHA_RIVER_LINE_VALUE_HELD_SE = 0.019;
/** Standard errors behind each bound (his record's lower bound, the held value's upper bound). */
export const OMAHA_RIVER_LINE_ERROR_Z = 2;

type Hist = Parameters<typeof omahaPeoplePriorFlopPotOf>[0];

const odds = (p: number): number => p / (1 - p);
const prob = (o: number): number => o / (1 + o);

/** True for a PLO4 / PLO5 river bet (not a raise) in a single-raised or limped pot whose turn checked through. */
export function omahaRiverLineSpotOf(
  variant: string,
  street: string,
  isRaise: boolean,
  history: Hist
): boolean {
  const game = String(variant ?? '').toLowerCase();
  if ((game !== 'plo4' && game !== 'plo5') || street !== 'river' || isRaise) return false;
  const pot = omahaPeoplePriorFlopPotOf(history);
  if (pot !== 'single' && pot !== 'limped') return false;
  for (const a of history ?? []) {
    if (String(a?.stage) !== 'turn') continue;
    if (
      (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') &&
      Number.isFinite(a.amount) &&
      (a.amount as number) > 0
    )
      return false;
  }
  return true;
}

/** The non-value share his line record allows, as the prior mean of his shown record in the record's unit (pNT =
 *  people's share in that unit for the price's cell); null with no usable record, where his record does not differ
 *  from people's by the measured error, or where the share it allows is not above people's. */
export function omahaRiverLinePrior(
  record: { bets: number; opps: number } | null | undefined,
  peopleNonValue: number | null
): { rate: number; lower: number; line: number; q: number; q0: number; nonValue: number } | null {
  if (!record || peopleNonValue === null) return null;
  const opps = Number(record.opps);
  const bets = Number(record.bets);
  if (!Number.isFinite(opps) || !Number.isFinite(bets) || !(opps > 0) || bets < 0 || bets > opps)
    return null;
  if (!(peopleNonValue > 0) || !(peopleNonValue < 1)) return null;
  const fP = OMAHA_RIVER_LINE_RECORD_PEOPLE_RATE;
  const K = OMAHA_RIVER_LINE_PRIOR_OPPS;
  const rate = (bets + K * fP) / (opps + K);
  const lower = rate - OMAHA_RIVER_LINE_ERROR_Z * Math.sqrt((rate * (1 - rate)) / (opps + K));
  if (!(lower > fP)) return null;
  const f0 = OMAHA_RIVER_LINE_HU_RATE;
  const v0 = OMAHA_RIVER_LINE_VALUE_BET_RATE;
  const line = prob((odds(f0) * odds(lower)) / odds(fP));
  const held =
    OMAHA_RIVER_LINE_VALUE_HELD + OMAHA_RIVER_LINE_ERROR_Z * OMAHA_RIVER_LINE_VALUE_HELD_SE;
  // value first: his extra frequency is value until every value hand he can hold bets
  const q = 1 - Math.min(held, v0 + (line - f0)) / line;
  const q0 = 1 - v0 / f0;
  if (!(q > q0)) return null;
  const nonValue = prob((odds(peopleNonValue) * odds(q)) / odds(q0));
  return { rate, lower, line, q, q0, nonValue };
}
