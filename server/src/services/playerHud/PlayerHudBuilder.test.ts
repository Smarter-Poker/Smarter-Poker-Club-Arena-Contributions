import { describe, expect, it } from 'vitest';
import {
  HUD_RECENCY_HALF_LIFE_MS,
  HUD_STATS,
  HUD_EXACT_COUNTERS,
  emptyHudProfile,
  type OpponentHudProfile,
} from '../../engine/opponentHud/OpponentHudProfile.js';
import type { HudPriors } from '../../engine/opponentHud/OpponentHud.js';
import {
  PLAYER_HUD_AGGRESSION_STATS,
  PLAYER_HUD_RAW_RATE_MIN_N,
  PLAYER_HUD_STAT_SPECS,
  buildPlayerHudCountStat,
  buildPlayerHudGroups,
  buildPlayerHudSeat,
  buildPlayerHudStat,
  playerHudConfidence,
  playerHudPlateIds,
} from './PlayerHudBuilder.js';
import type { PlayerHudFormat } from './PlayerHudContract.js';

const USER = '11111111-1111-4111-8111-111111111111';
const AT = 1_800_000_000_000;
const FORMATS: PlayerHudFormat[] = ['cash', 'tournament', 'sng', 'spin', 'satellite'];

function profile(
  family: 'nlh' | 'plo4' | 'plo5',
  hands: number,
  life: Record<string, [number, number]>,
  rec: Record<string, [number, number]> = {},
  xc?: Record<string, number>
): OpponentHudProfile {
  const p = emptyHudProfile(USER, family);
  p.hands = hands;
  p.life = life;
  p.rec = rec;
  p.recAt = AT;
  if (xc) p.xc = xc;
  else delete p.xc;
  return p;
}
const spec = (id: string) => {
  const s = PLAYER_HUD_STAT_SPECS.find((x) => x.id === id);
  if (!s) throw new Error(id);
  return s;
};
const one = (p: OpponentHudProfile, priors: HudPriors, id: string, at = AT) =>
  buildPlayerHudStat(p, priors, spec(id), at);

