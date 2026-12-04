#!/usr/bin/env node

import {
  retireTerminalWelcomeFixture,
  preparedTerminalStaffClubs,
} from './reserved-terminal-welcome-fixture.mjs';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { supabaseServerHeaders } from './supabase-auth-headers.mjs';
import { retryTransient } from './transient-retry.mjs';
import { awaitPlatformThaw, describeThaw, freezeBudgetMs } from './platform-freeze-window.mjs';

const ACCOUNT_PREFIX = 'ca-customization-cert-postdeploy-';
const ACCOUNT_SUFFIX = '@example.invalid';
const LEGACY_DIRECT_PREFIX = 'club-create-cert-';
const LEGACY_DIRECT_SUFFIX = '@smarter-poker.invalid';
const FREE_AVATAR = '/avatars/table/free_samurai@2x.webp';
const DEFAULT_E2E_CLUB_ID = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
export const DEFAULT_E2E_LIGHTNING_CLUB_ID = '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3';
export const DEFAULT_E2E_TEMPLATE_CLUB_ID = '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3';
const PROFILE_ATTEMPTS = 24;

/* EVERY PRODUCTION REQUEST HAS A DEADLINE (2026-12-04).
   Post-Deploy E2E run 47233216590's "Prepare the isolated row-delivery
   target" step sat from 00:37 to 02:20 UTC, until the job's 120-minute limit
   cancelled the whole job. A cancelled job keeps no log, so the certificate
   lost every result it had and nobody could see where it stopped. Nothing in
   this script waits that long on purpose: its loops and freeze waits are
   bounded, so the only unbounded wait left was a request with no deadline.
   Each request now gives up after REQUEST_DEADLINE_MS and fails by name.
   An abort is not a transient failure (transient-retry.mjs), so a write whose
   outcome is unknown is reported, never replayed. Pinned by
   tests/unit/productionE2EAccountRequestsHaveADeadline.test.ts. */
export const REQUEST_DEADLINE_MS = 120_000;
export function deadlineFetch(
  fetchImpl = (url, init) => globalThis.fetch(url, init),
  deadlineMs = REQUEST_DEADLINE_MS
) {
  return async (url, init = {}) => {
    try {
      return await fetchImpl(url, {
        ...init,
        signal: init.signal ?? AbortSignal.timeout(deadlineMs),
      });
    } catch (error) {
      if (error?.name !== 'TimeoutError') throw error;
      const target = String(url).replace(/^https?:\/\/[^/]+/, '');
      throw new Error(
        `Production request ${init.method || 'GET'} ${target} gave no answer within ` +
          `${deadlineMs / 1000} s; its outcome is unknown and it is not repeated.`
      );
    }
  };
}
const boundedFetch = deadlineFetch();
// The explicit natural-multirun certificate can own its account for 148 minutes.
// Recovery must never retire it while that job can still be running; preserve
// the existing fourteen minutes of provider/clock headroom (148 + 14 = 162).
export const STALE_ACCOUNT_AGE_MS = 162 * 60_000;
/*
 * STALE CLEANUP DRAINS, BOUNDED BY TIME, NOT BY COUNT (2026-10-31).
 *
 * This used to refuse outright when more than 20 stale accounts existed
 * ("Refusing to clean more than 20 stale accounts at once"), and it ran only
 * inside certification jobs. Once residue passed 20 the recovery could never
 * run again, and the queue grew to 429 PostDeploy / crest_cert identities and
 * three live 'Crest Cert' clubs. It now works through the inventory page
 * by page until it ends or its time budget is spent (STALE_INVENTORY_PAGE
 * below); the hourly Cert Residue Sweep workflow
 * (.github/workflows/cert-residue-sweep.yml) gives it a long budget, and a
 * certification job's own cleanup a short one. The 162-minute age floor
 * (STALE_ACCOUNT_AGE_MS) is unchanged: nothing younger is ever a candidate.
 */
/*
 * THE INVENTORY IS WALKED PAGE BY PAGE (2026-11-25).
 *
 * fn_ca_stale_certification_accounts returns only the 21 oldest listed
 * identities, and the sweep keeps some identities for good (the owner of
 * record of a retired fixture, a player of record of its finished game): a
 * kept identity is never deleted, so it never leaves the listing. On
 * 2026-11-25 the listing held 21 and every stale one was kept, with Rabbit
 * Hunt Certification adding one a day. A page full of identities no door
 * removes hides every newer stale identity, which is the failure of
 * 2026-11-14 (39 filled the LIMIT 21) and of 2026-10-31 above. The sweep now
 * reads fn_ca_stale_certification_accounts_after (20261125235742): the same
 * listing, strictly after the last identity of the previous page, until a
 * short page ends it or the time budget is spent.
 */
export const STALE_INVENTORY_PAGE = 21;
export const STALE_CLEANUP_DEFAULT_BUDGET_MS = 6 * 60_000;
function staleCleanupBudgetMs(environment, budgetMs) {
  if (Number.isFinite(budgetMs) && budgetMs > 0) return budgetMs;
  const fromEnvironment = Number(environment?.STALE_CLEANUP_BUDGET_MS);
  return Number.isFinite(fromEnvironment) && fromEnvironment > 0
    ? fromEnvironment
    : STALE_CLEANUP_DEFAULT_BUDGET_MS;
}
const FRESH_SCHEDULE_CLAIM_RETRY_DELAYS_MS = Object.freeze([
  2_000, 4_000, 8_000, 16_000, 30_000, 60_000, 120_000, 90_000,
]);
/**
 * A brand-new fixture is still being seeded for this long after its club row
 * is written: the daily MTT schedule spawns three days ahead and the Spin and
 * Sit & Go board opens its first games. A lineage refusal inside that window
 * is the door seeing a spawn mid-write, and it is retried on the same bounded
 * schedule as a fresh claim. Production run 37791369175: refused at 14:20:51
 * with the third spawn materialized at 14:20:50.78; by the time the claim was
 * re-read every spawn had a tournament, so the refusal was taken as final and
 * the fixture leaked. Thirty minutes later the same door retired it pristine.
 */
export const FIXTURE_SEEDING_WINDOW_MS = 10 * 60_000;
// The exact names the guarded certification-retirement coordinator accepts.
// re-checks them, but this side refuses first so an unrecognized club is never
// even offered to it. The welcome prefixes are the Create Club certificate's
// own fixtures; 'Cert RH ' is scripts/ci/certify-rabbit-hunt.mjs's club, which
// its own run retires through fn_retire_settled_club and no welcome door
// recognizes (they check the Crest names themselves), so the stale sweep only
// ever records a retired one as the owner's retained history (2026-11-07, #9830).
const WELCOME_CLUB_NAME_PREFIXES = ['Crest Cert ', 'Preset Crest Cert '];
export const RABBIT_HUNT_CLUB_NAME_PREFIX = 'Cert RH ';
// 'Cert HU ' is scripts/ci/certify-heads-up-rematch.mjs's club (2026-11-09). Like
// a rabbit-hunt club it has played by design and its own run retires it through
// fn_retire_settled_club; retired, it is the owner's retained history.
export const HEADS_UP_CLUB_NAME_PREFIX = 'Cert HU ';
const CERTIFICATION_CLUB_NAME_PREFIXES = [
  ...WELCOME_CLUB_NAME_PREFIXES,
  RABBIT_HUNT_CLUB_NAME_PREFIX,
  HEADS_UP_CLUB_NAME_PREFIX,
];
/** How a reader runs the sweep itself, and the residue pattern it drains (issue #9830). */
export const STALE_RESIDUE_SWEEP_HINT =
  'Run the Cert Residue Sweep by hand (Actions > Cert Residue Sweep > Run workflow, which runs ' +
  '`node scripts/ci/production-e2e-account.mjs sweep-stale-residue`); a stale reserved identity ' +
  'that still owns a certification club or holds seat or membership history is the residue ' +
  'pattern of issue #9830, and this certification is its only reader.';

/**
 * How many separate freezes one cleanup may sit through. Section 13 schedules
 * exactly one break an hour, and the September 17 owner update allows a
 * corrected release one extra certified recovery window - so two is every
 * freeze this job can legitimately meet, and a third refusal is a defect
 * rather than the schedule.
 */
const PLATFORM_FREEZE_MAX_WAITS = 2;

/**
 * A freeze reaches this script two ways. A guarded door that knows about the
 * break answers `{ reason: 'platform_is_frozen' }`; a door that writes an
 * append-only journal is stopped one level lower by the freeze trigger, which
 * RAISES "PLATFORM_FROZEN: the platform is on a scheduled maintenance break.
 * ... it will succeed when play resumes." Both mean "wait for the thaw", not
 * "the fixture is broken". 2026-10-11 runs 38148991448 (account sweep) and
 * 38161401967 (two fixture clubs) failed red on the raised form while the
 * scheduled break ran; a later run retired the same clubs untouched.
 */
export const isPlatformFreezeRefusal = (error) => {
  if (!error) return false;
  const message = `${error?.message || ''} ${error?.body?.message || ''}`;
  return (
    String(error.code || error?.body?.code || '') === '55006' ||
    /PLATFORM_FROZEN/.test(message) ||
    /platform is on a scheduled maintenance break/i.test(message)
  );
};

/**
 * Wait for the freeze to END. Never a tick count: 0 of the 435 breaks measured
 * between 2026-09-16 and 2026-09-30 finished inside the 370s this loop used to
 * allow. `scripts/ci/platform-freeze-window.mjs` carries the whole measurement
 * and derives the budget from the break row itself.
 */
async function waitOutPlatformFreeze(configuration, fetchImpl, wait) {
  let breakRow = null;
  try {
    const rows = await serviceRequest(
      configuration,
      '/rest/v1/engine_maintenance_break' +
        '?select=phase,break_started_at,break_ends_at,enforce_freeze&limit=1',
      {},
      fetchImpl
    );
    breakRow = Array.isArray(rows) ? rows[0] || null : null;
  } catch (error) {
    // 10.86 rule 2: unreadable is not empty. Fall back to the ceiling the
    // database itself enforces, and say that is what happened.
    console.log(
      `[production-e2e-account] the maintenance break row could not be read (${error.message}); ` +
        "sizing the wait from the database's own 15 minute freeze ceiling."
    );
  }
  const result = await awaitPlatformThaw({
    isFrozen: async () =>
      (await serviceRequest(
        configuration,
        '/rest/v1/rpc/fn_platform_frozen',
        { method: 'POST', body: '{}' },
        fetchImpl
      )) === true,
    budgetMs: freezeBudgetMs(breakRow, Date.now()),
    sleep: wait,
  });
  console.log(`[production-e2e-account] ${describeThaw(result)}`);
  return result;
}

function headers(key, hasBody = false) {
  return supabaseServerHeaders(key, {
    Accept: 'application/json',
    ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
  });
}

function requireEnvironment(environment) {
  const supabaseUrl = (environment.SUPABASE_URL || '').replace(/\/$/, '');
  const serviceRoleKey = environment.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.');
  }
  return { supabaseUrl, serviceRoleKey };
}

function fixturePath(environment) {
  return (
    environment.E2E_TEST_ACCOUNT_FILE ||
    join(environment.RUNNER_TEMP || process.cwd(), 'club-arena-production-e2e-account.json')
  );
}

/** The first-run account's own record, so its cleanup never touches the main one. */
function firstRunFixturePath(environment) {
  return (
    environment.FIRST_RUN_ACCOUNT_FILE ||
    join(environment.RUNNER_TEMP || process.cwd(), 'club-arena-production-first-run-account.json')
  );
}

function removalReceiptPath(path) {
  return `${path}.removed`;
}

/** Did a cleanup in this job already remove and verify `email`? */
function removalReceiptNames(path, email) {
  try {
    const receipt = JSON.parse(readFileSync(removalReceiptPath(path), 'utf8'));
    return receipt?.email === email;
  } catch {
    return false;
  }
}

function reserved(email) {
  return (
    (email.startsWith(ACCOUNT_PREFIX) && email.endsWith(ACCOUNT_SUFFIX)) ||
    (email.startsWith(LEGACY_DIRECT_PREFIX) && email.endsWith(LEGACY_DIRECT_SUFFIX))
  );
}

