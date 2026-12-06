import { getDeckStyle, type DeckStyle } from '../hooks/useDeckStyle';
import { setTableSetting } from '../hooks/useTableSettings';

export const ACADEMY_GRADUATION_HANDOFF_KEY = 'ca_academy_graduation_handoff_v1';
export const ACADEMY_FIRST_TWENTY_CHANGED_EVENT = 'ca-academy-first20-changed';
export const ACADEMY_TARGET_HANDS = 20 as const;

export interface AcademyGraduationHandoff {
  version: 1;
  active: boolean;
  targetHands: 20;
  handsPlayed: number;
  completedHandIds: string[];
  goalTrack: string;
  certificateCode: string | null;
  deckStyle: DeckStyle;
  deckApplied?: boolean;
  tableId?: string;
  buttonId?: string;
  startedAt: string;
  completedAt?: string | null;
  dismissedAt?: string | null;
}

const VALID_DECK_STYLES = new Set<DeckStyle>(['4color', '2color', 'colorblind']);

function parseDeckStyle(value: unknown): DeckStyle | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === 'colorblind' || trimmed === 'color-blind' || trimmed === 'color_blind') {
    return 'colorblind';
  }
  if (trimmed === '4color' || trimmed === 'four-color' || trimmed === 'four_color') {
    return '4color';
  }
  if (trimmed === '2color' || trimmed === 'two-color' || trimmed === 'two_color') {
    return '2color';
  }
  return VALID_DECK_STYLES.has(trimmed as DeckStyle) ? (trimmed as DeckStyle) : null;
}

function applyDeckStyleToTableSettings(deckStyle: DeckStyle): void {
  if (deckStyle === 'colorblind') {
    setTableSetting('colorBlindDeck', true);
    return;
  }
  if (deckStyle === '2color') {
    setTableSetting('colorBlindDeck', false);
    setTableSetting('fourColorDeck', false);
    return;
  }
  setTableSetting('colorBlindDeck', false);
  setTableSetting('fourColorDeck', true);
}

function emitHandoffChanged(handoff: AcademyGraduationHandoff | null): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    window.dispatchEvent(new CustomEvent(ACADEMY_FIRST_TWENTY_CHANGED_EVENT, { detail: handoff }));
  } catch {
    /* ignore custom event failures in restricted environments */
  }
}

function writeAcademyHandoff(handoff: AcademyGraduationHandoff): AcademyGraduationHandoff {
  try {
    localStorage.setItem(ACADEMY_GRADUATION_HANDOFF_KEY, JSON.stringify(handoff));
  } catch {
    /* private mode or quota full */
  }
  emitHandoffChanged(handoff);
  return handoff;
}

