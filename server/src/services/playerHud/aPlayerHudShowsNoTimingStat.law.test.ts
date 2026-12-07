/**
 * LAW (owner rule for the Smarter HUD, docs/player-hud/BRIEF.md; restated in the swarm brief of December 5, 2026):
 * THE HUD NEVER SHOWS HOW FAST ANYONE ACTS. No action time, think time, speed, time bank, tank, delay or any other
 * timing statistic, on the plate, in the popup, in Versus You, in the contract, or in the client's copy of it.
 *
 * Why: a Horse acts on an even rhythm, inside the same turn timer every player gets. A statistic of how long a seat
 * takes to act would separate the seats that think at an even rhythm from the seats that do not, and so tell every
 * viewer which seats are Horses. Nothing anywhere may reveal that (CLAUDE.md section 10.5; the HUD's own law
 * aPlayerHudPacketNeverNamesAHorse.law.test.ts). Timing is part of the treatment, and it is not a statistic.
 *
 * What it checks:
 *   1. The executable code of every module that defines, counts, builds or carries a HUD statistic (comments left
 *      out, so a header may still explain the rule) has no identifier or string that names timing.
 *   2. Every statistic the engine can send (each registry spec, each plate allow-list id of every family and format,
 *      each group and statistic of a fully populated popup with Versus You, each format and versus count row) has an
 *      id, label and title free of timing words.
 *   3. The client's mirror of the contract (src/services/playerHud/playerHudTypes.ts) carries no timing field.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HUD_STATS, emptyHudProfile } from '../../engine/opponentHud/OpponentHudProfile.js';
import type { HudPriors } from '../../engine/opponentHud/OpponentHud.js';
import { PLAYER_HUD_STAT_SPECS } from './PlayerHudBuilder.js';
import type { PlayerHudFormat } from './PlayerHudContract.js';
import { PLAYER_HUD_FAMILIES, isPlayerHudFormatOnlyFamily } from './PlayerHudFamilies.js';
import {
  buildPlayerHudFormatGroups,
  buildPlayerHudFormatOnlyGroups,
  playerHudPlateAllowList,
} from './PlayerHudFormatBuilder.js';
import type { PlayerHudCountRow } from './PlayerHudFormatCounters.js';
import {
  PLAYER_HUD_FORMAT_GROUPS,
  emptyPlayerHudFormatProfile,
  playerHudFormatCountRows,
} from './PlayerHudFormatProfile.js';
import { emptyPlayerHudVersusProfile, playerHudVersusCountRows } from './PlayerHudVersusProfile.js';
import { SERVER_SRC, executableTokens } from './_playerHudSourceScan.js';

/** a word that names how long, or how fast, somebody acted */
const TIMING_WORD =
  /time.?bank|timebank|think|speed|tank|latency|elapsed|duration|tempo|reaction|seconds|millis|decision.?time|action.?time|time.?to.?act|response.?time|hesitat|snap|instant|quick|slow|fast|delay|timeout|timer|clock|rhythm|pace/i;

/** the modules that define, count, build or carry a HUD statistic (the store and the meters have timers of their own) */
const STAT_MODULES = [
  'services/playerHud/PlayerHudContract.ts',
  'services/playerHud/PlayerHudBuilder.ts',
  'services/playerHud/PlayerHudFormatBuilder.ts',
  'services/playerHud/PlayerHudFormatProfile.ts',
  'services/playerHud/PlayerHudFormatCounters.ts',
  'services/playerHud/PlayerHudVersusProfile.ts',
  'services/playerHud/PlayerHudGames.ts',
  'services/playerHud/PlayerHudFamilies.ts',
  'services/playerHud/PlayerHudPositionToday.ts',
  'services/playerHud/PlayerHudPositionTodayBuilder.ts',
];
const CLIENT_TYPES = join(
  SERVER_SRC,
  '..',
  '..',
  'src',
  'services',
  'playerHud',
  'playerHudTypes.ts'
);

const FORMATS: PlayerHudFormat[] = ['cash', 'tournament', 'sng', 'spin', 'satellite'];
const U1 = '00000000-0000-4000-8000-000000000001';
const U2 = '00000000-0000-4000-8000-000000000002';
const filled = (rows: PlayerHudCountRow[]): PlayerHudCountRow[] =>
  rows.map((r) => ({ ...r, n: 200, hits: 60 }));

function offenders(words: { where: string; text: string }[]): string[] {
  return words.filter((w) => TIMING_WORD.test(w.text)).map((w) => `${w.where}: ${w.text}`);
}

