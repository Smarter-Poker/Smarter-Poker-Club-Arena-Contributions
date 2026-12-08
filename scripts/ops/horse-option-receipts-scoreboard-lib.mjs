// scripts/ops/horse-option-receipts-scoreboard-lib.mjs
// THE OPTION RECEIPTS SCOREBOARD (2026-12-01, PLO-OWNER lead-12, worker AUDITALL). Pure core of
// horse-option-receipts-scoreboard.mjs: no I/O, no hole cards anywhere (public actions, winners, switch rows,
// flush counters and per-hand option receipts only). Method and reading: docs/ops/horse-option-receipts-scoreboard.md.
//
// WHY. Every Horse option that is ON was judged before it went on; after that its live effect was read by hand,
// one lane script at a time, from day-count flush counters that name no hand. Since #12468 every lane option writes
// one row per (hand, option change) into ca_horse_hand_receipts for hands a person was dealt into
// ("<option>:<before>><after>", e.g. omahaFacingBetPriorIsPeopleMeasured:fold>call). This board reads those rows for
// every ON option from the moment the workers picked the option up, and puts beside them what people do against the
// Horses in the same window, so one run answers: which option acted, in which direction, with a person or between
// Horses, on tables or Lightning, what the Horses won in those hands, and is anyone or any bet cell exploiting them.
//
// WHAT, per ON option (state on / on_shadow), since its PICKUP (the last worker that flushed
// option_switch_<option>_<state>_seen within 30 minutes of the switch write; the write + 90 s when no worker row
// exists), clipped to the read window:
//   - all decisions it acted in: the flush counters of its acted receipts (scripts/ops/horse-option-acted-receipts.json),
//     tables and Lightning apart (fmt_l_<receipt> is the Lightning copy of a counter);
//   - decisions with a person: the per-hand receipts (sum of `decisions`), hands, by direction and venue;
//   - Horse-only decisions = counters minus person decisions (an approximation: counters and receipts are written by
//     different paths; a negative difference is shown as it is);
//   - realised chips: the Horses' net in the hands the option acted in with a person (every Horse seat, after rake,
//     in big blinds per hand, mean and standard error). The per-hand receipt names no seat and no street, so this is
//     the whole hand's result, not the changed decision's: a direction is read only together with its n and SE.
// Beside them, per game (PLO4, PLO5, NLH), the PEOPLE-BETTOR CELLS: every bet or raise by a person into a field of
// Horses only on the flop, turn or river, by heads-up / multiway, street, line, pot type and size: how often the whole
// Horse field folded, the break-even fold share s/(1+s), and what a zero-equity bluff of that bet would have made
// (pot when all fold, else minus the bet), mean and SE. And per person with hands against the Horses in the window:
// hands, net, bb/100 with SE, and how the Horses answered the person's postflop bets (fold / call / raise) by street.
//
// EXPLOIT FLAGS (a report on demand, never a watcher: nothing here schedules, repeats or changes anything):
//   - a person with at least EXPLOIT_MIN_HANDS hands in one game in the window whose result against the Horses is
//     above 0 by more than FLAG_Z standard errors;
//   - a people-bettor cell with at least MIN_N bets whose zero-equity bluff profit is above 0 by more than FLAG_Z SE.
// Each flag is printed with the command that runs the every-decision audit for that person or cell
// (horse-hand-audit-omaha.mjs for PLO, horse-hand-audit-holdem.mjs for NLH) over the flagged span.
//
// BEFORE #12468 SERVES (or for an option that never acted with a person) there are no per-hand rows: the option's
// line then shows the counters only and says what is missing (no hand, no person flag, no direction, no chips).
import { parseHand } from './horse-hand-audit-omaha-lib/hand.mjs';
import { bandOfPeople } from './people-traffic-band-lib.mjs';

/**
 * TRAFFIC BANDS (PLO lead-16 people-tables, adapt-audit build 1). Every option's person receipts are also split by the
 * traffic band of the hand's people (scripts/ops/people-traffic-band-lib.mjs: top1 / top3 / rest by contribution to the
 * game's Omaha people fit data, the highest band among the hand's people; `unbanded` without --bands, `unread` when the
 * hand row was not read), so "with and without the dominant player" is read off the board, not reconstructed by hand.
 * The per-hand receipt names no seat: in a hand with two or more people the band is the highest of them (stated).
 */
