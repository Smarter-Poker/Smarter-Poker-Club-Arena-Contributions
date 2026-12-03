import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { test, expect, devices, type Page, type Locator, type TestInfo } from '@playwright/test';
import {
  FILTER_SPECS,
  type GameFilterValue,
  type GameFilterSpec,
} from '../../src/components/lobby/advancedFilterSpec';
import { readLobbyPreferenceOwner } from './support/lobbyPreferenceProof';
import { accountAccepted, preferenceCall, requestOwner } from './support/preferenceSaveProof';
import { prepareCashLobbyActions } from './support/cashLobbyOverlays';
import { diamondEntryRead, settleDiamondSpinsOffer } from './support/diamondInvitationOffer';
import {
  tournamentBoardScope,
  TournamentCensusPages,
  type ObservedLobbyScope,
} from './support/lobbySourceCensus';
import {
  lobbyAllStatusesLabel,
  lobbyStatusOption,
  lobbyTabLabel,
  openLobbyStatusMenu,
  selectLobbyAllStatuses,
  selectLobbyStatus,
} from './support/lobbyGameTabs';

// The catalogue supplies control names only. Expected membership below is an
// independent calculation over actual responses, never the product matcher.
const TYPES = ['HOLDEM', 'OMAHA', 'LIMIT', 'MTT', 'SPIN', 'SNG', 'SATELLITE'] as const;
type Tab = (typeof TYPES)[number];
type Row = Record<string, unknown> & { id: string };
const CLUB_ID = process.env.E2E_CLUB_ID || 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
const LABEL: Record<Tab, string> = Object.fromEntries(
  TYPES.map((type) => [type, lobbyTabLabel(type)])
) as Record<Tab, string>;
const CASH = new Set<string>(['HOLDEM', 'OMAHA', 'LIMIT']);
const SORTS = [
  ['recommended', 'Recommended'],
  ['stakes_high', 'Stakes: High To Low'],
  ['stakes_low', 'Stakes: Low To High'],
  ['players', 'Most Players'],
  ['starting_soon', 'Starting Time'],
] as const;
test.use({
  ...devices['iPhone 13'],
  // The seven completed journeys and Retina frame measurements are retained
  // from 41390545949. The closed finish request checks remaining interactions
  // at the same CSS viewport; the complete catalogue keeps native Retina.
  deviceScaleFactor:
    process.env.LOBBY_FILTER_FINISH === '1' ? 1 : devices['iPhone 13'].deviceScaleFactor,
  viewport: { width: 393, height: 852 },
  timezoneId: 'America/Chicago',
  trace: 'off',
  actionTimeout: 10_000,
});
test.describe.configure({ mode: 'default', timeout: 180_000 });

const actionTimelines = new WeakMap<Page, unknown[]>();
const diagnosticRows = new WeakMap<Page, Map<string, Row>>();
const diagnosticScopes = new WeakMap<Page, unknown[]>();
const browserDiagnostics = new WeakMap<Page, unknown[]>();
const publicRowFields = [
  'id',
  'club_id',
  'union_id',
  'is_private',
  'game_type',
  'game_variant',
  'variant',
  'tournament_type',
  'format_contract',
  'status',
  'lifecycle',
  'is_deleted',
  'current_players',
  'max_players',
  'buy_in_amount',
  'buy_in_fee',
  'small_blind',
  'big_blind',
  'cluster_id',
  'start_time',
  'started_at',
  'ended_at',
  'created_at',
  'satellite_target_id',
  'is_satellite',
  'proof_board_census',
  'proof_entry_count',
  'name',
  'is_featured',
  'is_pinned',
  'is_bounty',
  'is_pko',
  'is_mystery_bounty',
  'is_rebuy',
  'is_reentry',
  'cluster_template',
  'cluster_handedness',
  'cluster_mode',
];
function persistProgress(page: Page) {
  const output = test.info().outputPath('attachments', 'filter-action-progress.json');
  mkdirSync(dirname(output), { recursive: true });
  const observer = observationHandles.get(page);
  writeFileSync(
    output,
    JSON.stringify({
      observedAt: Date.now(),
      actions: actionTimelines.get(page),
      sourceRows: [...(diagnosticRows.get(page)?.values() || [])].map((row) =>
        Object.fromEntries(
          publicRowFields.filter((key) => row[key] !== undefined).map((key) => [key, row[key]])
        )
      ),
      membershipScopes: diagnosticScopes.get(page),
      browserDiagnostics: browserDiagnostics.get(page),
      observerErrors: observer?.errors,
      lifecycleWitnesses: observer?.witnesses,
    })
  );
}
const observationHandles = new WeakMap<
  Page,
  { finish: () => Promise<void>; errors: unknown[]; witnesses: unknown[] }
>();
test.afterEach(async ({ page }, info) => {
  const observer = observationHandles.get(page);
  if (!observer) return;
  await observer.finish();
  await info.attach('filter-source-observations.json', {
    body: Buffer.from(
      JSON.stringify({
        errors: observer.errors,
        lifecycleWitnesses: observer.witnesses,
        actions: actionTimelines.get(page),
        browserDiagnostics: browserDiagnostics.get(page),
      })
    ),
    contentType: 'application/json',
  });
  expect(
    observer.errors,
    'Every asynchronous source observation must complete successfully'
  ).toEqual([]);
});

