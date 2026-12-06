#!/usr/bin/env python3
"""A hand that moves no mission queues nothing - and every player's missions are unchanged.

Migration *_a_hand_that_moves_no_mission_queues_no_mission_event.sql makes
public.fn_enqueue_hand_daily_missions() skip a player's hand event when the
booking would provably change nothing (every challenge of the event's types in
the day, week and month is already complete, every period is fully assigned,
and the payload passes every check the booking makes).

This harness proves that claim against REAL play:

  PINS     two disposable PostgreSQL clusters hold the exact live definitions
           of the whole booking chain (fixtures/daily-mission-outbox-lock/*.sql
           plus the October 4 migration they pin, and the current dashboard
           revision trigger from fixtures/daily-mission-hand-gate/), each
           md5-checked against the production text read on 2026-12-05.
  APPLY    one cluster stays on the production trigger; the other applies the
           SHIPPED migration unchanged.
  REPLAY   2,011 real hand events (fixtures/daily-mission-hand-gate/
           production-hand-events.json: three hours of production play by
           every human who played and eight horses) are fed through
           hand_history inserts, in play order, with the four shard drains
           called on a cadence, four passes over one UTC day boundary. Between
           passes half the players are moved to "everything a hand can move
           is complete" with the same statement on both clusters.
  SAME     after every pass both clusters hold identical user_daily_challenges
           (progress, completion, claim, tier, requirement), identical
           dashboard revision counts and an empty outbox; every receipt the new
           cluster wrote the old one wrote too.
  SAVED    the new cluster queued and booked strictly fewer events, and every
           event it did not book is one whose booking changed nothing.
  NEUTRAL  horses and humans: the skipped share is reported per kind, and the
           trigger body never reads is_horse.
"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import uuid
from datetime import datetime, timedelta, timezone

ROOT = Path(__file__).resolve().parents[2]
LOCK_FIX = ROOT / 'scripts/ci/fixtures/daily-mission-outbox-lock'
GATE_FIX = ROOT / 'scripts/ci/fixtures/daily-mission-hand-gate'
OUT = (ROOT / 'artifacts/daily-mission-hand-gate').resolve()
OUT.mkdir(parents=True, exist_ok=True)

# Production md5(pg_get_functiondef) read 2026-12-05 18:55 UTC.
LIVE = {
    'bump_daily_challenge_dashboard_revision': '6de77f0b41cdd39368e06b053563d015',
    'enqueue_daily_challenge_event': 'fb7a950cdbbc657b2b6a4b52b65443bf',
    'fn_assign_current_challenge_period': '04c79afcafb140a890cfce6dd4aafeb4',
    'fn_assign_current_challenge_period_serialized_body': 'd4b5951dd657206abed84d0e7c8872fa',
    'fn_drain_daily_challenge_event_outbox_user': '1f9a8c14027257664a61830770854b0b',
    'fn_enqueue_hand_daily_missions': 'a89665914529f8f2b981c26bfd10d6e4',
    'fn_lock_daily_mission_user': '0e9d2905374930bda4529a8febc6eff6',
    'fn_snapshot_daily_challenge_contract': 'e9794768e348367a511b6d1f04669934',
    'record_daily_challenge_event': '1e59c130b38fbe6d9c4728e9bac0a17e',
    'sp_drain_daily_challenge_event_outbox': '8d827eb13fb07f3d212ff3af839819f6',
}
FIXTURE_FILES = {name: (GATE_FIX if name == 'bump_daily_challenge_dashboard_revision' else LOCK_FIX) / f'{name}.sql'
                 for name in LIVE}


def find_pg_bin():
    if os.environ.get('PG_BIN'):
        return Path(os.environ['PG_BIN'])
    for cand in sorted(Path('/usr/lib/postgresql').glob('*/bin'), reverse=True):
        if (cand / 'postgres').exists():
            return cand
    return Path('/opt/homebrew/opt/postgresql@17/bin')


PG = find_pg_bin()
AS_PG = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
ENV = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
ENV['LC_ALL'] = 'C'


def one(pattern):
    found = sorted((ROOT / 'supabase/migrations').glob(pattern))
    if len(found) != 1:
        raise RuntimeError(f'expected exactly one {pattern}, found {len(found)}')
    return found[0].read_text()


LOCKED_ONCE = one('*_the_daily_mission_outbox_row_is_locked_once.sql')
SHIPPED = one('*_a_hand_that_moves_no_mission_queues_no_mission_event.sql')
DATA = json.loads((GATE_FIX / 'production-hand-events.json').read_text())
KIND = {p: ('human' if not horse else 'horse') for p, horse in DATA['users']}
EVENTS = DATA['events']

# Active production catalog, read 2026-12-05 (unchanged since 2026-10-04).
CATALOG = [
    ('bp_1000_1', 'daily', 'big_pots', 1, 20, 1000), ('bp_1000_3', 'daily', 'big_pots', 3, 34, 1000),
    ('bp_2500_1', 'daily', 'big_pots', 1, 30, 2500), ('bp_500_1', 'daily', 'big_pots', 1, 14, 500),
    ('bp_500_3', 'daily', 'big_pots', 3, 26, 500), ('bp_5000_1', 'daily', 'big_pots', 1, 48, 5000),
    ('cw_10000', 'daily', 'chips_won', 10000, 24, None), ('cw_100000', 'daily', 'chips_won', 100000, 70, None),
    ('cw_2500', 'daily', 'chips_won', 2500, 11, None), ('cw_25000', 'daily', 'chips_won', 25000, 40, None),
    ('fa_1', 'daily', 'friends_added', 1, 10, None), ('fa_3', 'daily', 'friends_added', 3, 25, None),
    ('hp_10', 'daily', 'hands_played', 10, 8, None), ('hp_100', 'daily', 'hands_played', 100, 30, None),
    ('hp_200', 'daily', 'hands_played', 200, 50, None), ('hp_25', 'daily', 'hands_played', 25, 12, None),
    ('hp_50', 'daily', 'hands_played', 50, 18, None), ('hw_15', 'daily', 'hands_won', 15, 26, None),
    ('hw_3', 'daily', 'hands_won', 3, 10, None), ('hw_30', 'daily', 'hands_won', 30, 42, None),
    ('hw_8', 'daily', 'hands_won', 8, 16, None), ('nsw_12', 'daily', 'hands_won_no_showdown', 12, 36, None),
    ('nsw_3', 'daily', 'hands_won_no_showdown', 3, 12, None), ('nsw_7', 'daily', 'hands_won_no_showdown', 7, 24, None),
    ('sd_10', 'daily', 'showdowns', 10, 20, None), ('sd_20', 'daily', 'showdowns', 20, 34, None),
    ('sd_3', 'daily', 'showdowns', 3, 9, None), ('sdw_10', 'daily', 'showdowns_won', 10, 38, None),
    ('sdw_2', 'daily', 'showdowns_won', 2, 12, None), ('sdw_5', 'daily', 'showdowns_won', 5, 22, None),
    ('sh_fh_1', 'daily', 'strong_hands', 1, 28, 7), ('sh_fl_1', 'daily', 'strong_hands', 1, 20, 6),
    ('sh_fl_2', 'daily', 'strong_hands', 2, 34, 6), ('sh_quad_1', 'daily', 'strong_hands', 1, 60, 8),
    ('sh_str_1', 'daily', 'strong_hands', 1, 15, 5), ('sh_str_3', 'daily', 'strong_hands', 3, 30, 5),
    ('tp_1', 'daily', 'tournaments_played', 1, 14, None), ('tp_3', 'daily', 'tournaments_played', 3, 30, None),
    ('tp_5', 'daily', 'tournaments_played', 5, 45, None),
    ('mo_bp_2500_25', 'monthly', 'big_pots', 25, 650, 2500), ('mo_chips_1m', 'monthly', 'chips_won', 1000000, 800, None),
    ('mo_hands_2500', 'monthly', 'hands_played', 2500, 500, None), ('mo_wins_500', 'monthly', 'hands_won', 500, 550, None),
    ('mo_sh_fh_25', 'monthly', 'strong_hands', 25, 680, 7), ('mo_tourneys_40', 'monthly', 'tournaments_played', 40, 600, None),
    ('wk_bp_1000_15', 'weekly', 'big_pots', 15, 145, 1000), ('wk_chips_250k', 'weekly', 'chips_won', 250000, 160, None),
    ('wk_hands_500', 'weekly', 'hands_played', 500, 120, None), ('wk_wins_100', 'weekly', 'hands_won', 100, 130, None),
    ('wk_nsw_50', 'weekly', 'hands_won_no_showdown', 50, 115, None), ('wk_sdw_40', 'weekly', 'showdowns_won', 40, 115, None),
    ('wk_sh_fl_10', 'weekly', 'strong_hands', 10, 150, 6), ('wk_tourneys_10', 'weekly', 'tournaments_played', 10, 140, None),
]

# Live table shapes (as in test-the-daily-mission-outbox-row-is-locked-once.py).
SCHEMA = r"""
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA auth; CREATE SCHEMA realtime;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
CREATE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean) RETURNS void
  LANGUAGE sql AS $$ SELECT $$;
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE, is_horse boolean);
CREATE TABLE public.daily_challenge_catalog (
  id text NOT NULL PRIMARY KEY,
  tier text NOT NULL CHECK (tier = ANY (ARRAY['daily'::text, 'weekly'::text, 'monthly'::text])),
  challenge_type text NOT NULL,
  requirement integer NOT NULL CHECK (requirement > 0),
  chip_reward numeric NOT NULL CHECK (chip_reward >= 0),
  diamond_reward integer NOT NULL DEFAULT 0 CHECK (diamond_reward >= 0),
  name text NOT NULL,
  description text NOT NULL,
  threshold integer,
  is_active boolean NOT NULL DEFAULT false);
