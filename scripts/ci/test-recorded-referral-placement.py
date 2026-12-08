#!/usr/bin/env python3
"""EVERY CLUB JOIN READS THE RECORDED REFERRAL FIRST (2026-12-07).

Runs the real migration 20261207180824 against the real installed bodies of the
join, redeem, claim, referral and signup-chip functions in a throwaway
PostgreSQL. Production is never touched. Commerce admission, notification, the
diamond settlement and the chip payment are boundary stand-ins.

First it proves the defect on the functions as they were (John745: an agent's
invite on record, joined by the welcome chips code with no referral code, placed
under the club owner). Then it installs the migration and proves every door and
both orders of the race between the claim and the join.
"""
import json, os, pathlib, re, shutil, subprocess, tempfile, time

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
SELF = MIG / '20261207180824_every_club_join_reads_the_recorded_referral_first.sql'
LABELS = MIG / '20261207193153_members_who_joined_from_an_invite_read_as_joined.sql'
PG = pathlib.Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
PORT = '55871'
cluster = pathlib.Path(tempfile.mkdtemp(prefix='refp-'))
sock = cluster / 's'
sock.mkdir()
owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
if owner:
    shutil.chown(cluster, 'postgres'); shutil.chown(sock, 'postgres')
env = dict(os.environ, LC_ALL='C', LANG='C')
PSQL = [str(PG / 'psql'), '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', str(sock), '-p', PORT, '-U', 'postgres', '-d', 'postgres']
passed = 0


def run(args, sql=None):
    r = subprocess.run([str(a) for a in args], input=sql, text=True, capture_output=True, env=env, timeout=120)
    if r.returncode != 0:
        raise RuntimeError(r.stdout + r.stderr)
    return r.stdout.strip()


def q(sql):
    return run(PSQL, sql)


def check(name, ok, detail=''):
    global passed
    if not ok:
        raise AssertionError(f'FAIL: {name} {detail}')
    passed += 1
    print(f'PASS: {name}')


def body(file, name):
    """The CREATE FUNCTION statement for `name` exactly as the migration holds it."""
    sql = (MIG / file).read_text()
    start = re.search(r'CREATE OR REPLACE FUNCTION public\.' + name + r'\(', sql)
    if not start:
        raise SystemExit(f'{file} no longer defines {name}')
    tag = re.compile(r'AS (\$\w*\$)').search(sql, start.start())
    end = sql.index(tag.group(1), tag.end()) + len(tag.group(1))
    return sql[start.start():end] + ';'


def uid(n):
    return f'00000000-0000-0000-0000-{n:012d}'


KINGS = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'
UNION = 'fade0000-0000-0000-0000-000000000001'
PRIVATE = '22222222-2222-2222-2222-222222222222'
OWNER, AGENT, AGENT2, FRIEND, LOOSE = uid(1), uid(2), uid(3), uid(4), uid(5)

