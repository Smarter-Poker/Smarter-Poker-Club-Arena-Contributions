/**
 * LAW: AN OPTION ACTS ONLY IN A GAME MODE ITS EVIDENCE IS MET FOR (PLO lead-16 worker holdem-regrade, 2026-12-08;
 * docs/horse-root-causes.d/an-option-was-regraded-by-nobody-after-its-code-changed.md).
 *
 * A switch row is global, so "Evidence MET for NLH" switched an option on in cash games and in tournaments although
 * its grade had read one mode, or had pooled the two. HorseOptionModeEvidence.ts records the verdict per mode and the
 * option's read site asks it. This law holds three things:
 *   1. every row of the table equals the `- Mode evidence:` line of the option's authority doc, and a doc whose
 *      status paragraph says "Evidence MET" has at least one MET mode (a doc cannot claim more than the source lets
 *      the option do);
 *   2. the option's read site goes through the table (source pin), so a row cannot be bypassed;
 *   3. HorseLogic.decide itself, at a spot where horseSlowplayIsPriced acts, gives the option-off decision and no
 *      option receipt in a mode that is NOT MET, and acts in a mode that is MET. (holdemPremiumFourBetIsOneSize has
 *      the same check on its own grid and its real complaint node:
 *      aPremiumFourBetOneSizeStaysInItsGradedScope.law.test.ts.)
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Card, SeatPlayer } from '../types.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HorseLogic, type HorseDecideOpts } from './HorseLogic.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseMind } from './HorseMind.js';
import { freshExploitCounters } from './HorseOpponentExploit.js';
import {
  HORSE_OPTION_MODE_EVIDENCE,
  horseOptionActsInMode,
  type HorseOptionMode,
} from './HorseOptionModeEvidence.js';

const REPO = join(__dirname, '../../..');
const MODES: readonly HorseOptionMode[] = ['cash', 'tournament'];

/** The `- Mode evidence:` line of an authority doc, or null. */
function docModeEvidence(option: string): Record<HorseOptionMode, string> | null {
  const text = readFileSync(join(REPO, 'docs/horse-option-authority.d', `${option}.md`), 'utf8');
  const m = /^- Mode evidence: NLH cash (MET|NOT MET); NLH tournament (MET|NOT MET)\b/m.exec(text);
  return m ? { cash: m[1], tournament: m[2] } : null;
}
function docStatusParagraph(option: string): string {
  const lines = readFileSync(
    join(REPO, 'docs/horse-option-authority.d', `${option}.md`),
    'utf8'
  ).split('\n');
  let i = lines.findIndex((l) => l.startsWith('# ')) + 1;
  while (i < lines.length && lines[i].trim() === '') i++;
  const out: string[] = [];
  while (i < lines.length && lines[i].trim() !== '' && !lines[i].startsWith('#'))
    out.push(lines[i++]);
  return out.join(' ');
}