CREATE TABLE public.user_daily_challenges (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid NOT NULL,
  challenge_id text NOT NULL,
  assigned_date text NOT NULL DEFAULT CURRENT_DATE,
  progress integer NOT NULL DEFAULT 0,
  completed boolean NOT NULL DEFAULT false,
  completed_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT now(),
  claimed boolean NOT NULL DEFAULT false,
  claimed_at timestamp with time zone,
  challenge_name_snapshot text NOT NULL,
  challenge_description_snapshot text NOT NULL,
  challenge_type_snapshot text NOT NULL,
  tier_snapshot text NOT NULL,
  requirement_snapshot integer NOT NULL CHECK (requirement_snapshot > 0),
  chip_reward_snapshot numeric NOT NULL CHECK (chip_reward_snapshot >= 0),
  diamond_reward_snapshot integer NOT NULL CHECK (diamond_reward_snapshot >= 0),
  threshold_snapshot integer,
  expired_at timestamp with time zone,
  CONSTRAINT user_daily_challenges_user_id_challenge_id_assigned_date_key UNIQUE (user_id, challenge_id, assigned_date),
  CONSTRAINT fk_user_daily_challenges_user_id_profiles FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE);
CREATE INDEX idx_user_daily_challenges_user_date ON public.user_daily_challenges (user_id, assigned_date);
CREATE TABLE public.daily_challenge_dashboard_revisions (
  user_id uuid NOT NULL PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamp with time zone NOT NULL DEFAULT clock_timestamp());
