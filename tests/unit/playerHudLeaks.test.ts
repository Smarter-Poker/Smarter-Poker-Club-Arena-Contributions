/**
 * The Smarter HUD study lane (2026-12-03): leak detection over a player's own packet, the leak-to-training
 * map, and the service that reads the packet. docs/player-hud/LEAKS.md documents the thresholds these pin.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  detectLeaks,
  evaluateLeakRule,
  LEAK_MAX_ROWS,
  LEAK_MIN_CONFIDENCE,
  LEAK_MIN_HANDS,
  LEAK_RULES,
  type LeakFamily,
  type LeakRule,
} from '../../src/services/playerHud/leaks/detectLeaks';
import {
  LEAK_TRAINING,
  TRAINING_DESTINATIONS,
  WORLD_HUB_GAME_SOURCE,
  TRAINING_HUB,
  trainingPathForLeak,
} from '../../src/services/playerHud/leaks/leakTraining';
import { fetchOwnHudPacket, isOwnHudPacket } from '../../src/services/playerHud/leaks/leaksService';
import type {
  PlayerHudFormat,
  PlayerHudPlayerPacket,
  PlayerHudStat,
  PlayerHudTone,
} from '../../src/services/playerHud/playerHudTypes';

const ROOT = resolve(__dirname, '../..');

const stat = (
  id: string,
  pct: number | null,
  n: number,
  tone: PlayerHudTone | null = null
): PlayerHudStat => ({ id, label: id, pct, n, tone, trend: null });

/** A packet whose every rate sits on its reference middle, with a deep sample. */
function packet(
  overrides: Partial<PlayerHudPlayerPacket> = {},
  stats: PlayerHudStat[] = []
): PlayerHudPlayerPacket {
  const base: PlayerHudStat[] = [
    stat('vpip', 24, 5000),
    stat('pfr', 18, 5000),
    stat('threeBet', 7, 2000),
    stat('foldToThreeBet', 55, 400),
    stat('foldToCbetFlop', 45, 600),
    stat('wtsd', 27, 1500),
    stat('shove', 30, 300),
  ];
  const byId = new Map(base.map((s) => [s.id, s]));
  for (const s of stats) byId.set(s.id, s);
  return {
    v: 1,
    userId: 'u-1',
    family: 'nlh',
    format: 'cash',
    access: 'vip',
    hands: 5000,
    confidence: 3,
    groups: [{ id: 'all', label: 'All', stats: [...byId.values()] }],
    ...overrides,
  };
}

const FAMILY: LeakFamily = 'nlh';

/** The statistics that make exactly this rule fire, `over` points past its line, on an NLH packet. */
function firing(rule: LeakRule, over = 0, n = rule.minOpportunities): PlayerHudStat[] {
  const id = rule.statIds[0];
  if (rule.against) {
    const vpip = 40;
    return [
      stat(rule.against.statIds[0], vpip, rule.against.minOpportunities),
      stat(id, vpip - rule.against.gap[FAMILY] - over, n),
    ];
  }
  // A rule that speaks on the engine's read has no numeric line: short of it means the engine says 'mid'.
  if (rule.needsEngineTone) return [stat(id, 8, n, over < 0 ? 'mid' : rule.direction)];
  const mid = rule.mid[FAMILY] as number;
  const value = rule.direction === 'high' ? mid + rule.margin + over : mid - rule.margin - over;
  return [stat(id, value, n)];
}

const formatFor = (rule: LeakRule): PlayerHudFormat => rule.formats[0];

describe('the baseline packet', () => {
  it('has no leak: every rate sits on its middle', () => {
    expect(detectLeaks(packet())).toEqual({ status: 'clear', hands: 5000, leaks: [] });
    expect(detectLeaks(packet({ format: 'tournament' })).status).toBe('clear');
  });
});

