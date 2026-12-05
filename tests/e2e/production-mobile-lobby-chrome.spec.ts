import { sameUnchangedLobbyOrder } from './support/lobbyFavoriteOrderProof';
import { tableRouteIdentity } from './support/tableRouteIdentity';
import { isOwnedLiveSeatRead } from './support/ownedSeatRefreshRead';
import {
  closedBoardEvidence,
  isLobbyCatalogResponse,
  observedLobbyCatalog,
} from './support/closedLobbyBoards';
import { spinSngBoardsOpen } from '../../server/src/maintenance/dailyWindow';
import { FAVORITE_DISPLAY_HORIZON_MS } from '../../src/components/lobby/tournamentFavoriteOrder';
import { openLobbyGameSection } from './support/lobbyGameSections';
import { createClient } from '@supabase/supabase-js';
import { missingFixtureError, proveCashGameCountAbsence } from './support/productionFixture';
import {
  acknowledgePreferenceWelcome,
  logoutAndOpenFreshPreferenceDevice,
  openFreshPreferenceDevice,
} from './support/accountPreferenceSession';
import {
  CLEANUP_FREEZE_ALLOWANCE_MS,
  createTemporaryCustomizationAccount,
  cleanupTemporaryCustomizationAccount,
  requireCustomizationCertificationEnvironment,
  type TemporaryCustomizationAccount,
} from './support/temporaryCustomizationAccount';
import { ensureAcceptedTerms } from './support/ensureAcceptedTerms';
import { observeSetupFailure } from './support/setupFailureObservation';
import { ensurePlayableProfile } from './support/ensurePlayableProfile';
import { ensureClubMembership } from './support/ensureClubMembership';
import {
  test,
  expect,
  devices,
  type Locator,
  type Page,
  type Frame,
  type TestInfo,
} from '@playwright/test';
import { CASH_SPECTATOR_ACTION, CASH_TABLE_CARD_SELECTOR } from './support/cashTableCandidates';
import { prepareCashLobbyActions } from './support/cashLobbyOverlays';
import { observeCashierFailure } from './support/cashierFailureDiagnostics';
import { diamondEntryRead, settleDiamondSpinsOffer } from './support/diamondInvitationOffer';
import {
  restoreLobbyPreference,
  selectLobbyPreference,
  observeLobbyPreferenceProof,
  readLobbyPreferenceOwner,
  type LobbyPreferenceProof,
} from './support/lobbyPreferenceProof';
import {
  favoriteSaveAccepted,
  favoritesRead,
  lobbySaveAccepted,
  pageSaveAccepted,
  requestOwner,
} from './support/preferenceSaveProof';
import { lobbySectionTabLabels, lobbyTabKeyOf, lobbyTabLabel } from './support/lobbyGameTabs';

/**
 * THE THREE THINGS DAN PHOTOGRAPHED, ON THE LIVE LOBBY (2026-09-10).
 *
 * mobile-lobby-chrome.spec.ts builds the lobby from this commit's stylesheets
 * and measures it; that is the pre-merge gate. This file is the other half:
 * the DEPLOYED lobby, signed in, on the phone engine, after the real wallet
 * has published the real count. It exists because the fixture passed on
 * 2026-09-09 while production printed nothing under MY WALLETS - the page
 * reset the count in the same commit the wallet published it, and no fixture
 * of the CSS could see that. A contract about what a player sees has to be
 * read off what a player sees.
 *
 * Signed out this file skips, like every authenticated spec here. It runs on
 * a phone profile in the chromium project: what it reads - the wallet's
 * published text, a sticky offset, a fixed edge - is decided by the app, not
 * the engine, and the engine-specific geometry is already measured on WebKit
 * by mobile-lobby-chrome.spec.ts.
 */
const CLUB_ID = process.env.E2E_CLUB_ID || 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';

const preferenceDiagnostics = new WeakMap<Page, Map<Page, LobbyPreferenceProof>>();
const diagnostics = new WeakMap<Page, ReturnType<typeof observeCashierFailure>>();
test.beforeEach(async ({ page }) => {
  diagnostics.set(page, observeCashierFailure(page));
});
test.afterEach(async ({ page }, testInfo) => {
  let index = 0;
  for (const proof of preferenceDiagnostics.get(page)?.values() ?? []) {
    proof.stop();
    await testInfo.attach(`lobby-preference-phases-${index++}.json`, {
      body: Buffer.from(JSON.stringify(proof.snapshot())),
      contentType: 'application/json',
    });
  }
  preferenceDiagnostics.delete(page);
  const observer = diagnostics.get(page);
  if (!observer) return;
  observer.stop();
  if (testInfo.status !== testInfo.expectedStatus) {
    await testInfo.attach('mobile-lobby-network-diagnostics', {
      body: Buffer.from(JSON.stringify(observer.snapshot())),
      contentType: 'application/json',
    });
  }
  diagnostics.delete(page);
});