export const RECEIPT_BANDS = Object.freeze(['top1', 'top3', 'rest', 'horse', 'unbanded', 'unread']);
export function receiptBandOf(h, bandMaps) {
  if (!bandMaps) return 'unbanded';
  if (!h) return 'unread';
  const people = h.players.filter((p) => !p.isHorse && h.known.has(p.uid)).map((p) => p.uid);
  return bandOfPeople(bandMaps[String(h.gv).toLowerCase()] ?? new Map(), people);
}

export const GAMES = Object.freeze(['plo4', 'plo5', 'nlh']);
export const ACTING_STATES = Object.freeze(['on', 'on_shadow']);
/** A cell or an option line needs this many before a flag or a direction is read. */
export const MIN_N = 20;
/** Flag bar: above 0 by more than this many standard errors. */
export const FLAG_Z = 2;
/** A person is judged only on at least this many hands in one game in the window. */
export const EXPLOIT_MIN_HANDS = 500;
/** A worker pickup row counts for a switch write when it lands within this long after it. */
export const PICKUP_WINDOW_MS = 30 * 60_000;
/** No pickup row: the write + this lag (the workers re-read the switch table about once a minute). */
export const PICKUP_LAG_MS = 90_000;
/** A bet over this many pots is left out of the cells (a shove into a dry side pot is not a price). */
export const MAX_S = 3;

const OPTION_RE = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const RECEIPT_RE = /^([A-Za-z][A-Za-z0-9]{0,63}):([a-z_]+)>([a-z_]+)$/;
const ms = (t) =>
  typeof t === 'number' ? t : Date.parse(String(t).replace(' ', 'T').replace(/\+00$/, 'Z'));
export const iso = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Mean and standard error of a list of numbers (SE null below 2 values). */
export function meanSe(xs) {
  const n = xs.length;
  if (!n) return { n: 0, mean: null, se: null };
  const m = xs.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { n, mean: m, se: null };
  const v = xs.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1);
  return { n, mean: m, se: Math.sqrt(v / n) };
}

/** z of a mean against 0 (null when it cannot be read). */
export const zOf = (s) => (s && s.n >= 2 && s.se > 0 ? s.mean / s.se : null);

/** `<option>:<before>><after>` -> { option, before, after, direction } (null for any other text). */
export function receiptParts(text) {
  const m = RECEIPT_RE.exec(String(text ?? ''));
  if (!m) return null;
  return { option: m[1], before: m[2], after: m[3], direction: `${m[2]}>${m[3]}` };
}

/**
 * When each acting option took effect. switchRows: [{ option, state, updated_at }]; auditRows: [{ option, new_state,
 * changed_at }]; pickupRows: [{ feature, worker, collected_at }] with feature option_switch_<option>_<state>_seen.
 * -> [{ option, state, writtenMs, pickupMs, workers, source }] for rows in an acting state, sorted by option.
 */
export function pickupsOf({ switchRows = [], auditRows = [], pickupRows = [] }) {
  const out = [];
  for (const r of switchRows) {
    if (!OPTION_RE.test(String(r.option)) || !ACTING_STATES.includes(r.state)) continue;
    const trans = auditRows
      .filter((a) => a.option === r.option && a.new_state === r.state)
      .map((a) => ms(a.changed_at))
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    const written = trans.length ? trans[trans.length - 1] : ms(r.updated_at);
    const feature = `option_switch_${r.option}_${r.state}_seen`;
    const picks = pickupRows
      .filter((p) => p.feature === feature)
      .map((p) => ({ t: ms(p.collected_at), w: String(p.worker ?? '') }))
      .filter((p) => p.t >= written && p.t < written + PICKUP_WINDOW_MS);
    const pickupMs = picks.length ? Math.max(...picks.map((p) => p.t)) : written + PICKUP_LAG_MS;
    out.push({
      option: r.option,
      state: r.state,
      writtenMs: written,
      pickupMs,
      workers: new Set(picks.map((p) => p.w)).size,
      source: picks.length
        ? 'last worker pickup row'
        : trans.length
          ? 'no worker pickup row in 30 min: write + 90 s'
          : 'no audit row: updated_at + 90 s',
    });
  }
  return out.sort((a, b) => a.option.localeCompare(b.option));
}

