import { registerMissionTextReflowCases } from './css/missionTextReflowCases';
import { lobbyAllStatusesLabel, lobbySectionTabLabels, lobbyTabLabel } from './support/lobbyGameTabs';
registerMissionTextReflowCases();
import { registerLobbyGameSectionsCases } from './support/lobbyGameSectionsCases';
import { lobbyGameSectionsFixture } from './helpers/lobby-game-sections-fixture.mjs';
registerLobbyGameSectionsCases(lobbyGameSectionsFixture);
import { registerCssPreloadRetryCase } from './css/vite-css-preload-retry.fixture';
import { tournamentScrollFeedbackFixture } from './helpers/tournament-scroll-feedback.mjs';
import { registerInitialTableReadinessCases } from './support/initialTableReadinessCases';
registerInitialTableReadinessCases();

import { registerMobileAvatarPaintCases } from './support/mobileAvatarPaintCases';
registerMobileAvatarPaintCases();
import { registerPlayerActionAudioCases } from './audio/playerActionAudioCases';
import { registerLeaderboardLoadingLayoutCases } from './css/leaderboardLoadingLayoutCases';
import { registerPublicLandingWorkspaceCases } from './css/publicLandingWorkspaceCases';

registerPlayerActionAudioCases();
registerLeaderboardLoadingLayoutCases();
registerPublicLandingWorkspaceCases();

import { registerCompactLobbyRowsCases } from './support/compactLobbyRowsCases';
registerCompactLobbyRowsCases();
import { registerGameLobbyCardCases } from './support/gameLobbyCardCases';
registerGameLobbyCardCases();
import { registerDiamondJackpotReadoutCases } from './helpers/diamond-jackpot-readout-cases';
import { registerTournamentLobbyTabPanelHeightCases } from './css/tournamentLobbyTabPanelHeightCases';

// The Tournament Lobby's tab rail stays one row, so its tab panel keeps real height.
registerTournamentLobbyTabPanelHeightCases();

// The live Diamond plaque is part of this existing, required lobby chrome suite.
registerDiamondJackpotReadoutCases();

/**
 * THE THREE MOBILE LOBBY DEFECTS DAN PHOTOGRAPHED ON 2026-09-09, MEASURED.
 *
 * `tests/the-mobile-lobby-chrome-stays-fixed.law.test.ts` pins the SOURCE of
 * each fix. This pins the RESULT: it renders the real stylesheets with the real
 * lobby markup at phone widths and measures what a thumb would meet. A future
 * edit that keeps every declaration the law looks for but breaks the layout
 * anyway (a font-size bump that clips the plate again, an ancestor that turns
 * into a scroll container and kills the sticky, a stacking context that puts a
 * card over the sort row) fails here and nowhere else.
 *
 * Same fixture convention as club-mobile-wallet-reach.spec.ts: real CSS read
 * from disk, real nesting, no account, no server, so it runs in CSS Beat E2E
 * before merge. The art does not load under setContent and does not need to:
 * every zone under test is positioned in percentages of a box whose shape comes
 * from `aspect-ratio`, not from the pixels.
 *
 * WHY THE OLD FOOTER SPEC DID NOT CATCH THE GAP. footer-route.spec.ts asserts
 * that the NAV BOX reaches the viewport's bottom edge. It did; the transparent
 * safe-area padding inside it reached the edge while the painted frame floated
 * above it with the lobby showing through. This measures the artwork, which is
 * the thing the eye sees.
 */
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  prepareCashLobbyActions,
  registerDiamondInvitationDismissal,
} from './support/cashLobbyOverlays';
import { sharedPopupFixture } from './helpers/shared-popup-fixture.mjs';
import { stackedLobbyDoorsFixture } from './helpers/stacked-lobby-doors-fixture.mjs';
import { dismissClubEntryMessage } from './global-setup';

const css = (p: string) => readFileSync(p, 'utf8');

test('Every tournament tab has a complete tappable chrome face', async ({ page }) => {
  const labels = [
    'Details',
    'Satellites',
    'Blinds',
    'Ranking',
    'Entries',
    'Unions',
    'Tables',
    'Rewards',
  ];
  const styles = [
    'src/pages/tournament/TournamentDetails.css',
    'src/components/lobby/ArenaLobbyConsole.css',
    'src/components/lobby/MttConsole.css',
    'src/components/lobby/MttSurfaces.css',
  ]
    .map(css)
    .join('\n');
  for (const width of [320, 393, 900]) {
    await page.setViewportSize({ width, height: 740 });
    await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0}${styles}</style><section class="tournament-details console-lobby">
      <div class="details-tabs" role="tablist">${labels
        .map(
          (label, i) =>
            `<button class="tab ${i === 0 ? 'active' : ''}" role="tab">${label}</button>`
        )
        .join('')}</div></section>`);
    const tabs = page.getByRole('tab');
    for (let i = 0; i < labels.length; i++) {
      const face = await tabs.nth(i).evaluate((tab) => {
        const rect = tab.getBoundingClientRect();
        const host = tab.parentElement!.getBoundingClientRect();
        return {
          layoutHeight: tab.offsetHeight,
          paintedHeight: rect.height,
          fits: rect.left >= host.left && rect.right <= host.right,
          hittable: [rect.left + 3, rect.right - 3].every(
            (x) => document.elementFromPoint(x, rect.top + rect.height / 2) === tab
          ),
          chrome: getComputedStyle(tab).borderImageSource,
        };
      });
      expect(face.layoutHeight, labels[i]).toBeGreaterThanOrEqual(44);
      // WebKit reports scaled DOMRects as floats, including 43.999996 for a 44px face.
      expect(face.paintedHeight + 0.00001, labels[i]).toBeGreaterThanOrEqual(44);
      expect(face.fits && face.hittable, labels[i]).toBe(true);
      expect(face.chrome).toContain(i === 0 ? 'chrome-active.webp' : 'chrome-row.webp');
    }
  }
});

test('Tournament Price Stays Centered Between Unequal Header Controls', async ({ page }) => {
  for (const width of [320, 393, 768]) {
    await page.setViewportSize({ width, height: 844 });
    for (const popup of [false, true]) {
      await page.setContent(`<style>${css('src/components/lobby/MttConsole.css')}</style>
        <div class="tournament-details console-lobby"><header class="details-header">
          <div class="mtt-meta"><b>Late Registration</b>
            <div class="mtt-price"><p class="tournament-buyin">35 Chips · 31.50 + 3.50</p></div>
            <div class="mtt-meta-actions"><button>Invite To Game</button>${popup ? '<button>Close</button>' : ''}</div>
          </div></header></div>`);
      const distance = await page.locator('.tournament-buyin').evaluate((price) => {
        const range = document.createRange();
        range.selectNodeContents(price);
        const text = range.getBoundingClientRect();
        const header = price.closest('header')!.getBoundingClientRect();
        return Math.abs(text.left + text.width / 2 - header.left - header.width / 2);
      });
      expect(distance).toBeLessThanOrEqual(1);
    }
  }
});

test('The Shared Lobby Matches The Approved Canvas Inside The Club Chrome', async ({ page }) => {
  const styles = [
    'src/components/layouts/AppLayout.module.css',
    'src/pages/tournament/TournamentDetails.css',
    'src/components/lobby/ArenaLobbyConsole.css',
    'src/components/lobby/MttConsole.css',
    'src/components/lobby/MttSurfaces.css',
    'src/components/lobby/GameLobbyPanel.css',
  ]
    .map(css)
    .join('\n');
  for (const width of [393, 616, 971]) {
    await page.setViewportSize({ width, height: 1014 });
    await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
      <style>*{box-sizing:border-box}body{margin:0;line-height:1.6;--space-3:12px;--space-4:16px;--space-6:24px;--space-8:32px;--ca-global-header-height:63px;--ca-bottom-chrome-h:72px}
      ${styles}</style>
      <main class="main casinoStage"><section class="tournament-details console-lobby"><header class="details-header">
      <div class="mtt-meta"><div class="mtt-price"><p class="tournament-buyin">35 Chips</p></div></div></header></section></main>
      <div class="glp-backdrop"><aside class="glp"></aside></div>`);
    const interior = await page.locator('.console-lobby').boundingBox();
    expect(interior!.y).toBe(0);
    expect(interior!.width).toBe(Math.min(width, 600));
    expect(interior!.x + interior!.width / 2).toBeCloseTo(width / 2);
    await expect(page.locator('.tournament-buyin')).toHaveCSS('color', 'rgb(86, 216, 255)');
    await expect(page.locator('.console-lobby')).toHaveCSS('line-height', 'normal');
    const sheet = await page.locator('.glp-backdrop').boundingBox();
    expect(sheet!.y).toBe(63);
    expect(sheet!.y + sheet!.height).toBe(1014 - 72);
  }
});