async function responseBody(response) {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function serviceRequest(configuration, path, init = {}, fetchImpl = boundedFetch) {
  const response = await fetchImpl(`${configuration.supabaseUrl}${path}`, {
    ...init,
    headers: {
      ...headers(configuration.serviceRoleKey, Boolean(init.body)),
      ...(init.headers || {}),
    },
  });
  const body = await responseBody(response);
  if (!response.ok) {
    // status/code/body ride on the error so a caller can tell a slow database
    // (retry) from a guard speaking (refuse) without parsing the message.
    throw Object.assign(
      new Error(
        `Supabase service request ${init.method || 'GET'} ${path} failed (${response.status}): ` +
          JSON.stringify(body).slice(0, 400)
      ),
      {
        status: response.status,
        code: body && typeof body === 'object' ? body.code : undefined,
        body,
      }
    );
  }
  return body;
}

async function waitForProfile(configuration, userId, fetchImpl, wait) {
  for (let attempt = 0; attempt < PROFILE_ATTEMPTS; attempt += 1) {
    const rows = await serviceRequest(
      configuration,
      `/rest/v1/profiles?select=id&id=eq.${encodeURIComponent(userId)}`,
      {},
      fetchImpl
    );
    if (Array.isArray(rows) && rows.some((row) => row.id === userId)) return;
    await wait(250);
  }
  throw new Error(`Temporary production E2E account ${userId} never received a profile row.`);
}

async function normalizeProfile(configuration, userId, fetchImpl) {
  await serviceRequest(
    configuration,
    `/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ arena_avatar_url: FREE_AVATAR }),
    },
    fetchImpl
  );
  const rows = await serviceRequest(
    configuration,
    `/rest/v1/profiles?select=id,arena_avatar_url&id=eq.${encodeURIComponent(userId)}`,
    {},
    fetchImpl
  );
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0].arena_avatar_url !== FREE_AVATAR) {
    throw new Error(`Temporary production E2E account ${userId} was not normalized.`);
  }
}

export async function cleanupProductionE2EAccount({
  environment = process.env,
  fetchImpl = boundedFetch,
  wait = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds)),
  record,
  // The reserved email this job's `create` step exported (SP_EMAIL /
  // FIRST_RUN_EMAIL). Passed by the CLI only.
  expectedEmail,
  databaseClientFactory,
} = {}) {
  const path = fixturePath(environment);
  const account = record || (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null);
  if (!account) {
    /* A RUN THAT CREATED AN ACCOUNT CANNOT CALL ITS LOSS A NO-OP (2026-10-31).
       `create` exports the reserved email in the same breath as it writes the
       record. If the email is here and the record is not, this job made an
       identity it can no longer prove it removed: exit non-zero, so the run
       says it may have left its own account behind (429 leaked identities
       accumulated behind green runs). */
    if (
      expectedEmail &&
      reserved(String(expectedEmail)) &&
      !removalReceiptNames(path, expectedEmail)
    ) {
      throw new Error(
        'This run created a reserved certification account but its fixture record is missing; ' +
          'its removal cannot be verified (the hourly Cert Residue Sweep will recover it).'
      );
    }
    console.log('[production-e2e-account] no fixture record exists; cleanup is a no-op.');
    return false;
  }
  if (!account.id || !reserved(account.email || '')) {
    throw new Error('Refusing to clean an account outside the reserved post-deploy namespace.');
  }

  const configuration = requireEnvironment(environment);
  if (account.templateFixtureRequest) {
    const retainedRetiredClubs = [];
    await retireProductionCreateClubFixtures({
      environment,
      fetchImpl,
      wait,
      record: account,
      retainedRetiredClubs,
      terminalFixtureOnly: true,
      databaseClientFactory,
    });
    if (retainedRetiredClubs.length) {
      const receipt = {
        disposition: 'retained_terminal_fixture_owner',
        user_id: account.id,
        email: account.email,
        club_ids: retainedRetiredClubs,
        auth_deleted: false,
        observed_at: new Date().toISOString(),
      };
      writeFileSync(`${path}.retained-terminal.json`, `${JSON.stringify(receipt)}\n`, {
        mode: 0o600,
      });
      console.log(`[production-e2e-account] ${JSON.stringify(receipt)}`);
      return true;
    }
  }
  // The cleanup door is ONE PostgREST transaction: a lock or statement timeout
  // rolls all of it back, and a replay of a door that already removed the
  // identity answers `already_removed`. So a database that was only busy is
  // asked again, bounded, instead of leaking the identity and failing the
  // certificate (run 38770284952, 2026-10-15 17:38 UTC: "canceling statement
  // due to lock timeout").
  // A refusal (`success: false`, an application SQLSTATE) is never retried.
  const askCleanupDoor = () =>
    retryTransient(
      () =>
        serviceRequest(
          configuration,
          '/rest/v1/rpc/cleanup_reserved_certification_account',
          { method: 'POST', body: JSON.stringify({ p_user_id: account.id }) },
          fetchImpl
        ),
      { wait, label: `cleanup of reserved certification account ${account.id}` }
    );
  let result;
  for (let freezesWaited = 0; ; ) {
    try {
      result = await askCleanupDoor();
    } catch (error) {
      if (!isPlatformFreezeRefusal(error)) throw error;
      // The raised form of the same refusal: one transaction, rolled back.
      result = { success: false, reason: 'platform_is_frozen' };
    }
    if (result?.success === true || result?.reason === 'auth_soft_delete_required') break;
    if (result?.reason !== 'platform_is_frozen') {
      throw new Error(
        `Guarded test-account sweep refused ${account.id}: ${String(result?.reason || 'unknown')}`
      );
    }
    if (freezesWaited >= PLATFORM_FREEZE_MAX_WAITS) {
      throw new Error(
        `Guarded test-account sweep refused ${account.id}: platform_is_frozen across ` +
          `${freezesWaited} complete freezes, which is more than section 13 schedules.`
      );
    }
    freezesWaited += 1;
    console.log('[production-e2e-account] the platform freeze is active; waiting for the thaw.');
    const thaw = await waitOutPlatformFreeze(configuration, fetchImpl, wait);
    if (thaw.outcome !== 'thawed') {
      throw new Error(
        `Guarded test-account sweep refused ${account.id}: platform_is_frozen; ` +
          describeThaw(thaw)
      );
    }
  }
  if (result?.reason === 'auth_soft_delete_required') {
    if (result.user_id !== account.id || result.email !== account.email) {
      throw new Error('Reserved ledger actor retirement did not match the owned fixture.');
    }
    // Use GoTrue's supported transaction: retain the UUID, clear credentials
    // and revoke only this disposable identity's sessions/refresh tokens.
    // An unknown response retains the fixture record; the next cleanup reads
    // the durable terminal state before deciding whether any action remains.
    await serviceRequest(
      configuration,
      `/auth/v1/admin/users/${encodeURIComponent(account.id)}`,
      { method: 'DELETE', body: JSON.stringify({ should_soft_delete: true }) },
      fetchImpl
    );
    result = await askCleanupDoor();
    if (result?.success !== true || result?.disposition !== 'retained_ledger_actor') {
      throw new Error(`Reserved ledger actor ${account.id} retirement is not verified.`);
    }
  }
  const verification = await fetchImpl(
    `${configuration.supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(account.id)}`,
    { headers: headers(configuration.serviceRoleKey) }
  );
  const retained = result?.disposition === 'retained_ledger_actor';
  if (retained) {
    const body = await responseBody(verification);
    const user = body?.user || body;
    if (verification.status !== 200 || user?.id !== account.id || !user?.deleted_at) {
      throw new Error(`Reserved ledger actor ${account.id} Auth retirement is not verified.`);
    }
  } else if (verification.status !== 404) {
    const body = await responseBody(verification);
    throw new Error(
      `Reserved account ${account.id} remains after cleanup (${verification.status}): ` +
        JSON.stringify(body).slice(0, 300)
    );
  }
  if (!record && existsSync(path)) {
    // Leave a receipt where the record was, so a later cleanup of the same
    // job (an in-script cleanup followed by the workflow's always() step)
    // knows the identity it exported was removed and verified, not lost.
    writeFileSync(
      removalReceiptPath(path),
      `${JSON.stringify({ id: account.id, email: account.email, removedAt: new Date().toISOString() })}\n`,
      { mode: 0o600 }
    );
    unlinkSync(path);
  }
  console.log(
    retained
      ? '[production-e2e-account] reserved ledger actor retained; Auth retirement verified.'
      : '[production-e2e-account] reserved account hard-deleted and absence verified.'
  );
  return true;
}

/**
 * The live-table certificate observes union tournament boards (MTT, SPIN, SNG)
 * as a spectator. Union games are readable only by members of a club in the
 * union's scope (fn_poker_can_read_games behind the restrictive table policy),
 * so an identity with no membership can read the platform Diamond Arena but no
 * Midway board at all, and SPIN/SNG (which run only in the union) were never
 * observable. Join the reserved identity to one union club through the same
 * public door the staff helper uses, as an ordinary zero-balance player: no
 * role change, no balance, removed with the identity by cleanup.
 */
export async function prepareProductionE2ESpectatorMembership({
  environment = process.env,
  fetchImpl = boundedFetch,
} = {}) {
  return prepareProductionE2EStaffMembership({
    environment: {
      ...environment,
      E2E_CLUB_ID: environment.E2E_SPECTATOR_CLUB_ID || DEFAULT_E2E_CLUB_ID,
    },
    fetchImpl,
    memberRole: 'player',
  });
}

/**
 * Give only the short-lived reserved certification identity enough authority
 * to open staff-only Club Arena surfaces. The account is created immediately
 * before this call and must have no membership yet: refusing an existing row
 * keeps this helper from ever changing a real player's role or balance.
 * cleanup_reserved_certification_account removes this zero-balance fixture
 * with the identity at the end of the post-deploy job.
 */
export async function prepareProductionE2EStaffMembership({
  environment = process.env,
  fetchImpl = boundedFetch,
  requireStandalone = false,
  reusePreparedMembership = false,
  memberRole = 'admin',
  wait = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds)),
} = {}) {
  if (memberRole !== 'admin' && memberRole !== 'player')
    throw new Error('Reserved membership role must be admin or player.');
  const path = fixturePath(environment);
  const account = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
  if (!account?.id || !reserved(account.email || '')) {
    throw new Error('Refusing to prepare staff access outside the reserved post-deploy namespace.');
  }

  const configuration = requireEnvironment(environment);
  const anonKey = environment.SUPABASE_ANON_KEY || environment.VITE_SUPABASE_ANON_KEY || '';
  if (!anonKey) throw new Error('SUPABASE_ANON_KEY or VITE_SUPABASE_ANON_KEY is required.');
  const clubId = environment.E2E_CLUB_ID || DEFAULT_E2E_CLUB_ID;
  if (requireStandalone) {
    const clubs = await serviceRequest(
      configuration,
      `/rest/v1/clubs?id=eq.${encodeURIComponent(clubId)}&select=id,union_id,status`,
      {},
      fetchImpl
    );
    if (
      !Array.isArray(clubs) ||
      clubs.length !== 1 ||
      clubs[0].id !== clubId ||
      clubs[0].union_id !== null ||
      clubs[0].status !== 'active'
    ) {
      throw new Error('Template certification requires one active standalone club.');
    }
  }
  const query = new URLSearchParams({
    select: 'club_id,user_id,role,status,chip_balance',
    club_id: `eq.${clubId}`,
    user_id: `eq.${account.id}`,
  });
  const existing = await serviceRequest(
    configuration,
    `/rest/v1/club_members?${query.toString()}`,
    {},
    fetchImpl
  );
  if (!Array.isArray(existing)) {
    throw new Error('Reserved staff membership preflight returned a non-array body.');
  }
  if (reusePreparedMembership && existing.length === 1) {
    const row = existing[0];
    if (
      row.club_id === clubId &&
      row.user_id === account.id &&
      row.role === memberRole &&
      row.status === 'active' &&
      Number(row.chip_balance) === 0
    )
      return row;
  }
  if (existing.length > 0) {
    throw new Error(
      'Refusing to change an existing Club Arena membership for staff certification.'
    );
  }

  // Membership creation itself must go through the public join contract. The
  // database correctly rejects even service-role inserts that bypass it.
  const authResponse = await fetchImpl(
    `${configuration.supabaseUrl}/auth/v1/token?grant_type=password`,
    {
      method: 'POST',
      headers: { apikey: anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: account.email, password: account.password }),
    }
  );
  const session = await responseBody(authResponse);
  if (!authResponse.ok || !session?.access_token) {
    throw new Error(`Reserved staff authentication failed (${authResponse.status}).`);
  }
  const joinResponse = await fetchImpl(`${configuration.supabaseUrl}/rest/v1/rpc/fn_join_club`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${session.access_token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ p_club_id: clubId }),
  });
  const joinResult = await responseBody(joinResponse);
  if (!joinResponse.ok || joinResult?.error) {
    throw new Error(`Reserved staff public join failed (${joinResponse.status}).`);
  }

  const joined = await serviceRequest(
    configuration,
    `/rest/v1/club_members?${query.toString()}`,
    {},
    fetchImpl
  );
  const joinedRow = Array.isArray(joined) ? joined[0] : null;
  if (joined?.length !== 1 || Number(joinedRow?.chip_balance) !== 0) {
    throw new Error('Reserved staff public join did not create one zero-balance membership.');
  }

  // The promotion is idempotent (same values every time) and a statement
  // timeout commits nothing, so a busy club is asked again, bounded, instead of
  // failing the certificate (run 40153826373, 2026-10-25 03:19 UTC: Midway
  // promotion "canceling statement due to statement timeout"; 71 ms when
  // re-measured). A refusal is never retried.
  const created = await retryTransient(
    () =>
      serviceRequest(
        configuration,
        `/rest/v1/club_members?club_id=eq.${encodeURIComponent(clubId)}&user_id=eq.${encodeURIComponent(account.id)}&select=club_id,user_id,role,status,chip_balance`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          // Staff sit under no agent. The join door places every new member
          // under the club owner (20261026031314), so the admin promotion
          // clears that placement; a spectator player keeps it.
          body: JSON.stringify(
            memberRole === 'admin'
              ? { role: memberRole, status: 'active', is_active: true, agent_id: null }
              : { role: memberRole, status: 'active', is_active: true }
          ),
        },
        fetchImpl
      ),
    { wait, label: `reserved ${memberRole} membership promotion in ${clubId}` }
  );
  const row = Array.isArray(created) ? created[0] : null;
  if (
    created?.length !== 1 ||
    row?.club_id !== clubId ||
    row?.user_id !== account.id ||
    row?.role !== memberRole ||
    row?.status !== 'active' ||
    Number(row?.chip_balance) !== 0
  ) {
    throw new Error('Reserved staff membership was not created exactly as requested.');
  }
  console.log(
    memberRole === 'admin'
      ? '[production-e2e-account] isolated zero-balance staff membership verified.'
      : '[production-e2e-account] isolated zero-balance spectator membership verified.'
  );
  return row;
}

/** Reuse the same reserved, zero-balance public-join fixture in a standalone
 * club. A union member club correctly refuses this creation route regardless
 * of its local admin membership; never weaken that gate or mint a test club. */
export function prepareProductionE2ETemplateMembership({
  environment = process.env,
  fetchImpl = boundedFetch,
} = {}) {
  return prepareProductionE2EStaffMembership({
    environment: {
      ...environment,
      E2E_CLUB_ID: environment.E2E_TEMPLATE_CLUB_ID || DEFAULT_E2E_TEMPLATE_CLUB_ID,
    },
    fetchImpl,
    requireStandalone: true,
  });
}

/** Qualify the unchanged money-writing creation door before committing the
 * owned fixture. Claims come from this reserved account's verified login. */
async function createIsolatedTemplateClub({
  environment,
  claims,
  args,
  databaseClientFactory,
  commit = false,
}) {
  if (!environment.DATABASE_URL)
    throw new Error('Template fixture creation requires DATABASE_URL for rollback qualification.');
  const client = databaseClientFactory
    ? await databaseClientFactory(environment.DATABASE_URL)
    : new (await import('pg')).Client({
        connectionTimeoutMillis: 30_000,
        query_timeout: 180_000,
        connectionString: environment.DATABASE_URL,
        application_name: commit
          ? 'postdeploy-template-create'
          : 'postdeploy-template-create-rollback',
      });
  await client.connect();
  try {
    await client.query('BEGIN');
    let completed = false;
    let failure;
    try {
      await client.query("SET LOCAL statement_timeout = '120s'");
      await client.query("SET LOCAL lock_timeout = '15s'");
      await client.query(
        "SELECT set_config('request.jwt.claims',$1,true),set_config('request.jwt.claim.sub',$2,true)",
        [JSON.stringify(claims), claims.sub]
      );
      await client.query('SET LOCAL ROLE authenticated');
      const result = await client.query(
        'SELECT public.fn_create_club_atomic($1::uuid,$2::text,$3::text,$4::text,$5::boolean,$6::boolean,$7::text) AS club',
        Object.values(args)
      );
      const club = result.rows?.[0]?.club;
      if (
        !club?.id ||
        club.owner_id !== claims.sub ||
        club.name !== args.p_name ||
        club.union_id !== null ||
        club.is_public !== false ||
        club.requires_approval !== true
      )
        throw new Error(
          'Rolled-back template creation did not preserve its owned standalone identity.'
        );
      const member = await client.query(
        'SELECT role,status,chip_balance FROM public.club_members WHERE club_id=$1::uuid AND user_id=$2::uuid',
        [club.id, claims.sub]
      );
      if (
        member.rows?.length !== 1 ||
        member.rows[0].role !== 'owner' ||
        member.rows[0].status !== 'active' ||
        Number(member.rows[0].chip_balance) !== 0
      )
        throw new Error(
          'Rolled-back template creation changed the reserved owner balance or authority.'
        );
      // The welcome schedule is created synchronously. Disable it through the
      // normal owner door before this transaction becomes visible to workers;
      // otherwise a long browser run can spawn/cancel a tournament and create
      // immutable escrow history that pristine-fixture retirement must refuse.
      const schedules = await client.query(
        `SELECT s.id,s.club_id,s.union_id,s.active
           FROM public.club_welcome_package_items i
           JOIN public.tournament_schedules s ON s.id=i.entity_id
          WHERE i.club_id=$1::uuid AND i.entity_kind='tournament_schedule'
            AND i.retired_at IS NULL`,
        [club.id]
      );
      const schedule = schedules.rows?.[0];
      if (
        schedules.rows?.length !== 1 ||
        !schedule?.id ||
        schedule.club_id !== club.id ||
        schedule.union_id !== null
      )
        throw new Error('Owned template welcome schedule lineage was not exact.');
      const disabled = await client.query(
        'SELECT public.fn_delete_tournament_schedule($1::uuid) AS result',
        [schedule.id]
      );
      if (
        disabled.rows?.[0]?.result?.ok !== true ||
        disabled.rows[0].result.schedule_id !== schedule.id
      )
        throw new Error('Owned template welcome schedule isolation was refused.');
      const readback = await client.query(
        'SELECT id,club_id,union_id,active FROM public.tournament_schedules WHERE id=$1::uuid',
        [schedule.id]
      );
      if (
        readback.rows?.length !== 1 ||
        readback.rows[0].id !== schedule.id ||
        readback.rows[0].club_id !== club.id ||
        readback.rows[0].union_id !== null ||
        readback.rows[0].active !== false
      )
        throw new Error('Owned template welcome schedule remained active.');
      await client.query(commit ? 'COMMIT' : 'ROLLBACK');
      completed = true;
      return club;
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      if (!completed) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          if (!failure) throw rollbackError;
        }
      }
    }
  } finally {
    await client.end();
  }
}

export async function qualifyTemplateClubCreate(options) {
  return createIsolatedTemplateClub({ ...options, commit: false });
}

/** A template book must stay standalone. Provision one private, task-owned
 * Crest Cert through normal creation instead of adopting mutable player clubs. */
export async function prepareProductionE2ETemplateFixture({
  environment = process.env,
  fetchImpl = boundedFetch,
  databaseClientFactory,
  wait = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds)),
} = {}) {
  if (environment.E2E_TEMPLATE_CLUB_ID)
    return prepareProductionE2ETemplateMembership({ environment, fetchImpl });
  const path = fixturePath(environment);
  const account = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
  if (!account?.id || !reserved(account.email || ''))
    throw new Error(
      'Refusing to create a template club outside the reserved post-deploy namespace.'
    );
  const configuration = requireEnvironment(environment);
  const anonKey = environment.SUPABASE_ANON_KEY || environment.VITE_SUPABASE_ANON_KEY || '';
  if (!anonKey) throw new Error('SUPABASE_ANON_KEY or VITE_SUPABASE_ANON_KEY is required.');
  if (!environment.DATABASE_URL)
    throw new Error('Template fixture creation requires DATABASE_URL for rollback qualification.');
  const login = await fetchImpl(`${configuration.supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: account.email, password: account.password }),
  });
  const session = await responseBody(login);
  if (!login.ok || !session?.access_token)
    throw new Error('Reserved template authentication failed.');
  const authHeaders = { apikey: anonKey, Authorization: `Bearer ${session.access_token}` };
  const verified = await fetchImpl(`${configuration.supabaseUrl}/auth/v1/user`, {
    headers: authHeaders,
  });
  const user = await responseBody(verified);
  const claims = JSON.parse(
    Buffer.from(String(session.access_token).split('.')[1] || '', 'base64url').toString('utf8')
  );
  if (
    !verified.ok ||
    user?.id !== account.id ||
    claims?.sub !== account.id ||
    claims.role !== 'authenticated'
  )
    throw new Error('Reserved template login identity was not verified.');
  account.templateFixtureRequest ||= { requestId: randomUUID() };
  const request = account.templateFixtureRequest;
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(request.requestId || '')
  )
    throw new Error('Template fixture request identity is invalid.');
  const args = {
    p_request_id: request.requestId,
    p_name: `Crest Cert Template ${request.requestId.slice(0, 8)}`,
    p_description: 'Disposable post-deploy standalone template certificate',
    p_color_theme: 'royal-blue',
    p_is_public: false,
    p_requires_approval: true,
    p_logo_url: null,
  };
  // Persist before the possible side effect. An unknown response retains the
  // same operation; recovery reads its creation receipt instead of duplicating it.
  writeFileSync(path, JSON.stringify(account), { mode: 0o600 });
  const receipts = await serviceRequest(
    configuration,
    `/rest/v1/club_creation_requests?user_id=eq.${encodeURIComponent(account.id)}&request_id=eq.${encodeURIComponent(request.requestId)}&select=club_id`,
    {},
    fetchImpl
  );
  if (!Array.isArray(receipts) || receipts.length > 1)
    throw new Error('Template creation receipt is ambiguous.');
  let club;
  if (receipts.length) {
    const rows = await serviceRequest(
      configuration,
      `/rest/v1/clubs?id=eq.${encodeURIComponent(receipts[0].club_id)}&select=id,name,owner_id,union_id,status,is_public,requires_approval`,
      {},
      fetchImpl
    );
    club = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  } else {
    // Club creation writes chip_transactions, which the hourly break refuses
    // (CLAUDE.md section 13). Both the rolled-back qualification and the
    // creation are single transactions, so a freeze refusal committed nothing
    // and the same request id is safe to send again once the break ends.
    // 2026-10-14 run 38641820985 opened inside the :55 break and failed here.
    for (let freezesWaited = 0; ; ) {
      try {
        await qualifyTemplateClubCreate({ environment, claims, args, databaseClientFactory });
        club = await createIsolatedTemplateClub({
          environment,
          claims,
          args,
          databaseClientFactory,
          commit: true,
        });
        break;
      } catch (error) {
        if (!isPlatformFreezeRefusal(error)) throw error;
        if (freezesWaited >= PLATFORM_FREEZE_MAX_WAITS) {
          throw new Error(
            `Template club creation was refused for the platform freeze across ` +
              `${freezesWaited} complete freezes, which is more than section 13 schedules.`
          );
        }
        freezesWaited += 1;
        console.log(
          '[production-e2e-account] the platform freeze refused template creation; ' +
            'waiting for the thaw.'
        );
        const thaw = await waitOutPlatformFreeze(configuration, fetchImpl, wait);
        if (thaw.outcome !== 'thawed')
          throw new Error(
            `Template club creation was refused for the freeze; ${describeThaw(thaw)}`
          );
      }
    }
  }
  if (
    !/^[0-9a-f-]{36}$/.test(club?.id || '') ||
    club.owner_id !== account.id ||
    club.name !== args.p_name ||
    club.union_id !== null ||
    club.status !== 'active' ||
    club.is_public !== false ||
    club.requires_approval !== true
  )
    throw new Error('Owned template club identity or isolation readback failed.');
  const welcomeItems = await serviceRequest(
    configuration,
    `/rest/v1/club_welcome_package_items?club_id=eq.${club.id}` +
      '&entity_kind=eq.tournament_schedule&retired_at=is.null&select=entity_id',
    {},
    fetchImpl
  );
  if (!Array.isArray(welcomeItems) || welcomeItems.length !== 1 || !welcomeItems[0]?.entity_id)
    throw new Error('Persisted template welcome schedule lineage was not exact.');
  const isolatedSchedules = await serviceRequest(
    configuration,
    `/rest/v1/tournament_schedules?id=eq.${encodeURIComponent(welcomeItems[0].entity_id)}` +
      '&select=id,club_id,union_id,active',
    {},
    fetchImpl
  );
  if (
    !Array.isArray(isolatedSchedules) ||
    isolatedSchedules.length !== 1 ||
    isolatedSchedules[0].id !== welcomeItems[0].entity_id ||
    isolatedSchedules[0].club_id !== club.id ||
    isolatedSchedules[0].union_id !== null ||
    isolatedSchedules[0].active !== false
  )
    throw new Error('Persisted template welcome schedule isolation was not verified.');
  const persisted = await serviceRequest(
    configuration,
    `/rest/v1/clubs?id=eq.${club.id}&select=id,name,owner_id,union_id,status,is_public,requires_approval`,
    {},
    fetchImpl
  );
  const owner = await serviceRequest(
    configuration,
    `/rest/v1/club_members?club_id=eq.${club.id}&user_id=eq.${account.id}&select=role,status,chip_balance`,
    {},
    fetchImpl
  );
  if (
    !Array.isArray(persisted) ||
    persisted.length !== 1 ||
    persisted[0].owner_id !== account.id ||
    persisted[0].name !== args.p_name ||
    persisted[0].union_id !== null ||
    persisted[0].status !== 'active' ||
    persisted[0].is_public !== false ||
    persisted[0].requires_approval !== true ||
    !Array.isArray(owner) ||
    owner.length !== 1 ||
    owner[0].role !== 'owner' ||
    owner[0].status !== 'active' ||
    Number(owner[0].chip_balance) !== 0
  )
    throw new Error('Owned template club or zero-balance owner persistence proof failed.');
  request.clubId = club.id;
  writeFileSync(path, JSON.stringify(account), { mode: 0o600 });
  if (environment.GITHUB_ENV)
    appendFileSync(environment.GITHUB_ENV, `E2E_TEMPLATE_CLUB_ID=${club.id}\n`);
  return club;
}

