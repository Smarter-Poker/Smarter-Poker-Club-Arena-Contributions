#!/usr/bin/env node
// A LIVE CREDENTIAL NEVER LANDS IN THIS REPOSITORY (2026-12-02).
//
// This repository is PUBLIC. On 2026-08-22 (#191) the production Postgres
// superuser connection string, password inline, was committed in
// .github/workflows/run-sql.yml. It was removed on 2026-08-23 (#421), came
// back with a rescue squash on 2026-08-26 and was removed again the same day.
// Removing a file does not un-publish it: the value is in git history and in
// every clone and fork made since. The only real fix was rotation, and that
// password no longer opens any database login (verified 2026-12-02 against the
// SCRAM verifier of every login role on PokerIQ-Production; see
// .agent/audits/2026-12-02-public-repo-credential-exposure-closed.md).
//
// Nothing stopped it from landing in the first place. Before today the only
// guard was tests/no-literal-supabase-secrets.law.test.ts, which knows one
// shape (sb_secret_). This scanner knows the shapes that matter here and runs
// in three places so a credential is refused before it can be published:
//
//   1. .husky/pre-commit           node scripts/ci/live-credential-scan.mjs --staged
//   2. ci.yml "TypeScript Check"   node scripts/ci/live-credential-scan.mjs --diff BASE HEAD
//      (a REQUIRED check: a pull request that adds a credential cannot merge)
//   3. tests/a-live-credential-never-lands-in-a-tracked-file.law.test.ts
//      scans the whole tracked tree and proves every rule on fixtures.
//
// IT NEVER PRINTS A VALUE. A finding is the rule, the file and the line. A
// scanner that echoes the secret it found into a public CI log has published it
// a second time.
//
// A FALSE POSITIVE is fixed by making the fixture obviously synthetic (put
// fixture/synthetic/example/test in it, or use an .invalid/.test/.example
// host), not by weakening a rule. A real value that must be accepted is never
// accepted: rotate it.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// A value containing one of these is a fixture, not a credential.
const SYNTHETIC_WORD =
  /fixture|fake|synthetic|dummy|example|placeholder|redact|sample|changeme|change-me|invalid|canary|sentinel|not-a-|notreal|unrelated|bogus|wrong|stale|test|xxxx|aaaa|0000|1234|your[-_]|password|secret-/i;
