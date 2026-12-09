import React from 'react';
import { existsSync, readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';

import { BLIND_STRUCTURES } from '../../src/config/blindStructures';
import {
  DEEPSTACK_MIN_BB,
  TOURNAMENT_SMART_FILTERS,
  classifyTournamentBadges,
  extractFlightLabel,
  extractSeriesBaseName,
  groupMultiFlightSeries,
  matchesSmartFilter,
  type TournamentFilterInput,
  type TournamentSmartFilterId,
} from '../../src/utils/tournamentLobbyFilters';
import { CHIP_UNIT_CENTS } from '../../server/src/tournament/tournamentUnit';
import { describeMttStructure } from '../../server/src/tournament/mttStructureDescription';

// ── Scoped mocks for Wave K overlay & deal-review teardown tests ─────────────
const waveKMocks = vi.hoisted(() => ({
  bus: new Map<string, Set<(event: { type: string; payload: unknown }) => void>>(),
  stopFinalTableAudio: vi.fn(),
  stopHeadsUpAudio: vi.fn(),
  getTournamentDealReview: vi.fn(),
  requestTournamentDealReview: vi.fn(),
  castTournamentDealVote: vi.fn(),
  castLegacyTournamentDealVote: vi.fn(),
  cancelTournamentDealReview: vi.fn(),
}));

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    subscribe: (name: string, handler: (event: { type: string; payload: unknown }) => void) => {
      const set = waveKMocks.bus.get(name) ?? new Set();
      waveKMocks.bus.set(name, set);
      set.add(handler);
      return () => {
        set.delete(handler);
      };
    },
    emit: (name: string, payload: unknown) => {
      for (const handler of waveKMocks.bus.get(name) ?? []) {
        handler({ type: name, payload });
      }
    },
  },
}));

vi.mock('../../src/services/SoundService', () => ({
  soundService: {
    playTournamentFinalTable: () => waveKMocks.stopFinalTableAudio,
    playTournamentHeadsUp: () => waveKMocks.stopHeadsUpAudio,
  },
}));

vi.mock('../../src/services/TournamentDealService', () => ({
  getTournamentDealReview: (...args: unknown[]) => waveKMocks.getTournamentDealReview(...args),
  requestTournamentDealReview: (...args: unknown[]) =>
    waveKMocks.requestTournamentDealReview(...args),
  castTournamentDealVote: (...args: unknown[]) => waveKMocks.castTournamentDealVote(...args),
  castLegacyTournamentDealVote: (...args: unknown[]) =>
    waveKMocks.castLegacyTournamentDealVote(...args),
  cancelTournamentDealReview: (...args: unknown[]) =>
    waveKMocks.cancelTournamentDealReview(...args),
  formatDealCents: (cents: string) => {
    const value = BigInt(cents);
    const whole = value / 100n;
    const rem = value % 100n;
    return rem === 0n
      ? `${whole.toString()} Chips`
      : `${whole.toString()}.${rem.toString().padStart(2, '0')} Chips`;
  },
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: vi.fn(),
}));

import { FinalTableOverlay } from '../../src/components/tournament/FinalTableOverlay';
import { HeadsUpOverlay } from '../../src/components/tournament/HeadsUpOverlay';
import { HandForHandBanner } from '../../src/components/tournament/HandForHandBanner';
import TournamentDealReview from '../../src/components/tournament/TournamentDealReview';

const ROOT = resolve(__dirname, '../..');

// All 18 files created or modified across Wave K (K1 + K2 + K3).
const WAVE_K_CSS_FILES = [
  'src/pages/tournament/TournamentLobbyPage.module.css',
  'src/components/tournament/TournamentLobbyCard.module.css',
] as const;

const WAVE_K_CODE_FILES = [
  'src/utils/tournamentLobbyFilters.ts',
  'src/pages/tournament/TournamentLobbyPage.tsx',
  'src/components/tournament/TournamentLobbyCard.tsx',
  'src/pages/tournament/TournamentDetails.tsx',
  'src/components/tournament/details/DetailOverviewTab.tsx',
  'src/components/tournament/details/RewardsTab.tsx',
  'src/components/tournament/details/RankingTab.tsx',
  'src/components/tournament/details/UnionsTab.tsx',
  'src/components/tournament/MysteryBountyChest.tsx',
  'src/components/tournament/MysteryBountyPanel.tsx',
  'src/pages/tournament/TournamentResultsPage.tsx',
  'src/components/tournament/TournamentDealReview.tsx',
  'src/components/table/TournamentBreakScreen.tsx',
  'src/components/tournament/FinalTableOverlay.tsx',
  'src/components/tournament/HandForHandBanner.tsx',
  'src/components/tournament/HeadsUpOverlay.tsx',
] as const;

const WAVE_K_TIMER_FILES = [
  'src/pages/tournament/TournamentDetails.tsx',
  'src/components/tournament/MysteryBountyChest.tsx',
  'src/pages/tournament/TournamentResultsPage.tsx',
  'src/components/tournament/TournamentDealReview.tsx',
  'src/components/table/TournamentBreakScreen.tsx',
  'src/components/tournament/FinalTableOverlay.tsx',
  'src/components/tournament/HeadsUpOverlay.tsx',
] as const;

// ── Static scanning helpers matching scripts/ci/check-ui-text.mjs & check-ui-dollar.mjs ──
const EM_DASH_PATTERN = new RegExp(
  String.raw`[\u2014\u2013\u2015\u2012]|\\u201[2-5]|\\u\{201[2-5]\}|\\0{0,3}201[2-5](?![0-9a-fA-F])|&(?:m|n)dash;|&horbar;|&#(?:8210|8211|8212|8213);|&#x201[2-5];`,
  'i'
);

