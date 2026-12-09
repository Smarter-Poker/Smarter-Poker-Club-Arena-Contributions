/**
 * DIAMOND SPINS NEVER RETURN MORE THAN THEY TAKE IN (Dan, 2026-12-08: keep the
 * 150% earned-game guarantee and trim the wheel only enough that it can never
 * return more than 100%).
 *
 * Why this law exists. Paid wheel contract 5 returned 104.8% of intake in
 * production (2026-11-11..12-08) and 120.4% under optimal Crash play, because
 * three payout changes shipped (#10291: the 150% guarantee, 0.5x instead of
 * 0.2/0.25/0.3x chips, Crash v6 floored at 2.50x) while the payout laws kept
 * testing retired tables. Nothing measured the paid spin as a whole. This law
 * does, from the live mirrors, in exact integer arithmetic, for every state the
 * no-repeat draw can be in (the state is known before a stake is chosen, so the
 * worst state, not the average, is what a stake strategy reaches). It also
 * refuses a later economic change to any input until this proof is re-made.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { WheelPreviousOutcome } from '../src/services/DiamondWheelService';
import { WHEEL_V4_GAME_BY_ORD, WHEEL_V4_UPGRADE_WEIGHTS } from '../src/utils/wheelV4Model';
import { wheelV4UpgradeWeights } from '../src/utils/wheelFairness';
import { WHEEL_V6_NON_GAME_BASE, wheelV6MainWeights } from '../src/utils/wheelV6Model';
import { wheelV5MainWeights } from '../src/utils/wheelV5Model';
import {
  PLINKO_LIVE_TABLES,
  PLINKO_TABLES,
  diamondBonusFloor,
} from '../src/utils/diamondBonusPayout';
import {
  CRASH_PAYOUT_VERSION,
  crashPointCentsV7,
  crashRollsReachingV7,
  crashV7Terms,
} from '../src/utils/diamondGamesFairness';

const MIGRATIONS = join(__dirname, '..', 'supabase', 'migrations');
const CONTRACT_SIX = '20261208213000_diamond_spins_never_return_more_than_they_take_in.sql';
const sixSql = readFileSync(join(MIGRATIONS, CONTRACT_SIX), 'utf8');
const TWO_48 = 1n << 48n;

/** An exact non-negative rational. */
type Q = { n: bigint; d: bigint };
const q = (n: bigint | number, d: bigint | number = 1n): Q => ({ n: BigInt(n), d: BigInt(d) });
const add = (a: Q, b: Q): Q => ({ n: a.n * b.d + b.n * a.d, d: a.d * b.d });
const mul = (a: Q, b: Q): Q => ({ n: a.n * b.n, d: a.d * b.d });
const le = (a: Q, b: Q) => a.n * b.d <= b.n * a.d;
const toNumber = (a: Q) => Number((a.n * 10n ** 12n) / a.d) / 1e12;

/** The paid main wheel, ord by ord, as the live server deals it (one wheel for
 * everyone since 2026-10-12; 0.5x on ords 3, 6 and 9 since 2026-11-10). */
const MAIN: Record<number, { kind: 'chips' | 'diamonds' | 'bonus' | 'upgrade'; multiple: Q }> = {
  1: { kind: 'bonus', multiple: q(1) },
  2: { kind: 'chips', multiple: q(1) },
  3: { kind: 'chips', multiple: q(1, 2) },
  4: { kind: 'bonus', multiple: q(1) },
  5: { kind: 'diamonds', multiple: q(1) },
  6: { kind: 'chips', multiple: q(1, 2) },
  7: { kind: 'bonus', multiple: q(1) },
  8: { kind: 'chips', multiple: q(2) },
  9: { kind: 'chips', multiple: q(1, 2) },
  10: { kind: 'bonus', multiple: q(1) },
  11: { kind: 'chips', multiple: q(3) },
  12: { kind: 'upgrade', multiple: q(2) },
};
/** The Upgrade wheel: four Super games on a doubled base, then 5x..100x chips. */
const UPGRADE_GAMES = ['plinko', 'crash', 'crossing', 'mines'] as const;
const UPGRADE_CHIPS = [5, 10, 25, 100];

