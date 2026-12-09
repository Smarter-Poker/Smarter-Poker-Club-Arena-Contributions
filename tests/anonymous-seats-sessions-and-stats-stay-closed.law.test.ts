/**
 * ===========================================================================
 *  LAW: AN ANONYMOUS SEAT STAYS ANONYMOUS IN THE DATABASE, A SIGNED-OUT
 *  SESSION IS DEAD, AND CLUB TOURNAMENT STATS NEED A SIGN-IN
 * ===========================================================================
 *
 * WHAT HAPPENED (security review, 2026-12-08). The engine stopped sending
 * other seats' account ids at an anonymous table, but a signed-in client could
 * still read them from table_seats, from hand_history.players[].userId of an
 * anonymous hand, and through the definer readers ca_table_review_hands and
 * ca_own_hand_history_by_club (F4.3). fn_ca_player_session_live answered
 * "alive" for any account without a revocation row, so sign-out did not end a
 * copied token on the World Hub API, the engine or Commander (F2.6).
 * fn_club_tournament_stats was executable by anon and PUBLIC.
 *
 * THE FIX, which this pins:
 *   20261208201041  aliasing reader, view and definer readers (ordinary)
 *   20261208201517  session liveness asks auth.sessions (ordinary)
 *   20261208201521  fn_club_tournament_stats EXECUTE withdrawn from anon (grants)
 *   20261208204131  realtime policies for table voice and club presence (ordinary)
 *   client: Club Arena reads hand_history_for_viewer; voice and club
 *                   presence open private channels; presence keys are random
 *   20261208201147  restrictive policies on table_seats and hand_history (window)
 *
 * Behaviour is proved against a real PostgreSQL by
 * tests/sql/anonymous-tables-2026-12-08/run.sh (restricted callers refused
 * before and after, legitimate callers served). This file stops a later
 * migration from quietly reopening the same doors.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const READER = '20261208201041_anonymous_hands_are_read_through_an_aliasing_reader.sql';
const WINDOW = '20261208201147_anonymous_seats_and_hands_close_their_direct_reads.sql';
const SESSION = '20261208201517_a_signed_out_session_is_not_alive.sql';
const STATS = '20261208201521_club_tournament_stats_need_a_sign_in.sql';
const RT = '20261208204131_table_voice_and_club_presence_are_private_channels.sql';

const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8');
const code = (sql: string) => sql.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));
const squash = (s: string) => s.replace(/\s+/g, ' ');
const ALL = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const laterThan = (f: string) => ALL.filter((x) => x > f);

function functionBodies(sql: string, name: string): string[] {
  const out: string[] = [];
  const re = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?${name}\\s*\\(`,
    'gi'
  );
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql))) {
    const tag = /AS\s+(\$[A-Za-z_]*\$)/i.exec(sql.slice(m.index));
    if (!tag) continue;
    const start = m.index + tag.index + tag[0].length;
    const end = sql.indexOf(tag[1], start);
    out.push(sql.slice(m.index, end < 0 ? sql.length : end));
  }
  return out;
}

describe('every file is one transaction with a short lock timeout', () => {
  for (const f of [READER, WINDOW, SESSION, STATS, RT]) {
    it(f, () => {
      const sql = code(read(f));
      expect(sql.match(/^\s*BEGIN;/gm)).toHaveLength(1);
      expect(sql.match(/^\s*COMMIT;/gm)).toHaveLength(1);
      expect(sql).toMatch(/SET LOCAL lock_timeout = '[12]s';/);
    });
  }
});

describe('the ordinary files take no window and create no table policy', () => {
  it('the reader, session and stats files', () => {
    for (const f of [READER, SESSION, STATS]) {
      expect(read(f)).not.toMatch(/@install-window/);
      expect(code(read(f))).not.toMatch(/CREATE\s+POLICY/i);
    }
  });
  it('the realtime file takes no window', () => {
    expect(read(RT)).not.toMatch(/@install-window/);
  });
});

describe('hand_history: the aliasing reader', () => {
  it('the view keeps the participant rule and aliases every identity column', () => {
    const sql = squash(code(read(READER)));
    const view = sql.slice(sql.indexOf('CREATE OR REPLACE VIEW public.hand_history_for_viewer'));
    expect(view).toContain(
      "WHERE auth.uid() IS NOT NULL AND h.players @> jsonb_build_array(jsonb_build_object('userId', (SELECT auth.uid())::text));"
    );
    for (const col of [
      'players',
      'actions',
      'winners',
      'winners_by_board',
      'hole_cards',
      'showdown',
      'pots',
      'rit_boards',
      'bomb_pot',
      'kill_pot',
      'board',
    ])
      expect(view, col).toContain(
        `public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.${col}) AS ${col}`
      );
    expect(sql).toMatch(
      /REVOKE ALL ON TABLE public\.hand_history_for_viewer FROM PUBLIC, anon, authenticated, service_role;/
    );
  });
  it('the alias needs a secret no browser role can read, and refuses without it', () => {
    const sql = squash(code(read(READER)));
    expect(sql).toMatch(
      /REVOKE ALL ON TABLE public\.ca_hand_alias_secret FROM PUBLIC, anon, authenticated, service_role;/
    );
    const body = squash(functionBodies(read(READER), 'fn_ca_hand_json_for_viewer')[0]);
    expect(body).toContain("RAISE EXCEPTION 'ANONYMOUS_HAND_ALIAS_UNAVAILABLE'");
    expect(body).toContain("md5(v_secret || ':' || p_hand_id::text || ':' || v_uid)");
    expect(body).toContain('v_uid IS DISTINCT FROM v_viewer');
    expect(body).not.toMatch(/is_horse/);
  });
  for (const fn of ['ca_table_review_hands', 'ca_own_hand_history_by_club']) {
    it(`${fn} returns rows through fn_ca_hand_for_viewer, here and in every later redefinition`, () => {
      const bodies = [READER, ...laterThan(READER)].flatMap((f) =>
        functionBodies(read(f), fn).map((b) => [f, b] as const)
      );
      expect(bodies.length).toBeGreaterThan(0);
      for (const [f, b] of bodies) expect(b, f).toContain('public.fn_ca_hand_for_viewer(');
    });
  }
  it('the replaced readers are pinned to the definitions that were read', () => {
    const sql = read(READER);
    expect(sql).toContain(
      '-- @replaces-md5: public.ca_table_review_hands(uuid,uuid[],bigint,integer,text,integer)=55222ae1d3ac93bf642ea3a38bd67640'
    );
    expect(sql).toContain(
      '-- @replaces-md5: public.ca_own_hand_history_by_club(uuid,uuid,integer,integer)=07e2bcbe29c950405c3278127078c63d'
    );
  });
});

describe('session liveness: a token that names its session lives only with that session', () => {
  it('asks auth.sessions whenever a session id is given', () => {
    const body = squash(functionBodies(read(SESSION), 'fn_ca_player_session_live')[0]);
    expect(body).toMatch(
      /WHEN p_session_id IS NULL THEN NOT EXISTS\(SELECT 1 FROM public\.ca_player_session_revocations WHERE user_id=p_user_id\) ELSE EXISTS\(SELECT 1 FROM auth\.sessions WHERE id=p_session_id AND user_id=p_user_id AND \(not_after IS NULL OR not_after>statement_timestamp\(\)\)\) END/
    );
  });
  it('no later redefinition answers alive for a session id without asking auth.sessions', () => {
    for (const f of laterThan(SESSION))
      for (const b of functionBodies(read(f), 'fn_ca_player_session_live')) {
        expect(squash(b), f).toContain('WHEN p_session_id IS NULL');
        expect(squash(b), f).toContain('FROM auth.sessions WHERE id=p_session_id');
      }
  });
});

describe('fn_club_tournament_stats needs a sign-in', () => {
  it('withdraws EXECUTE from PUBLIC and anon', () => {
    expect(squash(code(read(STATS)))).toContain(
      'REVOKE EXECUTE ON FUNCTION public.fn_club_tournament_stats(uuid, integer, integer) FROM PUBLIC, anon;'
    );
  });
  it('no later migration grants it back to anon or PUBLIC', () => {
    for (const f of laterThan(STATS)) {
      const later = squash(code(read(f)));
      expect(later, f).not.toMatch(
        /GRANT (EXECUTE|ALL)[^;]*fn_club_tournament_stats[^;]*TO [^;]*\b(anon|PUBLIC)\b/i
      );
    }
  });
});

describe('table voice and club presence are private channels (20261208204131)', () => {
  it('the database admits only seated, unsilenced players to voice and members to club presence', () => {
    const sql = squash(code(read(RT)));
    for (const [name, fn] of [
      ['seated players use table voice', 'fn_ca_realtime_voice_member'],
      ['seated players signal table voice', 'fn_ca_realtime_voice_member'],
      ['club members see club presence', 'fn_ca_realtime_club_member'],
      ['club members share club presence', 'fn_ca_realtime_club_member'],
    ])
      expect(sql, name).toMatch(
        new RegExp(
          `CREATE POLICY "${name}" ON realtime\\.messages [^;]*public\\.${fn}\\(realtime\\.topic\\(\\)\\)`
        )
      );
    const voice = squash(functionBodies(read(RT), 'fn_ca_realtime_voice_member')[0]);
    expect(voice).toContain('s.left_at IS NULL');
    expect(voice).toContain('t.tournament_id IS NULL');
    expect(voice).toContain('RETURN v_silenced IS FALSE;');
  });
  it('no later migration drops those policies', () => {
    for (const f of laterThan(RT))
      expect(squash(code(read(f))), f).not.toMatch(
        /DROP POLICY (IF EXISTS )?"(seated players use table voice|seated players signal table voice|club members see club presence|club members share club presence)" ON realtime\.messages/
      );
  });
});

describe('the client reads stored hands through the aliasing view', () => {
  /* Every browser read of a stored hand goes through hand_history_for_viewer
     (20261208201041). A direct read of hand_history would return an ordinary
     hand and silently drop an anonymous one once 20261208201147 installs. */
  function sources(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = resolve(dir, entry.name);
      if (entry.isDirectory()) out.push(...sources(p));
      else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(p);
    }
    return out;
  }
  it('no client source reads public.hand_history directly', () => {
    const offenders = sources(resolve(process.cwd(), 'src')).filter((f) =>
      /\.from\(\s*['"`]hand_history['"`]\s*\)/.test(readFileSync(f, 'utf8'))
    );
    expect(offenders).toEqual([]);
  });
});