/** Lightning operator authority is checked on the club that OWNS the games.
 * Since #7884 a union member club's Lightning page reads its union's games, and
 * fn_lightning_operator_overview authorizes that owner (admins of the owning
 * club), so the reserved account is a zero-balance admin of the member club AND
 * of its union's house club (Dan 2026-10-24: "Admin on Midway"). A standalone
 * club owns its own games and needs only its own membership. */
export async function prepareProductionE2ELightningMembership({
  environment = process.env,
  fetchImpl = boundedFetch,
} = {}) {
  const clubId = environment.E2E_LIGHTNING_CLUB_ID || DEFAULT_E2E_LIGHTNING_CLUB_ID;
  const member = await prepareProductionE2EStaffMembership({
    environment: { ...environment, E2E_CLUB_ID: clubId },
    fetchImpl,
    reusePreparedMembership: true,
  });
  const configuration = requireEnvironment(environment);
  const clubs = await serviceRequest(
    configuration,
    `/rest/v1/clubs?id=eq.${encodeURIComponent(clubId)}&select=id,union_id,status`,
    {},
    fetchImpl
  );
  if (!Array.isArray(clubs) || clubs.length !== 1 || clubs[0].id !== clubId)
    throw new Error('Lightning certification club scope could not be read.');
  const owner = clubs[0].union_id;
  if (!owner || owner === clubId) return member;
  if (!/^[0-9a-f-]{36}$/.test(owner))
    throw new Error('Lightning certification union owner is malformed.');
  await prepareProductionE2EStaffMembership({
    environment: { ...environment, E2E_CLUB_ID: owner },
    fetchImpl,
    reusePreparedMembership: true,
  });
  return member;
}