test('The Tournament Title And Guarantee Fit Above The Buy-In', async ({ page }) => {
  const styles = [
    'src/pages/tournament/TournamentDetails.css',
    'src/components/lobby/ArenaLobbyConsole.css',
    'src/components/lobby/MttConsole.css',
    'src/components/lobby/MttSurfaces.css',
  ]
    .map(css)
    .join('\n');
  for (const viewport of [
    { width: 393, height: 852 },
    { width: 667, height: 375 },
  ]) {
    await page.setViewportSize(viewport);
    for (const title of [
      '<span class="nightly-plaque"><small>Tournament</small><strong>Nightly 20K</strong>',
      '<span class="arena-format-plaque"><img alt="Satellite" width="360" height="76"><strong>Satellite Into Nightly 20K</strong>',
    ]) {
      await page.setContent(`<style>${styles}</style>
        <div class="tournament-details console-lobby"><header class="details-header">
          <h1 class="tournament-name">${title}<span class="event-title-guarantee">20,000 Guaranteed</span></span></h1>
          <div class="mtt-meta"><b>Registering</b><div class="mtt-price">35 Chips</div></div>
        </header></div>`);
      await expect(page.locator('h1')).toHaveCSS('-webkit-line-clamp', 'none', { timeout: 1000 });
      const visible = await page.locator('h1').evaluate((heading) => {
        const frame = heading.getBoundingClientRect();
        const buyIn = heading.nextElementSibling!.getBoundingClientRect();
        return [...heading.querySelectorAll('strong, .event-title-guarantee')].every((label) => {
          const box = label.getBoundingClientRect();
          return (
            box.height > 0 &&
            box.top >= frame.top - 1 &&
            box.bottom <= Math.min(frame.bottom, buyIn.top) + 1
          );
        });
      });
      expect(visible).toBe(true);
    }
  }
});

