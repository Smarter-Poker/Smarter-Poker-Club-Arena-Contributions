/**
 * Pure tournament lobby smart filters, badge classification, and multi-flight
 * series grouping helpers.
 *
 * Whole-chip integer arithmetic (`Math.trunc`) and existing tournament entry
 * window semantics (`tournamentEntryWindowOpen`) are preserved throughout.
 */
import {
  describeStoredMttStructure,
  type MttStructureDescription,
} from '../../server/src/tournament/mttStructureDescription';
import { tournamentEntryWindowOpen, type TournamentEntryWindowRow } from './tournamentEntryWindow';

export type TournamentSmartFilterId =
  | 'all'
  | 'mystery_bounty'
  | 'pko'
  | 'bba'
  | 'deepstack'
  | 'turbo'
  | 'plo'
  | 'late_reg_open'
  | 'multi_flight';

export interface TournamentSmartFilterOption {
  readonly id: TournamentSmartFilterId;
  readonly label: string;
}

/** Smart filter pills for the Tournament Lobby (strict Title Case, no symbols). */
export const TOURNAMENT_SMART_FILTERS: readonly TournamentSmartFilterOption[] = [
  { id: 'all', label: 'All Events' },
  { id: 'mystery_bounty', label: 'Mystery Bounty' },
  { id: 'pko', label: 'PKO' },
  { id: 'bba', label: 'BBA' },
  { id: 'deepstack', label: 'Deepstack' },
  { id: 'turbo', label: 'Turbo' },
  { id: 'plo', label: 'PLO' },
  { id: 'late_reg_open', label: 'Late Reg Open' },
  { id: 'multi_flight', label: 'Multi-Flight' },
] as const;

/** Minimum starting big-blind depth classified as a Deepstack tournament. */
export const DEEPSTACK_MIN_BB = 150;

export interface TournamentFilterInput extends TournamentEntryWindowRow {
  id?: string;
  name?: string | null;
  gameType?: string | null;
  game_type?: string | null;
  variant?: string | null;
  tournamentType?: string | null;
  tournament_type?: string | null;
  type?: string | null;
  startingChips?: number | null;
  starting_chips?: number | null;
  blindStructure?: unknown;
  blind_structure?: unknown;
  blindSpeed?: string | null;
  blind_speed?: string | null;
  structureFacts?: MttStructureDescription | null;
  isTurbo?: boolean | null;
  is_turbo?: boolean | null;
  isBounty?: boolean | null;
  is_bounty?: boolean | null;
  isPko?: boolean | null;
  is_pko?: boolean | null;
  isMysteryBounty?: boolean | null;
  is_mystery_bounty?: boolean | null;
  bigBlindAnte?: boolean | null;
  big_blind_ante?: boolean | null;
  isMultiDay?: boolean | null;
  is_multi_day?: boolean | null;
  parentTournamentId?: string | null;
  parent_tournament_id?: string | null;
  flight_label?: string | null;
  flightLabel?: string | null;
  flight_number?: string | number | null;
  flightNumber?: string | number | null;
  day_number?: number | null;
  dayNumber?: number | null;
  total_days?: number | null;
  totalDays?: number | null;
  lateRegMins?: number | null;
  startTime?: string | null;
  start_time?: string | null;
  startsAt?: string | null;
}

export interface TournamentBadgeClassification {
  isBba: boolean;
  isMysteryBounty: boolean;
  isPko: boolean;
  isDeepstack: boolean;
  isTurbo: boolean;
  isPlo: boolean;
  isMultiFlight: boolean;
  flightLabel: string | null;
  startingBB: number | null;
  lateRegOpen: boolean;
}

export type TournamentSeriesEntry<T> =
  | {
      kind: 'standalone';
      tournament: T;
    }
  | {
      kind: 'series';
      seriesKey: string;
      seriesName: string;
      tournaments: T[];
    };

function toPositiveNumber(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseBlindStructureArray(raw: unknown): Record<string, unknown>[] {
  let parsed = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed.startsWith('[')) return [];
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (item): item is Record<string, unknown> =>
      item !== null && typeof item === 'object' && !Array.isArray(item)
  );
}

function resolveOpeningBigBlind(tournament: TournamentFilterInput): number | null {
  const fromFacts = toPositiveNumber(tournament.structureFacts?.openingBigBlind);
  if (fromFacts !== null) return fromFacts;

  const rawStructure = tournament.blind_structure ?? tournament.blindStructure;
  if (rawStructure == null) return null;

  const startingChips =
    toPositiveNumber(tournament.startingChips ?? tournament.starting_chips) ?? 0;
  const facts = describeStoredMttStructure(rawStructure, startingChips);
  if (
    facts.openingBigBlind !== null &&
    Number.isFinite(facts.openingBigBlind) &&
    facts.openingBigBlind > 0
  ) {
    return facts.openingBigBlind;
  }

  const levels = parseBlindStructureArray(rawStructure);
  for (const level of levels) {
    if (level.isBreak === true || level.is_break === true) continue;
    const bb = toPositiveNumber(level.bigBlind ?? level.big_blind ?? level.bb);
    if (bb !== null) return bb;
  }
  return null;
}

