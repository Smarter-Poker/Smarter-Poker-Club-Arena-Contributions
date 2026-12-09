/**
 * DIAMOND GAME BOOKS COUNT WHAT THE WHEEL FUNDED (2026-12-08).
 *
 * Every earned game is funded by the wheel, which credits its pool's
 * wheel_allocated_diamonds. The game doors measured "taken in" as
 * intake_diamonds + wheel_allocated_diamonds, while fn_diamond_game_metrics
 * and fn_diamond_game_state read intake_diamonds alone: the owner console
 * showed Crash at a 2,418% realized return, and the metrics invariant was set
 * to raise a false critical drift incident once payouts passed direct intake
 * plus the allowance. Migration 20261209012000 makes both readers use the
 * doors' figure. This law keeps every later definition of a game-pool door or
 * reader that reads intake_diamonds counting the wheel's allocation with it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS = join(__dirname, '..', 'supabase', 'migrations');
const FIX = '20261209012000_diamond_game_books_count_what_the_wheel_funded.sql';
const READERS =
  /fn_diamond_game_metrics|fn_diamond_game_state|fn_diamond_game_cap_cents|fn_crash_decide|fn_crash_start|fn_choice_start|fn_wheel_state_v2/;

describe('a Diamond game pool is measured by what it took in, the wheel allocation included', () => {
  it('the fix replaces every direct-intake read in both readers, on their exact preimages', () => {
    const sql = readFileSync(join(MIGRATIONS, FIX), 'utf8');
    expect(sql).toContain("'5ec4ca01b885f3040f73a7bd87ec5186'");
    expect(sql).toContain("'0dc3dfc4dc57550691947d9b113004c4'");
    expect(sql).toContain("EXECUTE replace(body,'pool.intake_diamonds',taken);");
    expect(sql).toContain(
      "taken constant text:='(pool.intake_diamonds+COALESCE(pool.wheel_allocated_diamonds,0))'"
    );
    expect(sql).toContain('A Diamond game book still reads direct intake as taken in');
  });

  it('no later migration reads a game pool intake without the wheel allocation', () => {
    const later = readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql') && f > FIX)
      .filter((f) => {
        const sql = readFileSync(join(MIGRATIONS, f), 'utf8');
        return (
          READERS.test(sql) && /intake_diamonds/.test(sql) && !/wheel_allocated_diamonds/.test(sql)
        );
      });
    expect(later, 'Count wheel_allocated_diamonds as taken in (see ' + FIX + ')').toEqual([]);
  });
});