// Real tournament styles, including the later shared .tl-scroll rule that
// previously trapped gestures over lists even when their content fit.
test.describe('tournament scroll gestures', () => {
  // Playwright cannot deliver a mouse wheel in mobile WebKit. Use desktop
  // input in both engines at the same narrow/wide responsive viewport sizes.
  // This override is scoped here; existing iPhone chrome tests keep touch mode.
  test.use({ isMobile: false, hasTouch: false });
  test('a continued bottom-edge flick cannot cycle the tournament footer', async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 760 });
    const fixture = await tournamentScrollFeedbackFixture();
    await page.setContent(`<style>html,body{margin:0}${fixture.css}</style><div id="root"></div>`);
    await page.addScriptTag({ content: fixture.javascript });
    const panel = page.locator('.details-content');
    const nav = page.getByRole('navigation', { name: 'Global Footer' });
    await expect(nav).toHaveAttribute('data-footer-hidden', 'false');
    const box = await panel.boundingBox();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.wheel(0, 130);
    await expect(nav).toHaveAttribute('data-footer-hidden', 'true');
    // One sustained downward gesture, including events after the end reveals
    // the footer and reduces the panel. Before the fix this flips 20+ times.
    for (let i = 0; i < 20; i++) {
      await page.mouse.wheel(0, 40);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );
    }
    await expect(nav).toHaveAttribute('data-footer-hidden', 'false');
    const flips = () =>
      page.evaluate(() => (window as unknown as { footerFlips: boolean[] }).footerFlips);
    expect(await flips()).toEqual([false, true, false]);
    await expect
      .poll(() =>
        panel.evaluate((el) => Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop))
      )
      .toBeLessThanOrEqual(1);
    const footer = await page.locator('.details-footer').boundingBox();
    const globalFooter = await nav.boundingBox();
    expect(Math.abs(footer!.y + footer!.height - globalFooter!.y)).toBeLessThanOrEqual(1);
    // Moving away from the end restores ordinary direction detection.
    await page.mouse.wheel(0, -180);
    await expect.poll(() => panel.evaluate((el) => el.scrollTop)).toBeLessThan(200);
    await page.mouse.wheel(0, 50);
    await expect(nav).toHaveAttribute('data-footer-hidden', 'true');
  });
  for (const width of [375, 1518]) {
    // Native wheel completion belongs to each tab's own bounded case. Seven
    // tabs sharing one 30s deadline exhausted it on Rewards in hosted WebKit.
    for (const [name, root, list] of [
      ['Details', 'dov', 'dov-info dov-info--band tl-scroll'],
      ['Blinds', 'blinds-tab', 'blinds-list'],
      ['Ranking', 'tl-panel rk-panel', 'tl-list tl-scroll rk-list'],
      ['Entries', 'tl-panel et-panel', 'tl-list tl-scroll et-scroll'],
      ['Unions', 'tl-panel un-panel', 'tl-list tl-scroll un-clubs'],
      ['Tables', 'tl-panel tt-panel', 'tl-list tl-scroll tt-list'],
      ['Rewards', 'rw', 'rw-list'],
    ]) {
      test(`tournament tabs scroll from centre and sides at ${width}px: ${name}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 812 });
        const sheets = [
          'src/pages/tournament/TournamentDetails.css',
          'src/styles/tournament-lobby-3d.css',
          ...[
            'DetailOverviewTab',
            'BlindsTab',
            'RankingTab',
            'EntriesTab',
            'UnionsTab',
            'TablesTab',
            'RewardsTab',
          ].map((name) => `src/components/tournament/details/${name}.css`),
        ]
          .map(css)
          .join('\n');
        await page.setContent(`<style>${sheets}</style>
          <section class="tournament-details" style="--details-h:780px">
            <header class="details-header"><h1 class="tournament-name">Tournament</h1></header>
            <nav class="details-tabs"><button class="tab">${name}</button></nav>
            <div class="details-content"><div class="${root}">
              <ol class="${list}" style="margin:0;padding:0;list-style:none">
                ${Array.from({ length: 40 }, (_, i) => `<li style="height:64px;flex-shrink:0">Row ${i + 1}</li>`).join('')}
              </ol></div></div>
            <footer class="details-footer"><button>Share</button></footer>
          </section>`);
        const panel = page.locator('.details-content');
        const box = await panel.boundingBox();
        expect(box).not.toBeNull();
        const footer = await page.locator('.details-footer').boundingBox();
        for (const x of [box!.x + box!.width / 2, box!.x + 8]) {
          await page.mouse.move(x, box!.y + box!.height / 2);
          const waitForWheel = async (deltaY: number) => {
            // A distance threshold can be crossed before WebKit finishes the
            // gesture. Arm the native completion event before sending input
            // so reversing cannot merge with the previous wheel animation.
            await panel.evaluate((el) => {
              el.setAttribute('data-wheel-ended', 'false');
              el.addEventListener('scrollend', () => el.setAttribute('data-wheel-ended', 'true'), {
                once: true,
              });
            });
            await page.mouse.wheel(0, deltaY);
            await expect(panel).toHaveAttribute('data-wheel-ended', 'true');
          };
          const before = await panel.evaluate((el) => el.scrollTop);
          await waitForWheel(300);
          await expect
            .poll(() => panel.evaluate((el) => el.scrollTop))
            .toBeGreaterThanOrEqual(before + 299);
          const after = await panel.evaluate((el) => el.scrollTop);
          await waitForWheel(-250);
          await expect
            .poll(() => panel.evaluate((el) => el.scrollTop))
            .toBeLessThanOrEqual(Math.max(0, after - 250) + 1);
        }
        expect(await page.locator('.details-footer').boundingBox()).toEqual(footer);
        expect(await panel.evaluate((el) => getComputedStyle(el).overscrollBehaviorY)).toBe(
          'contain'
        );
      });
    }
  }
});

test('production setup persists the club message through an eligible Diamond invitation', async ({
  page,
}) => {
  await page.route('https://fixture.invalid/rest/v1/rpc/fn_dismiss_club_message', async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({ ok: true }),
    });
  });
  await page.setContent(`
    <div role="dialog" aria-label="Club Message From Fixture">
      <button onclick="fetch('https://fixture.invalid/rest/v1/rpc/fn_dismiss_club_message', {method:'POST'}).then(() => this.parentElement.remove())">Do Not Show Again</button>
    </div>
    <output id="declines">0</output>
    <div role="dialog" aria-label="Diamond Spins" style="position:fixed;inset:0;background:white">
      <button id="decline" disabled onclick="document.getElementById('declines').textContent='1';this.parentElement.remove()">Not Now</button>
    </div>
    <script>setTimeout(() => document.getElementById('decline').disabled = false, 3000)</script>
  `);
  await expect(dismissClubEntryMessage(page)).resolves.toBe(true);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('#declines')).toHaveText('1');
});

for (const clubMessage of [false, true]) {
  test(`cash lobby dismissal survives a delayed offer control with club message ${clubMessage}`, async ({
    page,
  }) => {
    await page.setContent(`
      <button role="tab" aria-selected="false"
        onclick="this.setAttribute('aria-selected', 'true')">NLH</button>
      ${clubMessage ? '<div role="dialog" aria-label="Club Message From Fixture"><button onclick="this.parentElement.remove()">Enter Lobby</button></div>' : ''}
      <output id="declines">0</output>
      <div role="dialog" aria-label="Diamond Spins" style="position:fixed;inset:0;background:white">
        <button id="decline" disabled onclick="document.getElementById('declines').textContent='1';this.parentElement.remove()">Not Now</button>
      </div>
      <script>setTimeout(() => document.getElementById('decline').disabled = false, 3000)</script>
    `);
    // The control becomes actionable after the optional two-second probe.
    // The old ordering stranded its handler when that probe timed out.
    await prepareCashLobbyActions(page);
    const tab = page.getByRole('tab', { name: lobbyTabLabel('HOLDEM'), exact: true });
    await tab.click({ timeout: 6_000 });
    await expect(page.getByRole('dialog', { name: 'Diamond Spins', exact: true })).toBeHidden();
    await expect(page.locator('#declines')).toHaveText('1');
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('dialog', { name: /^Club Message From / })).toBeHidden();
  });
}

test('cash navigation finishes a late invitation before its short visibility assertion', async ({
  page,
}) => {
  await page.setContent('<button>View Table</button><output id="declines">0</output>');
  await prepareCashLobbyActions(page);
  // Engine readiness uses API requests, so the invitation may arrive after
  // lobby selection, without triggering the registered browser handler.
  await page.evaluate(() => {
    const prompt = document.createElement('div');
    prompt.setAttribute('role', 'dialog');
    prompt.setAttribute('aria-label', 'Diamond Spins');
    prompt.style.cssText = 'position:fixed;inset:0;background:white';
    prompt.innerHTML = '<button disabled>Not Now</button>';
    const decline = prompt.querySelector('button')!;
    decline.onclick = () => {
      document.getElementById('declines')!.textContent = '1';
      prompt.remove();
    };
    document.body.append(prompt);
    // Longer than the unchanged 5s assertion plus the optional 2s greeting
    // probe: the old deferred handler outlives the assertion and test body.
    setTimeout(() => {
      decline.disabled = false;
    }, 9_000);
  });
  await prepareCashLobbyActions(page, { retainInvitationHandler: false });
  await expect(page.getByRole('button', { name: 'View Table', exact: true })).toBeVisible();
  await expect(page.locator('#declines')).toHaveText('1');
  await expect(page.getByRole('dialog', { name: 'Diamond Spins', exact: true })).toBeHidden();
});

test('cash navigation retires an already running invitation without a second decline', async ({
  page,
}) => {
  await page.setContent(`<button>View Table</button><output id="declines">0</output>
    <div role="dialog" aria-label="Diamond Spins"><button disabled>Not Now</button></div>`);
  let invitationError: unknown;
  const handler = await registerDiamondInvitationDismissal(page, {
    onFailure: (error) => {
      invitationError = error;
    },
  });
  await page.evaluate(() => {
    const prompt = document.querySelector('[role="dialog"]')!;
    const decline = prompt.querySelector('button')!;
    decline.onclick = () => {
      document.getElementById('declines')!.textContent = '1';
      prompt.remove();
    };
    setTimeout(() => {
      decline.disabled = false;
    }, 1_500);
  });
  // This short action expires while its real invitation handler is waiting
  // for the control to enable. Removal must drain that original owner before
  // an explicit readiness flow decides whether another decline is needed.
  const trigger = page
    .getByRole('button', { name: 'View Table', exact: true })
    .click({ timeout: 500 })
    .then(
      () => null,
      (error: unknown) => error
    );
  expect(await trigger).toBeTruthy();
  let originalFinished = false;
  const original = handler.idle().then(() => {
    originalFinished = true;
  });
  // A real page round trip gives an idle handler's microtask time to finish.
  // Require the original callback to be pending, not merely registered.
  await page.evaluate(() => document.readyState);
  expect(originalFinished).toBe(false);
  await prepareCashLobbyActions(page, { retainInvitationHandler: false });
  await original;
  expect(invitationError).toBeUndefined();
  await expect(page.locator('#declines')).toHaveText('1');
  await expect(page.getByRole('dialog', { name: 'Diamond Spins', exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: 'View Table', exact: true })).toBeVisible();
});

/**
 * TWO LOBBY DOORS, WHICHEVER ANSWERED LAST ON TOP (2026-09-28).
 *
 * Post-deploy run 36364137556 never reached the live table. Its fresh
 * certificate account got both optional doors, the greeting answered after
 * the Diamond invitation and so sat above it, and the setup's invitation
 * handler clicked a Not Now that the greeting's own "Do Not Show Me This
 * Message Again" intercepted on every retry. The handler outlived the setup,
 * its rejection was unhandled, and Node exited with that instead of the real
 * error. These mount both doors on the real shared Modal in both orders and
 * require each door to be closed through its own control, once.
 */
async function mountLobbyDoors(
  page: Page,
  first: 'invitation' | 'greeting',
  {
    invitationCloses = true,
    notNowDelayMs = 0,
    startClosed = false,
  }: { invitationCloses?: boolean; notNowDelayMs?: number; startClosed?: boolean } = {}
) {
  const { javascript, css } = await stackedLobbyDoorsFixture();
  await page.route('https://fixture.invalid/rest/v1/rpc/fn_dismiss_club_message', (route) =>
    route.fulfill({
      contentType: 'application/json',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({ ok: true }),
    })
  );
  await page.setContent(
    `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">` +
      `<style>${css}</style></head><body><div id="root"></div></body></html>`
  );
  await page.addScriptTag({ content: javascript });
  await page.evaluate(
    ([order, closes, delay, closed]) =>
      (
        window as unknown as {
          mountLobbyDoors: (f: string, c: boolean, d: number, s: boolean) => void;
        }
      ).mountLobbyDoors(order as string, closes as boolean, delay as number, closed as boolean),
    [first, invitationCloses, notNowDelayMs, startClosed] as const
  );
  if (startClosed) {
    await expect(page.getByRole('tab', { name: lobbyTabLabel('HOLDEM'), exact: true })).toBeVisible();
    // The tab paints before the fixture's effect installs showLobbyDoor, and
    // WebKit can run a caller's evaluate in between (post-deploy run
    // 39051205956: "window.showLobbyDoor is not a function").
    await page.waitForFunction(
      () => typeof (window as unknown as { showLobbyDoor?: unknown }).showLobbyDoor === 'function'
    );
    return;
  }
  // Both doors are up before any owner acts, so the stack is decided by
  // which one opened second, never by how fast this test clicks.
  await expect(page.getByRole('dialog')).toHaveCount(2);
  const topLabel = await page.evaluate(() => {
    const portals = [...document.querySelectorAll('.ca-modal-portal')];
    return portals.at(-1)?.querySelector('[role="dialog"]')?.getAttribute('aria-label');
  });
  expect(topLabel).toBe(
    first === 'invitation' ? 'Club Message From Fixture Club' : 'Diamond Spins'
  );
}

const lobbyDoorCounts = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { lobbyDoorCounts: { declines: number; dismissals: number } })
        .lobbyDoorCounts
  );

