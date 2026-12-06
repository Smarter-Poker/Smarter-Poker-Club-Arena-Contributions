/**
 * Unit tests for Wave J standby-engine.sh DR resilience enhancements:
 *   1. Pre-flight disk (< 20%) and inode (< 15%) headroom check before cmd_refresh
 *      and cmd_build, triggering safe reclaim before failing closed.
 *   2. Bounded 2-attempt retry in cmd_refresh (BACKUP_REFRESH_MAX_ATTEMPTS,
 *      BACKUP_REFRESH_BACKOFF_SECONDS) preserving existing valid dump/copy on failure.
 *   3. Guaranteed serving-image availability before rollback rehearsal via
 *      ensure_serving_image_available (invoking pull-prestaged with stdin token when
 *      SERVING_PRESTAGED_REF + SERVING_GHCR_TOKEN are set and image is missing locally).
 *   4. Jitter-aware soak confirmation for hand_gap_unintended_delay_exceeded:
 *      captures host loadavg + PG autovacuum/checkpoint count, runs ONE bounded
 *      confirmation soak window ONLY for a single isolated spike under elevated
 *      host contention, and hard-refuses otherwise with full host diagnostics.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const STANDBY_PATH = join(ROOT, 'server/standby/standby-engine.sh');
const STANDBY_SRC = readFileSync(STANDBY_PATH, 'utf8');

const CANDIDATE = 'a'.repeat(40);
const SERVING = 'b'.repeat(40);
const FALLBACK = 'c'.repeat(40);
const VALID_SINCE = '1764000000';

const tempDirs: string[] = [];

function runStandby(body: string, envOverrides: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'standby-wave-j-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'logs'), { recursive: true });
  return {
    dir,
    res: spawnSync(
      'bash',
      [
        '-c',
        `set -Eeuo pipefail\nsource ${JSON.stringify(STANDBY_PATH)}\nSTATE_DIR=${JSON.stringify(
          dir
        )}\nLOG_DIR=${JSON.stringify(join(dir, 'logs'))}\n${body}`,
      ],
      {
        encoding: 'utf8',
        timeout: 15000,
        env: { ...process.env, ...envOverrides },
      }
    ),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe('Wave J standby-engine.sh pre-flight headroom & retryable refresh', () => {
  it('cmd_build triggers safe reclaim on low disk/inode headroom and refuses docker build if still low', () => {
    const { res } = runStandby(`
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      backup_disk_free_pct() { echo 18; }
      backup_inode_free_pct() { echo 90; }
      reclaim_backup_disk() { echo "RECLAIM:$1:$2:$3" >> "$STATE_DIR/ops"; }
      prune_standby_docker_cache() { echo "PRUNE:$1:$2:$3" >> "$STATE_DIR/ops"; }
      docker() {
        if [ "$1" = image ] && [ "$2" = inspect ]; then return 1; fi
        echo "DOCKER:$*" >> "$STATE_DIR/ops"
        return 0
      }
      git() { echo "GIT:$*" >> "$STATE_DIR/ops"; return 0; }
      rc=0
      cmd_build ${CANDIDATE} ${SERVING} ${FALLBACK} || rc=$?
      echo "RC=$rc"
      cat "$STATE_DIR/ops"
    `);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('RC=1');
    expect(res.stdout).toContain(`RECLAIM:${CANDIDATE}:${SERVING}:${FALLBACK}`);
    expect(res.stdout).toContain(`PRUNE:${CANDIDATE}:${SERVING}:${FALLBACK}`);
    expect(res.stdout).not.toContain('GIT:');
    expect(res.stdout).not.toContain('DOCKER:build');
  });

  it('cmd_refresh checks pre-flight inode headroom (< 15%) and preserves existing valid copy on failure', () => {
    const { res } = runStandby(`
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      printf 'existing-valid-dump' > "$STATE_DIR/schema.dump"
      printf '{"restoreValidated":true}' > "$STATE_DIR/database.json"
      printf '{"tablesFailed":0}' > "$STATE_DIR/seed.json"
      mkdir -p "$STATE_DIR/seed"
      printf '{"copied":[]}' > "$STATE_DIR/seed/manifest.json"
      backup_disk_free_pct() { echo 60; }
      backup_inode_free_pct() { echo 12; }
      reclaim_backup_disk() { echo "RECLAIM" >> "$STATE_DIR/ops"; }
      prune_standby_docker_cache() { echo "PRUNE" >> "$STATE_DIR/ops"; }
      cmd_restore() { echo "RESTORE_CALLED" >> "$STATE_DIR/ops"; return 0; }
      cmd_seed() { echo "SEED_CALLED" >> "$STATE_DIR/ops"; return 0; }
      rc=0
      BACKUP_REFRESH_MAX_ATTEMPTS=2 BACKUP_REFRESH_BACKOFF_SECONDS=0 \\
        cmd_refresh "$STATE_DIR/schema.dump" "$STATE_DIR/seed" || rc=$?
      echo "RC=$rc"
      echo "DUMP=$(cat "$STATE_DIR/schema.dump")"
      echo "DB=$(cat "$STATE_DIR/database.json")"
      echo "SEED=$(cat "$STATE_DIR/seed.json")"
      cat "$STATE_DIR/ops"
    `);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('RC=1');
    expect(res.stdout).toContain('DUMP=existing-valid-dump');
    expect(res.stdout).toContain('DB={"restoreValidated":true}');
    expect(res.stdout).toContain('SEED={"tablesFailed":0}');
    expect(res.stdout).not.toContain('RESTORE_CALLED');
    expect(res.stdout).not.toContain('SEED_CALLED');
  });

  it('cmd_refresh retries transient pg_restore failure once and succeeds on attempt 2', () => {
    const { res } = runStandby(`
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      printf 'new-dump' > "$STATE_DIR/schema.dump"
      mkdir -p "$STATE_DIR/seed"
      printf '{"copied":[]}' > "$STATE_DIR/seed/manifest.json"
      backup_disk_free_pct() { echo 55; }
      backup_inode_free_pct() { echo 80; }
      sleep() { echo "SLEEP:$1" >> "$STATE_DIR/ops"; }
      echo 0 > "$STATE_DIR/attempts"
      cmd_restore() {
        local n; n=$(cat "$STATE_DIR/attempts"); n=$((n + 1)); echo "$n" > "$STATE_DIR/attempts"
        echo "RESTORE:$n" >> "$STATE_DIR/ops"
        [ "$n" -ge 2 ]
      }
      cmd_seed() { echo "SEED" >> "$STATE_DIR/ops"; return 0; }
      BACKUP_REFRESH_MAX_ATTEMPTS=2 BACKUP_REFRESH_BACKOFF_SECONDS=10 \\
        cmd_refresh "$STATE_DIR/schema.dump" "$STATE_DIR/seed"
      echo "RC=$?"
      cat "$STATE_DIR/ops"
    `);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('RC=0');
    expect(res.stdout).toContain('RESTORE:1');
    expect(res.stdout).toContain('SLEEP:10');
    expect(res.stdout).toContain('RESTORE:2');
    expect(res.stdout).toContain('SEED');
  });

  it('cmd_refresh restores previous schema.dump and preserves valid receipts when dump is transiently missing and attempts exhaust', () => {
    const { res } = runStandby(`
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      printf 'good-previous-dump' > "$STATE_DIR/schema.dump"
      printf '{"restoreValidated":true}' > "$STATE_DIR/database.json"
      printf '{"tablesFailed":0}' > "$STATE_DIR/seed.json"
      mkdir -p "$STATE_DIR/seed"
      printf '{"copied":[]}' > "$STATE_DIR/seed/manifest.json"
      backup_disk_free_pct() { echo 55; }
      backup_inode_free_pct() { echo 80; }
      rc=0
      BACKUP_REFRESH_MAX_ATTEMPTS=2 BACKUP_REFRESH_BACKOFF_SECONDS=0 \\
        cmd_refresh "$STATE_DIR/missing-fetched.dump" "$STATE_DIR/seed" || rc=$?
      echo "RC=$rc"
      echo "DUMP=$(cat "$STATE_DIR/schema.dump")"
      echo "DB=$(cat "$STATE_DIR/database.json")"
      echo "SEED=$(cat "$STATE_DIR/seed.json")"
      cat "$STATE_DIR/log"
    `);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('RC=1');
    expect(res.stdout).toContain('DUMP=good-previous-dump');
    expect(res.stdout).toContain('DB={"restoreValidated":true}');
    expect(res.stdout).toContain('SEED={"tablesFailed":0}');
    expect(res.stdout).toContain('exhausted 2 attempt(s)');
  });
});

describe('Wave J guaranteed serving-image availability before rollback rehearsal', () => {
  const validRef = `ghcr.io/smarter-software-piq/club-arena-engine@sha256:${'d'.repeat(64)}`;

  it('invokes cmd_pull_prestaged via stdin token when serving image is missing locally and env vars are set', () => {
    const { res } = runStandby(`
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      echo 0 > "$STATE_DIR/present"
      docker() {
        if [ "$1" = image ] && [ "$2" = inspect ] && [ "$3" = "club-arena-engine-standby:${SERVING}" ]; then
          [ "$(cat "$STATE_DIR/present")" = 1 ]
          return $?
        fi
        return 0
      }
      cmd_pull_prestaged() {
        local tok=''
        IFS= read -r tok || true
        printf 'PULL:%s:%s:TOKEN_LEN=%s\\n' "$1" "$2" "\${#tok}" >> "$STATE_DIR/ops"
        echo 1 > "$STATE_DIR/present"
        return 0
      }
      SERVING_PRESTAGED_REF="${validRef}" SERVING_GHCR_TOKEN="ghs_secret_fixture_token" \\
        ensure_serving_image_available "${SERVING}"
      echo "RC=$?"
      cat "$STATE_DIR/ops"
      cat "$STATE_DIR/log"
    `);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('RC=0');
    expect(res.stdout).toContain(`PULL:${SERVING}:${validRef}:TOKEN_LEN=24`);
    expect(res.stdout).not.toContain('ghs_secret_fixture_token');
    expect(res.stdout).toContain(`restored serving image club-arena-engine-standby:${SERVING}`);
  });

  it('skips pull-prestaged when serving image is already present locally', () => {
    const { res } = runStandby(`
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      docker() { return 0; }
      cmd_pull_prestaged() { echo "UNEXPECTED_PULL" >> "$STATE_DIR/ops"; return 1; }
      SERVING_PRESTAGED_REF="${validRef}" SERVING_GHCR_TOKEN="ghs_secret_fixture_token" \\
        ensure_serving_image_available "${SERVING}"
      echo "RC=$?"
      [ ! -e "$STATE_DIR/ops" ] && echo "NO_PULL"
    `);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('RC=0');
    expect(res.stdout).toContain('NO_PULL');
  });

  it('wires ensure_serving_image_available right before certified_player_swap in cmd_certify', () => {
    const certifyStart = STANDBY_SRC.indexOf('cmd_certify() {');
    const certify = STANDBY_SRC.slice(certifyStart);
    const ensureIdx = certify.indexOf('ensure_serving_image_available "$serving"');
    const swapIdx = certify.indexOf(
      'if certified_player_swap "$sha" "$serving" >"$swap_out"; then'
    );
    expect(ensureIdx).toBeGreaterThan(0);
    expect(swapIdx).toBeGreaterThan(ensureIdx);
  });
});

describe('Wave J jitter-aware soak confirmation for hand_gap_unintended_delay_exceeded', () => {
  const singleSpikePayload = (pgContention: Record<string, number>) => ({
    status: 'graded',
    windowMinutes: 15,
    handsInSoak: 120,
    extremesAvailable: true,
    pgContention,
    shapes: [
      {
        kind: 'cash',
        shape: 'fold',
        graded: true,
        hands: 120,
        unintended_p50_ms: 2,
        unintended_p95_ms: 8,
        unintended_p99_ms: 15,
        over_budget: 1,
        budget_ms: 250,
        unintended_max_ms: 6200,
        worst_hands: [
          { hand_id: 'h-spike-1', table_id: 't-1', unintended_ms: 6200 },
          { hand_id: 'h-fast-2', table_id: 't-1', unintended_ms: 12 },
        ],
      },
    ],
  });

  const multiSpikePayload = (pgContention: Record<string, number>) => ({
    status: 'graded',
    windowMinutes: 15,
    handsInSoak: 120,
    extremesAvailable: true,
    pgContention,
    shapes: [
      {
        kind: 'cash',
        shape: 'fold',
        graded: true,
        hands: 120,
        unintended_p50_ms: 2,
        unintended_p95_ms: 8,
        unintended_p99_ms: 6200,
        over_budget: 2,
        budget_ms: 250,
        unintended_max_ms: 6400,
        worst_hands: [
          { hand_id: 'h-spike-1', table_id: 't-1', unintended_ms: 6400 },
          { hand_id: 'h-spike-2', table_id: 't-1', unintended_ms: 5300 },
        ],
      },
    ],
  });

  const cleanConfirmationPayload = {
    status: 'graded',
    windowMinutes: 1,
    handsInSoak: 24,
    extremesAvailable: true,
    pgContention: { autovacuumWorkers: 0, checkpointerActive: 0, vacuumProgress: 0 },
    shapes: [
      {
        kind: 'cash',
        shape: 'fold',
        graded: true,
        hands: 24,
        unintended_p50_ms: 2,
        unintended_p95_ms: 6,
        unintended_p99_ms: 9,
        over_budget: 0,
        budget_ms: 250,
        unintended_max_ms: 9,
        worst_hands: [{ hand_id: 'h-ok-1', table_id: 't-1', unintended_ms: 9 }],
      },
    ],
  };

  it('captures host loadavg and PG autovacuum/checkpoint diagnostics and marks contentionElevated accurately', () => {
    // Case 1: load1 > nproc -> contentionElevated = true, eligible for jitter confirm
    const highLoad = runStandby(
      `
      psql_db() { cat >/dev/null || true; printf '%s' ${JSON.stringify(
        JSON.stringify(
          singleSpikePayload({ autovacuumWorkers: 0, checkpointerActive: 0, vacuumProgress: 0 })
        )
      )}; }
      out=$(check_soak_hand_gap_delay ${VALID_SINCE} 15 0 0) || rc=$?
      echo "HG_RC=\${rc:-0}"
      elig=0; hand_gap_eligible_for_jitter_confirm "$out" || elig=$?
      echo "ELIG=$elig"
      echo "JSON=$out"
      `,
      { BACKUP_HOST_LOADAVG: '10.50 4.00 2.00', BACKUP_HOST_NPROC: '8' }
    );
    expect(highLoad.res.status, highLoad.res.stderr).toBe(0);
    expect(highLoad.res.stdout).toContain('HG_RC=1');
    expect(highLoad.res.stdout).toContain('ELIG=0');
    const jsonLine = highLoad.res.stdout
      .split('\n')
      .find((l) => l.startsWith('JSON='))!
      .slice(5);
    const parsed = JSON.parse(jsonLine);
    expect(parsed.hostDiagnostics).toMatchObject({
      load1: 10.5,
      nproc: 8,
      loadElevated: true,
      pgMaintenanceActive: false,
      contentionElevated: true,
    });
    expect(highLoad.res.stderr).toContain('host diagnostics:');

    // Case 2: PG autovacuum active on idle CPU -> contentionElevated = true, eligible
    const pgVacuum = runStandby(
      `
      psql_db() { cat >/dev/null || true; printf '%s' ${JSON.stringify(
        JSON.stringify(
          singleSpikePayload({ autovacuumWorkers: 1, checkpointerActive: 0, vacuumProgress: 1 })
        )
      )}; }
      out=$(check_soak_hand_gap_delay ${VALID_SINCE} 15 0 0) || rc=$?
      elig=0; hand_gap_eligible_for_jitter_confirm "$out" || elig=$?
      echo "ELIG=$elig"
      `,
      { BACKUP_HOST_LOADAVG: '1.20 1.10 0.90', BACKUP_HOST_NPROC: '8' }
    );
    expect(pgVacuum.res.status, pgVacuum.res.stderr).toBe(0);
    expect(pgVacuum.res.stdout).toContain('ELIG=0');

    // Case 3: Idle host (load1 <= nproc AND zero PG maintenance) -> NOT eligible (hard refuse)
    const idleHost = runStandby(
      `
      psql_db() { cat >/dev/null || true; printf '%s' ${JSON.stringify(
        JSON.stringify(
          singleSpikePayload({ autovacuumWorkers: 0, checkpointerActive: 0, vacuumProgress: 0 })
        )
      )}; }
      out=$(check_soak_hand_gap_delay ${VALID_SINCE} 15 0 0) || rc=$?
      elig=0; hand_gap_eligible_for_jitter_confirm "$out" || elig=$?
      echo "ELIG=$elig"
      `,
      { BACKUP_HOST_LOADAVG: '1.20 1.10 0.90', BACKUP_HOST_NPROC: '8' }
    );
    expect(idleHost.res.status, idleHost.res.stderr).toBe(0);
    expect(idleHost.res.stdout).toContain('ELIG=1');

    // Case 4: Multiple spikes (> 1) even under elevated load -> NOT eligible (hard refuse)
    const multiSpike = runStandby(
      `
      psql_db() { cat >/dev/null || true; printf '%s' ${JSON.stringify(
        JSON.stringify(
          multiSpikePayload({ autovacuumWorkers: 2, checkpointerActive: 1, vacuumProgress: 1 })
        )
      )}; }
      out=$(check_soak_hand_gap_delay ${VALID_SINCE} 15 0 0) || rc=$?
      elig=0; hand_gap_eligible_for_jitter_confirm "$out" || elig=$?
      echo "ELIG=$elig"
      `,
      { BACKUP_HOST_LOADAVG: '12.0 8.0 4.0', BACKUP_HOST_NPROC: '8' }
    );
    expect(multiSpike.res.status, multiSpike.res.stderr).toBe(0);
    expect(multiSpike.res.stdout).toContain('ELIG=1');
  });

  it('confirm_soak_hand_gap_jitter passes ONLY when the confirmation window has zero violations and hands dealt, and hard-refuses otherwise', () => {
    const initialJson = JSON.stringify({
      status: 'fail',
      windowMinutes: 15,
      handsInSoak: 120,
      breachCount: 1,
      breaches: [
        {
          kind: 'cash',
          shape: 'fold',
          n: 120,
          rule: 'hard_ceiling',
          overBudget: 1,
          observedMs: 6200,
          worstHands: [{ hand_id: 'h-spike-1', table_id: 't-1', unintended_ms: 6200 }],
        },
      ],
      hostDiagnostics: {
        load1: 11.2,
        nproc: 8,
        loadElevated: true,
        autovacuumWorkers: 1,
        checkpointerActive: 0,
        vacuumProgress: 0,
        pgMaintenanceActive: true,
        contentionElevated: true,
      },
    });

    // Pass case: confirmation soak deals hands with zero violations
    const passRun = runStandby(
      `
      log() { printf '%s\\n' "$*" >&2; }
      echo 1000 > "$STATE_DIR/clock"
      date() {
        local t; t=$(cat "$STATE_DIR/clock")
        echo $((t + 30)) > "$STATE_DIR/clock"
        echo "$t"
      }
      sleep() { :; }
      docker() { echo true; }
      health() { echo '{"liveness":"ok"}'; }
      psql_db() { cat >/dev/null || true; printf '%s' ${JSON.stringify(
        JSON.stringify(cleanConfirmationPayload)
      )}; }
      out=$(confirm_soak_hand_gap_jitter ${JSON.stringify(initialJson)} 90)
      echo "RC=$?"
      echo "OUT=$out"
      `,
      { BACKUP_HOST_LOADAVG: '1.0 1.0 1.0', BACKUP_HOST_NPROC: '8' }
    );
    expect(passRun.res.status, passRun.res.stderr).toBe(0);
    expect(passRun.res.stdout).toContain('RC=0');
    const passDoc = JSON.parse(
      passRun.res.stdout
        .split('\n')
        .find((l) => l.startsWith('OUT='))!
        .slice(4)
    );
    expect(passDoc.status).toBe('pass');
    expect(passDoc.jitterConfirmation).toMatchObject({
      attempted: true,
      passed: true,
      confirmSeconds: 90,
      initialBreachCount: 1,
      confirmationHandsInSoak: 24,
    });

    // Fail case: confirmation soak also breaches -> hard refuse with full host diagnostic
    const failRun = runStandby(
      `
      log() { printf '%s\\n' "$*" >&2; }
      echo 1000 > "$STATE_DIR/clock"
      date() {
        local t; t=$(cat "$STATE_DIR/clock")
        echo $((t + 30)) > "$STATE_DIR/clock"
        echo "$t"
      }
      sleep() { :; }
      docker() { echo true; }
      health() { echo '{"liveness":"ok"}'; }
      psql_db() { cat >/dev/null || true; printf '%s' ${JSON.stringify(
        JSON.stringify(
          singleSpikePayload({ autovacuumWorkers: 0, checkpointerActive: 0, vacuumProgress: 0 })
        )
      )}; }
      rc=0
      out=$(confirm_soak_hand_gap_jitter ${JSON.stringify(initialJson)} 90) || rc=$?
      echo "RC=$rc"
      echo "OUT=$out"
      `,
      { BACKUP_HOST_LOADAVG: '2.0 1.5 1.0', BACKUP_HOST_NPROC: '8' }
    );
    expect(failRun.res.status, failRun.res.stderr).toBe(0);
    expect(failRun.res.stdout).toContain('RC=1');
    const failDoc = JSON.parse(
      failRun.res.stdout
        .split('\n')
        .find((l) => l.startsWith('OUT='))!
        .slice(4)
    );
    expect(failDoc.status).toBe('fail');
    expect(failDoc.jitterConfirmation).toMatchObject({
      attempted: true,
      passed: false,
      reason: 'confirmation_breach',
      confirmationBreachCount: 1,
    });
    expect(failRun.res.stderr).toContain('FAIL hand-gap confirmation soak window');
    expect(failRun.res.stderr).toContain('initialHost=');
    expect(failRun.res.stderr).toContain('confirmationHost=');
  });
});

describe('Wave L cmd_restore_snapshot requires dump + seed_dir to satisfy assert_valid_copy', () => {
  it('0-arg cmd_restore_snapshot leaves restoreValidated=false and fails assert_valid_copy, while 2-arg runs cmd_seed and passes', () => {
    const { res } = runStandby(`
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      printf 'owners-sql-fixture' > "$STATE_DIR/owners.sql"
      owners_file() { printf '%s' "$STATE_DIR/owners.sql"; }
      printf 'schema-dump-fixture' > "$STATE_DIR/schema.dump"
      printf '{"schema":"evidence"}' > "$STATE_DIR/schema-evidence.json"
      mkdir -p "$STATE_DIR/seed"
      printf '{"copied":[]}' > "$STATE_DIR/seed/manifest.json"
      verify_schema_evidence() { return 0; }
      with_db_dependents_restarted() { "$@"; }
      _cmd_restore_snapshot() {
        rm -f "$STATE_DIR/database.json" "$STATE_DIR/seed.json"
        local owners_sha
        owners_sha=$(sha256sum "$STATE_DIR/owners.sql" | cut -d' ' -f1)
        printf '{"restoredAt":"2026-12-06T12:00:00Z","restoreErrors":0,"restoreValidated":false,"ownersSha256":"%s"}\\n' "$owners_sha" > "$STATE_DIR/database.json"
        return 0
      }
      cmd_seed() {
        echo "SEED_CALLED:$1" >> "$STATE_DIR/ops"
        local owners_sha ev_sha
        owners_sha=$(sha256sum "$STATE_DIR/owners.sql" | cut -d' ' -f1)
        ev_sha=$(sha256sum "$STATE_DIR/schema-evidence.json" | cut -d' ' -f1)
        printf '{"restoredAt":"2026-12-06T12:00:00Z","restoreErrors":0,"restoreValidated":true,"schemaEvidenceValidated":true,"schemaEvidenceSha256":"%s","ownersSha256":"%s"}\\n' "$ev_sha" "$owners_sha" > "$STATE_DIR/database.json"
        printf '{"seededAt":"2026-12-06T12:00:05Z","authFixtureVersion":2,"cashClusterParentsValidated":true,"tablesFailed":0}\\n' > "$STATE_DIR/seed.json"
        return 0
      }

      # 0-arg restore-snapshot skips cmd_seed and leaves copy invalid for assert_valid_copy.
      cmd_restore_snapshot
      rc0=0
      assert_valid_copy >/dev/null 2>&1 || rc0=$?
      echo "ZERO_ARG_VALID_RC=$rc0"
      [ ! -e "$STATE_DIR/seed.json" ] && echo "ZERO_ARG_NO_SEED_JSON=1"
      [ ! -e "$STATE_DIR/ops" ] && echo "ZERO_ARG_SEED_SKIPPED=1"

      # 2-arg restore-snapshot invokes cmd_seed and satisfies assert_valid_copy.
      cmd_restore_snapshot "$STATE_DIR/schema.dump" "$STATE_DIR/seed"
      rc2=0
      assert_valid_copy >/dev/null 2>&1 || rc2=$?
      echo "TWO_ARG_VALID_RC=$rc2"
      cat "$STATE_DIR/ops"
    `);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('ZERO_ARG_VALID_RC=1');
    expect(res.stdout).toContain('ZERO_ARG_NO_SEED_JSON=1');
    expect(res.stdout).toContain('ZERO_ARG_SEED_SKIPPED=1');
    expect(res.stdout).toContain('TWO_ARG_VALID_RC=0');
    expect(res.stdout).toContain('SEED_CALLED:');
    expect(res.stdout).toContain('/seed');
  });
});
