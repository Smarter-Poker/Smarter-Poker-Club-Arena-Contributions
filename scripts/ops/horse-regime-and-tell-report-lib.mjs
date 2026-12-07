// scripts/ops/horse-regime-and-tell-report-lib.mjs
// Pure core for the observation-only 48h Human Regime-Shift & Horse Predictability Tell report (2026-12-06).
// Zero I/O, zero credentials, zero unshown hole cards (only non-mucked showdown hand_name and public actions).

export const DEFAULT_WINDOW_HOURS = 48;
export const DEFAULT_NET_THRESHOLD_BB = 500;
export const DEFAULT_GAMES = Object.freeze(['plo4', 'plo5']);
export const HUD_RECENCY_HALF_LIFE_MS = 7 * 86_400_000;
export const SHIFT_MIN_N = 15;
export const SHIFT_Z_BAR = 2.0;

const VALID_GAMES = new Set(['nlh', 'plo4', 'plo5', 'plo6', 'plo8', 'flh', 'flo8']);
const RANKS = '23456789TJQKA';

export const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

export function validateGames(games) {
  const list = [
    ...new Set((games ?? DEFAULT_GAMES).map((g) => String(g).trim().toLowerCase())),
  ].filter(Boolean);
  if (!list.length) throw new Error('at least one game variant is required');
  for (const g of list) {
    if (!VALID_GAMES.has(g)) throw new Error(`unsupported game variant: ${g}`);
  }
  return list;
}

/** Map showdown hand_name text to numeric strength class matching OpponentHudProfile.hudHandClass (4 = straight+). */
export function handClassOfName(name) {
  const s = String(name ?? '').toLowerCase();
  if (!s) return -1;
  if (s.includes('royal') || s.includes('straight flush')) return 8;
  if (s.includes('four of a kind') || s.includes('quad')) return 7;
  if (s.includes('full house') || s.includes('boat')) return 6;
  if (s.includes('flush')) return 5;
  if (s.includes('straight')) return 4;
  if (s.includes('three of a kind') || s.includes('set') || s.includes('trip')) return 3;
  if (s.includes('two pair')) return 2;
  if (s.includes('pair')) return 1;
  if (s.includes('high card')) return 0;
  return -1;
}

export function cardRankIndex(card) {
  const raw =
    typeof card === 'string'
      ? card.trim().toUpperCase()
      : card && typeof card === 'object'
        ? String(card.rank ?? '')
            .trim()
            .toUpperCase()
        : '';
  if (!raw) return -1;
  const r = raw.startsWith('10') ? 'T' : raw[0];
  return RANKS.indexOf(r);
}