/** The certification clubs that play by design; retired, their games are history. */
const PLAYED_CERTIFICATION_CLUB_NAME_PREFIXES = [
  RABBIT_HUNT_CLUB_NAME_PREFIX,
  HEADS_UP_CLUB_NAME_PREFIX,
];
const TERMINAL_TOURNAMENT_STATUSES = new Set(['COMPLETED', 'CANCELLED', 'CANCELED']);
const isZero = (value) => Number(value || 0) === 0;

/*
 * A PLAYER OF A RETIRED CERTIFICATION CLUB'S FINISHED GAME IS HISTORY (2026-11-25).
 *
 * The heads-up rematch certificate plays one real Sit & Go. Retiring its club
 * keeps that completed game, and with it each player's tournament entry and
 * closed seat: immutable history, exactly like the club itself. The account
 * door refuses any identity that still has a tournament entry
 * (CERTIFICATION_RETIREMENT_HAS_AUTHORITY_OR_CUSTODY), which is right for a
 * live game and can never clear for a finished one. Manual run 45506954667
 * (2026-11-24 23:05Z) left two such players; from the moment they aged into
 * the stale inventory every Club Create Certification failed on them, for 20
 * hours and 32 runs, while club creation itself was fine.
 *
 * The owner of a retired fixture is already kept as its owner of record. A
 * player is kept the same way, and only when everything it still holds is
 * proved terminal here, from the rows themselves:
 *   - the door's refusal was exactly the authority-or-custody one;
 *   - it owns no club and is no agent;
 *   - every membership is a zero-balance player row of a RETIRED club that
 *     plays by design ('Cert RH ' / 'Cert HU ');
 *   - it has at least one tournament entry, and every entry is a COMPLETED or
 *     CANCELLED game of one of those retired clubs;
 *   - it sits at no table and every wallet is empty.
 * Anything else stays a failed recovery. Returns the retired club ids, or null.
 */
export async function participantOfRetiredFixtureHistory({
  environment = process.env,
  fetchImpl = boundedFetch,
  account,
  error,
} = {}) {
  const message = String(error?.message || error || '');
  if (!message.includes('CERTIFICATION_RETIREMENT_HAS_AUTHORITY_OR_CUSTODY')) return null;
  return provenPlayerOfRetiredFixtureHistory({ environment, fetchImpl, account });
}

/*
 * A DOOR THAT CAN ONLY REFUSE IS NOT ASKED (2026-11-26).
 *
 * The proof above used to run only AFTER the account door had refused. A kept
 * player is kept for ever (its finished game is immutable history), so the
 * stale inventory lists it on every Club Create Certification and the heads-up
 * certificate retires two new ones each run. Each was sent to
 * cleanup_reserved_certification_account first, every time, and the door
 * answered the same 500 (CERTIFICATION_RETIREMENT_HAS_AUTHORITY_OR_CUSTODY,
 * SQLSTATE 55000, raised because a tournament_players row exists): 160 refused
 * calls in the 24 hours to 2026-11-26 21:45 UTC for four identities, two to
 * four per run, none of which could ever succeed.
 *
 * The same row-by-row proof, run BEFORE the door, keeps the identity without
 * sending the call. It needs no refusal to start from: every condition is read
 * from the rows, and it includes at least one tournament entry, which alone is
 * a precondition the door refuses. A proof that fails or cannot be read leaves
 * the door to decide, exactly as before. Keeping writes nothing, so a wrong
 * "kept" could only ever leave a removable fixture in place, never remove one.
 */
export async function provenPlayerOfRetiredFixtureHistory({
  environment = process.env,
  fetchImpl = boundedFetch,
  account,
} = {}) {
  if (!account?.id || !reserved(account.email || '')) return null;
  const configuration = requireEnvironment(environment);
  const id = encodeURIComponent(account.id);
  const read = async (path) => {
    const rows = await serviceRequest(configuration, `/rest/v1/${path}`, {}, fetchImpl);
    if (!Array.isArray(rows))
      throw new Error(`Retained history read of ${path} returned a non-array body.`);
    return rows;
  };
  const list = (ids) => `(${[...ids].map((value) => encodeURIComponent(value)).join(',')})`;

  if ((await read(`clubs?select=id&owner_id=eq.${id}&limit=1`)).length) return null;
  if ((await read(`agents?select=user_id&user_id=eq.${id}&limit=1`)).length) return null;

  const memberships = await read(
    'club_members?select=club_id,role,chip_balance,promo_balance,held_chips,locked_chips,' +
      `credit_used,credit_limit,parent_agent_id&user_id=eq.${id}`
  );
  if (!memberships.length) return null;
  if (
    !memberships.every(
      (row) =>
        row.role === 'player' &&
        row.parent_agent_id == null &&
        Number.isFinite(Number(row.chip_balance ?? 0)) &&
        Number(row.chip_balance ?? 0) >= 0 &&
        isZero(row.promo_balance) &&
        isZero(row.held_chips) &&
        isZero(row.locked_chips) &&
        isZero(row.credit_used) &&
        isZero(row.credit_limit)
    )
  ) {
    return null;
  }
  const clubIds = new Set(memberships.map((row) => row.club_id));
  const clubs = await read(
    `clubs?select=id,name,lifecycle_status,retired_at&id=in.${list(clubIds)}`
  );
  if (
    clubs.length !== clubIds.size ||
    !clubs.every(
      (club) =>
        clubIds.has(club.id) &&
        club.lifecycle_status === 'retired' &&
        PLAYED_CERTIFICATION_CLUB_NAME_PREFIXES.some((prefix) =>
          String(club.name || '').startsWith(prefix)
        )
    )
  ) {
    return null;
  }
  // A retired Cert HU / Cert RH club that ran real tournament hands settles
  // its weekly standalone fee recognition and Round 3 rakeback on Monday
  // (round3-period:*), crediting pennies (e.g. 0.01) into already-zeroed
  // retired-club player wallets days after retirement (2026-11-30, incident
  // d394ec12). Accept a positive chip_balance ONLY when every cent is proved
  // by posted post-retirement weekly rakeback ledger legs for that retired
  // club and zero non-rakeback credits landed after retirement.
  const clubsById = new Map(clubs.map((club) => [club.id, club]));
  for (const row of memberships) {
    if (isZero(row.chip_balance)) continue;
    const club = clubsById.get(row.club_id);
    const retiredAt = club?.retired_at;
    const retiredMs = typeof retiredAt === 'string' ? Date.parse(retiredAt) : Number.NaN;
    if (!Number.isFinite(retiredMs)) return null;
    const expectedCents = Math.round(Number(row.chip_balance) * 100);
    if (!(expectedCents > 0)) return null;
    const postCredits = await read(
      'chip_ledger?select=amount,category,to_type,status,created_at,idempotency_key' +
        `&club_id=eq.${encodeURIComponent(row.club_id)}` +
        `&to_entity_id=eq.${id}` +
        '&to_type=eq.player_wallet' +
        '&status=eq.posted' +
        `&created_at=gt.${encodeURIComponent(retiredAt)}`
    );
    if (!postCredits.length) return null;
    let rakebackCents = 0;
    for (const leg of postCredits) {
      const amount = Number(leg.amount);
      const legMs = Date.parse(String(leg.created_at || ''));
      if (
        leg.category !== 'rakeback' ||
        leg.to_type !== 'player_wallet' ||
        leg.status !== 'posted' ||
        !String(leg.idempotency_key || '').startsWith('round3-period:') ||
        !Number.isFinite(amount) ||
        amount <= 0 ||
        !Number.isFinite(legMs) ||
        legMs <= retiredMs
      ) {
        return null;
      }
      rakebackCents += Math.round(amount * 100);
    }
    if (rakebackCents !== expectedCents) return null;
  }

  const entries = await read(`tournament_players?select=tournament_id&user_id=eq.${id}`);
  if (!entries.length) return null;
  const tournamentIds = new Set(entries.map((row) => row.tournament_id));
  const tournaments = await read(
    `tournaments?select=id,status,club_id&id=in.${list(tournamentIds)}`
  );
  if (
    tournaments.length !== tournamentIds.size ||
    !tournaments.every(
      (game) =>
        tournamentIds.has(game.id) &&
        clubIds.has(game.club_id) &&
        TERMINAL_TOURNAMENT_STATUSES.has(String(game.status || '').toUpperCase())
    )
  ) {
    return null;
  }

  if ((await read(`table_seats?select=table_id&user_id=eq.${id}&left_at=is.null&limit=1`)).length) {
    return null;
  }
  const wallets = await read(`wallets?select=balance,locked_balance&user_id=eq.${id}`);
  if (!wallets.every((wallet) => isZero(wallet.balance) && isZero(wallet.locked_balance))) {
    return null;
  }
  return [...clubIds].sort();
}