describe('the player HUD builder: one registry statistic', () => {
  it('shrinks the LIFETIME counts toward the prior: (h + k p0) / (n + k), and prints that n', () => {
    // lifetime 30 of 100: (30 + 20 x 0.25) / (100 + 20) = 29.17%
    const s = one(profile('nlh', 100, { 'pf.vpip': [100, 30] }), { 'pf.vpip': [0.25, 20] }, 'vpip');
    expect(s).toEqual({
      id: 'vpip',
      label: 'VPIP',
      pct: 29.2,
      n: 100,
      tone: 'mid',
      trend: null,
      // the population middle the tone was judged against, in percent
      mid: 25,
    });
  });

  it('REVIEW M4(a): the printed rate is the rate of the printed sample, however long he has been away', () => {
    // 80 of 100 lifetime, k 20, p0 0.30. The recency-blended decision formula computed this from n = 25 and printed
    // 57.8% beside n = 100. The display rate is the lifetime rate: (80 + 20 x 0.30) / 120 = 71.7%.
    const away = profile('nlh', 100, { 'pf.vpip': [100, 80] });
    const priors: HudPriors = { 'pf.vpip': [0.3, 20] };
    expect(one(away, priors, 'vpip')).toMatchObject({ pct: 71.7, n: 100 });
    // and it does not move with the recency layer or the clock: those feed the trend only
    const recent = profile('nlh', 100, { 'pf.vpip': [100, 80] }, { 'pf.vpip': [40, 4] });
    for (const at of [AT, AT + HUD_RECENCY_HALF_LIFE_MS, AT + 20 * HUD_RECENCY_HALF_LIFE_MS])
      expect(one(recent, priors, 'vpip', at)).toMatchObject({ pct: 71.7, n: 100 });
  });

  it('the recency layer drives the trend and nothing else', () => {
    // rate: lifetime only, 29.2% (tone mid). trend: recent 50% against lifetime 30% -> up
    const p = profile('nlh', 100, { 'pf.vpip': [100, 30] }, { 'pf.vpip': [40, 20] });
    expect(one(p, { 'pf.vpip': [0.25, 20] }, 'vpip')).toEqual({
      id: 'vpip',
      label: 'VPIP',
      pct: 29.2,
      n: 100,
      tone: 'mid',
      trend: 'up',
      mid: 25,
    });
  });

  it('decays the recency layer by the clock for the trend: one half-life later it counts half', () => {
    const p = profile('nlh', 100, { 'pf.vpip': [100, 30] }, { 'pf.vpip': [40, 20] });
    const s = one(p, { 'pf.vpip': [0.25, 20] }, 'vpip', AT + HUD_RECENCY_HALF_LIFE_MS);
    expect(s?.pct).toBe(29.2);
    // 20 recent opportunities still trend
    expect(s?.trend).toBe('up');
    // two half-lives: 10 recent opportunities are too few for a trend
    expect(
      one(p, { 'pf.vpip': [0.25, 20] }, 'vpip', AT + 2 * HUD_RECENCY_HALF_LIFE_MS)?.trend
    ).toBe(null);
  });

  it('reads a downward trend and a low tone', () => {
    // (60 + 20 x 0.4) / 220 = 30.9%; 0.40 - 0.309 >= 0.08 -> low; recent 10% against lifetime 30% -> down
    const p = profile('plo4', 400, { 'pf.vpip': [200, 60] }, { 'pf.vpip': [40, 4] });
    expect(one(p, { 'pf.vpip': [0.4, 20] }, 'vpip')).toEqual({
      id: 'vpip',
      label: 'VPIP',
      pct: 30.9,
      n: 200,
      tone: 'low',
      trend: 'down',
      mid: 40,
    });
  });

  it('no trend below 100 lifetime opportunities or inside the margin', () => {
    const few = profile('nlh', 99, { 'pf.vpip': [99, 30] }, { 'pf.vpip': [40, 30] });
    expect(one(few, {}, 'vpip')?.trend).toBe(null);
    // lifetime 30%, recent 35%: inside max(5 points, 25% of 30% = 7.5 points)
    const near = profile('nlh', 100, { 'pf.vpip': [100, 30] }, { 'pf.vpip': [40, 14] });
    expect(one(near, {}, 'vpip')?.trend).toBe(null);
  });

  it('clamps k to the measured range', () => {
    const p = profile('nlh', 100, { 'pf.pfr': [100, 20] });
    // k 1000 -> 400: (20 + 400 x 0.1) / (100 + 400) = 12.0%
    expect(one(p, { 'pf.pfr': [0.1, 1000] }, 'pfr')?.pct).toBe(12);
    // k 0.5 -> 2: (20 + 2 x 0.1) / 102 = 19.8%
    expect(one(p, { 'pf.pfr': [0.1, 0.5] }, 'pfr')?.pct).toBe(19.8);
  });

  it('REVIEW M4(b): with no population prior the RAW rate prints from 20 opportunities, null below; never a shrink toward 50%', () => {
    expect(PLAYER_HUD_RAW_RATE_MIN_N).toBe(20);
    // 20 of 100, no prior: 20.0% (the old code printed (5 + 20 x 0.5) / 45 = 33.3%)
    expect(one(profile('nlh', 100, { 'pf.pfr': [100, 20] }), {}, 'pfr')).toEqual({
      id: 'pfr',
      label: 'PFR',
      pct: 20,
      n: 100,
      tone: null,
      trend: null,
      mid: null,
    });
    // the review's case: a 3-bet of 2 in 40 printed about 35%; it is 5%
    expect(one(profile('nlh', 400, { 'pf.3bet': [40, 2] }), {}, 'threeBet')).toMatchObject({
      pct: 5,
      n: 40,
      tone: null,
      mid: null,
    });
    // at the floor it prints; one under, the rate is null and the sample is still sent
    expect(one(profile('nlh', 60, { 'pf.3bet': [20, 3] }), {}, 'threeBet')).toMatchObject({
      pct: 15,
      n: 20,
    });
    expect(one(profile('nlh', 60, { 'pf.3bet': [19, 3] }), {}, 'threeBet')).toMatchObject({
      pct: null,
      n: 19,
      tone: null,
    });
    expect(one(profile('nlh', 5, { 'pf.3bet': [1, 1] }), {}, 'threeBet')).toMatchObject({
      pct: null,
      n: 1,
    });
    // a prior that is not a number is no prior
    expect(
      one(profile('nlh', 100, { 'pf.pfr': [100, 20] }), { 'pf.pfr': [Number.NaN, 20] }, 'pfr')?.pct
    ).toBe(20);
  });

  it('REVIEW L1: a raw count row (a shove, a versus row) never prints 100% from one opportunity', () => {
    expect(buildPlayerHudCountStat('shove', 'Shove', 1, 1, {})).toEqual({
      id: 'shove',
      label: 'Shove',
      pct: null,
      n: 1,
      tone: null,
      trend: null,
      mid: null,
    });
    expect(buildPlayerHudCountStat('shove', 'Shove', 19, 19, {}).pct).toBe(null);
    expect(buildPlayerHudCountStat('shove', 'Shove', 20, 5, {})).toMatchObject({ pct: 25, n: 20 });
    // with a population prior for the same event the shrunk rate prints from the first opportunity
    expect(
      buildPlayerHudCountStat(
        'vsThreeBet',
        '3-Bet Your Open',
        1,
        1,
        { 'pf.3bet': [0.1, 10] },
        'pf.3bet'
      )
    ).toMatchObject({ pct: 18.2, n: 1, mid: 10 });
  });

  it('no evidence: the prior when the population has one, null when it has none; never a tone', () => {
    const p = profile('nlh', 0, {});
    expect(one(p, { 'pf.3bet': [0.08, 30] }, 'threeBet')).toEqual({
      id: 'threeBet',
      label: '3-Bet',
      pct: 8,
      n: 0,
      tone: null,
      trend: null,
      mid: 8,
    });
    expect(one(p, {}, 'threeBet')?.pct).toBe(null);
  });

  it('a count with more hits than opportunities is read as every opportunity hit, never above 100%', () => {
    const p = profile('nlh', 40, { 'sd.wsd': [28, 40] });
    // n = 28, h = min(28, 40) = 28: 100%, not 142.9%
    expect(one(p, {}, 'wsd')?.pct).toBe(100);
    expect(one(p, { 'sd.wsd': [0.5, 20] }, 'wsd')?.pct).toBe(79.2);
  });
});