describe.each(LEAK_RULES.map((rule) => [rule.id, rule] as const))('leak rule %s', (_id, rule) => {
  const format = formatFor(rule);

  it('fires exactly on its line (the boundary is inclusive)', () => {
    const leak = evaluateLeakRule(rule, packet({ format }, firing(rule, 0)));
    expect(leak).not.toBeNull();
    expect(leak?.id).toBe(rule.id);
    expect(leak?.sample).toBe(rule.minOpportunities);
    expect(leak?.statLabel).toBe(rule.statLabel);
  });

  it('does not fire just short of its line', () => {
    expect(evaluateLeakRule(rule, packet({ format }, firing(rule, -0.1)))).toBeNull();
  });

  it('does not fire one opportunity short of its sample', () => {
    const thin = firing(rule, 5, rule.minOpportunities - 1);
    expect(evaluateLeakRule(rule, packet({ format }, thin))).toBeNull();
  });

  it('does not fire when the rate is unknown', () => {
    const unknown = firing(rule, 5).map((s) =>
      s.id === rule.statIds[0] ? { ...s, pct: null } : s
    );
    expect(evaluateLeakRule(rule, packet({ format }, unknown))).toBeNull();
  });

  it('does not fire when the engine places the rate in the middle of its population', () => {
    const calm = firing(rule, 5).map((s) =>
      s.id === rule.statIds[0] ? { ...s, tone: 'mid' as const } : s
    );
    expect(evaluateLeakRule(rule, packet({ format }, calm))).toBeNull();
  });

  it('writes one Title Case sentence with the numbers and no instruction', () => {
    const leak = evaluateLeakRule(rule, packet({ format }, firing(rule, 5)));
    const text = `${leak?.title} ${leak?.description}`;
    expect(leak?.description).toMatch(/\d+\.\d%/);
    expect(leak?.description.trim().endsWith('.')).toBe(true);
    expect(leak?.description.match(/\.(\s|$)/g)?.length).toBe(1);
    expect(text).not.toMatch(
      /\b(should|must|try|consider|start|stop|fold more|call more|raise more)\b/i
    );
    expect(text).not.toContain('\u2014');
    for (const word of text.split(/\s+/)) {
      if (/^[a-z]/.test(word)) throw new Error(`not Title Case: "${word}" in "${text}"`);
    }
  });

  it('is silent in a format it is not written for', () => {
    const other = (['cash', 'tournament', 'sng', 'spin', 'satellite'] as const).find(
      (f) => !rule.formats.includes(f)
    );
    if (!other) return;
    expect(evaluateLeakRule(rule, packet({ format: other }, firing(rule, 5)))).toBeNull();
  });

  it('has a training destination', () => {
    expect(LEAK_TRAINING[rule.id]).toBeDefined();
  });
});

