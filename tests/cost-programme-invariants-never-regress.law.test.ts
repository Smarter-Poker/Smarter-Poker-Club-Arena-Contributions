/**
 * LAW - DECEMBER 2026 COST & SCHEDULE PROGRAMME INVARIANTS NEVER REGRESS
 * (2026-12-06, owner hardening order).
 *
 * Scans every migration from 20261203194215 forward (not just static point-in-time
 * migration files) and the live client/config sources so a later migration or
 * UI edit cannot silently overwrite, re-inflate, or bypass any shipped fix:
 *   1. Hourly cash caps (#12638, #12665, #12726) & 1-table-per-game variety (#12688)
 *   2. Horse-only Lightning stand-down to must_move (#12640)
 *   3. Spins & SNG horse-seeded waiting ladder targets (#12648)
 *   4. Per-hand receipt pruning (#12646) & pool-certified Lightning horse hand retention (#12689)
 *   5. Settlement 2-write collapse (#12710) & cursor-based HOT settlement pruning (#12687)
 *   6. Daily mission outbox no-op gate (#12709)
 *   7. Horse observation journal cold archive & age-ordered statistics expiry (#12708)
 *   8. BBJ meter moved-pools skip (#12707)
 *   9. Non-tournament client Realtime teardown ownership, dead-channel removal & hidden-tab polling guards
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationFiles, migrationNames, type MigrationFile } from './helpers/migrationCorpus';
import {
  SEAT_FIRST_OPENING_HORSES,
  SNG_BOARD_OPEN_TARGET,
  SPIN_BOARD_OPEN_TARGET,
  SPIN_MAX_TWO_OF_THREE,
} from '../server/src/config/seatFirstLadder';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const PROGRAMME_START = '20261203194215';
const SINCE_PROGRAMME: MigrationFile[] = migrationFiles(
  migrationNames().filter((n) => n >= PROGRAMME_START)
);

function stripSqlComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

/** Extract the newest CREATE [OR REPLACE] FUNCTION body for `qualifiedName` from `SINCE_PROGRAMME`. */
function latestFunctionMigration(qualifiedName: string): {
  file: string;
  sql: string;
  body: string;
} {
  const escaped = qualifiedName.replace('.', '\\.');
  const re = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+${escaped}\\s*\\([\\s\\S]*?\\$([a-zA-Z0-9_]*)\\$([\\s\\S]*?)\\$\\1\\$`,
    'gi'
  );
  let found: { file: string; sql: string; body: string } | null = null;
  for (const m of SINCE_PROGRAMME) {
    for (const match of m.sql.matchAll(re)) {
      found = { file: m.name, sql: m.sql, body: match[2] };
    }
  }
  if (!found) {
    throw new Error(`No function definition found for ${qualifiedName} since ${PROGRAMME_START}`);
  }
  return found;
}

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTsFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(relative(ROOT, full));
  }
  return out;
}

describe('December 2026 cost & schedule programme invariants never regress', () => {
  it('hourly cash caps (#12638, #12665, #12726) and 1-table-per-game variety (#12688) hold in their newest definitions', () => {
    const range = latestFunctionMigration('public.fn_cash_hourly_table_range');
    const hiMatch = range.body.match(/ARRAY\[([0-9,\s]+)\]\s+AS\s+hi\b/i);
    const whiMatch = range.body.match(/ARRAY\[([0-9,\s]+)\]\s+AS\s+whi\b/i);
    expect(hiMatch, range.file).toBeTruthy();
    expect(whiMatch, range.file).toBeTruthy();
    const hi = hiMatch![1].split(',').map((s) => Number(s.trim()));
    const whi = whiMatch![1].split(',').map((s) => Number(s.trim()));
    expect(hi).toHaveLength(24);
    expect(whi).toHaveLength(24);
    // Round 3 (2026-12-06, 20261207045821): 86 weekday table-hours (was 108), no
    // hour above 4, 04:00-08:59 Chicago at 2, and never below the 2 the engine
    // floor alarms are tied to (incident 942f1432).
    expect(hi.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(86);
    expect(Math.max(...hi)).toBeLessThanOrEqual(4);
    for (const h of [4, 5, 6, 7, 8]) {
      expect(hi[h], `hour ${h}`).toBeLessThanOrEqual(2);
    }
    expect(Math.min(...hi, ...whi)).toBeGreaterThanOrEqual(2);
    for (let h = 0; h < 24; h++) {
      expect(whi[h], `weekend hour ${h}`).toBe(Math.floor(hi[h] * 1.2));
    }
    expect(range.body).toMatch(
      /least\(\s*s\.raw_cap\s*,\s*floor\(\s*s\.wd_eff_cap\s*\*\s*1\.2\s*\)::int/i
    );
    expect(range.body).not.toMatch(/1\.33/);

    const slotPlan = latestFunctionMigration('public.fn_cash_hourly_slot_plan');
    const feeder = latestFunctionMigration('public.fn_cash_hourly_feeder_admissible');
    expect(slotPlan.body).toMatch(/\btier\b/);
    expect(slotPlan.body).not.toMatch(/ordinal\s*>\s*3/);
    expect(feeder.body).toMatch(/\btier\b/);
    expect(feeder.body).not.toMatch(/ordinal\s*>\s*3/);
  });

  it('horse-only Lightning pools keep human-demand gating and never lose fn_cash_cluster_human_demand (#12640)', () => {
    const demand = latestFunctionMigration('public.fn_cash_cluster_human_demand');
    expect(demand.body).toMatch(/is_horse\s+IS\s+DISTINCT\s+FROM\s+true/i);
    expect(demand.body).toContain('fn_cash_human_departure_dwell');
    for (const m of SINCE_PROGRAMME) {
      const code = stripSqlComments(m.sql);
      expect(code, m.name).not.toMatch(/DROP\s+FUNCTION[^;]*fn_cash_cluster_human_demand/i);
      if (
        m.name.slice(0, 14) > '20261203195013' &&
        code.includes('fn_cash_cluster_lightning_state')
      ) {
        expect(code, m.name).toContain('fn_cash_cluster_human_demand');
      }
    }
  });

  it('Spins and SNG horse-seeded board targets stay right-sized to human concurrency (#12648)', () => {
    expect(SEAT_FIRST_OPENING_HORSES).toBe(1);
    expect(SPIN_BOARD_OPEN_TARGET).toBeLessThanOrEqual(4);
    expect(SPIN_MAX_TWO_OF_THREE).toBeLessThanOrEqual(2);
    expect(SNG_BOARD_OPEN_TARGET).toBeLessThanOrEqual(1);
  });

  it('per-hand receipt pruner and Lightning horse hand retention keep freeze and human-hand protections (#12646, #12689)', () => {
    const receipts = latestFunctionMigration('public.fn_ca_prune_hand_fact_projection_receipts');
    expect(receipts.body).toMatch(/fn_platform_frozen\s*\(\s*\)/);
    expect(receipts.body).toContain('hand_atomic_commits');

    const lightningReady = latestFunctionMigration(
      'smarter_private.horse_lightning_retention_accounting_ready'
    );
    const cashReady = latestFunctionMigration(
      'smarter_private.horse_cash_retention_accounting_ready'
    );
    expect(lightningReady.body).toMatch(/has_human\s+IS\s+DISTINCT\s+FROM\s+false/i);
    expect(lightningReady.body).toContain('fn_lightning_original_pnl_proof');
    expect(cashReady.body).toContain('horse_lightning_retention_accounting_ready');
  });

  it('settlement 2-write collapse and cursor-based settlement pruning stay intact (#12687, #12710)', () => {
    const guard = latestFunctionMigration('public.fn_ca_settlement_transition_guard');
    const finalImmutableAt = guard.body.indexOf("IF OLD.state = 'final'");
    const oneWriteAt = guard.body.indexOf("current_setting('app.ca_settlement_one_write', true)");
    const stepCheckAt = guard.body.indexOf('ord_new <> ord_old + 1');
    expect(finalImmutableAt).toBeGreaterThan(-1);
    expect(oneWriteAt).toBeGreaterThan(finalImmutableAt);
    expect(stepCheckAt).toBeGreaterThan(oneWriteAt);

    for (const m of SINCE_PROGRAMME.filter((x) => x.name.slice(0, 14) > '20261205191108')) {
      if (!m.sql.includes('fn_ca_settle_hand_stacks_absolute')) continue;
      expect(m.sql, m.name).toContain('app.ca_settlement_one_write');
      expect(m.sql, m.name).not.toMatch(
        /UPDATE\s+public\.ca_settlements\s+SET\s+state\s*=\s*'(locked_for_calculation|calculated|validated|ledger_posted|post_commit_verified)'/i
      );
    }

    const prune = latestFunctionMigration('public.sp_prune_ca_settlements');
    expect(prune.body).toContain('ca_settlements_prune_cursor');
    expect(prune.body).toMatch(/fn_platform_frozen\s*\(\s*\)/);
  });

  it('daily mission trigger keeps its proven no-op gate and never reads horse identity (#12709)', () => {
    const fn = latestFunctionMigration('public.fn_enqueue_hand_daily_missions');
    expect(fn.body).toContain('v_inert');
    expect(fn.body).toContain('user_daily_challenges');
    expect(fn.body).toMatch(/completed\s*=\s*false/i);
    expect(fn.body).toMatch(/IF\s+v_inert\s+THEN\s+CONTINUE/i);
    expect(stripSqlComments(fn.body)).not.toMatch(/\bis_horse\b/i);
  });

  it('horse journal cold archive and age-ordered statistics expiry remain protected (#12708)', () => {
    const page = latestFunctionMigration('smarter_private.horse_journal_cold_page');
    const commit = latestFunctionMigration('smarter_private.horse_journal_cold_commit');
    expect(page.body).toMatch(/interval\s+'32 days'/i);
    expect(commit.body).toMatch(/interval\s+'32 days'/i);
    expect(commit.body).toMatch(/sha256/i);

    for (const m of SINCE_PROGRAMME) {
      const code = stripSqlComments(m.sql);
      expect(code, m.name).not.toMatch(/DROP\s+TABLE[^;]*horse_cold_archive_manifest/i);
      expect(code, m.name).not.toMatch(
        /DROP\s+FUNCTION[^;]*horse_journal_cold_(line|page|commit)/i
      );
      if (
        m.name.slice(0, 14) > '20261205185702' &&
        code.includes('fn_prune_horse_adaptive_journal')
      ) {
        expect(code, m.name).toContain('ORDER BY observed_at_ms LIMIT 1000');
        expect(code, m.name).not.toContain('WHERE observed_at_ms<statistics_cutoff_ms LIMIT 1000)');
      }
    }
  });

  it('hourly BBJ audit calls fn_bbj_meter_read_moved_pools and retains 24h full-read + 6h straddle safety (#12707)', () => {
    const audit = latestFunctionMigration('public.fn_rake_bbj_audit');
    expect(stripSqlComments(audit.body)).toContain('fn_bbj_meter_read_moved_pools()');
    expect(stripSqlComments(audit.body)).not.toContain('fn_bbj_reconcile_all()');

    const meter = latestFunctionMigration('public.fn_bbj_meter_read_moved_pools');
    expect(meter.body).toContain('NOT last.is_baseline');
    expect(meter.body).toContain('cumulative-since-open-v1');
    expect(meter.body).toMatch(/interval\s+'24 hours'/i);
    expect(meter.body).toMatch(/interval\s+'6 hours'/i);
    expect(meter.body).toContain('ca_ledger_write_failures');
  });

  it('non-tournament client files pass expected channel references to removeRegisteredChannel, drop dead channels, and gate hidden-tab polls', () => {
    const offenders: string[] = [];
    for (const rel of collectTsFiles(join(ROOT, 'src'))) {
      if (/tournament|MysteryBounty/i.test(rel)) continue;
      if (rel === 'src/core/MasterBus.ts') continue;
      const code = read(rel)
        .replace(/\/\/[^\n]*/g, '')
        .replace(/\/\*[\s\S]*?\*\//g, '');
      for (const m of code.matchAll(/removeRegisteredChannel\(\s*([^)]+?)\s*\)/g)) {
        if (!m[1].includes(',')) offenders.push(`${rel}: removeRegisteredChannel(${m[1]})`);
      }
    }
    expect(offenders).toEqual([]);

    expect(read('src/pages/AgentPortalPage.tsx')).toContain(
      'masterBus.removeRegisteredChannel(channelKey, channel)'
    );
    expect(read('src/pages/ClubHomePage.tsx')).not.toContain('`club-agents-${clubId}`');
    expect(read('src/pages/ClubDetailPage.tsx')).not.toMatch(/table:\s*'(clubs|tables)'/);
    expect(read('src/pages/AdminDashboardPage.tsx')).not.toMatch(
      /table:\s*'(tables|tournaments|settlement_periods)'/
    );

    for (const polled of [
      'src/utils/supabaseConnectionWatchdog.ts',
      'src/pages/admin/EngineDashboard.tsx',
      'src/components/lobby/GameLobbyPanel.tsx',
      'src/components/table/useCashGameLobby.ts',
      'src/hooks/useGameFloor.ts',
      'src/components/social/OnlineFriendsPill.tsx',
      'src/pages/admin/AnalyticsDashboard.tsx',
      'src/pages/DriftGatePanel.tsx',
      'src/pages/DriftIncidentsPage.tsx',
    ]) {
      expect(read(polled), polled).toContain('visibilityState');
    }
    expect(read('src/pages/admin/EngineDashboard.tsx')).not.toMatch(
      /setInterval\([^,]+,\s*(5000|10000)\)/
    );
    expect(read('src/components/lobby/GameLobbyPanel.tsx')).not.toMatch(
      /setInterval\([^,]+,\s*10_000\)/
    );
  });
});