export async function cleanupStaleProductionE2EAccounts({
  environment = process.env,
  fetchImpl = boundedFetch,
  now = Date.now(),
  wait = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds)),
  budgetMs,
  clock = () => Date.now(),
  databaseClientFactory,
} = {}) {
  const configuration = requireEnvironment(environment);
  const cutoff = new Date(now - STALE_ACCOUNT_AGE_MS).toISOString();
  const budget = staleCleanupBudgetMs(environment, budgetMs);
  const startedAt = clock();
  const outOfTime = () => clock() - startedAt >= budget;
  const readPage = async (after) => {
    const accounts = await serviceRequest(
      configuration,
      '/rest/v1/rpc/fn_ca_stale_certification_accounts_after',
      {
        method: 'POST',
        body: JSON.stringify({
          p_before: cutoff,
          p_after_created_at: after ? after.created_at : null,
          p_after_id: after ? after.id : null,
        }),
      },
      fetchImpl
    );
    if (!Array.isArray(accounts)) throw new Error('Stale account query returned a non-array body.');
    // Every candidate is validated before any is touched: an invalid one means
    // the inventory itself cannot be trusted, so nothing is recovered from it.
    for (const account of accounts) {
      if (
        !account.id ||
        !reserved(account.email || '') ||
        !account.created_at ||
        Date.parse(account.created_at) > Date.parse(cutoff)
      ) {
        throw new Error('Refusing an invalid stale post-deploy account candidate.');
      }
    }
    // A page that does not move forward would be read for ever: refuse it.
    if (after && accounts.some((account) => account.id === after.id)) {
      throw new Error('Stale account inventory returned a page that does not advance.');
    }
    return accounts;
  };
  // ONE REFUSED ACCOUNT NO LONGER STRANDS THE REST (2026-10-26). This loop
  // used to throw on the first account it could not recover. On 2026-10-26 the
  // oldest stale identity owned an already-retired fixture the door can never
  // delete, so every Club Create Certification failed on it for 14 hours and
  // the two stale identities behind it, each still owning an ACTIVE Crest Cert
  // Template with 21 tables and 12 registering tournaments, were never
  // reached. Each account is now recovered on its own; any that fails is still
  // reported, all together, after every other account has been tried.
  //
  // Every identity is attempted at most once per run: each page starts
  // strictly after the last identity of the page before it, so one that fails
  // or is kept as an owner or player of record is never read twice.
  const failures = [];
  const keptOwners = [];
  const keptPlayers = [];
  let recovered = 0;
  let seen = 0;
  let remaining = 0;
  let moreBehind = false;
  let after = null;
  for (;;) {
    const page = await readPage(after);
    if (!page.length) break;
    const fullPage = page.length >= STALE_INVENTORY_PAGE;
    let handled = 0;
    for (const account of page) {
      if (outOfTime()) break;
      handled += 1;
      seen += 1;
      try {
        // A certification run that died between creating its fixture clubs and
        // retiring them leaves an identity that still owns a club, and the guarded
        // account sweep refuses exactly that (CERTIFICATION_RETIREMENT_HAS_AUTHORITY_
        // OR_CUSTODY). Refusing is right; wedging every later certificate on it is
        // not. Retire the clubs this identity owns through the same guarded door the
        // run itself uses, THEN sweep the identity. A club that is not a recognized
        // fixture still throws here and is never retired.
        const retainedRetiredClubs = [];
        await retireProductionCreateClubFixtures({
          environment,
          fetchImpl,
          wait,
          record: account,
          reason: 'stale-cert-recovery',
          retainedRetiredClubs,
          databaseClientFactory,
        });
        if (retainedRetiredClubs.length) {
          // The identity stays as the owner of record of retired clubs that keep
          // immutable history; the account door refuses any club owner, and a
          // retired club with that history is never deleted. Nothing here is
          // live: it is the recorded terminal state, named on every run.
          keptOwners.push(account.id);
          console.log(
            `[production-e2e-account] kept stale identity ${account.id} as the owner of record of ` +
              `retired fixture(s) ${retainedRetiredClubs.join(', ')}: they keep immutable history ` +
              'and are never deleted.'
          );
          continue;
        }
        // A player of a retired fixture's finished game can never pass the
        // account door: prove it from the rows first and never send the call
        // (provenPlayerOfRetiredFixtureHistory). An unreadable proof falls
        // through to the door, which still decides.
        let provenHistory = null;
        try {
          provenHistory = await provenPlayerOfRetiredFixtureHistory({
            environment,
            fetchImpl,
            account,
          });
        } catch {
          provenHistory = null;
        }
        if (provenHistory) {
          keptPlayers.push(account.id);
          console.log(
            `[production-e2e-account] kept stale identity ${account.id} as a player of record of ` +
              `retired fixture(s) ${provenHistory.join(', ')}: its finished games keep immutable ` +
              'history and are never deleted.'
          );
          continue;
        }
        await cleanupProductionE2EAccount({
          environment,
          fetchImpl,
          wait,
          record: account,
          databaseClientFactory,
        });
        recovered += 1;
      } catch (error) {
        // A player of a retired fixture's finished game is kept like its owner
        // (participantOfRetiredFixtureHistory); a failed proof read keeps the
        // door's own refusal as the failure.
        let retainedHistory = null;
        try {
          retainedHistory = await participantOfRetiredFixtureHistory({
            environment,
            fetchImpl,
            account,
            error,
          });
        } catch {
          retainedHistory = null;
        }
        if (retainedHistory) {
          keptPlayers.push(account.id);
          console.log(
            `[production-e2e-account] kept stale identity ${account.id} as a player of record of ` +
              `retired fixture(s) ${retainedHistory.join(', ')}: its finished games keep immutable ` +
              'history and are never deleted.'
          );
          continue;
        }
        failures.push(error);
      }
    }
    if (handled < page.length) {
      // Out of time inside this page; a full page may have more behind it.
      remaining = page.length - handled;
      moreBehind = fullPage;
      break;
    }
    // The inventory is everything older than a FIXED cutoff, in a fixed
    // order: a short page is its end.
    if (!fullPage) break;
    after = page[page.length - 1];
  }
  if (recovered) {
    console.log(`[production-e2e-account] recovered ${recovered} stale account(s).`);
  }
  if (remaining) {
    // Not a failure: the hourly sweep continues from here. Said every time so
    // a backlog is never silent.
    console.log(
      `[production-e2e-account] stale cleanup time budget (${Math.round(budget / 1000)}s) spent; ` +
        `${remaining}${moreBehind ? ' or more' : ''} stale account(s) remain for the next sweep.`
    );
  }
  if (failures.length) {
    // The Club Create Certification is the one reader of this sweep (its
    // always-run cleanup embeds it); its failure names the sweep an operator
    // runs by hand and the residue pattern, so nobody has to rediscover either.
    throw new AggregateError(
      failures,
      `Stale recovery left ${failures.length} of ${seen} stale account(s) unrecovered ` +
        `(${recovered} recovered, ${keptOwners.length} kept as owners of retired history): ` +
        failures.map((error) => String(error?.message || error)).join('; ') +
        ` ${STALE_RESIDUE_SWEEP_HINT}`
    );
  }
  return recovered;
}

/**
 * A 'Crest Cert' club that outlived its run and is NOT reachable through a
 * stale reserved identity (its owner was already removed, or is a legacy
 * direct certificate identity the account sweep never lists) - 2026-10-31,
 * three live 'Crest Cert' clubs. Same guards as every other path: the
 * certification name prefix, the 162-minute age floor, an owner that is gone
 * or inside the reserved certificate namespace, and the guarded retirement
 * door (retireCertificationClubWithRetry), which re-proves the fixture itself
 * and refuses any club with history.
 */
export async function cleanupStaleCertificationClubs({
  environment = process.env,
  fetchImpl = boundedFetch,
  now = Date.now(),
  wait = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds)),
  budgetMs,
  clock = () => Date.now(),
  databaseClientFactory,
} = {}) {
  const configuration = requireEnvironment(environment);
  const cutoff = new Date(now - STALE_ACCOUNT_AGE_MS).toISOString();
  const budget = staleCleanupBudgetMs(environment, budgetMs);
  const startedAt = clock();
  // Built by hand rather than with URLSearchParams, which writes a space as
  // '+'; the quoted PostgREST values below must arrive with their spaces.
  const query = [
    `select=${encodeURIComponent('id,name,owner_id,lifecycle_status,created_at')}`,
    `created_at=${encodeURIComponent(`lt.${cutoff}`)}`,
    `or=${encodeURIComponent('(name.like."Crest Cert *",name.like."Preset Crest Cert *")')}`,
    'order=created_at.asc',
  ].join('&');
  const clubs = await serviceRequest(configuration, `/rest/v1/clubs?${query}`, {}, fetchImpl);
  if (!Array.isArray(clubs))
    throw new Error('Stale certification club query returned a non-array body.');
  const candidates = clubs.filter(
    (club) =>
      CERTIFICATION_CLUB_NAME_PREFIXES.some((prefix) =>
        String(club?.name || '').startsWith(prefix)
      ) &&
      club?.created_at &&
      Date.parse(club.created_at) <= Date.parse(cutoff) &&
      club.lifecycle_status !== 'retired'
  );
  const failures = [];
  let retired = 0;
  let remaining = 0;
  for (const [index, club] of candidates.entries()) {
    if (clock() - startedAt >= budget) {
      remaining = candidates.length - index;
      break;
    }
    try {
      if (club.owner_id) {
        const owner = await fetchImpl(
          `${configuration.supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(club.owner_id)}`,
          { headers: headers(configuration.serviceRoleKey) }
        );
        if (owner.status !== 404) {
          const body = await responseBody(owner);
          const user = body?.user || body;
          if (owner.status !== 200 || !reserved(String(user?.email || ''))) {
            throw new Error(
              `Refusing to retire certification-named club ${club.id}: its owner is not a reserved certificate identity.`
            );
          }
        }
      }
      await retireCertificationClubWithRetry({
        configuration,
        clubId: club.id,
        reason: 'stale-cert-recovery',
        fetchImpl,
        wait,
        environment,
        databaseClientFactory,
      });
      retired += 1;
      console.log(`[production-e2e-account] retired stale certification club ${club.id}.`);
    } catch (error) {
      failures.push(error);
    }
  }
  if (remaining) {
    console.log(
      `[production-e2e-account] stale club sweep time budget spent; ${remaining} club(s) remain for the next sweep.`
    );
  }
  if (failures.length) {
    throw new AggregateError(
      failures,
      `Stale certification club sweep left ${failures.length} of ${candidates.length} club(s) unretired ` +
        `(${retired} retired): ` +
        failures.map((error) => String(error?.message || error)).join('; ')
    );
  }
  return retired;
}