export function readAcademyHandoff(): AcademyGraduationHandoff | null {
  try {
    const raw = localStorage.getItem(ACADEMY_GRADUATION_HANDOFF_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return null;

    const completedHandIds = Array.isArray(parsed.completedHandIds)
      ? [
          ...new Set(
            parsed.completedHandIds
              .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
              .map((id) => id.trim())
          ),
        ].slice(0, ACADEMY_TARGET_HANDS)
      : [];

    const rawHands =
      typeof parsed.handsPlayed === 'number' && Number.isFinite(parsed.handsPlayed)
        ? Math.floor(parsed.handsPlayed)
        : 0;
    const handsPlayed = Math.max(
      0,
      Math.min(ACADEMY_TARGET_HANDS, Math.max(rawHands, completedHandIds.length))
    );

    const deckStyle = parseDeckStyle(parsed.deckStyle) ?? '4color';
    const goalTrack =
      typeof parsed.goalTrack === 'string' && parsed.goalTrack.trim().length > 0
        ? parsed.goalTrack.trim()
        : 'nlh';
    const certificateCode =
      typeof parsed.certificateCode === 'string' && parsed.certificateCode.trim().length > 0
        ? parsed.certificateCode.trim()
        : null;
    const startedAt =
      typeof parsed.startedAt === 'string' && parsed.startedAt.trim().length > 0
        ? parsed.startedAt
        : new Date().toISOString();

    return {
      version: 1,
      active: parsed.active === true,
      targetHands: ACADEMY_TARGET_HANDS,
      handsPlayed,
      completedHandIds,
      goalTrack,
      certificateCode,
      deckStyle,
      ...(typeof parsed.deckApplied === 'boolean' ? { deckApplied: parsed.deckApplied } : {}),
      ...(typeof parsed.tableId === 'string' && parsed.tableId.trim()
        ? { tableId: parsed.tableId.trim() }
        : {}),
      ...(typeof parsed.buttonId === 'string' && parsed.buttonId.trim()
        ? { buttonId: parsed.buttonId.trim() }
        : {}),
      startedAt,
      completedAt:
        typeof parsed.completedAt === 'string' && parsed.completedAt.trim()
          ? parsed.completedAt
          : null,
      dismissedAt:
        typeof parsed.dismissedAt === 'string' && parsed.dismissedAt.trim()
          ? parsed.dismissedAt
          : null,
    };
  } catch {
    return null;
  }
}

/**
 * Fast, pure gate used before mounting lazy Academy First 20 Hands UI so
 * ordinary Club Arena visits pay zero extra component/CSS chunk cost.
 */
export function hasActiveAcademyGraduationHandoff(search = ''): boolean {
  if (search) {
    try {
      const normalized = search.startsWith('?') ? search.slice(1) : search;
      if (new URLSearchParams(normalized).get('academy') === 'first20') {
        return true;
      }
    } catch {
      /* ignore malformed query */
    }
  }
  const handoff = readAcademyHandoff();
  return Boolean(handoff && handoff.active && !handoff.dismissedAt);
}

/**
 * Adopts a pending same-origin Academy deck choice once when World Hub wrote
 * `ca_academy_graduation_handoff_v1` directly to localStorage before entry.
 */
export function syncAcademyHandoffDeckIfNeeded(): AcademyGraduationHandoff | null {
  const existing = readAcademyHandoff();
  if (!existing || !existing.active || existing.dismissedAt) return existing;
  if (existing.deckApplied) return existing;
  applyDeckStyleToTableSettings(existing.deckStyle);
  return writeAcademyHandoff({
    ...existing,
    deckApplied: true,
  });
}

/**
 * Initializes or reactivates the First 20 Hands guided session when arriving
 * with `?academy=first20`, preserving prior `handsPlayed` (< 20) and adopting
 * `deckStyle` into `useTableSettings` once.
 */
export function activateAcademyHandoffFromQuery(search: string): AcademyGraduationHandoff | null {
  const normalized = search.startsWith('?') ? search.slice(1) : search;
  const params = new URLSearchParams(normalized);
  if (params.get('academy') !== 'first20') {
    return syncAcademyHandoffDeckIfNeeded();
  }

  const existing = readAcademyHandoff();
  const queryDeck = parseDeckStyle(params.get('deckStyle') ?? params.get('deck'));
  const hasExplicitStoredDeck = Boolean(existing?.deckStyle);
  const resolvedDeckStyle: DeckStyle = queryDeck ?? existing?.deckStyle ?? getDeckStyle();

  const preserveProgress = Boolean(
    existing && existing.handsPlayed > 0 && existing.handsPlayed < 20
  );
  const handsPlayed = preserveProgress && existing ? existing.handsPlayed : 0;
  const completedHandIds = preserveProgress && existing ? existing.completedHandIds : [];

  const goalParam = params.get('goalTrack') ?? params.get('goal');
  const certParam = params.get('certificateCode') ?? params.get('cert');
  const tableParam = params.get('tableId') ?? params.get('table');
  const buttonParam = params.get('buttonId') ?? params.get('button');

  const shouldApplyDeck = Boolean(queryDeck || (hasExplicitStoredDeck && !existing?.deckApplied));
  if (shouldApplyDeck) {
    applyDeckStyleToTableSettings(resolvedDeckStyle);
  }

  const next: AcademyGraduationHandoff = {
    version: 1,
    active: true,
    targetHands: ACADEMY_TARGET_HANDS,
    handsPlayed,
    completedHandIds,
    goalTrack:
      goalParam && goalParam.trim().length > 0 ? goalParam.trim() : existing?.goalTrack || 'nlh',
    certificateCode:
      certParam && certParam.trim().length > 0
        ? certParam.trim()
        : (existing?.certificateCode ?? null),
    deckStyle: resolvedDeckStyle,
    deckApplied: shouldApplyDeck || Boolean(existing?.deckApplied),
    ...(tableParam?.trim()
      ? { tableId: tableParam.trim() }
      : existing?.tableId
        ? { tableId: existing.tableId }
        : {}),
    ...(buttonParam?.trim()
      ? { buttonId: buttonParam.trim() }
      : existing?.buttonId
        ? { buttonId: existing.buttonId }
        : {}),
    startedAt: existing?.startedAt || new Date().toISOString(),
    completedAt:
      handsPlayed >= ACADEMY_TARGET_HANDS
        ? (existing?.completedAt ?? new Date().toISOString())
        : null,
    dismissedAt: null,
  };

  return writeAcademyHandoff(next);
}

/**
 * Idempotently records a live hand played during the First 20 Hands session.
 * Duplicate `handKey` values are ignored and progress caps at 20.
 */
export function recordAcademyFirstTwentyHand(handKey: string): AcademyGraduationHandoff | null {
  const key = typeof handKey === 'string' ? handKey.trim() : '';
  const current = readAcademyHandoff();
  if (!key || !current || !current.active || current.dismissedAt) {
    return current;
  }
  if (current.completedHandIds.includes(key) || current.handsPlayed >= ACADEMY_TARGET_HANDS) {
    return current;
  }

  const completedHandIds = [...current.completedHandIds, key].slice(0, ACADEMY_TARGET_HANDS);
  const handsPlayed = Math.min(
    ACADEMY_TARGET_HANDS,
    Math.max(current.handsPlayed + 1, completedHandIds.length)
  );
  const completedAt =
    handsPlayed >= ACADEMY_TARGET_HANDS ? current.completedAt || new Date().toISOString() : null;

  return writeAcademyHandoff({
    ...current,
    handsPlayed,
    completedHandIds,
    completedAt,
  });
}

export function dismissAcademyHandoff(): AcademyGraduationHandoff | null {
  const current = readAcademyHandoff();
  if (!current) return null;
  return writeAcademyHandoff({
    ...current,
    active: false,
    dismissedAt: new Date().toISOString(),
  });
}

export function getFirstTwentyMilestoneCue(handsPlayed: number): string {
  const count = Number.isFinite(handsPlayed) ? Math.max(0, Math.floor(handsPlayed)) : 0;
  if (count >= ACADEMY_TARGET_HANDS) {
    return 'First 20 Live Hands Complete: You Graduated From Practice Into Live Club Arena Play.';
  }
  if (count >= 15) {
    return 'Milestone 4 Of 4: Protect Your Stack Discipline And Stay Calm Across Every Outcome.';
  }
  if (count >= 10) {
    return 'Milestone 3 Of 4: Read The Shared Board Texture And Plan One Street Ahead.';
  }
  if (count >= 5) {
    return 'Milestone 2 Of 4: Check Your Seat Position And Call Price Before Choosing An Action.';
  }
  return 'Milestone 1 Of 4: Find The Dealer Button And Wait For The Big Blind Before Posting.';
}

const CLOSED_TABLE_STATUSES = new Set([
  'closed',
  'completed',
  'archived',
  'deleted',
  'paused',
  'disabled',
  'cancelled',
]);

function isOpenSeatTable(table: Record<string, any> | null | undefined): boolean {
  if (!table || typeof table !== 'object') return false;
  if (typeof table.id !== 'string' || table.id.trim().length === 0) return false;
  if (table.tournament_id) return false;
  if (table.is_private === true) return false;
  if (table.cluster_enabled === false) return false;
  if (table.role === 'feeder') return false;

  const status = typeof table.status === 'string' ? table.status.trim().toLowerCase() : '';
  if (status && CLOSED_TABLE_STATUSES.has(status)) return false;

  const lifecycle = typeof table.lifecycle === 'string' ? table.lifecycle.trim().toLowerCase() : '';
  if (lifecycle && CLOSED_TABLE_STATUSES.has(lifecycle)) return false;

  const maxPlayers = Number(table.max_players) > 0 ? Number(table.max_players) : 9;
  const currentPlayers = Number(table.current_players) >= 0 ? Number(table.current_players) : 0;
  return currentPlayers < maxPlayers;
}

function isPloTable(table: Record<string, any>): boolean {
  const variant = String(table.game_variant ?? '').toLowerCase();
  return variant.includes('plo') || variant.includes('omaha');
}

function isNlhTable(table: Record<string, any>): boolean {
  const variant = String(table.game_variant ?? '').toLowerCase();
  if (!variant) return true;
  return variant.includes('nlh') || variant.includes('holdem') || variant.includes("hold'em");
}

/**
 * Picks an open, active cash table with available seats and the lowest
 * `big_blind`, preferring PLO when `goalTrack` includes `'plo'`, else NLH.
 */
export function pickRecommendedFirstTable<T extends Record<string, any>>(
  tables: ReadonlyArray<T>,
  goalTrack?: string
): T | null {
  if (!Array.isArray(tables) || tables.length === 0) return null;
  const openTables = tables.filter((t) => isOpenSeatTable(t));
  if (openTables.length === 0) return null;

  const wantsPlo = Boolean(goalTrack && goalTrack.toLowerCase().includes('plo'));
  const preferred = openTables.filter((t) => (wantsPlo ? isPloTable(t) : isNlhTable(t)));
  const pool = preferred.length > 0 ? preferred : openTables;

  const sorted = [...pool].sort((a, b) => {
    const bbA = Number(a.big_blind) > 0 ? Number(a.big_blind) : Number.POSITIVE_INFINITY;
    const bbB = Number(b.big_blind) > 0 ? Number(b.big_blind) : Number.POSITIVE_INFINITY;
    if (bbA !== bbB) return bbA - bbB;

    const sbA = Number(a.small_blind) > 0 ? Number(a.small_blind) : Number.POSITIVE_INFINITY;
    const sbB = Number(b.small_blind) > 0 ? Number(b.small_blind) : Number.POSITIVE_INFINITY;
    if (sbA !== sbB) return sbA - sbB;

    const playersA = Number(a.current_players) || 0;
    const playersB = Number(b.current_players) || 0;
    if (playersA !== playersB) return playersB - playersA;

    return String(a.id).localeCompare(String(b.id));
  });

  return sorted[0] ?? null;
}
