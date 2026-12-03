import { workflowJobBudget } from '../productionJobBudget';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLATFORM_FREEZE_POLL_MS } from '../../scripts/ci/platform-freeze-window.mjs';

import {
  cleanupProductionE2EAccount,
  cleanupStaleCertificationClubs,
  cleanupStaleProductionE2EAccounts,
  createProductionE2EAccount,
  prepareProductionE2EStaffMembership,
  prepareProductionE2ESpectatorMembership,
  prepareProductionE2ETemplateMembership,
  prepareProductionE2ELightningMembership,
  prepareProductionE2ETemplateFixture,
  DEFAULT_E2E_LIGHTNING_CLUB_ID,
  DEFAULT_E2E_TEMPLATE_CLUB_ID,
  STALE_ACCOUNT_AGE_MS,
  STALE_INVENTORY_PAGE,
  retireCertificationClubWithRetry,
  retireProductionCreateClubFixtures,
  RETIREMENT_REFUSAL_CLUB_HAS_HISTORY,
  RABBIT_HUNT_CLUB_NAME_PREFIX,
  STALE_RESIDUE_SWEEP_HINT,
  participantOfRetiredFixtureHistory,
  provenPlayerOfRetiredFixtureHistory,
} from '../../scripts/ci/production-e2e-account.mjs';

const USER_ID = '00000000-0000-4000-8000-000000000099';
const AVATAR = '/avatars/table/free_samurai@2x.webp';
const CLEANUP_MIGRATION = readFileSync(
  resolve(
    process.cwd(),
    'supabase/migrations/20260906015012_reserved_certification_cleanup_tracks_current_schema.sql'
  ),
  'utf8'
);
const POST_DEPLOY_WORKFLOW = readFileSync(
  resolve(process.cwd(), '.github/workflows/post-deploy-e2e.yml'),
  'utf8'
);
const CLUB_CREATE_WORKFLOW = readFileSync(
  resolve(process.cwd(), '.github/workflows/club-create-certification.yml'),
  'utf8'
);

function workflowJobTimeoutMinutes(source: string, job: string) {
  const budget = workflowJobBudget(source, job);
  return Math.max(budget.ordinary, budget.optIn);
}

function environment(directory: string) {
  return {
    SUPABASE_URL: 'https://certification.supabase.invalid',
    SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_certification',
    VITE_SUPABASE_ANON_KEY: 'sb_publishable_certification',
    RUNNER_TEMP: directory,
    GITHUB_ENV: join(directory, 'github-env'),
  };
}