function hasExplicitBbaStructure(raw: unknown): boolean {
  const levels = parseBlindStructureArray(raw);
  return levels.some((level) => {
    if (level.bigBlindAnte === true || level.big_blind_ante === true || level.isBba === true) {
      return true;
    }
    const anteType = String(level.anteType ?? level.ante_type ?? '').toLowerCase();
    return anteType === 'big_blind' || anteType === 'bba' || anteType === 'big_blind_ante';
  });
}

function formatFlightLetter(value: string | number): string | null {
  if (typeof value === 'string') {
    const cleaned = value.trim();
    if (!cleaned) return null;
    if (/^[a-z]$/i.test(cleaned)) return cleaned.toUpperCase();
    const numeric = Number(cleaned);
    if (Number.isInteger(numeric) && numeric >= 1 && numeric <= 26) {
      return String.fromCharCode(64 + numeric);
    }
    return cleaned.toUpperCase();
  }
  if (Number.isInteger(value) && value >= 1 && value <= 26) {
    return String.fromCharCode(64 + value);
  }
  return null;
}

function normalizeFlightLabel(raw: string): string | null {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return null;

  const dayMatch = /^day\s*(\d+)\s*([a-z])?$/i.exec(trimmed);
  if (dayMatch) {
    const dayNum = dayMatch[1];
    const suffix = dayMatch[2] ? dayMatch[2].toUpperCase() : '';
    return `Day ${dayNum}${suffix}`;
  }

  const flightMatch = /^flight\s*(\d+[a-z]?|[a-z])$/i.exec(trimmed);
  if (flightMatch) {
    return `Flight ${flightMatch[1].toUpperCase()}`;
  }

  if (/^final\s+day$/i.test(trimmed)) {
    return 'Final Day';
  }

  if (/^[a-z]$/i.test(trimmed) || /^\d+[a-z]$/i.test(trimmed)) {
    return `Flight ${trimmed.toUpperCase()}`;
  }

  // Title Case fallback for custom explicit flight labels (e.g. "Opening Flight").
  return trimmed.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

const NAME_DAY_PATTERN = /\bday\s*(\d+)\s*([a-z])?\b/i;
const NAME_FLIGHT_PATTERN = /\bflight\s*(\d+[a-z]?|[a-z])\b/i;
const NAME_FINAL_DAY_PATTERN = /\bfinal\s+day\b/i;

/** Detect a normalized multi-flight label from explicit fields or tournament name. */
export function extractFlightLabel(tournament: TournamentFilterInput): string | null {
  const explicit = tournament.flight_label ?? tournament.flightLabel;
  if (typeof explicit === 'string' && explicit.trim().length > 0) {
    return normalizeFlightLabel(explicit);
  }

  const name = String(tournament.name ?? '');
  const dayMatch = NAME_DAY_PATTERN.exec(name);
  if (dayMatch) {
    const suffix = dayMatch[2] ? dayMatch[2].toUpperCase() : '';
    return `Day ${dayMatch[1]}${suffix}`;
  }

  const flightMatch = NAME_FLIGHT_PATTERN.exec(name);
  if (flightMatch) {
    return `Flight ${flightMatch[1].toUpperCase()}`;
  }

  if (NAME_FINAL_DAY_PATTERN.test(name)) {
    return 'Final Day';
  }

  const dayNum = toPositiveNumber(tournament.dayNumber ?? tournament.day_number);
  const totalDays = toPositiveNumber(tournament.totalDays ?? tournament.total_days);
  const hasParent = Boolean(tournament.parentTournamentId ?? tournament.parent_tournament_id);
  const isMultiDay = Boolean(tournament.isMultiDay ?? tournament.is_multi_day);
  const isGenuineMultiStage =
    isMultiDay ||
    hasParent ||
    (totalDays !== null && totalDays > 1) ||
    (dayNum !== null && dayNum > 1);

  if (!isGenuineMultiStage) return null;

  const rawFlight = tournament.flightNumber ?? tournament.flight_number;
  const flightLetter = rawFlight != null ? formatFlightLetter(rawFlight) : null;

  if (dayNum !== null && Math.trunc(dayNum) === 1 && flightLetter) {
    return `Day 1${flightLetter}`;
  }
  if (dayNum !== null && Number.isInteger(dayNum)) {
    return `Day ${dayNum}`;
  }
  if (flightLetter) {
    return `Flight ${flightLetter}`;
  }
  return null;
}

/** Strip trailing or parenthesized flight/day tokens to obtain the series title. */
export function extractSeriesBaseName(name: string | null | undefined): string {
  const raw = String(name ?? '').trim();
  if (!raw) return '';

  let cleaned = raw
    // Remove parenthesized or bracketed flight/day annotations: "(Day 1A)", "[Flight B]"
    .replace(
      /\s*[([]\s*(?:day\s*\d+\s*[a-z]?|flight\s*(?:\d+[a-z]?|[a-z])|final\s+day)\s*[)\]]/gi,
      ''
    )
    // Remove separator + flight/day suffix: "- Day 1A", ": Flight B", "| Day 2"
    .replace(/\s*[-:|/]\s*(?:day\s*\d+\s*[a-z]?|flight\s*(?:\d+[a-z]?|[a-z])|final\s+day)\b/gi, '')
    // Remove bare flight/day tokens: "Main Event Day 1A"
    .replace(/\b(?:day\s*\d+\s*[a-z]?|flight\s*(?:\d+[a-z]?|[a-z])|final\s+day)\b/gi, '')
    // Collapse dangling separators and whitespace
    .replace(/\s*[-:|/]\s*$/g, '')
    .replace(/^\s*[-:|/]\s*/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!cleaned) cleaned = raw;
  return cleaned;
}

/**
 * Classify a tournament into structured lobby badges and filter predicates.
 * `startingBB` uses `Math.trunc(startingChips / firstBigBlind)` and returns
 * `null` whenever inputs are absent or invalid (never `NaN` or `Infinity`).
 */
export function classifyTournamentBadges(
  tournament: TournamentFilterInput,
  nowMs: number = Date.now()
): TournamentBadgeClassification {
  const name = String(tournament.name ?? '');
  const gameType = String(tournament.gameType ?? tournament.game_type ?? '').toUpperCase();
  const blindSpeed = String(tournament.blindSpeed ?? tournament.blind_speed ?? '').toLowerCase();
  const rawStructure = tournament.blind_structure ?? tournament.blindStructure;

  const startingChips = toPositiveNumber(tournament.startingChips ?? tournament.starting_chips);
  const firstBigBlind = resolveOpeningBigBlind(tournament);
  let startingBB: number | null = null;
  if (startingChips !== null && firstBigBlind !== null) {
    const ratio = startingChips / firstBigBlind;
    if (Number.isFinite(ratio) && ratio > 0) {
      const whole = Math.trunc(ratio);
      startingBB = whole > 0 ? whole : null;
    }
  }

  const explicitBba = tournament.big_blind_ante ?? tournament.bigBlindAnte;
  const isBba =
    explicitBba === true
      ? true
      : explicitBba === false
        ? false
        : hasExplicitBbaStructure(rawStructure) || /\bbba\b|\bbig\s+blind\s+ante\b/i.test(name);

  const isMysteryBounty = Boolean(
    tournament.isMysteryBounty ||
    tournament.is_mystery_bounty ||
    tournament.type === 'mystery' ||
    /\bmystery\b/i.test(name)
  );

  const isPko = Boolean(
    tournament.isPko ||
    tournament.is_pko ||
    tournament.type === 'pko' ||
    /\bpko\b|progressive\s*k/i.test(name)
  );

  const structureFacts =
    tournament.structureFacts ??
    (rawStructure != null ? describeStoredMttStructure(rawStructure, startingChips ?? 0) : null);

  const isTurbo = Boolean(
    tournament.isTurbo ||
    tournament.is_turbo ||
    structureFacts?.speed === 'turbo' ||
    structureFacts?.speed === 'hyper_turbo' ||
    blindSpeed === 'turbo' ||
    blindSpeed === 'hyper_turbo' ||
    blindSpeed === 'hyper' ||
    (structureFacts?.speed == null && /\b(?:hyper[\s-]*)?turbo\b/i.test(name))
  );

  const isDeepstack = Boolean(
    (startingBB !== null && startingBB >= DEEPSTACK_MIN_BB) ||
    /deep[\s_-]*stack/i.test(blindSpeed) ||
    /\bdeep[\s-]*stack\b|\bmonster[\s-]*stack\b/i.test(name)
  );

  const isPlo = Boolean(
    /^PLO|OMAHA/.test(gameType) || /\bplo(?:4|5|6|8|\s*hi[\s-]*lo)?\b|\bomaha\b/i.test(name)
  );

  const flightLabel = extractFlightLabel(tournament);
  const totalDays = toPositiveNumber(tournament.totalDays ?? tournament.total_days);
  const isMultiFlight = Boolean(
    flightLabel !== null ||
    tournament.isMultiDay ||
    tournament.is_multi_day ||
    tournament.parentTournamentId ||
    tournament.parent_tournament_id ||
    (totalDays !== null && totalDays > 1)
  );

  const lateRegOpen = tournamentEntryWindowOpen(
    {
      ...tournament,
      late_reg_mins: tournament.late_reg_mins ?? tournament.lateRegMins ?? null,
    },
    nowMs
  );

  return {
    isBba,
    isMysteryBounty,
    isPko,
    isDeepstack,
    isTurbo,
    isPlo,
    isMultiFlight,
    flightLabel,
    startingBB,
    lateRegOpen,
  };
}

/** Check whether a tournament matches the selected smart filter pill. */
export function matchesSmartFilter(
  tournament: TournamentFilterInput,
  filterId: TournamentSmartFilterId,
  nowMs: number = Date.now()
): boolean {
  if (filterId === 'all') return true;
  const badges = classifyTournamentBadges(tournament, nowMs);
  switch (filterId) {
    case 'mystery_bounty':
      return badges.isMysteryBounty;
    case 'pko':
      return badges.isPko;
    case 'bba':
      return badges.isBba;
    case 'deepstack':
      return badges.isDeepstack;
    case 'turbo':
      return badges.isTurbo;
    case 'plo':
      return badges.isPlo;
    case 'late_reg_open':
      return badges.lateRegOpen;
    case 'multi_flight':
      return badges.isMultiFlight;
    default:
      return true;
  }
}

/**
 * Group sibling Day 1 / Day 2 multi-flight tournaments into series containers
 * while preserving exact sort order for standalone tournaments.
 *
 * Only series with two or more sibling flights in the provided list collapse
 * into a `series` entry (at the position of the first flight); lone flights
 * and non-flight tournaments remain `standalone` entries in place.
 */
export function groupMultiFlightSeries<T extends TournamentFilterInput>(
  tournaments: readonly T[],
  nowMs: number = Date.now()
): TournamentSeriesEntry<T>[] {
  if (tournaments.length === 0) return [];

  // Map every tournament id that is referenced as a parent_tournament_id so
  // Day 2 (the parent) and its Day 1A/1B children land in the same group.
  const referencedParentIds = new Set<string>();
  for (const t of tournaments) {
    const parentId = t.parentTournamentId ?? t.parent_tournament_id;
    if (typeof parentId === 'string' && parentId.trim()) {
      referencedParentIds.add(parentId.trim());
    }
  }

  const keyForIndex = new Map<number, { key: string; displayName: string }>();
  const buckets = new Map<string, { displayName: string; items: T[] }>();

  tournaments.forEach((t, index) => {
    const badges = classifyTournamentBadges(t, nowMs);
    const parentId = (t.parentTournamentId ?? t.parent_tournament_id)?.trim() || null;
    const ownId = typeof t.id === 'string' && t.id.trim() ? t.id.trim() : null;

    let seriesKey: string | null = null;
    let displayName = extractSeriesBaseName(t.name) || String(t.name ?? 'Multi-Flight Series');

    if (parentId) {
      seriesKey = `parent:${parentId}`;
    } else if (ownId && referencedParentIds.has(ownId)) {
      seriesKey = `parent:${ownId}`;
    } else if (badges.isMultiFlight) {
      const base = extractSeriesBaseName(t.name);
      if (base) {
        seriesKey = `series:${base.toLowerCase()}`;
        displayName = base;
      }
    }

    if (seriesKey) {
      keyForIndex.set(index, { key: seriesKey, displayName });
      const existing = buckets.get(seriesKey);
      if (existing) {
        existing.items.push(t);
      } else {
        buckets.set(seriesKey, { displayName, items: [t] });
      }
    }
  });

  const emittedSeries = new Set<string>();
  const result: TournamentSeriesEntry<T>[] = [];

  tournaments.forEach((t, index) => {
    const meta = keyForIndex.get(index);
    if (!meta) {
      result.push({ kind: 'standalone', tournament: t });
      return;
    }

    const bucket = buckets.get(meta.key);
    if (!bucket || bucket.items.length < 2) {
      result.push({ kind: 'standalone', tournament: t });
      return;
    }

    if (emittedSeries.has(meta.key)) return;
    emittedSeries.add(meta.key);
    result.push({
      kind: 'series',
      seriesKey: meta.key,
      seriesName: bucket.displayName,
      tournaments: bucket.items,
    });
  });

  return result;
}
