/**
 * LAW: THE CHIP VALUE OF A BOUNTY IS NOT GUESSED, AND IT DOES NOT CHANGE WITHOUT AN OPTION (2026-12-08).
 *
 * #12873 (276ce82972c5, live 2026-12-07 22:05 UTC) changed IcmModel.bountyChipEquivalence with no option: for a
 * PKO event it priced a chip on the prize pool plus a bounty pool, and because the one live caller
 * (HorseLogic, the V86 preflop overlay `bountyOverlayBB`) passed no bounty pool it GUESSED that the bounty pool
 * equals the prize pool. Every PKO overlay was halved. The flag-off check reported 0 differences: its state set
 * held no bounty event, and the halved overlay flipped no decision on 98,082 real ones either, so only a test of
 * the value itself can hold it. Root cause: docs/horse-root-causes.d/
 * an-ungated-pko-bounty-change-passed-the-flag-off-check.md
 *
 *   1. With no `allRemainingEquity` the function is the pre-#12873 arithmetic, bit for bit (reference copy below,
 *      compared over a grid and at four real tournaments).
 *   2. With `allRemainingEquity` a chip is worth (prize pool + the remaining bounty money handed over) / chips in
 *      play, at the same four real tournaments, and unreadable totals are never replaced by a guess.
 *   3. The engine's own decide (HorseLogic.decide, not the function alone): with the option off the call carries no
 *      `allRemainingEquity`; with bountyOverlayCountsLiveBounties on it carries the live bounty money the tournament
 *      context states (mean live head times players left; chests left times their mean in a mystery bounty).
 *   4. The option stays dark: read `=== true`, in OPTION_SWITCH_REFUSED, never a switch name.
 *
 * The four worked examples are recorded Horse decisions of 2026-12-07 / 08 (public tournament figures only:
 * pools, chips in play, the raiser's head, the big blind). "live heads" is the sum of
 * tournament_players.current_bounty over the players still in, rebuilt from the knockout record.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bountyCalls: Array<Record<string, unknown>> = [];
vi.mock('./IcmModel.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./IcmModel.js')>();
  return {
    ...original,
    bountyChipEquivalence: (input: Parameters<typeof original.bountyChipEquivalence>[0]) => {
      bountyCalls.push(input as unknown as Record<string, unknown>);
      return original.bountyChipEquivalence(input);
    },
  };
});

import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { OPTION_SWITCH_NAMES, OPTION_SWITCH_REFUSED } from './HorseOptionSwitch.js';
import type { Card, SeatPlayer } from '../types.js';

const { bountyChipEquivalence } =
  await vi.importActual<typeof import('./IcmModel.js')>('./IcmModel.js');

const HERE = fileURLToPath(new URL('.', import.meta.url));

interface Input {
  headBountyCents: number;
  isPko: boolean;
  isMysteryBounty?: boolean;
  mysteryBountyActive?: boolean;
  mysteryMeanCents?: number;
  buyInCents: number;
  prizePoolCents?: number;
  totalChipsInPlay?: number;
  startingStackChips: number;
  bigBlind: number;
  heroCoversTarget: boolean;
}

/** IcmModel.bountyChipEquivalence exactly as it stood at 276ce82972c5^ (the last engine before #12873). */
function before12873(input: Input) {
  if (!input.heroCoversTarget) {
    return { collectibleCents: 0, bountyOverlayChips: 0, bountyOverlayBB: 0 };
  }
  const collectibleCents = input.isMysteryBounty
    ? input.mysteryBountyActive
      ? Math.max(0, input.mysteryMeanCents ?? 0)
      : 0
    : input.isPko
      ? Math.max(0, input.headBountyCents) * 0.5
      : Math.max(0, input.headBountyCents);
  if (collectibleCents <= 0 || input.startingStackChips <= 0) {
    return { collectibleCents: 0, bountyOverlayChips: 0, bountyOverlayBB: 0 };
  }
  const regularBuyInCents = Math.max(1, input.buyInCents * (input.isPko ? 0.5 : 1));
  const centsPerChip =
    (input.prizePoolCents ?? 0) > 0 && (input.totalChipsInPlay ?? 0) > 0
      ? input.prizePoolCents! / input.totalChipsInPlay!
      : regularBuyInCents / input.startingStackChips;
  const bountyOverlayChips = centsPerChip > 0 ? collectibleCents / centsPerChip : 0;
  const bb = input.bigBlind > 0 ? input.bigBlind : 1;
  return { collectibleCents, bountyOverlayChips, bountyOverlayBB: bountyOverlayChips / bb };
}