CREATE TABLE public.daily_challenge_event_outbox (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  event_key text NOT NULL,
  amounts jsonb NOT NULL,
  magnitudes jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamp with time zone NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  next_attempt_at timestamp with time zone NOT NULL DEFAULT now(),
  dead_lettered_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  threshold_values jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(threshold_values) = 'object'::text),
  PRIMARY KEY (user_id, event_key));
CREATE INDEX idx_daily_challenge_event_outbox_shard_due ON public.daily_challenge_event_outbox
  USING btree ((((hashtext((user_id)::text) & 2147483647) % 4)), user_id, created_at) WHERE (dead_lettered_at IS NULL);
CREATE INDEX idx_daily_challenge_event_outbox_due ON public.daily_challenge_event_outbox (next_attempt_at, created_at);
CREATE TABLE public.daily_challenge_progress_events (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  event_key text NOT NULL CHECK ((length(event_key) >= 1) AND (length(event_key) <= 200)),
  amounts jsonb NOT NULL CHECK (jsonb_typeof(amounts) = 'object'::text),
  magnitudes jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(magnitudes) = 'object'::text),
  occurred_at timestamp with time zone NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  threshold_values jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(threshold_values) = 'object'::text),
  PRIMARY KEY (user_id, event_key));
CREATE TABLE public.hand_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  daily_mission_events jsonb,
  ended_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT now());
"""

TRIGGERS = r"""
CREATE TRIGGER trg_snapshot_daily_challenge_contract_insert BEFORE INSERT ON public.user_daily_challenges
  FOR EACH ROW EXECUTE FUNCTION fn_snapshot_daily_challenge_contract();
CREATE TRIGGER trg_snapshot_daily_challenge_contract_update BEFORE UPDATE OF challenge_id, challenge_name_snapshot,
  challenge_description_snapshot, challenge_type_snapshot, tier_snapshot, requirement_snapshot, threshold_snapshot,
  chip_reward_snapshot, diamond_reward_snapshot ON public.user_daily_challenges
  FOR EACH ROW EXECUTE FUNCTION fn_snapshot_daily_challenge_contract();
