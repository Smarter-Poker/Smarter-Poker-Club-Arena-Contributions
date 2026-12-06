# The Smarter HUD: fairness measurement queries

Lane STUDY, 2026-12-03. These are the two measurements the owner was promised before and after the HUD is
turned on: does a HUD user win more, and does sitting with a HUD user make a player without one leave sooner
or come back less.

**Status of this file.** Updated 2026-12-05 (lane 3): the fairness baseline below WAS run, once, read-only, and
the HUD conversion funnel has its own section. The original 2026-12-03 note follows. Documents only. Nothing here is a migration, nothing here has been run, and no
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
2. **The feature name `player_hud` is written by the engine** (server/src/services/playerHud/PlayerHudUsageMeter.ts,
   batched through `fn_player_hud_usage_add`, since 2026-12-03). On 2026-12-05 it held no row at all: the HUD is
   served to the beta list only, so the HUD side of every query below is empty until access widens. The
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

## Baseline (run once, 2026-12-05, before the rollout widens)

Lane 3 (growth and fairness), Saturday 2026-12-05 about 23:45 UTC. Run once through the Supabase MCP
`execute_sql` (project kuklfnapbkmacvwxktbh), read-only, with `SET LOCAL statement_timeout = '30s'`, after an
`EXPLAIN` of the same statement. Aggregate numbers only; no player identity was read out or recorded.

**Why query (a) was rewritten for this run.** `ca_hand_player_stat` held about 2.09 million rows (1.29 GB) and
has no index that leads with `created_at`; its indexes are the primary key `(user_id, hand_id)`,
`(hand_id)`, `(user_id, created_at DESC)` and `(user_id, is_cash, created_at DESC, hand_id)`. Query (a) as written
above filters on `created_at` alone, so on this table it is a sequential scan of the whole relation, and about
half the rows are from the trailing seven days (the column histogram). The baseline query therefore:

1. finds each player with a loose index scan of the primary key (one index probe per player, about 1,171);
2. reads that player's hands through `(user_id, is_cash, created_at DESC, hand_id)` for the window, cash and
   tournament separately, **capped at the most recent 200 hands per player and format**, so the whole run is
   bounded at 1,171 x 2 x 200 index reads whatever the table holds. `EXPLAIN` showed index scans only (no
   sequential scan, no hash join);
3. labels each player once: `hud_user` if `vip_feature_usage_monthly` has a `player_hud` row with a count in
   the window's months, else `horse` or `human_without_hud` from `profiles.is_horse`. The Horse split is the
   fairness question the owner asked (does a HUD user beat Horses more than other players do); the label is
   used here as data only, in an internal measurement, and every player is counted by the same formula;
4. suppresses any cohort figure with fewer than 5 players (it prints NULL), so a cohort of one, such as the
   single beta account, can never become one person's win rate in this file.

The cap makes this a "recent form" measure: a heavy player contributes at most his last 200 hands per format
in the window, which weights players more evenly than the pooled figure of query (a). Keep the cap the same
when the run is repeated, or the numbers are not comparable.

**Window:** 2026-11-28 00:00 UTC to 2026-12-05 00:00 UTC (7 days). Formats are cash versus tournament
(every non-cash format), as in query (a).