SCHEMA = f'''
CREATE SCHEMA auth; CREATE SCHEMA extensions; CREATE SCHEMA smarter_private;
CREATE SCHEMA supabase_migrations;
CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY,name text);
CREATE TABLE ca_declared_money_triggers(table_name text,trigger_name text,note text,PRIMARY KEY(table_name,trigger_name));
CREATE TABLE accounting_agreement_history(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,entity_type text,entity_key text,event_type text,observed_at timestamptz DEFAULT clock_timestamp(),transaction_id bigint,actor_id uuid,before_terms jsonb,after_terms jsonb);
CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, created_at timestamptz DEFAULT clock_timestamp(), email_confirmed_at timestamptz DEFAULT now(), raw_app_meta_data jsonb DEFAULT '{{}}');
CREATE TABLE profiles(id uuid PRIMARY KEY, username text, alias text, player_number text, phone text, phone_verified boolean DEFAULT false, email_verified boolean DEFAULT false, is_horse boolean DEFAULT false, referred_by uuid, created_at timestamptz DEFAULT clock_timestamp());
CREATE TABLE clubs(id uuid PRIMARY KEY, club_id int, slug text, name text, owner_id uuid, requires_approval bool DEFAULT false, asset text DEFAULT 'chips', lifecycle_status text DEFAULT 'active', logo_url text, avatar_url text);
CREATE TABLE club_members(club_id uuid, user_id uuid, role text DEFAULT 'player', status text, tier text, rank_level int, orange_ball_status text, chip_balance numeric DEFAULT 0, promo_balance numeric DEFAULT 0, agent_id uuid, invited_by uuid, is_active bool DEFAULT true, membership_lifecycle_status text DEFAULT 'active', departed_at timestamptz, departed_by uuid, departure_reason text, joined_at timestamptz DEFAULT now(), created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), PRIMARY KEY(club_id,user_id));
CREATE TABLE club_assignment_operations(id uuid PRIMARY KEY, club_id uuid, actor_id uuid, destination_user_id uuid, source_user_id uuid, member_user_ids uuid[], created_at timestamptz DEFAULT now());
CREATE TABLE club_entry_feature_flags(key text, enabled bool, rollout_percent int);
CREATE TABLE club_join_idempotency(user_id uuid, request_id uuid, club_id uuid, result jsonb, created_at timestamptz DEFAULT now(), PRIMARY KEY(user_id,request_id));
CREATE TABLE rate_limits(user_id uuid, action text, created_at timestamptz DEFAULT now());
CREATE TABLE agents(id uuid DEFAULT gen_random_uuid(), user_id uuid, club_id uuid, status text, total_players int, active_player_count int, updated_at timestamptz);
CREATE TABLE club_invite_links(code text PRIMARY KEY, club_id uuid, inviter_id uuid, inviter_device_id text, created_at timestamptz DEFAULT now());
CREATE TABLE club_invite_attributions(id uuid DEFAULT gen_random_uuid(), code text, club_id uuid, inviter_id uuid, user_id uuid, status text DEFAULT 'signed_up', block_reason text, fresh_signup boolean DEFAULT false, first_clicked_at timestamptz, claimed_at timestamptz DEFAULT now(), verified_at timestamptz, joined_at timestamptz, device_id text, UNIQUE(user_id,club_id));
CREATE TABLE referrals(id uuid DEFAULT gen_random_uuid(), referrer_id uuid, referee_id uuid UNIQUE, referral_code_used varchar, status varchar DEFAULT 'pending', created_at timestamptz DEFAULT now(), completed_at timestamptz);
CREATE TABLE notifications(recipient uuid, type text, data jsonb);
CREATE TABLE union_clubs(union_id uuid, club_id uuid);
CREATE TABLE sp_signup_welcome_back_awards(user_id uuid PRIMARY KEY, signed_up_at timestamptz, status text, amount numeric, union_id uuid, club_id uuid, op_id uuid, transaction_id uuid, awarded_at timestamptz, email text, phone text, last_error text, failed_at timestamptz, notification_at timestamptz, updated_at timestamptz);
CREATE TABLE ca_signup_bonus_reviews(user_id uuid, decision text);
CREATE TABLE chip_ledger(to_entity_id uuid, to_type text, from_type text, category text, amount numeric, correlation_id uuid, metadata jsonb);
CREATE TABLE ca_bankroll_challenge_entries(user_id uuid PRIMARY KEY, club_id uuid, started_at timestamptz, time_limit_days int, status text, ended_reason text, ended_detail text, ended_at timestamptz);
CREATE TABLE anti_cheat_device_sightings(user_id uuid, device_id text, ip text, user_agent text, first_seen timestamptz, last_seen timestamptz, hits int, PRIMARY KEY(user_id,device_id,ip));
CREATE VIEW smarter_private.sp_real_humans AS SELECT id, username, created_at, phone_verified FROM profiles;
CREATE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION smarter_private.bankroll_challenge_earned_credit(text,text) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
CREATE FUNCTION fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_entry_purchases_frozen() RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_sp_setting(text,numeric) RETURNS numeric LANGUAGE sql AS $$SELECT $2$$;
CREATE FUNCTION fn_sp_player_has_played(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_sp_player_has_received_chips(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_ca_signup_bonus_existing_player(uuid) RETURNS text LANGUAGE sql AS $$SELECT NULL::text$$;
CREATE FUNCTION fn_ca_signup_promo_claim_identity(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT '{{"success":true}}'::jsonb$$;
CREATE FUNCTION fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT jsonb_build_object('success',true,'amount',$5)$$;
CREATE FUNCTION fn_raise_notification(uuid,text,text,text,text,jsonb) RETURNS void LANGUAGE sql AS $$SELECT$$;
CREATE FUNCTION fn_settle_signup_referral(uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT '{{}}'::jsonb$$;
CREATE FUNCTION fn_club_invite_notify(uuid,text,text,text,text,jsonb) RETURNS void LANGUAGE sql AS $$INSERT INTO notifications VALUES($1,$2,$6)$$;
CREATE FUNCTION fn_club_invite_is_exempt(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_club_invite_join_path(uuid,uuid,text) RETURNS text LANGUAGE sql AS $$SELECT '/join'$$;
CREATE FUNCTION fn_club_membership_lock(uuid) RETURNS void LANGUAGE sql AS $$SELECT pg_advisory_xact_lock(hashtextextended($1::text,77431))$$;
CREATE FUNCTION fn_club_membership_count(uuid,uuid DEFAULT NULL) RETURNS int LANGUAGE sql AS $$SELECT count(*)::int FROM club_members WHERE user_id=$1 AND club_id IS DISTINCT FROM $2$$;
CREATE FUNCTION fn_club_membership_cap() RETURNS int LANGUAGE sql AS $$SELECT 10$$;
CREATE FUNCTION fn_ca_commerce_admit(text,uuid,text,text,uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT '{{"allowed":true}}'::jsonb$$;
INSERT INTO profiles(id,username,player_number,created_at) VALUES
 ('{OWNER}','kingfish','1',now()-interval '1 year'),('{AGENT}','rubdznuts','1004114',now()-interval '1 year'),
 ('{AGENT2}','burls','1004115',now()-interval '1 year'),('{FRIEND}','friend','1004116',now()-interval '1 year'),('{LOOSE}','muff','1017563',now()-interval '1 year');
INSERT INTO clubs(id,club_id,slug,name,owner_id,requires_approval) VALUES ('{KINGS}',25450,'kings','KINGS CLUB','{OWNER}',false),('{PRIVATE}',77777,'private','Private Club','{OWNER}',true);
INSERT INTO union_clubs VALUES ('{UNION}','{KINGS}');
INSERT INTO club_members(club_id,user_id,role,status,agent_id,created_at)
 SELECT c, u::uuid, r, 'active', a::uuid, now()-interval '1 year' FROM (VALUES ('{KINGS}'::uuid),('{PRIVATE}'::uuid)) k(c),
 (VALUES ('{OWNER}','owner',NULL),('{AGENT}','super_agent','{OWNER}'),('{AGENT2}','super_agent','{OWNER}'),('{FRIEND}','player','{AGENT}'),('{LOOSE}','player','{OWNER}')) m(u,r,a);
INSERT INTO agents(user_id,club_id,status) SELECT u::uuid, c, 'active' FROM (VALUES ('{KINGS}'::uuid),('{PRIVATE}'::uuid)) k(c), (VALUES ('{OWNER}'),('{AGENT}'),('{AGENT2}')) m(u);
INSERT INTO club_invite_links(code,club_id,inviter_id,inviter_device_id,created_at) VALUES
 ('AGENTAA','{KINGS}','{AGENT}','dev-agent',now()-interval '20 days'),('BURLSBB','{KINGS}','{AGENT2}',NULL,now()-interval '20 days'),
 ('FRNDCCC','{KINGS}','{FRIEND}',NULL,now()-interval '20 days'),('MUFFDDD','{KINGS}','{LOOSE}',NULL,now()-interval '20 days'),
 ('PRVTEEE','{PRIVATE}','{AGENT}',NULL,now()-interval '20 days');
'''