describe('LAW: the Smarter HUD shows no timing statistic', () => {
  it('the word list catches the statistics it exists to forbid', () => {
    for (const bad of [
      'avgActionTime',
      'Time Bank Used',
      'thinkTimeMs',
      'Speed Of Play',
      'tankRate',
      'Average Seconds To Act',
      'snapCall',
      'Decision Time',
    ])
      expect(TIMING_WORD.test(bad), bad).toBe(true);
    for (const good of [
      'vpip',
      'PFR',
      'Fold To 3-Bet',
      'Open Shove 40+ BB',
      'Showdowns Won Vs You',
    ])
      expect(TIMING_WORD.test(good), good).toBe(false);
  });

  it('no module that defines, counts, builds or carries a statistic names timing in its code', () => {
    const found: string[] = [];
    for (const rel of STAT_MODULES)
      for (const t of executableTokens(join(SERVER_SRC, rel)))
        if (TIMING_WORD.test(t.text)) found.push(`${t.file}:${t.line} ${t.kind} ${t.text}`);
    expect(found).toEqual([]);
  });

  it('the packet builders name no timing statistic: their statistics are only the ones checked below', () => {
    // the read handler joins the statistics it is given; its own code is allowed a timer (the bounded /hud/me
    // wait), so only its string literals are checked: no statistic id or label is spelled there
    const handler = executableTokens(join(SERVER_SRC, 'handlers', 'playerHud.ts')).filter(
      (t) => t.kind === 'string'
    );
    expect(offenders(handler.map((t) => ({ where: `${t.file}:${t.line}`, text: t.text })))).toEqual(
      []
    );
  });

  it('every statistic the engine can send has an id, label and title free of timing words', () => {
    const words: { where: string; text: string }[] = [];
    for (const s of PLAYER_HUD_STAT_SPECS)
      words.push(
        { where: `spec ${s.id}`, text: s.id },
        { where: `spec ${s.id}`, text: s.label },
        { where: `spec ${s.id}`, text: s.title }
      );
    const p = emptyHudProfile(U2, 'nlh');
    p.hands = 1_000;
    p.recAt = 1_800_000_000_000;
    for (const [i, stat] of HUD_STATS.entries()) {
      p.life[stat] = [300 + i, 90];
      p.rec[stat] = [30, 9];
    }
    const priors: HudPriors = Object.fromEntries(HUD_STATS.map((s) => [s, [0.3, 20]]));
    const versus = filled(playerHudVersusCountRows(emptyPlayerHudVersusProfile(U1, U2, 'nlh')));
    let groups = 0;
    for (const family of PLAYER_HUD_FAMILIES)
      for (const format of FORMATS) {
        for (const id of playerHudPlateAllowList(family, format))
          words.push({ where: `plate ${family} ${format}`, text: id });
        const group = format === 'cash' ? 'cash' : format === 'spin' ? 'spin' : 'tournament';
        const rows = filled(
          playerHudFormatCountRows(emptyPlayerHudFormatProfile(U2, family, group))
        );
        for (const r of rows)
          words.push({ where: `format row ${family}`, text: `${r.id} ${r.label}` });
        const built = isPlayerHudFormatOnlyFamily(family)
          ? buildPlayerHudFormatOnlyGroups(format, rows)
          : buildPlayerHudFormatGroups(
              { ...p, family } as typeof p,
              priors,
              format,
              1_800_000_000_000,
              rows,
              versus
            );
        for (const g of built) {
          groups += 1;
          words.push({ where: `group ${family} ${format}`, text: `${g.id} ${g.label}` });
          for (const s of g.stats)
            words.push({ where: `group ${g.id} ${family} ${format}`, text: `${s.id} ${s.label}` });
        }
      }
    for (const r of versus) words.push({ where: 'versus row', text: `${r.id} ${r.label}` });
    // the populated popup really was built, Versus You included
    expect(groups).toBeGreaterThan(PLAYER_HUD_FAMILIES.length * FORMATS.length);
    expect(words.some((w) => w.text.startsWith('versusYou'))).toBe(true);
    expect(PLAYER_HUD_FORMAT_GROUPS.length).toBe(3);
    expect(offenders(words)).toEqual([]);
  });

  it("the client's mirror of the contract carries no timing field", () => {
    expect(existsSync(CLIENT_TYPES)).toBe(true);
    const found = executableTokens(CLIENT_TYPES)
      .filter((t) => TIMING_WORD.test(t.text))
      .map((t) => `${t.line} ${t.kind} ${t.text}`);
    expect(found).toEqual([]);
  });
});