```sql
SET LOCAL statement_timeout = '30s';
WITH RECURSIVE params AS (
  SELECT timestamptz '2026-11-28 00:00:00+00' AS from_ts,
         timestamptz '2026-12-05 00:00:00+00' AS to_ts,
         200 AS cap, 50 AS min_hands, 5 AS min_players
), players AS (
  (SELECT s.user_id FROM public.ca_hand_player_stat s ORDER BY s.user_id LIMIT 1)
  UNION ALL
  SELECT (SELECT s.user_id FROM public.ca_hand_player_stat s WHERE s.user_id > p.user_id ORDER BY s.user_id LIMIT 1)
  FROM players p WHERE p.user_id IS NOT NULL
), hud_users AS (
  SELECT DISTINCT u.user_id FROM public.vip_feature_usage_monthly u CROSS JOIN params pa
  WHERE u.feature = 'player_hud' AND u.usage_count > 0
    AND u.month BETWEEN to_char(pa.from_ts AT TIME ZONE 'UTC','YYYY-MM') AND to_char(pa.to_ts AT TIME ZONE 'UTC','YYYY-MM')
), per_player AS (
  SELECT pl.user_id, m.is_cash, x.hands, x.bb_won
  FROM players pl
  CROSS JOIN (VALUES (true), (false)) AS m(is_cash)
  CROSS JOIN params pa
  CROSS JOIN LATERAL (
    SELECT count(*) AS hands, sum(z.profit / z.big_blind) AS bb_won
    FROM (SELECT s.profit, s.big_blind FROM public.ca_hand_player_stat s
          WHERE s.user_id = pl.user_id AND s.is_cash = m.is_cash
            AND s.created_at >= pa.from_ts AND s.created_at < pa.to_ts
          ORDER BY s.created_at DESC LIMIT pa.cap) z
    WHERE z.big_blind > 0
  ) x
  WHERE pl.user_id IS NOT NULL AND x.hands > 0
), cohorts AS (
  SELECT pp.*, CASE WHEN h.user_id IS NOT NULL THEN 'hud_user'
                    WHEN COALESCE(pr.is_horse,false) THEN 'horse'
                    ELSE 'human_without_hud' END AS cohort
  FROM per_player pp
  LEFT JOIN hud_users h ON h.user_id = pp.user_id
  LEFT JOIN public.profiles pr ON pr.id = pp.user_id
)
SELECT CASE WHEN c.is_cash THEN 'cash' ELSE 'tournament' END AS format, c.cohort,
       count(*) AS players,
       count(*) FILTER (WHERE c.hands >= pa.min_hands) AS players_with_enough_hands,
       sum(c.hands) AS hands,
       CASE WHEN count(*) >= pa.min_players THEN round(100 * sum(c.bb_won) / NULLIF(sum(c.hands),0), 2) END AS bb_per_100_pooled,
       CASE WHEN count(*) FILTER (WHERE c.hands >= pa.min_hands) >= pa.min_players THEN
         round((percentile_cont(0.5) WITHIN GROUP (ORDER BY 100 * c.bb_won / c.hands) FILTER (WHERE c.hands >= pa.min_hands))::numeric, 2) END AS bb_per_100_median_player,
       CASE WHEN count(*) FILTER (WHERE c.hands >= pa.min_hands) >= pa.min_players THEN
         round((stddev_samp(100 * c.bb_won / c.hands) FILTER (WHERE c.hands >= pa.min_hands))::numeric, 2) END AS bb_per_100_spread
FROM cohorts c CROSS JOIN params pa
GROUP BY 1, 2, pa.min_hands, pa.min_players
ORDER BY 1, 2;
```

**Result (2026-12-05, window 2026-11-28 to 2026-12-05 UTC, at most 200 hands per player and format):**

| format     | cohort            | players | with 50+ hands |   hands | BB/100 pooled | BB/100 median player | spread |
| ---------- | ----------------- | ------: | -------------: | ------: | ------------: | -------------------: | -----: |
| cash       | horse             |     283 |            219 |  33,490 |        -39.95 |               -42.25 | 261.80 |
| cash       | human_without_hud |      41 |             18 |   3,058 |       -215.83 |              -121.73 | 300.65 |
| tournament | horse             |     961 |            948 | 182,795 |         -7.60 |                -6.80 |  37.37 |
| tournament | human_without_hud |      29 |             20 |   2,913 |        -16.64 |               -17.81 |  48.54 |

There is no `hud_user` row: `vip_feature_usage_monthly` held no `player_hud` row at all on the day of the
run, so this is a true before-the-HUD baseline. Every cohort loses in aggregate, as a raked game must.

**Reading it.** The human cash sample is small (18 players with 50 or more hands) and its spread is about 300
BB/100, so the human cash figures are noise at this size: the standard error of the human median is in the
order of 300 / sqrt(18), about 70 BB/100. Tournament BB/100 is in tournament chips (point 5). What this
baseline fixes is the before-picture: when HUD users exist, the question is whether the `horse` and
`human_without_hud` rows move, and whether a `hud_user` row sits apart from `human_without_hud` by more than
the noise, at the same cap and window length.

**Re-running it.** Change only `from_ts` and `to_ts` (keep seven days, the cap of 200, the 50-hand floor and
the 5-player suppression). Run it once, never in a loop, with the statement timeout above. Record each run
with its date and window under this heading.

## The HUD conversion funnel (lane 3, 2026-12-05)

**What is recorded.** The table client writes one row per step to `public.player_hud_funnel_events`
(migration `20261205234135_player_hud_funnel_events.sql`; client `src/services/playerHud/hudFunnel.ts`, fed by
`src/components/hud/PlayerHudContext.tsx`):