// Production has no retries. Preserve the first failed action's trace rather
// than relying on on-first-retry, which never records these failures.
// Host-pin day boundaries below are explicitly certified in the Chicago timezone.
// The phone supplies the screen and input settings. Each project supplies
// its own engine so both Chromium and WebKit exercise the mobile journey.
const { viewport, screen, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 13'];
test.use({
  viewport,
  screen,
  userAgent,
  deviceScaleFactor,
  isMobile,
  hasTouch,
  timezoneId: 'America/Chicago',
  trace: 'retain-on-failure',
});

/**
 * Press View Game on the open cash game card, and name what happened when it
 * cannot be pressed (2026-12-04). Post-Deploy E2E 47247083652 spent its whole
 * 120 s budget on "element was detached from the DOM, retrying": the card's
 * View Game resolved once and was gone. GameLobbyPanel keeps the same button
 * across live entry refreshes and busy toggles
 * (tests/components/the-game-card-keeps-its-view-action.test.tsx), so a
 * detach is the CARD leaving - the selected game dropping out of the board or
 * the page remounting - and this records which, instead of a bare timeout.
 */
async function pressCashSpectatorAction(
  page: Page,
  panel: Locator,
  gameId: string | null,
  testInfo: TestInfo
) {
  try {
    await panel.getByRole('button', { name: CASH_SPECTATOR_ACTION }).click({ timeout: 20_000 });
  } catch (error) {
    const evidence = await page.evaluate((id) => {
      const row = id
        ? document.querySelector(`[data-testid="lobby-game-row"][data-id="${CSS.escape(id)}"]`)
        : null;
      return {
        url: location.href,
        gameId: id,
        cardsInDialogs: document.querySelectorAll('[role="dialog"] .arena-game-card').length,
        rowListed: Boolean(row),
        detailsExpanded:
          row?.querySelector('.compact-lobby__open')?.getAttribute('aria-expanded') ?? null,
        navigationEntries: performance.getEntriesByType('navigation').length,
      };
    }, gameId);
    await testInfo.attach('game-card-lost-its-view-action.json', {
      body: Buffer.from(JSON.stringify(evidence)),
      contentType: 'application/json',
    });
    throw new Error(
      `The open cash game card lost its View action before it could be pressed: ${JSON.stringify(
        evidence
      )}. ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

async function openLobby(page: Page, openSection = true) {
  // The Diamond Spins offer opens on the answer to this read. Listen before
  // navigating: it leaves as soon as the club resolves.
  const offer = diamondEntryRead(page);
  await page.goto(`clubs/${CLUB_ID}`, {
    waitUntil: 'domcontentloaded',
    timeout: 30_000,
  });
  await page.waitForTimeout(500);
  test.skip(/\/auth(?:\/|$|\?)/.test(page.url()), 'signed out: the club lobby is behind a login');

  // Either optional welcome can cover a later tab action. Use the original
  // public dismissals, including the shared handler for a delayed Diamond offer.
  await prepareCashLobbyActions(page);
  await expect(page.getByRole('button', { name: 'Cash Games', exact: true })).toBeVisible({
    timeout: 45_000,
  });
  // Then settle that offer here, through its real Not Now and with its whole
  // budget, before a 5-second assertion or a scroll measurement can meet it
  // (support/diamondInvitationOffer.ts has the four runs it failed).
  await settleDiamondSpinsOffer(page, offer);
  if (openSection) await openLobbyGameSection(page, 'ALL');
}

test.describe('the mobile lobby chrome on production', () => {
  // The 30s default expired after the first successful wallet-count assertion
  // in run 35310320354. Allow the existing bounded navigation/readiness (30s +
  // 45s), greeting (3s + 8s), count (20s), persistence (4s) and geometry phases
  // to finish. No individual readiness deadline or visual assertion is relaxed.
  // These cases share the certificate account: the persistence journey selects
  // PLO/NLH while the scroll journey selects ALL. Keep this group in order so
  // one real preference write cannot replace another case's saved selection.
  // Default mode still executes later cases when an earlier assertion fails.
  test.describe.configure({ mode: 'default', timeout: 120_000 });

  test('the selected game list survives a cold return to the lobby', async ({ page }, testInfo) => {
    const proofs = new Map<Page, LobbyPreferenceProof>();
    preferenceDiagnostics.set(page, proofs);
    let ownerId: string | undefined;
    const proofFor = (document: Page) => {
      const proof = proofs.get(document);
      if (!proof) throw new Error('Lobby preference observer was not installed before navigation');
      return proof;
    };
    const openPreferenceLobby = async (document: Page, phase: string) => {
      const proof = observeLobbyPreferenceProof(document, CLUB_ID);
      proofs.set(document, proof);
      proof.phase(phase);
      await openLobby(document, false);
      const documentOwner = await readLobbyPreferenceOwner(document);
      if (ownerId && documentOwner !== ownerId) throw new Error('Lobby preference account changed');
      ownerId = documentOwner;
      const saved = await proof.ready(ownerId);
      if (saved) {
        const section = ['MTT', 'SNG', 'SPIN', 'SATELLITE'].includes(saved)
          ? 'Tournaments'
          : 'Cash Games';
        await expect(document.getByRole('button', { name: section, exact: true })).toHaveAttribute(
          'aria-expanded',
          'true'
        );
      } else {
        await openLobbyGameSection(document, 'ALL');
      }
      if (saved) {
        await expect(
          document
            .getByRole('tablist', { name: 'Game Type', exact: true })
            .getByRole('tab', { name: lobbyTabLabel(saved), exact: true })
        ).toHaveAttribute('aria-selected', 'true');
      }
      return ownerId;
    };
    const certificateOwner = await openPreferenceLobby(page, 'original-open');
    const tabs = page.getByRole('tablist', { name: 'Game Type', exact: true });
    const original = (await tabs.getByRole('tab', { selected: true }).textContent())!.trim();
    const target = ['MTT', 'SPIN', 'SNG', 'SATELLITE'].includes(lobbyTabKeyOf(original))
      ? lobbyTabLabel('OMAHA')
      : lobbyTabLabel('MTT');
    let returningPage: Page | undefined;
    let returningReady = false;
    const failures: unknown[] = [];
    let returningDiagnostics: ReturnType<typeof observeCashierFailure> | undefined;
    try {
      proofFor(page).phase('target-save');
      await selectLobbyPreference(page, CLUB_ID, target, certificateOwner, proofFor(page));
      // A new document has no mounted filter state or tab session cache.
      // Reusing the old document raced its legitimate chunk recovery with
      // goto(), which aborted that recovery and the requested navigation.
      returningPage = await page.context().newPage();
      returningDiagnostics = observeCashierFailure(returningPage);
      await openPreferenceLobby(returningPage, 'cold-return');
      returningReady = true;
      await expect(
        returningPage
          .getByRole('tablist', { name: 'Game Type', exact: true })
          .getByRole('tab', { name: target, exact: true })
      ).toHaveAttribute('aria-selected', 'true');
    } catch (error) {
      failures.push(error);
      if (returningDiagnostics)
        await testInfo.attach('cold-return-network-diagnostics', {
          body: Buffer.from(JSON.stringify(returningDiagnostics.snapshot())),
          contentType: 'application/json',
        });
    } finally {
      // This is the isolated certificate account; restore its original view
      // on the ready document before closing it, then independently read it
      // from another document. Only a failed cold open falls back to the old
      // page. Neither a failed journey nor failed restoration is concealed.
      try {
        await restoreLobbyPreference({
          originalPage: page,
          returningPage,
          returningReady,
          clubId: CLUB_ID,
          original,
          ownerId: certificateOwner,
          proofFor,
          verify: async () => {
            const restoredPage = await page.context().newPage();
            try {
              await openPreferenceLobby(restoredPage, 'restored-readback');
              await expect(
                restoredPage
                  .getByRole('tablist', { name: 'Game Type', exact: true })
                  .getByRole('tab', { name: original, exact: true })
              ).toHaveAttribute('aria-selected', 'true');
            } finally {
              await restoredPage.close();
            }
          },
        });
      } catch (cleanupError) {
        failures.push(cleanupError);
        if (returningDiagnostics)
          await testInfo.attach('cold-return-restoration-network-diagnostics', {
            body: Buffer.from(JSON.stringify(returningDiagnostics.snapshot())),
            contentType: 'application/json',
          });
      } finally {
        returningDiagnostics?.stop();
      }
    }
    if (failures.length > 1)
      throw new AggregateError(failures, 'Cold return and preference restoration failed');
    if (failures.length === 1) throw failures[0];
  });

  test('MY WALLETS lives in Cashier and keeps its count on the title line and unclipped', async ({
    page,
  }) => {
    await openLobby(page);
    await expect(page.locator('.lobby-wallets-trigger')).toHaveCount(0);
    await page.getByRole('link', { name: 'Cashier', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Cashier', exact: true })).toBeVisible();
    const small = page.locator('.cashier-my-wallets .lobby-wallets-trigger__copy small');

    /* The number the viewer's role decides, in the wallet's own words. Not a
       placeholder, and not the empty bay that a wiped count leaves behind. */
    await expect(small).toHaveText(/^\d+ Balances?$/, { timeout: 20_000 });
    const printed = await small.textContent();

    /* ...and there is still a count once every balance has had time to load.
       The 2026-09-10 defect was a count published and then taken back; a
       single read at the right instant would have passed. The NUMBER may
       legitimately move in that window (the live role arriving adds a row to
       a cached one); the bay going empty may not. */
    await page.waitForTimeout(4_000);
    expect(await small.textContent(), 'the count was taken back after it printed').toMatch(
      /^\d+ Balances?$/
    );

    const wallets = page.getByRole('region', { name: 'My Wallets', exact: true });
    const trigger = wallets.getByRole('button', { name: /^Wallet Balances/i });
    /* The approved Balance Ledger (#12021, 5474be8e4) prints the title at the
       left of the chrome and the count on the same line at the right, beside
       the caret. That replaced the older centred title with the count under
       it; the fixture twin in mobile-lobby-chrome.spec.ts moved to this same
       geometry in that commit. This is the deployed half of that contract. */
    const m = await trigger.evaluate((button) => {
      const title = button.querySelector('strong')!;
      const count = button.querySelector('small')!;
      const range = document.createRange();
      range.selectNodeContents(title);
      const titleText = range.getBoundingClientRect();
      range.selectNodeContents(count);
      const countText = range.getBoundingClientRect();
      const frame = button.getBoundingClientRect();
      const caret = button.querySelector('.lobby-wallets-trigger__chevron')!;
      return {
        clipped:
          countText.left < frame.left ||
          countText.right > frame.right ||
          countText.top < frame.top ||
          countText.bottom > frame.bottom ||
          countText.width > count.getBoundingClientRect().width + 0.5,
        titleInset: titleText.left - frame.left,
        titleEnd: titleText.right,
        countStart: countText.left,
        caretGap: caret.getBoundingClientRect().left - countText.right,
        verticalOverlap:
          Math.min(titleText.bottom, countText.bottom) - Math.max(titleText.top, countText.top),
      };
    });
    expect(m.clipped, `${printed} is clipped`).toBe(false);
    expect(m.titleInset, 'Wallet Balances title starts inside its frame').toBeGreaterThanOrEqual(0);
    expect(m.titleInset, 'Wallet Balances title is left aligned in its frame').toBeLessThan(10);
    expect(m.titleEnd, `${printed} overlaps the Wallet Balances title`).toBeLessThan(m.countStart);
    expect(m.caretGap, `${printed} sits beside the caret`).toBeGreaterThanOrEqual(2);
    expect(m.caretGap, `${printed} sits beside the caret`).toBeLessThan(24);
    expect(m.verticalOverlap, `${printed} shares the title's line`).toBeGreaterThan(0);
    const balances = wallets.getByRole('region', { name: 'Wallet Balances', exact: true });
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(balances).toBeVisible();
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(balances).toBeHidden();
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(balances).toBeVisible();
  });

  test('Create, Find and Join lead the arena with no Play Poker plate', async ({ page }) => {
    await openLobby(page);
    await page.goto('./', { waitUntil: 'domcontentloaded' });
    const actions = page.getByRole('navigation', { name: 'Poker Arena Actions', exact: true });
    await expect(actions).toBeVisible({ timeout: 45_000 });
    await expect(page.getByRole('button', { name: /^Play Poker In / })).toHaveCount(0);
    await expect(page.getByText('Club Options', { exact: true })).toHaveCount(0);
  });

  test('compact rows open details and filters stay at their original position', async ({
    page,
  }, testInfo) => {
    await openLobby(page);
    await openLobbyGameSection(page, 'ALL');
    const allGames = page.getByRole('tab', { name: lobbyTabLabel('ALL'), exact: true });
    await allGames.click();
    await expect(allGames).toHaveAttribute('aria-selected', 'true');
    const row = page.getByTestId('lobby-game-row').first();
    await expect(row).toBeVisible({ timeout: 45_000 });
    await expect(page.locator('.compact-lobby')).toBeVisible();
    await expect(page.locator('.ad-rotator--lobby-strip')).toHaveCount(0);
    // STREAMLINED CHROME (#12582, approved 2026-12-02): on a phone the Sort
    // line above the list replaces the table's column strip, so the strip is
    // visually hidden (kept for assistive technology) and nothing sits above
    // the Players column to line up with. What this guarded still holds: each
    // count is centred in its own Players cell, and every row's Players cell
    // is the same column, so the counts read as one straight column.
    const rowLayout = await page.locator('.compact-lobby').evaluate((table) => {
      const center = (el: Element) => {
        const box = el.getBoundingClientRect();
        return box.left + box.width / 2;
      };
      const strip = table.querySelector('thead')!.getBoundingClientRect();
      const counts = [...table.querySelectorAll('.lt-seats__num, .lt-seats__tables')];
      const cells = counts.map((el) => el.closest('td')!);
      return {
        stripHidden: strip.width <= 1 && strip.height <= 1,
        players: counts.map((el, i) => Math.abs(center(el) - center(cells[i]))),
        columnDrift: cells.length
          ? Math.max(...cells.map(center)) - Math.min(...cells.map(center))
          : Infinity,
        detailsWrap: [...table.querySelectorAll('.compact-lobby__meta')].every(
          (el) => getComputedStyle(el).whiteSpace === 'normal'
        ),
      };
    });
    expect(rowLayout.stripHidden).toBe(true);
    await expect(page.getByRole('button', { name: /^Sort:/ })).toBeVisible();
    expect(rowLayout.players.length).toBeGreaterThan(0);
    expect(rowLayout.players.every((offset) => offset <= 1)).toBe(true);
    expect(rowLayout.columnDrift).toBeLessThanOrEqual(1);
    expect(rowLayout.detailsWrap).toBe(true);
    await expect(page.locator('.lobby-refinements')).toBeVisible();
    await expect(page.locator('.lobby-sortbar')).toBeHidden();
    const deck = page.locator('.club-lobby-command-top__controls');
    await expect(deck).toHaveCSS('position', 'relative');
    await page.evaluate(() => window.scrollTo(0, 0));
    const home = await deck.evaluate((el) => el.getBoundingClientRect().top);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.evaluate(() => window.scrollBy(0, -64));
    await expect
      .poll(() => deck.evaluate((el) => el.getBoundingClientRect().bottom))
      .toBeLessThan(0);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect
      .poll(() => deck.evaluate((el) => el.getBoundingClientRect().top))
      .toBeCloseTo(home, 0);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(1);
    const cash = page.locator('[data-testid="lobby-game-row"][data-kind="cash"]').first();
    await expect(cash).toBeVisible();
    await cash.getByRole('button', { name: /^Details:/ }).click();
    await expect(page.getByRole('dialog').locator('.arena-game-card')).toBeVisible();
    await page.getByRole('button', { name: 'Close Game Lobby', exact: true }).click();
    await expect(page.getByRole('dialog').locator('.arena-game-card')).toHaveCount(0);

    const cashDoor = page.getByRole('button', { name: 'Cash Games', exact: true });
    const tournamentDoor = page.getByRole('button', { name: 'Tournaments', exact: true });
    await tournamentDoor.click();
    await expect(tournamentDoor).toHaveAttribute('aria-expanded', 'true');
    await expect(cashDoor).toHaveAttribute('aria-expanded', 'false');
    const gameTypes = page.getByRole('tablist', { name: 'Game Type', exact: true });
    await expect(gameTypes.getByRole('tab')).toHaveText(lobbySectionTabLabels('tournaments'));
    await gameTypes.getByRole('tab', { name: lobbyTabLabel('MTT'), exact: true }).click();
    await expect(
      gameTypes.getByRole('tab', { name: lobbyTabLabel('MTT'), exact: true })
    ).toHaveAttribute('aria-selected', 'true');
    await page.evaluate(() => document.fonts.ready);
    const labels = page.locator('#lobby-game-section-controls .lobby-filter-label__text');
    expect(await labels.count()).toBeGreaterThanOrEqual(4);
    for (const label of await labels.all()) {
      const fits = await label.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const ink = range.getBoundingClientRect();
        const face = el.parentElement!.getBoundingClientRect();
        return (
          ink.left >= face.left - 1 &&
          ink.right <= face.right + 1 &&
          ink.top >= face.top - 1 &&
          ink.bottom <= face.bottom + 1
        );
      });
      expect(fits, `${await label.textContent()} must fit its painted face`).toBe(true);
    }
    await testInfo.attach('live-tournament-filters.png', {
      body: await page.locator('.lobby-controls').screenshot(),
      contentType: 'image/png',
    });
    await tournamentDoor.click();
    await expect(tournamentDoor).toHaveAttribute('aria-expanded', 'true');
    await expect(gameTypes).toHaveCount(1);
    await cashDoor.click();
    await expect(cashDoor).toHaveAttribute('aria-expanded', 'true');
    await expect(gameTypes.getByRole('tab')).toHaveText(lobbySectionTabLabels('cash'));
    await testInfo.attach('live-cash-filters.png', {
      body: await page.locator('.lobby-controls').screenshot(),
      contentType: 'image/png',
    });
    await cashDoor.click();
    await expect(cashDoor).toHaveAttribute('aria-expanded', 'true');
    await expect(tournamentDoor).toHaveAttribute('aria-expanded', 'false');
    await expect(gameTypes).toHaveCount(1);
    await expect(gameTypes.getByRole('tab')).toHaveText(lobbySectionTabLabels('cash'));
  });

  test('View Game opens four spectator games while preserving the lobby page', async ({
    page,
  }, testInfo) => {
    expect(page.context().browser()?.browserType().name()).toBe(
      testInfo.project.use.defaultBrowserType
    );
    expect(/^ca-customization-cert-.*@example\.invalid$/.test(process.env.SP_EMAIL || '')).toBe(
      true
    );
    const participation: string[] = [];
    await page.route(
      /\/(?:action|leave|rest\/v1\/(?:table_seats|tournament_players|wallet_transactions|rpc\/(?:fn_cash_game_join|fn_table_waitlist_join|atomic_table_buyin|fn_lightning_join|fn_lightning_buy_in|fn_take_seat_and_buy_in)))(?:[/?#]|$)/,
      async (route) => {
        const request = route.request();
        if (['GET', 'HEAD', 'OPTIONS'].includes(request.method())) return route.continue();
        participation.push(new URL(request.url()).pathname);
        await route.abort('blockedbyclient');
      }
    );
    // The client's own cash catalogue: the independent read behind a lobby
    // that shows fewer than four live cash games (support/productionFixture).
    const cashCatalogue = page
      .waitForResponse(
        (response) => {
          const url = new URL(response.url());
          return (
            url.pathname.endsWith('/rest/v1/tables') &&
            (url.searchParams.get('select') || '')
              .replace(/\s+/g, '')
              .startsWith('id,name,game_variant,') &&
            url.searchParams.get('tournament_id') === 'is.null'
          );
        },
        { timeout: 35_000 }
      )
      .then(async (response) => {
        const rows: unknown = response.ok() ? await response.json() : null;
        return Array.isArray(rows) ? rows : null;
      })
      .catch(() => null);
    await openLobby(page);
    await openLobbyGameSection(page, 'ALL');
    await page.getByRole('tab', { name: lobbyTabLabel('ALL'), exact: true }).click();
    const cards = page.locator(`${CASH_TABLE_CARD_SELECTOR}:visible`);
    // Four distinct live cash GAMES are this proof's fixture. The lobby prints
    // one card per game, and production's live count moves with the floor, so
    // fewer than four is a proved absence (a non-verdict) only when the cash
    // catalogue agrees; a catalogue with four or more stays red as a miss.
    const shownCount = await expect
      .poll(() => cards.count(), { timeout: 20_000 })
      .toBeGreaterThanOrEqual(4)
      .then(
        () => null,
        async () => cards.count()
      );
    if (shownCount !== null) {
      const shown = (
        await cards.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-id')))
      ).filter((id): id is string => Boolean(id));
      throw missingFixtureError(proveCashGameCountAbsence(4, shown, await cashCatalogue), {
        selector: 'View Game opens four distinct live cash games',
        shown,
      });
    }
    const ids = await cards.evaluateAll((rows) =>
      rows.slice(0, 4).map((row) => row.getAttribute('data-id'))
    );
    expect(new Set(ids).size).toBe(4);
    const actionBar = page.locator('.table-tab-bar:visible').first();
    for (let i = 0; i < ids.length; i++) {
      if (i === 1) {
        await actionBar.getByRole('button', { name: 'Open Another Table', exact: true }).click();
        await page
          .getByRole('dialog', { name: 'Quick Join', exact: true })
          .getByRole('button', { name: 'Browse Full Lobby', exact: true })
          .click();
      } else if (i > 1) {
        await actionBar.locator('[data-tabid^="lobby:"]').click();
      }
      const lobby =
        i === 0
          ? page.locator('.club-home:visible')
          : page.locator('.multi-table-page__lobby-tab .club-home:visible');
      await expect(lobby).toBeVisible();
      await openLobbyGameSection(lobby, 'ALL');
      await lobby.getByRole('tab', { name: lobbyTabLabel('ALL'), exact: true }).click();
      const row = lobby.locator(`tr[data-id="${ids[i]}"]:visible`);
      const details = row.getByRole('button', { name: /^Details:/ });
      // Bring this card into the readable area between the pinned controls.
      await details.evaluate((button) => button.scrollIntoView({ block: 'center' }));
      await details.click();
      await expect(details).toHaveAttribute('aria-expanded', 'true');
      const panel = page.getByRole('dialog').filter({ has: page.locator('.arena-game-card') });
      await pressCashSpectatorAction(page, panel, ids[i], testInfo);
      await expect(actionBar.locator(`[data-tabid="${ids[i]}"]`)).toHaveAttribute(
        'aria-current',
        'true',
        { timeout: 20_000 }
      );
      await expect(panel).toHaveCount(0);
    }
    await expect(actionBar.locator('[data-tabid]')).toHaveCount(5);
    await expect(actionBar.locator('[data-tabid^="lobby:"]')).toHaveCount(1);
    expect(participation).toEqual([]);
    await testInfo.attach('four-spectator-games-and-lobby', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  });

  test('clustered cash admission explains wallet requirements and preserves observation', async ({
    page,
  }, testInfo) => {
    expect(/^ca-customization-cert-.*@example\.invalid$/.test(process.env.SP_EMAIL || '')).toBe(
      true
    );
    const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
    const publishableKey =
      process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY;
    if (!supabaseUrl || !publishableKey)
      throw new Error('Public admission client configuration is missing');
    const client = createClient(supabaseUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data: auth, error: authError } = await client.auth.signInWithPassword({
      email: process.env.SP_EMAIL!,
      password: process.env.SP_PASS!,
    });
    if (authError || !auth.user)
      throw new Error('Reserved admission witness could not authenticate');
    const forbidden: string[] = [];
    await page.route(
      /\/(?:action|leave|buyin|addchips|rebuy|cashout|rest\/v1\/(?:table_seats|wallet_transactions|rpc\/(?:fn_table_waitlist_join|atomic_table_buyin|fn_take_seat_and_buy_in|fn_lightning_join|fn_lightning_buy_in)))(?:[/?#]|$)/,
      async (route) => {
        if (['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) return route.continue();
        forbidden.push(new URL(route.request().url()).pathname);
        await route.abort('blockedbyclient');
      }
    );
    let gameId: string | undefined;
    try {
      // The isolated certificate account is never funded. Fail before admission
      // if any membership can pay; this is a real refusal, never a bought seat.
      const wallets = await client
        .from('club_members')
        .select('club_id,chip_balance')
        .eq('user_id', auth.user.id);
      expect(wallets.error).toBeNull();
      expect(wallets.data?.length).toBeGreaterThan(0);
      expect(wallets.data?.every((row) => Number(row.chip_balance) === 0)).toBe(true);
      await openLobby(page);
      const allGames = page.getByRole('tab', { name: lobbyTabLabel('ALL'), exact: true });
      await allGames.click();
      await expect(allGames).toHaveAttribute('aria-selected', 'true');
      const cards = page.locator(`${CASH_TABLE_CARD_SELECTOR}:visible`);
      await expect(cards.first()).toBeVisible();
      const ids = await cards.evaluateAll((rows) =>
        rows.map((row) => row.getAttribute('data-id')).filter((id): id is string => Boolean(id))
      );
      const catalogue = await client
        .from('tables')
        .select('id,cluster_id,cluster:cash_games!tables_cluster_id_fkey(cluster_mode,must_move)')
        .in('id', ids);
      expect(catalogue.error).toBeNull();
      const table = catalogue.data?.find((row) => {
        const cluster = row.cluster as unknown as {
          cluster_mode?: string;
          must_move?: boolean;
        } | null;
        return (
          row.cluster_id && cluster?.cluster_mode === 'must_move' && cluster.must_move === true
        );
      });
      expect(table, 'A live clustered cash game must be available').toBeTruthy();
      gameId = table!.cluster_id!;
      const openDetails = async () => {
        const row = page.locator(`tr[data-id="${table!.id}"]:visible`);
        await row.getByRole('button', { name: /^Details:/ }).click();
        const panel = page.getByRole('dialog').filter({ has: page.locator('.arena-game-card') });
        await expect(panel).toBeVisible();
        return panel;
      };
      const panel = await openDetails();
      await expect(panel.getByRole('button', { name: /^(Join|Leave) Waitlist$/i })).toHaveCount(0);
      const admission = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname.endsWith('/rpc/fn_cash_game_join')
      );
      await panel.getByRole('button', { name: 'Join Game', exact: true }).click();
      const response = await admission;
      expect(response.request().postDataJSON()).toEqual({ p_game_id: gameId });
      const refusal = await response.json();
      expect(refusal.message).toMatch(/^INSUFFICIENT_CHIPS(?::|$)/);
      await expect(
        page.getByText(/Not Enough Chips In Your Active Club Wallet/).first()
      ).toBeVisible();
      const state = await client.rpc('fn_cash_game_lobby', { p_game_id: gameId });
      expect(state.error).toBeNull();
      expect(state.data?.game?.id).toBe(gameId);
      expect(state.data?.me?.user_id).toBe(auth.user.id);
      expect(state.data?.me?.seated).toBe(false);
      expect(state.data?.me?.waitlist?.on_list).toBe(false);
      expect(state.data?.me?.waitlist?.reserved_table_id).toBeNull();
      const view = await openDetails();
      await view.getByRole('button', { name: CASH_SPECTATOR_ACTION }).click();
      await expect(
        page.locator(`.table-tab-bar:visible [data-tabid="${table!.id}"]`)
      ).toHaveAttribute('aria-current', 'true', { timeout: 20_000 });
      await expect(page.getByTestId('spectator-footer-bar')).toBeVisible({ timeout: 20_000 });
      expect(forbidden).toEqual([]);
      await testInfo.attach('clustered-admission-and-observation', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    } finally {
      if (gameId) {
        // Normal, authenticated cleanup also releases an unexpected admission
        // offer. Never delete seats or change a wallet to clean up a witness.
        const left = await client.rpc('fn_cash_game_leave_waitlist', { p_game_id: gameId });
        expect(left.error).toBeNull();
        expect(left.data?.ok).toBe(true);
      }
      await client.auth.signOut({ scope: 'local' });
    }
  });

  test('tournament Details stays inside the spectator table lobby tab', async ({
    page,
  }, testInfo) => {
    test.skip(
      !process.env.SP_EMAIL || !process.env.SP_PASS,
      'The embedded lobby journey requires the isolated production certificate account.'
    );
    expect(
      /^ca-customization-cert-.*@example\.invalid$/.test(process.env.SP_EMAIL || ''),
      'This read-only journey may use only the reserved certificate identity'
    ).toBe(true);
    // Use this group's existing 120-second budget: navigation only, with no
    // additional natural-hand observation or participation phase.
    const participation: string[] = [];
    const routeTrace: string[] = [];
    let tableUrl = '';
    let tournamentId: string | null = null;
    const forbidden =
      /\/(?:action|leave|post-bb|rabbit-hunt|rest\/v1\/(?:table_seats|tournament_players|wallet_transactions|rpc\/(?:fn_cash_game_join|atomic_table_buyin|fn_lightning_join|fn_lightning_buy_in|fn_take_seat_and_buy_in|fn_register_for_tournament|fn_unregister_from_tournament|fn_leave_seat_and_refund|atomic_table_rebuy|process_tournament_rebuy|fn_join_waitlist)))(?:[/?#]|$)/;
    // Refuse an unintended participation request before it can move a seat or
    // chips. The assertion below makes every attempted write a failure.
    await page.route(forbidden, async (route) => {
      const request = route.request();
      if (['GET', 'HEAD', 'OPTIONS'].includes(request.method())) return route.continue();
      participation.push(`${request.method()} ${new URL(request.url()).pathname}`);
      await route.abort('blockedbyclient');
    });
    const observeRoute = (frame: Frame) => {
      if (frame === page.mainFrame()) routeTrace.push(frame.url());
    };
    try {
      await openLobby(page);
      await openLobbyGameSection(page, 'ALL');
      await page.getByRole('tab', { name: lobbyTabLabel('ALL'), exact: true }).click();
      const cash = page.locator(`${CASH_TABLE_CARD_SELECTOR}:visible`).first();
      await expect(cash, 'the certificate club has a live cash game to view').toBeVisible({
        timeout: 20_000,
      });
      const cashId = await cash.getAttribute('data-id');
      await cash.getByRole('button', { name: /^Details:/ }).click();
      const panel = page.getByRole('dialog').filter({ has: page.locator('.arena-game-card') });
      await expect(panel).toHaveCount(1);
      // View is observation. Never press Join, a seat, a registration control,
      // or a quick-join game tile anywhere in this journey.
      await pressCashSpectatorAction(page, panel, cashId, testInfo);
      await expect(page).toHaveURL(/\/table\/[0-9a-f-]{36}(?:[?#]|$)/i, { timeout: 20_000 });
      const actionBar = page.locator('.table-tab-bar:visible').first();
      await expect(actionBar).toBeVisible({ timeout: 20_000 });
      await actionBar.getByRole('button', { name: 'Open Another Table', exact: true }).click();
      await page
        .getByRole('dialog', { name: 'Quick Join', exact: true })
        .getByRole('button', { name: 'Browse Full Lobby', exact: true })
        .click();
      const lobby = page.locator('.multi-table-page__lobby-tab .club-home:visible');
      await expect(lobby).toBeVisible({ timeout: 30_000 });
      await openLobbyGameSection(lobby, 'MTT');
      await lobby.getByRole('tab', { name: lobbyTabLabel('MTT'), exact: true }).click();
      const tournament = lobby
        .locator('[data-testid="lobby-game-row"][data-kind="mtt"]:visible')
        .first();
      await expect(tournament, 'the certificate club lists a tournament to read').toBeVisible({
        timeout: 20_000,
      });
      tournamentId = await tournament.getAttribute('data-id');
      expect(tournamentId).toMatch(/^[0-9a-f-]{36}$/i);
      tableUrl = page.url();
      expect(new URL(tableUrl).pathname).toMatch(/\/table\/[0-9a-f-]{36}$/i);
      // The app can recover a wrong /tournaments route through its backstop.
      // Observe every native same-document navigation so a final restored URL
      // cannot hide the route departure this source repair prevents.
      routeTrace.push(tableUrl);
      page.on('framenavigated', observeRoute);
      // The owner-directed MTT row opens its lobby directly. Cash retains its
      // preview card; tournaments have no intermediate GameLobbyPanel.
      await tournament.getByRole('button', { name: /^Details:/ }).click();
      await expect(page.locator('.tournament-details[data-lobby-tab="true"]:visible')).toBeVisible({
        timeout: 20_000,
      });
      await expect(actionBar).toBeVisible();
      const lobbyTab = actionBar.locator('[data-tabid^="lobby:"]');
      await expect(lobbyTab).toHaveCount(1);
      await expect(lobbyTab).toHaveAttribute('aria-current', 'true');
      // The former restore only stole focus when the remembered table index
      // was greater than zero. Put that observer behind the active lobby
      // through the real tab menu so this case exercises that exact branch.
      const lobbyId = await lobbyTab.getAttribute('data-tabid');
      const observerId = new URL(tableUrl).pathname.split('/').pop()!;
      await lobbyTab.click({ button: 'right', noWaitAfter: true });
      await page
        .getByRole('button', { name: 'Move Left', exact: true })
        .click({ noWaitAfter: true });
      await expect(actionBar.locator('[data-tabid]').nth(0)).toHaveAttribute(
        'data-tabid',
        lobbyId!
      );
      await expect(actionBar.locator('[data-tabid]').nth(1)).toHaveAttribute(
        'data-tabid',
        observerId
      );
      await expect(lobbyTab).toHaveAttribute('aria-current', 'true');
      const ownerId = await readLobbyPreferenceOwner(page);
      // The account's live-seat read, matched by role rather than a frozen
      // column list (#10887 added joined_at; the unit pin holds the two together).
      const seatRefresh = page.waitForResponse((response) =>
        isOwnedLiveSeatRead(response.request().method(), new URL(response.url()), ownerId)
      );
      // Exercise the real visibility recovery read, without a seat or purchase.
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      const refreshed = await seatRefresh;
      expect(refreshed.ok(), 'the owned seat refresh failed').toBe(true);
      expect(await refreshed.json(), 'the certificate identity must stay an observer').toEqual([]);
      // The former focus theft ran 250ms after this authoritative response.
      // Observe past that known deadline, then require the same details page.
      await page.waitForTimeout(500);
      await expect(lobbyTab).toHaveAttribute('aria-current', 'true');
      await expect(
        page.locator('.tournament-details[data-lobby-tab="true"]:visible')
      ).toBeVisible();
      await testInfo.attach('plus-page-after-seat-refresh', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      expect(tableRouteIdentity(page.url())).toBe(tableRouteIdentity(tableUrl));
      expect(
        routeTrace.every((url) => tableRouteIdentity(url) === tableRouteIdentity(tableUrl)),
        'Details left the running table route'
      ).toBe(true);
      const embedded = page.locator('.tournament-details[data-lobby-tab="true"]:visible');
      for (const [label, content] of [
        ['Satellites', '.sat-state, .sat-list'],
        ['Blinds', '.blinds-tab'],
        ['Ranking', '.rk-panel'],
        ['Entries', '.et-panel'],
        ['Unions', '.un-panel'],
        ['Tables', '.tt-panel'],
        ['Rewards', '.rw'],
        ['Details', '.dov'],
      ]) {
        const tab = embedded.getByRole('tab', { name: label, exact: true });
        await tab.click();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        const panel = embedded.getByRole('tabpanel', { name: label, exact: true });
        await expect(panel.locator(content).first()).toBeVisible();
        await testInfo.attach(`tournament-lobby-${label.toLowerCase()}`, {
          body: await embedded.screenshot(),
          contentType: 'image/png',
        });
      }
      // Only the player's explicit Close Lobby gesture removes this page.
      await lobbyTab.click({ button: 'right', noWaitAfter: true });
      await page
        .getByRole('button', { name: 'Close Lobby', exact: true })
        .click({ noWaitAfter: true });
      await expect(actionBar.locator('[data-tabid^="lobby:"]')).toHaveCount(0);
      await expect(actionBar.locator(`[data-tabid="${observerId}"]`)).toHaveAttribute(
        'aria-current',
        'true'
      );
      expect(tableRouteIdentity(page.url())).toBe(tableRouteIdentity(tableUrl));
      expect(
        routeTrace.every((url) => tableRouteIdentity(url) === tableRouteIdentity(tableUrl)),
        'Closing The Lobby Left The Running Table Route'
      ).toBe(true);
      expect(participation, 'spectator navigation attempted participation').toEqual([]);
    } finally {
      page.off('framenavigated', observeRoute);
      await testInfo.attach('embedded-tournament-details-route.json', {
        body: Buffer.from(JSON.stringify({ tableUrl, tournamentId, routeTrace, participation })),
        contentType: 'application/json',
      });
      // Keep the participation refusal installed through page teardown.
    }
  });

  test('tournament favorites stay below current pins across sorting and reload', async ({
    page,
  }, testInfo) => {
    // Run 41272366052 completed all five format captures and the four favorite
    // phases, then exhausted the shared 120s budget during final evidence.
    // Keep each readiness/assertion deadline and zero retries unchanged.
    // Run 42129488234 then passed every favorite phase in production (the
    // whole schedule starred, two sorts, the server read after reload, the
    // unfavorite) and ran out of the 180s budget at the final placement poll,
    // with the format tour now covering five sections.
    test.setTimeout(300_000);
    expect(
      /^ca-customization-cert-.*@example\.invalid$/.test(process.env.SP_EMAIL || ''),
      'Favorite proof requires its owned isolated production account'
    ).toBe(true);
    const participation: string[] = [];
    await page.route(
      /\/(?:action|leave|post-bb|rabbit-hunt|buyin|addchips|rebuy|cashout|sitout|seat-move|seat-change|rest\/v1\/(?:table_seats|tournament_players|wallet_transactions|rpc\/(?:fn_cash_game_join|atomic_table_buyin|fn_lightning_join|fn_lightning_buy_in|fn_take_seat_and_buy_in|fn_register_for_tournament|fn_unregister_from_tournament|fn_leave_seat_and_refund|atomic_table_rebuy|process_tournament_rebuy|fn_join_waitlist)))(?:[/?#]|$)/,
      async (route) => {
        if (['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) return route.continue();
        participation.push(new URL(route.request().url()).pathname);
        await route.abort('blockedbyclient');
      }
    );
    // Favorites are the account's own records (migration 20261105183133),
    // read through fn_my_lobby_favorites as the signed-in owner.
    const isFavoritesRead = async (response: import('@playwright/test').Response) =>
      (await favoritesRead(response)) !== null;
    const catalogPages: Parameters<typeof observedLobbyCatalog>[0] = [];
    page.on('response', (response) => {
      if (isLobbyCatalogResponse(response)) catalogPages.push({ response, at: new Date() });
    });
    const initialRead = page.waitForResponse(isFavoritesRead);
    await openLobby(page);
    const owner = await readLobbyPreferenceOwner(page);
    const firstRead = await initialRead;
    expect(await requestOwner(firstRead.request())).toBe(owner);
    const initial = (await favoritesRead(firstRead))!;
    expect(initial.filter((row) => row.active)).toEqual([]);
    expect(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe(
      'America/Chicago'
    );
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    // Native body glass, including actual text ranges rather than wrapper boxes.
    const bodyInkOverflows = (elements: Element[]) =>
      elements.flatMap((row) => {
        const box = row.getBoundingClientRect();
        const insetTop = box.top + box.width * 0.003;
        const insetBottom = box.top + box.width * 0.102;
        return [...row.querySelectorAll('td:first-child,td[data-label="Buy-In"]')].flatMap(
          (cell) => {
            const failures: {
              row: string | null;
              text: string;
              top: number;
              bottom: number;
              minimum: number;
              maximum: number;
            }[] = [];
            const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
              const node = walker.currentNode;
              const parent = node.parentElement;
              if (
                !node.textContent?.trim() ||
                !parent ||
                parent.closest('.lt-fav,[aria-hidden="true"]') ||
                !parent.getBoundingClientRect().width ||
                getComputedStyle(parent).visibility === 'hidden'
              )
                continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              for (const rect of range.getClientRects()) {
                if (rect.width > 0 && (rect.top < insetTop - 1 || rect.bottom > insetBottom + 1)) {
                  failures.push({
                    row: row.getAttribute('data-id'),
                    text: node.textContent.trim(),
                    top: rect.top - box.top,
                    bottom: rect.bottom - box.top,
                    minimum: insetTop - box.top - 1,
                    maximum: insetBottom - box.top + 1,
                  });
                }
              }
            }
            return failures;
          }
        );
      });
    const appearance: unknown[] = [];
    for (const [tab, mode] of [
      ['OMAHA', 'cash'],
      ['SPIN', 'spins'],
      ['SNG', 'sng'],
      ['SATELLITE', 'satellites'],
      ['MTT', 'mtt'],
    ] as const) {
      await openLobbyGameSection(page, tab);
      const selectedTab = page.getByRole('tab', { name: lobbyTabLabel(tab), exact: true });
      await selectedTab.click();
      await expect(selectedTab).toHaveAttribute('aria-selected', 'true');
      const format =
        mode === 'satellites'
          ? '[data-kind="mtt"].is-satellite'
          : mode === 'mtt'
            ? '[data-kind="mtt"]:not(.is-satellite)'
            : `[data-kind="${mode === 'spins' ? 'spin' : mode}"]`;
      const currentRows = page.locator(`[data-testid="lobby-game-row"][data-id]${format}:visible`);
      if ((mode === 'spins' || mode === 'sng') && !spinSngBoardsOpen(new Date())) {
        const catalog = await observedLobbyCatalog(catalogPages);
        const closure = closedBoardEvidence(mode, catalog.rows, catalog.at);
        if (closure) {
          await expect(page.getByText('Nothing Here On This Tab', { exact: true })).toBeVisible();
          await expect(
            page.getByText(/Game(?:s Are| Is) Open In This Club, Just None Of This Type Right Now/i)
          ).toBeVisible();
          await expect(currentRows).toHaveCount(0);
          expect(spinSngBoardsOpen(new Date())).toBe(false);
          appearance.push(closure);
          await testInfo.attach(`chrome-arena-${mode}-scheduled-closure`, {
            body: JSON.stringify(closure),
            contentType: 'application/json',
          });
          continue;
        }
      }
      await expect(currentRows.first()).toBeVisible({ timeout: 30_000 });
      const sampleRow =
        mode === 'cash'
          ? page
              .locator(
                '[data-testid="lobby-game-row"][data-id][data-kind="cash"][data-lightning-format="true"]:visible'
              )
              .first()
          : currentRows.first();
      await expect(sampleRow).toBeVisible({ timeout: 30_000 });
      await expect(
        sampleRow.getByRole('button', { name: 'Add To Favorites', exact: true })
      ).toBeVisible();
      const id = await sampleRow.getAttribute('data-id');
      const heading = page.locator(`[data-game-heading="${id}"]:visible`);
      await expect(heading.locator('.lt-tournament-heading__name')).toBeVisible();
      await expect
        .poll(() =>
          heading.evaluate((element) => {
            const zone = element.querySelector('.lt-tournament-heading__name') as HTMLElement;
            const title = zone.firstElementChild as HTMLElement;
            const plate = element.querySelector('.lt-tournament-heading__guarantee')!;
            const headBox = element.getBoundingClientRect();
            const plateBox = plate.getBoundingClientRect();
            const centeredPlate =
              Math.abs((plateBox.left + plateBox.width / 2 - headBox.left) / headBox.width - 0.8) <
                0.004 &&
              Math.abs((plateBox.top + plateBox.height / 2 - headBox.top) / headBox.width - 0.081) <
                0.004;
            return (
              centeredPlate &&
              title.scrollHeight <= zone.clientHeight + 1 &&
              Math.abs(
                parseFloat(getComputedStyle(title).fontSize) -
                  parseFloat(getComputedStyle(plate).fontSize)
              ) < 0.1
            );
          })
        )
        .toBe(true);
      const paint = await heading.evaluate(async (element) => {
        const overlayDisplay = getComputedStyle(element, '::after').display;
        if (element.matches('.is-featured') && overlayDisplay !== 'none')
          throw new Error('A format rail is covering the featured red perimeter');
        // The rebuy crest and format badges paint an image inside the icon bay.
        const crestArt = element.querySelector<HTMLImageElement>(
          '.lt-tournament-icon img.lt-rebuy-addon-art, .lt-tournament-icon img.lt-format-badge'
        );
        const backgrounds = [
          getComputedStyle(element, '::before').backgroundImage,
          crestArt
            ? `url("${crestArt.currentSrc || crestArt.src}")`
            : getComputedStyle(
                element.querySelector('.lt-tournament-icon [data-atlas-width]') ||
                  element.querySelector('.lt-tournament-icon,.lt-lightning-icon')!
              ).backgroundImage,
        ];
        for (const background of backgrounds) {
          const url = /url\(["']?(.*?)["']?\)/.exec(background)?.[1];
          if (!url) throw new Error('Premium chassis or format art is absent');
          const image = new Image();
          image.src = url;
          await image.decode();
          if (!image.naturalWidth || !image.naturalHeight)
            throw new Error('Premium art did not load');
        }
        return {
          heading: element.textContent,
          backgrounds,
          symbol: element.querySelector('[data-lobby-symbol]')?.getAttribute('data-lobby-symbol'),
          overlayDisplay,
          icon: element
            .querySelector('[data-tournament-icon]')
            ?.getAttribute('data-tournament-icon'),
          filter: getComputedStyle(element, '::before').filter,
        };
      });
      if (mode === 'cash') {
        expect(paint.icon).toBe('lightning');
        // Since #9440 (November 3) cash headings and rows wear the full-color
        // emblems-v2 card artwork, no longer a grayscaled tournament card.
        expect(paint.backgrounds[0]).toContain('chrome-arena-emblems-v2/card');
        expect(paint.filter).toBe('none');
        expect(
          await sampleRow.evaluate((e) => getComputedStyle(e, '::before').backgroundImage)
        ).toContain('chrome-arena-emblems-v2/card');
        await expect
          .poll(() =>
            currentRows.evaluateAll((elements) =>
              elements.every((row) => {
                const value = row.querySelector(
                  '[data-label="Stakes"] .premium-cash-stakes-value'
                ) as HTMLElement | null;
                if (!value) return false;
                const well = value.parentElement!;
                return (
                  value.scrollWidth <= well.clientWidth + 1 &&
                  value.scrollHeight <= well.clientHeight + 1
                );
              })
            )
          )
          .toBe(true);
      }
      if (mode === 'mtt' || mode === 'satellites') {
        const files: Record<string, string> = {
          pko: 'game-card-icons/progressive-ko-v1.webp',
          mystery: 'game-card-icons/mystery-chest-v2.webp',
          turbo: 'game-card-icons/turbo-wordmark-v1.webp',
          hyper: 'game-card-icons/hyper-turbo.png',
          rebuy: 'game-card-icons/rebuy-addon-raised-chip-v1.png',
        };
        expect(paint.backgrounds[1]).toContain(
          files[paint.icon ?? ''] ??
            (paint.symbol ? '/images/throwables/animated/rocket.webp' : 'chrome-arena-emblems-v2/')
        );
      }
      const readableCopy = await sampleRow.evaluate((row) =>
        [
          ...row.querySelectorAll(
            '.premium-cash-style,.lt-name__meta,.lt-name__table,.compact-lobby__meta'
          ),
        ]
          .filter((element) => (element as HTMLElement).offsetWidth > 0)
          .map((element) => ({
            text: element.textContent,
            size: parseFloat(getComputedStyle(element).fontSize),
          }))
      );
      expect(readableCopy.every((copy) => copy.size >= 12)).toBe(true);
      await expect
        .poll(() =>
          currentRows.evaluateAll((elements) =>
            elements.every((row) => {
              const value = row.querySelector(
                '[data-label="Buy-In"] .premium-cash-stakes-value'
              ) as HTMLElement | null;
              if (!value) return true;
              const well = value.parentElement!;
              const valueBox = value.getBoundingClientRect();
              const wellBox = well.getBoundingClientRect();
              return (
                value.scrollWidth <= well.clientWidth + 1 &&
                Math.abs(valueBox.left + valueBox.width / 2 - wellBox.left - wellBox.width / 2) < 1
              );
            })
          )
        )
        .toBe(true);
      await expect
        .poll(() => currentRows.evaluateAll(bodyInkOverflows), {
          message: `${mode} text must fit its native body glass`,
        })
        .toEqual([]);
      appearance.push({ mode, ...paint });
      await sampleRow.scrollIntoViewIfNeeded();
      await expect(sampleRow).toBeInViewport();
      await expect(heading).toBeInViewport();
      await testInfo.attach(`chrome-arena-${mode}-phone.png`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      if (mode === 'cash') {
        await page.setViewportSize({ width: 1280, height: 900 });
        const wideCashRows = page.locator('.lobby-table tr[data-kind="cash"][data-id]:visible');
        await expect(wideCashRows.first()).toBeVisible();
        await expect
          .poll(() => wideCashRows.evaluateAll(bodyInkOverflows), {
            message: 'Desktop cash text must fit its native body glass',
          })
          .toEqual([]);
        expect(
          await wideCashRows
            .locator('.premium-cash-style')
            .evaluateAll((elements) =>
              elements.every((element) => parseFloat(getComputedStyle(element).fontSize) >= 12)
            )
        ).toBe(true);
        await heading.evaluate((element) => element.scrollIntoView({ block: 'center' }));
        await testInfo.attach('chrome-arena-cash-wide.png', {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
        await page.setViewportSize({ width: 390, height: 844 });
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    const wideHeading = page.locator('.lobby-table tr[data-game-heading]').first();
    await wideHeading.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await expect(wideHeading).toBeInViewport();
    expect(
      await page
        .locator('.lobby-table .lt-name__meta,.lobby-table .lt-name__phase')
        .evaluateAll((elements) =>
          elements
            .filter((element) => (element as HTMLElement).offsetWidth > 0)
            .every((element) => parseFloat(getComputedStyle(element).fontSize) >= 12)
        )
    ).toBe(true);
    await testInfo.attach('chrome-arena-mtt-wide.png', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await page.setViewportSize({ width: 390, height: 844 });
    const rows = page.locator('[data-testid="lobby-game-row"][data-kind="mtt"][data-id]:visible');
    const pinDates = await rows.evaluateAll((elements) =>
      elements.map((e) => ({
        id: e.getAttribute('data-id'),
        hostPinned: e.getAttribute('data-host-pinned') === 'true',
        displayedPinned: e.matches('.is-featured'),
        start: e.getAttribute('data-start-time'),
        today: new Date().toLocaleDateString('en-CA'),
        day: new Date(e.getAttribute('data-start-time') || '').toLocaleDateString('en-CA'),
      }))
    );
    expect(
      pinDates.filter((row) => row.hostPinned).length,
      'Live host-selected events are present'
    ).toBeGreaterThan(0);
    expect(
      pinDates
        .filter((row) => row.displayedPinned)
        .map((row) => row.id)
        .sort()
    ).toEqual(
      pinDates
        .filter((row) => row.hostPinned && row.start && row.day === row.today)
        .map((row) => row.id)
        .sort()
    );
    await testInfo.attach('chrome-arena-appearance.json', {
      body: Buffer.from(JSON.stringify({ appearance, pinDates })),
      contentType: 'application/json',
    });
    await expect(rows.first()).toBeVisible({ timeout: 30_000 });
    const snapshot = () =>
      rows.evaluateAll((elements) =>
        elements.map((element) => ({
          id: element.getAttribute('data-id'),
          start: Date.parse(element.getAttribute('data-start-time') ?? ''),
          pinned: element.matches('[data-featured="true"],.is-featured'),
          favorite: Boolean(element.querySelector('button[aria-label="Remove From Favorites"]')),
          // Read the actual rendered sort inputs in the same DOM snapshot as order.
          sortKey: JSON.stringify([
            element.getAttribute('aria-label') ??
              element.querySelector('button[aria-label^="Details: "]')?.getAttribute('aria-label'),
            element.querySelector('[data-label="Buy-In"]')?.textContent?.trim(),
            element
              .querySelector('[data-label="Entries"],[data-label="Players"]')
              ?.textContent?.trim(),
            element.getAttribute('data-start-time'),
            element.matches('[data-featured="true"],.is-featured'),
          ]),
        }))
      );
    const chooseSort = async (label: string) => {
      await page.getByRole('button', { name: 'Filters And Sort', exact: true }).click();
      const filters = page.getByRole('dialog', { name: 'Game Filters', exact: true });
      const choice = filters.getByRole('button', { name: label, exact: true });
      await choice.click();
      await expect(choice).toHaveAttribute('aria-pressed', 'true');
      await filters.getByRole('button', { name: 'Close Game Filters', exact: true }).click();
      await expect(filters).toBeHidden();
    };
    await chooseSort('Stakes: High To Low');
    const before = await snapshot();
    expect(before.filter((row) => row.favorite)).toEqual([]);
    const ordinary = before.filter((row) => !row.pinned);
    expect(
      ordinary.length,
      'The live schedule needs two ordinary events for promotion'
    ).toBeGreaterThan(1);
    // A distant occurrence disappears when starred. Choose one that will stay
    // scheduled and visible through sorting, reload, and UI cleanup.
    const now = Date.now();
    const candidate = ordinary
      .filter(
        (row) =>
          row.start > now + testInfo.timeout && row.start <= now + FAVORITE_DISPLAY_HORIZON_MS
      )
      .at(-1);
    expect(
      candidate?.id,
      'A scheduled ordinary MTT must remain visible for the favorite journey'
    ).toBeTruthy();
    const chosen = candidate!.id!;
    expect(chosen).toMatch(/^[0-9a-f-]{36}$/i);
    // data-id belongs to the row itself, so address it directly rather than a descendant.
    const selected = () =>
      page.locator(`[data-testid="lobby-game-row"][data-id="${chosen}"]:visible`);
    // Saved only once the account answers that it holds the choice.
    const saveChoice = (enabled: boolean) =>
      page.waitForResponse((response) => favoriteSaveAccepted(response, owner, chosen, enabled));
    const phaseEvidence: Array<{ phase: string; rows: Awaited<ReturnType<typeof snapshot>> }> = [];
    // A star follows the GAME (migration 20261105183133) and, since #9597
    // (Dan 2026-11-05 17:07 Chicago), a starred scheduled MTT never jumps the
    // clock: it keeps its place in the board's chosen order. So a starred
    // board reads in the same order as the unstarred one under the same sort,
    // with the chosen run marked. Live player-count changes may legitimately
    // move other rows; compare peers whose rendered sort inputs stayed unchanged.
    // Only tournaments not yet started are compared: a running event reorders
    // on current_players, which its rendered Entries cell does not show. The
    // clock is read right after the DOM read, so an event that started during
    // the read is left out rather than compared.
    type Snapshot = Awaited<ReturnType<typeof snapshot>>;
    const sameOrder = (current: Snapshot, reference: Snapshot) =>
      sameUnchangedLobbyOrder(current, reference, chosen, Date.now());
    const assertStarredInPlace = async (phase: string, reference?: Snapshot) => {
      await expect
        .poll(async () => {
          const current = await snapshot();
          const chosenRow = current.find((row) => row.id === chosen);
          return Boolean(chosenRow?.favorite) && (!reference || sameOrder(current, reference));
        })
        .toBe(true);
      phaseEvidence.push({ phase, rows: await snapshot() });
    };
    let favoriteAttempted = false;
    let journeyError: unknown;
    let cleanupFailure: unknown;
    try {
      const originalUrl = page.url();
      const saved = saveChoice(true);
      favoriteAttempted = true;
      await selected().getByRole('button', { name: 'Add To Favorites', exact: true }).click();
      await saved;
      expect(page.url()).toBe(originalUrl);
      await assertStarredInPlace('starred', before);
      await chooseSort('Most Players');
      await assertStarredInPlace('players-descending');
      await chooseSort('Stakes: High To Low');
      await assertStarredInPlace('buy-in-descending', before);
      const readback = page.waitForResponse(isFavoritesRead);
      await page.reload({ waitUntil: 'domcontentloaded' });
      const persistedResponse = await readback;
      expect(await requestOwner(persistedResponse.request())).toBe(owner);
      const persisted = (await favoritesRead(persistedResponse))!;
      expect(persisted.find((row) => row.game_id === chosen)?.active).toBe(true);
      await expect(selected()).toBeVisible({ timeout: 30_000 });
      // The saved sort and the star both come back from the account.
      await assertStarredInPlace('reloaded-server-readback', before);
      await selected().evaluate((element) => element.scrollIntoView({ block: 'center' }));
      await expect(selected()).toBeInViewport();
      await testInfo.attach('tournament-favorite-starred-tier.png', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      const removed = saveChoice(false);
      await selected().getByRole('button', { name: 'Remove From Favorites', exact: true }).click();
      await removed;
      await expect(
        selected().getByRole('button', { name: 'Add To Favorites', exact: true })
      ).toBeVisible();
      // Unstarred, unchanged peers retain their original relative order.
      await expect.poll(async () => sameOrder(await snapshot(), before)).toBe(true);
      expect((await snapshot()).filter((row) => row.favorite)).toEqual([]);
      // The unfavorite is the account's record too: after a reload the game is
      // kept as unstarred (not forgotten) and nothing is starred.
      const unstarredRead = page.waitForResponse(isFavoritesRead);
      await page.reload({ waitUntil: 'domcontentloaded' });
      const unstarred = (await favoritesRead(await unstarredRead))!;
      expect(unstarred.find((row) => row.game_id === chosen)?.active).toBe(false);
      expect(unstarred.filter((row) => row.active)).toEqual([]);
      await expect(selected()).toBeVisible({ timeout: 30_000 });
      expect((await snapshot()).filter((row) => row.favorite)).toEqual([]);
      expect(participation).toEqual([]);
      await testInfo.attach('tournament-favorite-priority.json', {
        body: Buffer.from(
          JSON.stringify({
            chosen,
            initialFavoritesEmpty: true,
            phases: phaseEvidence,
            participation,
          })
        ),
        contentType: 'application/json',
      });
      await testInfo.attach('tournament-favorite-priority.png', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    } catch (error) {
      journeyError = error;
    } finally {
      // A failed assertion must not leave this account's star active for the
      // next browser. Read the account first, then use its normal UI door.
      if (favoriteAttempted) {
        try {
          const cleanupRead = page.waitForResponse(isFavoritesRead);
          await page.reload({ waitUntil: 'domcontentloaded' });
          const cleanupResponse = await cleanupRead;
          expect(await requestOwner(cleanupResponse.request())).toBe(owner);
          const cleanupState = (await favoritesRead(cleanupResponse))!;
          if (cleanupState.some((row) => row.game_id === chosen && row.active)) {
            await openLobbyGameSection(page, 'MTT');
            await page.getByRole('tab', { name: lobbyTabLabel('MTT'), exact: true }).click();
            const accepted = saveChoice(false);
            await selected()
              .getByRole('button', { name: 'Remove From Favorites', exact: true })
              .click();
            await accepted;
            const verifyRead = page.waitForResponse(isFavoritesRead);
            await page.reload({ waitUntil: 'domcontentloaded' });
            const verified = (await favoritesRead(await verifyRead))!;
            expect(verified.find((row) => row.game_id === chosen)?.active).toBe(false);
          }
        } catch (cleanupError) {
          cleanupFailure = cleanupError;
        }
      }
    }
    if (journeyError && cleanupFailure)
      throw new AggregateError(
        [journeyError, cleanupFailure],
        'Favorite Journey And Cleanup Failed'
      );
    if (journeyError) throw journeyError;
    if (cleanupFailure) throw cleanupFailure;
  });

  test('the footer frame sits on the bottom edge with nothing under it', async ({ page }) => {
    await openLobby(page);
    /* Two landmarks share this name on a club lobby: the arena boundary's
       "Choose Arena" nav inside the page, and the footer. The footer is the
       one that carries the role-scoped controls. */
    const nav = page
      .getByRole('navigation', { name: 'Poker Arena' })
      .filter({ has: page.locator('[data-footer-control]') });
    await expect(nav).toHaveCount(1);
    await expect(nav).toBeVisible();
    await expect(nav).toHaveCSS('position', 'fixed');
    // Resolve the approved role-specific artwork before measuring. The live
    // list can reflow between Playwright calls, so visibility, the actual end
    // and painted-frame geometry must be read together in one browser turn.
    const doors = nav.locator('[data-footer-doors]');
    await expect(doors).toHaveCount(1);
    await expect(doors).toHaveAttribute('data-footer-doors', /^(member|operator)$/);
    const kind = await doors.getAttribute('data-footer-doors');
    const baseFrame =
      kind === 'member' ? 'club-arena-footer-player-v3.webp' : 'club-arena-footer-v5.webp';
    const artwork = doors.locator('..');
    await expect(artwork).toHaveCount(1);
    await expect(artwork.locator(`picture > img[src$="/${baseFrame}"]`)).toHaveCount(1);
    await expect
      .poll(
        () =>
          nav.evaluate((bar) => {
            const root = document.documentElement;
            window.scrollTo(0, root.scrollHeight);
            const atEnd = window.scrollY >= root.scrollHeight - window.innerHeight - 1;
            const shown = bar.getAttribute('data-footer-hidden') === 'false';
            const frame = bar.querySelector('[data-footer-doors]')?.parentElement;
            if (!atEnd || !shown || !frame) return Number.POSITIVE_INFINITY;
            const probe = document.createElement('div');
            probe.style.cssText =
              'position:fixed;bottom:0;left:0;width:1px;height:1px;pointer-events:none';
            document.body.appendChild(probe);
            const edge = probe.getBoundingClientRect().bottom;
            const painted = frame.getBoundingClientRect();
            probe.remove();
            return Math.abs(painted.bottom - edge);
          }),
        {
          message:
            'visible painted footer frame touches the bottom edge at the actual end of the lobby',
          timeout: 10_000,
          intervals: [300, 300, 500, 1_000],
        }
      )
      .toBeLessThan(1);
  });
  test('player preferences save automatically and survive reload and reconnect', async ({
    page,
  }) => {
    await page.goto('settings', { waitUntil: 'domcontentloaded' });
    const volume = page.getByRole('slider', { name: 'Sound Volume', exact: true });
    await expect(volume).toBeVisible({ timeout: 30_000 });
    const original = await volume.inputValue();
    const chosen = original === '23' ? '24' : '23';
    const save = page.waitForResponse(
      (response) =>
        response.url().includes('/rpc/fn_patch_account_settings') &&
        response.ok() &&
        response.request().postDataJSON()?.p_settings_patch?.soundVolume === Number(chosen)
    );
    await volume.evaluate((input: HTMLInputElement, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, chosen);
    await save;
    await expect(page.getByText('All Visible Controls Are Saved.', { exact: true })).toBeVisible();
    try {
      await page.context().setOffline(true);
      await expect(volume).toHaveValue(chosen);
    } finally {
      await page.context().setOffline(false);
    }
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(volume).toHaveValue(chosen, { timeout: 30_000 });
    const restore = page.waitForResponse(
      (response) =>
        response.url().includes('/rpc/fn_patch_account_settings') &&
        response.ok() &&
        response.request().postDataJSON()?.p_settings_patch?.soundVolume === Number(original)
    );
    await volume.evaluate((input: HTMLInputElement, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, original);
    await restore;

    await page.goto('notifications', { waitUntil: 'domcontentloaded' });
    const unread = page
      .getByRole('group', { name: 'Filter Notifications' })
      .getByRole('button', { name: /^Unread/ });
    await expect(unread).toBeVisible({ timeout: 30_000 });
    const preferenceOwner = await readLobbyPreferenceOwner(page);
    const preferenceKey = 'NotificationsPage:filter:global';
    const filterSaved = page.waitForResponse((response) =>
      pageSaveAccepted(response, preferenceOwner, preferenceKey, 'unread')
    );
    await unread.click();
    await filterSaved;
    const readback = page.waitForResponse(
      (response) =>
        response.url().includes('/rest/v1/user_page_preferences') &&
        response.request().method() === 'GET' &&
        new URL(response.url()).searchParams.get('user_id') === `eq.${preferenceOwner}` &&
        new URL(response.url()).searchParams.get('preference_key') === `eq.${preferenceKey}` &&
        response.ok()
    );
    await page.reload({ waitUntil: 'domcontentloaded' });
    const row = await (await readback).json();
    expect(row?.value ?? row?.[0]?.value).toBe('unread');
    await expect(unread).toHaveAttribute('aria-pressed', 'true');

    const all = page
      .getByRole('group', { name: 'Filter Notifications' })
      .getByRole('button', { name: /^All/ });
    const intentKey = `ca_table_setting_intent:${preferenceOwner}:page:${preferenceKey}`;
    const recovered = page.waitForResponse((response) =>
      pageSaveAccepted(response, preferenceOwner, preferenceKey, 'all')
    );
    try {
      await page.context().setOffline(true);
      const offlineStarted = await page.evaluate(() => performance.now());
      await all.click();
      await expect(all).toHaveAttribute('aria-pressed', 'true');
      // Known-offline browsers need not emit a failed HTTP request. The actual
      // contract is a durable choice, then its owned save on reconnect.
      await expect
        .poll(() =>
          page.evaluate((key) => {
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw)?.value : null;
          }, intentKey)
        )
        .toBe('all');
      // Stay offline beyond the existing 500ms save debounce so this proves
      // reconnect continuation rather than an ordinary timer firing online.
      await expect
        .poll(() =>
          page.evaluate(
            (started) => navigator.onLine === false && performance.now() - started >= 600,
            offlineStarted
          )
        )
        .toBe(true);
      await expect(all).toHaveAttribute('aria-pressed', 'true');
    } finally {
      await page.context().setOffline(false);
    }
    await recovered;
    await expect(all).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), intentKey))
      .toBeNull();
    const recoveredReadback = page.waitForResponse(
      (response) =>
        response.url().includes('/rest/v1/user_page_preferences') &&
        response.request().method() === 'GET' &&
        new URL(response.url()).searchParams.get('user_id') === `eq.${preferenceOwner}` &&
        new URL(response.url()).searchParams.get('preference_key') === `eq.${preferenceKey}` &&
        response.ok()
    );
    await page.reload({ waitUntil: 'domcontentloaded' });
    const recoveredRow = await (await recoveredReadback).json();
    expect(recoveredRow?.value ?? recoveredRow?.[0]?.value).toBe('all');
    await expect(all).toHaveAttribute('aria-pressed', 'true');
  });
});

const preferenceLifecycleTest = test.extend<{ preferenceAccount: TemporaryCustomizationAccount }>({
  preferenceAccount: [
    async ({ baseURL }, provide, testInfo) => {
      if (!baseURL) throw new Error('Configured BASE_URL required');
      const environment = requireCustomizationCertificationEnvironment();
      const account = await createTemporaryCustomizationAccount(
        environment,
        'preferences-lifecycle',
        0
      );
      try {
        await testInfo.attach('preference-account-owner.json', {
          body: Buffer.from(JSON.stringify({ ownerId: account.id })),
          contentType: 'application/json',
        });
        await provide(account);
      } finally {
        // The test SDK auth lock stalled a prior teardown. A fresh anonymous
        // client lets the original guarded cleanup retire this owner's sessions.
        const cleanupClient = createClient(environment.supabaseUrl, environment.publishableKey, {
          auth: {
            storageKey: `preference-cleanup:${account.id}`,
            persistSession: false,
            autoRefreshToken: false,
            detectSessionInUrl: false,
          },
        });
        await cleanupTemporaryCustomizationAccount(environment, {
          ...account,
          client: cleanupClient,
        });
        await testInfo.attach('preference-account-cleanup.json', {
          body: Buffer.from(JSON.stringify({ ownerId: account.id, cleanupVerified: true })),
          contentType: 'application/json',
        });
      }
    },
    // The guarded cleanup can wait on a real freeze; preserve its existing allowance.
    { timeout: 120_000 + CLEANUP_FREEZE_ALLOWANCE_MS },
  ],
  page: [
    async ({ browser, baseURL, preferenceAccount }, provide, testInfo) => {
      if (!baseURL) throw new Error('Configured BASE_URL required');
      const owned = await openFreshPreferenceDevice(browser, baseURL, preferenceAccount);
      // Own contexts do not inherit global setup's passive navigation observer.
      // Retain evidence for this original attempt without another navigation.
      const observation = observeSetupFailure(
        owned.page,
        baseURL,
        process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
      );
      try {
        try {
          await owned.page.goto('settings', { waitUntil: 'domcontentloaded' });
          observation.stage('terms');
          await ensureAcceptedTerms(owned.page);
          observation.stage('profile');
          await ensurePlayableProfile(owned.page);
          await acknowledgePreferenceWelcome(owned.page);
        } catch (error) {
          try {
            await testInfo.attach('owned-preference-setup-failure.json', {
              contentType: 'application/json',
              body: Buffer.from(JSON.stringify(observation.snapshot())),
            });
          } catch (attachmentError) {
            throw new AggregateError(
              [error, attachmentError],
              'Preference setup and evidence attachment failed.'
            );
          }
          throw error;
        }
        observation.dispose();
        await provide(owned.page);
      } finally {
        observation.dispose();
        await owned.context.close();
      }
    },
    { timeout: 120_000 },
  ],
});

preferenceLifecycleTest.describe('owned preference lifecycle', () => {
  preferenceLifecycleTest.describe.configure({ timeout: 300_000 });
  preferenceLifecycleTest(
    'all visible settings and category filters survive UI logout and a fresh device',
    async ({ page, preferenceAccount }, testInfo) => {
      test.setTimeout(300_000);
      await page.goto('settings', { waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('checkbox', { name: 'Sound Effects', exact: true })).toBeVisible({
        timeout: 30_000,
      });
      const controls: Record<string, boolean | string> = {};
      const settingKeys: Record<string, string> = {
        'Sound Effects': 'soundEnabled',
        'Four-Color Deck': 'fourColorDeck',
        'Announcement Ticker': 'showTicker',
        'Show Pot Odds': 'showPotOdds',
        'Tournament Reminders': 'tournamentReminders',
        'Club Activity': 'clubActivity',
        'Achievement Unlocked': 'achievementNotifications',
        'Friend Alerts': 'friendAlerts',
        'Settlement Alerts': 'settlementAlerts',
        'Share Usage Analytics': 'shareAnalytics',
      };
      for (const checkbox of await page.getByRole('checkbox').all()) {
        if (!(await checkbox.isVisible())) continue;
        const label = await checkbox.getAttribute('aria-label');
        if (!label || !settingKeys[label]) throw new Error('Unmapped visible Settings checkbox');
        const target = !(await checkbox.isChecked());
        const saved = page.waitForResponse(
          (response) =>
            response.url().includes('/rpc/fn_patch_account_settings') &&
            response.ok() &&
            response.request().postDataJSON()?.p_settings_patch?.[settingKeys[label]] === target,
          { timeout: 45_000 }
        );
        await checkbox.locator('..').click();
        await expect(checkbox).toBeChecked({ checked: target });
        await saved;
        controls[label] = target;
        await expect(
          page.getByText('All Visible Controls Are Saved.', { exact: true })
        ).toBeVisible();
      }
      for (const [label, value] of [
        ['Theme', 'light'],
        ['Animation Speed', 'slow'],
      ]) {
        const select = page.getByRole('combobox', { name: label, exact: true });
        const target =
          (await select.inputValue()) === value ? (label === 'Theme' ? 'dark' : 'fast') : value;
        const key = label === 'Theme' ? 'theme' : 'animationSpeed';
        const saved = page.waitForResponse(
          (response) =>
            response.url().includes('/rpc/fn_patch_account_settings') &&
            response.ok() &&
            response.request().postDataJSON()?.p_settings_patch?.[key] === target,
          { timeout: 45_000 }
        );
        await select.selectOption(target);
        await saved;
        controls[label] = target;
        await expect(
          page.getByText('All Visible Controls Are Saved.', { exact: true })
        ).toBeVisible();
      }
      await page.goto('achievements', { waitUntil: 'domcontentloaded' });
      const category = page
        .getByRole('group', { name: 'Achievement Category' })
        .getByRole('button', { name: /^Social \(/ });
      await category.click();
      await expect(category).toHaveAttribute('aria-pressed', 'true');
      const fresh = await logoutAndOpenFreshPreferenceDevice(
        page,
        testInfo.project.use.baseURL!,
        preferenceAccount
      );
      try {
        await expect
          .poll(async () => {
            const row = await fresh.client
              .from('user_page_preferences')
              .select('value')
              .eq('user_id', fresh.ownerId)
              .eq('preference_key', 'achievements:category:global')
              .maybeSingle();
            if (row.error) return null;
            return row.data?.value;
          })
          .toBe('social');
        const profile = await fresh.client
          .from('profiles')
          .select('settings')
          .eq('id', fresh.ownerId)
          .maybeSingle();
        expect(profile.error).toBeNull();
        for (const [label, value] of Object.entries(controls))
          expect(
            profile.data?.settings[
              settingKeys[label] || (label === 'Theme' ? 'theme' : 'animationSpeed')
            ],
            label
          ).toBe(value);
        await fresh.page.goto('settings', { waitUntil: 'domcontentloaded' });
        await acknowledgePreferenceWelcome(fresh.page);
        for (const [label, value] of Object.entries(controls)) {
          if (typeof value === 'boolean')
            await expect(
              fresh.page.getByRole('checkbox', { name: label, exact: true })
            ).toBeChecked({
              checked: value,
              timeout: 30_000,
            });
          else
            await expect(
              fresh.page.getByRole('combobox', { name: label, exact: true })
            ).toHaveValue(value, { timeout: 30_000 });
        }
        await fresh.page.goto('achievements', { waitUntil: 'domcontentloaded' });
        await expect(
          fresh.page
            .getByRole('group', { name: 'Achievement Category' })
            .getByRole('button', { name: /^Social \(/ })
        ).toHaveAttribute('aria-pressed', 'true');
        await testInfo.attach('account-settings-fresh-device-proof.json', {
          body: Buffer.from(
            JSON.stringify({
              ownerId: fresh.ownerId,
              controls,
              accountSettingsReadback: Object.fromEntries(
                Object.keys(controls).map((label) => [
                  label,
                  profile.data?.settings[
                    settingKeys[label] || (label === 'Theme' ? 'theme' : 'animationSpeed')
                  ],
                ])
              ),
              category: 'social',
              authOnlyContext: true,
              logout: 'real-ui',
              hardwareConsent: 'not requested by visible controls',
            })
          ),
          contentType: 'application/json',
        });
      } finally {
        await fresh.context.close();
      }
    }
  );

  preferenceLifecycleTest(
    'club advanced seats and Players heading survive logout and an empty-device context',
    async ({ page, preferenceAccount }, testInfo) => {
      test.setTimeout(300_000);
      await ensureClubMembership(page, testInfo.project.use.baseURL!, CLUB_ID);
      await page.goto(`clubs/${CLUB_ID}`, { waitUntil: 'domcontentloaded' });
      await prepareCashLobbyActions(page);
      await openLobbyGameSection(page, 'HOLDEM');
      const tabs = page.getByRole('tablist', { name: 'Game Type', exact: true });
      await tabs.getByRole('tab', { name: lobbyTabLabel('HOLDEM'), exact: true }).click();
      await expect(
        tabs.getByRole('tab', { name: lobbyTabLabel('HOLDEM'), exact: true })
      ).toHaveAttribute('aria-selected', 'true');
      const exactUrl = page.url();
      await page.getByRole('button', { name: 'Filters And Sort', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Game Filters', exact: true });
      const seats = dialog.getByRole('slider', { name: 'Minimum Seats', exact: true });
      await expect(seats).toBeVisible();
      const original = await seats.inputValue();
      const chosen = original === '3' ? '4' : '3';
      // The account holds the new seat minimum for the Hold'em filters.
      const seatOwner = await readLobbyPreferenceOwner(page);
      const saved = page.waitForResponse(
        async (response) => {
          const change = (
            response.request().method() === 'POST' &&
            response.url().includes('/rest/v1/rpc/fn_save_lobby_preferences')
              ? response.request().postDataJSON()?.p_changes
              : null
          )?.find?.((c: { field?: string }) => c?.field === 'filters.HOLDEM');
          return (
            change?.value?.seatMin === Number(chosen) &&
            (await lobbySaveAccepted(response, seatOwner, CLUB_ID, 'filters.HOLDEM', change.value))
          );
        },
        { timeout: 45_000 }
      );
      await seats.evaluate((input: HTMLInputElement, value) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          input,
          value
        );
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }, chosen);
      await saved;
      await dialog.getByRole('button', { name: 'Close Game Filters', exact: true }).click();
      // STREAMLINED CHROME (#12582): a phone sorts from the visible Sort line
      // above the list; the column strip is visually hidden there. Most
      // Players is the Players heading sort (lobbySortBridge), saved to the
      // same account key, and the hidden strip still reports it as aria-sort.
      const sortLine = page.getByRole('button', { name: /^Sort:/ });
      await expect(sortLine).toBeVisible();
      await sortLine.click();
      await page
        .getByRole('group', { name: 'Sort Games Options', exact: true })
        .getByRole('button', { name: 'Most Players', exact: true })
        .click();
      await expect(sortLine).toContainText('Players');
      const players = page
        .locator('.compact-lobby')
        .getByRole('columnheader', { name: /^Players/ });
      await expect(players).toHaveAttribute('aria-sort', 'descending');
      const direction = await players.getAttribute('aria-sort');
      expect(['ascending', 'descending']).toContain(direction);
      const fresh = await logoutAndOpenFreshPreferenceDevice(
        page,
        testInfo.project.use.baseURL!,
        preferenceAccount
      );
      try {
        await expect
          .poll(async () => {
            const row = await fresh.client
              .from('user_lobby_filters')
              .select('filters')
              .eq('user_id', fresh.ownerId)
              .eq('club_id', CLUB_ID)
              .maybeSingle();
            return row.error ? null : row.data?.filters?.HOLDEM?.seatMin;
          })
          .toBe(Number(chosen));
        const sortKey = `lobby:headingSort:HOLDEM:${CLUB_ID}`;
        await expect
          .poll(async () => {
            const row = await fresh.client
              .from('user_page_preferences')
              .select('value')
              .eq('user_id', fresh.ownerId)
              .eq('preference_key', sortKey)
              .maybeSingle();
            return row.error ? null : row.data?.value;
          })
          .toEqual({
            key: 'players',
            dir: direction === 'ascending' ? 'asc' : 'desc',
            chosen: true,
          });
        await fresh.page.goto(exactUrl, { waitUntil: 'domcontentloaded' });
        await acknowledgePreferenceWelcome(fresh.page);
        await prepareCashLobbyActions(fresh.page);
        await expect(fresh.page).toHaveURL(exactUrl);
        await openLobbyGameSection(fresh.page, 'HOLDEM');
        await expect(
          fresh.page.getByRole('tab', { name: lobbyTabLabel('HOLDEM'), exact: true })
        ).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });
        await expect(
          fresh.page.locator('.compact-lobby').getByRole('columnheader', { name: /^Players/ })
        ).toHaveAttribute('aria-sort', direction!, { timeout: 30_000 });
        await fresh.page.getByRole('button', { name: 'Filters And Sort', exact: true }).click();
        await expect(
          fresh.page
            .getByRole('dialog', { name: 'Game Filters', exact: true })
            .getByRole('slider', { name: 'Minimum Seats', exact: true })
        ).toHaveValue(chosen, { timeout: 30_000 });
        const filterReadback = await fresh.client
          .from('user_lobby_filters')
          .select('filters')
          .eq('user_id', fresh.ownerId)
          .eq('club_id', CLUB_ID)
          .maybeSingle();
        const headingReadback = await fresh.client
          .from('user_page_preferences')
          .select('value')
          .eq('user_id', fresh.ownerId)
          .eq('preference_key', sortKey)
          .maybeSingle();
        expect(filterReadback.error).toBeNull();
        expect(headingReadback.error).toBeNull();
        await testInfo.attach('club-filter-fresh-device-proof.json', {
          body: Buffer.from(
            JSON.stringify({
              ownerId: fresh.ownerId,
              clubId: CLUB_ID,
              exactUrl,
              category: 'HOLDEM',
              minimumSeats: Number(chosen),
              sortKey,
              direction,
              accountFilterReadback: filterReadback.data?.filters.HOLDEM,
              accountHeadingReadback: headingReadback.data?.value,
              authOnlyContext: true,
              logout: 'real-ui',
            })
          ),
          contentType: 'application/json',
        });
      } finally {
        await fresh.context.close();
      }
    }
  );
});

preferenceLifecycleTest(
  'table toggle preferences survive UI logout and a cache-empty device',
  async ({ page, preferenceAccount }, testInfo) => {
    test.setTimeout(300_000);
    await page.goto('settings', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Open Menu', exact: true }).click();
    await page.getByRole('button', { name: 'Table Settings', exact: true }).click();
    const panel = page.locator('.tsp-inline');
    await expect(panel).toHaveAttribute('aria-busy', 'false', { timeout: 45_000 });
    const choices: Record<string, boolean> = {};
    const labels: Record<string, string> = {};
    for (const control of await panel.getByRole('switch').all()) {
      if ((await control.getAttribute('data-vip-gated')) === 'true') continue;
      const labelId = await control.getAttribute('aria-labelledby');
      if (!labelId?.startsWith('table-setting-') || !labelId.endsWith('-label'))
        throw new Error('Unknown table preference owner');
      const key = labelId.slice('table-setting-'.length, -'-label'.length);
      const target = (await control.getAttribute('aria-checked')) !== 'true';
      const save = page.waitForResponse(
        (response) =>
          response.url().includes('/rest/v1/user_table_settings') &&
          response.request().method() === 'POST' &&
          response.ok() &&
          response.request().postDataJSON()?.[key] === target,
        { timeout: 45_000 }
      );
      await control.click();
      await save;
      await expect(control).toHaveAttribute('aria-checked', String(target));
      choices[key] = target;
      labels[key] = (await page.locator(`[id="${labelId}"]`).innerText()).trim();
    }
    expect(Object.keys(choices).length).toBeGreaterThan(0);
    const fresh = await logoutAndOpenFreshPreferenceDevice(
      page,
      testInfo.project.use.baseURL!,
      preferenceAccount
    );
    try {
      await fresh.page.goto('settings', { waitUntil: 'domcontentloaded' });
      await acknowledgePreferenceWelcome(fresh.page);
      await fresh.page.getByRole('button', { name: 'Open Menu', exact: true }).click();
      await fresh.page.getByRole('button', { name: 'Table Settings', exact: true }).click();
      const row = await fresh.client
        .from('user_table_settings')
        .select('*')
        .eq('user_id', fresh.ownerId)
        .maybeSingle();
      expect(row.error).toBeNull();
      for (const [key, value] of Object.entries(choices)) {
        expect(row.data?.[key], key).toBe(value);
        await expect(
          fresh.page
            .locator('.tsp-inline')
            .locator(`[role="switch"][aria-labelledby="table-setting-${key}-label"]`)
        ).toHaveAttribute('aria-checked', String(value), { timeout: 30_000 });
      }
      await testInfo.attach('table-toggle-fresh-device-proof.json', {
        body: Buffer.from(
          JSON.stringify({
            ownerId: fresh.ownerId,
            choices,
            labels,
            authOnlyContext: true,
            logout: 'real-ui',
          })
        ),
        contentType: 'application/json',
      });
    } finally {
      await fresh.context.close();
    }
  }
);

preferenceLifecycleTest(
  'stats workspace autosaves independent preferences through UI logout and a fresh device',
  async ({ page, preferenceAccount }, testInfo) => {
    test.setTimeout(300_000);
    const table = 'ca_stats_workspace_preferences';
    const ownerId = preferenceAccount.id;
    const safePreferenceResponses: Array<Record<string, unknown>> = [];
    page.on('response', (response) => {
      const request = response.request();
      if (!['POST', 'PATCH', 'PUT'].includes(request.method())) return;
      let body: Record<string, unknown>;
      try {
        const raw = request.postDataJSON();
        body = Array.isArray(raw) && raw.length === 1 ? raw[0] : raw;
      } catch {
        return;
      }
      if (!body || (body.user_id && body.user_id !== ownerId)) return;
      const preferences = Object.fromEntries(
        Object.entries(body).filter(([key]) =>
          [
            'dashboard_layout',
            'privacy_presentation_mode',
            'p_dashboard_layout',
            'p_privacy_presentation_mode',
          ].includes(key)
        )
      );
      if (!Object.keys(preferences).length) return;
      safePreferenceResponses.push({
        method: request.method(),
        path: new URL(response.url()).pathname,
        status: response.status(),
        preferences,
      });
    });
    const attachSafeResponses = () =>
      testInfo.attach('stats-workspace-preference-response-metadata.json', {
        body: Buffer.from(JSON.stringify(safePreferenceResponses)),
        contentType: 'application/json',
      });
    const read = async (client: typeof preferenceAccount.client) => {
      const result = await client
        .from(table)
        .select('dashboard_layout, privacy_presentation_mode')
        .eq('user_id', ownerId)
        .single();
      expect(result.error).toBeNull();
      return result.data;
    };
    // Exercise authenticated REST/RLS partial upserts independently of the UI:
    // each omitted column must retain the other device's recorded choice.
    for (const patch of [
      {
        user_id: ownerId,
        dashboard_layout: ['overview', 'hands'],
        privacy_presentation_mode: true,
      },
      { user_id: ownerId, dashboard_layout: ['performance', 'overview'] },
    ]) {
      const result = await preferenceAccount.client
        .from(table)
        .upsert(patch, { onConflict: 'user_id' });
      expect(result.error).toBeNull();
    }
    expect(await read(preferenceAccount.client)).toEqual({
      dashboard_layout: ['performance', 'overview'],
      privacy_presentation_mode: true,
    });
    const privacyPatch = await preferenceAccount.client
      .from(table)
      .upsert({ user_id: ownerId, privacy_presentation_mode: false }, { onConflict: 'user_id' });
    expect(privacyPatch.error).toBeNull();
    expect(await read(preferenceAccount.client)).toEqual({
      dashboard_layout: ['performance', 'overview'],
      privacy_presentation_mode: false,
    });

    await page.goto('stats?tab=workspace', { waitUntil: 'domcontentloaded' });
    const zones = page.getByLabel('Dashboard Zones', { exact: true });
    await expect(zones).toHaveValue(/^performance, overview,/, { timeout: 45_000 });
    await zones.fill('over');
    expect(await read(preferenceAccount.client)).toEqual({
      dashboard_layout: ['performance', 'overview'],
      privacy_presentation_mode: false,
    });
    const layoutSave = page.waitForResponse(
      (response) => {
        if (
          !response.url().includes(`/rest/v1/${table}`) ||
          response.request().method() !== 'POST' ||
          !response.ok()
        )
          return false;
        const raw = response.request().postDataJSON();
        const body = Array.isArray(raw) && raw.length === 1 ? raw[0] : raw;
        return (
          JSON.stringify(body?.dashboard_layout) === JSON.stringify(['hands', 'overview']) &&
          !Object.hasOwn(body, 'privacy_presentation_mode')
        );
      },
      { timeout: 45_000 }
    );
    await zones.fill('hands, overview');
    await layoutSave.catch(async (error) => {
      await attachSafeResponses();
      throw error;
    });
    await expect(page.getByText('Preference Saved.', { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    expect(await read(preferenceAccount.client)).toEqual({
      dashboard_layout: ['hands', 'overview'],
      privacy_presentation_mode: false,
    });
    const privacyButton = page.getByRole('button', { name: 'Use Presentation Mode', exact: true });
    await privacyButton.scrollIntoViewIfNeeded({ timeout: 15_000 });
    const privacySave = page.waitForResponse(
      (response) => {
        if (
          !response.url().includes(`/rest/v1/${table}`) ||
          response.request().method() !== 'POST' ||
          !response.ok()
        )
          return false;
        const raw = response.request().postDataJSON();
        const body = Array.isArray(raw) && raw.length === 1 ? raw[0] : raw;
        return body?.privacy_presentation_mode === true && !Object.hasOwn(body, 'dashboard_layout');
      },
      { timeout: 45_000 }
    );
    await Promise.all([
      privacySave,
      (async () => {
        await privacyButton.click({ timeout: 15_000 });
        await expect(
          page.getByRole('button', { name: 'Show Full Detail', exact: true })
        ).toBeVisible({ timeout: 15_000 });
      })(),
    ]).catch(async (error) => {
      await attachSafeResponses();
      throw error;
    });
    await attachSafeResponses();
    expect(await read(preferenceAccount.client)).toEqual({
      dashboard_layout: ['hands', 'overview'],
      privacy_presentation_mode: true,
    });
    const fresh = await logoutAndOpenFreshPreferenceDevice(
      page,
      testInfo.project.use.baseURL!,
      preferenceAccount
    );
    try {
      await fresh.page.goto('stats?tab=workspace', { waitUntil: 'domcontentloaded' });
      await acknowledgePreferenceWelcome(fresh.page);
      await expect(fresh.page.getByLabel('Dashboard Zones', { exact: true })).toHaveValue(
        /^hands, overview,/,
        { timeout: 45_000 }
      );
      await expect(
        fresh.page.getByRole('button', { name: 'Show Full Detail', exact: true })
      ).toBeVisible();
      const persisted = await read(fresh.client);
      expect(persisted).toEqual({
        dashboard_layout: ['hands', 'overview'],
        privacy_presentation_mode: true,
      });
      await testInfo.attach('stats-workspace-fresh-device-proof.json', {
        body: Buffer.from(
          JSON.stringify({
            ownerId,
            persisted,
            independentAuthenticatedPartialWrites: true,
            validLayoutAutosave: true,
            invalidPartialTypingIgnored: true,
            authOnlyContext: true,
            logout: 'real-ui',
          })
        ),
        contentType: 'application/json',
      });
    } finally {
      await fresh.context.close();
    }
  }
);
