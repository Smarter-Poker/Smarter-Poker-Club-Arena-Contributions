import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');

describe.each([
  [
    'e2e-mobile-overflow-audit',
    '../../scripts/e2e-mobile-overflow-audit.mjs',
    'scripts/e2e-mobile-overflow-audit.mjs',
  ],
  ['e2e-avatar-audit', '../../scripts/e2e-avatar-audit.mjs', 'scripts/e2e-avatar-audit.mjs'],
])('%s signed-out public-page mode and fail-closed auth guards', (_name, importPath, relPath) => {
  it('defaults to signed-out public-page mode when no credentials are supplied', async () => {
    const mod = await import(importPath);
    expect(typeof mod.resolveAuditAuth).toBe('function');
    expect(mod.resolveAuditAuth({})).toEqual({
      mode: 'public',
      email: null,
      pass: null,
    });
    expect(mod.resolveAuditAuth({ FAIL_ON_FINDINGS: '1' })).toEqual({
      mode: 'public',
      email: null,
      pass: null,
    });
  });

  it('honors explicit PUBLIC_ONLY=1 or SIGNED_OUT=1 without guessing an account', async () => {
    const mod = await import(importPath);
    expect(
      mod.resolveAuditAuth({
        PUBLIC_ONLY: '1',
        SP_EMAIL: 'fixture@example.invalid',
        SP_PASS: 'secret',
      })
    ).toEqual({
      mode: 'public',
      email: null,
      pass: null,
    });
    expect(mod.resolveAuditAuth({ SIGNED_OUT: '1' })).toEqual({
      mode: 'public',
      email: null,
      pass: null,
    });
  });

  it('uses authenticated mode when both email and password are explicitly supplied', async () => {
    const mod = await import(importPath);
    expect(
      mod.resolveAuditAuth({
        SP_EMAIL: 'fixture@example.invalid',
        SP_PASS: 'fixture-pass',
      })
    ).toEqual({
      mode: 'authenticated',
      email: 'fixture@example.invalid',
      pass: 'fixture-pass',
    });
    expect(
      mod.resolveAuditAuth({
        TEST_USER_EMAIL: 'alt@example.invalid',
        TEST_PASS: 'alt-pass',
      })
    ).toEqual({
      mode: 'authenticated',
      email: 'alt@example.invalid',
      pass: 'alt-pass',
    });
  });

  it('fails closed when REQUIRE_AUTH=1 is set without credentials', async () => {
    const mod = await import(importPath);
    expect(() => mod.resolveAuditAuth({ REQUIRE_AUTH: '1' })).toThrow(
      /refusing to guess an account/
    );
  });

  it('fails closed when credentials are only partially supplied', async () => {
    const mod = await import(importPath);
    expect(() => mod.resolveAuditAuth({ SP_EMAIL: 'fixture@example.invalid' })).toThrow(
      /refusing to guess an account/
    );
    expect(() => mod.resolveAuditAuth({ TEST_USER_EMAIL: 'fixture@example.invalid' })).toThrow(
      /refusing to guess an account/
    );
    expect(() => mod.resolveAuditAuth({ TEST_PASS: 'only-password' })).toThrow(
      /refusing to guess an account/
    );
    expect(() => mod.resolveAuditAuth({ SP_PASS: 'only-password' })).toThrow(
      /refusing to guess an account/
    );
  });

  it('fails closed when REQUIRE_AUTH=1 conflicts with PUBLIC_ONLY=1 or SIGNED_OUT=1', async () => {
    const mod = await import(importPath);
    expect(() => mod.resolveAuditAuth({ REQUIRE_AUTH: '1', PUBLIC_ONLY: '1' })).toThrow(
      /REQUIRE_AUTH/
    );
    expect(() => mod.resolveAuditAuth({ REQUIRE_AUTH: '1', SIGNED_OUT: '1' })).toThrow(
      /REQUIRE_AUTH/
    );
  });

  it('selects only public routes in signed-out public mode and keeps full routes when authenticated', async () => {
    const mod = await import(importPath);
    expect(typeof mod.selectAuditRoutes).toBe('function');

    const ciRoutes = JSON.stringify([
      '/',
      '/auth',
      '/clubs/a0000000-0000-0000-0000-000000000001',
      '/profile',
      '/cashier',
    ]);
    const publicSubset = mod.selectAuditRoutes('public', { ROUTES: ciRoutes });
    expect(publicSubset).toEqual(['/', '/auth']);

    const defaultPublic = mod.selectAuditRoutes('public', {});
    expect(defaultPublic.length).toBeGreaterThan(0);
    expect(defaultPublic).toContain('/');
    expect(defaultPublic).toContain('/auth');
    expect(defaultPublic).not.toContain('/profile');

    const authRoutes = mod.selectAuditRoutes('authenticated', { ROUTES: ciRoutes });
    expect(authRoutes).toEqual(JSON.parse(ciRoutes));
  });

  it('preserves the no-guessing law wording and guards top-level execution on CLI entry', () => {
    const source = readFileSync(resolve(ROOT, relPath), 'utf8');
    expect(source).toMatch(/refusing to guess an account/);
    expect(source).toContain('import.meta.url === pathToFileURL(');
  });
});