describe('detectLeaks', () => {
  const vpipHigh = LEAK_RULES.find((r) => r.id === 'vpipHigh') as LeakRule;

  it('says nothing on a thin packet, whatever the rates', () => {
    const loud = [stat('vpip', 80, 5000), stat('wtsd', 60, 5000)];
    const short = detectLeaks(packet({ hands: LEAK_MIN_HANDS - 1 }, loud));
    expect(short).toEqual({ status: 'thin', hands: LEAK_MIN_HANDS - 1, handsNeeded: 1, leaks: [] });
    const unsure = detectLeaks(
      packet({ confidence: (LEAK_MIN_CONFIDENCE - 1) as 0 | 1 | 2 | 3 }, loud)
    );
    expect(unsure.status).toBe('thin');
    expect(detectLeaks(null).status).toBe('thin');
    expect(detectLeaks(undefined)).toMatchObject({ hands: 0, handsNeeded: LEAK_MIN_HANDS });
  });

  it('analyses exactly at the hand and confidence floors', () => {
    const at = detectLeaks(
      packet({ hands: LEAK_MIN_HANDS, confidence: LEAK_MIN_CONFIDENCE as 2 }, firing(vpipHigh, 3))
    );
    expect(at.status).toBe('leaks');
  });

  it('reports the statistic, the value, the middle and the sample', () => {
    const report = detectLeaks(packet({}, [stat('vpip', 41, 1240), stat('pfr', 30, 1240)]));
    expect(report.status).toBe('leaks');
    expect(report.leaks[0]).toMatchObject({
      id: 'vpipHigh',
      statId: 'vpip',
      statLabel: 'VPIP',
      value: 41,
      populationMid: 24,
      sample: 1240,
      direction: 'high',
    });
    expect(report.leaks[0].description).toBe(
      'You Put Chips In Before The Flop In 41.0% Of Hands, Against A Typical 24.0%.'
    );
  });

  it('ranks by distance past the line and shows at most five', () => {
    const report = detectLeaks(
      packet({ format: 'tournament' }, [
        stat('vpip', 60, 5000), // 36 past a middle of 24, margin 12: score 3
        stat('pfr', 10, 5000), // gap 50 against a line of 16
        stat('threeBet', 1, 2000),
        stat('foldToThreeBet', 80, 400),
        stat('foldToCbetFlop', 75, 600),
        stat('wtsd', 45, 1500),
        stat('shove', 5, 300, 'low'),
      ])
    );
    expect(report.status).toBe('leaks');
    expect(report.leaks).toHaveLength(LEAK_MAX_ROWS);
    const scores = report.leaks.map((l) => l.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    expect(report.leaks[0].id).toBe('passivePreflop');
  });

  it('uses the family reference middle, and a live middle when the caller has one', () => {
    // 40% is past the NLH line (36) and short of the PLO5 line (52).
    expect(
      detectLeaks(packet({ family: 'nlh' }, [stat('vpip', 40, 5000), stat('pfr', 30, 5000)])).status
    ).toBe('leaks');
    expect(
      detectLeaks(packet({ family: 'plo5' }, [stat('vpip', 40, 5000), stat('pfr', 22, 5000)]))
        .status
    ).toBe('clear');
    const live = detectLeaks(packet({}, [stat('vpip', 40, 5000), stat('pfr', 30, 5000)]), {
      populationMid: { vpip: 35 },
    });
    expect(live.status).toBe('clear');
    const liveLeak = detectLeaks(packet({}, [stat('vpip', 50, 5000), stat('pfr', 40, 5000)]), {
      populationMid: { vpip: 35 },
    });
    expect(liveLeak.leaks[0]?.populationMid).toBe(35);
  });

  it("uses the packet's own mid in place of the written reference figure, and keeps the figure as fallback", () => {
    const withMid = (id: string, pct: number, n: number, mid: number | null): PlayerHudStat => ({
      ...stat(id, pct, n),
      mid,
    });
    // 40% VPIP: past the written NLH line (24 + 12) but inside the line of a population whose middle is 35
    const loosePool = detectLeaks(
      packet({}, [withMid('vpip', 40, 5000, 35), stat('pfr', 30, 5000)])
    );
    expect(loosePool.status).toBe('clear');
    // 30% VPIP: inside the written line, past the line of a population whose middle is 15
    const tightPool = detectLeaks(
      packet({}, [withMid('vpip', 30, 5000, 15), stat('pfr', 25, 5000)])
    );
    expect(tightPool.leaks[0]).toMatchObject({
      id: 'vpipHigh',
      populationMid: 15,
      midSource: 'packet',
    });
    expect(tightPool.leaks[0].description).toBe(
      'You Put Chips In Before The Flop In 30.0% Of Hands, Against A Typical 15.0%.'
    );
    // mid null or absent (an older engine, or no population figure): the written figure stands
    for (const s of [withMid('vpip', 41, 5000, null), stat('vpip', 41, 5000)]) {
      const fallback = detectLeaks(packet({}, [s, stat('pfr', 30, 5000)]));
      expect(fallback.leaks[0]).toMatchObject({ populationMid: 24, midSource: 'reference' });
    }
    // a middle the caller passes still comes first
    const caller = detectLeaks(packet({}, [withMid('vpip', 60, 5000, 15), stat('pfr', 50, 5000)]), {
      populationMid: { vpip: 40 },
    });
    expect(caller.leaks[0]).toMatchObject({ populationMid: 40, midSource: 'caller' });
    // a family with no written figure speaks once the packet carries a middle
    expect(
      detectLeaks(packet({ family: 'ofc' }, [withMid('vpip', 70, 5000, 30)])).leaks[0]
    ).toMatchObject({ id: 'vpipHigh', populationMid: 30, midSource: 'packet' });
    // a mid that is not a finite number is ignored
    const junk = { ...stat('vpip', 41, 5000), mid: Number.NaN } as PlayerHudStat;
    expect(detectLeaks(packet({}, [junk, stat('pfr', 30, 5000)])).leaks[0].midSource).toBe(
      'reference'
    );
  });

  it('is silent for a family it has no middle for, unless a live middle is supplied', () => {
    const unknownFamily = packet({ family: 'ofc' }, [stat('vpip', 70, 5000)]);
    expect(detectLeaks(unknownFamily).status).toBe('clear');
    expect(detectLeaks(unknownFamily, { populationMid: { vpip: 30 } }).status).toBe('leaks');
  });

  it('never reports both showdown leaks at once', () => {
    for (const value of [5, 27, 60]) {
      const ids = detectLeaks(packet({}, [stat('wtsd', value, 1500)])).leaks.map((l) => l.id);
      expect(ids.filter((id) => id.startsWith('showdown')).length).toBeLessThanOrEqual(1);
    }
  });

  it('scores short-stack shove bands against the reference middle while keeping unbanded shove tone-gated', () => {
    // Unbanded shove counts 100 BB deep-stack opens too: with tone: null it stays silent.
    const unbanded = detectLeaks(
      packet({ format: 'tournament' }, [{ ...stat('shove', 3.0, 200, null), mid: null }])
    );
    expect(unbanded.status).toBe('clear');

    // Short-stack band shoveUnder10 fires against reference mid 38 - 18 = 20 and links to mtt-001.
    const under10 = detectLeaks(
      packet({ format: 'tournament' }, [{ ...stat('shoveUnder10', 12.0, 45, null), mid: null }])
    );
    expect(under10.status).toBe('leaks');
    expect(under10.leaks[0]).toMatchObject({
      id: 'shortShoveLow',
      statId: 'shoveUnder10',
      populationMid: 38,
      midSource: 'reference',
      sample: 45,
    });
    expect(trainingPathForLeak(under10.leaks[0].id)).toBe(
      '/hub/training/play/mtt-001?source=club-arena-leaks&leak=shortShoveLow'
    );

    // 10-15 BB band also scores against the reference middle when shoveUnder10 is absent.
    const band10To15 = detectLeaks(
      packet({ format: 'sng', family: 'plo4' }, [
        { ...stat('shove10To15', 14.0, 42, null), mid: null },
      ])
    );
    expect(band10To15.leaks[0]).toMatchObject({
      id: 'shortShoveLow',
      statId: 'shove10To15',
      populationMid: 34,
      midSource: 'reference',
    });

    // Unbanded shove still speaks when the engine marks tone: 'low', and never in cash games.
    const told = detectLeaks(packet({ format: 'tournament' }, [stat('shove', 2, 300, 'low')]));
    expect(told.leaks[0]).toMatchObject({ id: 'shortShoveLow', populationMid: null });
    expect(detectLeaks(packet({ format: 'cash' }, [stat('shove', 2, 300, 'low')])).status).toBe(
      'clear'
    );
  });

  it('reads a statistic by any of its accepted ids, preferring foldTo3Bet first', () => {
    const foldRule = LEAK_RULES.find((r) => r.id === 'foldToThreeBetHigh')!;
    expect(foldRule.statIds[0]).toBe('foldTo3Bet');
    const p = packet();
    p.groups[0].stats = p.groups[0].stats
      .filter((s) => s.id !== 'foldToThreeBet')
      .concat(stat('foldTo3Bet', 80, 400));
    expect(detectLeaks(p).leaks[0]).toMatchObject({
      id: 'foldToThreeBetHigh',
      statId: 'foldTo3Bet',
    });
  });

  it('survives a malformed packet without throwing', () => {
    const broken = { ...packet(), groups: [null, { id: 'x', label: 'x', stats: null }] };
    expect(detectLeaks(broken as unknown as PlayerHudPlayerPacket).status).toBe('clear');
  });
});

describe('the rule table', () => {
  it('has unique ids, a positive sample floor and a format on every row', () => {
    expect(new Set(LEAK_RULES.map((r) => r.id)).size).toBe(LEAK_RULES.length);
    for (const rule of LEAK_RULES) {
      expect(rule.minOpportunities).toBeGreaterThanOrEqual(40);
      expect(rule.formats.length).toBeGreaterThan(0);
      expect(rule.statIds.length).toBeGreaterThan(0);
    }
  });

  it('is documented row for row in docs/player-hud/LEAKS.md', () => {
    const doc = readFileSync(join(ROOT, 'docs/player-hud/LEAKS.md'), 'utf8');
    for (const rule of LEAK_RULES) {
      expect(doc).toContain(`\`${rule.id}\``);
      expect(doc).toContain(rule.title);
    }
    expect(doc).toContain(String(LEAK_MIN_HANDS));
  });
});

describe('leak to training', () => {
  /** Shipped source outside this lane: the route must already be linked from there. */
  it('every destination is a World Hub path already linked from shipped code, or a named World Hub game', () => {
    for (const destination of TRAINING_DESTINATIONS) {
      expect(destination.path.startsWith('/hub/')).toBe(true);
      expect(destination.path.startsWith('/hub/club-arena')).toBe(false);
      // Exactly one proof: a witness here, or a World Hub game id.
      expect(Boolean(destination.witness) !== Boolean(destination.worldHubGameId)).toBe(true);
      if (destination.worldHubGameId) {
        expect(destination.worldHubGameId).toMatch(/^[a-z0-9-]+$/);
        expect(destination.path).toBe(`/hub/training/play/${destination.worldHubGameId}`);
        continue;
      }
      const witness = destination.witness as string;
      expect(witness).not.toMatch(/playerHud|stats\/leaks/);
      const file = join(ROOT, witness);
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file, 'utf8')).toMatch(
        new RegExp(`['"\`]${destination.path.replace(/[/-]/g, '\\$&')}['"\`]`)
      );
    }
  });

  it('every World Hub game is documented in LEAKS.md with its id', () => {
    const doc = readFileSync(join(ROOT, 'docs/player-hud/LEAKS.md'), 'utf8');
    expect(doc).toContain(WORLD_HUB_GAME_SOURCE);
    for (const destination of TRAINING_DESTINATIONS) {
      if (destination.worldHubGameId) expect(doc).toContain(`\`${destination.path}\``);
    }
  });

  it('no leak falls back to the general hub any more', () => {
    for (const rule of LEAK_RULES) expect(LEAK_TRAINING[rule.id]).not.toBe(TRAINING_HUB);
  });

  it('every leak maps to a listed destination, and nothing outside the list is used', () => {
    for (const rule of LEAK_RULES) {
      expect(TRAINING_DESTINATIONS).toContain(LEAK_TRAINING[rule.id]);
    }
    expect(Object.keys(LEAK_TRAINING).sort()).toEqual(LEAK_RULES.map((r) => r.id).sort());
  });

  it('builds the path with the leak as a query, never a new route', () => {
    expect(trainingPathForLeak('vpipHigh')).toBe(
      '/hub/training/preflop-charts?source=club-arena-leaks&leak=vpipHigh'
    );
    expect(trainingPathForLeak('shortShoveLow')).toBe(
      '/hub/training/play/mtt-001?source=club-arena-leaks&leak=shortShoveLow'
    );
  });
});

