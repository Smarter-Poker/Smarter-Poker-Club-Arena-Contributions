import { masterBus } from '../core/MasterBus';
import { getDeckStyle, type DeckStyle } from '../hooks/useDeckStyle';
import { setTableSetting } from '../hooks/useTableSettings';

export const ACADEMY_GRADUATION_HANDOFF_KEY = 'ca_academy_graduation_handoff_v1';
export const ACADEMY_FIRST_TWENTY_CHANGED_EVENT = 'ca-academy-first20-changed';
export const ACADEMY_FIRST_TWENTY_UPDATED_EVENT = 'ca-academy-first20-updated';
export const ACADEMY_TARGET_HANDS = 20 as const;

export type AcademyLeakSignalType = 'limped' | 'folded_bb' | 'short_stack_call' | 'missed_value';

export interface AcademyLeakSignals {
  limpedHands: number;
  foldedBigBlind: number;
  shortStackCalls: number;
  missedValueBets: number;
}

export interface AcademyPrimaryLeak {
  id: AcademyLeakSignalType;
  label: string;
  summary: string;
  ctaLabel: string;
  academyUrl: string;
  feltLabUrl: string;
  count: number;
}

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
  skinApplied?: boolean;
  tableId?: string;
  buttonId?: string;
  startedAt: string;
  completedAt?: string | null;
  dismissedAt?: string | null;
  leakSignals?: AcademyLeakSignals;
  recordedLeakKeys?: string[];
}

export const EMPTY_ACADEMY_LEAK_SIGNALS: Readonly<AcademyLeakSignals> = Object.freeze({
  limpedHands: 0,
  foldedBigBlind: 0,
  shortStackCalls: 0,
  missedValueBets: 0,
});

const MAX_RECORDED_LEAK_KEYS = 200;

function createEmptyLeakSignals(): AcademyLeakSignals {
  return {
    limpedHands: 0,
    foldedBigBlind: 0,
    shortStackCalls: 0,
    missedValueBets: 0,
  };
}

function toNonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function normalizeLeakSignals(raw: unknown): AcademyLeakSignals {
  if (!raw || typeof raw !== 'object') return createEmptyLeakSignals();
  const obj = raw as Record<string, unknown>;
  return {
    limpedHands: toNonNegativeInt(obj.limpedHands),
    foldedBigBlind: toNonNegativeInt(obj.foldedBigBlind),
    shortStackCalls: toNonNegativeInt(obj.shortStackCalls),
    missedValueBets: toNonNegativeInt(obj.missedValueBets),
  };
}

function normalizeRecordedLeakKeys(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [
    ...new Set(
      raw
        .filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
        .map((k) => k.trim())
    ),
  ].slice(-MAX_RECORDED_LEAK_KEYS);
}

const VALID_DECK_STYLES = new Set<DeckStyle>(['4color', '2color', 'colorblind']);

const CANONICAL_TABLE_SKINS = new Set<string>([
  'classic_green',
  'ocean_blue',
  'crimson',
  'electric_purple',
  'golden_sand',
  'neon_city',
  'ice_cavern',
  'carbon_red',
  'arctic_white',
  'mahogany_red',
  'amethyst_cavern',
  'carbon_ion',
  'jade_city',
]);

const ACADEMY_TABLE_SKIN_ALIASES: Readonly<Record<string, string>> = {
  'classic-green': 'classic_green',
  'green-casino': 'classic_green',
  'default-dark': 'classic_green',
  emerald_felt: 'classic_green',
  'emerald-felt': 'classic_green',
  classic_felt: 'classic_green',
  'classic-felt': 'classic_green',
  'royal-blue': 'ocean_blue',
  'neon-blue-felt': 'ocean_blue',
  'ocean-depths': 'ocean_blue',
  ocean_felt: 'ocean_blue',
  'ocean-felt': 'ocean_blue',
  blue_felt: 'ocean_blue',
  'blue-felt': 'ocean_blue',
  navy_felt: 'ocean_blue',
  'navy-felt': 'ocean_blue',
  'wine-red': 'crimson',
  'red-leather': 'crimson',
  'crimson-club': 'crimson',
  crimson_felt: 'crimson',
  'crimson-felt': 'crimson',
  red_felt: 'crimson',
  'red-felt': 'crimson',
  'purple-haze': 'electric_purple',
  purple_felt: 'electric_purple',
  'purple-felt': 'electric_purple',
  emerald: 'golden_sand',
  'rustic-wood': 'golden_sand',
  royal_gold: 'golden_sand',
  royal_b: 'golden_sand',
  gold_felt: 'golden_sand',
  'gold-felt': 'golden_sand',
  'dark-felt': 'neon_city',
  neon_felt: 'neon_city',
  'neon-felt': 'neon_city',
  'neon-blue': 'ice_cavern',
  neon: 'ice_cavern',
  'classic-brown': 'carbon_red',
  'arctic-suite': 'arctic_white',
  'brown-felt': 'mahogany_red',
  'amethyst-night': 'amethyst_cavern',
  cosmic: 'amethyst_cavern',
  'carbon-ion': 'carbon_ion',
  midnight_casino: 'carbon_ion',
  midnight_felt: 'carbon_ion',
  midnight_a: 'carbon_ion',
  carbon_felt: 'carbon_ion',
  'carbon-felt': 'carbon_ion',
  'casino-green': 'jade_city',
  jade_felt: 'jade_city',
  'jade-felt': 'jade_city',
};

