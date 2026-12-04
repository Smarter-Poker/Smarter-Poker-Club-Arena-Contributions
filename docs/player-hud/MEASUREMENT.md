# The Smarter HUD: fairness measurement queries

Lane STUDY, 2026-12-03. These are the two measurements the owner was promised before and after the HUD is
turned on: does a HUD user win more, and does sitting with a HUD user make a player without one leave sooner
or come back less.

**Status of this file.** Documents only. Nothing here is a migration, nothing here has been run, and no
database was connected to while writing it. Each statement was checked for syntax with a PostgreSQL parser
(`pglast` 8.9, the parser PostgreSQL itself uses) and for column names against
`supabase/migrations/20260825410000_stats_rpc_reads_the_rollup.sql` (the `ca_hand_player_stat` definition),
the `vip_feature_usage_monthly` writers in `supabase/migrations/` and `scripts/ci/supabase-schema-manifest.json`.
They have never met real rows, so treat the first run as the test.

**How to run them.** Read-only `SELECT`s. Run them through a workflow with the workflow's own database
identity (CLAUDE.md 1.2.5), never with a copied key. Both scan a month of `ca_hand_player_stat`; query (b)
also joins that table to itself on `hand_id`, which has no index of its own (the primary key is
`(user_id, hand_id)`), so it is a large hash join. Run it off peak, one month at a time, with
`SET LOCAL statement_timeout = '120s'` in its own transaction, and never in a loop.

## What the data can and cannot say, before any number is read

1. **HUD use is known per player per calendar month, not per hand.** `vip_feature_usage_monthly` holds one
   row per `(user_id, feature, month)` with a count. So "used the HUD" below means "has a `player_hud` row
   with `usage_count > 0` for the UTC month the hand was played in". A hand a HUD user played with the HUD
   switched off still counts as a HUD hand. Both queries inherit this.
2. **The feature name `player_hud` has to be written by the engine.** Nothing writes it today. Until the
   engine lane meters HUD use under exactly that feature name, both queries return an empty HUD side. The
   month text is `YYYY-MM` in UTC, the same as the existing writers (`to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM')`).
3. **`ca_hand_player_stat` keeps roughly each player's most recent 1,000 hands** (its own table comment). A
   busy player's hands from early in a month may already be gone when the month ends. Run the queries at
   least weekly over the trailing seven days and keep the outputs, or the heaviest players (who are also the
   likeliest HUD users) are under-counted.
4. **Formats.** The table knows cash from tournament (`is_cash`, `tournament_id`) and nothing finer. Sit and
   gos, spins and satellites are all "tournament" here. Splitting them needs a join to the tournament record
   and is not attempted.
5. **Tournament BB/100 Hands is in tournament chips, not money.** It says how fast a stack grows per hand
   dealt. It is not a cash win rate and is not comparable with the cash row.
6. **Every player is counted the same way.** No row is left out because of what kind of player it belongs to
   (CLAUDE.md 10.5). The comparison is between players with a HUD usage row and players without one, and
   nothing else.
7. **This is observation, not an experiment.** Players choose to buy VIP and to open the HUD. Stronger and
   more active players are more likely to do both. A higher win rate among HUD users is expected even if the
   HUD did nothing at all. Query (a2) reduces that by comparing each player with themselves, but cannot
   remove it (a player who starts studying may also start using the HUD in the same month).

## (a) Win rate in BB/100 Hands, HUD users against everyone else, per format

Change the three values in `params` and nothing else.