/** The acted counters of one option in its window. counterRows: [{ hour, feature, fires }] (hour = bucket start). */
export function countersOf(acted, counterRows, fromMs, toMs) {
  const isActed = (f) => acted.keys.includes(f) || acted.prefixes.some((p) => f.startsWith(p));
  let all = 0;
  let lightning = 0;
  for (const r of counterRows) {
    const h = ms(r.hour);
    // an hour bucket counts when it ends after the pickup (the pickup hour itself is counted whole)
    if (!(h + 3600_000 > fromMs && h < toMs)) continue;
    const f = String(r.feature);
    const n = Number(r.fires ?? 0);
    if (isActed(f)) all += n;
    else if (f.startsWith('fmt_l_') && isActed(f.slice('fmt_l_'.length))) lightning += n;
  }
  return { all, lightning, tables: all - lightning };
}

/** The feature names whose counters the board reads (acted receipts and their Lightning copies). */
export function counterFeatures(actedList) {
  const keys = new Set();
  const prefixes = new Set();
  for (const a of actedList) {
    for (const k of a.keys) {
      keys.add(k);
      keys.add(`fmt_l_${k}`);
    }
    for (const p of a.prefixes) {
      prefixes.add(p);
      prefixes.add(`fmt_l_${p}`);
    }
  }
  return { keys: [...keys].sort(), prefixes: [...prefixes].sort() };
}

/** A parsed hand with venue, known seats and per-seat results (null for a hand the board does not read). */
export function handOf(row) {
  if (!row || !GAMES.includes(String(row.gv).toLowerCase())) return null;
  const h = parseHand(row);
  if (h.bomb || h.rit || !(h.bb > 0)) return null;
  h.venue = row.lightning === true ? 'lightning' : 'table';
  h.known = new Set((row.pl ?? []).filter((p) => p[5] !== false).map((p) => p[1]));
  h.ms = ms(row.created_at);
  return h;
}

const isPerson = (h, u) => {
  const p = h.byUid.get(u);
  return !!p && !p.isHorse && h.known.has(u);
};

/** Horses' net in the hand in big blinds (every Horse seat, winnings minus chips put in). */
export function horseNetBb(h) {
  return h.players.filter((p) => p.isHorse).reduce((a, p) => a + p.net, 0) / h.bb;
}

/** Pot type before the flop: limped, single-raised, re-raised (3-bet or more). */
function potTypeOf(decs, bb) {
  const n = decs.filter((e) => e.street === 'preflop' && e.isRaise && e.amt > bb + 1e-9).length;
  return n === 0 ? 'limped' : n === 1 ? 'single-raised' : '3-bet+';
}

export const sizeKey = (s) =>
  s < 0.4 ? '<0.4' : s < 0.7 ? '0.4-0.7' : s < 1.1 ? '0.7-1.1' : '1.1+';

/**
 * Every bet or raise by a PERSON on the flop, turn or river into a field of Horses only.
 * -> [{ gv, venue, field, street, line, pot, size, s, be, through, bluffBb, uid }]
 * line: flop 'pfr' (the bettor made the last preflop raise) / 'not-pfr' / 'limped'; turn and river 'x-prev' (the
 * street before was checked through), 'b-prev' (the bettor bet or raised it), 'o-prev' (someone else did).
 */