async function clickControl(locator: Locator, options?: Parameters<Locator['click']>[0]) {
  const control = locator.toString();
  const started = Date.now();
  const page = locator.page();
  const action: Record<string, unknown> = { control, started, phase: 'starting', completed: false };
  actionTimelines.get(page)?.push(action);
  persistProgress(page);
  await test.step(control, async () => {
    try {
      const geometry = await locator.evaluateAll((elements) =>
        elements.map((element) => {
          const rect = element.getBoundingClientRect();
          const details = element.closest('details');
          const ancestors = [];
          let fullyVisible =
            rect.width > 0 &&
            rect.height > 0 &&
            rect.top >= 0 &&
            rect.left >= 0 &&
            rect.bottom <= innerHeight &&
            rect.right <= innerWidth;
          for (let parent = element.parentElement; parent; parent = parent.parentElement) {
            const css = getComputedStyle(parent);
            const box = parent.getBoundingClientRect();
            if (
              /(auto|scroll|hidden|clip)/.test(css.overflowY) &&
              (rect.top < box.top || rect.bottom > box.bottom)
            )
              fullyVisible = false;
            if (
              /(auto|scroll|hidden|clip)/.test(css.overflowX) &&
              (rect.left < box.left || rect.right > box.right)
            )
              fullyVisible = false;
            if (parent.scrollHeight > parent.clientHeight) {
              ancestors.push({
                className: parent.className,
                scrollTop: parent.scrollTop,
                height: parent.clientHeight,
                scrollHeight: parent.scrollHeight,
                top: box.top,
                bottom: box.bottom,
              });
            }
          }
          const css = getComputedStyle(element);
          return {
            text: element.textContent?.trim().slice(0, 100),
            rect: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
            detailsOpen: details?.open,
            display: css.display,
            visibility: css.visibility,
            ancestors,
            fullyVisible,
          };
        })
      );
      action.before = geometry;
      action.beforeElapsedMs = Date.now() - started;
      action.phase = 'native-scroll';
      persistProgress(page);
      // This same native reading records all clipping ancestors and decides
      // whether a preliminary scroll is needed. The ordinary click still
      // enforces uniqueness, visibility, stability, enabled state and hit target.
      const fullyVisible = geometry.length === 1 && geometry[0].fullyVisible;
      action.scrollRequired = !fullyVisible;
      if (!fullyVisible) await locator.scrollIntoViewIfNeeded({ timeout: 10_000 });
      action.scrollElapsedMs = Date.now() - started;
      action.phase = 'click';
      persistProgress(page);
      const closesSheet =
        control.includes('Close Game Filters') || /name: ['"]Done['"]/.test(control);
      const dialog = closesSheet ? locator.locator('xpath=ancestor::*[@role="dialog"]') : null;
      await locator.click({ ...options, timeout: 10_000 });
      if (dialog) await expect(dialog).toBeHidden();
      action.completed = true;
    } catch (error) {
      action.error = error instanceof Error ? error.message : String(error);
      persistProgress(page);
      try {
        await page.screenshot({
          path: test.info().outputPath('filter-control-failure.png'),
          timeout: 5_000,
        });
      } catch (capture) {
        action.captureError = capture instanceof Error ? capture.message : String(capture);
      }
      throw error;
    } finally {
      action.elapsedMs = Date.now() - started;
      persistProgress(page);
    }
  });
}

const text = (v: unknown) => String(v ?? '');
const number = (v: unknown) => Number(v) || 0;
const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const sorted = (ids: string[]) => [...ids].sort();
function variant(row: Row, cash: boolean): string {
  const value = text(cash ? row.game_variant : row.game_type || row.variant).toLowerCase();
  const names: [string, RegExp][] = [
    ['flo8', /flo8|limit[_ ]omaha/],
    ['plo8', /plo8|hi\/lo|hilo/],
    ['plo6', /plo6/],
    ['plo5', /plo5/],
    ['plo4', /plo4|^plo$/],
    ['short_deck', /short|^6\+$/],
    ['flh', /flh|limit[_ ]holdem/],
    ['pineapple', /pineapple/],
    ['nlh', /nlh|hold'?em/],
  ];
  return names.find(([, pattern]) => pattern.test(value))?.[0] ?? value;
}
function satellite(row: Row): boolean | null {
  if (
    text(row.variant).toLowerCase() === 'satellite' ||
    text(row.tournament_type).toUpperCase() === 'SATELLITE' ||
    row.satellite_target_id ||
    row.satellite_target ||
    row.format_contract === 'seat-first-satellite-v1'
  )
    return true;
  if (['sng-v1', 'spin-v1'].includes(text(row.format_contract))) return false;
  if (
    ['variant', 'tournament_type', 'satellite_target_id', 'satellite_target'].every(
      (key) => row[key] !== undefined
    )
  )
    return false;
  return /\bsat(?:ellite)?\b/i.test(text(row.name)) ? true : null;
}
function lateTerms(row: Row): { cap: number; current: number; minutes: number; valid: boolean } {
  const fields = [row.current_level, row.late_reg_levels, row.rebuy_levels, row.late_reg_mins];
  const valid =
    row.prize_pool_finalized !== true &&
    fields.every((value) => value == null || (Number.isSafeInteger(value) && number(value) >= 0));
  return {
    cap: number(row.late_reg_levels ?? row.rebuy_levels),
    current: number(row.current_level),
    minutes: number(row.late_reg_mins),
    valid,
  };
}
function lateOpen(row: Row): boolean {
  if (
    !['RUNNING', 'IN_PROGRESS', 'LATE_REG', 'LATE_REGISTRATION'].includes(
      text(row.status).toUpperCase()
    )
  )
    return false;
  const terms = lateTerms(row);
  if (
    !terms.valid ||
    (!terms.cap && !terms.minutes) ||
    (terms.cap > 0 && terms.current >= terms.cap)
  )
    return false;
  return (
    terms.minutes <= 0 || Date.now() < Date.parse(text(row.started_at)) + terms.minutes * 60000
  );
}
function namedConvention(row: Row): string {
  const name = text(row.name).toLowerCase();
  return name.includes('satellite')
    ? 'satellite'
    : /freeroll|free roll/.test(name)
      ? 'freeroll'
      : name.includes('mystery')
        ? 'mystery'
        : /pko|progressive/.test(name)
          ? 'pko'
          : /bounty|ko /.test(name)
            ? 'ko'
            : 'freezeout';
}
function feature(row: Row, key: string, spec: GameFilterSpec, cash: boolean): boolean | null {
  const specFeature = spec.features.find((item) => item.key === key)!;
  if (cash) {
    if (key === 'kill_pot')
      return row.kill_mode === undefined ? null : ['half', 'full'].includes(text(row.kill_mode));
    let settings = object(row.settings);
    if (typeof row.settings === 'string') {
      try {
        settings = object(JSON.parse(row.settings));
      } catch {
        settings = {};
      }
    }
    const read = (field: string) => (row[field] !== undefined ? row[field] : settings[field]);
    const flag = (field: string, defaultValue = false): boolean | null => {
      const value = read(field);
      if (value === undefined) return null;
      if (value === null) return defaultValue;
      if (value === true || value === 'true' || value === 1) return true;
      if (value === false || value === 'false' || value === 0) return false;
      return null;
    };
    const all = (values: (boolean | null)[]): boolean | null =>
      values.includes(false) ? false : values.includes(null) ? null : true;
    const any = (values: (boolean | null)[]): boolean | null =>
      values.includes(true) ? true : values.includes(null) ? null : false;
    const positive = (field: string, integer = false): boolean | null =>
      read(field) === undefined
        ? null
        : Number.isFinite(Number(read(field))) &&
          (integer ? Math.floor(Number(read(field))) : Number(read(field))) > 0;
    const bomb = (): boolean | null => {
      const mode = read('bomb_pot_trigger_mode');
      return all([
        flag('bomb_pot_enabled'),
        mode === undefined
          ? null
          : ['once_per_orbit', 'bomb_pot_only'].includes(text(mode))
            ? true
            : mode === 'timed'
              ? positive('bomb_pot_interval_seconds', true)
              : positive('bomb_pot_frequency', true),
      ]);
    };
    switch (key) {
      case 'ante':
        return all([flag('ante_enabled', true), positive('ante')]);
      case 'auto_straddle':
        return all([flag('straddle_enabled'), flag('auto_utg_straddle')]);
      case 'time_bank':
        return flag('time_bank_enabled', true);
      case 'bomb_pot':
        return bomb();
      case 'bomb_multi_board':
        return all([
          bomb(),
          read('bomb_pot_board_count') != null
            ? number(read('bomb_pot_board_count')) >= 2
            : flag('bomb_pot_double_board'),
        ]);
      case 'rit_choice': {
        const seats = read('max_players');
        if (seats !== undefined && number(seats) > 0 && number(seats) <= 2) return false;
        const enabled = any([
          all([flag('run_it_twice', true), flag('allow_run_it_twice', true)]),
          flag('run_it_twice_enabled'),
        ]);
        return enabled === false ? false : seats === undefined ? null : enabled;
      }
    }
    const values = specFeature.match.map(read).filter((value) => value !== undefined);
    return values.length === 0
      ? null
      : values.some(
          (value) => value === true || value === 'true' || (typeof value === 'number' && value > 0)
        );
  }
  const flag = (field: string, fallback: RegExp): boolean | null =>
    row[field] !== undefined ? row[field] === true : fallback.test(text(row.name)) ? true : null;
  switch (key) {
    case 'pko':
      return row.is_pko !== undefined
        ? row.is_pko === true
        : namedConvention(row) === 'pko'
          ? true
          : null;
    case 'mystery_bounty':
      return row.is_mystery_bounty !== undefined
        ? row.is_mystery_bounty === true
        : namedConvention(row) === 'mystery'
          ? true
          : null;
    case 'bounty': {
      const pko =
        row.is_pko !== undefined
          ? row.is_pko === true
          : namedConvention(row) === 'pko'
            ? true
            : null;
      const mystery =
        row.is_mystery_bounty !== undefined
          ? row.is_mystery_bounty === true
          : namedConvention(row) === 'mystery'
            ? true
            : null;
      if (pko === true || mystery === true) return false;
      const flags = ['is_bounty', 'is_pko', 'is_mystery_bounty'];
      const bounty = flags.some((field) => row[field] === true)
        ? true
        : flags.every((field) => row[field] !== undefined)
          ? false
          : flags.some((field) => row[field] !== undefined)
            ? null
            : ['ko', 'pko', 'mystery'].includes(namedConvention(row))
              ? true
              : null;
      if (bounty !== true) return bounty;
      if (pko === false && mystery === false) return true;
      return flags.some((field) => row[field] !== undefined)
        ? null
        : namedConvention(row) === 'ko'
          ? true
          : null;
    }
    case 'rebuy':
      return flag('is_rebuy', /rebuy/i);
    case 'reentry':
      return flag('is_reentry', /re-entry|reentry/i);
    case 'addon':
      return row.add_on_available === undefined ? null : row.add_on_available === true;
    case 'guaranteed':
      return row.guaranteed_prize === undefined ? null : number(row.guaranteed_prize) > 0;
    case 'satellite':
      return satellite(row);
    case 'late_registration': {
      if (row.prize_pool_finalized === true) return false;
      const terms = lateTerms(row);
      if (terms.valid && (terms.cap > 0 || terms.minutes > 0))
        return row.prize_pool_finalized === undefined ? null : true;
      return row.late_reg_levels !== undefined &&
        row.late_reg_mins !== undefined &&
        (row.late_reg_levels !== null || row.rebuy_levels !== undefined)
        ? false
        : null;
    }
    case 'turbo':
    case 'hyper': {
      if (!['mtt-v1', 'mtt-v2'].includes(text(row.format_contract))) return null;
      let speed = text(row.blind_speed);
      if (!['standard', 'slow', 'turbo', 'hyper_turbo'].includes(speed)) {
        let levels = row.blind_structure;
        if (typeof levels === 'string') {
          try {
            levels = JSON.parse(levels);
          } catch {
            levels = null;
          }
        }
        const opening = Array.isArray(levels)
          ? levels.map(object).find((level) => level.isBreak !== true)
          : undefined;
        const duration = opening
          ? number(opening.durationMinutes ?? opening.duration_minutes) ||
            number(opening.duration) / 60
          : 0;
        if (!duration) return null;
        speed =
          duration <= 2
            ? 'hyper_turbo'
            : duration <= 5
              ? 'turbo'
              : duration >= 12
                ? 'slow'
                : 'standard';
      }
      return speed === (key === 'hyper' ? 'hyper_turbo' : 'turbo');
    }
    case 'private':
      return row.is_private === undefined ? null : row.is_private === true;
    case 'union_event':
      return row.is_xmtt === true || row.union_id != null
        ? true
        : row.is_xmtt === false && row.union_id === null
          ? false
          : null;
    default:
      throw new Error(`Missing independent feature oracle: ${key}`);
  }
}
function style(row: Row): string {
  const key = text(row.cluster_template || object(row.cluster).template_name).toLowerCase();
  if (
    key === 'classic' &&
    row.big_blind_ante_enabled === true &&
    row.nit_game === true &&
    number(row.maintain_percent_min) > 0 &&
    row.bomb_pot_enabled === true
  )
    return 'straight_madness';
  return ['action', 'lightning'].includes(key) ? 'madness' : key;
}
type LedDecision = {
  color: 'blue' | 'red' | 'green' | 'yellow' | 'white';
  sides: 'both' | 'left' | 'none';
};
function expectedExteriorLed(row: Row, spec: GameFilterSpec, cash: boolean): LedDecision {
  if (cash) {
    const key = variant(row, true);
    const template = text(row.cluster_template || object(row.cluster).template_name).toLowerCase();
    const lightning =
      Boolean(row.cluster_id) &&
      ['action', 'madness', 'lightning'].includes(template) &&
      number(row.cluster_handedness ?? row.max_players) === 6 &&
      !['short_deck', 'pineapple', 'plo8', 'flo8'].includes(key);
    const colors: Record<string, LedDecision['color']> = {
      nlh: 'blue',
      flh: 'blue',
      plo4: 'blue',
      plo5: 'red',
      plo6: 'green',
      plo8: 'yellow',
      flo8: 'yellow',
      pineapple: 'yellow',
      short_deck: 'green',
    };
    expect(
      colors[key],
      `Observed cash variant ${key} needs an independent LED palette`
    ).toBeTruthy();
    return { color: lightning ? 'white' : colors[key], sides: 'both' };
  }
  const contract = text(row.format_contract);
  const mtt = ['mtt-v1', 'mtt-v2'].includes(contract);
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' });
  const start = Date.parse(text(row.start_time));
  if (
    (row.is_pinned === true || row.is_featured === true) &&
    Number.isFinite(start) &&
    day.format(start) === day.format(Date.now())
  )
    return { color: 'red', sides: 'none' };
  if (satellite(row) === true) return { color: 'yellow', sides: 'both' };
  if (contract === 'spin-v1') return { color: 'red', sides: 'both' };
  if (['sng-v1', 'seat-first-satellite-v1'].includes(contract))
    return { color: 'green', sides: 'both' };
  expect(mtt, 'Only a known observed tournament contract can select an LED palette').toBe(true);
  if (
    namedConvention(row) === 'freeroll' ||
    number(row.buy_in_amount) + number(row.buy_in_fee) <= 0
  )
    return { color: 'blue', sides: 'both' };
  const bounty = ['pko', 'mystery_bounty', 'bounty'].some(
    (key) => feature(row, key, spec, false) === true
  );
  if (bounty) return { color: 'green', sides: 'left' };
  const freezeout =
    namedConvention(row) === 'freezeout' &&
    !text(row.name).toLowerCase().includes('spin') &&
    !['reentry', 'rebuy'].some((key) => feature(row, key, spec, false) === true);
  return freezeout ? { color: 'white', sides: 'left' } : { color: 'blue', sides: 'both' };
}
async function assertExteriorLeds(
  page: Page,
  rawRows: Map<string, Row>,
  spec: GameFilterSpec,
  cash: boolean
) {
  if (cash) {
    await expect
      .poll(
        () =>
          page
            .locator(
              '.has-premium-chassis:visible tr[data-game-heading][data-kind="cash"] .lt-tournament-heading__name'
            )
            .evaluateAll((titles) =>
              titles.flatMap((title) => {
                const face = title.getBoundingClientRect();
                const walker = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
                const ink: DOMRect[] = [];
                while (walker.nextNode()) {
                  if (!walker.currentNode.textContent?.trim()) continue;
                  const range = document.createRange();
                  range.selectNodeContents(walker.currentNode);
                  ink.push(
                    ...[...range.getClientRects()].filter(
                      (rect) => rect.width > 0 && rect.height > 0
                    )
                  );
                }
                return ink.length &&
                  ink.every(
                    (rect) =>
                      rect.left >= face.left - 1 &&
                      rect.right <= face.right + 1 &&
                      rect.top >= face.top - 1 &&
                      rect.bottom <= face.bottom + 1
                  )
                  ? []
                  : [{ text: title.textContent, face, ink }];
              })
            ),
        {
          message:
            'Full cash titles, including Lightning, must paint inside their actual header face',
        }
      )
      .toEqual([]);
  }
  const readings = await page
    .locator(
      '.has-premium-chassis:visible tbody tr[data-id]:visible, .has-premium-chassis:visible tbody tr[data-game-heading]:visible'
    )
    .evaluateAll((elements) =>
      elements.map((element) => {
        const before = getComputedStyle(element, '::before');
        const after = getComputedStyle(element, '::after');
        return {
          id: element.getAttribute('data-id') || element.getAttribute('data-game-heading')!,
          heading: element.hasAttribute('data-game-heading'),
          titleText:
            element.querySelector('.lt-tournament-heading__name')?.textContent?.trim() ?? null,
          beforeFilter: before.filter,
          beforeArt: before.backgroundImage,
          afterFilter: after.filter,
          afterDisplay: after.display,
          mask: after.maskImage || after.webkitMaskImage,
          clip: after.clipPath,
          actualColor: element.getAttribute('data-led-color'),
          actualSides: element.getAttribute('data-led-sides'),
        };
      })
    );
  expect(readings.length).toBeGreaterThan(0);
  const filters: Record<LedDecision['color'], string> = {
    blue: 'none',
    red: 'hue-rotate(135deg)',
    green: 'hue-rotate(-75deg)',
    yellow: 'hue-rotate(-155deg)',
    white: 'grayscale(1) brightness(1.35)',
  };
  for (const reading of readings) {
    const raw = rawRows.get(reading.id);
    expect(raw, `LED ${reading.id} must have an independently observed raw source`).toBeTruthy();
    const expected = expectedExteriorLed(raw!, spec, cash);
    if (cash && reading.heading) {
      expect(reading.titleText, 'Each cash title is visibly populated').toBeTruthy();
      expect(
        /^Lightning /.test(reading.titleText!),
        'The title must name exactly the raw-source Lightning format'
      ).toBe(expected.color === 'white');
    }
    expect(reading.beforeFilter, 'The silver/black frame art must remain untinted').toBe('none');
    expect(reading.actualColor, `Raw-source palette ${reading.id}`).toBe(expected.color);
    expect(reading.actualSides, `Raw-source LED zones ${reading.id}`).toBe(expected.sides);
    if (expected.sides === 'none') {
      expect(reading.beforeArt).toContain('card-featured.png');
      expect(reading.afterDisplay).toBe('none');
    } else {
      expect(reading.afterDisplay).not.toBe('none');
      expect(reading.afterFilter).toBe(filters[expected.color]);
      expect(reading.clip).toBe('none');
      const mask = reading.mask
        .replace(/rgba?\(([^)]+)\)/g, (_, channels: string) => {
          const values = channels.split(',').map(Number);
          return values.length === 4 && values[3] === 0 ? 'transparent' : 'opaque';
        })
        .replace(/\s+/g, '')
        .replace('90deg', 'toright');
      const both = [
        'linear-gradient(toright,opaque0%5.5%,transparent5.5%94.5%,opaque94.5%100%)',
        'linear-gradient(toright,opaque0%,opaque5.5%,transparent5.5%,transparent94.5%,opaque94.5%,opaque100%)',
      ];
      const left = [
        'linear-gradient(toright,opaque0%5.5%,transparent5.5%100%)',
        'linear-gradient(toright,opaque0%,opaque5.5%,transparent5.5%,transparent100%)',
      ];
      expect(
        expected.sides === 'both' ? both : left,
        'The colored overlay may paint only the exterior 5.5% rails, never the interior'
      ).toContain(mask);
    }
  }
  return readings;
}
function independentlyInScope(row: Row, scope: ObservedLobbyScope): boolean {
  return scope.unionId
    ? row.union_id === scope.unionId ||
        (scope.clubIds.includes(text(row.club_id)) && row.is_private === true)
    : scope.clubIds.includes(text(row.club_id));
}
function completeTournamentMembership(row: Row): boolean {
  return (
    /^[0-9a-f-]{36}$/i.test(text(row.id)) &&
    ['mtt-v1', 'mtt-v2', 'spin-v1', 'sng-v1', 'seat-first-satellite-v1'].includes(
      text(row.format_contract)
    ) &&
    [
      'club_id',
      'union_id',
      'is_private',
      'status',
      'game_type',
      'buy_in_amount',
      'buy_in_fee',
      'current_players',
      'max_players',
    ].every((key) => Object.hasOwn(row, key))
  );
}
function belongsToObservedFamily(row: Row, type: Tab): boolean {
  if (row.proof_board_census !== true) return false;
  const contract = text(row.format_contract);
  if (type === 'SPIN') return contract === 'spin-v1';
  if (type === 'SNG') return ['sng-v1', 'seat-first-satellite-v1'].includes(contract);
  if (type === 'MTT') return ['mtt-v1', 'mtt-v2'].includes(contract);
  if (type === 'SATELLITE')
    return (
      ['mtt-v1', 'mtt-v2', 'spin-v1', 'sng-v1', 'seat-first-satellite-v1'].includes(contract) &&
      satellite(row) === true
    );
  return false;
}
function independentMatch(
  row: Row,
  value: GameFilterValue,
  spec: GameFilterSpec,
  cash: boolean,
  allRows: Map<string, Row>
): boolean {
  const rawStatus = text(row.status).toUpperCase();
  if (!cash) {
    const start = Date.parse(text(row.start_time));
    const hours = number(row.buy_in_amount) + number(row.buy_in_fee) >= 200 ? 144 : 72;
    if (Number.isFinite(start) && start - Date.now() > hours * 60 * 60 * 1000) return false;
  }
  if (cash && (row.is_deleted === true || ['CLOSED', 'DELETED'].includes(rawStatus))) return false;
  if (
    !cash &&
    ![
      'REGISTERING',
      'LATE_REG',
      'LATE_REGISTRATION',
      'STARTING_SOON',
      'RUNNING',
      'IN_PROGRESS',
      'BAGGED',
    ].includes(rawStatus)
  )
    return false;
  if (!cash && ['mtt-v1', 'mtt-v2'].includes(text(row.format_contract))) {
    const started = Date.parse(text(row.started_at));
    const now = Date.now();
    if (Number.isFinite(started)) {
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' });
      if (day.format(started) !== day.format(now)) return false;
    } else if (!Number.isFinite(Date.parse(text(row.start_time)))) return false;
    // Delayed registration remains discoverable until its authoritative lifecycle changes.
  }
  const game = variant(row, cash);
  if (
    value.games.length &&
    !spec.games?.every((item) => value.games.includes(item.key)) &&
    game &&
    !value.games.includes(game)
  )
    return false;
  if (value.styles?.length && !value.styles.includes(style(row))) return false;
  const sat = satellite(row);
  if (value.format.length === 1 && sat !== null && (value.format[0] === 'sats') !== sat)
    return false;
  const price = cash ? number(row.big_blind) : number(row.buy_in_amount) + number(row.buy_in_fee);
  if (value.selectedRanges?.length) {
    if (
      !spec.range.presets.some(
        (preset) =>
          value.selectedRanges!.includes(preset.key) && price >= preset.min && price <= preset.max
      )
    )
      return false;
  } else if (
    (value.rangeMin !== spec.range.min || value.rangeMax !== spec.range.max) &&
    (price < value.rangeMin || price > value.rangeMax)
  )
    return false;
  if (spec.seats && (value.seatMin !== spec.seats.min || value.seatMax !== spec.seats.max)) {
    const seats = number(cash ? row.max_players : row.table_size);
    if (seats > 0 && (seats < value.seatMin || seats > value.seatMax)) return false;
  }
  const isGame = cash && Boolean(row.cluster_id);
  const cap = cash
    ? number(row.max_players)
    : ['mtt-v1', 'mtt-v2'].includes(text(row.format_contract))
      ? 0
      : number(row.max_players);
  const taken = isGame
    ? [...allRows.values()]
        .filter(
          (item) =>
            item.cluster_id === row.cluster_id &&
            item.is_deleted !== true &&
            ['waiting', 'running', 'active'].includes(text(item.status).toLowerCase()) &&
            item.lifecycle != null &&
            item.lifecycle !== 'closed'
        )
        .reduce((sum, item) => sum + number(item.current_players), 0)
    : number(row.current_players);
  const status = text(row.status).toUpperCase();
  if (
    value.statuses.length &&
    !value.statuses.some((key) => {
      switch (key) {
        case 'full':
          return !isGame && cap > 0 && taken >= cap;
        case 'empty':
          return taken === 0;
        case 'open':
          return isGame || (cap > 0 && taken < cap);
        case 'running':
          return ['RUNNING', 'IN_PROGRESS'].includes(status);
        case 'open_reg':
          return ['REGISTERING', 'OPEN', 'PENDING'].includes(status);
        case 'late_reg':
          return lateOpen(row);
        case 'starting_soon':
          return (
            ['REGISTERING', 'OPEN', 'PENDING'].includes(status) &&
            Date.parse(text(row.start_time)) <= Date.now() + 3600000
          );
        default:
          throw new Error(`Missing independent status oracle: ${key}`);
      }
    })
  )
    return false;
  return (
    !value.mustHave.some((key) => feature(row, key, spec, cash) === false) &&
    !value.hide.some((key) => feature(row, key, spec, cash) === true)
  );
}

async function assertLobbyControlsInsidePaint(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const compactDesktop = await page
    .locator('.club-lobby-machine')
    .evaluate((machine) => innerWidth > 900 && machine.dataset.compactLobbyControls === 'true');
  const families = await page
    .locator('.lobby-game-sections__button:visible')
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const box = button.getBoundingClientRect();
        return { left: box.left, top: box.top, width: box.width, height: box.height };
      })
    );
  if (compactDesktop) {
    await expect(page.locator('.club-lobby-command-top__controls')).toBeHidden();
    expect(families).toHaveLength(0);
    await expect(page.locator('.lobby-sticky-filters')).toBeInViewport();
    expect(
      await page.locator('.lobby-sticky-filters > button:visible').count()
    ).toBeGreaterThanOrEqual(2);
  } else {
    await expect(page.locator('.club-lobby-command-top__controls')).toBeVisible();
    expect(families).toHaveLength(2);
    expect(Math.abs(families[0].top - families[1].top)).toBeLessThan(1);
    expect(families[1].left).toBeGreaterThan(families[0].left + families[0].width);
    for (const family of families) expect(family.width / family.height).toBeCloseTo(1566 / 672, 2);
  }
  if (await page.evaluate(() => innerWidth === 393)) {
    const reference = await page
      .locator('.lobby-top__main > .lobby-top__identity, .lobby-top__main > .lobby-bbj')
      .evaluateAll((cards) =>
        cards.map((card) => {
          const box = card.getBoundingClientRect();
          return { width: box.width, height: box.height };
        })
      );
    expect(
      reference,
      'The actual club identity and jackpot form the owner reference pair'
    ).toHaveLength(2);
    await test.info().attach('native-family-reference-pair.json', {
      body: JSON.stringify({ families, reference }),
      contentType: 'application/json',
    });
    for (let index = 0; index < 2; index++) {
      expect(Math.abs(families[index].width - reference[index].width)).toBeLessThanOrEqual(1);
      expect(Math.abs(families[index].height - reference[index].height)).toBeLessThanOrEqual(1);
    }
  }
  await expect
    .poll(
      () =>
        page
          .locator(
            '.lobby-game-sections__button:visible, #lobby-game-section-controls .game-bar__type:visible, #lobby-game-section-controls .quickprefs__chip:visible, #lobby-game-section-controls .game-bar__filter-btn:visible, .lobby-sticky-filters > button:visible'
          )
          .evaluateAll((buttons) =>
            buttons.flatMap((button) => {
              const family = button.classList.contains('lobby-game-sections__button');
              const box = button.getBoundingClientRect();
              const ratio = family ? 1566 / 672 : 3;
              const width = Math.min(box.width, box.height * ratio);
              const height = width / ratio;
              const left = box.left + (box.width - width) / 2;
              const top = box.top + (box.height - height) / 2;
              const face = family
                ? {
                    left: box.left + box.width * 0.185,
                    right: box.right - box.width * 0.185,
                    top: box.top + box.height * 0.22,
                    bottom: box.top + box.height * 0.78,
                  }
                : {
                    left: left + width * 0.12,
                    right: left + width * 0.88,
                    top: top + height * 0.22,
                    bottom: top + height * 0.76,
                  };
              const label = button.querySelector(
                family ? '.lobby-game-sections__well > span' : '.lobby-filter-label__text'
              );
              if (!label) return [{ text: button.textContent, missingLabel: true }];
              const range = document.createRange();
              range.selectNodeContents(label);
              const outside = [...range.getClientRects()].some(
                (rect) =>
                  rect.left < face.left - 1 ||
                  rect.right > face.right + 1 ||
                  rect.top < face.top - 1 ||
                  rect.bottom > face.bottom + 1
              );
              const art = getComputedStyle(button, '::before');
              const wrongFrame = family
                ? !art.borderImageSource.includes('chrome-arena-controls-v1/filter-plate.png') ||
                  art.borderImageSlice !== '0 330 fill'
                : !getComputedStyle(button).backgroundImage.includes(
                    'chrome-arena-controls-v1/filter-plate.png'
                  );
              const scaleY = parseFloat(art.height) / 724;
              const widths = art.borderImageWidth
                .trim()
                .split(/\s+/)
                .map((value) =>
                  /^0(?:\.0+)?$/.test(value)
                    ? 0
                    : /^\d+(?:\.\d+)?px$/.test(value)
                      ? parseFloat(value)
                      : NaN
                );
              const sides =
                widths.length === 1
                  ? [widths[0], widths[0], widths[0], widths[0]]
                  : widths.length === 2
                    ? [widths[0], widths[1], widths[0], widths[1]]
                    : widths.length === 3
                      ? [widths[0], widths[1], widths[2], widths[1]]
                      : widths.length === 4
                        ? widths
                        : [NaN, NaN, NaN, NaN];
              const validWidths =
                widths.length >= 1 && widths.length <= 4 && widths.every(Number.isFinite);
              const scaleLeft = validWidths ? sides[3] / 330 : NaN;
              const scaleRight = validWidths ? sides[1] / 330 : NaN;
              const wrongPaintBounds =
                family &&
                (![
                  scaleY,
                  scaleLeft,
                  scaleRight,
                  parseFloat(art.left),
                  parseFloat(art.top),
                  parseFloat(art.width),
                ].every(Number.isFinite) ||
                  Math.abs(scaleY - scaleLeft) > 0.001 ||
                  Math.abs(scaleY - scaleRight) > 0.001 ||
                  Math.abs(parseFloat(art.left) + 49 * scaleLeft) > 1 ||
                  Math.abs(
                    parseFloat(art.left) + parseFloat(art.width) - 49 * scaleRight - box.width
                  ) > 1 ||
                  Math.abs(parseFloat(art.top) + 98 * scaleY) > 1 ||
                  Math.abs(parseFloat(art.top) + 602 * scaleY - box.height) > 1);
              return outside || wrongFrame || wrongPaintBounds
                ? [{ text: label.textContent, face, outside, wrongFrame, wrongPaintBounds }]
                : [];
            })
          ),
      {
        message: 'Every control label must fit its actual native painted face on phone and desktop',
      }
    )
    .toEqual([]);
}

