-- People-only Hold'em cash frequencies for the grading harness's people opponent
-- (server/src/benchmark/PeopleHoldemFrequencies.v1.ts). READ-ONLY, aggregates only. Version 1 was measured with exactly
-- this statement on 2026-12-01. To re-measure: change the two window bounds, run it, and write a new version file.
with h as materialized (
  select id, actions, jsonb_array_length(players) dealt
  from public.hand_history
  where created_at >= '2026-10-19 00:00+00' and created_at < '2026-12-01 11:00+00'
    and game_variant = 'nlh' and has_human and bomb_pot is null and community_cards2 is null and tournament_id is null
), a0 as (
  select h.id, h.dealt, x.ord, x.v->>'stage' st, x.v->>'action' act, x.v->>'userId' uid, x.v->>'origin' origin,
         coalesce((x.v->>'amount')::numeric,0) amt,
         (x.v->'publicNode'->>'pot')::numeric pot,
         coalesce((x.v->'publicNode'->>'toCall')::numeric,0) tc,
         coalesce((x.v->'publicNode'->>'currentBet')::numeric,0) cb,
         (x.v->'publicNode'->>'bigBlind')::numeric bb,
         (x.v->'publicNode') is not null has_pn
  from h, jsonb_array_elements(h.actions) with ordinality x(v, ord)
  where x.v->>'stage' in ('preflop','flop','turn','river')
    and x.v->>'action' in ('check','bet','raise','call','fold','all_in')
), a1 as (
  select a0.*, bool_and(has_pn) over (partition by id) all_pn from a0
), a as (
  select * from a1 where all_pn
), f as (
  select a.*,
    (act in ('bet','raise') or (act = 'all_in' and amt > cb)) aggr,
    coalesce(sum(case when act in ('bet','raise') or (act = 'all_in' and amt > cb) then 1 else 0 end) over w, 0) wagers_before,
    coalesce(sum(case when act = 'check' then 1 else 0 end) over w, 0) chk_before,
    coalesce(sum(case when act = 'call' or (act = 'all_in' and amt <= cb) then 1 else 0 end) over w, 0) calls_before,
    coalesce(sum(case when act = 'fold' then 1 else 0 end) over w, 0) folds_before_st,
    dealt - coalesce(sum(case when act = 'fold' then 1 else 0 end) over wh, 0) live
  from a
  window w as (partition by id, st order by ord rows between unbounded preceding and 1 preceding),
         wh as (partition by id order by ord rows between unbounded preceding and 1 preceding)
), la as (
  select distinct on (id, st) id, st, uid agg_uid from f where aggr order by id, st, ord desc
), g as (
  select f.*, case f.st when 'flop' then 'preflop' when 'turn' then 'flop' when 'river' then 'turn' end pst
  from f left join public.profiles p on p.id = f.uid::uuid
  -- a decision the person made: 'forced' (clock, sitting out) and 'unknown' origins are not decisions and are left out,
  -- but they stay in the action sequence above
  where not coalesce(p.is_horse, false) and f.origin in ('player','pre_action')
), o as (
  -- one row per person decision: family, street, up to three keys, outcome
  select 'unbet' fam, g.st, case when la.agg_uid is null then 'N' when la.agg_uid = g.uid then 'SELF' else 'OTHER' end k1,
         case when g.chk_before > 0 then 'checked_to' else 'first' end k2, case when g.live <= 2 then 'hu' else 'mw' end k3,
         g.uid, case when g.act = 'check' then 'pass' else 'raise' end res
  from g left join la on la.id = g.id and la.st = g.pst
  where g.st <> 'preflop' and g.tc = 0 and g.wagers_before = 0 and g.act in ('check','bet','all_in')
  union all
  select 'face_bet', st, case when tc/nullif(pot - tc,0) <= 0.4 then 'small' when tc/nullif(pot - tc,0) <= 0.7 then 'medium' else 'large' end,
         case when live <= 2 then 'hu' else 'mw' end, null, uid,
         case when act = 'fold' then 'fold' when aggr then 'raise' else 'pass' end
  from g where st <> 'preflop' and wagers_before = 1 and tc > 0 and pot > tc and act in ('fold','call','raise','all_in')
  union all
  select 'face_raise', st, case when live <= 2 then 'hu' else 'mw' end, null, null, uid,
         case when act = 'fold' then 'fold' when aggr then 'raise' else 'pass' end
  from g where st <> 'preflop' and wagers_before >= 2 and tc > 0 and act in ('fold','call','raise','all_in')
  union all
  -- preflop, first in (no raise, no limper, chips to call): by players dealt and seats left to act behind
  select 'pre_first_in', st, case when dealt = 2 then 'hu' else 'ring' end,
         case when dealt = 2 then null when dealt - 1 - folds_before_st <= 1 then 'sb' when dealt - 1 - folds_before_st = 2 then 'button' else 'early' end, null, uid,
         case when act = 'fold' then 'fold' when aggr then 'raise' else 'pass' end
  from g where st = 'preflop' and wagers_before = 0 and calls_before = 0 and tc > 0 and act in ('fold','call','raise','all_in')
  union all
  select 'pre_limped', st, case when dealt = 2 then 'hu' else 'ring' end, null, null, uid,
         case when act = 'fold' then 'fold' when aggr then 'raise' else 'pass' end
  from g where st = 'preflop' and wagers_before = 0 and calls_before > 0 and tc > 0 and act in ('fold','call','raise','all_in')
  union all
  select 'pre_option', st, case when dealt = 2 then 'hu' else 'ring' end, null, null, uid,
         case when aggr then 'raise' else 'pass' end
  from g where st = 'preflop' and wagers_before = 0 and tc = 0 and act in ('check','raise','all_in','bet')
  union all
  select 'pre_face_open', st, case when dealt = 2 then 'hu' else 'ring' end, null, null, uid,
         case when act = 'fold' then 'fold' when aggr then 'raise' else 'pass' end
  from g where st = 'preflop' and wagers_before = 1 and tc > 0 and act in ('fold','call','raise','all_in')
  union all
  select 'pre_face_3bet', st, null, null, null, uid,
         case when act = 'fold' then 'fold' when aggr then 'raise' else 'pass' end
  from g where st = 'preflop' and wagers_before >= 2 and tc > 0 and act in ('fold','call','raise','all_in')
)
-- base.sql, then: counts per cell and per fallback level. res: fold | pass (check or call) | raise (bet or raise).
-- people = distinct people in the cell; top_n = decisions of the cell's most active person. lvl = grouping(k1,k2,k3) (0 = full cell).
, per as (
  select fam, st, k1, k2, k3, grouping(k1,k2,k3) lvl, uid, count(*) n,
         count(*) filter (where res = 'fold') folds, count(*) filter (where res = 'raise') raises
  from o group by grouping sets ((fam,st,k1,k2,k3,uid),(fam,st,k1,k2,uid),(fam,st,k1,uid),(fam,st,uid))
)
select string_agg(concat_ws(',', fam, st, coalesce(k1,'*'), coalesce(k2,'*'), coalesce(k3,'*'), lvl, n, people, top_n, folds, raises), ';' order by fam, st, lvl desc, k1, k2, k3) csv,
 (select count(distinct id) from a) hands, (select count(distinct uid) from g) people_all, (select count(*) from g) decisions
from (select fam, st, k1, k2, k3, lvl, sum(n) n, count(*) people, max(n) top_n, sum(folds) folds, sum(raises) raises from per group by fam, st, k1, k2, k3, lvl) z