_next = [100]


def player(name, referred_by=None, verified=False):
    _next[0] += 1
    u = uid(_next[0])
    q(f"INSERT INTO auth.users(id,email) VALUES('{u}','{name}@x.test');"
      f"INSERT INTO profiles(id,username,player_number,phone_verified,referred_by) VALUES('{u}','{name}','{2000000 + _next[0]}',{str(verified).lower()},NULL);")
    if referred_by:
        q(f"INSERT INTO referrals(referrer_id,referee_id,referral_code_used) VALUES('{referred_by}','{u}','x'); UPDATE profiles SET referred_by='{referred_by}' WHERE id='{u}';")
    return u


def as_user(u, sql):
    return q(f"SET request.jwt.claim.sub='{u}'; {sql}")


def join(u, club='25450', ref=None):
    r = f"'{ref}'" if ref else 'NULL'
    return json.loads(as_user(u, f"SELECT fn_join_club_atomic('{club}',gen_random_uuid(),{r});"))


def claim(u, code, clicked="now()-interval '2 minutes'", device='NULL'):
    return json.loads(as_user(u, f"SELECT fn_club_invite_claim('{code}',{device},{clicked});"))


def member(u, club=KINGS):
    return json.loads(q(f"SELECT to_jsonb(m) FROM club_members m WHERE club_id='{club}' AND user_id='{u}';"))


