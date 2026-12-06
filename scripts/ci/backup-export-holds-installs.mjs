/**
 * NO INSTALL LANDS INSIDE A BACKUP EXPORT (2026-11-09).
 *
 * backup-engine.yml's refresh job copies production's structure to the Backup
 * host: it captures schema evidence, runs a read-only pg_dump, captures the
 * evidence again from the dump and compares the two. Apply Merged Migration
 * installs merged migrations whenever it is dispatched. An install that
 * commits between the two captures makes the copy disagree with itself (the
 * refresh fails and the Backup certificate waits another ~55 minutes), and one
 * that commits just after the dump leaves the copy a version behind the
 * production it is meant to mirror.
 *
 * The applier therefore waits, inside its existing bounded queue, while a
 * Backup refresh is between its "due" decision and the end of its export.
 * It does not wait while the refresh is still deciding: that step itself
 * waits (bounded) for merged migrations production has not installed yet, so
 * holding the applier there would make each wait for the other.
 *
 * Engine-inert decoupling (Wave J): pure, fail-closed migration classifier
 * `classifyMigrationEngineRelevance(sql, options)` proves when a migration
 * touches ONLY allowlisted non-engine admin/promo/reporting/UI tables and
 * functions (zero references in server/src/**, zero triggers on engine tables,
 * zero dynamic SQL or ambiguous constructs) so non-engine migrations never
 * falsely block Backup certification or exports.
 *
 * This module is the pure half plus a read-only reader. It sends nothing to
 * the database and writes nothing to GitHub. Output: one integer on stdout,
 * the number of Backup exports in progress. Exit 2 with nothing on stdout
 * when GitHub cannot be read (CLAUDE.md 10.86: an unreadable answer is not a
 * "no"); the applier refuses with nothing sent in that case.
 *
 * Pinned by tests/a-migration-install-waits-out-a-backup-export.law.test.ts.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BACKUP_WORKFLOW = 'backup-engine.yml';
export const REFRESH_JOB = 'refresh';
export const DUE_STEP = 'Decide whether the production copy is due';
export const EXPORT_STEP_PREFIX = 'Export the production structure';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_SERVER_SRC_DIR = resolve(MODULE_DIR, '../../server/src');

export const NON_ENGINE_TABLE_PREFIXES = Object.freeze([
  'promo_',
  'promotion_',
  'marketing_',
  'campaign_',
  'admin_',
  'backoffice_',
  'ops_report_',
  'audit_report_',
  'report_',
  'reporting_',
  'analytics_',
  'metric_report_',
  'training_',
  'social_',
  'ui_',
  'cosmetic_',
]);

export const NON_ENGINE_TABLE_EXACT = Object.freeze(['club_announcements']);

export const NON_ENGINE_FUNCTION_PREFIXES = Object.freeze([
  'fn_promo_',
  'fn_promotion_',
  'fn_marketing_',
  'fn_campaign_',
  'fn_admin_',
  'fn_backoffice_',
  'fn_ops_report_',
  'fn_audit_report_',
  'fn_report_',
  'fn_reporting_',
  'fn_analytics_',
  'fn_metric_report_',
  'promo_',
  'promotion_',
  'marketing_',
  'campaign_',
  'admin_',
  'backoffice_',
  'ops_report_',
  'audit_report_',
  'report_',
  'reporting_',
  'analytics_',
  'metric_report_',
]);

// Engine/money/gameplay domain tokens that NEVER qualify as engine-inert, even
// if combined with a non-engine prefix (e.g. promo_chip_ledger, admin_hands).
const ENGINE_DOMAIN_TOKEN_RE =
  /(?:^|_)(?:hands?|tables?|tournaments?|chips?|wallets?|escrows?|ledgers?|seats?|horses?|rakes?|rakebacks?|settlements?|diamonds?|unions?|lightning|bbj|blinds?|pots?|cashouts?|payouts?|buyins?|rebuys?|addons?|maintenance|releases?|profiles?|players?|club_members)(?:_|$)/i;

// Dynamic SQL, procedural/privileged/cluster-wide DDL, or locking operations
// that always fail closed as engine-relevant.
const DYNAMIC_SQL_RE = /\bEXECUTE\b/i;
const ANONYMOUS_DO_RE = /(?:^|[\s;])DO\s+(?:LANGUAGE\b|\$[A-Za-z0-9_]*\$|__STR__)/i;
const FORBIDDEN_GLOBAL_SQL_RE =
  /\b(?:EXTENSION|PUBLICATION|SUBSCRIPTION|EVENT\s+TRIGGER|RULE|DROP|TRUNCATE|GRANT|REVOKE|COPY|PREPARE|DEALLOCATE|LISTEN|NOTIFY|UNLISTEN|LOCK|VACUUM|REINDEX|CLUSTER|RENAME|INHERIT|INHERITS|LIKE|ATTACH|DETACH|PARTITION)\b|\bALTER\s+(?:SYSTEM|DATABASE|ROLE|USER|SCHEMA|DEFAULT\s+PRIVILEGES)\b|\bCREATE\s+(?:ROLE|USER|SCHEMA|TYPE|DOMAIN|SEQUENCE|OPERATOR|AGGREGATE|CAST|FOREIGN)\b|\bSET\s+(?:ROLE|SESSION|SEARCH_PATH|SCHEMA)\b|\bSECURITY\s+DEFINER\b/i;

const LOCK_TIMEOUT_RE = /^SET\s+LOCAL\s+lock_timeout\s*=\s*'([0-9]{1,3})s'$/i;

// O33 literal-only horse option whitelist registration shapes.
const O33_OPTION = "'[A-Za-z][A-Za-z0-9]{0,62}'";
const O33_MIGRATION = "'[0-9]{14}_[a-z0-9]+(?:_[a-z0-9]+)*'";
const O33_CALL_PATTERNS = [
  new RegExp(
    `^SELECT public\\.fn_ca_horse_option_register\\(${O33_OPTION}, '(?:plain|style)', (?:true|false), '(?:none|on_shadow|shadow)', ${O33_MIGRATION}\\);$`
  ),
  new RegExp(
    `^SELECT public\\.fn_ca_horse_option_allow_shadow\\(${O33_OPTION}, '(?:on_shadow|shadow)', ${O33_MIGRATION}\\);$`
  ),
  new RegExp(
    `^SELECT public\\.fn_ca_horse_option_unlock\\(${O33_OPTION}, ARRAY\\[${O33_MIGRATION}(?:, ${O33_MIGRATION})*\\], ${O33_MIGRATION}\\);$`
  ),
];

const ALLOWED_SQL_PARENS = new Set([
  'values',
  'key',
  'unique',
  'check',
  'using',
  'conflict',
  'where',
  'and',
  'or',
  'not',
  'in',
  'exists',
  'any',
  'all',
  'some',
  'filter',
  'over',
  'when',
  'then',
  'else',
  'case',
  'as',
  'default',
  'include',
  'with',
  'set',
  'select',
  'distinct',
  'returning',
  'having',
  'on',
  'between',
  'btree',
  'gin',
  'gist',
  'hash',
  'brin',
  'spgist',
  'if',
  'elsif',
  'return',
  'returns',
  'table',
  'varchar',
  'character',
  'varying',
  'char',
  'bpchar',
  'numeric',
  'decimal',
  'timestamp',
  'timestamptz',
  'time',
  'timetz',
  'interval',
  'bit',
  'varbit',
  'float',
  'vector',
  'now',
  'current_timestamp',
  'clock_timestamp',
  'statement_timestamp',
  'transaction_timestamp',
  'gen_random_uuid',
  'uuid_generate_v4',
  'timezone',
  'date_trunc',
  'date_part',
  'extract',
  'make_date',
  'make_timestamp',
  'make_timestamptz',
  'make_interval',
  'to_timestamp',
  'age',
  'coalesce',
  'nullif',
  'greatest',
  'least',
  'cast',
  'to_char',
  'to_number',
  'to_date',
  'lower',
  'upper',
  'initcap',
  'trim',
  'btrim',
  'ltrim',
  'rtrim',
  'length',
  'char_length',
  'character_length',
  'octet_length',
  'bit_length',
  'substr',
  'substring',
  'left',
  'right',
  'concat',
  'concat_ws',
  'replace',
  'translate',
  'split_part',
  'strpos',
  'position',
  'overlay',
  'lpad',
  'rpad',
  'repeat',
  'reverse',
  'md5',
  'encode',
  'decode',
  'format',
  'regexp_replace',
  'regexp_match',
  'regexp_matches',
  'to_tsvector',
  'to_tsquery',
  'plainto_tsquery',
  'websearch_to_tsquery',
  'ts_rank',
  'abs',
  'ceil',
  'ceiling',
  'floor',
  'round',
  'trunc',
  'mod',
  'power',
  'sqrt',
  'sign',
  'ln',
  'log',
  'exp',
  'div',
  'width_bucket',
  'json_build_object',
  'jsonb_build_object',
  'json_build_array',
  'jsonb_build_array',
  'json_object',
  'jsonb_object',
  'json_typeof',
  'jsonb_typeof',
  'json_array_length',
  'jsonb_array_length',
  'jsonb_set',
  'jsonb_strip_nulls',
  'to_json',
  'to_jsonb',
  'jsonb_extract_path',
  'jsonb_extract_path_text',
  'json_extract_path',
  'json_extract_path_text',
  'jsonb_object_keys',
  'json_object_keys',
  'jsonb_array_elements',
  'jsonb_array_elements_text',
  'array_length',
  'array_dims',
  'array_lower',
  'array_upper',
  'array_position',
  'array_positions',
  'array_append',
  'array_prepend',
  'array_cat',
  'array_remove',
  'array_replace',
  'array_to_string',
  'string_to_array',
  'cardinality',
  'unnest',
  'count',
  'sum',
  'avg',
  'min',
  'max',
  'bool_and',
  'bool_or',
  'every',
  'array_agg',
  'string_agg',
  'json_agg',
  'jsonb_agg',
  'json_object_agg',
  'jsonb_object_agg',
  'row_number',
  'rank',
  'dense_rank',
  'lag',
  'lead',
  'first_value',
  'last_value',
]);

const STRUCTURAL_TABLE_CALL_PREFIX_RE =
  /(?:^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?|^INSERT\s+INTO\s+|^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?[a-z_][a-z0-9_]*\s+ON\s+|\bREFERENCES\s+)$/i;

const IDENT_RE = /^[a-z][a-z0-9_]*$/;

export function isAllowedNonEngineTable(name) {
  if (typeof name !== 'string') return false;
  const low = name.toLowerCase();
  if (!IDENT_RE.test(low)) return false;
  if (ENGINE_DOMAIN_TOKEN_RE.test(low)) return false;
  if (NON_ENGINE_TABLE_EXACT.includes(low)) return true;
  return NON_ENGINE_TABLE_PREFIXES.some((prefix) => low.startsWith(prefix) && low.length > prefix.length);
}

export function isAllowedNonEngineFunction(name) {
  if (typeof name !== 'string') return false;
  const low = name.toLowerCase();
  if (!IDENT_RE.test(low)) return false;
  if (ENGINE_DOMAIN_TOKEN_RE.test(low)) return false;
  return NON_ENGINE_FUNCTION_PREFIXES.some(
    (prefix) => low.startsWith(prefix) && low.length > prefix.length
  );
}

function stripJsComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function walkSourceFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (name !== 'node_modules' && name !== '__tests__') walkSourceFiles(full, out);
    } else if (/\.(ts|js|mjs|cjs)$/.test(name) && !/\.test\.|\.spec\./.test(name)) {
      if (name === 'HorseOptionSwitchMigrationLists.ts') continue;
      out.push(full);
    }
  }
  return out;
}

/**
 * Scan server/src/** (pure Node fs read) and extract every SQL table, view, or
 * function identifier referenced by the engine runtime.
 */
