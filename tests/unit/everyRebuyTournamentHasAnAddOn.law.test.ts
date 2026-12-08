import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MIDWAY_FREE_BUY_DESCRIPTIONS,
  MIDWAY_FREE_BUY_FORMATS,
  MIDWAY_FREE_BUY_SLOT_FORMATS,
  MIDWAY_FREE_BUY_UNION_ID,
  withMidwayFreeBuyPolicy,
} from '../../server/src/tournament/midwayFreeBuyPolicy.js';
import { withMidwayStructure } from '../../server/src/tournament/midwayStructurePolicy.js';
import { recurringMttRow } from '../../server/src/services/TournamentRecurringService.js';

const ROOT = resolve(import.meta.dirname, '..', '..');

describe('Every rebuy tournament includes an add-on (owner 2026-12-07 hardening law)', () => {
  it('enables 1-chip add-ons across all four Midway Free Buy formats and removes "No Add-Ons" copy', () => {
    for (const [formatKey, policy] of Object.entries(MIDWAY_FREE_BUY_FORMATS)) {
      expect(policy.isRebuy, formatKey).toBe(true);
      expect(policy.addOnAvailable, formatKey).toBe(true);
      expect(policy.addonFromStart, formatKey).toBe(true);
      expect(policy.addonCost, formatKey).toBe(1);
      expect(policy.addonChips, formatKey).toBe(3000);
      expect(policy.addonLevels, formatKey).toBe(1);
      expect(
        MIDWAY_FREE_BUY_DESCRIPTIONS[formatKey as keyof typeof MIDWAY_FREE_BUY_DESCRIPTIONS]
      ).not.toMatch(/no add-ons/i);
    }

    for (const name of Object.keys(MIDWAY_FREE_BUY_SLOT_FORMATS)) {
      const built = withMidwayFreeBuyPolicy({
        union_id: MIDWAY_FREE_BUY_UNION_ID,
        club_id: MIDWAY_FREE_BUY_UNION_ID,
        name,
        tournament_type: 'MTT',
        variant: 'freezeout',
        free_buy: true,
        buy_in_amount: 0,
        buy_in_fee: 0,
        starting_chips: 3000,
        add_on_available: false,
        addon_cost: null,
        addon_chips: null,
        addon_levels: null,
      });
      expect(built.add_on_available, name).toBe(true);
      expect(built.addon_cost, name).toBe(1);
      expect(built.addon_chips, name).toBe(3000);
      expect(built.addon_levels, name).toBe(1);
    }
  });

  it('gives Sunday 200 Deep Stack and 25 Chip Bankroll Builder mandatory add-ons in withMidwayStructure', () => {
    const baseBlinds = [
      { level: 1, smallBlind: 25, bigBlind: 50, ante: 0, durationMinutes: 8 },
      { level: 2, smallBlind: 50, bigBlind: 100, ante: 0, durationMinutes: 8 },
    ];
    for (const sample of [
      {
        name: 'Sunday 200 Deep Stack',
        buy_in_amount: 180,
        buy_in_fee: 20,
        starting_chips: 30000,
        expectedCost: 200,
      },
      {
        name: '25 Chip Bankroll Builder (NLH)',
        buy_in_amount: 22.5,
        buy_in_fee: 2.5,
        starting_chips: 10000,
        expectedCost: 25,
      },
    ]) {
      const built = withMidwayStructure(
        {
          club_id: MIDWAY_UNION_ID_CONST,
          union_id: MIDWAY_UNION_ID_CONST,
          tournament_type: 'MTT',
          game_type: 'NLH',
          variant: 'freezeout',
          name: sample.name,
          buy_in_amount: sample.buy_in_amount,
          buy_in_fee: sample.buy_in_fee,
          starting_chips: sample.starting_chips,
          late_reg_levels: 10,
          blind_structure: baseBlinds,
          add_on_available: false,
          addon_cost: null,
          addon_chips: null,
          addon_levels: null,
        },
        { type: 'rebuy' }
      );
      expect(built.is_rebuy, sample.name).toBe(true);
      expect(built.add_on_available, sample.name).toBe(true);
      expect(built.addon_cost, sample.name).toBe(sample.expectedCost);
      expect(built.addon_chips, sample.name).toBe(sample.starting_chips);
      expect(built.addon_levels, sample.name).toBe(1);
      expect(built.addon_break_minutes, sample.name).toBe(1);
    }
  });

  it('forces add-ons on in recurringMttRow whenever rebuy is true, even if addOn is false', () => {
    const blinds = Array.from({ length: 12 }, (_, i) => ({
      level: i + 1,
      smallBlind: 25 * (i + 1),
      bigBlind: 50 * (i + 1),
      ante: 0,
      durationMinutes: 8,
    }));
    const row = recurringMttRow(
      {
        name: 'Test Rebuy Event',
        type: 'mtt',
        gameVariant: 'nlh',
        buyIn: 25,
        guarantee: 500,
        startingStack: 10000,
        maxPlayers: 100,
        minPlayers: 3,
        blindStructure: blinds,
        payoutStructure: [{ place: 1, percentage: 100 }],
        rebuy: true,
        addOn: false,
      } as Parameters<typeof recurringMttRow>[0],
      new Date('2026-12-09T00:00:00Z'),
      { clubId: 'club-1', unionId: null, xmtt: false }
    );
    expect(row.is_rebuy).toBe(true);
    expect(row.add_on_available).toBe(true);
    expect(row.addon_cost).toBe(25);
    expect(row.addon_chips).toBe(10000);
    expect(row.addon_levels).toBe(1);
  });

  it('hard-codes mandatory rebuy add-ons across scheduler, client modal, client service, and DB migration', () => {
    const scheduled = readFileSync(
      resolve(ROOT, 'server/src/services/ScheduledTournamentService.ts'),
      'utf8'
    );
    expect(scheduled).toMatch(
      /const addOn = isRebuy \|\| asBool\(cfg\.addOnAvailable\) \|\| asBool\(cfg\.addOn\);/
    );

    const modal = readFileSync(
      resolve(ROOT, 'src/components/club/CreateTournamentModal.tsx'),
      'utf8'
    );
    expect(modal).toMatch(
      /const effectiveAddOnAvailable = addOnAvailable \|\| isRebuy \|\| isFreeBuy;/
    );
    expect(modal).toMatch(/disabled=\{isRebuy \|\| isFreeBuy\}/);

    const svc = readFileSync(resolve(ROOT, 'src/services/TournamentService.ts'), 'utf8');
    expect(svc).toMatch(/addOnAvailable: Boolean\(config\.isRebuy \|\| config\.addOnAvailable\)/);

    const tableConfigLib = readFileSync(
      resolve(ROOT, 'src/lib/tournamentFromTableConfig.ts'),
      'utf8'
    );
    expect(tableConfigLib).toMatch(
      /addOnAvailable: isMtt && \(isRebuy \|\| config\.addOnMultiplier > 0\)/
    );

    const tableConfigPage = readFileSync(resolve(ROOT, 'src/pages/TableConfigPage.tsx'), 'utf8');
    expect(tableConfigPage).toMatch(
      /value=\{config\.entryRules === 'rebuy' \|\| config\.addOnMultiplier > 0\}/
    );
    expect(tableConfigPage).toMatch(/disabled=\{config\.entryRules === 'rebuy'\}/);

    const migration = readFileSync(
      resolve(
        ROOT,
        'supabase/migrations/20261208055653_every_rebuy_tournament_includes_an_addon.sql'
      ),
      'utf8'
    );
    expect(migration).toContain('-- @live-proof:');
    for (const id of [
      'a70c1028-1800-2500-9000-000000000001',
      '9a1b9e88-0bee-4f24-a0b6-f4dee36be24b',
      '5e039757-7396-41db-a92d-90bce0e31c6e',
      'b9c31f19-70df-4b5c-9e8a-04ebaa945f61',
      '4a367d72-c992-44d1-a258-f093646e2c6f',
    ]) {
      expect(migration).toContain(id);
    }
    expect(migration).toContain('every rebuy tournament must include an add-on');

    const weeklyFixture = JSON.parse(
      readFileSync(resolve(ROOT, 'docs/tournament-schedules/midway-weekly-2026-11-07.json'), 'utf8')
    ) as {
      events: Array<{
        id: string;
        name: string;
        config?: Record<string, unknown>;
        terms?: Record<string, unknown>;
      }>;
    };
    const rebuyFixtureEvents = weeklyFixture.events.filter(
      (e) => e.config?.isRebuy === true || e.terms?.is_rebuy === true
    );
    expect(rebuyFixtureEvents.length).toBeGreaterThan(100);
    for (const e of rebuyFixtureEvents) {
      expect(e.config?.addOnAvailable, e.name).toBe(true);
      expect(Number(e.config?.addonCost), e.name).toBeGreaterThan(0);
      expect(e.terms?.add_on_available, e.name).toBe(true);
      expect(Number(e.terms?.addon_cost), e.name).toBeGreaterThan(0);
      expect(Number(e.terms?.addon_chips), e.name).toBeGreaterThan(0);
      expect(Number(e.terms?.addon_levels), e.name).toBe(1);
    }

    const rewardsTab = readFileSync(
      resolve(ROOT, 'src/components/tournament/details/RewardsTab.tsx'),
      'utf8'
    );
    expect(rewardsTab).toContain('Prize Pool Builds From Add-Ons');

    const manager = readFileSync(
      resolve(ROOT, 'server/src/tournament/TournamentManagerBase.ts'),
      'utf8'
    );
    expect(manager).toContain('Tournament.addon_break_unserved_at_deadline');
  });

  it('reconciles 20261208074455 Midway calendar reduction with installed 20261208055653 catalog preimage', () => {
    const reduction = readFileSync(
      resolve(
        ROOT,
        'supabase/migrations/20261208074455_midway_calendar_reduction_and_retired_spawn_guard.sql'
      ),
      'utf8'
    );
    expect(reduction).toContain("IS DISTINCT FROM '4d3f67afc86d1ad3a0736e32038eaf51'");
    expect(reduction).not.toContain("IS DISTINCT FROM 'e5aceb097afae77a6890e460e3c1d0e1'");
    expect(reduction).toContain('MIDWAY_CATALOG_REBUY_ADDON_REGRESSION');
    expect(reduction).toContain('SELECT $midway_cat$');
    expect(reduction).toContain('s.active IS DISTINCT FROM c.active');
  });
});

const MIDWAY_UNION_ID_CONST = MIDWAY_FREE_BUY_UNION_ID;
