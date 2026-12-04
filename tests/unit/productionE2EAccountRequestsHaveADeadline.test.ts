/**
 * Every production request the certification account script makes has a
 * deadline (2026-12-04). A request with none held Post-Deploy E2E run
 * 47233216590's client job for 100 minutes until the job limit cancelled it,
 * and a cancelled job keeps no log.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  REQUEST_DEADLINE_MS,
  deadlineFetch,
  // @ts-expect-error untyped CI module
} from '../../scripts/ci/production-e2e-account.mjs';
// @ts-expect-error untyped CI module
import { isTransientFailure } from '../../scripts/ci/transient-retry.mjs';

const source = readFileSync('scripts/ci/production-e2e-account.mjs', 'utf8');

describe('production E2E account requests have a deadline', () => {
  it('gives a request that never answers a named, non-retried failure', async () => {
    const neverAnswers = (_url: string, init: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    const bounded = deadlineFetch(neverAnswers, 20);
    const failure = await bounded('https://example.invalid/rest/v1/club_members?id=eq.1', {
      method: 'PATCH',
    }).catch((error: Error) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(String(failure.message)).toContain('PATCH /rest/v1/club_members?id=eq.1');
    expect(String(failure.message)).toContain('outcome is unknown');
    expect(isTransientFailure(failure)).toBe(false);
  });

  it('keeps a caller signal and passes answers through', async () => {
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    const answer = new Response('[]');
    const bounded = deadlineFetch((_url: string, init: RequestInit) => {
      seen = init.signal ?? undefined;
      return Promise.resolve(answer);
    });
    await expect(bounded('https://x.invalid/a', { signal: controller.signal })).resolves.toBe(
      answer
    );
    expect(seen).toBe(controller.signal);
  });

  it('is the default for every request and database connection', () => {
    expect(REQUEST_DEADLINE_MS).toBeGreaterThan(0);
    expect(source).not.toMatch(/fetchImpl = fetch\b/);
    const clients = source.match(/new \(await import\('pg'\)\)\.Client\(\{[^}]*\}/g) ?? [];
    expect(clients.length).toBeGreaterThan(0);
    for (const client of clients) {
      expect(client).toContain('connectionTimeoutMillis');
      expect(client).toContain('query_timeout');
    }
  });
});
