#!/usr/bin/env node
// scripts/ops/horse-trial-report.mjs
// THE TRIAL READER (2026-12-03, PLO-OWNER lead-14 worker TRIAL). Read-only, on demand. Method and stopping rule:
// horse-trial-report-lib.mjs. SELECT only, behind SET TRANSACTION READ ONLY (the hand audits' route).
//
//   node scripts/ops/horse-trial-report.mjs [--trial <uuid>] [--json] [--supabase-workdir <dir>]
//
// Without --trial: the running trial, else the newest. It never prints efficacy before the stopping rule allows
// (a running trial before its horizon prints the split and the counts only). It writes nothing.
// Exit: 0 printed, 2 no trial, 64 usage, 70 a read failed.
import { fileURLToPath } from 'node:url';
import { queryReadOnly } from './horse-hand-audit-omaha.mjs';
import { formatTrialReport, trialReport } from './horse-trial-report-lib.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function parseArgs(argv) {
  const o = { trial: null, json: false, supabaseWorkdir: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--trial') o.trial = argv[++i];
    else if (a === '--json') o.json = true;
    else if (a === '--supabase-workdir') o.supabaseWorkdir = argv[++i];
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (o.trial !== null && !UUID.test(String(o.trial)))
    throw new Error('--trial takes a trial uuid');
  return o;
}

function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(String(e.message ?? e));
    return 64;
  }
  if (o.help) {
    console.log(
      'node scripts/ops/horse-trial-report.mjs [--trial <uuid>] [--json] [--supabase-workdir <dir>]'
    );
    return 0;
  }
  const q = (sql) => queryReadOnly(sql, { supabaseWorkdir: o.supabaseWorkdir });
  let trials;
  try {
    trials = q(
      `SELECT trial_id, option, game, share_bp, starts_at, expires_at, status, stop_reason, bars_sha256, replaces_bars
         FROM public.ca_horse_option_trial ${o.trial ? `WHERE trial_id = '${o.trial}'` : ''}
        ORDER BY (status = 'running') DESC, created_at DESC LIMIT 1`
    );
  } catch (e) {
    console.error(`read failed: ${e.message ?? e}`);
    return 70;
  }
  const trial = trials?.[0];
  if (!trial) {
    console.log('no trial');
    return 2;
  }
  let rows;
  try {
    rows = q(
      `SELECT hand_id, arm, action_ordinal, verdict_before, verdict_after, size_changed, applied, unread,
              from_node_chips, big_blind
         FROM public.ca_horse_trial_receipts WHERE trial_id = '${trial.trial_id}'`
    );
  } catch (e) {
    console.error(`read failed: ${e.message ?? e}`);
    return 70;
  }
  const report = trialReport(trial, rows ?? [], Date.now());
  console.log(o.json ? JSON.stringify(report, null, 2) : formatTrialReport(report));
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  process.exitCode = main();