/**
 * Retire one certification club through the sanctioned door, surviving a slow
 * database. The door is idempotent (a club that is already gone answers
 * `success: true, already_gone: true`) and runs as one transaction, so a
 * statement timeout rolled it back and a replay is safe. Transient failures
 * are retried with backoff; a `success: false` refusal is definitive.
 */
const IDLE_ENGINE_RELEASE_TIMEOUT_MS = 180_000;
const IDLE_ENGINE_RELEASE_POLL_MS = 5_000;

/**
 * A brand-new club's opening cash tables are live, so the engine can take a
 * lease on an empty Main table (a horse-seating wake or a viewer) and keep it
 * while the table stays open. The fixture-only cleanup door refuses any table
 * that carries an engine lease, which is right: it never deletes a table out
 * from under an engine. Run 37099058184 left a fixture behind exactly that way.
 *
 * Close only EMPTY leased cash tables of this fixture through the owner's own
 * product door (fn_close_managed_game refuses a table with a seated player and
 * moves no chips), then wait for the engine to hand the lease back, which it
 * does when it observes the closure. The cleanup door then re-proves zero
 * activity under its own locks. Bounded; if a lease outlives the wait, the door
 * refuses as before and the run fails visibly.
 */
async function releaseIdleFixtureTableEngines({
  client,
  clubId,
  wait = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds)),
  now = () => Date.now(),
}) {
  const leasedTables = async () =>
    (
      await client.query(
        `SELECT l.table_id::text AS table_id, t.status
           FROM public.engine_table_leases l
           JOIN public.tables t ON t.id=l.table_id
          WHERE t.club_id=$1::uuid AND t.tournament_id IS NULL
          ORDER BY l.table_id`,
        [clubId]
      )
    ).rows || [];
  const leased = await leasedTables();
  if (!leased.length) return 0;

  const owner = (
    await client.query('SELECT owner_id::text AS owner_id FROM public.clubs WHERE id=$1::uuid', [
      clubId,
    ])
  ).rows?.[0]?.owner_id;
  if (!owner) return 0;

  for (const { table_id: tableId, status } of leased) {
    if (['closed', 'completed', 'cancelled', 'finished'].includes(String(status).toLowerCase())) {
      continue;
    }
    await client.query('BEGIN');
    try {
      await client.query("SET LOCAL statement_timeout = '30s'");
      await client.query("SET LOCAL lock_timeout = '15s'");
      await client.query(
        `SELECT set_config('request.jwt.claims', $1::text, true),
                set_config('request.jwt.claim.sub', $2::text, true)`,
        [JSON.stringify({ sub: owner, role: 'authenticated' }), owner]
      );
      const closed = (
        await client.query("SELECT public.fn_close_managed_game('table', $1::uuid) AS result", [
          tableId,
        ])
      ).rows?.[0]?.result;
      await client.query('COMMIT');
      console.log(
        `[production-e2e-account] closed idle leased fixture table ${tableId}: ${JSON.stringify(closed)}`
      );
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Preserve the original error.
      }
      throw error;
    }
  }

  const deadline = now() + IDLE_ENGINE_RELEASE_TIMEOUT_MS;
  let remaining = await leasedTables();
  while (remaining.length && now() < deadline) {
    await wait(IDLE_ENGINE_RELEASE_POLL_MS);
    remaining = await leasedTables();
  }
  console.log(
    `[production-e2e-account] ${leased.length} fixture table lease(s) found; ` +
      `${remaining.length} remain after closing idle tables.`
  );
  return leased.length;
}

/**
 * A STALE WELCOME FIXTURE WITH RECYCLED BOARDS RETIRES WITH ITS HISTORY
 * (2026-11-07). The 3 AM lobby close cancels every open seat-first lobby and
 * the welcome board comes back, so a fixture whose run died keeps one more
 * generation of cancelled boards every night, each with an immutable receipt
 * that moved nothing. The certification door deletes the club and so refuses
 * it forever (WELCOME_CERTIFICATION_BOARD_LINEAGE_REFUSED); every Club Create
 * Certification since 2026-11-03 ended "11 of 11 unrecovered" on three such
 * clubs. fn_ca_retire_stale_welcome_fixture_with_history proves the fixture
 * never had play, closes its own idle tables and retires it through the
 * owner's retained-record door, which keeps the identity as owner of record
 * (disposition retained_terminal_fixture_owner). The run's own template keeps
 * its terminal route above; every other refusal is unchanged.
 */
export const STALE_WELCOME_HISTORY_DOOR = 'fn_ca_retire_stale_welcome_fixture_with_history';

/**
 * THE SCHEDULE'S CANCELLED GENERATIONS ARE HISTORY TOO (2026-11-21). A stale
 * welcome fixture whose daily schedule kept spawning boards holds cancelled
 * tournaments, each with an immutable exact-zero escrow receipt. The deleting
 * door's schedule preparation counts any escrow row as activity and refuses
 * with WELCOME_CERTIFICATION_SCHEDULE_FIXTURE_HAS_ACTIVITY, for ever: Cert
 * Residue Sweep run 44846022061 left Crest Cert 1794950026440-vqxq6 (three
 * cancelled generations, three open boards, nobody ever entered) unretired on
 * exactly that. Those receipts are the history this door exists to keep, and
 * the door itself re-proves no seat, entry or hand and that every cancellation
 * moved nothing, so a fixture with real activity is still refused there.
 */
export const STALE_WELCOME_HISTORY_REFUSALS = Object.freeze([
  'WELCOME_CERTIFICATION_BOARD_LINEAGE_REFUSED',
  'WELCOME_CERTIFICATION_SCHEDULE_FIXTURE_HAS_ACTIVITY',
]);

export function retiresThroughHistoryDoor(error, account, clubId) {
  const message = String(error?.body?.message || error?.message || '');
  return (
    error?.code === '55000' &&
    STALE_WELCOME_HISTORY_REFUSALS.includes(message) &&
    account?.templateFixtureRequest?.clubId !== clubId
  );
}

