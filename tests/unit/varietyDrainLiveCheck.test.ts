import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * THE DRAIN HAS A LIVE CHECK (2026-11-26). The first live read of the variety
 * drain after a seal found its churn in ten minutes, by hand. The same read is
 * scripts/sql/variety-drain-live-check.sql so every seal gets it from any
 * session. It must stay one read-only statement and keep the checks the
 * regression method names (docs/HORSE-DECISIONS-REGRESSION-METHOD.md, R11).
 */
const ROOT = resolve(__dirname, '..', '..');
const sql = readFileSync(resolve(ROOT, 'scripts/sql/variety-drain-live-check.sql'), 'utf8');
const body = sql
  .split('\n')
  .filter((line) => !line.trimStart().startsWith('--'))
  .join('\n');
const method = readFileSync(resolve(ROOT, 'docs/HORSE-DECISIONS-REGRESSION-METHOD.md'), 'utf8');

describe('the variety drain live check', () => {
  it('is one read-only statement', () => {
    expect(body).toMatch(/^\s*WITH\s/i);
    expect(body).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE|ALTER|CREATE|DROP|GRANT|REVOKE|COPY|CALL|DO)\b/i
    );
    const code = body.replace(/'[^']*'/g, "''");
    expect(code.trim().replace(/;\s*$/, '')).not.toContain(';');
  });

  it('never reads a dealt card', () => {
    expect(body).not.toMatch(/hole|hand_cards|dealt_cards|chips_in_cards/i);
  });

  it('keeps every check, each with a verdict', () => {
    for (const check of [
      'heartbeats',
      'released_tables',
      'no_person_released',
      'no_rejoin_while_named',
      'named_tables_closed',
      'fresh_releases_in_window',
      'tables_within_cap',
      'horse_error_log',
      'cap_every_cycle',
      'cap_wind_down',
      'owed_starts_made',
      'owed_waiting_now',
      'drain_why',
    ]) {
      expect(body).toContain(`'${check}'`);
    }
    expect(body).toContain('variety_drain_tables');
    expect(body).toContain('variety_drain_table');
  });

  it('review 2026-11-26: judges every naming, not one first-to-last block, and fails closed with no release', () => {
    /* every naming with a start owed is judged, each up to the join it may have covered */
    expect(body).toContain('n.owed > 0 AND n.beat_at <= s.joined_at');
    /* only Horses count as re-joins; a person sitting down is the person rule, not churn */
    expect(body).toMatch(/is_horse, false\) = true/);
    expect(body).toMatch(/is_horse, false\) = false/);
    /* a person who sat down inside the last fleet cycle is not yet the fleet's to see */
    expect(body).toContain("interval '35 seconds'");
    /* no shipped release, or no heartbeat since it, is a FAIL, never a PASS on zero rows */
    expect(body).toContain(
      "CASE WHEN (SELECT count(*) FROM rel) = 1 AND count(*) > 0 THEN 'PASS' ELSE 'FAIL' END"
    );
    expect(body).toContain(
      "CASE WHEN (SELECT count(*) FROM rel) = 1 AND count(*) = 0 THEN 'PASS' ELSE 'FAIL' END"
    );
    expect(body).not.toMatch(/first_named AND|BETWEEN n\.first_named/);
  });

  it('review follow-up 2026-11-27: a Horse seat counts as a re-join only while the table was still named', () => {
    /* The old form counted any Horse joining within 10 minutes after an owed
       naming, so it failed after a drain ended legitimately or on a break move
       (live 2026-11-28 01:02Z window: 16 by the old form, 0 by this one). */
    expect(body).not.toContain("s.joined_at - interval '10 minutes'");
    expect(body).not.toMatch(/interval '10 minutes'/);
    /* no beat between the naming and the join un-named the table */
    expect(body).toContain(
      'SELECT 1 FROM hb q\n           WHERE q.beat_at > n.beat_at AND q.beat_at <= s.joined_at\n             AND NOT q.named @> to_jsonb(s.table_id::text)'
    );
    /* the publication was not stale at the join (VARIETY_DRAIN_FRESH_MS) */
    expect(body).toContain(
      "s.joined_at < (SELECT max(q.beat_at) FROM hb q WHERE q.beat_at <= s.joined_at) + interval '65 seconds'"
    );
    /* 7 PM CST seal 2026-11-27: a join seated by the cycle that un-names the
       table is counted. The excuse "the first beat after the join must still
       name it" hid the drain un-naming and refilling tables every ~8 minutes
       for games that cannot start (the 11 joins it removed were those re-seats). */
    expect(body).not.toContain('WHERE q.beat_at > s.joined_at ORDER BY q.beat_at LIMIT 1');
    expect(body).not.toMatch(/q\.beat_at > s\.joined_at/);
  });

  it('review follow-up 2026-11-27: a wait that began before the window is timed from the first-owed time on the heartbeat', () => {
    expect(body).toContain("h.detail -> 'variety_owed_since'");
    expect(body).toContain('(hb.owed_since ->> g)::timestamptz END AS since');
    expect(body).toContain('(array_agg(w.since ORDER BY w.ts))[1] AS since');
    /* never earlier than the game's last dealt hand before this wait */
    expect(body).toContain(
      "THEN greatest(least(s, since), coalesce(after_deal, '-infinity'::timestamptz))"
    );
    expect(body).toContain(
      '(SELECT d.ts FROM deals d WHERE d.game = w.game AND d.k = w.k) AS after_deal'
    );
    /* 2026-11-28: the fleet keeps first-owed times in memory and restarts with
       the release, so a time after the release is the restarted fleet's first
       cycle (1 AM CST seal: nine owed games, one instant, 1:05:15 AM). Only a
       time at or before the release times the wait; any other wait that began
       before the window keeps the minimum label. */
    expect(body).toContain('CASE WHEN truncated AND since <= (SELECT at FROM rel)');
    expect(body).toContain(
      'truncated AND (since IS NULL OR since > (SELECT at FROM rel)) AS truncated'
    );
    expect(body).not.toContain('truncated AND since IS NULL AS truncated');
    expect(body).not.toContain('CASE WHEN truncated AND since IS NOT NULL');
  });

  it('2026-11-28: the cap rows fail on a table that entered over the cap, never on a room above a cap that fell', () => {
    /* The old rows failed every beat that read counted > cap. The hourly cap
       falls through the night, so they failed every night with no table
       opened (137 beats on the 10 PM and 1 AM CST seals of 2026-11-27/28).
       tests/unit/varietyDrainLiveCheckCap.pg.test.ts runs the statement on a
       real PostgreSQL and proves a Horse-side open over the cap still fails. */
    expect(body).not.toContain("(room ->> 'counted')::int > (room ->> 'cap')::int");
    expect(body).not.toContain(
      "CASE WHEN (SELECT counted FROM census) <= (SELECT table_cap FROM cap) THEN 'PASS' ELSE 'FAIL' END"
    );
    /* every beat that carries the room, with the old fleet's last reading as the first pair's earlier beat */
    expect(body).toContain("(h.detail -> 'cash_room' ->> 'counted')::int AS counted");
    expect(body).toContain("WHERE h.beat_at > rel.at - interval '30 minutes'");
    expect(body).toContain(
      'WHERE s.in_window AND s.p_at IS NOT NULL AND s.counted > s.p_counted AND s.counted > s.cap'
    );
    /* a table entered at or above the cap: above both readings' caps and every hourly cap between */
    expect(body).toContain('s.counted - greatest(s.p_counted, s.p_cap, s.cap,');
    expect(body).toContain(
      "FROM generate_series(s.p_at, s.beat_at, interval '1 hour') g\n             CROSS JOIN LATERAL public.fn_cash_hourly_table_range(g) c)) AS entered"
    );
    /* only a person explains one: a person-started table, or a person on a waiting list */
    expect(body).toContain(
      'JOIN public.cash_hourly_table_origins o ON o.table_id = hh.table_id AND o.human_started, rel'
    );
    expect(body).toContain('FROM public.cash_game_waitlist w');
    expect(body).toContain("WHEN count(*) FILTER (WHERE j.entered > j.explained) = 0 THEN 'PASS'");
    expect(body).toContain('OR EXISTS (SELECT 1 FROM judged j WHERE j.entered > j.explained) THEN');
    /* no beat carries the room: INFO, never a PASS on nothing */
    expect(body).toContain(
      "CASE WHEN (SELECT count(*) FROM room WHERE in_window AND NOT is_now) = 0 THEN 'INFO'"
    );
    /* the room now is the last reading of the same rule */
    expect(body).toContain(
      'SELECT clock_timestamp(), (SELECT table_cap FROM cap), (SELECT counted FROM census)::int, true, true'
    );
    expect(method).toContain('cap_wind_down');
  });

  it("2026-11-27: a wait ends at the game's first dealt hand, never at the game leaving the owed list", () => {
    /* Live on the 1 AM seal f2b854319ea9: one Lightning game left and re-entered
       the owed list 104 times while it was dealing. Ending a wait when a game
       left the list read that as 114 starts with a 2-minute median; the true
       median, ended by dealt hands, was 429 minutes. */
    expect(body).not.toContain('b.rn - row_number() OVER (PARTITION BY g ORDER BY b.rn) AS grp');
    /* the end of a wait is a cash hand of that game (any of its tables) */
    expect(body).toMatch(
      /FROM public\.hand_history hh JOIN public\.tables t ON t\.id = hh\.table_id/
    );
    expect(body).toContain('hh.tournament_id IS NULL');
    expect(body).toContain('t.cluster_id::text AS game');
    expect(body).toContain(
      '(SELECT d.ts FROM deals d WHERE d.game = w.game AND d.k = w.k + 1) AS started_at'
    );
    /* an owed beat just after a hand of that game is a game that is dealing */
    expect(body).toContain("d.ts < o.ts - interval '3 minutes'");
    /* both wait rows read the same waits; a still-waiting game is one on the last beat */
    expect(body).toContain('FROM waits WHERE started_at IS NOT NULL');
    expect(body).toContain(
      'FROM waits WHERE started_at IS NULL\n   AND last_beat >= (SELECT r.beat_at - CASE WHEN r.admitted_only'
    );
  });

  it('2026-11-27: a wait that began before the window says it is a minimum', () => {
    expect(body).toContain(
      "min(w.ts) <= (SELECT min(beat_at) FROM hb) + interval '60 seconds' AS truncated"
    );
    expect(body.match(/already owed at the release: their waits are minimums/g)?.length).toBe(2);
  });

  it('2026-11-27: says why the drain released what it did, over the beats with a start owed', () => {
    expect(body).toContain("h.detail ->> 'variety_drain_why' AS why");
    expect(body).toContain(
      "SELECT coalesce(why, 'not recorded') AS why, count(*) AS n FROM hb WHERE owed > 0 OR why = 'withheld' GROUP BY 1"
    );
  });

  it('review 2026-11-27: a withheld newest beat is not read as nothing waiting', () => {
    /* A withheld beat publishes no owed games. Judged on it, "owed now" was 0
       and owed_waiting_now said "0 waiting" while every game still waited. */
    expect(body).toContain(
      "(SELECT owed FROM hb WHERE why IS DISTINCT FROM 'withheld' ORDER BY beat_at DESC LIMIT 1)"
    );
    /* 2026-12-01: both reads come from one CTE, the newest beat that was not withheld. */
    expect(body).toContain(
      "SELECT beat_at, admitted_only FROM hb WHERE why IS DISTINCT FROM 'withheld' ORDER BY beat_at DESC LIMIT 1"
    );
    expect(body).toMatch(
      /FROM waits WHERE started_at IS NULL\s+AND last_beat >= \(SELECT r\.beat_at - /
    );
    expect(body).not.toContain('last_beat = (SELECT max(beat_at) FROM hb)');
  });

  it('2026-12-01: an admitted-only owed list is read over the last hour, a full list on the newest beat', () => {
    /* #12435: a game is on the owed list only on the cycles the cap admits its
       table. The newest beat is empty on most reads, so "0 waiting" was printed
       while about 20 games had been admitted and never dealt. */
    expect(body).toContain(
      "coalesce(h.detail -> 'owed_starts_admitted_only' = 'true'::jsonb, false) AS admitted_only"
    );
    expect(body).toContain(
      "CASE WHEN r.admitted_only THEN interval '60 minutes' ELSE interval '0' END"
    );
    expect(body).toContain('admitted a start in the last 60 minutes and not dealing');
  });

  it('2026-12-01: an admitted-only count carries the free slots of the room beside it', () => {
    /* 31 games read "admitted and not dealing" at 5:21 AM CST with 7 tables
       counted against a cap of 8: one free slot, not 31 missing tables. */
    expect(body).toContain(
      "'; room now: ' || greatest((SELECT table_cap FROM cap) - (SELECT counted FROM census), 0) ||"
    );
    expect(body).toContain("' free slot(s) ('");
  });

  it('is the R11 read the regression method names', () => {
    expect(method).toContain('scripts/sql/variety-drain-live-check.sql');
  });
});
