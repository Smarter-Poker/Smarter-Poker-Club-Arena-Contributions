import { reloadWithWorkerTiming } from './support/shellReloadTrace';
import { traceTableNavigation } from './support/tableNavigationTrace';
import {
  installHorseSeatPaints,
  initialAvatarPaint,
  seatAuthority,
  horseSeatDatabase,
  type SeatPaints,
} from './support/horseSeatWitness';
import { mttPaidAuthority } from './support/mttPaidAuthority';
import {
  installNaturalBoardReveal,
  naturalBoardRevealIntervalsEvidence,
  type NaturalBoardRevealInterval,
} from './support/naturalBoardReveal';
import { createClient } from '@supabase/supabase-js';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  horseSocialFrames,
  horseSocialTableEligible,
  rankHorseSocialCohorts,
  selectHorseSocialSubjects,
  postHandChatDelay,
  sharedPayout,
  type HorseSocialFrame,
} from './support/horseSocialEvidence';
import {
  certifyMobileLiveTableLayout,
  installMobileAwardJournal,
  certifyMobileAwardJournal,
} from './support/mobileLiveTableLayout';
import {
  devices,
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test';
import {
  EngineSocketJournal,
  installLiveTablePresentationJournal,
  liveTablePresentationEvidence,
  whileConnectionBannerStaysHidden,
  whileInitialTableConnects,
  type CausalHandCycle,
} from './support/liveTableRealtime';
import {
  CASH_SPECTATOR_ACTION,
  CASH_TABLE_CARD_SELECTOR,
  admitsForCoverage,
  collectVisibleCashCandidates,
  coverageComplete,
  takeNextLayoutCandidate,
} from './support/cashTableCandidates';
import { createProgressSilenceGuard } from './support/progressSilence';
import { captureEngineFailureHealth } from './support/liveTableFailureHealth';
import {
  refreshPreNavigationSelection,
  retirePausedPreNavigationSubjects,
  nextHandAdvanced,
  endedBeforeNextHand,
} from './support/preNavigationBoard';
import { prepareCashLobbyActions } from './support/cashLobbyOverlays';
import { openLobbyGameSection } from './support/lobbyGameSections';
import { observeTableWalletRequests } from './support/tableWalletRequestProof';
import {
  createSelectionObservation,
  SelectionObservationDeadline,
} from './support/selectionDeadline';
import { remainingObservationMs } from './support/observationDeadline';
import {
  readinessReadCanStart,
  readinessReadTimeout,
  remainingReadTimeout,
} from './support/readinessReadAdmission';
import { assertInitialTableOwnership, classifyUnsubscribes } from './support/initialTableOwnership';
import {
  classifyCaseFailure,
  classifyBoardEnding,
  decideReselection,
  HAND_BOUNDARY_EVENT_TYPES,
  orderByEndurance,
  selectableWhileRunning,
  type TournamentBoardFacts,
  classifyAddOnBreakHold,
  classifySynchronizedBreakHold,
} from './support/tournamentBoardEnding';
import { waitForInitialTableReadiness } from './support/initialTableReadiness';
import {
  classifyMissingTournamentSubject,
  scopedStalledTables,
  type StalledSubject,
} from './support/certifiableSubject';
import { recordNonVerdict } from './support/nonVerdict';
import {
  matchesFixture,
  missingFixtureError,
  proveFixtureAbsence,
  ProductionLacksFixture,
  readFixtureCatalogue,
  type CatalogueReader,
  type FixtureProof,
  type FixtureRequirement,
} from './support/productionFixture';
import {
  classifySpectatorAdmission,
  notObservedRecord,
  occupiedCashTableForBreak,
  SPECTATOR_NOT_OBSERVED_FILE,
  SPECTATOR_NOT_OBSERVED_LATE,
  SPECTATOR_OBSERVE,
} from '../../scripts/ci/cutover-spectator-admission.mjs';
import { admitMttReplacementBudget, MTT_MAX_SUBJECT_MS } from './support/mttSubjectBudget';
import {
  createHudClockReader,
  hudCandidateTableIdBatches,
  hudEventObservationMs,
  HUD_DISCOVERY_CANDIDATE_LIMIT,
  MTT_HUD_LEVEL_CAP_MS,
  mergeHudCandidateTableIds,
  mttCaseTimeoutMs,
  observeHudLevels,
  provenPreHudAttrition,
  OperationalPollFailure,
  scanHudCandidateBatches,
  selectableHudClock,
  waitForSharedNaturalLevel,
  type HudClock,
  type HudLevel,
} from './support/tournamentHudWitness';

import {
  observeEngineHudLevels,
  sharedNaturalEngineLevel,
  type EngineHudLevel,
} from './support/engineHudLevelWitness';
import { lobbyTabLabel } from './support/lobbyGameTabs';

async function expectNoOpponentHud(page: Page): Promise<void> {
  await expect(
    page.locator(
      '.mini-hud, .seat__style-badge, .ft-player__style, .hud-plate, .hud-box, [aria-label="Close Player HUD"]'
    ),
    'A spectator must never receive an opponent stat plate, seat box, player sheet or style badge'
  ).toHaveCount(0);
}

const CERTIFICATION_ENABLED = process.env.LIVE_TABLE_REALTIME_CERTIFICATION === '1';
const CLUB_ID = process.env.E2E_CLUB_ID || 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
const UNION_ID = process.env.E2E_UNION_ID || 'fade0000-0000-0000-0000-000000000001';
const CLUB_LOBBY = `clubs/${CLUB_ID}`;
const PROJECT_NAME = 'webkit-live-table-realtime';
const ENGINE_HEALTH_URL = process.env.ENGINE_HEALTH_URL || 'https://engine.smarter.poker/health';
const EXPECTED_ENGINE_SHA = (process.env.EXPECTED_ENGINE_SHA || '').trim();
const CONNECT_DEADLINE_MS = 12_000;
/** A second, cold browser context hydrating its first table state; not a realtime deadline. */
const PEER_COLD_START_MS = 45_000;
const MAX_GAMEPLAY_SILENCE_MS = 45_000;
const CAUSAL_HAND_TIMEOUT_MS = 90_000;
/** Cash only: named failures must fire before the case's own timeout can. */
const CASH_CASE_TAIL_MS = 15_000;
/** Cash tables raced for the pre-navigation "next hand started" proof. */
const CASH_PROGRESS_CANDIDATES = 8;
const PRESENTATION_DEADLINE_MS = 3_000;
/** Time to read the in-page journal; the accepted window stays PRESENTATION_DEADLINE_MS. */
const PRESENTATION_READ_SLACK_MS = 10_000;
const TOURNAMENT_FORMATS = ['mtt', 'spin', 'sng'] as const;

/**
 * Production was running nothing this case could observe. Not a defect on the
 * live site, and not a pass either: a named non-verdict (10.86 rule 1).
 */
class AbsentCertifiableSubject extends Error {
  constructor(
    message: string,
    readonly evidence: Record<string, unknown>
  ) {
    super(message);
    this.name = 'AbsentCertifiableSubject';
  }
}

type BoardReader = Awaited<ReturnType<typeof createHudClockReader>>;

type CertifiableGameFormat = 'cash' | (typeof TOURNAMENT_FORMATS)[number];

interface RunningTableCandidate {
  capacityHint?: string;
  id: string;
  players: number;
  name: string;
  gameFormat: CertifiableGameFormat;
}

interface EngineTableLiveness {
  tableId: string;
  gameFormat: CertifiableGameFormat | null;
  clubId: string | null;
  seated: number;
  dealable: number;
  handCount: number;
  msSinceProgress: number;
  loopPhase: string;
  paused: boolean;
  running?: boolean;
}

interface EngineHealth {
  version: string;
  releaseSha: string | null;
  liveness: string;
  activeTables: number;
  stalledTableCount: number;
  deadStalledCount: number;
  wholeFleetStalled: boolean;
  /** The engine already names them (GameServer `stalledTables`); read them. */
  stalledTables?: { tableId: string; dealable: number; secsIdle: number }[];
  maintenance?: { active?: boolean; phase?: string | null } | null;
  equityGovernor?: { scale?: number; p50Ms?: number; p99Ms?: number } | null;
  telemetry?: { avgHandDurationMs?: number; avgHandsPerHour?: number } | null;
  tableLiveness: EngineTableLiveness[];
}

interface PreNavigationEngineEvidence {
  before: EngineHealth;
  after: EngineHealth;
  beforeTable: EngineTableLiveness;
  afterTable: EngineTableLiveness;
}

function requireCertificationConfiguration(testInfo: TestInfo, browserName: string): void {
  if (!CERTIFICATION_ENABLED) return;

  if (testInfo.project.name !== PROJECT_NAME || browserName !== 'webkit') {
    throw new Error(
      `Live-table continuity must run in --project=${PROJECT_NAME}; ` +
        `received project=${testInfo.project.name}, browser=${browserName}`
    );
  }
  if (process.env.E2E_REQUIRE_AUTH !== '1') {
    throw new Error('Set E2E_REQUIRE_AUTH=1 so a failed production login cannot become a skip');
  }
  if (!process.env.SP_EMAIL || !process.env.SP_PASS) {
    throw new Error('SP_EMAIL and SP_PASS must identify the isolated production E2E account');
  }
  if (!/^[0-9a-f]{40}$/.test(EXPECTED_ENGINE_SHA)) {
    throw new Error(
      'EXPECTED_ENGINE_SHA must name the exact Club Arena commit the production engine should serve'
    );
  }

  const rawBaseURL = testInfo.project.use.baseURL;
  if (typeof rawBaseURL !== 'string') throw new Error('The WebKit project has no BASE_URL');
  const baseURL = new URL(rawBaseURL);
  const normalizedPath = baseURL.pathname.replace(/\/+$/, '');
  if (baseURL.origin !== 'https://smarter.poker' || normalizedPath !== '/hub/club-arena') {
    throw new Error(
      'Live-table certification is fail-closed to https://smarter.poker/hub/club-arena/'
    );
  }
}

type LivenessScope =
  | { tableIds: string[] }
  | { candidateTableIds: string[] }
  | { gameFormat: (typeof TOURNAMENT_FORMATS)[number] };

async function readEngineHealth(
  request: APIRequestContext,
  scope: LivenessScope,
  timeoutMs = 15_000,
  // Only the cutover spectator sets this: it exists to span the replacement,
  // so an announced break whose freeze has not begun does not disqualify it.
  options: { admitLastHand?: boolean } = {}
): Promise<EngineHealth> {
  const url = new URL(ENGINE_HEALTH_URL);
  url.searchParams.set('cb', String(Date.now()));
  if ('tableIds' in scope || 'candidateTableIds' in scope) {
    const ids = 'tableIds' in scope ? scope.tableIds : scope.candidateTableIds;
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.length).toBeLessThanOrEqual(32);
    url.searchParams.set('liveness_table_ids', ids.join(','));
  } else {
    url.searchParams.set('liveness_format', scope.gameFormat);
    url.searchParams.set('liveness_club_ids', [CLUB_ID, UNION_ID].join(','));
  }
  const response = await request.get(url.toString(), {
    timeout: Math.max(1, Math.min(15_000, Math.floor(timeoutMs))),
    headers: { 'cache-control': 'no-store' },
  });
  expect(response.status(), 'the public engine health endpoint did not answer 200').toBe(200);
  const health = (await response.json()) as EngineHealth;
  expect(health.liveness, 'the production engine did not report liveness=ok').toBe('ok');
  /* THE FLEET IS NOT THIS CERTIFICATE'S SUBJECT, AND ONE WEDGED TABLE IS NOT
     THIS RELEASE (2026-09-30).

     These two lines used to be `stalledTableCount === 0` and
     `deadStalledCount === 0`. Both are FLEET-WIDE aggregates: /health computes
     them across every table the engine owns, whatever scope the caller asked
     for. So on 2026-09-30 one wedged MTT table - `916a88ea`, 8 dealable, last
     hand 17:15:58Z - failed all four cases of every post-deploy run after
     17:20Z with `Expected: 0 / Received: 1` and no table named, including the
     cash network-loss case, which shares nothing with it.

     The engine had already learned this. `wholeFleetStalled` exists precisely
     "so that one stalled table cannot condemn" the rest, after
     `poker_engine_liveness` sat at zero for 136 of 139 minutes on the strength
     of one table out of 312 (server/src/GameServer.ts). And the fleet number
     is not going unwatched: `PokerTablesFrozen` in
     infra/monitoring/engine-freeze-rules.yml pages critical on
     `poker_stalled_tables > 0 for 1m`, and
     scripts/ci/check-alert-rules-match.mjs refuses to be silently green about
     whether it is loaded. That alarm is the reader (10.86 rule 3).

     So: the fleet verdict stays a hard red; a stall on a table this case has
     actually SELECTED stays a hard red and is named (below); and a stall
     anywhere else is reported as what it is - an observation this certificate
     did not make, about a table it is not testing. */
  expect(health.wholeFleetStalled, 'production reported the whole fleet stalled').toBe(false);
  const observedReleaseSha = String(health.releaseSha || '').trim();
  expect(
    observedReleaseSha,
    'the production engine did not expose one full lowercase releaseSha'
  ).toMatch(/^[0-9a-f]{40}$/);
  expect(
    observedReleaseSha,
    `engine releaseSha ${observedReleaseSha || '(missing)'} did not exactly match ${EXPECTED_ENGINE_SHA}`
  ).toBe(EXPECTED_ENGINE_SHA);
  if (
    health.maintenance?.active &&
    !(options.admitLastHand && health.maintenance.phase === 'last_hand')
  ) {
    throw new Error(
      `production engine is in scheduled maintenance (${health.maintenance.phase || 'unknown phase'}); ` +
        'live-table continuity must be certified after normal dealing resumes'
    );
  }
  expect(Array.isArray(health.tableLiveness), 'engine health omitted per-table liveness').toBe(
    true
  );
  expect(
    health.tableLiveness.length,
    'scoped health exceeded its public response bound'
  ).toBeLessThanOrEqual(32);
  expect(
    new Set(health.tableLiveness.map((t) => t.tableId)).size,
    'duplicate table progress evidence'
  ).toBe(health.tableLiveness.length);
  for (const table of health.tableLiveness) {
    expect(table.tableId, 'progress evidence omitted a table UUID').toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    );
    for (const count of [table.seated, table.dealable, table.handCount]) {
      expect(Number.isSafeInteger(count), 'progress evidence omitted an integer counter').toBe(
        true
      );
      expect(count).toBeGreaterThanOrEqual(0);
    }
    expect(
      Number.isFinite(table.msSinceProgress),
      'progress evidence omitted its inactivity clock'
    ).toBe(true);
    expect(table.msSinceProgress).toBeGreaterThanOrEqual(0);
    expect(typeof table.paused).toBe('boolean');
    expect(typeof table.loopPhase).toBe('string');
    if ('tableIds' in scope || 'candidateTableIds' in scope)
      expect(
        'tableIds' in scope ? scope.tableIds : scope.candidateTableIds,
        'health returned an unrequested table'
      ).toContain(table.tableId);
    else {
      expect(table.gameFormat).toBe(scope.gameFormat);
      expect([CLUB_ID, UNION_ID], 'health returned an out-of-scope tournament').toContain(
        table.clubId
      );
    }
  }
  /* OBSERVED TABLE IDS ARE THE SUBJECT; CANDIDATE IDS AND FORMAT ARE SEARCHES.
     When this case has named the tables it is tracking, one of them going
     silent past the engine's own two-minute stall threshold is production
     failing in front of the certificate, and it is named and red. A
     format-wide read is the engine's own sample of up to 32 tables the case
     has not chosen: a wedged table in there is not this certificate's subject,
     it disqualifies itself as a candidate, and if it turns out to be the
     reason no candidate exists at all, classifyMissingTournamentSubject turns
     it back into a red with the table named. */
  if ('tableIds' in scope) {
    expect(
      scopedStalledTables(health.tableLiveness),
      'a table this case is certifying had stopped dealing'
    ).toEqual([]);
  }
  reportStallsThisCertificateIsNotJudging(health, scope);
  return health;
}

/**
 * Say the fleet number out loud without charging it to this release.
 *
 * Deduplicated by content: `readEngineHealth` runs on every poll, and an
 * observation repeated two hundred times is noise, which is how a real signal
 * gets ignored (10.83).
 */
const reportedFleetStalls = new Set<string>();
function reportStallsThisCertificateIsNotJudging(health: EngineHealth, scope: LivenessScope): void {
  if (health.stalledTableCount === 0 && health.deadStalledCount === 0) return;
  const judged = 'tableIds' in scope ? new Set(scope.tableIds) : new Set<string>();
  const elsewhere = [
    ...(health.stalledTables ?? []).filter((table) => !judged.has(table.tableId)),
    ...scopedStalledTables(health.tableLiveness)
      .filter((table) => !judged.has(table.tableId))
      .map((table) => ({
        tableId: table.tableId,
        dealable: table.dealable,
        secsIdle: table.secsIdle,
      })),
  ].filter(
    (table, index, all) => all.findIndex((other) => other.tableId === table.tableId) === index
  );
  const named = elsewhere
    .map((table) => `${table.tableId} (${table.dealable} dealable, idle ${table.secsIdle}s)`)
    .join('; ');
  const signature = `${health.stalledTableCount}|${health.deadStalledCount}|${named}`;
  if (reportedFleetStalls.has(signature)) return;
  reportedFleetStalls.add(signature);
  console.log(
    `::warning::The production engine reports ${health.stalledTableCount} stalled and ` +
      `${health.deadStalledCount} dead-stalled table(s) of ${health.activeTables} active, ` +
      'outside the scope this certificate observed' +
      (named ? `: ${named}. ` : '. ') +
      'PokerTablesFrozen (infra/monitoring/engine-freeze-rules.yml) owns that alarm.'
  );
}

function healthyRunningTable(
  health: EngineHealth,
  tableId: string,
  expectedFormat?: CertifiableGameFormat
): EngineTableLiveness | null {
  const table = health.tableLiveness.find((entry) => entry.tableId === tableId) || null;
  if (
    !table ||
    (expectedFormat !== undefined && table.gameFormat !== expectedFormat) ||
    table.paused ||
    table.seated < 2 ||
    table.dealable < 2 ||
    table.handCount < 1 ||
    table.msSinceProgress > MAX_GAMEPLAY_SILENCE_MS
  ) {
    return null;
  }
  return table;
}

async function visibleRunningCashCandidates(page: Page): Promise<RunningTableCandidate[]> {
  // Cluster game cards retain the representative table id. Their View/Watch
  // Game action uses the same spectator table route as manual cash tables.
  const candidates = await page
    .locator(CASH_TABLE_CARD_SELECTOR)
    .evaluateAll(collectVisibleCashCandidates, CASH_SPECTATOR_ACTION.source);
  return candidates.map((candidate) => ({ ...candidate, gameFormat: 'cash' }));
}

/** Catalogue tables of a kind that the ENGINE also reports dealing right now. */
async function engineDealingIds(
  request: APIRequestContext,
  ids: readonly string[],
  requirement: FixtureRequirement
): Promise<Set<string>> {
  const dealing = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += 32) {
    const batch = ids.slice(offset, offset + 32);
    const health = await readEngineHealth(request, { candidateTableIds: batch });
    for (const id of batch) {
      const table = healthyRunningTable(health, id, requirement.format);
      if (table && table.seated >= requirement.minSeated && table.dealable >= requirement.minSeated)
        dealing.add(id);
    }
  }
  return dealing;
}

