-- COST PROGRAMME WATCHES ON THE 2026-12-07 CHANGES (read-only, 2026-12-07).
--
-- Sibling of cost-programme-weekly.sql. Four separate statements, each safe to
-- run alone through any read-only door (psql, or one Supabase execute_sql call
-- per statement). Nothing here writes, locks beyond ordinary reads, or calls a
-- function that writes. Every hand_history read is bounded by created_at.
--
-- What each watch answers, and why it exists:
--
--  A. PLO6 0.10/0.25 Classic (Midway Union) lost its horse-only table outside
--     04:00-08:59 Chicago when the cash caps fell (20261207045821, 04:27
--     Chicago). Did people stop playing it? Hands a person was dealt into and
--     the people who played, per Chicago day, last 30 days. Hands a person was
--     in are kept for ever, so the older days are complete; the all-hands
--     column only covers the 8-day horse-only retention and is blank before it.
--     The game is found by what it is (union game, variant plo6, 0.10/0.25,
--     template classic), not by id.
--
--  B. The ruled Classic 1/2 NLH and 1/2 PLO4 games hold a horse-only slot even
--     when tables with people fill the cap (20261207060332). How often, and for
--     how long, did the horse-only cash floor run above its hourly cap? Rebuilt
--     from hand_history in 5-minute buckets: a horse-only table is one that
--     dealt in the bucket and neither had a person in the table's actual
--     30-60 minute departure dwell (fn_cash_human_departure_dwell(table_id))
--     nor shared a Lightning cluster with any human or human-dwell table
--     (matching fn_cash_hourly_table_census). The cap is
--     fn_cash_hourly_table_range at the bucket's midpoint (STABLE, read-only).
--     This is a reconstruction from hands, not the live census: a table that
--     held seats without dealing is not counted, and a table handed over inside
--     one bucket is counted twice.
--
--  C. (not SQL) The alert rules that read cash volume or table counts are in
--     infra/monitoring/alert-rules.yml. HorseFleetThroughputRelativeDrop only
--     compares days with the SAME cash admission policy fingerprint
--     (fn_lightning_admission_policy hashes fn_cash_hourly_table_range and
--     fn_cash_hourly_table_admissions among others), so a deliberate cap change
--     starts a new cohort: HorseFleetThroughputBaselineWarming (warning) shows
--     for about three days, and the relative-drop page cannot fire against the
--     pre-change days. Statement C below is the same-hour cash ratio the rule
--     would have seen without that protection, for the record.
--
--  D. Are real players playing less? Hands per cash player and tournament
--     entries by people per Chicago day, the last 14 days against the ordinary
--     November weeks (2026-11-02 .. 2026-11-25; Thanksgiving 2026-11-26 .. 29
--     excluded and labelled).
--
-- A person is a profile that is not a horse. Horses are counted in every total;
-- these watches only separate "a person was there" from "nobody was".

-- ── A. PLO6 0.10/0.25 Classic: play by people, last 30 days ─────────────────
SET statement_timeout = '100s';
WITH game AS MATERIALIZED (
  SELECT g.id FROM public.cash_games g
   WHERE g.variant = 'plo6' AND g.sb = 0.10 AND g.bb = 0.25
     AND g.template_name = 'classic' AND g.union_id IS NOT NULL
),
tb AS MATERIALIZED (SELECT t.id FROM public.tables t JOIN game ON game.id = t.cluster_id),
d AS (
  SELECT g::date AS day
    FROM generate_series(((now() AT TIME ZONE 'America/Chicago')::date - 30)::timestamp,
                         ((now() AT TIME ZONE 'America/Chicago')::date)::timestamp,
                         interval '1 day') g
),
hh AS (
  SELECT (h.created_at AT TIME ZONE 'America/Chicago')::date AS day, h.id, h.players
    FROM public.hand_history h JOIN tb ON tb.id = h.table_id
   WHERE h.has_human AND h.tournament_id IS NULL
     AND h.created_at >= (((now() AT TIME ZONE 'America/Chicago')::date - 30)::timestamp AT TIME ZONE 'America/Chicago')
),
ppl AS (
  SELECT hh.day, count(DISTINCT hh.id) AS hands,
         count(DISTINCT p.x ->> 'userId') FILTER (WHERE NOT COALESCE(pr.is_horse, false)) AS people
    FROM hh
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(hh.players) = 'array' THEN hh.players ELSE '[]'::jsonb END) p(x)
    LEFT JOIN public.profiles pr
      ON pr.id = CASE WHEN (p.x ->> 'userId') ~ '^[0-9a-fA-F-]{36}$' THEN (p.x ->> 'userId')::uuid END
   GROUP BY 1
),
allh AS (
  SELECT (h.created_at AT TIME ZONE 'America/Chicago')::date AS day, count(*) AS n
    FROM public.hand_history h JOIN tb ON tb.id = h.table_id
   WHERE h.tournament_id IS NULL AND h.created_at >= now() - interval '8 days'
   GROUP BY 1
)
SELECT d.day, to_char(d.day, 'Dy') AS weekday,
       COALESCE(ppl.hands, 0)  AS hands_with_a_person,
       COALESCE(ppl.people, 0) AS people_who_played,
       allh.n                  AS all_hands_within_retention
  FROM d LEFT JOIN ppl ON ppl.day = d.day LEFT JOIN allh ON allh.day = d.day
 ORDER BY d.day;

