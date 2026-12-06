#!/usr/bin/env node
/**
 * A MIGRATION-WINDOW RELEASE VERIFIES ACCESS BEFORE THE WINDOW OPENS AND
 * RECORDS EVERY STEP ACTIONABLY (2026-12-05).
 *
 * On December 4 at 7:10 p.m. Chicago, a scheduled follow-up for PR #12683
 * (migration 20261204172049) ran while the Migration merge window was open,
 * finished marked "requires user action", produced no merge receipt, had no
 * next run scheduled, and did not identify which step failed. Two gaps caused
 * that outcome:
 *   1. Session merge/auto-merge access (including exported GH_TOKEN/GITHUB_TOKEN
 *      shadowing gh's keychain login on the Ops Mac, PUBLISHING.md line 117, or
 *      a cloud token lacking mergePullRequest/enablePullRequestAutoMerge) was
 *      not verified before the window opened, and GitHub native auto-merge was
 *      not armed ahead of the window on the unchanged green commit.
 *   2. No single receipt recorded the PR head, gate verdict, merge result,
 *      installer result, first healthy probe, and - when operator action is
 *      genuinely required—the exact failed step, window deadline, and command
 *      while time remains to take it.
 *
 * This CLI is an explicit, bounded command (never a daemon, cron, watcher or
 * polling loop; HARDENING.md):
 *   node scripts/ci/arm-migration-merge-window.mjs arm <pr> [--repo owner/repo] [--receipt path] [--dry-run]
 *   node scripts/ci/arm-migration-merge-window.mjs verify <pr> [--repo owner/repo] [--receipt path] [--probe-json json]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { declaredCutoverCadence } from './release-freeze-admission.mjs';
import {
  MERGE_WINDOW_CONTEXT,
  chicagoTime,
  mergeWindowCloses,
  mergeWindowOpen,
  nextMergeWindow,
  ordinaryMigrations,
} from './migration-merge-window.mjs';
import { controlLists, releaseControlChanges } from './release-control-paths.mjs';

const MINUTE_MS = 60_000;
const GOOD_CONCLUSIONS = new Set(['success', 'skipped', 'neutral']);
const GOOD_STATUS_STATES = new Set(['SUCCESS']);

/** Build a clean environment for `gh` so exported read-only tokens never shadow `gh` keychain auth. */
export function sanitizedGhEnv(baseEnv = process.env) {
  const shadowed = Boolean(baseEnv.GH_TOKEN || baseEnv.GITHUB_TOKEN);
  const env = { ...baseEnv };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  return { env, shadowedEnvTokenCleared: shadowed };
}

/**
 * Split `curl -D -` output (which may include HTTP/1.1 100 Continue or 302
 * redirect header blocks when `-L` is set) into the final HTTP response's
 * Link header and body.
 */
export function splitCurlHeaderAndBody(raw) {
  let rest = String(raw ?? '');
  let lastHeaders = '';
  while (/^HTTP\/\d(?:\.\d)?\s+\d{3}\b/i.test(rest)) {
    const crlf = rest.indexOf('\r\n\r\n');
    const lf = rest.indexOf('\n\n');
    let sep = -1;
    let step = 0;
    if (crlf !== -1 && (lf === -1 || crlf < lf)) {
      sep = crlf;
      step = 4;
    } else if (lf !== -1) {
      sep = lf;
      step = 2;
    }
    if (sep === -1) break;
    lastHeaders = rest.slice(0, sep);
    rest = rest.slice(sep + step);
  }
  const linkLines = [];
  for (const line of lastHeaders.split(/\r?\n/)) {
    const m = line.match(/^link:\s*(.+)$/i);
    if (m) linkLines.push(m[1].trim());
  }
  return { linkHeader: linkLines.join(', '), body: rest };
}

/**
 * Paginate GitHub REST GET responses over `Link: <url>; rel="next"` up to a
 * bounded page limit so `--paginate --slurp` on macOS proxy fallback never
 * truncates commits with more than 100 check runs.
 */
export function paginateCurlApi(
  fetchWithHeaders,
  { url, accept = 'application/vnd.github+json', paginate = false, slurp = false, maxPages = 25 }
) {
  if (!paginate) {
    const { body } = fetchWithHeaders('GET', url, null, accept);
    return slurp ? `[${body}]` : body;
  }
  const pages = [];
  let nextUrl = url;
  for (let page = 0; nextUrl && page < maxPages; page += 1) {
    const { body, linkHeader } = fetchWithHeaders('GET', nextUrl, null, accept);
    pages.push(body);
    const nextMatch = String(linkHeader ?? '').match(/<([^>]+)>;\s*rel="next"/i);
    nextUrl = nextMatch ? nextMatch[1] : null;
  }
  if (nextUrl) {
    throw new Error(`GitHub API pagination exceeded ${maxPages} pages starting from ${url}`);
  }
  return slurp ? `[${pages.join(',')}]` : pages.join('\n');
}