describe('post-deploy production account', () => {
  afterEach(() => vi.restoreAllMocks());

  it('retires a ledger actor through Auth and verifies the retained identity', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-retirement-'));
    const env = environment(directory);
    const record = {
      id: USER_ID,
      email: 'ca-customization-cert-postdeploy-ledger@example.invalid',
    };
    const calls: string[] = [];
    let prepared = false;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method || 'GET'} ${url}`);
      if (url.endsWith('/rpc/cleanup_reserved_certification_account')) {
        if (!prepared) {
          prepared = true;
          return Response.json({
            success: false,
            reason: 'auth_soft_delete_required',
            user_id: USER_ID,
            email: record.email,
          });
        }
        return Response.json({
          success: true,
          disposition: 'retained_ledger_actor',
          user_id: USER_ID,
        });
      }
      if (init?.method === 'DELETE') {
        expect(JSON.parse(String(init.body))).toEqual({ should_soft_delete: true });
        return Response.json({ id: USER_ID, deleted_at: '2026-09-27T01:00:00Z' });
      }
      return Response.json({ id: USER_ID, deleted_at: '2026-09-27T01:00:00Z' });
    });
    await expect(
      cleanupProductionE2EAccount({ environment: env, fetchImpl: fetchMock, record })
    ).resolves.toBe(true);
    expect(calls.map((call) => call.split(' ')[0])).toEqual(['POST', 'DELETE', 'POST', 'GET']);
  });

  it('retains the record after an unknown Auth response and recovers by reading its outcome', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-retirement-unknown-'));
    const env = environment(directory);
    const record = {
      id: USER_ID,
      email: 'ca-customization-cert-postdeploy-ledger@example.invalid',
    };
    const path = join(directory, 'club-arena-production-e2e-account.json');
    writeFileSync(path, JSON.stringify(record));
    let retired = false;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('/rpc/cleanup_reserved_certification_account')) {
        return Response.json(
          retired
            ? { success: true, disposition: 'retained_ledger_actor', user_id: USER_ID }
            : {
                success: false,
                reason: 'auth_soft_delete_required',
                user_id: USER_ID,
                email: record.email,
              }
        );
      }
      if (init?.method === 'DELETE') {
        retired = true;
        throw new Error('lost acknowledgment');
      }
      return Response.json({ id: USER_ID, deleted_at: '2026-09-27T01:00:00Z' });
    });
    await expect(
      cleanupProductionE2EAccount({ environment: env, fetchImpl: fetchMock })
    ).rejects.toThrow('lost acknowledgment');
    expect(existsSync(path)).toBe(true);
    await expect(
      cleanupProductionE2EAccount({ environment: env, fetchImpl: fetchMock })
    ).resolves.toBe(true);
    expect(existsSync(path)).toBe(false);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1);
  });

  it.each(['identity', 'unfinished', 'auth-readback'])(
    'refuses %s retirement evidence without deleting its local record',
    async (failure) => {
      const directory = mkdtempSync(join(tmpdir(), 'production-e2e-retirement-refusal-'));
      const env = environment(directory);
      const record = {
        id: USER_ID,
        email: 'ca-customization-cert-postdeploy-ledger@example.invalid',
      };
      const path = join(directory, 'club-arena-production-e2e-account.json');
      writeFileSync(path, JSON.stringify(record));
      let prepared = false;
      const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).endsWith('/rpc/cleanup_reserved_certification_account')) {
          if (!prepared) {
            prepared = true;
            return Response.json({
              success: false,
              reason: 'auth_soft_delete_required',
              user_id: USER_ID,
              email: failure === 'identity' ? 'person@example.com' : record.email,
            });
          }
          return Response.json(
            failure === 'unfinished'
              ? { success: false, reason: 'custody_changed' }
              : { success: true, disposition: 'retained_ledger_actor' }
          );
        }
        return Response.json({
          id: USER_ID,
          ...(failure === 'auth-readback' && init?.method !== 'DELETE'
            ? {}
            : { deleted_at: '2026-09-27T01:00:00Z' }),
        });
      });
      await expect(
        cleanupProductionE2EAccount({ environment: env, fetchImpl: fetchMock })
      ).rejects.toThrow(/retirement/i);
      expect(existsSync(path)).toBe(true);
      if (failure === 'identity')
        expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(
          0
        );
    }
  );

  it('refuses a too-young fixture from its inventory', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-stale-bounds-'));
    const env = environment(directory);
    const row = {
      id: USER_ID,
      email: 'ca-customization-cert-postdeploy-ledger@example.invalid',
      created_at: '2026-09-27T01:00:00Z',
    };
    const young = vi.fn(async () => Response.json([row]));
    await expect(
      cleanupStaleProductionE2EAccounts({
        environment: env,
        fetchImpl: young,
        now: Date.parse(row.created_at),
      })
    ).rejects.toThrow('invalid stale');
    expect(young).toHaveBeenCalledTimes(1);
  });

  it.each([
    { ageMinutes: 44, setupFails: false },
    { ageMinutes: 80, setupFails: false },
    { ageMinutes: 1440, setupFails: false },
    { ageMinutes: 44, setupFails: true },
  ])(
    'preserves another run at age $ageMinutes minutes (setupFails=$setupFails)',
    async ({ ageMinutes, setupFails }) => {
      const directory = mkdtempSync(join(tmpdir(), 'production-e2e-overlap-'));
      const env = environment(directory);
      writeFileSync(env.GITHUB_ENV, '');
      const otherId = '00000000-0000-4000-8000-000000000088';
      const retired: string[] = [];
      const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/rpc/fn_ca_stale_certification_accounts_after')) {
          return Response.json([
            {
              id: otherId,
              email: 'ca-customization-cert-postdeploy-other-run@example.invalid',
              created_at: new Date(Date.now() - ageMinutes * 60_000).toISOString(),
            },
          ]);
        }
        if (url.includes('/rest/v1/clubs?')) return Response.json([]);
        if (url.endsWith('/rpc/cleanup_reserved_certification_account')) {
          retired.push(JSON.parse(String(init?.body)).p_user_id);
          return Response.json({ success: true });
        }
        if (url.endsWith('/auth/v1/admin/users') && init?.method === 'POST') {
          return Response.json({ id: USER_ID });
        }
        if (url.includes('/auth/v1/admin/users/')) return new Response(null, { status: 404 });
        if (url.includes('/rest/v1/profiles?select=id,arena_avatar_url')) {
          return Response.json([{ id: USER_ID, arena_avatar_url: AVATAR }]);
        }
        if (url.includes('/rest/v1/profiles?select=id')) {
          return Response.json(setupFails ? [] : [{ id: USER_ID }]);
        }
        if (url.includes('/rest/v1/profiles?id=eq.') && init?.method === 'PATCH') {
          return new Response(null, { status: 204 });
        }
        throw new Error('Unexpected fixture request: ' + url);
      });
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const creation = createProductionE2EAccount({
        environment: env,
        fetchImpl: fetchMock,
        wait: async () => undefined,
      });
      if (setupFails) {
        await expect(creation).rejects.toThrow('never received a profile row');
      } else {
        await expect(creation).resolves.toMatchObject({ id: USER_ID });
        await cleanupProductionE2EAccount({ environment: env, fetchImpl: fetchMock });
      }
      // A reserved, zero-custody identity may still belong to a running or
      // overdue lane. Only the identity created by this invocation is ours.
      expect(retired).toEqual([USER_ID]);
      expect(
        fetchMock.mock.calls.some(([url]) =>
          String(url).includes('fn_ca_stale_certification_accounts')
        )
      ).toBe(false);
    }
  );

  it('concurrent observer lanes create distinct principals and clean up only their own record', async () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(Date, 'now').mockReturnValue(1792160000000);
    const lanes = [1, 2].map((n) => {
      const id = `00000000-0000-4000-8000-00000000009${n}`;
      const directory = mkdtempSync(join(tmpdir(), 'production-e2e-observer-'));
      const env = environment(directory);
      writeFileSync(env.GITHUB_ENV, '');
      const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/auth/v1/admin/users') && init?.method === 'POST')
          return Response.json({ id });
        if (url.includes('/rest/v1/profiles?select=id,arena_avatar_url'))
          return Response.json([{ id, arena_avatar_url: AVATAR }]);
        if (url.includes('/rest/v1/profiles?select=id')) return Response.json([{ id }]);
        if (url.includes('/rest/v1/profiles?id=eq.') && init?.method === 'PATCH')
          return new Response(null, { status: 204 });
        if (url.includes('/rpc/cleanup_reserved_certification_account')) {
          expect(String(init?.body)).toContain(id);
          return Response.json({ success: true });
        }
        if (url.includes(`/auth/v1/admin/users/${id}`)) return new Response(null, { status: 404 });
        throw new Error(`Unexpected observer request ${url}`);
      });
      return { id, env, fetchMock, directory };
    });
    const accounts = await Promise.all(
      lanes.map((lane) =>
        createProductionE2EAccount({
          environment: lane.env,
          fetchImpl: lane.fetchMock,
          wait: async () => undefined,
        })
      )
    );
    expect(accounts[0].id).not.toBe(accounts[1].id);
    expect(accounts[0].email).not.toBe(accounts[1].email);
    expect(accounts[0].password).not.toBe(accounts[1].password);
    await cleanupProductionE2EAccount({ environment: lanes[0].env, fetchImpl: lanes[0].fetchMock });
    expect(existsSync(join(lanes[1].directory, 'club-arena-production-e2e-account.json'))).toBe(
      true
    );
    await cleanupProductionE2EAccount({ environment: lanes[1].env, fetchImpl: lanes[1].fetchMock });
    for (const lane of lanes)
      expect(
        lane.fetchMock.mock.calls.some(([url]) =>
          String(url).includes('fn_ca_stale_certification_accounts')
        )
      ).toBe(false);
  });

  it('retains the known reserved identity when normalization and immediate cleanup both fail', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-recoverable-'));
    const env = environment(directory);
    const path = join(directory, 'club-arena-production-e2e-account.json');
    writeFileSync(env.GITHUB_ENV, '');
    let recovering = false;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/auth/v1/admin/users') && init?.method === 'POST')
        return Response.json({ id: USER_ID });
      if (url.includes('/rest/v1/profiles?select=id')) return Response.json([{ id: USER_ID }]);
      if (url.includes('/rest/v1/profiles?id=eq.') && init?.method === 'PATCH')
        return Response.json({ message: 'normalization refused' }, { status: 400 });
      if (url.endsWith('/rpc/cleanup_reserved_certification_account')) {
        expect(JSON.parse(String(init?.body))).toEqual({ p_user_id: USER_ID });
        return recovering
          ? Response.json({ success: true })
          : Response.json({ message: 'cleanup refused' }, { status: 400 });
      }
      if (url.endsWith(`/auth/v1/admin/users/${USER_ID}`) && recovering)
        return new Response(null, { status: 404 });
      throw new Error('Unexpected recovery request');
    });
    try {
      await expect(
        createProductionE2EAccount({
          environment: env,
          fetchImpl: fetchMock,
          wait: async () => undefined,
        })
      ).rejects.toThrow('setup failed and cleanup was incomplete');
      expect(existsSync(path)).toBe(true);
      const saved = JSON.parse(readFileSync(path, 'utf8'));
      expect(saved).toMatchObject({ id: USER_ID });
      expect(saved.email).toMatch(/^ca-customization-cert-postdeploy-.*@example\.invalid$/);
      expect(typeof saved.password).toBe('string');
      expect(typeof saved.createdAt).toBe('string');
      expect(statSync(path).mode & 0o777).toBe(0o600);
      // The workflow's existing always() cleanup can recover from the durable
      // record even though creation never returned or exported credentials.
      expect(readFileSync(env.GITHUB_ENV, 'utf8')).toBe('');
      recovering = true;
      await expect(
        cleanupProductionE2EAccount({ environment: env, fetchImpl: fetchMock })
      ).resolves.toBe(true);
      expect(existsSync(path)).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([false, true])(
    'creates and retires the reserved account (spectator=%s)',
    async (spectator) => {
      const directory = mkdtempSync(join(tmpdir(), 'production-e2e-account-'));
      const env = environment(directory);
      writeFileSync(env.GITHUB_ENV, '');
      const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/auth/v1/admin/users') && init?.method === 'POST') {
          const metadata = JSON.parse(String(init.body));
          expect(metadata.app_metadata).toEqual(
            spectator ? { ca_certification_purpose: 'table-spectator' } : undefined
          );
          expect(metadata.user_metadata.ca_certification_purpose).toBeUndefined();
          return Response.json({ id: USER_ID });
        }
        if (url.includes('/rest/v1/rpc/fn_ca_stale_certification_accounts')) {
          return Response.json([]);
        }
        if (url.includes('/rest/v1/profiles?select=id,arena_avatar_url')) {
          return Response.json([{ id: USER_ID, arena_avatar_url: AVATAR }]);
        }
        if (url.includes('/rest/v1/profiles?select=id')) {
          return Response.json([{ id: USER_ID }]);
        }
        if (url.includes('/rest/v1/profiles?id=eq.') && init?.method === 'PATCH') {
          return new Response(null, { status: 204 });
        }
        if (url.includes('/rest/v1/rpc/cleanup_reserved_certification_account')) {
          return Response.json({ success: true });
        }
        if (url.includes(`/auth/v1/admin/users/${USER_ID}`)) {
          return new Response(null, { status: 404 });
        }
        return new Response('unexpected request', { status: 500 });
      });
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      vi.spyOn(console, 'log').mockImplementation(() => undefined);

      const account = await createProductionE2EAccount({
        spectator,
        environment: env,
        fetchImpl: fetchMock,
        wait: async () => undefined,
      });

      expect(account.id).toBe(USER_ID);
      expect(account.email).toMatch(/^ca-customization-cert-postdeploy-.+@example\.invalid$/);
      const exported = readFileSync(env.GITHUB_ENV, 'utf8');
      expect(exported).toContain(`SP_EMAIL=${account.email}`);
      expect(exported).toContain(`SP_PASS=${account.password}`);
      const recordPath = join(directory, 'club-arena-production-e2e-account.json');
      expect(existsSync(recordPath)).toBe(true);

      await expect(
        cleanupProductionE2EAccount({ environment: env, fetchImpl: fetchMock })
      ).resolves.toBe(true);
      expect(existsSync(recordPath)).toBe(false);
      const cleanupCall = fetchMock.mock.calls.find(([input]) =>
        String(input).includes('/rest/v1/rpc/cleanup_reserved_certification_account')
      );
      expect(String(cleanupCall?.[1]?.body)).toContain(USER_ID);
    }
  );

  it('refuses cleanup outside its exact reserved namespace without a request', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-account-refusal-'));
    const env = environment(directory);
    writeFileSync(
      join(directory, 'club-arena-production-e2e-account.json'),
      JSON.stringify({ id: USER_ID, email: 'real-player@example.com', password: 'unused' })
    );
    const fetchMock = vi.fn();

    await expect(
      cleanupProductionE2EAccount({ environment: env, fetchImpl: fetchMock })
    ).rejects.toThrow('outside the reserved post-deploy namespace');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('creates staff access only for a new reserved zero-balance membership', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-account-staff-'));
    const env = environment(directory);
    const email = 'ca-customization-cert-postdeploy-staff@example.invalid';
    writeFileSync(
      join(directory, 'club-arena-production-e2e-account.json'),
      JSON.stringify({ id: USER_ID, email, password: 'unused' })
    );
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/v1/token?grant_type=password')) {
        return Response.json({ access_token: 'temporary-user-token' });
      }
      if (url.includes('/rest/v1/rpc/fn_join_club')) {
        return Response.json({ club_id: 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4' });
      }
      if (url.includes('/rest/v1/club_members?') && init?.method !== 'PATCH') {
        const membershipReads = fetchMock.mock.calls.filter(([called]) =>
          String(called).includes('/rest/v1/club_members?')
        ).length;
        if (membershipReads === 1) return Response.json([]);
        return Response.json([
          {
            club_id: 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4',
            user_id: USER_ID,
            role: 'player',
            status: 'active',
            chip_balance: 0,
          },
        ]);
      }
      if (url.includes('/rest/v1/club_members?') && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body));
        return Response.json([
          {
            club_id: 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4',
            user_id: USER_ID,
            role: body.role,
            status: body.status,
            chip_balance: 0,
          },
        ]);
      }
      return new Response('unexpected request', { status: 500 });
    });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await expect(
      prepareProductionE2EStaffMembership({ environment: env, fetchImpl: fetchMock })
    ).resolves.toMatchObject({ role: 'admin', status: 'active', chip_balance: 0 });
    const roleUpdate = fetchMock.mock.calls.find(
      ([input, init]) => String(input).includes('/club_members?') && init?.method === 'PATCH'
    );
    expect(JSON.parse(String(roleUpdate?.[1]?.body))).toMatchObject({
      role: 'admin',
      status: 'active',
    });
  });

  it('joins the live-table spectator to one union club as an ordinary zero-balance player', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-account-spectator-'));
    const env = { ...environment(directory), E2E_CLUB_ID: '002c2d27-9584-4e52-835a-bb2be148fc81' };
    writeFileSync(
      join(directory, 'club-arena-production-e2e-account.json'),
      JSON.stringify({
        id: USER_ID,
        email: 'ca-customization-cert-postdeploy-spectator@example.invalid',
        password: 'unused',
      })
    );
    const SHARK = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/v1/token?grant_type=password')) {
        return Response.json({ access_token: 'temporary-user-token' });
      }
      if (url.includes('/rest/v1/rpc/fn_join_club')) {
        expect(JSON.parse(String(init?.body))).toEqual({ p_club_id: SHARK });
        return Response.json({ club_id: SHARK });
      }
      if (url.includes('/rest/v1/club_members?') && init?.method !== 'PATCH') {
        expect(url).toContain(`club_id=eq.${SHARK}`);
        const reads = fetchMock.mock.calls.filter(([called]) =>
          String(called).includes('/rest/v1/club_members?')
        ).length;
        if (reads === 1) return Response.json([]);
        return Response.json([
          { club_id: SHARK, user_id: USER_ID, role: 'player', status: 'active', chip_balance: 0 },
        ]);
      }
      if (url.includes('/rest/v1/club_members?') && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body));
        return Response.json([
          {
            club_id: SHARK,
            user_id: USER_ID,
            role: body.role,
            status: body.status,
            chip_balance: 0,
          },
        ]);
      }
      return new Response('unexpected request', { status: 500 });
    });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await expect(
      prepareProductionE2ESpectatorMembership({ environment: env, fetchImpl: fetchMock })
    ).resolves.toMatchObject({ club_id: SHARK, role: 'player', status: 'active', chip_balance: 0 });
    const roleUpdate = fetchMock.mock.calls.find(
      ([input, init]) => String(input).includes('/club_members?') && init?.method === 'PATCH'
    );
    expect(JSON.parse(String(roleUpdate?.[1]?.body))).toMatchObject({ role: 'player' });
    expect(String(roleUpdate?.[1]?.body)).not.toContain('admin');
  });

  it.each([
    [],
    [{ id: DEFAULT_E2E_TEMPLATE_CLUB_ID, union_id: 'union', status: 'active' }],
    [{ id: DEFAULT_E2E_TEMPLATE_CLUB_ID, union_id: null, status: 'closed' }],
    [{ id: 'wrong', union_id: null, status: 'active' }],
    null,
  ])('refuses invalid standalone scope before any membership write: %j', async (rows) => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-template-invalid-'));
    const env = environment(directory);
    writeFileSync(
      join(directory, 'club-arena-production-e2e-account.json'),
      JSON.stringify({
        id: USER_ID,
        email: 'ca-customization-cert-postdeploy-template@example.invalid',
        password: 'unused',
      })
    );
    const fetchMock = vi.fn().mockResolvedValue(Response.json(rows));
    await expect(
      prepareProductionE2ETemplateMembership({ environment: env, fetchImpl: fetchMock })
    ).rejects.toThrow('requires one active standalone club');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      `/clubs?id=eq.${DEFAULT_E2E_TEMPLATE_CLUB_ID}`
    );
  });

  it('gives only the reserved zero-balance account standalone template access through public join', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-template-'));
    const env = environment(directory);
    writeFileSync(
      join(directory, 'club-arena-production-e2e-account.json'),
      JSON.stringify({
        id: USER_ID,
        email: 'ca-customization-cert-postdeploy-template@example.invalid',
        password: 'unused',
      })
    );
    let memberReads = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/clubs?'))
        return Response.json([
          { id: DEFAULT_E2E_TEMPLATE_CLUB_ID, union_id: null, status: 'active' },
        ]);
      if (url.includes('/auth/v1/token?')) return Response.json({ access_token: 'test-token' });
      if (url.includes('/rpc/fn_join_club')) {
        expect(JSON.parse(String(init?.body))).toEqual({ p_club_id: DEFAULT_E2E_TEMPLATE_CLUB_ID });
        return Response.json({ success: true });
      }
      if (url.includes('/club_members?')) {
        expect(url).toContain(`club_id=eq.${DEFAULT_E2E_TEMPLATE_CLUB_ID}`);
        if (init?.method !== 'PATCH' && ++memberReads === 1) return Response.json([]);
        return Response.json([
          {
            club_id: DEFAULT_E2E_TEMPLATE_CLUB_ID,
            user_id: USER_ID,
            role: init?.method === 'PATCH' ? 'admin' : 'player',
            status: 'active',
            chip_balance: 0,
          },
        ]);
      }
      throw new Error('Unexpected request ' + url);
    });
    await expect(
      prepareProductionE2ETemplateMembership({ environment: env, fetchImpl: fetchMock })
    ).resolves.toMatchObject({ club_id: DEFAULT_E2E_TEMPLATE_CLUB_ID, chip_balance: 0 });
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
  });

  it.each([
    'created',
    'unknown',
    'probe-refused',
    'rollback-refused',
    'recovered',
    'schedule-missing',
    'schedule-foreign',
    'schedule-refused',
    'schedule-active',
    'recovered-active',
  ])(
    'owns a standalone template request through %s without touching a player club',
    async (mode) => {
      const directory = mkdtempSync(join(tmpdir(), 'production-e2e-owned-template-'));
      const env = {
        ...environment(directory),
        DATABASE_URL: 'postgres://qualified-test',
        GITHUB_ENV: join(directory, 'github-env'),
      };
      const requestId = '00000000-0000-4000-8000-000000000088';
      const clubId = '00000000-0000-4000-8000-000000000077';
      const accountPath = join(directory, 'club-arena-production-e2e-account.json');
      writeFileSync(
        accountPath,
        JSON.stringify({
          id: USER_ID,
          email: 'ca-customization-cert-postdeploy-template@example.invalid',
          password: 'unused',
          templateFixtureRequest: { requestId },
        })
      );
      const club = {
        id: clubId,
        owner_id: USER_ID,
        name: 'Crest Cert Template 00000000',
        status: 'active',
        union_id: null,
        is_public: false,
        requires_approval: true,
      };
      const member = { role: 'owner', status: 'active', chip_balance: 0 };
      const schedule = {
        id: '00000000-0000-4000-8000-000000000099',
        club_id: clubId,
        union_id: null,
        active: false,
      };
      const operations: string[] = [];
      const claims = { sub: USER_ID, role: 'authenticated' };
      const token = `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
      const client = {
        connect: vi.fn(),
        end: vi.fn(),
        query: vi.fn(async (sql: string, parameters?: unknown[]) => {
          operations.push(sql);
          if (sql === 'COMMIT' && mode === 'unknown')
            throw new Error('transport acknowledgement unknown');
          if (sql === 'ROLLBACK' && mode === 'rollback-refused')
            throw new Error('rollback refused');
          if (sql.includes('fn_create_club_atomic')) {
            const record = JSON.parse(readFileSync(accountPath, 'utf8'));
            expect(record.templateFixtureRequest.requestId).toBe(requestId);
            expect(parameters).toEqual([
              requestId,
              club.name,
              'Disposable post-deploy standalone template certificate',
              'royal-blue',
              false,
              true,
              null,
            ]);
            if (mode === 'probe-refused') throw new Error('probe refused');
            return { rows: [{ club }] };
          }
          if (sql.includes('FROM public.club_members')) return { rows: [member] };
          if (sql.includes('FROM public.club_welcome_package_items'))
            return {
              rows:
                mode === 'schedule-missing'
                  ? []
                  : [
                      {
                        ...schedule,
                        club_id: mode === 'schedule-foreign' ? 'foreign-club' : clubId,
                      },
                    ],
            };
          if (sql.includes('fn_delete_tournament_schedule'))
            return {
              rows: [
                {
                  result:
                    mode === 'schedule-refused'
                      ? { error: 'not_authorised' }
                      : { ok: true, schedule_id: schedule.id },
                },
              ],
            };
          if (sql.includes('FROM public.tournament_schedules'))
            return { rows: [{ ...schedule, active: mode === 'schedule-active' }] };
          return { rows: [] };
        }),
      };
      const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/auth/v1/token')) return Response.json({ access_token: token });
        if (url.includes('/auth/v1/user')) return Response.json({ id: USER_ID });
        if (url.includes('/club_creation_requests?'))
          return Response.json(mode.startsWith('recovered') ? [{ club_id: clubId }] : []);
        if (url.includes('/rpc/fn_create_club_atomic'))
          throw new Error('Non-atomic HTTP create forbidden');
        if (url.includes('/club_welcome_package_items?'))
          return Response.json([{ entity_id: schedule.id }]);
        if (url.includes('/tournament_schedules?'))
          return Response.json([{ ...schedule, active: mode === 'recovered-active' }]);
        if (url.includes('/clubs?')) return Response.json([club]);
        if (url.includes('/club_members?')) return Response.json([member]);
        throw new Error('Unexpected request ' + url);
      });
      const operation = prepareProductionE2ETemplateFixture({
        environment: env,
        fetchImpl: fetchMock,
        databaseClientFactory: async () => client,
      });
      const refusals: Record<string, string> = {
        unknown: 'acknowledgement unknown',
        'probe-refused': 'probe refused',
        'rollback-refused': 'rollback refused',
        'schedule-missing': 'welcome schedule lineage was not exact',
        'schedule-foreign': 'welcome schedule lineage was not exact',
        'schedule-refused': 'welcome schedule isolation was refused',
        'schedule-active': 'welcome schedule remained active',
        'recovered-active': 'welcome schedule isolation was not verified',
      };
      const refusal = refusals[mode];
      if (refusal) {
        await expect(operation).rejects.toThrow(refusal);
        expect(existsSync(env.GITHUB_ENV)).toBe(false);
        expect(JSON.parse(readFileSync(accountPath, 'utf8')).templateFixtureRequest.requestId).toBe(
          requestId
        );
      } else {
        await expect(operation).resolves.toMatchObject(club);
        expect(readFileSync(env.GITHUB_ENV, 'utf8')).toBe(`E2E_TEMPLATE_CLUB_ID=${clubId}\n`);
      }
      if (mode.startsWith('recovered')) {
        expect(operations).toEqual([]);
        expect(client.connect).not.toHaveBeenCalled();
      } else {
        expect(operations[0]).toBe('BEGIN');
        expect(operations).toContain('SET LOCAL ROLE authenticated');
        expect(operations).toContain('ROLLBACK');
        expect(client.end).toHaveBeenCalled();
        if (mode === 'created' || mode === 'unknown') {
          const commitIndex = operations.indexOf('COMMIT');
          const disableIndexes = operations.flatMap((sql, index) =>
            sql.includes('fn_delete_tournament_schedule') ? [index] : []
          );
          expect(disableIndexes).toHaveLength(2);
          expect(operations.indexOf('ROLLBACK')).toBeLessThan(disableIndexes[1]);
          expect(disableIndexes[1]).toBeLessThan(commitIndex);
          expect(client.end).toHaveBeenCalledTimes(2);
        } else expect(operations).not.toContain('COMMIT');
      }
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).includes('/rpc/fn_create_club_atomic'))
      ).toBe(false);
    }
  );

  it('waits out the hourly platform freeze instead of failing template creation', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-template-freeze-'));
    const env = {
      ...environment(directory),
      DATABASE_URL: 'postgres://qualified-test',
      GITHUB_ENV: join(directory, 'github-env'),
    };
    const requestId = '00000000-0000-4000-8000-000000000066';
    const clubId = '00000000-0000-4000-8000-000000000055';
    writeFileSync(
      join(directory, 'club-arena-production-e2e-account.json'),
      JSON.stringify({
        id: USER_ID,
        email: 'ca-customization-cert-postdeploy-template@example.invalid',
        password: 'unused',
        templateFixtureRequest: { requestId },
      })
    );
    const club = {
      id: clubId,
      owner_id: USER_ID,
      name: 'Crest Cert Template 00000000',
      status: 'active',
      union_id: null,
      is_public: false,
      requires_approval: true,
    };
    const claims = { sub: USER_ID, role: 'authenticated' };
    const token = `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
    let qualifications = 0;
    const client = {
      connect: vi.fn(),
      end: vi.fn(),
      query: vi.fn(async (sql: string) => {
        if (sql.includes('fn_create_club_atomic')) {
          if (++qualifications === 1)
            throw new Error(
              'PLATFORM_FROZEN: the platform is on a scheduled maintenance break. ' +
                'INSERT on chip_transactions was refused; it will succeed when play resumes.'
            );
          return { rows: [{ club }] };
        }
        if (
          sql.includes('FROM public.club_welcome_package_items') ||
          sql.includes('FROM public.tournament_schedules')
        )
          return { rows: [{ id: 'schedule', club_id: clubId, union_id: null, active: false }] };
        if (sql.includes('fn_delete_tournament_schedule'))
          return { rows: [{ result: { ok: true, schedule_id: 'schedule' } }] };
        if (sql.includes('FROM public.club_members'))
          return { rows: [{ role: 'owner', status: 'active', chip_balance: 0 }] };
        return { rows: [] };
      }),
    };
    let frozenReads = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/auth/v1/token')) return Response.json({ access_token: token });
      if (url.includes('/auth/v1/user')) return Response.json({ id: USER_ID });
      if (url.includes('/club_creation_requests?')) return Response.json([]);
      if (url.includes('/engine_maintenance_break')) return Response.json([]);
      if (url.includes('/rpc/fn_platform_frozen')) return Response.json(++frozenReads < 2);
      if (url.includes('/rpc/fn_create_club_atomic')) return Response.json(club);
      if (url.includes('/club_welcome_package_items?'))
        return Response.json([{ entity_id: 'schedule' }]);
      if (url.includes('/tournament_schedules?'))
        return Response.json([{ id: 'schedule', club_id: clubId, union_id: null, active: false }]);
      if (url.includes('/clubs?')) return Response.json([club]);
      if (url.includes('/club_members?'))
        return Response.json([{ role: 'owner', status: 'active', chip_balance: 0 }]);
      throw new Error('Unexpected request ' + url);
    });
    const wait = vi.fn(async () => undefined);
    await expect(
      prepareProductionE2ETemplateFixture({
        environment: env,
        fetchImpl: fetchMock,
        databaseClientFactory: async () => client,
        wait,
      })
    ).resolves.toMatchObject({ id: clubId });
    expect(qualifications).toBe(3);
    expect(wait).toHaveBeenCalled();
    expect(readFileSync(env.GITHUB_ENV, 'utf8')).toBe(`E2E_TEMPLATE_CLUB_ID=${clubId}\n`);
  });

  it('keeps the owned fixture record and account when template retirement refuses', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-template-cleanup-'));
    const env = environment(directory);
    const path = join(directory, 'club-arena-production-e2e-account.json');
    writeFileSync(
      path,
      JSON.stringify({
        id: USER_ID,
        email: 'ca-customization-cert-postdeploy-template@example.invalid',
        templateFixtureRequest: { requestId: '00000000-0000-4000-8000-000000000088' },
      })
    );
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        Response.json([{ id: 'owned-club', owner_id: USER_ID, name: 'Unexpected Real Club' }])
      );
    await expect(
      cleanupProductionE2EAccount({ environment: env, fetchImpl: fetchMock })
    ).rejects.toThrow('Refusing to retire unrecognized club');
    expect(existsSync(path)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/clubs?');
  });

  const LIGHTNING_UNION = 'fade0000-0000-0000-0000-000000000001';
  const lightningAccount = (directory: string) =>
    writeFileSync(
      join(directory, 'club-arena-production-e2e-account.json'),
      JSON.stringify({
        id: USER_ID,
        email: 'ca-customization-cert-postdeploy-lightning@example.invalid',
        password: 'unused',
      })
    );
  const adminRow = (clubId: string) => ({
    club_id: clubId,
    user_id: USER_ID,
    role: 'admin',
    status: 'active',
    chip_balance: 0,
  });
  /** Membership reads answer per club; the club read answers the scope. */
  const lightningFetch = (unionId: string | null, rows: Record<string, unknown[]>) =>
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/rest/v1/clubs?'))
        return Response.json([
          { id: DEFAULT_E2E_LIGHTNING_CLUB_ID, union_id: unionId, status: 'active' },
        ]);
      const club = /club_id=eq\.([0-9a-f-]{36})/.exec(url)?.[1] ?? '';
      return Response.json(rows[club] ?? []);
    });

  it('prepares Lightning independently of an invalid standalone template scope', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-lightning-'));
    const env = { ...environment(directory), E2E_TEMPLATE_CLUB_ID: 'not-standalone' };
    lightningAccount(directory);
    const row = adminRow(DEFAULT_E2E_LIGHTNING_CLUB_ID);
    const fetchMock = lightningFetch(null, { [DEFAULT_E2E_LIGHTNING_CLUB_ID]: [row] });
    await expect(
      prepareProductionE2ELightningMembership({ environment: env, fetchImpl: fetchMock })
    ).resolves.toEqual(row);
    const urls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(urls[0]).toContain(`club_id=eq.${DEFAULT_E2E_LIGHTNING_CLUB_ID}`);
    expect(urls.some((url) => url.includes('not-standalone'))).toBe(false);
    // A standalone club owns its games: no second membership is read or made.
    expect(urls.filter((url) => url.includes('/club_members?'))).toHaveLength(1);
  });

  it('also holds the reserved admin membership on the union that owns the games (#7884)', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-lightning-union-'));
    const env = environment(directory);
    lightningAccount(directory);
    const fetchMock = lightningFetch(LIGHTNING_UNION, {
      [DEFAULT_E2E_LIGHTNING_CLUB_ID]: [adminRow(DEFAULT_E2E_LIGHTNING_CLUB_ID)],
      [LIGHTNING_UNION]: [adminRow(LIGHTNING_UNION)],
    });
    await expect(
      prepareProductionE2ELightningMembership({ environment: env, fetchImpl: fetchMock })
    ).resolves.toEqual(adminRow(DEFAULT_E2E_LIGHTNING_CLUB_ID));
    const memberships = fetchMock.mock.calls
      .map(([input]) => String(input))
      .filter((url) => url.includes('/club_members?'));
    expect(memberships).toHaveLength(2);
    expect(memberships[1]).toContain(`club_id=eq.${LIGHTNING_UNION}`);
  });

  it.each([{ chip_balance: 1 }, { role: 'player' }, { status: 'inactive' }, { user_id: 'other' }])(
    'never reuses a Lightning membership outside the exact zero-balance reserved admin shape: %j',
    async (difference) => {
      const directory = mkdtempSync(join(tmpdir(), 'production-e2e-lightning-refused-'));
      const env = environment(directory);
      lightningAccount(directory);
      const row = { ...adminRow(DEFAULT_E2E_LIGHTNING_CLUB_ID), ...difference };
      const fetchMock = lightningFetch(LIGHTNING_UNION, { [DEFAULT_E2E_LIGHTNING_CLUB_ID]: [row] });
      await expect(
        prepareProductionE2ELightningMembership({ environment: env, fetchImpl: fetchMock })
      ).rejects.toThrow('Refusing to change an existing');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );

  it.each([{ chip_balance: 1 }, { role: 'player' }, { status: 'inactive' }])(
    'never reuses a union-owner membership outside the reserved admin shape: %j',
    async (difference) => {
      const directory = mkdtempSync(join(tmpdir(), 'production-e2e-lightning-union-refused-'));
      const env = environment(directory);
      lightningAccount(directory);
      const fetchMock = lightningFetch(LIGHTNING_UNION, {
        [DEFAULT_E2E_LIGHTNING_CLUB_ID]: [adminRow(DEFAULT_E2E_LIGHTNING_CLUB_ID)],
        [LIGHTNING_UNION]: [{ ...adminRow(LIGHTNING_UNION), ...difference }],
      });
      await expect(
        prepareProductionE2ELightningMembership({ environment: env, fetchImpl: fetchMock })
      ).rejects.toThrow('Refusing to change an existing');
    }
  );

  it('refuses a malformed union owner instead of guessing', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-lightning-malformed-'));
    const env = environment(directory);
    lightningAccount(directory);
    const fetchMock = lightningFetch('not-a-club', {
      [DEFAULT_E2E_LIGHTNING_CLUB_ID]: [adminRow(DEFAULT_E2E_LIGHTNING_CLUB_ID)],
    });
    await expect(
      prepareProductionE2ELightningMembership({ environment: env, fetchImpl: fetchMock })
    ).rejects.toThrow('union owner is malformed');
  });

  it.each([
    [{ code: '57014', message: 'canceling statement due to statement timeout' }, true],
    [{ code: 'P0001', message: 'guard refused' }, false],
  ])('retries a timed-out membership promotion, never a refusal: %j', async (failure, retried) => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-promotion-retry-'));
    const env = { ...environment(directory), E2E_CLUB_ID: DEFAULT_E2E_LIGHTNING_CLUB_ID };
    writeFileSync(
      join(directory, 'club-arena-production-e2e-account.json'),
      JSON.stringify({
        id: USER_ID,
        email: 'ca-customization-cert-postdeploy-promotion@example.invalid',
        password: 'unused',
      })
    );
    const pending = {
      club_id: DEFAULT_E2E_LIGHTNING_CLUB_ID,
      user_id: USER_ID,
      role: 'player',
      status: 'pending',
      chip_balance: 0,
    };
    const admin = { ...pending, role: 'admin', status: 'active' };
    let reads = 0;
    let patches = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/v1/token')) return Response.json({ access_token: 'token' });
      if (url.includes('/rpc/fn_join_club')) return Response.json({ ok: true });
      if (init?.method === 'PATCH') {
        patches += 1;
        return patches === 1 ? Response.json(failure, { status: 500 }) : Response.json([admin]);
      }
      reads += 1;
      return Response.json(reads === 1 ? [] : [pending]);
    });
    const run = prepareProductionE2EStaffMembership({
      environment: env,
      fetchImpl: fetchMock,
      wait: async () => {},
    });
    if (retried) {
      await expect(run).resolves.toEqual(admin);
      expect(patches).toBe(2);
    } else {
      await expect(run).rejects.toThrow('guard refused');
      expect(patches).toBe(1);
    }
  });

  it('refuses to overwrite an existing reserved membership', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-account-existing-staff-'));
    const env = environment(directory);
    writeFileSync(
      join(directory, 'club-arena-production-e2e-account.json'),
      JSON.stringify({
        id: USER_ID,
        email: 'ca-customization-cert-postdeploy-existing@example.invalid',
      })
    );
    const fetchMock = vi.fn().mockResolvedValue(Response.json([{ role: 'player' }]));

    await expect(
      prepareProductionE2EStaffMembership({ environment: env, fetchImpl: fetchMock })
    ).rejects.toThrow('Refusing to change an existing Club Arena membership');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refuses staff preparation for any non-certification identity without a request', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-account-real-staff-'));
    const env = environment(directory);
    writeFileSync(
      join(directory, 'club-arena-production-e2e-account.json'),
      JSON.stringify({ id: USER_ID, email: 'real-player@example.com', password: 'unused' })
    );
    const fetchMock = vi.fn();

    await expect(
      prepareProductionE2EStaffMembership({ environment: env, fetchImpl: fetchMock })
    ).rejects.toThrow('outside the reserved post-deploy namespace');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('retires only the reserved account own prefixed Create Club fixture and verifies absence', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-account-create-club-'));
    const env = environment(directory);
    const clubId = '11111111-1111-4111-8111-111111111111';
    writeFileSync(
      join(directory, 'club-arena-production-e2e-account.json'),
      JSON.stringify({
        id: USER_ID,
        email: 'ca-customization-cert-postdeploy-create@example.invalid',
      })
    );
    let clubReads = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/rest/v1/clubs?')) {
        clubReads += 1;
        return Response.json(
          clubReads === 1 ? [{ id: clubId, name: 'Crest Cert 123456789', owner_id: USER_ID }] : []
        );
      }
      if (url.includes('/rest/v1/rpc/fn_ca_retire_welcome_certification_club')) {
        return Response.json({ success: true, chips_retired: 100000 });
      }
      return new Response('unexpected request', { status: 500 });
    });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await expect(
      retireProductionCreateClubFixtures({ environment: env, fetchImpl: fetchMock })
    ).resolves.toBe(1);
    const retirement = fetchMock.mock.calls.find(([input]) =>
      String(input).includes('/rest/v1/rpc/fn_ca_retire_welcome_certification_club')
    );
    expect(JSON.parse(String(retirement?.[1]?.body))).toEqual({
      p_club_id: clubId,
      p_reason: 'ui-cert-cleanup',
    });
  });

  it('treats retirement as a no-op when provisioning never created a fixture record', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-account-no-create-club-'));
    const env = environment(directory);
    const fetchMock = vi.fn();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await expect(
      retireProductionCreateClubFixtures({ environment: env, fetchImpl: fetchMock })
    ).resolves.toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses to retire an owned club outside the exact certificate prefix', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-account-create-refusal-'));
    const env = environment(directory);
    writeFileSync(
      join(directory, 'club-arena-production-e2e-account.json'),
      JSON.stringify({
        id: USER_ID,
        email: 'ca-customization-cert-postdeploy-create-refusal@example.invalid',
      })
    );
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        Response.json([{ id: 'real-club', name: 'Real Player Club', owner_id: USER_ID }])
      );

    await expect(
      retireProductionCreateClubFixtures({ environment: env, fetchImpl: fetchMock })
    ).rejects.toThrow('Refusing to retire unrecognized club real-club');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('recovers only bounded post-deploy accounts older than the job timeout', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-account-stale-'));
    const env = environment(directory);
    const email = 'ca-customization-cert-postdeploy-orphan@example.invalid';
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/rest/v1/rpc/fn_ca_stale_certification_accounts')) {
        return Response.json([{ id: USER_ID, email, created_at: '2026-01-01T00:00:00.000Z' }]);
      }
      if (url.includes('/rest/v1/clubs?')) return Response.json([]);
      if (url.includes('/rest/v1/rpc/cleanup_reserved_certification_account')) {
        return Response.json({ success: true });
      }
      if (url.includes(`/auth/v1/admin/users/${USER_ID}`)) {
        return new Response(null, { status: 404 });
      }
      return new Response('unexpected request', { status: 500 });
    });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await expect(
      cleanupStaleProductionE2EAccounts({
        environment: env,
        fetchImpl: fetchMock,
        now: Date.parse('2026-09-05T00:00:00.000Z'),
      })
    ).resolves.toBe(1);
    const query = decodeURIComponent(String(fetchMock.mock.calls[0]?.[0]));
    expect(query).toMatch(/\/rpc\/fn_ca_stale_certification_accounts_after$/);
    const request = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(request[1]?.body))).toEqual({
      p_before: '2026-09-04T21:18:00.000Z',
      p_after_created_at: null,
      p_after_id: null,
    });
  });

  it('keeps the ordinary job ceiling and grants only explicit natural observations their extra time', () => {
    expect(workflowJobBudget(POST_DEPLOY_WORKFLOW, 'live-table-e2e')).toEqual({
      ordinary: 126,
      optIn: 148,
    });
  });

  it('cannot classify an account stale while any fixture-owning job may still run', () => {
    const longestOwningJobMinutes = Math.max(
      workflowJobTimeoutMinutes(POST_DEPLOY_WORKFLOW, 'production-e2e'),
      workflowJobTimeoutMinutes(POST_DEPLOY_WORKFLOW, 'live-table-e2e'),
      workflowJobTimeoutMinutes(CLUB_CREATE_WORKFLOW, 'certify')
    );
    expect(STALE_ACCOUNT_AGE_MS).toBeGreaterThanOrEqual((longestOwningJobMinutes + 10) * 60_000);
    const live = workflowJobTimeoutMinutes(POST_DEPLOY_WORKFLOW, 'live-table-e2e');
    expect(STALE_ACCOUNT_AGE_MS).toBeGreaterThanOrEqual((live + 14) * 60_000);
  });

  it('waits out the maintenance freeze instead of abandoning the fixture', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-account-freeze-'));
    const env = environment(directory);
    const record = {
      id: USER_ID,
      email: 'ca-customization-cert-postdeploy-freeze@example.invalid',
    };
    let sweepAttempts = 0;
    let freezeReads = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/rest/v1/rpc/cleanup_reserved_certification_account')) {
        sweepAttempts += 1;
        return Response.json(
          sweepAttempts === 1 ? { success: false, reason: 'platform_is_frozen' } : { success: true }
        );
      }
      if (url.includes('/rest/v1/engine_maintenance_break')) {
        // The break row sizes the wait: this freeze has five minutes left to run.
        return Response.json([
          {
            phase: 'counting_down',
            break_started_at: new Date(Date.now() - 60_000).toISOString(),
            break_ends_at: new Date(Date.now() + 300_000).toISOString(),
            enforce_freeze: true,
          },
        ]);
      }
      if (url.includes('/rest/v1/rpc/fn_platform_frozen')) {
        freezeReads += 1;
        return Response.json(freezeReads === 1);
      }
      if (url.includes(`/auth/v1/admin/users/${USER_ID}`)) {
        return new Response(null, { status: 404 });
      }
      return new Response('unexpected request', { status: 500 });
    });
    const wait = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await expect(
      cleanupProductionE2EAccount({ environment: env, fetchImpl: fetchMock, wait, record })
    ).resolves.toBe(true);
    expect(sweepAttempts).toBe(2);
    // The freeze's own end condition released it, not a tick count.
    expect(freezeReads).toBe(2);
    expect(wait).toHaveBeenCalledWith(PLATFORM_FREEZE_POLL_MS);
    expect(wait).not.toHaveBeenCalledWith(10_000);
  });

  it('asks the cleanup door again after a lock timeout instead of leaking the identity (run 38770284952)', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-account-lock-timeout-'));
    const env = environment(directory);
    const record = {
      id: USER_ID,
      email: 'ca-customization-cert-postdeploy-lock-timeout@example.invalid',
    };
    let sweepAttempts = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/rest/v1/rpc/cleanup_reserved_certification_account')) {
        sweepAttempts += 1;
        return sweepAttempts === 1
          ? Response.json(
              {
                code: '55P03',
                details: null,
                hint: null,
                message: 'canceling statement due to lock timeout',
              },
              { status: 500 }
            )
          : Response.json({ success: true, already_removed: false, user_id: USER_ID });
      }
      if (url.includes(`/auth/v1/admin/users/${USER_ID}`)) {
        return new Response(null, { status: 404 });
      }
      return new Response('unexpected request', { status: 500 });
    });
    const wait = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(
      cleanupProductionE2EAccount({ environment: env, fetchImpl: fetchMock, wait, record })
    ).resolves.toBe(true);
    expect(sweepAttempts).toBe(2);
    expect(wait).toHaveBeenCalledTimes(1);
  });

  it('never asks the cleanup door again after a guard refusal', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-account-guard-refusal-'));
    const env = environment(directory);
    const record = {
      id: USER_ID,
      email: 'ca-customization-cert-postdeploy-guard@example.invalid',
    };
    let sweepAttempts = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/rest/v1/rpc/cleanup_reserved_certification_account')) {
        sweepAttempts += 1;
        return Response.json(
          { code: '55000', message: 'CERTIFICATION_RETIREMENT_HAS_AUTHORITY_OR_CUSTODY' },
          { status: 500 }
        );
      }
      return new Response('unexpected request', { status: 500 });
    });
    const wait = vi.fn().mockResolvedValue(undefined);

    await expect(
      cleanupProductionE2EAccount({ environment: env, fetchImpl: fetchMock, wait, record })
    ).rejects.toThrow(/CERTIFICATION_RETIREMENT_HAS_AUTHORITY_OR_CUSTODY/);
    expect(sweepAttempts).toBe(1);
    expect(wait).not.toHaveBeenCalled();
  });

  it('waits out the raised form of the freeze refusal too (run 38148991448)', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-account-raised-freeze-'));
    const env = environment(directory);
    const record = {
      id: USER_ID,
      email: 'ca-customization-cert-postdeploy-raised@example.invalid',
    };
    let sweepAttempts = 0;
    let freezeReads = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/rest/v1/rpc/cleanup_reserved_certification_account')) {
        sweepAttempts += 1;
        return sweepAttempts === 1
          ? Response.json(
              {
                code: 'P0001',
                message:
                  'PLATFORM_FROZEN: the platform is on a scheduled maintenance break. DELETE on chip_transactions was refused; it will succeed when play resumes.',
              },
              { status: 400 }
            )
          : Response.json({ success: true });
      }
      if (url.includes('/rest/v1/engine_maintenance_break')) {
        return Response.json([
          {
            phase: 'counting_down',
            break_started_at: new Date(Date.now() - 60_000).toISOString(),
            break_ends_at: new Date(Date.now() + 300_000).toISOString(),
            enforce_freeze: true,
          },
        ]);
      }
      if (url.includes('/rest/v1/rpc/fn_platform_frozen')) {
        freezeReads += 1;
        return Response.json(freezeReads === 1);
      }
      if (url.includes(`/auth/v1/admin/users/${USER_ID}`)) {
        return new Response(null, { status: 404 });
      }
      return new Response('unexpected request', { status: 500 });
    });
    const wait = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await expect(
      cleanupProductionE2EAccount({ environment: env, fetchImpl: fetchMock, wait, record })
    ).resolves.toBe(true);
    expect(sweepAttempts).toBe(2);
    expect(freezeReads).toBe(2);
  });

  it('refuses honestly when the freeze outlives the budget the break row gave it', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-account-frozen-'));
    const env = environment(directory);
    const record = {
      id: USER_ID,
      email: 'ca-customization-cert-postdeploy-stuck@example.invalid',
    };
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/rest/v1/rpc/cleanup_reserved_certification_account')) {
        return Response.json({ success: false, reason: 'platform_is_frozen' });
      }
      if (url.includes('/rest/v1/engine_maintenance_break')) {
        return Response.json([{ phase: 'counting_down', break_ends_at: null }]);
      }
      if (url.includes('/rest/v1/rpc/fn_platform_frozen')) return Response.json(true);
      return new Response('unexpected request', { status: 500 });
    });
    const wait = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await expect(
      cleanupProductionE2EAccount({ environment: env, fetchImpl: fetchMock, wait, record })
    ).rejects.toThrow(/platform_is_frozen; the platform freeze was still enforced/);
  });

  it('uses the locked reserved cleanup with current trigger and rate-limit ordering', () => {
    expect(CLEANUP_MIGRATION).toContain(
      "v_email NOT LIKE 'ca-customization-cert-%@example.invalid'"
    );
    expect(CLEANUP_MIGRATION).toContain("'app.game_management_retention', 'on', true");
    expect(CLEANUP_MIGRATION).toContain('DELETE FROM public.rate_limits WHERE user_id = p_user_id');
    expect(CLEANUP_MIGRATION.indexOf('DELETE FROM public.user_daily_challenges')).toBeLessThan(
      CLEANUP_MIGRATION.indexOf('DELETE FROM public.users')
    );
    expect(CLEANUP_MIGRATION.indexOf('DELETE FROM public.club_members')).toBeLessThan(
      CLEANUP_MIGRATION.indexOf('DELETE FROM public.users')
    );
    expect(CLEANUP_MIGRATION).toContain(
      'REVOKE ALL ON FUNCTION public.cleanup_reserved_certification_account(uuid)'
    );
    expect(CLEANUP_MIGRATION).toContain(
      'GRANT EXECUTE ON FUNCTION public.cleanup_reserved_certification_account(uuid) TO service_role'
    );
  });
});

describe('certification-club retirement transport contract', () => {
  afterEach(() => vi.restoreAllMocks());

  const configuration = {
    supabaseUrl: 'https://certification.supabase.invalid',
    serviceRoleKey: 'sb_secret_certification',
  };
  const clubId = '11111111-1111-4111-8111-111111111111';
  const reason = 'ui-cert-cleanup';

  it('waits out a raised freeze refusal, then retires the fixture club (run 38161401967)', async () => {
    const frozen = Object.assign(
      new Error(
        'PLATFORM_FROZEN: the platform is on a scheduled maintenance break. DELETE on chip_transactions was refused; it will succeed when play resumes.'
      ),
      { code: 'P0001' }
    );
    const result = { success: true, chips_retired: 100000 };
    let doorCalls = 0;
    const query = vi.fn(async (sql: string) => {
      if (sql.startsWith('SELECT public.fn_ca_retire_welcome_certification_club')) {
        doorCalls += 1;
        if (doorCalls === 1) throw frozen;
        return { rows: [{ result }] };
      }
      return { rows: [] };
    });
    const client = {
      connect: vi.fn().mockResolvedValue(undefined),
      query,
      end: vi.fn().mockResolvedValue(undefined),
    };
    let freezeReads = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/rest/v1/engine_maintenance_break')) {
        return Response.json([
          {
            phase: 'counting_down',
            break_started_at: new Date(Date.now() - 60_000).toISOString(),
            break_ends_at: new Date(Date.now() + 300_000).toISOString(),
            enforce_freeze: true,
          },
        ]);
      }
      if (url.includes('/rest/v1/rpc/fn_platform_frozen')) {
        freezeReads += 1;
        return Response.json(freezeReads === 1);
      }
      return new Response('unexpected request', { status: 500 });
    });
    const wait = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await expect(
      retireCertificationClubWithRetry({
        configuration,
        clubId,
        reason,
        environment: { DATABASE_URL: 'postgresql://certification.invalid/club_arena' },
        databaseClientFactory: vi.fn().mockResolvedValue(client),
        fetchImpl: fetchMock,
        wait,
      })
    ).resolves.toEqual(result);
    expect(doorCalls).toBe(2);
    expect(freezeReads).toBe(2);
    expect(wait).toHaveBeenCalledWith(PLATFORM_FREEZE_POLL_MS);
    // The refused attempt rolled back; only the second one committed.
    expect(query.mock.calls.filter(([sql]) => sql === 'ROLLBACK')).toHaveLength(1);
    expect(query.mock.calls.filter(([sql]) => sql === 'COMMIT')).toHaveLength(1);
  });

  it('never waits on a refusal that is not the freeze', async () => {
    const failure = Object.assign(new Error('WELCOME_CERTIFICATION_FIXTURE_IS_PROTECTED'), {
      code: '55000',
    });
    const query = vi.fn(async (sql: string) => {
      if (sql.startsWith('SELECT')) throw failure;
      return { rows: [] };
    });
    const client = {
      connect: vi.fn().mockResolvedValue(undefined),
      query,
      end: vi.fn().mockResolvedValue(undefined),
    };
    const fetchMock = vi.fn();
    const wait = vi.fn().mockResolvedValue(undefined);

    await expect(
      retireCertificationClubWithRetry({
        configuration,
        clubId,
        reason,
        environment: { DATABASE_URL: 'postgresql://certification.invalid/club_arena' },
        databaseClientFactory: vi.fn().mockResolvedValue(client),
        fetchImpl: fetchMock,
        wait,
      })
    ).rejects.toBe(failure);
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('fn_platform_frozen'),
      expect.anything()
    );
  });

  it('uses one direct transaction with separate local settings before the retirement SELECT', async () => {
    const result = { success: true, chips_retired: 100000 };
    const query = vi.fn(async (sql: string) =>
      sql.startsWith('SELECT') ? { rows: [{ result }] } : { rows: [] }
    );
    const client = {
      connect: vi.fn().mockResolvedValue(undefined),
      query,
      end: vi.fn().mockResolvedValue(undefined),
    };
    const databaseClientFactory = vi.fn().mockResolvedValue(client);
    const fetchMock = vi.fn();

    await expect(
      retireCertificationClubWithRetry({
        configuration,
        clubId,
        reason,
        environment: { DATABASE_URL: 'postgresql://certification.invalid/club_arena' },
        databaseClientFactory,
        fetchImpl: fetchMock,
      })
    ).resolves.toEqual(result);

    expect(databaseClientFactory).toHaveBeenCalledTimes(1);
    expect(databaseClientFactory).toHaveBeenCalledWith(
      'postgresql://certification.invalid/club_arena'
    );
    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(query.mock.calls).toEqual([
      ['BEGIN'],
      ["SET LOCAL statement_timeout = '120s'"],
      ["SET LOCAL lock_timeout = '15s'"],
      ["SET LOCAL request.jwt.claim.role = 'service_role'"],
      ["SET LOCAL app.club_retirement_maintenance = 'on'"],
      [
        'SELECT public.fn_ca_retire_welcome_certification_club($1::uuid,$2::text) AS result',
        [clubId, reason],
      ],
      ['COMMIT'],
    ]);
    expect(client.end).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rolls back and closes the direct client when the retirement SELECT fails', async () => {
    const failure = Object.assign(new Error('retirement guard refused'), { code: '55000' });
    const query = vi.fn(async (sql: string) => {
      if (sql.startsWith('SELECT')) throw failure;
      return { rows: [] };
    });
    const client = {
      connect: vi.fn().mockResolvedValue(undefined),
      query,
      end: vi.fn().mockResolvedValue(undefined),
    };

    await expect(
      retireCertificationClubWithRetry({
        configuration,
        clubId,
        reason,
        environment: { DATABASE_URL: 'postgresql://certification.invalid/club_arena' },
        databaseClientFactory: vi.fn().mockResolvedValue(client),
        fetchImpl: vi.fn(),
      })
    ).rejects.toBe(failure);

    expect(query.mock.calls).toEqual([
      ['BEGIN'],
      ["SET LOCAL statement_timeout = '120s'"],
      ["SET LOCAL lock_timeout = '15s'"],
      ["SET LOCAL request.jwt.claim.role = 'service_role'"],
      ["SET LOCAL app.club_retirement_maintenance = 'on'"],
      [
        'SELECT public.fn_ca_retire_welcome_certification_club($1::uuid,$2::text) AS result',
        [clubId, reason],
      ],
      ['ROLLBACK'],
    ]);
    expect(client.end).toHaveBeenCalledTimes(1);
  });

  it('closes an empty leased opening table through the owner door, then retries the cleanup door once', async () => {
    const result = { success: true, chips_retired: 100000 };
    const tableId = '22222222-2222-4222-8222-222222222222';
    const ownerId = '33333333-3333-4333-8333-333333333333';
    const activity = Object.assign(new Error('WELCOME_CERTIFICATION_FIXTURE_HAS_ACTIVITY'), {
      code: '55000',
    });
    let doorCalls = 0;
    let leaseReads = 0;
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('fn_ca_retire_welcome_certification_club')) {
        doorCalls += 1;
        if (doorCalls === 1) throw activity;
        return { rows: [{ result }] };
      }
      if (sql.includes('FROM public.engine_table_leases')) {
        leaseReads += 1;
        return { rows: leaseReads === 1 ? [{ table_id: tableId, status: 'waiting' }] : [] };
      }
      if (sql.includes('SELECT owner_id::text')) return { rows: [{ owner_id: ownerId }] };
      if (sql.includes('fn_close_managed_game')) return { rows: [{ result: { ok: true } }] };
      return { rows: [] };
    });
    const client = {
      connect: vi.fn().mockResolvedValue(undefined),
      query,
      end: vi.fn().mockResolvedValue(undefined),
    };

    await expect(
      retireCertificationClubWithRetry({
        configuration,
        clubId,
        reason,
        environment: { DATABASE_URL: 'postgresql://certification.invalid/club_arena' },
        databaseClientFactory: vi.fn().mockResolvedValue(client),
        fetchImpl: vi.fn(),
        wait: vi.fn().mockResolvedValue(undefined),
      })
    ).resolves.toEqual(result);

    const statements = query.mock.calls.map(([sql]) => String(sql));
    const firstDoor = statements.findIndex((sql) =>
      sql.includes('fn_ca_retire_welcome_certification_club')
    );
    const rollback = statements.indexOf('ROLLBACK', firstDoor);
    const close = statements.findIndex((sql) => sql.includes('fn_close_managed_game'));
    const claims = statements.findIndex((sql) => sql.includes("set_config('request.jwt.claims'"));
    const secondDoor = statements.findIndex(
      (sql, index) => index > close && sql.includes('fn_ca_retire_welcome_certification_club')
    );
    expect(firstDoor).toBeGreaterThan(-1);
    expect(rollback).toBeGreaterThan(firstDoor);
    expect(claims).toBeGreaterThan(rollback);
    expect(close).toBeGreaterThan(claims);
    expect(secondDoor).toBeGreaterThan(close);
    expect(
      query.mock.calls.find(([sql]) => String(sql).includes('fn_close_managed_game'))?.[1]
    ).toEqual([tableId]);
    expect(
      query.mock.calls.find(([sql]) => String(sql).includes("set_config('request.jwt.claims'"))?.[1]
    ).toEqual([JSON.stringify({ sub: ownerId, role: 'authenticated' }), ownerId]);
    expect(doorCalls).toBe(2);
    expect(client.end).toHaveBeenCalledTimes(1);
  });

  it('keeps the PostgREST retirement path when DATABASE_URL is absent', async () => {
    const result = { success: true, already_gone: true };
    const fetchMock = vi.fn().mockResolvedValue(Response.json(result));
    const databaseClientFactory = vi.fn();

    await expect(
      retireCertificationClubWithRetry({
        configuration,
        clubId,
        reason,
        environment: {},
        databaseClientFactory,
        fetchImpl: fetchMock,
      })
    ).resolves.toEqual(result);

    expect(databaseClientFactory).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://certification.supabase.invalid/rest/v1/rpc/fn_ca_retire_welcome_certification_club',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ p_club_id: clubId, p_reason: reason }),
      })
    );
  });

  it('retries only after proving the package schedule has a fresh unmaterialized claim', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-03T06:00:00.000Z'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const result = { success: true, chips_retired: 100000 };
    const refusal = Object.assign(new Error('WELCOME_CERTIFICATION_TOURNAMENT_LINEAGE_REFUSED'), {
      code: '55000',
    });
    const client = (failure?: Error) => ({
      connect: vi.fn().mockResolvedValue(undefined),
      query: vi.fn(async (sql: string) => {
        if (sql.includes('fn_ca_retire_welcome_certification_club')) {
          if (failure) throw failure;
          return { rows: [{ result }] };
        }
        return { rows: [] };
      }),
      end: vi.fn().mockResolvedValue(undefined),
    });
    const firstClient = client(refusal);
    const secondClient = client();
    const databaseClientFactory = vi
      .fn()
      .mockResolvedValueOnce(firstClient)
      .mockResolvedValueOnce(secondClient);
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/club_welcome_package_items?')) {
        expect(init?.method).toBeUndefined();
        expect(init?.body).toBeUndefined();
        return Response.json([{ entity_id: 'schedule-1' }]);
      }
      if (url.includes('/tournament_schedule_spawns?')) {
        expect(init?.method).toBeUndefined();
        expect(init?.body).toBeUndefined();
        return Response.json([{ id: 1, created_at: '2026-10-03T05:59:00.000Z' }]);
      }
      return new Response('unexpected request', { status: 500 });
    });
    const wait = vi.fn().mockResolvedValue(undefined);

    await expect(
      retireCertificationClubWithRetry({
        configuration,
        clubId,
        reason,
        environment: { DATABASE_URL: 'postgresql://certification.invalid/club_arena' },
        databaseClientFactory,
        fetchImpl: fetchMock,
        wait,
      })
    ).resolves.toEqual(result);

    expect(databaseClientFactory).toHaveBeenCalledTimes(2);
    expect(firstClient.end).toHaveBeenCalledTimes(1);
    expect(secondClient.end).toHaveBeenCalledTimes(1);
    expect(wait.mock.calls).toEqual([[2_000]]);
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes(
          'retired_at=is.null&entity_kind=eq.tournament_schedule&select=entity_id'
        )
      )
    ).toBe(true);
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes(
          'schedule_id=in.(schedule-1)&tournament_id=is.null&select=id,created_at'
        )
      )
    ).toBe(true);
  });

  it.each([
    ['55000', 'SOME_OTHER_55000'],
    ['23514', 'WELCOME_CERTIFICATION_TOURNAMENT_LINEAGE_REFUSED'],
  ])(
    'does not retry a retirement refusal unless both code and message match (%s)',
    async (code, message) => {
      const failure = Object.assign(new Error(message), { code });
      const query = vi.fn(async (sql: string) => {
        if (sql.startsWith('SELECT')) throw failure;
        return { rows: [] };
      });
      const client = {
        connect: vi.fn().mockResolvedValue(undefined),
        query,
        end: vi.fn().mockResolvedValue(undefined),
      };
      const databaseClientFactory = vi.fn().mockResolvedValue(client);
      const fetchMock = vi.fn();
      const wait = vi.fn();

      await expect(
        retireCertificationClubWithRetry({
          configuration,
          clubId,
          reason,
          environment: { DATABASE_URL: 'postgresql://certification.invalid/club_arena' },
          databaseClientFactory,
          fetchImpl: fetchMock,
          wait,
        })
      ).rejects.toBe(failure);

      expect(databaseClientFactory).toHaveBeenCalledTimes(1);
      expect(wait).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it('diagnoses a direct PostgreSQL lineage refusal without retrying when no fresh claim exists', async () => {
    const failure = Object.assign(new Error('WELCOME_CERTIFICATION_TOURNAMENT_LINEAGE_REFUSED'), {
      code: '55000',
    });
    const query = vi.fn(async (sql: string) => {
      if (sql.startsWith('SELECT')) throw failure;
      return { rows: [] };
    });
    const client = {
      connect: vi.fn().mockResolvedValue(undefined),
      query,
      end: vi.fn().mockResolvedValue(undefined),
    };
    const databaseClientFactory = vi.fn().mockResolvedValue(client);
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (
        url.includes('/club_welcome_package_items?') &&
        url.includes('entity_kind=eq.tournament_schedule')
      ) {
        return Response.json([{ entity_id: 'schedule-1' }]);
      }
      if (url.includes('/tournament_schedule_spawns?') && url.includes('tournament_id=is.null')) {
        return Response.json([]);
      }
      return Response.json([]);
    });
    const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const wait = vi.fn();

    await expect(
      retireCertificationClubWithRetry({
        configuration,
        clubId,
        reason,
        environment: { DATABASE_URL: 'postgresql://certification.invalid/club_arena' },
        databaseClientFactory,
        fetchImpl: fetchMock,
        wait,
      })
    ).rejects.toBe(failure);

    expect(databaseClientFactory).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
    expect(diagnostic).toHaveBeenCalledWith(
      expect.stringContaining('reserved fixture graph diagnostic')
    );
  });

  it('retries a lineage refusal while the fixture is still inside its seeding window, even with every spawn materialized (run 37791369175)', async () => {
    const createdAt = Date.parse('2026-10-08T14:20:38.660Z');
    vi.spyOn(Date, 'now').mockReturnValue(createdAt + 13_000);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const result = { success: true, chips_retired: 100000 };
    const refusal = Object.assign(new Error('WELCOME_CERTIFICATION_TOURNAMENT_LINEAGE_REFUSED'), {
      code: '55000',
    });
    const client = (failure?: Error) => ({
      connect: vi.fn().mockResolvedValue(undefined),
      query: vi.fn(async (sql: string) => {
        if (sql.includes('fn_ca_retire_welcome_certification_club')) {
          if (failure) throw failure;
          return { rows: [{ result }] };
        }
        return { rows: [] };
      }),
      end: vi.fn().mockResolvedValue(undefined),
    });
    const databaseClientFactory = vi
      .fn()
      .mockResolvedValueOnce(client(refusal))
      .mockResolvedValueOnce(client());
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/club_welcome_package_items?')) {
        return Response.json([{ entity_id: 'schedule-1' }]);
      }
      if (url.includes('/tournament_schedule_spawns?')) return Response.json([]);
      if (url.includes('/rest/v1/clubs?') && url.includes('select=created_at')) {
        return Response.json([{ created_at: new Date(createdAt).toISOString() }]);
      }
      return new Response('unexpected request', { status: 500 });
    });
    const wait = vi.fn().mockResolvedValue(undefined);

    await expect(
      retireCertificationClubWithRetry({
        configuration,
        clubId,
        reason,
        environment: { DATABASE_URL: 'postgresql://certification.invalid/club_arena' },
        databaseClientFactory,
        fetchImpl: fetchMock,
        wait,
      })
    ).resolves.toEqual(result);
    expect(databaseClientFactory).toHaveBeenCalledTimes(2);
    expect(wait.mock.calls).toEqual([[2_000]]);
  });

  it('takes a lineage refusal as final once the fixture is past its seeding window', async () => {
    const createdAt = Date.parse('2026-10-08T14:20:38.660Z');
    vi.spyOn(Date, 'now').mockReturnValue(createdAt + 11 * 60_000);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const refusal = Object.assign(new Error('WELCOME_CERTIFICATION_TOURNAMENT_LINEAGE_REFUSED'), {
      code: '55000',
    });
    const databaseClientFactory = vi.fn().mockResolvedValue({
      connect: vi.fn().mockResolvedValue(undefined),
      query: vi.fn(async (sql: string) => {
        if (sql.includes('fn_ca_retire_welcome_certification_club')) throw refusal;
        return { rows: [] };
      }),
      end: vi.fn().mockResolvedValue(undefined),
    });
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/rest/v1/clubs?') && url.includes('select=created_at')) {
        return Response.json([{ created_at: new Date(createdAt).toISOString() }]);
      }
      return Response.json([]);
    });
    const wait = vi.fn();
    await expect(
      retireCertificationClubWithRetry({
        configuration,
        clubId,
        reason,
        environment: { DATABASE_URL: 'postgresql://certification.invalid/club_arena' },
        databaseClientFactory,
        fetchImpl: fetchMock,
        wait,
      })
    ).rejects.toBe(refusal);
    expect(wait).not.toHaveBeenCalled();
  });
});

describe('a certification fixture that leaked must not wedge the next certificate (2026-09-28)', () => {
  afterEach(() => vi.restoreAllMocks());

  const STALE_EMAIL = 'ca-customization-cert-postdeploy-direct-stale@example.invalid';
  const STALE = { id: USER_ID, email: STALE_EMAIL, created_at: '2026-01-01T00:00:00.000Z' };
  const NOW = Date.parse('2026-09-05T00:00:00.000Z');
  const STATEMENT_TIMEOUT = {
    code: '57014',
    message: 'canceling statement due to statement timeout',
  };
  // The real refusal: PostgREST answers 500 for the guard's RAISE (SQLSTATE 55000).
  const HAS_CUSTODY = {
    code: '55000',
    message: 'CERTIFICATION_RETIREMENT_HAS_AUTHORITY_OR_CUSTODY',
  };

  /**
   * A model of production: the stale sweep refuses while the identity still
   * owns a club, the retire door retires a club (or replays as already_gone),
   * and every request is recorded in order.
   */
  function world(
    clubs: Array<{ id: string; name: string }>,
    retireBehaviour: (call: number, clubId: string) => Response = () =>
      Response.json({ success: true, chips_retired: 100000 })
  ) {
    const owned = new Map(clubs.map((club) => [club.id, club]));
    const calls: string[] = [];
    const retireBodies: unknown[] = [];
    let retireCalls = 0;
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/rpc/fn_ca_stale_certification_accounts')) {
        calls.push('stale-inventory');
        return Response.json([STALE]);
      }
      if (url.includes('/rest/v1/clubs?')) {
        calls.push('clubs-read');
        return Response.json([...owned.values()].map((club) => ({ ...club, owner_id: USER_ID })));
      }
      if (url.includes('/rpc/fn_ca_retire_welcome_certification_club')) {
        calls.push('retire');
        const body = JSON.parse(String(init?.body));
        retireBodies.push(body);
        retireCalls += 1;
        const response = retireBehaviour(retireCalls, body.p_club_id);
        if (response.ok) {
          const parsed = await response.clone().json();
          if (parsed?.success === true) owned.delete(body.p_club_id);
        }
        return response;
      }
      if (url.includes('/rpc/cleanup_reserved_certification_account')) {
        calls.push('account-sweep');
        return owned.size
          ? Response.json(HAS_CUSTODY, { status: 500 })
          : Response.json({ success: true });
      }
      if (url.includes(`/auth/v1/admin/users/${USER_ID}`))
        return new Response(null, { status: 404 });
      return new Response('unexpected request ' + url, { status: 500 });
    });
    return { fetchImpl, calls, retireBodies, retireCallCount: () => retireCalls };
  }

  function stale(fetchImpl: unknown, wait = vi.fn().mockResolvedValue(undefined)) {
    return {
      wait,
      run: () =>
        cleanupStaleProductionE2EAccounts({
          environment: environment(mkdtempSync(join(tmpdir(), 'production-e2e-leaked-'))),
          fetchImpl: fetchImpl as typeof fetch,
          now: NOW,
          wait,
        }),
    };
  }

  it.each(['Crest Cert 1790000000000-abc', 'Preset Crest Cert 1790000000000'])(
    'recovers a stale identity that still owns the certification club %s, retiring it before the sweep',
    async (name) => {
      const model = world([{ id: '11111111-1111-4111-8111-111111111111', name }]);
      vi.spyOn(console, 'log').mockImplementation(() => undefined);

      await expect(stale(model.fetchImpl).run()).resolves.toBe(1);

      expect(model.calls).toEqual([
        'stale-inventory',
        'clubs-read',
        'retire',
        'clubs-read',
        // provenPlayerOfRetiredFixtureHistory reads ownership before the door
        // (2026-11-26); an owner is no player of record, so the door decides.
        'clubs-read',
        'account-sweep',
      ]);
      expect(model.retireBodies).toEqual([
        { p_club_id: '11111111-1111-4111-8111-111111111111', p_reason: 'stale-cert-recovery' },
      ]);
    }
  );

  it('recovers both fixture clubs of a run that died between creating and retiring them', async () => {
    const model = world([
      { id: '11111111-1111-4111-8111-111111111111', name: 'Crest Cert 1790000000000-abc' },
      { id: '22222222-2222-4222-8222-222222222222', name: 'Preset Crest Cert 1790000000000' },
    ]);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await expect(stale(model.fetchImpl).run()).resolves.toBe(1);
    expect(model.retireCallCount()).toBe(2);
    expect(model.calls.at(-1)).toBe('account-sweep');
  });

  it('still refuses a stale identity that owns a club outside the fixture prefixes, and retires nothing', async () => {
    const model = world([
      { id: '11111111-1111-4111-8111-111111111111', name: 'Crest Cert 1790000000000-abc' },
      { id: '33333333-3333-4333-8333-333333333333', name: 'Real Player Club' },
    ]);

    await expect(stale(model.fetchImpl).run()).rejects.toThrow(
      'Refusing to retire unrecognized club 33333333-3333-4333-8333-333333333333'
    );

    // Neither the recognized club nor the identity was touched: the whole batch
    // is validated before the first retirement, and the sweep never ran.
    expect(model.calls).toEqual(['stale-inventory', 'clubs-read']);
    expect(model.retireCallCount()).toBe(0);
  });

  it('refuses a name that merely contains the prefix', async () => {
    const model = world([
      { id: '44444444-4444-4444-8444-444444444444', name: 'My Crest Cert Club' },
    ]);
    await expect(stale(model.fetchImpl).run()).rejects.toThrow('unrecognized club');
    expect(model.retireCallCount()).toBe(0);
  });

  it('retries a statement timeout with backoff and then succeeds', async () => {
    const model = world(
      [{ id: '11111111-1111-4111-8111-111111111111', name: 'Crest Cert 1790000000000-abc' }],
      (call) =>
        call <= 2
          ? Response.json(STATEMENT_TIMEOUT, { status: 500 })
          : Response.json({ success: true, chips_retired: 100000 })
    );
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const run = stale(model.fetchImpl);

    await expect(run.run()).resolves.toBe(1);

    expect(model.retireCallCount()).toBe(3);
    expect(run.wait.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([2_000, 4_000]);
    expect(model.calls.at(-1)).toBe('account-sweep');
  });

  it('gives up loudly after the bounded attempts, never passing on a database that keeps timing out', async () => {
    const model = world(
      [{ id: '11111111-1111-4111-8111-111111111111', name: 'Crest Cert 1790000000000-abc' }],
      () => Response.json(STATEMENT_TIMEOUT, { status: 500 })
    );
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(stale(model.fetchImpl).run()).rejects.toThrow(/statement timeout/);
    expect(model.retireCallCount()).toBe(5);
    expect(model.calls).not.toContain('account-sweep');
  });

  it('does not retry a definitive refusal from the door', async () => {
    const model = world(
      [{ id: '11111111-1111-4111-8111-111111111111', name: 'Crest Cert 1790000000000-abc' }],
      () => Response.json({ success: false, error: 'this club has played: it is not a fixture' })
    );
    const run = stale(model.fetchImpl);

    await expect(run.run()).rejects.toThrow('retirement was refused: this club has played');
    expect(model.retireCallCount()).toBe(1);
    expect(run.wait).not.toHaveBeenCalled();
    expect(model.calls).not.toContain('account-sweep');
  });

  it('does not retry a guard that speaks through an HTTP 500 with an application SQLSTATE', async () => {
    const model = world(
      [{ id: '11111111-1111-4111-8111-111111111111', name: 'Crest Cert 1790000000000-abc' }],
      () => Response.json(HAS_CUSTODY, { status: 500 })
    );
    const run = stale(model.fetchImpl);

    await expect(run.run()).rejects.toThrow(/55000/);
    expect(model.retireCallCount()).toBe(1);
    expect(run.wait).not.toHaveBeenCalled();
  });

  it.each([
    'WELCOME_CERTIFICATION_HAS_NONPACKAGE_GAMES',
    'WELCOME_CERTIFICATION_TOURNAMENT_LINEAGE_REFUSED',
  ])('prints only the reserved fixture graph when %s refuses cleanup', async (message) => {
    const clubId = '11111111-1111-4111-8111-111111111111';
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-graph-diagnostic-'));
    const env = environment(directory);
    writeFileSync(
      join(directory, 'club-arena-production-e2e-account.json'),
      JSON.stringify({ id: USER_ID, email: STALE_EMAIL })
    );
    const errorBody = {
      code: '55000',
      message,
    };
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/rest/v1/clubs?')) {
        return Response.json([
          { id: clubId, name: 'Crest Cert 1790000000000-abc', owner_id: USER_ID },
        ]);
      }
      if (url.includes('/rpc/fn_ca_retire_welcome_certification_club')) {
        return Response.json(errorBody, { status: 500 });
      }
      if (url.includes('/club_welcome_package_items?')) {
        return Response.json([
          { slot_key: 'nlh6', entity_kind: 'cash_game', entity_id: 'cash-1' },
          {
            slot_key: 'daily',
            entity_kind: 'tournament_schedule',
            entity_id: 'schedule-1',
          },
        ]);
      }
      if (url.includes('/cash_games?')) return Response.json([{ id: 'cash-1' }]);
      if (url.includes('/tournament_schedules?')) return Response.json([{ id: 'schedule-1' }]);
      if (url.includes('/tables?club_id=')) {
        return Response.json([{ id: 'table-1', role: 'unexpected' }]);
      }
      if (url.includes('/tables?cluster_id=')) {
        return Response.json([{ id: 'table-foreign', club_id: 'foreign-club' }]);
      }
      if (url.includes('/tournaments?club_id=')) {
        return Response.json([{ id: 'tournament-club', schedule_id: null }]);
      }
      if (url.includes('/tournaments?schedule_id=')) {
        return Response.json([{ id: 'tournament-schedule', schedule_id: 'schedule-1' }]);
      }
      if (url.includes('/tournament_schedule_spawns?')) {
        return Response.json([
          { id: 1, schedule_id: 'schedule-1', tournament_id: 'tournament-foreign' },
        ]);
      }
      if (url.includes('/tournaments?id=')) {
        return Response.json([
          {
            id: 'tournament-foreign',
            club_id: 'foreign-club',
            schedule_id: 'foreign-schedule',
          },
        ]);
      }
      return new Response('unexpected request', { status: 500 });
    });
    const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(
      retireProductionCreateClubFixtures({ environment: env, fetchImpl: fetchMock })
    ).rejects.toThrow(new RegExp(message));

    expect(diagnostic).toHaveBeenCalledWith(
      expect.stringContaining('reserved fixture graph diagnostic')
    );
    expect(diagnostic).toHaveBeenCalledWith(expect.stringContaining('"role":"unexpected"'));
    expect(diagnostic).toHaveBeenCalledWith(expect.stringContaining('"id":"table-foreign"'));
    expect(diagnostic).toHaveBeenCalledWith(expect.stringContaining('"id":"tournament-club"'));
    expect(diagnostic).toHaveBeenCalledWith(
      expect.stringContaining('"id":"tournament-foreign","club_id":"foreign-club"')
    );
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        String(input).includes('/rpc/fn_ca_retire_welcome_certification_club')
      )
    ).toHaveLength(1);
  });

  it('treats a replayed retirement as success (the door answers already_gone)', async () => {
    const model = world(
      [{ id: '11111111-1111-4111-8111-111111111111', name: 'Crest Cert 1790000000000-abc' }],
      (call) =>
        call === 1
          ? Response.json(STATEMENT_TIMEOUT, { status: 500 })
          : Response.json({ success: true, already_gone: true })
    );
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(stale(model.fetchImpl).run()).resolves.toBe(1);
    expect(model.retireCallCount()).toBe(2);
  });

  it('retries a statement timeout in the per-run retirement too, keeping its own reason', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-run-retire-'));
    const env = environment(directory);
    writeFileSync(
      join(directory, 'club-arena-production-e2e-account.json'),
      JSON.stringify({ id: USER_ID, email: STALE_EMAIL })
    );
    const model = world(
      [{ id: '11111111-1111-4111-8111-111111111111', name: 'Crest Cert 1790000000000-abc' }],
      (call) =>
        call === 1
          ? Response.json(STATEMENT_TIMEOUT, { status: 500 })
          : Response.json({ success: true })
    );
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const wait = vi.fn().mockResolvedValue(undefined);

    await expect(
      retireProductionCreateClubFixtures({ environment: env, fetchImpl: model.fetchImpl, wait })
    ).resolves.toBe(1);
    expect(model.retireBodies).toEqual([
      { p_club_id: '11111111-1111-4111-8111-111111111111', p_reason: 'ui-cert-cleanup' },
      { p_club_id: '11111111-1111-4111-8111-111111111111', p_reason: 'ui-cert-cleanup' },
    ]);
  });

  it('refuses an explicit record outside the reserved namespace without a request', async () => {
    const fetchMock = vi.fn();
    await expect(
      retireProductionCreateClubFixtures({
        environment: environment(mkdtempSync(join(tmpdir(), 'production-e2e-outside-'))),
        fetchImpl: fetchMock,
        record: { id: USER_ID, email: 'real-player@example.com' },
      })
    ).rejects.toThrow('outside the reserved post-deploy namespace');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails when the owned-club readback is unreadable instead of reading it as empty', async () => {
    let reads = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/rest/v1/clubs?')) {
        reads += 1;
        return reads === 1
          ? Response.json([
              {
                id: '11111111-1111-4111-8111-111111111111',
                name: 'Crest Cert 1',
                owner_id: USER_ID,
              },
            ])
          : Response.json({ message: 'unreadable' });
      }
      return Response.json({ success: true });
    });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await expect(
      retireProductionCreateClubFixtures({
        environment: environment(mkdtempSync(join(tmpdir(), 'production-e2e-unreadable-'))),
        fetchImpl: fetchMock,
        record: { id: USER_ID, email: STALE_EMAIL },
      })
    ).rejects.toThrow('unreadable number of owned club fixture');
  });
});

describe('one refused stale identity no longer strands the others (2026-10-26)', () => {
  afterEach(() => vi.restoreAllMocks());

  const NOW = Date.parse('2026-10-26T14:00:00.000Z');
  const account = (n: number) => ({
    id: `00000000-0000-4000-8000-00000000010${n}`,
    email: `ca-customization-cert-postdeploy-179277923823${n}-stale@example.invalid`,
    created_at: `2026-10-2${n}T18:14:22.000Z`,
  });
  type Club = { id: string; name: string; owner_id: string; lifecycle_status: string };

  /**
   * Production as it stood on 2026-10-26: several stale identities, each
   * owning Crest Cert clubs. The retire door answers per club, the account
   * door refuses any identity that still owns a club, and every request is
   * recorded so the order of work can be read back.
   */
  function world(
    accounts: Array<ReturnType<typeof account>>,
    clubs: Club[],
    door: (clubId: string) => Response
  ) {
    const owned = new Map(clubs.map((club) => [club.id, club]));
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = decodeURIComponent(String(input));
      if (url.includes('/rpc/fn_ca_stale_certification_accounts')) return Response.json(accounts);
      if (url.includes('/rest/v1/clubs?')) {
        const owner = /owner_id=eq\.([0-9a-f-]+)/.exec(url)?.[1];
        return Response.json([...owned.values()].filter((club) => club.owner_id === owner));
      }
      if (url.includes('/rpc/fn_ca_retire_welcome_certification_club')) {
        const clubId = JSON.parse(String(init?.body)).p_club_id;
        calls.push(`retire ${clubId}`);
        const response = door(clubId);
        const parsed = await response.clone().json();
        if (response.ok && parsed?.success === true) owned.delete(clubId);
        return response;
      }
      if (url.includes('/rpc/cleanup_reserved_certification_account')) {
        const userId = JSON.parse(String(init?.body)).p_user_id;
        calls.push(`account ${userId}`);
        return [...owned.values()].some((club) => club.owner_id === userId)
          ? Response.json(
              { code: '55000', message: 'CERTIFICATION_RETIREMENT_HAS_AUTHORITY_OR_CUSTODY' },
              { status: 500 }
            )
          : Response.json({ success: true });
      }
      if (url.includes('/auth/v1/admin/users/')) return new Response(null, { status: 404 });
      return new Response('unexpected request ' + url, { status: 500 });
    });
    return { fetchImpl, calls, owned };
  }

  const run = (fetchImpl: unknown) =>
    cleanupStaleProductionE2EAccounts({
      environment: environment(mkdtempSync(join(tmpdir(), 'production-e2e-stranded-'))),
      fetchImpl: fetchImpl as typeof fetch,
      now: NOW,
      wait: vi.fn().mockResolvedValue(undefined),
    });

  const LOBBY = '11111111-1111-4111-8111-111111111111';
  const TEMPLATE_A = '22222222-2222-4222-8222-222222222222';
  const TEMPLATE_B = '33333333-3333-4333-8333-333333333333';
  const history = () =>
    Response.json({ success: false, error: RETIREMENT_REFUSAL_CLUB_HAS_HISTORY });
  const retired = () => Response.json({ success: true, chips_retired: 100000 });

  it('keeps a retired fixture that holds history as owned, names it, and still recovers the identities behind it', async () => {
    const [lobbyOwner, ownerA, ownerB] = [account(3), account(4), account(5)];
    const model = world(
      [lobbyOwner, ownerA, ownerB],
      [
        {
          id: LOBBY,
          name: 'Crest Cert Lobby 01a16659',
          owner_id: lobbyOwner.id,
          lifecycle_status: 'retired',
        },
        {
          id: TEMPLATE_A,
          name: 'Crest Cert Template 2793e75d',
          owner_id: ownerA.id,
          lifecycle_status: 'active',
        },
        {
          id: TEMPLATE_B,
          name: 'Crest Cert Template 095896f4',
          owner_id: ownerB.id,
          lifecycle_status: 'active',
        },
      ],
      (clubId) => (clubId === LOBBY ? history() : retired())
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await expect(run(model.fetchImpl)).resolves.toBe(2);

    // A retired fixture is finished: no door is asked about it (2026-11-08;
    // before, the history refusal of a door that had been asked read as
    // retained, and a retired fixture sent to another door was reported as
    // unrecovered).
    expect(model.calls).toEqual([
      `retire ${TEMPLATE_A}`,
      `account ${ownerA.id}`,
      `retire ${TEMPLATE_B}`,
      `account ${ownerB.id}`,
    ]);
    expect(model.calls).not.toContain(`retire ${LOBBY}`);
    // The identity that owns the retired history is never sent to the account door.
    expect(model.calls).not.toContain(`account ${lobbyOwner.id}`);
    expect([...model.owned.keys()]).toEqual([LOBBY]);
    expect(log.mock.calls.flat().join('\n')).toContain(
      `kept stale identity ${lobbyOwner.id} as the owner of record of retired fixture(s) ${LOBBY}`
    );
  });

  it('still fails the run for a club with history that has NOT left the live board', async () => {
    const owner = account(3);
    const model = world(
      [owner],
      [
        {
          id: LOBBY,
          name: 'Crest Cert Lobby 01a16659',
          owner_id: owner.id,
          lifecycle_status: 'active',
        },
      ],
      history
    );
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await expect(run(model.fetchImpl)).rejects.toThrow(
      `Certification club ${LOBBY} retirement was refused: ${RETIREMENT_REFUSAL_CLUB_HAS_HISTORY}`
    );
    expect(model.calls).toEqual([`retire ${LOBBY}`]);
  });

  it('tries every identity after one fails, then fails the run naming the failure', async () => {
    const [stuck, behind] = [account(3), account(4)];
    const model = world(
      [stuck, behind],
      [
        {
          id: LOBBY,
          name: 'Crest Cert Template aaaaaaaa',
          owner_id: stuck.id,
          lifecycle_status: 'active',
        },
        {
          id: TEMPLATE_A,
          name: 'Crest Cert Template 2793e75d',
          owner_id: behind.id,
          lifecycle_status: 'active',
        },
      ],
      (clubId) =>
        clubId === LOBBY
          ? Response.json({ success: false, error: 'some other refusal' })
          : retired()
    );
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const outcome = run(model.fetchImpl);
    await expect(outcome).rejects.toBeInstanceOf(AggregateError);
    await expect(outcome).rejects.toThrow(
      `Stale recovery left 1 of 2 stale account(s) unrecovered (1 recovered, 0 kept as owners of retired history): ` +
        `Certification club ${LOBBY} retirement was refused: some other refusal`
    );
    // The identity behind the refusal was still recovered in the same run.
    expect(model.calls).toEqual([
      `retire ${LOBBY}`,
      `retire ${TEMPLATE_A}`,
      `account ${behind.id}`,
    ]);
  });

  it('validates the whole inventory before touching any identity', async () => {
    const good = account(3);
    const model = world(
      [good, { ...account(4), email: 'someone@example.com' }],
      [
        {
          id: LOBBY,
          name: 'Crest Cert Template aaaaaaaa',
          owner_id: good.id,
          lifecycle_status: 'active',
        },
      ],
      retired
    );
    await expect(run(model.fetchImpl)).rejects.toThrow(
      'Refusing an invalid stale post-deploy account candidate.'
    );
    expect(model.calls).toEqual([]);
  });
});

/* 2026-10-31 (Phase 5): 429 PostDeploy / crest_cert identities and three
   'Crest Cert' clubs leaked. Stale recovery refused outright above 20 and ran
   only inside cert jobs. It now drains, bounded by time; the hourly
   cert-residue-sweep workflow runs it with the stale-club sweep. */
describe('stale certification residue drains', () => {
  afterEach(() => vi.restoreAllMocks());
  const NOW = Date.parse('2026-10-31T12:00:00.000Z');
  const staleId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const staleRow = (n: number) => ({
    id: staleId(n),
    email: `ca-customization-cert-postdeploy-${n}-x@example.invalid`,
    created_at: '2026-10-30T00:00:00.000Z',
  });
  type InventoryRow = { id: string; email: string; created_at: string };
  /** fn_ca_stale_certification_accounts_after as installed: ordered, strictly after the position, 21 a page. */
  const readerPage = (rows: InventoryRow[], init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as {
      p_after_created_at: string | null;
      p_after_id: string | null;
    };
    const order = (a: InventoryRow, b: InventoryRow) =>
      a.created_at === b.created_at
        ? a.id.localeCompare(b.id)
        : a.created_at.localeCompare(b.created_at);
    const after =
      body.p_after_created_at && body.p_after_id
        ? { created_at: body.p_after_created_at, id: body.p_after_id, email: '' }
        : null;
    return [...rows]
      .sort(order)
      .filter((row) => !after || order(row, after) > 0)
      .slice(0, STALE_INVENTORY_PAGE);
  };

  function backlog(count: number, refuse: Set<string> = new Set()) {
    const live = new Map(
      Array.from({ length: count }, (_, i) => [staleId(i + 1), staleRow(i + 1)])
    );
    let inventoryReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/rest/v1/rpc/fn_ca_stale_certification_accounts_after')) {
        inventoryReads += 1;
        return Response.json(readerPage([...live.values()], init));
      }
      if (url.includes('/rest/v1/clubs?')) return Response.json([]);
      if (url.includes('/rest/v1/rpc/cleanup_reserved_certification_account')) {
        const id = JSON.parse(String(init?.body)).p_user_id as string;
        if (refuse.has(id)) return Response.json({ success: false, reason: 'refused_for_test' });
        live.delete(id);
        return Response.json({ success: true });
      }
      if (url.includes('/auth/v1/admin/users/')) return new Response(null, { status: 404 });
      return new Response('unexpected request', { status: 500 });
    });
    return { fetchMock, live, reads: () => inventoryReads };
  }

  it('drains a backlog far larger than one batch, never touching anything younger than the floor', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const env = environment(mkdtempSync(join(tmpdir(), 'production-e2e-drain-')));
    const { fetchMock, live, reads } = backlog(429);
    await expect(
      cleanupStaleProductionE2EAccounts({ environment: env, fetchImpl: fetchMock, now: NOW })
    ).resolves.toBe(429);
    expect(live.size).toBe(0);
    expect(reads()).toBeGreaterThan(1);
    const inventoryCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes('fn_ca_stale_certification_accounts')
    ) as unknown as [string, RequestInit];
    expect(JSON.parse(String(inventoryCall[1].body))).toEqual({
      p_before: new Date(NOW - STALE_ACCOUNT_AGE_MS).toISOString(),
      p_after_created_at: null,
      p_after_id: null,
    });
    expect(STALE_ACCOUNT_AGE_MS).toBe(162 * 60_000);
    // 429 identities at 21 a page: every page is read once, each from the last identity of the page before.
    expect(reads()).toBe(Math.ceil(429 / STALE_INVENTORY_PAGE));
    const pages = fetchMock.mock.calls
      .filter(([url]) => String(url).includes('fn_ca_stale_certification_accounts_after'))
      .map(([, init]) => JSON.parse(String((init as RequestInit).body)));
    expect(pages[1]).toEqual({
      p_before: new Date(NOW - STALE_ACCOUNT_AGE_MS).toISOString(),
      p_after_created_at: '2026-10-30T00:00:00.000Z',
      p_after_id: staleId(STALE_INVENTORY_PAGE),
    });
  });

  /* 2026-11-25: the listing held 21 identities and every stale one was kept
     for good (17 owners of record of retired fixtures, 2 players of record).
     The first reader returns only the 21 oldest, so one more kept owner, due
     the next day from the daily Rabbit Hunt Certification, would have hidden
     every newer stale identity: 2026-11-14 and 2026-10-31 again. */
  it('walks past a full page of identities it keeps for good and recovers the newer one behind them', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => void logs.push(String(line)));
    const env = {
      ...environment(mkdtempSync(join(tmpdir(), 'production-e2e-kept-page-'))),
      DATABASE_URL: 'postgres://synthetic',
    };
    const kept = Array.from({ length: STALE_INVENTORY_PAGE }, (_, i) => staleRow(i + 1));
    const newer = { ...staleRow(900), created_at: '2026-10-30T06:00:00.000Z' };
    const live = new Map([...kept, newer].map((row) => [row.id, row]));
    const clubOf = (ownerId: string) => `c1${ownerId.slice(2)}`;
    const doorCalls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = decodeURIComponent(String(input));
      if (url.endsWith('/rest/v1/rpc/fn_ca_stale_certification_accounts_after')) {
        return Response.json(readerPage([...live.values()], init));
      }
      if (url.includes('/rest/v1/clubs?')) {
        const owner = kept.find((row) => url.includes(row.id));
        return Response.json(
          owner
            ? [
                {
                  id: clubOf(owner.id),
                  name: 'Cert RH 17004387',
                  owner_id: owner.id,
                  lifecycle_status: 'retired',
                },
              ]
            : []
        );
      }
      if (url.includes('/rest/v1/rpc/cleanup_reserved_certification_account')) {
        const id = JSON.parse(String(init?.body)).p_user_id as string;
        doorCalls.push(id);
        live.delete(id);
        return Response.json({ success: true });
      }
      if (url.includes('/auth/v1/admin/users/')) return new Response(null, { status: 404 });
      return new Response('unexpected request ' + url, { status: 500 });
    });
    await expect(
      cleanupStaleProductionE2EAccounts({
        environment: env,
        fetchImpl: fetchMock,
        now: NOW,
        databaseClientFactory: async () => ({
          query: vi.fn(async () => ({ rows: [] })),
          connect: vi.fn(),
          end: vi.fn(),
        }),
      })
    ).resolves.toBe(1);
    // Every kept owner is named, none is sent to the account door, and the one behind them is recovered.
    expect(
      logs.filter((line) => /as the owner of record of retired fixture/.test(line))
    ).toHaveLength(STALE_INVENTORY_PAGE);
    expect(doorCalls).toEqual([newer.id]);
    expect([...live.keys()]).toEqual(kept.map((row) => row.id));
  });

  it('refuses an inventory page that does not move forward instead of reading it for ever', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const env = environment(mkdtempSync(join(tmpdir(), 'production-e2e-stuck-page-')));
    const rows = Array.from({ length: STALE_INVENTORY_PAGE }, (_, i) => staleRow(i + 1));
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      // A reader that ignores the position, as the first reader would.
      if (url.includes('fn_ca_stale_certification_accounts')) return Response.json(rows);
      if (url.includes('/rest/v1/clubs?')) return Response.json([]);
      if (url.includes('/rest/v1/rpc/cleanup_reserved_certification_account'))
        return Response.json({ success: false, reason: 'refused_for_test' });
      return new Response('unexpected request', { status: 500 });
    });
    await expect(
      cleanupStaleProductionE2EAccounts({ environment: env, fetchImpl: fetchMock, now: NOW })
    ).rejects.toThrow('Stale account inventory returned a page that does not advance.');
  });

  it('the paged reader is the one migration 20261125235742 installs', () => {
    expect(STALE_INVENTORY_PAGE).toBe(21);
    const migration = readFileSync(
      resolve(
        process.cwd(),
        'supabase/migrations/20261125235742_the_stale_certification_inventory_pages_past_kept_identities.sql'
      ),
      'utf8'
    );
    expect(migration).toContain('FUNCTION public.fn_ca_stale_certification_accounts_after(');
    expect(migration).toContain('ORDER BY p.created_at, p.id LIMIT 21');
  });

  it('stops at its time budget without failing, and says how many remain', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => void logs.push(String(line)));
    const env = environment(mkdtempSync(join(tmpdir(), 'production-e2e-budget-')));
    const { fetchMock, live } = backlog(50);
    let t = 0;
    await expect(
      cleanupStaleProductionE2EAccounts({
        environment: env,
        fetchImpl: fetchMock,
        now: NOW,
        budgetMs: 10_000,
        clock: () => (t += 1_000),
      })
    ).resolves.toBeLessThan(50);
    expect(live.size).toBeGreaterThan(0);
    expect(
      logs.some((line) => /or more stale account\(s\) remain for the next sweep/.test(line))
    ).toBe(true);
  });

  it('tries a refused identity once, finishes the rest, then reports the refusal', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const env = environment(mkdtempSync(join(tmpdir(), 'production-e2e-refused-')));
    const refused = new Set([staleId(3)]);
    const { fetchMock, live } = backlog(30, refused);
    await expect(
      cleanupStaleProductionE2EAccounts({ environment: env, fetchImpl: fetchMock, now: NOW })
    ).rejects.toThrow(/left 1 of 30/);
    expect([...live.keys()]).toEqual([staleId(3)]);
    const doorCalls = fetchMock.mock.calls.filter(
      ([url, init]) =>
        String(url).includes('cleanup_reserved_certification_account') &&
        JSON.parse(String((init as RequestInit).body)).p_user_id === staleId(3)
    );
    expect(doorCalls).toHaveLength(1);
  });

  it('retires a stale certification club whose owner is gone, and refuses one owned by a player', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const env = environment(mkdtempSync(join(tmpdir(), 'production-e2e-clubs-')));
    const ORPHAN = '11111111-0000-4000-8000-000000000001';
    const PLAYER_OWNED = '11111111-0000-4000-8000-000000000002';
    const RETIRED = '11111111-0000-4000-8000-000000000003';
    const retiredByDoor: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/rest/v1/clubs?')) {
        expect(decodeURIComponent(url)).toContain('name.like."Crest Cert *"');
        expect(decodeURIComponent(url)).toContain(
          `created_at=lt.${new Date(NOW - STALE_ACCOUNT_AGE_MS).toISOString()}`
        );
        return Response.json([
          {
            id: ORPHAN,
            name: 'Crest Cert 1a2b',
            owner_id: 'gone-owner',
            lifecycle_status: 'active',
            created_at: '2026-10-30T00:00:00Z',
          },
          {
            id: PLAYER_OWNED,
            name: 'Crest Cert 3c4d',
            owner_id: 'player',
            lifecycle_status: 'active',
            created_at: '2026-10-30T00:00:00Z',
          },
          {
            id: RETIRED,
            name: 'Crest Cert 5e6f',
            owner_id: 'gone-owner',
            lifecycle_status: 'retired',
            created_at: '2026-10-30T00:00:00Z',
          },
        ]);
      }
      if (url.includes('/auth/v1/admin/users/gone-owner'))
        return new Response(null, { status: 404 });
      if (url.includes('/auth/v1/admin/users/player'))
        return Response.json({ id: 'player', email: 'someone@gmail.com' });
      if (url.includes('/rest/v1/rpc/fn_ca_retire_welcome_certification_club')) {
        const retirement = JSON.parse(String(init?.body));
        expect(retirement.p_reason).toBe('stale-cert-recovery'); // registered maintenance, same guarded door
        retiredByDoor.push(retirement.p_club_id);
        return Response.json({ success: true, chips_retired: 100000 });
      }
      return new Response('unexpected request', { status: 500 });
    });
    await expect(
      cleanupStaleCertificationClubs({ environment: env, fetchImpl: fetchMock, now: NOW })
    ).rejects.toThrow(/left 1 of 2 club\(s\) unretired \(1 retired\)/);
    expect(retiredByDoor).toEqual([ORPHAN]);
  });

  it('a run that exported its reserved account but lost the record exits non-zero', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-own-residue-'));
    const env = environment(directory);
    const email = 'ca-customization-cert-postdeploy-1-abc@example.invalid';
    await expect(
      cleanupProductionE2EAccount({ environment: env, expectedEmail: email })
    ).rejects.toThrow(/fixture record is missing/);
    // No account from this run (or a non-reserved secret account): still a no-op.
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await expect(cleanupProductionE2EAccount({ environment: env })).resolves.toBe(false);
    await expect(
      cleanupProductionE2EAccount({ environment: env, expectedEmail: 'daniel@example.com' })
    ).resolves.toBe(false);
  });

  it('an earlier in-job cleanup leaves a receipt, so the always() step stays green', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const directory = mkdtempSync(join(tmpdir(), 'production-e2e-receipt-'));
    const env = environment(directory);
    const email = 'ca-customization-cert-postdeploy-2-def@example.invalid';
    const path = join(directory, 'club-arena-production-e2e-account.json');
    writeFileSync(path, JSON.stringify({ id: USER_ID, email }));
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/rest/v1/rpc/cleanup_reserved_certification_account'))
        return Response.json({ success: true });
      if (url.includes(`/auth/v1/admin/users/${USER_ID}`))
        return new Response(null, { status: 404 });
      return new Response('unexpected request', { status: 500 });
    });
    await expect(
      cleanupProductionE2EAccount({ environment: env, fetchImpl: fetchMock })
    ).resolves.toBe(true);
    expect(existsSync(path)).toBe(false);
    await expect(
      cleanupProductionE2EAccount({ environment: env, expectedEmail: email })
    ).resolves.toBe(false);
  });

  it('the sweep workflow is operator-started only and runs both helpers with the cert secrets', () => {
    const sweep = readFileSync(
      resolve(process.cwd(), '.github/workflows/cert-residue-sweep.yml'),
      'utf8'
    );
    // Operator policy (2026-10-31): no new automated production-deleting loop.
    expect(sweep).not.toMatch(/^\s*schedule:/m);
    expect(sweep).toContain('workflow_dispatch:');
    expect(sweep).toContain('node scripts/ci/production-e2e-account.mjs sweep-stale-residue');
    for (const secret of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'DATABASE_URL'])
      expect(sweep).toContain(`${secret}: \${{ secrets.${secret} }}`);
    const script = readFileSync(
      resolve(process.cwd(), 'scripts/ci/production-e2e-account.mjs'),
      'utf8'
    );
    expect(script).toContain(
      'for (const step of [cleanupStaleProductionE2EAccounts, cleanupStaleCertificationClubs])'
    );
    expect(script).not.toContain('STALE_ACCOUNT_LIMIT');
  });
});

/* 2026-11-07 (#9830): beside the three recycled welcome fixtures that the
   history door (fn_ca_retire_stale_welcome_fixture_with_history, #9959) now
   retires, the stale inventory held two rabbit-hunt owners whose 'Cert RH'
   clubs the sweep refused as unrecognized by name, on every run, for ever. A
   'Cert RH' club has played by design: retired, it is the owner's retained
   history; active, only its own run's cleanup settles it. The sweep's failure
   also names itself and the residue pattern, since the certification is its
   only reader. */
describe('the stale sweep recognizes a rabbit-hunt club (2026-11-07, #9830)', () => {
  afterEach(() => vi.restoreAllMocks());

  const NOW = Date.parse('2026-11-07T20:00:00.000Z');
  const RH = '110fc34f-0000-4000-8000-000000000004';
  const owner = {
    id: '0f1f28e9-0000-4000-8000-000000000005',
    email: 'ca-customization-cert-postdeploy-1762380903363-rh@example.invalid',
    created_at: '2026-11-05T22:16:43.363Z',
  };
  const build = (lifecycle: string) => {
    const doors: string[] = [];
    const club = {
      id: RH,
      name: 'Cert RH 17004387',
      owner_id: owner.id,
      lifecycle_status: lifecycle,
    };
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = decodeURIComponent(String(input));
      if (url.includes('/rpc/fn_ca_stale_certification_accounts')) return Response.json([owner]);
      if (url.includes('/rest/v1/clubs?')) return Response.json([{ ...club }]);
      if (url.includes('/rest/v1/rpc/')) {
        doors.push(url);
        return Response.json({ success: false, error: 'not a certification fixture by name' });
      }
      return new Response('unexpected request ' + url, { status: 500 });
    });
    const query = vi.fn(async () => ({ rows: [] }));
    return { fetchImpl, doors, club, client: { query, connect: vi.fn(), end: vi.fn() } };
  };
  const run = (world: ReturnType<typeof build>) =>
    cleanupStaleProductionE2EAccounts({
      environment: {
        ...environment(mkdtempSync(join(tmpdir(), 'production-e2e-rh-'))),
        DATABASE_URL: 'postgres://synthetic',
      },
      fetchImpl: world.fetchImpl as typeof fetch,
      now: NOW,
      wait: vi.fn().mockResolvedValue(undefined),
      databaseClientFactory: async () => world.client,
    });

  it("a retired Cert RH club is the owner's retained history: no door, no account sweep, kept and named", async () => {
    expect(RABBIT_HUNT_CLUB_NAME_PREFIX).toBe('Cert RH ');
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const world = build('retired');
    await expect(run(world)).resolves.toBe(0);
    expect(world.doors).toEqual([]);
    expect(world.client.query).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join('\n')).toContain(
      `kept stale identity ${owner.id} as the owner of record of retired fixture(s) ${RH}`
    );
  });

  it("an active Cert RH club in a stale sweep is settled from its record through the run's own cleanup, then kept as retained history (2026-11-08)", async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const world = build('active');
    const settle = vi.fn(async ({ clubId, ownerId, isReserved }) => {
      expect(clubId).toBe(RH);
      expect(ownerId).toBe(owner.id);
      expect(isReserved(owner.email)).toBe(true);
      expect(isReserved('someone@example.com')).toBe(false);
      // fn_retire_settled_club flips the row; the sweep reads it back.
      world.club.lifecycle_status = 'retired';
      return { clubId, ownerId, members: [ownerId] };
    });
    vi.doMock('../../scripts/ci/certify-rabbit-hunt.mjs', () => ({
      settleStrandedRabbitHuntClub: settle,
    }));
    try {
      await expect(run(world)).resolves.toBe(0);
    } finally {
      vi.doUnmock('../../scripts/ci/certify-rabbit-hunt.mjs');
    }
    expect(settle).toHaveBeenCalledTimes(1);
    // No welcome door is asked about a club that has played, and the owner is
    // never sent to the account door: it is the owner of record.
    expect(world.doors).toEqual([]);
  });

  it('a settlement that returns without the club reading retired is refused by the readback, never kept', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const world = build('active');
    vi.doMock('../../scripts/ci/certify-rabbit-hunt.mjs', () => ({
      settleStrandedRabbitHuntClub: vi.fn(async () => ({
        clubId: RH,
        ownerId: owner.id,
        members: [],
      })),
    }));
    try {
      await expect(run(world)).rejects.toThrow(
        'Retained Terminal Fixture Persistence Readback Refused.'
      );
    } finally {
      vi.doUnmock('../../scripts/ci/certify-rabbit-hunt.mjs');
    }
  });

  it('a stranded Cert RH club whose settlement refuses fails the sweep loudly, naming the sweep and the pattern', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const world = build('active');
    vi.doMock('../../scripts/ci/certify-rabbit-hunt.mjs', () => ({
      settleStrandedRabbitHuntClub: vi.fn(async () => {
        throw new Error(
          `Rabbit-hunt certification club ${RH} was not settled: refused while seated.`
        );
      }),
    }));
    try {
      const outcome = run(world);
      await expect(outcome).rejects.toThrow(
        `Rabbit-hunt certification club ${RH} was not settled: refused while seated.`
      );
      await expect(outcome).rejects.toThrow(STALE_RESIDUE_SWEEP_HINT);
    } finally {
      vi.doUnmock('../../scripts/ci/certify-rabbit-hunt.mjs');
    }
    expect(world.doors).toEqual([]);
  });

  it('never reads a retired Cert RH club as retained for a live run', async () => {
    const world = build('retired');
    await expect(
      retireProductionCreateClubFixtures({
        environment: {
          ...environment(mkdtempSync(join(tmpdir(), 'production-e2e-rh-live-'))),
          DATABASE_URL: 'postgres://synthetic',
        },
        fetchImpl: world.fetchImpl as typeof fetch,
        record: owner,
        retainedRetiredClubs: [],
        terminalFixtureOnly: true,
        databaseClientFactory: async () => world.client,
      })
    ).rejects.toThrow('Refusing to retire rabbit-hunt certification club');
    await expect(
      retireProductionCreateClubFixtures({
        environment: {
          ...environment(mkdtempSync(join(tmpdir(), 'production-e2e-rh-live-'))),
          DATABASE_URL: 'postgres://synthetic',
        },
        fetchImpl: world.fetchImpl as typeof fetch,
        record: owner,
        databaseClientFactory: async () => world.client,
      })
    ).rejects.toThrow('Refusing to retire rabbit-hunt certification club');
  });
});

/* 2026-11-25: manual Heads-Up Rematch Certification run 45506954667 died in
   cleanup and left its two players holding the entry of the one Sit & Go they
   finished, in a club the stale sweep then retired. The account door refuses
   any identity with a tournament entry, so once the two aged into the stale
   inventory every Club Create Certification failed on them (32 runs, 20
   hours) while club creation itself worked. A player of a retired fixture's
   finished game is kept as a player of record, like its owner, and only when
   every row it still holds is proved terminal. */
describe("the stale sweep keeps a player of a retired fixture's finished game (2026-11-25)", () => {
  afterEach(() => vi.restoreAllMocks());

  const NOW = Date.parse('2026-11-25T23:00:00.000Z');
  const HU = '8791a0ab-0000-4000-8000-000000000001';
  const GAME = 'eecb2521-0000-4000-8000-000000000002';
  const player = {
    id: '819bd2ec-0000-4000-8000-000000000003',
    email: 'ca-customization-cert-postdeploy-1795561665533-hu-a@example.invalid',
    created_at: '2026-11-24T23:07:45.750Z',
  };
  const REFUSAL = 'CERTIFICATION_RETIREMENT_HAS_AUTHORITY_OR_CUSTODY';
  type World = {
    owned: unknown[];
    agents: unknown[];
    memberships: Record<string, unknown>[];
    clubs: Record<string, unknown>[];
    entries: Record<string, unknown>[];
    tournaments: Record<string, unknown>[];
    openSeats: unknown[];
    wallets: Record<string, unknown>[];
    refusal: string;
  };
  const terminal = (): World => ({
    owned: [],
    agents: [],
    memberships: [
      {
        club_id: HU,
        role: 'player',
        chip_balance: 0,
        promo_balance: '0',
        held_chips: 0,
        locked_chips: 0,
        credit_used: 0,
        credit_limit: 0,
        parent_agent_id: null,
      },
    ],
    clubs: [{ id: HU, name: 'Cert HU 61667112', lifecycle_status: 'retired' }],
    entries: [{ tournament_id: GAME }],
    tournaments: [{ id: GAME, status: 'COMPLETED', club_id: HU }],
    openSeats: [],
    wallets: [{ balance: 0, locked_balance: 0 }],
    refusal: REFUSAL,
  });
  const build = (world: World) => {
    const doors: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = decodeURIComponent(String(input));
      if (url.includes('/rpc/fn_ca_stale_certification_accounts')) return Response.json([player]);
      if (url.includes('/rpc/cleanup_reserved_certification_account')) {
        doors.push(url);
        return Response.json({ code: '55000', message: world.refusal }, { status: 500 });
      }
      if (url.includes('/rest/v1/clubs?') && url.includes('id=in.'))
        return Response.json(world.clubs);
      if (url.includes('/rest/v1/clubs?')) return Response.json(world.owned);
      if (url.includes('/rest/v1/agents?')) return Response.json(world.agents);
      if (url.includes('/rest/v1/club_members?')) return Response.json(world.memberships);
      if (url.includes('/rest/v1/tournament_players?')) return Response.json(world.entries);
      if (url.includes('/rest/v1/tournaments?')) return Response.json(world.tournaments);
      if (url.includes('/rest/v1/table_seats?')) {
        expect(url).toContain('left_at=is.null');
        return Response.json(world.openSeats);
      }
      if (url.includes('/rest/v1/wallets?')) return Response.json(world.wallets);
      return new Response('unexpected request ' + url, { status: 500 });
    });
    return { fetchImpl, doors };
  };
  const sweep = (world: World) => {
    const built = build(world);
    const outcome = cleanupStaleProductionE2EAccounts({
      environment: {
        ...environment(mkdtempSync(join(tmpdir(), 'production-e2e-hu-player-'))),
        DATABASE_URL: 'postgres://synthetic',
      },
      fetchImpl: built.fetchImpl as typeof fetch,
      now: NOW,
      wait: vi.fn().mockResolvedValue(undefined),
      databaseClientFactory: async () => ({
        query: vi.fn(async () => ({ rows: [] })),
        connect: vi.fn(),
        end: vi.fn(),
      }),
    });
    return { ...built, outcome };
  };

  it('a refused player whose every holding is terminal is kept and named, and the sweep passes', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const run = sweep(terminal());
    await expect(run.outcome).resolves.toBe(0);
    // A DOOR THAT CAN ONLY REFUSE IS NOT ASKED (2026-11-26): the proof runs
    // first, and a proven player is kept without sending the refused call.
    expect(run.doors).toHaveLength(0);
    expect(log.mock.calls.flat().join('\n')).toContain(
      `kept stale identity ${player.id} as a player of record of retired fixture(s) ${HU}`
    );
  });

  it('a kept player is never sent to the door on any later run either', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    for (let run = 0; run < 3; run += 1) {
      const swept = sweep(terminal());
      await expect(swept.outcome).resolves.toBe(0);
      expect(swept.doors).toHaveLength(0);
    }
  });

  it('a proof that cannot be read first leaves the door to decide', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const built = build(terminal());
    let walletReads = 0;
    const flaky = vi.fn(async (input: string | URL | Request) => {
      if (decodeURIComponent(String(input)).includes('/rest/v1/wallets?') && walletReads++ === 0)
        return new Response('{"message":"upstream timeout"}', { status: 504 });
      return built.fetchImpl(input);
    });
    await expect(
      cleanupStaleProductionE2EAccounts({
        environment: {
          ...environment(mkdtempSync(join(tmpdir(), 'production-e2e-hu-player-'))),
          DATABASE_URL: 'postgres://synthetic',
        },
        fetchImpl: flaky as typeof fetch,
        now: NOW,
        wait: vi.fn().mockResolvedValue(undefined),
        databaseClientFactory: async () => ({
          query: vi.fn(async () => ({ rows: [] })),
          connect: vi.fn(),
          end: vi.fn(),
        }),
      })
    ).resolves.toBe(0);
    // The first proof failed, so the door was asked once; its refusal plus the
    // second proof keep the identity exactly as before.
    expect(built.doors).toHaveLength(1);
  });

  it('the row proof stands without a refusal to start from', async () => {
    const built = build(terminal());
    await expect(
      provenPlayerOfRetiredFixtureHistory({
        environment: environment(mkdtempSync(join(tmpdir(), 'production-e2e-hu-player-'))),
        fetchImpl: built.fetchImpl as typeof fetch,
        account: player,
      })
    ).resolves.toEqual([HU]);
    expect(built.doors).toHaveLength(0);
  });

  const refusedWhen: [string, (world: World) => void][] = [
    ['it owns a club', (w) => (w.owned = [{ id: HU }])],
    ['it is an agent', (w) => (w.agents = [{ user_id: player.id }])],
    ['it has no membership at all', (w) => (w.memberships = [])],
    ['a membership is not a player row', (w) => (w.memberships[0].role = 'admin')],
    ['a membership holds chips', (w) => (w.memberships[0].chip_balance = '0.05')],
    ['a membership holds locked chips', (w) => (w.memberships[0].locked_chips = 1)],
    ['a membership has a parent agent', (w) => (w.memberships[0].parent_agent_id = HU)],
    ['its club is still active', (w) => (w.clubs[0].lifecycle_status = 'active')],
    ['its club is not one that plays by design', (w) => (w.clubs[0].name = 'Kings Club')],
    ['its club row cannot be read', (w) => (w.clubs = [])],
    ['it has no tournament entry to explain the refusal', (w) => (w.entries = [])],
    ['an entry is in a running game', (w) => (w.tournaments[0].status = 'RUNNING')],
    ['an entry is in a registering game', (w) => (w.tournaments[0].status = 'REGISTERING')],
    ['an entry is in another club', (w) => (w.tournaments[0].club_id = GAME)],
    ['an entry names a game that cannot be read', (w) => (w.tournaments = [])],
    ['it still sits at a table', (w) => (w.openSeats = [{ table_id: GAME }])],
    ['a wallet holds a balance', (w) => (w.wallets = [{ balance: '1.00', locked_balance: 0 }])],
    ['a wallet holds a locked balance', (w) => (w.wallets = [{ balance: 0, locked_balance: 2 }])],
  ];
  it.each(refusedWhen)('stays a failed recovery when %s', async (_name, change) => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const world = terminal();
    change(world);
    const run = sweep(world);
    await expect(run.outcome).rejects.toThrow(
      'Stale recovery left 1 of 1 stale account(s) unrecovered'
    );
    await expect(run.outcome).rejects.toThrow(STALE_RESIDUE_SWEEP_HINT);
  });

  it('a proof read that fails keeps the door refusal as the failure', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const built = build(terminal());
    const failing = vi.fn(async (input: string | URL | Request) => {
      if (decodeURIComponent(String(input)).includes('/rest/v1/wallets?'))
        return new Response('{"message":"upstream timeout"}', { status: 504 });
      return built.fetchImpl(input);
    });
    await expect(
      cleanupStaleProductionE2EAccounts({
        environment: {
          ...environment(mkdtempSync(join(tmpdir(), 'production-e2e-hu-player-'))),
          DATABASE_URL: 'postgres://synthetic',
        },
        fetchImpl: failing as typeof fetch,
        now: NOW,
        wait: vi.fn().mockResolvedValue(undefined),
        databaseClientFactory: async () => ({
          query: vi.fn(async () => ({ rows: [] })),
          connect: vi.fn(),
          end: vi.fn(),
        }),
      })
    ).rejects.toThrow(REFUSAL);
  });

  it('the refusal-led wrapper keeps nothing for a refusal other than authority or custody', async () => {
    const built = build(terminal());
    await expect(
      participantOfRetiredFixtureHistory({
        environment: environment(mkdtempSync(join(tmpdir(), 'production-e2e-hu-player-'))),
        fetchImpl: built.fetchImpl as typeof fetch,
        account: player,
        error: new Error('CERTIFICATION_RETIREMENT_PROFILE_REFUSED'),
      })
    ).resolves.toBeNull();
    expect(built.fetchImpl).not.toHaveBeenCalled();
  });

  it('is never asked about an identity outside the reserved namespace', async () => {
    const built = build(terminal());
    await expect(
      participantOfRetiredFixtureHistory({
        environment: environment(mkdtempSync(join(tmpdir(), 'production-e2e-hu-player-'))),
        fetchImpl: built.fetchImpl as typeof fetch,
        account: { id: player.id, email: 'someone@example.com' },
        error: new Error(REFUSAL),
      })
    ).resolves.toBeNull();
    expect(built.fetchImpl).not.toHaveBeenCalled();
  });

  it("the heads-up certificate's own cleanup keeps its players the same way", () => {
    const source = readFileSync(
      resolve(process.cwd(), 'scripts/ci/certify-heads-up-rematch.mjs'),
      'utf8'
    );
    expect(source).toContain('participantOfRetiredFixtureHistory({');
    expect(source).toContain('kept as a player of record of retired club');
    // The proof runs before the door, so the door is never asked about a
    // player of the completed match (2026-11-26).
    const proof = source.indexOf('provenPlayerOfRetiredFixtureHistory({');
    const door = source.indexOf('await cleanupProductionE2EAccount({');
    expect(proof).toBeGreaterThan(-1);
    expect(door).toBeGreaterThan(proof);
  });

  it('keeps a retired fixture player whose only positive chip_balance is proved by post-retirement Monday weekly rakeback (2026-11-30, incident d394ec12)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const RETIRED_AT = '2026-11-27T17:27:33.844416+00:00';
    const world = terminal();
    world.memberships[0].chip_balance = '0.01';
    world.clubs[0].retired_at = RETIRED_AT;
    const ledgerRows = [
      {
        amount: '0.01',
        category: 'rakeback',
        to_type: 'player_wallet',
        status: 'posted',
        created_at: '2026-11-30T10:29:00.175570+00:00',
        idempotency_key: 'round3-period:v3:1a4efeac-7541-41d9-9c4b-7e49bf5556a2',
      },
    ];
    const base = build(world);
    const fetchWithLedger = vi.fn(async (input: string | URL | Request) => {
      const url = decodeURIComponent(String(input));
      if (url.includes('/rest/v1/chip_ledger?')) return Response.json(ledgerRows);
      return base.fetchImpl(input);
    });
    await expect(
      cleanupStaleProductionE2EAccounts({
        environment: {
          ...environment(mkdtempSync(join(tmpdir(), 'production-e2e-hu-rb-'))),
          DATABASE_URL: 'postgres://synthetic',
        },
        fetchImpl: fetchWithLedger as typeof fetch,
        now: NOW,
        wait: vi.fn().mockResolvedValue(undefined),
        databaseClientFactory: async () => ({
          query: vi.fn(async () => ({ rows: [] })),
          connect: vi.fn(),
          end: vi.fn(),
        }),
      })
    ).resolves.toBe(0);
    expect(base.doors).toHaveLength(0);
  });

  it.each([
    [
      'post-retirement credit is not rakeback',
      '0.01',
      [
        {
          amount: '0.01',
          category: 'club_bank_send',
          to_type: 'player_wallet',
          status: 'posted',
          created_at: '2026-11-30T10:29:00.175570+00:00',
          idempotency_key: 'round3-period:v3:1a4efeac-7541-41d9-9c4b-7e49bf5556a2',
        },
      ],
    ],
    [
      'post-retirement rakeback sum does not equal chip_balance (unclaimed pre-retirement chips remain)',
      '0.02',
      [
        {
          amount: '0.01',
          category: 'rakeback',
          to_type: 'player_wallet',
          status: 'posted',
          created_at: '2026-11-30T10:29:00.175570+00:00',
          idempotency_key: 'round3-period:v3:1a4efeac-7541-41d9-9c4b-7e49bf5556a2',
        },
      ],
    ],
    [
      'post-retirement rakeback lacks the weekly round3-period idempotency key',
      '0.01',
      [
        {
          amount: '0.01',
          category: 'rakeback',
          to_type: 'player_wallet',
          status: 'posted',
          created_at: '2026-11-30T10:29:00.175570+00:00',
          idempotency_key: 'manual-rakeback:1',
        },
      ],
    ],
    [
      'rakeback timestamp is not strictly after retired_at',
      '0.01',
      [
        {
          amount: '0.01',
          category: 'rakeback',
          to_type: 'player_wallet',
          status: 'posted',
          created_at: '2026-11-27T17:27:33.844416+00:00',
          idempotency_key: 'round3-period:v3:1a4efeac-7541-41d9-9c4b-7e49bf5556a2',
        },
      ],
    ],
    ['membership chip_balance is negative', '-0.01', []],
  ])(
    'refuses a non-zero retired fixture player balance when %s',
    async (_reason, balance, ledgerRows) => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const world = terminal();
      world.memberships[0].chip_balance = balance;
      world.clubs[0].retired_at = '2026-11-27T17:27:33.844416+00:00';
      const base = build(world);
      const fetchWithLedger = vi.fn(async (input: string | URL | Request) => {
        const url = decodeURIComponent(String(input));
        if (url.includes('/rest/v1/chip_ledger?')) return Response.json(ledgerRows);
        return base.fetchImpl(input);
      });
      await expect(
        cleanupStaleProductionE2EAccounts({
          environment: {
            ...environment(mkdtempSync(join(tmpdir(), 'production-e2e-hu-rb-refuse-'))),
            DATABASE_URL: 'postgres://synthetic',
          },
          fetchImpl: fetchWithLedger as typeof fetch,
          now: NOW,
          wait: vi.fn().mockResolvedValue(undefined),
          databaseClientFactory: async () => ({
            query: vi.fn(async () => ({ rows: [] })),
            connect: vi.fn(),
            end: vi.fn(),
          }),
        })
      ).rejects.toThrow('Stale recovery left 1 of 1 stale account(s) unrecovered');
    }
  );
});
