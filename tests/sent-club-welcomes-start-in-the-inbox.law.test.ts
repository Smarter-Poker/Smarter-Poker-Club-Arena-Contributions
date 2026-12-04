/** An automatic personal welcome starts a visible thread for both participants. */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
const DIR = join(ROOT, 'supabase', 'migrations');
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();

/** The newest migration that states the whole function, and that function's text. */
function latest(name: string): { file: string; body: string } {
  const header = new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\(`, 'i');
  for (const file of [...files].reverse()) {
    const sql = readFileSync(join(DIR, file), 'utf8');
    const start = sql.search(header);
    if (start < 0) continue;
    const rest = sql.slice(start);
    const end = rest.search(/\$function\$\s*;/);
    return { file, body: rest.slice(0, end > 0 ? end : rest.length) };
  }
  throw new Error(`no migration defines public.${name}`);
}
const code = (body: string) => body.replace(/--[^\n]*/g, '');
const squash = (text: string) => text.replace(/\s+/g, ' ');

describe('sent club welcomes start in the inbox', () => {
  const inbox = latest('fn_get_user_conversations');
  const body = squash(code(inbox.body));

  it('never hides a conversation because its only messages are outgoing welcomes', () => {
    expect(body).not.toContain('club_welcome');
    expect(body).toContain('c.id AS conversation_id');
    expect(body).toContain('auth.uid() IS DISTINCT FROM p_user_id');
  });

  it('never decides by what kind of member the other person is (CLAUDE.md 10.5)', () => {
    expect(inbox.body).not.toMatch(/is_horse/i);
    expect(inbox.body).not.toMatch(/fn_can_see_horse_flag|horse_id/i);
  });

  it('leaves groups alone and keeps every earlier inbox rule', () => {
    expect(body).toContain('AND (COALESCE(c.is_group, false) OR ou.id IS NOT NULL)');
    expect(body).toContain('counterpart_account.deleted_at IS NOT NULL');
    expect(body).toContain('OR NOT public.fn_ca_is_cert_account(ou.id)');
    expect(body).toContain('public.accounting_invoice_deliveries d');
    expect(body).toContain(
      'ORDER BY (inbox.unread_count > 0) DESC, inbox.last_message_at DESC NULLS LAST'
    );
  });

  it('is installed over a known preimage and proves nothing else changed', () => {
    const sql = readFileSync(join(DIR, inbox.file), 'utf8');
    expect(sql).toContain('478a2af653f3f321bcdbfe053151d669');
    expect(sql).toContain('30f13b0dd7777dd94fb9f363aa8c846f');
    expect(code(sql).match(/SET LOCAL ca\.allow_function_rollback[^;]*;/gi)).toEqual([
      "SET LOCAL ca.allow_function_rollback = 'public.fn_get_user_conversations';",
    ]);
    // A projection: the migration writes no row.
    expect(code(sql)).not.toMatch(/\b(INSERT\s+INTO|UPDATE\s+\w|DELETE\s+FROM|TRUNCATE)\b/i);
  });

  it('the previous definition is kept as the rollback and listed the thread', () => {
    const previous = readFileSync(
      join(ROOT, 'tests', 'fixtures', 'messenger-unanswered-welcome', 'production-inbox.sql'),
      'utf8'
    );
    expect(squash(code(previous))).not.toContain('club_welcome');
    expect(squash(code(inbox.body)).trimEnd()).toBe(
      squash(code(previous))
        .replace(/\$function\$\s*;\s*$/, '')
        .trimEnd()
    );
  });

  it('welcome eligibility never distinguishes horses', () => {
    // The same pin tests/the-inbox-never-shows-a-nameless-thread holds, restated
    // here because this law exists instead of a per-member skip.
    const trigger = code(latest('fn_deliver_club_messenger_welcome').body);
    expect(trigger).not.toMatch(/is_horse/i);
  });
});