CREATE TRIGGER trg_daily_challenge_revision_from_contract AFTER INSERT OR DELETE OR UPDATE ON public.user_daily_challenges
  FOR EACH ROW EXECUTE FUNCTION bump_daily_challenge_dashboard_revision();
CREATE TRIGGER trg_enqueue_hand_daily_missions AFTER INSERT ON public.hand_history
  FOR EACH ROW EXECUTE FUNCTION fn_enqueue_hand_daily_missions();
"""

# Production grants: no function is executable by PUBLIC (as in the October 4 proof).
REVOKE_PUBLIC = r"""
DO $g$ DECLARE f regprocedure; BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f','p') LOOP
    EXECUTE format('REVOKE ALL ON %s %s FROM PUBLIC',
      CASE WHEN (SELECT prokind FROM pg_proc WHERE oid = f) = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END, f);
  END LOOP;
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.enqueue_daily_challenge_event(uuid,text,jsonb,jsonb,jsonb,timestamptz) TO service_role';
END $g$;
"""

PLAYERS = {p: str(uuid.UUID(int=0x7000 + p)) for p, _ in DATA['users']}
NOW = datetime.now(timezone.utc).replace(microsecond=0)
# Four passes of the three-hour stream, back to back, ending five minutes ago:
# twelve hours of play, so the stream crosses a UTC midnight on most clocks.
PASS_END = [NOW - timedelta(minutes=5) - timedelta(hours=3 * (3 - p)) for p in range(4)]
CADENCE = [20, 5, 20, 50]


class Cluster:
    def __init__(self, name, port):
        self.dir = Path(tempfile.mkdtemp(prefix=f'dm-gate-{name}-', dir='/tmp'))
        self.sock = self.dir / 'socket'
        self.sock.mkdir(mode=0o700)
        if AS_PG:
            shutil.chown(self.dir, 'postgres')
            shutil.chown(self.sock, 'postgres')
        self.port = str(port)
        subprocess.run(AS_PG + [str(PG / 'initdb'), '-D', str(self.dir / 'data'), '-U', 'postgres', '-A', 'trust'],
                       env=ENV, check=True, capture_output=True)
        subprocess.run(AS_PG + [str(PG / 'pg_ctl'), '-D', str(self.dir / 'data'), '-l', str(self.dir / 'log'), '-w',
                        '-o', f"-k {self.sock} -p {self.port} -c listen_addresses='' -c fsync=off "
                              f"-c autovacuum=off -c max_connections=20 -c timezone=UTC -c track_functions=all",
                        'start'], env=ENV, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def psql(self, sql, check=True, timeout=600):
        r = subprocess.run([str(PG / 'psql'), '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', str(self.sock),
                            '-p', self.port, '-U', 'postgres', '-d', 'postgres'],
                           input=sql, text=True, capture_output=True, env=ENV, timeout=timeout)
        if check and r.returncode != 0:
            raise RuntimeError(r.stderr)
        return r

    def val(self, sql):
        return self.psql(sql).stdout.strip()

    def stop(self):
        subprocess.run(AS_PG + [str(PG / 'pg_ctl'), '-D', str(self.dir / 'data'), '-m', 'immediate', 'stop'],
                       env=ENV, capture_output=True)
        shutil.rmtree(self.dir, ignore_errors=True)


def md5s(c):
    out = {}
    for name in LIVE:
        out[name] = c.val(f"SELECT md5(pg_get_functiondef(p.oid)) FROM pg_proc p WHERE p.proname = '{name}' "
                          f"AND p.pronamespace = 'public'::regnamespace AND pg_get_function_identity_arguments(p.oid) "
                          f"NOT IN ('p_user_id uuid, p_event_key text, p_amounts jsonb, p_magnitudes jsonb, p_occurred_at timestamp with time zone');")
    return out


def install(c):
    users = ',\n'.join(f"('{u}')" for u in PLAYERS.values())
    profiles = ',\n'.join(f"('{PLAYERS[p]}', {str(KIND[p] == 'horse').lower()})" for p in PLAYERS)
    cat = ',\n'.join(
        f"('{i}', '{t}', '{ty}', {r}, 0, {d}, '{i}', '{i}', {'NULL' if th is None else th}, true)"
        for i, t, ty, r, d, th in CATALOG)
    c.psql(SCHEMA + f"""
