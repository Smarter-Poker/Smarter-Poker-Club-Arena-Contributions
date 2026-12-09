/**
 * PEOPLE TABLES FITTED PER PLAYER (option omahaPeopleTablesArePerPlayer; PLO lead-16 worker people-tables, 2026-12-08).
 *
 * PORTED from lead-15's library (branch agent/plo-lead15-01Gw7aDs/people-cell-per-bettor, commit a57d35fc52ba, carried
 * unchanged to its head fe52c2e67770; never merged), with one addition: the TOP-THREE rule (a cell whose three largest
 * players hold more than PER_BETTOR_TOP3_WEIGHT_MAX of its weight is merged into its parent, as one player over
 * PER_BETTOR_TOP_WEIGHT_MAX already was). The lead-16 adapt-audit found a PLO5 fold cell whose top player held 45% but
 * whose top three held 89%: a one-player cap alone did not make that cell a population estimate.
 *
 * A people fit used to tally SPOTS into a cell, so a person counted in proportion to how often he plays (PLO5 cash is
 * 80-93% one person). This library turns one cell's observations, grouped by person in memory (no identity leaves the
 * fit), into the rate of a person drawn from the people who play, with the uncertainty of the spread BETWEEN people:
 *   - betaBinomialFit: maximum-likelihood mean mu and intra-person correlation rho over the groups (m = (1-rho)/rho);
 *   - perBettorCell: mu_cell = sum k_b/(n_b+m) / sum n_b/(n_b+m) (each person's own shrunk rate, one saturating weight
 *     per person), the parent's mean as one more (typical) person, topWeight / top3Weight = the largest one / three
 *     persons' share of the cell's weight, bettors = number of people;
 *   - bootstrapNeff: n_eff = mu(1-mu)/Var(mu_cell) with people (not spots) resampled, seeded (deterministic);
 *   - perBettorTable: a whole table, a dominated cell merged into its parent;
 *   - PerPlayerLedger / fitPerPlayerUnit: the fit scripts' per-person tally of several units per cell (lead-16).
 * Pure functions; the fit scripts call them; the law thePeopleTablesAreFittedPerPlayer checks every served cell.
 */
export const PER_BETTOR_TOP_WEIGHT_MAX = 1 / 3;
export const PER_BETTOR_TOP3_WEIGHT_MAX = 2 / 3;
const dominated = (c) =>
  c.topWeight > PER_BETTOR_TOP_WEIGHT_MAX || c.top3Weight > PER_BETTOR_TOP3_WEIGHT_MAX;