```sql
WITH params AS (
  SELECT timestamptz '2026-12-01 00:00:00+00' AS from_ts,
         timestamptz '2027-01-01 00:00:00+00' AS to_ts,
         200                                  AS min_hands_per_player
),
hud_months AS (
  SELECT u.user_id, u.month
  FROM public.vip_feature_usage_monthly AS u
  WHERE u.feature = 'player_hud'
    AND u.usage_count > 0
),
hands AS (
  SELECT s.user_id,
         CASE WHEN s.is_cash THEN 'cash' ELSE 'tournament' END AS format,
         s.game_variant,
         s.profit / s.big_blind                                AS bb_won,
         (h.user_id IS NOT NULL)                               AS used_hud
  FROM public.ca_hand_player_stat AS s
  CROSS JOIN params AS p
  LEFT JOIN hud_months AS h
         ON h.user_id = s.user_id
        AND h.month = to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM')
  WHERE s.created_at >= p.from_ts
    AND s.created_at <  p.to_ts
    AND s.big_blind > 0
),
per_player AS (
  SELECT user_id, format, game_variant, used_hud,
         count(*)    AS hands,
         sum(bb_won) AS bb_won
  FROM hands
  GROUP BY user_id, format, game_variant, used_hud
)
SELECT pp.format,
       pp.game_variant,
       pp.used_hud,
       count(*)                                                     AS players,
       count(*) FILTER (WHERE pp.hands >= p.min_hands_per_player)   AS players_with_enough_hands,
       sum(pp.hands)                                                AS hands,
       round(100 * sum(pp.bb_won) / NULLIF(sum(pp.hands), 0), 2)    AS bb_per_100_hands_pooled,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY 100 * pp.bb_won / pp.hands)
              FILTER (WHERE pp.hands >= p.min_hands_per_player))::numeric, 2)
                                                                    AS bb_per_100_hands_median_player,
       round((stddev_samp(100 * pp.bb_won / pp.hands)
              FILTER (WHERE pp.hands >= p.min_hands_per_player))::numeric, 2)
                                                                    AS bb_per_100_hands_spread
FROM per_player AS pp
CROSS JOIN params AS p
GROUP BY pp.format, pp.game_variant, pp.used_hud, p.min_hands_per_player
ORDER BY pp.format, pp.game_variant, pp.used_hud;
```

**Reading it.** One row per format, game and HUD side. `bb_per_100_hands_pooled` is all big blinds won over
all hands, so it is dominated by whoever played most; `bb_per_100_hands_median_player` is the typical player
with at least `min_hands_per_player` hands and is the fairer headline. `bb_per_100_hands_spread` is how much
players differ; with a spread of 30 and 50 players a side, a gap of under about 12 is noise.

**It can show:** whether players with a HUD usage row won at a different rate from players without one, in
the same month, format and game.

**It cannot show:** that the HUD caused the difference (point 7); anything about a single hand (point 1);
sit and go, spin or satellite results on their own (point 4); a money result for tournaments (point 5). In a
closed game pooled BB/100 Hands across everyone is at or below zero after rake, so the non-HUD side reading
negative is not by itself evidence of harm.

## (a2) The same players, months with the HUD against months without

The stronger reading of (a). Only players who have at least one month on each side appear.

```sql
WITH params AS (
  SELECT timestamptz '2026-11-01 00:00:00+00' AS from_ts,
         timestamptz '2027-02-01 00:00:00+00' AS to_ts,
         300                                  AS min_hands_per_side
),
hud_months AS (
  SELECT u.user_id, u.month
  FROM public.vip_feature_usage_monthly AS u
  WHERE u.feature = 'player_hud'
    AND u.usage_count > 0
),
sides AS (
  SELECT s.user_id,
         CASE WHEN s.is_cash THEN 'cash' ELSE 'tournament' END AS format,
         (h.user_id IS NOT NULL)                               AS used_hud,
         count(*)                                              AS hands,
         sum(s.profit / s.big_blind)                           AS bb_won
  FROM public.ca_hand_player_stat AS s
  CROSS JOIN params AS p
  LEFT JOIN hud_months AS h
         ON h.user_id = s.user_id
        AND h.month = to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM')
  WHERE s.created_at >= p.from_ts
    AND s.created_at <  p.to_ts
    AND s.big_blind > 0
  GROUP BY s.user_id, 2, 3
),
paired AS (
  SELECT w.user_id, w.format,
         100 * w.bb_won / w.hands  AS with_hud,
         100 * wo.bb_won / wo.hands AS without_hud
  FROM sides AS w
  JOIN sides AS wo
    ON wo.user_id = w.user_id
   AND wo.format = w.format
   AND wo.used_hud = false
  CROSS JOIN params AS p
  WHERE w.used_hud = true
    AND w.hands  >= p.min_hands_per_side
    AND wo.hands >= p.min_hands_per_side
)
SELECT format,
       count(*)                                                    AS players,
       round(avg(with_hud)::numeric, 2)                            AS bb_per_100_hands_with_hud,
       round(avg(without_hud)::numeric, 2)                         AS bb_per_100_hands_without_hud,
       round(avg(with_hud - without_hud)::numeric, 2)              AS mean_change,
       round((stddev_samp(with_hud - without_hud) / sqrt(count(*)))::numeric, 2)
                                                                   AS standard_error_of_change,
       count(*) FILTER (WHERE with_hud > without_hud)              AS players_who_improved
FROM paired
GROUP BY format
ORDER BY format;
```