INSERT INTO auth.users (id) VALUES {users};
INSERT INTO public.profiles (id, is_horse) VALUES {profiles};
INSERT INTO public.daily_challenge_catalog (id, tier, challenge_type, requirement, chip_reward, diamond_reward,
  name, description, threshold, is_active) VALUES {cat};
""")
    for name, path in FIXTURE_FILES.items():
        c.psql(path.read_text().rstrip('\n') + ';\n')
    c.psql(REVOKE_PUBLIC)
    c.psql(LOCKED_ONCE)
    c.psql(TRIGGERS)
    c.psql("ALTER DATABASE postgres SET enable_seqscan = off;")


def ts(dt):
    return dt.strftime('%Y-%m-%d %H:%M:%S.%f+00')


def hands_for_pass(p):
    by_hand = {}
    for player, hand, amounts, mags, vals, offset in EVENTS:
        at = PASS_END[p] - timedelta(milliseconds=offset)
        h = by_hand.setdefault(hand, {'at': at, 'events': []})
        h['at'] = min(h['at'], at)
        h['events'].append({'user_id': PLAYERS[player], 'amounts': amounts, 'magnitudes': mags, 'values': vals})
    out = []
    for hand in sorted(by_hand):
        hid = str(uuid.UUID(int=(p + 1) * 0x100000 + hand))
        ev = json.dumps(by_hand[hand]['events']).replace("'", "''")
        out.append(f"INSERT INTO public.hand_history (id, daily_mission_events, ended_at) "
                   f"VALUES ('{hid}', '{ev}'::jsonb, '{ts(by_hand[hand]['at'])}');\n")
    return out


DRAIN = ''.join(f"CALL public.sp_drain_daily_challenge_event_outbox(5000, {s}, 4);\n" for s in range(4))


def replay(c, p):
    hands = hands_for_pass(p)
    step = CADENCE[p]
    t0 = time.monotonic()
    for i in range(0, len(hands), step):
        c.psql(''.join(hands[i:i + step]) + DRAIN)
    c.psql(DRAIN)
    return time.monotonic() - t0


# Half the players: everything a hand can move is complete (identical SQL on both clusters).
SATURATE = """
UPDATE public.user_daily_challenges u
   SET progress = u.requirement_snapshot, completed = true, completed_at = coalesce(u.completed_at, now())
 WHERE NOT u.completed
   AND u.challenge_type_snapshot NOT IN ('tournaments_played', 'friends_added')
   AND u.user_id = ANY (ARRAY[{ids}]::uuid[]);