for (const first of ['invitation', 'greeting'] as const) {
  test(`production setup persists the greeting and declines the invitation when the ${first} opened first`, async ({
    page,
  }) => {
    await mountLobbyDoors(page, first);
    await expect(dismissClubEntryMessage(page)).resolves.toBe(true);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await lobbyDoorCounts(page)).toEqual({ declines: 1, dismissals: 1 });
  });

  test(`cash lobby actions close both stacked doors when the ${first} opened first`, async ({
    page,
  }) => {
    await mountLobbyDoors(page, first);
    await prepareCashLobbyActions(page);
    const tab = page.getByRole('tab', { name: lobbyTabLabel('HOLDEM'), exact: true });
    await tab.click({ timeout: 10_000 });
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // Enter Lobby closes the greeting for now; only the setup's control persists it.
    expect(await lobbyDoorCounts(page)).toEqual({ declines: 1, dismissals: 0 });
  });
}

test('production greeting gives an already-open deferred invitation its own action budget', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await mountLobbyDoors(page, 'greeting', { notNowDelayMs: 11_000 });
  await expect(dismissClubEntryMessage(page)).resolves.toBe(true);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await lobbyDoorCounts(page)).toEqual({ declines: 1, dismissals: 1 });
});

for (const first of ['invitation', 'greeting'] as const) {
  test(`cash lobby retires Diamond with both doors open and ${first} first`, async ({ page }) => {
    await mountLobbyDoors(page, first);
    await prepareCashLobbyActions(page);
    // No intervening browser action runs either retained locator handler.
    await prepareCashLobbyActions(page, { retainInvitationHandler: false });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await lobbyDoorCounts(page)).toEqual({ declines: 1, dismissals: 0 });
  });

  test(`cash lobby handles late greeting after Diamond retirement with ${first} first`, async ({
    page,
  }) => {
    await mountLobbyDoors(page, first, { startClosed: true });
    await prepareCashLobbyActions(page);
    // Eligibility can finish without an offer; its handler is retired before
    // an independently loaded Club Message arrives. Keep the greeting owner.
    await prepareCashLobbyActions(page, { retainInvitationHandler: false });
    for (const door of [first, first === 'greeting' ? 'invitation' : 'greeting']) {
      await page.evaluate(
        (name) =>
          (window as unknown as { showLobbyDoor: (door: string) => void }).showLobbyDoor(name),
        door
      );
      // A locator assertion would run the owner before the intended tab action.
      await expect
        .poll(() => page.evaluate(() => document.querySelectorAll('[role="dialog"]').length))
        .toBe(door === first ? 1 : 2);
    }
    // Re-register the optional offer only when it exists, as a later lobby
    // action can. The greeting must also own the standalone late case below.
    await prepareCashLobbyActions(page);
    const tab = page.getByRole('tab', { name: lobbyTabLabel('HOLDEM'), exact: true });
    await tab.click({ timeout: 10_000 });
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await lobbyDoorCounts(page)).toEqual({ declines: 1, dismissals: 0 });
  });
}

test('cash lobby handles a standalone late greeting after Diamond retirement', async ({ page }) => {
  await mountLobbyDoors(page, 'greeting', { startClosed: true });
  await prepareCashLobbyActions(page);
  await prepareCashLobbyActions(page, { retainInvitationHandler: false });
  await page.evaluate(() =>
    (window as unknown as { showLobbyDoor: (door: string) => void }).showLobbyDoor('greeting')
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        Boolean(document.querySelector('[role="dialog"][aria-label^="Club Message From "]'))
      )
    )
    .toBe(true);
  const tab = page.getByRole('tab', { name: lobbyTabLabel('HOLDEM'), exact: true });
  await tab.click({ timeout: 10_000 });
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await lobbyDoorCounts(page)).toEqual({ declines: 0, dismissals: 0 });
});

test('cash lobby refuses an unowned layer over a late greeting', async ({ page }) => {
  await mountLobbyDoors(page, 'greeting', { startClosed: true });
  await prepareCashLobbyActions(page);
  await page.evaluate(() => {
    (window as unknown as { showLobbyDoor: (door: string) => void }).showLobbyDoor('greeting');
    const cover = document.createElement('div');
    cover.style.cssText = 'position:fixed;inset:0;z-index:2147483647';
    document.body.append(cover);
  });
  await expect
    .poll(() => page.evaluate(() => document.querySelectorAll('[role="dialog"]').length))
    .toBe(1);
  await expect(prepareCashLobbyActions(page, { retainInvitationHandler: false })).rejects.toThrow(
    /Club Message Enter Lobby control is covered by an unowned layer/
  );
  await expect(page.getByRole('tab', { name: lobbyTabLabel('HOLDEM'), exact: true })).toHaveAttribute(
    'aria-selected',
    'false'
  );
  await expect(page.getByRole('dialog', { name: /^Club Message From / })).toBeVisible();
  expect(await lobbyDoorCounts(page)).toEqual({ declines: 0, dismissals: 0 });
});

for (const notNowDelayMs of [0, 3_000]) {
  test(`an invitation that stays open after Not Now fails setup with its own error (Not Now ready after ${notNowDelayMs}ms)`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    // With a 3s wait for Not Now, the decline (click, then an 8s hidden
    // check) outlasts the greeting click's 10s budget, as WebKit did on CI in
    // run 36374239289. Playwright abandons the handler at that timeout; setup
    // must still wait for it and report the invitation, not a bare timeout.
    await mountLobbyDoors(page, 'greeting', { invitationCloses: false, notNowDelayMs });
    // The honest outcome is a loud failure naming the invitation, delivered as
    // this call's rejection rather than an unhandled one that kills the runner.
    await expect(dismissClubEntryMessage(page)).rejects.toThrow(
      /Diamond Spins invitation could not be declined: .*stayed open after Not Now/
    );
    expect((await lobbyDoorCounts(page)).dismissals).toBe(0);
  });
}