/** Read-only SQL: 48h human cohort with |net_bb| >= threshold joined with opponent_hud_profiles (no hole_cards). */
export function buildCohortSql({
  sinceMs,
  untilMs,
  games = DEFAULT_GAMES,
  netThresholdBb = DEFAULT_NET_THRESHOLD_BB,
}) {
  if (!Number.isFinite(sinceMs) || !Number.isFinite(untilMs) || !(sinceMs < untilMs)) {
    throw new Error('sinceMs must be before untilMs');
  }
  const thresh = Number(netThresholdBb);
  if (!Number.isFinite(thresh) || thresh < 0) throw new Error('netThresholdBb must be >= 0');
  const gList = validateGames(games);
  const gSql = gList.map((g) => `'${g}'`).join(', ');
  const a = `'${iso(sinceMs)}'::timestamptz`;
  const b = `'${iso(untilMs)}'::timestamptz`;
  return `
WITH people AS (
  SELECT id::text AS uid
  FROM public.profiles
  WHERE is_horse IS NOT TRUE AND status IS DISTINCT FROM 'deleted'
),
dealt AS (
  SELECT h.id AS hand_id, lower(coalesce(h.game_variant, 'nlh')) AS game,
         h.big_blind::float8 AS bb, h.players
  FROM public.hand_history h
  WHERE h.created_at >= ${a} AND h.created_at < ${b}
    AND h.has_human = true
    AND h.tournament_id IS NULL
    AND (h.bomb_pot IS NULL OR jsonb_typeof(h.bomb_pot) = 'null')
    AND h.community_cards2 IS NULL
    AND lower(coalesce(h.game_variant, 'nlh')) IN (${gSql})
    AND coalesce(h.big_blind, 0) > 0
    AND jsonb_typeof(h.players) = 'array'
),
seated AS (
  SELECT d.hand_id, d.game, d.bb, p->>'userId' AS uid
  FROM dealt d
  CROSS JOIN LATERAL jsonb_array_elements(d.players) p
  JOIN people pe ON pe.uid = p->>'userId'
),
facts AS (
  SELECT s.game, s.uid,
         count(*)::int AS hands_window,
         sum(f.net::float8 / s.bb) AS net_bb_window
  FROM seated s
  JOIN LATERAL (
    SELECT x.net FROM public.ca_hand_facts x
    WHERE x.hand_id = s.hand_id AND x.user_id::text = s.uid
    LIMIT 1
  ) f ON true
  GROUP BY s.game, s.uid
  HAVING abs(sum(f.net::float8 / s.bb)) >= ${thresh}
)
SELECT f.uid, f.game, f.hands_window, round(f.net_bb_window::numeric, 2)::float8 AS net_bb_window,
       coalesce(op.hands, 0)::int AS life_hands,
       op.profile->'life' AS life,
       op.profile->'rec' AS rec,
       op.profile->>'recAt' AS rec_at
FROM facts f
LEFT JOIN public.opponent_hud_profiles op
  ON op.user_id = f.uid AND op.family = f.game
ORDER BY abs(f.net_bb_window) DESC, f.uid
LIMIT 100`.trim();
}

/** Read-only SQL: public hand_history slice for 48h human stats & Horse tells (strictly non-mucked hand_name only). */
export function buildHandsSql({ sinceMs, untilMs, games = DEFAULT_GAMES, limit = 20000 }) {
  if (!Number.isFinite(sinceMs) || !Number.isFinite(untilMs) || !(sinceMs < untilMs)) {
    throw new Error('sinceMs must be before untilMs');
  }
  const lim = Math.max(1, Math.min(50000, Math.floor(Number(limit) || 20000)));
  const gList = validateGames(games);
  const gSql = gList.map((g) => `'${g}'`).join(', ');
  const a = `'${iso(sinceMs)}'::timestamptz`;
  const b = `'${iso(untilMs)}'::timestamptz`;
  return `
WITH horse AS (
  SELECT id::text AS uid FROM public.profiles WHERE is_horse IS TRUE
)
SELECT h.id, h.created_at, lower(coalesce(h.game_variant, 'nlh')) AS game,
       h.big_blind::float8 AS bb, h.button_seat::int AS btn,
       h.community_cards AS board,
       (SELECT coalesce(jsonb_agg(jsonb_build_object(
         'seat', (p->>'seat')::int,
         'userId', p->>'userId',
         'isHorse', (ho.uid IS NOT NULL)
       )), '[]'::jsonb)
        FROM jsonb_array_elements(h.players) p
        LEFT JOIN horse ho ON ho.uid = p->>'userId') AS players,
       (SELECT coalesce(jsonb_agg(jsonb_build_object(
         'seat', (a->>'seat')::int,
         'userId', a->>'userId',
         'stage', lower(coalesce(a->>'stage', '')),
         'action', lower(coalesce(a->>'action', '')),
         'amount', coalesce((a->>'amount')::float8, 0),
         'origin', coalesce(a->>'origin', ''),
         'pot', (a->'publicNode'->>'pot')::float8,
         'toCall', (a->'publicNode'->>'toCall')::float8
       ) ORDER BY ord), '[]'::jsonb)
        FROM jsonb_array_elements(h.actions) WITH ORDINALITY AS t(a, ord)) AS actions,
       (SELECT coalesce(jsonb_agg(jsonb_build_object(
         'userId', coalesce(s->>'user_id', s->>'userId'),
         'handName', CASE WHEN coalesce((s->>'mucked')::boolean, false) THEN null ELSE coalesce(s->>'hand_name', s->>'handName') END
       )), '[]'::jsonb)
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(h.showdown) = 'array' THEN h.showdown ELSE '[]'::jsonb END) s) AS showdown
FROM public.hand_history h
WHERE h.created_at >= ${a} AND h.created_at < ${b}
  AND h.has_human = true
  AND h.tournament_id IS NULL
  AND (h.bomb_pot IS NULL OR jsonb_typeof(h.bomb_pot) = 'null')
  AND h.community_cards2 IS NULL
  AND lower(coalesce(h.game_variant, 'nlh')) IN (${gSql})
  AND jsonb_typeof(h.players) = 'array'
  AND jsonb_typeof(h.actions) = 'array'
ORDER BY h.created_at DESC
LIMIT ${lim}`.trim();
}