export function extractServerEngineReferences(serverSrcDir = DEFAULT_SERVER_SRC_DIR) {
  const files = walkSourceFiles(serverSrcDir);
  const symbols = new Set();
  const patterns = [
    /\.(?:from|rpc)\(\s*['"`]([a-zA-Z_][a-zA-Z0-9_.]*)['"`]/g,
    /\bpublic\.([a-zA-Z_][a-zA-Z0-9_]*)\b/g,
    /\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+(?:public\.)?([a-zA-Z_][a-zA-Z0-9_]*)\b/gi,
    /\b(fn_[a-zA-Z0-9_]+)\b/g,
  ];
  for (const file of files) {
    const code = stripJsComments(readFileSync(file, 'utf8'));
    for (const pattern of patterns) {
      for (const match of code.matchAll(pattern)) {
        const raw = (match[1] || '').toLowerCase();
        if (!raw) continue;
        const bare = raw.includes('.') ? raw.split('.').pop() : raw;
        if (bare) symbols.add(bare);
      }
    }
  }
  return { symbols, filesScanned: files.length };
}

function isHorseOptionRegisterInert(sql, engineSymbols) {
  const lines = [];
  for (const raw of sql.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('--')) continue;
    lines.push(line);
  }
  if (lines.length < 3 || lines[0] !== 'BEGIN;' || lines[lines.length - 1] !== 'COMMIT;') {
    return null;
  }
  const functions = new Set();
  for (const line of lines.slice(1, -1)) {
    if (O33_CALL_PATTERNS.some((p) => p.test(line))) {
      const fnMatch = line.match(/public\.(fn_ca_horse_option_[a-z_]+)\(/);
      if (!fnMatch) return null;
      functions.add(fnMatch[1].toLowerCase());
    } else if (!/^SET LOCAL lock_timeout = '[0-9]{1,3}s';$/.test(line)) {
      return null;
    }
  }
  if (functions.size === 0) return null;
  if (engineSymbols.has('ca_horse_option_whitelist')) return null;
  for (const fn of functions) {
    if (engineSymbols.has(fn)) return null;
  }
  return {
    engineInert: true,
    classification: 'engine-inert',
    reasons: ['horse_option_whitelist_literal_only'],
    targets: ['ca_horse_option_whitelist'],
    functions: [...functions].sort(),
    triggers: [],
  };
}

/**
 * Strip `--` line comments, reject block comments / double-quoted identifiers /
 * escape strings, mask single-quoted literals as `__STR__`, capture dollar-quoted
 * bodies as `__DOLLAR_<i>__`, and split on top-level semicolons.
 * Returns null on any syntax ambiguity (fail-closed).
 */
function parseSqlStatements(text) {
  if (text.includes('/*') || text.includes('*/') || text.includes('"')) {
    return null;
  }
  const stmts = [];
  const dollarBodies = [];
  let rawBuf = '';
  let maskedBuf = '';
  let inStr = false;
  let dollarTag = null;
  let dollarContent = '';
  let i = 0;
  const n = text.length;

  while (i < n) {
    const ch = text[i];

    if (dollarTag !== null) {
      if (text.startsWith(dollarTag, i)) {
        const idx = dollarBodies.length;
        dollarBodies.push(dollarContent);
        const token = `__DOLLAR_${idx}__`;
        rawBuf += dollarTag + dollarContent + dollarTag;
        maskedBuf += ` ${token} `;
        i += dollarTag.length;
        dollarTag = null;
        dollarContent = '';
        continue;
      }
      dollarContent += ch;
      i += 1;
      continue;
    }

    if (inStr) {
      if (ch === '\\') return null;
      rawBuf += ch;
      if (ch === "'") {
        if (i + 1 < n && text[i + 1] === "'") {
          rawBuf += "'";
          i += 2;
          continue;
        }
        inStr = false;
      }
      i += 1;
      continue;
    }

    if (ch === '-' && i + 1 < n && text[i + 1] === '-') {
      while (i < n && text[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '$') {
      const rest = text.slice(i);
      const tagMatch = rest.match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (!tagMatch) return null;
      dollarTag = tagMatch[0];
      dollarContent = '';
      i += dollarTag.length;
      continue;
    }

    if (ch === "'") {
      if (i > 0 && /[A-Za-z0-9_&]/.test(text[i - 1])) return null;
      inStr = true;
      rawBuf += ch;
      maskedBuf += '__STR__';
      i += 1;
      continue;
    }

    if (ch === ';') {
      const rawS = rawBuf.trim();
      const maskedS = maskedBuf.replace(/\s+/g, ' ').trim();
      rawBuf = '';
      maskedBuf = '';
      if (!maskedS) return null;
      stmts.push({ raw: rawS, masked: maskedS });
      i += 1;
      continue;
    }

    rawBuf += ch;
    maskedBuf += ch;
    i += 1;
  }

  if (inStr || dollarTag !== null || maskedBuf.trim() !== '') {
    return null;
  }

  return { stmts, dollarBodies };
}

function validateReferencesAndCalls(
  maskedS,
  engineSymbols,
  { allowNonEngineFunctions = true, allowTriggerRecords = false, targets, functions, reasons }
) {
  // Reject parenthesized FROM/JOIN/REFERENCES/INTO and comma-separated FROM lists.
  if (/\b(?:FROM|JOIN|REFERENCES|INTO)\s*\(/i.test(maskedS)) {
    reasons.push('parenthesized_table_clause');
    return false;
  }
  for (const fm of maskedS.matchAll(/\bFROM\b/gi)) {
    const tail = maskedS.slice(fm.index + fm[0].length);
    const endMatch = tail.match(
      /\)|\b(?:WHERE|GROUP|HAVING|ORDER|LIMIT|OFFSET|FETCH|UNION|INTERSECT|EXCEPT|RETURNING|WINDOW|FOR|ON|JOIN|INNER|LEFT|RIGHT|FULL|CROSS|NATURAL|SET|VALUES)\b/i
    );
    const seg = endMatch ? tail.slice(0, endMatch.index) : tail;
    if (seg.includes(',')) {
      reasons.push('comma_separated_from_clause');
      return false;
    }
  }

  // Validate every ident( or schema.ident( call.
  const callRe = /(?:\b([a-zA-Z_][a-zA-Z0-9_]*)\s*\.\s*)?\b([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g;
  for (const m of maskedS.matchAll(callRe)) {
    const schema = m[1] ? m[1].toLowerCase() : null;
    const name = m[2].toLowerCase();
    const prefix = maskedS.slice(0, m.index);

    if (schema === 'auth') {
      if (name === 'uid' || name === 'role' || name === 'jwt') continue;
      if (name === 'users' && /\bREFERENCES\s+$/i.test(prefix)) continue;
      reasons.push(`disallowed_auth_call:${name}`);
      return false;
    }
    if (schema === 'public') {
      if (isAllowedNonEngineTable(name) && STRUCTURAL_TABLE_CALL_PREFIX_RE.test(prefix)) {
        if (engineSymbols.has(name)) {
          reasons.push(`referenced_in_server_src:${name}`);
          return false;
        }
        targets.add(name);
        continue;
      }
      if (allowNonEngineFunctions && isAllowedNonEngineFunction(name)) {
        if (engineSymbols.has(name)) {
          reasons.push(`referenced_in_server_src:${name}`);
          return false;
        }
        functions.add(name);
        continue;
      }
      reasons.push(`disallowed_public_call:${name}`);
      return false;
    }
    if (schema !== null) {
      reasons.push(`disallowed_schema_call:${schema}.${name}`);
      return false;
    }
    if (!ALLOWED_SQL_PARENS.has(name)) {
      reasons.push(`unallowlisted_function_call:${name}`);
      return false;
    }
  }

  // Validate every schema.object reference.
  for (const m of maskedS.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z_][a-zA-Z0-9_]*)\b/g)) {
    const schema = m[1].toLowerCase();
    const obj = m[2].toLowerCase();
    if (schema === 'public') {
      if (engineSymbols.has(obj)) {
        reasons.push(`referenced_in_server_src:${obj}`);
        return false;
      }
      if (isAllowedNonEngineTable(obj)) {
        targets.add(obj);
      } else if (allowNonEngineFunctions && isAllowedNonEngineFunction(obj)) {
        functions.add(obj);
      } else {
        reasons.push(`disallowed_public_object:${obj}`);
        return false;
      }
    } else if (schema === 'auth') {
      if (!['users', 'uid', 'role', 'jwt'].includes(obj)) {
        reasons.push(`disallowed_auth_object:${obj}`);
        return false;
      }
    } else if (allowTriggerRecords && (schema === 'new' || schema === 'old')) {
      continue;
    } else if (isAllowedNonEngineTable(schema)) {
      if (engineSymbols.has(schema)) {
        reasons.push(`referenced_in_server_src:${schema}`);
        return false;
      }
      targets.add(schema);
    } else {
      reasons.push(`disallowed_qualified_reference:${schema}.${obj}`);
      return false;
    }
  }

  // Validate every FROM/JOIN/REFERENCES/INTO/UPDATE/DELETE FROM target.
  for (const m of maskedS.matchAll(
    /\b(?:FROM|JOIN|REFERENCES|INTO|UPDATE)\s+([a-zA-Z_][a-zA-Z0-9_.]*)/gi
  )) {
    const target = m[1].toLowerCase();
    if (target === 'auth.users') continue;
    // Allow PL/pgSQL `SELECT ... INTO v_var` only when not preceded by `INSERT`.
    if (/^INTO\s+/i.test(m[0]) && !/\bINSERT\s+$/i.test(maskedS.slice(0, m.index))) {
      continue;
    }
    if (!target.startsWith('public.')) {
      reasons.push(`unqualified_or_foreign_table:${target}`);
      return false;
    }
    const tbl = target.slice('public.'.length);
    if (engineSymbols.has(tbl)) {
      reasons.push(`referenced_in_server_src:${tbl}`);
      return false;
    }
    if (!isAllowedNonEngineTable(tbl)) {
      reasons.push(`disallowed_table_target:${tbl}`);
      return false;
    }
    targets.add(tbl);
  }

  return true;
}

function inspectFunctionBody(bodySql, engineSymbols, { targets, functions, reasons }) {
  if (typeof bodySql !== 'string' || !bodySql.trim()) {
    reasons.push('empty_function_body');
    return false;
  }
  if (bodySql.includes('/*') || bodySql.includes('*/') || bodySql.includes('"')) {
    reasons.push('ambiguous_function_body_syntax');
    return false;
  }
  // Mask single-quoted strings and strip -- comments inside the function body.
  let masked = '';
  let inStr = false;
  for (let i = 0; i < bodySql.length; i += 1) {
    const ch = bodySql[i];
    if (inStr) {
      if (ch === '\\') {
        reasons.push('escape_string_in_function_body');
        return false;
      }
      if (ch === "'") {
        if (i + 1 < bodySql.length && bodySql[i + 1] === "'") {
          i += 1;
          continue;
        }
        inStr = false;
      }
      continue;
    }
    if (ch === '-' && i + 1 < bodySql.length && bodySql[i + 1] === '-') {
      while (i < bodySql.length && bodySql[i] !== '\n') i += 1;
      continue;
    }
    if (ch === "'") {
      if (i > 0 && /[A-Za-z0-9_&]/.test(bodySql[i - 1])) {
        reasons.push('prefixed_string_in_function_body');
        return false;
      }
      inStr = true;
      masked += '__STR__';
      continue;
    }
    if (ch === '$') {
      reasons.push('nested_dollar_quote_in_function_body');
      return false;
    }
    masked += ch;
  }
  if (inStr) {
    reasons.push('unterminated_string_in_function_body');
    return false;
  }

  const normalized = masked.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    reasons.push('empty_function_body');
    return false;
  }
  if (DYNAMIC_SQL_RE.test(normalized)) {
    reasons.push('dynamic_sql_in_function_body');
    return false;
  }
  if (ANONYMOUS_DO_RE.test(normalized) || FORBIDDEN_GLOBAL_SQL_RE.test(normalized)) {
    reasons.push('forbidden_sql_in_function_body');
    return false;
  }
  if (/\b(?:CREATE|ALTER)\s+(?:TABLE|INDEX|VIEW|POLICY|TRIGGER|FUNCTION|PROCEDURE)\b/i.test(normalized)) {
    reasons.push('ddl_inside_function_body');
    return false;
  }
  if (/\bPERFORM\b/i.test(normalized)) {
    reasons.push('perform_call_in_function_body');
    return false;
  }
  return validateReferencesAndCalls(normalized, engineSymbols, {
    allowNonEngineFunctions: true,
    allowTriggerRecords: true,
    targets,
    functions,
    reasons,
  });
}

function classifySingleStatement(rawS, maskedS, dollarBodies, engineSymbols, ctx) {
  const { targets, functions, triggers, reasons } = ctx;
  const upper = maskedS.toUpperCase();

  if (upper === 'BEGIN' || upper === 'COMMIT') {
    reasons.push('nested_transaction_frame');
    return false;
  }
  if (LOCK_TIMEOUT_RE.test(rawS.replace(/\s+/g, ' ').trim())) {
    return true;
  }
  // Trigger statement: inspect BEFORE dynamic-SQL check because valid Postgres
  // trigger syntax uses `EXECUTE FUNCTION|PROCEDURE`. Target MUST be an
  // allowlisted non-engine table (zero references in server/src/**) AND invoke
  // an allowlisted non-engine function.
  const isTriggerStmt = /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\b/i.test(maskedS);
  if (isTriggerStmt) {
    if (FORBIDDEN_GLOBAL_SQL_RE.test(maskedS)) {
      reasons.push('forbidden_global_ddl');
      return false;
    }
    const triggerMatch = maskedS.match(
      /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+([a-z_][a-z0-9_]*)\s+[\s\S]+?\bON\s+([a-z_][a-z0-9_.]*)\b[\s\S]+?\bEXECUTE\s+(?:FUNCTION|PROCEDURE)\s+([a-z_][a-z0-9_.]*)\s*\(\s*\)$/i
    );
    if (!triggerMatch) {
      reasons.push('ambiguous_trigger_statement');
      return false;
    }
    const rawTarget = triggerMatch[2].toLowerCase();
    const rawFn = triggerMatch[3].toLowerCase();
    const bareTarget = rawTarget.includes('.') ? rawTarget.split('.').pop() : rawTarget;
    triggers.add(rawTarget);
    if (!rawTarget.startsWith('public.') || !isAllowedNonEngineTable(bareTarget) || engineSymbols.has(bareTarget)) {
      reasons.push(`trigger_on_engine_or_unallowlisted_table:${rawTarget}`);
      return false;
    }
    const bareFn = rawFn.includes('.') ? rawFn.split('.').pop() : rawFn;
    if (!rawFn.startsWith('public.') || !isAllowedNonEngineFunction(bareFn) || engineSymbols.has(bareFn)) {
      reasons.push(`trigger_calls_engine_or_unallowlisted_function:${rawFn}`);
      return false;
    }
    targets.add(bareTarget);
    functions.add(bareFn);
    return true;
  }

  if (ANONYMOUS_DO_RE.test(maskedS)) {
    reasons.push('anonymous_do_block');
    return false;
  }
  if (DYNAMIC_SQL_RE.test(maskedS)) {
    reasons.push('dynamic_sql_forbidden');
    return false;
  }
  if (FORBIDDEN_GLOBAL_SQL_RE.test(maskedS)) {
    reasons.push('forbidden_global_ddl');
    return false;
  }

  // Function statement: supports both `AS $$...$$ LANGUAGE ...` and
  // `LANGUAGE ... AS $$...$$`. Strictly non-engine function name, safe language
  // (sql/plpgsql only), zero SECURITY DEFINER, zero dynamic SQL, body verified fail-closed.
  if (/^CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\b/i.test(maskedS)) {
    const fnHead = maskedS.match(
      /^CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.([a-z_][a-z0-9_]*)\s*\([\s\S]*?\)\s+RETURNS\b/i
    );
    const dollarRefs = [...maskedS.matchAll(/__DOLLAR_(\d+)__/g)];
    const langMatches = [...maskedS.matchAll(/\bLANGUAGE\s+([a-z_][a-z0-9_]*)\b/gi)];
    if (
      !fnHead ||
      dollarRefs.length !== 1 ||
      langMatches.length !== 1 ||
      !['sql', 'plpgsql'].includes(langMatches[0][1].toLowerCase()) ||
      !/\bAS\s+__DOLLAR_\d+__\b/i.test(maskedS)
    ) {
      reasons.push('ambiguous_or_unallowlisted_function_definition');
      return false;
    }
    const fnName = fnHead[1].toLowerCase();
    const bodyIdx = Number(dollarRefs[0][1]);
    if (engineSymbols.has(fnName)) {
      reasons.push(`referenced_in_server_src:${fnName}`);
      return false;
    }
    if (!isAllowedNonEngineFunction(fnName)) {
      reasons.push(`disallowed_function_name:${fnName}`);
      return false;
    }
    functions.add(fnName);
    const body = dollarBodies[bodyIdx];
    return inspectFunctionBody(body, engineSymbols, ctx);
  }

  // Dollar quotes are never allowed outside a verified CREATE FUNCTION body.
  if (/__DOLLAR_\d+__/.test(maskedS)) {
    reasons.push('unexpected_dollar_quote');
    return false;
  }

  // USING is allowed only in CREATE POLICY ... USING (...) or CREATE INDEX ... USING <method> (...).
  const usingMatches = [...maskedS.matchAll(/\bUSING\b/gi)];
  if (usingMatches.length > 0) {
    if (usingMatches.length !== 1) {
      reasons.push('ambiguous_using_clause');
      return false;
    }
    if (upper.startsWith('CREATE POLICY ')) {
      if (!/\bUSING\s*\(/i.test(maskedS)) {
        reasons.push('invalid_policy_using_clause');
        return false;
      }
    } else if (upper.startsWith('CREATE INDEX ') || upper.startsWith('CREATE UNIQUE INDEX ')) {
      if (!/\bUSING\s+(?:btree|gin|gist|hash|brin|spgist)\s*\(/i.test(maskedS)) {
        reasons.push('invalid_index_using_clause');
        return false;
      }
    } else {
      reasons.push('disallowed_using_clause');
      return false;
    }
  }

  // Strict non-engine table/view/index/policy/comment/DML patterns.
  const stmtPatterns = [
    /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?public\.([a-z_][a-z0-9_]*)\s*\(/i,
    /^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?public\.([a-z_][a-z0-9_]*)\s+/i,
    /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?[a-z_][a-z0-9_]*\s+ON\s+public\.([a-z_][a-z0-9_]*)\b/i,
    /^CREATE\s+(?:OR\s+REPLACE\s+)?VIEW\s+public\.([a-z_][a-z0-9_]*)\s+AS\s+SELECT\b/i,
    /^CREATE\s+POLICY\s+[a-z_][a-z0-9_]*\s+ON\s+public\.([a-z_][a-z0-9_]*)\b/i,
    /^COMMENT\s+ON\s+(?:TABLE|VIEW|INDEX)\s+public\.([a-z_][a-z0-9_]*)\s+IS\s+__STR__$/i,
    /^COMMENT\s+ON\s+COLUMN\s+public\.([a-z_][a-z0-9_]*)\.[a-z_][a-z0-9_]*\s+IS\s+__STR__$/i,
    /^INSERT\s+INTO\s+public\.([a-z_][a-z0-9_]*)\b/i,
    /^UPDATE\s+public\.([a-z_][a-z0-9_]*)\s+SET\b/i,
    /^DELETE\s+FROM\s+public\.([a-z_][a-z0-9_]*)\b/i,
  ];

  let matchedTable = null;
  for (const pat of stmtPatterns) {
    const m = maskedS.match(pat);
    if (m) {
      matchedTable = m[1].toLowerCase();
      break;
    }
  }

  if (!matchedTable) {
    reasons.push('unsupported_or_ambiguous_statement');
    return false;
  }
  if (engineSymbols.has(matchedTable)) {
    reasons.push(`referenced_in_server_src:${matchedTable}`);
    return false;
  }
  if (!isAllowedNonEngineTable(matchedTable)) {
    reasons.push(`disallowed_table_target:${matchedTable}`);
    return false;
  }
  if (upper.startsWith('CREATE POLICY ') && /\b(?:FROM|JOIN)\b|\(\s*SELECT\b/i.test(maskedS)) {
    reasons.push('policy_subquery_forbidden');
    return false;
  }

  targets.add(matchedTable);
  return validateReferencesAndCalls(maskedS, engineSymbols, {
    allowNonEngineFunctions: true,
    targets,
    functions,
    reasons,
  });
}

/**
 * Classify a SQL migration as `engine-inert` or `engine-relevant` (fail-closed).
 *
 * Returns `{ engineInert, classification, reasons, targets, functions, triggers }`.
 * Any unreadable server/src, dynamic SQL, anonymous DO block, trigger on an
 * engine/unallowlisted table, or reference to any symbol present in server/src/**
 * fails closed as `engine-relevant`.
 */
export function classifyMigrationEngineRelevance(sql, options = {}) {
  const fail = (reasons, extras = {}) => ({
    engineInert: false,
    classification: 'engine-relevant',
    reasons,
    targets: extras.targets ?? [],
    functions: extras.functions ?? [],
    triggers: extras.triggers ?? [],
  });

  if (typeof sql !== 'string' || !sql.trim()) {
    return fail(['empty_or_invalid_sql']);
  }
  if (/^--\s*(?:@install-window:|SUPERSEDED BY\b)/im.test(sql)) {
    return fail(['window_or_superseded_annotation']);
  }

  let engineSymbols;
  if (options.engineSymbols != null) {
    engineSymbols = new Set([...options.engineSymbols].map((s) => String(s).toLowerCase()));
  } else {
    try {
      const scan = extractServerEngineReferences(options.serverSrcDir ?? DEFAULT_SERVER_SRC_DIR);
      if (scan.filesScanned === 0) return fail(['server_src_empty']);
      engineSymbols = scan.symbols;
    } catch {
      return fail(['server_src_unreadable']);
    }
  }

  // O33 literal horse-option whitelist registrations.
  const o33 = isHorseOptionRegisterInert(sql, engineSymbols);
  if (o33) return o33;

  const parsed = parseSqlStatements(sql);
  if (!parsed || parsed.stmts.length === 0) {
    return fail(['ambiguous_sql_syntax']);
  }

  let body = parsed.stmts;
  const hasBegin = body[0].masked.toUpperCase() === 'BEGIN';
  const hasCommit = body[body.length - 1].masked.toUpperCase() === 'COMMIT';
  if (hasBegin !== hasCommit) {
    return fail(['unbalanced_transaction_frame']);
  }
  if (hasBegin) {
    body = body.slice(1, -1);
  }
  if (body.length === 0) {
    return fail(['empty_transaction_body']);
  }

  const targets = new Set();
  const functions = new Set();
  const triggers = new Set();
  const reasons = [];
  let nonFrameCount = 0;

  for (const stmt of body) {
    if (LOCK_TIMEOUT_RE.test(stmt.raw.replace(/\s+/g, ' ').trim())) {
      continue;
    }
    const ok = classifySingleStatement(stmt.raw, stmt.masked, parsed.dollarBodies, engineSymbols, {
      targets,
      functions,
      triggers,
      reasons,
    });
    if (!ok) {
      return fail(reasons.length ? reasons : ['engine_relevant_statement'], {
        targets: [...targets].sort(),
        functions: [...functions].sort(),
        triggers: [...triggers].sort(),
      });
    }
    nonFrameCount += 1;
  }

  if (nonFrameCount === 0) {
    return fail(['no_active_statements']);
  }

  return {
    engineInert: true,
    classification: 'engine-inert',
    reasons: ['verified_non_engine_only'],
    targets: [...targets].sort(),
    functions: [...functions].sort(),
    triggers: [...triggers].sort(),
  };
}

export function isEngineInertMigration(sql, options = {}) {
  return classifyMigrationEngineRelevance(sql, options).engineInert;
}

/**
 * True when this refresh job is past a positive "due" decision and its
 * export has not finished. A step GitHub has not listed yet counts as not
 * finished.
 */
export function exportInProgress(job) {
  if (!job || job.name !== REFRESH_JOB || job.status !== 'in_progress') return false;
  const steps = Array.isArray(job.steps) ? job.steps : [];
  const due = steps.find((s) => s.name === DUE_STEP);
  if (!due || due.status !== 'completed' || due.conclusion !== 'success') return false;
  const exp = steps.find((s) => typeof s.name === 'string' && s.name.startsWith(EXPORT_STEP_PREFIX));
  return !exp || exp.status !== 'completed';
}

export function countExports(jobs) {
  return jobs.filter(exportInProgress).length;
}

/**
 * Decide whether a migration install should hold for an active Backup export.
 * Engine-inert migrations never need to block Backup certification or wait on
 * an unrelated export; unknown or engine-relevant migrations fail closed (hold).
 */
export function shouldHoldMigrationForBackupExport(jobs, migrationSql = null, options = {}) {
  const activeExports = countExports(Array.isArray(jobs) ? jobs : []);
  if (activeExports === 0) {
    return {
      hold: false,
      activeExports: 0,
      engineInert: null,
      classification: null,
      reasons: ['no_active_backup_export'],
    };
  }
  if (typeof migrationSql !== 'string' || !migrationSql.trim()) {
    return {
      hold: true,
      activeExports,
      engineInert: false,
      classification: 'engine-relevant',
      reasons: ['migration_sql_not_provided'],
    };
  }
  const verdict = classifyMigrationEngineRelevance(migrationSql, options);
  return {
    hold: !verdict.engineInert,
    activeExports,
    engineInert: verdict.engineInert,
    classification: verdict.classification,
    reasons: verdict.engineInert ? ['engine_inert_migration_decoupled'] : verdict.reasons,
  };
}

async function readJson(url, token) {
  const res = await fetch(url, {
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

async function main() {
  const argv = process.argv.slice(2);
  const classifyIdx = argv.indexOf('--classify');
  if (classifyIdx !== -1) {
    const sqlPath = argv[classifyIdx + 1];
    if (!sqlPath) throw new Error('--classify requires a SQL file path');
    const srcIdx = argv.indexOf('--server-src');
    const serverSrcDir = srcIdx !== -1 ? argv[srcIdx + 1] : DEFAULT_SERVER_SRC_DIR;
    const sql = readFileSync(sqlPath, 'utf8');
    const verdict = classifyMigrationEngineRelevance(sql, { serverSrcDir });
    process.stdout.write(`${JSON.stringify(verdict)}\n`);
    return;
  }

  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GH_TOKEN;
  if (!repo || !token) throw new Error('GITHUB_REPOSITORY and GH_TOKEN are required');
  const api = `https://api.github.com/repos/${repo}/actions`;
  const runs = await readJson(`${api}/workflows/${BACKUP_WORKFLOW}/runs?status=in_progress&per_page=20`, token);
  if (!Array.isArray(runs.workflow_runs)) throw new Error('no workflow_runs in the answer');
  const jobs = [];
  for (const run of runs.workflow_runs) {
    const page = await readJson(`${api}/runs/${run.id}/jobs?per_page=50`, token);
    if (!Array.isArray(page.jobs)) throw new Error(`no jobs in the answer for run ${run.id}`);
    jobs.push(...page.jobs);
  }
  process.stdout.write(`${countExports(jobs)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => {
    process.stderr.write(`backup export state unreadable: ${err.message}\n`);
    process.exit(2);
  });
}