const REGEX_LITERAL_PATTERN =
  /(^|[=(,[:!&|?{;\n]|\breturn)(\s*)(\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[gimsuy]*)/g;

function maskCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

function stripCommentsAndDashRegexes(source: string, isCss: boolean): string {
  let out = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  if (!isCss) {
    out = out.replace(
      /(^|[^:])\/\/[^\n]*/g,
      (m, p1: string) => p1 + ' '.repeat(m.length - p1.length)
    );
    out = out.replace(REGEX_LITERAL_PATTERN, (m, pre: string, gap: string, body: string) =>
      EM_DASH_PATTERN.test(body) ? pre + gap + ' '.repeat(body.length) : m
    );
  }
  return out;
}

const DOLLARISH_PATTERN = /\$|&#0*36;|&#x0*24;|&dollar;|\\u0024|\\u\{0*24\}|\\x24|\uFF04|\uFE69/i;
const DOLLARISH_GLOBAL = new RegExp(DOLLARISH_PATTERN.source, 'gi');
const LOG_CALLEE_PATTERN = /^(?:console|logger|this\.logger|log)(?:\.|$)|(?:^|\.)reportError$/;
const SQL_TEXT_PATTERN = /\b(?:SELECT|FROM|INSERT INTO|UPDATE|WHERE|RETURNING)\b/;

function scanCodeForDollarCopy(rel: string, source: string): string[] {
  const out: string[] = [];
  if (!DOLLARISH_PATTERN.test(source)) return out;
  const ext = extname(rel);
  const kind = ext === '.tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, kind);

  const fold = (text: string) => text.replace(DOLLARISH_GLOBAL, '$$');
  const withoutBackRefs = (text: string) => text.replace(/\$(?:\d+|[&`'$]|<\w+>)/g, '');

  const isAllowed = (node: ts.Node, raw: string): boolean => {
    const text = fold(raw);
    for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
      if (ts.isTypeNode(p)) return true;
      if (ts.isCallExpression(p) || ts.isNewExpression(p)) {
        const callee = p.expression.getText(sf).replace(/\s+/g, '');
        if (LOG_CALLEE_PATTERN.test(callee)) return true;
        const args = p.arguments ?? [];
        const at = args.findIndex((a) => a.pos <= node.pos && node.end <= a.end);
        if (at >= 0 && /^RegExp$/.test(callee)) return true;
        if (at === 0 && /(?:^|\.)(?:replace|replaceAll)$/.test(callee)) return true;
        if (
          at === 1 &&
          /(?:^|\.)(?:replace|replaceAll)$/.test(callee) &&
          !withoutBackRefs(text).includes('$')
        ) {
          return true;
        }
      }
      if (ts.isBlock(p) || ts.isSourceFile(p)) break;
    }
    let rest = text.replace(/\\\$/g, '');
    if (SQL_TEXT_PATTERN.test(text)) rest = rest.replace(/\$\d+/g, '');
    return !rest.includes('$');
  };

  const visit = (n: ts.Node) => {
    let text: string | null = null;
    if (
      ts.isStringLiteral(n) ||
      ts.isNoSubstitutionTemplateLiteral(n) ||
      ts.isTemplateHead(n) ||
      ts.isTemplateMiddle(n) ||
      ts.isTemplateTail(n)
    ) {
      text = ts.isStringLiteral(n) ? n.getText(sf).slice(1, -1) : (n.rawText ?? n.text);
    } else if (ts.isJsxText(n)) {
      text = n.getText(sf);
    }
    if (text !== null && DOLLARISH_PATTERN.test(text) && !isAllowed(n, text)) {
      const { line } = sf.getLineAndCharacterOfPosition(n.getStart(sf));
      out.push(`${rel}:${line + 1}: ${text.replace(/\s+/g, ' ').trim()}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const FIXED_NOW = Date.parse('2026-12-02T18:00:00.000Z');

beforeEach(() => {
  waveKMocks.stopFinalTableAudio.mockReset();
  waveKMocks.stopHeadsUpAudio.mockReset();
  waveKMocks.getTournamentDealReview.mockReset();
  waveKMocks.requestTournamentDealReview.mockReset();
  waveKMocks.castTournamentDealVote.mockReset();
  waveKMocks.castLegacyTournamentDealVote.mockReset();
  waveKMocks.cancelTournamentDealReview.mockReset();
});

afterEach(() => {
  cleanup();
  waveKMocks.bus.clear();
  vi.useRealTimers();
});

// ═══════════════════════════════════════════════════════════════════════════════
// 1. TOURNAMENT_SMART_FILTERS — COPY & DEFINITION INVARIANTS
// ═══════════════════════════════════════════════════════════════════════════════

describe('TOURNAMENT_SMART_FILTERS contract', () => {
  it('defines all 9 unique smart filter options in strict Title Case with zero $ or em dashes', () => {
    const expectedIds: TournamentSmartFilterId[] = [
      'all',
      'mystery_bounty',
      'pko',
      'bba',
      'deepstack',
      'turbo',
      'plo',
      'late_reg_open',
      'multi_flight',
    ];
    expect(TOURNAMENT_SMART_FILTERS.map((f) => f.id)).toEqual(expectedIds);
    expect(new Set(TOURNAMENT_SMART_FILTERS.map((f) => f.id)).size).toBe(expectedIds.length);
    expect(DEEPSTACK_MIN_BB).toBe(150);

    for (const option of TOURNAMENT_SMART_FILTERS) {
      expect(option.label.length).toBeGreaterThan(0);
      expect(option.label).not.toContain('$');
      expect(EM_DASH_PATTERN.test(option.label)).toBe(false);
      // Every word segment (split by space or hyphen) begins with an uppercase letter.
      for (const word of option.label.split(/[\s-]+/)) {
        expect(word[0]).toBe(word[0].toUpperCase());
      }
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 2. classifyTournamentBadges & matchesSmartFilter — ALL FORMATS & SAFETY
// ═══════════════════════════════════════════════════════════════════════════════

describe('classifyTournamentBadges and matchesSmartFilter', () => {
  it('classifies Mystery Bounty events via flag, type, and title without leaking into PKO', () => {
    const byFlag: TournamentFilterInput = {
      id: 'mb-1',
      name: 'Sunday Championship',
      is_mystery_bounty: true,
    };
    const byType: TournamentFilterInput = {
      id: 'mb-2',
      name: 'Evening Event',
      type: 'mystery',
    };
    const byName: TournamentFilterInput = {
      id: 'mb-3',
      name: 'High Roller Mystery Bounty',
    };

    for (const event of [byFlag, byType, byName]) {
      const badges = classifyTournamentBadges(event, FIXED_NOW);
      expect(badges.isMysteryBounty).toBe(true);
      expect(badges.isPko).toBe(false);
      expect(matchesSmartFilter(event, 'mystery_bounty', FIXED_NOW)).toBe(true);
      expect(matchesSmartFilter(event, 'pko', FIXED_NOW)).toBe(false);
      expect(matchesSmartFilter(event, 'all', FIXED_NOW)).toBe(true);
    }
  });

  it('classifies PKO events via flag, type, and Progressive KO naming', () => {
    const pkoEvents: TournamentFilterInput[] = [
      { id: 'pko-1', name: 'Nightly Rumble', is_pko: true },
      { id: 'pko-2', name: 'Bounty Hunter', isPko: true },
      { id: 'pko-3', name: 'Daily Classic', type: 'pko' },
      { id: 'pko-4', name: 'Sunday PKO Freezeout' },
      { id: 'pko-5', name: 'Progressive KO Special' },
    ];

    for (const event of pkoEvents) {
      const badges = classifyTournamentBadges(event, FIXED_NOW);
      expect(badges.isPko).toBe(true);
      expect(matchesSmartFilter(event, 'pko', FIXED_NOW)).toBe(true);
    }
  });

  it('classifies BBA via explicit column, structure metadata, and title while honoring explicit false', () => {
    const explicitTrue: TournamentFilterInput = {
      name: 'Standard Event',
      big_blind_ante: true,
    };
    const explicitFalseOverride: TournamentFilterInput = {
      name: 'Sunday BBA Special',
      big_blind_ante: false,
      blind_structure: JSON.stringify([
        { level: 1, smallBlind: 25, bigBlind: 50, ante: 50, bigBlindAnte: true },
      ]),
    };
    const fromStructureFlag: TournamentFilterInput = {
      name: 'Classic MTT',
      blind_structure: JSON.stringify([
        { level: 1, smallBlind: 25, bigBlind: 50, ante: 50, anteType: 'big_blind_ante' },
      ]),
    };
    const fromName: TournamentFilterInput = {
      name: 'Nightly Big Blind Ante Deep',
    };

    expect(classifyTournamentBadges(explicitTrue, FIXED_NOW).isBba).toBe(true);
    expect(matchesSmartFilter(explicitTrue, 'bba', FIXED_NOW)).toBe(true);

    expect(classifyTournamentBadges(explicitFalseOverride, FIXED_NOW).isBba).toBe(false);
    expect(matchesSmartFilter(explicitFalseOverride, 'bba', FIXED_NOW)).toBe(false);

    expect(classifyTournamentBadges(fromStructureFlag, FIXED_NOW).isBba).toBe(true);
    expect(classifyTournamentBadges(fromName, FIXED_NOW).isBba).toBe(true);
  });

  it('computes startingBB with Math.trunc whole-chip math and classifies Deepstack cleanly', () => {
    // 15,000 / 100 = 150 BB -> Deepstack boundary
    const deepBoundary: TournamentFilterInput = {
      name: 'Sunday Major',
      starting_chips: 15000,
      blind_structure: JSON.stringify([
        { level: 0, isBreak: true, durationMinutes: 5, smallBlind: 0, bigBlind: 0, ante: 0 },
        { level: 1, smallBlind: 50, bigBlind: 100, ante: 10, durationMinutes: 12 },
      ]),
    };
    const deepBadges = classifyTournamentBadges(deepBoundary, FIXED_NOW);
    expect(deepBadges.startingBB).toBe(150);
    expect(deepBadges.isDeepstack).toBe(true);
    expect(matchesSmartFilter(deepBoundary, 'deepstack', FIXED_NOW)).toBe(true);

    // 10,000 / 150 = 66.666... -> truncated to 66 whole BB (never rounded up to 67)
    const truncated: TournamentFilterInput = {
      name: 'Midstack Event',
      starting_chips: 10000,
      structureFacts: describeMttStructure(
        [{ durationMinutes: 10, bigBlind: 150, isBreak: false }],
        10000
      ),
    };
    const truncBadges = classifyTournamentBadges(truncated, FIXED_NOW);
    expect(truncBadges.startingBB).toBe(66);
    expect(truncBadges.isDeepstack).toBe(false);
    expect(matchesSmartFilter(truncated, 'deepstack', FIXED_NOW)).toBe(false);

    // Deepstack via blind_speed or Monster Stack title even without structure
    expect(
      classifyTournamentBadges({ name: 'Weekend Classic', blind_speed: 'deep_stack' }, FIXED_NOW)
        .isDeepstack
    ).toBe(true);
    expect(classifyTournamentBadges({ name: 'Sunday Monster Stack' }, FIXED_NOW).isDeepstack).toBe(
      true
    );
  });

  it('guards startingBB against zero, null, undefined, NaN, Infinity, negative, and malformed JSON', () => {
    const invalidInputs: TournamentFilterInput[] = [
      {
        name: 'Zero Chips',
        starting_chips: 0,
        blind_structure: [{ smallBlind: 25, bigBlind: 50 }],
      },
      {
        name: 'Null Chips',
        starting_chips: null,
        blind_structure: [{ smallBlind: 25, bigBlind: 50 }],
      },
      { name: 'Undefined Chips', blind_structure: [{ smallBlind: 25, bigBlind: 50 }] },
      {
        name: 'NaN Chips',
        starting_chips: Number.NaN,
        blind_structure: [{ smallBlind: 25, bigBlind: 50 }],
      },
      {
        name: 'Infinity Chips',
        starting_chips: Number.POSITIVE_INFINITY,
        blind_structure: [{ smallBlind: 25, bigBlind: 50 }],
      },
      {
        name: 'Negative Chips',
        starting_chips: -5000,
        blind_structure: [{ smallBlind: 25, bigBlind: 50 }],
      },
      { name: 'Zero BB', starting_chips: 10000, blind_structure: [{ smallBlind: 0, bigBlind: 0 }] },
      {
        name: 'NaN BB',
        starting_chips: 10000,
        blind_structure: [{ smallBlind: 25, bigBlind: Number.NaN }],
      },
      {
        name: 'Infinity BB',
        starting_chips: 10000,
        blind_structure: [{ smallBlind: 25, bigBlind: Number.POSITIVE_INFINITY }],
      },
      { name: 'Malformed JSON', starting_chips: 10000, blind_structure: '[{broken json' },
      {
        name: 'Sub-One BB',
        starting_chips: 40,
        blind_structure: [{ smallBlind: 25, bigBlind: 50 }],
      },
    ];

    for (const input of invalidInputs) {
      const badges = classifyTournamentBadges(input, FIXED_NOW);
      expect(badges.startingBB).toBeNull();
      expect(Number.isNaN(badges.startingBB)).toBe(false);
    }
  });

  it('classifies Turbo / Hyper-Turbo and PLO / Omaha variants accurately', () => {
    const turboSamples: TournamentFilterInput[] = [
      { name: 'Quick Shot', is_turbo: true },
      { name: 'Speedy Event', blind_speed: 'turbo' },
      { name: 'Supersonic', blind_speed: 'hyper_turbo' },
      { name: 'Flash', blind_speed: 'hyper' },
      { name: 'Midnight Hyper-Turbo' },
    ];
    for (const t of turboSamples) {
      expect(classifyTournamentBadges(t, FIXED_NOW).isTurbo).toBe(true);
      expect(matchesSmartFilter(t, 'turbo', FIXED_NOW)).toBe(true);
    }

    const regularNlh: TournamentFilterInput = {
      name: 'Classic Holdem',
      game_type: 'NLH',
      blind_speed: 'regular',
    };
    expect(classifyTournamentBadges(regularNlh, FIXED_NOW).isTurbo).toBe(false);
    expect(classifyTournamentBadges(regularNlh, FIXED_NOW).isPlo).toBe(false);

    const ploSamples: TournamentFilterInput[] = [
      { name: 'Evening Event', game_type: 'PLO4' },
      { name: 'Five Card Battle', game_type: 'PLO5' },
      { name: 'Four Card Cup', gameType: 'OMAHA' },
      { name: 'Sunday PLO8 Championship' },
      { name: 'Pot Limit Omaha Hi-Lo' },
    ];
    for (const t of ploSamples) {
      expect(classifyTournamentBadges(t, FIXED_NOW).isPlo).toBe(true);
      expect(matchesSmartFilter(t, 'plo', FIXED_NOW)).toBe(true);
    }
  });

  it('delegates lateRegOpen to tournamentEntryWindowOpen across level cap, clock, finalized, and add-on', () => {
    // Open: running, current_level (0-based) < late_reg_levels, clock within 60m
    const openRunning: TournamentFilterInput = {
      name: 'Active MTT',
      status: 'running',
      current_level: 2,
      late_reg_levels: 6,
      late_reg_mins: 60,
      started_at: new Date(FIXED_NOW - 15 * 60_000).toISOString(),
      prize_pool_finalized: false,
    };
    expect(classifyTournamentBadges(openRunning, FIXED_NOW).lateRegOpen).toBe(true);
    expect(matchesSmartFilter(openRunning, 'late_reg_open', FIXED_NOW)).toBe(true);

    // Closed: 0-based level cap reached (current_level === late_reg_levels)
    const closedByLevel: TournamentFilterInput = {
      ...openRunning,
      current_level: 6,
    };
    expect(classifyTournamentBadges(closedByLevel, FIXED_NOW).lateRegOpen).toBe(false);

    // Closed: clock deadline passed even though level is still under cap
    const closedByClock: TournamentFilterInput = {
      ...openRunning,
      started_at: new Date(FIXED_NOW - 61 * 60_000).toISOString(),
    };
    expect(classifyTournamentBadges(closedByClock, FIXED_NOW).lateRegOpen).toBe(false);

    // Closed: prize pool finalized
    const closedFinalized: TournamentFilterInput = {
      ...openRunning,
      prize_pool_finalized: true,
    };
    expect(classifyTournamentBadges(closedFinalized, FIXED_NOW).lateRegOpen).toBe(false);

    // Closed: non-running statuses (registering, bagged, finished, cancelled)
    for (const status of ['registering', 'bagged', 'finished', 'cancelled']) {
      expect(classifyTournamentBadges({ ...openRunning, status }, FIXED_NOW).lateRegOpen).toBe(
        false
      );
    }

    // Open during add-on window before addon_period_ends_at
    const openAddOn: TournamentFilterInput = {
      name: 'Rebuy Plus Add-On',
      status: 'running',
      current_level: 8,
      late_reg_levels: 6,
      add_on_available: true,
      addon_period_started_at: new Date(FIXED_NOW - 10_000).toISOString(),
      addon_period_ends_at: new Date(FIXED_NOW + 45_000).toISOString(),
      prize_pool_finalized: false,
    };
    expect(classifyTournamentBadges(openAddOn, FIXED_NOW).lateRegOpen).toBe(true);
  });

  it('extracts normalized multi-flight labels and avoids falsely flagging single-day defaults', () => {
    expect(extractFlightLabel({ flight_label: 'day 1a' })).toBe('Day 1A');
    expect(extractFlightLabel({ flightLabel: 'flight b' })).toBe('Flight B');
    expect(extractFlightLabel({ flight_label: 'final day' })).toBe('Final Day');
    expect(extractFlightLabel({ flight_label: 'c' })).toBe('Flight C');
    expect(extractFlightLabel({ name: 'Main Event - Day 1B' })).toBe('Day 1B');
    expect(extractFlightLabel({ name: 'Series Championship (Day 2)' })).toBe('Day 2');
    expect(extractFlightLabel({ name: 'Winter Classic Flight D' })).toBe('Flight D');
    expect(extractFlightLabel({ name: 'Grand Finale Final Day' })).toBe('Final Day');

    // Multi-day DB metadata
    expect(extractFlightLabel({ is_multi_day: true, day_number: 1, flight_number: 2 })).toBe(
      'Day 1B'
    );
    expect(extractFlightLabel({ total_days: 2, day_number: 2 })).toBe('Day 2');
    expect(extractFlightLabel({ parent_tournament_id: 'day2-parent', flight_number: 'C' })).toBe(
      'Flight C'
    );

    // Single-day defaults must NOT be classified as multi-flight
    const singleDayDefault: TournamentFilterInput = {
      name: 'Daily Deepstack',
      day_number: 1,
      total_days: 1,
      is_multi_day: false,
      flight_number: 1,
    };
    const singleBadges = classifyTournamentBadges(singleDayDefault, FIXED_NOW);
    expect(singleBadges.flightLabel).toBeNull();
    expect(singleBadges.isMultiFlight).toBe(false);
    expect(matchesSmartFilter(singleDayDefault, 'multi_flight', FIXED_NOW)).toBe(false);

    // Series base name extraction strips parenthesized, hyphenated, and bare flight tokens
    expect(extractSeriesBaseName('Spring Main Event - Day 1A')).toBe('Spring Main Event');
    expect(extractSeriesBaseName('Spring Main Event (Day 1B)')).toBe('Spring Main Event');
    expect(extractSeriesBaseName('Spring Main Event [Flight C]')).toBe('Spring Main Event');
    expect(extractSeriesBaseName('Spring Main Event Day 2')).toBe('Spring Main Event');
    expect(extractSeriesBaseName('Spring Main Event Final Day')).toBe('Spring Main Event');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 3. groupMultiFlightSeries — SIBLING GROUPING & ORDER PRESERVATION
// ═══════════════════════════════════════════════════════════════════════════════

describe('groupMultiFlightSeries', () => {
  it('returns an empty array for empty input', () => {
    expect(groupMultiFlightSeries([], FIXED_NOW)).toEqual([]);
  });

  it('groups sibling Day 1A / Day 1B / Day 2 by parent_tournament_id while preserving standalone order', () => {
    const standaloneBefore: TournamentFilterInput = { id: 'solo-1', name: 'Morning Turbo' };
    const day1A: TournamentFilterInput = {
      id: 'flight-1a',
      name: 'Spring Main Event - Day 1A',
      parent_tournament_id: 'day2-main',
    };
    const standaloneMiddle: TournamentFilterInput = { id: 'solo-2', name: 'Afternoon PLO' };
    const day1B: TournamentFilterInput = {
      id: 'flight-1b',
      name: 'Spring Main Event - Day 1B',
      parent_tournament_id: 'day2-main',
    };
    const day2Parent: TournamentFilterInput = {
      id: 'day2-main',
      name: 'Spring Main Event - Day 2',
      day_number: 2,
      total_days: 2,
    };
    const standaloneAfter: TournamentFilterInput = { id: 'solo-3', name: 'Nightly PKO' };

    const grouped = groupMultiFlightSeries(
      [standaloneBefore, day1A, standaloneMiddle, day1B, day2Parent, standaloneAfter],
      FIXED_NOW
    );

    expect(grouped).toHaveLength(4);
    expect(grouped[0]).toEqual({ kind: 'standalone', tournament: standaloneBefore });
    expect(grouped[1]).toEqual({
      kind: 'series',
      seriesKey: 'parent:day2-main',
      seriesName: 'Spring Main Event',
      tournaments: [day1A, day1B, day2Parent],
    });
    expect(grouped[2]).toEqual({ kind: 'standalone', tournament: standaloneMiddle });
    expect(grouped[3]).toEqual({ kind: 'standalone', tournament: standaloneAfter });
  });

  it('groups sibling flights by normalized series base name and keeps lone flights standalone', () => {
    const flightA: TournamentFilterInput = { id: 'f-a', name: 'Autumn Championship (Day 1A)' };
    const loneFlight: TournamentFilterInput = { id: 'lone-1', name: 'High Roller - Day 1A' };
    const flightB: TournamentFilterInput = { id: 'f-b', name: 'Autumn Championship - Day 1B' };
    const day2: TournamentFilterInput = { id: 'f-2', name: 'Autumn Championship Day 2' };

    const grouped = groupMultiFlightSeries([flightA, loneFlight, flightB, day2], FIXED_NOW);

    expect(grouped).toHaveLength(2);
    expect(grouped[0]).toEqual({
      kind: 'series',
      seriesKey: 'series:autumn championship',
      seriesName: 'Autumn Championship',
      tournaments: [flightA, flightB, day2],
    });
    expect(grouped[1]).toEqual({
      kind: 'standalone',
      tournament: loneFlight,
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 4. WAVE K OVERLAY & DEAL REVIEW RUNTIME TEARDOWN / SAFETY TESTS
// ═══════════════════════════════════════════════════════════════════════════════

describe('Wave K timer teardown, accessibility, and numeric hardening', () => {
  it('FinalTableOverlay truncates chips, falls back to -- on NaN, and clears all timers on unmount and tournamentId switch', () => {
    vi.useFakeTimers();

    const { container, rerender, unmount } = render(
      <FinalTableOverlay
        tournamentId="ft-1"
        tournamentName="Sunday Main Event"
        prizePool={50000}
        unitCents={CHIP_UNIT_CENTS}
      />
    );

    act(() => {
      for (const handler of waveKMocks.bus.get('FINAL_TABLE_REACHED') ?? []) {
        handler({
          type: 'FINAL_TABLE_REACHED',
          payload: {
            tournamentId: 'ft-1',
            players: [
              { userId: 'u-bad', username: 'Glitch', chips: Number.NaN },
              { userId: 'u-top', username: 'AceHigh', chips: 12499.9 },
            ],
          },
        });
      }
    });

    expect(screen.getByRole('region', { name: 'Final Table Announcement' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Final Table' })).toHaveAttribute(
      'aria-live',
      'polite'
    );
    expect(screen.getByRole('heading', { name: 'Final Table' })).toHaveAttribute(
      'aria-atomic',
      'true'
    );
    expect(screen.getByRole('button', { name: 'Return To Table' })).toBeInTheDocument();
    expect(container.textContent).toContain('2 Finalists');
    expect(container.textContent).toContain('--');
    expect(container.textContent).not.toContain('NaN');
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    // Switching tournamentId clears all timers and stops audio immediately
    rerender(
      <FinalTableOverlay
        tournamentId="ft-2"
        tournamentName="Other Event"
        prizePool={10000}
        unitCents={CHIP_UNIT_CENTS}
      />
    );
    expect(vi.getTimerCount()).toBe(0);
    expect(waveKMocks.stopFinalTableAudio).toHaveBeenCalled();

    // Trigger again on ft-2, then unmount mid-animation -> zero leaked timers
    waveKMocks.stopFinalTableAudio.mockClear();
    act(() => {
      for (const handler of waveKMocks.bus.get('FINAL_TABLE_REACHED') ?? []) {
        handler({
          type: 'FINAL_TABLE_REACHED',
          payload: {
            tournamentId: 'ft-2',
            players: [{ userId: 'u-1', username: 'Solo', chips: 5000 }],
          },
        });
      }
    });
    expect(container.textContent).toContain('1 Finalist');
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(waveKMocks.stopFinalTableAudio).toHaveBeenCalled();
  });

  it('HeadsUpOverlay ignores malformed payloads, guards invalid chips, and clears all timers on unmount', () => {
    vi.useFakeTimers();

    const { container, unmount } = render(
      <HeadsUpOverlay tournamentId="hu-1" tournamentName="Heads Up Showdown" />
    );

    // Missing player2 must be ignored without arming any timer
    act(() => {
      for (const handler of waveKMocks.bus.get('HEADS_UP_SWITCH') ?? []) {
        handler({
          type: 'HEADS_UP_SWITCH',
          payload: {
            tournamentId: 'hu-1',
            player1: { userId: 'p1', username: 'Alpha', chips: 10000 },
            player2: null,
          },
        });
      }
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(container.firstChild).toBeNull();

    // Valid event renders with aria-live and -- fallback for non-finite chips
    act(() => {
      for (const handler of waveKMocks.bus.get('HEADS_UP_SWITCH') ?? []) {
        handler({
          type: 'HEADS_UP_SWITCH',
          payload: {
            tournamentId: 'hu-1',
            player1: { userId: 'p1', username: 'Alpha', chips: 25000.8 },
            player2: { userId: 'p2', username: 'Beta', chips: Number.POSITIVE_INFINITY },
          },
        });
      }
    });

    expect(screen.getByRole('region', { name: 'Heads Up Announcement' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Heads Up' })).toHaveAttribute(
      'aria-live',
      'polite'
    );
    expect(screen.getByRole('heading', { name: 'Heads Up' })).toHaveAttribute(
      'aria-atomic',
      'true'
    );
    expect(container.textContent).toContain('--');
    expect(container.textContent).not.toContain('Infinity');
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(waveKMocks.stopHeadsUpAudio).toHaveBeenCalled();
  });

  it('HandForHandBanner guards NaN/negative counts and uses accessible Title Case singular/plural labels', () => {
    const { rerender, container } = render(
      <HandForHandBanner playersRemaining={1} paidPositions={1} active />
    );
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveAttribute('aria-atomic', 'true');
    expect(container.textContent).toContain('1 Player Remaining');
    expect(container.textContent).toContain('1 Paid Position');

    rerender(<HandForHandBanner playersRemaining={Number.NaN} paidPositions={-3} active />);
    expect(container.textContent).toContain('-- Players Remaining');
    expect(container.textContent).toContain('-- Paid Positions');
    expect(container.textContent).not.toContain('NaN');

    rerender(
      <HandForHandBanner playersRemaining={1} paidPositions={1} active={false} bubbleBurst />
    );
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite');
    expect(container.textContent).toContain('1 Player Is Now In The Money');
  });

  it('TournamentDealReview enforces BigInt 100% pool reconciliation and clears its polling interval on unmount', async () => {
    vi.useFakeTimers();

    const signals: AbortSignal[] = [];
    waveKMocks.getTournamentDealReview.mockImplementation(
      async (_tid: string, _aid: string, signal?: AbortSignal) => {
        if (signal) signals.push(signal);
        return {
          tournamentId: 'deal-1',
          actorId: 'u1',
          state: 'reviewing',
          expiresAt: '2026-12-02T19:00:00.000Z',
          proposal: {
            proposalId: 'prop-good',
            poolCents: '100000',
            dealCents: '100000',
            voterIds: [],
            shares: [
              { userId: 'u1', chips: '60000', amountCents: '60000' },
              { userId: 'u2', chips: '40000', amountCents: '40000' },
            ],
          },
        };
      }
    );

    const { unmount } = render(
      <TournamentDealReview
        tournamentId="deal-1"
        actorId="u1"
        players={[
          { user_id: 'u1', username: 'Alice' },
          { user_id: 'u2', username: 'Bob' },
        ]}
      />
    );
    await act(async () => {
      await Promise.resolve();
    });

    const table = screen.getByRole('table', { name: 'Proposed Split' });
    expect(within(table).getByText('Total Allocated')).toBeInTheDocument();
    expect(table.textContent).toContain('100% Of Remaining Pool Accounted For');
    expect(screen.getByRole('button', { name: 'Agree To This Split' })).toBeEnabled();
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    // Unmount clears the 15s polling interval and aborts the signal
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(signals[0]?.aborted).toBe(true);

    // Mismatched split (shares sum to 90000 != dealCents 100000) must disable voting and alert
    waveKMocks.getTournamentDealReview.mockResolvedValue({
      tournamentId: 'deal-2',
      actorId: 'u1',
      state: 'reviewing',
      expiresAt: 'invalid-date',
      proposal: {
        proposalId: 'prop-bad',
        poolCents: '100000',
        dealCents: '100000',
        voterIds: [],
        shares: [
          { userId: 'u1', chips: '60000', amountCents: '50000' },
          { userId: 'u2', chips: '40000', amountCents: '40000' },
        ],
      },
    });

    const badRender = render(
      <TournamentDealReview
        tournamentId="deal-2"
        actorId="u1"
        players={[
          { user_id: 'u1', username: 'Alice' },
          { user_id: 'u2', username: 'Bob' },
        ]}
      />
    );
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByRole('alert').textContent).toContain(
      'Proposed Split Does Not Reconcile With The Remaining Pool'
    );
    expect(screen.getByRole('button', { name: 'Agree To This Split' })).toBeDisabled();
    expect(badRender.container.textContent).not.toContain('Invalid Date');

    badRender.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 5. STATIC HYGIENE & REGRESSION LAWS ACROSS ALL 18 WAVE K FILES
// ═══════════════════════════════════════════════════════════════════════════════

describe('Wave K static hygiene and regression laws', () => {
  it('resolves all 18 Wave K files on disk (no vacuous scan)', () => {
    const allFiles = [...WAVE_K_CSS_FILES, ...WAVE_K_CODE_FILES];
    expect(allFiles).toHaveLength(18);
    for (const rel of allFiles) {
      expect(existsSync(resolve(ROOT, rel)), `missing ${rel}`).toBe(true);
    }
  });

  it('has ZERO :hover selectors in Wave K CSS files and uses :active / :focus-visible', () => {
    const offenders: string[] = [];
    for (const rel of WAVE_K_CSS_FILES) {
      const masked = maskCssComments(readFileSync(resolve(ROOT, rel), 'utf8'));
      for (const line of masked.split('\n')) {
        if (line.includes(':hover')) {
          offenders.push(`${rel}: ${line.trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);

    const lobbyCss = maskCssComments(
      readFileSync(resolve(ROOT, 'src/pages/tournament/TournamentLobbyPage.module.css'), 'utf8')
    );
    expect(lobbyCss).toContain(':focus-visible');
    expect(lobbyCss).toContain(':active');
  });

  it('has ZERO em dashes in user-facing UI strings across all 18 Wave K files', () => {
    const offenders: string[] = [];
    for (const rel of [...WAVE_K_CSS_FILES, ...WAVE_K_CODE_FILES]) {
      const isCss = rel.endsWith('.css');
      const scannable = stripCommentsAndDashRegexes(
        readFileSync(resolve(ROOT, rel), 'utf8'),
        isCss
      );
      scannable.split('\n').forEach((line, idx) => {
        if (EM_DASH_PATTERN.test(line)) {
          offenders.push(`${rel}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it('has ZERO raw dollar signs ($) in user-facing UI text across all 18 Wave K files', () => {
    const offenders: string[] = [];
    for (const rel of WAVE_K_CODE_FILES) {
      const src = readFileSync(resolve(ROOT, rel), 'utf8');
      offenders.push(...scanCodeForDollarCopy(rel, src));
    }
    for (const rel of WAVE_K_CSS_FILES) {
      const css = maskCssComments(readFileSync(resolve(ROOT, rel), 'utf8'));
      css.split('\n').forEach((line, idx) => {
        if (/content\s*:[^;]*(?:\$|\\0{0,4}24(?![0-9a-fA-F]))/.test(line)) {
          offenders.push(`${rel}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it('enforces clean clearInterval / clearTimeout teardown on all timer-bearing Wave K overlays and pages', () => {
    for (const rel of WAVE_K_TIMER_FILES) {
      const src = stripCommentsAndDashRegexes(readFileSync(resolve(ROOT, rel), 'utf8'), false);
      if (/\bsetInterval\s*\(/.test(src)) {
        expect(src, `${rel} uses setInterval without clearInterval`).toMatch(
          /(?:\bclearInterval\s*\(|\bforEach\s*\(\s*clearInterval\s*\))/
        );
      }
      if (/\bsetTimeout\s*\(/.test(src)) {
        expect(src, `${rel} uses setTimeout without clearTimeout`).toMatch(
          /(?:\bclearTimeout\s*\(|\bforEach\s*\(\s*clearTimeout\s*\))/
        );
      }
    }

    // Specific K2/K3 leak-guard invariants
    const detailsSrc = readFileSync(
      resolve(ROOT, 'src/pages/tournament/TournamentDetails.tsx'),
      'utf8'
    );
    expect(detailsSrc).toMatch(/clearInterval\(lateRegTimerRef\.current\)/);
    expect(detailsSrc).toMatch(/lateRegTimerRef\.current\s*=\s*null/);

    const chestSrc = readFileSync(
      resolve(ROOT, 'src/components/tournament/MysteryBountyChest.tsx'),
      'utf8'
    );
    expect(chestSrc).toContain('confettiGeneration');
    expect(chestSrc).toContain('stopConfetti');
    expect(chestSrc).toContain('mountedRef');

    const breakSrc = readFileSync(
      resolve(ROOT, 'src/components/table/TournamentBreakScreen.tsx'),
      'utf8'
    );
    expect(breakSrc).toMatch(
      /resumedBlinds\.ante\s*===\s*resumedBlinds\.bigBlind\s*\?\s*'BBA'\s*:\s*'Ante'/
    );
  });

  it('preserves canonical BLIND_STRUCTURES untouched and enforces read-only server imports in Wave K', () => {
    // Canonical BLIND_STRUCTURES keys, lengths, and 25/50 opening blinds remain intact
    expect(Object.keys(BLIND_STRUCTURES).sort()).toEqual([
      'deepStack',
      'hyperTurbo',
      'regular',
      'sng',
      'turbo',
    ]);
    expect(BLIND_STRUCTURES.hyperTurbo).toHaveLength(30);
    expect(BLIND_STRUCTURES.turbo).toHaveLength(30);
    expect(BLIND_STRUCTURES.regular).toHaveLength(30);
    expect(BLIND_STRUCTURES.deepStack).toHaveLength(30);
    expect(BLIND_STRUCTURES.sng).toHaveLength(15);

    for (const levels of Object.values(BLIND_STRUCTURES)) {
      const opening = levels.find((row) => !row.isBreak);
      expect(opening?.smallBlind).toBe(25);
      expect(opening?.bigBlind).toBe(50);
    }

    // Passing BLIND_STRUCTURES through Wave K filter & grouping helpers never mutates them
    const snapshotBefore = JSON.stringify(BLIND_STRUCTURES.deepStack);
    const classified = classifyTournamentBadges(
      {
        id: 'canonical-check',
        name: 'Canonical Deepstack',
        starting_chips: 10000,
        blind_structure: BLIND_STRUCTURES.deepStack,
      },
      FIXED_NOW
    );
    expect(classified.startingBB).toBe(200);
    expect(classified.isDeepstack).toBe(true);
    expect(JSON.stringify(BLIND_STRUCTURES.deepStack)).toBe(snapshotBefore);

    // No Wave K file imports or mutates BLIND_STRUCTURES, and any server/** import
    // is restricted to pure shared tournament descriptor/unit modules.
    const allowedServerImports = new Set([
      'mttStructureDescription',
      'tournamentUnit',
      'rakeRate',
      'isSatelliteEvent',
    ]);
    for (const rel of WAVE_K_CODE_FILES) {
      const src = stripCommentsAndDashRegexes(readFileSync(resolve(ROOT, rel), 'utf8'), false);
      expect(src, `${rel} must not mutate BLIND_STRUCTURES`).not.toMatch(/\bBLIND_STRUCTURES\b/);
      for (const match of src.matchAll(/from\s+['"]([^'"]*server\/[^'"]+)['"]/g)) {
        const importPath = match[1];
        const basename =
          importPath
            .split('/')
            .pop()
            ?.replace(/\.[cm]?[jt]sx?$/, '') ?? '';
        expect(
          allowedServerImports.has(basename),
          `${rel} imported disallowed server module: ${importPath}`
        ).toBe(true);
      }
    }
  });
});