/** Diamonds deals half (rounded down from contract 6), double and triple, one picked blind. */
const CARDS = q(11, 6);
/** Donkey Cross v8, Mines v9 and Crash v7 open at the guarantee plus 5% of the
 * stake and every later choice is fair, so each is worth 1.55 of its base. */
const GUARANTEE_PLUS_FIVE = q(31, 20);

function plinkoValue(): Q {
  // max over live boards of 1.5 + sum C(16,k) max(0, m_k - 150) / (100 x 65,536).
  const weights = [
    1, 16, 120, 560, 1820, 4368, 8008, 11440, 12870, 11440, 8008, 4368, 1820, 560, 120, 16, 1,
  ];
  let best = q(0);
  for (const version of PLINKO_LIVE_TABLES) {
    const lift = PLINKO_TABLES[version].multipliersCents.reduce(
      (sum, m, k) => sum + BigInt(weights[k]) * BigInt(Math.max(0, m - 150)),
      0n
    );
    const value = add(q(3, 2), q(lift, 6553600n));
    if (!le(value, best)) best = value;
  }
  return best;
}
const GAME_VALUE: Record<string, Q> = {
  plinko: plinkoValue(),
  crash: GUARANTEE_PLUS_FIVE,
  crossing: GUARANTEE_PLUS_FIVE,
  mines: GUARANTEE_PLUS_FIVE,
};

const states: Array<WheelPreviousOutcome | null> = [
  null,
  ...Array.from(
    { length: 12 },
    (_, i): WheelPreviousOutcome => ({
      spin_id: 'law',
      ord: i + 1,
      game: (WHEEL_V4_GAME_BY_ORD[i + 1] ?? null) as WheelPreviousOutcome['game'],
      tier: 'main',
    })
  ),
  ...UPGRADE_GAMES.map(
    (game): WheelPreviousOutcome => ({ spin_id: 'law', ord: 12, game, tier: 'super' })
  ),
];

function stateValue(
  previous: WheelPreviousOutcome | null,
  weightsOf: (p: WheelPreviousOutcome | null) => number[] = wheelV6MainWeights
): Q {
  const w = weightsOf(previous);
  const up = wheelV4UpgradeWeights(previous);
  expect(w.reduce((a, b) => a + b, 0)).toBe(100000);
  expect(up.reduce((a, b) => a + b, 0)).toBe(100000);
  let upgrade = q(0);
  up.forEach((weight, i) => {
    const prize = i < 4 ? mul(q(2), GAME_VALUE[UPGRADE_GAMES[i]]) : q(UPGRADE_CHIPS[i - 4]);
    upgrade = add(upgrade, mul(q(weight, 100000), prize));
  });
  let value = q(0);
  for (let ord = 1; ord <= 12; ord++) {
    const { kind, multiple } = MAIN[ord];
    const prize =
      kind === 'chips'
        ? multiple
        : kind === 'diamonds'
          ? mul(multiple, CARDS)
          : kind === 'bonus'
            ? mul(multiple, GAME_VALUE[WHEEL_V4_GAME_BY_ORD[ord]])
            : upgrade;
    value = add(value, mul(q(w[ord - 1], 100000), prize));
  }
  return value;
}

