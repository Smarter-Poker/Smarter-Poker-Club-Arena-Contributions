/**
 * The people export rows (server/scripts/omaha-facing-bet-people-prior-export.sql, read-only: PLO4/PLO5 cash hands with a
 * person seated, public actions, people's shown cards only) in the row formats of the Omaha answer fits, so every Omaha
 * people table can be refitted from the ONE export (option omahaPeopleTablesArePerPlayer, PLO lead-16 2026-12-08):
 *   - toFoldPullRow: scripts/ops/omaha-people-fold-fit.mjs (pull format of omaha-facing-bet-range-fit.mjs `pull`);
 *   - toMultiwayPullRow: scripts/ops/omaha-multiway-river-fold-fit.mjs;
 *   - readExportFiles: the export files (JSON arrays), de-duplicated by hand id.
 * No hole card is carried into either format (the answer fits read public actions only).
 */
import { readFileSync } from 'node:fs';

export function readExportFiles(files) {
  const seen = new Set();
  const rows = [];
  for (const f of files) {
    for (const h of JSON.parse(readFileSync(f, 'utf8'))) {
      if (!h || seen.has(h.id)) continue;
      seen.add(h.id);
      rows.push(h);
    }
  }
  return rows;
}

const uidOf = (h) => new Map((h.players ?? []).map((p) => [Number(p.seat), p.userId]));

/** [seat, stage, action, amount, dead, pot, toCall, userId, origin] per action; pl [seat, userId]. */
export function toFoldPullRow(h) {
  const u = uidOf(h);
  return {
    id: h.id,
    created_at: null,
    gv: h.gv,
    cc: h.cc,
    cc2: null,
    rit: null,
    bomb: false,
    pl: (h.players ?? []).map((p) => [p.seat, p.userId]),
    ac: (h.actions ?? []).map((a) => [
      a.seat,
      a.stage,
      a.action,
      a.amount,
      a.dead,
      a.pot,
      a.toCall,
      u.get(Number(a.seat)) ?? null,
      a.origin,
    ]),
  };
}

/** [seat, stage, action, amount, origin, dead, pot, userId] per action; pl [seat, userId, isHorse]. */
export function toMultiwayPullRow(h) {
  const u = uidOf(h);
  return {
    id: h.id,
    created_at: null,
    gv: h.gv,
    bb: h.bb,
    bomb: false,
    pl: (h.players ?? []).map((p) => [p.seat, p.userId, p.isHorse !== false]),
    ac: (h.actions ?? []).map((a) => [
      a.seat,
      a.stage,
      a.action,
      a.amount,
      a.origin,
      a.dead,
      a.pot,
      u.get(Number(a.seat)) ?? null,
    ]),
  };
}

/** The Horse accounts of the export rows (profiles.is_horse, carried per seat). */
export function horsesOfExport(rows) {
  const s = new Set();
  for (const h of rows) for (const p of h.players ?? []) if (p.isHorse !== false) s.add(p.userId);
  return s;
}