**It can show:** whether the same player did better in HUD months than in other months, and how sure the
change is (`mean_change` against about twice `standard_error_of_change`).

**It cannot show:** which came first if a player improved for another reason in the same month; anything for
players who have only ever played with the HUD or only without; and, because of the 1,000-hand retention
(point 3), a three-month window only works if the weekly outputs were kept.

## (b) Session length and return rate of non-VIP players, dealt in with a HUD user against not

There is no table id in `ca_hand_player_stat`, so "at a table where a HUD user sat" is measured as "dealt
into the same hand as a HUD user" (same `hand_id`). That is stricter and better: it is real exposure, hand by
hand. A session is a run of one player's hands in one format with no gap longer than 30 minutes. A session
is "with a HUD user" when at least one of its hands had one.

```sql
WITH params AS (
  SELECT timestamptz '2026-12-01 00:00:00+00' AS from_ts,
         timestamptz '2027-01-01 00:00:00+00' AS to_ts,
         interval '30 minutes'                AS session_gap,
         interval '7 days'                    AS return_window
),
hud_months AS (
  SELECT u.user_id, u.month
  FROM public.vip_feature_usage_monthly AS u
  WHERE u.feature = 'player_hud'
    AND u.usage_count > 0
),
window_hands AS (
  SELECT s.user_id, s.hand_id, s.created_at, s.is_cash,
         to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month
  FROM public.ca_hand_player_stat AS s
  CROSS JOIN params AS p
  WHERE s.created_at >= p.from_ts
    AND s.created_at <  p.to_ts + p.return_window
),
hud_hands AS (
  SELECT DISTINCT w.hand_id
  FROM window_hands AS w
  JOIN hud_months AS h ON h.user_id = w.user_id AND h.month = w.month
),
subjects AS (
  -- Players without VIP today who have never had a HUD usage row.
  SELECT pr.id AS user_id
  FROM public.profiles AS pr
  WHERE COALESCE(pr.is_vip, false) = false
    AND NOT EXISTS (SELECT 1 FROM hud_months AS h WHERE h.user_id = pr.id)
),
marked AS (
  SELECT w.user_id,
         CASE WHEN w.is_cash THEN 'cash' ELSE 'tournament' END AS format,
         w.created_at,
         (hh.hand_id IS NOT NULL) AS with_hud_user,
         CASE WHEN w.created_at - lag(w.created_at) OVER (
                     PARTITION BY w.user_id, w.is_cash ORDER BY w.created_at
                   ) <= p.session_gap
              THEN 0 ELSE 1 END AS starts_session
  FROM window_hands AS w
  JOIN subjects AS sub ON sub.user_id = w.user_id
  LEFT JOIN hud_hands AS hh ON hh.hand_id = w.hand_id
  CROSS JOIN params AS p
),
numbered AS (
  SELECT m.*,
         sum(m.starts_session) OVER (
           PARTITION BY m.user_id, m.format ORDER BY m.created_at
         ) AS session_no
  FROM marked AS m
),
sessions AS (
  SELECT user_id, format, session_no,
         min(created_at)                                     AS started_at,
         max(created_at)                                     AS ended_at,
         count(*)                                            AS hands,
         bool_or(with_hud_user)                              AS with_hud_user,
         avg(CASE WHEN with_hud_user THEN 1.0 ELSE 0.0 END)  AS share_of_hands_with_hud_user
  FROM numbered
  GROUP BY user_id, format, session_no
),
followed AS (
  SELECT s.*,
         lead(s.started_at) OVER (PARTITION BY s.user_id ORDER BY s.started_at) AS next_started_at
  FROM sessions AS s
)
SELECT f.format,
       f.with_hud_user,
       count(*)                                                              AS sessions,
       count(DISTINCT f.user_id)                                             AS players,
       round(avg(f.hands), 1)                                                AS hands_per_session,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY f.hands))::numeric, 1)
                                                                             AS median_hands_per_session,
       round((avg(extract(epoch FROM (f.ended_at - f.started_at))) / 60.0)::numeric, 1)
                                                                             AS minutes_per_session,
       round(100.0 * count(*) FILTER (
               WHERE f.next_started_at <= f.ended_at + p.return_window
             ) / NULLIF(count(*), 0), 1)                                     AS returned_within_window_pct,
       round(avg(f.share_of_hands_with_hud_user)::numeric, 3)                AS share_of_hands_with_hud_user
FROM followed AS f
CROSS JOIN params AS p
WHERE f.started_at < p.to_ts
GROUP BY f.format, f.with_hud_user
ORDER BY f.format, f.with_hud_user;
```

