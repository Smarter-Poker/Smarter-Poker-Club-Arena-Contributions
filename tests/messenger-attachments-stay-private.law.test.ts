/**
 * MESSENGER ATTACHMENTS STAY PRIVATE (2026-12-08, security review F5.10).
 *
 * messenger_media was a public bucket that any signed-in account could write
 * into under any conversation. 20261209025630 makes it private and lets only a
 * participant of the conversation named by an object's first folder upload or
 * read it. World Hub serves attachments through short-lived signed URLs.
 * This law keeps that rule from being undone by a later migration.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const LAW = '20261209025630_messenger_attachments_are_private.sql';
const read = (f: string) => readFileSync(join(DIR, f), 'utf8');
const code = (sql: string) => sql.replace(/--[^\n]*/g, '');
const squash = (s: string) => s.replace(/\s+/g, ' ');
const later = () =>
  readdirSync(DIR)
    .filter((f) => f.endsWith('.sql') && f > LAW)
    .sort();

describe('messenger attachments stay private', () => {
  const sql = squash(code(read(LAW)));

  it('the bucket is private and every messenger_media write and read asks for a participant', () => {
    expect(sql).toContain("UPDATE storage.buckets SET public = false WHERE id = 'messenger_media';");
    expect(sql).toContain(
      "WITH CHECK (bucket_id = 'messenger_media' AND public.fn_messenger_media_participant(name))"
    );
    expect(sql).toContain(
      "USING (bucket_id = 'messenger_media' AND public.fn_messenger_media_participant(name))"
    );
    // The blanket upload allowlist no longer names the bucket.
    const allow = sql.match(
      /CREATE POLICY "Authenticated upload to allowlisted buckets"[^$]*?\)\)\$p\$/
    );
    expect(allow).not.toBeNull();
    expect(allow![0]).not.toContain('messenger_media');
  });

  it('the participant check is the caller, never a name the browser can choose', () => {
    expect(sql).toContain('SELECT auth.uid() IS NOT NULL');
    expect(sql).toMatch(/m\.user_id = auth\.uid\(\)/);
    expect(sql).toMatch(/s\.user_id = auth\.uid\(\)/);
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_messenger_media_participant(text) FROM PUBLIC, anon;'
    );
  });

  it('no later migration makes the bucket public or reopens writes to it', () => {
    for (const f of later()) {
      const body = squash(code(read(f)));
      expect(body, f).not.toMatch(
        /UPDATE storage\.buckets SET public = true WHERE id = 'messenger_media'/
      );
      expect(body, f).not.toMatch(
        /DROP POLICY (IF EXISTS )?"(Participants read messenger media|Authenticated users can upload messenger media)" ON storage\.objects/
      );
    }
  });
});
