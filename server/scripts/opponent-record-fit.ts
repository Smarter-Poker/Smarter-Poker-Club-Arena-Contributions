/**
 * THE ONE OPPONENT RECORD: fit the population constants (opponentRecordIsOnePerPlayer) on PEOPLE ONLY.
 *
 *   npx tsx scripts/opponent-record-fit.ts --rows <dir of hand_history JSON pages> --lightning <ids.json>
 *     --horses <user ids.json> --from <ISO> --to <ISO> --out src/engine/opponentRecord/OpponentRecordConstants.json
 *
 * Reads public hand rows (actions, the seats dealt; no card is read), counts every PERSON's opportunities and hits
 * per family x context with the record's own increments (recordHandIncrements: the production definitions), and
 * writes:
 *   pop        people's rate per statistic per family per context (and the family's 'any');
 *   K          the beta-binomial prior strength from people's between-player variance (method of moments);
 *   rhoContext the regression slope of a player's logit deviation in one context on his deviation in another context
 *              of the same family (both directions averaged): how far a deviation carries to an unseen context;
 *   rhoGame    the same across families.
 * Deterministic in its inputs. Prints n per estimate. Never writes anywhere but --out.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  RECORD_FIELDS,
  recordCtxKey,
  recordHandIncrements,
  recordSizeOf,
} from '../src/engine/opponentRecord/OpponentRecordSections.js';
import {
  RECORD_STATS,
  RECORD_STAT_NAMES,
  type RecordStat,
} from '../src/engine/opponentRecord/OpponentRecordRead.js';

const arg = (k: string) => {
  const i = process.argv.indexOf(k);
  if (i < 0 || !process.argv[i + 1]) throw new Error(`missing ${k}`);
  return process.argv[i + 1]!;
};
const rowsDir = arg('--rows');
const ltn = new Set<string>(JSON.parse(readFileSync(arg('--lightning'), 'utf8')));
const horses = new Set<string>(JSON.parse(readFileSync(arg('--horses'), 'utf8')));
const from = Date.parse(arg('--from'));
const to = Date.parse(arg('--to'));
const out = arg('--out');
const idx = (f: string) => RECORD_FIELDS.indexOf(f as never);

type Cell = number[]; // RECORD_FIELDS order
const cells = new Map<string, Cell>(); // `${user}|${family}|${ctx}`
let hands = 0;
for (const f of readdirSync(rowsDir)
  .filter((x) => /^rows-.*\.json$/.test(x))
  .sort()) {
  for (const r of JSON.parse(readFileSync(join(rowsDir, f), 'utf8')) as Record<string, unknown>[]) {
    const at = Date.parse(String(r.created_at));
    if (!(at >= from && at < to)) continue;
    const family = String(r.gv ?? r.game_variant);
    if (!['plo4', 'plo5', 'nlh'].includes(family)) continue;
    const players = Array.isArray(r.players) ? r.players : JSON.parse(String(r.players ?? '[]'));
    const actions = (
      Array.isArray(r.actions) ? r.actions : JSON.parse(String(r.actions ?? '[]'))
    ) as Record<string, unknown>[];
    const ctx = recordCtxKey({
      mode: r.tournament_id ? 'tournament' : 'cash',
      size: recordSizeOf(players.length),
      speed: ltn.has(String(r.id)) ? 'lightning' : 'table',
    });
    hands++;
    // the same fields the record reads (no origin: the HUD record carries none)
    const pub = actions.map((a) => ({
      ...(typeof a.userId === 'string' ? { userId: a.userId } : {}),
      stage: String(a.stage),
      action: String(a.action),
      amount: Number(a.amount) || 0,
    }));
    for (const [user, inc] of recordHandIncrements(pub)) {
      if (horses.has(user)) continue;
      const k = `${user}|${family}|${ctx}`;
      const c = cells.get(k) ?? RECORD_FIELDS.map(() => 0);
      inc.forEach((v, i) => (c[i] += v));
      cells.set(k, c);
    }
  }
}
const hn = (c: Cell, stat: RecordStat): [number, number] => {
  const [h, n] = RECORD_STATS[stat];
  return [c[idx(h)]!, c[idx(n)]!];
};
const logit = (p: number) =>
  Math.log(Math.min(1 - 1e-6, Math.max(1e-6, p)) / (1 - Math.min(1 - 1e-6, Math.max(1e-6, p))));
const result: Record<string, unknown> = {
  version: `fit:${arg('--from')}..${arg('--to')}:hands=${hands}`,
  pop: {},
  K: {},
  rhoContext: {},
  rhoGame: {},
  n: {},
};
for (const stat of RECORD_STAT_NAMES) {
  const pop: Record<string, Record<string, number>> = {};
  const agg = new Map<string, [number, number]>();
  for (const [k, c] of cells) {
    const [, family, ctx] = k.split('|') as [string, string, string];
    const [h, n] = hn(c, stat);
    for (const key of [`${family}|${ctx}`, `${family}|any`]) {
      const a = agg.get(key) ?? [0, 0];
      agg.set(key, [a[0] + h, a[1] + n]);
    }
  }
  for (const [key, [h, n]] of agg) {
    const [family, ctx] = key.split('|') as [string, string];
    if (n >= 50) (pop[family] ??= {})[ctx] = h / n;
  }
  // K: beta-binomial method of moments over player-cells with n >= 20, pooled
  let num = 0;
  let den = 0;
  for (const [k, c] of cells) {
    const [, family, ctx] = k.split('|') as [string, string, string];
    const [h, n] = hn(c, stat);
    const p = pop[family]?.[ctx];
    if (!(n >= 20) || p === undefined) continue;
    num += (h / n - p) ** 2 - (p * (1 - p)) / n;
    den += p * (1 - p);
  }
  const tauRatio = den > 0 ? num / den : 0; // tau^2 / (p(1-p)) averaged
  const K = tauRatio > 0 ? Math.max(1, 1 / tauRatio - 1) : 200;
  // rho: slope of deviation in one cell on deviation in another (same family / other family), players with n >= 30 in both
  const dev = new Map<string, { family: string; ctx: string; d: number }[]>();
  for (const [k, c] of cells) {
    const [user, family, ctx] = k.split('|') as [string, string, string];
    const [h, n] = hn(c, stat);
    const p = pop[family]?.[ctx];
    if (!(n >= 30) || p === undefined) continue;
    const d = logit((h + K * p) / (n + K)) - logit(p);
    (dev.get(user) ?? dev.set(user, []).get(user)!).push({ family, ctx, d });
  }
  const slope = (pairs: [number, number][]) => {
    if (pairs.length < 5) return { rho: 0, n: pairs.length };
    let sxy = 0,
      sxx = 0,
      syy = 0;
    for (const [x, y] of pairs) {
      sxy += x * y;
      sxx += x * x;
      syy += y * y;
    }
    // symmetric: the mean of the two regression slopes
    const rho = sxx > 0 && syy > 0 ? Math.max(0, Math.min(1, (sxy / sxx + sxy / syy) / 2)) : 0;
    return { rho, n: pairs.length };
  };
  const same: [number, number][] = [];
  const cross: [number, number][] = [];
  for (const list of dev.values())
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++)
        (list[i]!.family === list[j]!.family ? same : cross).push([list[i]!.d, list[j]!.d]);
  const rs = slope(same);
  const rg = slope(cross);
  (result.pop as Record<string, unknown>)[stat] = pop;
  (result.K as Record<string, number>)[stat] = Math.round(K * 100) / 100;
  (result.rhoContext as Record<string, number>)[stat] = Math.round(rs.rho * 1000) / 1000;
  (result.rhoGame as Record<string, number>)[stat] = Math.round(rg.rho * 1000) / 1000;
  (result.n as Record<string, unknown>)[stat] = { pairsContext: rs.n, pairsGame: rg.n };
  console.log(
    stat,
    'K',
    (result.K as Record<string, number>)[stat],
    'rhoContext',
    rs.rho.toFixed(3),
    `(n${rs.n})`,
    'rhoGame',
    rg.rho.toFixed(3),
    `(n${rg.n})`
  );
}
writeFileSync(out, JSON.stringify(result, null, 2) + '\n');
console.log('hands', hands, 'people cells', cells.size, '->', out);