describe('a paid Diamond Spin is never worth more than its entry, from any state', () => {
  it('every one of the 17 states is worth at most 0.99994 of the entry, the worst exactly the guard', () => {
    let worst = q(0);
    for (const previous of states) {
      const v = stateValue(previous);
      expect(le(v, q(1)), `state ${JSON.stringify(previous)} worth ${toNumber(v)}`).toBe(true);
      if (le(worst, v)) worst = v;
    }
    expect(toNumber(worst)).toBeGreaterThan(0.9999);
    expect(le(worst, q(99994, 100000))).toBe(true);
    // The migration installs the same proof as its last step.
    expect(sixSql).toContain('IF public.fn_diamond_spins_worst_played_return()>0.99994 THEN');
  });

  it('contract 5 priced the same way overpays in every state: the trim is what holds the law', () => {
    // Even with Crash made honest (1.55), contract 5 is worth 1.0479..1.0864 of
    // the entry after anything but a 1x prize; the worst, after a 0.5x prize.
    let worst = q(0);
    for (const previous of states) {
      const v = stateValue(previous, wheelV5MainWeights);
      if (le(worst, v)) worst = v;
    }
    expect(toNumber(worst)).toBeGreaterThan(1.086);
    expect(toNumber(stateValue(states[3], wheelV5MainWeights))).toBeGreaterThan(1.086);
  });

  it('the mirror moves exactly the weights the migration moves, and nothing else', () => {
    expect([...WHEEL_V6_NON_GAME_BASE]).toEqual([
      0, 17050, 10851, 0, 1200, 10849, 0, 240, 10850, 0, 160, 0,
    ]);
    expect(sixSql).toContain(`base integer[]:=ARRAY[${WHEEL_V6_NON_GAME_BASE.join(',')}];`);
    expect([...WHEEL_V4_UPGRADE_WEIGHTS]).toEqual([
      20000, 20000, 20000, 20000, 9600, 7400, 2000, 1000,
    ]);
    expect(wheelV6MainWeights(null)).toEqual([
      6050, 24909, 15853, 6050, 1753, 15850, 6050, 350, 15851, 6050, 234, 1000,
    ]);
  });

  it('the prize table this law prices is the one the migrations installed', () => {
    const full = readFileSync(
      join(
        MIGRATIONS,
        '20261110023653_admit_single_full_wallet_spins_and_guarantee_earned_payouts.sql'
      ),
      'utf8'
    );
    for (const ord of [3, 6, 9])
      expect(full).toMatch(new RegExp(`\\(${ord},'0\\.5x Chips','chips',NULL,0\\.5,3,`));
    const upgrade = readFileSync(
      join(MIGRATIONS, '20260917210401_diamond_wheel_upgrade_adds_four_instant_chip_prizes.sql'),
      'utf8'
    );
    for (const [ord, m] of [
      [5, 5],
      [6, 10],
      [7, 25],
      [8, 100],
    ])
      expect(upgrade).toContain(`(${ord},'${m}x Chips','chips',NULL,${m},`);
    for (const game of ['Plinko', 'Crash', 'Donkey Cross', 'Diamond Mines'])
      expect(upgrade).toMatch(new RegExp(`'Super ${game}','bonus','[a-z]+',2`));
  });
});

