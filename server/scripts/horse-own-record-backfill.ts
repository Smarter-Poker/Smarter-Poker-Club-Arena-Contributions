/**
 * BACK-FILL THE OWN-RECORD HANDS (2026-12-01, PLO-OWNER lead-12 lane INFRA; engine/HorseOwnRecordLongWindow.ts).
 *
 * The workers write the long layer only from the moment the runtime setting horse.opponentRecordWindowDays is above 3.
 * This one-off fills public.horse_own_record_hands (migration 20261201164409) with the hands of the last --days days,
 * built EXACTLY as the boot read builds them (HorseExploitHydrator.betReadHandOfRow, the same learners, the same
 * increments): PLO4/PLO5/NLH cash hands a person was dealt into (hand_history.has_human). A hand already stored is
 * left as it is, so running it twice changes nothing. Public facts only (actions and showdown reveals).
 *
 * Run from server/ in the engine's environment (it needs the service connection the engine uses):
 *   npx tsx scripts/horse-own-record-backfill.ts --days 30 [--dry-run]
 */
import { supabase } from '../src/services/supabase.js';
import { betReadHandOfRow, type HumanHandRow } from '../src/services/HorseExploitHydrator.js';
import {
  omahaBetReadLearn,
  omahaBetReadNewStore,
  omahaBetReadUseStore,
} from '../src/engine/HorseOmahaBetRead.js';
import {
  holdemBetReadLearn,
  holdemBetReadNewStore,
  holdemBetReadUseStore,
} from '../src/engine/HorseHoldemBetRead.js';
import { ownRecordRowOf, type OwnRecordRow } from '../src/engine/HorseOwnRecordLongWindow.js';
import { appendOwnRecordRows, OWN_RECORD_APPEND_MAX } from '../src/services/HorseOwnRecordStore.js';

const args = process.argv.slice(2);
const days = Number(args[args.indexOf('--days') + 1]);
const dryRun = args.includes('--dry-run');
if (!(args.includes('--days') && Number.isInteger(days) && days >= 1 && days <= 120))
  throw new Error('usage: --days <1..120> [--dry-run]');

const PAGE = 500;
const now = Date.now();
const since = new Date(now - days * 86_400_000).toISOString();
// fresh stores: the back-fill never touches a live record (it runs in its own process anyway)
omahaBetReadUseStore(omahaBetReadNewStore());
holdemBetReadUseStore(holdemBetReadNewStore());

let cursor: { created_at: string; id: string } | null = null;
let read = 0;
let built = 0;
let stored = 0;
let failed = 0;
const pending: OwnRecordRow[] = [];
async function flush(all: boolean): Promise<void> {
  while (pending.length >= (all ? 1 : OWN_RECORD_APPEND_MAX)) {
    const batch = pending.splice(0, OWN_RECORD_APPEND_MAX);
    if (dryRun) continue;
    const n = await appendOwnRecordRows(batch);
    if (n === null) failed += batch.length;
    else stored += n;
  }
}
for (;;) {
  let q = supabase
    .from('hand_history')
    .select(
      'id, created_at, table_id, hand_number, tournament_id, game_variant, players, actions, showdown, public_memory_domain, hole_cards, community_cards, community_cards2, bomb_pot'
    )
    .eq('has_human', true)
    .is('tournament_id', null)
    .in('game_variant', ['plo4', 'plo5', 'nlh'])
    .gt('created_at', since)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(PAGE);
  if (cursor)
    q = q.or(
      `created_at.gt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.gt.${cursor.id})`
    );
  const { data, error } = await q;
  if (error) throw new Error(`hand_history page failed: ${error.message}`);
  const rows = (data ?? []) as HumanHandRow[];
  for (const row of rows) {
    read++;
    const hand = betReadHandOfRow(row);
    if (!hand) continue;
    const at = Date.parse(row.created_at);
    const v = String(hand.variant).toLowerCase();
    if (v === 'plo4' || v === 'plo5')
      omahaBetReadLearn(hand, (incs, speed) => {
        const r = ownRecordRowOf(hand.handKey, v, at, speed, incs);
        if (r) pending.push(r);
      });
    else if (v === 'nlh')
      holdemBetReadLearn(hand, (incs) => {
        const sp = hand.speed === 'table' || hand.speed === 'lightning' ? hand.speed : null;
        const r = ownRecordRowOf(hand.handKey, 'nlh', at, sp, incs);
        if (r) pending.push(r);
      });
  }
  built = read;
  await flush(false);
  if (rows.length < PAGE) break;
  const last = rows[rows.length - 1]!;
  cursor = { created_at: last.created_at, id: last.id };
  if (read % 5000 < PAGE) console.log(`read ${read} hands, through ${last.created_at}`);
}
await flush(true);
console.log(
  JSON.stringify({
    days,
    dryRun,
    handsRead: read,
    handsBuilt: built,
    rowsStored: stored,
    rowsFailed: failed,
  })
);
process.exit(failed > 0 ? 1 : 0);
