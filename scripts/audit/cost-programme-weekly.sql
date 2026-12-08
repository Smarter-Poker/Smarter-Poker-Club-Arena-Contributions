-- COST PROGRAMME, WEEK-OVER-WEEK COMPARISON (read-only, 2026-12-07).
--
-- One row per America/Chicago day for the last 14 complete days, so the effect
-- of the cost programme on real players is judged against ordinary November
-- weeks rather than against Thanksgiving week alone.
--
-- Run it with any read-only door (psql, or one Supabase execute_sql call). It
-- writes nothing and takes no lock beyond ordinary reads.
--
-- Where each number comes from, and why:
--   * Total, cash and tournament hands come from the stored daily snapshot
--     (public.sp_daily_metrics), NOT from hand_history: hands no person was
--     dealt into are pruned after 8 days, so hand_history cannot answer for
--     the older week. The snapshot was written the night after each day.
--   * Everything about people is read from hands a person was dealt into
--     (kept for ever; partial index idx_hand_history_human_created), bounded
--     to the 14 days.
--   * "table_hours_all_cash" counts a cash table for every 5 minutes in which
--     it dealt a hand; it is blank for days older than the 8-day retention.
--   * A person is a profile that is not a horse. Horses are counted in every
--     total; this file only separates "a person was there" from "nobody was",
--     which is the question the cost programme asks.
--
-- Every hand_history read is bounded by created_at; tournaments by start_time.
--
-- COST (measured on production 2026-12-07, EXPLAIN ANALYZE, read-only): every
-- part runs in about 1-2 s except all_table_time, which reads 7 days of every
-- hand (cash and tournament: the only index on the way is created_at) to keep
-- the cash ones: about 690,000 rows, 683,000 buffers of which about 90,000
-- (700 MB) from disk, 55 s on one backend. That is about one fifth more disk
-- reads than the database's own rate (7,700 blocks/s measured the same hour)
-- for one minute: fine for a manual weekly run, not for a dashboard or a cron.
-- Under EXPLAIN ANALYZE the whole statement passed 120 s once, so the budget
-- is 300 s. Drop all_table_time (and its column) if you need it fast.
SET statement_timeout = '300s';
WITH days AS (
  SELECT d::date AS day,
         (d::timestamp AT TIME ZONE 'America/Chicago') AS t0,
         ((d + interval '1 day')::timestamp AT TIME ZONE 'America/Chicago') AS t1
    FROM generate_series(
           ((now() AT TIME ZONE 'America/Chicago')::date - 14)::timestamp,
           ((now() AT TIME ZONE 'America/Chicago')::date - 1)::timestamp,
           interval '1 day') g(d)
),
snap AS (
  SELECT m.day,
         (m.metrics #>> '{play,hands}')::bigint            AS hands,
         (m.metrics #>> '{play,hands_cash}')::bigint       AS hands_cash,
         (m.metrics #>> '{play,hands_tournament}')::bigint AS hands_tournament,
         (m.metrics #>> '{play,hands_with_human}')::bigint AS hands_with_person,
         (m.metrics #>> '{capacity,db_size_gb}')::numeric  AS db_size_gb
    FROM public.sp_daily_metrics m JOIN days d ON d.day = m.day
),
human_hands AS MATERIALIZED (
  SELECT (h.created_at AT TIME ZONE 'America/Chicago')::date AS day,
         h.id, h.table_id, h.tournament_id, h.created_at, h.players
    FROM public.hand_history h
   WHERE h.has_human
     AND h.created_at >= (((now() AT TIME ZONE 'America/Chicago')::date - 14)::timestamp AT TIME ZONE 'America/Chicago')
     AND h.created_at <  (((now() AT TIME ZONE 'America/Chicago')::date)::timestamp AT TIME ZONE 'America/Chicago')
),
human_seats AS (
  SELECT hh.day, hh.tournament_id IS NULL AS is_cash, hh.id AS hand_id,
         (p.x ->> 'userId') AS user_id
    FROM human_hands hh
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(hh.players) = 'array' THEN hh.players ELSE '[]'::jsonb END) p(x)
    JOIN public.profiles pr
      ON pr.id = CASE WHEN (p.x ->> 'userId') ~ '^[0-9a-fA-F-]{36}$' THEN (p.x ->> 'userId')::uuid END
   WHERE NOT COALESCE(pr.is_horse, false)
),
people AS (
  SELECT day,
         count(DISTINCT hand_id) FILTER (WHERE is_cash)      AS cash_hands_with_person,
         count(DISTINCT hand_id) FILTER (WHERE NOT is_cash)  AS tournament_hands_with_person,
         count(DISTINCT user_id) FILTER (WHERE is_cash)      AS people_played_cash,
         count(DISTINCT user_id) FILTER (WHERE NOT is_cash)  AS people_played_tournaments,
         count(DISTINCT user_id)                             AS people_played
    FROM human_seats GROUP BY day
),
human_table_time AS (
  SELECT day,
         round(count(DISTINCT (table_id, floor(extract(epoch FROM created_at) / 300))) / 12.0, 1)
           AS table_hours_cash_with_person
    FROM human_hands WHERE tournament_id IS NULL GROUP BY day
),
all_table_time AS (
  SELECT (h.created_at AT TIME ZONE 'America/Chicago')::date AS day,
         round(count(DISTINCT (h.table_id, floor(extract(epoch FROM h.created_at) / 300))) / 12.0, 1)
           AS table_hours_all_cash
    FROM public.hand_history h
   WHERE h.tournament_id IS NULL
     AND h.created_at >= (((now() AT TIME ZONE 'America/Chicago')::date - 7)::timestamp AT TIME ZONE 'America/Chicago')
     AND h.created_at <  (((now() AT TIME ZONE 'America/Chicago')::date)::timestamp AT TIME ZONE 'America/Chicago')
   GROUP BY 1
),
tour AS (
  SELECT d.day,
         count(*) FILTER (WHERE t.satellite_target_id IS NOT NULL)                              AS satellites_scheduled,
         count(*) FILTER (WHERE t.satellite_target_id IS NOT NULL AND t.status = 'CANCELLED')   AS satellites_cancelled,
         count(*) FILTER (WHERE t.satellite_target_id IS NOT NULL AND t.status <> 'CANCELLED')  AS satellites_run
    FROM days d JOIN public.tournaments t ON t.start_time >= d.t0 AND t.start_time < d.t1
   GROUP BY d.day
),
entries AS (
  SELECT d.day, count(*) AS person_tournament_entries, count(DISTINCT tp.user_id) AS people_entered_tournaments
    FROM days d
    JOIN public.tournaments t ON t.start_time >= d.t0 AND t.start_time < d.t1
    JOIN public.tournament_players tp ON tp.tournament_id = t.id
    JOIN public.profiles pr ON pr.id = tp.user_id
   WHERE NOT COALESCE(pr.is_horse, false)
   GROUP BY d.day
)
SELECT d.day,
       to_char(d.day, 'Dy') AS weekday,
       s.hands                                   AS total_hands,
       s.hands_cash                              AS cash_hands,
       s.hands_tournament                        AS tournament_hands,
       s.hands_with_person                       AS hands_with_a_person,
       s.hands - s.hands_with_person             AS hands_with_no_person,
       COALESCE(p.people_played, 0)              AS people_who_played,
       COALESCE(p.people_played_cash, 0)         AS people_who_played_cash,
       COALESCE(p.people_played_tournaments, 0)  AS people_who_played_tournaments,
       COALESCE(p.cash_hands_with_person, 0)     AS cash_hands_with_a_person,
       CASE WHEN COALESCE(p.people_played_cash, 0) > 0
            THEN round(p.cash_hands_with_person::numeric / p.people_played_cash, 1) END
                                                 AS cash_hands_per_cash_person,
       COALESCE(p.tournament_hands_with_person, 0) AS tournament_hands_with_a_person,
       COALESCE(e.person_tournament_entries, 0)  AS tournament_entries_by_people,
       COALESCE(e.people_entered_tournaments, 0) AS people_who_entered_tournaments,
       COALESCE(t.satellites_run, 0)             AS satellites_run,
       COALESCE(t.satellites_cancelled, 0)       AS satellites_cancelled,
       COALESCE(ht.table_hours_cash_with_person, 0) AS cash_table_hours_with_a_person,
       at.table_hours_all_cash                   AS cash_table_hours_all,
       s.db_size_gb                              AS database_gb
  FROM days d
  LEFT JOIN snap s ON s.day = d.day
  LEFT JOIN people p ON p.day = d.day
  LEFT JOIN human_table_time ht ON ht.day = d.day
  LEFT JOIN all_table_time at ON at.day = d.day
  LEFT JOIN tour t ON t.day = d.day
  LEFT JOIN entries e ON e.day = d.day
 ORDER BY d.day;