describe('the player HUD builder: aggression is the pooled bet-or-raise rate', () => {
  it('sums the shrunk numerators and denominators of its parts', () => {
    expect([...PLAYER_HUD_AGGRESSION_STATS]).toEqual([
      'f.betCk',
      't.betCk',
      'r.betCk',
      'f.rBet',
      't.rBet',
      'r.rBet',
    ]);
    const p = profile('nlh', 300, { 'f.betCk': [40, 20], 'f.rBet': [20, 2] });
    // not every part has a population prior: the raw pooled rate (20 + 2) / (40 + 20) = 36.67%, nothing invented
    const partial = one(p, { 'f.betCk': [0.4, 10], 'f.rBet': [0.1, 30] }, 'af');
    expect(partial).toEqual({
      id: 'af',
      label: 'Agg',
      pct: 36.7,
      n: 60,
      tone: null,
      trend: null,
      // not every part has a prior: no pooled middle
      mid: null,
    });
    // with every part's prior: (20 + 4) + 3 + 3 + (2 + 3) + 3 + 3 = 41 over (40 + 10) + 10 + 10 + (20 + 30) + 30 + 30
    // = 180: 22.78%. pooled prior = 19 / 120 = 15.83%; margin max(3, 3.17) points; 22.78 - 15.83 = 6.9 -> high
    const priors: HudPriors = {
      'f.betCk': [0.4, 10],
      't.betCk': [0.3, 10],
      'r.betCk': [0.3, 10],
      'f.rBet': [0.1, 30],
      't.rBet': [0.1, 30],
      'r.rBet': [0.1, 30],
    };
    expect(one(p, priors, 'af')).toEqual({
      id: 'af',
      label: 'Agg',
      pct: 22.8,
      n: 60,
      tone: 'high',
      trend: null,
      // the pooled prior 19 / 120
      mid: 15.8,
    });
  });
});