| event                | when                                                                    | rows per account               |
| -------------------- | ----------------------------------------------------------------------- | ------------------------------ |
| `trial_started`      | first table packet the engine answered with access `trial`              | one                            |
| `first_sheet_opened` | first player sheet opened (trial or VIP)                                | one                            |
| `trial_completed`    | access `trial` with 0 hands left, or `trial` then `locked` at one table | one                            |
| `vip_access_seen`    | first table packet answered with access `vip`                           | one                            |
| `vip_sheet_open`     | a VIP opened a player sheet                                             | at most one per table and hand |

Deduplication is the table's own unique key `(user_id, dedupe_key)`, so one "trial started" per account
across every device and retry. Insert-own-only row level security; no player can read the table. Nothing
updates, deletes, sweeps or repairs it, and no cron reads it.

**What is derived, not recorded.** "VIP purchased after trial": the client never sees a purchase, so the
summary takes the account's earliest of a `vip_subscriptions` row, a completed and unreversed
`vip_lifetime_purchases` row, or a `vip_access_seen` row, and counts it when it is later than the account's
`trial_started`. (The `vip_access_seen` leg also catches a gifted or staff-granted membership; read the
purchase tables alone if that matters.) "Trial completed" is also taken from the engine's own trial meter
(`player_hud_trial_hands` summed across months reaching 100), because a player can spend his last trial hand
at a table and leave before the client sees the next packet.

**The summary (read-only, small: the events table is a few rows per account).** Change the window only.
Checked against production on 2026-12-05 with the events table stood in by an empty set (it is installed by
the merge): it runs and answers zeros.

```sql
WITH params AS (
  SELECT timestamptz '2026-12-01 00:00:00+00' AS from_ts,
         timestamptz '2027-01-01 00:00:00+00' AS to_ts
),
steps AS (
  SELECT e.user_id, e.event, min(e.occurred_at) AS first_at, count(*) AS times
  FROM public.player_hud_funnel_events AS e
  CROSS JOIN params AS p
  WHERE e.occurred_at >= p.from_ts AND e.occurred_at < p.to_ts
  GROUP BY e.user_id, e.event
),
trial AS (
  SELECT user_id, first_at AS started_at FROM steps WHERE event = 'trial_started'
),
trial_hands AS (
  SELECT u.user_id, sum(u.usage_count) AS hands
  FROM public.vip_feature_usage_monthly AS u
  WHERE u.feature = 'player_hud_trial_hands'
  GROUP BY u.user_id
),
became_vip AS (
  SELECT x.user_id, min(x.at) AS at
  FROM (
    SELECT s.user_id, s.created_at AS at FROM public.vip_subscriptions AS s
    UNION ALL
    SELECT l.user_id, l.completed_at FROM public.vip_lifetime_purchases AS l
     WHERE l.completed_at IS NOT NULL AND l.reversed_at IS NULL
    UNION ALL
    SELECT st.user_id, st.first_at FROM steps AS st WHERE st.event = 'vip_access_seen'
  ) AS x
  GROUP BY x.user_id
)
SELECT
  count(*)                                                              AS trials_started,
  count(*) FILTER (WHERE EXISTS (SELECT 1 FROM steps s WHERE s.user_id = t.user_id
                                   AND s.event = 'first_sheet_opened')) AS opened_a_sheet,
  count(*) FILTER (WHERE EXISTS (SELECT 1 FROM steps s WHERE s.user_id = t.user_id
                                   AND s.event = 'trial_completed')
                      OR COALESCE(th.hands, 0) >= 100)                  AS trials_completed,
  count(*) FILTER (WHERE bv.at > t.started_at)                          AS vip_after_trial,
  round(100.0 * count(*) FILTER (WHERE bv.at > t.started_at)
        / NULLIF(count(*), 0), 1)                                       AS trial_to_vip_pct,
  (SELECT count(DISTINCT user_id) FROM steps WHERE event = 'vip_sheet_open') AS vips_who_opened_sheets,
  (SELECT COALESCE(sum(times), 0) FROM steps WHERE event = 'vip_sheet_open') AS vip_sheet_opens
FROM trial AS t
LEFT JOIN trial_hands AS th ON th.user_id = t.user_id
LEFT JOIN became_vip AS bv ON bv.user_id = t.user_id;
```

**It can show:** how many accounts started the trial in the window, how many opened a sheet, finished the 100
hands, and became VIP afterwards, and how much VIPs use the sheet. **It cannot show:** that the HUD caused a
purchase (a player who buys VIP may have bought it anyway), or anything from before 2026-12-05, when
recording began.