/** The native lower glass is measured from the approved master, not the text wrapper. */
async function assertRegistrationInkInsideFrame(page: Page) {
  const copy = await page
    .locator(
      '.has-premium-chassis .lt-tournament-heading__name, .has-premium-chassis .lt-tournament-heading__guarantee, .has-premium-chassis .lt-name__table, .has-premium-chassis .premium-cash-style, .has-premium-chassis .compact-lobby__meta'
    )
    .evaluateAll((elements) =>
      elements
        .filter((element) => element.getBoundingClientRect().width && element.textContent?.trim())
        .map((element) => ({ text: element.textContent, color: getComputedStyle(element).color }))
    );
  expect(copy.length, 'The actual lobby must expose game titles or descriptions').toBeGreaterThan(
    0
  );
  expect(copy.filter((item) => item.color !== 'rgb(255, 255, 255)')).toEqual([]);
  await expect
    .poll(
      () =>
        page.locator('tr[data-kind][data-id]:visible').evaluateAll((rows) =>
          rows.flatMap((row) => {
            const frame = row.getBoundingClientRect();
            const minimum = frame.top + frame.width * 0.003 - 1;
            const maximum = frame.top + frame.width * 0.102 + 1;
            return [...row.querySelectorAll('.lt-status,.lt-name__phase')].flatMap((label) => {
              const box = label.getBoundingClientRect();
              if (!box.width || !box.height) return [];
              const cell = label.closest('td');
              if (!cell) return [{ id: row.getAttribute('data-id'), missingCell: true }];
              const cellBox = cell.getBoundingClientRect();
              const cellStyle = getComputedStyle(cell);
              const minimumX = cellBox.left + parseFloat(cellStyle.paddingLeft);
              const maximumX = cellBox.right - parseFloat(cellStyle.paddingRight);
              const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
              const failures: unknown[] = [];
              while (walker.nextNode()) {
                if (!walker.currentNode.textContent?.trim()) continue;
                const range = document.createRange();
                range.selectNodeContents(walker.currentNode);
                for (const ink of range.getClientRects()) {
                  if (
                    ink.top < minimum ||
                    ink.bottom > maximum ||
                    ink.left < minimumX - 1 ||
                    ink.right > maximumX + 1
                  )
                    failures.push({
                      id: row.getAttribute('data-id'),
                      text: label.textContent,
                      top: ink.top - frame.top,
                      bottom: ink.bottom - frame.top,
                      minimum: minimum - frame.top,
                      maximum: maximum - frame.top,
                      left: ink.left,
                      right: ink.right,
                      minimumX,
                      maximumX,
                    });
                }
              }
              return failures;
            });
          })
        ),
      { message: 'Registration labels and exact dates must stay inside the native chrome frame' }
    )
    .toEqual([]);
}

async function assertSort(page: Page, type: Tab | 'ALL', sort: string, raw: Map<string, Row>) {
  const cash = CASH.has(type) || type === 'ALL';
  const effective =
    sort === 'recommended'
      ? cash
        ? 'stakes_high'
        : type === 'MTT'
          ? 'phase'
          : 'tournament-recommended'
      : sort;
  await expect
    .poll(
      async () => {
        const actual = await page
          .locator('[data-testid="lobby-game-row"][data-id]:visible')
          .evaluateAll((elements) =>
            elements.map((element) => ({
              id: element.getAttribute('data-id')!,
              status: element.getAttribute('data-status') || '',
              kind: element.getAttribute('data-kind') || '',
              pinned: element.matches('.is-featured'),
              favorite: Boolean(
                element.querySelector('button[aria-label="Remove From Favorites"]')
              ),
            }))
          );
        const groups = new Map<string, number[][]>();
        for (const item of actual) {
          if (!cash && (item.pinned || item.favorite)) continue;
          if (type === 'ALL' && item.kind !== 'cash') return ['Unexpected Non-Cash ALL Row'];
          const row = raw.get(item.id);
          if (!row) return ['Missing Raw Row'];
          if (item.kind === 'mtt' && row.proof_entry_count == null)
            return ['Missing Committed Entry Count'];
          let clusterPlayers = row.cluster_id
            ? [...raw.values()]
                .filter(
                  (candidate) =>
                    candidate.cluster_id === row.cluster_id &&
                    candidate.is_deleted !== true &&
                    ['waiting', 'running', 'active'].includes(
                      text(candidate.status).toLowerCase()
                    ) &&
                    candidate.lifecycle != null &&
                    candidate.lifecycle !== 'closed'
                )
                .reduce((sum, candidate) => sum + number(candidate.current_players), 0)
            : number(row.current_players);
          if (item.kind === 'mtt' && ['players', 'players_asc'].includes(effective))
            clusterPlayers = number(row.proof_entry_count);
          if (
            ['lightning', 'pending_off', 'draining'].includes(text(row.cluster_mode)) &&
            row.proof_pool_players != null &&
            !['plo8', 'flo8', 'short_deck', 'pineapple'].includes(variant(row, true))
          )
            clusterPlayers = number(row.proof_pool_players);
          const cap = number(row.max_players);
          const gone =
            !cash &&
            ((!['mtt-v1', 'mtt-v2'].includes(text(row.format_contract)) &&
              (number(row.current_players) >= cap ||
                ['RUNNING', 'IN_PROGRESS'].includes(text(row.status).toUpperCase()))) ||
              text(row.status).toUpperCase() === 'BAGGED');
          const group =
            type === 'ALL'
              ? 'all-cash'
              : cash
                ? !['stakes_low', 'stakes_high'].includes(effective)
                  ? `${variant(row, true)}:${clusterPlayers === 0}`
                  : 'cash-price'
                : String(gone);
          const price = cash
            ? number(row.big_blind) * (/^(flh|flo8)$/.test(variant(row, true)) ? 2 : 1)
            : number(row.buy_in_amount) + number(row.buy_in_fee);
          const start = Date.parse(text(row.start_time));
          const scheduledStart =
            type === 'SATELLITE' &&
            (row.format_contract === 'seat-first-satellite-v1' ||
              row.format_contract === 'spin-v1' ||
              (row.format_contract === 'sng-v1' && number(row.max_players) === 2))
              ? Infinity
              : Date.parse(text(row.start_time));
          const phase = lateOpen(row)
            ? 0
            : ['REGISTERING', 'OPEN', 'PENDING'].includes(text(row.status).toUpperCase())
              ? start <= Date.now() + 3600000
                ? 1
                : 2
              : 3;
          const state = text(row.status).toUpperCase();
          const statusRank = [
            'REGISTERING',
            'OPEN',
            'PENDING',
            'ANNOUNCED',
            'LATE_REG',
            'LATE_REGISTRATION',
          ].includes(state)
            ? 0
            : ['RUNNING', 'IN_PROGRESS', 'BAGGED'].includes(state)
              ? 1
              : 2;
          const enterable =
            ['ANNOUNCED', 'REGISTERING', 'STARTING_SOON'].includes(state) ||
            (['RUNNING', 'LATE_REG', 'LATE_REGISTRATION'].includes(state) && lateOpen(row));
          const statusValue =
            (
              {
                open: 0,
                late_reg: 0,
                starting_soon: 1,
                registering: 2,
                running: 4,
                waitlist: 5,
                full: 6,
                closed: 7,
                completed: 8,
              } as Record<string, number>
            )[item.status] ?? 9;
          const value = effective.startsWith('status_')
            ? [statusValue * (effective === 'status_desc' ? -1 : 1)]
            : effective === 'players_asc'
              ? [clusterPlayers]
              : effective === 'phase'
                ? [phase, start]
                : effective === 'tournament-recommended'
                  ? [statusRank, start, -price, -clusterPlayers]
                  : effective === 'starting_soon'
                    ? [enterable ? 0 : 1, scheduledStart, -price, -clusterPlayers]
                    : [
                        effective === 'players'
                          ? -clusterPlayers
                          : effective === 'stakes_high'
                            ? -price
                            : price,
                      ];
          const values = groups.get(group) || [];
          values.push(type === 'ALL' ? [Number(clusterPlayers === 0), ...value] : value);
          groups.set(group, values);
        }
        return [...groups.entries()].flatMap(([group, values]) =>
          values.slice(1).flatMap((value, i) => {
            const prior = values[i];
            const changed = value.findIndex((number, index) => number !== prior[index]);
            return changed >= 0 && value[changed] < prior[changed] ? [{ group, prior, value }] : [];
          })
        );
      },
      {
        message: `${type}/${sort} must reorder actual values within its pin and availability rules`,
      }
    )
    .toEqual([]);
}

