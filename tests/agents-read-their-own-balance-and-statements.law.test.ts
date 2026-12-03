/**
 * AGENTS READ THEIR OWN BALANCE AND STATEMENTS (Dan 2026-12-03, binding)
 *
 * "Agents look up their own balance and weekly statements any time without
 *  asking a club owner. Agents are all prepaid with no credit line, so show
 *  balance, commission or rakeback earned, and statement history, never a
 *  credit line. Reuse the existing weekly agent statement data."
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const dir = 'supabase/migrations';
const name = readdirSync(dir).filter((file) => file.endsWith('_monthly_club_p_l_from_the_closed_weeks_and_agents_read_their.sql'));
if (name.length !== 1) throw new Error('Expected One Agent Self-Serve Migration');
const code = readFileSync(`${dir}/${name[0]}`, 'utf8').replace(/^--[^\n]*$/gm, '');
const start = code.indexOf('CREATE OR REPLACE FUNCTION public.fn_my_agent_statements(');
const fn = code.slice(start, code.indexOf('$function$;', start));

describe('agents read their own balance and statements', () => {
  it('reads only the caller, from the statements already delivered', () => {
    expect(start).toBeGreaterThan(0);
    expect(fn).toContain('me uuid := auth.uid();');
    expect(fn).toContain("IF me IS NULL THEN RAISE EXCEPTION 'Not authorized'");
    expect(fn).toContain('FROM smarter_private.weekly_agent_statements s');
    expect(fn).toContain('WHERE s.agent_user_id = me');
    expect(fn).toContain('WHERE a.user_id = me');
    expect(fn).not.toMatch(/p_agent_user_id|p_user_id/);
  });

  it('shows balance and earnings, never a credit line', () => {
    expect(fn).toContain("'agent_wallet_balance', a.agent_wallet_balance");
    expect(fn).toContain("'commission_earned', coalesce((x.own->>'agent_commission')::numeric, 0)");
    expect(fn).toContain("'rakeback_earned', coalesce((x.own->>'agent_gross')::numeric, 0)");
    expect(fn).not.toMatch(/credit_limit|credit_used|credit_outstanding/);
    const ui = readFileSync('src/components/agent/AgentSelfServe.tsx', 'utf8').replace(/^\s*(\*|\/\/).*$/gm, '');
    expect(ui).not.toMatch(/credit_|Credit Limit|Credit Outstanding|Credit Available/);
    expect(ui).toContain('No Credit Line');
    const office = readFileSync('src/components/agent/AgentBackOffice.tsx', 'utf8');
    expect(office).not.toContain('Credit Outstanding');
  });

  it('is open to signed-in agents and closed to anonymous callers', () => {
    expect(code).toContain('REVOKE ALL ON FUNCTION public.fn_my_agent_statements(uuid, integer) FROM PUBLIC, anon, authenticated;');
    expect(code).toContain('GRANT EXECUTE ON FUNCTION public.fn_my_agent_statements(uuid, integer) TO authenticated, service_role;');
  });

  it('sits in the agent back office whenever an agent reads their own book', () => {
    const office = readFileSync('src/components/agent/AgentBackOffice.tsx', 'utf8');
    expect(office).toContain("import AgentSelfServe from './AgentSelfServe';");
    expect(office).toContain('user?.id && (!agentUserId || agentUserId === user.id)');
    const service = readFileSync('src/services/MonthlyStatementsService.ts', 'utf8');
    expect(service).toContain("supabase.rpc('fn_my_agent_statements'");
  });
});