describe('every earned game is worth at most 1.55 of its base under the 150% guarantee', () => {
  it('Crash v7 returns at most 1.55 of the base on every entry and both award kinds', () => {
    expect(CRASH_PAYOUT_VERSION).toBe(7);
    for (let entry = 1; entry <= 2500; entry++)
      for (const boost of [1, 2] as const) {
        const base = entry * boost;
        const betChips = base / 100;
        const terms = {
          betChips,
          minimumPayoutChips: diamondBonusFloor(betChips, boost, entry, 100),
          guaranteeChips: Math.floor(base * 1.5) / 100,
        };
        const t = crashV7Terms(terms);
        expect(t.returnCents * 20n <= t.betCents * 31n, `entry ${entry} boost ${boost}`).toBe(true);
        expect(t.lossCents <= t.returnCents).toBe(true);
      }
  });

  it('no Crash v7 cash-out target is worth more than R, counted over all 2^48 rolls', () => {
    for (const terms of [
      { betChips: 1, minimumPayoutChips: 0.5, guaranteeChips: 1.5 },
      { betChips: 2, minimumPayoutChips: 1, guaranteeChips: 3 },
      { betChips: 0.07, minimumPayoutChips: 0.04, guaranteeChips: 0.1 },
      { betChips: 25, minimumPayoutChips: 12.5, guaranteeChips: 37.5 },
    ]) {
      const { betCents: b, lossCents: l, returnCents: r } = crashV7Terms(terms);
      for (let x = 101; x <= 2000; x++) {
        const reach = crashRollsReachingV7(x, terms);
        const xb = BigInt(x) * b;
        if (xb > 100n * l) {
          expect(100n * l * TWO_48 + reach * (xb - 100n * l) <= 100n * r * TWO_48).toBe(true);
          if (reach >= 1n) expect(crashPointCentsV7(reach - 1n, terms)).toBeGreaterThanOrEqual(x);
          if (reach < TWO_48) expect(crashPointCentsV7(reach, terms)).toBeLessThan(x);
        }
      }
    }
  });

  it('Donkey Cross v8 and Mines v9 open at the guarantee plus 5% of the stake, as installed', () => {
    const cross = readFileSync(
      join(MIGRATIONS, '20261110023808_donkey_cross_favors_early_streets_and_rewards_progress.sql'),
      'utf8'
    );
    expect(cross).toContain('amount:=greatest(p_bet*1.05,p_floor+p_bet*.05)*100*units;');
    const mines = readFileSync(
      join(MIGRATIONS, '20261111055645_mines_prizes_grow_from_the_earned_wheel_guarantee.sql'),
      'utf8'
    );
    expect(mines).toContain('prizes:=ARRAY[p_wheel_floor+p_bet*.05];');
    expect(sixSql).toContain("WHEN p_game IN ('crossing','mines','crash') THEN 1.55");
  });

  it('the 150% guarantee, the 0.5x minimum and the half card round down from contract 6', () => {
    expect(sixSql).toContain(
      'CASE WHEN v_contract>=6 THEN floor(v_award.base_diamonds::numeric*150/v_rate) ELSE ceil(v_award.base_diamonds::numeric*150/v_rate) END/100'
    );
    expect(sixSql).toContain(
      'v_half:=CASE WHEN v_contract>=6 THEN floor(v_price::numeric/2) ELSE ceil(v_price::numeric/2) END::bigint;'
    );
    expect(sixSql).toContain(
      'GREATEST(v_prize_chips,CASE WHEN v_contract>=6 THEN floor(v_price::numeric*50/v_rate) ELSE ceil(v_price::numeric*50/v_rate) END/100)'
    );
  });
});

/**
 * HARDENING: the economics cannot move without this proof moving with them.
 * Any later migration that changes a wheel or game payout input (the paid
 * weights, the prize table, the Upgrade table, a Plinko board, the guarantee,
 * a Crash point function or the release contract) must be added here with a
 * re-made proof, or the build fails.
 */
describe('a later change to any payout input must re-prove this law', () => {
  const PROVEN_THROUGH = CONTRACT_SIX;
  const INPUTS = [
    /fn_wheel_v\d+_weights/,
    /fn_wheel_v\d+_model|fn_wheel_v3_upgrade_model/,
    /INSERT INTO public\.plinko_tables|UPDATE public\.plinko_tables/,
    /minimum_bonus_payout_chips/,
    /fn_crash_point_cents_v\d+/,
    /UPDATE public\.diamond_wheel_release SET contract_version/,
    /fn_choice_prizes_v\d+|fn_diamond_spins_game_value/,
  ];
  it(`no migration after ${PROVEN_THROUGH} touches a payout input`, () => {
    const later = readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql') && f > PROVEN_THROUGH)
      .filter((f) => {
        const sql = readFileSync(join(MIGRATIONS, f), 'utf8');
        return INPUTS.some((re) => re.test(sql));
      });
    expect(
      later,
      'Re-prove tests/diamond-spins-never-return-more-than-they-take-in.law.test.ts'
    ).toEqual([]);
  });
});
