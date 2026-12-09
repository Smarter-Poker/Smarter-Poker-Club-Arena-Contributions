import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { isDeepStrictEqual } from 'node:util';

// A fresh browser still restores this account's saved tab. This bookmark opens
// the Games report without changing what the account normally opens.
export const CLUB_DATA_PATH = 'clubs/shark-club/data?report=open&dataTab=games';
type ClubDataAccess = 'authorized' | 'restricted';

/* Player Management's tools are its Columns disclosure (2026-12-04). Metric
   Definitions and the export controls moved to the Roster Export page, so the
   old trigger no longer exists on the Players page and this test failed every
   run on a missing element. Columns is offered only to a viewer with the
   club's financial view; for any other viewer the page has no tools to open
   and is observed once, closed. */
function surfaceTools(page: Page, root: string) {
  if (root.includes('players'))
    return page.locator(`${root} summary`).filter({ hasText: /^Columns$/ });
  return page.getByRole('button', {
    name: root.includes('cashier') ? /^Requests, Tickets And Tools/ : /^Close Club Report$/,
  });
}

async function expectToolsOpen(page: Page, root: string, open: boolean) {
  const trigger = surfaceTools(page, root);
  if (root.includes('players')) await expect(trigger.locator('..')).toHaveJSProperty('open', open);
  else await expect(trigger).toHaveAttribute('aria-expanded', String(open));
}

async function closeTools(page: Page, root: string) {
  const trigger = surfaceTools(page, root);
  await expect(trigger).toBeVisible({ timeout: 60_000 });
  const open = root.includes('players')
    ? (await trigger.locator('..').getAttribute('open')) !== null
    : (await trigger.getAttribute('aria-expanded')) === 'true';
  if (open) await trigger.click();
  await expectToolsOpen(page, root, false);
}

interface ObservedPlayerPage {
  rows: Array<{ user_id: string; hands?: number }>;
  next_cursor: Record<string, unknown> | null;
}

/** The live ranking can move between requests. Bind the rendered count to the
 * actual identities returned for this query, including cross-page duplicates. */
export function playerPageUnion(...pages: ObservedPlayerPage[]): string[] {
  const union = new Set<string>();
  for (const page of pages) {
    if (!page || !Array.isArray(page.rows)) throw new Error('Player page has no rows');
    const ids = page.rows.map((row) => row?.user_id);
    if (ids.some((id) => typeof id !== 'string' || !id))
      throw new Error('Player page has an invalid identity');
    if (new Set(ids).size !== ids.length) throw new Error('Player page repeated an identity');
    for (const id of ids) union.add(id);
  }
  return [...union];
}

async function observePlayerPage(
  page: Page,
  sort: 'winners' | 'losers' | 'hands',
  cursor: Record<string, unknown> | null,
  action: () => Promise<unknown>
): Promise<ObservedPlayerPage> {
  // Capture the request before the gesture, so an older response or another
  // sort's background read cannot certify this page.
  const [request] = await Promise.all([
    page.waitForRequest(
      (candidate) => {
        if (
          candidate.method() !== 'POST' ||
          !candidate.url().includes('/rest/v1/rpc/ca_club_player_page')
        )
          return false;
        const body = candidate.postDataJSON();
        return body?.p_sort === sort && isDeepStrictEqual(body.p_cursor, cursor);
      },
      { timeout: 60_000 }
    ),
    action(),
  ]);
  const response = await request.response();
  expect(response, 'the requested player page did not return').not.toBeNull();
  expect(response!.ok(), 'the requested player page was refused').toBe(true);
  const result = (await response!.json()) as ObservedPlayerPage;
  playerPageUnion(result); // Validate identities before using them as an oracle.
  return result;
}

/** The count a "Load More Players - N Of M" label prints, or null. */
export function loadMorePlayerCount(label: string | null): number | null {
  const match = /-\s*([\d,]+)\s+Of\b/i.exec(label || '');
  return match ? Number(match[1].replace(/,/g, '')) : null;
}