**Reading it.** Two rows per format: sessions of non-VIP players that included at least one hand with a HUD
user, and sessions that included none. Compare `median_hands_per_session`, `minutes_per_session` and
`returned_within_window_pct` across the two rows. The window is read seven days past `to_ts` so a session
on the last day still has its full week to return.

**It can show:** whether non-VIP players' sessions are shorter, or followed by a return less often, when a
HUD user was dealt in with them.

**It cannot show:**

- **Cause.** HUD users will cluster at particular stakes, hours and games. A difference between the rows may
  be those tables, not the HUD. Before trusting a gap, re-run with `game_variant` and a `big_blind` band
  added to the final `GROUP BY` (and to `marked`) and check the gap survives inside one stake.
- **A longer session is partly automatic.** The longer anyone plays, the likelier they meet a HUD user, so
  "with a HUD user" sessions are longer by construction. `share_of_hands_with_hud_user` is there for that
  reason; the return rate does not have this bias and is the better fairness signal.
- **Who was VIP at the time.** `profiles.is_vip` is today's status. A player who was VIP in the window and
  has lapsed since is counted as non-VIP; one who joined since is left out.
- **Whether the HUD was open in that hand** (point 1), or whether the non-VIP player knew.
- **Players who left for good before the window**, or hands already pruned by the 1,000-hand retention
  (point 3). Tournament "sessions" also end when a player is knocked out, which is not a choice to leave;
  read the cash rows first.

## What would make these measurements trustworthy

1. The engine meters HUD use as feature `player_hud` in `vip_feature_usage_monthly` (one increment per table
   session with the HUD on is enough). Without it there is no HUD side at all.
2. Run (a) and (b) for the month BEFORE the switch is turned on, so there is a baseline of what these gaps
   look like with no HUD in existence. A gap that was already there is not the HUD's.
3. Keep every output with its `params` and run date. The retention on `ca_hand_player_stat` means a month
   cannot be re-measured later.
4. If the owner wants a causal answer, the only honest design is a staged rollout: turn the HUD on for a
   random half of VIP holders first and compare (a) and (b) between the halves. That is a product decision,
   not something these queries can substitute for.
