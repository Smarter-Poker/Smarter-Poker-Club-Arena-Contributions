/**
 * LAW: A CONNECTED PLAYER FORCED OUT IS AN INCIDENT THE MOMENT IT HAPPENS
 * (Dan 2026-12-06)
 *
 * In a satellite on 2026-12-06 Coachtim68's phone was still connected and
 * trying to act when the timeout ladder sat him out; his KK was folded and
 * twelve more hands after it, and nobody knew until he complained. A 14-day
 * back-audit found 34 real players with evidence their app was active while
 * the server folded for them.
 *
 * Pinned here:
 *   1. The engine's forced sit-out handler signals a CONNECTED player's forced
 *      sit-out as failing, and every sit-back as resolving.
 *   2. The signal module reads no horse flag (CLAUDE.md 10.5) and schedules
 *      nothing (10.12, 10.85).
 *   3. The migration defines the signal function for service_role only, a
 *      client_health class for its alertnames, and no cron job.
 *   4. The record's Timeout Report RPC applies the roster access rule and is
 *      never granted to anon.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sliceEnclosingBlock } from './helpers/sourceWindow';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

const migrationName = readdirSync(join(ROOT, 'supabase/migrations')).find((f) =>
  f.endsWith('_member_timeout_report.sql')
);
const migration = migrationName ? read(`supabase/migrations/${migrationName}`) : '';
const engine = read('server/src/engine/ServerTableEngineBase.ts');
const signal = read('server/src/services/playerTimeoutSignal.ts');

describe('a connected player forced out is an incident', () => {
  it('the engine signals a connected forced sit-out and resolves on sit-back', () => {
    expect(engine).toMatch(/from '\.\.\/services\/playerTimeoutSignal\.js'/);
    const block = sliceEnclosingBlock(
      engine,
      "const sittingOut = event.type === 'PLAYER_SAT_OUT';"
    );
    expect(block).toMatch(/sittingOut && event\.reason === 'forced'/);
    expect(block).toMatch(/this\.disconnectEngine\.isConnected\(this\.tableId, event\.playerId\)/);
    expect(block).toMatch(/kind: 'forced_sit_out',\s*failing: true/);
    expect(block).toMatch(/kind: 'forced_sit_out',\s*failing: false/);
  });

  it('the engine signals a refused late tap the moment it is refused', () => {
    const turns = read('server/src/engine/ServerTableEngineTurns.ts');
    expect(turns).toMatch(/from '\.\.\/services\/playerTimeoutSignal\.js'/);
    const block = sliceEnclosingBlock(turns, 'protected noteLateActionFromSeat(');
    expect(block).toMatch(/kind: 'late_action_refused',\s*failing: true/);
    expect(block).toMatch(/lateByMs: late\.lateByMs/);
  });

  it('the signal module never reads horse identity and never schedules', () => {
    const code = signal.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/is_horse|isHorse/);
    expect(code).not.toMatch(/setInterval|setTimeout|cron/i);
    expect(code).toMatch(/'fn_ca_player_timeout_signal'/);
  });

  it('the migration is service-role only, classified and unscheduled', () => {
    expect(migrationName).toBeTruthy();
    expect(migration).toMatch(/CREATE OR REPLACE FUNCTION public\.fn_ca_player_timeout_signal\(/);
    expect(migration).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_ca_player_timeout_signal\([^)]*\)\s*FROM PUBLIC, anon, authenticated;/
    );
    expect(migration).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.fn_ca_player_timeout_signal\([^)]*\)\s*TO service_role;/
    );
    expect(migration).toMatch(/'player-timeout-watch', v\.alertname/);
    expect(migration).toMatch(/'ConnectedPlayerForcedOut'/);
    expect(migration).toMatch(/'PlayerLateActionRefused'/);
    expect(migration).toMatch(/'client_health'/);
    expect(migration).not.toMatch(/cron\.schedule/i);
  });

  it('the Timeout Report applies the roster access rule and is not open to anon', () => {
    expect(migration).toMatch(/public\.ca_club_roster_access\(p_club_id, p_user_id\)/);
    expect(migration).toMatch(/NOT IN \('staff', 'downline', 'service'\)/);
    expect(migration).toMatch(
      /REVOKE ALL ON FUNCTION public\.ca_club_member_timeouts\(uuid, uuid, integer\) FROM PUBLIC, anon;/
    );
  });
});