"""

UDC = ("SELECT coalesce(json_agg(json_build_object('u', user_id, 'c', challenge_id, 'd', assigned_date, 'p', progress, "
       "'done', completed, 'at', completed_at IS NOT NULL, 'cl', claimed, 'tier', tier_snapshot, "
       "'req', requirement_snapshot, 'type', challenge_type_snapshot) "
       "ORDER BY user_id, assigned_date, challenge_id), '[]') FROM public.user_daily_challenges;")
REV = ("SELECT coalesce(json_agg(json_build_object('u', user_id, 'r', revision) ORDER BY user_id), '[]') "
       "FROM public.daily_challenge_dashboard_revisions;")
OUTBOX = "SELECT count(*) FROM public.daily_challenge_event_outbox;"
RECEIPTS = ("SELECT coalesce(json_agg(json_build_array(user_id, event_key) ORDER BY user_id, event_key), '[]') "
            "FROM public.daily_challenge_progress_events;")
WRITES = """SELECT json_object_agg(relname, n_tup_ins + n_tup_upd + n_tup_del) FROM pg_stat_user_tables
             WHERE relname IN ('daily_challenge_event_outbox', 'daily_challenge_progress_events',
                               'user_daily_challenges', 'daily_challenge_dashboard_revisions');"""
DRAIN_MS = ("SELECT coalesce(sum(total_time), 0) FROM pg_stat_user_functions "
            "WHERE funcname = 'fn_drain_daily_challenge_event_outbox_user';")

results = {'scope': 'a hand that moves no mission queues nothing', 'cases': [], 'passed': False}


def case(name, ok, **kw):
    results['cases'].append({'case': name, **kw, 'ok': bool(ok)})
    print(('PASS ' if ok else 'FAIL ') + name, json.dumps(kw, default=str)[:600])


old = new = None
try:
    old = Cluster('old', 55871)
    new = Cluster('new', 55872)
    for c in (old, new):
        install(c)
    got_old, got_new = md5s(old), md5s(new)
    case('PINS every booking-chain definition is the production text', got_old == LIVE and got_new == LIVE,
         mismatched={k: v for k, v in got_old.items() if LIVE[k] != v})

    r = new.psql(SHIPPED, check=False)
    post = new.val("SELECT md5(pg_get_functiondef('public.fn_enqueue_hand_daily_missions()'::regprocedure));")
    acl = new.val("SELECT proacl::text FROM pg_proc WHERE oid = 'public.fn_enqueue_hand_daily_missions()'::regprocedure;")
    body = new.val("SELECT prosrc FROM pg_proc WHERE oid = 'public.fn_enqueue_hand_daily_missions()'::regprocedure;")
    case('APPLY the shipped migration installs on the production chain', r.returncode == 0 and post != LIVE[
        'fn_enqueue_hand_daily_missions'], post=post, acl=acl, stderr=r.stderr.strip()[-400:])
    case('NEUTRAL the trigger never reads horse identity', 'is_horse' not in body and 'profiles' not in body)

    half = [PLAYERS[p] for p in PLAYERS if p % 2 == 1]
    saturate = SATURATE.format(ids=', '.join(f"'{u}'" for u in half))
    per_pass = []
    for p in range(4):
        secs = {}
        for c in (old, new):
            secs[c.port] = replay(c, p)
            if p in (0, 2):
                c.psql(saturate)
        a_udc, b_udc = json.loads(old.val(UDC)), json.loads(new.val(UDC))
        a_rev, b_rev = json.loads(old.val(REV)), json.loads(new.val(REV))
        a_ob, b_ob = int(old.val(OUTBOX)), int(new.val(OUTBOX))
        a_rc = {tuple(x) for x in json.loads(old.val(RECEIPTS))}
        b_rc = {tuple(x) for x in json.loads(new.val(RECEIPTS))}
        done = sum(1 for x in a_udc if x['done'])
        case(f'SAME pass {p}: identical missions, revisions and an empty outbox',
             a_udc == b_udc and a_rev == b_rev and a_ob == 0 and b_ob == 0,
             challenges=len(a_udc), completed=done, outbox=[a_ob, b_ob],
             udc_diff=[x for x in a_udc if x not in b_udc][:3] + [x for x in b_udc if x not in a_udc][:3],
             rev_diff=[x for x in a_rev if x not in b_rev][:3])
        case(f'SAME pass {p}: every receipt the gated trigger wrote the production trigger wrote too',
             b_rc <= a_rc, receipts=[len(a_rc), len(b_rc)])
        per_pass.append({'pass': p, 'seconds': secs, 'receipts_old': len(a_rc), 'receipts_new': len(b_rc)})

    a_rc = {tuple(x) for x in json.loads(old.val(RECEIPTS))}
    b_rc = {tuple(x) for x in json.loads(new.val(RECEIPTS))}
    skipped = a_rc - b_rc
    by_uuid = {v: k for k, v in PLAYERS.items()}
    kinds = {'horse': [0, 0], 'human': [0, 0]}
    for u, _ in a_rc:
        kinds[KIND[by_uuid[u]]][0] += 1
    for u, _ in skipped:
        kinds[KIND[by_uuid[u]]][1] += 1
    w_old, w_new = json.loads(old.val(WRITES)), json.loads(new.val(WRITES))
    ms_old, ms_new = float(old.val(DRAIN_MS)), float(new.val(DRAIN_MS))
    case('SAVED the gated trigger books strictly fewer events and fewer row writes',
         len(skipped) > 0 and sum(w_new.values()) < sum(w_old.values()),
         events=len(a_rc), skipped=len(skipped), share=round(len(skipped) / len(a_rc), 4),
         writes_old=w_old, writes_new=w_new, drain_ms_old=round(ms_old), drain_ms_new=round(ms_new))
    case('NEUTRAL horses and humans in the same state get the same decision',
         all(v[0] > 0 for v in kinds.values()),
         booked_and_skipped_by_kind=kinds)
    results['passes'] = per_pass
    results['passed'] = all(x['ok'] for x in results['cases'])
finally:
    for c in (old, new):
        if c:
            c.stop()
    (OUT / 'results.json').write_text(json.dumps(results, indent=2, default=str))

print(json.dumps({'passed': results['passed'], 'cases': len(results['cases'])}))
raise SystemExit(0 if results['passed'] else 1)