const SUITS: Record<string, Card['suit']> = { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' };
const cards = (s: string): Card[] =>
  (s.match(/.{2}/g) ?? []).map((c) => ({ rank: c[0] as Card['rank'], suit: SUITS[c[1]] }));

describe('LAW: an option acts only in a game mode its evidence is met for', () => {
  it('every row of the table equals the Mode evidence line of its authority doc', () => {
    expect(Object.keys(HORSE_OPTION_MODE_EVIDENCE).length).toBeGreaterThan(0);
    for (const [option, row] of Object.entries(HORSE_OPTION_MODE_EVIDENCE)) {
      const doc = docModeEvidence(option);
      expect(
        doc,
        `${option}: docs/horse-option-authority.d/${option}.md must carry "- Mode evidence: NLH cash <MET|NOT MET>; NLH tournament <MET|NOT MET>"`
      ).not.toBeNull();
      expect({ ...row }, `${option}: the source table and the doc disagree`).toEqual(doc);
      const status = docStatusParagraph(option);
      const claimsMet = /\bEvidence MET\b/.test(status) && !/\bEvidence NOT MET\b/.test(status);
      const anyMet = MODES.some((m) => row[m] === 'MET');
      expect(
        claimsMet,
        `${option}: the status paragraph says Evidence ${claimsMet ? 'MET' : 'NOT MET'} while the table has ${anyMet ? 'a' : 'no'} MET mode`
      ).toBe(anyMet);
      for (const m of MODES)
        expect(horseOptionActsInMode(option, m === 'tournament')).toBe(row[m] === 'MET');
    }
    expect(horseOptionActsInMode('anOptionWithNoRow', true)).toBe(true);
  });

  it('the read site of every listed option goes through the table', () => {
    const logic = readFileSync(join(__dirname, 'HorseLogic.ts'), 'utf8');
    const premium = readFileSync(join(__dirname, 'HorseHoldemPremiumAggression.ts'), 'utf8');
    // horseSlowplayIsPriced: its one decision read is followed by the mode gate
    const reads = logic.match(/opts\.horseSlowplayIsPriced === true/g) ?? [];
    expect(reads.length).toBe(1);
    expect(logic).toMatch(
      /opts\.horseSlowplayIsPriced === true &&\s*horseOptionActsInMode\('horseSlowplayIsPriced', isTournamentMode\(gs\)\) &&/
    );
    // holdemPremiumFourBetIsOneSize: the module reads the flag only inside premiumFourBetOneSizeActs
    expect(premium.match(/i\.fourBetIsOneSize === true/g)?.length).toBe(1);
    expect(premium).toMatch(
      /i\.fourBetIsOneSize === true &&\s*horseOptionActsInMode\('holdemPremiumFourBetIsOneSize', i\.tournament === true\)/
    );
    expect(premium.match(/\bfourBetIsOneSize\b/g)?.length).toBe(3); // the input field, the helper's parameter and its one read
    for (const option of Object.keys(HORSE_OPTION_MODE_EVIDENCE))
      expect(`${logic}\n${premium}`).toContain(`horseOptionActsInMode('${option}'`);
  });

  describe('HorseLogic.decide: horseSlowplayIsPriced in each mode', () => {
    const oppId = '10000000-0000-4000-8000-0000000000c2';
    beforeEach(() => {
      HorseMind.reset();
      enableBrainTelemetry();
      drainFires();
    });
    afterEach(() => {
      HorseMind.reset();
      drainFires();
    });
    const seat = (n: number, id: string, hole?: string) =>
      ({
        seat: n,
        user_id: id,
        username: id,
        stack: 400,
        bet: 0,
        totalInvested: 30,
        cards: hole ? cards(hole) : [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      }) as unknown as SeatPlayer;
    function spot(mode: HorseOptionMode) {
      const hero = seat(2, 'horse-mode-hero', '7h7c');
      const opp = seat(1, oppId);
      const gs = {
        handNumber: 777301,
        stage: 'turn',
        pot: 60,
        currentBet: 0,
        minRaise: 2,
        bigBlind: 2,
        smallBlind: 1,
        dealerSeat: 2,
        gameVariant: 'nlh',
        gameMode: mode,
        format: mode,
        communityCards: cards('Ks7d2c9h'),
        players: [opp, hero],
        actionHistory: [
          { stage: 'preflop', seat: 2, userId: hero.user_id, action: 'raise', amount: 6 },
          { stage: 'preflop', seat: 1, userId: oppId, action: 'call', amount: 6 },
          { stage: 'flop', seat: 1, userId: oppId, action: 'check', amount: 0 },
          { stage: 'flop', seat: 2, userId: hero.user_id, action: 'check', amount: 0 },
          { stage: 'turn', seat: 1, userId: oppId, action: 'check', amount: 0 },
        ],
      };
      return { hero, gs };
    }
    const base: HorseDecideOpts = {
      telemetry: true,
      observeMind: false,
      v38Ev: false,
      v29GtoFlop: false,
      v30GtoTurnRiver: false,
    };
    const fired = () => {
      let n = 0;
      for (const f of drainFires())
        if (f.feature.startsWith('horse_slowplay_priced_')) n += f.fires;
      return n;
    };

    for (const mode of MODES)
      it(`${mode}: acts when MET, decides exactly as off when NOT MET`, () => {
        HorseMind.importDurableOpponentProfiles([
          {
            user_id: oppId,
            variant: 'nlh',
            mode,
            size: 'hu',
            observed_hands: 80,
            initialized: true,
            counters: {
              ...freshExploitCounters(),
              hands: 80,
              vpip: 60,
              pfr: 10,
              foldToBetOpp: 60,
              foldToBet: 6,
              betCheckedToOpp: 60,
              betCheckedTo: 6,
            },
          },
        ] as never);
        const metHere = HORSE_OPTION_MODE_EVIDENCE.horseSlowplayIsPriced[mode] === 'MET';
        for (const seed of [1, 7, 42, 99, 2026]) {
          const s = spot(mode);
          seedFastRandom(seed);
          const off = HorseLogic.decide(s.hero, s.gs as never, 'balanced', undefined, base);
          expect(fired(), 'off never fires the option receipt').toBe(0);
          seedFastRandom(seed);
          const on = HorseLogic.decide(s.hero, s.gs as never, 'balanced', undefined, {
            ...base,
            horseSlowplayIsPriced: true,
          });
          const fires = fired();
          if (metHere) {
            expect(fires, `${mode} is MET: the option must price this monster turn spot`).toBe(1);
          } else {
            expect(fires, `${mode} is NOT MET: no option receipt`).toBe(0);
            expect({ action: on.action, amount: on.amount ?? null }).toEqual({
              action: off.action,
              amount: off.amount ?? null,
            });
          }
        }
      });
  });
});