test('an unowned layer over the invitation is reported, never clicked through', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setContent(`
    <button role="tab" aria-selected="false"
      onclick="this.setAttribute('aria-selected', 'true')">NLH</button>
    <div role="dialog" aria-label="Diamond Spins" style="position:fixed;inset:0;background:white">
      <button onclick="this.parentElement.remove()">Not Now</button>
    </div>
    <div id="unowned" style="position:fixed;inset:0;z-index:5"></div>
  `);
  const failures: unknown[] = [];
  await registerDiamondInvitationDismissal(page, { onFailure: (error) => failures.push(error) });
  const tab = page.getByRole('tab', { name: lobbyTabLabel('HOLDEM'), exact: true });
  await expect(tab.click({ timeout: 12_000 })).rejects.toThrow(/Timeout 12000ms exceeded/);
  expect(String((failures[0] as Error)?.message)).toMatch(/intercepts pointer events/);
  // Retire the handler so these reads do not re-run it: the invitation was
  // never clicked through, and the action behind it never happened.
  const invitation = page.getByRole('dialog', { name: 'Diamond Spins', exact: true });
  await page.removeLocatorHandler(invitation);
  await expect(invitation).toBeVisible();
  await expect(tab).toHaveAttribute('aria-selected', 'false');
});

/**
 * A POPUP LANDS ON ITS OWN CLOCK, NOT ON THE FRAME RATE (2026-09-20).
 *
 * `.ca-modal` carried two animators for one entrance: the `caModalSlideUp`
 * keyframes in Modal.css, and a framer-motion spring writing the same
 * transform into the element's inline style. A CSS animation outranks an
 * inline style while it runs, so the keyframes are what a player saw, and when
 * they ended the card snapped to wherever the spring had got to.
 *
 * The two keep different clocks, and that is what made it a defect rather than
 * an untidiness. The keyframes are time-based and land 350ms after they start.
 * framer-motion integrates on requestAnimationFrame and clamps each step to
 * 40ms, so on a thread that is not giving out frames it barely advances.
 * Measured on the real Diamond Spins invitation at an iPhone 13 viewport, with
 * the main thread held: the card sat at the spring's inline
 * `translateY(30px) scale(0.92)` start pose and only came to rest at 466ms
 * with ~16ms frames, 1280ms with 250ms frames and 3030ms with 1000ms frames.
 *
 * So a player was being asked to hit a dismiss control that was still
 * travelling, and the live lobby certificate could not hit it at all:
 * production run 35505980028 failed with `element is not stable` on that
 * invitation's Not Now plate while measuring the footer behind it.
 *
 * This pins the cause. The entrance is the stylesheet's, it plays, and nothing
 * writes a competing transform into the card's inline style frame by frame.
 * The exit is still framer-motion's and still closes the popup, so the pin
 * cannot be satisfied by deleting an animation (CLAUDE.md 10.6).
 */
test("the popup entrance is the stylesheet's alone, and it plays", async ({ page }) => {
  const { javascript, css } = await sharedPopupFixture();
  await page.setContent(
    `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">` +
      `<style>${css}</style></head><body><div id="root"></div></body></html>`
  );
  await page.addScriptTag({ content: javascript });

  const entrance = await page.evaluate(async () => {
    (window as unknown as { mountPopup: () => void }).mountPopup();
    const samples: { animationName: string; computed: string; inline: string; opacity: string }[] =
      [];
    await new Promise<void>((done) => {
      const started = performance.now();
      const step = () => {
        const card = document.querySelector('.ca-modal') as HTMLElement | null;
        if (card)
          samples.push({
            animationName: getComputedStyle(card).animationName,
            computed: getComputedStyle(card).transform,
            inline: card.style.transform,
            opacity: card.style.opacity,
          });
        if (performance.now() - started < 300) requestAnimationFrame(step);
        else done();
      };
      requestAnimationFrame(step);
    });
    return samples;
  });

  expect(entrance.length, 'the popup never rendered').toBeGreaterThan(0);

  /* The entrance is owed, it comes from the stylesheet, and it plays. */
  expect(
    entrance[0].animationName,
    'the card no longer carries its own entrance animation'
  ).toContain('caModalSlideUp');
  expect(
    entrance.some((s) => s.computed !== 'none' && s.computed !== ''),
    'the entrance did not play: the card was never transformed on its way in'
  ).toBe(true);

  /* ...and it is the only thing moving the card. An inline transform written
     per frame is a second animator on a different clock, and on a busy thread
     it is what leaves the dismiss control travelling for seconds. */
  const competing = entrance.filter((s) => s.inline !== '' || s.opacity !== '');
  expect(
    competing.slice(0, 3),
    'something is writing the card transform inline while its keyframes run'
  ).toEqual([]);

  /* The exit still plays and still closes: a dismissed popup does not sit on
     the page (see DiamondBustPrompt, which stopped relying on it for that). */
  await page.getByRole('button', { name: 'Not Now', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Fixture Popup', exact: true })).toBeHidden({
    timeout: 8_000,
  });
});

test('cash navigation retires its handler and still refuses a missing View action', async ({
  page,
}) => {
  await page.setContent('<output id="declines">0</output>');
  await prepareCashLobbyActions(page);
  await prepareCashLobbyActions(page, { retainInvitationHandler: false });
  await page.evaluate(() => {
    const prompt = document.createElement('div');
    prompt.setAttribute('role', 'dialog');
    prompt.setAttribute('aria-label', 'Diamond Spins');
    prompt.innerHTML =
      "<button onclick=\"document.getElementById('declines').textContent='1';this.parentElement.remove()\">Not Now</button>";
    document.body.append(prompt);
  });
  await expect(
    expect(page.getByRole('button', { name: 'View Table', exact: true })).toBeVisible({
      timeout: 100,
    })
  ).rejects.toThrow('toBeVisible');
  await expect(page.locator('#declines')).toHaveText('0');
});

const SHEETS = [
  'src/components/lobby/LobbyFilterLabel.css',
  'src/styles/globals.css',
  'src/pages/ClubHomePage.css',
  'src/components/lobby/ClubLobbyCommandTop.css',
  'src/components/lobby/LobbyTable.css',
  'src/components/lobby/LobbySortBar.css',
  'src/components/lobby/CompactLobbyRows.css',
  'src/pages/ClubHomeMobilePremium.css',
  'src/components/wallet/CashierMyWallets.css',
  'src/components/club/ClubBottomNav.module.css',
]
  .map(css)
  .join('\n');

/** The painted MY WALLETS title's optical centre, measured off the master art. */
const TITLE_CENTRE_PCT = 54.65;

/** The real GlobalHeader publishes this after measuring itself. */
const HEADER_HEIGHT_PX = 40;