const VALID_BUTTON_SKINS = new Set<string>([
  'classic-white',
  'red-d-gear',
  'gray-d-gear',
  'blue-crystal',
  'gold-star',
  'sports-themed',
  'jade-seal',
  'amethyst-chip',
  'carbon-ion',
  'ocean-pearl',
]);

export function resolveAcademyTableSkinId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return null;
  if (CANONICAL_TABLE_SKINS.has(trimmed)) return trimmed;
  return ACADEMY_TABLE_SKIN_ALIASES[trimmed] ?? null;
}

export function resolveAcademyButtonSkinId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase().replace(/_/g, '-');
  if (!trimmed) return null;
  return VALID_BUTTON_SKINS.has(trimmed) ? trimmed : null;
}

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

function applySkinCarryOverToTheme(
  tableSkinId: string | null,
  buttonSkinId: string | null
): boolean {
  const patch: Record<string, string> = {};
  if (tableSkinId) patch.table_id = tableSkinId;
  if (buttonSkinId) patch.button_id = buttonSkinId;
  if (Object.keys(patch).length === 0) return false;
  try {
    masterBus.emit('UI_THEME_CHANGED', {
      key: 'ALL',
      value: patch,
    });
    return true;
  } catch {
    return false;
  }
}

function emitHandoffChanged(handoff: AcademyGraduationHandoff | null): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    window.dispatchEvent(new CustomEvent(ACADEMY_FIRST_TWENTY_UPDATED_EVENT, { detail: handoff }));
    window.dispatchEvent(new CustomEvent(ACADEMY_FIRST_TWENTY_CHANGED_EVENT, { detail: handoff }));
  } catch {
    /* ignore custom event failures in restricted environments */
  }
}

export function saveAcademyGraduationHandoff(
  handoff: AcademyGraduationHandoff
): AcademyGraduationHandoff {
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
      ...(typeof parsed.skinApplied === 'boolean' ? { skinApplied: parsed.skinApplied } : {}),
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
      leakSignals: normalizeLeakSignals(parsed.leakSignals),
      recordedLeakKeys: normalizeRecordedLeakKeys(parsed.recordedLeakKeys),
    };
  } catch {
    return null;
  }
}

export const loadAcademyGraduationHandoff = readAcademyHandoff;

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
 * Adopts a pending same-origin Academy deck & felt choice once when World Hub wrote
 * `ca_academy_graduation_handoff_v1` directly to localStorage before entry.
 */
export function syncAcademyHandoffDeckIfNeeded(): AcademyGraduationHandoff | null {
  const existing = readAcademyHandoff();
  if (!existing || !existing.active || existing.dismissedAt) return existing;

  let changed = false;
  let deckApplied = Boolean(existing.deckApplied);
  if (!deckApplied) {
    applyDeckStyleToTableSettings(existing.deckStyle);
    deckApplied = true;
    changed = true;
  }

  const resolvedTableId = resolveAcademyTableSkinId(existing.tableId);
  const resolvedButtonId = resolveAcademyButtonSkinId(existing.buttonId);
  let skinApplied = Boolean(existing.skinApplied);
  if (!skinApplied && (resolvedTableId || resolvedButtonId)) {
    skinApplied = applySkinCarryOverToTheme(resolvedTableId, resolvedButtonId);
    changed = true;
  }

  if (!changed) return existing;

  return saveAcademyGraduationHandoff({
    ...existing,
    deckApplied,
    skinApplied,
    ...(resolvedTableId ? { tableId: resolvedTableId } : {}),
    ...(resolvedButtonId ? { buttonId: resolvedButtonId } : {}),
  });
}