describe('the player HUD builder: exact lifetime counters', () => {
  const xc = {
    'f.cbr.hu.small.opps': 6,
    'f.cbr.hu.small.fold': 3,
    'f.cbr.hu.small.call': 2,
    'f.cbr.hu.small.raise': 1,
    'f.cbr.mw.pot.opps': 4,
    'f.cbr.mw.pot.fold': 3,
    'f.cbr.mw.pot.shortAllIn': 1,
    'pf.vpip.sh.opps': 80,
    'pf.vpip.sh.hits': 40,
    'pf.vpip.hu.opps': 20,
    'pf.vpip.hu.hits': 18,
    'pf.bvo.sh.opps': 10,
    'pf.bvo.sh.fold': 7,
    'pf.bvo.hu.opps': 10,
    'pf.bvo.hu.fold': 1,
  };
  const priors: HudPriors = {
    'f.fBet': [0.5, 10],
    'f.cBet': [0.4, 10],
    'f.rBet': [0.1, 10],
    'pf.vpip': [0.3, 20],
  };
  const p = profile('nlh', 100, {}, {}, xc);

  it('answers to a flop continuation bet, overall and by size, with the parent prior', () => {
    // fold: 6 of 10, (6 + 5) / 20 = 55%; call (short all-in counted as a call): 3 of 10, (3 + 4) / 20 = 35%
    // raise: 1 of 10, (1 + 1) / 20 = 10%
    expect(one(p, priors, 'foldToCbetFlop')).toMatchObject({ pct: 55, n: 10, trend: null });
    expect(one(p, priors, 'callCbetFlop')).toMatchObject({ pct: 35, n: 10 });
    expect(one(p, priors, 'raiseCbetFlop')).toMatchObject({ pct: 10, n: 10 });
    // small: fold 3 of 6, (3 + 5) / 16 = 50%; pot: fold 3 of 4, (3 + 5) / 14 = 57.14%
    expect(one(p, priors, 'foldToCbetFlopSmall')).toMatchObject({ pct: 50, n: 6 });
    expect(one(p, priors, 'foldToCbetFlopPot')).toMatchObject({ pct: 57.1, n: 4 });
    expect(one(p, priors, 'callCbetFlopPot')).toMatchObject({ pct: 35.7, n: 4 });
  });

  it('the table-size split and the blind facing a raise', () => {
    // 6-max VPIP 40 of 80: (40 + 20 x 0.3) / 100 = 46%; heads up 18 of 20: (18 + 6) / 40 = 60%
    expect(one(p, priors, 'vpipSh')).toMatchObject({ pct: 46, n: 80, tone: 'high' });
    expect(one(p, priors, 'vpipHu')).toMatchObject({ pct: 60, n: 20 });
    // no parent prior: the raw 8 of 20 = 40%, no tone
    expect(one(p, priors, 'blindFoldToRaise')).toEqual({
      id: 'blindFoldToRaise',
      label: 'BFR',
      pct: 40,
      n: 20,
      tone: null,
      trend: null,
      mid: null,
    });
  });

  it('a profile built before the counters existed leaves those statistics out, never as zero', () => {
    const old = profile('nlh', 100, { 'pf.vpip': [100, 30] });
    expect(old.xc).toBeUndefined();
    expect(one(old, priors, 'foldToCbetFlop')).toBe(null);
    expect(one(old, priors, 'vpipSh')).toBe(null);
    const ids = buildPlayerHudGroups(old, priors, 'cash', AT).flatMap((g) =>
      g.stats.map((s) => s.id)
    );
    expect(ids).toContain('vpip');
    expect(ids.some((id) => /Cbet|Hu$|Sh$|Fr$|blindFold/.test(id) && id !== 'cbetFlop')).toBe(
      false
    );
  });
});