/**
 * PROVE THE ABSENCE BEFORE CALLING IT ONE (2026-11-19). The selector read the
 * lobby and the engine; this reads the tables catalogue through the service
 * role, then asks the engine about exactly those tables. Only "no table of the
 * kind is dealing" is a non-verdict (support/productionFixture.ts); a dealing
 * table the selector never considered is a selector defect and stays red.
 */
async function proveMissingFixture(
  request: APIRequestContext,
  requirement: FixtureRequirement,
  considered: Iterable<string>
): Promise<{ proof: FixtureProof; dealing: string[] }> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key)
    return {
      proof: proveFixtureAbsence({
        requirement,
        catalogue: null,
        catalogueError: 'service-role catalogue access is not configured',
        considered: new Set(),
      }),
      dealing: [],
    };
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const read = await readFixtureCatalogue(db as unknown as CatalogueReader, requirement);
  const matches = (read.catalogue ?? [])
    .filter((row) => matchesFixture(row, requirement))
    .map((row) => row.id);
  const dealing = matches.length
    ? await engineDealingIds(request, matches, requirement)
    : new Set<string>();
  return {
    proof: proveFixtureAbsence({
      requirement,
      catalogue: read.catalogue,
      catalogueError: read.error,
      certifiable: dealing,
      considered: new Set(considered),
    }),
    dealing: [...dealing],
  };
}

/** A proved missing fixture is a named non-verdict here, never a pass or a red. */
async function nonVerdictWhenProductionLacks<T>(
  testInfo: TestInfo,
  work: () => Promise<T>
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof ProductionLacksFixture)) throw error;
    const description = await recordNonVerdict(testInfo, {
      title: `${testInfo.title} could not be tested`,
      detail: error.message,
      evidence: error.evidence,
      tag: 'production-lacks-fixture',
    });
    test.skip(true, description);
    throw error;
  }
}

const CASH_FIXTURE: FixtureRequirement = {
  format: 'cash',
  minSeated: 2,
  clubIds: [CLUB_ID, UNION_ID],
};

interface OccupiedCashTable {
  tabName: string;
  candidate: RunningTableCandidate;
  table: EngineTableLiveness;
}

async function selectCashLobbyTab(page: Page, tabName: string): Promise<void> {
  const tab = page.getByRole('tab', { name: tabName, exact: true });
  await expect(tab, `${tabName} cash-game tab is missing`).toBeVisible({ timeout: 8_000 });
  await tab.click();
  await expect(tab, `${tabName} cash-game tab did not become active`).toHaveAttribute(
    'aria-selected',
    'true'
  );
  // Yield the same lobby paint for discovery and for the chosen witness's View action.
  await page.waitForTimeout(100);
}

async function cashSpectatorAction(page: Page, tableId: string) {
  const row = page.locator(`[data-testid="lobby-game-row"][data-id="${tableId}"]`);
  if (await row.isVisible()) {
    const details = row.getByRole('button', { name: /^Details:/ });
    // The sticky phone controls cover the geometric viewport centre. Let the
    // lobby's measured scroll padding place this row inside its usable area
    // before WebKit resolves the real pointer location.
    await details.evaluate((button) =>
      button.scrollIntoView({ block: 'center', behavior: 'instant' })
    );
    await details.click();
  }
  const card = page.locator(
    `[data-testid="arena-lobby-game-card"][data-kind="cash"][data-id="${tableId}"]`
  );
  return (await row.isVisible())
    ? page.getByRole('dialog').getByRole('button', { name: CASH_SPECTATOR_ACTION })
    : card.getByRole('button', { name: CASH_SPECTATOR_ACTION });
}

/**
 * Occupied, running cash tables across the cash-game lobby tabs
 * (at most CASH_PROGRESS_CANDIDATES), each with the liveness it had when it
 * was chosen. A cash hand is not short: measured 2026-09-29 over 20,488 hands
 * in three hours, p50 30s, p90 87s, p99 149s, max 300s. One table chosen alone
 * and asked to deal its NEXT hand inside 90s is in a long hand a large share of
 * the time through nobody's fault; tournaments already race several tables and
 * keep whichever deals first, and cash now does the same.
 */