function lobby(opts: { countText: string; publishControlsHeight: boolean; inTab?: boolean }) {
  return `
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      ${SHEETS}
      /* Fixture-only: stand-ins for the header and the card component. */
      html, body { margin: 0; background: #000; }
      .fx-header { position: fixed; inset: 0 0 auto 0; height: ${HEADER_HEIGHT_PX}px; z-index: 900; background: #0b1117; }
      .fx-spacer { height: ${HEADER_HEIGHT_PX}px; }
      .fx-plaque { height: 84px; margin: 4px; }
      .fx-card { width: 100%; height: 640px; background: #0d141a; }
    </style>
    <div class="fx-header"></div>
    <div class="fx-spacer"></div>
    <div class="club-home club-home--unified-mobile">
      <header class="lobby-top">
        <div class="lobby-top__main">
          <div class="fx-plaque"></div>
          <div class="fx-plaque"></div>
          <div class="cashier-my-wallets">
            <button type="button" class="lobby-wallets-trigger" aria-expanded="false">
              <span class="lobby-wallets-trigger__icon" aria-hidden="true"></span>
              <span class="lobby-wallets-trigger__copy">
                <strong>My Wallets</strong>
                <small>${opts.countText}</small>
              </span>
              <span class="lobby-wallets-trigger__chevron" aria-hidden="true"></span>
            </button>
          </div>
        </div>
      </header>
      <section class="club-lobby-machine" aria-label="Game Lobby">
        <div class="club-lobby-command-top">
          <div class="club-lobby-command-top__welcome club-lobby-command-top__welcome--approved-universal">
            <div class="lobby-top__notice"><div class="club-lobby-command-top__welcome-copy">
              <span class="club-lobby-command-top__welcome-eyebrow">Welcome To The</span>
              <h2 class="club-lobby-command-top__club-name">Shark Club</h2>
            </div></div>
          </div>
          <div class="club-lobby-command-top__controls">
            <section class="lobby-controls" aria-label="Browse Games">
              <div class="lobby-controls__heading">
                <div>
                  <span class="lobby-controls__eyebrow">Live Club Schedule</span>
                  <strong class="lobby-controls__title">Find Your Game</strong>
                </div>
                <div class="lobby-controls__operator-actions"><span class="lobby-controls__total"><strong>258</strong> Games</span></div>
              </div>
              <div class="game-bar">
                <div class="game-bar__types" role="tablist">
                  ${[...lobbySectionTabLabels('cash'), ...lobbySectionTabLabels('tournaments')]
                    .map(
                      (t) =>
                        `<button type="button" role="tab" class="game-bar__type${t === lobbyTabLabel('HOLDEM') ? ' is-active' : ''}">${t}</button>`
                    )
                    .join('')}
                </div>
              </div>
              <div class="lobby-refinements">
              <div class="quickprefs"><div class="quickprefs__row quickprefs__row--status">
                ${[lobbyAllStatusesLabel('cash'), 'Full', 'Empty', 'Open Seats', 'Favorites']
                  .map(
                    (s) =>
                      `<button type="button" class="quickprefs__chip${s === lobbyAllStatusesLabel('cash') ? ' is-on' : ''}">${s}</button>`
                  )
                  .join('')}
              </div></div>
              <button type="button" class="game-bar__filter-btn"><span>Filters</span></button>
              </div>
            </section>
          </div>
          <div class="club-lobby-command-top__campaign"><div class="fx-plaque"></div></div>
        </div>
        <div class="club-home__games club-home__games--v2">
          <div class="lobby-sortbar" role="toolbar" aria-label="Sort Games">
            <span class="lobby-sortbar__eyebrow">Sort</span>
            <div class="lobby-sortbar__chips">
              ${['Game', 'Stakes', 'Variant', 'Players', 'Buy-In', 'Status']
                .map(
                  (c) =>
                    `<button type="button" class="lobby-sortbar__chip${c === 'Stakes' ? ' is-active' : ''}"><span class="lobby-sortbar__label">${c}</span><span class="lobby-sortbar__mark" aria-hidden="true">&#9652;&#9662;</span></button>`
                )
                .join('')}
            </div>
          </div>
          <div class="arena-lobby-card-list" aria-label="Game Rows">
            <table class="compact-lobby"><thead><tr>${['Game', 'Stakes', 'Players', 'Status'].map((t) => `<th><button class="compact-lobby__sort">${t}</button></th>`).join('')}</tr></thead>
            <tbody>${Array.from({ length: 30 }, (_, i) => `<tr><td><button class="compact-lobby__open"><span class="compact-lobby__title">PLO6 1/2</span><span class="compact-lobby__meta">Classic ${i + 1}</span></button></td><td>1/2</td><td>6</td><td>Running</td></tr>`).join('')}</tbody></table>
          </div>
        </div>
      </section>
    </div>
    <!-- Where a fixed element at bottom: 0 lands IS the bottom edge. innerHeight
         is not: WebKit's mobile emulation reports it 12px taller than the layout
         viewport fixed elements attach to; Chromium reports them equal. -->
    <div class="fx-edge" style="position: fixed; bottom: 0; left: 0; width: 1px; height: 1px; pointer-events: none"></div>
    <nav class="bottomNav" aria-label="Poker Arena" data-footer-hidden="false">
      <div class="viewport"><div class="artwork">
        <img class="artworkImage" alt="" width="1916" height="256" />
        <ul class="navItems">
          ${['Settings', 'Players', 'Cashier', 'Market', 'Data', 'Stats']
            .map(
              (l) =>
                `<li class="navCell"><a class="navItem" href="#" aria-label="${l}"><span class="visuallyHidden">${l}</span></a></li>`
            )
            .join('')}
        </ul>
      </div></div>
    </nav>
    <script>
      ${
        opts.inTab
          ? /* In the multi-table "+" tab the GlobalHeader publishes its height
               on the TAB element, not the root, as --ca-in-tab-header-height.
               The fixture puts it on .club-home, the nearest ancestor. */
            `document.querySelector('.club-home').style.setProperty('--ca-in-tab-header-height', '${HEADER_HEIGHT_PX}px');`
          : `document.documentElement.style.setProperty('--ca-global-header-height', '${HEADER_HEIGHT_PX}px');`
      }
      ${
        opts.publishControlsHeight
          ? /* Mirrors ClubLobbyCommandTop exactly: publish now, and again
               whenever the deck changes height - fonts landing, a tab change,
               a rotation. A single early read is stale the moment a web font
               arrives, which is a 10px lie at this width. */
            `const c = document.querySelector('.club-lobby-command-top__controls');
             const publish = () => document.documentElement.style.setProperty('--ca-lobby-controls-h', c.getBoundingClientRect().height + 'px');
             publish();
             new ResizeObserver(publish).observe(c);`
          : ''
      }
    </script>
  `;
}

async function measureCountLine(page: Page) {
  await settle(page);
  return page.evaluate((titleCentrePct) => {
    const btn = document.querySelector('.lobby-wallets-trigger')!;
    const small = btn.querySelector('small')!;
    const range = document.createRange();
    range.selectNodeContents(small);
    const b = btn.getBoundingClientRect();
    const z = small.getBoundingClientRect();
    const t = range.getBoundingClientRect();
    return {
      text: small.textContent ?? '',
      zoneWidth: z.width,
      textWidth: t.width,
      clipped: t.width > z.width + 0.5,
      offCentreByPct: Math.abs(((t.left + t.width / 2 - b.left) / b.width) * 100 - titleCentrePct),
    };
  }, TITLE_CENTRE_PCT);
}

/**
 * Measure only once the page has stopped moving. Two things move it after
 * load, both of them correct: web fonts land and the deck republishes its
 * height, and `.club-home__games` plays its 0.5s `gamesGridFade` entrance
 * (translateY(10px) to 0), which the sort row rides because it lives inside
 * that block. Under the animation law that entrance MUST play, so the test
 * waits for it rather than measuring a frame in the middle of it - which
 * reads as an 8px "gap" that a player never sees.
 */
async function settle(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined)));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
}

async function measureChrome(page: Page) {
  await settle(page);
  return page.evaluate(() => {
    const r = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
    const sortbar = document.querySelector('.lobby-sortbar')!;
    const s = sortbar.getBoundingClientRect();
    const hit = document.elementFromPoint(s.left + s.width / 2, s.top + s.height / 2);
    const edgeBottom = r('.fx-edge').bottom;
    return {
      sortbarPosition: getComputedStyle(sortbar).position,
      sortbarTop: s.top,
      sortbarOnScreen: s.bottom > 0 && s.top < edgeBottom,
      sortbarIsTopmost: sortbar === hit || sortbar.contains(hit),
      deckTop: r('.club-lobby-command-top__controls').top,
      deckBottom: r('.club-lobby-command-top__controls').bottom,
      headerBottom: r('.fx-header').bottom,
      frameBottom: r('.bottomNav .artwork').bottom,
      viewportBottom: edgeBottom,
    };
  });
}

for (const width of [320, 393]) {
  test(`simplified filter rows stay contained and reachable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 852 });
    await page.setContent(lobby({ countText: '5 Balances', publishControlsHeight: true }));
    await settle(page);
    // This historical chrome fixture also serves scroll/nav tests with all
    // game types. This case represents the opened tournament family: four
    // types, and the five supported tournament statuses.
    // The tournament family's real labels (incident 838c2142): a fit test
    // measured against retired lettering proves nothing about today's lobby.
    await page.locator('.game-bar__types').evaluate((types, labels) => {
      types.innerHTML = labels
        .map((label) => `<button type="button" role="tab" class="game-bar__type">${label}</button>`)
        .join('');
    }, lobbySectionTabLabels('tournaments'));
    await page.locator('.quickprefs__row--status').evaluate((status, all) => {
      status.innerHTML = [all, 'Running', 'Open Registration', 'Late Reg', 'Starting Soon']
        .map((label) => `<button type="button" class="quickprefs__chip">${label}</button>`)
        .join('');
    }, lobbyAllStatusesLabel('tournaments'));
    const metrics = await page.locator('.lobby-controls').evaluate((controls) => {
      const rects = (selector: string) =>
        [...controls.querySelectorAll<HTMLElement>(selector)].map((el) => {
          const r = el.getBoundingClientRect();
          return {
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            height: r.height,
            label: el.textContent,
            textFits: el.scrollWidth <= el.clientWidth + 1,
          };
        });
      return {
        types: rects('.game-bar__type'),
        statuses: rects('.quickprefs__chip'),
        filter: rects('.game-bar__filter-btn')[0],
        pageOverflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect(metrics.types).toHaveLength(4);
    // Two equally aligned columns in two distinct rows, with no overlap.
    expect(Math.abs(metrics.types[0].top - metrics.types[1].top)).toBeLessThanOrEqual(1);
    expect(Math.abs(metrics.types[2].top - metrics.types[3].top)).toBeLessThanOrEqual(1);
    expect(metrics.types[2].top).toBeGreaterThanOrEqual(metrics.types[0].bottom);
    expect(Math.abs(metrics.types[0].left - metrics.types[2].left)).toBeLessThanOrEqual(1);
    expect(Math.abs(metrics.types[1].left - metrics.types[3].left)).toBeLessThanOrEqual(1);
    expect(metrics.types[0].right).toBeLessThanOrEqual(metrics.types[1].left);
    expect(metrics.statuses).toHaveLength(5);
    const footer = [...metrics.statuses, metrics.filter];
    for (let i = 0; i < footer.length; i++) {
      for (const other of footer.slice(i + 1)) {
        const current = footer[i];
        expect(
          current.right <= other.left ||
            other.right <= current.left ||
            current.bottom <= other.top ||
            other.bottom <= current.top
        ).toBe(true);
      }
    }
    for (const control of [...metrics.types, ...metrics.statuses, metrics.filter]) {
      expect(control.left).toBeGreaterThanOrEqual(0);
      expect(control.right).toBeLessThanOrEqual(width);
      expect(control.height).toBeGreaterThanOrEqual(44);
      expect(control.textFits, `${control.label} must fit its touch target`).toBe(true);
    }
    expect(metrics.filter.top).toBeGreaterThanOrEqual(
      Math.max(...metrics.types.map((r) => r.bottom))
    );
    const startingSoon = metrics.statuses[4];
    expect(Math.abs(metrics.filter.top - startingSoon.top)).toBeLessThanOrEqual(1);
    expect(metrics.filter.left).toBeGreaterThanOrEqual(startingSoon.right);
    expect(metrics.pageOverflow).toBeLessThanOrEqual(1);
    // Every control remains an actual hit target after scrolling into view,
    // including the final status and Filters below the wrapped type grid.
    for (const control of await page
      .locator('.game-bar__type, .quickprefs__chip, .game-bar__filter-btn')
      .all()) {
      await control.scrollIntoViewIfNeeded();
      expect(
        await control.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        })
      ).toBe(true);
    }
  });
}