describe('the player HUD builder: the plate', () => {
  it("Hold'em prints VPIP, PFR, 3-Bet, Aggression; Omaha prints VPIP, PFR, 3-Bet, WTSD; in every format", () => {
    for (const format of FORMATS) {
      expect(playerHudPlateIds('nlh', format)).toEqual(['vpip', 'pfr', 'threeBet', 'af']);
      expect(playerHudPlateIds('plo4', format)).toEqual(['vpip', 'pfr', 'threeBet', 'wtsd']);
      expect(playerHudPlateIds('plo5', format)).toEqual(['vpip', 'pfr', 'threeBet', 'wtsd']);
    }
  });

  it('builds the seat: hands, confidence and the four statistics in order', () => {
    const p = profile('plo5', 250, {
      'pf.vpip': [200, 100],
      'pf.pfr': [200, 40],
      'pf.3bet': [80, 8],
      'sd.wtsd': [120, 36],
    });
    const seat = buildPlayerHudSeat(p, {}, 'cash', AT);
    expect(seat.hands).toBe(250);
    expect(seat.confidence).toBe(2);
    // no population priors here: the raw lifetime rates 100 / 200, 40 / 200, 8 / 80, 36 / 120
    expect(seat.plate.map((s) => [s.id, s.label, s.pct, s.n])).toEqual([
      ['vpip', 'VPIP', 50, 200],
      ['pfr', 'PFR', 20, 200],
      ['threeBet', '3-Bet', 10, 80],
      ['wtsd', 'WTSD', 30, 120],
    ]);
  });

  it('confidence: 0 none, 1 under 100 hands, 2 under 500, 3 from 500', () => {
    expect([0, 1, 99, 100, 499, 500, 50_000].map(playerHudConfidence)).toEqual([
      0, 1, 1, 2, 2, 3, 3,
    ]);
    expect(buildPlayerHudSeat(profile('nlh', 0, {}), {}, 'spin', AT)).toMatchObject({
      hands: 0,
      confidence: 0,
    });
  });
});

describe('the player HUD builder: the popup', () => {
  const p = profile(
    'nlh',
    600,
    {
      'pf.vpip': [600, 150],
      'pf.pfr': [600, 120],
      'pf.vpip@BTN': [100, 40],
      'pf.pfr@BTN': [100, 30],
      'f.cbet': [80, 48],
      't.barrel': [40, 20],
      'r.barrel': [20, 6],
      'sd.wtsd': [200, 50],
      'sd.wsd': [50, 26],
    },
    {},
    {
      'pf.vpip.fr.opps': 600,
      'pf.vpip.fr.hits': 150,
      'f.cbr.hu.half.opps': 5,
      'f.cbr.hu.half.fold': 2,
    }
  );
  const groups = buildPlayerHudGroups(p, {}, 'tournament', AT);
  const ids = (g: string) => groups.find((x) => x.id === g)?.stats.map((s) => s.id);

  it('groups in order: Preflop, Postflop, Showdown, Position', () => {
    expect(groups.map((g) => [g.id, g.label])).toEqual([
      ['preflop', 'Preflop'],
      ['postflop', 'Postflop'],
      ['showdown', 'Showdown'],
      ['position', 'Position'],
    ]);
  });

  it('preflop carries the table sizes he has played; postflop the sizes he has faced', () => {
    expect(ids('preflop')).toEqual([
      'vpip',
      'pfr',
      'threeBet',
      'foldTo3Bet',
      'fourBet',
      'open',
      'limp',
      'coldCall',
      'blindFoldToRaise',
      'vpipFr',
    ]);
    expect(ids('postflop')).toEqual([
      'cbetFlop',
      'barrelTurn',
      'barrelRiver',
      'foldToCbetFlop',
      'callCbetFlop',
      'raiseCbetFlop',
      'foldToCbetFlopHalf',
      'callCbetFlopHalf',
      'raiseCbetFlopHalf',
      'af',
    ]);
    expect(ids('showdown')).toEqual(['wtsd', 'wsd']);
    expect(ids('position')).toEqual(['vpipBTN', 'pfrBTN']);
  });

  it('exact percentages in the popup', () => {
    const by = new Map(groups.flatMap((g) => g.stats).map((s) => [s.id, s]));
    // no population priors here: the raw lifetime rates 48 / 80, 20 / 40, 6 / 20, 50 / 200, 26 / 50
    expect(by.get('cbetFlop')?.pct).toBe(60);
    expect(by.get('barrelTurn')?.pct).toBe(50);
    expect(by.get('barrelRiver')?.pct).toBe(30);
    expect(by.get('wtsd')?.pct).toBe(25);
    expect(by.get('wsd')?.pct).toBe(52);
    expect(by.get('wtsd')?.label).toBe('Went To Showdown');
    expect(by.get('wsd')?.label).toBe('Won At Showdown');
    // 150 / 600
    expect(by.get('vpipFr')).toMatchObject({ pct: 25, n: 600, label: 'VPIP Full Ring' });
    // 2 of 5 with no prior: under the floor, so the sample and no rate
    expect(by.get('foldToCbetFlopHalf')).toMatchObject({
      pct: null,
      n: 5,
      label: 'Fold To Half Pot C-Bet',
    });
  });

  it('the same groups for every format, and an empty group is left out', () => {
    for (const format of FORMATS)
      expect(buildPlayerHudGroups(p, {}, format, AT).map((g) => g.id)).toEqual(
        groups.map((g) => g.id)
      );
    const bare = buildPlayerHudGroups(
      profile('plo4', 5, { 'pf.vpip': [5, 2] }, {}, {}),
      {},
      'cash',
      AT
    );
    expect(bare.map((g) => g.id)).toEqual(['preflop', 'postflop', 'showdown']);
  });
});

