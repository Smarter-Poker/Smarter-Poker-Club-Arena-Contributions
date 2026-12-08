/**
 * Complaint law: QQ in the big blind 4-bets a 3-bet and folds to the deeper opener’s jam
 *
 * The complaint, as it was made: "The horse 4-bet QQ and then folded it to the jam (Phase 3 audit, hand d4ec1ccd, 2026-11-02)"
 *
 * Hand d4ec1ccd-bae9-47c7-9abc-b09ae2492667 (cash nlh), extracted read-only with
 * `horse-release-verify.py sql complaint-extract` and anonymised to seat
 * numbers by `horse-complaint-replay.ts --emit-law`. The fixture holds every
 * recorded action and the public table snapshot the engine recorded at every
 * horse decision. Today's brain is replayed EXACTLY at the real nodes for the
 * live hybrid profile of the format and every base style, over the fixture's
 * seeds, with opponent memory off so the replay is deterministic.
 *
 * The law: no profile takes the forbidden path (raise at decision 9, then fold at decision 12) at any seed.
 * When the fixture names a control (the decide() options that switch the
 * governing rule off), the same replay must take the path again, so the law
 * is not vacuous.
 *
 * Generated from scripts/horse-measure/templates/horse-complaint.law.test.ts.tmpl.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HorseMind } from '../HorseMind.js';
import { pinnedRawSeeds } from '../harnessStreamSeed.js';
import {
  complaintPathHits,
  recordedPathMatches,
  type ComplaintFixture,
} from '../HorseComplaintReplay.js';
import FIXTURE from './qq-big-blind-four-bet-then-fold-to-the-deeper-opener.fixture.json';

// MECHANISM TEST (2026-12-08): this file pins how the option decides WHEN IT ACTS. Since the per-mode re-grade of
// 2026-12-08 the production table (HorseOptionModeEvidence.ts) refuses the option in the modes whose evidence is not
// met, so here every mode is read as MET. That the production table is obeyed is pinned by
// anOptionActsOnlyInAModeItsEvidenceIsMetFor.law.test.ts and aPremiumFourBetOneSizeStaysInItsGradedScope.law.test.ts.
vi.mock('../HorseOptionModeEvidence.js', async (original) => ({
  ...(await original<typeof import('../HorseOptionModeEvidence.js')>()),
  horseOptionActsInMode: () => true,
}));

const FX = FIXTURE as unknown as ComplaintFixture;

describe('complaint law: QQ in the big blind 4-bets a 3-bet and folds to the deeper opener’s jam', () => {
  afterEach(() => HorseMind.reset());

  it('the fixture is the recorded hand, and the recorded hand took the forbidden path', () => {
    expect(FX.handId).toBe('d4ec1ccd-bae9-47c7-9abc-b09ae2492667');
    expect(recordedPathMatches(FX)).toBe(true);
  });

  // FIND15 (lead-15, 2026-12-05; docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, holdemPremiumFourBetIsOneSize). This law
  // passed only while the replay seeded the stream raw: the first draw is the preflop strength jitter, ~0 there, so QQ
  // never reached the 4-bet bar. On the node-mixed stream the balanced style 4-bets at decision 9 in 26 of 200 streams
  // (strength jitter x the 4-bet size draw decide 4-bet or flat; rule 4a priced the drawn size) and the unchained
  // replay of decision 12, which holds the recorded 2.3x 4-bet, folds. With the option the 4-bet is priced and made at
  // the one rule-2 size: at this node that size cannot call the deeper opener's jam, so every profile flats, at every
  // seed. The finding list that #12701 recorded is empty.
  const STILL_TAKEN_ON_A_MIXED_STREAM: string[] = [];
  const FIXED = { holdemPremiumFourBetIsOneSize: true };
  const MIXED_200 = Array.from({ length: 200 }, (_, i) => i + 1);

  it('with the one-size 4-bet, no profile takes the forbidden path at any of 200 node-mixed seeds', () => {
    expect(complaintPathHits({ ...FX, seeds: MIXED_200 }, FIXED)).toEqual(
      STILL_TAKEN_ON_A_MIXED_STREAM
    );
  });

  it('control: without the option the balanced style still takes it on the mixed stream (the option is the fix)', () => {
    expect(complaintPathHits(FX)).toEqual(['balanced']);
  });

  it('on the raw stream the law was written against, no profile takes the path (regression pin)', () => {
    expect(complaintPathHits({ ...FX, seeds: pinnedRawSeeds(FX.seeds) as number[] })).toEqual([]);
  });

  it.skipIf(!FX.control)(
    'control: with the governing rule off, the replay takes the path again',
    () => {
      expect(complaintPathHits(FX, FX.control ?? {}).length).toBeGreaterThan(0);
    }
  );
});