/**
 * Four recorded decisions. `liveHeadsCents` is the bounty money still on live heads at that moment;
 * `collectedBountyCents` is tournaments.bounty_pool (everything ever collected), which is NOT what remains.
 */
const REAL = [
  {
    name: 'Monday Knockout (NLH, 30 = 12 prize + 15 bounty + 3 fee), level 7, 49 left',
    input: {
      headBountyCents: 1_500,
      isPko: true,
      buyInCents: 3_000,
      prizePoolCents: 150_000, // the 1,500 guarantee: more than the entries had collected
      totalChipsInPlay: 950_000,
      startingStackChips: 10_000,
      bigBlind: 800,
      heroCoversTarget: true,
    },
    collectedBountyCents: 142_500,
    liveHeadsCents: 106_875,
    before: 4_750, // 750 / (150,000 / 950,000)
    regressed: 2_375, // #12873: 750 / (300,000 / 950,000)
    allEquity: (750 * 950_000) / (150_000 + 106_875), // 2,773.72
  },
  {
    name: 'Late Night PKO (PLO4, 20 = 8 prize + 10 bounty + 2 fee), level 4, 38 left',
    input: {
      headBountyCents: 1_000,
      isPko: true,
      buyInCents: 2_000,
      prizePoolCents: 75_000,
      totalChipsInPlay: 710_000,
      startingStackChips: 10_000,
      bigBlind: 400,
      heroCoversTarget: true,
    },
    collectedBountyCents: 71_000,
    liveHeadsCents: 54_250,
    before: (500 * 710_000) / 75_000, // 4,733.33
    regressed: (500 * 710_000) / 150_000, // 2,366.67
    allEquity: (500 * 710_000) / (75_000 + 54_250), // 2,746.62
  },
  {
    name: 'Union PKO Afternoon (PLO4), final table, 7 left, a 94.38 head',
    input: {
      headBountyCents: 9_438,
      isPko: true,
      buyInCents: 2_000,
      prizePoolCents: 159_600,
      totalChipsInPlay: 1_680_000,
      startingStackChips: 10_000,
      bigBlind: 10_000,
      heroCoversTarget: true,
    },
    collectedBountyCents: 147_000,
    liveHeadsCents: 46_753,
    before: (4_719 * 1_680_000) / 159_600, // 49,673.68
    regressed: (4_719 * 1_680_000) / 319_200, // 24,836.84
    allEquity: (4_719 * 1_680_000) / (159_600 + 46_753), // 38,419.21
  },
  {
    name: 'Midnight Free Buy (NLH, free entry, every prize is a bounty: prize pool 0), 543 left',
    input: {
      headBountyCents: 100,
      isPko: true,
      buyInCents: 0,
      prizePoolCents: 0,
      totalChipsInPlay: 1_926_000,
      startingStackChips: 3_000,
      bigBlind: 200,
      heroCoversTarget: true,
    },
    collectedBountyCents: 64_200,
    liveHeadsCents: 59_225,
    before: 150_000, // 50 / (1 cent / 3,000 chips): fifty starting stacks for half a chip of bounty
    regressed: 150_000, // #12873 computed the same here
    allEquity: (50 * 1_926_000) / 59_225, // 1,626.00
  },
] as const;