export function peopleBets(h) {
  const out = [];
  const decs = h.decisions ?? [];
  const pot = potTypeOf(decs, h.bb);
  const pfr = decs.filter((e) => e.street === 'preflop' && e.isRaise && e.amt > h.bb + 1e-9);
  const lastPfr = pfr.length ? pfr[pfr.length - 1].u : null;
  for (let i = 0; i < decs.length; i++) {
    const d = decs[i];
    if (d.street === 'preflop' || !d.isRaise || !(d.pot > 0)) continue;
    if (d.origin === 'horse_policy' || !isPerson(h, d.u)) continue;
    const opp = (d.liveUids ?? []).filter((u) => u !== d.u);
    if (!opp.length || !opp.every((u) => h.byUid.get(u)?.isHorse === true)) continue;
    const added = d.amt - (d.myCom ?? 0);
    const s = added / d.pot;
    if (!(s > 0) || !Number.isFinite(s) || s > MAX_S) continue;
    const rest = decs.slice(i + 1).filter((e) => e.street === d.street);
    const through =
      rest.length > 0 && rest.length >= opp.length && rest.every((e) => e.act === 'fold');
    const prev = d.wageredPrev;
    const line =
      d.street === 'flop'
        ? pot === 'limped'
          ? 'limped'
          : lastPfr === d.u
            ? 'pfr'
            : 'not-pfr'
        : Array.isArray(prev) && prev.length === 0
          ? 'x-prev'
          : Array.isArray(prev) && prev.includes(d.u)
            ? 'b-prev'
            : 'o-prev';
    out.push({
      gv: h.gv,
      venue: h.venue,
      field: opp.length === 1 ? 'HU' : 'MW',
      street: d.street,
      line,
      pot,
      size: d.firstWager ? sizeKey(s) : 'raise',
      s,
      be: s / (1 + s),
      through,
      bluffBb: (through ? d.pot : -added) / h.bb,
      uid: d.u,
    });
  }
  return out;
}

const STREET_ORDER = { flop: 0, turn: 1, river: 2 };

/** People-bettor cells per game: n, Horse fold-through, break-even, zero-equity bluff bb (mean, SE, z), status. */
export function bettorCells(bets) {
  const m = new Map();
  for (const b of bets) {
    const k = [b.gv, b.field, b.street, b.line, b.pot, b.size].join('|');
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(b);
  }
  const cells = [];
  for (const [key, rs] of m) {
    const [gv, field, street, line, pot, size] = key.split('|');
    const bl = meanSe(rs.map((r) => r.bluffBb));
    const z = zOf(bl);
    const n = rs.length;
    cells.push({
      key,
      gv,
      field,
      street,
      line,
      pot,
      size,
      n,
      foldThrough: rs.filter((r) => r.through).length / n,
      breakEven: rs.reduce((a, r) => a + r.be, 0) / n,
      bluff: bl,
      z,
      venues: {
        table: rs.filter((r) => r.venue === 'table').length,
        lightning: rs.filter((r) => r.venue === 'lightning').length,
      },
      status: n < MIN_N ? 'TOO FEW' : z !== null && z > FLAG_Z ? 'OPEN' : 'CLOSED',
    });
  }
  return cells.sort(
    (a, b) =>
      GAMES.indexOf(a.gv) - GAMES.indexOf(b.gv) ||
      a.field.localeCompare(b.field) ||
      STREET_ORDER[a.street] - STREET_ORDER[b.street] ||
      a.key.localeCompare(b.key)
  );
}

/**
 * Per person and game: hands (with at least one Horse dealt in), net chips, bb per hand (mean, SE), first and last
 * hand time, hand ids, and the Horses' answers to the person's postflop bets and raises by street (fold / call / raise).
 */
export function personBoard(hands) {
  const m = new Map();
  for (const h of hands) {
    if (!h.players.some((p) => p.isHorse)) continue;
    for (const p of h.players) {
      if (!isPerson(h, p.uid)) continue;
      const k = `${p.uid}|${h.gv}`;
      if (!m.has(k))
        m.set(k, {
          uid: p.uid,
          gv: h.gv,
          nets: [],
          net: 0,
          first: h.ms,
          last: h.ms,
          handIds: [],
          vs: {},
        });
      const e = m.get(k);
      e.nets.push(p.net / h.bb);
      e.net += p.net;
      e.first = Math.min(e.first, h.ms);
      e.last = Math.max(e.last, h.ms);
      e.handIds.push(h.id);
    }
    for (const d of h.decisions ?? []) {
      if (d.street === 'preflop' || !(d.toCall > 0) || !d.facing || !isPerson(h, d.facing))
        continue;
      if (h.byUid.get(d.u)?.isHorse !== true) continue;
      const e = m.get(`${d.facing}|${h.gv}`);
      if (!e) continue;
      const x = (e.vs[d.street] ??= { n: 0, fold: 0, call: 0, raise: 0 });
      x.n++;
      if (d.act === 'fold') x.fold++;
      else if (d.isRaise) x.raise++;
      else x.call++;
    }
  }
  return [...m.values()]
    .map((e) => ({ ...e, hands: e.nets.length, bb: meanSe(e.nets) }))
    .sort((a, b) => b.hands - a.hands || a.uid.localeCompare(b.uid));
}