/** A partial player window exposes the continuation count. On the last page,
 * confirm the advertised final position can actually be reached in the list. */
async function playerWindow(page: Page): Promise<number> {
  const loadMore = page.getByRole('button', { name: /Load More Players|Loading More Players/i });
  const [label] = await loadMore.allTextContents();
  if (label !== undefined) return loadMorePlayerCount(label) ?? 0;
  const list = page.getByRole('list', { name: 'Players' });
  return list.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    const last = element.querySelector('[role="listitem"]:last-of-type');
    const position = Number(last?.getAttribute('aria-posinset'));
    return position === Number(last?.getAttribute('aria-setsize')) ? position : 0;
  });
}

async function advanceGameWindow(page: Page) {
  const report = page.getByRole('region', { name: 'Club Report', exact: true });
  const count = report.getByText(/Loaded [\d,]+ Of [\d,]+ Games/i);
  const counts = async () => {
    const match = /Loaded ([\d,]+) Of ([\d,]+) Games/i.exec((await count.textContent()) || '');
    if (!match) throw new Error('Game ledger did not report its loaded and filtered totals');
    return {
      loaded: Number(match[1].replace(/,/g, '')),
      total: Number(match[2].replace(/,/g, '')),
    };
  };
  const loadMore = report.getByRole('button', { name: /Load More Games/i });
  const before = await counts();
  expect(before.loaded).toBeGreaterThan(0);
  expect(before.loaded).toBeLessThanOrEqual(before.total);
  if (before.loaded < before.total) {
    await expect(loadMore).toBeEnabled({ timeout: 60_000 });
    await loadMore.click();
    await expect
      .poll(async () => (await counts()).loaded, { timeout: 60_000 })
      .toBeGreaterThan(before.loaded);
  }
  const after = await counts();
  if (after.loaded === after.total) await expect(loadMore).toHaveCount(0);
  else
    await expect(loadMore).toContainText(
      `- ${after.loaded.toLocaleString()} Of ${after.total.toLocaleString()}`
    );
  return { count, expanded: after.loaded > before.loaded ? after.loaded : 0 };
}

/** Load More from a restored window continues from that window's own cursor,
 * which this test did not observe, so bind to the sort and a non-null cursor. */
async function observeContinuation(
  page: Page,
  sort: 'winners' | 'losers' | 'hands',
  action: () => Promise<unknown>
): Promise<ObservedPlayerPage> {
  const [request] = await Promise.all([
    page.waitForRequest(
      (candidate) => {
        if (
          candidate.method() !== 'POST' ||
          !candidate.url().includes('/rest/v1/rpc/ca_club_player_page')
        )
          return false;
        const body = candidate.postDataJSON();
        return body?.p_sort === sort && body.p_cursor !== null && body.p_cursor !== undefined;
      },
      { timeout: 60_000 }
    ),
    action(),
  ]);
  const response = await request.response();
  expect(response, 'the requested player page did not return').not.toBeNull();
  expect(response!.ok(), 'the requested player page was refused').toBe(true);
  const result = (await response!.json()) as ObservedPlayerPage;
  playerPageUnion(result);
  return result;
}