export async function retireCertificationClubWithRetry({
  account,
  configuration,
  clubId,
  reason,
  fetchImpl = boundedFetch,
  wait = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds)),
  environment = process.env,
  databaseClientFactory,
}) {
  const retire = async () => {
    const databaseUrl = environment.DATABASE_URL || '';
    if (!databaseUrl) {
      try {
        return await serviceRequest(
          configuration,
          '/rest/v1/rpc/fn_ca_retire_welcome_certification_club',
          { method: 'POST', body: JSON.stringify({ p_club_id: clubId, p_reason: reason }) },
          fetchImpl
        );
      } catch (error) {
        if (!retiresThroughHistoryDoor(error, account, clubId)) throw error;
        return serviceRequest(
          configuration,
          `/rest/v1/rpc/${STALE_WELCOME_HISTORY_DOOR}`,
          { method: 'POST', body: JSON.stringify({ p_club_id: clubId, p_reason: reason }) },
          fetchImpl
        );
      }
    }

    // The production service_role is intentionally capped at eight seconds.
    // A full welcome fixture owns tables, schedules and seeded treasuries, so
    // its guarded all-or-nothing retirement can legitimately take longer.
    // Function-local settings cannot extend a timer which Postgres armed when
    // the outer statement began.  The certificate therefore uses its existing
    // database credential and sends the larger bounded budget as a separate
    // statement before invoking the same service-role-only retirement door.
    const client = databaseClientFactory
      ? await databaseClientFactory(databaseUrl)
      : new (await import('pg')).Client({
          connectionTimeoutMillis: 30_000,
          query_timeout: 180_000,
          connectionString: databaseUrl,
          application_name: 'club-create-certification-retirement',
        });
    await client.connect();
    const runDoor = async (terminal = false, history = false) => {
      try {
        await client.query('BEGIN');
        await client.query("SET LOCAL statement_timeout = '120s'");
        await client.query("SET LOCAL lock_timeout = '15s'");
        await client.query("SET LOCAL request.jwt.claim.role = 'service_role'");
        // Retained child rows of a retired club are intentionally immutable,
        // so open the narrowly-scoped maintenance gate for this service-role
        // transaction. The cleanup RPC still proves the reserved account,
        // fixture name, zero activity and protected IDs.
        // The history door retires through the owner's own door and writes no
        // retained child row, so it never opens that gate.
        if (!history) await client.query("SET LOCAL app.club_retirement_maintenance = 'on'");
        if (!terminal && account?.templateFixtureRequest?.clubId === clubId) {
          const state = await client.query(
            'SELECT lifecycle_status FROM public.clubs WHERE id=$1::uuid AND owner_id=$2::uuid',
            [clubId, account.id]
          );
          terminal = state.rows?.length === 1 && state.rows[0].lifecycle_status === 'retired';
        }
        const response = history
          ? await client.query(
              `SELECT public.${STALE_WELCOME_HISTORY_DOOR}($1::uuid,$2::text) AS result`,
              [clubId, reason]
            )
          : terminal
            ? {
                rows: [
                  {
                    result: await retireTerminalWelcomeFixture({ client, clubId, account, reason }),
                  },
                ],
              }
            : await client.query(
                'SELECT public.fn_ca_retire_welcome_certification_club($1::uuid,$2::text) AS result',
                [clubId, reason]
              );
        await client.query('COMMIT');
        return response.rows?.[0]?.result;
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Preserve the original error. The idempotent guarded door plus the
          // caller's readback determines whether an unknown result committed.
        }
        throw error;
      }
    };
    try {
      try {
        return await runDoor();
      } catch (error) {
        // An engine lease on an empty opening table is the one "activity" a
        // never-played fixture can carry. Hand it back through the owner's
        // close door, then let the cleanup door re-prove zero activity once.
        if (
          error?.code === '55000' &&
          error?.message === 'WELCOME_CERTIFICATION_BOARD_LINEAGE_REFUSED' &&
          account?.templateFixtureRequest?.clubId === clubId
        ) {
          return await runDoor(true);
        }
        // A stale fixture whose board the 3 AM close recycled holds settled
        // history the deleting door can never remove (2026-11-07). Retire it
        // through the owner's retained-record door instead.
        if (retiresThroughHistoryDoor(error, account, clubId)) {
          return await runDoor(false, true);
        }
        if (
          error?.code !== '55000' ||
          !String(error?.message || '').includes('WELCOME_CERTIFICATION_FIXTURE_HAS_ACTIVITY')
        ) {
          throw error;
        }
        const released = await releaseIdleFixtureTableEngines({ client, clubId, wait });
        if (!released) throw error;
        return await runDoor();
      }
    } finally {
      await client.end();
    }
  };
  // The retirement door is one all-or-nothing transaction, so a freeze refusal
  // committed nothing and the same call is safe once the break ends.
  const retireThroughTheFreeze = async () => {
    for (let freezesWaited = 0; ; ) {
      try {
        return await retire();
      } catch (error) {
        if (!isPlatformFreezeRefusal(error)) throw error;
        if (freezesWaited >= PLATFORM_FREEZE_MAX_WAITS) {
          throw new Error(
            `Retirement of certification club ${clubId} was refused for the platform freeze ` +
              `across ${freezesWaited} complete freezes, which is more than section 13 schedules.`
          );
        }
        freezesWaited += 1;
        console.log(
          `[production-e2e-account] the platform freeze refused retirement of ${clubId}; ` +
            'waiting for the thaw.'
        );
        const thaw = await waitOutPlatformFreeze(configuration, fetchImpl, wait);
        if (thaw.outcome !== 'thawed') {
          throw new Error(
            `Retirement of certification club ${clubId} was refused for the freeze; ` +
              describeThaw(thaw)
          );
        }
      }
    }
  };
  const retirementFailureMessage = (error) => String(error?.body?.message || error?.message || '');
  const hasFreshUnmaterializedScheduleClaim = async () => {
    const items = await serviceRequest(
      configuration,
      `/rest/v1/club_welcome_package_items?club_id=eq.${encodeURIComponent(clubId)}` +
        '&retired_at=is.null&entity_kind=eq.tournament_schedule&select=entity_id&limit=10',
      {},
      fetchImpl
    );
    const scheduleIds = Array.isArray(items)
      ? items.map((item) => item.entity_id).filter(Boolean)
      : [];
    if (scheduleIds.length !== 1) return false;
    const scheduleFilter = scheduleIds.map((id) => encodeURIComponent(id)).join(',');
    const claims = await serviceRequest(
      configuration,
      `/rest/v1/tournament_schedule_spawns?schedule_id=in.(${scheduleFilter})` +
        '&tournament_id=is.null&select=id,created_at&order=created_at&limit=10',
      {},
      fetchImpl
    );
    const freshAfter = Date.now() - 5 * 60_000;
    return (
      Array.isArray(claims) &&
      claims.some(
        (claim) =>
          claim?.created_at &&
          Number.isFinite(Date.parse(claim.created_at)) &&
          Date.parse(claim.created_at) > freshAfter
      )
    );
  };
  const fixtureIsStillSeeding = async () => {
    const rows = await serviceRequest(
      configuration,
      `/rest/v1/clubs?id=eq.${encodeURIComponent(clubId)}&select=created_at&limit=1`,
      {},
      fetchImpl
    );
    const createdAt = Array.isArray(rows) ? Date.parse(rows[0]?.created_at ?? '') : NaN;
    return Number.isFinite(createdAt) && Date.now() - createdAt < FIXTURE_SEEDING_WINDOW_MS;
  };
  let result;
  let freshClaimAttempt = 0;
  try {
    for (;;) {
      try {
        result = await retryTransient(retireThroughTheFreeze, {
          wait,
          label: `retirement of certification club ${clubId}`,
        });
        break;
      } catch (error) {
        const freshClaimRefusal =
          error?.code === '55000' &&
          retirementFailureMessage(error) === 'WELCOME_CERTIFICATION_TOURNAMENT_LINEAGE_REFUSED';
        const retryDelay = FRESH_SCHEDULE_CLAIM_RETRY_DELAYS_MS[freshClaimAttempt];
        if (
          !freshClaimRefusal ||
          retryDelay === undefined ||
          !((await hasFreshUnmaterializedScheduleClaim()) || (await fixtureIsStillSeeding()))
        ) {
          throw error;
        }
        freshClaimAttempt += 1;
        console.warn(
          `[production-e2e-account] certification club ${clubId} has a fresh ` +
            `unmaterialized schedule claim; retry ${freshClaimAttempt} of ` +
            `${FRESH_SCHEDULE_CLAIM_RETRY_DELAYS_MS.length} in ${retryDelay} ms.`
        );
        await wait(retryDelay);
      }
    }
  } catch (error) {
    if (
      error?.code === '55000' &&
      [
        'WELCOME_CERTIFICATION_HAS_NONPACKAGE_GAMES',
        'WELCOME_CERTIFICATION_TOURNAMENT_LINEAGE_REFUSED',
      ].includes(retirementFailureMessage(error))
    ) {
      try {
        const items = await serviceRequest(
          configuration,
          `/rest/v1/club_welcome_package_items?club_id=eq.${encodeURIComponent(clubId)}` +
            '&retired_at=is.null&select=slot_key,entity_kind,entity_id,initial_table_id,retired_at' +
            '&order=slot_key&limit=500',
          {},
          fetchImpl
        );
        const cashGameIds = Array.isArray(items)
          ? items
              .filter((item) => item.entity_kind === 'cash_game')
              .map((item) => item.entity_id)
              .filter(Boolean)
          : [];
        const clusterFilter = cashGameIds.map((id) => encodeURIComponent(id)).join(',');
        const scheduleIds = Array.isArray(items)
          ? items
              .filter((item) => item.entity_kind === 'tournament_schedule')
              .map((item) => item.entity_id)
              .filter(Boolean)
          : [];
        const scheduleFilter = scheduleIds.map((id) => encodeURIComponent(id)).join(',');
        const [
          cashGames,
          schedules,
          clubTables,
          clusterTables,
          clubTournaments,
          scheduleTournaments,
          scheduleSpawns,
        ] = await Promise.all([
          serviceRequest(
            configuration,
            `/rest/v1/cash_games?club_id=eq.${encodeURIComponent(clubId)}` +
              '&select=id,club_id,created_by,cluster_mode,enabled,state,created_at,updated_at' +
              '&order=id&limit=500',
            {},
            fetchImpl
          ),
          serviceRequest(
            configuration,
            `/rest/v1/tournament_schedules?club_id=eq.${encodeURIComponent(clubId)}` +
              '&select=id,club_id,active,created_at,updated_at&order=id&limit=500',
            {},
            fetchImpl
          ),
          serviceRequest(
            configuration,
            `/rest/v1/tables?club_id=eq.${encodeURIComponent(clubId)}` +
              '&select=id,cluster_id,club_id,union_id,tournament_id,game_type,created_by,role,main_index,lifecycle,status,current_players,is_deleted,created_at,updated_at' +
              '&order=id&limit=500',
            {},
            fetchImpl
          ),
          serviceRequest(
            configuration,
            `/rest/v1/tables?cluster_id=in.(${clusterFilter})` +
              '&select=id,cluster_id,club_id,union_id,tournament_id,game_type,created_by,role,main_index,lifecycle,status,current_players,is_deleted,created_at,updated_at' +
              '&order=id&limit=500',
            {},
            fetchImpl
          ),
          serviceRequest(
            configuration,
            `/rest/v1/tournaments?club_id=eq.${encodeURIComponent(clubId)}` +
              '&select=id,club_id,union_id,schedule_id,status,started_at,created_at,updated_at' +
              '&order=id&limit=500',
            {},
            fetchImpl
          ),
          scheduleIds.length
            ? serviceRequest(
                configuration,
                `/rest/v1/tournaments?schedule_id=in.(${scheduleFilter})` +
                  '&select=id,club_id,union_id,schedule_id,status,started_at,created_at,updated_at' +
                  '&order=id&limit=500',
                {},
                fetchImpl
              )
            : Promise.resolve([]),
          scheduleIds.length
            ? serviceRequest(
                configuration,
                `/rest/v1/tournament_schedule_spawns?schedule_id=in.(${scheduleFilter})` +
                  '&select=id,schedule_id,spawn_key,tournament_id,created_at&order=id&limit=500',
                {},
                fetchImpl
              )
            : Promise.resolve([]),
        ]);
        const spawnTournamentIds = Array.isArray(scheduleSpawns)
          ? scheduleSpawns.map((spawn) => spawn.tournament_id).filter(Boolean)
          : [];
        const spawnTournamentFilter = spawnTournamentIds
          .map((id) => encodeURIComponent(id))
          .join(',');
        const spawnTournaments = spawnTournamentIds.length
          ? await serviceRequest(
              configuration,
              `/rest/v1/tournaments?id=in.(${spawnTournamentFilter})` +
                '&select=id,club_id,union_id,schedule_id,status,started_at,created_at,updated_at' +
                '&order=id&limit=500',
              {},
              fetchImpl
            )
          : [];
        console.error(
          '[production-e2e-account] reserved fixture graph diagnostic: ' +
            JSON.stringify({
              observedAfterRefusalAt: new Date().toISOString(),
              clubId,
              items,
              cashGames,
              schedules,
              clubTables,
              clusterTables,
              clubTournaments,
              scheduleTournaments,
              scheduleSpawns,
              spawnTournaments,
            })
        );
      } catch (diagnosticError) {
        console.error(
          `[production-e2e-account] reserved fixture graph diagnostic unavailable: ${diagnosticError.message}`
        );
      }
    }
    throw error;
  }
  if (result?.success === false) {
    const refused = new Error(
      `Certification club ${clubId} retirement was refused: ${result.error}`
    );
    // The door's own refusal, kept as data so a caller can tell one definitive
    // refusal from another without parsing this sentence.
    refused.refusal = String(result.error ?? '');
    refused.clubId = clubId;
    throw refused;
  }
  return result;
}

/**
 * The door's answer for a club that carries tables, tournaments or agents
 * (fn_ca_retire_certification_club). It is definitive: the door never deletes
 * a club with history.
 */
export const RETIREMENT_REFUSAL_CLUB_HAS_HISTORY = 'this club has played: it is not a fixture';

/**
 * Retire only clubs owned by a reserved Create A Club certificate identity.
 * The account namespace and club-name prefix are both mandatory so this door
 * can never be pointed at a player or a pre-existing club by mistake.
 *
 * Without `record` it reads the current job's fixture file. A stale-account
 * recovery passes the stale identity's own `record` explicitly; every guard
 * below applies to it unchanged.
 */