/**
 * The per-option board. picks: pickupsOf(); receiptRows: [{ hand_id, receipt, decisions, created_at, gv, lightning }];
 * handsById: Map of handOf() for the hands read; counterRows: [{ hour, feature, fires }]; actedFor(option) -> the acted
 * receipt table entry; [fromMs, toMs): the read window.
 */
export function optionBoard({
  picks,
  receiptRows,
  handsById,
  counterRows,
  actedFor,
  fromMs,
  toMs,
  bandMaps = null,
}) {
  const byOption = new Map();
  for (const r of receiptRows) {
    const p = receiptParts(r.receipt);
    if (!p) continue;
    if (!byOption.has(p.option)) byOption.set(p.option, []);
    byOption.get(p.option).push({
      ...r,
      ...p,
      t: ms(r.created_at),
      venue: r.lightning === true ? 'lightning' : 'table',
    });
  }
  return picks.map((pk) => {
    const start = Math.max(pk.pickupMs, fromMs);
    const acted = actedFor(pk.option);
    const counters = acted.known ? countersOf(acted, counterRows, start, toMs) : null;
    const rows = (byOption.get(pk.option) ?? []).filter((r) => r.t >= start && r.t < toMs);
    const personDecisions = rows.reduce((a, r) => a + Number(r.decisions ?? 1), 0);
    const dirs = new Map();
    for (const r of rows) {
      const k = `${r.gv}|${r.direction}`;
      if (!dirs.has(k))
        dirs.set(k, {
          gv: r.gv,
          direction: r.direction,
          hands: new Set(),
          decisions: 0,
          venue: { table: 0, lightning: 0 },
        });
      const d = dirs.get(k);
      d.hands.add(r.hand_id);
      d.decisions += Number(r.decisions ?? 1);
      d.venue[r.venue] += 1;
    }
    const realisedOf = (ids) => {
      const xs = [];
      let unread = 0;
      for (const id of ids) {
        const h = handsById.get(id);
        if (h) xs.push(horseNetBb(h));
        else unread++;
      }
      return { ...meanSe(xs), unread };
    };
    const directions = [...dirs.values()]
      .map((d) => ({
        gv: d.gv,
        direction: d.direction,
        hands: d.hands.size,
        decisions: d.decisions,
        tables: d.venue.table,
        lightning: d.venue.lightning,
        realised: realisedOf([...d.hands]),
      }))
      .sort((a, b) => GAMES.indexOf(a.gv) - GAMES.indexOf(b.gv) || b.hands - a.hands);
    const allHands = [...new Set(rows.map((r) => r.hand_id))];
    const bandAcc = new Map();
    for (const r of rows) {
      const band = receiptBandOf(handsById.get(r.hand_id), bandMaps);
      if (!bandAcc.has(band)) bandAcc.set(band, { hands: new Set(), decisions: 0 });
      const b = bandAcc.get(band);
      b.hands.add(r.hand_id);
      b.decisions += Number(r.decisions ?? 1);
    }
    const byBand = Object.fromEntries(
      RECEIPT_BANDS.filter((b) => bandAcc.has(b)).map((b) => [
        b,
        {
          hands: bandAcc.get(b).hands.size,
          decisions: bandAcc.get(b).decisions,
          realised: realisedOf([...bandAcc.get(b).hands]),
        },
      ])
    );
    const missing = [];
    if (!rows.length)
      missing.push(
        'no per-hand receipt in a cash hand with a person since pickup (lane options write them only from a build containing #12468); shown: flush counters only (no hand, no person flag, no direction, no realised chips)'
      );
    if (!acted.known)
      missing.push(
        'no acted receipt names in horse-option-acted-receipts.json: counters not readable'
      );
    return {
      option: pk.option,
      state: pk.state,
      pickup: pk,
      since: start,
      clipped: start > pk.pickupMs,
      counters,
      personDecisions,
      personHands: allHands.length,
      horseOnly: counters ? counters.all - personDecisions : null,
      directions,
      byBand,
      realised: realisedOf(allHands),
      missing,
    };
  });
}

