import AxeBuilder from '@axe-core/playwright';
import { redactedConsoleFailure } from './support/redactedConsoleFailure';
import {
  HISTORY_ADMISSION_MS,
  HISTORY_JOIN_ACK_MS,
  observeHistoryJoin,
} from './support/historyJoinObservation';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page, type Request, type TestInfo } from '@playwright/test';

// Canonical slug since the Kings Club rebrand (2026-10-21); the legacy
// shark-club path redirects here and is covered by ClubBrandRedirect tests.
const MEMBERS_PATH = 'clubs/kings-club/members';

type MembersProbe = {
  startedAt: number;
  pageRpcCalls: number;
  summaryRpcCalls: number;
  pageRpcPending: number;
  summaryRpcPending: number;
  pageRpcSuccessfulCompletions: number;
  summaryRpcSuccessfulCompletions: number;
  responseFailures: Array<{ rpc: 'page' | 'summary'; status: number }>;
  requestFailureCount: number;
  requestAbortCount: number;
  pageErrorCount: number;
  consoleErrorCount: number;
  criticalConsoleErrorCount: number;
  criticalConsoleFailures: string[];
  timeline: Array<{
    atMs: number;
    requestId: number;
    rpc: 'page' | 'summary';
    event: 'request' | 'response' | 'finished' | 'aborted' | 'failed';
    status?: number;
  }>;
};

const observedMembersPaths = new WeakMap<Page, MembersProbe>();

function rosterRpc(url: string): 'page' | 'summary' | null {
  if (url.includes('/rpc/ca_club_members_page')) return 'page';
  if (url.includes('/rpc/ca_club_members_summary')) return 'summary';
  return null;
}

function observeMembersPath(page: Page): MembersProbe {
  const probe: MembersProbe = {
    startedAt: Date.now(),
    pageRpcCalls: 0,
    summaryRpcCalls: 0,
    pageRpcPending: 0,
    summaryRpcPending: 0,
    pageRpcSuccessfulCompletions: 0,
    summaryRpcSuccessfulCompletions: 0,
    responseFailures: [],
    requestFailureCount: 0,
    requestAbortCount: 0,
    pageErrorCount: 0,
    consoleErrorCount: 0,
    criticalConsoleErrorCount: 0,
    criticalConsoleFailures: [],
    timeline: [],
  };
  let nextRequestId = 0;
  const requestMeta = new WeakMap<
    Request,
    { requestId: number; rpc: 'page' | 'summary'; status?: number }
  >();
  observedMembersPaths.set(page, probe);
  page.on('request', (request) => {
    const url = request.url();
    const rpc = rosterRpc(url);
    if (!rpc) return;
    const requestId = ++nextRequestId;
    requestMeta.set(request, { requestId, rpc });
    if (rpc === 'page') {
      probe.pageRpcCalls += 1;
      probe.pageRpcPending += 1;
    } else {
      probe.summaryRpcCalls += 1;
      probe.summaryRpcPending += 1;
    }
    probe.timeline.push({
      atMs: Date.now() - probe.startedAt,
      requestId,
      rpc,
      event: 'request',
    });
  });
  page.on('response', (response) => {
    const url = response.url();
    const rpc = rosterRpc(url);
    if (!rpc) return;
    const meta = requestMeta.get(response.request());
    if (!meta) return;
    meta.status = response.status();
    probe.timeline.push({
      atMs: Date.now() - probe.startedAt,
      requestId: meta.requestId,
      rpc,
      event: 'response',
      status: response.status(),
    });
    if (response.status() >= 400) {
      probe.responseFailures.push({ rpc, status: response.status() });
    }
  });
  page.on('requestfinished', (request) => {
    const meta = requestMeta.get(request);
    if (!meta) return;
    if (meta.rpc === 'page') {
      probe.pageRpcPending -= 1;
      if (meta.status && meta.status >= 200 && meta.status < 300) {
        probe.pageRpcSuccessfulCompletions += 1;
      }
    } else {
      probe.summaryRpcPending -= 1;
      if (meta.status && meta.status >= 200 && meta.status < 300) {
        probe.summaryRpcSuccessfulCompletions += 1;
      }
    }
    probe.timeline.push({
      atMs: Date.now() - probe.startedAt,
      requestId: meta.requestId,
      rpc: meta.rpc,
      event: 'finished',
      status: meta.status,
    });
  });
  page.on('requestfailed', (request) => {
    const meta = requestMeta.get(request);
    if (!meta) return;
    const aborted = /abort/i.test(request.failure()?.errorText || '');
    if (meta.rpc === 'page') probe.pageRpcPending -= 1;
    else probe.summaryRpcPending -= 1;
    if (aborted) probe.requestAbortCount += 1;
    else probe.requestFailureCount += 1;
    probe.timeline.push({
      atMs: Date.now() - probe.startedAt,
      requestId: meta.requestId,
      rpc: meta.rpc,
      event: aborted ? 'aborted' : 'failed',
    });
  });
  page.on('pageerror', () => {
    probe.pageErrorCount += 1;
  });
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    probe.consoleErrorCount += 1;
    if (
      /ClubMembersPage|ClubRosterService|ca_club_members|ChunkLoadError|loading chunk|dynamically imported|uncaught|(?:Type|Reference|Syntax)Error/i.test(
        message.text()
      )
    ) {
      probe.criticalConsoleErrorCount += 1;
      if (probe.criticalConsoleFailures.length < 5)
        probe.criticalConsoleFailures.push(redactedConsoleFailure(message.text()));
    }
  });
  return probe;
}

async function completeNextPageRead(
  probe: MembersProbe,
  action: () => Promise<unknown>,
  operation: string
) {
  /* The page's own read may still be under way (a page just opened, such as
     Roster Export after the menu). Acting during it cancels it on purpose, the
     obsolete read giving way to the operator's, which the zero-abort rule
     below would then call a failure (2026-12-01: the export name sort was
     chosen 0.3 s into the export page's first read). The step starts from a
     settled page, as an operator would. */
  await expect
    .poll(() => probe.pageRpcPending, {
      message: `${operation} started while a directory RPC was still pending`,
      timeout: 45_000,
    })
    .toBe(0);
  const callsBefore = probe.pageRpcCalls;
  const completionsBefore = probe.pageRpcSuccessfulCompletions;
  await action();
  await expect
    .poll(() => probe.pageRpcCalls, {
      message: `${operation} did not issue a directory RPC`,
      timeout: 45_000,
    })
    .toBeGreaterThan(callsBefore);
  await expect
    .poll(() => probe.pageRpcSuccessfulCompletions, {
      message: `${operation} did not finish a successful 2xx directory RPC`,
      timeout: 45_000,
    })
    .toBeGreaterThan(completionsBefore);
  await expect
    .poll(() => probe.pageRpcPending, {
      message: `${operation} left a directory RPC pending`,
      timeout: 5_000,
    })
    .toBe(0);
  expect(probe.responseFailures).toEqual([]);
  expect(probe.requestFailureCount).toBe(0);
  expect(
    probe.requestAbortCount,
    `Roster request timeline: ${JSON.stringify(probe.timeline)}`
  ).toBe(0);
}

async function attachMembersProbe(page: Page, probe: MembersProbe, testInfo: TestInfo) {
  const safeCount = async (selector: string) =>
    page
      .locator(selector)
      .count()
      .catch(() => 0);
  const snapshot = {
    ...probe,
    elapsedMs: Date.now() - probe.startedAt,
    ui: {
      ariaBusy: await page
        .locator('.members-list')
        .getAttribute('aria-busy', { timeout: 1_000 })
        .catch(() => null),
      connectionStatusCount: await safeCount('.members-connection-status'),
      loadingStatusCount: await safeCount('.members-slow'),
      errorStatusCount: await safeCount('.members-error'),
      renderedRows: await page
        .getByRole('list', { name: 'Club Member Directory' })
        .getByRole('listitem')
        .count()
        .catch(() => 0),
    },
  };
  await testInfo.attach('club-members-rpc-probe', {
    body: JSON.stringify(snapshot, null, 2),
    contentType: 'application/json',
  });
}

function directoryButton(page: Page) {
  return page
    .getByRole('navigation', { name: 'Member Navigation' })
    .getByRole('button', { name: /Directory$/ });
}

