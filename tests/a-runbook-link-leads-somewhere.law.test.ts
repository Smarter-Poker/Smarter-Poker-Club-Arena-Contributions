/**
 * THE RUNBOOK IS THE FIRST THING READ BY WHOEVER THE PAGE WAKES UP.
 *
 * check-monitoring-drift.mjs has checked repo-relative runbook targets since
 * 2026-09-11, for the good reason that 23 alerts had pointed at three
 * changelog files nobody ever wrote. It deliberately skipped http(s) targets,
 * for an equally good reason: a build has no business reaching somebody
 * else's server. Nothing then checked those, and the summary line went on
 * saying "every runbook resolves".
 *
 * Measured 2026-09-18: 19 alerts point at https://monitor.smarter.poker/...
 * and every one answers 404 DEPLOYMENT_NOT_FOUND from Vercel. *.smarter.poker
 * is a wildcard to Vercel and no record sends `monitor` to cron-01, where
 * infra/monitoring/Caddyfile has always expected to serve it.
 *
 * 2026-09-26: every one of those annotations now names a document under
 * docs/runbooks/, and no rule points at monitor.smarter.poker any more.
 *
 * This law holds the half that needs no network:
 *   - a runbook link into THIS repository must name a file that exists,
 *   - no rule may point at a host this repository does not serve, and
 *   - the summary must not claim more than it checked.
 * The live fetch is check-runbook-links.mjs, which runs after the deploy.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  classifyStatus,
  ownRepoPath,
  declaredRunbookUrls,
  declaredRunbooks,
} from '../scripts/ci/check-runbook-links.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MON = join(ROOT, 'infra', 'monitoring');

describe('a runbook link leads somewhere', () => {
  it('resolves a link into this repository as a file, because a private repo 404s anonymously', () => {
    expect(
      ownRepoPath(
        'https://github.com/Smarter-Poker/Smarter-Poker-Club-Arena/blob/main/docs/runbooks/x.md'
      )
    ).toBe('docs/runbooks/x.md');
    expect(ownRepoPath('https://monitor.smarter.poker/runbooks/engine-down')).toBeNull();
    expect(ownRepoPath('https://example.com/whatever')).toBeNull();
  });

  it('resolves a link through the renamed owner as a file too (MonitoringDeployFailed, 2026-12-02 22:13 UTC)', () => {
    // Only the old owner was matched, so the one rule linking through
    // Smarter-Software-PIQ was fetched over the network and GitHub's
    // transient 503 failed Deploy Monitoring as a "dead" runbook.
    expect(
      ownRepoPath(
        'https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/blob/main/docs/changelog/2026-11-07-break-start-follow-ups.md'
      )
    ).toBe('docs/changelog/2026-11-07-break-start-follow-ups.md');
    expect(
      ownRepoPath('https://github.com/smarter-software-piq/smarter-poker-club-arena/blob/main/docs/a.md?plain=1')
    ).toBe('docs/a.md');
    expect(ownRepoPath('https://github.com/Smarter-Software-PIQ/Another-Repo/blob/main/docs/a.md')).toBeNull();
    expect(ownRepoPath('https://github.com/someone-else/Smarter-Poker-Club-Arena/blob/main/docs/a.md')).toBeNull();
  });

  it('every github.com runbook link points into this repository, so the check never needs the network for one', () => {
    const fetched = [...declaredRunbookUrls().keys()].filter(
      (url) => /^https?:\/\/github\.com\//i.test(url) && ownRepoPath(url) === null
    );
    expect(fetched, 'github.com runbook links the checker would fetch anonymously').toEqual([]);
  });

  it('a server that fails to answer is "could not tell", never "dead"', () => {
    for (const code of [200, 204, 301, 302]) expect(classifyStatus(code)).toBe('ok');
    for (const code of [400, 401, 403, 404, 410]) expect(classifyStatus(code)).toBe('dead');
    for (const code of [0, Number.NaN, 408, 425, 429, 500, 502, 503, 504]) expect(classifyStatus(code)).toBe('unknown');
  });

  it('strips an anchor, so a deep link still names the file', () => {
    expect(
      ownRepoPath(
        'https://github.com/Smarter-Poker/Smarter-Poker-Club-Arena/blob/main/docs/a.md#section'
      )
    ).toBe('docs/a.md');
  });

  it('every runbook link into this repository names a file that exists', () => {
    const missing: string[] = [];
    for (const [url, owners] of declaredRunbookUrls()) {
      const rel = ownRepoPath(url);
      if (!rel) continue;
      if (!existsSync(join(ROOT, rel))) missing.push(`${rel} <- ${owners.join(', ')}`);
    }
    expect(missing, `runbook documents named by a rule but absent:\n${missing.join('\n')}`).toEqual(
      []
    );
  });

  it('every repo-relative runbook names a file that exists', () => {
    const missing: string[] = [];
    for (const [target, owners] of declaredRunbooks()) {
      if (/^https?:\/\//.test(target)) continue;
      if (!existsSync(join(ROOT, target))) missing.push(`${target} <- ${owners.join(', ')}`);
    }
    expect(missing, `runbook documents named by a rule but absent:\n${missing.join('\n')}`).toEqual(
      []
    );
  });

  it('no rule points at monitor.smarter.poker, a host nothing serves', () => {
    // Measured 2026-09-18 and again 2026-09-26: every path under
    // https://monitor.smarter.poker/runbooks/ answers 404 from Vercel's
    // wildcard. Twenty-two rules pointed there; they now point at docs/runbooks/.
    const dead = [...declaredRunbookUrls()]
      .filter(([url]) => /^https?:\/\/monitor\.smarter\.poker\//.test(url))
      .map(([url, owners]) => `${url} <- ${owners.join(', ')}`);
    expect(dead).toEqual([]);
  });

  it('finds the rule files it is supposed to be reading', () => {
    // A parser that silently matches nothing would make every assertion above
    // vacuous - the failure mode this repository has been bitten by twice.
    // It counts every runbook target: since 2026-09-26 almost none are http(s).
    expect(declaredRunbooks().size).toBeGreaterThan(5);
    expect(readdirSync(MON).filter((n) => /\.ya?ml$/.test(n)).length).toBeGreaterThan(3);
  });

  // EXPLICIT BUDGET (2026-10-19). This case spawns check-monitoring-drift.mjs,
  // which matches every alert rule's metrics against the engine's producer
  // source. Measured on a 2-core box: 1.7 s for the script alone, 2.2 s for
  // this case inside vitest, 44% of the 5 s default. That is the script's own
  // work, not repeated work in this file, so the case gets a budget about nine
  // times the measurement rather than sharing the default ceiling
  // (CLAUDE.md 10.86 rule 4).
  it(
    'the drift check states what it did not fetch, rather than claiming every runbook resolves',
    {
      timeout: 20_000,
    },
    () => {
      // Asserted on what the script PRINTS, not on its source: the source also
      // contains that phrase inside the comment explaining why it was wrong.
      const out = execFileSync(
        process.execPath,
        [join(ROOT, 'scripts/ci/check-monitoring-drift.mjs')],
        {
          encoding: 'utf8',
          cwd: ROOT,
        }
      );
      expect(out).toMatch(/every repo-relative runbook resolves/);
      expect(out).not.toMatch(/non-empty; every metric[^\n]*; every runbook resolves/);
      expect(out).toMatch(/runbook URL\(s\) on \d+ rule\(s\) are http\(s\) and were NOT fetched/);
    }
  );
});