test.describe('mobile lobby chrome', () => {
  test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });

  for (const width of [375, 393, 768]) {
    for (const inTab of [false, true]) {
      test(`filters stay in their original page position at ${width}px ${inTab ? 'in a tab' : 'standalone'}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 852 });
        await page.setContent(
          lobby({ countText: '5 Balances', publishControlsHeight: true, inTab })
        );
        await settle(page);
        const deck = page.locator('.club-lobby-command-top__controls');
        const home = await deck.evaluate((el) => el.getBoundingClientRect().top);
        await expect(deck).toHaveCSS('position', 'relative');
        const deckBottom = await deck.evaluate((el) => el.getBoundingClientRect().bottom);
        await page.evaluate((bottom) => window.scrollTo(0, bottom + 200), deckBottom);
        await page.evaluate(() => window.scrollBy(0, -64));
        await expect
          .poll(() => deck.evaluate((el) => el.getBoundingClientRect().bottom))
          .toBeLessThan(0);
        await page.evaluate(() => window.scrollTo(0, 0));
        await expect
          .poll(() => deck.evaluate((el) => el.getBoundingClientRect().top))
          .toBeCloseTo(home, 0);
        await expect(page.locator('.lobby-sortbar')).toBeHidden();
      });
    }
  }

  test('the wallets count is centred on the painted title and never clipped', async ({ page }) => {
    for (const countText of ['1 Balance', '5 Balances', '12 Balances']) {
      await page.setContent(lobby({ countText, publishControlsHeight: true }));
      const m = await measureCountLine(page);
      expect(m.text).toBe(countText);
      expect(m.clipped, `${countText} is clipped: ${m.textWidth}px in ${m.zoneWidth}px`).toBe(
        false
      );
      expect(m.offCentreByPct, `${countText} is off the painted title's centre`).toBeLessThan(0.5);
    }
    // The dropped-connection case prints NOTHING - not a placeholder.
    await page.setContent(lobby({ countText: '', publishControlsHeight: true }));
    const empty = await measureCountLine(page);
    expect(empty.text.trim()).toBe('');
  });

  test('Cashier aligns its ledger title and count on one line inside the chrome at mobile and desktop widths', async ({
    page,
  }) => {
    await page.setContent(lobby({ countText: '4 Balances', publishControlsHeight: false }));
    await page.addStyleTag({ content: css('src/components/lobby/ArenaWorkspace.css') });
    await page.evaluate(() => {
      const card = document.querySelector('.cashier-my-wallets')!;
      card.classList.add('arena-case');
      card.querySelector('strong')!.textContent = 'Wallet Balances';
      const cashier = document.createElement('main');
      cashier.className = 'arena-workspace arena-cashier arena-trade';
      cashier.append(card);
      document.body.replaceChildren(cashier);
    });
    const trigger = page.locator('.lobby-wallets-trigger');
    for (const [width, count] of [
      [320, 4],
      [393, 6],
      [1024, 12],
    ]) {
      await page.setViewportSize({ width, height: 850 });
      await trigger.locator('small').evaluate((line, n) => {
        line.textContent = n + ' Balances';
      }, count);
      const g = await trigger.evaluate((button) => {
        const frame = button.getBoundingClientRect();
        const range = document.createRange();
        const textBox = (selector: string) => {
          range.selectNodeContents(button.querySelector(selector)!);
          return range.getBoundingClientRect();
        };
        const title = textBox('strong'),
          count = textBox('small');
        return {
          titleInset: title.left - frame.left,
          titleEnd: title.right,
          countStart: count.left,
          caretGap:
            button.querySelector('.lobby-wallets-trigger__chevron')!.getBoundingClientRect().left -
            count.right,
          verticalOverlap: Math.min(title.bottom, count.bottom) - Math.max(title.top, count.top),
          clipped:
            count.left < frame.left ||
            count.right > frame.right ||
            count.top < frame.top ||
            count.bottom > frame.bottom,
          background: getComputedStyle(button).backgroundImage,
        };
      });
      expect(g.titleInset).toBeGreaterThanOrEqual(0);
      expect(g.titleInset).toBeLessThan(10);
      expect(g.titleEnd).toBeLessThan(g.countStart);
      expect(g.caretGap).toBeGreaterThanOrEqual(2);
      expect(g.caretGap).toBeLessThan(24);
      expect(g.verticalOverlap).toBeGreaterThan(0);
      expect(g.clipped).toBe(false);
      expect(g.background).toBe('none');
    }
  });

  test('compact game rows fit the phone and keep touch targets', async ({ page }) => {
    await page.setContent(lobby({ countText: '5 Balances', publishControlsHeight: true }));
    await settle(page);
    const metrics = await page.locator('.compact-lobby').evaluate((table) => ({
      width: table.getBoundingClientRect().width,
      available: table.parentElement!.getBoundingClientRect().width,
      targets: [...table.querySelectorAll('.compact-lobby__open')].map(
        (el) => el.getBoundingClientRect().height
      ),
    }));
    expect(metrics.width).toBeLessThanOrEqual(metrics.available + 1);
    expect(metrics.targets.every((h) => h >= 44 && h <= 80)).toBe(true);
  });

  test('the footer frame sits on the bottom edge with nothing under it', async ({ page }) => {
    await page.setContent(lobby({ countText: '5 Balances', publishControlsHeight: true }));
    await page.evaluate(() => window.scrollTo(0, 700));
    const m = await measureChrome(page);
    expect(Math.abs(m.viewportBottom - m.frameBottom), 'strip under the frame').toBeLessThan(1);
  });
});