function emptyPair() {
  return { n: 0, h: 0 };
}
function addPair(acc, hit) {
  acc.n += 1;
  if (hit) acc.h += 1;
}

export function rateOf(n, h) {
  return n > 0 ? h / n : null;
}

export function twoPropZ(n1, h1, n2, h2) {
  if (!(n1 > 0) || !(n2 > 0)) return null;
  const p1 = h1 / n1;
  const p2 = h2 / n2;
  const p = (h1 + h2 + 1) / (n1 + n2 + 2);
  const se = Math.sqrt(Math.max(1e-12, p * (1 - p) * (1 / n1 + 1 / n2)));
  return (p1 - p2) / se;
}

export function wilson95(n, h) {
  if (!(n > 0)) return { lo: null, hi: null };
  const z = 1.96;
  const p = h / n;
  const den = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / den;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / den;
  return { lo: Math.max(0, mid - half), hi: Math.min(1, mid + half) };
}

function readHudStat(map, key, decay = 1) {
  if (!map || typeof map !== 'object') return { n: 0, h: 0 };
  const c = map[key];
  if (!Array.isArray(c) || c.length < 2) return { n: 0, h: 0 };
  const n = Number(c[0]) * decay;
  const h = Number(c[1]) * decay;
  return Number.isFinite(n) && n > 0 && Number.isFinite(h)
    ? { n, h: Math.min(n, Math.max(0, h)) }
    : { n: 0, h: 0 };
}

function readHudPooled(map, keys, decay = 1) {
  let n = 0;
  let h = 0;
  for (const k of keys) {
    const p = readHudStat(map, k, decay);
    n += p.n;
    h += p.h;
  }
  return { n, h };
}

const RIVER_FB_KEYS = ['r.fb.sm.hu', 'r.fb.bg.hu', 'r.fb.sm.mw', 'r.fb.bg.mw'];

