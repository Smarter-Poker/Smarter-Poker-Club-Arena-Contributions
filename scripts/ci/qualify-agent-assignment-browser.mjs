/** Production UI proof using only the assignment job's existing reserved identities. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const PRODUCTION_BASE = 'https://smarter.poker/hub/club-arena/';
const CLUB = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
export function validateAssignmentBrowserIdentity(account, session, clubId) {
  assert.match(account?.id || '', /^[a-f0-9-]{36}$/);
  assert.equal(clubId, CLUB, 'Only the existing certification club is permitted');
  assert.match(account?.email || '', /^ca-customization-cert-postdeploy-.+@example\.invalid$/);
  assert.equal(
    session?.user?.id,
    account.id,
    'Browser session must belong to the exact reserved account'
  );
  assert.equal(
    session?.user?.email,
    account.email,
    'Browser session email must match the reserved account'
  );
  assert.ok(
    session?.access_token && session?.refresh_token,
    'Browser requires the complete real GoTrue session'
  );
}
export async function readBrowserSupport(name) {
  const { build } = await import('esbuild');
  const entryPoint = fileURLToPath(new URL(`../../tests/e2e/support/${name}.ts`, import.meta.url));
  // Resolve the maintained helper's runtime imports from its real file path.
  // The in-memory ESM module then needs no filesystem-relative specifiers.
  const { outputFiles } = await build({
    entryPoints: [entryPoint],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    write: false,
  });
  return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
}

/** Reuse the same owned browser as global setup, never a claimed-device marker. */
export async function assignmentBrowserState(account, session, clubId, baseURL = PRODUCTION_BASE) {
  validateAssignmentBrowserIdentity(account, session, clubId);
  const { fixtureBrowserDevice, fixtureBrowserStorage } =
    await readBrowserSupport('fixtureBrowserDevice');
  const device = fixtureBrowserDevice(account, session.user, account.email, baseURL);
  const storageState = fixtureBrowserStorage(device);
  storageState.origins[0].localStorage.push(
    { name: 'smarter-poker-auth', value: JSON.stringify(session) },
    { name: 'club_arena_welcome_accepted', value: 'true' },
    { name: `sp_firstrun_notif_v2_${account.id}`, value: String(Date.now()) }
  );
  return { device, storageState };
}
/* THE OPEN ROSTER RE-READS ON ITS FLOOR, NOT AT ONCE (2026-12-04).
   Dan, 2026-10-25: Player Management re-reads automatically at most once
   every 180 seconds, and since 2026-12-01 a scope change below the viewer is
   one of those automatic signals (src/lib/rosterRefreshFloor.ts,
   liveRosterRefreshPolicy). This proof gave the re-read 45 seconds, so it
   failed whenever the transfer came less than about two minutes after the
   page's last read. The wait is the time left on the floor when the scope
   event arrived, plus the page's signal debounce and settle, plus the same
   45-second allowance the proof always had. The server answer is still
   required to drop the transferred player; only the deadline moved.
   Pinned to the page's numbers by
   tests/the-agent-transfer-proof-waits-for-the-roster-floor.law.test.ts. */
export const ROSTER_REFRESH_FLOOR_MS = 180_000;
export const ROSTER_SIGNAL_SETTLE_MS = 800 + 1_200;
export const ROSTER_REREAD_ALLOWANCE_MS = 45_000;
export function rosterRereadBudgetMs(lastReadStartedAt, scopeEventAt) {
  const sinceRead = Math.max(0, scopeEventAt - lastReadStartedAt);
  const floorLeft = Math.max(0, ROSTER_REFRESH_FLOOR_MS - sinceRead);
  return floorLeft + ROSTER_SIGNAL_SETTLE_MS + ROSTER_REREAD_ALLOWANCE_MS;
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  // The proof may fail before the consumer gets to this promise.
  promise.catch(() => {});
  return { promise, resolve, reject };
}
async function bounded(promise, description, timeout = 45_000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(description)), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
const escaped = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function wireFrame(frame) {
  try {
    const raw = JSON.parse(
      typeof frame.payload === 'string' ? frame.payload : frame.payload.toString('utf8')
    );
    return Array.isArray(raw) ? { topic: raw[2], event: raw[3], payload: raw[4] } : raw;
  } catch {
    return null;
  }
}

/** A real document request retires its sockets. History navigation keeps the
 * root ProfileAccountSync owner and its already acknowledged private channel. */
export function observeAssignmentPrivateChannel(page, accountId, onMessage = () => {}) {
  let joined = deferred();
  let navigationCount = 0;
  let documentEpoch = 0;
  let acknowledged = false;
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      documentEpoch++;
      // Keep an in-flight waiter attached while a new document replaces its
      // socket. A previously acknowledged document needs fresh evidence.
      if (acknowledged) joined = deferred();
      acknowledged = false;
    }
  });
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) navigationCount++;
  });
  page.on('websocket', (socket) => {
    const socketEpoch = documentEpoch;
    socket.on('framereceived', (frame) => {
      if (socketEpoch !== documentEpoch) return;
      const message = wireFrame(frame);
      if (!String(message?.topic || '').endsWith(`profile-account:${accountId}`)) return;
      if (message.event === 'phx_reply' && message.payload?.status === 'ok') {
        acknowledged = true;
        joined.resolve();
      }
      onMessage(message);
    });
  });
  return {
    get joined() {
      return joined.promise;
    },
    get navigationCount() {
      return navigationCount;
    },
  };
}