describe('LAW: the chip value of a bounty is not guessed and does not change without an option', () => {
  it('1. with no allRemainingEquity it is the pre-#12873 arithmetic bit for bit (grid of 2,592 inputs)', () => {
    let compared = 0;
    for (const isPko of [true, false])
      for (const mystery of [undefined, 'pending', 'active'] as const)
        for (const headBountyCents of [0, 100, 1_500, 9_438])
          for (const buyInCents of [0, 1, 2_000, 10_000])
            for (const prizePoolCents of [undefined, 0, 75_000])
              for (const totalChipsInPlay of [undefined, 0, 710_000])
                for (const heroCoversTarget of [true, false])
                  for (const bigBlind of [0, 400]) {
                    const input: Input = {
                      headBountyCents,
                      isPko,
                      ...(mystery
                        ? {
                            isMysteryBounty: true,
                            mysteryBountyActive: mystery === 'active',
                            mysteryMeanCents: 2_500,
                          }
                        : {}),
                      buyInCents,
                      prizePoolCents,
                      totalChipsInPlay,
                      startingStackChips: 10_000,
                      bigBlind,
                      heroCoversTarget,
                    };
                    expect(bountyChipEquivalence(input)).toStrictEqual(before12873(input));
                    compared++;
                  }
    expect(compared).toBe(2 * 3 * 4 * 4 * 3 * 3 * 2 * 2);
  });

  it('1b. four real tournaments: the live value is the pre-#12873 value, not the halved #12873 value', () => {
    for (const row of REAL) {
      const got = bountyChipEquivalence(row.input);
      expect(got, row.name).toStrictEqual(before12873(row.input));
      expect(got.bountyOverlayChips, row.name).toBeCloseTo(row.before, 6);
      expect(got.bountyOverlayBB, row.name).toBeCloseTo(row.before / row.input.bigBlind, 6);
      if (row.before !== row.regressed)
        expect(Math.abs(got.bountyOverlayChips - row.regressed), row.name).toBeGreaterThan(1_000);
    }
    // the three paid PKO events are the ones #12873 halved: the law would be empty without them
    expect(REAL.filter((r) => r.before === 2 * r.regressed).length).toBe(3);
  });

  it('2. allRemainingEquity prices a chip on the prize pool plus the live heads handed over', () => {
    for (const row of REAL) {
      const got = bountyChipEquivalence({
        ...row.input,
        allRemainingEquity: { remainingBountyCents: row.liveHeadsCents },
      });
      expect(got.bountyOverlayChips, row.name).toBeCloseTo(row.allEquity, 6);
      // never larger than the regular-pool value, and not the value the collected pool would give
      expect(got.bountyOverlayChips, row.name).toBeLessThan(row.before);
      const collected = bountyChipEquivalence({
        ...row.input,
        allRemainingEquity: { remainingBountyCents: row.collectedBountyCents },
      });
      expect(collected.bountyOverlayChips, row.name).toBeLessThan(got.bountyOverlayChips);
    }
    // the free buy: 50 cents of bounty is 1,626 chips (0.54 starting stacks), not fifty starting stacks
    expect(REAL[3].allEquity / REAL[3].input.startingStackChips).toBeCloseTo(0.542, 3);
  });

  it('2b. unreadable totals are never replaced by a guess', () => {
    const base = REAL[0].input;
    const buyInDensity = 750 / (3_000 / 10_000); // the whole buy-in per starting chip
    for (const remainingBountyCents of [Number.NaN, -1, Number.POSITIVE_INFINITY])
      expect(
        bountyChipEquivalence({ ...base, allRemainingEquity: { remainingBountyCents } })
          .bountyOverlayChips
      ).toBeCloseTo(buyInDensity, 6);
    expect(
      bountyChipEquivalence({
        ...base,
        totalChipsInPlay: 0,
        allRemainingEquity: { remainingBountyCents: 106_875 },
      }).bountyOverlayChips
    ).toBeCloseTo(buyInDensity, 6);
    // no pools and no buy-in: the value of a chip is unknown, so there is no overlay (not "one cent per stack")
    expect(
      bountyChipEquivalence({
        ...REAL[3].input,
        allRemainingEquity: { remainingBountyCents: Number.NaN },
      })
    ).toStrictEqual({ collectibleCents: 50, bountyOverlayChips: 0, bountyOverlayBB: 0 });
    // a real zero is a real zero: a flat event whose heads are all gone prices on the prize pool
    expect(
      bountyChipEquivalence({ ...base, allRemainingEquity: { remainingBountyCents: 0 } })
        .bountyOverlayChips
    ).toBeCloseTo(REAL[0].before, 6);
    // the source no longer holds the guess, and a caller cannot ask for the all-equity value without the figure
    const source = readFileSync(join(HERE, 'IcmModel.ts'), 'utf8');
    const body = source.slice(source.indexOf('export function bountyChipEquivalence'));
    expect(body.slice(0, body.indexOf('\n}\n'))).not.toMatch(/bountyPoolCents/);
    expect(body).toMatch(/allRemainingEquity\?: \{ remainingBountyCents: number \}/);
  });

  describe('3. HorseLogic.decide hands the function what the option says', () => {
    const card = (rank: string, suit: string): Card => ({ rank, suit }) as Card;
    const seat = (n: number, over: Partial<SeatPlayer>): SeatPlayer =>
      ({
        seat: n,
        user_id: `p${n}`,
        username: `p${n}`,
        stack: 30_000,
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
        is_horse: true,
        ...over,
      }) as SeatPlayer;
    /** Monday Knockout's figures at a 9-handed table: the cutoff has raised to 2,000, the button covers him. */
    function node(tournament: Record<string, unknown>) {
      const players = [
        seat(1, { stack: 29_600, bet: 400, totalInvested: 400 }), // small blind
        seat(2, { stack: 29_200, bet: 800, totalInvested: 800 }), // big blind
        seat(3, { is_folded: true }),
        seat(4, { is_folded: true }),
        seat(5, { stack: 18_000, bet: 2_000, totalInvested: 2_000 }), // the raiser, head 15.00
        seat(6, { stack: 40_000 }), // hero on the button
      ];
      const hero = {
        ...players[5],
        cards: [card('A', 'spades'), card('J', 'spades')],
      } as SeatPlayer;
      const gs = {
        stateSchemaVersion: 1,
        players,
        communityCards: [],
        pot: 4_000,
        currentBet: 2_000,
        toCall: 2_000,
        minRaiseTo: 3_200,
        maxRaiseTo: 40_000,
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        stage: 'preflop',
        gameVariant: 'nlh',
        gameMode: 'tournament',
        bettingStructure: 'no_limit',
        bigBlind: 800,
        smallBlind: 400,
        ante: 800,
        bigBlindAnte: true,
        dealerSeat: 6,
        dealtSeatIds: [1, 2, 3, 4, 5, 6],
        blindSeats: { smallBlind: 1, bigBlind: 2 },
        format: 'mtt',
        chipUnit: 1,
        heroSeat: 6,
        currentPlayerSeat: 6,
        allInOrFold: false,
        actionHistory: [
          { stage: 'preflop', seat: 3, userId: 'p3', action: 'fold', amount: 0 },
          { stage: 'preflop', seat: 4, userId: 'p4', action: 'fold', amount: 0 },
          {
            stage: 'preflop',
            seat: 5,
            userId: 'p5',
            action: 'raise',
            amount: 2_000,
            isFullRaise: true,
          },
        ],
        tournament: {
          format: 'mtt',
          entrants: 68,
          playersLeft: 49,
          spotsPaid: 11,
          seatsPerTable: 9,
          currentLevel: 6,
          inMoney: false,
          nearBubble: false,
          finalTable: false,
          currentBigBlind: 800,
          currentSmallBlind: 400,
          currentAnte: 800,
          anteType: 'big_blind',
          playersAtTable: 6,
          isPko: true,
          isBounty: true,
          isMysteryBounty: false,
          mysteryBountyStage: 'none',
          satellite: false,
          satelliteSeats: 0,
          bountyFactor: 0.4872,
          prizePoolCents: 150_000,
          bountyPoolCents: 142_500,
          buyInCents: 3_000,
          startingStackChips: 10_000,
          meanBountyCents: 2_181,
          bountyByUser: { p1: 1_500, p2: 2_250, p5: 1_500, p6: 3_000 },
          stacks: [30_000, 30_000, 30_000, 30_000, 20_000, 40_000, 770_000],
          payoutPct: [],
          ...tournament,
        },
      } as unknown as HorseGameStateV2;
      return { hero, gs };
    }
    function decide(opts: HorseDecideOpts, tournament: Record<string, unknown> = {}) {
      const { hero, gs } = node(tournament);
      bountyCalls.length = 0;
      seedFastRandom(20261208);
      HorseMind.reset();
      drainFires();
      const decision = HorseLogic.decide(hero, gs, 'tag', {}, {
        mind: false,
        telemetry: true,
        ...opts,
      } as never);
      const fires = drainFires().map((f) => f.feature);
      return { decision, calls: bountyCalls.slice(), fires };
    }
    beforeEach(() => enableBrainTelemetry());
    afterEach(() => HorseMind.reset());

    it('off (unset or false): no allRemainingEquity, the regular-pool overlay, no receipt', () => {
      for (const opts of [{}, { bountyOverlayCountsLiveBounties: false }] as HorseDecideOpts[]) {
        const run = decide(opts);
        expect(run.calls.length).toBeGreaterThan(0);
        for (const call of run.calls) {
          expect(call).not.toHaveProperty('allRemainingEquity');
          expect(call).not.toHaveProperty('bountyPoolCents');
          expect(call.isPko).toBe(true);
          expect(call.headBountyCents).toBe(1_500);
          expect(call.prizePoolCents).toBe(150_000);
          expect(call.totalChipsInPlay).toBe(950_000);
          expect(call.heroCoversTarget).toBe(true);
          expect(bountyChipEquivalence(call as never).bountyOverlayChips).toBeCloseTo(4_750, 6);
        }
        expect(run.fires).not.toContain('bounty_overlay_counts_live_bounties_priced');
      }
    });

    it('on: the live bounty money of the context (mean live head x players left), and the receipt', () => {
      const off = decide({});
      const run = decide({ bountyOverlayCountsLiveBounties: true });
      expect(run.calls.length).toBe(off.calls.length);
      for (const call of run.calls) {
        expect(call.allRemainingEquity).toStrictEqual({ remainingBountyCents: 2_181 * 49 });
        const { allRemainingEquity: _dropped, ...rest } = call;
        expect(rest).toStrictEqual(off.calls[0]);
        const overlay = bountyChipEquivalence(call as never).bountyOverlayChips;
        expect(overlay).toBeCloseTo((750 * 950_000) / (150_000 + 2_181 * 49), 6);
        expect(overlay).toBeLessThan(4_750);
      }
      expect(run.fires).toContain('bounty_overlay_counts_live_bounties_priced');
    });

    it('on, active mystery bounty: chests left x their mean; unreadable context: NaN, never a guess', () => {
      const mystery = decide(
        { bountyOverlayCountsLiveBounties: true },
        {
          isPko: false,
          isMysteryBounty: true,
          mysteryBountyStage: 'active',
          mysteryMeanCents: 2_500,
          mysteryChestsLeft: 9,
        }
      );
      expect(mystery.calls.length).toBeGreaterThan(0);
      for (const call of mystery.calls)
        expect(call.allRemainingEquity).toStrictEqual({ remainingBountyCents: 9 * 2_500 });
      const unreadable = decide(
        { bountyOverlayCountsLiveBounties: true },
        { playersLeft: undefined }
      );
      expect(unreadable.calls.length).toBeGreaterThan(0);
      for (const call of unreadable.calls)
        expect(
          Number.isNaN(
            (call.allRemainingEquity as { remainingBountyCents: number }).remainingBountyCents
          )
        ).toBe(true);
    });
  });

  it('4. the option is dark: read === true in HorseLogic, refused by the switch, never a switch name', () => {
    const logic = readFileSync(join(HERE, 'HorseLogic.ts'), 'utf8');
    const reads = logic.match(/opts\.bountyOverlayCountsLiveBounties[^\n]*/g) ?? [];
    expect(reads.length).toBe(1);
    expect(reads[0]).toMatch(/^opts\.bountyOverlayCountsLiveBounties === true/);
    expect(Object.keys(OPTION_SWITCH_REFUSED)).toContain('bountyOverlayCountsLiveBounties');
    expect(OPTION_SWITCH_NAMES as readonly string[]).not.toContain(
      'bountyOverlayCountsLiveBounties'
    );
  });
});
