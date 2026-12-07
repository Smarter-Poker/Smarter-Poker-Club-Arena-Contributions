/**
 * LAW: DealRateVerifier.FLEET_FLOOR_TABLES, StableHand.NIGHT_MIN_OPEN_TABLES,
 *      and HorseFleetNotSeated honour the lowest designed cash table cap in
 *      public.fn_cash_hourly_table_range.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Incident 942f1432 (2026-12-06 05:18:19 America/Chicago):
 * ClubArenaFleetFloorLost paged critical ("Only 2 table(s) should be dealing -
 * the fleet has collapsed") for 2h 17m while the early-morning floor was
 * dealing normally on its exact designed cap of 2 tables.
 *
 * Root cause: PR #12726 (migration 20261205234624) lowered the 05:00-08:59
 * Chicago horse-only cash table cap in fn_cash_hourly_table_range from 3 to 2,
 * while DealRateVerifier.ts stayed at FLEET_FLOOR_TABLES = 3 and StableHand.ts
 * stayed at NIGHT_MIN_OPEN_TABLES = 3 (leaving HorseFleetNotSeated at < 12).
 *
 * Hardening: this law reads the newest SQL definition of
 * public.fn_cash_hourly_table_range in supabase/migrations/ and proves that:
 *   1. DealRateVerifier's FLEET_FLOOR_TABLES <= min(hi, whi)
 *   2. StableHand's NIGHT_MIN_OPEN_TABLES <= min(hi, whi)
 *   3. HorseFleetNotSeated's seat threshold == NIGHT_MIN_OPEN_TABLES * NIGHT_MIN_PLAYERS
 *      and <= min(hi, whi) * NIGHT_MIN_PLAYERS
 *
 * Any future change that lowers fn_cash_hourly_table_range below the engine or
 * Prometheus floor fails CI before merge.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import YAML from 'yaml';
import {
  NIGHT_MIN_OPEN_TABLES,
  NIGHT_MIN_PLAYERS,
  resolveDesignedFleetFloorTables,
} from '../server/src/services/StableHand.js';

const ROOT = join(__dirname, '..');
const MIGRATIONS_DIR = join(ROOT, 'supabase/migrations');
const VERIFIER_PATH = join(ROOT, 'server/src/services/DealRateVerifier.ts');
const GAME_SERVER_PATH = join(ROOT, 'server/src/GameServer.ts');
const RULES_PATH = join(ROOT, 'infra/monitoring/alert-rules.yml');

function newestCashHourlyRangeSql(): { file: string; sql: string } {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const matches = files.filter((f) =>
    /CREATE OR REPLACE FUNCTION\s+public\.fn_cash_hourly_table_range\b/i.test(
      readFileSync(join(MIGRATIONS_DIR, f), 'utf8')
    )
  );
  expect(
    matches.length,
    'at least one migration must define fn_cash_hourly_table_range'
  ).toBeGreaterThan(0);
  const file = matches[matches.length - 1];
  return { file, sql: readFileSync(join(MIGRATIONS_DIR, file), 'utf8') };
}

function parseIntArray(sql: string, alias: string): number[] {
  const re = new RegExp(`ARRAY\\[([0-9,\\s]+)\\]\\s+AS\\s+${alias}\\b`, 'i');
  const m = sql.match(re);
  expect(m, `fn_cash_hourly_table_range must declare ARRAY[...] AS ${alias}`).toBeTruthy();
  const nums = m![1]
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n));
  expect(nums).toHaveLength(24);
  return nums;
}

describe('fleet floor alarms honour the lowest designed cap in fn_cash_hourly_table_range', () => {
  const { file, sql } = newestCashHourlyRangeSql();
  const hi = parseIntArray(sql, 'hi');
  const whi = parseIntArray(sql, 'whi');
  const lowestDesignedCap = Math.min(...hi, ...whi);

  it('DealRateVerifier FLEET_FLOOR_TABLES does not exceed the lowest designed hourly cash cap', () => {
    const src = readFileSync(VERIFIER_PATH, 'utf8');
    const m = src.match(/const\s+FLEET_FLOOR_TABLES\s*=\s*(\d+)\s*;/);
    expect(m, 'DealRateVerifier.ts must define FLEET_FLOOR_TABLES').toBeTruthy();
    const floor = Number(m![1]);
    expect(floor).toBeGreaterThanOrEqual(1);
    expect(
      floor,
      `FLEET_FLOOR_TABLES (${floor}) must be <= lowest designed cap (${lowestDesignedCap}) in ${file}`
    ).toBeLessThanOrEqual(lowestDesignedCap);
  });

  it('StableHand NIGHT_MIN_OPEN_TABLES does not exceed the lowest designed hourly cash cap', () => {
    expect(NIGHT_MIN_OPEN_TABLES).toBeGreaterThanOrEqual(1);
    expect(
      NIGHT_MIN_OPEN_TABLES,
      `NIGHT_MIN_OPEN_TABLES (${NIGHT_MIN_OPEN_TABLES}) must be <= lowest designed cap (${lowestDesignedCap}) in ${file}`
    ).toBeLessThanOrEqual(lowestDesignedCap);
  });

  it('HorseFleetNotSeated alerts dynamically against poker_fleet_floor_target_tables * 4 with < 8 rollout fallback', () => {
    const doc = YAML.parse(readFileSync(RULES_PATH, 'utf8')) as {
      groups?: { rules?: { alert?: string; expr?: string }[] }[];
    };
    const rule = (doc.groups ?? [])
      .flatMap((g) => g.rules ?? [])
      .find((r) => r.alert === 'HorseFleetNotSeated');
    expect(rule, 'HorseFleetNotSeated must exist in alert-rules.yml').toBeTruthy();
    const expr = rule!.expr ?? '';
    expect(expr).toMatch(/poker_horses_seated\s*<\s*\(poker_fleet_floor_target_tables\s*\*\s*4\)/);
    expect(expr).toMatch(/\bor\b/);
    const m = expr.match(/poker_horses_seated\s*<\s*(\d+)/);
    expect(
      m,
      'HorseFleetNotSeated must carry an explicit fallback poker_horses_seated < N'
    ).toBeTruthy();
    const threshold = Number(m![1]);
    expect(threshold).toBe(NIGHT_MIN_OPEN_TABLES * NIGHT_MIN_PLAYERS);
    expect(threshold).toBeLessThanOrEqual(lowestDesignedCap * NIGHT_MIN_PLAYERS);
  });

  it('DealRateVerifier and GameServer dynamically resolve fn_cash_hourly_table_range and export poker_fleet_floor_target_tables', () => {
    const verifierSrc = readFileSync(VERIFIER_PATH, 'utf8');
    expect(verifierSrc).toContain('fn_cash_hourly_table_range');
    expect(verifierSrc).toContain('resolveDesignedFleetFloorTables');
    expect(verifierSrc).toContain('fleetFloorTargetTables');

    const gsSrc = readFileSync(GAME_SERVER_PATH, 'utf8');
    expect(gsSrc).toContain('poker_fleet_floor_target_tables');
    expect(gsSrc).toContain('dealRateVerifier.snapshot().fleetFloorTargetTables');

    expect(resolveDesignedFleetFloorTables(1)).toBe(NIGHT_MIN_OPEN_TABLES);
    expect(resolveDesignedFleetFloorTables(2)).toBe(2);
    expect(resolveDesignedFleetFloorTables(6)).toBe(6);
    expect(resolveDesignedFleetFloorTables(null)).toBe(NIGHT_MIN_OPEN_TABLES);
    expect(resolveDesignedFleetFloorTables(0)).toBe(NIGHT_MIN_OPEN_TABLES);
    expect(resolveDesignedFleetFloorTables(NaN)).toBe(NIGHT_MIN_OPEN_TABLES);
  });

  it('DealRateVerifier clamps dynamic floor to FLEET_FLOOR_TABLES and wires MIN_TABLES_TO_JUDGE into executable code', () => {
    const raw = readFileSync(VERIFIER_PATH, 'utf8');
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
    expect(code).toMatch(
      /Math\.max\(\s*FLEET_FLOOR_TABLES\s*,\s*resolveDesignedFleetFloorTables\(/
    );
    const judgeRefs = code.match(/\bMIN_TABLES_TO_JUDGE\b/g) ?? [];
    expect(
      judgeRefs.length,
      'MIN_TABLES_TO_JUDGE must not be a dead unused constant — it must be referenced in DealRateVerifier executable code'
    ).toBeGreaterThanOrEqual(2);
    expect(code).toMatch(/tableIds\.length\s*<\s*MIN_TABLES_TO_JUDGE/);
  });
});