function lgamma(x) {
  const g = 7;
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  x -= 1;
  let a = c[0];
  const t = x + g + 0.5;
  for (let i = 1; i < g + 2; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}
const lbeta = (a, b) => lgamma(a) + lgamma(b) - lgamma(a + b);

/** Groups: [{ n, k }] (one per person, n > 0). Returns the beta-binomial MLE { mu, rho, m } (grid on rho, mu by Brent-free
 *  golden search); rho is bounded below by 1e-3 so m stays finite (a cell where people are indistinguishable). */
export function betaBinomialFit(groups) {
  const gs = groups.filter((g) => g.n > 0);
  const N = gs.reduce((s, g) => s + g.n, 0);
  const K = gs.reduce((s, g) => s + g.k, 0);
  if (!N) return { mu: null, rho: null, m: null };
  const ll = (mu, rho) => {
    const a = (mu * (1 - rho)) / rho,
      b = ((1 - mu) * (1 - rho)) / rho;
    let s = 0;
    for (const g of gs) s += lbeta(g.k + a, g.n - g.k + b) - lbeta(a, b);
    return s;
  };
  const muFor = (rho) => {
    let lo = 1e-4,
      hi = 1 - 1e-4;
    for (let i = 0; i < 60; i++) {
      const m1 = lo + (hi - lo) * 0.382,
        m2 = lo + (hi - lo) * 0.618;
      if (ll(m1, rho) < ll(m2, rho)) lo = m1;
      else hi = m2;
    }
    return (lo + hi) / 2;
  };
  let best = { mu: K / N, rho: 1e-3, l: -Infinity };
  for (let e = -3; e <= -0.1; e += 0.05) {
    const rho = 10 ** e,
      mu = muFor(rho),
      l = ll(mu, rho);
    if (l > best.l) best = { mu, rho, l };
  }
  return { mu: best.mu, rho: best.rho, m: (1 - best.rho) / best.rho };
}

/** One cell: groups [{ n, k }], m from the table's fit, optional parent mean (thin cells lean on it with weight m/... ). */
export function perBettorCell(groups, m, parentMu = null) {
  const gs = groups.filter((g) => g.n > 0);
  if (!gs.length || !(m > 0)) return null;
  const w = gs.map((g) => g.n / (g.n + m));
  const sw = w.reduce((s, x) => s + x, 0);
  const num = gs.reduce((s, g) => s + g.k / (g.n + m), 0);
  // the parent counts as one more (typical) person: a cell with few people leans on the parent's mean
  const pw = parentMu === null ? 0 : 1;
  const mu = (num + pw * parentMu) / (sw + pw);
  const topWeight = Math.max(...w) / (sw + pw);
  const top3Weight =
    [...w]
      .sort((a, b) => b - a)
      .slice(0, 3)
      .reduce((s, x) => s + x, 0) /
    (sw + pw);
  return {
    mu,
    weight: sw + pw,
    topWeight,
    top3Weight,
    bettors: gs.length,
    n: gs.reduce((s, g) => s + g.n, 0),
  };
}

/** n_eff from a bootstrap over PEOPLE (seeded mulberry32; deterministic). */
export function bootstrapNeff(groups, m, parentMu = null, B = 400, seed = 20261205) {
  const gs = groups.filter((g) => g.n > 0);
  const c = perBettorCell(gs, m, parentMu);
  if (!c) return null;
  let a = seed >>> 0;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let s = 0,
    s2 = 0;
  for (let b = 0; b < B; b++) {
    const r = [];
    for (let i = 0; i < gs.length; i++) r.push(gs[Math.floor(rnd() * gs.length)]);
    const x = perBettorCell(r, m, parentMu).mu;
    s += x;
    s2 += x * x;
  }
  const v = Math.max(1e-9, s2 / B - (s / B) ** 2);
  return { ...c, se: Math.sqrt(v), nEff: Math.min(c.n, (c.mu * (1 - c.mu)) / v) };
}

/**
 * A whole people table fitted over BETTORS. `cells`: Map<cellKey, Map<person, { n, k }>> (the person key lives only in
 * memory; it is never written). familyOf(key): the table/street family whose beta-binomial m every cell of it uses
 * (fitted on the family's per-person totals). parentOf(key): the parent cell key (or null: the family's own per-bettor
 * mean is the parent). A cell whose largest person holds more than PER_BETTOR_TOP_WEIGHT_MAX of its weight cannot
 * stand as a people cell: it is MERGED into its parent (it carries the parent's values and merged: true); a family
 * whose own mean breaches the bound is not written at all (the reader then falls to its anchor).
 * Returns { cells: { key: { mu, se, nEff, n, bettors, topWeight, merged } }, families: { fam: { mu, m, rho, bettors,
 * topWeight } } }. Deterministic.
 */
export function perBettorTable(cells, { familyOf, parentOf = () => null }) {
  const fam = new Map();
  for (const [key, people] of cells) {
    const f = familyOf(key);
    const tot = fam.get(f) ?? new Map();
    fam.set(f, tot);
    // a person counts once per family: the family is the union of its LEAF cells (keys with no child), so use only
    // cells that are no other cell's parent
    if ([...cells.keys()].some((x) => x !== key && parentOf(x) === key)) continue;
    for (const [p, g] of people) {
      const e = tot.get(p) ?? { n: 0, k: 0 };
      e.n += g.n;
      e.k += g.k;
      tot.set(p, e);
    }
  }
  const families = {};
  const famRoot = new Map();
  for (const [f, tot] of fam) {
    const gs = [...tot.values()];
    const fit = betaBinomialFit(gs);
    if (fit.m === null) continue;
    const root = bootstrapNeff(gs, fit.m, null);
    families[f] = {
      mu: root.mu,
      se: root.se,
      m: fit.m,
      rho: fit.rho,
      bettors: root.bettors,
      topWeight: root.topWeight,
      top3Weight: root.top3Weight,
    };
    if (!dominated(root)) famRoot.set(f, root);
  }
  const out = {};
  const solve = (key) => {
    if (key in out) return out[key];
    const f = familyOf(key);
    const root = famRoot.get(f);
    if (!root) return (out[key] = null);
    const pk = parentOf(key);
    const parent = pk && cells.has(pk) ? solve(pk) : { ...root, merged: false };
    if (!parent) return (out[key] = null);
    const gs = [...cells.get(key).values()];
    const c = bootstrapNeff(gs, families[f].m, parent.mu);
    if (!c) return (out[key] = null);
    if (dominated(c))
      return (out[key] = {
        mu: parent.mu,
        se: parent.se,
        nEff: parent.nEff,
        n: c.n,
        bettors: c.bettors,
        topWeight: parent.topWeight,
        top3Weight: parent.top3Weight,
        merged: true,
      });
    return (out[key] = {
      mu: c.mu,
      se: c.se,
      nEff: c.nEff,
      n: c.n,
      bettors: c.bettors,
      topWeight: c.topWeight,
      top3Weight: c.top3Weight,
      merged: false,
    });
  };
  for (const key of cells.keys()) solve(key);
  const r4 = (x) => Math.round(x * 1e4) / 1e4;
  const cellsOut = {};
  for (const [k, v] of Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)))
    if (v)
      cellsOut[k] = {
        mu: r4(v.mu),
        se: r4(v.se),
        nEff: r4(v.nEff),
        n: v.n,
        bettors: v.bettors,
        topWeight: r4(v.topWeight),
        top3Weight: r4(v.top3Weight),
        merged: v.merged,
      };
  for (const v of Object.values(families))
    for (const x of ['mu', 'se', 'm', 'rho', 'topWeight', 'top3Weight']) v[x] = r4(v[x]);
  return { cells: cellsOut, families };
}