/**
 * Initializes or reactivates the First 20 Hands guided session when arriving
 * with `?academy=first20`, preserving prior `handsPlayed` (< 20) and adopting
 * `deckStyle`, `track`, `table`, and `button` preferences cleanly.
 */
export function activateAcademyHandoffFromQuery(search: string): AcademyGraduationHandoff | null {
  const normalized = search.startsWith('?') ? search.slice(1) : search;
  const params = new URLSearchParams(normalized);
  if (params.get('academy') !== 'first20') {
    return syncAcademyHandoffDeckIfNeeded();
  }

  const existing = readAcademyHandoff();
  const queryDeck = parseDeckStyle(params.get('deck') ?? params.get('deckStyle'));
  const hasExplicitStoredDeck = Boolean(existing?.deckStyle);
  const resolvedDeckStyle: DeckStyle = queryDeck ?? existing?.deckStyle ?? getDeckStyle();

  const preserveProgress = Boolean(
    existing && existing.handsPlayed > 0 && existing.handsPlayed < 20
  );
  const handsPlayed = preserveProgress && existing ? existing.handsPlayed : 0;
  const completedHandIds = preserveProgress && existing ? existing.completedHandIds : [];

  const goalParam = params.get('track') ?? params.get('goalTrack') ?? params.get('goal');
  const certParam = params.get('cert') ?? params.get('certificateCode');
  const tableParam = params.get('table') ?? params.get('tableId');
  const buttonParam = params.get('button') ?? params.get('buttonId');

  const shouldApplyDeck = Boolean(queryDeck || (hasExplicitStoredDeck && !existing?.deckApplied));
  if (shouldApplyDeck) {
    applyDeckStyleToTableSettings(resolvedDeckStyle);
  }

  const rawTableCandidate = tableParam?.trim() || existing?.tableId || null;
  const rawButtonCandidate = buttonParam?.trim() || existing?.buttonId || null;
  const resolvedTableId = resolveAcademyTableSkinId(rawTableCandidate);
  const resolvedButtonId = resolveAcademyButtonSkinId(rawButtonCandidate);

  const hasQuerySkin = Boolean(
    (tableParam && resolvedTableId) || (buttonParam && resolvedButtonId)
  );
  const shouldApplySkin = Boolean(
    hasQuerySkin || ((resolvedTableId || resolvedButtonId) && !existing?.skinApplied)
  );
  const appliedSkinNow = shouldApplySkin
    ? applySkinCarryOverToTheme(resolvedTableId, resolvedButtonId)
    : false;
  const skinApplied = Boolean(
    appliedSkinNow || (existing?.skinApplied && (resolvedTableId || resolvedButtonId))
  );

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
    skinApplied,
    ...(resolvedTableId ? { tableId: resolvedTableId } : {}),
    ...(resolvedButtonId ? { buttonId: resolvedButtonId } : {}),
    startedAt: existing?.startedAt || new Date().toISOString(),
    completedAt:
      handsPlayed >= ACADEMY_TARGET_HANDS
        ? (existing?.completedAt ?? new Date().toISOString())
        : null,
    dismissedAt: null,
    leakSignals:
      preserveProgress && existing
        ? normalizeLeakSignals(existing.leakSignals)
        : createEmptyLeakSignals(),
    recordedLeakKeys:
      preserveProgress && existing ? normalizeRecordedLeakKeys(existing.recordedLeakKeys) : [],
  };

  return saveAcademyGraduationHandoff(next);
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

  return saveAcademyGraduationHandoff({
    ...current,
    handsPlayed,
    completedHandIds,
    completedAt,
  });
}

export function dismissAcademyHandoff(): AcademyGraduationHandoff | null {
  const current = readAcademyHandoff();
  if (!current) return null;
  return saveAcademyGraduationHandoff({
    ...current,
    active: false,
    dismissedAt: new Date().toISOString(),
  });
}

export const dismissAcademyGraduationHandoff = dismissAcademyHandoff;

const LEAK_SIGNAL_FIELD: Readonly<Record<AcademyLeakSignalType, keyof AcademyLeakSignals>> = {
  limped: 'limpedHands',
  folded_bb: 'foldedBigBlind',
  short_stack_call: 'shortStackCalls',
  missed_value: 'missedValueBets',
};