async function openMembers(page: Page, probe: MembersProbe): Promise<number> {
  const startedAt = Date.now();
  await page.goto(MEMBERS_PATH, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await expect(page).not.toHaveURL(/\/auth(?:\/|\?|$)/, { timeout: 30_000 });
  await expect(page.locator('[data-players-mode="simple"]')).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole('button', { name: /^(Simple|Advanced)$/ })).toHaveCount(0);
  await expect(page.locator('.arena-workspace-mast')).not.toContainText('Member Directory');
  await expect(
    page.getByRole('button', { name: 'Sort And Roster Tools', exact: true })
  ).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Sort Players', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Player Management' })).toHaveCount(1);
  await expect(page.getByRole('list', { name: 'Club Member Directory' })).toBeVisible();
  await expect
    .poll(() => probe.pageRpcSuccessfulCompletions, {
      message: 'the initial directory RPC did not finish successfully',
      timeout: 45_000,
    })
    .toBeGreaterThanOrEqual(1);
  await expect
    .poll(() => probe.summaryRpcSuccessfulCompletions, {
      message: 'the initial summary RPC did not finish successfully',
      timeout: 45_000,
    })
    .toBeGreaterThanOrEqual(1);
  await expect(
    page.getByRole('list', { name: 'Club Member Directory' }).getByRole('listitem').first()
  ).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText('Could Not Load The Roster.', { exact: true })).toHaveCount(0);
  expect(probe.responseFailures).toEqual([]);
  expect(probe.requestFailureCount).toBe(0);
  expect(
    probe.requestAbortCount,
    `Roster request timeline: ${JSON.stringify(probe.timeline)}`
  ).toBe(0);
  expect(probe.pageErrorCount).toBe(0);
  expect(probe.criticalConsoleErrorCount).toBe(0);
  return Date.now() - startedAt;
}

async function expectContainedControls(page: Page, frameSelector: string, selector: string) {
  const frame = await page.locator(frameSelector).boundingBox();
  expect(frame, `${frameSelector} must render`).not.toBeNull();
  const controls = await page.locator(selector).all();
  expect(controls.length, `${selector} must execute real control checks`).toBeGreaterThan(0);
  for (const control of controls) {
    const box = await control.boundingBox();
    expect(box, `${selector} must have a rendered box`).not.toBeNull();
    expect(box!.width).toBeGreaterThan(0);
    expect(box!.x).toBeGreaterThanOrEqual(frame!.x - 0.5);
    expect(box!.x + box!.width).toBeLessThanOrEqual(frame!.x + frame!.width + 0.5);
    expect(
      await control.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
      `${selector} clips its own content`
    ).toBe(true);
  }
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    )
  ).toBeLessThanOrEqual(1);
}