/** The every-decision audit command for a game and span (the repository's own hand audits). */
export function auditCommand(gv, fromMs, toMs, dir) {
  return gv === 'nlh'
    ? `node scripts/ops/horse-hand-audit-holdem.mjs --since ${iso(fromMs)} --until ${iso(toMs)} --mode cash --csv ${dir}`
    : `node scripts/ops/horse-hand-audit-omaha.mjs --since ${iso(fromMs)} --until ${iso(toMs)} --games ${gv} --csv ${dir}`;
}

export const fmt = (x, d = 2) => (Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${x.toFixed(d)}` : '-');
export const pct = (x) => (Number.isFinite(x) ? `${(100 * x).toFixed(1)}%` : '-');
const mse = (s, d = 2) =>
  s && s.n ? `${fmt(s.mean, d)} ± ${s.se === null ? '-' : s.se.toFixed(d)} (n ${s.n})` : '-';
const rate = (x) =>
  x && x.n ? `${pct(x.fold / x.n)} / ${pct(x.call / x.n)} / ${pct(x.raise / x.n)} (${x.n})` : '-';

/** Exploit flags: people above 0 by > FLAG_Z SE on >= EXPLOIT_MIN_HANDS hands, bet cells with OPEN status. */
export function exploitFlags({ persons, cells, fromMs, toMs, minHands = EXPLOIT_MIN_HANDS }) {
  const flags = [];
  for (const p of persons) {
    if (p.hands < minHands) continue;
    const z = zOf(p.bb);
    if (z === null || !(z > FLAG_Z)) continue;
    const u8 = p.uid.slice(0, 8);
    flags.push({
      kind: 'person',
      who: u8,
      gv: p.gv,
      hands: p.hands,
      bb100: 100 * p.bb.mean,
      se100: 100 * p.bb.se,
      z,
      text: `person ${u8} ${p.gv.toUpperCase()}: ${p.hands} hands, ${fmt(100 * p.bb.mean, 1)} ± ${(100 * p.bb.se).toFixed(1)} bb/100 against the Horses (z ${z.toFixed(1)})`,
      command: `${auditCommand(p.gv, p.first, toMs, `audit-person-${u8}-${p.gv}`)}  # his hands: node scripts/ops/horse-option-receipts-scoreboard.mjs --since ${iso(fromMs)} --until ${iso(toMs)} --person ${u8}`,
    });
  }
  for (const c of cells) {
    if (c.status !== 'OPEN') continue;
    flags.push({
      kind: 'cell',
      who: c.key,
      gv: c.gv,
      n: c.n,
      z: c.z,
      text: `cell ${c.gv.toUpperCase()} ${c.field} ${c.street} ${c.line} ${c.pot} ${c.size}: n ${c.n}, Horse field folds ${pct(c.foldThrough)} vs break-even ${pct(c.breakEven)}, zero-equity bluff ${fmt(c.bluff.mean)} ± ${c.bluff.se.toFixed(2)} bb per bet (z ${c.z.toFixed(1)})`,
      command: `${auditCommand(c.gv, fromMs, toMs, `audit-cell-${c.gv}-${c.field}-${c.street}-${c.line}`)}  # then the Horse decisions facing a person's ${c.street} ${c.size === 'raise' ? 'raise' : `${c.size} pot bet`} (${c.field}, ${c.pot}, line ${c.line})`,
    });
  }
  return flags;
}