/** Compute 48h per-player stats AND Horse-vs-People predictability tells from public hand rows. */
export function analyzeHands(hands) {
  const player48 = new Map(); // `${game}|${uid}` -> metric pairs
  const getP = (game, uid) => {
    const k = `${game}|${uid}`;
    let o = player48.get(k);
    if (!o) {
      o = {
        'pf.vpip': emptyPair(),
        'pf.pfr': emptyPair(),
        'pf.3bet': emptyPair(),
        'r.betCk': emptyPair(),
        'r.fb': emptyPair(),
        'sd.strong.r': emptyPair(),
      };
      player48.set(k, o);
    }
    return o;
  };

  const makeTellBucket = () => ({
    smallBetStrong: { horse: emptyPair(), person: emptyPair() },
    bigBetStrong: { horse: emptyPair(), person: emptyPair() },
    turnCheckBackRiverFold: { horse: emptyPair(), person: emptyPair() },
    potRiverBluffNonStrong: { horse: emptyPair(), person: emptyPair() },
    potRiverBluffAir: { horse: emptyPair(), person: emptyPair() },
    lowBoardFlopBet: { horse: emptyPair(), person: emptyPair() },
    lowBoardFlopStrong: { horse: emptyPair(), person: emptyPair() },
    lowBoardFlopFoldToRaise: { horse: emptyPair(), person: emptyPair() },
    highBoardFlopStrong: { horse: emptyPair(), person: emptyPair() },
  });
  const tellsByGame = new Map();
  const getTell = (game) => {
    let t = tellsByGame.get(game);
    if (!t) {
      t = makeTellBucket();
      tellsByGame.set(game, t);
    }
    return t;
  };

  const isVol = (a) =>
    a &&
    a.origin !== 'forced' &&
    ['fold', 'check', 'call', 'bet', 'raise', 'all_in', 'allin'].includes(a.action);
  const isWager = (a) =>
    a.action === 'bet' || a.action === 'raise' || a.action === 'all_in' || a.action === 'allin';

  for (const h of hands ?? []) {
    const game = String(h.game ?? 'plo5').toLowerCase();
    const tells = getTell(game);
    const players = Array.isArray(h.players) ? h.players : [];
    const horseByUid = new Map();
    const uidBySeat = new Map();
    for (const p of players) {
      if (!p || !p.userId) continue;
      horseByUid.set(String(p.userId), Boolean(p.isHorse));
      if (Number.isFinite(p.seat)) uidBySeat.set(Number(p.seat), String(p.userId));
    }
    const showdownList = Array.isArray(h.showdown) ? h.showdown : [];
    const reachedShowdown = showdownList.length >= 2;
    const sdClassByUid = new Map();
    for (const s of showdownList) {
      if (s && s.userId && s.handName) {
        const cls = handClassOfName(s.handName);
        if (cls >= 0) sdClassByUid.set(String(s.userId), cls);
      }
    }

    const board = Array.isArray(h.board) ? h.board : [];
    const flopRanks = board
      .slice(0, 3)
      .map(cardRankIndex)
      .filter((r) => r >= 0);
    const flopMaxRank = flopRanks.length === 3 ? Math.max(...flopRanks) : -1;
    const isLowBoard = flopMaxRank >= 0 && flopMaxRank <= 7; // 9-high or lower (index 7 = '9')
    const isHighBoard = flopMaxRank >= 10; // Q-high or higher

    const rawActions = Array.isArray(h.actions) ? h.actions : [];
    const actions = rawActions.filter(isVol);

    // 1. Preflop stats (vpip / pfr / 3bet) — track currentBet & per-seat streetCommitted so short all-in calls
    //    do NOT increment pfRaises / pf.pfr / pf.3bet.
    const pfSeen = new Set();
    const pfVpip = new Set();
    const pfPfr = new Set();
    const pfFacedOpen = new Set();
    const pfThreeBet = new Set();
    const pfStreetCommitted = new Map();
    let pfCurrentBet = Number.isFinite(Number(h.bb)) && Number(h.bb) > 0 ? Number(h.bb) : 0;
    for (const a of rawActions) {
      if (!a || a.stage !== 'preflop') continue;
      if (
        a.origin === 'forced' ||
        a.action === 'post_sb' ||
        a.action === 'post_bb' ||
        a.action === 'post_straddle' ||
        a.action === 'sb' ||
        a.action === 'bb'
      ) {
        const uid = String(a.userId ?? uidBySeat.get(a.seat) ?? '');
        const amt = Number.isFinite(Number(a.amount)) ? Math.max(0, Number(a.amount)) : 0;
        if (uid && amt > 0 && a.action !== 'post_ante' && a.action !== 'ante') {
          const prev = pfStreetCommitted.get(uid) ?? 0;
          const next = Math.max(prev, amt);
          pfStreetCommitted.set(uid, next);
          if (next > pfCurrentBet) pfCurrentBet = next;
        }
      }
    }
    let pfRaises = 0;
    for (const a of actions) {
      if (a.stage !== 'preflop') continue;
      const uid = String(a.userId ?? uidBySeat.get(a.seat) ?? '');
      if (!uid) continue;
      const committedBefore = pfStreetCommitted.get(uid) ?? 0;
      const amt = Number.isFinite(Number(a.amount)) ? Math.max(0, Number(a.amount)) : 0;
      const toCallNode =
        a.toCall !== null && a.toCall !== undefined && Number.isFinite(Number(a.toCall))
          ? Math.max(0, Number(a.toCall))
          : null;
      const betBefore = Math.max(
        pfCurrentBet,
        toCallNode !== null ? committedBefore + toCallNode : 0
      );
      let isAgg = false;
      if (a.action === 'call') {
        pfStreetCommitted.set(uid, Math.max(committedBefore + amt, amt));
      } else if (isWager(a)) {
        const raiseTo = amt;
        isAgg = raiseTo > betBefore + 1e-9;
        if (raiseTo > committedBefore) pfStreetCommitted.set(uid, raiseTo);
        if (isAgg) pfCurrentBet = raiseTo;
      }
      pfSeen.add(uid);
      if (a.action === 'call' || isWager(a)) pfVpip.add(uid);
      if (isAgg) pfPfr.add(uid);
      if (pfRaises === 1 && !pfFacedOpen.has(uid)) {
        pfFacedOpen.add(uid);
        if (isAgg) pfThreeBet.add(uid);
      }
      if (isAgg) pfRaises++;
    }
    for (const uid of pfSeen) {
      if (horseByUid.get(uid)) continue;
      const ps = getP(game, uid);
      addPair(ps['pf.vpip'], pfVpip.has(uid));
      addPair(ps['pf.pfr'], pfPfr.has(uid));
      if (pfFacedOpen.has(uid)) addPair(ps['pf.3bet'], pfThreeBet.has(uid));
    }

    // 2. Postflop street analysis — track currentBet & streetCommitted so short all-in calls are not raises and
    //    river raise pot-fraction is (raiseTo - betBefore) / (pot + toCall).
    let turnCheckedThrough = false;
    let turnLastCheckerUid = null;
    for (const street of ['flop', 'turn', 'river']) {
      const sa = actions.filter((a) => a.stage === street);
      if (!sa.length) continue;
      let currentBet = 0;
      const streetCommitted = new Map();
      let wagerCount = 0;
      let firstBettorUid = null;
      let firstBetRaised = false;
      let checksOnStreet = 0;
      const facedFirstBet = new Set();
      const riverAggressors = new Set();

      for (const a of sa) {
        const uid = String(a.userId ?? uidBySeat.get(a.seat) ?? '');
        if (!uid) continue;
        const side = horseByUid.get(uid) ? 'horse' : 'person';
        const pot = Number(a.pot);
        const amt = Number.isFinite(Number(a.amount)) ? Math.max(0, Number(a.amount)) : 0;
        const committedBefore = streetCommitted.get(uid) ?? 0;
        const toCallNode =
          a.toCall !== null && a.toCall !== undefined && Number.isFinite(Number(a.toCall))
            ? Math.max(0, Number(a.toCall))
            : null;
        const toCall = toCallNode !== null ? toCallNode : Math.max(0, currentBet - committedBefore);
        const betBefore = Math.max(currentBet, committedBefore + toCall);
        let isAgg = false;
        let raiseTo = committedBefore;
        if (a.action === 'call') {
          streetCommitted.set(uid, Math.max(committedBefore + amt, Math.min(betBefore, amt)));
        } else if (isWager(a)) {
          raiseTo = amt;
          isAgg = raiseTo > betBefore + 1e-9;
          if (raiseTo > committedBefore) streetCommitted.set(uid, raiseTo);
          if (isAgg) currentBet = raiseTo;
        }
        if (street === 'river' && isAgg) riverAggressors.add(uid);
        const raiseOver = raiseTo - betBefore;
        const frac =
          isAgg && Number.isFinite(pot) && pot + toCall > 0 && raiseOver > 0
            ? raiseOver / (pot + toCall)
            : null;

        if (wagerCount === 0) {
          // Unopened action
          if (street === 'river' && side === 'person') {
            addPair(getP(game, uid)['r.betCk'], isAgg);
          }
          if (street === 'flop' && isLowBoard) {
            addPair(tells.lowBoardFlopBet[side], isAgg);
          }
          if (isAgg) {
            wagerCount = 1;
            firstBettorUid = uid;
            const sdCls = sdClassByUid.get(uid);
            if (sdCls !== undefined && frac !== null) {
              if (street === 'flop' || street === 'turn') {
                if (frac < 0.45) addPair(tells.smallBetStrong[side], sdCls >= 3);
                else if (frac >= 0.75) addPair(tells.bigBetStrong[side], sdCls >= 3);
              }
              if (street === 'flop' && isLowBoard)
                addPair(tells.lowBoardFlopStrong[side], sdCls >= 3);
              if (street === 'flop' && isHighBoard)
                addPair(tells.highBoardFlopStrong[side], sdCls >= 3);
              if (street === 'river' && frac >= 0.9) {
                addPair(tells.potRiverBluffNonStrong[side], sdCls < 4);
                addPair(tells.potRiverBluffAir[side], sdCls <= 1);
              }
            }
          } else if (a.action === 'check') {
            checksOnStreet++;
            if (street === 'turn') turnLastCheckerUid = uid;
          }
        } else if (wagerCount === 1) {
          // Facing street's first bet
          if (uid !== firstBettorUid && !facedFirstBet.has(uid)) {
            facedFirstBet.add(uid);
            if (street === 'river' && side === 'person') {
              addPair(getP(game, uid)['r.fb'], a.action === 'fold');
            }
            if (street === 'river' && turnCheckedThrough && uid === turnLastCheckerUid) {
              addPair(tells.turnCheckBackRiverFold[side], a.action === 'fold');
            }
          }
          if (isAgg) {
            wagerCount = 2;
            firstBetRaised = true;
            if (street === 'river' && frac !== null && frac >= 0.9) {
              const sdCls = sdClassByUid.get(uid);
              if (sdCls !== undefined) {
                addPair(tells.potRiverBluffNonStrong[side], sdCls < 4);
                addPair(tells.potRiverBluffAir[side], sdCls <= 1);
              }
            }
          }
        } else if (
          wagerCount === 2 &&
          firstBetRaised &&
          uid === firstBettorUid &&
          street === 'flop' &&
          isLowBoard
        ) {
          addPair(tells.lowBoardFlopFoldToRaise[side], a.action === 'fold');
          firstBetRaised = false;
        }
      }
      if (street === 'turn' && wagerCount === 0 && checksOnStreet >= 2) {
        turnCheckedThrough = true;
      }
      if (street === 'river' && reachedShowdown) {
        for (const [uid, cls] of sdClassByUid.entries()) {
          // Match OpponentHudProfile `sd.strong.r` definition strictly: shown river bets/raises at real 2+ player showdown.
          if (!horseByUid.get(uid) && riverAggressors.has(uid)) {
            addPair(getP(game, uid)['sd.strong.r'], cls >= 4);
          }
        }
      }
    }
  }

  return { player48, tellsByGame };
}