describe('fetchOwnHudPacket', () => {
  const ok = packet();
  const respond = (status: number, body: unknown) =>
    vi.fn(async () => new Response(body === undefined ? null : JSON.stringify(body), { status }));
  const getToken = async () => 'token-1';

  it('posts to /hud/me on the engine with the bearer token and the format', async () => {
    const fetchImpl = respond(200, ok);
    const result = await fetchOwnHudPacket(
      { format: 'tournament' },
      { fetchImpl: fetchImpl as unknown as typeof fetch, getToken, baseUrl: 'https://engine.test' }
    );
    expect(result).toEqual({ status: 'ok', packet: ok });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://engine.test/hud/me');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer token-1');
    expect(JSON.parse(init.body as string)).toEqual({ format: 'tournament' });
  });

  it('reads 404 as not available', async () => {
    const fetchImpl = respond(404, { error: 'not found' });
    expect(
      await fetchOwnHudPacket(
        { format: 'cash' },
        { fetchImpl: fetchImpl as unknown as typeof fetch, getToken }
      )
    ).toEqual({ status: 'unavailable' });
  });

  it('asks nothing without a signed-in player', async () => {
    const fetchImpl = respond(200, ok);
    expect(
      await fetchOwnHudPacket(
        { format: 'cash' },
        { fetchImpl: fetchImpl as unknown as typeof fetch, getToken: async () => null }
      )
    ).toEqual({ status: 'unavailable' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('keeps "could not tell" apart from "not available", and never retries', async () => {
    for (const fetchImpl of [
      respond(500, {}),
      respond(401, {}),
      respond(200, { v: 99 }),
      respond(200, undefined),
      vi.fn(async () => {
        throw new Error('offline');
      }),
    ]) {
      expect(
        await fetchOwnHudPacket(
          { format: 'cash' },
          { fetchImpl: fetchImpl as unknown as typeof fetch, getToken }
        )
      ).toEqual({ status: 'unknown' });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
  });

  it('accepts only the contract packet shape', () => {
    expect(isOwnHudPacket(ok)).toBe(true);
    expect(isOwnHudPacket({ ...ok, v: 2 })).toBe(false);
    expect(isOwnHudPacket({ ...ok, groups: null })).toBe(false);
    expect(isOwnHudPacket(null)).toBe(false);
  });
});

describe('nothing in this lane names what kind of player a seat is', () => {
  const dirs = ['src/services/playerHud/leaks', 'src/components/stats/leaks'];
  const files = dirs.flatMap((dir) =>
    readdirSync(join(ROOT, dir)).map((name) => join(ROOT, dir, name))
  );

  it('no source or style carries a word that marks a seat (BRIEF hard rule 1)', () => {
    expect(files.length).toBeGreaterThanOrEqual(5);
    const banned = /\b(is_?horse|horses?|bots?|ai|house|sim|simulated)\b/i;
    for (const file of files) {
      const hit = readFileSync(file, 'utf8').match(banned);
      expect(hit ? `${file}: ${hit[0]}` : null).toBeNull();
    }
  });

  it('no source reads hole cards, a table subscription or the database', () => {
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      expect(source).not.toMatch(/postgres_changes|\.channel\(|supabase|hand_history|\.cards\b/);
      expect(source).not.toMatch(/:hover/);
      expect(source).not.toContain('\u2014');
    }
  });
});