export async function retireProductionCreateClubFixtures({
  environment = process.env,
  fetchImpl = boundedFetch,
  wait,
  record,
  reason = 'ui-cert-cleanup',
  databaseClientFactory,
  // Stale recovery only: collect, instead of throwing on, a fixture the door
  // definitively refuses because it already holds history AND that has
  // already left the live board (lifecycle_status 'retired'). See
  // cleanupStaleProductionE2EAccounts. Every other caller keeps the refusal.
  retainedRetiredClubs,
  terminalFixtureOnly = false,
} = {}) {
  const path = fixturePath(environment);
  const account = record || (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null);
  if (!account) {
    console.log(
      '[production-e2e-account] no fixture record exists; Create Club retirement is a no-op.'
    );
    return 0;
  }
  if (!account?.id || !reserved(account.email || '')) {
    throw new Error('Refusing to retire clubs outside the reserved post-deploy namespace.');
  }
  const configuration = requireEnvironment(environment);
  const query = new URLSearchParams({
    select: 'id,name,owner_id,lifecycle_status',
    owner_id: `eq.${account.id}`,
  });
  const clubs = await serviceRequest(
    configuration,
    `/rest/v1/clubs?${query.toString()}`,
    {},
    fetchImpl
  );
  if (!Array.isArray(clubs))
    throw new Error('Create Club fixture query returned a non-array body.');
  // Validate EVERY owned club before retiring ANY, so one unrecognized club
  // refuses the whole batch instead of leaving it half retired.
  for (const club of clubs) {
    const name = String(club.name || '');
    if (
      club.owner_id !== account.id ||
      !CERTIFICATION_CLUB_NAME_PREFIXES.some((prefix) => name.startsWith(prefix))
    ) {
      throw new Error(`Refusing to retire unrecognized club ${String(club.id || 'unknown')}.`);
    }
  }
  const staleSweep = !terminalFixtureOnly && Array.isArray(retainedRetiredClubs);
  const retained = [];
  for (const club of clubs) {
    // A RETIRED FIXTURE THAT KEEPS ITS HISTORY IS FINISHED, NOT FAILED, AND NO
    // DOOR IS ASKED ABOUT IT (2026-11-08). lifecycle_status 'retired' is the
    // terminal state fn_retire_settled_club and the history door (#9959)
    // write: chips retired, tables closed, boards cancelled, the row kept.
    // Until today only two exact refusals read as retained, after a door had
    // been asked: on 2026-11-08 five retired Crest Cert Template fixtures
    // (96bd011b, b3ec63d3, a15f7d9e, 0be5ee41, 79210a6a) were sent to the
    // post-reset welcome door, which refused their empty treasury
    // (POST_RESET_CERTIFICATION_CLUB_STATE_REFUSED), and the sweep reported
    // eight unrecovered identities for clubs that were already finished.
    // Only the stale sweep reads it so; a live run still proves its own
    // fixtures through the doors below.
    if (staleSweep && club.lifecycle_status === 'retired') {
      retained.push(String(club.id));
      continue;
    }
    if (String(club.name || '').startsWith(HEADS_UP_CLUB_NAME_PREFIX)) {
      // A HEADS-UP REMATCH CLUB HAS PLAYED, BY DESIGN (its certification games).
      // Retired, it was handled above as retained history. Still active in a
      // live run, it is refused: only that run's cleanup settles it. Still
      // active in a STALE sweep, its run died before its cleanup, so the sweep
      // settles it from its record through the run's own settle path, as the
      // owner, and only once every game in it has ended and nobody is seated
      // (certify-heads-up-rematch.mjs, settleStrandedHeadsUpClub).
      if (!staleSweep) {
        throw new Error(
          `Refusing to retire heads-up rematch certification club ${club.id}: it has played and is still ` +
            `${String(club.lifecycle_status || 'unknown')}; only its own run's cleanup settles it.`
        );
      }
      const { settleStrandedHeadsUpClub } = await import('./certify-heads-up-rematch.mjs');
      await settleStrandedHeadsUpClub({
        environment,
        fetchImpl,
        clubId: String(club.id),
        ownerId: account.id,
        isReserved: reserved,
      });
      retained.push(String(club.id));
      continue;
    }
    if (String(club.name || '').startsWith(RABBIT_HUNT_CLUB_NAME_PREFIX)) {
      // A RABBIT-HUNT CLUB HAS PLAYED, BY DESIGN. certify-rabbit-hunt.mjs seats
      // two reserved players at a real table, so its club is never a welcome
      // fixture any welcome door could retire (they check the Crest names and
      // refuse play), and the owner's own run retires it through
      // fn_retire_settled_club. Retired, it is the owner's retained history
      // (2026-11-07, #9830: clubs 110fc34f and 1ad7b7b9; handled above).
      // Still active in a STALE sweep, its run is dead (the inventory's age
      // floor is many times a run), so the sweep settles it from its record
      // through the run's own cleanup, as the owner, with every one of that
      // cleanup's refusals intact: a live seat, a member outside the reserved
      // namespace or a failed step settles nothing (2026-11-08, run
      // 42411184920 died "refused while seated" with hit-and-run holding a
      // winner's seat; club 8f508869). A live run never settles another run's
      // club.
      if (!staleSweep) {
        throw new Error(
          `Refusing to retire rabbit-hunt certification club ${club.id}: it has played and is still ` +
            `${String(club.lifecycle_status || 'unknown')}; only its own run's cleanup settles it.`
        );
      }
      const { settleStrandedRabbitHuntClub } = await import('./certify-rabbit-hunt.mjs');
      await settleStrandedRabbitHuntClub({
        environment,
        fetchImpl,
        clubId: String(club.id),
        ownerId: account.id,
        isReserved: reserved,
      });
      retained.push(String(club.id));
      continue;
    }
    try {
      const result = await retireCertificationClubWithRetry({
        account,
        configuration,
        clubId: club.id,
        reason,
        fetchImpl,
        wait,
        environment,
        databaseClientFactory,
      });
      if (result?.disposition === 'retained_terminal_fixture_owner') retained.push(String(club.id));
    } catch (error) {
      // (2026-10-26) "Crest Cert Lobby 01a16659", retired off the live board
      // but keeping a closed table and a cancelled tournament with an
      // immutable receipt, answered RETIREMENT_REFUSAL_CLUB_HAS_HISTORY here
      // every time and was the first retained fixture. Since 2026-11-08 the
      // stale sweep keeps every retired fixture before any door is asked
      // (above); a refusal here is a refusal.
      throw error;
    }
  }
  const remaining = await serviceRequest(
    configuration,
    `/rest/v1/clubs?${query.toString()}`,
    {},
    fetchImpl
  );
  if (
    Array.isArray(remaining) &&
    remaining.some(
      (club) =>
        retained.includes(String(club?.id)) &&
        (club.lifecycle_status !== 'retired' || club.owner_id !== account.id)
    )
  ) {
    throw new Error('Retained Terminal Fixture Persistence Readback Refused.');
  }
  if (retained.length && terminalFixtureOnly) {
    const memberships = await serviceRequest(
      configuration,
      `/rest/v1/club_members?user_id=eq.${encodeURIComponent(account.id)}&select=club_id,user_id,role,status`,
      {},
      fetchImpl
    );
    if (
      !Array.isArray(memberships) ||
      memberships.length !== 1 ||
      memberships[0].user_id !== account.id ||
      memberships[0].role !== 'owner' ||
      !retained.includes(String(memberships[0].club_id))
    ) {
      throw new Error('Retained Terminal Fixture Still Holds Nonhistorical Membership Authority.');
    }
    const authorityChecks = [
      ...preparedTerminalStaffClubs.map((club) => ['fn_club_is_staff', club]),
      ...[...preparedTerminalStaffClubs, ...retained].map((club) => ['fn_can_create_games', club]),
    ];
    const authority = await Promise.all(
      authorityChecks.map(([rpc, club]) =>
        serviceRequest(
          configuration,
          `/rest/v1/rpc/${rpc}`,
          { method: 'POST', body: JSON.stringify({ p_club_id: club, p_user_id: account.id }) },
          fetchImpl
        )
      )
    );
    if (authority.some((allowed) => allowed !== false)) {
      throw new Error('Retained Terminal Fixture Live Authority Readback Refused.');
    }
  }
  const left = Array.isArray(remaining)
    ? remaining.filter((club) => !retained.includes(String(club?.id)))
    : null;
  if (!left || left.length) {
    throw new Error(
      `Certification left ${left ? left.length : 'an unreadable number of'} owned club fixture(s) behind.`
    );
  }
  if (retained.length) {
    if (!Array.isArray(retainedRetiredClubs)) {
      throw new Error('Terminal Fixture Retired With History; Retained Owner Receipt Is Required.');
    }
    retainedRetiredClubs.push(...retained);
  }
  console.log(
    `[production-e2e-account] retired and verified ${clubs.length - retained.length} Create Club fixture(s)` +
      (retained.length
        ? `; ${retained.length} already-retired fixture(s) keep their history.`
        : '.')
  );
  return clubs.length - retained.length;
}

export async function createProductionE2EAccount({
  environment = process.env,
  fetchImpl = boundedFetch,
  wait = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds)),
  firstRun = false,
  spectator = false,
} = {}) {
  const configuration = requireEnvironment(environment);
  if (!environment.GITHUB_ENV) throw new Error('GITHUB_ENV is required to share the account.');
  // The browser and live-table lanes run concurrently. Age and zero custody
  // do not establish that another lane has finished (or stopped after timeout).
  // Creation owns only its new identity; setup-failure and workflow always()
  // cleanup retire that exact record. Recover interrupted runs explicitly after
  // verifying their terminal ownership, never by sweeping during another create.
  const suffix = `${Date.now()}-${randomUUID()}`;
  const email = `${ACCOUNT_PREFIX}${suffix}${ACCOUNT_SUFFIX}`;
  const password = `Ca!${randomUUID()}aA7`;
  const alias = `${firstRun ? 'FirstRun' : 'PostDeploy'}${suffix.slice(-8)}`;
  let account;

  try {
    const created = await serviceRequest(
      configuration,
      '/auth/v1/admin/users',
      {
        method: 'POST',
        body: JSON.stringify({
          email,
          password,
          email_confirm: true,
          ...(spectator && { app_metadata: { ca_certification_purpose: 'table-spectator' } }),
          user_metadata: {
            username: alias,
            poker_alias: alias,
            display_name: 'Post-Deploy Certification',
            full_name: 'Post-Deploy Certification',
          },
        }),
      },
      fetchImpl
    );
    const id = String(created?.id || created?.user?.id || '');
    if (!id) throw new Error('Supabase Auth created no user id for the post-deploy account.');
    account = { id, email, password, createdAt: new Date().toISOString() };
    // Save the known identity before fallible profile work, so always() cleanup
    // can recover it even if setup and its immediate cleanup both fail.
    const path = firstRun ? firstRunFixturePath(environment) : fixturePath(environment);
    writeFileSync(path, `${JSON.stringify(account)}\n`, { mode: 0o600 });
    await waitForProfile(configuration, id, fetchImpl, wait);
    // A FIRST-RUN account is left exactly as a brand-new sign-up arrives: its
    // alias chosen on the sign-up form and NO arena avatar, so the profile gate
    // stands in front of it. Every other certification account is normalized
    // past that gate, which is why the gate itself went uncertified until a
    // real iPhone player found ENTER ARENA dead (2026-10-17).
    if (!firstRun) await normalizeProfile(configuration, id, fetchImpl);

    process.stdout.write(`::add-mask::${email}\n::add-mask::${password}\n`);
    appendFileSync(
      environment.GITHUB_ENV,
      firstRun
        ? `FIRST_RUN_EMAIL=${email}\nFIRST_RUN_PASS=${password}\nFIRST_RUN_ACCOUNT_FILE=${path}\n`
        : `SP_EMAIL=${email}\nSP_PASS=${password}\nE2E_TEST_ACCOUNT_FILE=${path}\n`
    );
    console.log(
      firstRun
        ? '[production-e2e-account] isolated first-run account created (no arena avatar).'
        : '[production-e2e-account] isolated account created and normalized.'
    );
    return account;
  } catch (error) {
    if (account) {
      try {
        await cleanupProductionE2EAccount({ environment, fetchImpl, wait, record: account });
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          `Post-deploy account setup failed and cleanup was incomplete for ${account.id}.`
        );
      }
    }
    throw error;
  }
}

export async function main(command = process.argv[2], options = {}) {
  if (command === 'create') return createProductionE2EAccount();
  if (command === 'create-spectator') return createProductionE2EAccount({ spectator: true });
  if (command === 'create-first-run') return createProductionE2EAccount({ firstRun: true });
  if (command === 'cleanup-first-run')
    return cleanupProductionE2EAccount({
      environment: { ...process.env, E2E_TEST_ACCOUNT_FILE: firstRunFixturePath(process.env) },
      expectedEmail: process.env.FIRST_RUN_EMAIL,
    });
  if (command === 'prepare-staff') return prepareProductionE2EStaffMembership();
  if (command === 'prepare-spectator') return prepareProductionE2ESpectatorMembership();
  if (command === 'prepare-lightning-staff') return prepareProductionE2ELightningMembership();
  if (command === 'prepare-template-staff') return prepareProductionE2ETemplateFixture();
  if (command === 'retire-create-clubs') {
    const retainedRetiredClubs = [];
    const retired = await retireProductionCreateClubFixtures({
      ...options,
      retainedRetiredClubs,
      terminalFixtureOnly: true,
    });
    if (retainedRetiredClubs.length) {
      console.log(
        `[production-e2e-account] ${JSON.stringify({
          disposition: 'retained_terminal_fixture_owner',
          club_ids: retainedRetiredClubs,
          records_retained: true,
          auth_deleted: false,
        })}`
      );
    }
    return retired;
  }
  if (command === 'cleanup')
    return cleanupProductionE2EAccount({ expectedEmail: process.env.SP_EMAIL });
  // The hourly Cert Residue Sweep (.github/workflows/cert-residue-sweep.yml):
  // every stale reserved identity (with the fixtures it owns), then every
  // stale certification-named club no identity sweep can reach. Both run even
  // when the first fails; any failure exits non-zero.
  if (command === 'sweep-stale-residue') {
    const failures = [];
    for (const step of [cleanupStaleProductionE2EAccounts, cleanupStaleCertificationClubs]) {
      try {
        await step();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) {
      throw new AggregateError(
        failures,
        failures.map((error) => String(error?.message || error)).join(' | ')
      );
    }
    return true;
  }
  throw new Error(
    'Usage: production-e2e-account.mjs <create|create-spectator|create-first-run|cleanup-first-run|prepare-staff|prepare-spectator|prepare-lightning-staff|prepare-template-staff|retire-create-clubs|cleanup|sweep-stale-residue>'
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(
      `[production-e2e-account] FAILED: ${error instanceof Error ? error.message : error}`
    );
    process.exitCode = 1;
  });
}