test.describe('mobile lobby chrome on the narrowest phone', () => {
  /* Below 357px the artwork's own aspect ratio is shorter than the 44px touch
     floor. The remainder used to sit BELOW the frame; it belongs above it. */
  test.use({ viewport: { width: 320, height: 700 }, hasTouch: true, isMobile: true });

  test('the touch floor cannot reopen a gap under the frame', async ({ page }) => {
    await page.setContent(lobby({ countText: '5 Balances', publishControlsHeight: true }));
    await page.evaluate(() => window.scrollTo(0, 700));
    const m = await measureChrome(page);
    expect(Math.abs(m.viewportBottom - m.frameBottom), 'strip under the frame').toBeLessThan(1);
    const gap = await page
      .locator('.compact-lobby')
      .evaluate(
        (el) =>
          el.getBoundingClientRect().top -
          document.querySelector('.club-lobby-command-top__campaign')!.getBoundingClientRect()
            .bottom -
          parseFloat(getComputedStyle(document.querySelector('.club-home__games')!).paddingTop)
      );
    expect(Math.abs(gap), 'gap before compact games').toBeLessThan(1);
  });
});

// The cash View failure was a native scroll target behind three chrome layers.
// This fixture executes the real mobile card component and measured scrollport.
for (const width of [375, 390]) {
  test(`cash View stays reachable between measured chrome at ${width}px`, async ({ page }) => {
    const { verifyLobbyScrollClearance } = await import('./helpers/lobby-scroll-clearance.mjs');
    await verifyLobbyScrollClearance(page, width);
  });
}

// The Messenger producer can offer a room taller than the space remaining
// above the footer. The toast consumer must honor both bounds at 200% text.
test.describe('notification reflow above Messenger and navigation', () => {
  for (const [width, height] of [
    [320, 568],
    [393, 852],
    [568, 320],
  ]) {
    for (const messengerActive of [false, true]) {
      test(`notification stack stays reachable at ${width}x${height}, Messenger ${messengerActive}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height });
        const bottom = messengerActive ? 180 : 84;
        const room = messengerActive ? height - 200 : height - 12;
        const messages = [
          'Daily Mission Settlement Confirmed With Every Diamond Recorded In The Vault Ledger And Reconciled Against The Current Wallet Before The Reward Window Closed',
          'Streak Freeze Protection Is Ready And The Protected Date Remains Visible After Reload Across Every Open Club Arena Challenge Window',
        ];
        await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1">
          <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Rajdhani:wght@600&family=Roboto+Condensed:wght@600&display=swap"><style>${css('src/components/common/Toast.css')}</style>
          <body data-toast-theme="daily-missions-casino" style="--bottom-nav-clearance:72px;--sp-messenger-toast-clearance:${messengerActive ? bottom : 0}px;--sp-messenger-toast-room:${room}px">
          <div class="toast-container">${messages.map((message) => `<div class="toast toast--success"><span class="toast__icon"></span><span class="toast__message">${message}</span><button class="toast__close" aria-label="Dismiss Notification">X</button></div>`).join('')}</div></body>`);
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '200%';
        });
        await documentFontsReady(page);
        const stack = page.locator('.toast-container');
        const geometry = await stack.evaluate((node) => {
          const box = node.getBoundingClientRect();
          return {
            top: box.top,
            bottom: box.bottom,
            viewport: innerHeight,
            scroll: node.scrollHeight,
            client: node.clientHeight,
          };
        });
        expect(geometry.top).toBeGreaterThanOrEqual(15);
        expect(geometry.bottom).toBeLessThanOrEqual(height - bottom + 1);
        expect(geometry.scroll).toBeGreaterThan(geometry.client);
        const close = stack.getByRole('button').first();
        await close.scrollIntoViewIfNeeded();
        await expect(close).toBeInViewport();
        await close.click();
      });
    }
  }
});

async function documentFontsReady(page: Page) {
  await page.evaluate(() => document.fonts.ready);
}

import { registerMobileActionStripCases } from './support/mobileActionStripCases';
registerMobileActionStripCases();

registerCssPreloadRetryCase();

import { registerObserverUpstreamGuardCases } from './support/observerUpstreamGuardCases';
registerObserverUpstreamGuardCases();

test('arena and live-table drawers keep the same phone scale and reachable Close controls', async ({
  page,
}) => {
  const arenaCss = css('src/components/navigation/HamburgerMenu.module.css');
  const tableCss = css('src/components/table/TableMenu.css');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1"><style>*{box-sizing:border-box}${arenaCss}</style>
    <aside class="drawer"><header class="utilityRail">
      <button class="closeButton" onclick="this.closest('aside').remove()">Close</button>
    </header><button class="navItem"><span class="navLabel">Table Studio</span></button></aside>`);
  const arenaWidth = (await page.locator('.drawer').boundingBox())!.width;
  const close = page.getByRole('button', { name: 'Close' });
  expect((await close.boundingBox())!.y).toBeGreaterThanOrEqual(34);
  await close.click();
  await expect(page.locator('.drawer')).toHaveCount(0);

  const scale = 600 / 390;
  await page.setViewportSize({ width: 600, height: 1298 });
  await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1"><style>${tableCss}
    :root { --sp-table-menu-scale: ${scale}; --sp-table-menu-width: ${366 * scale}px; }
    </style><aside class="table-menu__dropdown">
      <div class="table-menu__utility"><button class="table-menu__close" onclick="this.closest('aside').remove()">Close</button></div>
      <button class="table-menu__action">Change Avatar</button>
      <button class="table-menu__action">Table Studio</button>
    </aside>`);
  const tableWidth = (await page.locator('.table-menu__dropdown').boundingBox())!.width / scale;
  expect(tableWidth).toBeCloseTo(arenaWidth, 0);
  expect((await close.boundingBox())!.y / scale).toBeGreaterThanOrEqual(33.9);
  expect((await close.boundingBox())!.height / scale).toBeGreaterThanOrEqual(43.9);
  await close.click();
  await expect(page.locator('.table-menu__dropdown')).toHaveCount(0);
});