export async function startAssignmentBrowserProof({
  account,
  session,
  clubId,
  playerId,
  playerAlias,
  evidenceDir,
  initialAssignment,
}) {
  validateAssignmentBrowserIdentity(account, session, clubId);
  assert.ok(
    typeof playerAlias === 'string' && playerAlias.trim(),
    'The actual roster alias is required'
  );
  assert.match(playerId, /^[a-f0-9-]{36}$/);
  assert.ok(evidenceDir);
  const { chromium } = await import('playwright');
  // These are the maintained server-backed first-run gates, not DOM bypasses.
  // The owning workflow uses Node20. Bundle the maintained TS gate
  // modules in memory with the repository's locked esbuild; never copy their logic.
  async function gate(name) {
    return (await readBrowserSupport(name))[name];
  }
  const { verifyFixtureEnrollment } = await readBrowserSupport('fixtureBrowserDevice');
  const ensureAcceptedTerms = await gate('ensureAcceptedTerms');
  const ensurePlayableProfile = await gate('ensurePlayableProfile');
  await mkdir(evidenceDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const contexts = [];
  const base = new URL(PRODUCTION_BASE);
  async function open(viewer, viewerSession) {
    validateAssignmentBrowserIdentity(viewer, viewerSession, clubId);
    const { device, storageState } = await assignmentBrowserState(viewer, viewerSession, clubId);
    const context = await browser.newContext({
      viewport: { width: 393, height: 852 },
      storageState,
    });
    contexts.push(context);
    return { context, device, page: await context.newPage() };
  }
  async function saveFromPlayerRecord(actor, actorSession, destinationId, beforeWrite) {
    assert.match(destinationId, /^[a-f0-9-]{36}$/);
    const { page: actorPage, device } = await open(actor, actorSession);
    await actorPage.goto(new URL(`clubs/${clubId}/members/${playerId}`, base).toString(), {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
    await ensureAcceptedTerms(actorPage);
    await ensurePlayableProfile(actorPage);
    await verifyFixtureEnrollment(actorPage, device);
    const control = actorPage.getByLabel('Assign To Agent', { exact: true });
    const select = control.getByLabel('Destination Agent', { exact: true });
    await select.selectOption(destinationId, { timeout: 60_000 });
    assert.equal(await control.getByRole('button', { name: /Review|Confirm Move/ }).count(), 0);
    await actorPage.screenshot({
      path: join(evidenceDir, `player-agent-save-${destinationId}-before.png`),
      fullPage: true,
    });
    let applied;
    // Record the actual UI-owned request before forwarding it. Never replace
    // the operation id or manufacture the response returned by production.
    await actorPage.route('**/rest/v1/rpc/fn_apply_reviewed_club_assignment', async (route) => {
      const body = route.request().postDataJSON();
      assert.equal(body.p_club_id, clubId);
      assert.deepEqual(body.p_member_user_ids, [playerId]);
      assert.equal(body.p_agent_user_id, destinationId);
      assert.match(body.p_op_id, /^[a-f0-9-]{36}$/);
      assert.match(body.p_review_token, /^[a-f0-9]{32}$/);
      assert.equal(applied, undefined, 'Save issued more than one assignment write');
      applied = body;
      await beforeWrite(body);
      await route.continue();
    });
    const response = actorPage.waitForResponse(
      (response) =>
        response.url().endsWith('/rpc/fn_apply_reviewed_club_assignment') &&
        response.request().method() === 'POST',
      { timeout: 45_000 }
    );
    // A missing button must still let the owning fixture cleanup finish.
    response.catch(() => {});
    await control.getByRole('button', { name: 'Save', exact: true }).click();
    const result = await response;
    assert.ok(result.ok(), `Save refused (${result.status()})`);
    const receipt = await result.json();
    assert.equal(receipt.success, true);
    assert.equal(receipt.operation_id, applied.p_op_id);
    assert.equal(receipt.moved, 1);
    // The saved agent disappears from destinations once the upline re-reads.
    await actorPage.waitForFunction(
      (id) => {
        const select = document.querySelector('#mm-assign-target');
        return (
          select &&
          !select.disabled &&
          select.value === '' &&
          !select.querySelector(`option[value="${id}"]`)
        );
      },
      destinationId,
      { timeout: 30_000 }
    );
    await actorPage.screenshot({
      path: join(evidenceDir, `player-agent-save-${destinationId}-after.png`),
      fullPage: true,
    });
    return applied;
  }
  try {
    // Exercise the owner fallback before any agent has this player as downline.
    if (initialAssignment) {
      await saveFromPlayerRecord(
        initialAssignment.actor,
        initialAssignment.session,
        account.id,
        initialAssignment.beforeWrite
      );
    }
    const { page, device } = await open(account, session);
    const scopeChanged = deferred(),
      rosterChanged = deferred();
    let scopeSeen = false,
      armed = false,
      lastRosterReadAt = 0,
      scopeEventAt = 0;
    const requestsAfterScope = new WeakSet();
    const channelObservation = observeAssignmentPrivateChannel(page, account.id, (message) => {
      const payload = message.payload?.payload;
      if (
        armed &&
        message.event === 'broadcast' &&
        message.payload?.event === 'account_changed' &&
        payload?.user_id === account.id &&
        payload?.club_id === clubId &&
        payload?.reason === 'member_scope_changed'
      ) {
        if (!scopeSeen) scopeEventAt = Date.now();
        scopeSeen = true;
        scopeChanged.resolve();
      }
    });
    page.on('request', (request) => {
      if (
        request.method() !== 'POST' ||
        !new URL(request.url()).pathname.endsWith('/rpc/ca_club_members_page')
      )
        return;
      if (scopeSeen) requestsAfterScope.add(request);
      else lastRosterReadAt = Date.now();
    });
    page.on('response', (response) => {
      if (!requestsAfterScope.has(response.request())) return;
      void (async () => {
        assert.ok(response.ok(), `Post-event roster read failed (${response.status()})`);
        const result = await response.json();
        assert.ok(Array.isArray(result.items), 'Post-event roster returned no verified items');
        assert.ok(
          result.items.every((row) => row.user_id !== playerId),
          'Transferred player remained in the old agent server response'
        );
        rosterChanged.resolve();
      })().catch(rosterChanged.reject);
    });
    await page.goto(new URL(`clubs/${clubId}/members`, base).toString(), {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
    await ensureAcceptedTerms(page);
    await ensurePlayableProfile(page);
    await verifyFixtureEnrollment(page, device);
    const row = page.getByRole('button', { name: new RegExp(`^Open ${escaped(playerAlias)}, `) });
    await row.waitFor({ state: 'visible', timeout: 60_000 });
    await bounded(
      channelObservation.joined,
      'The old agent never joined its owned private account channel'
    );
    const initialNavigation = channelObservation.navigationCount;
    await page.screenshot({
      path: join(evidenceDir, 'agent-transfer-source-before.png'),
      fullPage: true,
    });
    armed = true;
    return {
      saveFromPlayerRecord,
      async verifyAfterTransfer() {
        await bounded(
          scopeChanged.promise,
          'The old agent received no matching private scope broadcast'
        );
        await bounded(
          rosterChanged.promise,
          'The open roster did not request a new authorized page within its refresh floor after the scope event',
          rosterRereadBudgetMs(lastRosterReadAt, scopeEventAt)
        );
        await page
          .getByRole('list', { name: 'Club Member Directory' })
          .waitFor({ state: 'visible', timeout: 30_000 });
        await row.waitFor({ state: 'hidden', timeout: 30_000 });
        assert.equal(
          channelObservation.navigationCount,
          initialNavigation,
          'Open-screen proof navigated or reloaded after the transfer'
        );
        await page.waitForFunction(
          () =>
            document
              .querySelector('[aria-label="Club Member Directory"]')
              ?.getAttribute('aria-busy') === 'false',
          undefined,
          { timeout: 30_000 }
        );
        await page.screenshot({
          path: join(evidenceDir, 'agent-transfer-source-after.png'),
          fullPage: true,
        });
        // The direct finance route must render its actual capability refusal.
        await page.goto(new URL(`clubs/${clubId}/finance`, base).toString(), {
          waitUntil: 'domcontentloaded',
          timeout: 60_000,
        });
        await page
          .getByText('This Tool Is Restricted', { exact: true })
          .waitFor({ state: 'visible', timeout: 30_000 });
        await page
          .getByText(/Your Current Club Role Does Not Include Finance Access/i)
          .waitFor({ state: 'visible', timeout: 30_000 });
        await page.screenshot({
          path: join(evidenceDir, 'agent-transfer-bank-denied.png'),
          fullPage: true,
        });
      },
      async verifyDestination(destination, destinationSession) {
        const { page: destinationPage, device } = await open(destination, destinationSession);
        await destinationPage.goto(new URL(`clubs/${clubId}/members`, base).toString(), {
          waitUntil: 'domcontentloaded',
          timeout: 60_000,
        });
        await ensureAcceptedTerms(destinationPage);
        await ensurePlayableProfile(destinationPage);
        await verifyFixtureEnrollment(destinationPage, device);
        await destinationPage
          .getByRole('button', { name: new RegExp(`^Open ${escaped(playerAlias)}, `) })
          .waitFor({ state: 'visible', timeout: 60_000 });
        await destinationPage.screenshot({
          path: join(evidenceDir, 'agent-transfer-destination-after.png'),
          fullPage: true,
        });
      },
      async close() {
        await Promise.allSettled(contexts.map((context) => context.close()));
        await browser.close();
      },
    };
  } catch (error) {
    await Promise.allSettled(contexts.map((context) => context.close()));
    await browser.close();
    throw error;
  }
}