describe('the player HUD builder: every source is a real registry id', () => {
  it('names only statistics in HUD_STATS and counters in HUD_EXACT_COUNTERS', () => {
    const stats = new Set(HUD_STATS);
    const counters = new Set(HUD_EXACT_COUNTERS);
    for (const s of PLAYER_HUD_STAT_SPECS) {
      const src = s.source;
      if (src.kind === 'stat') expect(stats.has(src.stat), `${s.id}: ${src.stat}`).toBe(true);
      else if (src.kind === 'pool')
        for (const st of src.stats) expect(stats.has(st), `${s.id}: ${st}`).toBe(true);
      else {
        for (const k of [...src.hits, ...src.opps])
          expect(counters.has(k), `${s.id}: ${k}`).toBe(true);
        if (src.prior) expect(stats.has(src.prior), `${s.id}: ${src.prior}`).toBe(true);
      }
    }
    expect(new Set(PLAYER_HUD_STAT_SPECS.map((s) => s.id)).size).toBe(PLAYER_HUD_STAT_SPECS.length);
  });

  it('every label a player reads has The First Letter Of Every Word Capitalized and no em dash', () => {
    for (const s of PLAYER_HUD_STAT_SPECS)
      for (const text of [s.label, s.title]) {
        expect(text.includes('—'), text).toBe(false);
        for (const word of text.split(' ')) expect(word[0], text).toBe(word[0].toUpperCase());
      }
  });

  it('the plate label of the showdown win rate is words: Won At SD, and no label carries a currency sign', () => {
    const wsd = PLAYER_HUD_STAT_SPECS.find((x) => x.id === 'wsd');
    expect([wsd?.label, wsd?.title]).toEqual(['Won At SD', 'Won At Showdown']);
    for (const s of PLAYER_HUD_STAT_SPECS)
      for (const text of [s.label, s.title]) expect(/[$\u00a3\u20ac]/.test(text), text).toBe(false);
  });

  it('prints no advice: a label is the name of a rate', () => {
    for (const s of PLAYER_HUD_STAT_SPECS)
      expect(/should|recommend|exploit|\bplay\b|\btry\b/i.test(`${s.label} ${s.title}`)).toBe(
        false
      );
  });
});