/** Default runner calling `gh` with stripped shell tokens and proxy-CA curl fallback; never prints secret values. */
export function createDefaultRunner(baseEnv = process.env) {
  const { env, shadowedEnvTokenCleared } = sanitizedGhEnv(baseEnv);
  let cachedToken = null;
  const getToken = () => {
    if (!cachedToken) {
      cachedToken = execFileSync('gh', ['auth', 'token'], {
        env: { ...env, PATH: `/opt/homebrew/bin:${env.PATH ?? ''}` },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 15_000,
      }).trim();
    }
    return cachedToken;
  };
  const curlWithHeaders = (method, url, bodyObj = null, accept = 'application/vnd.github+json') => {
    const token = getToken();
    const curlArgs = [
      '-fsSL',
      '-D',
      '-',
      '-X',
      method,
      '--config',
      '-',
      '-H',
      `Accept: ${accept}`,
      '-H',
      'User-Agent: club-arena-arm-migration-merge-window',
      '-H',
      'X-GitHub-Api-Version: 2022-11-28',
    ];
    let configStdin = `header = "Authorization: Bearer ${token}"\n`;
    let bodyTmp = null;
    if (bodyObj !== null) {
      const externalTmp = baseEnv.TMPDIR && String(baseEnv.TMPDIR).startsWith('/Volumes/') ? baseEnv.TMPDIR : null;
      if (externalTmp) {
        bodyTmp = resolve(
          externalTmp,
          `arm-win-req-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`
        );
        writeFileSync(bodyTmp, JSON.stringify(bodyObj), { encoding: 'utf8', mode: 0o600 });
        curlArgs.push('-H', 'Content-Type: application/json', '--data-binary', `@${bodyTmp}`);
      } else {
        const escaped = JSON.stringify(bodyObj).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        configStdin += `data-binary = "${escaped}"\n`;
        curlArgs.push('-H', 'Content-Type: application/json');
      }
    }
    curlArgs.push(url);
    try {
      const raw = execFileSync('curl', curlArgs, {
        env,
        input: configStdin,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: 60_000,
      });
      return splitCurlHeaderAndBody(raw);
    } finally {
      if (bodyTmp) {
        try {
          unlinkSync(bodyTmp);
        } catch {
          // ignore cleanup failure
        }
      }
    }
  };
  const curlJson = (method, url, bodyObj = null, accept = 'application/vnd.github+json') =>
    curlWithHeaders(method, url, bodyObj, accept).body;

  return {
    shadowedEnvTokenCleared,
    gh(args, timeoutMs = 60_000) {
      try {
        return execFileSync('gh', args, {
          env: { ...env, PATH: `/opt/homebrew/bin:${env.PATH ?? ''}` },
          encoding: 'utf8',
          maxBuffer: 32 * 1024 * 1024,
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: timeoutMs,
        });
      } catch (err) {
        const stderr = String(err?.stderr ?? err?.message ?? '');
        if (!/certificate is not trusted|x509:/i.test(stderr)) throw err;
        // Go's crypto/x509 on macOS ignores SSL_CERT_FILE/CURL_CA_BUNDLE behind HTTPS_PROXY;
        // perform the identical GitHub API call via curl, which honors CURL_CA_BUNDLE.
        if (args[0] === 'api' && args[1] === 'graphql') {
          let query = '';
          const variables = {};
          for (let i = 2; i < args.length; i += 1) {
            if (args[i] === '-f' && args[i + 1]?.startsWith('query=')) {
              query = args[i + 1].slice('query='.length);
              i += 1;
            } else if (args[i] === '-F' && args[i + 1]?.includes('=')) {
              const eq = args[i + 1].indexOf('=');
              const k = args[i + 1].slice(0, eq);
              const v = args[i + 1].slice(eq + 1);
              variables[k] = /^\d+$/.test(v) ? Number(v) : v;
              i += 1;
            }
          }
          const resp = curlJson('POST', 'https://api.github.com/graphql', { query, variables });
          const parsed = JSON.parse(resp);
          if (parsed.errors?.length) {
            throw new Error(parsed.errors.map((e) => e.message).join('; '));
          }
          return resp;
        }
        if (args[0] === 'api') {
          const rawAccept = args.includes('Accept: application/vnd.github.raw')
            ? 'application/vnd.github.raw'
            : 'application/vnd.github+json';
          const pathArg = args[args.length - 1];
          const startUrl = pathArg.startsWith('http')
            ? pathArg
            : `https://api.github.com/${pathArg.replace(/^\//, '')}`;
          return paginateCurlApi(curlWithHeaders, {
            url: startUrl,
            accept: rawAccept,
            paginate: args.includes('--paginate'),
            slurp: args.includes('--slurp'),
          });
        }
        if (args[0] === 'pr' && args[1] === 'merge') {
          const prNum = Number(args[2]);
          const repoIdx = args.indexOf('--repo');
          const repoSlug = repoIdx >= 0 ? args[repoIdx + 1] : '';
          const shaIdx = args.indexOf('--match-head-commit');
          const sha = shaIdx >= 0 ? args[shaIdx + 1] : '';
          if (args.includes('--auto')) {
            const [owner, name] = repoSlug.split('/');
            const idResp = JSON.parse(
              curlJson('POST', 'https://api.github.com/graphql', {
                query: 'query($o:String!,$n:String!,$p:Int!){repository(owner:$o,name:$n){pullRequest(number:$p){id}}}',
                variables: { o: owner, n: name, p: prNum },
              })
            );
            const prId = idResp?.data?.repository?.pullRequest?.id;
            if (!prId) throw new Error(`Could not resolve node id for PR #${prNum}`);
            const mutResp = JSON.parse(
              curlJson('POST', 'https://api.github.com/graphql', {
                query:
                  'mutation($id:ID!,$oid:GitObjectID!){enablePullRequestAutoMerge(input:{pullRequestId:$id,mergeMethod:SQUASH,expectedHeadOid:$oid}){pullRequest{autoMergeRequest{enabledAt}}}}',
                variables: { id: prId, oid: sha },
              })
            );
            if (mutResp.errors?.length) {
              throw new Error(mutResp.errors.map((e) => e.message).join('; '));
            }
            return JSON.stringify(mutResp);
          }
          return curlJson('PUT', `https://api.github.com/repos/${repoSlug}/pulls/${prNum}/merge`, {
            merge_method: 'squash',
            sha,
          });
        }
        throw err;
      }
    },
  };
}