-- ── B. Horse-only cash tables above the hourly cap, 5-minute buckets ────────
-- Change the start below to widen the window (horse-only hands are kept 8 days).
-- COST: one scan of the window's cash and tournament hands through the
-- created_at index; it grows with the window (half a day answered well inside
-- its budget on 2026-12-07, not timed exactly).
SET statement_timeout = '100s';
WITH win AS (
  SELECT (timestamp '2026-12-07 06:00' AT TIME ZONE 'America/Chicago') AS t0
),
hh AS MATERIALIZED (
  SELECT h.table_id, h.created_at, h.has_human,
         to_timestamp(floor(extract(epoch FROM h.created_at) / 300) * 300) AS b
    FROM public.hand_history h, win
   WHERE h.tournament_id IS NULL AND h.created_at >= win.t0 - interval '65 minutes'
),
tb_meta AS MATERIALIZED (
  SELECT t.id AS table_id,
         t.cluster_id,
         (g.cluster_mode = 'lightning') AS is_lightning,
         public.fn_cash_human_departure_dwell(t.id) AS dwell
    FROM (SELECT DISTINCT table_id FROM hh) ids
    JOIN public.tables t ON t.id = ids.table_id
    LEFT JOIN public.cash_games g ON g.id = t.cluster_id
),
tb AS (
  SELECT h.b, h.table_id, m.cluster_id, m.is_lightning, m.dwell, bool_or(h.has_human) AS hum
    FROM hh h
    JOIN tb_meta m ON m.table_id = h.table_id
   GROUP BY 1, 2, 3, 4, 5
),
tb_protected AS (
  SELECT tb.b, tb.table_id, tb.cluster_id, tb.is_lightning, tb.hum,
         (tb.hum OR EXISTS (
           SELECT 1 FROM hh l
            WHERE l.has_human AND l.table_id = tb.table_id
              AND l.created_at > tb.b - tb.dwell
              AND l.created_at < tb.b + interval '5 minutes'
         )) AS direct_protected
    FROM tb
),
tb_effective AS (
  SELECT p.b, p.table_id, p.hum,
         (p.direct_protected OR (
           p.is_lightning
           AND p.cluster_id IS NOT NULL
           AND bool_or(p.direct_protected) OVER (PARTITION BY p.b, p.cluster_id)
         )) AS protected
    FROM tb_protected p
),
horse_only AS (
  SELECT b, table_id FROM tb_effective WHERE NOT protected
),
per_bucket AS (
  SELECT b.b,
         (SELECT count(*) FROM horse_only o WHERE o.b = b.b) AS horse_only_tables,
         (SELECT count(*) FROM tb t WHERE t.b = b.b AND t.hum) AS tables_with_a_person
    FROM (SELECT DISTINCT b FROM tb) b, win
   WHERE b.b >= win.t0
)
SELECT (date_trunc('hour', p.b) AT TIME ZONE 'America/Chicago') AS chicago_hour,
       max(r.table_cap)                                   AS cap,
       max(p.horse_only_tables)                           AS most_horse_only_tables,
       max(p.tables_with_a_person)                        AS most_tables_with_a_person,
       count(*) FILTER (WHERE p.horse_only_tables > r.table_cap)     AS buckets_above_cap,
       5 * count(*) FILTER (WHERE p.horse_only_tables > r.table_cap) AS minutes_above_cap,
       count(*)                                           AS buckets
  FROM per_bucket p
  CROSS JOIN LATERAL public.fn_cash_hourly_table_range(p.b + interval '150 seconds') r
 GROUP BY 1 ORDER BY 1;

