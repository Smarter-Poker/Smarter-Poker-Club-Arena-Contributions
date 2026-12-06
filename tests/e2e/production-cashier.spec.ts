import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type TestInfo } from '@playwright/test';
import { isEngineHealthUnavailableDiagnostic } from './support/engineCutoverConsole';
import { BUY_IN_LADDER } from '../../src/utils/buyIn';
import { exactChipFigure } from '../../src/utils/cashierAmount';
import {
  batchVerdictFor,
  fundingCoverage,
  printedFundingFigure,
} from './support/cashierFundingVerdict';
import {
  attachCashierScreenshot,
  expectCashierAxeClean,
  cashierRosterWalletValue,
  expectCashierWalletBalance,
} from './support/cashierProductionCertification';

const DEFAULT_E2E_CLUB_ID = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
const CASHIER_ROLES = ['Owner', 'Co Owner', 'Admin', 'Super Agent', 'Agent', 'Sub Agent'] as const;
// The batch preview's status line is owed by the wallet that FUNDS the action:
// Send Out spends the agent wallet, Send Ticket the caller's own chips. The
// maintained read-only identity holds neither (it is never funded), so the
// verdict is read from the figure the dialog prints, never assumed. Both
// directions still fail: an empty validation status over a short wallet, or
// "Insufficient" over a covering one. See support/cashierFundingVerdict.ts.
async function expectBatchVerdictFromFunding(
  dialog: Locator,
  fundingLabel: 'From Your Agent Wallet' | 'From Your Player Wallet',
  total: number,
  testInfo: TestInfo,
  name: string
): Promise<void> {
  // The funding wallet prints as its own painted row (CashierWalletRow): a
  // region named by its label, holding the figure in its value element. Read
  // the figure from that element. The dialog's innerText is not a source: the
  // painted label is text-transform: uppercase and sits flush against the
  // figure, so a label-then-figure match on innerText finds nothing and every
  // run reported an empty figure (Post-Deploy E2E, 2026-10-15).
  const fundingRow = dialog.getByRole('region', { name: fundingLabel, exact: true });
  await expect(fundingRow).toBeVisible();
  const figure = printedFundingFigure(await fundingRow.locator('strong').allTextContents());
  const coverage = fundingCoverage(figure, total);
  const verdict = batchVerdictFor(coverage);
  await testInfo.attach(`${name}-funding-verdict.json`, {
    body: JSON.stringify(
      { fundingLabel, printedFigure: figure, total, coverage, verdict },
      null,
      2
    ),
    contentType: 'application/json',
  });
  expect(
    verdict,
    `${name}: the printed ${fundingLabel} figure "${figure}" cannot decide whether it covers ${total}`
  ).not.toBeNull();
  // The validation owner exists even when covered funds owe no error text.
  const status = dialog.locator('#cashier-amount-validation');
  await expect(status).toHaveCount(1);
  await expect(status).toHaveAttribute('role', 'status');
  await expect(status).toHaveText(verdict as string);
  if (coverage === 'covers') {
    await expect(dialog.getByRole('button', { name: 'Confirm', exact: true })).toBeEnabled();
  }
}

// `.all()` snapshots nth() locators over a LIVE `:checked` filter: unchecking
// the first shifts the rest down, so the second snapshot (nth(1)) never
// resolves and the test burns its whole 150s budget waiting for it. Uncheck the
// first match until none remain, and require each uncheck to land.
async function uncheckEveryRecipient(surface: Locator): Promise<void> {
  const checked = surface.locator('input[type="checkbox"][aria-label^="Include "]:checked');
  for (let remaining = await checked.count(); remaining > 0; remaining = await checked.count()) {
    await checked.first().uncheck();
    await expect(checked).toHaveCount(remaining - 1);
  }
}