test.describe('Production Kings Club Players', () => {
  // Each case receives its own browser context. Only the roster export creates
  // its established audit receipt; no financial or member changes are submitted.
  // Keep one worker, but report every case when a sibling fails.
  test.describe.configure({ mode: 'default', timeout: 120_000 });

  test.afterEach(async ({ page }, testInfo) => {
    const probe = observedMembersPaths.get(page);
    if (!probe) return;
    await attachMembersProbe(page, probe, testInfo);
    observedMembersPaths.delete(page);
  });

  test('ranks player names above upline matches and restores manual order after clearing search', async ({
    page,
  }, testInfo) => {
    const probe = observeMembersPath(page);
    await openMembers(page, probe);
    const filter = page.getByRole('combobox', { name: 'Filter Players', exact: true });
    if ((await filter.inputValue()) !== 'all') {
      await completeNextPageRead(probe, () => filter.selectOption('all'), 'all players filter');
    }
    const search = page.getByRole('searchbox', { name: 'Search Club Members' });
    if (await search.inputValue()) {
      await completeNextPageRead(probe, () => search.fill(''), 'clear saved relevance search');
    }
    const sort = page.getByRole('combobox', { name: 'Sort Players' });
    if ((await sort.inputValue()) === 'oldest') {
      await completeNextPageRead(probe, () => sort.selectOption('newest'), 'prepare manual sort');
    }
    const initialResponsePromise = page.waitForResponse((response) => {
      if (!response.url().includes('/rpc/ca_club_members_page')) return false;
      const request = response.request().postDataJSON();
      return (
        request.p_filter === 'all' &&
        request.p_sort === 'oldest' &&
        !request.p_search?.trim() &&
        request.p_cursor === null
      );
    });
    await completeNextPageRead(probe, () => sort.selectOption('oldest'), 'manual oldest sort');
    const initialResponse = await initialResponsePromise;
    expect(initialResponse.ok()).toBe(true);
    const clubId = initialResponse.request().postDataJSON().p_club_id;
    expect(clubId).toMatch(/^[0-9a-f-]{36}$/i);
    const initialResult = await initialResponse.json();
    const initialRows = initialResult.items as Array<{
      user_id: string;
      alias: string;
      username: string;
    }>;
    const player = initialRows.find((row) => row.alias?.trim() || row.username?.trim());
    expect(player, 'the authorized roster must provide a searchable player name').toBeTruthy();
    const searchTerm = (player!.alias?.trim() || player!.username.trim()).toLowerCase();
    const responsePromise = page.waitForResponse((response) => {
      if (!response.url().includes('/rpc/ca_club_members_page')) return false;
      const request = response.request().postDataJSON();
      return (
        request.p_club_id === clubId &&
        request.p_filter === 'all' &&
        request.p_cursor === null &&
        request.p_search?.trim().toLowerCase() === searchTerm
      );
    });
    await completeNextPageRead(
      probe,
      () => search.fill(searchTerm),
      'player name relevance search'
    );
    const response = await responsePromise;
    expect(response.ok()).toBe(true);
    const result = await response.json();
    const rows = result.items as Array<{ user_id: string; alias: string; username: string }>;
    const rank = (row: (typeof rows)[number]) => {
      const names = [row.alias, row.username].map((value) => (value ?? '').toLowerCase());
      return names.some((name) => name === searchTerm)
        ? 0
        : names.some((name) => name.startsWith(searchTerm))
          ? 1
          : names.some((name) => name.includes(searchTerm))
            ? 2
            : 3;
    };
    expect(rows.length).toBeGreaterThan(0);
    expect(rank(rows[0]), 'a direct player name must precede contextual matches').toBeLessThan(3);
    const ranks = rows.map(rank);
    expect(ranks).toEqual([...ranks].sort((left, right) => left - right));
    expect(result.query.sort).toBe('search');
    await expect(sort).toHaveValue('search');
    await expect(sort).toBeDisabled();
    await expect(
      page
        .getByRole('list', { name: 'Club Member Directory' })
        .getByRole('listitem')
        .first()
        .locator('.member-alias')
    ).toHaveText(rows[0].alias);
    await testInfo.attach('player-name-search-proof', {
      body: JSON.stringify({
        search: searchTerm,
        filteredTotal: result.filtered_total,
        nextCursor: result.next_cursor,
        rows: rows.map((row) => ({
          user_id: row.user_id,
          alias: row.alias,
          username: row.username,
          rank: rank(row),
        })),
      }),
      contentType: 'application/json',
    });
    await completeNextPageRead(probe, () => search.fill(''), 'clear relevance search');
    await expect(sort).toHaveValue('oldest');
    await expect(sort).toBeEnabled();
  });

  test('loads the real roster once and completes search, filter, sort, and player navigation', async ({
    page,
  }, testInfo) => {
    // Preserve the current page channel budget while qualifying admission separately.
    test.setTimeout(120_000 + HISTORY_ADMISSION_MS + HISTORY_JOIN_ACK_MS);
    const historyJoin = observeHistoryJoin(page);
    const historySignals: Record<string, unknown>[] = [];
    const rosterReadiness: boolean[] = [];
    page.on('websocket', (socket) =>
      socket.on('framereceived', (frame) => {
        try {
          const parsed = JSON.parse(String(frame.payload));
          const message = Array.isArray(parsed)
            ? { topic: parsed[2], event: parsed[3], payload: parsed[4] }
            : parsed;
          if (
            message.type === 'PRIVATE_RECORD_STATUS' &&
            String(message.topic).startsWith('club-roster:')
          )
            rosterReadiness.push(message.ready === true);
          if (!String(message.topic).startsWith('realtime:player-history:')) return;
          if (message.event === 'broadcast' && message.payload?.event === 'history_changed')
            historySignals.push(message.payload.payload);
        } catch {
          /* Non-JSON transport frames carry no history receipt. */
        }
      })
    );
    const probe = observeMembersPath(page);
    const readyMs = await openMembers(page, probe);
    await expect
      .poll(() => rosterReadiness.includes(true), {
        message: 'the serving engine never authorized the private roster subscription',
        timeout: 45_000,
      })
      .toBe(true);
    await expect(page.locator('.club-members-page')).toHaveAttribute(
      'data-roster-connection',
      'live',
      { timeout: 45_000 }
    );

    expect(
      readyMs,
      'the Players page did not become usable inside the release budget'
    ).toBeLessThan(45_000);
    expect(probe.pageRpcCalls, 'the directory RPC never ran').toBeGreaterThanOrEqual(1);
    expect(probe.summaryRpcCalls, 'the summary RPC never ran').toBeGreaterThanOrEqual(1);

    // No hero, no hero artwork: the totals print in the page bar beside the "?".
    await expect(page.locator('.members-hero, .members-hero__art')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Page Help' })).toBeVisible();

    const summary = page.locator('[aria-label="Player Management Live Summary"]');
    await expect(summary.getByText('Total Members', { exact: true })).toBeVisible();
    await expect(summary.getByText('Online Now', { exact: true })).toBeVisible();
    await expect(summary.getByText('At Tables', { exact: true })).toBeVisible();
    await expect(summary.getByText('Agents', { exact: true })).toBeVisible();

    const directory = page.getByRole('list', { name: 'Club Member Directory' });
    const firstRow = directory.getByRole('listitem').first();
    const firstAlias = ((await firstRow.locator('.member-alias').textContent()) || '').trim();
    expect(firstAlias).not.toBe('');

    const search = page.getByRole('searchbox', { name: 'Search Club Members' });
    await completeNextPageRead(probe, () => search.fill(firstAlias), 'member search');
    await expect(directory.getByRole('listitem').first().locator('.member-alias')).toContainText(
      firstAlias,
      { timeout: 30_000 }
    );
    await completeNextPageRead(probe, () => search.fill(''), 'clearing member search');

    const filter = page.getByRole('combobox', { name: 'Filter Players', exact: true });
    await completeNextPageRead(probe, () => filter.selectOption('online'), 'Online filter');
    await expect(filter).toHaveValue('online');
    await expect(page).toHaveURL(/[?&]view=online(?:&|$)/);

    await completeNextPageRead(probe, () => filter.selectOption('all'), 'All Players filter');
    await expect(filter).toHaveValue('all');
    await expect(page).not.toHaveURL(/[?&]view=/);

    const sort = page.getByRole('combobox', { name: 'Sort Players' });
    await completeNextPageRead(probe, () => sort.selectOption('name'), 'name sort');
    await expect(page).toHaveURL(/[?&]sort=name(?:&|$)/);
    await expect(directory.getByRole('listitem').first()).toBeVisible({ timeout: 30_000 });

    // Roster Export and Change History were moved off Player Management into
    // the Hamburger Menu (Dan 2026-11-28).
    await expect(page.locator('.roster-records')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Roster Export', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Change History', exact: true })).toHaveCount(0);
    await expect(page.getByRole('status', { name: 'Roster Operations' })).toBeVisible();

    const initialHistory = page.waitForResponse((response) =>
      response.url().includes('/rpc/ca_club_player_history')
    );
    let historyTopic = '';
    try {
      await historyJoin.observation.qualify(async () => {
        await page.locator('button[aria-label="Open Menu"]').first().click();
        const drawer = page.getByRole('dialog', { name: 'Poker Arena' });
        await expect(drawer).toBeVisible({ timeout: 10_000 });
        await drawer.getByRole('button', { name: /^Change History(?:\s|$)/ }).click();
        await expect(page).toHaveURL(/\/clubs\/kings-club\/change-history(?:[/?#]|$)/);
        const initialHistoryResponse = await initialHistory;
        expect(initialHistoryResponse.ok()).toBe(true);
        const historyScope = await initialHistoryResponse.json();
        historyTopic = `realtime:player-history:${historyScope.club_id}`;
        return historyTopic;
      });
    } catch (error) {
      await testInfo.attach('player-history-join-phase', {
        body: JSON.stringify(historyJoin.observation.result(historyTopic, performance.now())),
        contentType: 'application/json',
      });
      throw error;
    } finally {
      historyJoin.dispose();
    }

    // Roster Export and Change History are separate Hamburger Menu pages
    // (2026-11-28). Change History stays open, and subscribed, in this tab
    // while the export runs in a second tab of the same session: the export's
    // live receipt must reach an open history view.
    const history = page.locator('.player-history');
    await expect(history).toBeVisible();
    const exportPage = await page.context().newPage();
    const exportProbe = observeMembersPath(exportPage);
    const exportUrl = new URL(page.url());
    exportUrl.pathname = exportUrl.pathname.replace(/\/change-history\/?$/, '/roster-export');
    exportUrl.search = '';
    exportUrl.hash = '';
    await exportPage.goto(exportUrl.toString());
    await expect(exportPage).toHaveURL(/\/clubs\/kings-club\/roster-export(?:[/?#]|$)/);
    await expect(exportPage.getByRole('note', { name: 'Export Scope' })).toContainText(
      'All Matching Players Across Every Page',
      { timeout: 30_000 }
    );
    const exportSort = exportPage.getByRole('combobox', { name: 'Sort Players' });
    await completeNextPageRead(
      exportProbe,
      () => exportSort.selectOption('name'),
      'export name sort'
    );
    const exportResponse = exportPage.waitForResponse((response) =>
      response.url().includes('/rpc/ca_club_members_export')
    );
    const exportDownload = exportPage.waitForEvent('download');
    await exportPage.getByRole('button', { name: 'Export CSV', exact: true }).click();
    const response = await exportResponse;
    expect(response.ok()).toBe(true);
    const receipt = await response.json();
    expect(receipt.success).toBe(true);
    expect(receipt.row_count).toBeGreaterThan(0);
    const operation = exportPage.getByRole('status', { name: 'Export Operation' });
    await expect(operation).toHaveAttribute('data-operation-state', 'success');
    await expect(operation).toContainText(receipt.audit_id);
    await expect(operation).toContainText(receipt.row_count.toLocaleString());
    const requestScope = response.request().postDataJSON();
    expect(requestScope).toMatchObject({ p_filter: 'all', p_sort: 'name', p_user_ids: null });
    const download = await exportDownload;
    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();
    expect(exportProbe.responseFailures).toEqual([]);
    expect(exportProbe.requestFailureCount).toBe(0);
    expect(
      exportProbe.requestAbortCount,
      `Export request timeline: ${JSON.stringify(exportProbe.timeline)}`
    ).toBe(0);
    expect(exportProbe.pageErrorCount).toBe(0);
    expect(exportProbe.criticalConsoleErrorCount).toBe(0);
    await exportPage.close();
    const csv = await readFile(downloadPath!, 'utf8');
    const header = csv
      .replace(/^\uFEFF/, '')
      .split('\r\n')[0]
      .split(',');
    for (const field of [
      'export_club_id',
      'export_scope',
      'export_filter',
      'export_sort',
      'export_row_count',
      'export_requested_at_utc',
      'export_completed_at_utc',
      'export_audit_id',
      'export_activity_period',
      'export_units',
    ]) {
      expect(header).toContain(field);
    }
    expect(csv).toContain(requestScope.p_club_id);
    expect(csv).toContain(receipt.audit_id);
    expect(csv).toContain('all_matching');
    expect(csv).toContain('All Recorded Activity');
    expect(csv).toContain('Club Chips');
    await expect(
      history.getByRole('status').filter({ hasText: 'New Changes Are Available' })
    ).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(
        () =>
          historySignals.some(
            (value) =>
              value.club_id === requestScope.p_club_id && value.action === 'export_club_roster'
          ),
        { timeout: 15_000 }
      )
      .toBe(true);
    const signal = historySignals.find(
      (value) => value.club_id === requestScope.p_club_id && value.action === 'export_club_roster'
    );
    expect(signal).toBeTruthy();
    expect(Object.keys(signal!).sort()).toEqual(['action', 'club_id', 'id', 'target_id']);
    await history.getByRole('combobox', { name: 'History Type' }).selectOption('exports');
    await expect(history.getByRole('list', { name: 'Recorded Changes' })).toContainText(
      receipt.audit_id,
      { timeout: 15_000 }
    );
    await expect(history.getByRole('alert')).toHaveCount(0);
    await page.getByRole('link', { name: /Back To Players/ }).click();
    await expect(page).toHaveURL(/\/clubs\/kings-club\/members(?:[/?#]|$)/);
    await expect(directory.getByRole('listitem').first()).toBeVisible({ timeout: 30_000 });
    // Open a player from a settled roster, as an operator would; acting during
    // the returning page's own read would cancel it on purpose.
    await expect
      .poll(() => probe.pageRpcPending, {
        message: 'the returning roster read never settled',
        timeout: 45_000,
      })
      .toBe(0);

    await directory
      .getByRole('listitem')
      .first()
      .getByRole('button', { name: /^Open / })
      .click();
    await expect(page).toHaveURL(/\/clubs\/kings-club\/members\/[0-9a-f-]{36}(?:[/?#]|$)/i);
    expect(probe.responseFailures).toEqual([]);
    expect(probe.requestFailureCount).toBe(0);
    expect(
      probe.requestAbortCount,
      `Roster request timeline: ${JSON.stringify(probe.timeline)}`
    ).toBe(0);
    expect(probe.pageErrorCount).toBe(0);
    expect(probe.criticalConsoleErrorCount).toBe(0);
  });

  test('restores the roster workspace and virtual position after visiting a Player Record', async ({
    page,
  }) => {
    const probe = observeMembersPath(page);
    await openMembers(page, probe);
    const sort = page.getByRole('combobox', { name: 'Sort Players' });
    // Earlier cases may have persisted Name. Require an actual transition,
    // rather than expecting a new directory read for selecting the same value.
    if ((await sort.inputValue()) === 'name') {
      await completeNextPageRead(
        probe,
        () => sort.selectOption('oldest'),
        'workspace sort baseline'
      );
      await expect(sort).toHaveValue('oldest');
    }
    await completeNextPageRead(probe, () => sort.selectOption('name'), 'workspace name sort');
    await expect(sort).toHaveValue('name');
    await page
      .locator('.members-columns summary')
      .filter({ hasText: /^Columns$/ })
      .click();
    const fees = page.getByRole('checkbox', { name: 'Fees', exact: true });
    await fees.uncheck();
    await page
      .locator('.members-columns summary')
      .filter({ hasText: /^Columns$/ })
      .click();
    const viewport = page.locator('.members-viewport');
    await viewport.evaluate((node) => {
      node.scrollTop = 448;
      node.dispatchEvent(new Event('scroll'));
    });
    await expect.poll(() => viewport.evaluate((node) => node.scrollTop)).toBe(448);
    const directory = page.getByRole('list', { name: 'Club Member Directory' });
    // Production must keep the roster window bounded and update its slice
    // after a real scroll, without replacing the exact DOM return position.
    await expect.poll(() => directory.getByRole('listitem').count()).toBeLessThanOrEqual(16);
    await viewport.evaluate((node) => {
      const rows = node.querySelectorAll<HTMLElement>('[role="listitem"]');
      const pitch = rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top;
      node.scrollTop = Math.ceil(10 * pitch);
      node.dispatchEvent(new Event('scroll'));
    });
    await expect
      .poll(() => directory.getByRole('listitem').first().getAttribute('aria-posinset'))
      .toBe('6');
    await expect.poll(() => directory.getByRole('listitem').count()).toBeLessThanOrEqual(16);
    await viewport.evaluate((node) => {
      node.scrollTop = 448;
      node.dispatchEvent(new Event('scroll'));
    });
    await expect
      .poll(() => directory.getByRole('listitem').first().getAttribute('aria-posinset'))
      .toBe('1');
    const row = directory.getByRole('listitem').nth(5);
    const alias = ((await row.locator('.member-alias').textContent()) || '').trim();
    expect(alias).not.toBe('');
    // Locator clicks can scroll a nested roster before its click handler saves
    // the return position. Activate the actual button from keyboard focus while
    // preserving the position this case is intended to verify.
    await row
      .getByRole('button', { name: /^Open / })
      .evaluate((node) => node.focus({ preventScroll: true }));
    await expect.poll(() => viewport.evaluate((node) => node.scrollTop)).toBe(448);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Player Record', exact: true })).toBeVisible();
    await expect(page.locator('#mm-player-name')).toContainText(alias);
    const savedPositions = await page.evaluate(() =>
      Object.keys(sessionStorage)
        .filter((key) => key.startsWith('roster_position_v1_'))
        .map((key) => JSON.parse(sessionStorage.getItem(key)!).viewportTop)
    );
    expect(savedPositions).toEqual([448]);
    await directoryButton(page).click();

    await expect(sort).toHaveValue('name');
    await expect
      .poll(() => viewport.evaluate((node) => node.scrollTop), { timeout: 30_000 })
      .toBe(448);
    await page
      .locator('.members-columns summary')
      .filter({ hasText: /^Columns$/ })
      .click();
    await expect(fees).not.toBeChecked();
    await page
      .locator('.members-columns summary')
      .filter({ hasText: /^Columns$/ })
      .click();
    await expect(page.getByRole('region', { name: 'Selected Players' })).toHaveCount(0);

    const search = page.getByRole('searchbox', { name: 'Search Club Members' });
    await completeNextPageRead(probe, () => search.fill(alias), 'workspace saved search');
    await expect(directory.getByRole('listitem').first().locator('.member-alias')).toContainText(
      alias
    );
    await directory
      .getByRole('listitem')
      .first()
      .getByRole('button', { name: /^Open / })
      .click();
    await expect(page.getByRole('heading', { name: 'Player Record', exact: true })).toBeVisible();
    await expect(page.locator('#mm-player-name')).toContainText(alias);
    await directoryButton(page).click();

    await expect(search).toHaveValue(alias);
    await expect(sort).toHaveValue('search');
    await expect(sort).toBeDisabled();
    await expect(sort.locator('option:checked')).toHaveText('Player Name Matches');
    await expect(directory.getByRole('listitem').first().locator('.member-alias')).toContainText(
      alias
    );
    await completeNextPageRead(probe, () => search.fill(''), 'workspace clear saved search');
    await expect(sort).toHaveValue('name');
    await expect(sort).toBeEnabled();
    expect(probe.responseFailures).toEqual([]);
    expect(probe.requestFailureCount).toBe(0);
    expect(probe.pageErrorCount).toBe(0);
    expect(probe.criticalConsoleErrorCount).toBe(0);
  });

  test('keeps roster surfaces and controls inside the actual page at desktop and phone widths', async ({
    page,
  }) => {
    const probe = observeMembersPath(page);
    await openMembers(page, probe);
    const originalViewport = page.viewportSize();
    for (const width of [1449, 375, 393]) {
      await page.setViewportSize({ width, height: 812 });
      const frame = await page.locator('.club-members-page').boundingBox();
      expect(frame, 'the roster page must have a rendered containing block').not.toBeNull();
      const mast = page.locator('.arena-workspace-mast[data-layout="player-management"]');
      const title = mast.getByRole('heading', { name: 'Player Management', level: 1 });
      await expect(title).toBeVisible();
      const fitsOnOneLine = await title.evaluate((heading) => {
        const range = document.createRange();
        range.selectNodeContents(heading);
        const lines = range.getClientRects();
        const bounds = heading.getBoundingClientRect();
        return (
          lines.length === 1 &&
          lines[0].left >= bounds.left - 1 &&
          lines[0].right <= bounds.right + 1
        );
      });
      expect(fitsOnOneLine, `the full roster title must fit on one line at ${width}px`).toBe(true);
      for (const selector of [
        '.members-page-bar',
        '.members-console',
        '.members-list',
        '.members-count[role="status"]',
        '.members-search',
        '.members-search input',
        '.members-view-filter',
        '.members-view-filter select',
        '.members-sort',
        '.members-toolbar',
      ]) {
        const elements = await page.locator(selector).all();
        expect(elements.length, `${selector} must render at ${width}px`).toBeGreaterThan(0);
        for (const element of elements) {
          const box = await element.boundingBox();
          expect(box, `${selector} must render at ${width}px`).not.toBeNull();
          expect(box!.width).toBeGreaterThan(0);
          expect(
            box!.x,
            `${selector} clips at the left page edge at ${width}px`
          ).toBeGreaterThanOrEqual(frame!.x - 0.5);
          expect(
            box!.x + box!.width,
            `${selector} clips at the right page edge at ${width}px`
          ).toBeLessThanOrEqual(frame!.x + frame!.width + 0.5);
        }
      }
      await expectContainedControls(page, '.members-console', '.members-search input');
      await expectContainedControls(
        page,
        '.members-display-controls',
        '.members-display-controls select, .members-display-controls .members-columns'
      );
      // Permission-specific controls are checked whenever the actual viewer
      // can see them; the required search and sort checks always execute.
      for (const control of await page
        .locator(
          '.members-export, .roster-records__actions button, .members-columns, .member-row__open'
        )
        .all()) {
        const box = await control.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(frame!.x - 0.5);
        expect(box!.x + box!.width).toBeLessThanOrEqual(frame!.x + frame!.width + 0.5);
      }
    }
    if (originalViewport) await page.setViewportSize(originalViewport);
    expect(probe.responseFailures).toEqual([]);
    expect(probe.requestFailureCount).toBe(0);
    expect(
      probe.requestAbortCount,
      `Roster request timeline: ${JSON.stringify(probe.timeline)}`
    ).toBe(0);
    expect(probe.pageErrorCount).toBe(0);
    expect(probe.criticalConsoleErrorCount).toBe(0);
  });

  test('keeps the complete Players control surface usable at 375px', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    const probe = observeMembersPath(page);
    await openMembers(page, probe);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);

    const search = page.getByRole('searchbox', { name: 'Search Club Members' });
    expect(
      await search.evaluate((input) => Number.parseFloat(getComputedStyle(input).fontSize))
    ).toBe(16);

    for (const control of [
      page.getByRole('combobox', { name: 'Filter Players', exact: true }),
      // The manual Refresh button was removed in #7600; the roster syncs live.
      page.getByRole('combobox', { name: 'Sort Players', exact: true }),
    ]) {
      const box = await control.boundingBox();
      expect(box, 'a primary Players control has no rendered box').not.toBeNull();
      expect(
        box!.height,
        'a primary Players control is below the 44px touch floor'
      ).toBeGreaterThanOrEqual(44);
    }

    const chromeText = (
      await page
        .locator(
          '.members-page-bar, .members-console, .members-display-controls, .members-roster-footer'
        )
        .allInnerTexts()
    ).join('\n');
    expect(chromeText, 'em dash punctuation is forbidden in player UI copy').not.toContain(
      '\u2014'
    );
    await expect(page.getByRole('heading', { name: 'Find A Player', exact: true })).toBeVisible();
    await expect(search).toHaveAttribute('placeholder', 'Search Name, Number, Club, Or Upline');

    const axe = await new AxeBuilder({ page }).include('.club-members-page').analyze();
    expect(
      axe.violations.filter((violation) => ['serious', 'critical'].includes(violation.impact || ''))
    ).toEqual([]);

    // Roster Export and Change History are no longer on Player Management;
    // verify the Roster Export page from the Hamburger Menu passes Axe too.
    await expect(page.locator('.roster-records')).toHaveCount(0);
    await page.locator('button[aria-label="Open Menu"]').first().click();
    const drawer = page.getByRole('dialog', { name: 'Poker Arena' });
    await expect(drawer).toBeVisible({ timeout: 10_000 });
    await drawer.getByRole('button', { name: /^Roster Export(?:\s|$)/ }).click();
    await expect(page).toHaveURL(/\/clubs\/kings-club\/roster-export(?:[/?#]|$)/);
    const rosterRecords = page.locator('.roster-records');
    await expect(rosterRecords.first()).toBeVisible();
    const definitions = page.locator('.roster-records__disclosure');
    if (!(await definitions.evaluate((node) => (node as HTMLDetailsElement).open)))
      await definitions.locator('summary').click();
    const rosterRecordsAxe = await new AxeBuilder({ page }).include('.roster-records').analyze();
    expect(
      rosterRecordsAxe.violations.filter((violation) =>
        ['serious', 'critical'].includes(violation.impact || '')
      )
    ).toEqual([]);
    expect(probe.responseFailures).toEqual([]);
    expect(probe.requestFailureCount).toBe(0);
    expect(
      probe.requestAbortCount,
      `Roster request timeline: ${JSON.stringify(probe.timeline)}`
    ).toBe(0);
    expect(probe.pageErrorCount).toBe(0);
    expect(probe.criticalConsoleErrorCount).toBe(0);
  });

  test('wires the live Player Record and Statistics subpages without unsafe writes', async ({
    page,
  }) => {
    const obsoleteArtRequests: string[] = [];
    page.on('request', (request) => {
      if (
        new URL(request.url()).pathname.endsWith('/images/club-members/member-credential-v1.webp')
      ) {
        obsoleteArtRequests.push(request.url());
      }
    });
    const probe = observeMembersPath(page);
    await openMembers(page, probe);

    await page.locator('button[aria-label="Open Menu"]').first().click();
    const historyDrawer = page.getByRole('dialog', { name: 'Poker Arena' });
    await expect(historyDrawer).toBeVisible({ timeout: 10_000 });
    await historyDrawer.getByRole('button', { name: /^Change History(?:\s|$)/ }).click();
    await expect(page).toHaveURL(/\/clubs\/kings-club\/change-history(?:[/?#]|$)/);
    const clubHistory = page.locator('.player-history');
    await expect(
      clubHistory
        .getByRole('status')
        .filter({ hasText: /Recorded Changes Loaded|No Recorded Changes Match/ })
    ).toBeVisible({ timeout: 15_000 });
    await expect(clubHistory.getByRole('alert')).toHaveCount(0);
    await clubHistory.getByRole('combobox', { name: 'History Type' }).selectOption('exports');
    await expect(
      clubHistory
        .getByRole('status')
        .filter({ hasText: /Recorded Changes Loaded|No Recorded Changes Match/ })
    ).toBeVisible({ timeout: 15_000 });
    await expect(clubHistory.getByRole('alert')).toHaveCount(0);
    await page.getByRole('link', { name: /Back To Players/ }).click();
    await expect(page).toHaveURL(/\/clubs\/kings-club\/members(?:[/?#]|$)/);

    const directory = page.getByRole('list', { name: 'Club Member Directory' });
    const firstMember = directory.getByRole('listitem').first();
    const alias = (await firstMember.locator('.member-alias').innerText()).trim();
    const selectedMember = directory.getByRole('listitem').filter({
      has: page.locator('.member-alias').and(page.getByText(alias, { exact: true })),
    });
    await selectedMember.getByRole('button', { name: /^Open / }).click();
    await expect(page).toHaveURL(/\/clubs\/kings-club\/members\/[0-9a-f-]{36}(?:[/?#]|$)/i);
    await expect(page.getByRole('heading', { name: 'Player Record', exact: true })).toBeVisible({
      timeout: 45_000,
    });
    await expect(page.locator('#mm-player-name')).toBeVisible();
    const memberRecordUrl = page.url();
    const today = () =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Chicago',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
    // Owner direction 2026-11-11 (#10579): every visit opens on today's Chicago
    // day, never on Overall, so the caption names that one day.
    await expect(page.getByRole('status', { name: 'Displayed Activity Scope' })).toContainText(
      `Showing ${today()} To ${today()} Chicago Time`
    );
    const ledgerDates = page.locator('.mm-range__custom input[type="date"]');
    await expect(ledgerDates.nth(0)).toHaveValue(today());
    await expect(ledgerDates.nth(1)).toHaveValue(today());
    await ledgerDates.nth(0).fill('2026-01-01');
    await ledgerDates.nth(1).fill('2026-01-31');
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(page.getByRole('status', { name: 'Displayed Activity Scope' })).toContainText(
      'Showing 2026-01-01 To 2026-01-31 Chicago Time'
    );
    // Leave via the real router, then return without reloading the application.
    await directoryButton(page).click();
    await expect(page).not.toHaveURL(memberRecordUrl);
    await page.goForward();
    await expect(page).toHaveURL(memberRecordUrl);
    await expect(ledgerDates.nth(0)).toHaveValue(today());
    await expect(ledgerDates.nth(1)).toHaveValue(today());
    await expect(page.getByRole('status', { name: 'Displayed Activity Scope' })).toContainText(
      `Showing ${today()} To ${today()} Chicago Time`
    );
    await page.reload();
    await expect(ledgerDates.nth(0)).toHaveValue(today());
    await expect(ledgerDates.nth(1)).toHaveValue(today());
    const playerHistory = page.locator('.player-history');
    await playerHistory.locator('summary').focus();
    await page.keyboard.press('Enter');
    await expect(
      playerHistory
        .getByRole('status')
        .filter({ hasText: /Recorded Changes Loaded|No Recorded Changes Match/ })
    ).toBeVisible({ timeout: 15_000 });
    await expect(playerHistory.getByRole('alert')).toHaveCount(0);
    await expect(playerHistory).toContainText('Missing Records Are Not Reconstructed');
    await expect(playerHistory.getByRole('option', { name: 'Exports', exact: true })).toHaveCount(
      0
    );
    await playerHistory.getByLabel('History From', { exact: true }).fill('2026-01-01');
    await expect(playerHistory).toContainText('Draft Dates Are Not Applied');

    const activityGuide = page.locator('[aria-label="Activity Metric Definitions"]');
    await activityGuide.locator('summary').click();
    await expect(activityGuide).toContainText('MTT Winnings Is Tournament Money');

    const identity = page.getByRole('region', { name: alias, exact: true });
    await expect(identity.getByRole('heading', { name: alias, exact: true })).toBeVisible();
    await expect(identity.locator('.mm-player-id')).toBeVisible();
    const avatar = identity.locator('.mm-avatar');
    await avatar.scrollIntoViewIfNeeded();
    await expect(avatar).toBeVisible();
    await expect
      .poll(() =>
        avatar.evaluate((element, memberAlias) => {
          const image = element.querySelector('img');
          return image
            ? image.complete && image.naturalWidth > 0
            : element.textContent?.trim() === memberAlias[0]?.toUpperCase();
        }, alias)
      )
      .toBe(true);
    await expect(page.locator('.mm-credential__art, .mm-credential__shade')).toHaveCount(0);
    expect(obsoleteArtRequests).toEqual([]);

    // The identity must remain readable beside a long role at phone widths.
    // These are real rendered boxes on the published page, not CSS string pins.
    const originalViewport = page.viewportSize();
    for (const width of [375, 393]) {
      await page.setViewportSize({ width, height: 812 });
      const fields = identity.locator(
        '.mm-avatar, .role-badge, .mm-presence, .mm-player-id, #mm-player-name'
      );
      await expect(identity.locator('.role-badge')).toBeVisible();
      await expect(identity.locator('.mm-presence').first()).toBeVisible();
      const boxes = await Promise.all((await fields.all()).map((field) => field.boundingBox()));
      for (let i = 0; i < boxes.length; i++) {
        expect(boxes[i], `identity field ${i} has no rendered box at ${width}px`).not.toBeNull();
        expect(boxes[i]!.x).toBeGreaterThanOrEqual(0);
        expect(boxes[i]!.x + boxes[i]!.width).toBeLessThanOrEqual(width);
        for (let j = 0; j < i; j++) {
          const a = boxes[i]!;
          const b = boxes[j]!;
          const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
          const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
          expect(
            overlapX > 0.5 && overlapY > 0.5,
            `identity fields ${i}/${j} overlap at ${width}px`
          ).toBe(false);
        }
      }
    }
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await page.locator('.mm-range__custom input[type="date"]').first().fill('2026-01-01');
    await expect(page.locator('.mm-range')).toContainText('Chicago Time, DST Automatic.');
    await expect(page.locator('.mm-range__draft')).toContainText('Draft Dates Not Applied');
    // A draft date is not applied, so the caption still names the applied day.
    await expect(page.getByRole('status', { name: 'Displayed Activity Scope' })).toContainText(
      `Showing ${today()} To ${today()} Chicago Time`
    );
    for (const width of [375, 393, 768]) {
      await page.setViewportSize({ width, height: 812 });
      await expectContainedControls(
        page,
        '.mm-range',
        '.mm-range__tabs button, .mm-range__custom input, .mm-range__confirm'
      );
      await expectContainedControls(page, '.member-mgmt-page', '.mm-nav__row');
      await expectContainedControls(
        page,
        '.player-history',
        '.player-history summary, .player-history input, .player-history select, .player-history button'
      );
      await expectContainedControls(page, '.member-mgmt-page', '.member-mgmt-page > *');
      await expectContainedControls(
        page,
        '.mm-metric-guide',
        '.mm-metric-guide summary, .mm-metric-guide p'
      );
    }
    await page.getByRole('button', { name: 'Overall', exact: true }).click();
    if (originalViewport) await page.setViewportSize(originalViewport);

    const roleOption = page.locator('.mm-roles__option:not([disabled])').first();
    if (await roleOption.count()) {
      await roleOption.click();
      const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
      await expect(cancel).toBeVisible();
      await cancel.click();
      await expect(cancel).toHaveCount(0);
    }

    const recordAxe = await new AxeBuilder({ page }).include('.member-mgmt-page').analyze();
    expect(
      recordAxe.violations.filter((violation) =>
        ['serious', 'critical'].includes(violation.impact || '')
      )
    ).toEqual([]);

    await page.getByRole('button', { name: /Player Statistics/i }).click();
    await expect(page).toHaveURL(/\/members\/[0-9a-f-]{36}\/statistics(?:[/?#]|$)/i);
    await expect(
      page.getByRole('heading', { name: 'Player Performance', exact: true })
    ).toBeAttached({
      timeout: 45_000,
    });

    // Dan 2026-10-17: the statistics hero and its felt art are gone; the page
    // opens on its back door, its "?" and its instrument controls.
    await expect(page.locator('.ps-hero__art')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Page Help' })).toBeVisible();

    // Player Statistics owns a calendar-oriented range selector. Keep this
    // production contract aligned with the controls the page actually ships,
    // rather than the older Member Management range labels.
    for (const range of ['Overall', 'Day', '7 Days', 'Month', 'Custom']) {
      const control = page.getByRole('button', { name: range, exact: true });
      await control.click();
      await expect(control).toHaveAttribute('aria-pressed', 'true');
    }
    await expect(page.locator('.ps-range__custom input[type="date"]')).toHaveCount(2);
    await expect(page.locator('.ps-controls')).toContainText('Chicago Time, DST Automatic.');
    await expect(page.getByRole('status', { name: 'Displayed Performance Scope' })).toContainText(
      'Chicago Time'
    );
    const performanceGuide = page.locator('[aria-label="Performance Metric Definitions"]');
    await performanceGuide.locator('summary').click();
    await expect(performanceGuide).toContainText('Hands With A Positive Net Result');
    await page.locator('.ps-range__custom input[type="date"]').first().fill('2026-01-01');
    await expect(page.locator('.ps-range__draft')).toContainText('Draft Dates Not Applied');

    for (const width of [375, 393, 768]) {
      await page.setViewportSize({ width, height: 812 });
      await expectContainedControls(
        page,
        '.ps-controls',
        '.ps-range__tabs button, .ps-range__custom input, .ps-range__confirm, .ps-variant select'
      );
      await expect(page.getByRole('combobox', { name: 'Game', exact: true })).toBeVisible();
      await expectContainedControls(page, '.player-stats-page', '.player-stats-page > *');
      await expectContainedControls(
        page,
        '.ps-metric-guide',
        '.ps-metric-guide summary, .ps-metric-guide p'
      );
    }
    if (originalViewport) await page.setViewportSize(originalViewport);

    const statisticsAxe = await new AxeBuilder({ page }).include('.player-stats-page').analyze();
    expect(
      statisticsAxe.violations.filter((violation) =>
        ['serious', 'critical'].includes(violation.impact || '')
      )
    ).toEqual([]);
    expect(probe.responseFailures).toEqual([]);
    expect(probe.requestFailureCount).toBe(0);
    expect(
      probe.requestAbortCount,
      `Roster request timeline: ${JSON.stringify(probe.timeline)}`
    ).toBe(0);
    expect(probe.pageErrorCount).toBe(0);
    expect(probe.criticalConsoleErrorCount).toBe(0);

    // A bookmarked record has no prior directory history entry.
    await page.goto(memberRecordUrl, { waitUntil: 'domcontentloaded' });
    await directoryButton(page).click();
    await expect(page).toHaveURL(/\/clubs\/kings-club\/members(?:[?#]|$)/i);
    await expect(page.getByRole('searchbox', { name: 'Search Club Members' })).toBeVisible();
  });

  /* THE READ BUDGET (2026-12-01). Every Player Management reset so far was
     found by the owner noticing it: the roster rebuilt on every tab return
     and on every membership change below him, the player record re-read 23
     times in 20 seconds. This leaves the roster and a player record open side
     by side, settled and untouched, for 190 seconds, and fails the release if
     either page is rebuilt or reads more than Dan's 180-second rule allows
     ("ONCE EVERY 180 SECONDS IS FINE, NOTHING SOONER"). The budgets leave room
     for real signals (other certification accounts may change membership
     meanwhile) and sit far below a storm. */
  test('an idle roster and player record stay put and keep to the 180-second rule', async ({
    page,
  }) => {
    test.setTimeout(330_000);
    const probe = observeMembersPath(page);
    await openMembers(page, probe);
    const record = await page.context().newPage();
    const recordProbe = observeMembersPath(record);
    await record.goto(MEMBERS_PATH, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const directory = record.getByRole('list', { name: 'Club Member Directory' });
    await expect(directory.getByRole('listitem').first()).toBeVisible({ timeout: 45_000 });
    await directory
      .getByRole('listitem')
      .first()
      .getByRole('button', { name: /^Open / })
      .click();
    await expect(record).toHaveURL(/\/clubs\/kings-club\/members\/[0-9a-f-]{36}(?:[/?#]|$)/i);
    await expect(record.getByRole('heading', { name: 'Player Record', exact: true })).toBeVisible({
      timeout: 45_000,
    });
    // Both settled: no read of either page still under way.
    await page.waitForLoadState('networkidle', { timeout: 45_000 }).catch(() => undefined);
    await record.waitForLoadState('networkidle', { timeout: 45_000 }).catch(() => undefined);

    const count = (target: Page) => {
      const reads = new Map<string, number>();
      target.on('request', (request) => {
        const name = new URL(request.url()).pathname.match(/\/rest\/v1\/(?:rpc\/)?([a-z_0-9]+)$/);
        if (name) reads.set(name[1], (reads.get(name[1]) ?? 0) + 1);
      });
      return (rpc: string) => reads.get(rpc) ?? 0;
    };
    const rosterReads = count(page);
    const recordReads = count(record);
    // A rebuilt page loses this mark.
    await page.evaluate(() => {
      (document.querySelector('.club-members-page') as HTMLElement).dataset.idleMark = 'kept';
    });
    await record.evaluate(() => {
      (document.querySelector('#mm-player-name') as HTMLElement).dataset.idleMark = 'kept';
    });

    await page.waitForTimeout(190_000);

    await expect(page.locator('.club-members-page[data-idle-mark="kept"]')).toHaveCount(1);
    await expect(record.locator('#mm-player-name[data-idle-mark="kept"]')).toHaveCount(1);
    const roster = {
      page: rosterReads('ca_club_members_page'),
      summary: rosterReads('ca_club_members_summary'),
      winLoss: rosterReads('ca_club_members_period_summary'),
      preferences: rosterReads('user_page_preferences'),
    };
    const recordDetail = recordReads('ca_club_member_detail');
    const evidence = JSON.stringify({
      roster,
      recordDetail,
      rosterErrors: {
        responseFailures: probe.responseFailures,
        requestFailureCount: probe.requestFailureCount,
        requestAbortCount: probe.requestAbortCount,
        pageErrorCount: probe.pageErrorCount,
        criticalConsoleFailures: probe.criticalConsoleFailures,
      },
      recordErrors: {
        responseFailures: recordProbe.responseFailures,
        requestFailureCount: recordProbe.requestFailureCount,
        requestAbortCount: recordProbe.requestAbortCount,
        pageErrorCount: recordProbe.pageErrorCount,
        criticalConsoleFailures: recordProbe.criticalConsoleFailures,
      },
    });
    expect(roster.page, evidence).toBeLessThanOrEqual(2);
    expect(roster.summary, evidence).toBeLessThanOrEqual(2);
    expect(roster.winLoss, evidence).toBeLessThanOrEqual(6);
    expect(roster.preferences, evidence).toBe(0);
    expect(recordDetail, evidence).toBeLessThanOrEqual(4);
    expect(probe.responseFailures, evidence).toEqual([]);
    expect(probe.requestFailureCount, evidence).toBe(0);
    expect(probe.requestAbortCount, evidence).toBe(0);
    expect(probe.pageErrorCount, evidence).toBe(0);
    expect(probe.criticalConsoleErrorCount, evidence).toBe(0);
    expect(recordProbe.responseFailures, evidence).toEqual([]);
    expect(recordProbe.requestFailureCount, evidence).toBe(0);
    expect(recordProbe.requestAbortCount, evidence).toBe(0);
    expect(recordProbe.pageErrorCount, evidence).toBe(0);
    expect(recordProbe.criticalConsoleErrorCount, evidence).toBe(0);
    await record.close();
  });

  test('keeps linked Vault Help and section tabs keyboard accessible on phones', async ({
    page,
  }) => {
    const probe = observeMembersPath(page);
    await openMembers(page, probe);
    await page
      .getByRole('list', { name: 'Club Member Directory' })
      .getByRole('listitem')
      .first()
      .getByRole('button', { name: /^Open / })
      .click();
    await expect(page.getByRole('heading', { name: 'Player Record', exact: true })).toBeVisible();
    await page.getByRole('button', { name: /Promo Vault Review/ }).click();
    await expect(page.getByRole('heading', { name: 'Promo Vault', exact: true })).toBeVisible();
    const help = page.getByRole('button', { name: 'How The Promo Vault Works', exact: true });
    const items = page.getByRole('tab', { name: 'Items', exact: true });
    const records = page.getByRole('tab', { name: 'Records', exact: true });
    for (const width of [375, 393]) {
      await page.setViewportSize({ width, height: 812 });
      await items.click();
      await expect(items).toHaveAttribute('tabindex', '0');
      await expect(records).toHaveAttribute('tabindex', '-1');
      await items.press('ArrowRight');
      await expect(records).toBeFocused();
      await expect(records).toHaveAttribute('aria-selected', 'true');
      const panelId = await records.getAttribute('aria-controls');
      expect(panelId).toBeTruthy();
      await expect(page.getByRole('tabpanel', { name: 'Records', exact: true })).toHaveAttribute(
        'id',
        panelId!
      );
      await records.press('Home');
      await expect(items).toBeFocused();
      await items.press('End');
      await expect(records).toBeFocused();
      await records.press('ArrowLeft');
      await expect(items).toBeFocused();
      await help.click();
      const dialog = page.getByRole('dialog', { name: 'How The Promo Vault Works', exact: true });
      const close = dialog.getByRole('button', { name: 'Got It', exact: true });
      await expect(close).toBeFocused();
      await expectContainedControls(page, '.pv-dialog', '.pv-dialog button');
      await expect
        .poll(
          () =>
            close.evaluate((button) => {
              const rect = button.getBoundingClientRect();
              // Sample the face, retaining all four straight edges; rounded corners are void.
              const points = [
                [rect.width / 2, 2],
                [2, rect.height / 2],
                [rect.width / 2, rect.height / 2],
                [rect.width - 2, rect.height / 2],
                [rect.width / 2, rect.height - 2],
                [rect.width / 4, rect.height / 4],
                [(rect.width * 3) / 4, rect.height / 4],
                [rect.width / 4, (rect.height * 3) / 4],
                [(rect.width * 3) / 4, (rect.height * 3) / 4],
              ];
              return points.every(
                ([x, y]) =>
                  document.elementFromPoint(rect.left + x, rect.top + y)?.closest('button') ===
                  button
              );
            }),
          { message: 'The footer must not cover any part of the Vault Help action.' }
        )
        .toBe(true);
      await close.press('Tab');
      await expect(close).toBeFocused();
      await close.press('Shift+Tab');
      await expect(close).toBeFocused();
      await close.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(help).toBeFocused();
      const buy = page.getByRole('button', { name: 'Buy More Time Bank', exact: true });
      await buy.click();
      const purchase = page.getByRole('dialog', { name: 'Buy Time Bank', exact: true });
      await expect(purchase.getByRole('spinbutton', { name: 'Quantity To Buy' })).toBeFocused();
      const cancel = purchase.getByRole('button', { name: 'Cancel', exact: true });
      await expect
        .poll(
          () =>
            cancel.evaluate((button) => {
              const rect = button.getBoundingClientRect();
              // Sample the face, retaining all four straight edges; rounded corners are void.
              const points = [
                [rect.width / 2, 2],
                [2, rect.height / 2],
                [rect.width / 2, rect.height / 2],
                [rect.width - 2, rect.height / 2],
                [rect.width / 2, rect.height - 2],
                [rect.width / 4, rect.height / 4],
                [(rect.width * 3) / 4, rect.height / 4],
                [rect.width / 4, (rect.height * 3) / 4],
                [(rect.width * 3) / 4, (rect.height * 3) / 4],
              ];
              return points.every(
                ([x, y]) =>
                  document.elementFromPoint(rect.left + x, rect.top + y)?.closest('button') ===
                  button
              );
            }),
          { message: 'The footer must not cover any part of the Vault Cancel action.' }
        )
        .toBe(true);
      await cancel.click();
      await expect(purchase).toHaveCount(0);
      await expect(buy).toBeFocused();
      await help.click();
      await close.click();
      await expect(dialog).toHaveCount(0);
      await expect(help).toBeFocused();
    }
    expect(probe.pageErrorCount).toBe(0);
    expect(probe.criticalConsoleErrorCount).toBe(0);
  });
});

// Only the new account/device lifecycle is qualified here; the existing roster
// layout, pagination and return-position journeys retain their own evidence.
test('account roster preferences survive logout and a cache-empty second device', async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(240_000);
  if (!baseURL) throw new Error('A deployed base URL is required');
  const {
    createTemporaryCustomizationAccount,
    cleanupTemporaryCustomizationAccount,
    requireCustomizationCertificationEnvironment,
    withCauses,
  } = await import('./support/temporaryCustomizationAccount');
  const {
    openFreshPreferenceDevice,
    logoutAndOpenFreshPreferenceDevice,
    acknowledgePreferenceWelcome,
  } = await import('./support/accountPreferenceSession');
  const { ensureAcceptedTerms } = await import('./support/ensureAcceptedTerms');
  const { ensurePlayableProfile } = await import('./support/ensurePlayableProfile');
  const { prepareProductionE2EStaffMembership } =
    await import('../../scripts/ci/production-e2e-account.mjs');
  const { writeFile, unlink } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const environment = requireCustomizationCertificationEnvironment();
  const account = await createTemporaryCustomizationAccount(
    environment,
    'postdeploy-roster-lifecycle',
    0
  );
  const scratch = process.env.RUNNER_TEMP || process.env.TMPDIR;
  if (!scratch) {
    await cleanupTemporaryCustomizationAccount(environment, account);
    throw new Error('Owned scratch directory is required');
  }
  const record = join(scratch, `roster-preference-${account.id}.json`);
  let writer: Awaited<ReturnType<typeof openFreshPreferenceDevice>> | undefined;
  let reader: Awaited<ReturnType<typeof openFreshPreferenceDevice>> | undefined;
  const failures: unknown[] = [];
  try {
    await writeFile(
      record,
      JSON.stringify({ id: account.id, email: account.email, password: account.password }),
      { mode: 0o600 }
    );
    const clubId = process.env.E2E_CLUB_ID || 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
    await prepareProductionE2EStaffMembership({
      environment: {
        ...process.env,
        SUPABASE_URL: environment.supabaseUrl,
        SUPABASE_SERVICE_ROLE_KEY: environment.serviceRoleKey,
        VITE_SUPABASE_ANON_KEY: environment.publishableKey,
        E2E_TEST_ACCOUNT_FILE: record,
        E2E_CLUB_ID: clubId,
      },
    });
    writer = await openFreshPreferenceDevice(browser, baseURL, account);
    await writer.page.goto('settings', { waitUntil: 'domcontentloaded' });
    await ensureAcceptedTerms(writer.page);
    await ensurePlayableProfile(writer.page);
    await acknowledgePreferenceWelcome(writer.page);
    const route = `clubs/${clubId}/members`;
    await writer.page.goto(route, { waitUntil: 'domcontentloaded' });

    await writer.page
      .getByRole('combobox', { name: 'Sort Players', exact: true })
      .selectOption('name');
    await writer.page
      .getByRole('combobox', { name: 'Filter Players', exact: true })
      .selectOption('online');
    await writer.page
      .getByRole('searchbox', { name: 'Search Club Members', exact: true })
      .fill('Preference Proof');
    const preferenceKey = `roster:workspace:${clubId}`;
    await expect
      .poll(async () => {
        const row = await account.client
          .from('user_page_preferences')
          .select('value')
          .eq('user_id', account.id)
          .eq('preference_key', preferenceKey)
          .maybeSingle();
        if (row.error) throw row.error;
        return row.data?.value;
      })
      .toMatchObject({ search: 'Preference Proof', filter: 'online', sort: 'name' });
    reader = await logoutAndOpenFreshPreferenceDevice(writer.page, baseURL, account);
    await reader.page.goto(route, { waitUntil: 'domcontentloaded' });
    await acknowledgePreferenceWelcome(reader.page);

    await expect(
      reader.page.getByRole('combobox', { name: 'Filter Players', exact: true })
    ).toHaveValue('online', { timeout: 45_000 });
    const restoredSearch = reader.page.getByRole('searchbox', {
      name: 'Search Club Members',
      exact: true,
    });
    const restoredSort = reader.page.getByRole('combobox', { name: 'Sort Players', exact: true });
    await expect(restoredSearch).toHaveValue('Preference Proof');
    // A name search deliberately presents relevance; the account keeps its chosen sort.
    await expect(restoredSort).toHaveValue('search');
    await expect(restoredSort).toBeDisabled();
    const saved = await reader.client
      .from('user_page_preferences')
      .select('value')
      .eq('user_id', account.id)
      .eq('preference_key', preferenceKey)
      .maybeSingle();
    expect(saved.error).toBeNull();
    expect(saved.data?.value).toMatchObject({
      search: 'Preference Proof',
      filter: 'online',
      sort: 'name',
    });
    await restoredSearch.fill('');
    await expect(restoredSort).toBeEnabled();
    await expect(restoredSort).toHaveValue('name');
    await restoredSearch.fill('Preference Proof');
    await expect(restoredSort).toHaveValue('search');
    await expect(restoredSort).toBeDisabled();
    const restoredReader = reader;
    await expect
      .poll(async () => {
        const row = await restoredReader.client
          .from('user_page_preferences')
          .select('value')
          .eq('user_id', account.id)
          .eq('preference_key', preferenceKey)
          .maybeSingle();
        if (row.error) throw row.error;
        return row.data?.value;
      })
      .toMatchObject({ search: 'Preference Proof', filter: 'online', sort: 'name' });
    await testInfo.attach('roster-account-fresh-device-proof.json', {
      body: Buffer.from(
        JSON.stringify({
          ownerId: account.id,
          preferenceKey,
          workspace: saved.data?.value,
          activeSearchSortOverride: { displayedSort: 'search', disabled: true },
          retainedSortAfterClearingSearch: 'name',
          restoredSearchAfterProof: 'Preference Proof',
          authOnlyContext: true,
          logout: 'real-ui',
        })
      ),
      contentType: 'application/json',
    });
  } catch (error) {
    failures.push(error);
  } finally {
    const closed = await Promise.allSettled([reader?.context.close(), writer?.context.close()]);
    for (const result of closed) if (result.status === 'rejected') failures.push(result.reason);
    try {
      await cleanupTemporaryCustomizationAccount(environment, account);
      await testInfo.attach('roster-account-cleanup-proof.json', {
        body: Buffer.from(JSON.stringify({ ownerId: account.id, cleanupVerified: true })),
        contentType: 'application/json',
      });
    } catch (error) {
      failures.push(error);
    } finally {
      try {
        await unlink(record);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failures.push(error);
      }
    }
  }
  if (failures.length)
    throw new AggregateError(failures, withCauses('Roster Preference Lifecycle Failed', failures));
});