/** The whole report as markdown lines. */
export function formatReport({ fromMs, toMs, options, cells, persons, flags, hands, notes = [] }) {
  const L = [
    `# Horse option receipts scoreboard ${iso(fromMs)} .. ${iso(toMs)}`,
    '',
    `Read-only. Hands read (cash, a person dealt in, PLO4/PLO5/NLH, no bomb pot or run-it-twice): ${hands}. Method: docs/ops/horse-option-receipts-scoreboard.md.`,
    ...notes.map((n) => `- ${n}`),
    '',
    '## Exploit flags',
    '',
  ];
  if (!flags.length)
    L.push(
      `None: no person with ${EXPLOIT_MIN_HANDS}+ hands in a game above 0 by more than ${FLAG_Z} SE, and no people-bettor cell with ${MIN_N}+ bets whose zero-equity bluff profits by more than ${FLAG_Z} SE.`
    );
  for (const f of flags) L.push(`- ${f.text}`, `  - run: \`${f.command}\``);
  L.push(
    '',
    '## ON options since pickup',
    '',
    "all = acted counters (every hand, both venues; Lightning = the fmt_l_ copies, 0 where the engine writes none); person = per-hand receipt decisions in hands a person was dealt into; Horse-only = all minus person (approximate). Realised = Horses' net in those hands, bb per hand.",
    '',
    "| option | state | since (pickup) | all | tables | Lightning | person decisions (hands) | Horse-only | Horses' net bb/hand ± SE (n) | missing |",
    '|---|---|---|---:|---:|---:|---:|---:|---:|---|'
  );
  for (const o of options) {
    const c = o.counters;
    L.push(
      `| ${o.option} | ${o.state} | ${iso(o.since)}${o.clipped ? ` (picked up ${iso(o.pickup.pickupMs)}; window clipped)` : ''} (${o.pickup.source}) | ${c ? c.all : '-'} | ${c ? c.tables : '-'} | ${c ? c.lightning : '-'} | ${o.personDecisions} (${o.personHands}) | ${o.horseOnly ?? '-'} | ${mse(o.realised)}${o.realised.unread ? `, ${o.realised.unread} hands not read` : ''} | ${o.missing.join('; ') || '-'} |`
    );
  }
  L.push(
    '',
    '### Direction of change with a person (per-hand receipts)',
    '',
    "| option | game | direction | hands | decisions | tables | Lightning | Horses' net bb/hand ± SE (n) | read |",
    '|---|---|---|---:|---:|---:|---:|---:|---|'
  );
  for (const o of options)
    for (const d of o.directions) {
      const z = zOf(d.realised);
      const read =
        d.realised.n < MIN_N
          ? 'TOO FEW'
          : z !== null && z < -FLAG_Z
            ? 'LOSING > 2 SE'
            : z !== null && z > FLAG_Z
              ? 'WINNING > 2 SE'
              : 'within 2 SE';
      L.push(
        `| ${o.option} | ${d.gv} | ${d.direction} | ${d.hands} | ${d.decisions} | ${d.tables} | ${d.lightning} | ${mse(d.realised)} | ${read} |`
      );
    }
  L.push(
    '',
    "### By traffic band of the hand's people (top1 = the dominant player of the game's Omaha people fit data)",
    '',
    "| option | band | hands | decisions | Horses' net bb/hand ± SE (n) |",
    '|---|---|---:|---:|---:|'
  );
  for (const o of options)
    for (const [b, v] of Object.entries(o.byBand ?? {}))
      L.push(`| ${o.option} | ${b} | ${v.hands} | ${v.decisions} | ${mse(v.realised)} |`);
  for (const g of GAMES) {
    L.push(
      '',
      `## People-bettor cells ${g.toUpperCase()}`,
      '',
      '| field | street | line | pot | size | n (tables/Lightning) | Horse field folds | break-even | zero-equity bluff bb/bet ± SE | z | status |',
      '|---|---|---|---|---|---:|---:|---:|---:|---:|---|'
    );
    for (const c of cells.filter((x) => x.gv === g))
      L.push(
        `| ${c.field} | ${c.street} | ${c.line} | ${c.pot} | ${c.size} | ${c.n} (${c.venues.table}/${c.venues.lightning}) | ${pct(c.foldThrough)} | ${pct(c.breakEven)} | ${mse(c.bluff)} | ${c.z === null ? '-' : c.z.toFixed(1)} | ${c.status} |`
      );
  }
  L.push(
    '',
    '## People against the Horses',
    '',
    "Horse answers to the person's postflop bets and raises: fold / call / raise (n).",
    '',
    '| person | game | hands | net chips | bb/100 ± SE | flop | turn | river |',
    '|---|---|---:|---:|---:|---|---|---|'
  );
  for (const p of persons)
    L.push(
      `| ${p.uid.slice(0, 8)} | ${p.gv} | ${p.hands} | ${Math.round(p.net)} | ${p.bb.n ? `${fmt(100 * p.bb.mean, 1)} ± ${p.bb.se === null ? '-' : (100 * p.bb.se).toFixed(1)}` : '-'} | ${rate(p.vs.flop)} | ${rate(p.vs.turn)} | ${rate(p.vs.river)} |`
    );
  return L;
}