// A value that is really a reference to where the secret lives.
const REFERENCE = /^\$|\$\{|\$\(|%\(|\{\{|<[^>]*>|^\[|^:|process\.env|secrets\.|env\./;

// Hosts that can only be local, private or reserved for documentation.
const LOCAL_HOST =
  /^(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|::1|\[::1\]|host\.docker\.internal|postgres|db|database|pg|supabase_db_[\w-]+|[\w.-]+\.(?:invalid|test|example|local|localhost|internal)|(?:[\w-]+\.)*example\.(?:com|org|net)|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)$/i;

const SB_SECRET_SYNTHETIC =
  /^sb_secret_(?:test|example|placeholder|current|certification)(?:[_-][A-Za-z0-9_-]+)?$/;

function looksSynthetic(value) {
  if (SYNTHETIC_WORD.test(value)) return true;
  // 'fffffff…', 'abababab…': a repeated pattern is a fixture.
  const tail = value.slice(-16);
  return new Set(tail).size <= 4;
}

function decodeJwtPayload(token) {
  try {
    const part = token.split('.')[1];
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

/** Each rule: id, what it means, and a test(match) -> boolean (true = real credential). */
export const RULES = [
  {
    id: 'postgres-url-with-inline-password',
    why: 'a database connection string with its password written in',
    pattern: /postgres(?:ql)?:\/\/([^:\s/@"'`]+):([^@\s"'`]{4,})@([^\s/"'`?:,)]+)/g,
    isReal: (m) => {
      const password = m[2];
      const host = m[3].toLowerCase();
      if (REFERENCE.test(password)) return false;
      // A single-label name ('private-host', 'db') cannot be a host on the internet.
      if (!host.includes('.') || LOCAL_HOST.test(host)) return false;
      return !looksSynthetic(password);
    },
  },
  {
    id: 'supabase-privileged-jwt',
    why: 'a Supabase service_role or admin JWT',
    pattern: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/g,
    isReal: (m) => {
      const payload = decodeJwtPayload(m[0]);
      if (!payload || typeof payload !== 'object') return false;
      const role = String(payload.role ?? '');
      if (!/^(?:service_role|supabase_admin|postgres)$/.test(role)) return false;
      const ref = String(payload.ref ?? '');
      return !looksSynthetic(ref) && !looksSynthetic(m[0]);
    },
  },
  {
    id: 'supabase-secret-key',
    why: 'a Supabase sb_secret_ server key',
    pattern: /\bsb_secret_[A-Za-z0-9_-]+/g,
    isReal: (m) => !SB_SECRET_SYNTHETIC.test(m[0]) && !looksSynthetic(m[0].slice(10)),
  },
  {
    id: 'supabase-management-token',
    why: 'a Supabase management (sbp_) access token',
    pattern: /\bsbp_[a-f0-9]{40}\b/g,
    isReal: (m) => !looksSynthetic(m[0].slice(4)),
  },
  {
    id: 'github-token',
    why: 'a GitHub token',
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{60,})\b/g,
    isReal: (m) => !looksSynthetic(m[0].slice(4)),
  },
  {
    id: 'aws-access-key',
    why: 'an AWS access key id',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    isReal: (m) => !/EXAMPLE/.test(m[0]) && !looksSynthetic(m[0].slice(4)),
  },
  {
    id: 'stripe-live-key',
    why: 'a Stripe live secret key',
    pattern: /\b[sr]k_live_[A-Za-z0-9]{20,}\b/g,
    isReal: (m) => !looksSynthetic(m[0].slice(8)),
  },
  {
    id: 'resend-api-key',
    why: 'a Resend API key',
    pattern: /\bre_[A-Za-z0-9]{8}_[A-Za-z0-9]{20,}\b/g,
    isReal: (m) => !looksSynthetic(m[0]),
  },
  {
    id: 'anthropic-or-openai-key',
    why: 'an AI provider API key',
    pattern: /\bsk-(?:ant-[A-Za-z0-9_-]{30,}|proj-[A-Za-z0-9_-]{40,})/g,
    isReal: (m) => !looksSynthetic(m[0].slice(7)),
  },
  {
    id: 'slack-token',
    why: 'a Slack token',
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{20,}/g,
    isReal: (m) => !looksSynthetic(m[0].slice(5)),
  },
  {
    id: 'private-key-block',
    why: 'a private key with its body',
    pattern:
      /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----\s*(?:\\n|\n)?\s*([A-Za-z0-9+/=]{64,})/g,
    isReal: (m) => !looksSynthetic(m[1]),
  },
];

/** Scan one text. Returns findings without values: [{ rule, why, line }]. */
export function scanText(text) {
  const findings = [];
  for (const rule of RULES) {
    rule.pattern.lastIndex = 0;
    for (const m of text.matchAll(rule.pattern)) {
      if (!rule.isReal(m)) continue;
      const line = text.slice(0, m.index).split('\n').length;
      findings.push({ rule: rule.id, why: rule.why, line });
    }
  }
  return findings;
}

// Never scan generated, vendored or binary content.
const SKIP_PATH = /(?:^|\/)(?:node_modules|dist|build|\.next)\/|\.(?:png|jpe?g|gif|webp|avif|ico|pdf|zip|gz|tgz|woff2?|ttf|otf|mp[34]|wav|ogg|webm|glb|bin|onnx|docx|xlsx|pptx|lock)$/i;

// A committed env file is refused by path, whatever it holds: .env, .env.local,
// .env.check, server/.env.production ... The August history held a committed
// .env.check. Templates (.env.example, .env.sample, .env.template) stay allowed.
const ENV_FILE = /(?:^|\/)\.env(?:\.[^/]+)?$/;
const ENV_TEMPLATE = /(?:^|\/)\.env\.(?:example|sample|template)$/i;
export function isCommittedEnvFile(path) {
  return ENV_FILE.test(path) && !ENV_TEMPLATE.test(path);
}
const ENV_FINDING = { rule: 'committed-env-file', why: 'env files hold live values; keep them untracked', line: 1 };

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 30 });
}

/** Added lines of a unified diff, grouped by file, keeping their new line numbers. */
export function addedLinesFromDiff(diff) {
  const files = new Map();
  let file = null;
  let lineNo = 0;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) {
      const p = raw.slice(4).trim();
      file = p === '/dev/null' ? null : p.replace(/^b\//, '');
      if (file && !files.has(file)) files.set(file, []);
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      lineNo = Number(hunk[1]);
      continue;
    }
    if (!file) continue;
    if (raw.startsWith('+')) {
      files.get(file).push({ lineNo, text: raw.slice(1) });
      lineNo += 1;
    } else if (!raw.startsWith('-') && !raw.startsWith('\\')) {
      lineNo += 1;
    }
  }
  return files;
}

/**
 * Scan only what a diff ADDS. Added lines are scanned as one block per file
 * (so a private key split over lines is still seen) and findings are mapped
 * back to their real line numbers.
 */
export function scanDiff(diff) {
  const out = [];
  for (const [path, lines] of addedLinesFromDiff(diff)) {
    if (isCommittedEnvFile(path)) out.push({ path, ...ENV_FINDING });
    if (SKIP_PATH.test(path) || lines.length === 0) continue;
    const block = lines.map((l) => l.text).join('\n');
    for (const f of scanText(block)) {
      out.push({ path, rule: f.rule, why: f.why, line: lines[f.line - 1]?.lineNo ?? 0 });
    }
  }
  return out;
}

/** Scan every tracked text file that could hold one of the shapes. */
export function scanTree(cwd = process.cwd()) {
  // git grep narrows ~80k tracked files to the few candidates in a second.
  const probe =
    'postgres(ql)?://[^:@ ]+:[^@ ]+@|eyJ[A-Za-z0-9_-]{10,}\\.eyJ|sb_secret_|sbp_[a-f0-9]{40}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|[sr]k_live_|re_[A-Za-z0-9]{8}_|sk-ant-|sk-proj-|xox[baprs]-|PRIVATE KEY-----';
  let listed = '';
  try {
    listed = git(['grep', '-I', '-l', '-z', '-E', probe, '--'], cwd);
  } catch (error) {
    if (error.status !== 1) throw error;
  }
  const out = [];
  for (const path of git(['ls-files', '-z'], cwd).split('\0')) {
    if (path && isCommittedEnvFile(path)) out.push({ path, ...ENV_FINDING });
  }
  for (const path of listed.split('\0').filter(Boolean)) {
    if (SKIP_PATH.test(path)) continue;
    let text;
    try {
      text = readFileSync(`${cwd}/${path}`, 'utf8');
    } catch {
      continue;
    }
    for (const f of scanText(text)) out.push({ path, ...f });
  }
  return out;
}

function report(findings, where) {
  if (findings.length === 0) {
    console.log(`[credential-scan] ${where}: no live credential found.`);
    return 0;
  }
  console.error(`[credential-scan] REFUSED: ${findings.length} live credential(s) in ${where}.`);
  for (const f of findings) console.error(`  ${f.path}:${f.line}  ${f.rule} (${f.why})`);
  console.error(
    [
      '',
      'This repository is PUBLIC. Anything committed here is published, and stays in',
      'git history even after the file is deleted. Values are not printed on purpose.',
      '',
      'Keep the value in the secret store it belongs to (GitHub Actions secret, Vercel',
      'environment, the engine host .env) and reference it: ${{ secrets.NAME }},',
      'process.env.NAME. If it is a fixture, make it obviously synthetic (put',
      'fixture/synthetic/example in it, or use an .invalid/.test host).',
      'If a real value was ever pushed, rotate it: deleting it does not un-publish it.',
    ].join('\n')
  );
  return 1;
}

function main(argv) {
  const [mode, a, b] = argv;
  if (mode === '--staged') {
    const diff = git(['diff', '--cached', '--no-color', '--unified=0', '--diff-filter=ACMR', '--no-ext-diff']);
    return report(scanDiff(diff), 'the staged change');
  }
  if (mode === '--diff') {
    if (!a || !b) throw new Error('usage: --diff BASE_SHA HEAD_SHA');
    const base = git(['merge-base', a, b]).trim() || a;
    const diff = git(['diff', '--no-color', '--unified=0', '--diff-filter=ACMR', '--no-ext-diff', base, b]);
    return report(scanDiff(diff), `the change ${base.slice(0, 10)}..${b.slice(0, 10)}`);
  }
  if (mode === '--tree' || mode === undefined) {
    return report(scanTree(process.cwd()), 'the tracked tree');
  }
  throw new Error(`unknown mode ${mode}; use --staged, --diff BASE HEAD or --tree`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2));
}