async function openClubData(page: Page, testInfo: TestInfo): Promise<ClubDataAccess> {
  const configuredBase = String(testInfo.project.use.baseURL || 'http://localhost:5173/');
  const base = new URL(configuredBase);
  test.skip(
    ['localhost', '127.0.0.1'].includes(base.hostname) &&
      (!process.env.SP_EMAIL || !process.env.SP_PASS),
    'local Hub authentication is not configured'
  );

  await page.goto(new URL(CLUB_DATA_PATH, configuredBase).toString());
  await page.waitForLoadState('domcontentloaded');
  const gate = page.getByRole('heading', { name: /This Tool Is Restricted/i });
  const workspace = page.getByRole('heading', { name: 'Club Data', exact: true });
  await expect
    .poll(
      async () =>
        page.url().includes('/auth') || (await workspace.count()) > 0 || (await gate.count()) > 0,
      { timeout: 60_000 }
    )
    .toBe(true);
  test.skip(page.url().includes('/auth'), 'authenticated Club Data session is not configured');

  if ((await gate.count()) > 0) {
    await expect(gate).toBeVisible();
    await expect(
      page.getByText(/Current Club Role Does Not Include Finance Access/i)
    ).toBeVisible();
    return 'restricted';
  }

  await expect(workspace).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('[data-page="club-data"]')).toBeVisible();
  const report = page.getByRole('region', { name: 'Club Report', exact: true });
  await expect(report).toBeVisible();
  await expect(report.getByRole('heading', { name: 'Report Status', exact: true })).toBeVisible();
  await expect(report.getByRole('tab', { name: 'Games', exact: true })).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(
    report.getByRole('list', { name: 'Games', exact: true }).getByRole('listitem').first()
  ).toBeVisible({ timeout: 60_000 });
  return 'authorized';
}

async function requireAuthorizedClubData(page: Page, testInfo: TestInfo): Promise<void> {
  const access = await openClubData(page, testInfo);
  test.skip(
    access === 'restricted',
    'the dedicated production account is a normal member without club-finance access'
  );
}

async function expectDataFits(page: Page, width: number, textScale: number) {
  const geometry = await page.locator('[data-page="club-data"]').evaluate((root) => {
    const documentRoot = document.documentElement;
    const pageExcess = documentRoot.scrollWidth - documentRoot.clientWidth;
    const reportExcess = root.scrollWidth - root.clientWidth;
    const right = root.getBoundingClientRect().right;
    const spills =
      Math.max(pageExcess, reportExcess) > 1
        ? Array.from(root.querySelectorAll('*'), (element) => ({
            tag: element.tagName,
            classes: Array.from(element.classList).join('.'),
            rightExcess: Math.round(element.getBoundingClientRect().right - right),
          }))
            .filter((element) => element.rightExcess > 1)
            .sort((a, b) => b.rightExcess - a.rightExcess)
            .slice(0, 8)
        : [];
    return { pageExcess, reportExcess, spills };
  });
  expect(
    Math.max(geometry.pageExcess, geometry.reportExcess),
    `Club Data at ${width}px and ${textScale}% text ${JSON.stringify(geometry)}`
  ).toBeLessThanOrEqual(1);
}