/** Combine cohort query rows + 48h hand analysis into structured report JSON. */
export function buildRegimeAndTellReport({
  sinceMs,
  untilMs,
  games,
  netThresholdBb,
  cohortRows,
  hands,
  handsLimit = 20000,
}) {
  const { player48, tellsByGame } = analyzeHands(hands);
  const statsKeys = ['pf.vpip', 'pf.pfr', 'pf.3bet', 'r.betCk', 'r.fb', 'sd.strong.r'];

  const cohort = (cohortRows ?? []).map((row) => {
    const uid = String(row.uid);
    const game = String(row.game).toLowerCase();
    const rawRecAt = row.rec_at;
    const numRecAt =
      rawRecAt !== null && rawRecAt !== undefined && rawRecAt !== '' ? Number(rawRecAt) : NaN;
    const recAtMs =
      Number.isFinite(numRecAt) && numRecAt > 1e11
        ? numRecAt
        : rawRecAt
          ? Date.parse(String(rawRecAt))
          : NaN;
    const recDecay =
      Number.isFinite(recAtMs) && untilMs > recAtMs
        ? Math.pow(0.5, (untilMs - recAtMs) / HUD_RECENCY_HALF_LIFE_MS)
        : 1;
    const p48 = player48.get(`${game}|${uid}`) ?? {};
    const metrics = {};
    const shifts = [];
    for (const sk of statsKeys) {
      const life =
        sk === 'r.fb' ? readHudPooled(row.life, RIVER_FB_KEYS, 1) : readHudStat(row.life, sk, 1);
      const rec7 =
        sk === 'r.fb'
          ? readHudPooled(row.rec, RIVER_FB_KEYS, recDecay)
          : readHudStat(row.rec, sk, recDecay);
      const w48 = p48[sk] ?? emptyPair();
      const rLife = rateOf(life.n, life.h);
      const r7 = rateOf(rec7.n, rec7.h);
      const r48 = rateOf(w48.n, w48.h);
      // Compare 48h window against non-overlapping prior baseline (`base - win48h`) to avoid variance understatement.
      const lifeRestN = Math.max(0, life.n - w48.n);
      const lifeRestH = Math.max(0, Math.min(lifeRestN, life.h - w48.h));
      const rec7RestN = Math.max(0, rec7.n - w48.n);
      const rec7RestH = Math.max(0, Math.min(rec7RestN, rec7.h - w48.h));
      const z48vLife = twoPropZ(w48.n, w48.h, lifeRestN, lifeRestH);
      const z48v7 = twoPropZ(w48.n, w48.h, rec7RestN, rec7RestH);
      const flag =
        w48.n >= SHIFT_MIN_N &&
        ((z48vLife !== null && Math.abs(z48vLife) >= SHIFT_Z_BAR) ||
          (z48v7 !== null && Math.abs(z48v7) >= SHIFT_Z_BAR));
      if (flag) shifts.push(sk);
      metrics[sk] = {
        life: { n: Math.round(life.n), rate: rLife },
        rec7d: { n: Math.round(rec7.n * 10) / 10, rate: r7 },
        win48h: { n: w48.n, rate: r48 },
        delta48vsLife: r48 !== null && rLife !== null ? r48 - rLife : null,
        delta48vs7d: r48 !== null && r7 !== null ? r48 - r7 : null,
        z48vsLife: z48vLife,
        z48vs7d: z48v7,
        shift: flag,
      };
    }
    return {
      playerTag: `P-${uid.slice(0, 8)}`,
      game,
      handsWindow: Number(row.hands_window) || 0,
      netBbWindow: Number(row.net_bb_window) || 0,
      lifeHands: Number(row.life_hands) || 0,
      shiftedMetrics: shifts,
      metrics,
    };
  });

  const summarizePair = (p) => ({
    n: p.n,
    hits: p.h,
    rate: rateOf(p.n, p.h),
    ci95: wilson95(p.n, p.h),
  });

  const tells = {};
  for (const g of games) {
    const t = tellsByGame.get(g);
    if (!t) continue;
    const row = (pair) => ({
      horse: summarizePair(pair.horse),
      person: summarizePair(pair.person),
      zHorseVsPerson: twoPropZ(pair.horse.n, pair.horse.h, pair.person.n, pair.person.h),
    });
    const smallH = rateOf(t.smallBetStrong.horse.n, t.smallBetStrong.horse.h);
    const bigH = rateOf(t.bigBetStrong.horse.n, t.bigBetStrong.horse.h);
    tells[g] = {
      smallBetStrong: row(t.smallBetStrong),
      bigBetStrong: row(t.bigBetStrong),
      horseSizeTellGap: smallH !== null && bigH !== null ? bigH - smallH : null,
      turnCheckBackRiverFold: row(t.turnCheckBackRiverFold),
      potRiverBluffNonStrong: row(t.potRiverBluffNonStrong),
      potRiverBluffAir: row(t.potRiverBluffAir),
      lowBoardFlopBet: row(t.lowBoardFlopBet),
      lowBoardFlopStrong: row(t.lowBoardFlopStrong),
      lowBoardFlopFoldToRaise: row(t.lowBoardFlopFoldToRaise),
      highBoardFlopStrong: row(t.highBoardFlopStrong),
    };
  }

  const handsAnalyzed = (hands ?? []).length;
  return {
    schema: 'horse-regime-and-tell-report/v1',
    observationOnly: true,
    since: iso(sinceMs),
    until: iso(untilMs),
    games,
    netThresholdBb,
    handsAnalyzed,
    handsLimit,
    handsTruncated: handsAnalyzed >= handsLimit,
    cohort,
    tells,
  };
}