-- ── C. Same-hour cash hands against the mean of the previous six days ───────
-- What HorseFleetThroughputRelativeDrop would compare if it ignored the policy
-- cohort. The rule only fires where the baseline is over 1,800 hands an hour.
-- COST: the heaviest statement here. It reads 7 days of every hand through the
-- created_at index (about 690,000 rows, about 700 MB from disk, about 55 s,
-- measured 2026-12-07). Run it by hand, never from a cron or a dashboard.
SET statement_timeout = '150s';
WITH h AS (
  SELECT date_trunc('hour', created_at) AS hr, count(*) AS n
    FROM public.hand_history
   WHERE tournament_id IS NULL AND created_at > now() - interval '7 days 2 hours'
   GROUP BY 1
)
SELECT (a.hr AT TIME ZONE 'America/Chicago') AS chicago_hour, a.n AS cash_hands,
       round(avg(b.n)) AS same_hour_mean_prev_days,
       round(a.n / NULLIF(avg(b.n), 0), 2) AS ratio,
       avg(b.n) > 1800 AS rule_would_be_armed,
       count(b.n) AS days_in_mean
  FROM h a
  LEFT JOIN h b ON b.hr IN (a.hr - interval '1 day', a.hr - interval '2 day', a.hr - interval '3 day',
                            a.hr - interval '4 day', a.hr - interval '5 day', a.hr - interval '6 day')
 WHERE a.hr > now() - interval '24 hours'
 GROUP BY a.hr, a.n ORDER BY a.hr;

-- ── D. People: cash hands per cash player, tournament entries, per day ──────
-- COST: hands a person was dealt into only (partial index); 14 days took 1.6 s
-- under EXPLAIN ANALYZE on 2026-12-07, this window is about 2.5 times longer.
SET statement_timeout = '120s';
WITH days AS (
  SELECT g::date AS day,
         (g AT TIME ZONE 'America/Chicago') AS t0,
         ((g + interval '1 day') AT TIME ZONE 'America/Chicago') AS t1
    FROM generate_series(timestamp '2026-11-02',
                         ((now() AT TIME ZONE 'America/Chicago')::date - 1)::timestamp,
                         interval '1 day') g
),
human_hands AS MATERIALIZED (
  SELECT (h.created_at AT TIME ZONE 'America/Chicago')::date AS day, h.id, h.players
    FROM public.hand_history h
   WHERE h.has_human AND h.tournament_id IS NULL
     AND h.created_at >= (timestamp '2026-11-02' AT TIME ZONE 'America/Chicago')
     AND h.created_at <  (((now() AT TIME ZONE 'America/Chicago')::date)::timestamp AT TIME ZONE 'America/Chicago')
),
cash AS (
  SELECT hh.day, count(DISTINCT hh.id) AS cash_hands_with_a_person,
         count(DISTINCT p.x ->> 'userId') AS cash_players
    FROM human_hands hh
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(hh.players) = 'array' THEN hh.players ELSE '[]'::jsonb END) p(x)
    JOIN public.profiles pr
      ON pr.id = CASE WHEN (p.x ->> 'userId') ~ '^[0-9a-fA-F-]{36}$' THEN (p.x ->> 'userId')::uuid END
   WHERE NOT COALESCE(pr.is_horse, false)
   GROUP BY 1
),
entries AS (
  SELECT d.day, count(*) AS entries_by_people, count(DISTINCT tp.user_id) AS people_entered
    FROM days d
    JOIN public.tournaments t ON t.start_time >= d.t0 AND t.start_time < d.t1
    JOIN public.tournament_players tp ON tp.tournament_id = t.id
    JOIN public.profiles pr ON pr.id = tp.user_id
   WHERE NOT COALESCE(pr.is_horse, false)
   GROUP BY 1
),
per_day AS (
  SELECT d.day,
         CASE WHEN d.day BETWEEN date '2026-11-26' AND date '2026-11-29' THEN 'thanksgiving (excluded)'
              WHEN d.day >= (now() AT TIME ZONE 'America/Chicago')::date - 14 THEN 'last 14 days'
              WHEN d.day <= date '2026-11-25' THEN 'normal November'
              ELSE 'between' END AS period,
         COALESCE(c.cash_hands_with_a_person, 0) AS cash_hands_with_a_person,
         COALESCE(c.cash_players, 0) AS cash_players,
         COALESCE(e.entries_by_people, 0) AS tournament_entries_by_people,
         COALESCE(e.people_entered, 0) AS people_entered_tournaments
    FROM days d LEFT JOIN cash c ON c.day = d.day LEFT JOIN entries e ON e.day = d.day
)
SELECT period, count(*) AS days,
       round(avg(cash_hands_with_a_person), 1) AS cash_hands_with_a_person_per_day,
       round(avg(cash_players), 1) AS cash_players_per_day,
       round(sum(cash_hands_with_a_person)::numeric / NULLIF(sum(cash_players), 0), 1) AS cash_hands_per_cash_player,
       round(avg(tournament_entries_by_people), 1) AS tournament_entries_by_people_per_day,
       round(avg(people_entered_tournaments), 1) AS people_entered_tournaments_per_day
  FROM per_day GROUP BY period ORDER BY min(day);