test.describe('Club Data production experience', () => {
  // Each check opens its own authenticated page; run in order while reporting each outcome.
  test.describe.configure({ mode: 'default', timeout: 120_000 });

  test('renders the exact role-scoped Club Data decision', async ({ page }, testInfo) => {
    const access = await openClubData(page, testInfo);
    if (access === 'restricted') {
      await expect(page.locator('[data-page="club-data"]')).toHaveCount(0);
      return;
    }
    await expect(page.getByRole('heading', { name: 'Data Integrity' })).toBeVisible();
  });

  test('reflows without horizontal loss from desktop through 320px and 200% text', async ({
    page,
  }, testInfo) => {
    await requireAuthorizedClubData(page, testInfo);
    await expect(page.getByRole('heading', { name: 'Data Integrity' })).toBeVisible();
    await expect(page.getByText('12 / 12')).toBeVisible({ timeout: 60_000 });
    for (const viewport of [
      { width: 1280, height: 900 },
      { width: 768, height: 1024 },
      { width: 393, height: 852 },
      { width: 390, height: 844 },
      { width: 320, height: 568 },
    ]) {
      await page.setViewportSize(viewport);
      await expectDataFits(page, viewport.width, 100);
    }

    await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%'));
    await page.setViewportSize({ width: 320, height: 568 });
    await expectDataFits(page, 320, 200);
    await expect(page.getByRole('button', { name: /Refresh Club Ledger/i })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Games' })).toBeVisible();
  });

  test('keeps every visible control touch-safe and every text input iOS-safe', async ({
    page,
  }, testInfo) => {
    await requireAuthorizedClubData(page, testInfo);
    await page.setViewportSize({ width: 390, height: 844 });
    const shortTargets = await page
      .locator('[data-page="club-data"] button:visible')
      .evaluateAll((buttons) =>
        buttons
          .map((button) => {
            const rect = button.getBoundingClientRect();
            const target = getComputedStyle(button, '::after');
            const targetWidth = Number.parseFloat(target.width);
            const targetHeight = Number.parseFloat(target.height);
            return {
              label: button.getAttribute('aria-label') || (button.textContent || '').trim(),
              width: Math.max(rect.width, Number.isFinite(targetWidth) ? targetWidth : 0),
              height: Math.max(rect.height, Number.isFinite(targetHeight) ? targetHeight : 0),
            };
          })
          .filter((button) => button.width < 44 || button.height < 44)
      );
    expect(shortTargets).toEqual([]);

    const undersizedInputs = await page
      .locator('[data-page="club-data"] input:visible, [data-page="club-data"] select:visible')
      .evaluateAll((controls) =>
        controls
          .map((control) => ({
            label: control.getAttribute('aria-label') || control.getAttribute('placeholder') || '',
            fontSize: Number.parseFloat(getComputedStyle(control).fontSize),
          }))
          .filter((control) => control.fontSize < 16)
      );
    expect(undersizedInputs).toEqual([]);
  });

  test('supports the complete arrow-key tab flow with visible focus', async ({
    page,
  }, testInfo) => {
    await requireAuthorizedClubData(page, testInfo);
    const games = page.getByRole('tab', { name: 'Games' });
    const players = page.getByRole('tab', { name: 'Players' });
    await games.focus();
    await page.keyboard.press('ArrowRight');
    await expect(players).toBeFocused();
    await expect(players).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowLeft');
    await expect(games).toBeFocused();
    await expect(games).toHaveAttribute('aria-selected', 'true');
  });

  test('operates sorting, pagination, players, and a verified manual refresh', async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    await requireAuthorizedClubData(page, testInfo);
    const gamesList = page
      .getByRole('region', { name: 'Club Report', exact: true })
      .getByRole('list', { name: 'Games' });
    await expect(gamesList.getByRole('listitem').first()).toBeVisible();

    const highestFee = page.getByRole('button', { name: 'Highest Fee' });
    await highestFee.click();
    await expect(highestFee).toHaveAttribute('aria-pressed', 'true');
    await expect(gamesList.getByRole('listitem').first()).toBeVisible({ timeout: 60_000 });
    // The preceding rows remain visible while the ranked ledger is being
    // replaced. Visibility alone therefore does not mean the new sort is
    // ready, and clicking its disabled continuation can consume this test's
    // entire timeout without identifying the failed read.
    await expect(gamesList).toHaveAttribute('aria-busy', 'false', { timeout: 60_000 });

    await advanceGameWindow(page);

    // Keep a bounded, identity-free receipt if player pagination stalls. The
    // failure screenshot alone cannot distinguish a refused/slow request from
    // a successful page that the UI later discarded.
    const playerPageReceipts: Array<Record<string, unknown>> = [];
    const notePlayerPage = (receipt: Record<string, unknown>) => {
      playerPageReceipts.push({ at: new Date().toISOString(), ...receipt });
      if (playerPageReceipts.length > 25) playerPageReceipts.shift();
    };
    page.on('request', (request) => {
      if (request.method() !== 'POST' || !request.url().includes('/rest/v1/rpc/ca_club_player_'))
        return;
      try {
        const payload = request.postDataJSON();
        notePlayerPage({
          phase: 'requested',
          rpc: new URL(request.url()).pathname.split('/').pop(),
          sort: payload?.p_sort,
          continuation: Boolean(payload?.p_cursor),
          limit: payload?.p_limit,
        });
      } catch {
        notePlayerPage({ phase: 'requested', unreadableRequest: true });
      }
    });
    page.on('response', async (response) => {
      if (
        response.request().method() !== 'POST' ||
        !response.url().includes('/rest/v1/rpc/ca_club_player_')
      )
        return;
      try {
        const request = response.request().postDataJSON();
        const payload = await response.json();
        notePlayerPage({
          phase: 'response',
          rpc: new URL(response.url()).pathname.split('/').pop(),
          status: response.status(),
          sort: request?.p_sort,
          continuation: Boolean(request?.p_cursor),
          limit: request?.p_limit,
          rows: Array.isArray(payload?.rows) ? payload.rows.length : null,
          uniqueRows: Array.isArray(payload?.rows)
            ? new Set(payload.rows.map((row: { user_id?: string }) => row.user_id)).size
            : null,
          hasMore: payload?.has_more,
          hasCursor: Boolean(payload?.next_cursor),
          playerCount: payload?.player_count,
          errorCode: payload?.code,
        });
      } catch {
        notePlayerPage({ status: response.status(), unreadableResponse: true });
      }
    });
    page.on('requestfailed', (request) => {
      if (request.url().includes('/rest/v1/rpc/ca_club_player_')) {
        notePlayerPage({
          rpc: new URL(request.url()).pathname.split('/').pop(),
          transportFailure: request.failure()?.errorText || 'unknown',
        });
      }
    });
    const playersList = page.getByRole('list', { name: 'Players' });
    try {
      await page.getByRole('tab', { name: 'Players' }).click();
      await expect(playersList.getByRole('listitem').first()).toBeVisible({ timeout: 60_000 });
    } catch (error) {
      await testInfo.attach('player-first-load-receipts', {
        body: JSON.stringify({ receipts: playerPageReceipts }, null, 2),
        contentType: 'application/json',
      });
      throw error;
    }
    const biggestLosers = page.getByRole('button', { name: 'Biggest losers' });
    let firstLosers = await observePlayerPage(page, 'losers', null, () => biggestLosers.click());
    await expect(biggestLosers).toHaveAttribute('aria-pressed', 'true');
    await expect(playersList.getByRole('listitem').first()).toBeVisible({ timeout: 60_000 });
    await expect(playersList).toHaveAttribute('aria-busy', 'false');
    const loadMorePlayers = page.getByRole('button', { name: /Load More Players/i });
    let expandedPlayerCount = 0;
    if (firstLosers.next_cursor) {
      await expect(loadMorePlayers).toContainText(
        `- ${firstLosers.rows.length.toLocaleString()} Of`
      );
      expect(firstLosers.next_cursor, 'the first page has no continuation identity').not.toBeNull();
      const before = (await loadMorePlayers.textContent()) || '';
      try {
        const continuation = await observePlayerPage(page, 'losers', firstLosers.next_cursor, () =>
          loadMorePlayers.click()
        );
        expandedPlayerCount = playerPageUnion(firstLosers, continuation).length;
        expect(expandedPlayerCount, 'the continuation added no new player').toBeGreaterThan(
          firstLosers.rows.length
        );
        await expect.poll(() => playerWindow(page), { timeout: 60_000 }).toBe(expandedPlayerCount);
      } catch (error) {
        await testInfo.attach('player-pagination-receipts', {
          body: JSON.stringify({ before, receipts: playerPageReceipts }, null, 2),
          contentType: 'application/json',
        });
        throw error;
      }
    } else {
      await expect(loadMorePlayers).toHaveCount(0);
      await expect.poll(() => playerWindow(page)).toBe(firstLosers.rows.length);
    }

    if (expandedPlayerCount) {
      const biggestWinners = page.getByRole('button', { name: 'Biggest winners' });
      const winners = await observePlayerPage(page, 'winners', null, () => biggestWinners.click());
      await expect(biggestWinners).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(() => playerWindow(page)).toBeGreaterThanOrEqual(winners.rows.length);
      firstLosers = await observePlayerPage(page, 'losers', null, () => biggestLosers.click());
      await expect(biggestLosers).toHaveAttribute('aria-pressed', 'true');
      await expect(playersList).toHaveAttribute('aria-busy', 'false', { timeout: 60_000 });
      await expect.poll(() => playerWindow(page)).toBeGreaterThanOrEqual(firstLosers.rows.length);
      const returnedLosers = await playerWindow(page);
      if (returnedLosers === firstLosers.rows.length && firstLosers.next_cursor) {
        const continuation = await observePlayerPage(page, 'losers', firstLosers.next_cursor, () =>
          loadMorePlayers.click()
        );
        expandedPlayerCount = playerPageUnion(firstLosers, continuation).length;
        expect(expandedPlayerCount).toBeGreaterThan(firstLosers.rows.length);
        await expect.poll(() => playerWindow(page), { timeout: 60_000 }).toBe(expandedPlayerCount);
      } else if (await loadMorePlayers.isVisible()) {
        // The restored window continues from its own cursor and must grow.
        const continuation = await observeContinuation(page, 'losers', () =>
          loadMorePlayers.click()
        );
        expect(continuation.rows.length, 'the continuation returned no player').toBeGreaterThan(0);
        await expect
          .poll(() => playerWindow(page), { timeout: 60_000 })
          .toBeGreaterThan(returnedLosers);
        expandedPlayerCount = await playerWindow(page);
      } else {
        expandedPlayerCount = returnedLosers;
      }
    }

    const refresh = page.getByRole('button', { name: /Refresh Club Ledger/i });
    await refresh.click();
    await expect(refresh).toBeEnabled({ timeout: 60_000 });
    await expect(page.getByRole('heading', { name: 'Data Integrity' })).toBeVisible();
    await expect(playersList.getByRole('listitem').first()).toBeVisible();
    if (expandedPlayerCount) {
      // refreshAll calls loadPlayers(true); preserveExpandedClubDataRows keeps
      // this exact expanded window while re-reading the first page and totals.
      // Unlike switching sorts above, refresh must not reset its cardinality.
      await expect.poll(() => playerWindow(page)).toBe(expandedPlayerCount);
    }

    // The live union projection belongs to the union-root game scope while
    // this route is scoped to the member club. The hands reader must bridge
    // those scopes, and the virtual list must expose rows beyond its first
    // mounted window rather than collapsing its measured spacer in flexbox.
    const mostHands = page.getByRole('button', { name: 'Most Hands' });
    const handsPage = await observePlayerPage(page, 'hands', null, () => mostHands.click());
    expect(
      handsPage.rows.some((row) => Number.isSafeInteger(row.hands) && Number(row.hands) > 0),
      'the club-scoped player projection returned no recorded hands'
    ).toBe(true);
    await expect(mostHands).toHaveAttribute('aria-pressed', 'true');
    await expect(playersList.getByRole('listitem').first()).toBeVisible({ timeout: 60_000 });

    const mountedStart = await playersList
      .getByRole('listitem')
      .evaluateAll((rows) =>
        Math.max(...rows.map((row) => Number(row.getAttribute('aria-posinset') || 0)))
      );
    // A full server page must be windowed. A short field can fit completely
    // in the first render; both layouts must still expose the last position.
    if (handsPage.next_cursor) expect(mountedStart).toBeLessThan(handsPage.rows.length);
    await playersList.evaluate((list) => {
      list.scrollTop = list.scrollHeight;
      list.dispatchEvent(new Event('scroll'));
    });
    await expect
      .poll(
        () =>
          playersList
            .getByRole('listitem')
            .evaluateAll((rows) =>
              Math.max(...rows.map((row) => Number(row.getAttribute('aria-posinset') || 0)))
            ),
        { timeout: 60_000 }
      )
      .toBeGreaterThanOrEqual(handsPage.rows.length);
  });

  test('keeps verified rows through the 60-second recovery heartbeat', async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    await requireAuthorizedClubData(page, testInfo);
    const gamesList = page
      .getByRole('region', { name: 'Club Report', exact: true })
      .getByRole('list', { name: 'Games' });
    const firstRow = gamesList.getByRole('listitem').first();
    await expect(firstRow).toBeVisible();
    const identity = (await firstRow.textContent()) || '';
    const { count, expanded } = await advanceGameWindow(page);

    await page.waitForTimeout(65_000);

    await expect(page.getByText(/Could Not Load Club Data\./i)).toHaveCount(0);
    await expect(gamesList.getByRole('listitem').first()).toContainText(identity.slice(0, 12));
    await expect(count).toBeVisible();
    if (expanded) await expect(count).toContainText(`Loaded ${expanded.toLocaleString()} Of`);
  });

  test('passes axe and remains operable in forced colors with reduced motion', async ({
    page,
  }, testInfo) => {
    await requireAuthorizedClubData(page, testInfo);
    const normal = await new AxeBuilder({ page }).include('[data-page="club-data"]').analyze();
    expect(
      normal.violations.filter((violation) =>
        ['serious', 'critical'].includes(violation.impact || '')
      )
    ).toEqual([]);

    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    await expect(page.getByRole('button', { name: /Refresh Club Ledger/i })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Games' })).toBeVisible();
  });
});

