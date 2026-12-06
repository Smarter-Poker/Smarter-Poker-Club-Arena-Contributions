-- PEOPLE'S SHOWN BLUFF SHARE, Hold'em cash (read-only, aggregates only: no card, no id leaves the statement).
-- Definition: grade-runs/peoplebluff/DEFINITION.md. Cards: hand_history.hole_cards only (cards SHOWN at showdown).
with h as materialized (
  select id, actions, jsonb_array_length(players) dealt, community_cards cc, hole_cards hc
  from public.hand_history
  where created_at >= '2026-10-19T00:00Z' and created_at < '2026-12-05T22:00Z'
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
    dealt - coalesce(sum(case when act = 'fold' then 1 else 0 end) over wh, 0) live,
    coalesce(sum(case when act <> 'fold' then 1 else 0 end) over wa, 0) later_nonfold
  from a
  window w as (partition by id, st order by ord rows between unbounded preceding and 1 preceding),
         wh as (partition by id order by ord rows between unbounded preceding and 1 preceding),
         wa as (partition by id order by ord rows between 1 following and unbounded following)
), g as (
  select f.* from f left join public.profiles p on p.id = f.uid::uuid
  where not coalesce(p.is_horse, false) and f.origin in ('player','pre_action')
), ev as (
  select g.id, g.ord, g.st, g.uid, g.pot, g.amt, g.bb, g.live,
    case when g.wagers_before = 0 and g.tc = 0 then case when g.chk_before > 0 then 'bet_checked_to' else 'bet_first' end
         when g.wagers_before = 1 and g.tc > 0 then 'raise'
         when g.wagers_before >= 2 and g.tc > 0 then 'reraise' end node,
    (g.later_nonfold = 0) folded_out,
    coalesce(h.hc ? g.uid, false) shown,
    case g.st when 'flop' then h.cc[1:3] when 'turn' then h.cc[1:4] else h.cc[1:5] end board,
    case when coalesce(h.hc ? g.uid, false) then array(select (c->>'rank') || (c->>'suit') from jsonb_array_elements(h.hc->g.uid) c) end hole
  from g join h using (id)
  where g.st <> 'preflop' and g.aggr
), cs as (
  select e.id, e.ord, w.which, position(left(c,1) in '23456789TJQKA') + 1 r, substr(c,2,1) s
  from ev e, lateral (values ('h', e.board || e.hole), ('b', e.board)) w(which, arr), unnest(w.arr) c
  where e.shown and e.node is not null
), rc as (select id, ord, which, r, count(*) cnt from cs group by 1,2,3,4
), ra as (
  select id, ord, which, max(cnt) mx, count(*) filter (where cnt = 3) n3, count(*) filter (where cnt = 2) n2,
         max(r) filter (where cnt = 2) pair_r, (array_agg(r order by r desc))[2] r2nd, sum(cnt) ncards, min(r) minr
  from rc group by 1,2,3
), sc as (select id, ord, which, s, count(*) cnt from cs group by 1,2,3,4
), sa as (select id, ord, which, max(cnt) smax from sc group by 1,2,3
), rk as (
  select distinct id, ord, which, r from cs union select distinct id, ord, which, 1 from cs where r = 14
), sw as (
  select id, ord, which, max(w) wmax from (
    select rk.id, rk.ord, rk.which, lo, count(*) w from rk join generate_series(1,10) lo on rk.r between lo and lo + 4 group by 1,2,3,4) z
  group by 1,2,3
), frk as (
  select distinct cs.id, cs.ord, cs.which, cs.r from cs join sc using (id, ord, which, s) where sc.cnt >= 5
  union
  select distinct cs.id, cs.ord, cs.which, 1 from cs join sc using (id, ord, which, s) where sc.cnt >= 5 and cs.r = 14
), sfw as (
  select id, ord, which, max(w) wmax from (
    select frk.id, frk.ord, frk.which, lo, count(*) w from frk join generate_series(1,10) lo on frk.r between lo and lo + 4 group by 1,2,3,4) z
  group by 1,2,3
), cl as (
  select ra.id, ra.ord, ra.which, ra.ncards, ra.minr,
    case when coalesce(sfw.wmax,0) = 5 then 8 when mx = 4 then 7 when mx = 3 and (n3 >= 2 or n2 >= 1) then 6
         when smax >= 5 then 5 when sw.wmax = 5 then 4 when mx = 3 then 3 when n2 >= 2 then 2 when n2 = 1 then 1 else 0 end cls,
    smax, sw.wmax, pair_r, r2nd
  from ra join sa using (id, ord, which) join sw using (id, ord, which) left join sfw using (id, ord, which)
), k as (
  select e.id, e.ord, e.st, e.uid, e.node, e.folded_out, e.shown, e.live,
    case when e.pot / nullif(e.bb,0) < 10 then 'pot<10bb' when e.pot / nullif(e.bb,0) < 40 then 'pot10-40bb' else 'pot40+bb' end potband,
    case when e.amt / nullif(e.pot,0) <= 0.4 then 'small' when e.amt / nullif(e.pot,0) <= 0.7 then 'medium' else 'large' end sizeband,
    hh.cls hcls, bb.cls bcls, hh.ncards hn, bb.ncards bn, least(hh.minr, bb.minr) minr,
    (hh.cls = bb.cls) air,
    (hh.cls = bb.cls and e.st <> 'river' and ((hh.smax >= 4 and hh.smax > bb.smax) or (hh.wmax >= 4 and hh.wmax > bb.wmax))) air_draw,
    coalesce(hh.cls = 1 and bb.cls = 0 and hh.pair_r < bb.r2nd, false) weakpair
  from ev e
  left join cl hh on hh.id = e.id and hh.ord = e.ord and hh.which = 'h'
  left join cl bb on bb.id = e.id and bb.ord = e.ord and bb.which = 'b'
  where e.node is not null
), cells as (
  select c.cell, k.* from k, lateral (
    select k.st || '.' || k.node cell
    union all select k.st || '.bet_pooled' where k.node like 'bet%'
    union all select 'all.raise_pooled' where k.node = 'raise'
    union all select 'river.bet.' || case when k.live <= 2 then 'hu' else 'mw' end where k.st = 'river' and k.node like 'bet%'
    union all select 'river.bet.' || k.potband where k.st = 'river' and k.node like 'bet%'
    union all select 'river.bet.' || k.sizeband where k.st = 'river' and k.node like 'bet%'
    union all select 'river.bet.' || k.potband || '.' || k.sizeband where k.st = 'river' and k.node like 'bet%'
    union all select k.st || '.bet_checked_to.' || case when k.live <= 2 then 'hu' else 'mw' end where k.node = 'bet_checked_to'
  ) c
), per as (
  select cell, uid, count(*) n, count(*) filter (where folded_out) f, count(*) filter (where shown) kk,
    count(*) filter (where shown and air) b, count(*) filter (where shown and air and not air_draw) b_nodraw,
    count(*) filter (where shown and (air or weakpair)) bw,
    count(*) filter (where shown and (hcls is null or bcls is null or hcls < bcls
      or minr < 2 or hn <> bn + 2 or bn <> case st when 'flop' then 3 when 'turn' then 4 else 5 end)) bad
  from cells group by 1,2
), tot as (
  select cell, sum(n) n, count(*) people, sum(f) f, sum(kk) k, count(*) filter (where kk > 0) people_shown,
    sum(b) b, sum(b_nodraw) b_nodraw, sum(bw) bw, sum(bad) bad
  from per group by 1
), top as (
  select distinct on (cell) cell, n tn, kk tk, b tb from per order by cell, kk desc, n desc, uid
)
select string_agg(concat_ws(',', cell, n, people, f, k, people_shown, b, b_nodraw, bw, tn, tk, tb, bad), ';' order by cell) csv,
  (select count(*) from h) hands_in_window, (select count(distinct id) from a) hands_with_nodes, (select count(distinct uid) from g) people_all
from tot join top using (cell)