/** Compute the current or upcoming migration merge window and remaining minutes. */
export function computeWindowStatus(nowMs, cadence = declaredCutoverCadence()) {
  if (!Number.isFinite(nowMs)) throw new Error('nowMs must be a finite epoch millisecond');
  const openNow = mergeWindowOpen(nowMs, cadence);
  if (openNow) {
    let openAt = Math.floor(nowMs / MINUTE_MS) * MINUTE_MS;
    while (mergeWindowOpen(openAt - MINUTE_MS, cadence)) openAt -= MINUTE_MS;
    const closesAt = mergeWindowCloses(nowMs, cadence);
    const nextAfterClose = nextMergeWindow(closesAt + MINUTE_MS, cadence);
    const nextClosesAt = nextAfterClose !== null ? mergeWindowCloses(nextAfterClose, cadence) : null;
    return {
      openNow: true,
      openAt: new Date(openAt).toISOString(),
      closesAt: new Date(closesAt).toISOString(),
      chicago: `${chicagoTime(openAt)} to ${chicagoTime(closesAt)}`,
      closesChicago: chicagoTime(closesAt),
      minutesUntilOpen: 0,
      minutesUntilClose: Number(Math.max(0, (closesAt - nowMs) / MINUTE_MS).toFixed(1)),
      nextWindowChicago:
        nextAfterClose !== null && nextClosesAt !== null
          ? `${chicagoTime(nextAfterClose)} to ${chicagoTime(nextClosesAt)}`
          : null,
    };
  }
  const nextOpen = nextMergeWindow(nowMs, cadence);
  const nextCloses = nextOpen !== null ? mergeWindowCloses(nextOpen, cadence) : null;
  return {
    openNow: false,
    openAt: nextOpen !== null ? new Date(nextOpen).toISOString() : null,
    closesAt: nextCloses !== null ? new Date(nextCloses).toISOString() : null,
    chicago:
      nextOpen !== null && nextCloses !== null
        ? `${chicagoTime(nextOpen)} to ${chicagoTime(nextCloses)}`
        : null,
    closesChicago: nextCloses !== null ? chicagoTime(nextCloses) : null,
    minutesUntilOpen:
      nextOpen !== null ? Number(Math.max(0, (nextOpen - nowMs) / MINUTE_MS).toFixed(1)) : null,
    minutesUntilClose:
      nextCloses !== null ? Number(Math.max(0, (nextCloses - nowMs) / MINUTE_MS).toFixed(1)) : null,
    nextWindowChicago:
      nextOpen !== null && nextCloses !== null
        ? `${chicagoTime(nextOpen)} to ${chicagoTime(nextCloses)}`
        : null,
  };
}

/**
 * Evaluate PR checks on the exact head SHA so existing passing checks are reused
 * without re-pushing or repeating suites. Separates the Migration merge window
 * status from real check failures.
 */