async function selectOccupiedRunningCashTables(
  page: Page,
  request: APIRequestContext,
  options: {
    perVariantLimit?: number;
    admitLastHand?: boolean;
    coverCapacities?: readonly string[];
  } = {}
): Promise<{ tables: OccupiedCashTable[]; health: EngineHealth; considered: Set<string> }> {
  const admit = { admitLastHand: options.admitLastHand === true };
  // After the announcement every table parks at its hand boundary, so the
  // running-table test selects nothing. An admitted spectator then takes an
  // occupied cash table; the committed post-thaw hand is what proves it dealt.
  const selectable = (health: EngineHealth, candidate: RunningTableCandidate) => {
    const running = healthyRunningTable(health, candidate.id, candidate.gameFormat);
    if (running || !admit.admitLastHand || health.maintenance?.phase !== 'last_hand')
      return running;
    const table = health.tableLiveness.find((entry) => entry.tableId === candidate.id);
    return table && occupiedCashTableForBreak(table) ? table : null;
  };
  await page.goto(CLUB_LOBBY, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  if (/\/auth(?:\/|\?|$)/.test(page.url())) {
    throw new Error('Production redirected to auth despite the required authenticated state');
  }
  await expect(page.locator('.club-home'), 'the production club lobby did not render').toBeVisible({
    timeout: 30_000,
  });
  await prepareCashLobbyActions(page);
  await openLobbyGameSection(page, 'ALL');

  await page
    .locator(
      '.club-home__games [data-testid="arena-lobby-game-card"], .club-home__games [data-testid="lobby-game-row"], .club-home__games .empty-tables'
    )
    .first()
    .waitFor({ state: 'visible', timeout: 30_000 });

  // Explicit tabs preserve each witness's navigation owner. The initial active
  // tab can vary, and an unlabelled default witness cannot be restored safely.
  // The tabs' own lettering: #12582 (the Streamlined Chrome lobby, 2026-12-02)
  // relabelled LIMIT as Limit, and the exact name then failed "LIMIT cash-game
  // tab is missing" in the cutover spectator job (seen on the 04:00, 07:00 and
  // 13:00 Chicago cycles of 2026-12-03). GAME_TYPE_TABS in ClubHomePage.tsx.
  const tabs = (['HOLDEM', 'OMAHA', 'LIMIT'] as const).map(lobbyTabLabel);
  const totalLimit = options.perVariantLimit
    ? options.perVariantLimit * tabs.length
    : CASH_PROGRESS_CANDIDATES;
  const tables: OccupiedCashTable[] = [];
  const seen = new Set<string>();
  // Every lobby table the selector looked at: the absence proof's "considered".
  const considered = new Set<string>();
  const hints = new Set<string>();
  const cover = options.coverCapacities;
  for (const tabName of tabs) {
    await selectCashLobbyTab(page, tabName);
    let variantCount = 0;
    const candidates = (await visibleRunningCashCandidates(page)).filter((c) => !seen.has(c.id));
    for (const candidate of candidates) considered.add(candidate.id);
    if (candidates.length === 0) continue;
    for (let offset = 0; offset < candidates.length; offset += 32) {
      const batch = candidates.slice(offset, offset + 32);
      const health = await readEngineHealth(
        request,
        { candidateTableIds: batch.map((c) => c.id) },
        undefined,
        admit
      );
      for (const candidate of batch) {
        const table = selectable(health, candidate);
        const withinLimits =
          tables.length < totalLimit &&
          (!options.perVariantLimit || variantCount < options.perVariantLimit);
        if (
          table &&
          !seen.has(candidate.id) &&
          (withinLimits || admitsForCoverage(hints, candidate.capacityHint, cover))
        ) {
          seen.add(candidate.id);
          tables.push({ candidate, table, tabName });
          if (candidate.capacityHint) hints.add(candidate.capacityHint);
          variantCount++;
        }
      }
      if (
        coverageComplete(hints, cover) &&
        (tables.length >= totalLimit ||
          (options.perVariantLimit && variantCount >= options.perVariantLimit))
      )
        break;
    }
    if (coverageComplete(hints, cover) && tables.length >= totalLimit) break;
  }
  if (tables.length > 0) {
    // Tab scanning takes time. Start every contender from the same fresh
    // health observation, removing tables that departed during discovery.
    const health = await readEngineHealth(
      request,
      { candidateTableIds: tables.map(({ candidate }) => candidate.id) },
      undefined,
      admit
    );
    const fresh = tables.flatMap(({ candidate, tabName }) => {
      const table = selectable(health, candidate);
      return table ? [{ candidate, table, tabName }] : [];
    });
    if (fresh.length > 0) return { tables: fresh, health, considered };
  }

  // The lobby offered no occupied, dealing cash table. Production may simply
  // not be running one; the catalogue and the engine, read independently, say.
  const { proof } = await proveMissingFixture(request, CASH_FIXTURE, considered);
  throw missingFixtureError(proof, {
    selector:
      'The fixture club exposed no occupied (2+ players), running cash table with a read-only View/Watch Table or Game action',
    considered: [...considered],
  });
}

async function proveTableProgressedBeforeNavigation(
  request: APIRequestContext,
  contenders: readonly OccupiedCashTable[],
  before: EngineHealth,
  deadline: number
): Promise<PreNavigationEngineEvidence & { selected: OccupiedCashTable }> {
  let after = before;
  let winner: { contender: OccupiedCashTable; table: EngineTableLiveness } | null = null;
  const continuouslyActive = createProgressSilenceGuard(MAX_GAMEPLAY_SILENCE_MS);
  const budget = Math.min(CAUSAL_HAND_TIMEOUT_MS, remainingObservationMs(deadline));
  await expect
    .poll(
      async () => {
        after = await readEngineHealth(request, {
          candidateTableIds: contenders.map((contender) => contender.candidate.id),
        });
        for (const contender of contenders) {
          const id = contender.candidate.id;
          // A table that ever sat silent past the limit is excluded for good,
          // exactly as a tournament baseline is; it can never be the witness.
          if (!continuouslyActive(after.tableLiveness.find((table) => table.tableId === id)))
            continue;
          const current = healthyRunningTable(after, id, contender.candidate.gameFormat);
          if (current && current.handCount > contender.table.handCount) {
            winner = { contender, table: current };
            return true;
          }
        }
        return false;
      },
      {
        // The first of several occupied tables to deal its next hand wins. A
        // live hand can outlast the 45s inactivity limit; the same full-hand
        // bound as the socket proof applies to the group, not to one table.
        timeout: budget,
        intervals: [2_000, 3_000, 5_000, 5_000],
        message: `none of ${contenders.length} occupied cash table(s) (${contenders
          .map((contender) => contender.candidate.id)
          .join(', ')}) started their next hand inside ${budget}ms`,
      }
    )
    .toBe(true);
  const picked = winner as { contender: OccupiedCashTable; table: EngineTableLiveness } | null;
  if (!picked) throw new Error('cash progress poll completed without table evidence');
  return {
    before,
    after,
    beforeTable: picked.contender.table,
    afterTable: picked.table,
    selected: picked.contender,
  };
}

/**
 * Pick only from tables that were live before the browser existed, then wait
 * for one of those exact tables to start its next hand. Selecting the first
 * table that progresses avoids making a natural table close look like a
 * transport failure while retaining the pre-navigation proof.
 */
async function selectProgressingTournamentTable(
  request: APIRequestContext,
  gameFormat: (typeof TOURNAMENT_FORMATS)[number],
  testInfo: TestInfo,
  options: {
    /** Read-only database witness; present only where a board can end while watched (SNG). */
    boardReader?: BoardReader;
    /**
     * Read-only clock witness; present only for the MTT. A table is selectable
     * only if its tournament can yield the eligible natural HUD clock the case
     * needs after recovery (see selectableHudClock), so the case never chooses
     * a field that is in its add-on period, on a break or about to break.
     */
    hudReader?: BoardReader;
    /** Boards this case already watched to a natural ending. */
    excludeTableIds?: readonly string[];
    /** The case's one fixed deadline; selection may spend only what remains of it. */
    deadline: number;
  }
): Promise<{
  candidate: RunningTableCandidate;
  evidence: PreNavigationEngineEvidence;
  boardFacts: TournamentBoardFacts | null;
}> {
  const excluded = new Set(options.excludeTableIds ?? []);
  const retiredBeforeNavigation = new Set<string>();
  const pollBudgetMs = () =>
    Math.min(CAUSAL_HAND_TIMEOUT_MS, remainingObservationMs(options.deadline));
  /* The live SNG board is presently heads-up, so two seats is a real SNG,
     not an unstable fallback. Spins and MTTs retain a three-player floor to
     avoid selecting a table already on its terminal heads-up hand. */
  const minimumStableSeats = gameFormat === 'sng' ? 2 : 3;
  const readyTables = (health: EngineHealth): EngineTableLiveness[] =>
    health.tableLiveness
      .filter(
        (table) =>
          table.gameFormat === gameFormat &&
          (table.clubId === CLUB_ID || table.clubId === UNION_ID) &&
          healthyRunningTable(health, table.tableId, gameFormat) !== null &&
          table.seated >= minimumStableSeats &&
          table.dealable >= minimumStableSeats
      )
      .sort(
        (a, b) =>
          b.seated - a.seated ||
          (gameFormat === 'sng' ? a.handCount - b.handCount : 0) ||
          a.msSinceProgress - b.msSinceProgress ||
          a.tableId.localeCompare(b.tableId)
      );
  /* A board that already finished, or is one hand from finishing, is not a
     running board, and the deepest boards are the least likely to finish
     while the browser is watching. Read the rows; never guess. */
  let lastBoardQualification: Array<Record<string, unknown>> = [];
  const refineByBoard = async (
    tables: EngineTableLiveness[],
    deadline: number
  ): Promise<EngineTableLiveness[]> => {
    const fresh = tables.filter(
      (table) => !excluded.has(table.tableId) && !retiredBeforeNavigation.has(table.tableId)
    );
    if (options.hudReader && fresh.length > 0) {
      const clocks = await options.hudReader.clocks(
        fresh.map((table) => table.tableId),
        MTT_HUD_LEVEL_CAP_MS,
        selectableHudClock,
        deadline
      );
      return fresh.filter((table) => clocks.has(table.tableId));
    }
    if (!options.boardReader || fresh.length === 0) return fresh;
    const facts = await options.boardReader.boardFacts(
      fresh.map((table) => table.tableId),
      deadline
    );
    lastBoardQualification = fresh.map((table) => {
      const board = facts.get(table.tableId);
      return {
        tableId: table.tableId,
        tournamentId: board?.tournamentId ?? null,
        tournamentStatus: board?.tournamentStatus ?? null,
        currentPlayers: board?.currentPlayers ?? null,
        tableStatus: board?.tableStatus ?? null,
        endedAt: board?.endedAt ?? null,
        classification: classifyBoardEnding(board),
      };
    });
    return orderByEndurance(
      fresh.filter((table) => selectableWhileRunning(facts.get(table.tableId))),
      facts
    );
  };
  let lastHudCandidateHealth: {
    requestedTableCount: number;
    returnedTableCount: number;
    missingTableIds: string[];
    rejectionCategories: { engine_health_absent?: number };
  } | null = null;
  const observeSelection = createSelectionObservation();
  let lastScopedHealth: EngineHealth | null = null;
  const readCandidateHealth = async (
    deadline = Math.min(options.deadline, Date.now() + pollBudgetMs())
  ): Promise<{
    scoped: EngineHealth;
    candidates: EngineHealth;
  }> => {
    const readDeadline = Math.min(options.deadline, deadline);
    const requestTimeoutMs = () =>
      Math.max(1, Math.min(15_000, Math.floor(remainingObservationMs(readDeadline))));
    const scoped = await readEngineHealth(request, { gameFormat }, requestTimeoutMs());
    lastScopedHealth = scoped;
    if (!options.hudReader) return { scoped, candidates: scoped };
    const discovered = await options.hudReader.discoverSelectableTableIds(
      [CLUB_ID, UNION_ID],
      MTT_HUD_LEVEL_CAP_MS,
      HUD_DISCOVERY_CANDIDATE_LIMIT,
      readDeadline
    );
    /* Eligibility always comes first. The public occupancy sample is only a
       fallback, and exact health advances through bounded 32-ID batches until
       it finds a usable discovered table. */
    const tableIds = mergeHudCandidateTableIds(
      discovered,
      scoped.tableLiveness.map((table) => table.tableId)
    );
    if (!tableIds.length) {
      lastHudCandidateHealth = {
        requestedTableCount: 0,
        returnedTableCount: 0,
        missingTableIds: [],
        rejectionCategories: {},
      };
      return { scoped, candidates: scoped };
    }
    const discoveredIds = new Set(discovered);
    const scanned = await scanHudCandidateBatches({
      batches: hudCandidateTableIdBatches(tableIds),
      read: (batch) => readEngineHealth(request, { candidateTableIds: batch }, requestTimeoutMs()),
      usable: (health) =>
        readyTables(health).some(
          (table) => discoveredIds.size === 0 || discoveredIds.has(table.tableId)
        ),
    });
    const tableLiveness = [
      ...new Map(
        scanned.results
          .flatMap((health) => health.tableLiveness)
          .map((table) => [table.tableId, table] as const)
      ).values(),
    ];
    const candidates = scanned.results.length
      ? { ...scanned.results.at(-1)!, tableLiveness }
      : scoped;
    const returnedIds = new Set(tableLiveness.map((table) => table.tableId));
    const missingTableIds = scanned.requestedTableIds.filter(
      (tableId) => !returnedIds.has(tableId)
    );
    lastHudCandidateHealth = {
      requestedTableCount: scanned.requestedTableIds.length,
      returnedTableCount: tableLiveness.length,
      missingTableIds,
      rejectionCategories: missingTableIds.length
        ? { engine_health_absent: missingTableIds.length }
        : {},
    };
    return {
      scoped,
      candidates,
    };
  };
  const readinessObservation = async (deadline: number) =>
    observeSelection(deadline, async () => {
      const healthRead = await readCandidateHealth(deadline);
      return {
        healthRead,
        baselines: await refineByBoard(readyTables(healthRead.candidates), deadline),
      };
    });
  let initial: Awaited<ReturnType<typeof readinessObservation>>;
  try {
    initial = await readinessObservation(Math.min(options.deadline, Date.now() + pollBudgetMs()));
  } catch (error) {
    if (!(error instanceof SelectionObservationDeadline)) throw error;
    const classification = lastScopedHealth
      ? classifyMissingTournamentSubject({
          rows: (lastScopedHealth as EngineHealth).tableLiveness,
          gameFormat,
          clubIds: [CLUB_ID, UNION_ID],
          minimumStableSeats,
          maxGameplaySilenceMs: MAX_GAMEPLAY_SILENCE_MS,
        })
      : null;
    const evidence = {
      gameFormat,
      expectedVersion: EXPECTED_ENGINE_SHA,
      fixtureClubIds: [CLUB_ID, UNION_ID],
      observationDeadline: error.message,
      lastScopedHealth,
      classification,
    };
    await testInfo.attach(`${gameFormat}-initial-observation-deadline`, {
      body: Buffer.from(JSON.stringify(evidence, null, 2)),
      contentType: 'application/json',
    });
    if (classification?.verdict === 'stalled')
      throw new Error(
        `production has ${classification.stalled.length} ${gameFormat.toUpperCase()} table(s) in ` +
          `fixture scope ${CLUB_ID}/${UNION_ID} that have stopped dealing: ` +
          classification.stalled.map((table: StalledSubject) => table.tableId).join('; ')
      );
    throw new AbsentCertifiableSubject(error.message, evidence);
  }
  let healthRead = initial.healthRead;
  let before = healthRead.candidates;
  lastScopedHealth = healthRead.scoped;
  let baselines = initial.baselines;
  const operationalPollFailure = new OperationalPollFailure();

  // A publisher can finish while natural tournament tables are still resuming.
  // Wait only for the same live-table prerequisites, before freezing identities.
  const readinessPollBudgetMs = pollBudgetMs();
  const readinessReadDeadline = Math.min(
    options.deadline,
    Date.now() + Math.max(1, readinessPollBudgetMs - 1_000)
  );
  try {
    if (baselines.length === 0) {
      await expect
        .poll(
          () => {
            // Late poll callbacks cannot fit the existing health-read budget.
            // Do not overwrite the last complete sample or clear real failures.
            if (!readinessReadCanStart(readinessReadDeadline)) return 0;
            return operationalPollFailure.attempt(async () => {
              const observation = await readinessObservation(readinessReadDeadline);
              healthRead = observation.healthRead;
              before = healthRead.candidates;
              lastScopedHealth = healthRead.scoped;
              baselines = observation.baselines;
              return baselines.length;
            });
          },
          {
            timeout: readinessPollBudgetMs,
            intervals: [2_000, 3_000, 5_000, 5_000],
            message:
              `production exposed no already-running ${gameFormat.toUpperCase()} table with ` +
              `${minimumStableSeats}+ dealable players in fixture scope ${CLUB_ID}/${UNION_ID}` +
              (options.hudReader
                ? ' whose tournament can yield an eligible natural HUD clock (running, not on a break, ' +
                  'not in its add-on period, not accelerated, next levels playable)'
                : '') +
              ` inside ${CAUSAL_HAND_TIMEOUT_MS}ms` +
              (excluded.size
                ? ` (${excluded.size} board(s) already ended naturally this case)`
                : ''),
          }
        )
        .toBeGreaterThan(0);
    }
  } catch {
    // An RLS/PostgREST, exact-health, or clock-read failure is a production
    // error, not evidence that no certifiable subject exists.
    let observationDeadline: SelectionObservationDeadline | null = null;
    try {
      operationalPollFailure.rethrowIfPresent();
    } catch (error) {
      if (!(error instanceof SelectionObservationDeadline)) throw error;
      observationDeadline = error;
    }
    /* WAS PRODUCTION BROKEN, OR WAS THERE NOTHING TO WATCH? (2026-09-30)
       Both used to arrive here as the same red. They are not the same thing,
       and the scoped health that was just read says which one it is. */
    const classification = classifyMissingTournamentSubject({
      rows: lastScopedHealth.tableLiveness,
      gameFormat,
      clubIds: [CLUB_ID, UNION_ID],
      minimumStableSeats,
      maxGameplaySilenceMs: MAX_GAMEPLAY_SILENCE_MS,
    });
    const evidence = {
      expectedVersion: EXPECTED_ENGINE_SHA,
      gameFormat,
      minimumStableSeats,
      fixtureClubIds: [CLUB_ID, UNION_ID],
      requiresNaturalHudClock: Boolean(options.hudReader),
      boardsAlreadyEndedThisCase: [...excluded],
      classification,
      lastScopedHealth,
      lastCandidateHealth: before,
      lastBoardQualification,
      hudCandidateHealth: lastHudCandidateHealth,
      hudQualification: options.hudReader?.refusalEvidence() ?? null,
      observationDeadline: observationDeadline?.message ?? null,
    };
    await testInfo.attach(`${gameFormat}-baseline-readiness-refusal`, {
      body: Buffer.from(JSON.stringify(evidence, null, 2)),
      contentType: 'application/json',
    });
    if (classification.verdict === 'stalled') {
      const named = classification.stalled
        .map(
          (table: StalledSubject) =>
            `${table.tableId} (${table.dealable} dealable, idle ${table.secsIdle}s, ${table.loopPhase})`
        )
        .join('; ');
      throw new Error(
        `production has ${classification.stalled.length} ${gameFormat.toUpperCase()} table(s) in ` +
          `fixture scope ${CLUB_ID}/${UNION_ID} that are seated and dealable but have stopped ` +
          `dealing: ${named}`
      );
    }
    if (observationDeadline)
      throw new AbsentCertifiableSubject(observationDeadline.message, evidence);
    throw new AbsentCertifiableSubject(
      `production was running no ${gameFormat.toUpperCase()} table this case could observe: ` +
        `${classification.inScope} in fixture scope, ${classification.runningShape} with ` +
        `${minimumStableSeats}+ dealable seats and a hand in progress, none stalled` +
        (options.hudReader
          ? ', and none whose tournament can yield an eligible natural HUD clock (running, not on ' +
            'a break, not in its add-on period, not accelerated, next levels playable)'
          : '') +
        `, inside ${CAUSAL_HAND_TIMEOUT_MS}ms`,
      evidence
    );
  }

  let after = before;
  let beforeTable: EngineTableLiveness | null = null;
  let afterTable: EngineTableLiveness | null = null;
  let acceptedFacts: TournamentBoardFacts | null = null;
  const continuouslyActive = createProgressSilenceGuard(MAX_GAMEPLAY_SILENCE_MS);
  // The fixed budget includes every new durable read and any reselection.
  const progressDeadline = Math.min(options.deadline, Date.now() + pollBudgetMs());
  // All chained reads share an inner deadline. Leave the poll time to receive
  // their settled outcome; never launch a fresh 15s request at its boundary.
  const progressReadDeadline = progressDeadline - 1_000;
  const selection = {
    baselines,
    facts: options.boardReader
      ? await options.boardReader.boardFacts(
          baselines.map((table) => table.tableId),
          progressReadDeadline
        )
      : new Map<string, TournamentBoardFacts>(),
    excluded,
    failed: new Set<string>(),
    retired: retiredBeforeNavigation,
    deadline: progressReadDeadline,
  };
  const pausedCandidates: ReturnType<typeof retirePausedPreNavigationSubjects> = [];
  try {
    await expect
      .poll(
        () => {
          if (!remainingReadTimeout(progressReadDeadline)) return false;
          return operationalPollFailure.attempt(async () => {
            const readmitted = await refreshPreNavigationSelection(
              selection,
              options.boardReader,
              async (deadline) => {
                const observation = await readinessObservation(deadline);
                healthRead = observation.healthRead;
                before = healthRead.candidates;
                lastScopedHealth = healthRead.scoped;
                return observation.baselines;
              }
            );
            baselines = selection.baselines;
            if (readmitted) return false;
            after = await readEngineHealth(
              request,
              {
                candidateTableIds: baselines.map((t) => t.tableId),
              },
              readinessReadTimeout(progressReadDeadline)
            );
            // Consolidation may park a healthy candidate before any browser
            // observes it. Retire that admission subject while its activity
            // evidence is still fresh; never forgive an already sampled stall.
            // Readmission keeps this deadline and still needs a new actual hand.
            if (gameFormat === 'mtt')
              pausedCandidates.push(
                ...retirePausedPreNavigationSubjects(
                  selection,
                  after.tableLiveness,
                  MAX_GAMEPLAY_SILENCE_MS,
                  Date.now()
                )
              );
            for (const baseline of baselines) {
              if (selection.retired.has(baseline.tableId)) continue;
              const sampled = after.tableLiveness.find(
                (table) => table.tableId === baseline.tableId
              );
              if (!continuouslyActive(sampled)) {
                if (sampled) selection.failed.add(baseline.tableId);
                continue;
              }
              const current = healthyRunningTable(after, baseline.tableId, gameFormat);
              if (nextHandAdvanced(baseline, current)) {
                // Fresh proof at acceptance: a board whose finishing hand was that
                // very hand is an ended board, not a running one.
                if (options.boardReader) {
                  const fresh = (
                    await options.boardReader.boardFacts([baseline.tableId], progressReadDeadline)
                  ).get(baseline.tableId);
                  if (!selectableWhileRunning(fresh)) {
                    if (
                      !selection.failed.has(baseline.tableId) &&
                      endedBeforeNextHand(selection.facts.get(baseline.tableId), fresh)
                    )
                      excluded.add(baseline.tableId);
                    continue;
                  }
                  acceptedFacts = fresh ?? null;
                }
                if (Date.now() >= progressReadDeadline)
                  throw new SelectionObservationDeadline(null);
                beforeTable = baseline;
                afterTable = current!;
                return true;
              }
            }
            return false;
          });
        },
        {
          timeout: Math.max(1, progressDeadline - Date.now()),
          intervals: [2_000, 3_000, 5_000, 5_000],
          message:
            `none of ${baselines.length} already-running ${gameFormat.toUpperCase()} tables ` +
            `started their next hand inside ${CAUSAL_HAND_TIMEOUT_MS}ms`,
        }
      )
      .toBe(true);
  } catch (error) {
    operationalPollFailure.rethrowIfPresent();
    throw error;
  } finally {
    if (pausedCandidates.length)
      await testInfo.attach(`${gameFormat}-pre-navigation-paused-candidates`, {
        body: Buffer.from(JSON.stringify({ pausedCandidates, deadline: progressReadDeadline })),
        contentType: 'application/json',
      });
  }
  operationalPollFailure.rethrowIfPresent();

  if (!beforeTable || !afterTable) {
    throw new Error(`${gameFormat.toUpperCase()} progress poll completed without table evidence`);
  }
  const selectedBefore = beforeTable as EngineTableLiveness;
  const selectedAfter = afterTable as EngineTableLiveness;
  return {
    candidate: {
      id: selectedBefore.tableId,
      players: selectedBefore.seated,
      name: `${gameFormat.toUpperCase()} ${selectedBefore.tableId.slice(0, 8)}`,
      gameFormat,
    },
    evidence: { before, after, beforeTable: selectedBefore, afterTable: selectedAfter },
    boardFacts: acceptedFacts,
  };
}

function tableIdFromUrl(page: Page): string {
  const match = new URL(page.url()).pathname.match(/\/table\/([0-9a-f-]{8,})(?:\/|$)/i);
  if (!match) throw new Error(`View Table did not land on a table route (${page.url()})`);
  return match[1];
}

function compactHealthEvidence(
  health: EngineHealth,
  table: EngineTableLiveness
): Record<string, unknown> {
  return {
    version: health.version,
    releaseSha: health.releaseSha,
    liveness: health.liveness,
    activeTables: health.activeTables,
    stalledTableCount: health.stalledTableCount,
    deadStalledCount: health.deadStalledCount,
    wholeFleetStalled: health.wholeFleetStalled,
    maintenance: health.maintenance,
    equityGovernor: health.equityGovernor,
    telemetry: health.telemetry,
    table,
  };
}

async function expectNextHandPresentation(
  page: Page,
  cycle: CausalHandCycle,
  phase: string
): Promise<void> {
  const beginsAt = cycle.nextHandStartedAt - 250;
  const endsAt = cycle.nextHandStartedAt + PRESENTATION_DEADLINE_MS;
  await expect
    .poll(
      async () => {
        const evidence = await liveTablePresentationEvidence(page);
        return {
          deal: evidence.some(
            (entry) =>
              entry.kind === 'deal-animation' &&
              entry.at >= beginsAt &&
              entry.at <= endsAt &&
              (entry.cardCount || 0) >= 2
          ),
          dealer: evidence.some(
            (entry) =>
              entry.kind === 'dealer-button-moved' &&
              entry.at >= cycle.completedAt - 250 &&
              entry.at <= endsAt
          ),
        };
      },
      {
        // The 3s deadline is enforced on the page's own record timestamps
        // above. Run 37031008860: the deal was recorded 0.9s after
        // hand_started, but the WebKit main thread held the evaluate that
        // read it for 2.3s, so it returned after a 3s poll had already given
        // up. Allow time to READ the journal; never widen what it accepts.
        timeout: PRESENTATION_DEADLINE_MS + PRESENTATION_READ_SLACK_MS,
        intervals: [50, 100, 250],
        message:
          `${phase}: hand ${cycle.nextHandNumber} started, but its deal-card animation ` +
          'and dealer-button movement were not both observed',
      }
    )
    .toEqual({ deal: true, dealer: true });
}

function isSpectatorParticipationMutation(method: string, rawUrl: string): boolean {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  const path = new URL(rawUrl).pathname.toLowerCase().replace(/\/+$/, '');
  return (
    /\/(?:action|leave|post-bb|rabbit-hunt)$/.test(path) ||
    /\/rest\/v1\/(?:table_seats|tournament_players|wallet_transactions)$/.test(path) ||
    /\/rpc\/(?:fn_take_seat_and_buy_in|fn_register_for_tournament|fn_unregister_from_tournament|fn_leave_seat_and_refund|atomic_table_rebuy|process_tournament_rebuy|fn_join_waitlist)$/.test(
      path
    )
  );
}

/** A proven natural ending: the board finished while watched, so this case takes another running board. */
class NaturalCompletionDuringObservation extends Error {
  constructor(
    message: string,
    readonly evidence: Record<string, unknown>
  ) {
    super(message);
    this.name = 'NaturalCompletionDuringObservation';
  }
}

/**
 * The tournament entered its persisted add-on break while watched. The break
 * is an authoritative hold, so this case takes another running board inside
 * the same bounded case deadline, exactly like a natural ending. Nothing here
 * passes the case: the replacement board must satisfy every assertion.
 */
class AuthoritativeHoldDuringObservation extends Error {
  constructor(
    message: string,
    readonly evidence: Record<string, unknown>
  ) {
    super(message);
    this.name = 'AuthoritativeHoldDuringObservation';
  }
}

/** A valid admitted clock lost its population qualification before HUD observation. */
class PreHudCandidateAttrition extends Error {
  constructor(readonly evidence: Record<string, unknown>) {
    super('The MTT population fell below the HUD candidate floor before observation');
    this.name = 'PreHudCandidateAttrition';
  }
}

async function certifyReadOnlyTournamentFormat(
  page: Page,
  request: APIRequestContext,
  testInfo: TestInfo,
  gameFormat: (typeof TOURNAMENT_FORMATS)[number]
): Promise<void> {
  // Poker's action clock bounds each turn, not the whole hand. Keep the
  // existing runner's hard case limit and one fixed observation deadline;
  // live poker events still must satisfy the unchanged silence limit.
  const caseStartedAt = Date.now();
  /* A heads-up Sit & Go can finish its last hand while the browser watches
     it; an MTT board can close after balancing. Read durable facts for all
     tournament formats. Every unproven failure retains its evidence. */
  const boardReader = await createHudClockReader();
  /* The MTT alone needs a natural blind-level clock after recovery, so it alone
     qualifies its table by that clock at selection instead of by seat count. */
  const hudReader = gameFormat === 'mtt' ? boardReader : undefined;
  const watched: string[] = [];
  const endings: Array<Record<string, unknown>> = [];
  const attritions: Array<Record<string, unknown>> = [];
  const holds: Array<Record<string, unknown>> = [];
  const pages: Page[] = [];
  let subjectMaxTimeoutMs = MTT_MAX_SUBJECT_MS;
  try {
    for (let attempt = 0; ; attempt++) {
      const attemptPage = attempt === 0 ? page : await page.context().newPage();
      pages.push(attemptPage);
      try {
        await observeTournamentBoard(attemptPage, request, testInfo, gameFormat, {
          caseStartedAt,
          observationDeadline: caseStartedAt + testInfo.timeout,
          subjectMaxTimeoutMs,
          boardReader,
          hudReader,
          watched,
          tag: attempt === 0 ? gameFormat : `${gameFormat}-attempt-${attempt + 1}`,
        });
        return;
      } catch (error) {
        if (
          !(error instanceof NaturalCompletionDuringObservation) &&
          !(error instanceof PreHudCandidateAttrition) &&
          !(error instanceof AuthoritativeHoldDuringObservation)
        )
          throw error;
        if (error instanceof PreHudCandidateAttrition) attritions.push(error.evidence);
        else if (error instanceof AuthoritativeHoldDuringObservation) holds.push(error.evidence);
        else endings.push(error.evidence);
        // A normal MTT closure can arrive near the end of its HUD clock.
        // Fund the next complete subject only after that durable proof,
        // retaining the replacement count and one overall finite case cap.
        if (gameFormat === 'mtt' && error instanceof NaturalCompletionDuringObservation) {
          const budget = admitMttReplacementBudget({
            outcome: 'natural-completion',
            reselectionsUsed: attempt,
            caseElapsedMs: Date.now() - caseStartedAt,
          });
          if (!budget)
            throw Object.assign(new Error('The finite MTT replacement budget is exhausted'), {
              cause: error,
            });
          subjectMaxTimeoutMs = budget.subjectMaxTimeoutMs;
          testInfo.setTimeout(budget.startupTimeoutMs);
        }
        const decision = decideReselection({
          reselectionsUsed: attempt,
          remainingMs: caseStartedAt + testInfo.timeout - Date.now(),
        });
        if (!decision.reselect) {
          throw Object.assign(
            new Error(
              `${gameFormat.toUpperCase()} candidates became unavailable before qualification completed and no ` +
                `further board could be observed: ${decision.reason}. Endings: ${JSON.stringify(endings)}. ` +
                `Pre-HUD attrition: ${JSON.stringify(attritions)}. ` +
                `Break holds: ${JSON.stringify(holds)}`
            ),
            { cause: error }
          );
        }
        // Leave the previous subject before a full proof on another board.
        await attemptPage.goto('about:blank').catch(() => {});
      }
    }
  } finally {
    for (const extra of pages.slice(1)) await extra.close().catch(() => {});
    if (endings.length)
      await testInfo.attach(`${gameFormat}-natural-completions`, {
        body: Buffer.from(JSON.stringify(endings, null, 2)),
        contentType: 'application/json',
      });
    if (holds.length)
      await testInfo.attach(`${gameFormat}-add-on-break-holds`, {
        body: Buffer.from(JSON.stringify(holds, null, 2)),
        contentType: 'application/json',
      });
    if (attritions.length)
      await testInfo.attach(`${gameFormat}-pre-hud-candidate-replacements`, {
        body: Buffer.from(JSON.stringify(attritions, null, 2)),
        contentType: 'application/json',
      });
    if (boardReader) await boardReader.close().catch(() => {});
    if (hudReader && hudReader !== boardReader) await hudReader.close().catch(() => {});
  }
}

async function observeTournamentBoard(
  page: Page,
  request: APIRequestContext,
  testInfo: TestInfo,
  gameFormat: (typeof TOURNAMENT_FORMATS)[number],
  clock: {
    caseStartedAt: number;
    observationDeadline: number;
    subjectMaxTimeoutMs: number;
    boardReader: BoardReader | undefined;
    hudReader: BoardReader | undefined;
    watched: string[];
    tag: string;
  }
): Promise<void> {
  const { caseStartedAt, observationDeadline, boardReader, hudReader, watched, tag } = clock;
  let hudClock: HudClock | undefined;
  const selected = await selectProgressingTournamentTable(request, gameFormat, testInfo, {
    boardReader,
    hudReader,
    excludeTableIds: watched,
    deadline: observationDeadline,
  });
  const { candidate, evidence } = selected;
  watched.push(candidate.id);
  if (hudReader)
    await testInfo.attach(`${tag}-mtt-hud-selection-qualification`, {
      body: Buffer.from(JSON.stringify(hudReader.qualifications.slice(-32), null, 2)),
      contentType: 'application/json',
    });
  await testInfo.attach(`${tag}-engine-before-navigation`, {
    body: Buffer.from(
      JSON.stringify(
        {
          expectedVersion: EXPECTED_ENGINE_SHA,
          gameFormat,
          before: compactHealthEvidence(evidence.before, evidence.beforeTable),
          after: compactHealthEvidence(evidence.after, evidence.afterTable),
          boardAtSelection: selected.boardFacts,
        },
        null,
        2
      )
    ),
    contentType: 'application/json',
  });

  const journal = new EngineSocketJournal(page);
  // Evidence only: the same two connected intervals already owed by every
  // tournament format. No extra hand, action, wait or retry is requested.
  const boardIntervals: NaturalBoardRevealInterval[] = [];
  let activeBoardInterval: { name: NaturalBoardRevealInterval['name']; since: number } | null =
    null;
  const startBoardInterval = async (name: NaturalBoardRevealInterval['name']) => {
    await page.evaluate(installNaturalBoardReveal, observationDeadline);
    activeBoardInterval = { name, since: Date.now() };
  };
  const stopBoardInterval = async () => {
    if (!activeBoardInterval) return;
    const interval = activeBoardInterval;
    activeBoardInterval = null;
    const captured = await page
      .evaluate(() => {
        const observer = window.__naturalBoardReveal;
        return { receipts: observer?.stop() ?? [], diagnostics: observer?.diagnostics ?? null };
      })
      .catch(() => ({ receipts: [], diagnostics: null }));
    const until = Date.now();
    boardIntervals.push({
      name: interval.name,
      ...captured,
      frames: journal
        .matchingFrames({ direction: 'received', tableId: candidate.id, since: interval.since })
        .filter((frame) => frame.at <= until),
    });
  };

  const context = page.context();
  const hudScope = { tableId: candidate.id, tournamentId: selected.boardFacts?.tournamentId ?? '' };
  if (gameFormat === 'mtt' && !hudScope.tournamentId)
    throw new Error('MTT wire witness requires the qualified tournament identity');
  // Observe the member-visible persisted row used by the actual table page.
  // Missing authority fails; unsupported authority must omit Paid, never guess it.
  const paidAuthority =
    gameFormat === 'mtt'
      ? page
          .waitForResponse(
            (response) => {
              const url = new URL(response.url());
              return (
                url.pathname.endsWith('/rest/v1/tournaments') &&
                url.searchParams.get('id') === `eq.${hudScope.tournamentId}` &&
                (url.searchParams.get('select') || '').includes('payout_structure')
              );
            },
            { timeout: CONNECT_DEADLINE_MS }
          )
          .then(async (response) => {
            if (!response.ok()) throw new Error(`Paid authority HTTP ${response.status()}`);
            const body = await response.json();
            const row = Array.isArray(body) ? body[0] : body;
            if (row?.id !== hudScope.tournamentId)
              throw new Error('Paid witness requires the exact tournament row');
            return mttPaidAuthority(row);
          })
          .catch((error: unknown) => ({ expected: null, ladder: null, error: String(error) }))
      : null;
  const hudLevels =
    gameFormat === 'mtt' ? observeEngineHudLevels(page, hudScope, ENGINE_HEALTH_URL) : [];
  const legacyHudLevels = gameFormat === 'mtt' ? observeHudLevels(page) : [];
  let peerContext: BrowserContext | undefined;
  let peerPage: Page | undefined;
  let peerLevels: EngineHudLevel[] = [];
  let legacyPeerLevels: HudLevel[] = [];
  let hudBaseline = 0;
  let hudSince = 0;
  let preHudAttrition: Record<string, unknown> | undefined;
  const hudObservation = new AbortController();
  const hudLevelBadge = (target: Page) =>
    target
      .locator('.tournament-hud-bar')
      .getByText('Level', { exact: true })
      .locator('..')
      .locator('span')
      .nth(1);
  let offline = false;
  const participationMutations: Array<{ method: string; path: string }> = [];
  page.on('request', (outgoing) => {
    if (!isSpectatorParticipationMutation(outgoing.method(), outgoing.url())) return;
    participationMutations.push({
      method: outgoing.method(),
      path: new URL(outgoing.url()).pathname,
    });
  });

  const navigationStartedAt = Date.now();
  const banner = page.getByTestId('table-connection-banner');
  try {
    /* Start all three protocol deadlines before navigation. Waiting to arm
       them until after the page mounted made a nominal 12-second deadline
       silently exclude document/chunk startup time. */
    const protocolReady = Promise.all([
      journal.waitForFrame(
        { direction: 'sent', tableId: candidate.id, type: 'SUBSCRIBE', since: navigationStartedAt },
        CONNECT_DEADLINE_MS,
        `${candidate.name} did not subscribe inside the navigation deadline`
      ),
      journal.waitForFrame(
        {
          direction: 'received',
          tableId: candidate.id,
          type: 'SUBSCRIBED',
          since: navigationStartedAt,
        },
        CONNECT_DEADLINE_MS,
        `${candidate.name} subscription was not acknowledged inside the navigation deadline`
      ),
      journal.waitForFrame(
        {
          direction: 'received',
          tableId: candidate.id,
          type: 'SNAPSHOT',
          since: navigationStartedAt,
        },
        CONNECT_DEADLINE_MS,
        `${candidate.name} did not receive an authoritative snapshot inside the navigation deadline`
      ),
    ]);

    await whileInitialTableConnects(
      page,
      (async () => {
        await Promise.all([
          protocolReady,
          (async () => {
            await page.goto(`table/${candidate.id}`, {
              waitUntil: 'domcontentloaded',
              timeout: 60_000,
            });
            if (/\/auth(?:\/|\?|$)/.test(page.url())) {
              throw new Error(
                'Production redirected to auth despite the required authenticated state'
              );
            }
            expect(tableIdFromUrl(page)).toBe(candidate.id);
            // Observe the mounted table, felt and cleared Connecting status
            // together while the wire waits run. Serial assertions after the
            // snapshot charged their own transport time to an already-ready UI.
            await waitForInitialTableReadiness(
              page,
              navigationStartedAt,
              CONNECT_DEADLINE_MS,
              protocolReady
            );
          })(),
        ]);
      })(),
      `${candidate.name} initial live-table connection`
    );

    await expect(banner).toBeHidden();

    await expectNoOpponentHud(page);
    if (gameFormat === 'mtt') {
      const browser = context.browser();
      if (!browser) throw new Error('HUD witness needs the existing isolated WebKit browser');
      peerContext = await browser.newContext({
        ...devices['iPhone 13'],
        baseURL: testInfo.project.use.baseURL,
        storageState: await context.storageState(),
      });
      peerPage = await peerContext.newPage();
      peerLevels = observeEngineHudLevels(peerPage, hudScope, ENGINE_HEALTH_URL);
      legacyPeerLevels = observeHudLevels(peerPage);
      peerPage.on('request', (outgoing) => {
        if (isSpectatorParticipationMutation(outgoing.method(), outgoing.url()))
          participationMutations.push({
            method: outgoing.method(),
            path: new URL(outgoing.url()).pathname,
          });
      });
      await peerPage.goto(`table/${candidate.id}`, {
        waitUntil: 'domcontentloaded',
        timeout: 60_000,
      });
      expect(tableIdFromUrl(peerPage)).toBe(candidate.id);
      await expect(peerPage.locator('.table-surface')).toBeVisible({ timeout: 20_000 });
      await expect(peerPage.getByTestId('table-connection-banner')).toBeHidden({
        timeout: CONNECT_DEADLINE_MS,
      });
      // A hidden banner is not a hydrated table. Run 37093983125: the second
      // WebKit context passed the banner check while its header still read
      // "Loading..." with blinds "?/?", then spent ~20s of cold start on the
      // shared runner (a 10s auth-lock timeout, a 5s getUser timeout, 6.5s to
      // deliver one small chunk) before its first tournament read. The 15s
      // agreement window below then measured that cold start instead of two
      // live HUDs disagreeing, while the primary HUD was live on Level 3.
      // Wait for the peer's own HUD to exist first; the agreement window and
      // every realtime deadline after it are unchanged.
      await expect(
        hudLevelBadge(peerPage),
        'the second HUD context never received its tournament state'
      ).toBeVisible({ timeout: PEER_COLD_START_MS });
      await expect
        .poll(
          async () => {
            const primary = Number(await hudLevelBadge(page).innerText());
            const peer = Number(await hudLevelBadge(peerPage!).innerText());
            return Number.isSafeInteger(primary) && primary > 0 && primary === peer ? primary : 0;
          },
          {
            timeout: 15_000,
            message: 'the two real HUDs did not agree on their initial display level',
          }
        )
        .toBeGreaterThan(0);
      const paid = await paidAuthority!;
      expect(paid.error, 'the actual finalized Paid authority could not be verified').toBeNull();
      const rendered = [];
      for (const [index, target] of [page, peerPage].entries()) {
        const dock = target.locator('.tournament-hud-bar');
        const label = dock.getByText('Paid', { exact: true });
        if (paid.expected === null) {
          await expect(label).toHaveCount(0);
          rendered.push({ context: index, value: null });
          const imagePath = testInfo.outputPath(`mobile-live-table-paid-context-${index}.png`);
          await dock.screenshot({ path: imagePath });
          await testInfo.attach(`mtt-paid-omission-context-${index}`, {
            path: imagePath,
            contentType: 'image/png',
          });
          continue;
        }
        await expect(label).toBeVisible();
        const segment = label.locator('..');
        const value = segment.locator('.tournament-dock__value');
        await expect(value).toHaveText(paid.expected!.toLocaleString('en-US'));
        // Paid immediately follows Left in the same live information strip.
        await expect(
          segment.locator('xpath=preceding-sibling::*[1]').getByText('Left', { exact: true })
        ).toBeVisible();
        rendered.push({ context: index, value: await value.innerText() });
        const imagePath = testInfo.outputPath(`mobile-live-table-paid-context-${index}.png`);
        await dock.screenshot({ path: imagePath });
        await testInfo.attach(`mtt-paid-hud-context-${index}`, {
          path: imagePath,
          contentType: 'image/png',
        });
      }
      const authorityPath = testInfo.outputPath('mobile-live-table-paid-authority.json');
      writeFileSync(authorityPath, JSON.stringify({ ...hudScope, ...paid, rendered }, null, 2));
      await testInfo.attach('mtt-paid-hud-persisted-authority', {
        path: authorityPath,
        contentType: 'application/json',
      });
    }
    await expect
      .poll(() => page.locator('.seat[role="region"]').count(), {
        timeout: 10_000,
        message: `${candidate.name} did not render its occupied seats`,
      })
      .toBeGreaterThanOrEqual(2);
    await expect(
      page.locator('.header-hand-number, .table-brand__hand').first(),
      `${candidate.name} had no already-running hand number`
    ).toContainText(/\d+/, { timeout: 10_000 });

    await installLiveTablePresentationJournal(page);
    await startBoardInterval('before-outage');
    const progressStartedAt = Date.now();
    const cycle = await whileConnectionBannerStaysHidden(
      page,
      journal.waitForCausalHandCycle(
        candidate.id,
        progressStartedAt,
        remainingObservationMs(observationDeadline),
        MAX_GAMEPLAY_SILENCE_MS,
        `${candidate.name} did not progress through a hand and automatically start the next`
      ),
      `${candidate.name} live gameplay`
    );
    expect(cycle.maxObservedSilenceMs).toBeLessThanOrEqual(MAX_GAMEPLAY_SILENCE_MS);
    await expectNextHandPresentation(page, cycle, `${candidate.name} live gameplay`);
    await expect(banner).toBeHidden();
    await expectNoOpponentHud(page);

    expect(
      journal.openTransportUrls().every((url) => new URL(url).pathname === '/ws/multi'),
      `${candidate.name} bypassed the one-owner multiplexed transport`
    ).toBe(true);
    expect(journal.openTransportCount(), `${candidate.name} did not retain exactly one mux`).toBe(
      1
    );
    const preOutageTransports = journal.transportIdsOpenAt(Date.now());
    expect(
      preOutageTransports,
      `${candidate.name} did not have exactly one live transport before outage`
    ).toHaveLength(1);
    // acquire() deliberately re-subscribes when a prepared facade hands over
    // to the live client. The server keeps one subscriber for that transport
    // and table. Require one transport throughout initial acquisition, then
    // no further acquisition during the actual observed hand cycle.
    assertInitialTableOwnership(
      journal.matchingFrames({
        direction: 'sent',
        tableId: candidate.id,
        type: 'SUBSCRIBE',
        since: navigationStartedAt,
      }),
      preOutageTransports[0]!,
      progressStartedAt
    );

    await stopBoardInterval();
    try {
      await context.setOffline(true);
      offline = true;
      await expect(
        banner,
        `${candidate.name} did not acknowledge the forced network loss`
      ).toBeVisible({ timeout: 10_000 });
      await expect(banner).toContainText(/Reconnecting|Connection Lost/i);
      await expect
        .poll(() => journal.areTransportsClosed(preOutageTransports), {
          timeout: 10_000,
          message: `${candidate.name} retained a half-open pre-outage transport`,
        })
        .toBe(true);

      const restoredAt = Date.now();
      await context.setOffline(false);
      offline = false;
      await Promise.all([
        journal.waitForFrame(
          { direction: 'sent', tableId: candidate.id, type: 'SUBSCRIBE', since: restoredAt },
          CONNECT_DEADLINE_MS,
          `${candidate.name} did not resubscribe after network restoration`
        ),
        journal.waitForFrame(
          {
            direction: 'received',
            tableId: candidate.id,
            type: 'SUBSCRIBED',
            since: restoredAt,
          },
          CONNECT_DEADLINE_MS,
          `${candidate.name} restored subscription was not acknowledged`
        ),
        journal.waitForFrame(
          { direction: 'received', tableId: candidate.id, type: 'SNAPSHOT', since: restoredAt },
          CONNECT_DEADLINE_MS,
          `${candidate.name} reconnect did not restore an authoritative snapshot`
        ),
        expect(
          banner,
          `${candidate.name} reconnect banner outlived the recovery boundary`
        ).toBeHidden({ timeout: CONNECT_DEADLINE_MS }),
      ]);

      await startBoardInterval('after-reconnect');
      const recoveredProgressStartedAt = Date.now();
      const recoveredCycle = await whileConnectionBannerStaysHidden(
        page,
        journal.waitForCausalHandCycle(
          candidate.id,
          recoveredProgressStartedAt,
          remainingObservationMs(observationDeadline),
          MAX_GAMEPLAY_SILENCE_MS,
          `${candidate.name} did not resume causal gameplay after reconnect`
        ),
        `${candidate.name} live gameplay after reconnect`
      );
      expect(recoveredCycle.maxObservedSilenceMs).toBeLessThanOrEqual(MAX_GAMEPLAY_SILENCE_MS);
      await expectNextHandPresentation(
        page,
        recoveredCycle,
        `${candidate.name} live gameplay after reconnect`
      );

      // Allow a delayed WebKit cleanup/retry to reveal duplicate mux owners.
      await page.waitForTimeout(2_000);
      expect(
        journal.matchingFrames({
          direction: 'sent',
          tableId: candidate.id,
          type: 'SUBSCRIBE',
          since: restoredAt,
        }),
        `${candidate.name} reconnect created duplicate table owners`
      ).toHaveLength(1);
      expect(
        journal.matchingFrames({
          direction: 'received',
          tableId: candidate.id,
          type: 'SUBSCRIBED',
          since: restoredAt,
        }),
        `${candidate.name} reconnect produced duplicate acknowledgements`
      ).toHaveLength(1);
      expect(
        journal.matchingFrames({
          direction: 'sent',
          tableId: candidate.id,
          type: 'UNSUBSCRIBE',
          since: restoredAt,
        }),
        `${candidate.name} stale owner unsubscribed the recovered table`
      ).toHaveLength(0);
      expect(
        journal.matchingFrames({
          direction: 'received',
          tableId: candidate.id,
          type: 'ERROR',
          since: restoredAt,
        }),
        `${candidate.name} engine refused the recovered subscription`
      ).toHaveLength(0);
      expect(
        journal.openTransportCount(),
        `${candidate.name} did not recover exactly one multiplexed transport`
      ).toBe(1);
      await expect(banner).toBeHidden();
      await expectNoOpponentHud(page);
    } finally {
      if (offline) {
        await context.setOffline(false).catch(() => {});
        offline = false;
      }
    }

    await stopBoardInterval();
    if (gameFormat === 'mtt') {
      if (!peerPage) throw new Error('The mandatory second HUD context is unavailable');
      // All mandatory gameplay, outage and one-owner reconnect assertions are
      // complete. Neither context goes offline again after this fresh clock.
      // A level emitted during the outage cannot satisfy this new baseline.
      const reader = await createHudClockReader();
      try {
        hudClock = (await reader.clocks([candidate.id])).get(candidate.id);
        const qualification = reader.qualifications.at(-1);
        if (!hudClock && provenPreHudAttrition(selected.boardFacts, qualification, Date.now()))
          preHudAttrition = {
            tableId: candidate.id,
            atSelection: selected.boardFacts,
            qualification,
          };
        /* A LEVEL ABOUT TO ROLL OVER IS NOT A MISSING CLOCK (2026-10-04).
           eligibleHudClock refuses a level with 20 s or less left, because
           that level-up may fire before both HUDs are watching. Run
           37246061086 read tournament 8c42b2c2 at 00:13:04Z, 14 s before its
           level 7 began at 00:13:18Z, and failed "no eligible natural HUD
           clock" on a healthy RUNNING event. Ask again across the rollover:
           the next level is the baseline, and mttCaseTimeoutMs below sizes
           the deadline from it. Every other refusal is still a refusal. */
        for (let retry = 0; !hudClock && !preHudAttrition && retry < 9; retry++) {
          await new Promise((settle) => setTimeout(settle, 5_000));
          hudClock = (await reader.clocks([candidate.id])).get(candidate.id);
          const qualification = reader.qualifications.at(-1);
          if (!hudClock && provenPreHudAttrition(selected.boardFacts, qualification, Date.now()))
            preHudAttrition = {
              tableId: candidate.id,
              atSelection: selected.boardFacts,
              qualification,
            };
        }
      } finally {
        await testInfo.attach('mtt-hud-clock-qualification', {
          body: Buffer.from(JSON.stringify(reader.qualifications, null, 2)),
          contentType: 'application/json',
        });
        await reader.close();
      }
      if (!hudClock && !preHudAttrition)
        throw new Error(
          'The recovered MTT has no eligible natural HUD clock (absent, paused, terminal, ' +
            'malformed, or its level is longer than the certifiable cap)'
        );
      if (hudClock) {
        // Whatever this real clock needs is what the case gets: never a fixed
        // guess a natural blind level can outrun by luck. This only ever grows
        // the case's one deadline (never shrinks it) - see mttCaseTimeoutMs.
        const mttTimeoutMs = Math.min(
          clock.subjectMaxTimeoutMs,
          mttCaseTimeoutMs(hudClock.observedAt - caseStartedAt, hudClock, testInfo.timeout)
        );
        testInfo.setTimeout(mttTimeoutMs);
        const mttDeadline = caseStartedAt + mttTimeoutMs;
        hudBaseline = hudClock.levelIndex;
        hudSince = hudClock.observedAt;
        const transition = await waitForSharedNaturalLevel(
          () => {
            // Keep the existing continuity guards active during the long HUD
            // witness. A board that closes must reach the durable classifier
            // now, rather than after the entire blind-level observation.
            const ownership = classifyUnsubscribes(
              journal.matchingFrames({
                direction: 'sent',
                tableId: candidate.id,
                type: 'UNSUBSCRIBE',
                since: navigationStartedAt,
              }),
              journal.matchingFrames({
                direction: 'sent',
                tableId: candidate.id,
                type: 'SUBSCRIBE',
                since: navigationStartedAt,
              }),
              preOutageTransports[0]!,
              progressStartedAt
            );
            expect(
              ownership.violations,
              `${candidate.name} was unsubscribed while under observation`
            ).toEqual([]);
            expect(
              journal.matchingFrames({
                direction: 'received',
                tableId: candidate.id,
                type: 'ERROR',
                since: navigationStartedAt,
              }),
              `${candidate.name} received an engine refusal`
            ).toHaveLength(0);
            return sharedNaturalEngineLevel(hudLevels, peerLevels, hudScope, hudBaseline, hudSince);
          },
          hudEventObservationMs(hudClock, mttDeadline),
          hudObservation.signal
        );
        // Actual source contract: payload.new_level is the zero-based engine index;
        // TournamentHUD renders levelState.levelIndex + 1.
        await Promise.all(
          [page, peerPage].map((target) =>
            expect(hudLevelBadge(target)).toHaveText(String(transition.levelIndex + 1), {
              timeout: 15_000,
            })
          )
        );
        console.log(
          `[tournament-hud] two isolated spectators received natural level_up index ${transition.levelIndex} and rendered display ${transition.levelIndex + 1} for ${hudClock.tournamentId}`
        );
        await readEngineHealth(request, { tableIds: [candidate.id] });
      }
    }

    /* The only UNSUBSCRIBE tolerated is the same-transport, same-tick handoff
       the client makes while the felt mounts, before observation begins (the
       SUBSCRIBE half is already accepted by assertInitialTableOwnership).
       Everything else, including any UNSUBSCRIBE during or after the observed
       hand cycle, still fails here. */
    const unsubscribeVerdict = classifyUnsubscribes(
      journal.matchingFrames({
        direction: 'sent',
        tableId: candidate.id,
        type: 'UNSUBSCRIBE',
        since: navigationStartedAt,
      }),
      journal.matchingFrames({
        direction: 'sent',
        tableId: candidate.id,
        type: 'SUBSCRIBE',
        since: navigationStartedAt,
      }),
      preOutageTransports[0]!,
      progressStartedAt
    );
    if (unsubscribeVerdict.handoffs.length > 0)
      await testInfo.attach(`${tag}-initial-handoffs`, {
        body: Buffer.from(JSON.stringify(unsubscribeVerdict.handoffs, null, 2)),
        contentType: 'application/json',
      });
    expect(
      unsubscribeVerdict.violations,
      `${candidate.name} was unsubscribed while under observation`
    ).toEqual([]);
    expect(
      journal.matchingFrames({
        direction: 'received',
        tableId: candidate.id,
        type: 'ERROR',
        since: navigationStartedAt,
      }),
      `${candidate.name} received an engine refusal`
    ).toHaveLength(0);
    expect(
      journal.matchingFrames({
        direction: 'sent',
        tableId: candidate.id,
        type: 'ACTION',
        since: navigationStartedAt,
      }),
      `${candidate.name} spectator sent a gameplay action`
    ).toHaveLength(0);
    expect(
      participationMutations,
      `${candidate.name} spectator attempted to join, register, spend or leave`
    ).toEqual([]);
    // Even a replaced candidate must satisfy all transport, ownership and
    // spectator invariants above. Attrition never turns this attempt into a pass.
    if (preHudAttrition) {
      await testInfo.attach(`${tag}-pre-hud-candidate-attrition`, {
        body: Buffer.from(JSON.stringify(preHudAttrition, null, 2)),
        contentType: 'application/json',
      });
      throw new PreHudCandidateAttrition(preHudAttrition);
    }
  } catch (error) {
    if (error instanceof PreHudCandidateAttrition) throw error;
    if (gameFormat === 'mtt') {
      // Capture the blocked step before closeout reads can outlast the stall.
      // This evidence never changes the original assertion or its classification.
      const failureHealth = await captureEngineFailureHealth(
        request.get.bind(request),
        ENGINE_HEALTH_URL,
        candidate.id
      );
      try {
        await testInfo.attach(`${tag}-engine-at-failure`, {
          body: Buffer.from(JSON.stringify(failureHealth, null, 2)),
          contentType: 'application/json',
        });
      } catch {
        console.warn('[MTT continuity] Engine failure evidence could not be attached');
      }
    }
    /* Say WHY the case failed, from evidence, before the failure leaves this
       function. Nothing here turns a failure into a pass: a proven natural
       ending routes to another running board (bounded, inside the same case
       deadline), a table rebuilt under the browser is named as the engine
       defect it is, and every other failure is rethrown untouched. */
    const original = error instanceof Error ? error : new Error(String(error));
    const lastGameplayEventType = journal.lastGameplayEventType(candidate.id, navigationStartedAt);
    let atFailure: TournamentBoardFacts | null = null;
    if (boardReader) {
      try {
        // The bust is written to the rows within seconds of the finishing hand.
        for (let read = 0; read < 10; read++) {
          atFailure = (await boardReader.boardFacts([candidate.id])).get(candidate.id) ?? null;
          if (
            classifyBoardEnding(atFailure) !== 'running' ||
            !lastGameplayEventType ||
            !HAND_BOUNDARY_EVENT_TYPES.has(lastGameplayEventType)
          )
            break;
          await new Promise((resolve) => setTimeout(resolve, 2_000));
        }
      } catch {
        atFailure = null;
      }
    }
    if (boardReader && selected.boardFacts && atFailure) {
      try {
        atFailure = await boardReader.accountClosedBoard(selected.boardFacts, atFailure);
      } catch {
        // Missing custody evidence cannot excuse a continuity failure.
        atFailure = null;
      }
    }
    const lastGameplayAt = journal.gameplayEvents(candidate.id, navigationStartedAt).at(-1)?.at;
    const restartFrames = journal.countReceivedEvents(
      candidate.id,
      'engine_restarting',
      navigationStartedAt
    );
    const outcome = classifyCaseFailure({
      terminalTeardownOnly:
        restartFrames === 1 &&
        lastGameplayAt !== undefined &&
        journal.countReceivedEvents(candidate.id, 'engine_restarting', lastGameplayAt) === 1,
      engineRestartFrames: journal.countReceivedEvents(
        candidate.id,
        'engine_restarting',
        navigationStartedAt
      ),
      atSelection: selected.boardFacts,
      atFailure,
      lastGameplayEventType,
    });
    /* Only a gameplay-silence failure on a board the database still shows
       running can be an add-on or synchronized break hold; every other failure keeps its
       existing classification. */
    let addOnBreakHold: ReturnType<typeof classifyAddOnBreakHold> | null = null;
    const tournamentId = atFailure?.tournamentId ?? selected.boardFacts?.tournamentId ?? null;
    if (
      outcome.kind === 'unproven' &&
      boardReader &&
      tournamentId &&
      /no live poker event for \d+ms/.test(original.message)
    ) {
      try {
        const window = await boardReader.addOnBreakWindow(tournamentId);
        const observedAt = Date.now();
        addOnBreakHold = classifyAddOnBreakHold({
          addonPeriodEndsAt: window?.addonPeriodEndsAt,
          addonBreakMinutes: window?.addonBreakMinutes,
          silenceStartedAt: lastGameplayAt ?? Number.NaN,
          observedAt,
          maxSilenceMs: MAX_GAMEPLAY_SILENCE_MS,
        });
        // With the engine resetting once daily, the hourly synchronized
        // tournament break is no longer masked by a platform freeze.
        if (!addOnBreakHold.held) {
          const synchronized = classifySynchronizedBreakHold({
            breakStartedAt: window?.breakStartedAt,
            breakEndsAt: window?.breakEndsAt,
            silenceStartedAt: lastGameplayAt ?? Number.NaN,
            observedAt,
            maxSilenceMs: MAX_GAMEPLAY_SILENCE_MS,
          });
          if (synchronized.held) addOnBreakHold = synchronized;
        }
      } catch {
        // An unreadable window cannot excuse a continuity failure.
        addOnBreakHold = null;
      }
    }
    await testInfo.attach(`${tag}-failure-classification`, {
      body: Buffer.from(
        JSON.stringify(
          {
            tableId: candidate.id,
            outcome,
            addOnBreakHold,
            lastGameplayEventType,
            atSelection: selected.boardFacts,
            atFailure,
            failure: original.message.split('\n')[0],
          },
          null,
          2
        )
      ),
      contentType: 'application/json',
    });
    if (outcome.kind === 'natural-completion') {
      throw new NaturalCompletionDuringObservation(`${candidate.name}: ${outcome.reason}`, {
        tableId: candidate.id,
        reason: outcome.reason,
        atSelection: selected.boardFacts,
        atFailure,
        failure: original.message.split('\n')[0],
      });
    }
    if (addOnBreakHold?.held) {
      throw new AuthoritativeHoldDuringObservation(`${candidate.name}: ${addOnBreakHold.reason}`, {
        tableId: candidate.id,
        tournamentId,
        reason: addOnBreakHold.reason,
        breakStartedAt: new Date(addOnBreakHold.breakStartedAt).toISOString(),
        breakEndsAt: new Date(addOnBreakHold.breakEndsAt).toISOString(),
        lastGameplayEventType,
        failure: original.message.split('\n')[0],
      });
    }
    if (outcome.kind === 'table-engine-restarted') {
      throw Object.assign(
        new Error(
          `${candidate.name} TABLE ENGINE RESTARTED DURING OBSERVATION: ${outcome.reason}. ` +
            `This is an engine defect, not a browser or transport failure. Original failure: ${original.message}`
        ),
        { cause: original }
      );
    }
    throw original;
  } finally {
    await stopBoardInterval();
    hudObservation.abort();
    if (offline) await context.setOffline(false).catch(() => {});
    if (hudClock)
      await testInfo.attach('mtt-two-context-hud', {
        body: Buffer.from(
          JSON.stringify(
            {
              tableId: candidate.id,
              clock: hudClock,
              baselineIndex: hudBaseline,
              since: hudSince,
              source: 'engine-table-websocket',
              primary: hudLevels,
              peer: peerLevels,
              legacySupabase: { primary: legacyHudLevels, peer: legacyPeerLevels },
              completedAt: Date.now(),
            },
            null,
            2
          )
        ),
        contentType: 'application/json',
      });
    await peerContext?.close();
    const boardEvidence = naturalBoardRevealIntervalsEvidence(boardIntervals, candidate.id);
    const boardEvidencePath = testInfo.outputPath(
      `mobile-live-table-${tag}-natural-board-reveal.json`
    );
    writeFileSync(
      boardEvidencePath,
      JSON.stringify({ gameFormat, subject: tag, ...boardEvidence }, null, 2)
    );
    await testInfo.attach(`${tag}-natural-board-reveal-paint-opportunities`, {
      path: boardEvidencePath,
      contentType: 'application/json',
    });
    await testInfo.attach(`${tag}-live-table-realtime-summary`, {
      body: Buffer.from(JSON.stringify(journal.summary(candidate.id), null, 2)),
      contentType: 'application/json',
    });
    await testInfo.attach(`${tag}-live-table-presentation-summary`, {
      body: Buffer.from(
        JSON.stringify(await liveTablePresentationEvidence(page).catch(() => []), null, 2)
      ),
      contentType: 'application/json',
    });
    await testInfo.attach(`${tag}-spectator-mutation-summary`, {
      body: Buffer.from(JSON.stringify(participationMutations, null, 2)),
      contentType: 'application/json',
    });
  }
}

test.describe('production mobile WebKit live-table realtime continuity', () => {
  test.skip(
    !CERTIFICATION_ENABLED,
    'Set LIVE_TABLE_REALTIME_CERTIFICATION=1 with production E2E auth to run this disruptive network-continuity certification'
  );
  test.setTimeout(300_000);

  test.beforeEach(async ({ browserName }, testInfo) => {
    requireCertificationConfiguration(testInfo, browserName);
  });

  if (process.env.CUTOVER_SPECTATOR_TARGET) {
    test('an authenticated spectator spans the original production engine replacement', async ({
      page,
      request,
    }, testInfo) => {
      testInfo.setTimeout(45 * 60_000);
      const target = process.env.CUTOVER_SPECTATOR_TARGET!;
      const fixture = JSON.parse(readFileSync(process.env.E2E_TEST_ACCOUNT_FILE!, 'utf8'));
      const subject = () =>
        page.evaluate(
          () => JSON.parse(localStorage.getItem('smarter-poker-auth') ?? 'null')?.user?.id
        );
      const journal = new EngineSocketJournal(page);
      const mutations: string[] = [];
      await page.route('**/*', async (route) => {
        const req = route.request();
        if (isSpectatorParticipationMutation(req.method(), req.url())) {
          mutations.push(new URL(req.url()).pathname);
          return route.abort();
        }
        return route.continue();
      });
      const identity = async () => {
        const res = await request.get(ENGINE_HEALTH_URL, {
          params: { cb: Date.now() },
          timeout: 5000,
        });
        if (!res.ok()) throw new Error('Serving identity unavailable');
        return await res.json();
      };
      /* THE ANNOUNCEMENT IS NOT THE FREEZE (2026-11-14). The host transaction
         does not wait for this browser, and on 2026-11-14 its last-hand
         announcement landed about 30 s before this case read /health. The
         predecessor still serves for two minutes after it, so `last_hand` is
         admitted; the proofs below still require this one socket to be open on
         the predecessor at the recorded freeze. Once the freeze has begun or
         the candidate serves, the replacement cannot be witnessed: that is
         NOT OBSERVED (late), named, with no witness file - never a pass, and
         not a red that reads like a production defect (CLAUDE.md 10.86). */
      const admit = (health: unknown) =>
        classifySpectatorAdmission(health, { target, predecessor: EXPECTED_ENGINE_SHA });
      const notObserved = async (reason: string, health: unknown): Promise<void> => {
        const record = notObservedRecord({
          runId: `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`,
          target,
          reason,
          health,
          at: Date.now(),
        });
        writeFileSync(SPECTATOR_NOT_OBSERVED_FILE, JSON.stringify(record));
        const description = await recordNonVerdict(testInfo, {
          title: 'NOT OBSERVED (late)',
          detail: `${reason}. Spectator continuity for this release is unverified; no witness was written`,
          evidence: record,
          tag: 'cutover-spectator-not-observed',
        });
        test.skip(true, description);
      };
      let late: { reason: string; health: unknown } | null = null;
      const arm = async () => {
        const arriving = await identity();
        const arrival = admit(arriving);
        if (arrival.outcome === SPECTATOR_NOT_OBSERVED_LATE) {
          late = { reason: arrival.reason, health: arriving };
          return null;
        }
        if (arrival.outcome !== SPECTATOR_OBSERVE)
          throw new Error(`Could not tell whether the spectator may attach: ${arrival.reason}`);
        const selected = await selectOccupiedRunningCashTables(page, request, {
          admitLastHand: true,
        });
        /* A LIGHTNING POOL HAS NO HAND BOUNDARY TO WITNESS (2026-11-19). The
           release of dfaa9717 (receiver 44577448928) took the first occupied
           cash table, which was the NLH Lightning pool a8cbda4f. A pool plays
           many hands at once on one table id (hands 60134845 and 60134846
           both began at 17:38:16.29Z there), so "one hand ends, the next
           begins" never appears on its socket and the case went red after
           240 s on a healthy release. /health names a pool by its loop phase
           (`pool_...`); the spectator watches a table that plays one hand at
           a time. */
        const singleHand = selected.tables.find(
          ({ table }) => !table.loopPhase.startsWith('pool_')
        );
        if (!singleHand)
          throw new Error(
            'Every occupied cash table offered was a Lightning pool; no single-hand table to span the replacement'
          );
        const { candidate } = singleHand;
        const tableId = candidate.id;
        /* THE LOBBY'S SNAPSHOT IS NOT THE TABLE PAGE'S (2026-11-16). The lobby
           opens its own game socket and pre-subscribes up to three visible
           cash tables, so it can already hold a SNAPSHOT for this table. The
           full-page navigation below closes that socket and the table page
           opens its own. An unbounded wait took the lobby's stale frame, so
           `initial` named a socket that was already gone and the one-socket
           check at arming failed on three releases (expected [1], received
           [2]). Only a SNAPSHOT received after the navigation began, on a
           socket that was not already open then, is the table page's own. */
        const navigationStartedAt = Date.now();
        const socketsOpenBeforeNavigation = journal.transportIdsOpenAt(navigationStartedAt);
        const tablePageSnapshots = () =>
          journal
            .matchingFrames({
              direction: 'received',
              tableId,
              type: 'SNAPSHOT',
              since: navigationStartedAt,
            })
            .filter((frame) => !socketsOpenBeforeNavigation.includes(frame.socketId));
        await page.goto(`table/${tableId}`);
        await expect(page).toHaveURL((url) => url.pathname.endsWith(`/table/${tableId}`));
        await expect
          .poll(() => tablePageSnapshots().length, {
            timeout: 30_000,
            intervals: [50, 100, 250, 500],
            message: 'Missing predecessor snapshot',
          })
          .toBeGreaterThan(0);
        const initial = tablePageSnapshots().at(-1)!;
        expect(await subject()).toBe(fixture.id);
        await expectNoOpponentHud(page);
        const before = await identity();
        const admission = admit(before);
        if (admission.outcome === SPECTATOR_NOT_OBSERVED_LATE) {
          late = { reason: admission.reason, health: before };
          return null;
        }
        if (admission.outcome !== SPECTATOR_OBSERVE)
          throw new Error(
            `Could not tell which engine the spectator attached to: ${admission.reason}`
          );
        expect(before.releaseSha).toBe(EXPECTED_ENGINE_SHA);
        expect(before.releaseSha).not.toBe(target);
        expect(before.instanceId).toMatch(/^[1-9][0-9]*-[0-9a-f]{8}$/);
        return { tableId, initial, before, armedPhase: admission.phase, armedAt: Date.now() };
      };
      let armed: Awaited<ReturnType<typeof arm>> = null;
      try {
        armed = await arm();
      } catch (error) {
        // The freeze can begin while the table is still opening. Only a fresh
        // read that itself says "late" reclassifies; anything else stays red.
        const now = await identity().catch(() => null);
        const verdict = now ? admit(now) : null;
        if (verdict?.outcome !== SPECTATOR_NOT_OBSERVED_LATE) throw error;
        late = {
          reason: `${verdict.reason} (while opening: ${error instanceof Error ? error.message.split('\n')[0] : String(error)})`,
          health: now,
        };
      }
      if (!armed) {
        const arrivedLate = late as { reason: string; health: unknown } | null;
        if (!arrivedLate) throw new Error('The spectator neither armed nor was classified late');
        await notObserved(arrivedLate.reason, arrivedLate.health);
        return;
      }
      const { tableId, initial, before, armedPhase, armedAt } = armed;
      expect(journal.transportIdsOpenAt(armedAt)).toEqual([initial.socketId]);
      expect(journal.openTransportUrls().map((url) => new URL(url).pathname)).toEqual([
        '/ws/multi',
      ]);
      await expect
        .poll(
          async () => {
            try {
              const health = await identity();
              return health.releaseSha === target && health.maintenance?.active === false;
            } catch {
              return false;
            }
          },
          { timeout: 39 * 60_000, intervals: [5000] }
        )
        .toBe(true);
      const after = await identity();
      expect(after.releaseSha).toBe(target);
      expect(after.instanceId).not.toBe(before.instanceId);
      await expect.poll(() => journal.areTransportsClosed([initial.socketId])).toBe(true);
      const since = Date.now();
      const cycle = await journal.waitForCausalHandCycle(
        tableId,
        since,
        240_000,
        MAX_GAMEPLAY_SILENCE_MS,
        'No natural post-replacement hand boundary'
      );
      const [socket] = journal.transportIdsOpenAt(Date.now());
      expect(journal.openTransportCount()).toBe(1);
      expect(socket).not.toBe(initial.socketId);
      expect(journal.openTransportUrls().map((url) => new URL(url).pathname)).toEqual([
        '/ws/multi',
      ]);
      for (const [direction, type] of [
        ['sent', 'SUBSCRIBE'],
        ['received', 'SUBSCRIBED'],
        ['received', 'SNAPSHOT'],
      ] as const) {
        expect(
          journal
            .matchingFrames({ direction, type, tableId, since: armedAt })
            .some((frame) => frame.socketId === socket && frame.at <= cycle.completedAt)
        ).toBe(true);
      }
      expect(await subject()).toBe(fixture.id);
      expect(mutations).toEqual([]);
      expect(journal.matchingFrames({ direction: 'sent', tableId, type: 'ACTION' })).toEqual([]);
      const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const hand = await db
        .from('hand_history')
        .select('created_at')
        .eq('table_id', tableId)
        .eq('hand_number', cycle.handNumber)
        .single();
      expect(hand.error).toBeNull();
      expect(Date.parse(hand.data!.created_at)).toBeGreaterThan(armedAt);
      const boundary = await db
        .from('engine_maintenance_break_log')
        .select('break_started_at,break_ended_at')
        .eq('engine_version', target.slice(0, 8))
        .eq('thaw_ok', true)
        .gte('break_started_at', new Date(armedAt).toISOString())
        .lte('break_ended_at', hand.data!.created_at)
        .single();
      expect(boundary.error).toBeNull();
      const freeze = Date.parse(boundary.data!.break_started_at);
      const thaw = Date.parse(boundary.data!.break_ended_at);
      expect(journal.transportIdsOpenAt(freeze)).toEqual([initial.socketId]);
      expect(
        journal
          .gameplayEventFacts(tableId, since)
          .filter((fact) => fact.at <= cycle.nextHandStartedAt)
          .every((fact) => fact.frame.socketId === socket)
      ).toBe(true);
      const restoredSnapshot = journal
        .matchingFrames({
          direction: 'received',
          tableId,
          type: 'SNAPSHOT',
          since: freeze,
        })
        .find((frame) => frame.socketId === socket);
      expect(restoredSnapshot).toBeDefined();
      await expectNoOpponentHud(page);
      const final = await identity();
      expect(final.releaseSha).toBe(target);
      expect(final.instanceId).toBe(after.instanceId);
      writeFileSync(
        'cutover-spectator.json',
        JSON.stringify({
          runId: `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`,
          target,
          predecessor: before.releaseSha,
          beforeInstance: before.instanceId,
          afterInstance: after.instanceId,
          tableId,
          armedAt,
          armedPhase,
          handNumber: cycle.handNumber,
          freeze,
          thaw,
          restoredAt: restoredSnapshot!.at,
          committedAt: hand.data!.created_at,
          sameAuthenticatedSpectator: true,
          opponentHudAbsentBeforeAndAfter: true,
        })
      );
    });
  }

  // A phone's screen and viewport must agree before the table captures its
  // stable 600px canvas. Resizing a fixed iPhone screen mid-table fabricated
  // a different scale and stale height at 430px; it was not that phone.
  for (const phoneWidth of [320, 375, 393, 430]) {
    test.describe(`${phoneWidth}px physical phone`, () => {
      test.use({
        viewport: { width: phoneWidth, height: phoneWidth === 320 ? 568 : 852 },
        screen: { width: phoneWidth, height: phoneWidth === 320 ? 568 : 852 },
      });
      test('occupied six and nine seat cash layouts preserve mobile displays', async ({
        page,
        request,
      }, testInfo) => {
        const mutations: string[] = [];
        await page.route('**/*', async (route) => {
          const req = route.request();
          if (isSpectatorParticipationMutation(req.method(), req.url())) {
            mutations.push(new URL(req.url()).pathname);
            return route.abort();
          }
          return route.continue();
        });
        const journal = phoneWidth === 393 ? new EngineSocketJournal(page) : null;
        let lobbyDocumentSince = Date.now();
        const selected = await nonVerdictWhenProductionLacks(testInfo, () =>
          selectOccupiedRunningCashTables(page, request, {
            perVariantLimit: 3,
            coverCapacities: ['6', '9'],
          })
        );
        const capacities = new Set<string>();
        const opened = new Set<string>();
        // A layout the lobby pass did not reach, proved absent from the catalogue.
        const lacking = new Map<string, FixtureProof>();
        // Keep the reported 393px navigation in coverage while that table is
        // still dealing. The lobby rotates its cluster representative, so the
        // first full nine-seat card can otherwise exercise a different URL.
        const remaining: { candidate: Pick<RunningTableCandidate, 'id' | 'capacityHint'> }[] =
          selected.tables.map(({ candidate }) => ({ candidate }));
        const reportedId = 'e78717a2-294d-4b8f-a6ce-d42ec54b237f';
        let measuredClick = false;
        if (phoneWidth === 393) {
          const health = await readEngineHealth(request, { candidateTableIds: [reportedId] });
          if (healthyRunningTable(health, reportedId, 'cash')) {
            const existing = remaining.findIndex(({ candidate }) => candidate.id === reportedId);
            if (existing >= 0) remaining.splice(existing, 1);
            // The opened page still has to establish its actual seat count.
            remaining.unshift({ candidate: { id: reportedId, capacityHint: '9' } });
          }
        }
        /* SELECT BY CAPACITY, NOT BY BUSYNESS (2026-11-19). A cluster card's
           hint can be wrong and a representative can rotate, so when the lobby
           pass leaves a layout unproved, the tables catalogue names the dealing
           tables of exactly that capacity and the proof opens them directly.
           If the catalogue and the engine have none, production lacks it. */
        for (let pass = 0; pass < 2 && capacities.size < 2; pass++) {
          if (pass === 1) {
            for (const capacity of ['6', '9'].filter((c) => !capacities.has(c))) {
              const { proof, dealing } = await proveMissingFixture(
                request,
                { ...CASH_FIXTURE, capacity: Number(capacity) },
                selected.considered
              );
              const unopened = dealing.filter((id) => !opened.has(id)).slice(0, 3);
              if (unopened.length === 0) lacking.set(capacity, proof);
              for (const id of unopened)
                remaining.push({ candidate: { id, capacityHint: capacity } });
            }
          }
          while (remaining.length) {
            const { candidate } = takeNextLayoutCandidate(remaining, capacities)!;
            opened.add(candidate.id);
            const table = page.locator('.table-page:visible').first();
            const lobbySource = selected.tables.find((t) => t.candidate.id === candidate.id);
            const useClick =
              phoneWidth === 393 && candidate.id !== reportedId && !measuredClick && lobbySource;
            let view: Locator | undefined;
            if (useClick) {
              if (!new URL(page.url()).pathname.endsWith('/' + CLUB_LOBBY)) {
                lobbyDocumentSince = Date.now();
                await page.goto(CLUB_LOBBY, { waitUntil: 'domcontentloaded' });
              }
              await prepareCashLobbyActions(page);
              await openLobbyGameSection(page, 'ALL');
              await selectCashLobbyTab(page, useClick.tabName);
              view = await cashSpectatorAction(page, candidate.id);
              await expect(view).toBeVisible();
              await view.click({ trial: true });
              await view.evaluate(
                (button, id) =>
                  button.addEventListener(
                    'click',
                    (event) => {
                      if (event.isTrusted)
                        console.debug('spectator-click-' + id + ':' + Date.now());
                    },
                    { capture: true, once: true }
                  ),
                candidate.id
              );
            }
            const trace =
              journal && traceTableNavigation(page, candidate.id, view ? 'click' : 'document');
            try {
              await test.step(`Open occupied table ${candidate.id} at ${phoneWidth}px and render its connected view`, async () => {
                if (view) {
                  await Promise.all([
                    page.waitForURL((url) => url.pathname.endsWith('/table/' + candidate.id)),
                    view.click(),
                  ]);
                  measuredClick = true;
                } else {
                  const document = await page.goto(`table/${candidate.id}`, {
                    waitUntil: trace ? 'commit' : 'domcontentloaded',
                  });
                  expect(
                    document?.ok(),
                    'the selected table document must respond successfully'
                  ).toBe(true);
                }
                trace?.mark('table-route-observed');
                expect(new URL(page.url()).pathname).toMatch(
                  new RegExp(`/table/${candidate.id}/?$`)
                );
                await expect(table).toBeVisible({ timeout: 30_000 });
                if (trace && journal) {
                  await expect(table.locator('.table-surface')).toBeVisible({ timeout: 30_000 });
                  trace.mark('felt-visible');
                  await expect(table.locator('.seat__avatar-img').first()).toBeVisible({
                    timeout: 30_000,
                  });
                  await expect(table.locator('.table-art-cover')).toBeHidden({ timeout: 30_000 });
                  trace.mark('occupied-felt-uncovered');
                  const query = {
                    direction: 'received' as const,
                    tableId: candidate.id,
                    type: 'SNAPSHOT',
                  };
                  const snapshot =
                    journal.matchingFrames({ ...query, since: trace.start })[0] ??
                    (view
                      ? journal.matchingFrames({ ...query, since: lobbyDocumentSince }).at(-1)
                      : undefined) ??
                    (await journal.waitForFrame(
                      { ...query, since: trace.start },
                      CONNECT_DEADLINE_MS,
                      'No authoritative table snapshot'
                    ));
                  console.log(
                    '[393px-snapshot]',
                    JSON.stringify({
                      tableId: candidate.id,
                      entry: view ? 'click' : 'document',
                      at: snapshot.at,
                      elapsedMs: snapshot.at - trace.start,
                    })
                  );
                }
                await expect(page.getByTestId('table-connection-banner')).toBeHidden({
                  timeout: 30_000,
                });
                trace?.mark('connected-table-visible');
              });
              const capacity = await table.getAttribute('data-seats');
              if (phoneWidth === 393) {
                await testInfo.attach(`393px-navigation-${candidate.id}`, {
                  contentType: 'application/json',
                  body: JSON.stringify({ tableId: candidate.id, capacity, committed: true }),
                });
              }
              if (!capacity || !['6', '9'].includes(capacity) || capacities.has(capacity)) continue;
              await expect(table.locator('.seat__avatar-img')).not.toHaveCount(0);
              await certifyMobileLiveTableLayout(page, testInfo, {
                requireAvatarGrowth: true,
                spectator: true,
              });
              capacities.add(capacity);
              if (capacities.size === 2) break;
            } finally {
              trace?.stop();
              if (trace)
                console.log(
                  '[393px-timing]',
                  JSON.stringify({
                    tableId: candidate.id,
                    entry: view ? 'click' : 'document',
                    start: trace.start,
                    events: trace.events,
                  })
                );
              if (trace)
                await testInfo.attach(`393px-timing-${candidate.id}`, {
                  contentType: 'application/json',
                  body: JSON.stringify(trace.events),
                });
            }
          }
        }
        if (journal) {
          expect(measuredClick, 'measured a real lobby spectator action').toBe(true);
          const tableId = new URL(page.url()).pathname.split('/').filter(Boolean).at(-1)!;
          const banner = page.getByTestId('table-connection-banner');
          await page.context().setOffline(true);
          try {
            await expect(banner).toBeVisible({ timeout: CONNECT_DEADLINE_MS });
          } finally {
            await page.context().setOffline(false);
          }
          await expect(banner).toBeHidden({ timeout: CONNECT_DEADLINE_MS });
          const previousSockets = journal.transportIdsOpenAt(Date.now());
          const reload = traceTableNavigation(page, tableId, 'reload');
          try {
            const oldDocument = await page.evaluate(() => performance.timeOrigin);
            const response = await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
            expect(response?.ok()).toBe(true);
            expect(await page.evaluate(() => performance.timeOrigin)).toBeGreaterThan(oldDocument);
            expect(new URL(page.url()).pathname).toMatch(new RegExp('/table/' + tableId + '/?$'));
            await expect
              .poll(
                () =>
                  journal
                    .matchingFrames({
                      direction: 'received',
                      tableId,
                      type: 'SNAPSHOT',
                      since: reload.start,
                    })
                    .some((frame) => !previousSockets.includes(frame.socketId)),
                { timeout: CONNECT_DEADLINE_MS, message: 'Missing new-document table snapshot' }
              )
              .toBe(true);
            const table = page.locator('.table-page:visible').first();
            await expect(table.locator('.table-surface')).toBeVisible({ timeout: 30_000 });
            await expect(table.locator('.table-art-cover')).toBeHidden({ timeout: 30_000 });
            await expect(banner).toBeHidden();
            reload.mark('connected-after-reload');
          } finally {
            reload.stop();
            await testInfo.attach('393px-reload', {
              contentType: 'application/json',
              body: JSON.stringify({ tableId, events: reload.events }),
            });
          }
        }
        expect(mutations, 'Layout observation must never participate in a live game').toEqual([]);
        const unproved = ['6', '9'].filter((capacity) => !capacities.has(capacity));
        if (
          unproved.length > 0 &&
          unproved.every((capacity) => lacking.get(capacity)?.verdict === 'absent')
        ) {
          // The layouts production does deal were proved above; the rest
          // could not be tested. That certifies nothing for them.
          const description = await recordNonVerdict(testInfo, {
            title: `${testInfo.title} could not be tested`,
            detail: unproved
              .map((capacity) => {
                const proof = lacking.get(capacity)!;
                return `PRODUCTION_LACKS_FIXTURE ${proof.kind}: ${proof.detail}`;
              })
              .join('; '),
            evidence: { proved: [...capacities], lacking: Object.fromEntries(lacking) },
            tag: 'production-lacks-fixture',
          });
          test.skip(true, description);
        }
        expect(
          [...capacities].sort(),
          'Both occupied table layouts require live screenshot proof' +
            (lacking.size
              ? ` (${[...lacking.values()].map((proof) => `${proof.verdict}: ${proof.detail}`).join('; ')})`
              : '')
        ).toEqual(['6', '9']);
      });
    });
  }

  for (const gameFormat of TOURNAMENT_FORMATS) {
    test(`an already-running ${gameFormat.toUpperCase()} table stays realtime and recovers one owner`, async ({
      page,
      request,
    }, testInfo) => {
      // Baseline readiness must not consume the existing continuity proof budget.
      testInfo.setTimeout(testInfo.timeout + CAUSAL_HAND_TIMEOUT_MS);
      try {
        await certifyReadOnlyTournamentFormat(page, request, testInfo, gameFormat);
      } catch (error) {
        if (!(error instanceof AbsentCertifiableSubject)) throw error;
        /* AN EMPTY CANDIDATE LIST IS NOT YET AN ABSENCE (2026-11-19). The
           selector read the engine; the tables catalogue, read independently,
           must agree that no table of this format is dealing in fixture scope,
           or that every dealing one was considered and refused by this case's
           own rules. A dealing table the selector never saw stays red. */
        const minimumStableSeats = gameFormat === 'sng' ? 2 : 3;
        const scopedRows = (key: string) => {
          const health = error.evidence[key] as EngineHealth | null | undefined;
          return Array.isArray(health?.tableLiveness)
            ? health.tableLiveness.map((row) => row.tableId)
            : [];
        };
        const { proof } = await proveMissingFixture(
          request,
          { format: gameFormat, minSeated: minimumStableSeats, clubIds: [CLUB_ID, UNION_ID] },
          [...scopedRows('lastScopedHealth'), ...scopedRows('lastCandidateHealth')]
        );
        if (proof.verdict !== 'absent') throw missingFixtureError(proof, error.evidence);
        /* Nothing was observed, so nothing is certified AND nothing is
           condemned. Recorded as a named non-verdict, never as a defect on the
           live site and never silently as a pass. The required-coverage gate refuses
           certification if ANY required case is absent. If every case in this file
           reaches here, `scripts/ci/assert-e2e-actually-ran.mjs` still fails
           the run: a file that verified nothing must not report success. */
        const description = await recordNonVerdict(testInfo, {
          title: `The ${gameFormat.toUpperCase()} live-table certificate had no subject`,
          detail: `PRODUCTION_LACKS_FIXTURE ${proof.kind}: ${proof.detail}. ${error.message}`,
          evidence: { ...error.evidence, proof },
          tag: `${gameFormat}-absent-subject`,
        });
        test.skip(true, description);
      }
    });
  }

  test('an already-running table stays live and recovers one owner after a network loss', async ({
    page,
    context,
    request,
  }, testInfo) => {
    /* Cash hands are long (p90 87s, p99 149s over 20,488 hands, measured
       2026-09-29) and both causal cycles begin mid-hand, so like every
       tournament case this one gets the base case budget PLUS one full-hand
       bound for pre-navigation readiness, one fixed deadline, and a reserved
       tail so a named failure fires before the case's own timeout can. */
    testInfo.setTimeout(testInfo.timeout + CAUSAL_HAND_TIMEOUT_MS);
    const caseStartedAt = Date.now();
    const observationDeadline = caseStartedAt + testInfo.timeout - CASH_CASE_TAIL_MS;
    const journal = new EngineSocketJournal(page);
    const walletRequests = observeTableWalletRequests(page);
    try {
      const selected = await nonVerdictWhenProductionLacks(testInfo, () =>
        selectOccupiedRunningCashTables(page, request)
      );
      // Keep the exact table identities even when the next-hand proof times out.
      await testInfo.attach('cash-selected-before-progress', {
        body: Buffer.from(
          JSON.stringify(
            {
              selectedAt: new Date().toISOString(),
              expectedVersion: EXPECTED_ENGINE_SHA,
              candidates: selected.tables.map((entry) => ({
                candidate: entry.candidate,
                table: entry.table,
              })),
              health: compactHealthEvidence(selected.health, selected.tables[0].table),
            },
            null,
            2
          )
        ),
        contentType: 'application/json',
      });
      const engineBeforeNavigation = await proveTableProgressedBeforeNavigation(
        request,
        selected.tables,
        selected.health,
        observationDeadline
      );
      const { candidate } = engineBeforeNavigation.selected;
      walletRequests.targetTable(candidate.id);
      await testInfo.attach('engine-before-navigation', {
        body: Buffer.from(
          JSON.stringify(
            {
              expectedVersion: EXPECTED_ENGINE_SHA,
              before: compactHealthEvidence(
                engineBeforeNavigation.before,
                engineBeforeNavigation.beforeTable
              ),
              after: compactHealthEvidence(
                engineBeforeNavigation.after,
                engineBeforeNavigation.afterTable
              ),
            },
            null,
            2
          )
        ),
        contentType: 'application/json',
      });

      // The engine-progress wait above can outlast the optional invitation's
      // arrival. Own its dismissal before the unchanged View visibility check.
      await prepareCashLobbyActions(page, { retainInvitationHandler: false });
      // Discovery races witnesses from every cash tab and leaves the last tab
      // active. Restore the winner's tab before looking for its read-only action.
      await selectCashLobbyTab(page, engineBeforeNavigation.selected.tabName);
      const view = await cashSpectatorAction(page, candidate.id);
      await expect(
        view,
        `occupied table ${candidate.name} lost its visible read-only View/Watch Table or Game action`
      ).toBeVisible();

      const navigationStartedAt = Date.now();
      const horseDatabase = horseSeatDatabase(candidate.id);
      const initialSeats = await horseDatabase.leases();
      await page.addInitScript(installHorseSeatPaints, candidate.id);
      await page.evaluate(installHorseSeatPaints, candidate.id);
      let horsePaints: SeatPaints | undefined;
      let initialReady: SeatPaints['initialReady'];
      let cashFailure: unknown;
      let horseUntil = 0;
      const stopHorsePaints = async () => {
        if (!horsePaints) {
          horsePaints = await page.evaluate(() => window.__horseSeatPaints?.());
          horseUntil = Date.now();
        }
      };
      // Read only the isolated spectator's observation cache, never auth tokens.
      const readPublicStatsCache = () =>
        page.evaluate(() => {
          const session = JSON.parse(localStorage.getItem('smarter-poker-auth') ?? 'null');
          const cache = JSON.parse(localStorage.getItem('club-arena-player-stats') ?? 'null');
          return { observer: session?.user?.id ?? null, cache };
        });
      const statsBefore = await readPublicStatsCache();
      expect(typeof statsBefore.observer, 'the isolated spectator has no observer identity').toBe(
        'string'
      );
      const publicStatsStartedAt = Date.now();
      const banner = page.getByTestId('table-connection-banner');
      let tableId = candidate.id;
      const boardIntervals: NaturalBoardRevealInterval[] = [];
      let activeBoardInterval: { name: NaturalBoardRevealInterval['name']; since: number } | null =
        null;
      const startBoardInterval = async (name: NaturalBoardRevealInterval['name']) => {
        await page.evaluate(installNaturalBoardReveal, observationDeadline);
        activeBoardInterval = { name, since: Date.now() };
      };
      const stopBoardInterval = async () => {
        if (!activeBoardInterval) return;
        const interval = activeBoardInterval;
        activeBoardInterval = null;
        const captured = await page
          .evaluate(() => {
            const observer = window.__naturalBoardReveal;
            return { receipts: observer?.stop() ?? [], diagnostics: observer?.diagnostics ?? null };
          })
          .catch(() => ({ receipts: [], diagnostics: null }));
        const until = Date.now();
        boardIntervals.push({
          name: interval.name,
          ...captured,
          frames: journal
            .matchingFrames({ direction: 'received', tableId, since: interval.since })
            .filter((frame) => frame.at <= until),
        });
      };

      const attachHorseWitness = async () => {
        try {
          await stopHorsePaints();
          if (!horsePaints) throw new Error('Horse spectator paint observation unavailable');
          const evidence = await horseDatabase.finish(
            initialSeats,
            { ...horsePaints, initialReady },
            journal.matchingFrames({ direction: 'received', tableId, since: navigationStartedAt }),
            navigationStartedAt,
            horseUntil
          );
          const horseJournal = JSON.stringify({
            tableId,
            engine: EXPECTED_ENGINE_SHA,
            from: navigationStartedAt,
            until: horseUntil,
            ...evidence,
          });
          writeFileSync(
            testInfo.outputPath('mobile-live-table-horse-seat-continuity.json'),
            horseJournal
          );
          await testInfo.attach('horse-seat-continuity', {
            body: horseJournal,
            contentType: 'application/json',
          });
          expect(evidence.dropped, 'seat paint overflow').toBe(0);
          expect(evidence.violations, 'Horse seat continuity').toEqual([]);
        } catch (error) {
          await testInfo.attach('horse-seat-witness-error', {
            body: String(error),
            contentType: 'text/plain',
          });
          if (!cashFailure) throw error;
        }
      };

      try {
        const protocolReady = Promise.all([
          journal.waitForFrame(
            {
              direction: 'sent',
              tableId: candidate.id,
              type: 'SUBSCRIBE',
              since: navigationStartedAt,
            },
            CONNECT_DEADLINE_MS,
            'the warmed mobile client never subscribed to the selected table'
          ),
          journal.waitForFrame(
            {
              direction: 'received',
              tableId: candidate.id,
              type: 'SUBSCRIBED',
              since: navigationStartedAt,
            },
            CONNECT_DEADLINE_MS,
            'the engine never acknowledged the selected table subscription'
          ),
          journal.waitForFrame(
            {
              direction: 'received',
              tableId: candidate.id,
              type: 'SNAPSHOT',
              since: navigationStartedAt,
            },
            CONNECT_DEADLINE_MS,
            'the selected table never delivered an authoritative snapshot'
          ),
        ]);
        /* A real mux acknowledgement and authoritative snapshot must beat the
         banner's built-in 1.2s grace. Cached DOM or PING traffic cannot pass. */
        tableId = await whileConnectionBannerStaysHidden(
          page,
          (async () => {
            await Promise.all([
              page.waitForURL(/\/table\/[0-9a-f-]{8,}(?:[/?#]|$)/i, { timeout: 30_000 }),
              view.click(),
              protocolReady,
            ]);
            const selectedTableId = tableIdFromUrl(page);
            expect(
              selectedTableId,
              'the visible mobile card navigated to a different table than engine health certified'
            ).toBe(candidate.id);
            await expect(page.locator('.table-page'), 'the table route never mounted').toBeVisible({
              timeout: 20_000,
            });
            await expect(
              page.locator('.table-surface'),
              'the live felt never rendered'
            ).toBeVisible({
              timeout: 20_000,
            });
            walletRequests.markTableMounted();
            return selectedTableId;
          })(),
          'initial live-table connection'
        );
        await expect(banner).toBeHidden();
        await expectNoOpponentHud(page);
        expect(
          journal.openTransportUrls().every((url) => new URL(url).pathname === '/ws/multi'),
          'the production table bypassed the one-owner multiplexed transport'
        ).toBe(true);
        await expect
          .poll(() => page.locator('.seat[role="region"]').count(), {
            timeout: 10_000,
            message: 'the supposedly running table did not render two occupied seats',
          })
          .toBeGreaterThanOrEqual(2);
        await expect(
          page.locator('.header-hand-number, .table-brand__hand').first(),
          'the selected table had no already-running hand number'
        ).toContainText(/\d+/, { timeout: 10_000 });

        // Prove natural image readiness before the network fault and the layout
        // checks, which later request eager images for their own geometry proof.
        await expect
          .poll(
            async () => {
              const paint = await page.evaluate(() => window.__readHorseSeatPaint?.());
              const frames = journal.matchingFrames({
                direction: 'received',
                tableId,
                since: navigationStartedAt,
              });
              const roster = seatAuthority(frames.filter((f) => paint && f.at <= paint.at)).at(-1);
              initialReady = initialAvatarPaint(paint, roster?.seats ?? []);
              return Boolean(initialReady);
            },
            {
              timeout: 10_000,
              message: 'occupied avatars did not load naturally on the initial cash table',
            }
          )
          .toBe(true);

        await installLiveTablePresentationJournal(page);
        await installMobileAwardJournal(page);

        /* Retained EVENT replay is explicitly excluded by its protocol marker.
         Prove action/street progress, completion, automatic next-hand start,
         and presentation of that next hand. */
        await startBoardInterval('before-outage');
        // A background preload must not tear down a working mobile table.
        // This fault is local to this reserved spectator's browser; no asset
        // or production game state changes. The natural hand cycle below is
        // the observation interval, and must still arrive on this same DOM.
        const originalTable = await page.locator('.table-page').elementHandle();
        const preloadFaultUrl = new URL('assets/session-continuity-probe.css', page.url()).href;
        await page.route(preloadFaultUrl, (route) =>
          route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' })
        );
        await page.evaluate((href) => {
          const event = new Event('vite:preloadError', { cancelable: true });
          Object.assign(event, { payload: new Error(`Unable to preload CSS for ${href}`) });
          window.dispatchEvent(event);
        }, preloadFaultUrl);
        const initialProgressStartedAt = Date.now();
        const initialCycle = await whileConnectionBannerStaysHidden(
          page,
          journal.waitForCausalHandCycle(
            tableId,
            initialProgressStartedAt,
            remainingObservationMs(observationDeadline),
            MAX_GAMEPLAY_SILENCE_MS,
            'the connected table did not progress through a hand and automatically start the next'
          ),
          'live gameplay before the outage'
        );
        expect(
          await originalTable!.evaluate((table) => table === document.querySelector('.table-page')),
          'a background CSS failure replaced the live mobile table'
        ).toBe(true);
        await originalTable!.dispose();
        await page.unroute(preloadFaultUrl);
        await testInfo.attach('mobile-preload-session-continuity', {
          body: Buffer.from(
            JSON.stringify({ sameMountedTable: true, tableId, fault: 'optional-css' })
          ),
          contentType: 'application/json',
        });
        expect(initialCycle.maxObservedSilenceMs).toBeLessThanOrEqual(MAX_GAMEPLAY_SILENCE_MS);
        await expectNextHandPresentation(page, initialCycle, 'live gameplay before the outage');
        await expect(banner).toBeHidden();
        await expectNoOpponentHud(page);

        await stopBoardInterval();
        const preOutageTransports = journal.transportIdsOpenAt(Date.now());
        expect(
          preOutageTransports,
          'there was not exactly one live game transport before outage'
        ).toHaveLength(1);

        let offline = false;
        try {
          await context.setOffline(true);
          offline = true;
          await expect(banner, 'the table did not acknowledge the forced network loss').toBeVisible(
            {
              timeout: 10_000,
            }
          );
          await expect(banner).toContainText(/Reconnecting|Connection Lost/i);
          await expect
            .poll(() => journal.areTransportsClosed(preOutageTransports), {
              timeout: 10_000,
              message: 'the pre-outage game transport remained half-open',
            })
            .toBe(true);

          const restoredAt = Date.now();
          await context.setOffline(false);
          offline = false;

          await Promise.all([
            journal.waitForFrame(
              { direction: 'sent', tableId, type: 'SUBSCRIBE', since: restoredAt },
              CONNECT_DEADLINE_MS,
              'the WebKit client did not resubscribe after network restoration'
            ),
            journal.waitForFrame(
              { direction: 'received', tableId, type: 'SUBSCRIBED', since: restoredAt },
              CONNECT_DEADLINE_MS,
              'the restored subscription was not acknowledged'
            ),
            journal.waitForFrame(
              { direction: 'received', tableId, type: 'SNAPSHOT', since: restoredAt },
              CONNECT_DEADLINE_MS,
              'reconnect did not restore an authoritative table snapshot'
            ),
            expect(
              banner,
              'the reconnect banner outlived the 12-second recovery boundary'
            ).toBeHidden({ timeout: CONNECT_DEADLINE_MS }),
          ]);

          // The acknowledged reconnect snapshot is outside this fresh interval.
          await startBoardInterval('after-reconnect');
          const recoveredProgressStartedAt = Date.now();
          const recoveredCycle = await whileConnectionBannerStaysHidden(
            page,
            journal.waitForCausalHandCycle(
              tableId,
              recoveredProgressStartedAt,
              remainingObservationMs(observationDeadline),
              MAX_GAMEPLAY_SILENCE_MS,
              'the restored table did not progress through a hand and automatically start the next'
            ),
            'live gameplay after reconnect'
          );
          expect(recoveredCycle.maxObservedSilenceMs).toBeLessThanOrEqual(MAX_GAMEPLAY_SILENCE_MS);
          await expectNextHandPresentation(page, recoveredCycle, 'live gameplay after reconnect');
          await expect(banner).toBeHidden();
          await expectNoOpponentHud(page);

          /* Give a delayed StrictMode cleanup/reconnect ladder time to expose
           itself, then assert the exact ownership shape rather than merely a
           visible felt. */
          await page.waitForTimeout(2_000);
          const subscriptions = journal.matchingFrames({
            direction: 'sent',
            tableId,
            type: 'SUBSCRIBE',
            since: restoredAt,
          });
          const acknowledgements = journal.matchingFrames({
            direction: 'received',
            tableId,
            type: 'SUBSCRIBED',
            since: restoredAt,
          });
          const staleUnsubscribes = journal.matchingFrames({
            direction: 'sent',
            tableId,
            type: 'UNSUBSCRIBE',
            since: restoredAt,
          });
          const refusals = journal.matchingFrames({
            direction: 'received',
            tableId,
            type: 'ERROR',
            since: restoredAt,
          });

          expect(subscriptions, 'reconnect created duplicate table owners').toHaveLength(1);
          expect(
            acknowledgements,
            'one subscribe produced duplicate acknowledgements'
          ).toHaveLength(1);
          expect(staleUnsubscribes, 'a stale owner unsubscribed the restored table').toHaveLength(
            0
          );
          expect(refusals, 'the engine refused the restored table subscription').toHaveLength(0);
          expect(
            journal.openTransportCount(),
            `expected one live game transport, got ${journal.openTransportUrls().join(', ')}`
          ).toBe(1);
          await expect(banner).toBeHidden();
          await expectNoOpponentHud(page);
          // Layout proof follows continuity; its UI reads do not extend any hand deadline.
          testInfo.setTimeout(testInfo.timeout + 90_000);
          await certifyMobileAwardJournal(page, testInfo);
          await certifyMobileLiveTableLayout(page, testInfo, { requireAvatarGrowth: true });
          // The two existing natural hand cycles are the source of these events.
          // Never synthesize a frame, buy in, seat, or render an opponent HUD.
          const baselineReceipts = new Set<string>(statsBefore.cache?.receipts ?? []);
          const observedPublicHands = () => {
            const hands = new Map<
              string,
              {
                hand_id: string;
                public_stats_version: number;
                players: Array<{
                  user_id: string;
                  vpip: boolean;
                  pfr: boolean;
                  won: boolean;
                  aggressive_actions?: number;
                  call_actions?: number;
                }>;
              }
            >();
            let natural = 0;
            for (const frame of journal.matchingFrames({
              direction: 'received',
              tableId,
              type: 'EVENT',
              since: publicStatsStartedAt,
            })) {
              const payload = frame.message.payload as Record<string, unknown> | undefined;
              if (String(payload?.type).toLowerCase() !== 'hand_public_stats') continue;
              expect(payload?.public_stats_version).toBe(1);
              expect(typeof payload?.hand_id).toBe('string');
              expect(Array.isArray(payload?.players)).toBe(true);
              if (payload?.replayed !== true) natural++;
              const summary = payload as unknown as ReturnType<typeof hands.get>;
              if (!summary) throw new Error('Missing committed public summary');
              const receipt = JSON.stringify([
                JSON.stringify([statsBefore.observer, 'cash']),
                summary.hand_id,
              ]);
              if (!baselineReceipts.has(receipt)) hands.set(summary.hand_id, summary);
            }
            return { hands, natural };
          };
          const assertPublicStatsCache = async () => {
            const { hands, natural } = observedPublicHands();
            expect(
              natural,
              'no natural committed public stats event reached this spectator'
            ).toBeGreaterThan(0);
            expect(hands.size, 'no new hand observation was available').toBeGreaterThan(0);
            const current = await readPublicStatsCache();
            expect(current.observer).toBe(statsBefore.observer);
            expect(current.cache?.version).toBe(3);
            const expected = new Map<string, Record<string, number>>();
            for (const summary of hands.values()) {
              const receipt = JSON.stringify([
                JSON.stringify([statsBefore.observer, 'cash']),
                summary.hand_id,
              ]);
              expect(current.cache.receipts.filter((key: string) => key === receipt)).toHaveLength(
                1
              );
              for (const player of summary.players) {
                const key = JSON.stringify([statsBefore.observer, 'cash', player.user_id]);
                const totals = expected.get(key) ?? {
                  handsPlayed: 0,
                  vpipCount: 0,
                  pfrCount: 0,
                  wonCount: 0,
                  aggressiveActions: 0,
                  callActions: 0,
                };
                totals.handsPlayed++;
                totals.vpipCount += Number(player.vpip);
                totals.pfrCount += Number(player.pfr);
                totals.wonCount += Number(player.won);
                totals.aggressiveActions += player.aggressive_actions ?? 0;
                totals.callActions += player.call_actions ?? 0;
                expected.set(key, totals);
              }
            }
            for (const [key, delta] of expected) {
              const before = statsBefore.cache?.stats?.[key] ?? {};
              const actual = current.cache.stats[key];
              expect(actual, 'natural event did not reach the real observation store').toBeTruthy();
              for (const [field, increment] of Object.entries(delta))
                expect(
                  actual[field],
                  `incorrect live increment or duplicate delivery for ${field}`
                ).toBe((before[field] ?? 0) + increment);
            }
            return {
              handIds: [...hands.keys()],
              // Retain only public counters for independent hand-history comparison.
              // Never attach a transport payload wholesale: it may grow private fields.
              summaries: [...hands.values()].map((summary) => ({
                hand_id: summary.hand_id,
                public_stats_version: summary.public_stats_version,
                players: summary.players.map((player) => ({
                  user_id: player.user_id,
                  vpip: player.vpip,
                  pfr: player.pfr,
                  won: player.won,
                  ...(player.aggressive_actions !== undefined && player.call_actions !== undefined
                    ? {
                        aggressive_actions: player.aggressive_actions,
                        call_actions: player.call_actions,
                      }
                    : {}),
                })),
              })),
              observer: current.observer,
              playersChecked: expected.size,
              receipts: hands.size,
            };
          };
          // Poll only for the already-observed original event to reach its consumer.
          let beforeReload: Awaited<ReturnType<typeof assertPublicStatsCache>> | undefined;
          await expect(async () => {
            beforeReload = await assertPublicStatsCache();
          }).toPass({ timeout: 10_000 });
          await expectNoOpponentHud(page);
          // Reuse only these existing connected observations; reload begins a new owner.
          await stopHorsePaints();
          await stopBoardInterval();
          await reloadWithWorkerTiming(page, testInfo);
          await expect(page.locator('.table-surface')).toBeVisible({ timeout: 20_000 });
          let afterReload: Awaited<ReturnType<typeof assertPublicStatsCache>> | undefined;
          await expect(async () => {
            afterReload = await assertPublicStatsCache();
          }).toPass({ timeout: 10_000 });
          await expectNoOpponentHud(page);
          await testInfo.attach('committed-public-stats-cache-proof', {
            body: Buffer.from(
              JSON.stringify(
                { tableId, expectedEngine: EXPECTED_ENGINE_SHA, beforeReload, afterReload },
                null,
                2
              )
            ),
            contentType: 'application/json',
          });
        } finally {
          if (offline) await context.setOffline(false).catch(() => {});
        }
      } catch (error) {
        cashFailure = error;
        throw error;
      } finally {
        await stopBoardInterval();
        const boardEvidence = naturalBoardRevealIntervalsEvidence(boardIntervals, tableId);
        const boardEvidencePath = testInfo.outputPath(
          'mobile-live-table-natural-board-reveal.json'
        );
        writeFileSync(boardEvidencePath, JSON.stringify(boardEvidence, null, 2));
        await testInfo.attach('natural-board-reveal-paint-opportunities', {
          path: boardEvidencePath,
          contentType: 'application/json',
        });
        await testInfo.attach('live-table-realtime-summary', {
          body: Buffer.from(JSON.stringify(journal.summary(tableId), null, 2)),
          contentType: 'application/json',
        });
        await testInfo.attach('live-table-presentation-summary', {
          body: Buffer.from(
            JSON.stringify(await liveTablePresentationEvidence(page).catch(() => []), null, 2)
          ),
          contentType: 'application/json',
        });
        await attachHorseWitness();
      }
    } finally {
      const walletProof = walletRequests.stop();
      await testInfo.attach('table-wallet-request-proof', {
        body: Buffer.from(JSON.stringify(walletProof, null, 2)),
        contentType: 'application/json',
      });
      expect(
        walletProof.counts.guest + walletProof.counts.empty,
        'the cash cold load sent a wallet read without an authenticated actor'
      ).toBe(0);
      expect(
        walletProof.counts.malformed,
        'wallet request actor evidence was unreadable or malformed'
      ).toBe(0);
    }
  });
});

// Explicit, bounded spectator observation; it never creates hands or sends social input.
test('natural horse social behavior reaches the live table', async ({
  page,
  request,
  browserName,
}, testInfo) => {
  test.skip(
    process.env.HORSE_SOCIAL_CERTIFICATION !== '1',
    'Explicit post-cutover horse observation only'
  );
  testInfo.setTimeout(22 * 60_000);
  requireCertificationConfiguration(testInfo, browserName);
  execFileSync('git', [
    'merge-base',
    '--is-ancestor',
    'f146ea5cbfc39bdc040f31768252a271b9984fb4',
    EXPECTED_ENGINE_SHA,
  ]);
  const servingTalkSource = execFileSync(
    'git',
    ['show', `${EXPECTED_ENGINE_SHA}:server/src/services/HorseTableTalk.ts`],
    { encoding: 'utf8' }
  );
  expect(
    servingTalkSource,
    'The deployed engine must include the final BB chat write guard'
  ).toContain('FORBIDDEN_BB_CHAT.test(line)');
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  expect(
    Boolean(url && key),
    'The hosted read-only verifier needs its configured database access'
  ).toBe(true);
  const db = createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
  const modes = await db
    .from('horse_post_modes')
    .select('mode,enabled')
    .in('mode', ['table_talk', 'table_gestures']);
  expect(modes.error).toBeNull();
  expect(modes.data?.length, 'Both social modes must exist').toBe(2);
  expect(
    modes.data?.every((mode) => mode.enabled === true),
    'Restore the text hold only after guarded engine adoption before observing'
  ).toBe(true);
  const content = await db.from('content_settings').select('engine_enabled').limit(2);
  expect(content.error).toBeNull();
  expect(content.data).toEqual([{ engine_enabled: true }]);
  const selected = await selectOccupiedRunningCashTables(page, request, { perVariantLimit: 3 });
  const candidateIds = selected.tables.map(({ candidate }) => candidate.id);
  const metadata = await db
    .from('tables')
    .select('id,club_id,max_players,ban_chat,tournament_id,game_type')
    .in('id', candidateIds);
  expect(metadata.error).toBeNull();
  const clubs = await db
    .from('clubs')
    .select('id,asset')
    .in('id', [...new Set((metadata.data || []).map((table) => table.club_id))]);
  expect(clubs.error).toBeNull();
  const seatsAtSelection = await db
    .from('table_seats')
    .select('table_id,user_id')
    .is('left_at', null)
    .in('table_id', candidateIds)
    .gt('stack', 0);
  expect(seatsAtSelection.error).toBeNull();
  const occupants = [
    ...new Set((seatsAtSelection.data || []).map((seat) => seat.user_id).filter(Boolean)),
  ];
  expect(occupants.length, 'No seated natural subjects were discoverable').toBeGreaterThan(0);
  const horseProfiles = await db
    .from('profiles')
    .select('id')
    .in('id', occupants)
    .eq('is_horse', true);
  expect(horseProfiles.error).toBeNull();
  const selectionHorses = new Set((horseProfiles.data || []).map((row) => row.id));
  const eligible = selected.tables.flatMap((entry) => {
    const table = metadata.data?.find((row) => row.id === entry.candidate.id);
    const asset = clubs.data?.find((club) => club.id === table?.club_id)?.asset;
    const horseCount = (seatsAtSelection.data || []).filter(
      (seat) => seat.table_id === entry.candidate.id && selectionHorses.has(seat.user_id)
    ).length;
    return table && horseSocialTableEligible(table, asset) && horseCount > 0
      ? [{ ...entry, horseCount }]
      : [];
  });
  expect(
    eligible.length,
    'No eligible ordinary chips cash table with a natural horse subject was visible'
  ).toBeGreaterThan(0);
  // Bounded indexed reads from at most nine discovered tables. Only public
  // activity metadata leaves the database; no cards or hand actions are read.
  const activitySince = new Date(Date.now() - 20 * 60_000).toISOString();
  const showdowns = await db
    .from('hand_history')
    .select('table_id,ended_at')
    .in(
      'table_id',
      eligible.map((entry) => entry.candidate.id)
    )
    // Match the existing (table_id, created_at, id) index before applying
    // public showdown/finish filters; ended_at alone scans retained history.
    .gte('created_at', activitySince)
    .gte('ended_at', activitySince)
    .not('showdown', 'is', null)
    .neq('showdown', '[]')
    .order('created_at', { ascending: false })
    .limit(180);
  expect(showdowns.error).toBeNull();
  const cohorts = rankHorseSocialCohorts(eligible, showdowns.data || [], activitySince);
  const subjects = selectHorseSocialSubjects(cohorts);
  expect(
    subjects.length,
    'No recently active natural horse cohort was discoverable'
  ).toBeGreaterThan(0);
  const began = new Date().toISOString();
  const deadline = Date.now() + 20 * 60_000;
  let textProof = false;
  let reactionProof = false;
  let throwProof = false;
  let aborted = false;
  const extraPages: Page[] = [];
  const observerEvidence: Record<string, unknown>[] = [];
  try {
    const results = await Promise.allSettled(
      subjects.map(async (entry, index) => {
        const candidate = entry.candidate;
        let observedPage: Page | null = null;
        const frames: HorseSocialFrame[] = [];
        const forbidden: string[] = [];
        const proofs: Record<string, unknown>[] = [];
        const screenshots = new Set<string>();
        let lastDatabaseRead = 0;
        const knownHorses = new Set<string>();
        const checkedSenders = new Set<string>();
        let observerError: string | null = null;
        const presentation: Record<string, unknown>[] = [];
        try {
          const subjectPage = index === 0 ? page : await page.context().newPage();
          observedPage = subjectPage;
          if (index > 0) extraPages.push(subjectPage);
          subjectPage.on('request', (req) => {
            if (isSpectatorParticipationMutation(req.method(), req.url()))
              forbidden.push(new URL(req.url()).pathname);
          });
          subjectPage.on('websocket', (socket) =>
            socket.on('framereceived', ({ payload }) => {
              try {
                const raw = String(payload);
                if (raw.includes(candidate.id))
                  frames.push(...horseSocialFrames(JSON.parse(raw), Date.now()));
              } catch {
                /* Non-JSON transport frames carry no evidence. */
              }
            })
          );
          await subjectPage.addInitScript(() => {
            const records: {
              at: number;
              kind: string;
              text: string;
              item: string | null;
              seat: string;
              visibility: string;
              paintAt: number;
              paintFrames: number;
            }[] = [];
            Object.assign(window, { __horseSocialDOM: records });
            const seen = new WeakSet<Element>();
            const paint = { frames: 0, at: 0 };
            Object.assign(window, { __horseSocialPaint: paint });
            const painted = () => {
              paint.frames++;
              paint.at = Date.now();
              requestAnimationFrame(painted);
            };
            requestAnimationFrame(painted);
            const capture = () => {
              if (document.visibilityState !== 'visible' || Date.now() - paint.at > 1000) return;
              document
                .querySelectorAll(
                  '.tr-float, .thr[data-throwable], .chat-bubble:not(.chat-bubble--notice)'
                )
                .forEach((el) => {
                  if (seen.has(el)) return;
                  const box = el.getBoundingClientRect();
                  if (
                    !box.width ||
                    !box.height ||
                    getComputedStyle(el).visibility === 'hidden' ||
                    Number(getComputedStyle(el).opacity) < 0.1
                  )
                    return;
                  if (
                    el.matches('.thr') &&
                    !el.querySelector(
                      '.thr__proj svg, .thr__payload svg, .thr__proj img, .thr__payload img'
                    )
                  )
                    return;
                  seen.add(el);
                  records.push({
                    at: Date.now(),
                    kind: el.matches('.tr-float')
                      ? 'reaction'
                      : el.matches('.thr')
                        ? 'throw'
                        : 'text',
                    text: el.textContent || '',
                    item: el.getAttribute('data-throwable'),
                    seat: (el as HTMLElement).style.getPropertyValue('--seat-index'),
                    visibility: document.visibilityState,
                    paintAt: paint.at,
                    paintFrames: paint.frames,
                  });
                });
            };
            new MutationObserver(() => {
              capture();
              setTimeout(capture, 250);
            }).observe(document, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: ['data-phase'],
            });
          });
          await subjectPage.goto(`table/${candidate.id}`, {
            waitUntil: 'domcontentloaded',
            timeout: 60_000,
          });
          expect(subjectPage.url()).not.toMatch(/\/auth(?:\/|\?|$)/);
          await expect(subjectPage.locator('.seat__avatar').first()).toBeVisible({
            timeout: 30_000,
          });
          const readPresentation = () =>
            subjectPage.evaluate(() => ({
              visibility: document.visibilityState,
              ...((window as unknown as { __horseSocialPaint: { frames: number; at: number } })
                .__horseSocialPaint || { frames: 0, at: 0 }),
            }));
          const beforePaint = await readPresentation();
          await subjectPage.waitForTimeout(100);
          const afterPaint = await readPresentation();
          presentation.push({ before: beforePaint, after: afterPaint });
          expect(
            afterPaint.visibility,
            'A hidden spectator page cannot provide painted evidence'
          ).toBe('visible');
          expect(
            afterPaint.frames,
            'The spectator page did not advance animation frames'
          ).toBeGreaterThan(beforePaint.frames);

          while (!aborted && Date.now() < deadline && !(textProof && reactionProof && throwProof)) {
            expect(forbidden, 'The observer attempted player participation').toEqual([]);
            const dom = await subjectPage.evaluate(
              () =>
                (
                  window as unknown as {
                    __horseSocialDOM: {
                      at: number;
                      kind: string;
                      text: string;
                      item: string | null;
                      seat: string;
                    }[];
                  }
                ).__horseSocialDOM || []
            );
            const senders = [...new Set(frames.map((frame) => frame.sender))].filter(
              (id) => !checkedSenders.has(id)
            );
            if (senders.length) {
              const horses = await db
                .from('profiles')
                .select('id')
                .in('id', senders)
                .eq('is_horse', true);
              expect(horses.error).toBeNull();
              senders.forEach((id) => checkedSenders.add(id));
              (horses.data || []).forEach((row) => knownHorses.add(row.id));
            }
            {
              for (const frame of frames.filter((f) => knownHorses.has(f.sender))) {
                const reaction = frame.message.match(/^\[REACTION:(.+):(\d+)\]$/);
                const thrown = frame.message.match(/^\[THROW:([^:]+):(\d+)\]$/);
                const rendered = dom.find(
                  (entry) =>
                    entry.at >= frame.at - 250 &&
                    entry.at <= frame.at + 5000 &&
                    (reaction
                      ? entry.kind === 'reaction' &&
                        entry.text === reaction[1] &&
                        entry.seat.trim() === reaction[2]
                      : thrown
                        ? entry.kind === 'throw' && entry.item === thrown[1]
                        : false)
                );
                if (!rendered || (reactionProof && throwProof)) continue;
                const seats = await db
                  .from('table_seats')
                  .select('seat_number,user_id')
                  .is('left_at', null)
                  .eq('table_id', candidate.id);
                expect(seats.error).toBeNull();
                const ownSeat = seats.data?.find((seat) => seat.user_id === frame.sender);
                if (!ownSeat) continue;
                if (reaction && Number(reaction[2]) !== ownSeat.seat_number) continue;
                if (
                  thrown &&
                  (Number(thrown[2]) === ownSeat.seat_number ||
                    !seats.data?.some((seat) => seat.seat_number === Number(thrown[2])))
                )
                  continue;
                if (reaction && !reactionProof) {
                  reactionProof = true;
                  proofs.push({
                    kind: 'reaction',
                    tableId: candidate.id,
                    frame,
                    rendered,
                    ownSeat: ownSeat.seat_number,
                  });
                }
                if (thrown && !throwProof && frame.throwId) {
                  const receipt = await db
                    .from('throwable_use_receipts')
                    .select('user_id,request_id,throwable_id,result,created_at')
                    .eq('user_id', frame.sender)
                    .eq('request_id', frame.throwId)
                    .single();
                  expect(receipt.error).toBeNull();
                  expect(receipt.data?.throwable_id).toBe(thrown[1]);
                  expect(receipt.data?.result?.success).toBe(true);
                  throwProof = true;
                  proofs.push({
                    kind: 'throw',
                    tableId: candidate.id,
                    frame,
                    rendered,
                    ownSeat: ownSeat.seat_number,
                    targetSeat: Number(thrown[2]),
                    receipt: receipt.data,
                  });
                }
              }
            }
            const readDatabase = Date.now() - lastDatabaseRead >= 15_000;
            if (readDatabase) lastDatabaseRead = Date.now();
            const claims = readDatabase
              ? await db
                  .from('horse_table_talk_ledger')
                  .select('table_id,hand_number,horse_id,event,said_at')
                  .eq('table_id', candidate.id)
                  .gte('said_at', began)
                  .in('event', [
                    'big_pot_won',
                    'showdown_loss',
                    'big_hand_shown',
                    'pot_lost',
                    'pot_won',
                    'tilt',
                    'heater',
                  ])
                  .order('said_at', { ascending: true })
                  .limit(20)
              : { data: [], error: null };
            expect(claims.error).toBeNull();
            for (const claim of claims.data || []) {
              const chat = await db
                .from('table_chat')
                .select('id,user_id,message,created_at')
                .eq('table_id', candidate.id)
                .eq('user_id', claim.horse_id)
                .gte('created_at', claim.said_at)
                .lte('created_at', new Date(Date.parse(claim.said_at) + 20_000).toISOString());
              expect(chat.error).toBeNull();
              if (chat.data?.length !== 1) continue;
              const hand = await db
                .from('hand_history')
                .select('id,hand_number,ended_at,winners')
                .eq('table_id', candidate.id)
                .eq('hand_number', claim.hand_number)
                .single();
              expect(hand.error).toBeNull();
              expect(
                sharedPayout(hand.data?.winners),
                'A shared payout produced horse result chat'
              ).toBe(false);
              const row = chat.data[0];
              const delayMs = postHandChatDelay(hand.data!.ended_at, row.created_at);
              expect(
                delayMs,
                'Horse spoke less than five seconds after hand end'
              ).toBeGreaterThanOrEqual(5000);
              expect(row.message).not.toMatch(
                /\d[\d.,]*\s*bbs?\b|\bbbs?\b|\bbig\s+blinds?\b|\bseat\s+\d+/i
              );
              if (
                !textProof &&
                dom.some(
                  (entry) =>
                    entry.kind === 'text' &&
                    entry.at >= Date.parse(row.created_at) - 1000 &&
                    entry.text.includes(row.message)
                )
              ) {
                textProof = true;
                proofs.push({
                  kind: 'text',
                  tableId: candidate.id,
                  claim,
                  chat: row,
                  hand: hand.data,
                  delayMs,
                });
              }
            }
            for (const [kind, ready] of [
              ['text', textProof],
              ['reaction', reactionProof],
              ['throw', throwProof],
            ] as const) {
              if (ready && proofs.some((proof) => proof.kind === kind) && !screenshots.has(kind)) {
                screenshots.add(kind);
                await testInfo.attach(`horse-social-${kind}-table-${candidate.id}`, {
                  body: await subjectPage.screenshot(),
                  contentType: 'image/png',
                });
              }
            }
            if (!(textProof && reactionProof && throwProof)) await subjectPage.waitForTimeout(1000);
          }
        } catch (error) {
          observerError = error instanceof Error ? error.message : String(error);
          aborted = true;
          throw error;
        } finally {
          observerEvidence.push({
            tableId: candidate.id,
            tab: entry.tabName,
            error: observerError,
            presentation,
            proofs,
            forbidden,
            frames,
            rendered: observedPage
              ? await observedPage
                  .evaluate(
                    () =>
                      (window as unknown as { __horseSocialDOM: unknown[] }).__horseSocialDOM || []
                  )
                  .catch(() => [])
              : [],
          });
        }
      })
    );
    expect(
      observerEvidence.flatMap((entry) => entry.forbidden as string[]),
      'The observer attempted player participation'
    ).toEqual([]);
    const failed = results.find((result) => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
    expect(
      { textProof, reactionProof, throwProof },
      'Natural observation ended without all three visible horse behaviors'
    ).toEqual({ textProof: true, reactionProof: true, throwProof: true });
    await readEngineHealth(request, { tableIds: subjects.map((entry) => entry.candidate.id) });
  } finally {
    try {
      await testInfo.attach('horse-social-evidence', {
        body: Buffer.from(
          JSON.stringify(
            {
              expectedEngine: EXPECTED_ENGINE_SHA,
              tableIds: subjects.map((entry) => entry.candidate.id),
              cohorts: cohorts.map((entry) => ({
                tableId: entry.candidate.id,
                tab: entry.tabName,
                horseCount: entry.horseCount,
                showdownCount: entry.showdownCount,
              })),
              activitySince,
              began,
              subjects: observerEvidence,
              proofs: observerEvidence.flatMap((entry) => entry.proofs as unknown[]),
              forbidden: observerEvidence.flatMap((entry) => entry.forbidden as unknown[]),
            },
            null,
            2
          )
        ),
        contentType: 'application/json',
      });
    } finally {
      await Promise.all(extraPages.map((extraPage) => extraPage.close()));
    }
  }
});