const ACADEMY_LEAK_CATALOG: ReadonlyArray<{
  id: AcademyLeakSignalType;
  field: keyof AcademyLeakSignals;
  label: string;
  summary: string;
  ctaLabel: string;
  academyUrl: string;
  feltLabUrl: string;
}> = [
  {
    id: 'limped',
    field: 'limpedHands',
    label: 'Preflop Limping Leak',
    summary:
      'Open-Limping Weakens Your Initiative. Learn Open-Raise Ranges To Take Control Preflop.',
    ctaLabel: 'Fix Your #1 Leak In Poker Academy',
    academyUrl: '/hub/training/academy/phase-3/course-3-1',
    feltLabUrl: '/hub/training/academy/felt-lab?tier=3',
  },
  {
    id: 'folded_bb',
    field: 'foldedBigBlind',
    label: 'Big Blind Over-Folding',
    summary:
      'Defend Your Big Blind Against Min-Raises With Strong Pot Odds Instead Of Surrendering Chips.',
    ctaLabel: 'Fix Your #1 Leak In Poker Academy',
    academyUrl: '/hub/training/academy/phase-3/course-3-2',
    feltLabUrl: '/hub/training/academy/felt-lab?pack=nine-max',
  },
  {
    id: 'short_stack_call',
    field: 'shortStackCalls',
    label: 'Pot Odds & Short-Stack Calling',
    summary: 'Avoid Calling Off Thin Short Stacks. Master Push-Fold Math And Pot Odds Thresholds.',
    ctaLabel: 'Fix Your #1 Leak In Poker Academy',
    academyUrl: '/hub/training/academy/phase-3/course-3-3',
    feltLabUrl: '/hub/training/academy/felt-lab?pack=bubble',
  },
  {
    id: 'missed_value',
    field: 'missedValueBets',
    label: 'Postflop Value & Sizing',
    summary:
      'Checking Back Strong Spots Leaves Chips Behind. Build Clear Postflop Value Bet Sizing.',
    ctaLabel: 'Fix Your #1 Leak In Poker Academy',
    academyUrl: '/hub/training/academy/phase-4/course-4-2',
    feltLabUrl: '/hub/training/academy/felt-lab?tier=4',
  },
];

/**
 * Records a non-intrusive beginner leak signal during an active Academy graduation
 * session. Idempotent per `handKey` + `signal` so reconnects/replays never double-count.
 */
export function recordAcademyLeakSignal(
  signal: AcademyLeakSignalType,
  handKey?: string
): AcademyGraduationHandoff | null {
  const field = LEAK_SIGNAL_FIELD[signal];
  const current = readAcademyHandoff();
  if (!field || !current || !current.active || current.dismissedAt) {
    return current;
  }

  const trimmedHandKey = typeof handKey === 'string' ? handKey.trim() : '';
  const recordedLeakKeys = normalizeRecordedLeakKeys(current.recordedLeakKeys);
  const dedupeKey = trimmedHandKey ? `${signal}:${trimmedHandKey}` : null;

  if (dedupeKey && recordedLeakKeys.includes(dedupeKey)) {
    return current;
  }

  const leakSignals = normalizeLeakSignals(current.leakSignals);
  leakSignals[field] += 1;

  const nextRecordedKeys = dedupeKey
    ? [...recordedLeakKeys, dedupeKey].slice(-MAX_RECORDED_LEAK_KEYS)
    : recordedLeakKeys;

  return saveAcademyGraduationHandoff({
    ...current,
    leakSignals,
    recordedLeakKeys: nextRecordedKeys,
  });
}

/**
 * Identifies the player's #1 beginner leak once at least 5 live hands have been
 * played in the Academy First 20 session, returning the targeted Poker Academy
 * course and Felt Lab drill pack URLs. Ties resolve deterministically by
 * foundational priority (`limped` > `folded_bb` > `short_stack_call` > `missed_value`).
 */
export function detectPrimaryAcademyLeak(
  handoff: AcademyGraduationHandoff | null
): AcademyPrimaryLeak | null {
  if (!handoff || handoff.handsPlayed < 5) {
    return null;
  }
  const signals = normalizeLeakSignals(handoff.leakSignals);

  let best: (typeof ACADEMY_LEAK_CATALOG)[number] | null = null;
  let bestCount = 0;

  for (const entry of ACADEMY_LEAK_CATALOG) {
    const count = signals[entry.field];
    if (count > bestCount) {
      bestCount = count;
      best = entry;
    }
  }

  if (!best || bestCount <= 0) {
    return null;
  }

  return {
    id: best.id,
    label: best.label,
    summary: best.summary,
    ctaLabel: best.ctaLabel,
    academyUrl: best.academyUrl,
    feltLabUrl: best.feltLabUrl,
    count: bestCount,
  };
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