const pct = (v) => (v === null || v === undefined ? '-' : `${(v * 100).toFixed(1)}%`);
const dpct = (v) =>
  v === null || v === undefined ? '-' : `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}pp`;

export function formatRegimeAndTellMarkdown(report) {
  const L = [
    '# Horse Regime-Shift & Predictability Tell Report (observation-only)',
    '',
    `Range: ${report.since} to ${report.until} | Games: ${report.games.join(', ')} | Threshold: |net| >= ${report.netThresholdBb} bb | Hands analyzed: ${report.handsAnalyzed}${report.handsTruncated ? ` (TRUNCATED at limit ${report.handsLimit})` : ''}`,
    '',
    '## 48h Human Regime-Shift Cohort',
    '',
  ];
  if (!report.cohort.length) {
    L.push(`No human crossed |net| >= ${report.netThresholdBb} bb in this window.`);
  } else {
    L.push(
      '| Player | Game | 48h Hands | 48h Net bb | Shifts (|z|>=2) | vpip (life/7d/48h) | r.betCk (life/7d/48h) | r.fb (life/7d/48h) | sd.strong.r (life/7d/48h) |'
    );
    L.push('| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |');
    for (const c of report.cohort) {
      const fmt = (k) => {
        const m = c.metrics[k];
        return `${pct(m.life.rate)} / ${pct(m.rec7d.rate)} / ${pct(m.win48h.rate)} (${dpct(m.delta48vsLife)})`;
      };
      L.push(
        `| ${c.playerTag} | ${c.game} | ${c.handsWindow} | ${c.netBbWindow >= 0 ? '+' : ''}${c.netBbWindow.toFixed(1)} | ${c.shiftedMetrics.join(', ') || 'none'} | ${fmt('pf.vpip')} | ${fmt('r.betCk')} | ${fmt('r.fb')} | ${fmt('sd.strong.r')} |`
      );
    }
  }
  L.push('', '## Horse Predictability Tells (48h, Horses vs People)', '');
  const tellEntries = Object.entries(report.tells ?? {});
  if (!tellEntries.length) {
    L.push('No public hands found for requested games.');
  } else {
    for (const [game, t] of tellEntries) {
      L.push(`### ${game.toUpperCase()}`, '');
      L.push('| Tell Metric | Horse (n) | People (n) | Delta / Note |');
      L.push('| --- | --- | --- | --- |');
      const addRow = (label, r, note = '') =>
        L.push(
          `| ${label} | ${pct(r.horse.rate)} (${r.horse.n}) | ${pct(r.person.rate)} (${r.person.n}) | ${note || (r.zHorseVsPerson === null ? '-' : `z ${r.zHorseVsPerson.toFixed(2)}`)} |`
        );
      addRow('Flop/turn small bet (<0.45p) trips+ %', t.smallBetStrong);
      addRow(
        'Flop/turn big bet (>=0.75p) trips+ %',
        t.bigBetStrong,
        `Horse size-tell gap: ${dpct(t.horseSizeTellGap)}`
      );
      addRow('Turn check-back -> river fold %', t.turnCheckBackRiverFold);
      addRow('Pot-river bet (>=0.90p) non-strong (<str) %', t.potRiverBluffNonStrong);
      addRow('Pot-river bet (>=0.90p) air (<=1pr) %', t.potRiverBluffAir);
      addRow('Low board (<=9 hi) flop trips+ %', t.lowBoardFlopStrong);
      addRow('High board (>=Q hi) flop trips+ %', t.highBoardFlopStrong);
      addRow('Low board flop bet %', t.lowBoardFlopBet);
      addRow('Low board flop fold-to-raise %', t.lowBoardFlopFoldToRaise);
      L.push('');
    }
  }
  return L.join('\n');
}