/** Group helper for the fit scripts: tally one observation of `person` (in memory only) into cell `key`. */
export function tallyPerson(cells, key, person, hit) {
  let people = cells.get(key);
  if (!people) cells.set(key, (people = new Map()));
  const g = people.get(person) ?? { n: 0, k: 0 };
  g.n++;
  g.k += hit ? 1 : 0;
  people.set(person, g);
}

/**
 * The fit scripts' per-person tally (lead-16): one ledger per table, key -> person -> counters (any fields; n is the
 * observation count). The person key lives only in memory and is never written.
 */
export class PerPlayerLedger {
  constructor() {
    this.cells = new Map();
  }
  add(key, person, fields) {
    let people = this.cells.get(key);
    if (!people) this.cells.set(key, (people = new Map()));
    const g = people.get(person) ?? {};
    for (const [f, v] of Object.entries(fields)) g[f] = (g[f] ?? 0) + v;
    people.set(person, g);
  }
  /** Add every person's counters of `from` into `to` (a parent or pooled cell built from its children). */
  addInto(to, from) {
    const src = this.cells.get(from);
    if (!src) return;
    for (const [p, g] of src) this.add(to, p, g);
  }
}

/**
 * One unit of a ledger fitted over people: unitOf(g) -> { n, k } per person (k may be fractional, e.g. a mean beat
 * share), familyOf / parentOf as in perBettorTable, keyFilter selects the ledger keys of this unit. Returns
 * perBettorTable's { cells, families }.
 */
export function fitPerPlayerUnit(
  ledger,
  unitOf,
  { familyOf, parentOf = () => null, keyFilter = () => true }
) {
  const cells = new Map();
  for (const [key, people] of ledger.cells) {
    if (!keyFilter(key)) continue;
    const m = new Map();
    for (const [p, g] of people) {
      const u = unitOf(g);
      if (u && u.n > 0) m.set(p, { n: u.n, k: u.k });
    }
    if (m.size) cells.set(key, m);
  }
  return perBettorTable(cells, { familyOf, parentOf });
}

/** The served meta of one fitted cell (every per-player data row carries it; the law reads it). */
export const perPlayerMeta = (c) => ({
  bettors: c.bettors,
  topWeight: c.topWeight,
  top3Weight: c.top3Weight,
  merged: c.merged,
});
