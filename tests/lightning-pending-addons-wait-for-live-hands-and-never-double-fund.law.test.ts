/**
 * LAW: LIGHTNING PENDING ADD-ONS WAIT FOR LIVE HANDS AND NEVER DOUBLE-FUND (2026-11-29).
 *
 * Incident b1d02d32-69a7-47ce-a6d8-4f502eee678d (recurrence 11, critical
 * fn_ca_post_commit_lag_watch on table 0183f083, Cluster c79d8ec2):
 *
 *   1. Busted player 41dc33a2 had an unresolved 400.00 table_pending_addons row
 *      (fn_lightning_auto_rebuy -> atomic_table_rebuy). Seconds later,
 *      fn_horse_fund_from_treasury_before_maintenance_gate did not check
 *      table_pending_addons or lightning_top_up_intents and double-funded 400.00
 *      onto table_seats.stack directly.
 *   2. smarter_private.lightning_top_up_pending(anchor) checked only
 *      lightning_top_up_intents and ignored table_pending_addons, so
 *      fn_lightning_form_hand dealt the player into back-to-back live hands
 *      while the add-on row was still unresolved.
 *   3. fn_ca_commit_hand_settlement blindly froze every unresolved
 *      table_pending_addons row on the host table into post_commit_payload even
 *      when its owner was in another live Lightning hand.
 *   4. fn_ca_process_hand_post_commit_obligations -> resolve_pending_addon then
 *      hit trg_table_seats_lightning_anchor_guard (SQLSTATE PLT01,
 *      LIGHTNING_HAND_IN_PROGRESS) 45+ times over 27 s, stalling every
 *      subsequent hand on 0183f083 behind predecessor_pending and firing
 *      critical fn_ca_post_commit_lag_watch.
 *
 * Migration 20261129045324 fixes every link at its authoritative database owner
 * with zero watchers/crons and uniform player rules (CLAUDE.md 10.5).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(__dirname, '..');
const MIG_DIR = resolve(ROOT, 'supabase/migrations');
const MIGRATION = '20261129045324_lightning_pending_addons_wait_for_live_hands_and_never_doubl.sql';
const sql = readFileSync(resolve(MIG_DIR, MIGRATION), 'utf8');

const stripComments = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');

function extractBlock(startMarker: string, endMarker: string): string {
  const start = sql.indexOf(startMarker);
  expect(start, `block starting at ${startMarker}`).toBeGreaterThan(-1);
  const end = sql.indexOf(endMarker, start + startMarker.length);
  expect(end, `block ending at ${endMarker}`).toBeGreaterThan(start);
  return sql.slice(start, end + endMarker.length);
}

describe('Lightning pending add-ons wait for live hands and never double-fund', () => {
  it('defines smarter_private.lightning_addon_blocked_by_other_live_hand covering committed reservations and folded-out hands, excluding only the settling marker', () => {
    const fn = extractBlock(
      'CREATE OR REPLACE FUNCTION smarter_private.lightning_addon_blocked_by_other_live_hand(',
      'REVOKE ALL ON FUNCTION smarter_private.lightning_addon_blocked_by_other_live_hand(uuid, uuid)\n  FROM PUBLIC, anon, authenticated, service_role;'
    );
    const code = stripComments(fn);
    expect(code).toContain('FROM public.table_seats s');
    expect(code).toContain('JOIN public.lightning_pool_session ps');
    expect(code).toContain('AND ps.exited_at IS NULL');
    expect(code).toContain('AND s.left_at IS NULL');
    expect(code).toContain('FROM public.lightning_reservation r');
    expect(code).toContain("AND r.state = 'committed'");
    expect(code).toContain('JOIN public.lightning_hand_player hp');
    expect(code).toContain("i.state IN ('forming', 'reserved', 'dealing', 'settling')");
    expect(code).toContain('FROM public.lightning_settlement_marker m');
    expect(code).toContain('WHERE m.txid = pg_current_xact_id_if_assigned()');
    expect(code).toContain('AND m.seat_id = s.id');
    expect(code).toContain('AND m.hand_id = i.hand_id');
    expect(code).not.toMatch(/is_horse|horse/i);
  });

  it('holds any anchor with an unresolved table_pending_addons row in smarter_private.lightning_top_up_pending', () => {
    const fn = extractBlock(
      'CREATE OR REPLACE FUNCTION smarter_private.lightning_top_up_pending(p_anchor uuid)',
      'GRANT EXECUTE ON FUNCTION smarter_private.lightning_top_up_pending(uuid)\n  TO service_role;'
    );
    const code = stripComments(fn);
    expect(code).toContain('FROM smarter_private.lightning_top_up_intents i');
    expect(code).toContain("AND i.status = 'pending'");
    expect(code).toContain('FROM public.table_seats s');
    expect(code).toContain('JOIN public.table_pending_addons a');
    expect(code).toContain('AND s.left_at IS NULL');
    expect(code).toContain('AND a.resolved_at IS NULL');
    expect(code).not.toMatch(/is_horse|horse/i);
  });

  it('finishes unbound cluster pending add-ons at the terminal hand boundary in seat-before-addon lock order', () => {
    const fn = extractBlock(
      'CREATE OR REPLACE FUNCTION smarter_private.lightning_pending_addons_finish(',
      'REVOKE ALL ON FUNCTION smarter_private.lightning_pending_addons_finish(uuid, uuid[], uuid)\n  FROM PUBLIC, anon, authenticated, service_role;'
    );
    const code = stripComments(fn);
    expect(code).toContain('public.fn_platform_frozen()');
    expect(code).toContain('public.fn_lightning_player_live_hand(');
    expect(code).toContain("c.post_commit_payload #> '{pending_addons,ids}'");
    expect(code).toContain("PERFORM set_config('lock_timeout', '1s', true);");
    expect(code).toContain('EXCEPTION WHEN lock_not_available OR deadlock_detected THEN');
    const seatLock = code.indexOf('ORDER BY s.id\n       FOR UPDATE OF s;');
    const addonLock = code.indexOf('ORDER BY a.created_at, a.id\n         FOR UPDATE OF a');
    const resolveCall = code.indexOf('FROM public.resolve_pending_addon(v_addon.id, v_max_buy);');
    expect(seatLock).toBeGreaterThan(-1);
    expect(addonLock).toBeGreaterThan(seatLock);
    expect(resolveCall).toBeGreaterThan(addonLock);
    expect(code).not.toMatch(/is_horse|horse/i);
  });

  it('prevents fn_horse_fund_from_treasury_before_maintenance_gate from double-funding over pending add-ons or top-up intents', () => {
    const patch = extractBlock('DO $patch_horse_fund$', '$patch_horse_fund$;');
    expect(patch).toContain(
      "pg_get_functiondef('public.fn_horse_fund_from_treasury_before_maintenance_gate(uuid,uuid,numeric,uuid)'::regprocedure)"
    );
    expect(patch).toContain('FROM public.table_pending_addons a');
    expect(patch).toContain('FROM smarter_private.lightning_top_up_intents i');
    expect(patch).toContain("'deferred', true");
    expect(patch).toContain("'error', 'pending_addon_in_flight'");
    expect(patch).toContain('security metadata changed');

    // Verify serving engine autoRebuyHorse handles deferred=true without standing up the seat
    const wallets = readFileSync(resolve(ROOT, 'server/src/services/supabase/wallets.ts'), 'utf8');
    expect(wallets).toMatch(
      /if\s*\(\s*data\?\.deferred === true\s*\|\|[\s\S]*?return \{ status: 'unknown' \};/
    );
  });

  it('excludes in-hand Lightning players from fn_ca_commit_hand_settlement freeze and fn_ca_resolve_unbound_pending_addons', () => {
    const commitPatch = extractBlock('DO $patch_commit_door$', '$patch_commit_door$;');
    expect(commitPatch).toContain(
      "pg_get_functiondef('public.fn_ca_commit_hand_settlement(uuid,bigint,jsonb,numeric,numeric,text,numeric,jsonb,jsonb,text,uuid,jsonb)'::regprocedure)"
    );
    const commitNew = commitPatch.slice(commitPatch.indexOf('v_new  text := $r$'));
    const blockedCalls = commitNew.match(
      /NOT smarter_private\.lightning_addon_blocked_by_other_live_hand\(p_table_id, a\.user_id\)/g
    );
    expect(blockedCalls).toHaveLength(2);
    expect(commitPatch).toContain('security metadata changed');

    const unboundPatch = extractBlock('DO $patch_unbound_resolver$', '$patch_unbound_resolver$;');
    expect(unboundPatch).toContain(
      "pg_get_functiondef('public.fn_ca_resolve_unbound_pending_addons(uuid,numeric,text,uuid)'::regprocedure)"
    );
    expect(unboundPatch).toContain(
      'AND NOT smarter_private.lightning_addon_blocked_by_other_live_hand(p_table_id, a.user_id)'
    );
    expect(unboundPatch).toContain('security metadata changed');
  });

  it('wires smarter_private.lightning_pending_addons_finish into fn_lightning_instance_releases_its_reservations', () => {
    const relPatch = extractBlock('DO $patch_release_trigger$', '$patch_release_trigger$;');
    expect(relPatch).toContain(
      "pg_get_functiondef('public.fn_lightning_instance_releases_its_reservations()'::regprocedure)"
    );
    expect(relPatch).toContain(
      'PERFORM smarter_private.lightning_pending_addons_finish(NEW.cluster_id, v_players, NEW.hand_id);'
    );
    expect(relPatch).toContain('security metadata changed');
  });

  it('is a single bounded ordinary transaction with zero band-aids, passing probe and cost guards', async () => {
    const code = stripComments(sql);
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).toContain("SET LOCAL lock_timeout = '1s';");
    expect(sql).toContain("SET LOCAL statement_timeout = '8s';");
    expect(sql).not.toMatch(/@install-window/);
    expect(sql.match(/^-- @live-proof: \(SELECT /gm)).toHaveLength(1);
    expect(code).not.toMatch(/cron\.schedule/i);

    const probes = await import(
      /* @vite-ignore */ pathToFileURL(resolve(ROOT, 'scripts/ci/migration-function-probes.mjs'))
        .href
    );
    expect(probes.missingProbes(MIGRATION, sql)).toEqual([]);

    const cost = await import(
      /* @vite-ignore */ pathToFileURL(resolve(ROOT, 'scripts/ci/migration-cost-shape.mjs')).href
    );
    expect(cost.migrationCostRisks(MIGRATION, sql)).toEqual([]);
  });

  it('no later migration strips any of the six pending-addon live-hand protections', () => {
    const later = readdirSync(MIG_DIR).filter((f) => /^\d{14}_.*\.sql$/.test(f) && f > MIGRATION);
    for (const file of later) {
      const source = stripComments(readFileSync(resolve(MIG_DIR, file), 'utf8'));
      if (
        /CREATE OR REPLACE FUNCTION smarter_private\.lightning_top_up_pending\s*\(/i.test(source)
      ) {
        expect(
          source,
          `${file} dropped table_pending_addons from lightning_top_up_pending`
        ).toContain('table_pending_addons');
      }
      if (
        /CREATE OR REPLACE FUNCTION public\.fn_horse_fund_from_treasury_before_maintenance_gate\s*\(/i.test(
          source
        )
      ) {
        expect(
          source,
          `${file} dropped pending_addon_in_flight from fn_horse_fund_from_treasury_before_maintenance_gate`
        ).toContain('pending_addon_in_flight');
      }
      if (/CREATE OR REPLACE FUNCTION public\.fn_ca_commit_hand_settlement\s*\(/i.test(source)) {
        expect(
          source,
          `${file} dropped lightning_addon_blocked_by_other_live_hand from fn_ca_commit_hand_settlement`
        ).toContain('lightning_addon_blocked_by_other_live_hand');
      }
      if (
        /CREATE OR REPLACE FUNCTION public\.fn_ca_resolve_unbound_pending_addons\s*\(/i.test(source)
      ) {
        expect(
          source,
          `${file} dropped lightning_addon_blocked_by_other_live_hand from fn_ca_resolve_unbound_pending_addons`
        ).toContain('lightning_addon_blocked_by_other_live_hand');
      }
      if (
        /CREATE OR REPLACE FUNCTION public\.fn_lightning_instance_releases_its_reservations\s*\(/i.test(
          source
        )
      ) {
        expect(
          source,
          `${file} dropped lightning_pending_addons_finish from fn_lightning_instance_releases_its_reservations`
        ).toContain('lightning_pending_addons_finish');
      }
    }
  });
});