// Read-only acceptance for the repaired page-channel admission/recovery owner.
// Financial action and report contracts already have their own certificates.
test('keeps Cashier, Players and Club Data realtime connected with tools open and closed at both viewport sizes', async ({
  page,
}, testInfo) => {
  test.setTimeout(6 * (60_000 + 80_000 + 70_000) + 60_000);
  const base = String(testInfo.project.use.baseURL);
  const surfaces = [
    {
      path: 'cashier',
      root: '[data-cashier-mode]',
      prefixes: ['realtime:cashier-member-authority:'],
    },
    {
      path: 'members',
      root: '[data-players-mode]',
      prefixes: [
        'realtime:club-members-sync-',
        'realtime:club-roster-wallet:',
        'realtime:club-members-audit-',
      ],
    },
    {
      // The report owns invoice and member feeds. Tables and tournaments use
      // MasterBus invalidations and the 60-second RPC recovery read.
      path: 'data?report=open',
      root: '[data-club-data-mode]',
      prefixes: ['realtime:club-data-invoices-', 'realtime:club-data-members-'],
    },
  ];
  for (const width of [375, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const surface of surfaces) {
      const joins = new Map<string, string>();
      const filters = new Map<string, Array<Record<string, unknown>>>();
      const acknowledged = new Set<string>();
      const interruptions: string[] = [];
      let observing = false;
      const matches = (topic: string) =>
        surface.prefixes.some((prefix) => topic.startsWith(prefix));
      const onSocket = (socket: import('@playwright/test').WebSocket) => {
        const decode = (payload: string | Buffer) => {
          const value = JSON.parse(String(payload));
          return Array.isArray(value)
            ? { ref: value[1], topic: value[2], event: value[3], payload: value[4] }
            : value;
        };
        const topics = new Set<string>();
        socket.on('framesent', (frame) => {
          try {
            const message = decode(frame.payload);
            if (!matches(String(message.topic))) return;
            if (message.event === 'phx_leave') {
              acknowledged.delete(message.topic);
              if (observing) interruptions.push(message.topic + ': binding retired');
              return;
            }
            if (message.event !== 'phx_join') return;
            if (observing) interruptions.push(message.topic + ': join restarted');
            topics.add(message.topic);
            joins.set(message.topic, String(message.ref));
            filters.set(message.topic, message.payload?.config?.postgres_changes ?? []);
            acknowledged.delete(message.topic);
          } catch {
            /* Non-JSON frames cannot acknowledge a join. */
          }
        });
        socket.on('framereceived', (frame) => {
          try {
            const message = decode(frame.payload);
            if (!matches(String(message.topic))) return;
            if (message.event === 'phx_reply' && joins.get(message.topic) === String(message.ref)) {
              const expected = filters.get(message.topic) ?? [];
              const received = message.payload?.response?.postgres_changes;
              const bindingsMatch = expected.every(
                (filter) =>
                  Array.isArray(received) &&
                  received.some((binding) =>
                    Object.entries(filter).every(([key, value]) => binding[key] === value)
                  )
              );
              if (message.payload?.status === 'ok' && bindingsMatch)
                acknowledged.add(message.topic);
              else if (observing)
                interruptions.push(message.topic + ': join refused or bindings mismatched');
            }
            if (message.event === 'phx_error' || message.event === 'phx_close') {
              acknowledged.delete(message.topic);
              if (observing) interruptions.push(message.topic + ': ' + message.event);
            }
          } catch {
            /* Non-JSON frames cannot acknowledge a join. */
          }
        });
        socket.on('close', () => {
          for (const topic of topics) acknowledged.delete(topic);
          if (observing && topics.size) interruptions.push('socket closed');
        });
      };
      page.on('websocket', onSocket);
      try {
        await page.goto(new URL('clubs/shark-club/' + surface.path, base).toString());
        const isReport = surface.root === '[data-club-data-mode]';
        let hasTools = true;
        if (surface.root.includes('players')) {
          // The capabilities arrive with the first verified page read.
          await expect(page.locator('[aria-label="Club Member Directory"]')).toHaveAttribute(
            'aria-busy',
            'false',
            { timeout: 60_000 }
          );
          hasTools = (await surfaceTools(page, surface.root).count()) > 0;
        }
        if (!isReport && hasTools) await closeTools(page, surface.root);
        await expect(page.locator(surface.root)).toHaveAttribute(
          surface.root.slice(1, -1),
          'simple',
          { timeout: 60_000 }
        );
        const unacknowledgedPrefixes = () =>
          surface.prefixes.filter(
            (prefix) => ![...acknowledged].some((topic) => topic.startsWith(prefix))
          );
        await expect
          .poll(unacknowledgedPrefixes, {
            timeout: 80_000,
            message: surface.path + ' requires actual join acknowledgments',
          })
          .toEqual([]);
        observing = true;
        const observeMode = async (mode: string) => {
          if (hasTools) await expectToolsOpen(page, surface.root, mode === 'tools-open');
          else await expect(surfaceTools(page, surface.root)).toHaveCount(0);
          const start = Date.now();
          // 35 seconds in each state spans multiple native SDK heartbeats and
          // the existing 60-second report refresh while the tools are opened.
          await page.waitForTimeout(35_000);
          expect(unacknowledgedPrefixes(), surface.path + ' lost an acknowledged feed').toEqual([]);
          expect(interruptions, surface.path + ' interrupted during observation').toEqual([]);
          const geometry = await page.evaluate(() => ({
            width: document.documentElement.clientWidth,
            scroll: document.documentElement.scrollWidth,
          }));
          expect(geometry.scroll).toBe(geometry.width);
          await testInfo.attach(surface.path + '-' + width + '-' + mode + '-realtime', {
            body: JSON.stringify({
              width,
              mode,
              observedMs: Date.now() - start,
              acknowledgedTopics: [...acknowledged],
              interruptions,
              geometry,
            }),
            contentType: 'application/json',
          });
        };
        if (isReport) {
          await observeMode('tools-open');
          observing = false;
          await page.getByRole('button', { name: 'Close Club Report' }).click();
          await expect(page.getByRole('region', { name: 'Club Report', exact: true })).toHaveCount(
            0
          );
          await expect(page.getByRole('heading', { name: 'Club Totals' })).toBeVisible();
          await page.goBack();
          await expect(
            page.getByRole('region', { name: 'Club Report', exact: true })
          ).toBeVisible();
          await expect.poll(unacknowledgedPrefixes, { timeout: 80_000 }).toEqual([]);
          observing = true;
        } else {
          await observeMode('tools-closed');
          if (hasTools) await surfaceTools(page, surface.root).click();
        }
        if (hasTools) await observeMode('tools-open');
      } finally {
        observing = false;
        page.off('websocket', onSocket);
      }
    }
  }
});