export function evaluateGateVerdict({
  isDraft = false,
  mergeable = 'MERGEABLE',
  checkRuns = [],
  statusContexts = [],
  requiresWindowGate = true,
}) {
  if (isDraft) {
    return {
      state: 'draft',
      reusedChecksOnHead: false,
      passedCount: 0,
      skippedCount: 0,
      failingChecks: [],
      pendingChecks: [],
      windowGate: { state: 'held', description: 'Pull request is still a draft' },
    };
  }
  if (mergeable === 'CONFLICTING') {
    return {
      state: 'dirty',
      reusedChecksOnHead: false,
      passedCount: 0,
      skippedCount: 0,
      failingChecks: [],
      pendingChecks: [],
      windowGate: { state: 'blocked', description: 'Branch has merge conflicts with main' },
    };
  }

  let passedCount = 0;
  let skippedCount = 0;
  const failingChecks = [];
  const pendingChecks = [];
  let windowGate = { state: 'missing', description: null };

  // Deduplicate check runs by name, keeping newest id/completedAt per check name.
  const latestRuns = new Map();
  for (const run of checkRuns) {
    const prev = latestRuns.get(run.name);
    if (!prev || Number(run.id ?? 0) >= Number(prev.id ?? 0)) {
      latestRuns.set(run.name, run);
    }
  }
  for (const run of latestRuns.values()) {
    if (run.status !== 'completed') {
      pendingChecks.push(run.name);
      continue;
    }
    const conclusion = String(run.conclusion ?? '').toLowerCase();
    if (conclusion === 'success') passedCount += 1;
    else if (conclusion === 'skipped' || conclusion === 'neutral') skippedCount += 1;
    else if (!GOOD_CONCLUSIONS.has(conclusion)) failingChecks.push(`${run.name} (${conclusion || 'failed'})`);
  }

  // Deduplicate commit statuses by context.
  const latestStatuses = new Map();
  for (const ctx of statusContexts) {
    if (!latestStatuses.has(ctx.context)) latestStatuses.set(ctx.context, ctx);
  }
  for (const ctx of latestStatuses.values()) {
    const st = String(ctx.state ?? '').toUpperCase();
    if (ctx.context === MERGE_WINDOW_CONTEXT) {
      windowGate = { state: st.toLowerCase(), description: ctx.description ?? null };
      continue;
    }
    if (st === 'PENDING') {
      pendingChecks.push(ctx.context);
    } else if (GOOD_STATUS_STATES.has(st)) {
      passedCount += 1;
    } else {
      failingChecks.push(`${ctx.context} (${st.toLowerCase()})`);
    }
  }

  if (failingChecks.length > 0) {
    return {
      state: 'failed_checks',
      reusedChecksOnHead: false,
      passedCount,
      skippedCount,
      failingChecks: failingChecks.sort(),
      pendingChecks: pendingChecks.sort(),
      windowGate,
    };
  }

  if (pendingChecks.length > 0) {
    return {
      state: 'running',
      reusedChecksOnHead: passedCount > 0,
      passedCount,
      skippedCount,
      failingChecks: [],
      pendingChecks: pendingChecks.sort(),
      windowGate,
    };
  }

  if (windowGate.state === 'success' || (!requiresWindowGate && windowGate.state === 'missing')) {
    return {
      state: 'ready_now',
      reusedChecksOnHead: passedCount > 0,
      passedCount,
      skippedCount,
      failingChecks: [],
      pendingChecks: [],
      windowGate,
    };
  }

  return {
    state: 'ready_for_window',
    reusedChecksOnHead: passedCount > 0,
    passedCount,
    skippedCount,
    failingChecks: [],
    pendingChecks: [],
    windowGate,
  };
}

/**
 * Construct a concrete, step-named remediation record so a release never ends
 * with an unattributed "requires user action".
 */
export function buildActionableFailure({
  failedStep,
  reason,
  repo,
  prNumber,
  headSha,
  windowStatus,
  preferAutoMerge = false,
  customCommand = null,
}) {
  if (!failedStep || typeof failedStep !== 'string') {
    throw new Error('failedStep is required for every actionable failure');
  }
  const mergeFlags = preferAutoMerge
    ? `--auto --squash --match-head-commit ${headSha}`
    : `--squash --match-head-commit ${headSha}`;
  const exactCommand =
    customCommand ??
    `env -u GH_TOKEN -u GITHUB_TOKEN gh pr merge ${prNumber} --repo ${repo} ${mergeFlags}`;
  const deadlineChicago = windowStatus?.closesChicago ?? null;
  const urgency = windowStatus?.openNow
    ? `Window is OPEN now and closes at ${deadlineChicago} (${windowStatus.minutesUntilClose} min left)`
    : windowStatus?.chicago
      ? `Next window is ${windowStatus.chicago} (opens in ${windowStatus.minutesUntilOpen} min)`
      : 'No open window computed';
  return {
    needed: true,
    failedStep,
    deadlineChicago,
    windowSummary: urgency,
    reason: String(reason ?? '').trim() || 'step could not complete automatically',
    reusesExistingChecksOnHead: headSha,
    exactCommand,
  };
}

/** Decide what `arm` should do before or during a window. */
export function planWindowAction({ pr, access, gateVerdict, windowStatus }) {
  if (pr.merged) {
    return { action: 'already_merged', requiredAction: { needed: false } };
  }
  if (gateVerdict.state === 'draft') {
    return {
      action: 'blocked',
      requiredAction: buildActionableFailure({
        failedStep: 'gate_verdict_draft',
        reason: `PR #${pr.number} is still marked as draft`,
        repo: pr.repo,
        prNumber: pr.number,
        headSha: pr.headSha,
        windowStatus,
        customCommand: `env -u GH_TOKEN -u GITHUB_TOKEN gh pr ready ${pr.number} --repo ${pr.repo}`,
      }),
    };
  }
  if (gateVerdict.state === 'dirty') {
    return {
      action: 'blocked',
      requiredAction: buildActionableFailure({
        failedStep: 'gate_verdict_conflict',
        reason: `PR #${pr.number} has merge conflicts with main`,
        repo: pr.repo,
        prNumber: pr.number,
        headSha: pr.headSha,
        windowStatus,
        customCommand: `git fetch origin main && git merge origin/main # resolve conflicts in owned worktree and push via scripts/agent-push.sh`,
      }),
    };
  }
  if (gateVerdict.state === 'failed_checks') {
    return {
      action: 'blocked',
      requiredAction: buildActionableFailure({
        failedStep: 'gate_verdict_failed_checks',
        reason: `Failing checks on ${pr.headSha.slice(0, 10)}: ${gateVerdict.failingChecks.join(', ')}`,
        repo: pr.repo,
        prNumber: pr.number,
        headSha: pr.headSha,
        windowStatus,
        customCommand: `node scripts/ci/pr-status.mjs ${pr.number} --log`,
      }),
    };
  }

  // Merge immediately if the window is open AND the window status on GitHub is green AND all checks passed.
  if (windowStatus.openNow && gateVerdict.state === 'ready_now') {
    if (!access.canMerge) {
      return {
        action: 'requires_action',
        requiredAction: buildActionableFailure({
          failedStep: 'merge_access',
          reason:
            access.reason ||
            `Current GitHub identity (${access.authenticatedLogin || 'unknown'}) lacks mergePullRequest permission on ${pr.repo}`,
          repo: pr.repo,
          prNumber: pr.number,
          headSha: pr.headSha,
          windowStatus,
          preferAutoMerge: false,
        }),
      };
    }
    return { action: 'merge_now', requiredAction: { needed: false } };
  }

  // Window is open by the clock, all other checks passed, but Migration merge window status has not flipped green yet.
  // Arm auto-merge AND surface the keeper trigger if needed.
  if (pr.autoMergeEnabledAt) {
    return { action: 'auto_merge_already_armed', requiredAction: { needed: false } };
  }

  if (!access.canEnableAutoMerge) {
    return {
      action: 'requires_action',
      requiredAction: buildActionableFailure({
        failedStep: 'arm_auto_merge_access',
        reason:
          access.reason ||
          `Current GitHub identity (${access.authenticatedLogin || 'unknown'}) cannot enable auto-merge on ${pr.repo} before the window opens`,
        repo: pr.repo,
        prNumber: pr.number,
        headSha: pr.headSha,
        windowStatus,
        preferAutoMerge: true,
      }),
    };
  }

  return { action: 'arm_auto_merge', requiredAction: { needed: false } };
}

