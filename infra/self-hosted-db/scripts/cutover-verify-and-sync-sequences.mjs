#!/usr/bin/env node
/**
 * Stage 6 (04:00 CST) Cutover Verification & Sequence Sync CLI.
 *
 * Safety invariants:
 * - Defaults strictly to `--dry-run` (zero database connections or writes).
 * - Requires `--execute`, `--validation-receipt <path>` (proving all pre-cutover
 *   validation checks passed), AND both `SOURCE_SUPABASE_DB_URL` and
 *   `TARGET_HETZNER_DB_URL` environment variables to execute against live databases.
 * - Verifies logical replication lag == 0 bytes before allowing cutover.
 * - Syncs all sequences across `public` and `auth` schemas via `setval`.
 * - Compares exact row counts and financial ledger checksums across `wallets`,
 *   `chip_ledger`, `hand_histories`, and `auth.users`.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const REQUIRED_VALIDATION_RECEIPT_CHECKS = Object.freeze([
  'failoverDrillPassed',
  'pitrRestoreDrillPassed',
  'r2ParityPassed',
  'authAndRlsParityPassed',
  'shadowEngineAndHorsesPassed',
  'shadowWorldHubPassed',
  'ledgerChecksumsMatched',
]);

export function validateCutoverReceipt(receipt) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return {
      valid: false,
      missingOrFailed: [...REQUIRED_VALIDATION_RECEIPT_CHECKS],
      errors: ['Validation receipt must be a non-null JSON object.'],
    };
  }

  const missingOrFailed = [];
  const errors = [];
  for (const key of REQUIRED_VALIDATION_RECEIPT_CHECKS) {
    if (receipt[key] !== true) {
      missingOrFailed.push(key);
      errors.push(`Required validation check '${key}' must be strictly true (got ${JSON.stringify(receipt[key])}).`);
    }
  }

  return {
    valid: errors.length === 0,
    missingOrFailed,
    errors,
  };
}

export const CRITICAL_TABLES = Object.freeze([
  { schema: 'public', table: 'wallets', checksumExpr: "COALESCE(SUM(balance)::text, '0')" },
  { schema: 'public', table: 'chip_ledger', checksumExpr: "COALESCE(SUM(amount)::text, '0')" },
  { schema: 'public', table: 'hand_histories', checksumExpr: "COALESCE(MAX(id)::text, '0')" },
  { schema: 'auth', table: 'users', checksumExpr: "COALESCE(COUNT(email)::text, '0')" },
]);

export const SEQUENCE_SYNC_SCHEMAS = Object.freeze(['public', 'auth']);

export const REPLICATION_LAG_SQL = `
SELECT
  COALESCE(MAX(pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn)), 0) AS lag_bytes
FROM pg_replication_slots
WHERE slot_type = 'logical';
`.trim();

export const SEQUENCE_DISCOVERY_SQL = `
SELECT
  n.nspname AS schema_name,
  c.relname AS sequence_name,
  t.relname AS table_name,
  a.attname AS column_name
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_depend d ON d.objid = c.oid AND d.deptype = 'a'
JOIN pg_class t ON t.oid = d.refobjid
JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
WHERE c.relkind = 'S'
  AND n.nspname IN ('public', 'auth')
ORDER BY n.nspname, c.relname;
`.trim();

export function buildSetvalSql(schemaName, sequenceName, tableName, columnName) {
  return `SELECT setval('${schemaName}.${sequenceName}', GREATEST(COALESCE((SELECT MAX("${columnName}") FROM "${schemaName}"."${tableName}"), 1), 1), true);`;
}

export function buildTableChecksumSql(entry) {
  return `SELECT COUNT(*)::bigint AS row_count, md5(COUNT(*)::text || ':' || ${entry.checksumExpr}) AS ledger_checksum FROM "${entry.schema}"."${entry.table}";`;
}

export function parseArgs(argv) {
  const opts = {
    execute: false,
    dryRun: true,
    json: false,
    slotName: 'sp_hetzner_cutover_sub',
    validationReceiptPath: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--execute') {
      opts.execute = true;
      opts.dryRun = false;
    } else if (arg === '--dry-run') {
      opts.execute = false;
      opts.dryRun = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--slot' && argv[i + 1]) {
      opts.slotName = argv[++i];
    } else if (arg === '--validation-receipt' && argv[i + 1]) {
      opts.validationReceiptPath = argv[++i];
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }
  return opts;
}

export function buildCutoverPlan(opts) {
  return {
    mode: opts.dryRun ? 'dry-run' : 'execute',
    cutoverWindow: '04:00-04:05 America/Chicago',
    slotName: opts.slotName,
    validationReceiptRequired: true,
    validationReceiptPath: opts.validationReceiptPath || null,
    requiredValidationChecks: REQUIRED_VALIDATION_RECEIPT_CHECKS,
    requiredEnvVars: ['SOURCE_SUPABASE_DB_URL', 'TARGET_HETZNER_DB_URL'],
    checks: {
      replicationLagZeroBytesSql: REPLICATION_LAG_SQL,
      sequenceSyncSchemas: SEQUENCE_SYNC_SCHEMAS,
      sequenceDiscoverySql: SEQUENCE_DISCOVERY_SQL,
      criticalTables: CRITICAL_TABLES.map((t) => ({
        fqn: `${t.schema}.${t.table}`,
        checksumSql: buildTableChecksumSql(t),
      })),
    },
  };
}

function runPsql(dbUrl, sql) {
  return execFileSync('psql', [dbUrl, '-At', '-F', '|', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function executeCutoverVerification(opts) {
  if (!opts.validationReceiptPath) {
    throw new Error(
      'FAIL-CLOSED: --execute requires --validation-receipt <path> proving all pre-cutover validation checks passed.'
    );
  }
  if (!existsSync(opts.validationReceiptPath)) {
    throw new Error(
      `FAIL-CLOSED: Validation receipt file not found at '${opts.validationReceiptPath}'.`
    );
  }
  let receipt;
  try {
    receipt = JSON.parse(readFileSync(opts.validationReceiptPath, 'utf8'));
  } catch (err) {
    throw new Error(
      `FAIL-CLOSED: Could not parse validation receipt JSON at '${opts.validationReceiptPath}': ${err.message}`
    );
  }
  const receiptValidation = validateCutoverReceipt(receipt);
  if (!receiptValidation.valid) {
    throw new Error(
      `FAIL-CLOSED: Validation receipt failed required checks (${receiptValidation.missingOrFailed.join(', ')}): ${receiptValidation.errors.join(' ')}`
    );
  }

  const srcUrl = process.env.SOURCE_SUPABASE_DB_URL;
  const dstUrl = process.env.TARGET_HETZNER_DB_URL;
  if (!srcUrl || !dstUrl) {
    throw new Error(
      'FAIL-CLOSED: --execute requires both SOURCE_SUPABASE_DB_URL and TARGET_HETZNER_DB_URL.'
    );
  }

  const lagRaw = runPsql(srcUrl, REPLICATION_LAG_SQL);
  const lagBytes = Number.parseInt(lagRaw || '-1', 10);
  if (!Number.isFinite(lagBytes) || lagBytes !== 0) {
    throw new Error(
      `FAIL-CLOSED: Logical replication lag is ${lagRaw} bytes (must equal 0 bytes before cutover).`
    );
  }

  const seqRows = runPsql(dstUrl, SEQUENCE_DISCOVERY_SQL)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  let sequencesSynced = 0;
  for (const row of seqRows) {
    const [schemaName, sequenceName, tableName, columnName] = row.split('|');
    if (!schemaName || !sequenceName || !tableName || !columnName) continue;
    runPsql(dstUrl, buildSetvalSql(schemaName, sequenceName, tableName, columnName));
    sequencesSynced += 1;
  }

  const parityResults = [];
  for (const entry of CRITICAL_TABLES) {
    const sql = buildTableChecksumSql(entry);
    const srcResult = runPsql(srcUrl, sql);
    const dstResult = runPsql(dstUrl, sql);
    const matched = srcResult === dstResult;
    parityResults.push({
      table: `${entry.schema}.${entry.table}`,
      source: srcResult,
      target: dstResult,
      matched,
    });
    if (!matched) {
      throw new Error(
        `FAIL-CLOSED: Row count/checksum mismatch on ${entry.schema}.${entry.table}: source=${srcResult} target=${dstResult}`
      );
    }
  }

  return {
    mode: 'execute',
    status: 'verified',
    slotName: opts.slotName,
    lagBytes,
    sequencesSynced,
    parityResults,
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`Usage: node infra/self-hosted-db/scripts/cutover-verify-and-sync-sequences.mjs [options]
  --dry-run                    Emit cutover SQL plan and checks without connecting (default)
  --execute                    Run live lag check, sequence sync, and ledger checksum comparison
  --validation-receipt <path>  Required with --execute: JSON receipt proving all pre-cutover checks passed
  --slot <name>                Logical replication slot name
  --json                       Emit JSON output`);
    process.exit(0);
  }

  const plan = buildCutoverPlan(opts);
  if (opts.dryRun) {
    if (opts.json) {
      console.log(JSON.stringify(plan, null, 2));
    } else {
      console.log('[DRY-RUN] Stage 6 Cutover Verification & Sequence Sync Plan');
      console.log(`  Window: ${plan.cutoverWindow}`);
      console.log(`  Sequence Schemas: ${SEQUENCE_SYNC_SCHEMAS.join(', ')}`);
      console.log(`  Critical Tables: ${CRITICAL_TABLES.map((t) => `${t.schema}.${t.table}`).join(', ')}`);
      console.log('  Pass --execute with SOURCE_SUPABASE_DB_URL and TARGET_HETZNER_DB_URL to run live.');
    }
    process.exit(0);
  }

  const result = executeCutoverVerification(opts);
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (err) {
    console.error(`Cutover verification error: ${err.message}`);
    process.exit(1);
  }
}