describe('the browser opens voice and club presence privately and keys presence on a random token', () => {
  const src = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
  it('the browser opens both as private channels', () => {
    expect(src('src/services/VoiceSignalService.ts')).toMatch(
      /channel\(VOICE_CHANNEL_PREFIX \+ this\.tableId, \{\s*config: \{[\s\S]{0,400}?private: true,/
    );
    expect(src('src/services/PresenceService.ts')).toContain(
      "...(channelName.startsWith('club:') ? { private: true } : {}),"
    );
  });
  it('public table channels key presence on a random token, never an account id', () => {
    expect(src('src/services/TableWebSocket.ts')).toContain('presence: { key: this.presenceKey }');
    expect(src('src/services/TableWebSocket.ts')).toContain("randomPresenceKey('viewer')");
    expect(src('src/components/table/RealTimeResultPanel.tsx')).toContain(
      "const key = randomPresenceKey('observer');"
    );
    expect(src('src/components/table/RealTimeResultPanel.tsx')).not.toMatch(
      /presence: \{ key: uid \}/
    );
  });
  it('table voice names peers by a random voice key and announces only a seat (review E2)', () => {
    const voice = src('src/services/VoiceSignalService.ts');
    expect(voice).toContain("readonly voiceKey: string = randomPresenceKey('voice');");
    expect(voice).toContain('presence: { key: this.voiceKey }');
    expect(voice).toContain('channel.track?.({ seat: this.state.seat, joinedAt: Date.now() })');
    expect(voice).not.toMatch(/presence: \{ key: this\.userId \}/);
    expect(voice).not.toMatch(/from: this\.userId/);
  });
});

describe('only the policy file waits for the daily window', () => {
  it('declares the window and the two hot tables it locks', () => {
    const head = read(WINDOW).split('\n').slice(0, 3).join('\n');
    expect(head).toMatch(/^-- @install-window: daily-maintenance$/m);
    expect(head).toMatch(/^-- @locks: public\.table_seats, public\.hand_history$/m);
  });
});

describe('table_seats: another seat at an anonymous table is not readable', () => {
  const sql = squash(code(read(WINDOW)));
  it('a restrictive policy asks fn_ca_seat_identity_visible', () => {
    expect(sql).toMatch(
      /CREATE POLICY seat_identity_stays_anonymous ON public\.table_seats AS RESTRICTIVE FOR SELECT TO authenticated USING \(public\.fn_ca_seat_identity_visible\(table_id, user_id\)\);/
    );
  });
  it('the rule is own seat, a table that is not anonymous, club staff, union overseer, admin or a server job', () => {
    const body = squash(functionBodies(read(WINDOW), 'fn_ca_seat_identity_visible')[0]);
    expect(body).toContain('p_user_id = auth.uid()');
    expect(body).toContain('public.fn_caller_is_engine()');
    expect(body).toMatch(
      /NOT COALESCE\(\(SELECT t\.is_anonymous FROM public\.tables t WHERE t\.id = p_table_id\), false\)/
    );
    expect(body).toContain('fn_ca_is_club_staff(t.club_id, auth.uid())');
    expect(body).not.toMatch(/is_horse/);
  });
  it('no later migration drops it or adds a permissive read that skips it', () => {
    for (const f of laterThan(WINDOW)) {
      const later = squash(code(read(f)));
      expect(later, f).not.toMatch(
        /DROP POLICY (IF EXISTS )?"?seat_identity_stays_anonymous"? ON public\.table_seats/
      );
      expect(later, f).not.toMatch(
        /ALTER TABLE (ONLY )?public\.table_seats DISABLE ROW LEVEL SECURITY/
      );
    }
  });
});

describe('hand_history: an anonymous hand is not readable directly', () => {
  it('a restrictive policy refuses an anonymous hand to a browser role', () => {
    expect(squash(code(read(WINDOW)))).toMatch(
      /CREATE POLICY anonymous_hands_are_read_through_the_viewer ON public\.hand_history AS RESTRICTIVE FOR SELECT TO authenticated USING \(NOT public\.fn_ca_hand_is_anonymous\(players, table_id\)\);/
    );
  });
  it('the participant reader keeps its anonymous hands: it reads with its owner rights', () => {
    /* Production makes every new view security_invoker (trg_new_view_respects_the_caller),
       so without this the restriction above would empty the view of anonymous hands. */
    const sql = squash(code(read(WINDOW)));
    const alter = sql.indexOf(
      'ALTER VIEW public.hand_history_for_viewer SET (security_invoker = false);'
    );
    const policy = sql.indexOf('CREATE POLICY anonymous_hands_are_read_through_the_viewer');
    expect(alter).toBeGreaterThan(-1);
    expect(alter).toBeLessThan(policy);
    for (const f of laterThan(WINDOW))
      expect(squash(code(read(f))), f).not.toMatch(
        /ALTER VIEW public\.hand_history_for_viewer SET \(security_invoker = true\)/
      );
  });
});