/** Summarize Dispatch Merged Migrations and Apply Merged Migration workflow runs for a merged PR. */
export function summarizeInstallerRuns({
  merged,
  mergedAt = null,
  prNumber = null,
  mergeCommitSha = null,
  ordinaryMigrationPaths = [],
  dispatchRuns = [],
  applyRuns = [],
}) {
  if (!merged) {
    return {
      status: 'not_merged',
      dispatchRunId: null,
      dispatchConclusion: null,
      applyRuns: [],
      installedMigrations: [],
      failedMigrations: [],
    };
  }
  if (ordinaryMigrationPaths.length === 0) {
    return {
      status: 'not_applicable',
      dispatchRunId: null,
      dispatchConclusion: null,
      applyRuns: [],
      installedMigrations: [],
      failedMigrations: [],
    };
  }

  const mergedMs = Date.parse(mergedAt ?? '');
  const matchingDispatch =
    dispatchRuns.find((r) =>
      Array.isArray(r.pull_requests) && prNumber !== null
        ? r.pull_requests.some((p) => Number(p.number) === Number(prNumber))
        : false
    ) ??
    dispatchRuns.find((r) => mergeCommitSha && r.head_sha === mergeCommitSha) ??
    dispatchRuns.find((r) => {
      if (r.conclusion === 'skipped') return false;
      const createdMs = Date.parse(r.created_at ?? '');
      return Number.isFinite(mergedMs) && Number.isFinite(createdMs)
        ? createdMs >= mergedMs - 10_000 && createdMs <= mergedMs + 5 * MINUTE_MS
        : false;
    }) ??
    null;

  const migrationNames = ordinaryMigrationPaths.map((p) => p.replace(/^supabase\/migrations\//, ''));
  const perMigration = migrationNames.map((file) => {
    const version = file.slice(0, 14);
    const match = applyRuns.find(
      (r) =>
        String(r.display_title ?? r.name ?? '').includes(file) ||
        String(r.display_title ?? r.name ?? '').includes(version)
    );
    return {
      migration: file,
      version,
      runId: match?.id ?? null,
      status: match?.status ?? 'not_found',
      conclusion: match?.conclusion ?? null,
      url: match?.html_url ?? null,
    };
  });

  const installedMigrations = perMigration
    .filter((m) => m.status === 'completed' && m.conclusion === 'success')
    .map((m) => m.migration);
  const failedMigrations = perMigration
    .filter((m) => m.status === 'completed' && m.conclusion && !GOOD_CONCLUSIONS.has(m.conclusion.toLowerCase()))
    .map((m) => m.migration);
  const dispatchFailed =
    matchingDispatch &&
    matchingDispatch.status === 'completed' &&
    matchingDispatch.conclusion &&
    !GOOD_CONCLUSIONS.has(String(matchingDispatch.conclusion).toLowerCase());

  let status = 'pending';
  if (failedMigrations.length > 0) status = 'failed';
  else if (installedMigrations.length === migrationNames.length) status = 'installed';
  else if (dispatchFailed) status = 'failed';

  return {
    status,
    dispatchRunId: matchingDispatch?.id ?? null,
    dispatchConclusion: matchingDispatch?.conclusion ?? null,
    applyRuns: perMigration,
    installedMigrations,
    failedMigrations,
  };
}

function writeReceiptAtomic(receiptPath, receipt) {
  if (!receiptPath) return;
  const full = resolve(receiptPath);
  mkdirSync(dirname(full), { recursive: true });
  const tmp = `${full}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  renameSync(tmp, full);
}

const PR_DETAIL_QUERY = `query($owner:String!,$name:String!,$number:Int!){
  viewer { login }
  repository(owner:$owner,name:$name){
    allowAutoMerge: autoMergeAllowed
    viewerPermission
    pullRequest(number:$number){
      number
      title
      state
      merged
      mergedAt
      mergeCommit { oid }
      isDraft
      mergeable
      mergeStateStatus
      headRefOid
      baseRefName
      body
      viewerCanMergeAsAdmin
      viewerCanEnableAutoMerge
      viewerCanUpdate
      autoMergeRequest { enabledAt mergeMethod }
      labels(first:30){ nodes { name } }
      files(first:100){ pageInfo { hasNextPage } nodes { path changeType } }
      commits(last:1){
        nodes {
          commit {
            status {
              contexts { context state description }
            }
          }
        }
      }
    }
  }
}`;

/** Read PR, viewer permissions, check runs, and workflow runs through the injected runner. */
export function fetchReleaseSnapshot(runner, { repo, prNumber }) {
  const [owner, name] = repo.split('/');
  const gql = JSON.parse(
    runner.gh([
      'api',
      'graphql',
      '-f',
      `query=${PR_DETAIL_QUERY}`,
      '-F',
      `owner=${owner}`,
      '-F',
      `name=${name}`,
      '-F',
      `number=${prNumber}`,
    ])
  );
  const viewerLogin = gql?.data?.viewer?.login ?? null;
  const repoNode = gql?.data?.repository;
  const prNode = repoNode?.pullRequest;
  if (!prNode) throw new Error(`Pull request #${prNumber} not found in ${repo}`);

  const headSha = prNode.headRefOid;
  const checkRunsPages = JSON.parse(
    runner.gh(['api', '--paginate', '--slurp', `repos/${repo}/commits/${headSha}/check-runs?per_page=100`])
  );
  const checkRuns = checkRunsPages.flatMap((p) => p.check_runs ?? []);
  const statusContexts = prNode.commits?.nodes?.[0]?.commit?.status?.contexts ?? [];

  let rawFiles = prNode.files?.nodes ?? [];
  if (prNode.files?.pageInfo?.hasNextPage) {
    const filePages = JSON.parse(
      runner.gh(['api', '--paginate', '--slurp', `repos/${repo}/pulls/${prNumber}/files?per_page=100`])
    );
    rawFiles = filePages.flatMap((page) =>
      (Array.isArray(page) ? page : []).map((f) => ({
        path: f.filename,
        changeType: String(f.status ?? 'MODIFIED').toUpperCase() === 'REMOVED' ? 'DELETED' : String(f.status ?? 'MODIFIED').toUpperCase(),
      }))
    );
  }
  const filesWithSql = rawFiles.map((f) => {
    if (!/^supabase\/migrations\/[^/]+\.sql$/.test(f.path) || f.changeType === 'DELETED') return f;
    try {
      const sql = runner.gh([
        'api',
        '-H',
        'Accept: application/vnd.github.raw',
        `repos/${repo}/contents/${f.path}?ref=${headSha}`,
      ]);
      return { ...f, sql };
    } catch {
      return f;
    }
  });

  const ordinary = ordinaryMigrations(filesWithSql);
  const controls = releaseControlChanges(filesWithSql, controlLists());
  const writePermission = ['ADMIN', 'MAINTAIN', 'WRITE'].includes(String(repoNode?.viewerPermission ?? ''));

  let dispatchRuns = [];
  let applyRuns = [];
  if (prNode.merged && ordinary.length > 0) {
    try {
      const d = JSON.parse(
        runner.gh(['api', `repos/${repo}/actions/workflows/dispatch-merged-migrations.yml/runs?per_page=15`])
      );
      dispatchRuns = d.workflow_runs ?? [];
      const a = JSON.parse(
        runner.gh(['api', `repos/${repo}/actions/workflows/apply-merged-migration.yml/runs?per_page=30`])
      );
      applyRuns = a.workflow_runs ?? [];
    } catch {
      // Leave installer runs empty so status stays pending/unknown rather than fabricated.
    }
  }

  return {
    pr: {
      repo,
      number: prNode.number,
      title: prNode.title,
      state: prNode.state,
      merged: Boolean(prNode.merged),
      mergedAt: prNode.mergedAt ?? null,
      mergeCommitSha: prNode.mergeCommit?.oid ?? null,
      isDraft: Boolean(prNode.isDraft),
      mergeable: prNode.mergeable,
      mergeStateStatus: prNode.mergeStateStatus,
      headSha,
      baseRefName: prNode.baseRefName,
      autoMergeEnabledAt: prNode.autoMergeRequest?.enabledAt ?? null,
      ordinaryMigrations: ordinary,
      releaseControlPaths: controls,
    },
    access: {
      authenticatedLogin: viewerLogin,
      viewerPermission: repoNode?.viewerPermission ?? null,
      shadowedEnvTokenCleared: Boolean(runner.shadowedEnvTokenCleared),
      canMerge: writePermission || Boolean(prNode.viewerCanMergeAsAdmin),
      canEnableAutoMerge:
        Boolean(repoNode?.allowAutoMerge) && (writePermission || Boolean(prNode.viewerCanEnableAutoMerge)),
    },
    checkRuns,
    statusContexts,
    dispatchRuns,
    applyRuns,
  };
}

/** Execute `arm` or `verify` and emit a complete structured receipt. */
export function executeWindowRelease({
  mode,
  repo,
  prNumber,
  runner = createDefaultRunner(),
  nowMs = Date.now(),
  cadence = declaredCutoverCadence(),
  dryRun = false,
  probeObservation = null,
  receiptPath = null,
}) {
  const snapshot = fetchReleaseSnapshot(runner, { repo, prNumber });
  const windowStatus = computeWindowStatus(nowMs, cadence);
  const gateVerdict = evaluateGateVerdict({
    isDraft: snapshot.pr.isDraft,
    mergeable: snapshot.pr.mergeable,
    checkRuns: snapshot.checkRuns,
    statusContexts: snapshot.statusContexts,
    requiresWindowGate: snapshot.pr.ordinaryMigrations.length > 0,
  });

  const access = {
    ...snapshot.access,
    verifiedAt: new Date(nowMs).toISOString(),
    verifiedBeforeWindow: !windowStatus.openNow,
  };

  let mergeResult = {
    status: snapshot.pr.merged
      ? 'merged'
      : snapshot.pr.autoMergeEnabledAt
        ? 'auto_merge_armed'
        : 'not_merged',
    mergeCommitSha: snapshot.pr.mergeCommitSha,
    mergedAt: snapshot.pr.mergedAt,
    autoMergeEnabledAt: snapshot.pr.autoMergeEnabledAt,
    dryRun,
  };
  let requiredAction = { needed: false };

  if (mode === 'arm') {
    const plan = planWindowAction({
      pr: snapshot.pr,
      access,
      gateVerdict,
      windowStatus,
    });
    requiredAction = plan.requiredAction;

    if (plan.action === 'merge_now') {
      if (dryRun) {
        mergeResult = { ...mergeResult, status: 'dry_run_ready_to_merge' };
      } else {
        try {
          runner.gh([
            'pr',
            'merge',
            String(prNumber),
            '--repo',
            repo,
            '--squash',
            '--match-head-commit',
            snapshot.pr.headSha,
          ]);
          const after = fetchReleaseSnapshot(runner, { repo, prNumber });
          mergeResult = {
            status: after.pr.merged ? 'merged' : 'merge_requested',
            mergeCommitSha: after.pr.mergeCommitSha,
            mergedAt: after.pr.mergedAt,
            autoMergeEnabledAt: after.pr.autoMergeEnabledAt,
            dryRun: false,
          };
          snapshot.pr = after.pr;
          snapshot.dispatchRuns = after.dispatchRuns;
          snapshot.applyRuns = after.applyRuns;
        } catch (error) {
          const msg = String(error?.stderr || error?.message || error).trim().slice(0, 240);
          mergeResult = { ...mergeResult, status: 'requires_action' };
          requiredAction = buildActionableFailure({
            failedStep: 'protected_merge',
            reason: msg,
            repo,
            prNumber,
            headSha: snapshot.pr.headSha,
            windowStatus,
            preferAutoMerge: false,
          });
        }
      }
    } else if (plan.action === 'arm_auto_merge') {
      if (dryRun) {
        mergeResult = { ...mergeResult, status: 'dry_run_ready_to_arm' };
      } else {
        try {
          runner.gh([
            'pr',
            'merge',
            String(prNumber),
            '--repo',
            repo,
            '--auto',
            '--squash',
            '--match-head-commit',
            snapshot.pr.headSha,
          ]);
          const after = fetchReleaseSnapshot(runner, { repo, prNumber });
          mergeResult = {
            status: after.pr.merged
              ? 'merged'
              : after.pr.autoMergeEnabledAt
                ? 'auto_merge_armed'
                : 'requires_action',
            mergeCommitSha: after.pr.mergeCommitSha,
            mergedAt: after.pr.mergedAt,
            autoMergeEnabledAt: after.pr.autoMergeEnabledAt,
            dryRun: false,
          };
          if (mergeResult.status === 'requires_action') {
            requiredAction = buildActionableFailure({
              failedStep: 'arm_auto_merge_readback',
              reason: 'gh pr merge --auto returned 0, but autoMergeRequest was not enabled on readback',
              repo,
              prNumber,
              headSha: snapshot.pr.headSha,
              windowStatus,
              preferAutoMerge: true,
            });
          }
        } catch (error) {
          const msg = String(error?.stderr || error?.message || error).trim().slice(0, 240);
          mergeResult = { ...mergeResult, status: 'requires_action' };
          requiredAction = buildActionableFailure({
            failedStep: 'arm_auto_merge',
            reason: msg,
            repo,
            prNumber,
            headSha: snapshot.pr.headSha,
            windowStatus,
            preferAutoMerge: true,
          });
        }
      }
    } else if (plan.action === 'blocked' || plan.action === 'requires_action') {
      mergeResult = { ...mergeResult, status: plan.action };
    }
  }

  const installerResult = summarizeInstallerRuns({
    merged: snapshot.pr.merged,
    mergedAt: snapshot.pr.mergedAt,
    prNumber: snapshot.pr.number,
    mergeCommitSha: snapshot.pr.mergeCommitSha,
    ordinaryMigrationPaths: snapshot.pr.ordinaryMigrations,
    dispatchRuns: snapshot.dispatchRuns,
    applyRuns: snapshot.applyRuns,
  });

  if (mode === 'verify' && !requiredAction.needed) {
    if (!snapshot.pr.merged) {
      mergeResult = { ...mergeResult, status: snapshot.pr.autoMergeEnabledAt ? 'auto_merge_armed' : 'requires_action' };
      if (!snapshot.pr.autoMergeEnabledAt) {
        requiredAction = buildActionableFailure({
          failedStep: 'merge_not_completed',
          reason: `PR #${prNumber} is still open and auto-merge is not armed`,
          repo,
          prNumber,
          headSha: snapshot.pr.headSha,
          windowStatus,
          preferAutoMerge: !windowStatus.openNow,
        });
      }
    } else if (installerResult.status === 'failed') {
      const failedFile = installerResult.failedMigrations[0] ?? snapshot.pr.ordinaryMigrations[0] ?? '<migration>';
      requiredAction = buildActionableFailure({
        failedStep: 'apply_merged_migration',
        reason: `Installer failed for ${installerResult.failedMigrations.join(', ') || 'dispatch-merged-migrations'}`,
        repo,
        prNumber,
        headSha: snapshot.pr.headSha,
        windowStatus,
        customCommand: `env -u GH_TOKEN -u GITHUB_TOKEN gh workflow run apply-merged-migration.yml --repo ${repo} --ref main -f migration=${failedFile.replace(/^supabase\/migrations\//, '')} -f dry_run=true`,
      });
    }
  }

  const firstHealthyProbe = probeObservation
    ? {
        status: probeObservation.passed ? 'passed' : 'failed',
        observedAt: probeObservation.observedAt ?? new Date(nowMs).toISOString(),
        source: probeObservation.source ?? 'caller-supplied',
        detail: probeObservation.detail ?? null,
      }
    : {
        status: 'not_run',
        observedAt: null,
        source: null,
        detail: null,
      };

  if (firstHealthyProbe.status === 'failed' && !requiredAction.needed) {
    requiredAction = buildActionableFailure({
      failedStep: 'first_healthy_probe',
      reason: `Post-install probe failed: ${firstHealthyProbe.detail ?? 'unhealthy probe sample'}`,
      repo,
      prNumber,
      headSha: snapshot.pr.headSha,
      windowStatus,
      customCommand: `env -u GH_TOKEN -u GITHUB_TOKEN gh workflow run apply-merged-migration.yml --repo ${repo} --ref main -f migration=${(snapshot.pr.ordinaryMigrations[0] ?? '').replace(/^supabase\/migrations\//, '')} -f dry_run=true`,
    });
  }

  const receipt = {
    schemaVersion: 1,
    recordedAt: new Date(nowMs).toISOString(),
    mode,
    pr: {
      repo,
      number: snapshot.pr.number,
      headSha: snapshot.pr.headSha,
      ordinaryMigrations: snapshot.pr.ordinaryMigrations,
      releaseControlPaths: snapshot.pr.releaseControlPaths,
      reusedChecksOnHead: gateVerdict.reusedChecksOnHead,
    },
    window: windowStatus,
    access,
    gateVerdict,
    mergeResult,
    installerResult,
    firstHealthyProbe,
    requiredAction,
  };

  writeReceiptAtomic(receiptPath, receipt);
  return receipt;
}

function repoFromGitRemote() {
  try {
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const m = url.match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/);
    return m ? `${m[1]}/${m[2]}` : null;
  } catch {
    return null;
  }
}

function parseProbeOption(raw) {
  if (!raw) return null;
  const text = existsSync(raw) ? readFileSync(raw, 'utf8') : raw;
  const parsed = JSON.parse(text);
  if (typeof parsed.passed !== 'boolean') {
    throw new Error('--probe-json must contain boolean "passed"');
  }
  return parsed;
}

function main(argv) {
  const [mode, prArg, ...rest] = argv;
  if ((mode !== 'arm' && mode !== 'verify') || !/^\d+$/.test(String(prArg ?? ''))) {
    console.error(
      'usage: node scripts/ci/arm-migration-merge-window.mjs <arm|verify> <pr-number> [--repo owner/name] [--receipt path.json] [--probe-json json-or-file] [--dry-run]'
    );
    process.exit(2);
  }
  const argOf = (flag) => {
    const idx = rest.indexOf(flag);
    return idx >= 0 ? rest[idx + 1] : null;
  };
  const repo = argOf('--repo') || process.env.GITHUB_REPOSITORY || repoFromGitRemote();
  if (!repo) throw new Error('Repository could not be determined; pass --repo owner/name');
  const receiptPath = argOf('--receipt');
  const probeObservation = parseProbeOption(argOf('--probe-json'));
  const dryRun = rest.includes('--dry-run');

  const receipt = executeWindowRelease({
    mode,
    repo,
    prNumber: Number(prArg),
    dryRun,
    probeObservation,
    receiptPath,
  });

  console.log(JSON.stringify(receipt, null, 2));

  if (receipt.requiredAction.needed) {
    process.exitCode = 1;
  } else if (
    mode === 'verify' &&
    (receipt.mergeResult.status !== 'merged' ||
      (receipt.installerResult.status !== 'installed' && receipt.installerResult.status !== 'not_applicable'))
  ) {
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`[arm-migration-merge-window] ${error?.message ?? error}`);
    process.exit(1);
  }
}
