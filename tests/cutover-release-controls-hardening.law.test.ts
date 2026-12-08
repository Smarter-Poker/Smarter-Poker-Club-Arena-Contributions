/**
 * LAW: Cutover release-control hardening (Wave B-2, 2026-11-28).
 *
 * Pins the five release-control wiring invariants across the Hetzner deploy,
 * post-cutover receipt, Backup Engine, and installed-migration classifier:
 *   1. Read-only host posture & image pre-flight (scripts/release/check-host-posture.sh)
 *      runs over the existing fail-closed $HSSH wrapper before activation/freeze,
 *      with hard fail-closed floors (disk >= 15 GiB, inode < 85%, clock skew < 250ms,
 *      candidate + rollback images) and visible warnings (inode >= 70%, daemon.json).
 *   2. Pre-cutover (:45) /health snapshot is captured before swap and compared post-seal
 *      and at :15 via scripts/release/post-cutover-baseline-diff.py (exits 0/1/2/3).
 *   3. Deterministic 120s post-swap live canary (scripts/release/post-swap-canary.py)
 *      runs strictly inside auto-deploy-hetzner.yml (zero cron/watcher) before final
 *      receipt seal, triggering audited deterministic host rollback on hard SLO breach,
 *      and engine-release-transaction.sh enforces hard SLO invariants in-break.
 *   4. Backup Engine pins the 3rd-SHA selectable certified fallback image via
 *      BACKUP_FALLBACK_SHA + newest_certified_fallback_sha so a late failed
 *      certification never evicts the cycle's selectable fallback image.
 *   5. Machine-verified fail-closed inert_versions() classifies strictly non-engine
 *      (training_*, social_*, club_announcements, ui_*, cosmetic_*, analytics_*)
 *      migrations as inert while rejecting every engine/money/horse/function/ambiguous DDL.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { gitEnvironmentForCwd } from '../scripts/ci/classify-ci-changes.mjs';
import * as spectatorCorrelator from '../scripts/ci/correlate-cutover-spectator.mjs';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const TMP_BASE = join(ROOT, 'node_modules', '.tmp');

const DEPLOY_WF = read('.github/workflows/auto-deploy-hetzner.yml');
const RECEIPT_WF = read('.github/workflows/post-cutover-receipt.yml');
const BACKUP_WF = read('.github/workflows/backup-engine.yml');
const STANDBY_PATH = join(ROOT, 'server/standby/standby-engine.sh');
const INSTALLED_MIGRATIONS = join(ROOT, 'server/scripts/engine-release-installed-migrations.py');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== 'node_modules' && name !== '__tests__') walk(full, out);
    } else if (/\.(ts|js|mjs|cjs)$/.test(name) && !/\.test\.|\.spec\./.test(name)) {
      out.push(full);
    }
  }
  return out;
}

function classifyInert(texts: string[]): boolean[] {
  const py = [
    'import importlib.util, json, sys',
    `spec = importlib.util.spec_from_file_location('m', ${JSON.stringify(INSTALLED_MIGRATIONS)})`,
    'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
    'print(json.dumps([m.engine_inert(t) for t in json.load(sys.stdin)]))',
  ].join('\n');
  const res = spawnSync('python3', ['-B', '-c', py], {
    input: JSON.stringify(texts),
    encoding: 'utf8',
  });
  expect(res.status, res.stderr).toBe(0);
  return JSON.parse(res.stdout) as boolean[];
}

describe('Wave B-2 cutover release-control hardening', () => {
  it('1. auto-deploy-hetzner.yml wires read-only host posture pre-flight before activation/swap', () => {
    const doc = parse(DEPLOY_WF) as {
      jobs: { deploy: { steps: Array<{ id?: string; run?: string }> } };
    };
    const steps = doc.jobs.deploy.steps;
    const prepareIdx = steps.findIndex((s) => s.id === 'prepare');
    const postureIdx = steps.findIndex((s) => s.id === 'host_posture');
    const floorIdx = steps.findIndex((s) => s.id === 'floor');
    const releaseIdx = steps.findIndex((s) => s.id === 'release');
    expect(prepareIdx).toBeGreaterThan(-1);
    expect(postureIdx).toBeGreaterThan(prepareIdx);
    expect(postureIdx).toBeLessThan(floorIdx);
    expect(floorIdx).toBeLessThan(releaseIdx);

    const run = String(steps[postureIdx].run ?? '');
    expect(run).toContain('scripts/release/check-host-posture.sh');
    expect(run).toContain('--local');
    expect(run).toContain('--min-free-gib 15');
    expect(run).toContain('--max-inode-pct 85');
    expect(run).toContain('--warn-inode-pct 70');
    expect(run).toContain('--max-clock-skew-ms 250');
    expect(run).toContain('--docker-log-rotation warn');
    expect(run).toContain('--require-image');
    expect(run).toContain('GITHUB_STEP_SUMMARY');
    // Uses existing fail-closed $HSSH wrapper (no raw SSH auth patterns)
    expect(run).toContain('"$HSSH"');
    // Exit path names host_posture if it fails closed
    expect(DEPLOY_WF).toContain('host_posture=${{ steps.host_posture.outcome }}');
  });

  it('2. pre-cutover /health snapshot and post-cutover baseline diff are wired into deploy and receipt workflows', () => {
    const deployDoc = parse(DEPLOY_WF) as {
      jobs: { deploy: { steps: Array<{ id?: string; run?: string; uses?: string }> } };
    };
    const steps = deployDoc.jobs.deploy.steps;
    const preIdx = steps.findIndex((s) => s.id === 'pre_cutover_health');
    const releaseIdx = steps.findIndex((s) => s.id === 'release');
    const verifyIdx = steps.findIndex((s) => s.id === 'verify');
    const diffIdx = steps.findIndex((s) => s.id === 'baseline_diff');
    expect(preIdx).toBeGreaterThan(-1);
    expect(preIdx).toBeLessThan(releaseIdx);
    expect(diffIdx).toBeGreaterThan(verifyIdx);

    const diffRun = String(steps[diffIdx].run ?? '');
    expect(diffRun).toContain('scripts/release/post-cutover-baseline-diff.py');
    expect(diffRun).toContain('GITHUB_STEP_SUMMARY');
    // Explicit handling for exit 0, 1 (breach), 2 (warning), 3 (unreadable)
    expect(diffRun).toMatch(/\b1\)/);
    expect(diffRun).toMatch(/\b2\)/);
    expect(diffRun).toMatch(/\b3\)/);

    // post-cutover-receipt.yml also runs the :45 vs :15 baseline diff cleanly
    expect(RECEIPT_WF).toContain('scripts/release/post-cutover-baseline-diff.py');
    expect(RECEIPT_WF).toContain('pre-cutover-health-');
    expect(RECEIPT_WF).toContain('GITHUB_STEP_SUMMARY');
  });

  it('3. deterministic post-swap live canary check and rollback guard are wired strictly inside deploy flow', () => {
    const deployDoc = parse(DEPLOY_WF) as {
      on?: Record<string, unknown>;
      jobs: {
        deploy: {
          outputs: Record<string, string>;
          steps: Array<{ id?: string; if?: string; run?: string }>;
        };
      };
    };
    // Zero timers/crons added
    expect(deployDoc.on).not.toHaveProperty('schedule');

    const steps = deployDoc.jobs.deploy.steps;
    const verifyIdx = steps.findIndex((s) => s.id === 'verify');
    const canaryIdx = steps.findIndex((s) => s.id === 'canary');
    const receiptIdx = steps.findIndex((s) => s.id === 'gameplay_receipt');
    expect(canaryIdx).toBeGreaterThan(verifyIdx);
    expect(canaryIdx).toBeLessThan(receiptIdx);

    const canaryRun = String(steps[canaryIdx].run ?? '');
    expect(canaryRun).toContain('scripts/release/post-swap-canary.py');
    expect(canaryRun).toContain('--duration-seconds');
    expect(canaryRun).toContain('--mode rollback');
    expect(canaryRun).toContain('install-engine-drill.sh');
    expect(canaryRun).not.toMatch(/(?:engine-up|engine-supervisor)\.sh/);
    expect(canaryRun).toContain('GITHUB_STEP_SUMMARY');
    expect(deployDoc.jobs.deploy.outputs.shipped).toContain(
      "steps.canary.outputs.passed != 'false'"
    );
    expect(DEPLOY_WF).toContain('canary=${{ steps.canary.outcome }}');
  });

  it('4. 3rd-SHA fallback image pinning in backup-engine.yml and standby-engine.sh survives late failed certifications', () => {
    expect(BACKUP_WF).toContain('BACKUP_FALLBACK_SHA');
    expect(BACKUP_WF).toMatch(/BACKUP_FALLBACK_SHA=[^\n]*standby-engine certify/);

    // Execute real standby-engine.sh: a late failed certification MUST NOT evict the cycle's newest certified fallback
    mkdirSync(TMP_BASE, { recursive: true });
    const dir = mkdtempSync(join(TMP_BASE, 'fallback-pin-'));
    try {
      const certDir = join(dir, 'certs');
      const logDir = join(dir, 'log');
      const stateDir = join(dir, 'state');
      mkdirSync(certDir, { recursive: true });
      mkdirSync(logDir, { recursive: true });
      mkdirSync(stateDir, { recursive: true });

      const CANDIDATE = '1'.repeat(40);
      const SERVING = '2'.repeat(40);
      const FALLBACK = '3'.repeat(40);
      const LATE_FAILED = '4'.repeat(40);
      const STALE_OTHER = '5'.repeat(40);

      const fbPath = join(certDir, `${FALLBACK}.json`);
      writeFileSync(fbPath, JSON.stringify({ sha: FALLBACK, verdict: 'pass' }));
      const earlier = Date.now() / 1000 - 3600;
      utimesSync(fbPath, earlier, earlier);

      // Newer failed certification written AFTER fallback
      const failPath = join(certDir, `${LATE_FAILED}.json`);
      writeFileSync(failPath, JSON.stringify({ sha: LATE_FAILED, verdict: 'fail' }));

      const calls = join(dir, 'docker-calls');
      writeFileSync(calls, '');
      const script = `
set -Eeuo pipefail
source ${JSON.stringify(STANDBY_PATH)}
STATE_DIR=${JSON.stringify(stateDir)}
CERT_DIR=${JSON.stringify(certDir)}
LOG_DIR=${JSON.stringify(logDir)}
# GNU date is date on the Backup host and gdate on the Ops Mac (BSD date has no -d).
if ! date -u -d '-1 day' +%s >/dev/null 2>&1 && command -v gdate >/dev/null 2>&1; then date() { gdate "$@"; }; fi
docker() {
  echo "$*" >> ${JSON.stringify(calls)}
  case "$1 $2" in
    "image ls")
      case "$*" in
        *club-arena-engine-standby*)
          printf '%s\\n' \\
            club-arena-engine-standby:${CANDIDATE} \\
            club-arena-engine-standby:${SERVING} \\
            club-arena-engine-standby:${FALLBACK} \\
            club-arena-engine-standby:${LATE_FAILED} \\
            club-arena-engine-standby:${STALE_OTHER} ;;
      esac ;;
    "image inspect") date -u -d '-3 days' +%FT%TZ ;;
    "info -f") echo /var/lib/docker ;;
  esac
  return 0
}
df() { printf 'Filesystem 1G-blocks Used Available Capacity Mounted\\n/dev/sda 300G 200G 100G 66%% /\\n'; }
fb="$(newest_certified_fallback_sha ${CANDIDATE} ${SERVING})"
echo "RESOLVED_FALLBACK=$fb"
reclaim_backup_disk ${CANDIDATE} ${SERVING} "$fb"
`;
      const res = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).toContain(`RESOLVED_FALLBACK=${FALLBACK}`);
      const removed = readFileSync(calls, 'utf8')
        .split('\n')
        .filter((l) => l.startsWith('image rm'));
      // Fallback image, serving image, and candidate image are ALL protected!
      expect(removed.join('\n')).not.toContain(FALLBACK);
      expect(removed.join('\n')).not.toContain(SERVING);
      expect(removed.join('\n')).not.toContain(CANDIDATE);
      // Late failed & stale other images ARE reclaimed!
      expect(removed).toContain(`image rm club-arena-engine-standby:${LATE_FAILED}`);
      expect(removed).toContain(`image rm club-arena-engine-standby:${STALE_OTHER}`);
      expect(res.stderr).toContain(`kept fallback ${FALLBACK.slice(0, 12)}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('5. machine-verified inert_versions() classifies strictly non-engine migrations inert and rejects all engine/ambiguous DDL', () => {
    const inertCases: Record<string, string> = {
      'training table + index + RLS': `
-- Non-engine training UI table
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE TABLE IF NOT EXISTS public.training_spot_bookmarks (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  spot_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, spot_id)
);
CREATE INDEX IF NOT EXISTS idx_training_spot_bookmarks_user
  ON public.training_spot_bookmarks (user_id, created_at DESC);
ALTER TABLE public.training_spot_bookmarks ENABLE ROW LEVEL SECURITY;
CREATE POLICY training_spot_bookmarks_own
  ON public.training_spot_bookmarks
  FOR SELECT
  USING (auth.uid() = user_id);
COMMIT;
`,
      'social table column add': `
ALTER TABLE public.social_feed_preferences ADD COLUMN IF NOT EXISTS compact_mode BOOLEAN NOT NULL DEFAULT false;
COMMENT ON COLUMN public.social_feed_preferences.compact_mode IS 'Compact social feed layout';
`,
      'club_announcements index & view': `
CREATE INDEX IF NOT EXISTS idx_club_announcements_created ON public.club_announcements (created_at DESC);
CREATE OR REPLACE VIEW public.analytics_announcement_summary AS
  SELECT id, created_at FROM public.club_announcements;
`,
      'ui/cosmetic table insert': `
BEGIN;
INSERT INTO public.cosmetic_banner_themes (slug, label) VALUES ('midnight', 'Midnight') ON CONFLICT DO NOTHING;
UPDATE public.ui_feature_banners SET active = true WHERE slug = 'welcome';
COMMIT;
`,
    };

    const nonInertCases: Record<string, string> = {
      'touches clubs table': 'ALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS badge TEXT;',
      'touches hand_history':
        'CREATE INDEX IF NOT EXISTS idx_hh_x ON public.hand_history (created_at);',
      'touches chip_ledger': 'ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS note TEXT;',
      'touches tournaments': 'UPDATE public.tournaments SET name = name;',
      'touches table_seats': 'ALTER TABLE public.table_seats ADD COLUMN IF NOT EXISTS label TEXT;',
      'touches diamonds_ledger':
        'CREATE INDEX IF NOT EXISTS idx_dl ON public.diamonds_ledger (created_at);',
      'touches horse table':
        'ALTER TABLE public.ca_horse_style_switch ADD COLUMN IF NOT EXISTS x TEXT;',
      'mixed training + clubs': `
CREATE TABLE IF NOT EXISTS public.training_x (id UUID PRIMARY KEY);
ALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS x TEXT;
`,
      'training FK referencing clubs': `
CREATE TABLE IF NOT EXISTS public.training_club_links (
  id UUID PRIMARY KEY,
  club_id UUID REFERENCES public.clubs(id)
);
`,
      'training view joining hand_history': `
CREATE OR REPLACE VIEW public.training_hands_v AS
  SELECT id FROM public.hand_history;
`,
      'CREATE FUNCTION': `
CREATE OR REPLACE FUNCTION public.training_helper() RETURNS INT LANGUAGE sql AS 'SELECT 1';
`,
      'CREATE TRIGGER': `
CREATE TRIGGER trg_training AFTER INSERT ON public.training_x FOR EACH ROW EXECUTE FUNCTION public.fn_x();
`,
      'DO block': `
DO $$ BEGIN PERFORM 1; END $$;
`,
      'DROP TABLE': 'DROP TABLE IF EXISTS public.training_old;',
      'GRANT statement': 'GRANT SELECT ON public.training_x TO authenticated;',
      'smarter_private schema': 'CREATE TABLE IF NOT EXISTS smarter_private.training_x (id INT);',
      'unqualified unknown table': 'CREATE TABLE IF NOT EXISTS training_unqualified (id INT);',
      'unknown public table': 'CREATE TABLE IF NOT EXISTS public.mystery_table (id INT);',
      'window migration annotation': `
-- @install-window: daily-maintenance
CREATE INDEX IF NOT EXISTS idx_training_w ON public.training_x (id);
`,
      'block comment':
        '/* hidden */ CREATE INDEX IF NOT EXISTS idx_training_c ON public.training_x (id);',
      'policy subquery touching clubs': `
CREATE POLICY training_bad ON public.training_x FOR SELECT USING (EXISTS (SELECT 1 FROM public.clubs));
`,
    };

    const inertVerdicts = classifyInert(Object.values(inertCases));
    Object.keys(inertCases).forEach((label, i) => {
      expect(inertVerdicts[i], `expected inert=true for: ${label}`).toBe(true);
    });

    const nonInertVerdicts = classifyInert(Object.values(nonInertCases));
    Object.keys(nonInertCases).forEach((label, i) => {
      expect(nonInertVerdicts[i], `expected inert=false for: ${label}`).toBe(false);
    });
  });

  it('5b. PREMISE: no non-test engine code in server/src/ queries the allowlisted non-engine tables', () => {
    const hits: string[] = [];
    const tableQueryRe =
      /(?:\.from\(\s*['"`](?:training_|social_|ui_|cosmetic_|analytics_|club_announcements\b)|\bpublic\.(?:training_|social_|ui_|cosmetic_|analytics_|club_announcements\b))/;
    for (const file of walk(join(ROOT, 'server/src'))) {
      const src = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1');
      if (tableQueryRe.test(src)) hits.push(file);
    }
    expect(hits).toEqual([]);
  });

  it('6. canary rollback deadline exceeds the 3h inter-break gap while forward releases stay capped at 8400s', () => {
    const tx = read('server/scripts/engine-release-transaction.sh');
    // Ordinary release default stays 8400s
    expect(tx).toContain('MAX_RUNTIME_SECONDS="${ENGINE_RELEASE_MAX_RUNTIME_SECONDS:-8400}"');
    // Rollback drill raises max runtime to 14400s (4h) so CERTIFICATE_DEADLINE (14400 - 720 = 13680s) > 10800s (3h)
    const rollbackCapMatch = tx.match(/ROLLBACK_MAX_RUNTIME_SECONDS=(\d+)/);
    expect(rollbackCapMatch, 'ROLLBACK_MAX_RUNTIME_SECONDS must be defined').not.toBeNull();
    const rollbackCap = Number(rollbackCapMatch![1]);
    const certReserve = Number(tx.match(/CERTIFICATE_RESERVE_SECONDS=(\d+)/)![1]);
    expect(rollbackCap).toBeGreaterThanOrEqual(14400);
    expect(rollbackCap - certReserve).toBeGreaterThan(3 * 3600);
    expect(tx).toMatch(
      /if \[ "\$DRILL_MODE" = rollback \]; then[\s\S]*?MAX_RUNTIME_SECONDS="\$ROLLBACK_MAX_RUNTIME_SECONDS"/
    );
    // Non-rollback releases remain capped at 8400s
    expect(tx).toContain('[ "$MAX_RUNTIME_SECONDS" -le 8400 ]');
    // Rollback reads active schedule policy from CONTROL_SHA instead of failing on current-cycle-policy drift
    expect(tx).toMatch(
      /routine_start_hours\(\) \{[\s\S]*?\[ "\$\{DRILL_MODE:-\}" = rollback \][\s\S]*?policy_sha="\$CONTROL_SHA"/
    );
    expect(tx).toMatch(
      /initialise_phase1_cycle\(\) \{[\s\S]*?\[ "\$\{DRILL_MODE:-\}" = rollback \][\s\S]*?PHASE1_CYCLE_START=0/
    );
    // auto-deploy-hetzner.yml cleans up RB_STAGE on failure or after intake handoff
    const deployDoc = parse(DEPLOY_WF) as {
      jobs: { deploy: { steps: Array<{ id?: string; run?: string }> } };
    };
    const canaryRun = String(deployDoc.jobs.deploy.steps.find((s) => s.id === 'canary')?.run ?? '');
    expect(canaryRun).toMatch(/trap[\s\S]*rm -rf -- "\$RB_STAGE"/);
  });

  it('7. require_backup_certificate exempts DRILL_MODE=rollback via attest-committed-sha without weakening forward custody or owner-stop', () => {
    const tx = read('server/scripts/engine-release-transaction.sh');
    const hostGate = tx.slice(
      tx.indexOf('require_backup_certificate() {'),
      tx.indexOf('\ndaily_cutover_clock() {')
    );
    const SHA = 'a'.repeat(40);
    mkdirSync(TMP_BASE, { recursive: true });
    const dir = mkdtempSync(join(TMP_BASE, 'rb-cert-gate-'));
    try {
      const runGate = (opts: {
        drillMode: string;
        curlRc: number;
        attestRc: number;
        ownerStop?: boolean;
      }) => {
        const sub = mkdtempSync(join(dir, 'case-'));
        if (opts.ownerStop) writeFileSync(join(sub, 'owner-stop-engine-replacement'), '');
        writeFileSync(join(sub, 'curl'), `#!/usr/bin/env bash\necho '[]'\nexit ${opts.curlRc}\n`, {
          mode: 0o755,
        });
        writeFileSync(
          join(sub, 'fake-seal'),
          `#!/usr/bin/env bash\n[ "$1" = "attest-committed-sha" ] && exit ${opts.attestRc}\nexit 1\n`,
          { mode: 0o755 }
        );
        return spawnSync('bash', ['-c', `${hostGate}\nrequire_backup_certificate`], {
          encoding: 'utf8',
          env: {
            PATH: `${sub}:${process.env.PATH}`,
            SHA,
            DRILL_MODE: opts.drillMode,
            RELEASE_SEAL: join(sub, 'fake-seal'),
            ENGINE_RELEASE_STATE_DIR: sub,
          },
        });
      };

      // Rollback with attested SHA succeeds even when GitHub statuses curl fails
      expect(runGate({ drillMode: 'rollback', curlRc: 22, attestRc: 0 }).status).toBe(0);
      // Rollback STILL refuses when attest-committed-sha fails
      expect(runGate({ drillMode: 'rollback', curlRc: 0, attestRc: 1 }).status).not.toBe(0);
      // Rollback STILL refuses when owner-stop-engine-replacement is present
      const stopped = runGate({ drillMode: 'rollback', curlRc: 22, attestRc: 0, ownerStop: true });
      expect(stopped.status).not.toBe(0);
      expect(stopped.stderr).toContain('owner stop active');
      // Forward release and rollforward NEVER bypass backup-engine/certified
      expect(runGate({ drillMode: '', curlRc: 22, attestRc: 0 }).status).not.toBe(0);
      expect(runGate({ drillMode: 'rollforward', curlRc: 22, attestRc: 0 }).status).not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('8. record-receipt logs canary failure reason (never sealed/verified) and host_posture always exits non-zero when .ok != true', () => {
    const deployDoc = parse(DEPLOY_WF) as {
      jobs: {
        deploy: {
          outputs: Record<string, string>;
          steps: Array<{ id?: string; run?: string }>;
        };
        'record-receipt': {
          steps: Array<{ name?: string; env?: Record<string, string>; run?: string }>;
        };
      };
    };

    // deploy exports canary_passed
    expect(deployDoc.jobs.deploy.outputs.canary_passed).toBe(
      "${{ steps.canary.outputs.passed || '' }}"
    );

    // record-receipt checks canary_passed == 'false' BEFORE the sealed && verified branch
    const receiptStep = deployDoc.jobs['record-receipt'].steps.find(
      (s) => s.name === 'Record append-only deployment receipt'
    );
    const reason = String(receiptStep?.env?.REASON ?? '');
    const canaryIdx = reason.indexOf("needs.deploy.outputs.canary_passed == 'false'");
    const sealedIdx = reason.indexOf('Hetzner transaction sealed and independently verified');
    expect(canaryIdx).toBeGreaterThan(-1);
    expect(sealedIdx).toBeGreaterThan(-1);
    expect(canaryIdx).toBeLessThan(sealedIdx);
    expect(reason).toContain('post-swap canary failed; deterministic rollback requested');

    // host_posture exits non-zero even when POSTURE_RC=0 and .ok != true
    const postureStep = deployDoc.jobs.deploy.steps.find((s) => s.id === 'host_posture');
    const postureRun = String(postureStep?.run ?? '');
    expect(postureRun).toContain(
      'exit "$([ "$POSTURE_RC" -ne 0 ] && echo "$POSTURE_RC" || echo 1)"'
    );
    expect(postureRun).not.toContain('exit "${POSTURE_RC:-1}"');

    // Execute the exact bash guard with POSTURE_RC=0 and {"ok": false}
    const guardMatch = postureRun.match(
      /if \[ "\$POSTURE_RC" -ne 0 \] \|\| ! jq -e '\.ok == true' "\$POSTURE_OUT"[\s\S]*?\nfi/
    );
    expect(guardMatch).not.toBeNull();
    const res = spawnSync(
      'bash',
      [
        '-c',
        `set -euo pipefail; POSTURE_RC=0; POSTURE_OUT="$(mktemp)"; trap 'rm -f "$POSTURE_OUT"' EXIT; printf '{"ok":false}\\n' > "$POSTURE_OUT"; ${guardMatch![0]}`,
      ],
      { encoding: 'utf8' }
    );
    expect(res.status).toBe(1);
  });

  it('9. retain-engine-images.sh performs bounded release-owned inode hygiene without touching active intakes or protected dirs', () => {
    const retainPath = join(ROOT, 'server/scripts/retain-engine-images.sh');
    const retainSrc = read('server/scripts/retain-engine-images.sh');
    expect(retainSrc).toContain('CONTROL_STAGING_ROOT');
    expect(retainSrc).toContain('BUILD_CONTEXTS_ROOT');
    expect(retainSrc).toContain('INTAKE_REQUESTS_ROOT');
    expect(retainSrc).toContain(
      'docker builder prune --force --filter until=168h --max-used-space 10GB'
    );
    expect(retainSrc).not.toContain('--keep-storage');
    const retainCode = retainSrc
      .split('\n')
      .filter((l) => !/^\s*#/.test(l))
      .join('\n');
    expect(retainCode).not.toMatch(/docker\s+system\s+prune/);

    const bash4 = ['/opt/homebrew/bin/bash', '/usr/local/bin/bash', '/bin/bash'].find((p) => {
      const probe = spawnSync(p, ['-c', 'echo "${BASH_VERSINFO[0]}"'], { encoding: 'utf8' });
      return probe.status === 0 && Number(probe.stdout.trim()) >= 4;
    });
    expect(bash4, 'Bash 4+ required to execute retain-engine-images.sh').toBeTruthy();

    mkdirSync(TMP_BASE, { recursive: true });
    const dir = mkdtempSync(join(TMP_BASE, 'retain-inode-'));
    try {
      const binDir = join(dir, 'bin');
      const controlDir = join(dir, 'control');
      const leaseRoot = join(dir, 'engine-image-leases');
      const stagingRoot = join(dir, 'control-staging');
      const buildContextsRoot = join(dir, 'engine-build-contexts');
      const intakeRoot = join(dir, 'engine-intake-requests');
      const releaseReqRoot = join(dir, 'engine-release-requests');
      const horseDir = join(dir, 'horse-decisions');
      const hvhDir = join(dir, 'hvh-preserve-20261128');
      const archiveDir = join(dir, 'restoration-archive-20261128');
      for (const d of [
        binDir,
        controlDir,
        leaseRoot,
        stagingRoot,
        buildContextsRoot,
        intakeRoot,
        releaseReqRoot,
        horseDir,
        hvhDir,
        archiveDir,
      ]) {
        mkdirSync(d, { recursive: true });
      }

      const desiredSha = 'a'.repeat(40);
      const oldEpoch = Math.floor(Date.now() / 1000) - 3 * 86400; // 72h old (> 24h)
      const freshEpoch = Math.floor(Date.now() / 1000) - 3600; // 1h old (< 24h)

      // Active intake referencing 11111-1 by filename and 22222-1 by file content
      writeFileSync(join(intakeRoot, '11111-1.request'), '11111-1\n');
      writeFileSync(join(intakeRoot, 'active-note.intent'), `stage=${stagingRoot}/22222-1\n`);

      const makeAgedDir = (parent: string, name: string, epoch: number) => {
        const p = join(parent, name);
        mkdirSync(p, { recursive: true });
        writeFileSync(join(p, 'marker.txt'), name);
        utimesSync(join(p, 'marker.txt'), epoch, epoch);
        utimesSync(p, epoch, epoch);
        return p;
      };

      const activeByName = makeAgedDir(stagingRoot, '11111-1', oldEpoch);
      const activeByBody = makeAgedDir(stagingRoot, '22222-1', oldEpoch);
      const staleStaging = makeAgedDir(stagingRoot, '33333-1', oldEpoch);
      const freshStaging = makeAgedDir(stagingRoot, '44444-1', freshEpoch);
      const protectedInsideStaging = makeAgedDir(stagingRoot, 'horse-decisions', oldEpoch);
      const hvhInsideStaging = makeAgedDir(stagingRoot, 'hvh-preserve-keep', oldEpoch);

      const staleCtx = makeAgedDir(buildContextsRoot, 'ctx-stale-1', oldEpoch);
      const freshCtx = makeAgedDir(buildContextsRoot, 'ctx-fresh-1', freshEpoch);

      writeFileSync(join(horseDir, 'journal.jsonl'), '{}\n');
      writeFileSync(join(hvhDir, 'keep.txt'), 'keep\n');
      writeFileSync(join(archiveDir, 'keep.txt'), 'keep\n');
      utimesSync(horseDir, oldEpoch, oldEpoch);
      utimesSync(hvhDir, oldEpoch, oldEpoch);
      utimesSync(archiveDir, oldEpoch, oldEpoch);

      // Copy retain-engine-images.sh into controlDir alongside fake engine-release-seal.py
      writeFileSync(join(controlDir, 'retain-engine-images.sh'), retainSrc, { mode: 0o755 });
      writeFileSync(
        join(controlDir, 'engine-release-seal.py'),
        `#!/usr/bin/env bash\n[ "$1" = get ] && [ "$2" = desired-sha ] && echo "${desiredSha}"\n`,
        { mode: 0o755 }
      );

      // Shims: id (root), flock, timeout, docker (fails builder prune to prove best-effort || true)
      writeFileSync(
        join(binDir, 'id'),
        `#!/usr/bin/env bash\nif [ "\${1:-}" = -u ]; then echo 0; else /usr/bin/id "$@"; fi\n`,
        { mode: 0o755 }
      );
      writeFileSync(join(binDir, 'flock'), `#!/usr/bin/env bash\nexit 0\n`, { mode: 0o755 });
      writeFileSync(
        join(binDir, 'timeout'),
        `#!/usr/bin/env bash\nwhile [[ "\${1:-}" == --* ]]; do shift; done\nshift\nexec "$@"\n`,
        { mode: 0o755 }
      );
      const dockerLog = join(dir, 'docker.calls');
      writeFileSync(dockerLog, '');
      writeFileSync(
        join(binDir, 'docker'),
        `#!/usr/bin/env bash
printf '%s\\n' "$*" >> ${JSON.stringify(dockerLog)}
case "$1 $2" in
  "container inspect")
    if [[ "$*" == *"sp.release.sha"* ]]; then echo "${desiredSha}"; else echo "sha256:${'b'.repeat(64)}"; fi ;;
  "ps -a") printf 'club-arena-engine:${desiredSha}\\t${'1'.repeat(64)}\\tUp 1h\\n' ;;
  "image ls")
    if [[ "$*" == *"dangling=true"* ]]; then exit 0; fi
    printf 'club-arena-engine:${desiredSha}\\tsha256:${'b'.repeat(64)}\\n' ;;
  "builder prune")
    echo "simulated builder prune failure" >&2
    exit 1 ;;
  *) exit 1 ;;
esac
`,
        { mode: 0o755 }
      );

      const res = spawnSync(bash4!, [join(controlDir, 'retain-engine-images.sh')], {
        encoding: 'utf8',
        env: {
          PATH: `${binDir}:${process.env.PATH}`,
          ENGINE_RELEASE_IMAGE_LEASE_ROOT: leaseRoot,
          ENGINE_BUILD_LOCK_FILE: join(dir, 'build.lock'),
          CONTROL_STAGING_ROOT: stagingRoot,
          BUILD_CONTEXTS_ROOT: buildContextsRoot,
          INTAKE_REQUESTS_ROOT: intakeRoot,
          ENGINE_RELEASE_REQUEST_ROOT: releaseReqRoot,
        },
      });
      expect(res.status, `stdout=${res.stdout}\nstderr=${res.stderr}`).toBe(0);

      // Stale unreferenced staging & build-context dirs ARE pruned
      expect(() => statSync(staleStaging)).toThrow();
      expect(() => statSync(staleCtx)).toThrow();

      // Active-intake-referenced (even >24h), fresh (<24h), and protected dirs are NEVER deleted
      expect(statSync(activeByName).isDirectory()).toBe(true);
      expect(statSync(activeByBody).isDirectory()).toBe(true);
      expect(statSync(freshStaging).isDirectory()).toBe(true);
      expect(statSync(protectedInsideStaging).isDirectory()).toBe(true);
      expect(statSync(hvhInsideStaging).isDirectory()).toBe(true);
      expect(statSync(freshCtx).isDirectory()).toBe(true);
      expect(statSync(join(horseDir, 'journal.jsonl')).isFile()).toBe(true);
      expect(statSync(join(hvhDir, 'keep.txt')).isFile()).toBe(true);
      expect(statSync(join(archiveDir, 'keep.txt')).isFile()).toBe(true);
      expect(statSync(join(intakeRoot, '11111-1.request')).isFile()).toBe(true);

      // Best-effort docker builder prune ran with exact bounded flags and NEVER docker system prune
      const calls = readFileSync(dockerLog, 'utf8');
      expect(calls).toContain('builder prune --force --filter until=168h --max-used-space 10GB');
      expect(calls).not.toContain('--keep-storage');
      expect(calls).not.toContain('system prune');
      expect(res.stderr).toContain('simulated builder prune failure');

      // Stdout logs reclaimed counts and root inode percentage without breaking clean summary
      expect(res.stdout).toMatch(/inode hygiene:.*1 stale control-staging.*1 stale build-context/i);
      expect(res.stdout).toMatch(/root inode usage:\s*\S+/i);
      expect(res.stdout).not.toContain('skipped');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('10. --canary-recovery enforces all 5 fail-closed rollback guards and runs immediate recovery break with full safe cutover', () => {
    const installerSrc = read('server/scripts/install-engine-drill.sh');
    const txSrc = read('server/scripts/engine-release-transaction.sh');
    expect(installerSrc).toContain('--canary-recovery');
    expect(txSrc).toContain('canary_recovery_guard_check() {');
    expect(txSrc).toContain('canary_recovery_window_admitted() {');
    expect(txSrc).toContain('request_canary_recovery_break() {');
    expect(txSrc).toContain('canary_recovery=immediate');

    mkdirSync(TMP_BASE, { recursive: true });
    const dir = mkdtempSync(join(TMP_BASE, 'canary-recovery-'));
    try {
      const priorSha = '1'.repeat(40);
      const currentSha = '2'.repeat(40);
      const olderSha = '3'.repeat(40);
      const controlSha = '4'.repeat(40);
      const nowEpoch = 1800000000;

      // Extract real drill + canary-recovery functions from engine-release-transaction.sh
      const fnStart = txSrc.indexOf('drill_git() {');
      const fnEnd = txSrc.indexOf('create_image_lease() {');
      expect(fnStart).toBeGreaterThan(-1);
      expect(fnEnd).toBeGreaterThan(fnStart);
      const drillAndCanaryFns = txSrc.slice(fnStart, fnEnd);

      const runCase = (opts: {
        drillMode: string;
        canaryRecovery: string;
        targetSha: string;
        sealAgeSeconds: number | null;
        auditPriorSha?: string;
        attestRc?: number;
        ownerStop?: boolean;
        invoke: string;
      }) => {
        const sub = mkdtempSync(join(dir, 'case-'));
        const bin = join(sub, 'bin');
        const stateDir = join(sub, 'state');
        const resultsDir = join(sub, 'results');
        mkdirSync(bin, { recursive: true });
        mkdirSync(stateDir, { recursive: true });
        mkdirSync(resultsDir, { recursive: true });

        if (opts.ownerStop) {
          writeFileSync(join(stateDir, 'owner-stop-engine-replacement'), '');
        }
        const sealFile = join(stateDir, 'engine-release-seal.json');
        const auditFile = join(stateDir, 'engine-release-audit.jsonl');
        writeFileSync(
          sealFile,
          JSON.stringify({
            schema: 1,
            generation: 7,
            desired: {
              sha: currentSha,
              imageId: `sha256:${'a'.repeat(64)}`,
              legacyUnlabelled: false,
            },
            highWaterSha: currentSha,
            updatedAt: opts.sealAgeSeconds === null ? nowEpoch : nowEpoch - opts.sealAgeSeconds,
          })
        );
        if (opts.sealAgeSeconds !== null) {
          writeFileSync(
            auditFile,
            JSON.stringify({
              at: nowEpoch - opts.sealAgeSeconds,
              event: 'commit',
              generation: 7,
              mode: 'deploy',
              desired: { sha: currentSha, imageId: `sha256:${'a'.repeat(64)}` },
              previous: {
                sha: opts.auditPriorSha ?? priorSha,
                imageId: `sha256:${'b'.repeat(64)}`,
              },
            }) + '\n'
          );
        }

        const fakeSeal = join(sub, 'fake-seal');
        writeFileSync(
          fakeSeal,
          `#!/usr/bin/env bash
if [ "$1" = attest-committed-sha ]; then exit ${opts.attestRc ?? 0}; fi
if [ "$1" = get ] && [ "$2" = desired-sha ]; then echo "${currentSha}"; exit 0; fi
if [ "$1" = get ] && [ "$2" = high-water-sha ]; then echo "${currentSha}"; exit 0; fi
exit 1
`,
          { mode: 0o755 }
        );

        const dockerCalls = join(sub, 'docker.calls');
        writeFileSync(dockerCalls, '');
        writeFileSync(
          join(bin, 'timeout'),
          `#!/usr/bin/env bash\nwhile [[ "\${1:-}" == --* ]]; do shift; done\nshift\nexec "$@"\n`,
          { mode: 0o755 }
        );
        writeFileSync(
          join(bin, 'curl'),
          `#!/usr/bin/env bash
printf '{"running":true,"releaseSha":"%s","liveness":"ok","maintenance":{"active":false,"recoveryWindowReady":true,"recoveryWindowProtocol":"engine-recovery-window-v1","recoveryWindowCauseRequired":true,"stoppedCustodyStuckTables":0,"restartPrecheck":{"persistent":{}}}}\n' "${currentSha}"
`,
          { mode: 0o755 }
        );
        writeFileSync(
          join(bin, 'docker'),
          `#!/usr/bin/env bash
printf '%s\\n' "$*" >> ${JSON.stringify(dockerCalls)}
cat >/dev/null
printf 'status=accepted\\n'
`,
          { mode: 0o755 }
        );

        const script = `
set -Eeuo pipefail
date() {
  if [ "\${1:-}" = +%s ]; then echo "${nowEpoch}";
  elif [ "\${1:-}" = +%s%3N ]; then echo "${nowEpoch}000";
  else /bin/date "$@"; fi
}
die() { echo "FATAL: $*" >&2; exit 1; }
acquire_engine_lock() { LOCK_HELD=1; }
release_engine_lock() { LOCK_HELD=0; }
source_target_is_current() { return 0; }
LOCK_HELD=0
CONTAINER=club-arena-engine
RUN_ID=99999-1
CONTROL_SHA=${controlSha}
ACTOR=tester
RUN_URL=https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/actions/runs/99999
INVOCATION_ID=${'f'.repeat(32)}
BREAK_END_EPOCH=$((${nowEpoch} + 420))
DRILL_REASON='post-swap canary SLO breach rollback test'
DRILL_PREVIOUS_DESIRED=${currentSha}
DRILL_MODE=${JSON.stringify(opts.drillMode)}
CANARY_RECOVERY=${JSON.stringify(opts.canaryRecovery)}
SHA=${JSON.stringify(opts.targetSha)}
RELEASE_SEAL=${JSON.stringify(fakeSeal)}
ENGINE_RELEASE_STATE_DIR=${JSON.stringify(stateDir)}
ENGINE_RELEASE_STATE_FILE=${JSON.stringify(sealFile)}
ENGINE_RELEASE_AUDIT_FILE=${JSON.stringify(auditFile)}
ENGINE_DRILL_RESULT_DIR=${JSON.stringify(resultsDir)}
CANARY_BREAK_REQUESTED=0
CANARY_RECOVERY_IMMEDIATE=0
CANARY_RECOVERY_ANNOUNCED_MS=0
CANARY_RECOVERY_SEAL_AGE_SECONDS=''
CANARY_RECOVERY_PRIOR_SHA=''
CANARY_RECOVERY_FALLBACK_LOGGED=0
CANARY_RECOVERY_NEXT_EVALUATION=0
${drillAndCanaryFns}
${opts.invoke}
`;
        const res = spawnSync('bash', ['-c', script], {
          encoding: 'utf8',
          env: { PATH: `${bin}:${process.env.PATH}` },
        });
        return {
          ...res,
          dockerCalls: readFileSync(dockerCalls, 'utf8'),
          resultsDir,
        };
      };

      // Guard 1: Rejected (hard fail) for forward release and rollforward!
      const fwd = runCase({
        drillMode: '',
        canaryRecovery: '1',
        targetSha: priorSha,
        sealAgeSeconds: 120,
        invoke: 'canary_recovery_guard_check announce',
      });
      expect(fwd.status).not.toBe(0);
      expect(fwd.stderr).toContain('DRILL_MODE=rollback');

      const rf = runCase({
        drillMode: 'rollforward',
        canaryRecovery: '1',
        targetSha: priorSha,
        sealAgeSeconds: 120,
        invoke: 'canary_recovery_guard_check announce',
      });
      expect(rf.status).not.toBe(0);
      expect(rf.stderr).toContain('DRILL_MODE=rollback');

      // Guard 2: Rejected (falls back to scheduled break) when seal age > 900s!
      const staleSeal = runCase({
        drillMode: 'rollback',
        canaryRecovery: '1',
        targetSha: priorSha,
        sealAgeSeconds: 901,
        invoke: 'request_canary_recovery_break; echo "IMM=$CANARY_RECOVERY_IMMEDIATE"',
      });
      expect(staleSeal.status, staleSeal.stderr).toBe(0);
      expect(staleSeal.stdout).toContain('canary_recovery=fallback_scheduled');
      expect(staleSeal.stdout).toContain('IMM=0');
      expect(staleSeal.dockerCalls).toBe('');

      // Guard 2b: Rejected when audit commit timestamp is missing/unreadable!
      const missingAudit = runCase({
        drillMode: 'rollback',
        canaryRecovery: '1',
        targetSha: priorSha,
        sealAgeSeconds: null,
        invoke: 'request_canary_recovery_break; echo "IMM=$CANARY_RECOVERY_IMMEDIATE"',
      });
      expect(missingAudit.status, missingAudit.stderr).toBe(0);
      expect(missingAudit.stdout).toContain('canary_recovery=fallback_scheduled');
      expect(missingAudit.stdout).toContain('IMM=0');
      expect(missingAudit.dockerCalls).toBe('');

      // Guard 3: Rejected when target SHA != immediately-prior sealed SHA!
      const wrongTarget = runCase({
        drillMode: 'rollback',
        canaryRecovery: '1',
        targetSha: olderSha,
        sealAgeSeconds: 120,
        invoke: 'request_canary_recovery_break; echo "IMM=$CANARY_RECOVERY_IMMEDIATE"',
      });
      expect(wrongTarget.status, wrongTarget.stderr).toBe(0);
      expect(wrongTarget.stdout).toContain('canary_recovery=fallback_scheduled');
      expect(wrongTarget.stdout).toContain('IMM=0');
      expect(wrongTarget.dockerCalls).toBe('');

      // Guard 3b: Rejected when attest-committed-sha fails!
      const unattested = runCase({
        drillMode: 'rollback',
        canaryRecovery: '1',
        targetSha: priorSha,
        sealAgeSeconds: 120,
        attestRc: 1,
        invoke: 'request_canary_recovery_break; echo "IMM=$CANARY_RECOVERY_IMMEDIATE"',
      });
      expect(unattested.status, unattested.stderr).toBe(0);
      expect(unattested.stdout).toContain('canary_recovery=fallback_scheduled');
      expect(unattested.stdout).toContain('IMM=0');
      expect(unattested.dockerCalls).toBe('');

      // Guards 1+2+3+4+5 ALL PASS: announces immediate safe recovery break (>=120s notice, 180s break start target), admits window, writes auditable receipt!
      const admitted = runCase({
        drillMode: 'rollback',
        canaryRecovery: '1',
        targetSha: priorSha,
        sealAgeSeconds: 180,
        invoke: [
          'request_canary_recovery_break',
          'canary_recovery_window_admitted',
          'echo "ADMITTED_WINDOW=$CANARY_RECOVERY_IMMEDIATE AGE=$CANARY_RECOVERY_SEAL_AGE_SECONDS PRIOR=$CANARY_RECOVERY_PRIOR_SHA"',
          'record_drill_receipt sealed 1-abcd1234',
        ].join('\n'),
      });
      expect(admitted.status, `stdout=${admitted.stdout}\nstderr=${admitted.stderr}`).toBe(0);
      expect(admitted.dockerCalls).toContain('exec -i club-arena-engine node -');
      expect(admitted.stdout).toContain('canary_recovery=immediate');
      expect(admitted.stdout).toContain('seal_age_seconds=180');
      expect(admitted.stdout).toContain(`prior_sha=${priorSha}`);
      expect(admitted.stdout).toContain('ADMITTED_WINDOW=1 AGE=180');
      expect(admitted.stdout).toContain(
        `ENGINE_CANARY_RECOVERY=immediate seal_age_seconds=180 prior_sha=${priorSha}`
      );
      const receiptJson = JSON.parse(
        readFileSync(join(admitted.resultsDir, '99999-1.json'), 'utf8')
      ) as Record<string, unknown>;
      expect(receiptJson.canaryRecovery).toBe('immediate');
      expect(receiptJson.canaryRecoverySealAgeSeconds).toBe(180);
      expect(receiptJson.canaryRecoveryPriorSha).toBe(priorSha);

      // Verify install-engine-drill.sh rejects --canary-recovery with --mode rollforward
      const rejectInstall = spawnSync(
        'bash',
        [
          '-c',
          `id() { [ "\${1:-}" = -u ] && echo 0 || /usr/bin/id "$@"; }; export -f id; bash ${JSON.stringify(join(ROOT, 'server/scripts/install-engine-drill.sh'))} --mode rollforward --canary-recovery --target-sha ${priorSha} --control-sha ${controlSha} --run-id 99999-1 --actor tester --reason-b64 ${Buffer.from('rollforward must reject canary').toString('base64')} --not-after-epoch ${nowEpoch + 3600}`,
        ],
        { encoding: 'utf8' }
      );
      expect(rejectInstall.status).not.toBe(0);
      expect(rejectInstall.stderr).toContain('canary-recovery');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('11. auto-deploy-hetzner.yml passes --canary-recovery on canary breach and --warmup-mode on :03 diff while post-cutover-receipt.yml stays steady-state', () => {
    const deployDoc = parse(DEPLOY_WF) as {
      jobs: { deploy: { steps: Array<{ id?: string; run?: string }> } };
    };
    const steps = deployDoc.jobs.deploy.steps;
    const canaryRun = String(steps.find((s) => s.id === 'canary')?.run ?? '');
    const diffRun = String(steps.find((s) => s.id === 'baseline_diff')?.run ?? '');

    expect(canaryRun).toContain('install-engine-drill.sh');
    expect(canaryRun).toContain('--mode rollback');
    expect(canaryRun).toContain('--canary-recovery');

    expect(diffRun).toContain('scripts/release/post-cutover-baseline-diff.py');
    expect(diffRun).toContain('--warmup-mode');

    // Steady-state :15 receipt workflow must NOT pass --warmup-mode
    expect(RECEIPT_WF).toContain('scripts/release/post-cutover-baseline-diff.py');
    expect(RECEIPT_WF).not.toContain('--warmup-mode');
  });

  it('12. auto-deploy-hetzner.yml runs pre-freeze offline container boot smoke (--network=none --read-only) before floor/release intake', () => {
    const deployDoc = parse(DEPLOY_WF) as {
      jobs: { deploy: { steps: Array<{ id?: string; if?: string; run?: string }> } };
    };
    const steps = deployDoc.jobs.deploy.steps;
    const prepareIdx = steps.findIndex((s) => s.id === 'prepare');
    const postureIdx = steps.findIndex((s) => s.id === 'host_posture');
    const smokeIdx = steps.findIndex((s) => s.id === 'offline_boot_smoke');
    const floorIdx = steps.findIndex((s) => s.id === 'floor');
    const releaseIdx = steps.findIndex((s) => s.id === 'release');

    expect(prepareIdx).toBeGreaterThan(-1);
    expect(postureIdx).toBeGreaterThan(prepareIdx);
    expect(smokeIdx, 'offline_boot_smoke step must exist after host_posture').toBeGreaterThan(
      postureIdx
    );
    expect(smokeIdx, 'offline_boot_smoke step must run before floor/release intake').toBeLessThan(
      floorIdx
    );
    expect(floorIdx).toBeLessThan(releaseIdx);

    const smokeStep = steps[smokeIdx];
    expect(String(smokeStep.if ?? '')).toContain("steps.prepare.outputs.superseded_by == ''");
    const run = String(smokeStep.run ?? '');
    // Uses fail-closed $HSSH wrapper, bounded 30s timeout, strictly offline read-only container flags,
    // --name + EXIT cleanup trap (no exec so trap runs on timeout SIGKILL), and cleanup_local_credentials
    expect(run).toContain('"$HSSH"');
    expect(run).toMatch(/timeout\s+--signal=TERM\s+--kill-after=5s\s+30s/);
    expect(run).not.toMatch(/\bexec\s+timeout\b/);
    expect(run).toContain('--name "club-arena-boot-smoke-$RUN_KEY"');
    expect(run).toContain(
      `trap 'docker rm -f "club-arena-boot-smoke-$RUN_KEY" >/dev/null 2>&1 || true' EXIT`
    );
    expect(run).toContain('--network=none --read-only --memory=512m --pids-limit=128');
    expect(run).toContain('-e UV_THREADPOOL_SIZE=2');
    expect(run).toContain('--entrypoint node');
    expect(run).toContain('"$PREPARED_IMAGE_REF"');
    // Verifies Node runtime, package.json parse, compiled dist/index.js parse, and required native .node addons
    expect(run).toContain('package.json');
    expect(run).toContain('dist/index.js');
    expect(run).toContain('--check');
    expect(run).toContain('public_hist215_wtl.node');
    expect(run).toContain('legacy-census.node');
    // Fails closed if container exits non-zero or JSON lacks .ok == true, and reports in summary & STEP_OUTCOMES
    expect(run).toContain('GITHUB_STEP_SUMMARY');
    expect(run).toMatch(/jq -e '\.ok == true'/);
    expect(DEPLOY_WF).toContain('offline_boot_smoke=${{ steps.offline_boot_smoke.outcome }}');
    // cleanup_local_credentials must clean up offline-boot-smoke temp files
    const cleanupSection = DEPLOY_WF.slice(
      DEPLOY_WF.indexOf('cleanup_local_credentials() {'),
      DEPLOY_WF.indexOf('trap cleanup_local_credentials EXIT')
    );
    expect(cleanupSection).toContain('"$RUNNER_TEMP/offline-boot-smoke-$RUN_KEY.json"');
    expect(cleanupSection).toContain('"$RUNNER_TEMP/offline-boot-smoke-$RUN_KEY.err"');

    // Execute the exact inline smoke JS extracted from the workflow against real fixture directories
    const jsMatch = run.match(/read -r -d '' SMOKE_JS <<'NODE'(?: \|\| true)?\n([\s\S]*?)\nNODE/);
    expect(jsMatch, 'offline_boot_smoke must define SMOKE_JS heredoc').not.toBeNull();
    const smokeJs = jsMatch![1];
    // Must NEVER silently skip missing required native addons
    expect(smokeJs).not.toContain('if (!fs.existsSync(addon)) continue;');
    expect(smokeJs).toContain('required native addon missing:');

    mkdirSync(TMP_BASE, { recursive: true });
    const dir = mkdtempSync(join(TMP_BASE, 'offline-boot-smoke-'));
    try {
      // Test-only dlopen shim so cross-platform Vitest can prove happy-path addon loading without
      // adding any skip/backdoor to SMOKE_JS. Only files containing the exact test marker succeed;
      // corrupted addons fall through to real process.dlopen and fail closed.
      const dlopenPreload = join(dir, 'preload-dlopen.cjs');
      writeFileSync(
        dlopenPreload,
        `const fs = require('node:fs');
const origDlopen = process.dlopen;
process.dlopen = function(mod, filename, flags) {
  if (fs.readFileSync(filename, 'utf8') === 'TEST_VALID_ADDON_EXPORT') {
    mod.exports = { loaded: true };
    return;
  }
  return origDlopen.call(this, mod, filename, flags);
};
`
      );

      const makeApp = (
        name: string,
        indexSource: string | null,
        opts: {
          pkgRaw?: string;
          histAddon?: string | null;
          censusAddon?: string | null;
        } = {}
      ) => {
        const app = join(dir, name);
        mkdirSync(join(app, 'dist'), { recursive: true });
        writeFileSync(
          join(app, 'package.json'),
          opts.pkgRaw ?? JSON.stringify({ name: 'test', type: 'module' })
        );
        if (indexSource !== null) {
          writeFileSync(join(app, 'dist', 'index.js'), indexSource);
        }
        const histContent =
          opts.histAddon === undefined ? 'TEST_VALID_ADDON_EXPORT' : opts.histAddon;
        const censusContent =
          opts.censusAddon === undefined ? 'TEST_VALID_ADDON_EXPORT' : opts.censusAddon;
        if (histContent !== null) {
          mkdirSync(join(app, 'native', 'build'), { recursive: true });
          writeFileSync(join(app, 'native', 'build', 'public_hist215_wtl.node'), histContent);
        }
        if (censusContent !== null) {
          mkdirSync(join(app, 'native', 'legacy-census'), { recursive: true });
          writeFileSync(join(app, 'native', 'legacy-census', 'legacy-census.node'), censusContent);
        }
        return app;
      };

      // 1. Clean compiled ESM entrypoint with both required addons passes
      const okApp = makeApp('ok', 'import fs from "node:fs"; export const ready = Boolean(fs);\n');
      const okRes = spawnSync(process.execPath, ['-r', dlopenPreload, '-e', smokeJs], {
        encoding: 'utf8',
        env: { ...process.env, SMOKE_APP_DIR: okApp },
      });
      expect(okRes.status, okRes.stderr).toBe(0);
      const okJson = JSON.parse(okRes.stdout.trim()) as Record<string, unknown>;
      expect(okJson.ok).toBe(true);
      expect(okJson.node).toBe(process.version);
      expect(okJson.arch).toBe(process.arch);
      expect(okJson.entrypoint).toBe(join(okApp, 'dist', 'index.js'));
      expect(okJson.addonsLoaded).toEqual(['public_hist215_wtl.node', 'legacy-census.node']);

      // 2. Missing public_hist215_wtl.node fails closed (no preload needed)
      const missingHistApp = makeApp('missing-hist', 'export const ok = 1;\n', {
        histAddon: null,
      });
      const missingHistRes = spawnSync(process.execPath, ['-e', smokeJs], {
        encoding: 'utf8',
        env: { ...process.env, SMOKE_APP_DIR: missingHistApp },
      });
      expect(missingHistRes.status).not.toBe(0);
      expect(missingHistRes.stderr).toContain('required native addon missing:');
      expect(missingHistRes.stderr).toContain('public_hist215_wtl.node');

      // 3. Missing legacy-census.node fails closed even when public_hist215_wtl.node loads
      const missingCensusApp = makeApp('missing-census', 'export const ok = 1;\n', {
        censusAddon: null,
      });
      const missingCensusRes = spawnSync(process.execPath, ['-r', dlopenPreload, '-e', smokeJs], {
        encoding: 'utf8',
        env: { ...process.env, SMOKE_APP_DIR: missingCensusApp },
      });
      expect(missingCensusRes.status).not.toBe(0);
      expect(missingCensusRes.stderr).toContain('required native addon missing:');
      expect(missingCensusRes.stderr).toContain('legacy-census.node');

      // 4. Corrupted package.json fails closed
      const badPkgApp = makeApp('bad-pkg', 'export const ok = 1;\n', { pkgRaw: '{invalid-json' });
      const badPkgRes = spawnSync(process.execPath, ['-r', dlopenPreload, '-e', smokeJs], {
        encoding: 'utf8',
        env: { ...process.env, SMOKE_APP_DIR: badPkgApp },
      });
      expect(badPkgRes.status).not.toBe(0);

      // 5. Corrupted dist/index.js syntax fails closed
      const badSyntaxApp = makeApp('bad-syntax', 'import { from "broken";\n');
      const badSyntaxRes = spawnSync(process.execPath, ['-r', dlopenPreload, '-e', smokeJs], {
        encoding: 'utf8',
        env: { ...process.env, SMOKE_APP_DIR: badSyntaxApp },
      });
      expect(badSyntaxRes.status).not.toBe(0);

      // 6. Missing dist/index.js fails closed
      const missingApp = makeApp('missing-index', null);
      const missingRes = spawnSync(process.execPath, ['-r', dlopenPreload, '-e', smokeJs], {
        encoding: 'utf8',
        env: { ...process.env, SMOKE_APP_DIR: missingApp },
      });
      expect(missingRes.status).not.toBe(0);

      // 7. Corrupted native .node addon fails closed on real dlopen/ABI (NO preload)
      const badAddonApp = makeApp('bad-addon', 'export const ok = 1;\n', {
        histAddon: 'NOT_AN_ELF_BIN',
      });
      const badAddonRes = spawnSync(process.execPath, ['-e', smokeJs], {
        encoding: 'utf8',
        env: { ...process.env, SMOKE_APP_DIR: badAddonApp },
      });
      expect(badAddonRes.status).not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('13. engine-release-transaction.sh emits structured freezeDrainHistogram JSON (top-5 slowest) on clean drain and timeout, failing open on malformed metadata', () => {
    const tx = read('server/scripts/engine-release-transaction.sh');
    expect(tx).toContain('freeze_drain_histogram_observe() {');
    expect(tx).toContain('freeze_drain_histogram_emit() {');
    expect(tx).toContain('freeze_drain_histogram_poll() {');
    expect(tx).toContain('freeze_drain_histogram_on_exit() {');
    expect(tx).toContain('[engine-release-transaction] freezeDrainHistogram:');
    // Wired into wait loop, timeout/exit paths, and clean drain path
    expect(tx).toMatch(/while :; do[\s\S]*?freeze_drain_histogram_poll/);
    expect(tx).toMatch(/freeze_drain_histogram_emit false/);
    expect(tx).toMatch(/freeze_drain_histogram_on_exit "\$rc"/);

    const start = tx.indexOf('# FREEZE-DRAIN HISTOGRAM');
    const end = tx.indexOf('\nwhile :; do', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const histogramFns = tx.slice(start, end);

    mkdirSync(TMP_BASE, { recursive: true });
    const dir = mkdtempSync(join(TMP_BASE, 'freeze-drain-hist-'));
    try {
      const parseHistogramLines = (stdout: string) =>
        stdout
          .split('\n')
          .filter((l) => l.includes('[engine-release-transaction] freezeDrainHistogram: '))
          .map((l) =>
            JSON.parse(
              l.slice(l.indexOf('freezeDrainHistogram: ') + 'freezeDrainHistogram: '.length)
            )
          ) as Array<{
          totalTablesTracked: number;
          totalDrainSeconds: number;
          timedOut: boolean;
          topSlowest: Array<{
            tableId: string;
            firstSeenAt: number;
            drainedAt: number | null;
            drainSeconds: number;
            drained: boolean;
            game?: string;
            variant?: string;
          }>;
        }>;

      const T = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
      const stateClean = join(dir, 'clean.json');
      const cleanScript = `
set -Eeuo pipefail
FREEZE_DRAIN_HISTOGRAM_FILE=${JSON.stringify(stateClean)}
FREEZE_DRAIN_HISTOGRAM_EMITTED=0
${histogramFns}
# Pre-freeze idle poll should not start drain clock
freeze_drain_histogram_observe '{"running":true,"maintenance":{"active":false,"phase":"idle","unparkedTables":0,"unparkedTableIds":[]}}' 900
# Freeze starts at t=1000 with 7 cards_in_air tables + 1 non-cards_in_air table
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'announcing',
          unparkedTables: 8,
          unparkedReasons: { cards_in_air: 7, f06_preparation_unresolved: 1 },
          unparkedTableIds: [
            { tableId: T(1), reason: 'cards_in_air', game: 'NLH', variant: 'nlh' },
            { tableId: T(2), reason: 'cards_in_air', game: 'PLO4' },
            { tableId: T(3), reason: 'cards_in_air' },
            { tableId: T(4), reason: 'cards_in_air', variant: 'plo5' },
            { tableId: T(5), reason: 'cards_in_air', game: 'PLO6', variant: 'plo6' },
            { tableId: T(6), reason: 'cards_in_air', game: 'NLH' },
            { tableId: T(7), reason: 'cards_in_air', game: 'PLO5', variant: 'plo5_hi_lo' },
            { tableId: T(8), reason: 'f06_preparation_unresolved' },
          ],
        },
      })}' 1000
# t=1010: T1 drained
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'announcing',
          unparkedTables: 6,
          unparkedReasons: { cards_in_air: 6 },
          unparkedTableIds: [T(2), T(3), T(4), T(5), T(6), T(7)].map((tableId) => ({
            tableId,
            reason: 'cards_in_air',
          })),
        },
      })}' 1010
# t=1025: T2 & T3 drained
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'announcing',
          unparkedTables: 4,
          unparkedReasons: { cards_in_air: 4 },
          unparkedTableIds: [T(4), T(5), T(6), T(7)].map((tableId) => ({
            tableId,
            reason: 'cards_in_air',
          })),
        },
      })}' 1025
# t=1050: T4 drained
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'counting_down',
          unparkedTables: 3,
          unparkedReasons: { cards_in_air: 3 },
          unparkedTableIds: [T(5), T(6), T(7)].map((tableId) => ({
            tableId,
            reason: 'cards_in_air',
          })),
        },
      })}' 1050
# t=1075: T5 drained
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'counting_down',
          unparkedTables: 2,
          unparkedReasons: { cards_in_air: 2 },
          unparkedTableIds: [T(6), T(7)].map((tableId) => ({
            tableId,
            reason: 'cards_in_air',
          })),
        },
      })}' 1075
# t=1090: T6 drained
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'counting_down',
          unparkedTables: 1,
          unparkedReasons: { cards_in_air: 1 },
          unparkedTableIds: [{ tableId: T(7), reason: 'cards_in_air' }],
        },
      })}' 1090
# t=1115: all drained
freeze_drain_histogram_observe '{"running":true,"maintenance":{"active":true,"phase":"counting_down","unparkedTables":0,"unparkedReasons":{},"unparkedTableIds":[]}}' 1115
freeze_drain_histogram_emit false 1115
# Second emit must be idempotent (no duplicate line)
freeze_drain_histogram_emit false 1120
`;
      const cleanRes = spawnSync('bash', ['-c', cleanScript], { encoding: 'utf8' });
      expect(cleanRes.status, cleanRes.stderr).toBe(0);
      const cleanLines = parseHistogramLines(cleanRes.stdout);
      expect(cleanLines).toHaveLength(1);
      const clean = cleanLines[0];
      expect(clean.totalTablesTracked).toBe(7);
      expect(clean.totalDrainSeconds).toBe(115);
      expect(clean.timedOut).toBe(false);
      expect(clean.topSlowest).toHaveLength(5);
      expect(clean.topSlowest.map((r) => r.tableId)).toEqual([T(7), T(6), T(5), T(4), T(2)]);
      expect(clean.topSlowest.map((r) => r.drainSeconds)).toEqual([115, 90, 75, 50, 25]);
      expect(clean.topSlowest[0]).toMatchObject({
        tableId: T(7),
        firstSeenAt: 1000,
        drainedAt: 1115,
        drainSeconds: 115,
        drained: true,
        game: 'PLO5',
        variant: 'plo5_hi_lo',
      });

      // Scenario 2: Timeout while one table is still holding cards_in_air
      const stateTimeout = join(dir, 'timeout.json');
      const timeoutScript = `
set -Eeuo pipefail
FREEZE_DRAIN_HISTOGRAM_FILE=${JSON.stringify(stateTimeout)}
FREEZE_DRAIN_HISTOGRAM_EMITTED=0
${histogramFns}
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'counting_down',
          unparkedTables: 2,
          unparkedReasons: { cards_in_air: 2 },
          unparkedTableIds: [
            { tableId: T(1), reason: 'cards_in_air', game: 'NLH' },
            { tableId: T(2), reason: 'cards_in_air', variant: 'plo5' },
          ],
        },
      })}' 2000
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'counting_down',
          unparkedTables: 1,
          unparkedReasons: { cards_in_air: 1 },
          unparkedTableIds: [{ tableId: T(2), reason: 'cards_in_air' }],
        },
      })}' 2020
freeze_drain_histogram_emit true 2120
`;
      const timeoutRes = spawnSync('bash', ['-c', timeoutScript], { encoding: 'utf8' });
      expect(timeoutRes.status, timeoutRes.stderr).toBe(0);
      const timeoutLines = parseHistogramLines(timeoutRes.stdout);
      expect(timeoutLines).toHaveLength(1);
      expect(timeoutLines[0].timedOut).toBe(true);
      expect(timeoutLines[0].totalTablesTracked).toBe(2);
      expect(timeoutLines[0].totalDrainSeconds).toBe(120);
      expect(timeoutLines[0].topSlowest[0]).toMatchObject({
        tableId: T(2),
        firstSeenAt: 2000,
        drainedAt: null,
        drainSeconds: 120,
        drained: false,
        variant: 'plo5',
      });
      expect(timeoutLines[0].topSlowest[1]).toMatchObject({
        tableId: T(1),
        firstSeenAt: 2000,
        drainedAt: 2020,
        drainSeconds: 20,
        drained: true,
        game: 'NLH',
      });

      // Scenario 3: Malformed/missing metadata NEVER fails or blocks swap
      const stateMalformed = join(dir, 'malformed.json');
      const malformedScript = `
set -Eeuo pipefail
FREEZE_DRAIN_HISTOGRAM_FILE=${JSON.stringify(stateMalformed)}
FREEZE_DRAIN_HISTOGRAM_EMITTED=0
${histogramFns}
freeze_drain_histogram_observe '{not valid json' 3000
freeze_drain_histogram_observe '' 3001
freeze_drain_histogram_observe 'null' 3002
freeze_drain_histogram_observe '{"maintenance":"oops"}' 3003
freeze_drain_histogram_observe '{"maintenance":{"active":true,"unparkedTableIds":[null,42,{},{"reason":"cards_in_air"},{"tableId":"t-ok","reason":"cards_in_air"}]}}' 3005
freeze_drain_histogram_observe '{"maintenance":{"active":true,"unparkedTableIds":[]}}' 3012
freeze_drain_histogram_emit false 3012
`;
      const malformedRes = spawnSync('bash', ['-c', malformedScript], { encoding: 'utf8' });
      expect(malformedRes.status, malformedRes.stderr).toBe(0);
      const malformedLines = parseHistogramLines(malformedRes.stdout);
      expect(malformedLines).toHaveLength(1);
      expect(malformedLines[0].totalTablesTracked).toBe(1);
      expect(malformedLines[0].topSlowest[0].tableId).toBe('t-ok');
      expect(malformedLines[0].topSlowest[0].drainSeconds).toBe(7);

      // Scenario 4: Uncertified break ends (phase: 'last_hand' -> active: false, phase: 'idle', unparkedTableIds: [])
      // Blocker table must NEVER be falsely stamped as drained: true!
      const stateUncertified = join(dir, 'uncertified.json');
      const uncertifiedScript = `
set -Eeuo pipefail
FREEZE_DRAIN_HISTOGRAM_FILE=${JSON.stringify(stateUncertified)}
FREEZE_DRAIN_HISTOGRAM_EMITTED=0
${histogramFns}
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'last_hand',
          unparkedTables: 2,
          unparkedReasons: { cards_in_air: 2 },
          unparkedTableIds: [
            { tableId: T(1), reason: 'cards_in_air', game: 'NLH' },
            { tableId: T(2), reason: 'cards_in_air', game: 'PLO5' },
          ],
        },
      })}' 4000
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'last_hand',
          unparkedTables: 1,
          unparkedReasons: { cards_in_air: 1 },
          unparkedTableIds: [{ tableId: T(2), reason: 'cards_in_air', game: 'PLO5' }],
        },
      })}' 4030
# Break ends uncertified: MaintenanceBreak.ts resets active=false, phase='idle', unparkedTableIds=[]
freeze_drain_histogram_observe '{"running":true,"maintenance":{"active":false,"phase":"idle","unparkedTables":0,"unparkedTableIds":[]}}' 4420
freeze_drain_histogram_emit true 4425
`;
      const uncertifiedRes = spawnSync('bash', ['-c', uncertifiedScript], { encoding: 'utf8' });
      expect(uncertifiedRes.status, uncertifiedRes.stderr).toBe(0);
      const uncertifiedLines = parseHistogramLines(uncertifiedRes.stdout);
      expect(uncertifiedLines).toHaveLength(1);
      expect(uncertifiedLines[0].timedOut).toBe(true);
      expect(uncertifiedLines[0].totalTablesTracked).toBe(2);
      expect(uncertifiedLines[0].topSlowest[0]).toMatchObject({
        tableId: T(2),
        firstSeenAt: 4000,
        drainedAt: null,
        drained: false,
        game: 'PLO5',
      });
      expect(uncertifiedLines[0].topSlowest[1]).toMatchObject({
        tableId: T(1),
        firstSeenAt: 4000,
        drainedAt: 4030,
        drainSeconds: 30,
        drained: true,
        game: 'NLH',
      });

      // Scenario 5 (Incident 9297e35e / run 48002892425): All cards_in_air tables drain,
      // but a non-cards_in_air durability blocker holds the break shut past admission.
      // Histogram must still expose nonCiaBlockers and lastUnparkedReasons without
      // perturbing cards_in_air counts.
      const stateNonCia = join(dir, 'non-cia.json');
      const nonCiaScript = `
set -Eeuo pipefail
FREEZE_DRAIN_HISTOGRAM_FILE=${JSON.stringify(stateNonCia)}
FREEZE_DRAIN_HISTOGRAM_EMITTED=0
${histogramFns}
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'counting_down',
          unparkedTables: 2,
          unparkedReasons: { cards_in_air: 1, bank_park_write_incomplete: 1 },
          unparkedTableIds: [
            { tableId: T(1), reason: 'cards_in_air', game: 'NLH' },
            { tableId: T(9), reason: 'bank_park_write_incomplete', game: 'PLO4' },
          ],
        },
      })}' 5000
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'counting_down',
          unparkedTables: 1,
          unparkedReasons: { bank_park_write_incomplete: 1 },
          unparkedTableIds: [{ tableId: T(9), reason: 'bank_park_write_incomplete', game: 'PLO4' }],
        },
      })}' 5015
freeze_drain_histogram_observe '{"running":true,"maintenance":{"active":true,"phase":"counting_down","unparkedTables":0,"unparkedReasons":{},"unparkedTableIds":[]}}' 5080
freeze_drain_histogram_emit true 5400
`;
      const nonCiaRes = spawnSync('bash', ['-c', nonCiaScript], { encoding: 'utf8' });
      expect(nonCiaRes.status, nonCiaRes.stderr).toBe(0);
      const nonCiaLines = parseHistogramLines(nonCiaRes.stdout) as Array<
        Record<string, unknown> & {
          totalTablesTracked: number;
          remainingBlockers: number;
          nonCiaBlockers?: Array<{
            tableId: string;
            reason: string;
            firstSeenAt: number;
            clearedAt: number | null;
            heldSeconds: number;
            cleared: boolean;
            game?: string;
          }>;
          lastUnparkedReasons?: Record<string, number>;
        }
      >;
      expect(nonCiaLines).toHaveLength(1);
      expect(nonCiaLines[0].totalTablesTracked).toBe(1);
      expect(nonCiaLines[0].remainingBlockers).toBe(0);
      expect(nonCiaLines[0].nonCiaBlockers).toHaveLength(1);
      expect(nonCiaLines[0].nonCiaBlockers?.[0]).toMatchObject({
        tableId: T(9),
        reason: 'bank_park_write_incomplete',
        firstSeenAt: 5000,
        clearedAt: 5080,
        heldSeconds: 80,
        cleared: true,
        game: 'PLO4',
      });
      expect(nonCiaLines[0].lastUnparkedReasons).toEqual({ bank_park_write_incomplete: 1 });

      // Scenario 5: Multi-break reset (Break 1 t=1000 -> idle t=1420 -> Break 2 t=11800, drains t=11815)
      // Must reset state on False -> True transition: totalDrainSeconds == 15 and zero Break 1 tables leak!
      const stateMulti = join(dir, 'multi-break.json');
      const multiScript = `
set -Eeuo pipefail
FREEZE_DRAIN_HISTOGRAM_FILE=${JSON.stringify(stateMulti)}
FREEZE_DRAIN_HISTOGRAM_EMITTED=0
${histogramFns}
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'last_hand',
          unparkedTables: 1,
          unparkedReasons: { cards_in_air: 1 },
          unparkedTableIds: [{ tableId: T(1), reason: 'cards_in_air', game: 'NLH' }],
        },
      })}' 1000
freeze_drain_histogram_observe '{"running":true,"maintenance":{"active":false,"phase":"idle","unparkedTables":0,"unparkedTableIds":[]}}' 1420
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'last_hand',
          unparkedTables: 1,
          unparkedReasons: { cards_in_air: 1 },
          unparkedTableIds: [{ tableId: T(2), reason: 'cards_in_air', game: 'PLO4' }],
        },
      })}' 11800
freeze_drain_histogram_observe '{"running":true,"maintenance":{"active":true,"phase":"counting_down","unparkedTables":0,"unparkedTableIds":[]}}' 11815
freeze_drain_histogram_emit false 11815
`;
      const multiRes = spawnSync('bash', ['-c', multiScript], { encoding: 'utf8' });
      expect(multiRes.status, multiRes.stderr).toBe(0);
      const multiLines = parseHistogramLines(multiRes.stdout);
      expect(multiLines).toHaveLength(1);
      expect(multiLines[0].timedOut).toBe(false);
      expect(multiLines[0].totalTablesTracked).toBe(1);
      expect(multiLines[0].totalDrainSeconds).toBe(15);
      expect(multiLines[0].topSlowest).toHaveLength(1);
      expect(multiLines[0].topSlowest[0]).toMatchObject({
        tableId: T(2),
        firstSeenAt: 11800,
        drainedAt: 11815,
        drainSeconds: 15,
        drained: true,
        game: 'PLO4',
      });

      // Scenario 6: freeze_drain_histogram_poll gates /health curl to [T-4m, T+6m] around scheduled/recovery windows
      // or when a histogram state file already exists.
      const bash4 = ['/opt/homebrew/bin/bash', '/usr/local/bin/bash', '/bin/bash'].find((p) => {
        const probe = spawnSync(p, ['-c', 'echo "${BASH_VERSINFO[0]}"'], { encoding: 'utf8' });
        return probe.status === 0 && Number(probe.stdout.trim()) >= 4;
      });
      expect(bash4, 'Bash 4+ required for histogram poll gate test').toBeTruthy();
      const pollBin = join(dir, 'poll-bin');
      const curlLog = join(dir, 'curl.calls');
      const statePoll = join(dir, 'poll-gate.json');
      mkdirSync(pollBin, { recursive: true });
      writeFileSync(curlLog, '');
      writeFileSync(
        join(pollBin, 'curl'),
        `#!/usr/bin/env bash
echo "CALLED" >> ${JSON.stringify(curlLog)}
printf '%s\n' '{"running":true,"maintenance":{"active":false,"phase":"idle","unparkedTables":0,"unparkedTableIds":[]}}'
`,
        { mode: 0o755 }
      );
      // 2026-12-01 04:00:00 America/Chicago (CST = UTC-6) == 2026-12-01T10:00:00Z == 1796119200
      const chicago0400 = Math.floor(Date.parse('2026-12-01T10:00:00Z') / 1000);
      const pollScript = `
set -Eeuo pipefail
export PATH=${JSON.stringify(pollBin)}:"$PATH"
export ROUTINE_START_HOURS="4"
FREEZE_DRAIN_HISTOGRAM_FILE=${JSON.stringify(statePoll)}
FREEZE_DRAIN_HISTOGRAM_EMITTED=0
${histogramFns}
# Outside [T-4m, T+6m]: 03:55:00 Chicago (-300s) -> must NOT curl
freeze_drain_histogram_poll $((${chicago0400} - 300))
# Outside [T-4m, T+6m]: 04:06:30 Chicago (+390s) -> must NOT curl
freeze_drain_histogram_poll $((${chicago0400} + 390))
echo "BEFORE_WINDOW=$(wc -l < ${JSON.stringify(curlLog)} | tr -d ' ')"
# Inside [T-4m, T+6m]: 03:56:00 Chicago (-240s) -> MUST curl
freeze_drain_histogram_poll $((${chicago0400} - 240))
# Inside [T-4m, T+6m]: 04:05:59 Chicago (+359s) -> MUST curl
freeze_drain_histogram_poll $((${chicago0400} + 359))
echo "INSIDE_WINDOW=$(wc -l < ${JSON.stringify(curlLog)} | tr -d ' ')"
# Recovery window outside routine hours: 02:30:00 Chicago (-5400s) with RECOVERY_REQUESTED=1 -> MUST curl
RECOVERY_REQUESTED=1 freeze_drain_histogram_poll $((${chicago0400} - 5400))
echo "RECOVERY_WINDOW=$(wc -l < ${JSON.stringify(curlLog)} | tr -d ' ')"
# Existing state file outside routine hours: 04:15:00 Chicago (+900s) -> MUST curl
printf '{"startedAt":1,"inBreak":true,"tables":{}}\n' > "$FREEZE_DRAIN_HISTOGRAM_FILE"
freeze_drain_histogram_poll $((${chicago0400} + 900))
echo "EXISTING_STATE=$(wc -l < ${JSON.stringify(curlLog)} | tr -d ' ')"
`;
      const pollRes = spawnSync(bash4!, ['-c', pollScript], { encoding: 'utf8' });
      expect(pollRes.status, pollRes.stderr).toBe(0);
      expect(pollRes.stdout).toContain('BEFORE_WINDOW=0');
      expect(pollRes.stdout).toContain('INSIDE_WINDOW=2');
      expect(pollRes.stdout).toContain('RECOVERY_WINDOW=3');
      expect(pollRes.stdout).toContain('EXISTING_STATE=4');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('14. freezeDrainHistogram emits p50/p95/max/remainingBlockers and Publish Through Hetzner Club Arena surfaces it fail-open into GITHUB_STEP_SUMMARY', () => {
    const tx = read('server/scripts/engine-release-transaction.sh');
    const wf = read('.github/workflows/auto-deploy-hetzner.yml');

    const startIdx = tx.indexOf('freeze_drain_histogram_observe() {');
    const endIdx = tx.indexOf('freeze_drain_histogram_on_exit() {');
    expect(startIdx).toBeGreaterThan(-1);
    expect(endIdx).toBeGreaterThan(startIdx);
    const onExitEnd = tx.indexOf('\n}\n', endIdx) + 3;
    const histogramFns = tx.slice(startIdx, onExitEnd);

    // Workflow must contain the fail-open summary step inside the deploy job
    const deployJobStart = wf.indexOf('name: Publish Through Hetzner Club Arena');
    const nextJobStart = wf.indexOf('\n  record-receipt:\n', deployJobStart);
    expect(deployJobStart).toBeGreaterThan(-1);
    expect(nextJobStart).toBeGreaterThan(deployJobStart);
    const deployJob = wf.slice(deployJobStart, nextJobStart);

    const stepMarker = 'id: freeze_drain_summary';
    const stepIdx = deployJob.indexOf(stepMarker);
    expect(
      stepIdx,
      'auto-deploy-hetzner.yml deploy job must define id: freeze_drain_summary'
    ).toBeGreaterThan(-1);
    const stepRunStart = deployJob.indexOf('run: |\n', stepIdx);
    expect(stepRunStart).toBeGreaterThan(stepIdx);
    const afterRun = deployJob.slice(stepRunStart + 'run: |\n'.length);
    const nextStepMatch = afterRun.match(/\n {6}- /);
    const rawStepBlock = nextStepMatch ? afterRun.slice(0, nextStepMatch.index) : afterRun;
    const stepScript = rawStepBlock
      .split('\n')
      .map((line) => (line.startsWith('          ') ? line.slice(10) : line))
      .join('\n');

    mkdirSync(TMP_BASE, { recursive: true });
    const dir = mkdtempSync(join(TMP_BASE, 'freeze-drain-summary-'));
    try {
      const T = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

      // 1. Run engine-release-transaction.sh histogram emitter on 6 tables (drain times: 5, 10, 15, 25, 40, 80 -> p50=15, p95=80, max=80, samples=6, blockers=0)
      const stateClean = join(dir, 'clean.json');
      const cleanScript = `
set -Eeuo pipefail
FREEZE_DRAIN_HISTOGRAM_FILE=${JSON.stringify(stateClean)}
FREEZE_DRAIN_HISTOGRAM_EMITTED=0
${histogramFns}
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'last_hand',
          unparkedTableIds: [1, 2, 3, 4, 5, 6].map((n) => ({
            tableId: T(n),
            reason: 'cards_in_air',
          })),
        },
      })}' 1000
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'last_hand',
          unparkedTableIds: [2, 3, 4, 5, 6].map((n) => ({
            tableId: T(n),
            reason: 'cards_in_air',
          })),
        },
      })}' 1005
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'last_hand',
          unparkedTableIds: [3, 4, 5, 6].map((n) => ({
            tableId: T(n),
            reason: 'cards_in_air',
          })),
        },
      })}' 1010
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'last_hand',
          unparkedTableIds: [4, 5, 6].map((n) => ({
            tableId: T(n),
            reason: 'cards_in_air',
          })),
        },
      })}' 1015
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'last_hand',
          unparkedTableIds: [5, 6].map((n) => ({
            tableId: T(n),
            reason: 'cards_in_air',
          })),
        },
      })}' 1025
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'last_hand',
          unparkedTableIds: [{ tableId: T(6), reason: 'cards_in_air' }],
        },
      })}' 1040
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: { active: true, phase: 'counting_down', unparkedTableIds: [] },
      })}' 1080
freeze_drain_histogram_emit false 1080
`;
      const emitRes = spawnSync('bash', ['-c', cleanScript], { encoding: 'utf8' });
      expect(emitRes.status, emitRes.stderr).toBe(0);
      const histLine = emitRes.stdout
        .split('\n')
        .find((l) => l.includes('[engine-release-transaction] freezeDrainHistogram: '));
      expect(histLine).toBeTruthy();
      const parsed = JSON.parse(
        histLine!.slice(
          histLine!.indexOf('freezeDrainHistogram: ') + 'freezeDrainHistogram: '.length
        )
      );
      expect(parsed).toMatchObject({
        totalTablesTracked: 6,
        totalDrainSeconds: 80,
        timedOut: false,
        p50DrainSeconds: 15,
        p95DrainSeconds: 80,
        maxDrainSeconds: 80,
        remainingBlockers: 0,
      });

      // 2. Feed emitted log into the workflow step script -> verify concise Markdown line in GITHUB_STEP_SUMMARY
      const runKey = '987654321-1';
      const logFile = join(dir, `engine-release-${runKey}.log`);
      const summaryFile = join(dir, 'summary-clean.md');
      writeFileSync(logFile, `some preamble\n${histLine}\nENGINE_RELEASE_RESULT=sealed\n`);
      writeFileSync(summaryFile, '');
      const wfCleanRes = spawnSync('bash', ['-c', stepScript], {
        encoding: 'utf8',
        env: {
          ...process.env,
          RUNNER_TEMP: dir,
          RUN_KEY: runKey,
          GITHUB_STEP_SUMMARY: summaryFile,
          HSSH: '',
        },
      });
      expect(wfCleanRes.status, wfCleanRes.stderr).toBe(0);
      const mdClean = readFileSync(summaryFile, 'utf8');
      expect(mdClean).toMatch(/Freeze-Drain Histogram/i);
      expect(mdClean).toContain('p50=`15s`');
      expect(mdClean).toContain('p95=`80s`');
      expect(mdClean).toContain('max=`80s`');
      expect(mdClean).toContain('samples=`6`');
      expect(mdClean).toContain('remaining blockers=`0`');

      // 3. Timeout with 2 remaining blockers
      const stateTo = join(dir, 'timeout.json');
      const toScript = `
set -Eeuo pipefail
FREEZE_DRAIN_HISTOGRAM_FILE=${JSON.stringify(stateTo)}
FREEZE_DRAIN_HISTOGRAM_EMITTED=0
${histogramFns}
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'last_hand',
          unparkedTableIds: [1, 2, 3].map((n) => ({ tableId: T(n), reason: 'cards_in_air' })),
        },
      })}' 2000
freeze_drain_histogram_observe '${JSON.stringify({
        running: true,
        maintenance: {
          active: true,
          phase: 'last_hand',
          unparkedTableIds: [2, 3].map((n) => ({ tableId: T(n), reason: 'cards_in_air' })),
        },
      })}' 2020
freeze_drain_histogram_emit true 2120
`;
      const toEmitRes = spawnSync('bash', ['-c', toScript], { encoding: 'utf8' });
      expect(toEmitRes.status, toEmitRes.stderr).toBe(0);
      const toHistLine = toEmitRes.stdout
        .split('\n')
        .find((l) => l.includes('[engine-release-transaction] freezeDrainHistogram: '))!;
      const toParsed = JSON.parse(
        toHistLine.slice(
          toHistLine.indexOf('freezeDrainHistogram: ') + 'freezeDrainHistogram: '.length
        )
      );
      expect(toParsed).toMatchObject({
        totalTablesTracked: 3,
        timedOut: true,
        p50DrainSeconds: 120,
        p95DrainSeconds: 120,
        maxDrainSeconds: 120,
        remainingBlockers: 2,
      });

      const summaryTo = join(dir, 'summary-timeout.md');
      writeFileSync(logFile, `${toHistLine}\n`);
      writeFileSync(summaryTo, '');
      const wfToRes = spawnSync('bash', ['-c', stepScript], {
        encoding: 'utf8',
        env: {
          ...process.env,
          RUNNER_TEMP: dir,
          RUN_KEY: runKey,
          GITHUB_STEP_SUMMARY: summaryTo,
          HSSH: '',
        },
      });
      expect(wfToRes.status, wfToRes.stderr).toBe(0);
      const mdTo = readFileSync(summaryTo, 'utf8');
      expect(mdTo).toContain('samples=`3`');
      expect(mdTo).toContain('remaining blockers=`2`');
      expect(mdTo).toMatch(/timed out/i);

      // 4. Fail-open when absent or malformed
      const summaryAbsent = join(dir, 'summary-absent.md');
      writeFileSync(logFile, 'ENGINE_RELEASE_RESULT=sealed\n');
      writeFileSync(summaryAbsent, '');
      const wfAbsentRes = spawnSync('bash', ['-c', stepScript], {
        encoding: 'utf8',
        env: {
          ...process.env,
          RUNNER_TEMP: dir,
          RUN_KEY: runKey,
          GITHUB_STEP_SUMMARY: summaryAbsent,
          HSSH: '',
        },
      });
      expect(wfAbsentRes.status, wfAbsentRes.stderr).toBe(0);
      expect(readFileSync(summaryAbsent, 'utf8')).toBe('');

      const summaryBad = join(dir, 'summary-bad.md');
      writeFileSync(logFile, '[engine-release-transaction] freezeDrainHistogram: {not-json\n');
      writeFileSync(summaryBad, '');
      const wfBadRes = spawnSync('bash', ['-c', stepScript], {
        encoding: 'utf8',
        env: {
          ...process.env,
          RUNNER_TEMP: dir,
          RUN_KEY: runKey,
          GITHUB_STEP_SUMMARY: summaryBad,
          HSSH: '',
        },
      });
      expect(wfBadRes.status, wfBadRes.stderr).toBe(0);
      expect(readFileSync(summaryBad, 'utf8')).toBe('');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Wave H release-control hygiene & spectator hardening', () => {
  it('excludes server/standby/** from LATEST_REQUIRED and git diff so backup-only commits never trigger RELEASE_REQUIRED=true', () => {
    const stageSrc = read('.github/workflows/stage-engine-release.yml');
    const stageDoc = parse(stageSrc) as {
      jobs: { detect: { steps: Array<{ id?: string; run?: string }> } };
    };
    const changeStep = stageDoc.jobs.detect.steps.find((s) => s.id === 'change');
    expect(changeStep?.run).toBeTruthy();
    expect(stageSrc).toContain("':(exclude)server/standby/**'");
    expect(DEPLOY_WF).toContain("':(exclude)server/standby/**'");

    mkdirSync(TMP_BASE, { recursive: true });
    const dir = mkdtempSync(join(TMP_BASE, 'standby-exclude-'));
    try {
      const env = {
        ...gitEnvironmentForCwd(),
        GIT_AUTHOR_NAME: 'Standby exclude fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
        GIT_COMMITTER_NAME: 'Standby exclude fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      };
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
      const commit = (relPath: string, content: string) => {
        mkdirSync(dirname(join(dir, relPath)), { recursive: true });
        writeFileSync(join(dir, relPath), content);
        git('add', '.');
        git('commit', '-qm', `change ${relPath}`);
        return git('rev-parse', 'HEAD');
      };

      git('init', '-q');
      const liveEngine = commit('server/src/GameServer.ts', 'engine v1');
      const before = commit('src/pages/Lobby.tsx', 'client v1');
      const standbyAfter = commit(
        'server/standby/standby-engine.sh',
        '#!/usr/bin/env bash\n# backup-only\n'
      );

      const healthFile = join(dir, 'health.json');
      writeFileSync(healthFile, JSON.stringify({ releaseSha: liveEngine, status: 'ok' }));
      const outputFile = join(dir, 'github-output');
      writeFileSync(outputFile, '');

      const res = spawnSync('bash', ['-c', changeStep!.run!], {
        cwd: dir,
        encoding: 'utf8',
        env: {
          ...env,
          AFTER_SHA: standbyAfter,
          BEFORE_SHA: before,
          ENGINE_HEALTH_URL: pathToFileURL(healthFile).href,
          EVENT_NAME: 'push',
          GITHUB_OUTPUT: outputFile,
        },
      });
      expect(res.status, `stdout=${res.stdout}\nstderr=${res.stderr}`).toBe(0);
      const outputs = Object.fromEntries(
        readFileSync(outputFile, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => {
            const idx = line.indexOf('=');
            return [line.slice(0, idx), line.slice(idx + 1)];
          })
      );
      expect(outputs.release_required).toBe('false');
      expect(outputs.offer_reason).toBe('current');
      expect(res.stdout).toContain(`Exact engine component SHA: ${liveEngine}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('emits structured cutover-spectator-not-observed.json on HTTP 402/5xx or setup failure without fabricating a sealed witness', () => {
    const corr = spectatorCorrelator as Record<string, unknown>;
    expect(typeof corr.classifySpectatorSetupFailure).toBe('function');
    expect(typeof corr.setupNotObservedRecord).toBe('function');

    const classify = corr.classifySpectatorSetupFailure as (
      obs: unknown,
      err?: string
    ) => { reason: string; httpStatus: number | null; stage: string | null };
    const makeRecord = corr.setupNotObservedRecord as (
      args: Record<string, unknown>
    ) => Record<string, unknown>;

    expect(
      classify({
        schemaVersion: 1,
        stage: 'boot',
        events: [
          {
            elapsedMs: 1200,
            stage: 'boot',
            event: 'response',
            kind: 'navigation',
            host: 'smarter.poker',
            path: '/[document]',
            status: 402,
          },
        ],
      })
    ).toEqual({ reason: 'spectator_boot_http_402', httpStatus: 402, stage: 'boot' });

    expect(
      classify({
        schemaVersion: 1,
        stage: 'boot',
        events: [
          {
            elapsedMs: 900,
            stage: 'boot',
            event: 'response',
            kind: 'navigation',
            host: 'smarter.poker',
            path: '/[document]',
            status: 502,
          },
        ],
      })
    ).toEqual({ reason: 'spectator_boot_http_502', httpStatus: 502, stage: 'boot' });

    expect(classify({ schemaVersion: 1, stage: 'terms', events: [] }, 'timeout')).toEqual({
      reason: 'spectator_setup_failed',
      httpStatus: null,
      stage: 'terms',
    });

    const runId = '46915578056-1';
    const receipt = {
      runId,
      result: 'sealed',
      sha: 'a'.repeat(40),
      instanceId: '1-abcd1234',
      completionRuntime: { instanceId: '1-abcd1234' },
      startedAt: '2026-12-02T16:00:15Z',
    };
    const rec = makeRecord({
      runId,
      target: receipt.sha,
      reason: 'spectator_boot_http_402',
      httpStatus: 402,
      stage: 'boot',
      servingSha: 'b'.repeat(40),
      at: Date.parse('2026-12-02T15:59:00Z'),
    });

    const outcome = spectatorCorrelator.spectatorOutcome({
      receipt: JSON.stringify(receipt),
      witness: '',
      notObserved: JSON.stringify(rec),
      runId,
    });
    expect(outcome).toEqual({ outcome: 'not-observed', record: rec });
    expect(outcome).not.toHaveProperty('sealed');

    // Fail-closed: wrong runId, empty reason, forged sealed outcome, or contradiction still throw
    expect(() =>
      spectatorCorrelator.spectatorOutcome({
        receipt: JSON.stringify(receipt),
        witness: '',
        notObserved: JSON.stringify({ ...rec, runId: '46915578056-2' }),
        runId,
      })
    ).toThrow();
    expect(() =>
      spectatorCorrelator.spectatorOutcome({
        receipt: JSON.stringify(receipt),
        witness: '',
        notObserved: JSON.stringify({ ...rec, outcome: 'sealed' }),
        runId,
      })
    ).toThrow();
    expect(() =>
      spectatorCorrelator.spectatorOutcome({
        receipt: JSON.stringify(receipt),
        witness: JSON.stringify({ runId }),
        notObserved: JSON.stringify(rec),
        runId,
      })
    ).toThrow();

    // End-to-end CLI: --record-setup-failure parses [global-setup-observation] HTTP 402 -> correlator exits 3
    mkdirSync(TMP_BASE, { recursive: true });
    const dir = mkdtempSync(join(TMP_BASE, 'spectator-402-cli-'));
    try {
      const logFile = join(dir, 'observe.log');
      writeFileSync(
        logFile,
        `Running 1 test using 1 worker\n[global-setup-observation] ${JSON.stringify({
          schemaVersion: 1,
          stage: 'boot',
          events: [
            {
              elapsedMs: 420,
              stage: 'boot',
              event: 'response',
              kind: 'navigation',
              host: 'smarter.poker',
              path: '/[document]',
              status: 402,
            },
          ],
        })}\nError: page.goto: Timeout 60000ms exceeded.\n`
      );
      const recordRes = spawnSync(
        'node',
        [
          join(ROOT, 'scripts/ci/correlate-cutover-spectator.mjs'),
          '--record-setup-failure',
          logFile,
        ],
        {
          cwd: dir,
          encoding: 'utf8',
          env: {
            ...process.env,
            GITHUB_RUN_ID: '46915578056',
            GITHUB_RUN_ATTEMPT: '1',
            CUTOVER_SPECTATOR_TARGET: receipt.sha,
            EXPECTED_ENGINE_SHA: 'b'.repeat(40),
          },
        }
      );
      expect(recordRes.status, recordRes.stderr).toBe(0);
      const writtenPath = join(dir, 'cutover-spectator-not-observed.json');
      expect(existsSync(writtenPath)).toBe(true);
      const written = JSON.parse(readFileSync(writtenPath, 'utf8'));
      expect(written).toMatchObject({
        runId,
        outcome: 'not-observed-setup',
        target: receipt.sha,
        reason: 'spectator_boot_http_402',
        httpStatus: 402,
        setupStage: 'boot',
      });

      const correlateRes = spawnSync(
        'node',
        [join(ROOT, 'scripts/ci/correlate-cutover-spectator.mjs')],
        {
          cwd: dir,
          encoding: 'utf8',
          env: {
            ...process.env,
            GITHUB_RUN_ID: '46915578056',
            GITHUB_RUN_ATTEMPT: '1',
            SEALED_RECEIPT: JSON.stringify(receipt),
            SPECTATOR: '',
            SPECTATOR_NOT_OBSERVED: JSON.stringify(written),
          },
        }
      );
      expect(correlateRes.status, correlateRes.stderr).toBe(3);
      expect(JSON.parse(correlateRes.stdout)).toEqual(written);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('wires global-setup.ts and auto-deploy-hetzner.yml spectator job to emit structured NOT OBSERVED records on boot/setup failures without masking post-setup spec failures (F12 & F13)', () => {
    const globalSetup = read('tests/e2e/global-setup.ts');
    expect(globalSetup).toContain('SPECTATOR_NOT_OBSERVED_FILE');
    expect(globalSetup).toContain('SPECTATOR_SETUP_COMPLETE_FILE');
    expect(globalSetup).toContain('classifySpectatorSetupFailure(snapshot, errMessage)');
    expect(globalSetup).toContain('setupNotObservedRecord(');
    expect(globalSetup).toContain('writeSpectatorSetupCompleteMarker()');
    expect(globalSetup).toContain('CUTOVER_SPECTATOR_TARGET');
    expect(globalSetup).toContain('[HTTP ${error.status}]');

    const doc = parse(DEPLOY_WF) as {
      jobs: {
        'cutover-spectator': { steps: Array<{ id?: string; run?: string }> };
      };
    };
    const observe = doc.jobs['cutover-spectator'].steps.find((s) => s.id === 'observe');
    expect(observe?.run).toContain('rm -f cutover-spectator-setup-complete.json');
    expect(observe?.run).toContain('[ ! -f cutover-spectator-setup-complete.json ]');
    expect(observe?.run).toContain('correlate-cutover-spectator.mjs --record-setup-failure');
    expect(observe?.run).toContain('cutover-spectator-not-observed.json');
  });

  it('F12: --record-setup-failure refuses to mask post-setup spectator continuity failures as NOT OBSERVED (setup)', () => {
    const runId = '46915578099-1';
    const receipt = {
      runId,
      result: 'sealed',
      sha: 'a'.repeat(40),
      instanceId: '1-abcd1234',
      completionRuntime: { instanceId: '1-abcd1234' },
      startedAt: '2026-12-03T10:00:15Z',
    };

    mkdirSync(TMP_BASE, { recursive: true });
    const dir = mkdtempSync(join(TMP_BASE, 'spectator-f12-'));
    try {
      const cli = join(ROOT, 'scripts/ci/correlate-cutover-spectator.mjs');
      const baseEnv = {
        ...process.env,
        GITHUB_RUN_ID: '46915578099',
        GITHUB_RUN_ATTEMPT: '1',
        CUTOVER_SPECTATOR_TARGET: receipt.sha,
        EXPECTED_ENGINE_SHA: 'b'.repeat(40),
      };

      // Case 1: setup-completed marker exists -> MUST NOT write not-observed file, correlator MUST fail (exit != 3)
      const case1 = mkdtempSync(join(dir, 'marker-'));
      writeFileSync(
        join(case1, 'cutover-spectator-setup-complete.json'),
        JSON.stringify({ runId, target: receipt.sha, completedAt: Date.now() })
      );
      const log1 = join(case1, 'observe.log');
      writeFileSync(
        log1,
        '[global-setup] authenticated session saved — auth-gated specs will run.\n1 failed: Error: expect(restored).toBeTruthy()\n'
      );
      const rec1 = spawnSync('node', [cli, '--record-setup-failure', log1], {
        cwd: case1,
        encoding: 'utf8',
        env: baseEnv,
      });
      expect(rec1.status, rec1.stderr).toBe(0);
      expect(existsSync(join(case1, 'cutover-spectator-not-observed.json'))).toBe(false);
      expect(rec1.stderr).toContain('refusing to mask post-setup spec failure');

      // Case 2: marker absent, but log proves globalSetup completed -> MUST NOT write not-observed file
      const case2 = mkdtempSync(join(dir, 'log-completed-'));
      const log2 = join(case2, 'observe.log');
      writeFileSync(
        log2,
        '[global-setup] authenticated session saved — auth-gated specs will run.\nError: websocket disconnected mid-cutover\n'
      );
      const rec2 = spawnSync('node', [cli, '--record-setup-failure', log2], {
        cwd: case2,
        encoding: 'utf8',
        env: baseEnv,
      });
      expect(rec2.status, rec2.stderr).toBe(0);
      expect(existsSync(join(case2, 'cutover-spectator-not-observed.json'))).toBe(false);

      // Case 3: marker absent AND log has spec failure with zero globalSetup failure evidence -> MUST NOT write not-observed file
      const case3 = mkdtempSync(join(dir, 'spec-only-'));
      const log3 = join(case3, 'observe.log');
      writeFileSync(
        log3,
        'Running 1 test using 1 worker\n  1) production-live-table-realtime.spec.ts:2400 › an authenticated spectator spans\n  Error: expect(received).toBeGreaterThan(0)\n'
      );
      const rec3 = spawnSync('node', [cli, '--record-setup-failure', log3], {
        cwd: case3,
        encoding: 'utf8',
        env: baseEnv,
      });
      expect(rec3.status, rec3.stderr).toBe(0);
      expect(existsSync(join(case3, 'cutover-spectator-not-observed.json'))).toBe(false);

      // Downstream correlator with no witness & no not-observed MUST fail loudly (exit 1, NOT exit 3)
      const corrFail = spawnSync('node', [cli], {
        cwd: case1,
        encoding: 'utf8',
        env: {
          ...baseEnv,
          SEALED_RECEIPT: JSON.stringify(receipt),
          SPECTATOR: '',
          SPECTATOR_NOT_OBSERVED: '',
        },
      });
      expect(corrFail.status).toBe(1);
      expect(corrFail.status).not.toBe(3);

      // Case 4 (F13): direct Supabase 503 during createDirectSession (no snapshot, no marker) -> writes honest HTTP 503 not-observed-setup
      const case4 = mkdtempSync(join(dir, 'supabase-503-'));
      const log4 = join(case4, 'observe.log');
      writeFileSync(
        log4,
        'Error: direct Supabase login failed [HTTP 503] (503 Service Unavailable)\n    at createDirectSession (tests/e2e/global-setup.ts:80:11)\n'
      );
      const rec4 = spawnSync('node', [cli, '--record-setup-failure', log4], {
        cwd: case4,
        encoding: 'utf8',
        env: baseEnv,
      });
      expect(rec4.status, rec4.stderr).toBe(0);
      const written4 = JSON.parse(
        readFileSync(join(case4, 'cutover-spectator-not-observed.json'), 'utf8')
      );
      expect(written4).toMatchObject({
        runId,
        outcome: 'not-observed-setup',
        reason: 'spectator_boot_http_503',
        httpStatus: 503,
        setupStage: null,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('F13: classifySpectatorSetupFailure extracts Supabase 502/503/504 httpStatus when snapshot is undefined', () => {
    expect(
      spectatorCorrelator.classifySpectatorSetupFailure(
        undefined,
        'direct Supabase login failed [HTTP 502] (Bad Gateway)'
      )
    ).toEqual({ reason: 'spectator_boot_http_502', httpStatus: 502, stage: null });
    expect(
      spectatorCorrelator.classifySpectatorSetupFailure(
        undefined,
        'direct Supabase login failed (503 Service Unavailable)'
      )
    ).toEqual({ reason: 'spectator_boot_http_503', httpStatus: 503, stage: null });
    expect(
      spectatorCorrelator.classifySpectatorSetupFailure(
        undefined,
        'direct Supabase login failed (504 Gateway Time-out)'
      )
    ).toEqual({ reason: 'spectator_boot_http_504', httpStatus: 504, stage: null });
  });

  it('stage-engine-release.yml preserves TARGET_SHA server/** parity with backup-engine.yml while LATEST_REQUIRED excludes standby/sim/qualification', () => {
    const stageSrc = read('.github/workflows/stage-engine-release.yml');
    const stageDoc = parse(stageSrc) as {
      jobs: { detect: { steps: Array<{ id?: string; run?: string }> } };
    };
    const changeStep = stageDoc.jobs.detect.steps.find((s) => s.id === 'change');
    expect(changeStep?.run).toBeTruthy();
    // Per tests/the-backup-day-ends-with-only-a-four-am-release.law.test.ts,
    // TARGET_SHA must stay `server/**` so it matches backup-engine.yml's
    // `commits?sha=main&path=server&per_page=1`, while LATEST_REQUIRED excludes
    // standby/sim/qualification so non-engine edits never trigger an owed release.
    expect(changeStep!.run).toContain(
      `TARGET_SHA=$(git log "$AFTER_SHA" -1 --format=%H -- 'server/**')`
    );
    expect(changeStep!.run).toContain(`':(exclude)server/standby/**'`);
  });

  /**
   * 2026-12-03, receiver 47174687783-1: the 13:00 Chicago cycle was refused.
   * #12620 added `install -d -m 0755 /etc/systemd/journald.conf.d` to
   * install-engine-supervisor.sh. That script runs inside the frozen intake
   * unit (ProtectSystem=full; ReadWritePaths below), the directory did not
   * exist on the production host, and the sandbox refused the mkdir, so the
   * control generation "failed permanently" before anything reached the engine.
   * The Backup Engine certifies the engine image, never this installer inside
   * this sandbox, and the two pins of that line only read its text.
   */
  it("the control-generation installer never needs a path the intake unit's own sandbox forbids", () => {
    const installer = read('server/scripts/install-engine-supervisor.sh');
    const intake = read('server/scripts/install-engine-intake.sh');
    expect(intake).toContain('ProtectSystem=full');
    const writable = /^ReadWritePaths=(.+)$/m.exec(intake)![1].split(/\s+/);
    expect(writable).toEqual([
      '/var/lib/club-arena',
      '/var/lock',
      '/usr/local/lib/club-arena',
      '/etc/systemd/system',
      '/run',
    ]);
    const under = (p: string) => writable.some((w) => p === w || p.startsWith(w + '/'));
    // ProtectSystem=full leaves /var and /opt writable; /usr, /boot, /efi and /etc are read-only.
    const readOnly = (p: string) => /^\/(usr|boot|efi|etc)(\/|$)/.test(p) && !under(p);
    expect(readOnly('/etc/systemd/journald.conf.d')).toBe(true);
    expect(readOnly('/etc/systemd/system/x.service.d')).toBe(false);
    // Every directory the installer creates unconditionally by a literal path is writable in that sandbox.
    const unconditional = [
      ...installer.matchAll(/^(?:install -d(?: -m \d+)?|mkdir(?: -p)?) ((?:\/[^\s"$]+ ?)+)$/gm),
    ].flatMap((m) => m[1].trim().split(/\s+/));
    expect(unconditional).toContain('/var/lib/club-arena');
    expect(unconditional.filter(readOnly)).toEqual([]);
    expect(installer).not.toMatch(/^install -d -m 0755 \/etc\/systemd\/journald\.conf\.d$/m);
    expect(installer).not.toContain('fsync_paths /etc/systemd/journald.conf.d /etc/systemd');

    // The function itself, run for real against the three hosts it can meet.
    const fn =
      /^JOURNALD_CONF_DIR=.*\nensure_journald_conf_dir\(\) \{\n[\s\S]*?\n\}\nensure_journald_conf_dir$/m.exec(
        installer
      );
    expect(fn, 'ensure_journald_conf_dir block').not.toBeNull();
    const dir = mkdtempSync(join(tmpdir(), 'journald-conf-dir-'));
    try {
      const run = (target: string) =>
        spawnSync(
          'bash',
          ['-c', `set -euo pipefail\nfsync_paths() { :; }\n${fn![0]}\necho INSTALLER_CONTINUED`],
          {
            encoding: 'utf8',
            env: { ...process.env, ENGINE_JOURNALD_CONF_DIR: target },
          }
        );
      // 1. The host has it (production since 2026-12-03 12:37): left alone, no chmod attempted.
      const present = join(dir, 'present', 'journald.conf.d');
      mkdirSync(present, { recursive: true });
      chmodSync(present, 0o500);
      chmodSync(join(dir, 'present'), 0o500);
      const a = run(present);
      chmodSync(join(dir, 'present'), 0o700);
      chmodSync(present, 0o700);
      expect(a.status, a.stderr).toBe(0);
      expect(a.stdout).toContain('INSTALLER_CONTINUED');
      expect(a.stderr).toBe('');
      // 2. Absent and creatable: created.
      const creatable = join(dir, 'creatable', 'journald.conf.d');
      mkdirSync(join(dir, 'creatable'));
      const b = run(creatable);
      expect(b.status, b.stderr).toBe(0);
      expect(existsSync(creatable)).toBe(true);
      expect(b.stderr).toBe('');
      // 3. Absent and not creatable (the production host at 12:34): reported, skipped, and the installer continues.
      writeFileSync(join(dir, 'refused'), 'a file where the parent directory would be\n');
      const refused = join(dir, 'refused', 'journald.conf.d');
      const c = run(refused);
      expect(c.status, c.stderr).toBe(0);
      expect(c.stdout).toContain('INSTALLER_CONTINUED');
      expect(c.stderr).toContain(`[install-engine-supervisor] WARN: ${refused} is absent`);
      expect(existsSync(refused)).toBe(false);
      // The line #12620 shipped stops the installer on that same host.
      const old = spawnSync(
        'bash',
        ['-c', `set -euo pipefail\ninstall -d -m 0755 "${refused}"\necho INSTALLER_CONTINUED`],
        { encoding: 'utf8' }
      );
      expect(old.status).not.toBe(0);
      expect(old.stdout).not.toContain('INSTALLER_CONTINUED');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Bug 1A: install-engine-supervisor.sh installs mutable hygiene-write-paths.conf drop-in and creates /etc/systemd/journald.conf.d without mutating the frozen v1 unit', () => {
    const installer = read('server/scripts/install-engine-supervisor.sh');
    expect(installer).toContain('install -d -m 0755 "$JOURNALD_CONF_DIR" 2>/dev/null');
    expect(installer).toContain(
      'RELEASE_UNIT_V1_HYGIENE_DROPIN="$RELEASE_UNIT_V1_DROPIN_DIR/hygiene-write-paths.conf"'
    );
    expect(installer).toContain('ReadWritePaths=/etc/systemd/system -/etc/systemd/journald.conf.d');
    const frozenRes = spawnSync(
      'python3',
      ['-B', join(ROOT, 'tests/operations/frozen-host-protocol-boundaries.test.py')],
      { encoding: 'utf8' }
    );
    expect(frozenRes.status, frozenRes.stdout + frozenRes.stderr).toBe(0);
  });

  it('surfaces audit receipt backup checksum fail-open in job summary and enforces <= 14,000 char ceiling on every auto-deploy-hetzner.yml run step', () => {
    const doc = parse(DEPLOY_WF) as {
      jobs: Record<
        string,
        {
          steps?: Array<{
            id?: string;
            name?: string;
            run?: string;
            'continue-on-error'?: boolean;
          }>;
        }
      >;
    };
    const TARGET_CEILING = 14_000;
    for (const [jobName, job] of Object.entries(doc.jobs)) {
      for (const [idx, step] of (job.steps ?? []).entries()) {
        if (typeof step.run !== 'string') continue;
        expect(
          step.run.length,
          `auto-deploy-hetzner.yml ${jobName} step[${idx}] (${step.name ?? step.id ?? 'unnamed'}) exceeds ${TARGET_CEILING} chars`
        ).toBeLessThanOrEqual(TARGET_CEILING);
      }
    }

    const deploySteps = doc.jobs.deploy.steps ?? [];
    const auditStep = deploySteps.find((s) => s.id === 'audit_backup_summary');
    expect(auditStep, 'deploy job must define fail-open id: audit_backup_summary').toBeTruthy();
    expect(auditStep!['continue-on-error']).toBe(true);
    expect(auditStep!.run).toContain('audit backup:');

    mkdirSync(TMP_BASE, { recursive: true });
    const dir = mkdtempSync(join(TMP_BASE, 'audit-backup-summary-'));
    try {
      const runKey = '123456789-1';
      const logFile = join(dir, `engine-release-${runKey}.log`);
      const summaryFile = join(dir, 'summary.md');
      const auditSha = 'a'.repeat(64);
      const sealSha = 'b'.repeat(64);
      writeFileSync(
        logFile,
        `[retain-engine-images] audit backup: day=2026-12-02 audit_sha256=${auditSha} seal_sha256=${sealSha} retained=14 pruned=0\n`
      );
      writeFileSync(summaryFile, '');
      const res = spawnSync('bash', ['-c', auditStep!.run!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          RUNNER_TEMP: dir,
          RUN_KEY: runKey,
          GITHUB_STEP_SUMMARY: summaryFile,
          HSSH: '',
        },
      });
      expect(res.status, res.stderr).toBe(0);
      const md = readFileSync(summaryFile, 'utf8');
      expect(md).toContain('2026-12-02');
      expect(md).toContain(auditSha);
      expect(md).toContain(sealSha);

      // Fail-open when absent
      const absentSummary = join(dir, 'summary-absent.md');
      writeFileSync(logFile, 'ENGINE_RELEASE_RESULT=sealed\n');
      writeFileSync(absentSummary, '');
      const resAbsent = spawnSync('bash', ['-c', auditStep!.run!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          RUNNER_TEMP: dir,
          RUN_KEY: runKey,
          GITHUB_STEP_SUMMARY: absentSummary,
          HSSH: '',
        },
      });
      expect(resAbsent.status, resAbsent.stderr).toBe(0);
      expect(readFileSync(absentSummary, 'utf8')).toBe('');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
