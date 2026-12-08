import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(HERE, rel), 'utf8');

function extractMethod(src: string, signature: string): string {
  const start = src.indexOf(signature);
  if (start < 0) throw new Error(`method not found: ${signature}`);
  const openBrace = src.indexOf('{', start);
  let depth = 0;
  for (let i = openBrace; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated method: ${signature}`);
}

describe('Midway automatic 6/9-seat SNG satellite feeders are retired (2026-12-08)', () => {
  it('ensureSatelliteHeadsUps stands down for Midway without calling ensureFixedSngSatellites', () => {
    const src = read('TournamentRecurringService.ts');
    const body = extractMethod(src, 'private async ensureSatelliteHeadsUps(');
    expect(body).toContain('owner.clubId === MIDWAY_UNION_ID && owner.unionId === MIDWAY_UNION_ID');
    expect(body).not.toContain('ensureFixedSngSatellites(');
  });
});

describe('ScheduledTournamentService never posts a retired slot from a cached calendar (2026-12-08)', () => {
  it('claimSpawn stands down quietly when the DB retired-schedule trigger refuses with SCHEDULE_RETIRED', () => {
    const src = read('ScheduledTournamentService.ts');
    const body = extractMethod(src, 'private async claimSpawn(');
    expect(body).toContain(".from('tournament_schedule_spawns')");
    expect(body).toContain('SCHEDULE_RETIRED');
    expect(body).toContain('this.retiredScheduleIds.add(scheduleId)');
  });
});