async function setup(page: Page) {
  const setupStarted = Date.now();
  expect(
    /^ca-customization-cert-.*@example\.invalid$/.test(process.env.SP_EMAIL || ''),
    'Only the isolated certificate identity may run this journey'
  ).toBe(true);
  page.setDefaultTimeout(10_000);
  actionTimelines.set(page, []);
  const diagnostics: unknown[] = [];
  browserDiagnostics.set(page, diagnostics);
  const safeDiagnostic = (value: string) =>
    value
      .replace(/https?:\/\/[^\s"'<>]+/g, (value) => {
        try {
          const url = new URL(value);
          return url.origin + url.pathname;
        } catch {
          return '[url]';
        }
      })
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[token]')
      .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [token]')
      .replace(
        /((?:access_token|refresh_token|apikey|authorization)["']?\s*[:=]\s*)[^\s,}]+/gi,
        '$1[redacted]'
      )
      .slice(0, 3000);
  const recordDiagnostic = (kind: string, value: Record<string, string>) => {
    if (diagnostics.length >= 50) return;
    diagnostics.push({
      kind,
      observedAt: Date.now(),
      ...Object.fromEntries(
        Object.entries(value).map(([key, value]) => [key, safeDiagnostic(value)])
      ),
    });
    persistProgress(page);
  };
  page.on('pageerror', (error) =>
    recordDiagnostic('pageerror', {
      message: error.message,
      stack: error.stack || '',
    })
  );
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /ErrorBoundary|CHUNK_LOAD_EXHAUSTED|Deferred_service_start_failed/.test(message.text())
    )
      recordDiagnostic('console-error', { message: message.text() });
  });
  page.on('requestfailed', (request) => {
    if (['document', 'script', 'stylesheet'].includes(request.resourceType()))
      recordDiagnostic('requestfailed', {
        url: request.url(),
        resourceType: request.resourceType(),
        message: request.failure()?.errorText || 'Unknown transport failure',
      });
  });
  const participation: string[] = [];
  await page.route(
    /\/(?:action|leave|post-bb|buyin|addchips|rebuy|cashout|sitout|seat-move|seat-change|rest\/v1\/(?:table_seats|tournament_players|wallet_transactions|rpc\/(?:fn_cash_game_join|atomic_table_buyin|fn_lightning_join|fn_lightning_buy_in|fn_take_seat_and_buy_in|fn_register_for_tournament|fn_unregister_from_tournament|fn_leave_seat_and_refund|atomic_table_rebuy|process_tournament_rebuy|fn_join_waitlist)))(?:[/?#]|$)/,
    async (route) => {
      if (['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) return route.continue();
      participation.push(new URL(route.request().url()).pathname);
      await route.abort('blockedbyclient');
    }
  );
  const rawRows = new Map<string, Row>();
  diagnosticRows.set(page, rawRows);
  let observedScope: ObservedLobbyScope | undefined;
  const censusPages = new TournamentCensusPages();
  let completedMainCensuses = 0;
  let realtimeRevision = 0;
  const realtimeRows = new Map<string, Map<string, { revision: number; value: unknown }>>();
  const requestRevisions = new WeakMap<import('@playwright/test').Request, number>();
  const censusRevisions = new Map<string, number>();
  page.on('request', (request) => requestRevisions.set(request, realtimeRevision));
  const scopeWitnesses: unknown[] = [];
  diagnosticScopes.set(page, scopeWitnesses);
  const reads: Promise<void>[] = [];
  const observerErrors: { source: string; message: string }[] = [];
  const lifecycleWitnesses: unknown[] = [];
  const observe = (source: string, work: Promise<void>) => {
    reads.push(
      work.catch((error: unknown) => {
        observerErrors.push({
          source,
          message: error instanceof Error ? error.message : String(error),
        });
      })
    );
  };
  const saves: Record<string, unknown>[] = [];
  const pools = new Map<string, { eligible?: number; players?: number }>();
  const accept = (rows: unknown, boardCensus?: boolean) => {
    if (!Array.isArray(rows)) return;
    for (const value of rows) {
      const row = object(value);
      if (typeof row.id === 'string') {
        const cluster = object(row.cluster);
        rawRows.set(row.id, {
          ...rawRows.get(row.id),
          ...row,
          id: row.id,
          ...(boardCensus !== undefined ? { proof_board_census: boardCensus } : {}),
          ...(cluster.template_name !== undefined
            ? { cluster_template: cluster.template_name }
            : {}),
          ...(cluster.cluster_mode !== undefined ? { cluster_mode: cluster.cluster_mode } : {}),
          proof_pool_players:
            pools.get(text(row.cluster_id))?.players ?? pools.get(text(row.cluster_id))?.eligible,
        });
      }
    }
  };
  // Realtime is an independent raw source too: occupancy/status may change
  // while the player works through the controls. Never compare a fresh board
  // with an obsolete first-load census.
  page.on('websocket', (socket) =>
    socket.on('framereceived', (frame) => {
      try {
        const visit = (value: unknown): void => {
          if (Array.isArray(value)) {
            value.forEach(visit);
            return;
          }
          const data = object(value);
          if (
            typeof data.id === 'string' &&
            (rawRows.has(data.id) ||
              (observedScope &&
                completeTournamentMembership(data) &&
                independentlyInScope(data, observedScope))) &&
            ('current_players' in data ||
              'status' in data ||
              'game_variant' in data ||
              'game_type' in data)
          ) {
            const fields = realtimeRows.get(data.id as string) ?? new Map();
            const revision = ++realtimeRevision;
            for (const [key, value] of Object.entries(data)) fields.set(key, { revision, value });
            realtimeRows.set(data.id as string, fields);
            accept(
              [data],
              observedScope && completeTournamentMembership(data)
                ? independentlyInScope(data, observedScope)
                : undefined
            );
          }
          for (const field of ['payload', 'data', 'record', 'new', 'records'])
            if (data[field] !== undefined) visit(data[field]);
        };
        visit(
          JSON.parse(
            typeof frame.payload === 'string' ? frame.payload : frame.payload.toString('utf8')
          )
        );
      } catch {
        /* Other transport frames are not lobby row records. */
      }
    })
  );
  const readBody = async (response: import('@playwright/test').Response): Promise<unknown> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        response.json(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Source response body exceeded 10s')), 10_000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  const responded = (response: import('@playwright/test').Response) => {
    try {
      const url = new URL(response.url());
      if (!response.ok()) return;
      if (url.pathname.endsWith('/fn_mtt_lobby_entry_counts')) {
        observe(
          url.pathname,
          (async () => {
            const body = await readBody(response);
            if (!Array.isArray(body)) throw new Error('Entry aggregate response is not an array');
            for (const value of body) {
              const answer = object(value);
              const id = text(answer.tournament_id);
              const entries = Number(answer.entries);
              if (!id || !Number.isSafeInteger(entries) || entries < 0)
                throw new Error('Entry aggregate response is invalid');
              rawRows.set(id, { ...rawRows.get(id), id, proof_entry_count: entries });
            }
          })()
        );
        return;
      }
      if (/\/(?:fn_cash_game_lobby|fn_lightning_pool_status)$/.test(url.pathname)) {
        const request = object(response.request().postDataJSON());
        const clusterId = text(request.p_game_id || request.p_cluster_id);
        observe(
          url.pathname,
          (async () => {
            const body = object(await readBody(response));
            const pool = pools.get(clusterId) || {};
            if (url.pathname.endsWith('/fn_cash_game_lobby')) {
              const eligible = object(object(body.lightning).verdict).live_eligible;
              if (eligible != null && Number.isFinite(Number(eligible)))
                pool.eligible = Math.floor(Number(eligible));
            } else if (
              ['BUILDING', 'ACTIVE', 'HOT', 'THIN'].includes(text(body.status).toUpperCase()) &&
              body.players != null &&
              Number.isFinite(Number(body.players))
            )
              pool.players = Math.max(0, Math.round(Number(body.players)));
            pools.set(clusterId, pool);
            for (const row of rawRows.values())
              if (row.cluster_id === clusterId)
                row.proof_pool_players = pool.players ?? pool.eligible;
          })()
        );
        return;
      }
      // Every lobby change is a call to the owner-only save function
      // (migration 20261105183133). Record, in the row shape the checks
      // below read, only the categories the account now holds.
      if (
        url.pathname.endsWith('/rpc/fn_save_lobby_preferences') &&
        response.request().method() === 'POST'
      ) {
        const call = preferenceCall(response.request(), 'fn_save_lobby_preferences');
        if (!call) return;
        observe(
          url.pathname,
          (async () => {
            const userId = await requestOwner(response.request());
            if (!userId) return;
            const filters: Record<string, unknown> = {};
            for (const change of call.changes) {
              const field = typeof change.field === 'string' ? change.field : '';
              if (!field.startsWith('filters.')) continue;
              if (
                await accountAccepted(
                  response,
                  'fn_save_lobby_preferences',
                  userId,
                  field,
                  change.value
                )
              )
                filters[field.slice(8)] = change.value;
            }
            if (Object.keys(filters).length)
              saves.push({ user_id: userId, club_id: call.clubId, filters });
          })()
        );
        return;
      }
      if (response.request().method() !== 'GET' && !url.pathname.endsWith('/get_club_home')) return;
      if (!/\/(?:tables|tournaments|get_club_home)$/.test(url.pathname)) return;
      let tournamentScope: ObservedLobbyScope | undefined;
      if (url.pathname.endsWith('/tournaments')) {
        const queryWitness: Record<string, unknown> = {
          source: 'tournament-query-provenance',
          observedAt: Date.now(),
          query: Object.fromEntries(
            ['select', 'status', 'start_time', 'order', 'limit', 'club_id', 'or', 'id']
              .filter((key) => url.searchParams.has(key))
              .map((key) => [key, url.searchParams.get(key)])
          ),
        };
        scopeWitnesses.push(queryWitness);
        tournamentScope = tournamentBoardScope(url, CLUB_ID);
        queryWitness.boardCensus = Boolean(tournamentScope);
        if (tournamentScope) {
          queryWitness.scope = tournamentScope;
          if (observedScope && JSON.stringify(observedScope) !== JSON.stringify(tournamentScope))
            throw new Error(
              'The complete tournament board membership scope changed during this case'
            );
          observedScope = tournamentScope;
          persistProgress(page);
        }
        // Every ancillary witness remains in memory and is included in the
        // next action/membership/finally snapshot. Rewriting the entire census
        // for each satellite target-name response stalls the actual controls.
      }
      observe(
        url.pathname,
        (async () => {
          const body = await readBody(response);
          // Admit scope from the independent source request, never from
          // the displayed IDs. Union/sibling rows remain in their real census.
          const queryScope = [url.searchParams.get('or'), url.searchParams.get('club_id')].some(
            (value) => value?.includes(CLUB_ID)
          );
          const homeScope =
            url.pathname.endsWith('/get_club_home') &&
            object(response.request().postDataJSON()).p_club_key === CLUB_ID;
          const boardCensus =
            (url.pathname.endsWith('/tournaments') ? Boolean(tournamentScope) : queryScope) ||
            homeScope;
          if (Array.isArray(body) && tournamentScope) {
            // A partial page cannot certify a census or overwrite newer realtime fields.
            const chainUrl = new URL(url);
            chainUrl.searchParams.delete('id');
            chainUrl.searchParams.sort();
            const chainKey = chainUrl.toString();
            if (!url.searchParams.has('id'))
              censusRevisions.set(chainKey, requestRevisions.get(response.request()) ?? 0);
            const count = Number(response.headers()['content-range']?.match(/\/(\d+)$/)?.[1]);
            const complete = censusPages.complete(url, body, count);
            if (!complete) return;
            completedMainCensuses++;
            scopeWitnesses.push({
              source: 'completed-main-census',
              observedAt: Date.now(),
              rows: complete.length,
              terminalCursor: url.searchParams.get('id'),
              scope: tournamentScope,
            });
            const revisionAtRead = censusRevisions.get(chainKey);
            if (revisionAtRead === undefined)
              throw new Error('Missing first census request revision');
            censusRevisions.delete(chainKey);
            for (const value of complete) {
              const row = { ...object(value) };
              for (const [key, change] of realtimeRows.get(String(row.id)) ?? [])
                if (change.revision > revisionAtRead) row[key] = change.value;
              accept(
                [row],
                completeTournamentMembership(row) && independentlyInScope(row, tournamentScope)
              );
            }
          } else if (Array.isArray(body)) accept(body, boardCensus ? true : undefined);
          else {
            accept(body.tables, boardCensus ? true : undefined);
            accept(body.tournaments, boardCensus ? true : undefined);
          }
        })()
      );
    } catch (error) {
      observerErrors.push({
        source: new URL(response.url()).pathname,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };
  page.on('response', responded);
  const finish = async () => {
    page.off('response', responded);
    await Promise.all(reads);
  };
  observationHandles.set(page, { finish, errors: observerErrors, witnesses: lifecycleWitnesses });
  const offer = diamondEntryRead(page);
  await page.goto(`clubs/${CLUB_ID}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await prepareCashLobbyActions(page);
  await expect(page.getByRole('button', { name: 'Cash Games', exact: true })).toBeVisible({
    timeout: 45000,
  });
  await settleDiamondSpinsOffer(page, offer);
  expect(page.url()).not.toMatch(/\/auth\//);
  const owner = await readLobbyPreferenceOwner(page);
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const publishableKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!supabaseUrl || !publishableKey || !process.env.SP_PASS)
    throw new Error('Configured public client and isolated account authentication are required');
  const client = createClient(supabaseUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const login = await client.auth.signInWithPassword({
    email: process.env.SP_EMAIL!,
    password: process.env.SP_PASS,
  });
  if (login.error || login.data.user?.id !== owner)
    throw new Error(
      'Independent lifecycle reader did not authenticate as the isolated browser owner'
    );
  const refreshLifecycle = async (ids: string[]) => {
    if (!ids.length) return;
    expect(ids.every((id) => /^[0-9a-f-]{36}$/i.test(id))).toBe(true);
    const fields = [
      'id',
      'status',
      'current_players',
      'max_players',
      'table_size',
      'game_type',
      'variant',
      'start_time',
      'started_at',
      'format_contract',
      'club_id',
      'union_id',
      'is_private',
      'buy_in_amount',
      'buy_in_fee',
      'name',
      'created_at',
      'is_bounty',
      'is_pko',
      'is_mystery_bounty',
      'is_rebuy',
      'is_reentry',
      'add_on_available',
      'guaranteed_prize',
      'blind_speed',
      'blind_structure',
      'current_level',
      'late_reg_levels',
      'late_reg_mins',
      'rebuy_levels',
      'prize_pool_finalized',
      'is_xmtt',
      'satellite_target_id',
      'satellite_target',
      'is_pinned',
    ];
    const before = ids.map((id) =>
      Object.fromEntries(fields.map((key) => [key, rawRows.get(id)?.[key]]))
    );
    // Read terminal rows too. The app's active-status list legitimately omits them;
    // omission alone never proves deletion or the lifecycle we should expect.
    const { data, error } = await client
      .from('tournaments')
      .select(fields.join(','))
      .in('id', ids)
      .abortSignal(AbortSignal.timeout(10_000));
    if (error || !Array.isArray(data)) {
      observerErrors.push({
        source: 'independent-tournament-lifecycle',
        message: error?.message || 'missing rows',
      });
      throw new Error(`Independent lifecycle read failed: ${error?.message || 'missing rows'}`);
    }
    const rows = data as unknown as Row[];
    lifecycleWitnesses.push({ observedAt: new Date().toISOString(), ids, before, after: rows });
    expect(
      sorted(rows.map((row) => row.id)),
      'Every disputed lifecycle must be independently readable'
    ).toEqual(sorted(ids));
    if (!observedScope)
      throw new Error('No independent tournament membership query scope was observed');
    for (const row of rows)
      accept([row], completeTournamentMembership(row) && independentlyInScope(row, observedScope));
    persistProgress(page);
  };
  const cache = `ca_advanced_filters_${owner}:${CLUB_ID}`;
  const viewCache = `ca_lobby_view_${owner}:${CLUB_ID}`;
  const rows = page.locator('[data-testid="lobby-game-row"][data-id]:visible');
  const ids = () =>
    rows.evaluateAll((elements) => elements.map((element) => element.getAttribute('data-id')!));
  const state = async (type: Tab): Promise<GameFilterValue> =>
    page.evaluate(({ cache, type }) => JSON.parse(localStorage.getItem(cache) || '{}')[type], {
      cache,
      type,
    });
  const view = () =>
    page.evaluate((key) => JSON.parse(localStorage.getItem(key) || '{}'), viewCache);
  const choose = async (type: Tab | 'ALL') => {
    const family = CASH.has(type) || type === 'ALL' ? 'Cash Games' : 'Tournaments';
    const familyButton = page.getByRole('button', { name: family, exact: true });
    if ((await familyButton.getAttribute('aria-expanded')) !== 'true')
      await clickControl(familyButton);
    const tab = page
      .getByRole('tablist', { name: 'Game Type', exact: true })
      .getByRole('tab', { name: lobbyTabLabel(type), exact: true });
    await clickControl(tab);
    await expect(tab).toHaveAttribute('aria-selected', 'true');
  };
  const open = async () => {
    await clickControl(page.locator('#lobby-game-section-controls .game-bar__filter-btn'));
    const sheet = page.getByRole('dialog');
    await expect(sheet).toBeVisible();
    return sheet;
  };
  const deviceScaleFactor = await page.evaluate(() => devicePixelRatio);
  actionTimelines
    .get(page)
    ?.push({ control: 'setup', elapsedMs: Date.now() - setupStarted, deviceScaleFactor });
  return {
    rawRows,
    deviceScaleFactor,
    hasCompleteCensus: () => completedMainCensuses > 0,
    reads,
    observerErrors,
    lifecycleWitnesses,
    refreshLifecycle,
    finish,
    saves,
    participation,
    owner,
    cache,
    viewCache,
    rows,
    ids,
    state,
    view,
    choose,
    open,
  };
}

async function assertMttEntriesAndTypography(
  page: Page,
  h: Awaited<ReturnType<typeof setup>>,
  testInfo: TestInfo
) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    if (!document.fonts.check('700 16px "Roboto Condensed"'))
      throw new Error('Approved lobby font unavailable');
  });
  const readEntryCards = () =>
    h.rows.evaluateAll((elements) =>
      elements
        .filter((row) => row.getAttribute('data-kind') === 'mtt')
        .map((row) => {
          const buy = row.querySelector('td[data-label="Buy-In"]')!;
          const entries = row.querySelector('td[data-label="Entries"]')!;
          const measure = (cell: Element | null) => {
            if (!cell) return null;
            const value = cell.querySelector('.lt-seats__num,.premium-cash-stakes-value');
            if (!value) return null;
            const labelStyle = getComputedStyle(cell, '::before');
            const valueStyle = getComputedStyle(value);
            const box = value.getBoundingClientRect();
            return {
              labelFont: labelStyle.fontSize,
              labelMargin: labelStyle.marginBottom,
              labelFamily: labelStyle.fontFamily,
              labelWeight: labelStyle.fontWeight,
              valueFont: valueStyle.fontSize,
              valueFamily: valueStyle.fontFamily,
              valueWeight: valueStyle.fontWeight,
              valueTop: box.top,
              valueHeight: box.height,
            };
          };
          return {
            id: row.getAttribute('data-id')!,
            numericBuyIn: /^[0-9][0-9,]*$/.test(buy?.textContent?.trim() || ''),
            buy: measure(buy),
            entries: measure(entries),
            count: entries?.querySelector('.lt-seats__num')?.textContent,
            freshness: entries?.querySelector('.lt-seats__num')?.getAttribute('title'),
          };
        })
    );
  await expect
    .poll(async () => {
      const cards = await readEntryCards();
      if (!cards.length) return ['Missing MTT cards'];
      if (!cards.some((card) => card.numericBuyIn)) return ['Missing numeric Buy-In witness'];
      return cards.flatMap((card) => {
        if (!card.buy || !card.entries) return [card.id + ': missing columns'];
        return card.freshness !== 'Entries Including Rebuys' ||
          h.rawRows.get(card.id)?.proof_entry_count == null ||
          Number(card.count?.replaceAll(',', '')) !==
            Number(h.rawRows.get(card.id)?.proof_entry_count) ||
          card.buy.labelFont !== card.entries.labelFont ||
          card.buy.labelMargin !== card.entries.labelMargin ||
          card.buy.labelFamily !== card.entries.labelFamily ||
          card.buy.labelWeight !== card.entries.labelWeight ||
          (card.numericBuyIn &&
            (card.buy.valueFont !== card.entries.valueFont ||
              card.buy.valueFamily !== card.entries.valueFamily ||
              card.buy.valueWeight !== card.entries.valueWeight ||
              Math.abs(card.buy.valueTop - card.entries.valueTop) > 0.6 ||
              Math.abs(card.buy.valueHeight - card.entries.valueHeight) > 0.6))
          ? [card.id + ': entry count or typography differs']
          : [];
      });
    })
    .toEqual([]);
  await testInfo.attach('mtt-live-entries-and-typography.json', {
    body: Buffer.from(JSON.stringify(await readEntryCards())),
    contentType: 'application/json',
  });

  const witness = (await readEntryCards()).find((card) => card.numericBuyIn)!;
  await page
    .locator(`[data-testid="lobby-game-row"][data-id="${witness.id}"]`)
    .scrollIntoViewIfNeeded();
  await testInfo.attach('mtt-live-entries-and-typography.png', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
}

test('live MTT entries match committed counts and Buy-In typography', async ({
  page,
}, testInfo) => {
  // Existing club readiness allows 45s; leave room for source counts, fonts and the picture.
  test.setTimeout(90_000);
  const h = await setup(page);
  await h.choose('MTT');
  await assertMttEntriesAndTypography(page, h, testInfo);
});

test.describe('functional filter matrix', () => {
  // Native layout proof stays Retina in the separate shared case below.
  test.use({ deviceScaleFactor: 1 });
  for (const type of TYPES) {
    test(`every ${type} lobby filter matches live rows and persists`, async ({
      page,
    }, testInfo) => {
      const h = await test.step('Authenticated Lobby Setup', () => setup(page));
      const spec = FILTER_SPECS[type];
      const cash = CASH.has(type);
      await h.choose(type);
      let sheet = await h.open();
      await clickControl(sheet.getByRole('button', { name: /^Reset / }));
      if (type === 'MTT')
        await clickControl(sheet.getByRole('button', { name: 'Include Satellites', exact: true }));
      await expect.poll(async () => Boolean(await h.state(type))).toBe(true);
      await Promise.all(h.reads);
      await expect
        .poll(async () => (await h.ids()).length, {
          message: `${type} needs a real live baseline cohort`,
        })
        .toBeGreaterThan(0);
      const baseline = await h.ids();
      const unrestricted = await h.state(type);
      expect(unrestricted.statuses).toEqual([]);
      expect(unrestricted.mustHave).toEqual([]);
      expect(unrestricted.hide).toEqual([]);
      expect(unrestricted.format).toEqual([]);
      expect(unrestricted.styles).toEqual([]);
      expect(unrestricted.selectedRanges).toEqual([]);
      expect([unrestricted.rangeMin, unrestricted.rangeMax]).toEqual([
        spec.range.min,
        spec.range.max,
      ]);
      expect([unrestricted.seatMin, unrestricted.seatMax]).toEqual([
        spec.seats?.min ?? 3,
        spec.seats?.max ?? 3,
      ]);
      expect(unrestricted.games).toEqual(type === 'MTT' ? spec.games!.map((item) => item.key) : []);
      expect(
        baseline.every((id) => h.rawRows.has(id)),
        'Every baseline row must have an actual source response'
      ).toBe(true);
      if (!cash) {
        await expect
          .poll(h.hasCompleteCensus, {
            message: 'A terminal contiguous main-query page chain must certify the complete census',
            timeout: 10_000,
          })
          .toBe(true);
        await expect
          .poll(() => baseline.every((id) => belongsToObservedFamily(h.rawRows.get(id)!, type)), {
            message:
              'The baseline must independently belong to the scoped source census and selected family',
          })
          .toBe(true);
      }
      const evidence: unknown[] = [];
      await clickControl(sheet.getByRole('button', { name: 'Close Game Filters', exact: true }));
      await Promise.all(h.reads);
      const ledReadings = await assertExteriorLeds(page, h.rawRows, spec, cash);
      evidence.push({ control: 'raw-source-exterior-led-palette', ledReadings });
      await h.rows.first().scrollIntoViewIfNeeded({ timeout: 10_000 });
      await testInfo.attach(`lobby-led-${type.toLowerCase()}-phone.png`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await testInfo.attach(`lobby-led-${type.toLowerCase()}-phone.json`, {
        body: Buffer.from(JSON.stringify(ledReadings)),
        contentType: 'application/json',
      });
      sheet = await h.open();
      const currentCohort = () =>
        cash
          ? baseline
          : [...h.rawRows.values()]
              .filter((row) => belongsToObservedFamily(row, type))
              .map((row) => row.id);
      const check = async (control: string) => {
        const value = await h.state(type);
        expect(value, `${control}: saved account-scoped state`).toBeTruthy();
        let matched: { expected: string[]; actual: string[] } | undefined;
        const started = Date.now();
        let refreshed = false;
        let mismatchSamples = 0;
        const membership: Record<string, unknown> = { kind: 'membership', control, started, value };
        actionTimelines.get(page)?.push(membership);
        persistProgress(page);
        await test.step(`${type}/${control}`, async () => {
          try {
            await expect
              .poll(
                async () => {
                  let actual = sorted(await h.ids());
                  let expected = sorted(
                    currentCohort().filter((id) =>
                      independentMatch(h.rawRows.get(id)!, value, spec, cash, h.rawRows)
                    )
                  );
                  if (
                    !cash &&
                    !refreshed &&
                    JSON.stringify(actual) !== JSON.stringify(expected) &&
                    ++mismatchSamples >= 2
                  ) {
                    refreshed = true;
                    const disputed = [
                      ...new Set([
                        ...actual.filter((id) => !expected.includes(id)),
                        ...expected.filter((id) => !actual.includes(id)),
                      ]),
                    ];
                    await h.refreshLifecycle(disputed);
                    actual = sorted(await h.ids());
                    expected = sorted(
                      currentCohort().filter((id) =>
                        independentMatch(h.rawRows.get(id)!, value, spec, cash, h.rawRows)
                      )
                    );
                  }
                  matched = { actual, expected };
                  membership.latest = matched;
                  persistProgress(page);
                  return JSON.stringify(actual) === JSON.stringify(expected)
                    ? []
                    : [{ actual, expected }];
                },
                {
                  message: `${type}: ${control} must produce exactly the independently matched live rows`,
                }
              )
              .toEqual([]);
          } finally {
            membership.elapsedMs = Date.now() - started;
            persistProgress(page);
            evidence.push({ control, elapsedMs: Date.now() - started, value, ...matched });
          }
        });
      };
      const section = (title: string) =>
        sheet
          .locator('details')
          .filter({ has: page.getByRole('heading', { name: title, exact: true }) });
      const toggleEvery = async (
        title: string,
        items: { key: string; label: string }[],
        field: keyof GameFilterValue
      ) => {
        const area = section(title);
        for (const item of items) {
          const button = area.getByRole('button', { name: item.label, exact: true });
          await expect(button).toBeVisible();
          const before = (await button.getAttribute('aria-pressed')) === 'true';
          for (const on of [!before, before]) {
            await clickControl(button);
            await expect(button).toHaveAttribute('aria-pressed', String(on));
            // The off branch requires actual absence, not another button's colour.
            expect(((await h.state(type))[field] as string[]).includes(item.key)).toBe(on);
            await check(`${title}/${item.key}/${on}`);
          }
        }
      };
      const union = async (
        title: string,
        items: { key: string; label: string }[],
        field: 'games' | 'format' | 'styles' | 'statuses'
      ) => {
        if (items.length < 2) return;
        const original = (await h.state(type))[field] || [];
        const area = section(title);
        for (const [index, item] of items.entries()) {
          const button = area.getByRole('button', { name: item.label, exact: true });
          if (((await button.getAttribute('aria-pressed')) === 'true') !== index < 2)
            await clickControl(button);
        }
        await check(`${field}/two-choice-union`);
        for (const item of items) {
          const button = area.getByRole('button', { name: item.label, exact: true });
          if (
            ((await button.getAttribute('aria-pressed')) === 'true') !==
            original.includes(item.key)
          )
            await clickControl(button);
        }
        await check(`${field}/union-restored`);
      };
      try {
        await check('baseline');
        await assertRegistrationInkInsideFrame(page);
        const availability = await h.rows.evaluateAll((elements) =>
          elements
            .filter(
              (element) =>
                (element.getAttribute('data-kind') !== 'spin' &&
                  element.getAttribute('data-status') === 'open') ||
                (element.getAttribute('data-kind') === 'sng' &&
                  element.getAttribute('data-status') === 'registering')
            )
            .map((element) => element.querySelector('.lt-status')?.textContent?.trim())
        );
        for (const label of availability) expect(label).toBe('Seats Available');
        evidence.push({ control: 'registration-labels', availability });
        if (type === 'MTT') {
          const include = sheet.getByRole('button', { name: 'Include Satellites', exact: true });
          await clickControl(include);
          await expect(include).toHaveAttribute('aria-pressed', 'false');
          await check('satellites/excluded');
          await clickControl(include);
          await expect(include).toHaveAttribute('aria-pressed', 'true');
          await check('satellites/included');
        }
        if (spec.games) await toggleEvery('Games', spec.games, 'games');
        if (spec.format) await toggleEvery('Format', spec.format, 'format');
        if (spec.styles) await toggleEvery('Game Style', spec.styles, 'styles');
        if (spec.games) await union('Games', spec.games, 'games');
        if (spec.format) await union('Format', spec.format, 'format');
        if (spec.styles) await union('Game Style', spec.styles, 'styles');
        const priceArea = sheet.locator('details').filter({
          has: page.getByRole('heading', { name: new RegExp(`^${spec.range.label} ·`) }),
        });
        for (const preset of spec.range.presets) {
          const button = priceArea.getByRole('button', { name: preset.label, exact: true });
          await clickControl(button);
          await expect(button).toHaveAttribute('aria-pressed', 'true');
          await check(`price/${preset.key}/on`);
          await clickControl(button);
          await expect(button).toHaveAttribute('aria-pressed', 'false');
          await check(`price/${preset.key}/off`);
        }
        // Nonadjacent presets are a union; moving a thumb clears that union.
        await clickControl(
          priceArea.getByRole('button', { name: spec.range.presets[0].label, exact: true })
        );
        await clickControl(
          priceArea.getByRole('button', { name: spec.range.presets[3].label, exact: true })
        );
        await check('price/nonadjacent-union');
        const min = sheet.getByRole('slider', { name: `Minimum ${spec.range.label}`, exact: true });
        const max = sheet.getByRole('slider', { name: `Maximum ${spec.range.label}`, exact: true });
        await min.press('Home');
        await min.press('ArrowRight');
        const step = spec.range.min > 0 && spec.range.min < 1 ? 0.01 : 1;
        expect((await h.state(type)).rangeMin).toBeCloseTo(spec.range.min + step, 6);
        expect((await h.state(type)).selectedRanges).toEqual([]);
        await check('price/minimum-keyboard');
        await max.press('Home');
        expect((await h.state(type)).rangeMax).toBeCloseTo(spec.range.min + step * 2, 6);
        await check('price/maximum-clamped-keyboard');
        await min.press('Home');
        await max.press('End');
        await check('price/restored');
        const seatsArea = sheet
          .locator('details')
          .filter({ has: page.getByRole('heading', { name: /^Table Size/ }) });
        await toggleEvery(
          (await seatsArea.getByRole('heading').textContent())!,
          spec.statuses,
          'statuses'
        );
        await union(
          (await seatsArea.getByRole('heading').textContent())!,
          spec.statuses,
          'statuses'
        );
        if (spec.seats) {
          const minimum = sheet.getByRole('slider', { name: 'Minimum Seats', exact: true });
          const maximum = sheet.getByRole('slider', { name: 'Maximum Seats', exact: true });
          await minimum.press('Home');
          await minimum.press('ArrowRight');
          expect((await h.state(type)).seatMin).toBe(spec.seats.min + 1);
          await check('seats/minimum-keyboard');
          await maximum.press('Home');
          expect((await h.state(type)).seatMax).toBe(spec.seats.min + 2);
          await check('seats/maximum-clamped-keyboard');
          await minimum.press('Home');
          await maximum.press('End');
          await check('seats/restored');
        } else await expect(sheet.getByRole('slider', { name: /Seats$/ })).toHaveCount(0);
        for (const name of ['Required Features', 'Exclude Features']) {
          const area = section(name);
          if (await area.count()) await clickControl(area.locator('summary'));
        }
        const shown = spec.features.filter((item) => !item.capability);
        const gated = spec.features.filter((item) => item.capability);
        for (const item of gated)
          if (
            await section('Required Features')
              .getByRole('button', { name: item.label, exact: true })
              .count()
          )
            shown.push(item);
        for (const item of shown) {
          const required = section('Required Features').getByRole('button', {
            name: item.label,
            exact: true,
          });
          const excluded = section('Exclude Features').getByRole('button', {
            name: item.label,
            exact: true,
          });
          const prior = await h.state(type);
          await clickControl(required);
          await expect(required).toHaveAttribute('aria-pressed', 'true');
          await expect(excluded).toHaveAttribute('aria-pressed', 'false');
          await check(`required/${item.key}`);
          await clickControl(excluded);
          await expect(excluded).toHaveAttribute('aria-pressed', 'true');
          await expect(required).toHaveAttribute('aria-pressed', 'false');
          await check(`excluded/${item.key}/mutual-exclusion`);
          await clickControl(excluded);
          await expect(excluded).toHaveAttribute('aria-pressed', 'false');
          await check(`excluded/${item.key}/off`);
          expect((await h.state(type)).mustHave).toEqual(
            prior.mustHave.filter((key) => key !== item.key)
          );
        }
        evidence.push({
          control: 'capability-gated-catalogue',
          shownFeatures: shown.map((item) => item.key),
          unavailableControls: gated
            .filter((item) => !shown.includes(item))
            .map((item) => item.key),
        });
        if (shown.length >= 2) {
          for (const item of shown.slice(0, 2))
            await clickControl(
              section('Required Features').getByRole('button', { name: item.label, exact: true })
            );
          await check('features/required-intersection');
          for (const item of shown.slice(0, 2))
            await clickControl(
              section('Exclude Features').getByRole('button', { name: item.label, exact: true })
            );
          await check('features/excluded-union');
          for (const item of shown.slice(0, 2))
            await clickControl(
              section('Exclude Features').getByRole('button', { name: item.label, exact: true })
            );
          await check('features/restored');
        }
        // Every accordion is independently operable; closing it cannot reset filters.
        for (const details of await sheet.locator('details').all()) {
          const value = await h.state(type);
          const summary = details.locator('summary');
          await clickControl(summary);
          await expect(details).not.toHaveAttribute('open');
          expect(await h.state(type)).toEqual(value);
          await clickControl(summary);
          await expect(details).toHaveAttribute('open', '');
        }
        for (const [key, label] of SORTS.filter(
          ([key]) => !(cash || type === 'SPIN' || type === 'SNG') || key !== 'starting_soon'
        )) {
          const button = section('Sort The Board').getByRole('button', {
            name: label,
            exact: true,
          });
          await clickControl(button);
          await expect(button).toHaveAttribute('aria-pressed', 'true');
          await expect.poll(async () => (await h.view()).sortByTab?.[type]).toBe(key);
          await check(`sort/${key}`);
          await assertSort(page, type, key, h.rawRows);
        }
        // The original quick controls and sheet must write the very same statuses.
        await clickControl(sheet.getByRole('button', { name: 'Close Game Filters', exact: true }));
        const quick = page.locator('.lobby-refinements');
        // The status chips live in the Game Status menu since #12582 (incident 838c2142).
        await openLobbyStatusMenu(quick);
        for (const item of spec.statuses) {
          const button = lobbyStatusOption(quick, item.label);
          await clickControl(button);
          await expect(button).toHaveAttribute('aria-pressed', 'true');
          await check(`quick/${item.key}/on`);
          await clickControl(button);
          await expect(button).toHaveAttribute('aria-pressed', 'false');
          await check(`quick/${item.key}/off`);
        }
        const all = lobbyStatusOption(quick, lobbyAllStatusesLabel(type));
        await clickControl(lobbyStatusOption(quick, spec.statuses[0].label));
        await clickControl(all);
        await expect(all).toHaveAttribute('aria-pressed', 'true');
        expect((await h.state(type)).statuses).toEqual([]);
        await check('quick/all');
        const headings = page.locator('.compact-lobby:visible thead');
        await expect(headings.getByRole('button', { name: /^Game$/ })).toHaveCount(0);
        for (const [pattern, key] of [
          [cash ? /^Stakes/ : /^Buy-In/, 'price'],
          [
            type === 'MTT' ? /^Entries/ : type === 'SATELLITE' ? /^Registered/ : /^Players/,
            'players',
          ],
          [/^Status/, 'status'],
        ] as const) {
          const button = headings.getByRole('button', { name: pattern });
          for (let click = 0; click < 2; click++) {
            await clickControl(button);
            const direction = await button.locator('..').getAttribute('aria-sort');
            expect(['ascending', 'descending']).toContain(direction);
            await assertSort(
              page,
              type,
              key === 'price'
                ? direction === 'ascending'
                  ? 'stakes_low'
                  : 'stakes_high'
                : key === 'players'
                  ? direction === 'ascending'
                    ? 'players_asc'
                    : 'players'
                  : direction === 'ascending'
                    ? 'status_asc'
                    : 'status_desc',
              h.rawRows
            );
            await expect(page.getByRole('menu')).toHaveCount(0);
          }
        }
        // A combined choice survives closing, an actual acknowledged remote write
        // and a completely new document. No environment-storage injection is used.
        sheet = await h.open();
        await clickControl(sheet.getByRole('button', { name: /^Reset / }));
        const combined = sheet.getByRole('button', { name: 'Small', exact: true });
        await clickControl(combined);
        if (spec.games) {
          const games = section('Games');
          for (const [index, item] of spec.games.entries()) {
            const button = games.getByRole('button', { name: item.label, exact: true });
            if (((await button.getAttribute('aria-pressed')) === 'true') !== (index === 0))
              await clickControl(button);
          }
          expect((await h.state(type)).games).toEqual([spec.games[0].key]);
        }
        await check('combined-game-and-price');
        const saved = await h.state(type);
        await clickControl(sheet.getByRole('button', { name: /^Apply .*Filters$/ }));
        await expect(sheet).toBeHidden();
        await expect
          .poll(
            () =>
              h.saves.some(
                (save) =>
                  save.user_id === h.owner &&
                  save.club_id === CLUB_ID &&
                  JSON.stringify(object(save.filters)[type]) === JSON.stringify(saved)
              ),
            { timeout: 15000 }
          )
          .toBe(true);
        const readback = page.waitForResponse(
          (response) =>
            response.ok() &&
            response.request().method() === 'GET' &&
            new URL(response.url()).pathname.endsWith('/user_lobby_filters') &&
            new URL(response.url()).searchParams.get('user_id') === `eq.${h.owner}` &&
            new URL(response.url()).searchParams.get('club_id') === `eq.${CLUB_ID}` &&
            new URL(response.url()).searchParams.get('select')?.split(',').includes('filters') ===
              true
        );
        await page.reload({ waitUntil: 'domcontentloaded' });
        const remote = await (await readback).json();
        expect(object(Array.isArray(remote) ? remote[0] : remote).filters).toBeTruthy();
        expect(object(object(Array.isArray(remote) ? remote[0] : remote).filters)[type]).toEqual(
          saved
        );
        await prepareCashLobbyActions(page);
        await h.choose(type);
        sheet = await h.open();
        expect(await h.state(type)).toEqual(saved);
        await check('combined-game-and-price-after-reload');
        await expect(sheet.getByRole('button', { name: 'Small', exact: true })).toHaveAttribute(
          'aria-pressed',
          'true'
        );
        // Reset affects this tab only, and the close button saves that reset.
        const otherTabs = await page.evaluate(
          ({ cache, type }) =>
            Object.fromEntries(
              Object.entries(JSON.parse(localStorage.getItem(cache) || '{}')).filter(
                ([key]) => key !== type
              )
            ),
          { cache: h.cache, type }
        );
        await clickControl(sheet.getByRole('button', { name: /^Reset / }));
        expect(
          await page.evaluate(
            ({ cache, type }) =>
              Object.fromEntries(
                Object.entries(JSON.parse(localStorage.getItem(cache) || '{}')).filter(
                  ([key]) => key !== type
                )
              ),
            { cache: h.cache, type }
          )
        ).toEqual(otherTabs);
        await clickControl(sheet.getByRole('button', { name: 'Close Game Filters', exact: true }));
        expect(h.participation).toEqual([]);
      } finally {
        await testInfo.attach(`filter-audit-${type}.json`, {
          body: Buffer.from(
            JSON.stringify({
              type,
              deviceScaleFactor: h.deviceScaleFactor,
              baseline,
              controls: evidence,
              lifecycleWitnesses: h.lifecycleWitnesses,
              observerErrors: h.observerErrors,
              actions: actionTimelines.get(page),
              participation: h.participation,
            })
          ),
          contentType: 'application/json',
        });
      }
    });
  }
});

async function assertCashControlsAndHeaders(page: Page, label: string) {
  const rail = page.locator('.lobby-sticky-filters');
  const primary = page.locator('#lobby-game-section-controls .game-bar__filter-btn');
  const inViewportDoors = () =>
    page
      .locator(
        '#lobby-game-section-controls .game-bar__filter-btn, .lobby-sticky-filters button[aria-label="Open Sticky Filters"]'
      )
      .evaluateAll(
        (buttons) =>
          buttons.filter((button) => {
            const box = button.getBoundingClientRect();
            const css = getComputedStyle(button);
            return (
              css.display !== 'none' &&
              css.visibility !== 'hidden' &&
              box.width > 0 &&
              box.height > 0 &&
              box.top >= 0 &&
              box.bottom <= innerHeight &&
              box.left >= 0 &&
              box.right <= innerWidth
            );
          }).length
      );
  for (const viewport of [
    { width: 393, height: 852 },
    { width: 1280, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await page.locator('.lobby-controls__heading').scrollIntoViewIfNeeded({ timeout: 10_000 });
    await expect(rail).toBeHidden();
    await assertLobbyControlsInsidePaint(page);
    await expect(primary).toHaveCount(1);
    await expect(primary).toBeInViewport();
    await expect.poll(inViewportDoors).toBe(1);
    // The Game Status menu's All Tables and the All Games tab are different controls.
    await expect(
      lobbyStatusOption(page.locator('.lobby-refinements'), lobbyAllStatusesLabel('cash'))
    ).toHaveCount(1);
    await test.info().attach(`cash-controls-${label}-${viewport.width}px.png`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    const header = await readScheduleHeader(page, true);
    await test.info().attach(`cash-header-${label}-${viewport.width}px.json`, {
      body: JSON.stringify(header),
      contentType: 'application/json',
    });
    await test.info().attach(`cash-header-${label}-${viewport.width}px.png`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await page.locator('tr[data-id]:visible').last().scrollIntoViewIfNeeded({ timeout: 10_000 });
    await expect(rail).toBeVisible();
    await expect(
      rail.getByRole('button', { name: 'Open Sticky Filters', exact: true })
    ).toHaveCount(1);
    await expect.poll(inViewportDoors).toBe(1);
  }
  await page.setViewportSize({ width: 393, height: 852 });
}

async function readScheduleHeader(page: Page, cash = false) {
  const header = page.locator('.has-premium-chassis:visible thead:visible');
  await expect(header).toHaveCount(1);
  await header.scrollIntoViewIfNeeded({ timeout: 10_000 });
  await expect(header).toBeInViewport();
  const geometry = await header.evaluate((element) => {
    const row = element.querySelector('tr')!;
    const rowBox = row.getBoundingClientRect();
    const rowCss = getComputedStyle(row);
    const painted = (width: string, style: string, color: string) =>
      Number.parseFloat(width) > 0 &&
      !['none', 'hidden'].includes(style) &&
      color !== 'transparent' &&
      !/rgba\([^)]*,\s*0\)/.test(color);
    return {
      viewport: { width: innerWidth, height: innerHeight },
      row: {
        left: rowBox.left + Number.parseFloat(rowCss.borderLeftWidth),
        right: rowBox.right - Number.parseFloat(rowCss.borderRightWidth),
        top: rowBox.top,
        bottom: rowBox.bottom,
        width:
          rowBox.width -
          Number.parseFloat(rowCss.borderLeftWidth) -
          Number.parseFloat(rowCss.borderRightWidth),
      },
      rules: {
        top: painted(rowCss.borderTopWidth, rowCss.borderTopStyle, rowCss.borderTopColor),
        bottom: painted(
          rowCss.borderBottomWidth,
          rowCss.borderBottomStyle,
          rowCss.borderBottomColor
        ),
      },
      cells: [...row.querySelectorAll('th')].map((cell) => {
        const box = cell.getBoundingClientRect();
        const css = getComputedStyle(cell);
        const range = document.createRange();
        range.selectNodeContents(cell.querySelector('.lt-th') || cell);
        const ink = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
        const left = Math.min(...ink.map((rect) => rect.left));
        const right = Math.max(...ink.map((rect) => rect.right));
        const top = Math.min(...ink.map((rect) => rect.top));
        const bottom = Math.max(...ink.map((rect) => rect.bottom));
        return {
          text: cell.textContent?.trim(),
          left: box.left,
          right: box.right,
          top: box.top,
          bottom: box.bottom,
          width: box.width,
          centered:
            ink.length > 0 &&
            Math.abs((left + right - box.left - box.right) / 2) <= 2 &&
            Math.abs((top + bottom - box.top - box.bottom) / 2) <= 2,
          inside:
            ink.length > 0 &&
            left >= box.left - 1 &&
            right <= box.right + 1 &&
            top >= box.top - 1 &&
            bottom <= box.bottom + 1,
          rules: {
            top: painted(css.borderTopWidth, css.borderTopStyle, css.borderTopColor),
            bottom: painted(css.borderBottomWidth, css.borderBottomStyle, css.borderBottomColor),
            right: painted(css.borderRightWidth, css.borderRightStyle, css.borderRightColor),
          },
        };
      }),
    };
  });
  expect(geometry.cells).toHaveLength(4);
  expect(geometry.row.left).toBeGreaterThanOrEqual(0);
  expect(geometry.row.right).toBeLessThanOrEqual(geometry.viewport.width + 1);
  expect(geometry.row.top).toBeGreaterThanOrEqual(0);
  expect(geometry.row.bottom).toBeLessThanOrEqual(geometry.viewport.height + 1);
  for (const [index, cell] of geometry.cells.entries()) {
    expect(cell.text).toMatch(
      [/^Game/i, cash ? /^Stakes/i : /^Buy-In/i, cash ? /^Players/i : /^Entries/i, /^Status/i][
        index
      ]
    );
    expect(cell.left).toBeCloseTo(index ? geometry.cells[index - 1].right : geometry.row.left, 0);
    expect(cell.top).toBeCloseTo(geometry.cells[0].top, 0);
    expect(cell.bottom).toBeCloseTo(geometry.cells[0].bottom, 0);
    expect(cell.width).toBeCloseTo(geometry.row.width * [0.295, 0.137, 0.154, 0.414][index], 0);
    expect(cell.centered, `${cell.text} ink centered inside its painted header cell`).toBe(true);
    expect(cell.inside, `${cell.text} complete inside its painted header cell`).toBe(true);
    expect(geometry.rules.top || cell.rules.top, 'continuous visible top rule').toBe(true);
    expect(geometry.rules.bottom || cell.rules.bottom, 'continuous visible bottom rule').toBe(true);
    if (index < 3) expect(cell.rules.right, `${cell.text} visible vertical divider`).toBe(true);
  }
  expect(geometry.cells[3].right).toBeCloseTo(geometry.row.right, 0);
  return geometry;
}

async function assertCashFamilyStickyTail(
  page: Page,
  h: Awaited<ReturnType<typeof setup>>,
  testInfo: TestInfo
) {
  // ALL has enough actual cash cards to overflow both viewports. The preceding
  // shared journey ends on LIMIT, whose small catalogue need not scroll.
  await h.choose('ALL');
  await expect.poll(async () => (await h.ids()).length).toBeGreaterThan(1);
  const rail = page.locator('.lobby-sticky-filters');
  const controls = page.locator('#lobby-game-section-controls');
  const cashFamily = page.getByRole('button', { name: 'Cash Games', exact: true });
  await clickControl(cashFamily);
  await expect(cashFamily).toHaveAttribute('aria-expanded', 'false');
  await expect(rail).toBeHidden();
  await clickControl(cashFamily);
  await expect(cashFamily).toHaveAttribute('aria-expanded', 'true');
  // Native clicking brings the full selector deck back into view. The compact
  // rail must stay hidden there, then return when those controls scroll away.
  await expect(controls).toBeInViewport();
  await expect(rail).toBeHidden();
  await h.rows.last().scrollIntoViewIfNeeded({ timeout: 10_000 });
  await expect(rail).toBeVisible();
  await expect(rail).toBeInViewport();
  await testInfo.attach('sticky-family-phone.png', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('.lobby-controls__heading').scrollIntoViewIfNeeded({ timeout: 10_000 });
  await expect(controls).toBeInViewport();
  await expect(rail).toBeHidden();
  await assertLobbyControlsInsidePaint(page);
  // Desktop uses its real inner catalogue scroll event, not the phone's page
  // intersection. Resizing alone is not evidence of that desktop transition.
  const desktopRows = page.locator(
    '.lobby-table-wrap:visible .lobby-table > tbody > tr.lt-row[data-kind="cash"][data-id]:visible'
  );
  await expect.poll(() => desktopRows.count()).toBeGreaterThan(1);
  await desktopRows.first().scrollIntoViewIfNeeded({ timeout: 10_000 });
  await desktopRows.last().scrollIntoViewIfNeeded({ timeout: 10_000 });
  await expect
    .poll(() =>
      desktopRows.last().evaluate((row) => row.closest('.lobby-table-wrap')?.scrollTop ?? 0)
    )
    .toBeGreaterThan(0);
  await expect(rail).toBeVisible();
  await expect(rail).toBeInViewport();
  await assertLobbyControlsInsidePaint(page);
  await assertRegistrationInkInsideFrame(page);
  await testInfo.attach('sticky-lobby-wide.png', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
}

test('remaining cash-family and desktop sticky controls stay accessible', async ({
  page,
}, testInfo) => {
  const h = await setup(page);
  await assertCashFamilyStickyTail(page, h, testInfo);
  expect(h.participation).toEqual([]);
});

test('sticky lobby controls and cross-tab sorting remain accessible and durable', async ({
  page,
}, testInfo) => {
  const h = await test.step('Authenticated Lobby Setup', () => setup(page));
  await h.choose('MTT');
  const rail = page.locator('.lobby-sticky-filters');
  await page.locator('.lobby-controls__heading').scrollIntoViewIfNeeded({ timeout: 10_000 });
  await expect(rail).toBeHidden();
  await expect(page.getByRole('button', { name: 'Favorites', exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Browse Game Types', exact: true })).toHaveCount(0);
  const phoneHeader = await readScheduleHeader(page);
  await testInfo.attach('lobby-schedule-header-phone.png', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await testInfo.attach('lobby-schedule-header-phone.json', {
    body: Buffer.from(JSON.stringify(phoneHeader)),
    contentType: 'application/json',
  });
  await assertLobbyControlsInsidePaint(page);
  await testInfo.attach('lobby-square-controls-phone.png', {
    body: await page.locator('.lobby-controls').screenshot(),
    contentType: 'image/png',
  });
  let sheet = await h.open();
  await clickControl(sheet.getByRole('button', { name: /^Reset / }));
  await clickControl(sheet.getByRole('button', { name: 'Recommended', exact: true }));
  await clickControl(sheet.getByRole('button', { name: 'Close Game Filters', exact: true }));
  await expect(h.rows.first()).toBeVisible({ timeout: 30000 });
  const baseline = await h.ids();
  expect(baseline.length).toBeGreaterThan(1);
  await h.rows.last().scrollIntoViewIfNeeded();
  await expect(rail).toBeInViewport();
  const geometry = await rail.evaluate((element) => ({
    top: element.getBoundingClientRect().top,
    height: element.getBoundingClientRect().height,
    viewport: innerHeight,
    width: element.getBoundingClientRect().width,
    document: document.documentElement.scrollWidth,
    viewportWidth: innerWidth,
  }));
  expect(geometry.top).toBeGreaterThanOrEqual(0);
  expect(geometry.top + geometry.height).toBeLessThan(geometry.viewport);
  expect(geometry.document).toBeLessThanOrEqual(geometry.viewportWidth + 1);
  expect(geometry.height).toBeLessThanOrEqual(60);
  await testInfo.attach('sticky-lobby-phone.png', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  // Exercise the compact sheet door while its real rail is visible.
  await clickControl(rail.getByRole('button', { name: 'Open Sticky Filters', exact: true }));
  sheet = page.getByRole('dialog');
  await expect(sheet).toBeVisible();
  await clickControl(sheet.getByRole('button', { name: 'Close Game Filters', exact: true }));
  // Favorites must remain available even after a cash choice carries to MTT.
  const activeFavorites = async () => {
    await expect
      .poll(() =>
        rail.evaluate((element) => {
          const controls = element
            .closest('.club-home')!
            .querySelector('#lobby-game-section-controls')!;
          const top = Math.max(0, Number.parseFloat(getComputedStyle(element).top) || 0);
          return (element as HTMLElement).hidden === controls.getBoundingClientRect().bottom > top;
        })
      )
      .toBe(true);
    return (await rail.isVisible())
      ? rail.getByRole('button', { name: 'Favorites', exact: true })
      : page.locator('.lobby-controls__favorites');
  };
  const visibleDuplicates = async () =>
    page.locator('button').evaluateAll((buttons) => {
      const visible = buttons.filter((button) => {
        const box = button.getBoundingClientRect();
        const style = getComputedStyle(button);
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          box.width > 0 &&
          box.height > 0 &&
          box.top >= 0 &&
          box.bottom <= innerHeight &&
          box.left >= 0 &&
          box.right <= innerWidth
        );
      });
      return {
        favorites: visible.filter((button) => button.textContent?.trim() === 'Favorites').length,
        filters: visible.filter((button) =>
          ['Filters And Sort', 'Open Sticky Filters'].includes(
            button.getAttribute('aria-label') || ''
          )
        ).length,
      };
    });
  await expect.poll(visibleDuplicates).toEqual({ favorites: 1, filters: 1 });
  await clickControl(await activeFavorites());
  await expect(page.locator('.lobby-controls__favorites')).toHaveAttribute('aria-pressed', 'true');
  await expect(h.rows).toHaveCount(0);
  await clickControl(await activeFavorites());
  await expect(page.locator('.lobby-controls__favorites')).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(async () => sorted(await h.ids())).toEqual(sorted(baseline));
  const quickControls = page.locator('.lobby-refinements');
  await expect(quickControls.getByRole('button', { name: 'Favorites', exact: true })).toHaveCount(
    0
  );
  const quickFilters = quickControls.getByRole('button', { name: 'Filters And Sort', exact: true });
  // Empty favorites may have clamped the page back to the primary controls.
  // Return to the natural rows before exercising the compact Browse door.
  await h.rows.last().scrollIntoViewIfNeeded({ timeout: 10_000 });
  await expect(rail).toBeInViewport();
  await clickControl(rail.getByRole('button', { name: 'Browse Game Types', exact: true }));
  await expect(page.locator('#lobby-game-section-controls')).toBeInViewport();
  await expect(rail).toBeHidden();
  await expect(page.getByRole('button', { name: 'Favorites', exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Browse Game Types', exact: true })).toHaveCount(0);
  await expect.poll(visibleDuplicates).toEqual({ favorites: 1, filters: 1 });
  await clickControl(quickFilters);
  sheet = page.getByRole('dialog');
  await expect(sheet).toBeVisible();
  await clickControl(sheet.getByRole('button', { name: 'Close Game Filters', exact: true }));
  const filterPlacement = await quickFilters.evaluate((element) => {
    const running = [...element.parentElement!.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Running'
    )!;
    const filterBox = element.getBoundingClientRect();
    const runningBox = running.getBoundingClientRect();
    return {
      sameRow: Math.abs(filterBox.top - runningBox.top) < 1,
      follows: filterBox.left > runningBox.left,
    };
  });
  expect(filterPlacement).toEqual({ sameRow: true, follows: true });
  await testInfo.attach('lobby-quick-filters-phone.png', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  // Sheet tab changes must select the actual board before saving its sort.
  sheet = await h.open();
  const tabs = sheet.getByRole('group', { name: 'Game Type', exact: true });
  for (const [type, label, sort] of [
    ['SPIN', 'Spins', 'stakes_high'],
    ['SNG', "Sit N Go's", 'stakes_low'],
    ['SATELLITE', 'Satellites', 'players'],
    ['MTT', 'MTT', 'recommended'],
  ] as const) {
    await clickControl(tabs.getByRole('button', { name: label, exact: true }));
    await expect(page.getByRole('tab', { name: LABEL[type], exact: true })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await clickControl(
      sheet.getByRole('button', { name: SORTS.find(([key]) => key === sort)![1], exact: true })
    );
    await expect.poll(async () => (await h.view()).sortByTab?.[type]).toBe(sort);
  }
  const retainedView = await h.view();
  expect(retainedView.sortByTab).toMatchObject({
    SPIN: 'stakes_high',
    SNG: 'stakes_low',
    SATELLITE: 'players',
    MTT: 'recommended',
  });
  // Escape, backdrop, close and Apply all preserve deliberately saved edits.
  const include = sheet.getByRole('button', { name: 'Include Satellites', exact: true });
  await clickControl(include);
  const savedMtt = await h.state('MTT');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  sheet = await h.open();
  expect(await h.state('MTT')).toEqual(savedMtt);
  await page.setViewportSize({ width: 1280, height: 900 });
  await clickControl(page.locator('.afx-overlay'), { position: { x: 1, y: 1 } });
  await expect(sheet).toBeHidden();
  const wideHeader = await readScheduleHeader(page);
  await testInfo.attach('lobby-schedule-header-wide.png', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await testInfo.attach('lobby-schedule-header-wide.json', {
    body: Buffer.from(JSON.stringify(wideHeader)),
    contentType: 'application/json',
  });

  await page.setViewportSize({ width: 393, height: 852 });
  sheet = await h.open();
  expect(await h.state('MTT')).toEqual(savedMtt);
  // Exact scheduled time is a touch control, not a hover-only tooltip.
  await clickControl(sheet.getByRole('button', { name: 'Close Game Filters', exact: true }));
  const exact = page.getByRole('button', { name: 'Show Exact Start Time', exact: true }).first();
  await expect(exact).toBeVisible();
  await clickControl(exact);
  const countdown = page.getByRole('button', { name: 'Show Countdown', exact: true }).first();
  await expect(countdown.locator('time')).toHaveAttribute('datetime', /\d{4}-\d{2}-\d{2}T/);
  await expect(countdown).toContainText(/\d/);
  await assertRegistrationInkInsideFrame(page);
  await testInfo.attach('lobby-exact-start-time-phone.png', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await clickControl(countdown);
  await expect(exact).toBeVisible();
  const bounty = page
    .locator('tr[data-game-heading][data-kind="mtt"]:has([data-tournament-icon="bounty"])')
    .first();
  await expect(bounty, 'The bounty emblem must be verified on a real event').toBeVisible();
  await bounty.scrollIntoViewIfNeeded();
  const bountyGeometry = await bounty.evaluate((element) => {
    const icon = element.querySelector('[data-tournament-icon="bounty"]')!;
    const title = element.querySelector('.lt-tournament-heading__name')!;
    const frame = element.getBoundingClientRect();
    const emblem = icon.getBoundingClientRect();
    return {
      width: emblem.width / frame.width,
      inside: emblem.top >= frame.top && emblem.bottom <= frame.bottom,
      besideTitle: emblem.right < title.getBoundingClientRect().left,
      filter: getComputedStyle(icon).filter,
    };
  });
  expect(bountyGeometry.width).toBeGreaterThanOrEqual(0.1);
  expect(bountyGeometry.inside && bountyGeometry.besideTitle).toBe(true);
  expect(bountyGeometry.filter).toBe('none');
  await expect(
    bounty.locator('[data-lobby-symbol="target"] [data-lobby-art="target"]')
  ).toHaveCount(1);
  await bounty.locator('[data-atlas-width]').evaluate(async (element) => {
    const url = getComputedStyle(element).backgroundImage.match(/^url\(["']?(.*?)["']?\)$/)?.[1];
    if (!url || !url.includes('rocket.webp'))
      throw new Error('The actual rocket target artwork is missing');
    const art = new Image();
    art.src = url;
    await art.decode();
  });
  await testInfo.attach('lobby-white-copy-bounty-phone.png', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  const labelEvidence = await h.rows.evaluateAll((elements) =>
    elements.map((element) => ({
      id: element.getAttribute('data-id')!,
      kind: element.getAttribute('data-kind'),
      state: element.getAttribute('data-status'),
      label: element.querySelector('.lt-status')?.textContent?.trim(),
      phase: element.querySelector('.lt-name__phase')?.textContent?.trim(),
    }))
  );
  for (const item of labelEvidence) {
    const raw = h.rawRows.get(item.id)!;
    expect(item.phase || '').not.toMatch(/Starts In 0:00$/);
    if (item.state === 'open' && item.kind !== 'spin') expect(item.label).toBe('Seats Available');
    if (item.kind === 'mtt' && lateOpen(raw)) expect(item.label).toBe('Late Reg Open');
    if (
      item.kind === 'mtt' &&
      ['RUNNING', 'IN_PROGRESS'].includes(text(raw.status).toUpperCase()) &&
      !lateOpen(raw)
    )
      expect(item.phase).toBe('Registration Closed');
  }
  // The painted registration well is the containment boundary. Condensed
  // glyph ink may extend beyond its line box without leaving that well.
  await assertRegistrationInkInsideFrame(page);
  await testInfo.attach('lobby-registration-labels-phone.png', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  // Long clocks are checked against their real start timestamps whenever the
  // advertised six-day schedule includes one; the boundary itself is unit-pinned.
  const clocks = await h.rows.evaluateAll((elements) =>
    elements
      .filter(
        (element) =>
          Date.parse(element.getAttribute('data-start-time') || '') - Date.now() >= 86400000
      )
      .map((element) => ({
        id: element.getAttribute('data-id'),
        text: element.querySelector('.premium-lobby-clock__value')?.textContent,
      }))
  );
  expect(clocks.length, 'The live future schedule needs a long-countdown witness').toBeGreaterThan(
    0
  );
  for (const clock of clocks) expect(clock.text).toMatch(/^\d+d \d+h$/);
  // Direct heading sorts never reopen the old clipped menu; Game is inert.
  await assertMttEntriesAndTypography(page, h, testInfo);
  const headings = page.locator('.compact-lobby:visible thead');
  await expect(headings.getByRole('button', { name: /^Game$/ })).toHaveCount(0);
  for (const label of [/^Buy-In/, /^Entries/, /^Status/]) {
    const button = headings.getByRole('button', { name: label });
    await clickControl(button);
    const first = await button.locator('..').getAttribute('aria-sort');
    expect(['ascending', 'descending']).toContain(first);
    await clickControl(button);
    await expect(button.locator('..')).toHaveAttribute(
      'aria-sort',
      first === 'ascending' ? 'descending' : 'ascending'
    );
    await expect(page.getByRole('menu')).toHaveCount(0);
  }
  // ALL is a cash-family sort-only sheet, so every displayed choice is meaningful.
  await h.choose('ALL');
  await assertCashControlsAndHeaders(page, 'all');
  await expect(page.locator('tr[data-kind="cash"] .lt-seats__tables')).toHaveCount(0);
  const bolt = page
    .locator('tr[data-kind="cash"][data-lightning-format="true"] [data-lobby-symbol="lightning"]')
    .first();
  await expect(bolt).toBeVisible();
  await bolt.scrollIntoViewIfNeeded();
  await bolt.evaluate(async (element) => {
    const url = getComputedStyle(element).backgroundImage.match(/^url\(["']?(.*?)["']?\)$/)?.[1];
    if (!url || !url.includes('/lightning.png'))
      throw new Error('The Lightning bolt artwork is missing');
    const art = new Image();
    art.src = url;
    await art.decode();
  });
  await testInfo.attach('cash-lightning-bolt-phone.png', {
    body: await bolt.screenshot(),
    contentType: 'image/png',
  });
  const cashPlayers = await page
    .locator('tr[data-kind="cash"] td[data-label="Players"]')
    .evaluateAll((cells) =>
      cells.map((cell) => {
        const number = cell.querySelector('.lt-seats__num');
        const box = cell.getBoundingClientRect();
        const value = number?.getBoundingClientRect();
        return {
          text: cell.textContent?.trim(),
          label: getComputedStyle(cell, '::before').content,
          centered: !!value && Math.abs((value.left + value.right - box.left - box.right) / 2) <= 1,
          numberOnly: !!number && cell.textContent?.trim() === number.textContent?.trim(),
        };
      })
    );
  expect(cashPlayers.length).toBeGreaterThan(0);
  expect(
    cashPlayers.filter(
      (cell) =>
        !cell.centered ||
        !cell.numberOnly ||
        cell.label !== '"Players"' ||
        !/^[0-9,]+$/.test(cell.text || '')
    )
  ).toEqual([]);
  await testInfo.attach('cash-player-count-phone.png', {
    body: await h.rows.first().screenshot(),
    contentType: 'image/png',
  });
  await testInfo.attach('cash-player-count-phone.json', {
    body: Buffer.from(JSON.stringify(cashPlayers)),
    contentType: 'application/json',
  });
  const allBaseline = await h.ids();
  expect(allBaseline.length).toBeGreaterThan(0);
  const quick = page.locator('.lobby-refinements');
  await selectLobbyStatus(quick, 'Running');
  await expect(lobbyStatusOption(quick, 'Running')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  const expectedRunning = allBaseline.filter((id) =>
    ['RUNNING', 'IN_PROGRESS'].includes(text(h.rawRows.get(id)?.status).toUpperCase())
  );
  await expect.poll(async () => sorted(await h.ids())).toEqual(sorted(expectedRunning));
  await selectLobbyAllStatuses(quick, 'ALL');
  await expect.poll(async () => sorted(await h.ids())).toEqual(sorted(allBaseline));
  sheet = await h.open();
  await expect(sheet).toHaveAttribute('aria-label', 'Sort');
  await expect(sheet.getByRole('group', { name: 'Game Type', exact: true })).toHaveCount(0);
  for (const [key, label] of SORTS.filter(([key]) => key !== 'starting_soon')) {
    const button = sheet.getByRole('button', { name: label, exact: true });
    await clickControl(button);
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await h.view()).sortByTab?.ALL).toBe(key);
    // Sorting preserves the complete ALL cash census, rather than certifying
    // only a button colour or whichever subset happened to remain visible.
    await expect.poll(async () => sorted(await h.ids())).toEqual(sorted(allBaseline));
    await assertSort(page, 'ALL', key, h.rawRows);
  }
  await clickControl(sheet.getByRole('button', { name: 'Done', exact: true }));
  await expect(sheet).toBeHidden();
  await h.choose('HOLDEM');
  sheet = await h.open();
  for (const [type, label] of [
    ['HOLDEM', "Hold'em"],
    ['OMAHA', 'Omaha'],
    ['LIMIT', 'Limit'],
  ] as const) {
    await clickControl(
      sheet
        .getByRole('group', { name: 'Game Type', exact: true })
        .getByRole('button', { name: label, exact: true })
    );
    await expect(page.getByRole('tab', { name: LABEL[type], exact: true })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await clickControl(sheet.getByRole('button', { name: 'Recommended', exact: true }));
    await expect.poll(async () => (await h.view()).sortByTab?.[type]).toBe('recommended');
  }
  await clickControl(sheet.getByRole('button', { name: 'Close Game Filters', exact: true }));
  await assertCashFamilyStickyTail(page, h, testInfo);
  expect(h.participation).toEqual([]);
  await testInfo.attach('shared-filter-audit.json', {
    body: Buffer.from(
      JSON.stringify({
        geometry,
        retainedView,
        clocks,
        labelEvidence,
        participation: h.participation,
      })
    ),
    contentType: 'application/json',
  });
});

// The complete run retained seven passing journeys and all 107 MTT filter
// controls. Finish only the MTT sort/persistence tail that its case deadline
// did not reach; do not replay the seven completed journeys.
test('remaining MTT entry and status sorts persist after reload', async ({ page }, testInfo) => {
  const h = await setup(page);
  await h.choose('MTT');
  let sheet = await h.open();
  await clickControl(sheet.getByRole('button', { name: /^Reset / }));
  const include = sheet.getByRole('button', { name: 'Include Satellites', exact: true });
  await clickControl(include);
  await expect(include).toHaveAttribute('aria-pressed', 'true');
  await clickControl(sheet.getByRole('button', { name: 'Close Game Filters', exact: true }));
  await expect.poll(h.hasCompleteCensus).toBe(true);
  await expect.poll(async () => (await h.ids()).length).toBeGreaterThan(0);
  const headings = page.locator('.compact-lobby:visible thead');
  await expect(headings.getByRole('button', { name: /^Game$/ })).toHaveCount(0);
  for (const [pattern, key] of [
    [/^Entries/, 'players'],
    [/^Status/, 'status'],
  ] as const) {
    const button = headings.getByRole('button', { name: pattern });
    for (let click = 0; click < 2; click++) {
      await clickControl(button);
      const direction = await button.locator('..').getAttribute('aria-sort');
      expect(['ascending', 'descending']).toContain(direction);
      await assertSort(
        page,
        'MTT',
        key === 'players'
          ? direction === 'ascending'
            ? 'players_asc'
            : 'players'
          : direction === 'ascending'
            ? 'status_asc'
            : 'status_desc',
        h.rawRows
      );
      await expect(page.getByRole('menu')).toHaveCount(0);
    }
  }
  sheet = await h.open();
  await clickControl(sheet.getByRole('button', { name: /^Reset / }));
  await clickControl(sheet.getByRole('button', { name: 'Small', exact: true }));
  for (const [index, game] of FILTER_SPECS.MTT.games!.entries()) {
    const button = sheet.getByRole('button', { name: game.label, exact: true });
    if (((await button.getAttribute('aria-pressed')) === 'true') !== (index === 0))
      await clickControl(button);
  }
  const saved = await h.state('MTT');
  expect(saved.games).toEqual([FILTER_SPECS.MTT.games![0].key]);
  const checkMembership = async () => {
    await expect
      .poll(async () => {
        const actual = sorted(await h.ids());
        const expected = sorted(
          [...h.rawRows.values()]
            .filter(
              (row) =>
                belongsToObservedFamily(row, 'MTT') &&
                independentMatch(row, saved, FILTER_SPECS.MTT, false, h.rawRows)
            )
            .map((row) => row.id)
        );
        return JSON.stringify(actual) === JSON.stringify(expected);
      })
      .toBe(true);
  };
  await checkMembership();
  await clickControl(sheet.getByRole('button', { name: /^Apply .*Filters$/ }));
  await expect(sheet).toBeHidden();
  await expect
    .poll(
      () =>
        h.saves.some(
          (save) =>
            save.user_id === h.owner &&
            save.club_id === CLUB_ID &&
            JSON.stringify(object(save.filters).MTT) === JSON.stringify(saved)
        ),
      { timeout: 15000 }
    )
    .toBe(true);
  const readback = page.waitForResponse(
    (response) =>
      response.ok() &&
      response.request().method() === 'GET' &&
      new URL(response.url()).pathname.endsWith('/user_lobby_filters') &&
      new URL(response.url()).searchParams.get('user_id') === `eq.${h.owner}` &&
      new URL(response.url()).searchParams.get('club_id') === `eq.${CLUB_ID}` &&
      new URL(response.url()).searchParams.get('select')?.split(',').includes('filters') === true
  );
  await page.reload({ waitUntil: 'domcontentloaded' });
  const remote = await (await readback).json();
  expect(object(object(Array.isArray(remote) ? remote[0] : remote).filters).MTT).toEqual(saved);
  await prepareCashLobbyActions(page);
  await h.choose('MTT');
  sheet = await h.open();
  expect(await h.state('MTT')).toEqual(saved);
  await checkMembership();
  await expect(sheet.getByRole('button', { name: 'Small', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  const otherTabs = await page.evaluate(
    (cache) =>
      Object.fromEntries(
        Object.entries(JSON.parse(localStorage.getItem(cache) || '{}')).filter(
          ([key]) => key !== 'MTT'
        )
      ),
    h.cache
  );
  await clickControl(sheet.getByRole('button', { name: /^Reset / }));
  expect(
    await page.evaluate(
      (cache) =>
        Object.fromEntries(
          Object.entries(JSON.parse(localStorage.getItem(cache) || '{}')).filter(
            ([key]) => key !== 'MTT'
          )
        ),
      h.cache
    )
  ).toEqual(otherTabs);
  await clickControl(sheet.getByRole('button', { name: 'Close Game Filters', exact: true }));
  expect(h.participation).toEqual([]);
  await testInfo.attach('remaining-mtt-sorts-and-persistence.json', {
    body: Buffer.from(JSON.stringify({ saved, actions: actionTimelines.get(page) })),
    contentType: 'application/json',
  });
});
