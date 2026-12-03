/**
 * LAW: EVERY BEFORE DELETE TRIGGER ON public.club_members MUST BE ACCOUNTED FOR BY fn_ca_alarm_drill()
 *
 * 2026-12-02: fn_ca_alarm_drill() Arm 7 (delete_journals_burn) broke because
 * row-level BEFORE DELETE triggers on public.club_members
 * (ca_promo_profit_source_membership, trg_union_owner_membership_is_kept) were
 * added without updating the drill subject exclusion query.
 *
 * Every BEFORE DELETE trigger defined on public.club_members in the migration
 * corpus must either be classified as infrastructure/burn-path safe OR be
 * explicitly excluded in the latest fn_ca_alarm_drill() subject selection.
 */
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

const INFRASTRUCTURE_OR_BURN_TRIGGERS = new Set([
  'aaa_ca_refuse_replica_money_write',
  'lock_cashier_hierarchy_insert_delete',
  'trg_ca_autoledger_delete',
  'trg_guard_retired_club_mutation',
  'zz_freeze_guard',
]);

const BUSINESS_GUARD_ASSERTIONS: Record<string, RegExp> = {
  trg_deep_stack_members_are_protected:
    /pg_trigger\s+t[\s\S]*club_members[\s\S]*pg_get_functiondef/i,
  ca_promo_profit_source_membership: /ca_promo_profit_custody/,
  trg_union_owner_membership_is_kept: /unions\s+u\s+ON\s+u\.id\s*=\s*uc\.union_id/i,
};

const BEFORE_DELETE_RE =
  /CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+([a-zA-Z0-9_]+)\s+BEFORE\s+[^;]*?\bDELETE\b[^;]*?\bON\s+(?:public\.)?club_members\b/gis;
const DROP_TRIGGER_RE =
  /DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?([a-zA-Z0-9_]+)\s+ON\s+(?:public\.)?club_members\b/gi;

describe('every BEFORE DELETE trigger on public.club_members is covered by fn_ca_alarm_drill()', () => {
  const corpus = migrationCorpus();

  it('has no unclassified BEFORE DELETE trigger on public.club_members', () => {
    const activeTriggers = new Map<string, string>();
    for (const m of corpus) {
      for (const drop of m.sql.matchAll(DROP_TRIGGER_RE)) {
        activeTriggers.delete(drop[1].toLowerCase());
      }
      for (const create of m.sql.matchAll(BEFORE_DELETE_RE)) {
        activeTriggers.set(create[1].toLowerCase(), m.name);
      }
    }

    const unknown: string[] = [];
    for (const [name, file] of activeTriggers.entries()) {
      if (!INFRASTRUCTURE_OR_BURN_TRIGGERS.has(name) && !(name in BUSINESS_GUARD_ASSERTIONS)) {
        unknown.push(`${name} (defined in ${file})`);
      }
    }
    expect(
      unknown,
      'New BEFORE DELETE trigger(s) on public.club_members must be excluded in fn_ca_alarm_drill() or classified safe here'
    ).toEqual([]);
  });

  it('the newest fn_ca_alarm_drill() body excludes every business-rule delete guard on public.club_members', () => {
    const newest = corpus
      .filter((m) =>
        /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_ca_alarm_drill\s*\(\)/i.test(m.sql)
      )
      .at(-1);
    expect(newest, 'fn_ca_alarm_drill migration missing').toBeDefined();

    for (const [triggerName, pattern] of Object.entries(BUSINESS_GUARD_ASSERTIONS)) {
      expect(
        newest!.sql,
        `${newest!.name} must exclude ${triggerName} in fn_ca_alarm_drill() subject selection`
      ).toMatch(pattern);
    }
  });
});