test.describe('Production Cashier Certification', () => {
  test.describe.configure({ timeout: 90_000 });

  test.skip(
    !process.env.SP_EMAIL || !process.env.SP_PASS,
    'Dedicated production credentials are required for the authenticated cashier canary.'
  );

  test('serves the redesigned Trade surface and opens its first visible tab', async ({
    page,
  }, testInfo) => {
    // Existing route/hydration (up to 90s), plus the new readonly accounting
    // response (30s) and rendered/a11y proof need a 150s complete flow budget.
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 393, height: 852 });
    const clubId = process.env.E2E_CLUB_ID || DEFAULT_E2E_CLUB_ID;
    const consoleErrors: Array<{ text: string; url: string }> = [];
    page.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push({ text: message.text(), url: message.location().url });
      }
    });

    await page.goto(`clubs/${clubId}/cashier`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
    await expect(page).not.toHaveURL(/\/auth(?:\/|\?|$)/, { timeout: 30_000 });
    await expect(page.locator('[data-cashier-surface="trade"]')).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('[data-cashier-mode="simple"]')).toBeVisible();
    await expect(
      page.locator('.arena-workspace-mast').getByRole('heading', { name: 'Cashier' })
    ).toBeVisible();
    await expect(page.getByRole('region', { name: 'Wallet Balances', exact: true })).toBeVisible();
    await expect(page.getByRole('tablist', { name: 'Cashier Actions' })).not.toBeVisible();
    await expect(page.getByRole('button', { name: 'Claim Back', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send Ticket', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send Out', exact: true })).toBeVisible();
    await expect(page.locator('a[aria-label^="Manage "]').first()).toBeVisible({ timeout: 30_000 });
    for (const width of [375, 393]) {
      await page.setViewportSize({ width, height: 852 });
      const geometry = await page.evaluate(() => ({
        width: document.documentElement.clientWidth,
        scroll: document.documentElement.scrollWidth,
        actions: Array.from(document.querySelectorAll('[data-cashier-mode="simple"] button'))
          .filter((button) =>
            ['Claim Back', 'Send Ticket', 'Send Out'].includes(button.textContent?.trim() || '')
          )
          .map((button) => {
            const rect = button.getBoundingClientRect();
            return { height: rect.height, top: rect.top, bottom: rect.bottom };
          }),
      }));
      expect(geometry.scroll).toBe(geometry.width);
      expect(geometry.actions).toHaveLength(3);
      for (const action of geometry.actions) {
        expect(action.height).toBeGreaterThanOrEqual(44);
        expect(action.top).toBeGreaterThanOrEqual(0);
        expect(action.bottom).toBeLessThanOrEqual(852);
      }
      await attachCashierScreenshot(page, testInfo, `simple-cashier-${width}`);
    }
    await page
      .getByRole('button', { name: /^Requests, Tickets And Tools(?: \([\d,]+\))?$/ })
      .click();
    // 2026-10-17: the "Wallet Command" title and its paragraph are gone; the
    // desk is still named for assistive technology, and the "?" explains it.
    await expect(page.getByRole('region', { name: 'Club Cashier' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Page Help', exact: true })).toBeVisible();

    const tablist = page.getByRole('tablist', { name: 'Cashier Actions' });
    await expect(tablist).toBeVisible();
    const tabs = tablist.getByRole('tab');
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
    if ((await tabs.count()) > 1) {
      await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'false');
    }

    const reconciliation = page.locator('[data-cashier-recovery="true"]');
    await expect(reconciliation).toBeVisible();
    await expect(
      reconciliation.getByRole('heading', { name: 'Reconciliation Console', exact: true })
    ).toBeVisible();
    await expect(reconciliation.getByText('Online', { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    // WAIT FOR HYDRATION, DO NOT ASSERT AGAINST IT.
    //
    // The button is disabled while `loading || isHydrating || !clubUuid`, so
    // this assertion is really "the console finished loading". Every other
    // wait in this spec is given 30-60s because it is talking to real
    // production; this one inherited Playwright's 5s default, and 5s is not a
    // hydration budget - it is a race against a live network.
    //
    // It lost that race at 02:05, 02:18 and 03:03 UTC and won it at 14:48,
    // with no code change in between. That pattern is not a product bug, it is
    // a cold overnight path being slower than a warm afternoon one, and a spec
    // that reports it as a failure teaches everyone to ignore the cashier
    // canary. The assertion is unchanged - the console must end up usable -
    // only the patience is.
    await expect(reconciliation.getByRole('button', { name: 'Reconcile Now' })).toBeEnabled({
      timeout: 30_000,
    });
    // The synchronization message belongs to the hero's live status region;
    // the reconciliation console exposes the same successful state as its
    // verified timestamp. Scoping this assertion to the console looked for a
    // node that cannot exist and made a healthy production cashier fail its
    // canary after hydration completed.
    const cashierStatus = page.getByRole('region', { name: 'Club Cashier' }).getByRole('status');
    // A first roster page is usable before the remaining pages have been
    // verified. Both witnesses must agree within the existing hydration budget;
    // a continuation warning or refused read must still fail certification.
    await expect
      .poll(
        async () => ({
          status: (await cashierStatus.allTextContents()).join(''),
          unverified: await reconciliation.getByText('Not Yet Refreshed', { exact: true }).count(),
        }),
        { timeout: 30_000 }
      )
      .toEqual({ status: 'Balances Synchronized', unverified: 0 });
    // Prove the actual new request and its rendered verdict, not a refresh-only
    // timestamp. The action reads a snapshot; never click a money control.
    const accountingResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith('/rpc/fn_cashier_conservation_report'),
      { timeout: 30_000 }
    );
    await reconciliation.getByRole('button', { name: 'Reconcile Now' }).click();
    const response = await accountingResponse;
    expect(response.status()).toBe(200);
    const requestedClub = response.request().postDataJSON().p_club_id;
    expect(requestedClub).toBe(clubId);
    const accounting = await response.json();
    expect(accounting.schema_version).toBe(1);
    expect(accounting.club_id).toBe(requestedClub);
    expect(accounting.scope).toBe('bank_and_player_baselines');
    expect(Number.isFinite(Date.parse(accounting.as_of))).toBe(true);
    expect(accounting.players.positions).toBe(
      accounting.players.checked + accounting.players.missing
    );
    const verdict =
      accounting.bank.status === 'attention' || accounting.players.status === 'attention'
        ? 'Discrepancies Found'
        : accounting.bank.status === 'incomplete' || accounting.players.status === 'incomplete'
          ? 'Coverage Incomplete'
          : 'Covered Balances Match';
    const report = page.getByRole('region', { name: 'Accounting Report' });
    await expect(report.getByRole('status')).toHaveText(verdict, { timeout: 15_000 });
    await expect(report.getByText(/Inventory Is Unverified/)).toBeVisible();
    await expect(
      report.getByText('This Report Does Not Move Chips Or Repair Balances.', { exact: false })
    ).toBeVisible();
    await testInfo.attach('cashier-accounting-snapshot.json', {
      body: JSON.stringify(accounting, null, 2),
      contentType: 'application/json',
    });
    // Role resolution can rebuild the visible tab set. The default must still
    // be the first available action after authoritative hydration completes.
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
    if ((await tabs.count()) > 1) {
      await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'false');
    }

    await expect(page.locator('text=Something went wrong')).toHaveCount(0);
    const engineHealthDiagnostics = consoleErrors.filter(isEngineHealthUnavailableDiagnostic);
    await testInfo.attach('cashier-engine-health-diagnostics.json', {
      body: JSON.stringify(engineHealthDiagnostics, null, 2),
      contentType: 'application/json',
    });
    const cashierCritical = consoleErrors.filter(
      (message) =>
        !isEngineHealthUnavailableDiagnostic(message) &&
        !message.text.includes('[cashier-telemetry]') &&
        !message.text.includes('favicon') &&
        !message.url.includes('favicon')
    );
    expect(
      cashierCritical,
      cashierCritical.map((entry) => `${entry.url}: ${entry.text}`).join('\n')
    ).toEqual([]);

    const surface = page.locator('[data-cashier-surface="trade"]');
    const currentBalances = page.getByLabel('Current Cashier Balances').locator('strong');
    await expectCashierWalletBalance(currentBalances.nth(0), 'Club Chips');
    await expectCashierWalletBalance(currentBalances.nth(1), 'Agent Wallet');
    // The sort control also says Player Wallet; only roster balance rows own figures.
    const rosterWalletLabels = surface
      .locator('[class*="rosterBalanceLine"]')
      .getByText('Player Wallet', { exact: true });
    const rosterWalletCount = await rosterWalletLabels.count();
    expect(rosterWalletCount, 'Trade Cashier must expose player wallet balances').toBeGreaterThan(
      0
    );
    for (let index = 0; index < rosterWalletCount; index++) {
      await expectCashierWalletBalance(
        cashierRosterWalletValue(rosterWalletLabels.nth(index)),
        `Trade Player Wallet ${index + 1}`
      );
    }
    const aggregates = surface.locator('[class*="stripValue"]');
    await expectCashierWalletBalance(aggregates.nth(1), 'Downline Holdings');
    await expectCashierAxeClean(page, testInfo, '[data-cashier-surface="trade"]', 'trade-cashier');
    await attachCashierScreenshot(page, testInfo, 'trade-cashier');
    await expect(surface.locator('[data-cashier-layout="directory"]')).toHaveCount(1);
    await expect(surface.locator('.sc')).toHaveCount(0);
    const rosterSearch = page.getByRole('searchbox', { name: /^Search \d+ Members?$/ });
    await expect(rosterSearch).toBeVisible();
    await rosterSearch.fill('cashier-no-member-9284176');
    await expect(page.getByText('No Members Match That Search.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Clear Search', exact: true }).click();
    await expect(rosterSearch).toHaveValue('');
    await expect(rosterSearch).toBeFocused();
    await expect(page.getByText('No Members Match That Search.', { exact: true })).toHaveCount(0);
    const roleFilter = page.getByRole('combobox', { name: 'Filter Roster By Role' });
    await roleFilter.selectOption('player');
    await expect(roleFilter).toHaveValue('player');
    // Dan 2026-10-15: one tap anywhere on a row checks it; Send Out opens the
    // dialog on the selection.
    const nativeSelect = surface.getByRole('checkbox', { name: /^Include / }).first();
    await expect(nativeSelect).toBeVisible();
    await nativeSelect.click();
    await expect(nativeSelect).toBeChecked();
    const sendOutAction = surface.getByRole('button', { name: 'Send Out', exact: true });
    await sendOutAction.click();
    const transferDialog = page.getByRole('dialog', { name: 'Send Out', exact: true });
    const singleAmount = transferDialog.getByRole('textbox', { name: 'Amount', exact: true });
    await expect(singleAmount).toHaveAttribute('inputmode', 'decimal');
    await singleAmount.fill('100000');
    await expect(singleAmount).toHaveValue('100,000');
    await singleAmount.fill('10.005');
    await expect(singleAmount).toHaveAttribute('aria-invalid', 'true');
    await expect(singleAmount).toHaveAccessibleDescription(
      /Enter The Amount As Digits, With Up To Two Decimals/
    );
    await singleAmount.fill('0.20');
    await expect(singleAmount).toHaveAttribute('aria-invalid', 'false');
    const selectedPlayer = transferDialog.getByRole('region', {
      name: 'Selected Player',
      exact: true,
    });
    await expect(selectedPlayer).toBeVisible();
    await expect(selectedPlayer).toContainText('ID');
    const recipientWallet = selectedPlayer.getByRole('combobox', {
      name: /^Recipient Wallet For /,
    });
    await expect(recipientWallet).toHaveValue('player_wallet');
    await expect(recipientWallet.getByRole('option', { selected: true })).toHaveText(
      /^Player Wallet: /
    );
    await expect(
      transferDialog.getByRole('region', { name: 'From Your Agent Wallet' })
    ).toBeVisible();
    const confirm = transferDialog.getByRole('button', { name: 'Confirm', exact: true });
    const close = transferDialog.getByRole('button', { name: 'Close', exact: true });
    await confirm.focus();
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(confirm).toBeFocused();
    await transferDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(sendOutAction).toBeFocused();
    await expect(transferDialog).toHaveCount(0);
    await page.getByRole('button', { name: 'Clear Filters', exact: true }).click();
    await expect(roleFilter).toHaveValue('all');
    await expect(rosterSearch).toBeFocused();
    // Preview only: certify the published individual-amount wiring without
    // spending real chips or issuing tickets against production players.
    const recipients = surface.locator('input[type="checkbox"][aria-label^="Include "]:enabled');
    await uncheckEveryRecipient(surface);
    await expect(recipients.nth(1)).toBeVisible();
    await recipients.nth(0).check();
    await recipients.nth(1).check();
    await surface.getByRole('button', { name: 'Send Out', exact: true }).click();
    await transferDialog.getByRole('textbox', { name: 'Amount', exact: true }).fill('10');
    const individualAmounts = transferDialog.getByRole('textbox', { name: /^Amount For / });
    await expect(individualAmounts).toHaveCount(2);
    await individualAmounts.nth(1).fill('0.20');
    await expect(transferDialog).toContainText('Total: 10.20');
    await expect(transferDialog).toContainText('2 Players ·');
    await expectBatchVerdictFromFunding(
      transferDialog,
      'From Your Agent Wallet',
      10.2,
      testInfo,
      'cashier-batch-send-out'
    );
    await expectCashierAxeClean(page, testInfo, '[role="dialog"]', 'cashier-batch-preview');
    await attachCashierScreenshot(page, testInfo, 'cashier-batch-individual-preview');
    const ticketWrites: string[] = [];
    const observeTicketWrites = (request: import('@playwright/test').Request) => {
      if (
        request.method() !== 'GET' &&
        /\/rest\/v1\/rpc\/(?:fn_issue_tournament_ticket|fn_cashier_batch_transfer)$/.test(
          new URL(request.url()).pathname
        )
      ) {
        ticketWrites.push(new URL(request.url()).pathname);
      }
    };
    page.on('request', observeTicketWrites);
    await transferDialog.getByRole('button', { name: 'Send Ticket', exact: true }).click();
    const ticketDialog = page.getByRole('dialog', { name: 'Send Ticket', exact: true });
    // New tickets carry a reusable entry value. Existing event-bound requests
    // keep their original identity only for exact retry; this fresh preview
    // must offer the current buy-in ladder, including the supported 40 ticket.
    const ticketValue = ticketDialog.getByRole('combobox', { name: 'Ticket Value' });
    await expect(ticketValue).toBeVisible();
    await expect(ticketValue).toBeEnabled();
    const expectedTicketValues = [...new Set<number>([...BUY_IN_LADDER, 40])]
      .sort((left, right) => left - right)
      .map(String);
    expect(
      await ticketValue
        .locator('option')
        .evaluateAll((options) =>
          options.map((option) => (option as HTMLOptionElement).value).filter(Boolean)
        )
    ).toEqual(expectedTicketValues);
    await expect(
      ticketValue.getByRole('option', { name: '40 Ticket', exact: true })
    ).toHaveAttribute('value', '40');
    await ticketValue.selectOption('40');
    await expect(ticketValue).toHaveValue('40');
    await expect(ticketDialog).toContainText('Total: 80');
    await expect(
      ticketDialog.getByRole('region', { name: 'From Your Player Wallet' })
    ).toBeVisible();
    await expect(ticketDialog).toContainText('2 Players ·');
    await expectBatchVerdictFromFunding(
      ticketDialog,
      'From Your Player Wallet',
      80,
      testInfo,
      'cashier-ticket-value-preview'
    );
    await attachCashierScreenshot(page, testInfo, 'cashier-ticket-value-preview');
    await ticketDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(ticketDialog).toBeHidden();
    page.off('request', observeTicketWrites);
    expect(ticketWrites, 'Selecting and cancelling a ticket value must never issue chips').toEqual(
      []
    );
    await uncheckEveryRecipient(surface);
    await page.setViewportSize({ width: 1440, height: 1000 });
    const directoryWidth = await surface
      .locator('[data-cashier-layout="directory"]')
      .evaluate((el) => el.getBoundingClientRect().width);
    expect(directoryWidth).toBeGreaterThan(1000);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    ).toBe(true);
    await attachCashierScreenshot(page, testInfo, 'trade-cashier-desktop');
    await page.setViewportSize({ width: 393, height: 852 });

    await page.getByRole('button', { name: /Open Another Club Cashier/ }).click();
    await expect(page.getByRole('listbox', { name: 'Club Cashiers' })).toBeVisible();
    await expectCashierAxeClean(page, testInfo, '#cashier-club-picker', 'trade-wallet-picker');
    await attachCashierScreenshot(page, testInfo, 'trade-wallet-picker');
  });

  test('reads the private club owner’s own claim history and original-funder grant options without a posting', async ({
    page,
  }, testInfo) => {
    const clubId = process.env.E2E_TEMPLATE_CLUB_ID;
    test.skip(
      !clubId && !process.env.E2E_CASHIER_STAFF_ROLE,
      'The dedicated post-deploy template club owner is required.'
    );
    if (!clubId || !/^[0-9a-f-]{36}$/i.test(clubId)) {
      throw new Error(
        'The configured production cashier run must supply its private owner fixture.'
      );
    }
    if (!process.env.SUPABASE_URL)
      throw new Error('The private owner fixture requires its database URL.');
    const api = new URL(process.env.SUPABASE_URL).origin;
    await page.goto(`clubs/${clubId}/cashier`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.getByRole('button', { name: /^Requests, Tickets And Tools/ }).click();
    await expect(page.getByLabel('Current Cashier Balances').locator('strong').last()).toHaveText(
      'Owner',
      { timeout: 30_000 }
    );
    const holder = await page.evaluate(() => {
      const auth = JSON.parse(localStorage.getItem('smarter-poker-auth') || 'null');
      return auth?.user?.id || auth?.currentSession?.user?.id || null;
    });
    expect(holder).toMatch(/^[0-9a-f-]{36}$/i);

    // Enter the owner controls with only read requests available to the page.
    // Unknown POSTs and direct table writes are refused before they reach the server.
    const allowedReads = new Set([
      'fn_owner_wallet_claims',
      'fn_owner_promo_principal_options',
      'fn_owner_claim_wallet_search',
      'fn_cashier_recipient_wallet_balances',
      'fn_agent_wallet_reversible',
      'fn_cashier_recovery_receipts',
      'fn_club_money_panel',
      'fn_platform_frozen',
      'fn_club_cashier_members_page_v3',
      'fn_cashier_roster_sort_keys',
    ]);
    const blocked: string[] = [];
    await page.route(`${api}/rest/v1/**`, async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const rpc = path.match(/^\/rest\/v1\/rpc\/([^/]+)$/)?.[1];
      if (
        request.method() === 'OPTIONS' ||
        (!rpc && ['GET', 'HEAD'].includes(request.method())) ||
        (rpc && ['GET', 'HEAD', 'POST'].includes(request.method()) && allowedReads.has(rpc))
      ) {
        await route.continue();
      } else {
        blocked.push(path);
        await route.abort('blockedbyclient');
      }
    });
    const read = async (rpc: string, scope: Record<string, unknown>) => {
      const response = await page.waitForResponse(
        (entry) =>
          entry.url() === `${api}/rest/v1/rpc/${rpc}` && entry.request().method() === 'POST'
      );
      expect(response.status()).toBe(200);
      expect(response.fromServiceWorker()).toBe(false);
      expect(response.request().postDataJSON()).toEqual(scope);
      // The signed-in fixture must call the database as itself; never attach its token.
      const authorization = await response.request().headerValue('authorization');
      const encoded = authorization?.match(/^Bearer [^.]+\.([^.]+)\.[^.]+$/i)?.[1];
      if (!encoded) throw new Error('The owner read did not carry an authenticated session.');
      const identity = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
      expect(identity.sub).toBe(holder);
      expect(identity.role).toBe('authenticated');
      const rows = await response.json();
      expect(Array.isArray(rows)).toBe(true);
      return rows;
    };
    await page.getByRole('button', { name: 'Claim Back', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Claim Back', exact: true });
    const historyRegion = dialog.getByRole('region', { name: 'Owner Wallet Claims' });
    const historyRead = read('fn_owner_wallet_claims', { p_club_id: clubId });
    await historyRegion.getByRole('button', { name: 'Pending And Recent Claims' }).click();
    const claims = await historyRead;
    if (claims.length === 0) {
      await expect(historyRegion.getByText('No Claims Recorded.', { exact: true })).toBeVisible();
    } else {
      await expect(historyRegion.getByText('Reading Claims...')).toHaveCount(0);
      await expect(historyRegion.getByRole('alert')).toHaveCount(0);
      await expect(historyRegion.locator('section')).toHaveCount(claims.length);
    }

    await dialog.getByRole('button', { name: 'Claim From My Wallets' }).click();
    await dialog
      .getByRole('combobox', { name: 'Claim From', exact: true })
      .selectOption('player_wallet');
    const region = dialog.getByRole('region', { name: 'Restricted Promo Principal' });
    const optionsRead = read('fn_owner_promo_principal_options', {
      p_club_id: clubId,
      p_member_id: holder,
      p_wallet: 'player_wallet',
      p_union_id: null,
    });
    await region.getByRole('button', { name: 'Return Restricted Promo' }).click();
    const grants = await optionsRead;
    if (grants.length === 0) {
      await expect(
        region.getByText('No Returnable Promo Grants In This Wallet.', { exact: true })
      ).toBeVisible();
      await expect(region.getByRole('button', { name: 'Return To Original Funder' })).toHaveCount(
        0
      );
    } else {
      const grant = grants[0];
      expect(grant).toMatchObject({
        club_id: clubId,
        holder_id: holder,
        source_wallet: 'player_wallet',
      });
      expect(grant.grant_id).toMatch(/^[0-9a-f-]{36}$/i);
      expect(grant.destination_id).toMatch(/^[0-9a-f-]{36}$/i);
      const chooser = region.getByRole('combobox');
      await expect(chooser.getByRole('option')).toHaveCount(grants.length + 1);
      await chooser.selectOption(grant.grant_id);
      await expect(region.getByText(/^Original Funder · /)).toContainText(
        grant.funding_name || grant.destination_id
      );
      await expect(region.getByText(/Available In This Wallet/)).toHaveText(
        `Available In This Wallet ${exactChipFigure(grant.available_amount_text)} · Available To Request ${exactChipFigure(grant.requestable_amount_text)}`
      );
      await expect(region.getByRole('textbox', { name: 'Promo Principal To Return' })).toHaveValue(
        ''
      );
      await expect(
        region.getByRole('button', { name: 'Return To Original Funder' })
      ).toBeDisabled();
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(
      blocked.filter((path) =>
        /(?:claim_back|return_promo_principal|cancel_owner_wallet_claim|record_cashier_operation|transfer|wallet_send)/.test(
          path
        )
      )
    ).toEqual([]);
    await testInfo.attach('private-owner-claim-observation', {
      contentType: 'application/json',
      body: JSON.stringify({
        authority: 'owner',
        source: 'player_wallet',
        readHistory: true,
        grantOptions: grants.length ? 'present' : 'empty',
        submitted: false,
      }),
    });
  });

  test('shows the persistent request note field without submitting a cashout', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 393, height: 852 });
    const writes: string[] = [];
    await page.route(
      /\/rest\/v1\/rpc\/fn_cashout_(?:request|approve|release|escalate)(?:_v2)?$/,
      async (route) => {
        writes.push(route.request().url());
        await route.abort('blockedbyclient');
      }
    );
    const request = page.getByRole('button', { name: 'Request Cash Out', exact: true });
    const expectedStaffRole = process.env.E2E_CASHIER_STAFF_ROLE;
    const inspectClub = async (clubId: string, expectedRole?: string) => {
      await page.goto(`clubs/${clubId}/cashier`, {
        waitUntil: 'domcontentloaded',
        timeout: 60_000,
      });
      await page.getByRole('button', { name: /^Requests, Tickets And Tools/ }).click();
      const access = page.getByLabel('Current Cashier Balances').locator('strong').last();
      await expect(access).toHaveText(
        expectedRole || new RegExp(`^(${[...CASHIER_ROLES, 'Player'].join('|')})$`),
        { timeout: 30_000 }
      );
      const role = (await access.innerText()).trim();
      if (role === 'Admin') {
        await expect(request).toHaveCount(0);
        await expect(
          page
            .getByRole('group', { name: 'Wallet Actions' })
            .getByRole('button', { name: 'Cash-Out', exact: true })
        ).toHaveCount(0);
      }
      return role;
    };

    const staffClub = process.env.E2E_CLUB_ID || DEFAULT_E2E_CLUB_ID;
    if ((await inspectClub(staffClub, expectedStaffRole)) === 'Admin') {
      const templateClub = process.env.E2E_TEMPLATE_CLUB_ID;
      if (!templateClub || templateClub === staffClub) {
        throw new Error(
          'Cashout note verification requires a club where this viewer holds a Player Wallet. The staff club verified Admin access; no separate template club is configured.'
        );
      }
      const role = await inspectClub(templateClub);
      expect(
        role,
        'Cashout note verification requires a Player Wallet. The template club also verified Admin access.'
      ).not.toBe('Admin');
      if (expectedStaffRole)
        expect(role, 'The reserved positive cashout fixture is owned by this viewer.').toBe(
          'Owner'
        );
    }
    await request.click();
    const note = page.getByLabel('Note For Agent (Optional)', { exact: true });
    await expect(note).toBeVisible();
    await expect(note).toHaveAttribute('maxlength', '2000');
    await note.fill('Read-only field verification.\nNo cashout will be submitted.');
    await expect(note).toHaveValue('Read-only field verification.\nNo cashout will be submitted.');
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    ).toBe(true);
    await testInfo.attach('cashout-note-mobile.png', {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png',
    });
    expect(writes).toEqual([]);
  });

  test('keeps the Arena home free of bottom cards on mobile and desktop', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto('.', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await expect(page).not.toHaveURL(/\/auth(?:\/|\?|$)/, { timeout: 30_000 });
    const home = page.getByRole('main', { name: 'Poker Arena Home', exact: true });
    await expect(home).toBeVisible({ timeout: 60_000 });
    const clubCard = home.getByRole('button', { name: /Click To Enter Lobby/ }).first();
    await expect(clubCard).toBeVisible({ timeout: 60_000 });

    for (const viewport of [
      { width: 393, height: 852 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await expect(home.getByRole('navigation', { name: 'Quick Actions' })).toHaveCount(0);
      await expect(home.getByRole('button', { name: 'Open Menu', exact: true })).toBeVisible();
      await expect(clubCard).toBeVisible();
      await attachCashierScreenshot(page, testInfo, `arena-home-clean-${viewport.width}`);
    }
  });

  test('opens the legacy bookmark in the single Cashier and exercises its wallet forms without moving money', async ({
    page,
  }, testInfo) => {
    test.setTimeout(150_000);
    const clubId = process.env.E2E_CLUB_ID || DEFAULT_E2E_CLUB_ID;
    const obsoleteWalletFaces: string[] = [];
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (/\/assets\/club-buttons\/wallets\/(?:desktop|mobile)\/wallet-[^/]+\.webp$/.test(path)) {
        obsoleteWalletFaces.push(path);
      }
    });
    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto(`clubs/${clubId}/cashier-classic`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
    await expect(page).not.toHaveURL(/\/auth(?:\/|\?|$)/, { timeout: 30_000 });
    await expect(page).toHaveURL(/\/cashier(?:[?#]|$)/);
    expect(new URL(page.url()).searchParams.has('walletTools')).toBe(false);
    const console = page.locator('[data-cashier-surface="trade"]');
    await expect(console.getByRole('heading', { name: 'Cashier', exact: true })).toHaveCount(1);
    const actions = console.getByRole('group', { name: 'Wallet Actions' });
    await expect(actions.getByRole('button', { name: 'History', exact: true })).toBeVisible();
    for (const label of ['Send', 'Distribute', 'Wallet Operations']) {
      await expect(console.getByRole('button', { name: label, exact: true })).toHaveCount(0);
    }
    await expect(
      console.getByRole('region', { name: 'Wallet Operations', exact: true })
    ).toHaveCount(0);
    const balances = console
      .getByRole('region', { name: 'My Wallets', exact: true })
      .getByRole('region', { name: 'Wallet Balances', exact: true });
    const agentWallet = balances.getByRole('button', { name: 'Open Agent Wallet', exact: true });
    // The painted console precedes authoritative role and wallet hydration.
    // Inspect the loaded surface, retaining the existing thirty-second bound.
    await expect
      .poll(
        async () => ({
          loading: await console.getByText('Loading Your Cashier', { exact: true }).count(),
          walletVisible: await agentWallet.isVisible(),
          walletVerified: /\d/.test(
            (await agentWallet.locator('.dw__row-value').allTextContents()).join('')
          ),
        }),
        { timeout: 30_000 }
      )
      .toEqual({ loading: 0, walletVisible: true, walletVerified: true });
    const ledger = balances.locator('.cashier-balance-ledger');
    const walletRows = ledger.locator('[data-wallet-key]');
    await expect(walletRows.last()).toHaveAttribute('data-wallet-key', 'diamonds');
    await expect(walletRows.last().locator('.cashier-balance-unit')).toHaveText('Diamonds');
    await expect(agentWallet.locator('.cashier-balance-unit')).toHaveText('Chips');
    await expect(agentWallet).toHaveAccessibleDescription(
      (await agentWallet.locator('.dw__row-value').innerText()) + ' Chips'
    );
    const chipWalletRows = balances.locator(
      '[data-wallet-key]:not([data-wallet-key="diamonds"]):not([data-wallet-key="backup_bbj"])'
    );
    const chipWalletCount = await chipWalletRows.count();
    expect(chipWalletCount, 'Cashier must expose wallet balances').toBeGreaterThan(0);
    for (let index = 0; index < chipWalletCount; index++) {
      const row = chipWalletRows.nth(index);
      const key = await row.getAttribute('data-wallet-key');
      const value = row.locator('.dw__row-value');
      // Treasury data can legitimately be unreadable/not applicable. Primary
      // player, agent, promo and Club Bank wallets must verify, including zero.
      if (
        ['spins_wallet', 'rake_treasury'].includes(key || '') &&
        (await value.innerText()) === '-'
      ) {
        continue;
      }
      await expectCashierWalletBalance(value, `${key} Wallet`);
    }
    await expectCashierWalletBalance(
      balances.locator('[data-wallet-key="diamonds"] .dw__row-value'),
      'Diamond Wallet',
      'diamonds'
    );
    await expect(balances.locator('.dw__row-picture')).toHaveCount(0);
    expect(obsoleteWalletFaces, 'Cashier must not request replaced wallet faces').toEqual([]);
    await expect(balances.getByText('Diamond Wallet', { exact: true })).toBeVisible();
    await expect(balances.locator('.dw__bbj-shell')).toHaveCount(0);

    // Amount entry now belongs to the selected recipient. Exercise the real
    // form at both phone widths and leave the confirmation button untouched.
    const recipient = console.getByRole('checkbox', { name: /^Include / }).first();
    for (const width of [375, 393]) {
      await page.setViewportSize({ width, height: 852 });
      await recipient.check();
      await console.getByRole('button', { name: 'Send Out', exact: true }).click();
      const form = page.getByRole('dialog', { name: 'Send Out', exact: true });
      const field = form.getByRole('textbox', { name: 'Amount', exact: true });
      await expect(field).toHaveAttribute('inputmode', 'decimal');
      await field.fill('100000');
      await expect(field).toHaveValue('100,000');
      await field.fill('10.005');
      await expect(field).toHaveAttribute('aria-invalid', 'true');
      await expect(field).toHaveAccessibleDescription(/Up To Two Decimals/i);
      await field.fill('0.20');
      await expect(field).toHaveAttribute('aria-invalid', 'false');
      const rect = await field.boundingBox();
      expect(rect?.width).toBeGreaterThanOrEqual(44);
      expect(rect?.height).toBeGreaterThanOrEqual(44);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
      ).toBe(true);
      await expectCashierAxeClean(page, testInfo, '[role="dialog"]', `recipient-amount-${width}`);
      await form.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(form).toBeHidden();
    }
    await expectCashierAxeClean(page, testInfo, 'main', 'club-bank-wallets');
    await attachCashierScreenshot(page, testInfo, 'club-bank-wallets');
    // Read only the dedicated canary's identity, never its token or credentials.
    const ownerId = await page.evaluate(() => {
      const session = JSON.parse(localStorage.getItem('smarter-poker-auth') || 'null');
      return session?.user?.id || session?.currentSession?.user?.id || null;
    });
    expect(ownerId).toMatch(/^[0-9a-f-]{36}$/);
    const agentBalanceRead = page.waitForResponse(
      (response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === 'GET' &&
          url.pathname.endsWith('/rest/v1/agents') &&
          url.searchParams.get('club_id') === `eq.${clubId}` &&
          url.searchParams.get('select') ===
            'agent_wallet_balance,promo_wallet_balance,is_prepaid,credit_limit,credit_used' &&
          url.searchParams.get('user_id') === `eq.${ownerId}` &&
          response.status() === 200
        );
      },
      { timeout: 30_000 }
    );
    await agentWallet.click();
    const dialog = page.getByRole('dialog', { name: 'Agent Wallet Cashier' });
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    const agentAnswer = await (await agentBalanceRead).json();
    if (Array.isArray(agentAnswer)) expect(agentAnswer.length).toBeLessThanOrEqual(1);
    const agentRow = Array.isArray(agentAnswer) ? (agentAnswer[0] ?? null) : agentAnswer;
    const bankFigure = dialog.locator('.cbc-bank strong');
    if (agentRow === null) {
      // A successful absent agents row is an unfunded float, never an unread balance.
      await expect(bankFigure).toHaveText('No Agent Float Yet');
    } else {
      expect(typeof agentRow).toBe('object');
      expect(agentRow).toHaveProperty('agent_wallet_balance');
      // The authoritative balance reader coalesces SQL NULL to zero, but never a missing field.
      const rawHeld = agentRow.agent_wallet_balance;
      expect(rawHeld === null || typeof rawHeld === 'number' || typeof rawHeld === 'string').toBe(
        true
      );
      expect(rawHeld).not.toBe('');
      const held = Number(rawHeld);
      expect(Number.isFinite(held)).toBe(true);
      if (Math.abs(held) < 1_000_000) {
        await expect(bankFigure).toHaveText(
          held.toLocaleString('en-US', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })
        );
      } else {
        await expect(bankFigure).toHaveText(/^-?\d+(?:\.\d)?[MB]$/);
      }
    }
    await expectCashierWalletBalance(
      dialog.locator('.cbc-bank > strong'),
      'Agent Wallet Cashier',
      'chips',
      {
        allowAbsentAgentFloat: true,
      }
    );
    await expectCashierAxeClean(page, testInfo, '[role="dialog"]', 'agent-wallet-cashier');
    await attachCashierScreenshot(page, testInfo, 'agent-wallet-cashier');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(agentWallet).toBeFocused();
  });

  test('records the maintained live role matrix constraint without impersonation', async ({
    page,
  }, testInfo) => {
    const clubId = process.env.E2E_CLUB_ID || DEFAULT_E2E_CLUB_ID;
    await page.goto(`clubs/${clubId}/cashier`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await expect(page.locator('[data-cashier-mode="simple"]')).toBeVisible({ timeout: 60_000 });
    await page
      .getByRole('button', { name: /^Requests, Tickets And Tools(?: \([\d,]+\))?$/ })
      .click();
    const access = page.getByLabel('Current Cashier Balances').locator('strong').last();
    await expect(access).toBeVisible({ timeout: 60_000 });
    // The visible metric intentionally reads "Synchronizing" during
    // authoritative hydration. Wait for the settled role instead of sampling
    // that legitimate loading state and misreporting it as invalid access.
    await expect(access).toHaveText(new RegExp(`^(${CASHIER_ROLES.join('|')})$`), {
      timeout: 60_000,
    });
    const observed = (await access.innerText()).trim();
    expect(CASHIER_ROLES).toContain(observed as (typeof CASHIER_ROLES)[number]);
    const missing = CASHIER_ROLES.filter((role) => role !== observed);
    const constraint = {
      expectedRoles: CASHIER_ROLES,
      observedRoles: [observed],
      missingRoles: missing,
      status: missing.length === 0 ? 'complete' : 'environment-constrained',
      reason:
        'The guarded production harness has one maintained read-only identity and does not impersonate or create money-bearing role identities. Source and server-contract role matrices remain separate CI evidence.',
    };
    if (missing.length > 0) {
      testInfo.annotations.push({
        type: 'constraint',
        description: `Live role identities unavailable: ${missing.join(', ')}`,
      });
    }
    await testInfo.attach('cashier-role-matrix-constraint.json', {
      body: JSON.stringify(constraint, null, 2),
      contentType: 'application/json',
    });
  });

  test('refreshes the visible commission summary through its scoped read contract', async ({
    page,
  }) => {
    // A cold route (60s), its read sequence (15s) and the next visible read
    // (30s plus request time) need room inside the complete test budget.
    test.setTimeout(150_000);
    const clubId = process.env.E2E_CLUB_ID || DEFAULT_E2E_CLUB_ID;
    await page.goto(`clubs/${clubId}/agents`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
    await expect(page).not.toHaveURL(/\/auth(?:\/|\?|$)/, { timeout: 30_000 });
    const summaryResponse = () =>
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname.endsWith('/rpc/fn_get_agent_commission_summary'),
        { timeout: 50_000 }
      );
    const initial = summaryResponse();
    await page.getByRole('tab', { name: 'Commissions', exact: true }).click();
    const first = await initial;
    expect(first.status()).toBe(200);
    const request = first.request().postDataJSON();
    expect(request.p_club_id).toBe(clubId);
    expect(request.p_agent_id).toMatch(/^[0-9a-f-]{36}$/i);
    const assertSummary = async (response: typeof first) => {
      expect(response.status()).toBe(200);
      expect(response.request().postDataJSON()).toEqual(request);
      const summary = await response.json();
      for (const key of ['total_earned', 'this_week', 'this_month', 'pending_payout']) {
        expect(['number', 'string']).toContain(typeof summary[key]);
        expect(String(summary[key]).trim()).not.toBe('');
        expect(Number.isFinite(Number(summary[key]))).toBe(true);
      }
      return summary;
    };
    await assertSummary(first);
    // The maintained production fixture is a reserved zero-balance staff
    // membership. Only read its own commission; never create an agent, grant
    // float, click a payout/send control or impersonate a real club member.
    const next = summaryResponse();
    const dashboard = page.locator('.agent-commission');
    await expect(
      dashboard.getByRole('region', { name: 'Automatic Weekly Settlement' })
    ).toBeVisible({ timeout: 30_000 });
    const refreshed = await assertSummary(await next);
    await expect(dashboard.locator('.summary-card.total .value')).toHaveText(
      Number(refreshed.total_earned).toLocaleString(),
      { timeout: 15_000 }
    );
  });
  test('reads Transaction History through the installed feed and scopes, with real receipts', async ({
    page,
  }, testInfo) => {
    // Cold route, scoped reads, one older page, search, receipts and four renders.
    test.setTimeout(360_000);
    await page.setViewportSize({ width: 393, height: 852 });
    const clubId = process.env.E2E_CLUB_ID || DEFAULT_E2E_CLUB_ID;
    const read = (name: string, scope?: string) =>
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname.endsWith(`/rpc/${name}`) &&
          (!scope || response.request().postDataJSON()?.p_scope === scope),
        { timeout: 50_000 }
      );
    await page.goto(`clubs/${clubId}/cashier`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await expect(page.locator('[data-cashier-mode="simple"]')).toBeVisible({ timeout: 60_000 });
    const firstFeed = read('fn_cashier_history_feed');
    const firstSummary = read('fn_cashier_history_summary');
    await page.getByRole('button', { name: 'Transaction History', exact: true }).click();
    // The simple entry hides its tab strip but still names the history panel.
    const panel = page.getByRole('tabpanel', { name: 'Transaction History', exact: true });
    await expect(panel).toBeVisible();
    const feed = await firstFeed;
    expect(feed.status()).toBe(200);
    const request = feed.request().postDataJSON();
    expect(request).toMatchObject({
      p_club_id: clubId,
      p_limit: 51,
      p_before_at: null,
      p_before_id: null,
    });
    expect(request).not.toHaveProperty('p_offset');
    const today = panel.getByRole('button', { name: 'Today', exact: true });
    await expect(today).toBeHidden();
    await panel.locator('summary', { hasText: /^Search And Filter History$/ }).click();
    await expect(today).toHaveAttribute('aria-pressed', 'true');
    await expect(
      panel.getByRole('button', { name: 'Chip Movements', exact: true })
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(
      panel.getByRole('button', { name: 'All Transactions', exact: true })
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(panel.getByRole('button', { name: 'Managed', exact: true })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Games', exact: true })).toHaveCount(0);
    expect(request.p_from).toEqual(expect.any(String));
    await attachCashierScreenshot(page, testInfo, 'transaction-history-today-default-393');

    const rows = await feed.json();
    expect(Array.isArray(rows)).toBe(true);
    expect(
      rows.some((row: { transaction_type: string }) =>
        [
          'buyin',
          'cashout',
          'tournament_buyin',
          'tournament_rebuy',
          'tournament_addon',
          'tournament_ticket_redeem',
        ].includes(row.transaction_type)
      )
    ).toBe(false);
    const summary = await firstSummary;
    expect(summary.status()).toBe(200);
    expect(summary.request().postDataJSON()).toMatchObject({
      p_club_id: clubId,
      p_scope: request.p_scope,
    });
    const totals = await summary.json();
    expect(['club', 'wallet', 'group']).toContain(totals.mode);
    const fields =
      totals.mode === 'club'
        ? ['entries', 'volume', 'cashouts_paid']
        : ['incoming', 'outgoing', 'net'];
    for (const field of fields) {
      expect(['number', 'string']).toContain(typeof totals[field]);
      expect(String(totals[field]).trim()).not.toBe('');
      expect(Number.isFinite(Number(totals[field]))).toBe(true);
    }
    await expect(panel).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 });
    // A working history read is required here. A retryable error is useful UX,
    // but does not certify the installed history API as working.
    await expect(panel.getByRole('alert')).toHaveCount(0);
    if (rows.length > 50) {
      const nextPage = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname.endsWith('/rpc/fn_cashier_history_feed') &&
          response.request().postDataJSON()?.p_before_id != null,
        { timeout: 30_000 }
      );
      await panel.getByRole('button', { name: 'Load 50 Older Entries', exact: true }).click();
      const older = await nextPage;
      expect(older.status()).toBe(200);
      expect(older.request().postDataJSON()).toMatchObject({
        p_before_at: rows[49].created_at,
        p_before_id: rows[49].id,
        p_scope: request.p_scope,
      });
      expect((await older.json()).length).toBeGreaterThan(0);
      await expect
        .poll(() => panel.getByRole('button', { name: /^Open Receipt For/ }).count())
        .toBeGreaterThan(50);
    }
    if (rows.length) {
      const visible = panel.getByRole('button', { name: /^Open Receipt For/ });
      await expect(visible.first()).toBeVisible();
      await visible.first().click();
      const receipt = page.getByRole('dialog', { name: 'Transaction Receipt' });
      await expect(receipt).toBeVisible();
      await expect(receipt.getByText('Recorded In Ledger', { exact: true })).toBeVisible();
      await expect(receipt.getByText(/^[0-9a-f-]{36}$/i)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(receipt).toBeHidden();
    } else {
      await expect(
        panel.getByText('No Transactions Match These Filters.', { exact: true })
      ).toBeVisible();
    }
    const allClub = panel.getByRole('button', { name: 'Club Transactions', exact: true });
    let approvedReceiptChecked = false;
    if (await allClub.count()) {
      expect(request.p_scope).toBe('club');
      await expect(allClub).toHaveAttribute('aria-pressed', 'true');
      expect(totals.mode).toBe('club');
      await expect(panel.getByLabel('Club Totals For These Filters')).toBeVisible();
      await expect(panel.getByLabel('Club Totals For These Filters')).not.toContainText('--');
      const historyRange = read('fn_cashier_history_feed', 'club');
      await panel.getByRole('button', { name: '30 Days', exact: true }).click();
      expect((await historyRange).status()).toBe(200);
      const cashouts = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname.endsWith('/rpc/fn_cashier_history_feed') &&
          response.request().postDataJSON()?.p_kind === 'cashout',
        { timeout: 30_000 }
      );
      await panel.getByRole('button', { name: 'Cash-Outs', exact: true }).click();
      const cashoutResponse = await cashouts;
      expect(cashoutResponse.status()).toBe(200);
      const cashoutRows = await cashoutResponse.json();
      const approvedIndex = cashoutRows
        .slice(0, 50)
        .findIndex(
          (row: { transaction_type: string }) => row.transaction_type === 'cashout_approved'
        );
      expect(approvedIndex).toBeGreaterThanOrEqual(0);
      const approved = cashoutRows[approvedIndex];
      // This maintained club already holds audited approvals. Their absence is
      // a missing proof, never a reason to manufacture a cash-out to test it.
      expect(approved).toBeTruthy();
      expect(approved.to_user_id).toMatch(/^[0-9a-f-]{36}$/i);
      expect(approved.to_name).toBeTruthy();
      expect(approved.invoice_number).toMatch(/^CA-/);
      // The compact row prints the wallet route, while the receipt retains its kind.
      // Select the exact visible feed position and verify its ledger id below.
      await expect(panel).toHaveAttribute('aria-busy', 'false');
      await panel
        .getByRole('button', { name: /^Open Receipt For/ })
        .nth(approvedIndex)
        .click();
      const accepted = page.getByRole('dialog', { name: 'Transaction Receipt' });
      await expect(accepted).toBeVisible();
      await expect(accepted.getByText(approved.id, { exact: true })).toBeVisible();
      await expect(accepted.getByText(approved.invoice_number, { exact: true })).toBeVisible();
      await expect(accepted).toContainText(approved.to_name);
      await expect(accepted).toContainText('Agent Wallet');
      await attachCashierScreenshot(page, testInfo, 'cash-out-actual-accepter-and-invoice');
      await page.keyboard.press('Escape');
      await expect(accepted).toBeHidden();
      approvedReceiptChecked = true;
      // Use an existing ledger name: Enter must return its real entries, not
      // just pass an empty-search fixture. This never creates a transaction.
      const nameSearch = panel.getByRole('searchbox', { name: 'Search Transaction History' });
      const byName = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname.endsWith('/rpc/fn_cashier_history_feed') &&
          response.request().postDataJSON()?.p_scope === 'club' &&
          response.request().postDataJSON()?.p_search === approved.to_name &&
          response.request().postDataJSON()?.p_from === null &&
          response.request().postDataJSON()?.p_kind === 'all',
        { timeout: 30_000 }
      );
      await nameSearch.fill(approved.to_name);
      await nameSearch.press('Enter');
      const matching = await byName;
      expect(matching.status()).toBe(200);
      const matchedRows = await matching.json();
      expect(matchedRows.length).toBeGreaterThan(0);
      expect(
        matchedRows.some(
          (row: { from_name: string; to_name: string }) =>
            row.from_name === approved.to_name || row.to_name === approved.to_name
        )
      ).toBe(true);
      await expect(panel.getByRole('button', { name: /^Open Receipt For/ }).first()).toBeVisible();
      await attachCashierScreenshot(page, testInfo, 'transaction-history-enter-real-player');
      const clearName = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname.endsWith('/rpc/fn_cashier_history_feed') &&
          response.request().postDataJSON()?.p_search === null,
        { timeout: 30_000 }
      );
      await nameSearch.fill('');
      expect((await clearName).status()).toBe(200);
      const ownFeed = read('fn_cashier_history_feed', 'mine');
      const ownSummary = read('fn_cashier_history_summary', 'mine');
      await panel.getByRole('button', { name: 'My Transactions', exact: true }).click();
      expect((await ownFeed).status()).toBe(200);
      const own = await ownSummary;
      expect(own.status()).toBe(200);
      expect((await own.json()).mode).toBe('wallet');
      await expect(panel.getByLabel('My Wallet Totals For These Filters')).toBeVisible();
      await expect(panel.getByLabel('My Wallet Totals For These Filters')).not.toContainText('--');
    } else {
      expect(request.p_scope).toBe('mine');
      expect(totals.mode).toBe('wallet');
      await expect(panel.getByLabel('My Wallet Totals For These Filters')).not.toContainText('--');
    }
    const searchText = '__cashier_readonly_history_probe__';
    const searched = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith('/rpc/fn_cashier_history_feed') &&
        response.request().postDataJSON()?.p_search === searchText &&
        response.request().postDataJSON()?.p_from === null &&
        response.request().postDataJSON()?.p_kind === 'all',
      { timeout: 30_000 }
    );
    const historySearch = panel.getByRole('searchbox', { name: 'Search Transaction History' });
    await historySearch.fill(searchText);
    await historySearch.press('Enter');
    const searchResponse = await searched;
    await expect(panel.getByRole('button', { name: 'All Dates', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(
      panel.getByRole('button', { name: 'All Transactions', exact: true })
    ).toHaveAttribute('aria-pressed', 'true');
    expect(searchResponse.request().postDataJSON()).toMatchObject({
      p_person: null,
      p_kind: 'all',
      p_from: null,
    });
    expect(searchResponse.status()).toBe(200);
    expect(await searchResponse.json()).toEqual([]);
    await expect(
      panel.getByText('Nothing Matches That Name Or Invoice Number.', { exact: true })
    ).toBeVisible();
    const restored = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith('/rpc/fn_cashier_history_feed') &&
        response.request().postDataJSON()?.p_search === null,
      { timeout: 30_000 }
    );
    await panel.getByRole('searchbox', { name: 'Search Transaction History' }).fill('');
    expect((await restored).status()).toBe(200);
    await expect(panel).toHaveAttribute('aria-busy', 'false');
    // Read-only handoff through the real export control, using the reserved
    // identity's own book. No money is sent and no real member is impersonated.
    const exportResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith('/rpc/fn_cashier_history_feed') &&
        response.request().postDataJSON()?.p_limit === 251,
      { timeout: 30_000 }
    );
    const downloaded = page.waitForEvent('download');
    const statementTools = panel.locator('details').filter({ hasText: 'Statement Tools' });
    await expect(
      panel.getByRole('button', { name: 'Download These Transactions', exact: true })
    ).toBeHidden();
    await statementTools.locator('summary').click();
    await panel.getByRole('button', { name: 'Download These Transactions', exact: true }).click();
    const exportFeed = await exportResponse;
    expect(exportFeed.status()).toBe(200);
    expect(exportFeed.request().postDataJSON()).toMatchObject({
      p_club_id: clubId,
      p_scope: 'mine',
      p_search: null,
      p_before_at: null,
      p_before_id: null,
    });
    const download = await downloaded;
    expect(await download.failure()).toBeNull();
    expect(download.suggestedFilename()).toMatch(/^transaction-history-mine-.*\.csv$/);
    const downloadedPath = await download.path();
    expect(downloadedPath).toBeTruthy();
    const csv = await readFile(downloadedPath!, 'utf8');
    expect(csv.replace(/^\uFEFF/, '').split(/\r?\n/)[0]).toBe(
      'Date,Type,Direction,From,To,Chips,Route,Detail,Invoice,Cash-Out Status,Entry'
    );
    await testInfo.attach('cashier-own-history-export.csv', {
      path: downloadedPath!,
      contentType: 'text/csv',
    });
    for (const width of [375, 393, 768, 1440]) {
      await page.setViewportSize({ width, height: 852 });
      await expect(panel).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
        )
      ).toBe(true);
      await attachCashierScreenshot(page, testInfo, `transaction-history-${width}`);
    }
    await testInfo.attach('cashier-history-installed-contract.json', {
      body: JSON.stringify(
        {
          scope: request.p_scope,
          summaryMode: totals.mode,
          rowsRead: rows.length,
          feedStatus: feed.status(),
          summaryStatus: summary.status(),
          searchStatus: searchResponse.status(),
          approvedReceiptChecked,
          roleCoverage:
            'Maintained read-only identity only; other roles qualified separately on PostgreSQL 17',
        },
        null,
        2
      ),
      contentType: 'application/json',
    });
  });
  test('prints the existing agent credit agreement beneath member wallets without moving chips', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    // The owner supplied this member's Wallets surface (Rooster). The verifier
    // keeps its dedicated viewer identity and reads the existing agreement;
    // it never assigns a line, draws credit, or impersonates this member.
    const memberId = process.env.E2E_CREDIT_MEMBER_ID || 'e5abee6e-abe2-4400-9005-b5c81577155d';
    const clubId = process.env.E2E_CLUB_ID || DEFAULT_E2E_CLUB_ID;
    const creditProjection = 'club_id,user_id,role,is_prepaid,credit_limit';
    const creditRead = page.waitForResponse(
      (response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === 'GET' &&
          url.pathname.endsWith('/rest/v1/agents') &&
          url.searchParams.get('club_id') === `eq.${clubId}` &&
          url.searchParams.get('user_id') === `eq.${memberId}` &&
          url.searchParams.get('status') === 'eq.active' &&
          url.searchParams.get('select') === creditProjection
        );
      },
      { timeout: 60_000 }
    );
    await page.goto(`clubs/${clubId}/members/${memberId}`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
    const response = await creditRead;
    expect(response.status()).toBe(200);
    const body = await response.json();
    if (Array.isArray(body)) expect(body).toHaveLength(1);
    const agreement = Array.isArray(body) ? body[0] : body;
    expect(agreement).not.toBeNull();
    expect(agreement.club_id).toBe(clubId);
    expect(agreement.user_id).toBe(memberId);
    expect(typeof agreement.is_prepaid).toBe('boolean');
    expect(agreement.credit_limit).not.toBeNull();
    expect(Number.isFinite(Number(agreement.credit_limit))).toBe(true);
    expect(Number(agreement.credit_limit)).toBeGreaterThanOrEqual(0);
    // The current read intentionally excludes borrowed/available capacity.
    expect(agreement).not.toHaveProperty('credit_used');
    const wallets = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Wallets', exact: true }) });
    await expect(wallets).toBeVisible();
    const tracking = page.getByRole('region', { name: 'Credit Tracking', exact: true });
    const line = tracking
      .locator('.mm-stat')
      .filter({ has: page.getByText('Credit Line', { exact: true }) });
    await expect(page.getByText('Loading Credit Line...', { exact: true })).toBeHidden();
    if (agreement.is_prepaid) {
      await expect(tracking).toHaveCount(0);
    } else {
      await expect(tracking).toBeVisible();
      await expect(tracking).toContainText(
        'Tracking Only. Weekly Invoices Use The Agent Wallet Before Rakeback.'
      );
      await expect(line).toHaveCount(1);
      const exact = (amount: number) =>
        amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      await expect(line.locator('.mm-stat__value')).toHaveText(
        exact(Number(agreement.credit_limit))
      );
    }
    await expect(wallets.getByText('Credit Line', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Credit Used', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Credit Available', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Credit Line Unavailable.', { exact: false })).toHaveCount(0);
    await attachCashierScreenshot(page, testInfo, 'member-wallet-existing-credit-agreement');
    await testInfo.attach('member-credit-readback.json', {
      body: JSON.stringify({
        memberId,
        clubId,
        status: response.status(),
        projection: creditProjection,
        isPrepaid: agreement.is_prepaid,
        limit: agreement.credit_limit,
        spendableCredit: false,
        writes: 0,
      }),
      contentType: 'application/json',
    });
  });

  test('offers reclaim return wallets and keeps promo in promo without moving chips', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 393, height: 852 });
    const clubId = process.env.E2E_CLUB_ID || DEFAULT_E2E_CLUB_ID;
    await page.goto(`clubs/${clubId}/cashier`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const recipient = page.getByRole('checkbox', { name: /^Include / }).first();
    await expect(recipient).toBeVisible({ timeout: 60_000 });
    await recipient.check();
    await page.getByRole('button', { name: 'Claim Back', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Claim Back', exact: true });
    const source = dialog.getByRole('combobox', { name: 'Claim From', exact: true });
    const destination = dialog.getByRole('combobox', { name: 'Claim Back To', exact: true });
    await expect(source).toBeVisible();
    await source.selectOption('agent_wallet');
    await expect(destination.locator('option[value="agent_wallet"]')).toHaveCount(1);
    await expect(destination.locator('option[value="club_bank"]')).toHaveCount(1);
    await destination.selectOption('agent_wallet');
    await expect(destination).toHaveValue('agent_wallet');
    await attachCashierScreenshot(page, testInfo, 'claim-selected-agent-return-wallet-393');
    await source.selectOption('promo_wallet');
    await expect(destination.locator('option')).toHaveText([
      'My Promo Wallet',
      'Club Promo Wallet',
    ]);
    await expect(destination).toHaveValue('promo_wallet');
    await destination.selectOption('club_promo_wallet');
    await expect(destination).toHaveValue('club_promo_wallet');
    await attachCashierScreenshot(page, testInfo, 'claim-promo-return-wallets-393');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    // A saved Cashier bookmark must still reach the club’s own wallet buttons.
    await page.goto(`clubs/${clubId}/cashier-classic`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
    const openPromo = page.getByRole('button', { name: 'Open Promo Wallet', exact: true });
    await expect(openPromo).toBeVisible({ timeout: 60_000 });
    const promoRead = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith('/rpc/fn_club_money_panel') &&
        response.request().postDataJSON()?.p_club_id === clubId
    );
    await openPromo.click();
    const promoResponse = await promoRead;
    expect(promoResponse.status()).toBe(200);
    const money = await promoResponse.json();
    expect(money.authorized).toBe(true);
    expect(money.club_promo_wallet).not.toBeNull();
    const expectedPromo = Number(money.club_promo_wallet);
    expect(Number.isFinite(expectedPromo)).toBe(true);
    const promoDialog = page.getByRole('dialog', { name: 'PROMO WALLET Cashier', exact: true });
    const promoFigure = promoDialog.locator('.cbc-bank strong');
    const printedPromo = expectedPromo.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    await expect(promoFigure).toHaveText(printedPromo, { timeout: 30_000 });
    const ownPromo = promoDialog.getByRole('radio').filter({ hasText: 'My Promo Float' });
    if (await ownPromo.count()) {
      const ownFigure = await ownPromo.locator('strong').innerText();
      await ownPromo.click();
      await expect(promoFigure).toHaveText(ownFigure);
      await promoDialog.getByRole('radio').filter({ hasText: 'Club Promo Wallet' }).click();
      await expect(promoFigure).toHaveText(printedPromo);
    }
    await attachCashierScreenshot(page, testInfo, 'live-promo-account-balances-393');
    await page.keyboard.press('Escape');
    await expect(promoDialog).toBeHidden();
    // The selected account is enriched by the authorized roster read. Bind
    // its durable identity, rather than racing the temporary My Account label.
    const ownerId = await page.evaluate(() => {
      const session = JSON.parse(localStorage.getItem('smarter-poker-auth') || 'null');
      return session?.user?.id || session?.currentSession?.user?.id || null;
    });
    expect(ownerId).toMatch(/^[0-9a-f-]{36}$/i);
    const ownRosterRead = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith('/rpc/fn_club_cashier_members') &&
        response.request().postDataJSON()?.p_club_id === clubId
    );
    await page.getByRole('button', { name: 'Open Agent Wallet', exact: true }).click();
    const ownRosterResponse = await ownRosterRead;
    expect(ownRosterResponse.ok()).toBe(true);
    const ownRoster = await ownRosterResponse.json();
    expect(Array.isArray(ownRoster)).toBe(true);
    const ownRows = ownRoster.filter((row: { user_id?: string }) => row.user_id === ownerId);
    expect(ownRows).toHaveLength(1);
    const ownName = ownRows[0].name || ownRows[0].username;
    const ownNumber = String(ownRows[0].player_number || '');
    expect(typeof ownName === 'string' && ownName.trim().length > 0).toBe(true);
    expect(ownNumber).toMatch(/^\d+$/);
    const agentDialog = page.getByRole('dialog', { name: 'AGENT WALLET Cashier', exact: true });
    await agentDialog.getByRole('tab', { name: 'Claim Back', exact: true }).click();
    const ownWalletRead = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith('/rpc/fn_cashier_recipient_wallet_balances') &&
        response.request().postDataJSON()?.p_club_id === clubId &&
        JSON.stringify(response.request().postDataJSON()?.p_user_ids) === JSON.stringify([ownerId])
    );
    await agentDialog.getByRole('button', { name: 'Claim From My Wallets', exact: true }).click();
    const ownWalletResponse = await ownWalletRead;
    expect(ownWalletResponse.ok()).toBe(true);
    const ownWalletRows = await ownWalletResponse.json();
    expect(ownWalletRows).toHaveLength(1);
    expect(ownWalletRows[0].user_id).toBe(ownerId);
    const personal = agentDialog.getByRole('region', { name: 'Selected Player' });
    // The roster may finish before or after selection. Both own-account
    // labels are valid; the request and response above prove wallet ownership.
    const escapedName = ownName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    await expect(personal.locator('strong').first()).toHaveText(
      new RegExp(`^(?:My Account|${escapedName})$`, 'i')
    );
    await expect(personal).toContainText(new RegExp(`ID: (?:You|${ownNumber})(?:\\D|$)`));
    // The maintained zero-balance admin has an agent wallet, not a player wallet.
    // All three agent tiers are qualified separately against PostgreSQL 17.
    await personal.getByRole('combobox', { name: 'Claim From' }).selectOption('agent_wallet');
    await expect(personal.locator('strong').last()).toHaveText(/^\d[\d,]*\.\d{2}$/, {
      timeout: 30_000,
    });
    await expect(agentDialog.getByRole('textbox', { name: 'Chips To Claim Back' })).toBeVisible();
    await attachCashierScreenshot(page, testInfo, 'personal-wallet-claim-any-time-393');
    await page.keyboard.press('Escape');
    await expect(agentDialog).toBeHidden();
  });
});