def invite(u, club=KINGS):
    return q(f"SELECT status FROM club_invite_attributions WHERE club_id='{club}' AND user_id='{u}';")


def notices(u):
    return int(q(f"SELECT count(*) FROM notifications WHERE data->>'referee_id'='{u}';"))


try:
    run(owner + [PG / 'initdb', '-D', cluster / 'd', '-U', 'postgres', '--auth-local=trust', '--auth-host=reject', '--no-locale', '--encoding=UTF8'])
    run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-l', cluster / 'log', '-o', f"-k {sock} -p {PORT} -c listen_addresses=''", '-w', 'start'])
    q(SCHEMA)
    fixtures = ROOT / 'scripts/ci/fixtures/replacement-boarding'
    pins = {
        'fn_join_club_membership_impl': 'b31effd0156fd162f2420bdf7b4560a7', 'fn_join_club': 'ca1bdbb859127e65be013b2946fca2f1',
        'fn_redeem_club_invite_code': '16f8badbcc4ebf359bbfe478ab3bca83', 'fn_join_club_atomic': '9aacdb3a9a2e083d30141d7d56f0373d',
        # Read from production 2026-12-07 before the migration was written.
        'fn_club_invite_claim': 'ab3abcbd96b403c22ac4b9be5598626e',
        'fn_club_invite_mark_verified': 'ebd22202ac5b86fb28fdfa368d2f2a8b',
        'fn_ca_signup_bonus': 'a5aa30de1c7b8b8675f333435bfea58a',
        'fn_sp_grant_promo_signup_chips': '66678bfe7ae6493329415454c4b39f40',
    }
    for name in ['fn_join_club_membership_impl', 'fn_join_club', 'fn_redeem_club_invite_code', 'fn_join_club_atomic']:
        q((fixtures / (name + '.sql')).read_text())
    q(body('20261202221439_club_invite_notifies_the_inviter_only_on_join.sql', 'fn_club_invite_claim'))
    q(body('20261202221439_club_invite_notifies_the_inviter_only_on_join.sql', 'fn_club_invite_mark_verified'))
    q(body('20261206184148_bankroll_challenge_45_day_cap_and_chip_dumping_rules.sql', 'fn_ca_signup_bonus'))
    q(body('20261203223337_owner_reviews_a_refused_signup.sql', 'fn_sp_grant_promo_signup_chips'))
    q(body('20261019092248_every_confirmed_referral_is_paid_once_and_the_pending_one_co.sql', 'tr_referral_recorded_settles_referral'))
    q('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC; GRANT EXECUTE ON FUNCTION fn_join_club_atomic(text,uuid,text), fn_club_invite_claim(text,text,timestamptz) TO authenticated;')
    for name, digest in pins.items():
        got = q(f"SELECT md5(pg_get_functiondef(oid)) FROM pg_proc WHERE proname='{name}'")
        check(f'{name} under test is the installed production body', got == digest, got)
    q("CREATE TRIGGER on_referral_recorded_settles_referral AFTER INSERT ON referrals FOR EACH ROW WHEN (new.status='pending' AND new.referee_id IS NOT NULL) EXECUTE FUNCTION tr_referral_recorded_settles_referral()")

    print('-- the defect, on the functions as they were')
    john = player('john745', AGENT)
    claim(john, 'AGENTAA')
    join(john)
    check('BEFORE: an invited player joined without a code lands under the owner', member(john)['agent_id'] == OWNER and invite(john) == 'signed_up')
    moved = player('art7274', AGENT2)
    claim(moved, 'BURLSBB')
    join(moved)
    q(f"INSERT INTO club_assignment_operations VALUES(gen_random_uuid(),'{KINGS}','{OWNER}','{OWNER}',NULL,ARRAY['{moved}']::uuid[])")
    nobody = player('walkin')
    join(nobody)
    muffs = player('slowblind', LOOSE)
    claim(muffs, 'MUFFDDD')
    join(muffs)

    print('-- the migration')
    q(SELF.read_text())
    check('the misplaced player is put under the agent on record', member(john)['agent_id'] == AGENT and member(john)['invited_by'] == AGENT and invite(john) == 'joined')
    check('a player staff assigned by hand is not moved', member(moved)['agent_id'] == OWNER)
    check('a player with no referral on record is not moved', member(nobody)['agent_id'] == OWNER and notices(nobody) == 0)
    check('a player invited by somebody who sits under the owner is not touched', member(muffs)['agent_id'] == OWNER and member(muffs)['invited_by'] is None)

    print('-- claim, then join with no code (John745)')
    p = player('claimfirst', AGENT)
    claim(p, 'AGENTAA')
    r = join(p)
    check('the player lands under the agent', member(p)['agent_id'] == AGENT and member(p)['invited_by'] == AGENT)
    check('the invite is marked joined and the inviter is told once', invite(p) == 'joined' and notices(p) == 1 and r['invitation_redeemed'] is True)

    print('-- join with no code, then claim (iTzLiNg0, Stacktheif1)')
    p = player('joinfirst')
    join(p)
    check('with no record yet the owner holds the player', member(p)['agent_id'] == OWNER)
    claim(p, 'AGENTAA')
    check('the claim that lands second places the player', member(p)['agent_id'] == AGENT and invite(p) == 'joined' and notices(p) == 1)

    print('-- the two at the same instant, each order')
    for first, second in (('claim', 'join'), ('join', 'claim')):
        p = player('race' + first)
        stmt = {'claim': "SELECT fn_club_invite_claim('AGENTAA',NULL,now()-interval '2 minutes');", 'join': "SELECT fn_join_club_atomic('25450',gen_random_uuid(),NULL);"}
        a = subprocess.Popen(PSQL, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, env=env)
        a.stdin.write(f"SET request.jwt.claim.sub='{p}'; BEGIN; {stmt[first]} SELECT pg_sleep(1.5); COMMIT;"); a.stdin.close()
        time.sleep(0.6)
        as_user(p, stmt[second])
        if a.wait(30) != 0:
            raise RuntimeError(a.stderr.read())
        check(f'{second} overlapping an uncommitted {first} still lands under the agent', member(p)['agent_id'] == AGENT and invite(p) == 'joined', str(member(p)))

    print('-- a referral ID with no club link')
    p = player('refid', AGENT)
    join(p)
    check('a referral ID places the player under the agent', member(p)['agent_id'] == AGENT)
    p = player('refidlate')
    join(p)
    q(f"INSERT INTO referrals(referrer_id,referee_id,referral_code_used) VALUES('{AGENT}','{p}','1004114')")
    check('a referral recorded just after the join places the player', member(p)['agent_id'] == AGENT)

    print('-- the signup chip doors')
    p = player('bonusdoor', AGENT, verified=True)
    res = json.loads(q(f"SELECT fn_ca_signup_bonus('{p}')"))
    check('the signup bonus makes the player a member under the agent', res['success'] and member(p)['agent_id'] == AGENT, str(res))
    p = player('promodoor', AGENT, verified=True)
    res = json.loads(q(f"SELECT fn_sp_grant_promo_signup_chips('{p}',NULL)"))
    check('the promo signup makes the player a member under the agent', res['success'] and member(p)['agent_id'] == AGENT, str(res))
    p = player('bonusnobody', verified=True)
    q(f"SELECT fn_ca_signup_bonus('{p}')")
    check('the signup bonus with no referral still uses the owner', member(p)['agent_id'] == OWNER)

    print('-- what must not change')
    p = player('friendof', FRIEND)
    claim(p, 'FRNDCCC'); join(p)
    check("a friend's invite lands under the friend's own agent", member(p)['agent_id'] == AGENT and member(p)['invited_by'] == FRIEND)
    p = player('plain')
    join(p)
    check('no referral means the club owner', member(p)['agent_id'] == OWNER and member(p)['invited_by'] is None)
    p2 = player('settled')
    join(p2)
    q(f"UPDATE club_members SET created_at=now()-interval '2 hours' WHERE user_id='{p2}'")
    res = claim(p2, 'AGENTAA', clicked='now()')
    check('a settled member opening a link is not moved', res['status'] == 'already_member' and member(p2)['agent_id'] == OWNER)
    q(f"INSERT INTO referrals(referrer_id,referee_id,referral_code_used) VALUES('{AGENT}','{p2}','x')")
    check('a late referral does not move a settled member', member(p2)['agent_id'] == OWNER)
    p = player('staffed')
    join(p)
    q(f"INSERT INTO club_assignment_operations VALUES(gen_random_uuid(),'{KINGS}','{OWNER}','{OWNER}',NULL,ARRAY['{p}']::uuid[])")
    claim(p, 'AGENTAA')
    check('a player staff placed under the owner stays there', member(p)['agent_id'] == OWNER)
    p = player('firstwins', AGENT2)
    join(p)
    claim(p, 'AGENTAA')
    check('the first referrer keeps the player', member(p)['agent_id'] == AGENT2)
    p = player('explicit', AGENT2)
    join(p, ref='1004114')
    check('an explicit club link still decides over an older platform referral', member(p)['agent_id'] == AGENT and member(p)['invited_by'] == AGENT)
    p = player('selfdev')
    res = claim(p, 'AGENTAA', device="'dev-agent'")
    join(p)
    check('a blocked self-referral places nobody', res['status'] == 'blocked' and member(p)['agent_id'] == OWNER and invite(p) == 'blocked')
    p = player('selfdevlate')
    join(p)
    claim(p, 'AGENTAA', device="'dev-agent'")
    check('a blocked self-referral claimed after the join places nobody', member(p)['agent_id'] == OWNER and invite(p) == 'blocked')
    p = player('approval', AGENT)
    join(p, club='77777')
    check('a platform referral places but never admits past approval', member(p, PRIVATE)['status'] == 'pending' and member(p, PRIVATE)['agent_id'] == AGENT)
    p = player('approved')
    claim(p, 'PRVTEEE'); join(p, club='77777')
    check('a claimed club invite admits, as it always has', member(p, PRIVATE)['status'] == 'active' and member(p, PRIVATE)['agent_id'] == AGENT)
    print('-- join first, verify the phone afterwards (Luvtasuck, BarryWhite)')

    def verify(u, phone):
        q(f"UPDATE profiles SET phone='{phone}', phone_verified=true WHERE id='{u}'; SELECT fn_club_invite_mark_verified('{u}');")

    def verified_at(u):
        return q(f"SELECT verified_at IS NOT NULL FROM club_invite_attributions WHERE user_id='{u}'") == 't'

    q(f"UPDATE profiles SET phone='+1 312 555 0100', phone_verified=true WHERE id='{AGENT}'")
    early = player('jointhenverify', AGENT)
    claim(early, 'AGENTAA'); join(early); verify(early, '3125550111')
    check('BEFORE: verifying after the join is not counted', invite(early) == 'joined' and not verified_at(early))
    check('BEFORE: the label of a member who joined with no code is stale', invite(muffs) == 'signed_up')
    waiting = player('neverjoined')
    claim(waiting, 'AGENTAA')
    homes = "SELECT md5(string_agg(user_id||':'||coalesce(agent_id::text,'')||':'||coalesce(invited_by::text,''),',' ORDER BY club_id,user_id)) FROM club_members"
    before, told = q(homes), q('SELECT count(*) FROM notifications')
    q(LABELS.read_text())
    check('the member who joined reads joined, from when they joined', invite(muffs) == 'joined' and q(f"SELECT a.joined_at=m.joined_at FROM club_invite_attributions a JOIN club_members m USING(club_id,user_id) WHERE a.user_id='{muffs}'") == 't')
    check('the player who joined then verified is counted', invite(early) == 'joined' and verified_at(early))
    check('a player who never joined is not called joined', invite(waiting) == 'signed_up')
    check('the correction moves nobody and tells nobody', q(homes) == before and q('SELECT count(*) FROM notifications') == told)
    p = player('newjoinverify', AGENT)
    claim(p, 'AGENTAA'); join(p); verify(p, '3125550122')
    check('a new player who joins then verifies is counted', invite(p) == 'joined' and verified_at(p) and member(p)['agent_id'] == AGENT)
    p = player('verifythenjoin', AGENT)
    claim(p, 'AGENTAA'); verify(p, '3125550133')
    check('a player who verifies first still reads verified', invite(p) == 'verified' and verified_at(p))
    join(p)
    check('and then joined', invite(p) == 'joined' and verified_at(p) and member(p)['agent_id'] == AGENT)
    p = player('samephone', AGENT)
    claim(p, 'AGENTAA'); join(p); verify(p, '312-555-0100')
    check('the same-phone check reads a joined invite too', invite(p) == 'blocked' and not verified_at(p))

    check('BEFORE: a blocked late invite still has a commission upline', member(p)['agent_id'] == AGENT)
    legacy = player('legacy-proof')
    claim(legacy,'AGENTAA')
    as_user(legacy, f"BEGIN; SELECT fn_join_club_atomic('25450',gen_random_uuid(),NULL); "
            f"INSERT INTO accounting_agreement_history(entity_type,entity_key,event_type,transaction_id,actor_id,before_terms,after_terms) "
            f"VALUES('club_members','{KINGS}:{legacy}','UPDATE',txid_current(),'{legacy}',"
            f"jsonb_build_object('role','player','agent_id','{OWNER}'),jsonb_build_object('role','player','agent_id','{AGENT}')); COMMIT;")
    ambiguous = player('legacy-unproven'); claim(ambiguous, 'AGENTAA'); join(ambiguous)
    q((MIG / '20261207224828_prepare_automatic_referral_placement_receipts.sql').read_text())
    window_source = (MIG / '20261207224942_connect_blocked_invites_to_their_automatic_placements.sql').read_text()
    # The native production-schema rehearsal omits Supabase's private deploy history.
    q('CREATE DATABASE referral_snapshot TEMPLATE postgres')
    snapshot = PSQL[:-1] + ['referral_snapshot']
    run(snapshot, 'DROP SCHEMA supabase_migrations CASCADE')
    run(snapshot, window_source)
    check('the unmodified window migration installs without deployment history', run(snapshot, "SELECT convalidated FROM pg_constraint WHERE conname='club_referral_placements_membership_fkey'") == 't')
    q(window_source)
    check('the membership trigger has a purpose in the money-trigger register', q("SELECT count(*) FROM ca_declared_money_triggers WHERE table_name='club_members' AND trigger_name='forget_replaced_referral' AND length(note)>30") == '1')


    def receipt(u, club=KINGS):
        return q(f"SELECT referrer_id FROM smarter_private.club_referral_placements WHERE club_id='{club}' AND user_id='{u}'")

    def staff_assign(u, agent):
        q(f"UPDATE club_members SET agent_id='{agent}' WHERE user_id='{u}' AND club_id='{KINGS}';"
          f"INSERT INTO club_assignment_operations VALUES(gen_random_uuid(),'{KINGS}','{OWNER}','{agent}',NULL,ARRAY['{u}']::uuid[])")

    def invited(name, code='AGENTAA'):
        u = player(name)
        claim(u, code); join(u)
        return u

    check('a legacy join with matching transaction evidence is seeded', receipt(legacy) == AGENT)
    check('a legacy member without positive proof is never guessed', not receipt(ambiguous))
    verify(legacy, '3125550100')
    check('a proven historical placement is revoked if the phone is refused', member(legacy)['agent_id'] == OWNER)
    p = invited('changed-away-and-back')
    q(f"UPDATE club_members SET agent_id='{AGENT2}' WHERE club_id='{KINGS}' AND user_id='{p}'; UPDATE club_members SET agent_id='{AGENT}' WHERE club_id='{KINGS}' AND user_id='{p}'")
    verify(p,'3125550100')
    check('a superseded receipt cannot move an independently restored upline', not receipt(p) and member(p)['agent_id'] == AGENT)
    p = invited('late-refusal')
    check('automatic assignment records its source', receipt(p) == AGENT)
    before = member(p)
    verify(p, '3125550100')
    after = member(p)
    check('late refusal removes the refused automatic agent', invite(p) == 'blocked' and after['agent_id'] == OWNER and after['invited_by'] is None and not receipt(p))
    check('the membership and chip balances survive refusal', all(before[k] == after[k] for k in ('status', 'role', 'joined_at', 'chip_balance', 'promo_balance')))
    verify(p, '3125550100')
    check('a repeated verification makes no further change', member(p) == after)

    p = player('early-refusal')
    claim(p, 'AGENTAA'); verify(p, '3125550100'); join(p)
    check('a prejoin refusal produces the same upline', invite(p) == 'blocked' and member(p)['agent_id'] == OWNER and not receipt(p))
    for agent in (AGENT, AGENT2, OWNER):
        p = invited('staff-' + str(agent[-1]))
        staff_assign(p, agent); verify(p, '3125550100')
        check('explicit staff destination survives, including the same agent: ' + str(agent[-1]), member(p)['agent_id'] == agent)

    q(f"UPDATE profiles SET phone='3125550155' WHERE id='{FRIEND}'")
    p = invited('invited-by-player', 'FRNDCCC')
    check('ordinary inviter is recorded independently from their upline', member(p)['agent_id'] == AGENT and receipt(p) == FRIEND)
    verify(p, '3125550155')
    check('refusal also removes an ordinary inviter’s inherited upline', member(p)['agent_id'] == OWNER)

    p = player('independent-referral', AGENT2)
    join(p, ref='1004114'); verify(p, '3125550100')
    check('an independent referral supplies the replacement agent', member(p)['agent_id'] == AGENT2 and receipt(p) == AGENT2)
    p = player('independent-same-upline', FRIEND)
    join(p, ref='1004114'); verify(p, '3125550100')
    check('an independent referral to the same agent keeps that agent under its own source', member(p)['agent_id'] == AGENT and receipt(p) == FRIEND)

    p = invited('promoted')
    q(f"UPDATE club_members SET role='super_agent' WHERE club_id='{KINGS}' AND user_id='{p}'")
    verify(p, '3125550100')
    check('verification cannot restructure a promoted agent', member(p)['agent_id'] == AGENT)

    p = invited('exempt')
    q(f"CREATE OR REPLACE FUNCTION fn_club_invite_is_exempt(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='{p}'::uuid $$")
    verify(p, '3125550100')
    check('the existing exemption still counts a verified invitation', invite(p) == 'joined' and verified_at(p) and member(p)['agent_id'] == AGENT)
    p = invited('distinct-phone'); verify(p,'3125550177')
    check('a distinct phone keeps the original automatic assignment', invite(p) == 'joined' and receipt(p) == AGENT and member(p)['agent_id'] == AGENT)

    for name, door in [('signup', 'fn_ca_signup_bonus'), ('promo', 'fn_sp_grant_promo_signup_chips')]:
        p = player('placement-' + name, AGENT, verified=True)
        payout = q(f"UPDATE profiles SET phone_verified=true WHERE id='{p}'; SELECT {door}('{p}'" + (',NULL)' if name == 'promo' else ')'))
        check('an actual ' + name + ' membership insert records its source', receipt(p) == AGENT, payout)
        join(p, ref='1004114')
        verify(p, '3125550100')
        check('the ' + name + ' membership loses only the refused upline', member(p)['agent_id'] == OWNER)
    p = player('late-record'); join(p); claim(p,'AGENTAA')
    verify(p,'3125550100')
    check('a referral claim arriving after the join also releases its placement', member(p)['agent_id'] == OWNER)
    for first, second in (('join','verify'), ('verify','join'), ('claim','verify'), ('verify','claim')):
        p = player('overlap-' + first + second)
        if 'join' in (first,second):
            claim(p,'AGENTAA')
        ops = {'join': "SELECT fn_join_club_atomic('25450',gen_random_uuid(),NULL);",
               'claim': "SELECT fn_club_invite_claim('AGENTAA',NULL,now()-interval '2 minutes');",
               'verify': f"UPDATE profiles SET phone='3125550100',phone_verified=true WHERE id='{p}'; SELECT fn_club_invite_mark_verified('{p}');"}
        process = subprocess.Popen(PSQL,stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,text=True,env=env)
        process.stdin.write(f"SET request.jwt.claim.sub='{p}'; BEGIN; {ops[first]} SELECT pg_sleep(1.5); COMMIT;")
        process.stdin.close(); time.sleep(0.6)
        as_user(p, ops[second])
        if process.wait(30) != 0:
            raise RuntimeError(process.stderr.read())
        if 'claim' in (first,second):
            join(p)
        check(f'{second} overlapping an uncommitted {first} preserves a same-phone block and owner fallback', invite(p)=='blocked' and member(p)['agent_id']==OWNER)
    check('browser roles cannot read or write automatic placement receipts', q("SELECT has_table_privilege('authenticated','smarter_private.club_referral_placements','SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('anon','smarter_private.club_referral_placements','SELECT,INSERT,UPDATE,DELETE')") == 'f')

    bad = run(PSQL + ['-c', "SELECT count(*) FROM club_members m JOIN clubs c ON c.id=m.club_id WHERE m.agent_id=m.user_id"])
    check('nobody is their own upline', bad == '0')
    print(f'recorded referral placement: {passed} checks passed')
finally:
    subprocess.run(owner + [str(PG / 'pg_ctl'), '-D', str(cluster / 'd'), '-m', 'immediate', 'stop'], capture_output=True)
    shutil.rmtree(cluster, ignore_errors=True)
