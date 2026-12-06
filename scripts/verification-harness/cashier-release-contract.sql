\set ON_ERROR_STOP on

-- Read-only post-deploy canary. It verifies the contracts the browser depends
-- on, not merely that similarly named objects exist.
BEGIN;
SET TRANSACTION READ ONLY;

DO $cashier_contract$
DECLARE
  v_contract jsonb;
  v_item jsonb;
  v_oid oid;
  v_actual_hash text;
  v_missing text;
  v_request_source text;
  v_telemetry_source text;
  v_telemetry_oid oid;
  v_private_contract jsonb;
  v_actual_owner text;
  v_security_definer boolean;
  v_search_path_pinned boolean;
  v_columns text[];
  v_promo_tickets_installed boolean;
  v_promo_returns_installed boolean;
  v_promo_all_sources_installed boolean;
  v_promo_hardening_installed boolean;
  v_owner_claims_installed boolean;
  v_owner_principal_installed boolean;
  v_promo_exit_source text;
  v_funded_return_source text;
BEGIN
  SELECT string_agg(required.version, ', ' ORDER BY required.version)
  INTO v_missing
  FROM (
    VALUES
      ('20260830235990'),
      ('20260831235990'),
      ('20260831235991'),
      ('20260831235992'),
      ('20260906093024'),
      ('20260923150831'),
      ('20261004124327'),
      ('20261006022835'),
      ('20261101222103'),
      ('20261102201013')
  ) AS required(version)
  WHERE NOT EXISTS (
    SELECT 1
    FROM supabase_migrations.schema_migrations applied
    WHERE applied.version = required.version
  );
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'cashier migration versions missing: %', v_missing;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261004124327'
       AND name = 'cashier_authority_and_retry_keys_are_exact'
  ) THEN
    RAISE EXCEPTION 'cashier authority migration history name drift';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261006022835'
       AND name = 'a_chip_request_tells_its_approver'
  ) THEN
    RAISE EXCEPTION 'cashier request-notification migration history name drift';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261017001657'
       AND name = 'a_deleted_account_leaves_every_club_and_every_list'
  ) THEN
    RAISE EXCEPTION 'cashier deleted-account directory migration history drift';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc
     WHERE oid = to_regprocedure('public.fn_cashier_recovery_receipts(uuid,uuid[],text[])')
       AND pg_get_userbyid(proowner) = 'postgres' AND provolatile = 's'
  ) THEN
    RAISE EXCEPTION 'cashier original receipt recovery posture drift';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid=to_regprocedure('public.fn_cashier_conservation_report(uuid)') AND pg_get_userbyid(proowner)='postgres' AND provolatile='s') THEN
    RAISE EXCEPTION 'cashier accounting report posture drift';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261019185853'
       AND name = 'new_clubs_reconcile_player_wallets_from_their_journal_origin'
  ) THEN
    RAISE EXCEPTION 'cashier conservation origin migration history drift';
  END IF;

  -- The destination-aware reclaim and movement-only history are one installed
  -- contract; the later self-claim exception is its only accepted successor.
  IF NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261027160320'
       AND name = 'cashier_claim_destination_and_movement_history'
  ) OR NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261027164937'
       AND name = 'agents_reclaim_from_their_own_wallets_at_any_time'
  ) THEN
    RAISE EXCEPTION 'cashier reclaim and movement history migration history drift';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261029065153'
       AND name = 'club_promo_send_names_its_journal_source_column'
  ) THEN
    RAISE EXCEPTION 'cashier club promo journal source migration history drift';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261112050118'
       AND name = 'agent_promo_sends_are_capped_at_fifty_chips_per_downline_in_'
       AND cardinality(statements) = 1
       AND md5(statements[1]) = '9042963b7c0aedf2e656377cf83c93e5'
  ) THEN
    RAISE EXCEPTION 'cashier shared promo limit migration history drift';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261112204754'
       AND name = 'promo_tickets_batch_allowance_receipts_and_redeem_names_its_'
       AND cardinality(statements) = 1
       AND md5(statements[1]) = '8d1ecb9da84062ffccc1dcd97d7c761d'
  ) THEN
    RAISE EXCEPTION 'cashier promo ticket receipt migration history drift';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261112235138'
       AND name = 'a_replayed_promo_ticket_cancel_names_its_promo_wallet'
       AND cardinality(statements) = 1
       AND md5(statements[1]) = '18080405ffb48a82e323e59d9ffe8d3d'
  ) THEN
    RAISE EXCEPTION 'cashier promo ticket cancel migration history drift';
  END IF;

  -- 2026-11-15: the installed successors the re-pinned bodies below come from.
  -- 163238, 171135 and 20261115001816 are files in this repo; 174204 and 174518 are World Hub
  -- PR #2841 (shared database), kept byte for byte in
  -- scripts/ci/fixtures/world-hub-cashier-migrations-20261114.json. Each
  -- md5 is of the statement production recorded under that version.
  IF NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261114163238'
       AND name = 'test_accounts_and_extra_members_leave_the_poker_arena'
       AND cardinality(statements) = 1
       AND md5(statements[1]) = '2be4aaca06ce2649730244b8ea653869'
  ) OR NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261114171135'
       AND name = 'cashier_history_club_book_reads_by_index_per_type_group'
       AND cardinality(statements) = 1
       AND md5(statements[1]) = '79a151959d3a30b346f1b9dd68f454ff'
  ) OR NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261114174204'
       AND name = 'agent_promo_daily_cap'
       AND cardinality(statements) = 1
       AND md5(statements[1]) = '0c527490dbcd864cc9004ad1c6644e4d'
  ) OR NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261114174518'
       AND name = 'cashier_history_names_the_union_or_club_that_sent'
       AND cardinality(statements) = 1
       AND md5(statements[1]) = '91a27c8751992e6f60ad6ba1ec7756fe'
  ) OR NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261115001816'
       AND name = 'member_history_promo_allowance_as_of_send'
       AND cardinality(statements) = 1
       AND md5(statements[1]) = 'b4330bff195e8470d5a0a80e773d7e1c'
  ) OR NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261115011401'
       AND name = 'member_history_player_and_funding_filters'
       AND cardinality(statements) = 1
       AND md5(statements[1]) = 'de44c8ff76be374c742965f07c77d7cc'
  ) OR NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261115020001'
       AND name = 'member_history_classifies_cashier_tickets_and_union_promo_fu'
       AND cardinality(statements) = 1
       AND md5(statements[1]) = '341fe86fea8a945b820c036ea62135ea'
  ) OR NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261115062830'
       AND name = 'filter_club_transaction_history_by_funding_wallet'
       AND cardinality(statements) = 1
       AND md5(statements[1]) = '488ab5c5df115126e38c8f46abb2cca9'
  ) THEN
    RAISE EXCEPTION 'cashier 2026-11-14 successor migration history drift';
  END IF;

  -- Promo source successors are queued independently of this client. Keep the
  -- exact previous bodies until their own atomic migration history exists;
  -- afterward accept only the qualified successor, never either body blindly.
  SELECT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261116154719'
  ) INTO v_promo_tickets_installed;
  IF v_promo_tickets_installed AND NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261116154719'
       AND name = 'promo_tickets_require_cashable_wallets_and_keep_entry_source'
       AND cardinality(statements) = 1
       AND md5(statements[1]) = 'bb4501db1780b6992705abd68dab5475'
  ) THEN
    RAISE EXCEPTION 'cashier promo tickets successor migration history drift';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261116154841'
  ) INTO v_promo_returns_installed;
  IF v_promo_returns_installed AND NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261116154841'
       AND name = 'expired_and_departed_promo_principal_returns_to_its_original'
       AND cardinality(statements) = 1
       AND md5(statements[1]) = 'c6c6598be04765d7bb2e165d4762028a'
  ) THEN
    RAISE EXCEPTION 'cashier promo returns successor migration history drift';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261124004000'
  ) INTO v_promo_all_sources_installed;
  IF v_promo_all_sources_installed AND NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261124004000'
       AND name = 'promo_wallet_sends_follow_promo_chip_rules'
       AND cardinality(statements) = 1
       AND md5(statements[1]) = '7136cfa91bb173dc0556b2a2352508a5'
  ) THEN
    RAISE EXCEPTION 'cashier promo all-sources successor migration history drift';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261124042000'
  ) INTO v_promo_hardening_installed;
  IF v_promo_hardening_installed AND NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261124042000'
       AND name = 'harden_promo_wallet_invariants'
       AND cardinality(statements) = 1
       AND md5(statements[1]) = '6687b7534bcb35ee6624e016e0cc414a'
  ) THEN
    RAISE EXCEPTION 'cashier promo hardening successor migration history drift';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261126030501'
       AND name = 'chip_mints_bind_to_the_selected_club_or_union_bank'
  ) THEN
    RAISE EXCEPTION 'cashier bank-target mint migration history missing';
  END IF;

  SELECT EXISTS (
    SELECT FROM supabase_migrations.schema_migrations WHERE version = '20261206045003'
  ) INTO v_owner_claims_installed;
  IF v_owner_claims_installed AND NOT EXISTS (
    SELECT FROM supabase_migrations.schema_migrations
     WHERE version = '20261206045003'
       AND name = 'owner_wallet_claims_settle_available_chips'
       AND cardinality(statements) = 1
       AND md5(statements[1]) = 'b0a1a29368ef9fcc2854b3ce846dd81f'
  ) THEN
    RAISE EXCEPTION 'cashier owner claim migration history drift';
  END IF;

  SELECT EXISTS (SELECT FROM supabase_migrations.schema_migrations WHERE version = '20261206070000')
    INTO v_owner_principal_installed;
  IF v_owner_principal_installed AND (NOT v_owner_claims_installed OR NOT EXISTS (
    SELECT FROM supabase_migrations.schema_migrations
     WHERE version = '20261206070000'
       AND name = 'owner_promo_principal_returns_to_its_original_fund'
       AND cardinality(statements)=1 AND md5(statements[1])='1da4133c1100069727b70ea1667cf3a8'
  )) THEN
    RAISE EXCEPTION 'owner original promo principal migration history drift';
  END IF;

  v_contract := jsonb_build_array(
    jsonb_build_object(
      'signature', 'public.fn_club_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid)',
      -- Qualified 160320 destination/credit/replay body with only the 164937
      -- actor=holder exception; all three agent tiers passed native proof.
      'hash', '54450c4c6f5e6ca4d3b7804a669bf0cc',
      'promo_successor_version', '20261116154841',
      'promo_successor_hash', 'ed52d9c36de610678fcd443acbeb8191',
      'owner_claim_successor_hash', '3a20185a5c5aa82c015fc9fe122bb84b',
      'owner', 'postgres'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashier_history_feed(uuid,text,text,timestamp with time zone,timestamp with time zone,uuid,text,timestamp with time zone,uuid,integer)',
      -- Installed 160320: server-scoped chip movements, including paging/export.
      -- Then patched in place by World Hub 20261114174518 (sender names for a
      -- union or club; World Hub PR #2841, scripts/ci/fixtures/
      -- world-hub-cashier-migrations-20261114.json) and by 20261114171135
      -- (#10834/#10849, club book reads each type group by its own index),
      -- which made a26c9b5097203fdc0b3109bd649ddec1; then by 20261115001816
      -- (#10883, a member's promo allowance as of each send; its guard requires
      -- a26c9b50 and its two anchors added to a26c9b50 gave 5fb4cd6e exactly);
      -- then by 20261115011401 (member history player and funding filters;
      -- its guard requires 5fb4cd6ebe8ed1005a38db1de36efab0).
      -- 20261115020001 added the union promo member filter to that feed.
      -- 20261115062830 adds the qualified club-wide funding filter; 160320's proof
      -- line keeps the earlier hash dad4d92ef739f520d0c512c9950d5c62.
      'hash', '926853d2cd2082737ab82c8a562b8534',
      'promo_successor_version', '20261124004000',
      'promo_successor_hash', '35bbd530c2b26b74443b56ecbc8d064b',
      'owner', 'postgres'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashier_history_summary(uuid,text,text,timestamp with time zone,timestamp with time zone,uuid)',
      'hash', 'cf02a67ac0d71d5e0db7c84a5b224f23',
      'owner', 'postgres'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashier_conservation_report(uuid)',
      -- Installed 20261019185853 retains the sealed-day and bank-entity
      -- contracts and reconciles new-club wallets from their journal origin.
      -- scripts/ci/test-new-club-conservation-origin-postgres.py qualifies
      -- the exact installed definition, legacy equivalence and refusals.
      -- Retired predecessors and unknown definitions must fail closed.
      'hash', '617a6a58c41f8a1f204e3438d6ea2a4c'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashier_recovery_receipts(uuid,uuid[],text[])',
      'hash', 'c4cf363fde8d283e3163baf5391ce87e'
    ),
    jsonb_build_object(
      'signature', 'public.fn_agent_wallet_claim_back(uuid,uuid,numeric,text,uuid)',
      'hash', '85976e86092390fb1950b8ed31c36c0d'
    ),
    jsonb_build_object(
      'signature', 'public.fn_agent_wallet_send(uuid,uuid,numeric,text,text,uuid)',
      -- The launch hardening wrapper claims the global exact-intent lock before
      -- entering the retained agreement, hierarchy and money-row lock order.
      'hash', 'c6c14eb18feb9a645a7aa2ffad3cf6f1'
    ),
    jsonb_build_object(
      'signature', 'public.fn_request_chips(uuid,numeric,text,uuid)',
      'hash', '1ec88991eae29ca25812490c742ae906'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashier_batch_transfer(uuid,text,jsonb,uuid)',
      -- Installed 20261016024912 binds the explicitly selected source and
      -- destination wallets. Qualified full definition read back live.
      'hash', '859bb844228d65085bf134c4dbd8b32b',
      'promo_successor_version', '20261116154719',
      'promo_successor_hash', '69cfd09ce2eb7f7d5ae80f53c2c3b584'
    ),
    jsonb_build_object(
      'signature', 'public.fn_club_cashier_members_page_v3(uuid,integer,uuid,integer)',
      -- Re-pinned 2026-09-03. The body changed for a REASON, not by drift:
      -- 20260903035252 wrapped the flag as
      --   (public.fn_can_see_horse_flag(p_club_id) AND COALESCE(m.is_horse,false))
      -- because v2 masked the horse flag and this paged v3, written after it,
      -- did not - so the same data leaked through the newer door to anyone
      -- ca_can_view_club_finances admits, SUPER_AGENT included.
      -- The migration was applied to production but never committed, so this
      -- pin was left naming a body that no longer existed and Post-Deploy E2E
      -- failed on it every run. The migration is committed alongside this.
      -- Every OTHER hash in this file was re-checked against production at the
      -- same time and all five still match.
      -- 20261115020001 added the union promo member filter to that feed.
      -- Re-pinned 2026-11-15: 20261114163238 (#10832) replaced the body so the
      -- roster leaves out reserved certification identities
      -- (fn_ca_reserved_certification_identity); earlier pin 69233cd46670fbc2989173f6ba9f4328.
      'hash', 'b072ac22fbf78aac0e13dc8160d17d31'
    ),
    jsonb_build_object(
      'signature', 'public.fn_issue_tournament_ticket(uuid,uuid,numeric,text,text)',
      'hash', 'a8a8a18f4ee84e0b2e147ebdc380e5d1'
    ),
    -- Active Cashier authority and globally exact retry keys.
    -- 20261021183705 made the raw hierarchy predicates private. Browsers and
    -- RLS reach them only through these caller-bound wrappers.
    jsonb_build_object(
      'signature', 'public.fn_club_viewer_cashier_scope(uuid)',
      'hash', 'eeccecf423aec1a64eb320b7cb5fd477'
    ),
    jsonb_build_object(
      'signature', 'public.fn_club_viewer_can_transact(uuid,uuid)',
      'hash', '4aae2a2d5d0a3c13b2f9d6b6eac9f711'
    ),
    jsonb_build_object(
      'signature', 'public.fn_club_cashier_members(uuid)',
      'hash', '052a7ade475196368af0e465417f23eb',
      -- 20261021172828 lets an agent fund their own player wallet; its exact
      -- committed definition is the only accepted successor.
      'replacement_hash', '946866fcc1e0dc2e402acb514dfe86f6'
    ),
    jsonb_build_object(
      'signature', 'public.fn_club_trade_ledger(uuid,integer,integer)',
      -- Pin the full pg_get_functiondef fingerprint. The first launch repair
      -- accidentally copied md5(prosrc) from the native source-binding row;
      -- the post-deploy canary intentionally compares the third field, the
      -- complete callable definition including result shape and posture.
      -- 20261010005048 names both sides with fn_arena_name instead of the
      -- World Hub display name first. 20261012040542 (installed and read back
      -- live 2026-10-12) prints a treasury-funded seat as the Club Bank send
      -- it is and names a send's operator only to the operator and the member
      -- paid; same rows, same posture.
      'hash', '1b1312459ecc90069375d8bcdb3127ca',
      -- 20261020210238 (installed 20261021174527) restricts agent bank reads.
      'replacement_hash', 'dd389f9dd3013aef5e50bbd456291297'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashier_transaction_history(uuid,text,integer,integer)',
      -- The Cashier's Transaction History door (Dan 2026-10-24). Migration
      -- 20261024203917, installed and recorded under that version; full definition
      -- read back live the same day as owner, agent and player.
      -- Patched in place by World Hub 20261114174518 (sender names for a union
      -- or club, PR #2841); re-pinned 2026-11-15, earlier pin 3919f3ef7a21ed33e2f0c7a80113c7d2.
      'hash', '0aa3eec4528c3b586a3750e9fce45d4f'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashier_history_page(uuid,text,text,timestamp with time zone,timestamp with time zone,integer,integer)',
      -- Transaction History filters, date range and the agent's downline book
      -- (Dan 2026-10-24). Migration 20261024213601, installed through Apply
      -- Merged Migration and recorded under that version; read back live.
      -- Patched in place by World Hub 20261114174518 (PR #2841); re-pinned
      -- 2026-11-15, earlier pin 25db80241e3b8e5823b7335631b6a18f.
      'hash', '9b7963ce6a6be77bb57f9065d704948a'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashier_history_totals(uuid,text,timestamp with time zone,timestamp with time zone)',
      -- The viewer's own In, Out and Net over the filtered book (same migration).
      'hash', '52ae19055464aa6525a02a04ce7fdec0'
    ),
    jsonb_build_object(
      'signature', 'public.fn_club_bank_send(uuid,uuid,numeric,text,text,uuid)',
      -- Installed 20261016021637 takes the agreement mutex before the retained
      -- bank core. Exact full definition and owner/ACL posture read back live.
      'hash', '08e0c75b5fb1f51fc8c31a8928271fb6'
    ),
    jsonb_build_object(
      'signature', 'public.fn_club_bank_claim_back(uuid,uuid,numeric,text,text,uuid)',
      'hash', 'a5849400f773e9ea87713e028bf9da1f'
    ),
    jsonb_build_object(
      'signature', 'public.fn_club_bank_reverse(uuid,text,uuid)',
      'hash', '57316a8063bd10da0c74dc3cbba4a5c4'
    ),
    jsonb_build_object(
      'signature', 'public.fn_admin_remove_player_chips(uuid,uuid,numeric,text,uuid)',
      'hash', 'cbbd3827fc223013334d6e3aea86262b'
    ),
    jsonb_build_object(
      'signature', 'public.fn_promo_wallet_send(uuid,uuid,numeric,text,text,uuid)',
      'hash', '3ca226aa6fa735dd123c68ceaa98dda3'
    ),
    jsonb_build_object(
      'signature', 'public.fn_club_promo_wallet_send(uuid,uuid,numeric,text,text,uuid)',
      'hash', 'b616cd82da2a682fcdf8b8b366872eda'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashier_player_wallet_send(uuid,uuid,numeric,text,text,uuid)',
      'hash', '2697ce061ec1b7436fc8ae825129d649',
      'promo_successor_version', '20261124004000',
      'promo_successor_hash', 'bba74bfb3be130aba9285997ab8b47ca',
      'owner', 'postgres'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashier_promo_allowance(uuid,uuid[])',
      'hash', '7ae8c0d2d74bdbf7b43643904eed612c',
      'promo_successor_version', '20261124004000',
      'promo_successor_hash', '000dd55cdf184882157039c32bc67353',
      'owner', 'postgres'
    ),
    -- Phase 5 cross-wallet statement doors, recorded version 20260923150831
    -- (file 20260923131325_cashier_statements_read_every_wallet_in_one_keyset).
    -- The private row query fn_cashier_statement_rows is not listed: this loop
    -- requires browser EXECUTE, which that owner-only helper must never have.
    -- Its body is pinned by md5 in the migrations that replace it (live since
    -- 2026-10-12: 20261012030847, the statement counts each move once,
    -- 8cab96c15ba360fb34c13f0afd3378b8; before it 20261011225840, #6688,
    -- b1f42803af9196e322159660ff6f9e57; after it 20261113010721, the Ticket
    -- filter returns promo tickets, dcfe58296b8a3d140f4fbdcc7395bd03; then
    -- 20261113021529, a ticket escrow refund files under Ticket,
    -- 014595799a63ab71d190a68c7acdbcac), and the doors below, which call it,
    -- are unchanged by all four.
    jsonb_build_object(
      'signature', 'public.fn_cashier_statement_scope(uuid)',
      'hash', 'c8137ef74e0e7ccfb05b94697b3fb122',
      -- 20261020210238 (installed 20261021174527) restricts agent bank reads.
      'replacement_hash', 'e5b3fd28e1192dbe2e8e4b4f0ce56c79'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashier_statement_page(uuid,timestamptz,timestamptz,jsonb,jsonb,integer)',
      'hash', '06493bb58a2199b8aaed0f950bafe2c2'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashier_statement_totals(uuid,timestamptz,timestamptz,jsonb)',
      'hash', '5e50033127ded658f0bb4de87e0a10e6'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashier_statement_export_start(uuid,timestamptz,timestamptz,jsonb,uuid)',
      'hash', '64d8ce9fac09f83bb04105cded1e6177'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashier_statement_export_page(uuid,integer,integer)',
      'hash', '3ab1d903bbd15f1b8c97e6bc168bc466'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashier_statement_export_cancel(uuid)',
      'hash', '7772e8238e42f490c20e2235d1358ce2'
    ),
    -- Launch audit 2026-10-09 (findings S-02 and S-12). Every remaining RPC the
    -- browser calls from a cashier surface, pinned to the production body read
    -- the same day (md5(pg_get_functiondef), project kuklfnapbkmacvwxktbh,
    -- $HOME/tmp-claude/audit1009/production-rpc-hashes-20261009.txt). Entries
    -- whose production proconfig pins a search_path other than
    -- 'public, pg_temp' say so with 'search_path'; the loop below checks the
    -- exact installed value, never a weaker one.
    --
    -- The cashout v2 family is DEFINED ONLY in
    -- supabase/accounting/weekly-v3/components/20260914164700_cashier_cashout_documents_share_the_existing_invoice_authority.sql
    -- (installed on production 2026-09-14; the legacy fn_cashout_request /
    -- approve / release were retired to 'cashier_v2_intent_required' tombstones
    -- the same day). By decision the migrations directory holds no mirror of
    -- it, so this pin is the only repo-side proof the live writers are the
    -- audited bodies.
    jsonb_build_object(
      'signature', 'public.fn_cashout_request_v2(uuid,numeric,uuid,uuid,text)',
      'hash', '07cf5457edf315929b07316c07be313d'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashout_approve_v2(uuid,uuid,numeric,uuid,uuid,text)',
      'hash', '6fecd34df575557d81966dc1166a2fc4'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashout_release_v2(uuid,uuid,numeric,uuid,uuid,text)',
      'hash', '3122994e23d96770a2f50e4fe6a191a6'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashout_queue(uuid,text)',
      'hash', 'a9e4ff8df86c6c83001000130e6b3827'
    ),
    jsonb_build_object(
      'signature', 'public.fn_agent_wallet_reversible(uuid)',
      -- 20261010005048 (installed and read back live 2026-10-12) names the
      -- recipient with fn_arena_name, not the World Hub display name first;
      -- same rows, same posture.
      'hash', '3cc86bbb6317359a7b43fc34524d5876'
    ),
    jsonb_build_object(
      'signature', 'public.fn_agent_wallet_self_stake(uuid,numeric,text,uuid)',
      'hash', '438f699e38c8e2e6a9949c76e526731b',
      'promo_successor_version', '20261116154841',
      'promo_successor_hash', '2c83736aa78b0513e142daa2927e0aef'
    ),
    jsonb_build_object(
      'signature', 'public.fn_respond_chip_request(uuid,text)',
      -- 20261010003544 keys an approval's send by request AND approver, so an
      -- approver who was refused (an agent with no float) no longer leaves the
      -- request unapprovable by anybody else. Installed and read back live
      -- 2026-10-12.
      'hash', '10fb3a12f5113521a2366a98af90ecbd'
    ),
    jsonb_build_object(
      'signature', 'public.fn_redeem_tournament_ticket(uuid)',
      -- Installed 20261112204754 adds the promo issue receipt lookup to the
      -- exact 20261015132042 body. Reversing that replacement reproduces
      -- 0bb17681b38164a7a2746e17d07597b3 byte for byte; only its successor is live.
      'hash', '49cb942d53af3521ff14a6502520924c'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cancel_tournament_ticket(uuid)',
      -- 20261112184950 booked the issuer refund to ticket_escrow (category
      -- refund); 20261112184216 (promo chips fund cashier tickets) then
      -- replaced the body from that preimage. Installed and read back live
      -- 2026-11-12: only that successor is accepted.
      -- 20261112235138 preserves that body and adds the refund wallet to
      -- replay receipts plus the exact missing-promo-wallet error.
      'hash', '25b182e8905f859ba5de2467957a4eda',
      'promo_successor_version', '20261116154719',
      'promo_successor_hash', 'ee4d56f3a7495971cba4586d3f6235de'
    ),
    jsonb_build_object(
      'signature', 'public.fn_club_bank_ledger(uuid,integer,integer,text[])',
      -- Its live body is the 20260903121500 DO-block rewrite pinned by md5 in
      -- 20261006005823, not the last CREATE (20260823170000).
      -- 20261012040542 (installed and read back live 2026-10-12) lists,
      -- filters and counts a treasury-funded seat as a Club Bank send.
      -- 20261016155801 (#7115, installed 2026-10-16) reads the same rows and
      -- totals in one pass; its transaction asserts this post-image.
      'hash', 'cb7edf507b92e7c22535d6fed10a416b'
    ),
    jsonb_build_object(
      'signature', 'public.fn_promo_wallet_ledger(text,uuid,integer,integer,text)',
      'hash', 'edbce76de5a1f9ba633d0a55e713ca00'
    ),
    jsonb_build_object(
      -- 20261102201013 includes the agent wallet's ledger-only movements.
      'signature', 'public.fn_my_wallet_ledger(uuid,integer,integer)',
      'hash', 'c9dc6280dd607a4e0d14878bdc8a3dc7'
    ),
    jsonb_build_object(
      'signature', 'public.fn_ca_chip_statement_page(text,uuid,jsonb,integer)',
      -- 20261012040542 (installed and read back live 2026-10-12) prints a
      -- funded seat's treasury leg as table funding with no description.
      'hash', 'd513f6f312b29835cc5e74aa8ff00ce0',
      'search_path', 'search_path=public'
    ),
    jsonb_build_object(
      'signature', 'public.fn_club_money_panel(uuid)',
      -- The installed 20261012181905 launch boundary adds only the scoped
      -- accounting-start read; the retained Club Bank/member/union gates are exact.
      'hash', 'f6b49d2e875e162c086f2186bfc60407',
      -- 20261020210238 (installed 20261021174527) restricts agent bank reads.
      'replacement_hash', 'a9cfc2f7f908666f5129743bb3fb44c2',
      'search_path', 'search_path=public, extensions'
    ),
    jsonb_build_object(
      'signature', 'public.fn_mint_chips_from_diamonds(uuid,numeric,uuid)',
      'hash', '8ec4f50babb062f9dcb77bf26689581f'
    ),
    jsonb_build_object(
      'signature', 'public.fn_cashier_mint_scope(uuid)',
      'hash', '813bfe249f9a8b7284273a14257da86c'
    ),
    jsonb_build_object(
      'signature', 'public.fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)',
      -- Installed 20261016132743 (#7104, Midway weekly horse promo): the
      -- engine/cron caller reads fn_caller_is_engine(), a union's own club
      -- members are eligible, and the union promo leg journals its own
      -- labelled ledger row. Owner checks for signed-in callers are unchanged.
      -- Full definition derived from the merged migration and read back live
      -- by post-deploy run 38929938237.
      'hash', 'e54e4f3949335c61d4c1492d81b5ca21',
      'promo_successor_version', '20261116154841',
      'promo_successor_hash', '05904c3ee91fd2929cc9e7acadfa0796',
      'search_path', 'search_path=public'
    ),
    jsonb_build_object(
      'signature', 'public.fn_player_spendable_balance(uuid,uuid,uuid,uuid)',
      -- 20261101222103 resolves tournament table funding from the entry wallet.
      'hash', '4fbed730126f6764b2674f1e4f74cedb',
      'search_path', 'search_path=public'
    ),
    jsonb_build_object(
      'signature', 'public.fn_union_send_to_member(uuid,uuid,text,numeric,text,text,text)',
      'hash', '4758d36acff34f922bf1129ae6eecc1d'
    ),
    jsonb_build_object(
      'signature', 'public.fn_union_player_directory(uuid)',
      -- Installed history 20261017001657 applies the reserved 20261016224731
      -- deleted-account filter. Removing that exact predicate from the full
      -- live definition reproduces the former d7cae706425a055f9039ba2b9535da48
      -- preimage. Only the qualified filtered directory is accepted now.
      'hash', 'fc06a6bf8f02822da43f6f4b4fe76385',
      'search_path', 'search_path=public'
    ),
    jsonb_build_object(
      'signature', 'public.fn_union_clawback_from_club(uuid,uuid,numeric,text,uuid)',
      'hash', 'f7bcdc0eab243e9372d28a3aab5f80b6',
      'search_path', 'search_path=public'
    ),
    jsonb_build_object(
      'signature', 'public.fn_union_clawback_promo_from_club(uuid,uuid,numeric,text,uuid)',
      'hash', 'd3019113da444c545a7b4475b700ad99',
      'owner_claim_successor_hash', '30cf33342c11d82953df1c067963f665'
    ),
    jsonb_build_object(
      'signature', 'public.fn_diamond_spin_statements(date)',
      'hash', '00971f8d29f0078bce0f8d63ac503a71'
    ),
    -- The last two client-called cashier doors. Production granted EXECUTE on
    -- them to authenticated and postgres only (read 2026-10-09), so this loop's
    -- ACL rule could not pin them; migration
    -- 20261010022852_cashier_contract_pins_need_service_role_execute grants
    -- service_role EXECUTE and nothing else. Hashes are the production bodies
    -- read 2026-10-09 (same file as the entries above).
    jsonb_build_object(
      'signature', 'public.fn_cashout_operation_receipt_v2(uuid,uuid,text,uuid,numeric,uuid,text)',
      -- The cashout v2 receipt reader (CashoutService).
      -- Its proconfig also carries lock_timeout=3s and statement_timeout=30s;
      -- the pin is the search_path element, checked by array containment.
      'hash', 'c9af51f246a9be79c7b79c49b760e9a9',
      'search_path', 'search_path=public'
    ),
    jsonb_build_object(
      'signature', 'public.send_wallet_diamond_transfer(uuid,integer,text,text)',
      -- The Diamond Wallet transfer (DiamondWalletTransfer).
      -- 20261010220349 adds the deletion refusal after immutable receipt replay.
      -- Exact isolated PostgreSQL writer qualification retains both journal legs.
      'hash', '655fd3a4fc415ef0032bb8799ee9e842'
    )
  );

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_contract)
  LOOP
    IF (v_item ->> 'promo_successor_version' = '20261116154719' AND v_promo_tickets_installed)
       OR (v_item ->> 'promo_successor_version' = '20261116154841' AND v_promo_returns_installed)
       OR (v_item ->> 'promo_successor_version' = '20261124004000' AND v_promo_all_sources_installed) THEN
      v_item := jsonb_set(v_item, '{hash}', v_item -> 'promo_successor_hash');
    END IF;
    IF v_owner_claims_installed AND v_item ? 'owner_claim_successor_hash' THEN
      v_item := jsonb_set(v_item, '{hash}', v_item -> 'owner_claim_successor_hash');
    END IF;
    v_oid := to_regprocedure(v_item ->> 'signature');
    IF v_oid IS NULL THEN
      RAISE EXCEPTION 'cashier function missing: %', v_item ->> 'signature';
    END IF;
    SELECT md5(pg_get_functiondef(v_oid)) INTO v_actual_hash;
    IF v_actual_hash <> v_item ->> 'hash'
       AND v_actual_hash <> coalesce(v_item ->> 'replacement_hash', '') THEN
      RAISE EXCEPTION 'cashier function drift: % expected %, got %',
        v_item ->> 'signature',
        CASE
          WHEN v_item ? 'replacement_hash'
            THEN concat(v_item ->> 'hash', ' or ', v_item ->> 'replacement_hash')
          ELSE v_item ->> 'hash'
        END,
        v_actual_hash;
    END IF;
    IF v_item ? 'owner'
       AND (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid = v_oid)
           IS DISTINCT FROM v_item ->> 'owner' THEN
      RAISE EXCEPTION 'cashier function owner drift: %', v_item ->> 'signature';
    END IF;
    IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = v_oid) THEN
      RAISE EXCEPTION 'cashier function is not SECURITY DEFINER: %', v_item ->> 'signature';
    END IF;
    -- 'search_path=public, pg_temp' unless the entry pins the exact installed
    -- value it was read with; a pin is never satisfied by an unpinned function.
    IF NOT coalesce((SELECT proconfig @> ARRAY[
                       coalesce(v_item ->> 'search_path', 'search_path=public, pg_temp')
                     ]
                     FROM pg_proc WHERE oid = v_oid), false) THEN
      RAISE EXCEPTION 'cashier function search_path is not pinned: %', v_item ->> 'signature';
    END IF;
    IF has_function_privilege('anon', v_oid, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', v_oid, 'EXECUTE')
       OR NOT has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'cashier function ACL drift: %', v_item ->> 'signature';
    END IF;
  END LOOP;

  IF v_owner_principal_installed THEN
    FOR v_item IN SELECT value FROM jsonb_array_elements(jsonb_build_array(
      jsonb_build_object('signature','public.fn_owner_return_promo_principal(uuid,uuid,text,uuid,numeric,uuid,uuid,text)','hash','47bdf30a31ec18cdefb5c2d8eff5e73f',
        'browser',true,'definer',true),
      jsonb_build_object('signature','public.fn_owner_promo_principal_options(uuid,uuid,text,uuid)','hash','6b188d268f7c5cd1222d03ab101441f2',
        'browser',true,'definer',true),
      jsonb_build_object('signature','public.fn_cashier_browser_recovery_valid(uuid,uuid,text,text,jsonb)','hash','fff4f952030310f876984848ab00a858',
        'browser',false,'definer',false),
      jsonb_build_object('signature','smarter_private.owner_promo_return_origin(public.ca_promo_play_through_grants,uuid,uuid)','hash','1faca22e797dfe595d32fff9e10cb7de',
        'browser',false,'definer',false),
      jsonb_build_object('signature','smarter_private.collect_owner_promo_principal(uuid)','hash','a9ff322653f75b67d86ade9fe1ec2e40',
        'browser',false,'definer',false),
      jsonb_build_object('signature','smarter_private.collect_owner_wallet_claim(uuid)','hash','4696227961868458df8813898097ea42',
        'browser',false,'definer',false),
      jsonb_build_object('signature','smarter_private.owner_claim_receipt(smarter_private.owner_wallet_claims)','hash','7db947dcbc332cd2889a424b6dfd4f99',
        'browser',false,'definer',false)
    )) LOOP
      v_oid:=to_regprocedure(v_item->>'signature');
      IF v_oid IS NULL OR md5(pg_get_functiondef(v_oid)) IS DISTINCT FROM v_item->>'hash'
         OR (SELECT p.prosecdef FROM pg_proc p WHERE p.oid=v_oid) IS DISTINCT FROM (v_item->>'definer')::boolean
         OR has_function_privilege('anon',v_oid,'EXECUTE') OR has_function_privilege('service_role',v_oid,'EXECUTE')
         OR has_function_privilege('authenticated',v_oid,'EXECUTE') IS DISTINCT FROM (v_item->>'browser')::boolean THEN
        RAISE EXCEPTION 'owner original promo principal body or access drift: %',v_item->>'signature';
      END IF;
    END LOOP;
  END IF;

  IF v_owner_claims_installed THEN
    FOR v_item IN SELECT value FROM jsonb_array_elements(jsonb_build_array(
      jsonb_build_object('signature', 'public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)',
        'hash', '537988baae1f9e9d5151927b2a703bf9'),
      jsonb_build_object('signature', 'public.fn_owner_claim_wallet_search(uuid,text,uuid)',
        'hash', '2669dd4c6195b4bc20f9aaf2fd95935d'),
      jsonb_build_object('signature', 'public.fn_owner_wallet_claims(uuid,uuid)',
        'hash', CASE WHEN v_owner_principal_installed THEN '157d700bf197cc8fbcf1bee2cd69c85d' ELSE '62cf3cb39ba31cca96923a7280253b83' END),
      jsonb_build_object('signature', 'public.fn_cancel_owner_wallet_claim(uuid)',
        'hash', '442b3f33cba65cd523de02658013be87')
    )) LOOP
      v_oid := to_regprocedure(v_item->>'signature');
      IF v_oid IS NULL OR md5(pg_get_functiondef(v_oid)) IS DISTINCT FROM v_item->>'hash'
         OR has_function_privilege('anon',v_oid,'EXECUTE')
         OR has_function_privilege('service_role',v_oid,'EXECUTE')
         OR NOT has_function_privilege('authenticated',v_oid,'EXECUTE') THEN
        RAISE EXCEPTION 'owner cashier function body or access drift: %',v_item->>'signature';
      END IF;
    END LOOP;
  END IF;

  IF EXISTS (SELECT FROM supabase_migrations.schema_migrations WHERE version='20261206050500') THEN
    IF NOT v_owner_claims_installed OR NOT EXISTS (
      SELECT FROM supabase_migrations.schema_migrations
       WHERE version = '20261206050500'
         AND name = 'member_wallet_spend_respects_open_owner_claim'
         AND cardinality(statements)=1 AND md5(statements[1])='a33e8042b955f8e0881585b5ec015667'
    ) THEN
      RAISE EXCEPTION 'owner wallet reservation migration history drift';
    END IF;
    FOR v_item IN SELECT value FROM jsonb_array_elements(jsonb_build_array(
      jsonb_build_object('signature','public.atomic_deduct_wallet_and_log(uuid,numeric,text,text,uuid,uuid,uuid)',
        'hash','398fe637689eb47195c92f157239c2da','definer',false,'service_execute',true),
      jsonb_build_object('signature','smarter_private.check_owner_claim_spend(uuid,uuid,text,numeric,numeric,timestamptz)',
        'hash','f6f6be02f0a381ba5d2bd982548183ac','definer',true,'service_execute',true),
      jsonb_build_object('signature','smarter_private.owner_claim_is_voluntary_debit()',
        'hash','beb94e961621c4ef52b1ed7d883a523a','definer',false,'service_execute',false),
      jsonb_build_object('signature','smarter_private.guard_owner_claim_voluntary_agent_debit()',
        'hash','eee0f9281094732aa1a649b739239803','definer',true,'service_execute',false),
      jsonb_build_object('signature','smarter_private.guard_owner_claim_voluntary_member_debit()',
        'hash','e599327c5e0fc0b133daa543c56152ae','definer',true,'service_execute',false)
    )) LOOP
      v_oid := to_regprocedure(v_item->>'signature');
      IF v_oid IS NULL OR md5(pg_get_functiondef(v_oid)) IS DISTINCT FROM v_item->>'hash'
         OR (SELECT p.prosecdef FROM pg_proc p WHERE p.oid=v_oid) IS DISTINCT FROM (v_item->>'definer')::boolean
         OR has_function_privilege('anon',v_oid,'EXECUTE')
         OR has_function_privilege('authenticated',v_oid,'EXECUTE')
         OR has_function_privilege('service_role',v_oid,'EXECUTE') IS DISTINCT FROM (v_item->>'service_execute')::boolean THEN
        RAISE EXCEPTION 'owner wallet reservation function body or access drift: %',v_item->>'signature';
      END IF;
    END LOOP;
    IF EXISTS (
      SELECT FROM (VALUES
        ('agents', 'zzzzz_owner_claim_new_agent_spend', '45d4d98dd94c2cb0b368df674d044a3f'),
        ('club_members', 'zzzzz_owner_claim_new_member_spend', '0878ac0e898f08059150a77fe47a7faf')
      ) AS expected(relation, name, definition_hash)
      WHERE NOT EXISTS (
        SELECT FROM pg_trigger t JOIN public.ca_declared_money_triggers d
          ON d.table_name=expected.relation AND d.trigger_name=t.tgname
         WHERE t.tgrelid=to_regclass('public.'||expected.relation) AND t.tgname=expected.name
           AND t.tgenabled='O' AND NOT t.tgisinternal AND md5(pg_get_triggerdef(t.oid))=expected.definition_hash
      )
    ) THEN
      RAISE EXCEPTION 'owner wallet reservation trigger attachment or declaration drift';
    END IF;
  END IF;

  -- Private helpers are source-pinned separately because they must not satisfy
  -- the browser EXECUTE contract above. Only the two pure read helpers remain
  -- callable by service_role; every mutating/actor primitive is owner-only.
  -- Active-member source includes the installed 20261010190307 deleted-profile rule.
  v_private_contract := jsonb_build_array(
    jsonb_build_object('signature', 'public.fn_cashier_member_is_active(uuid,uuid)',
      'hash', 'e2fa92deff49c93f0c68b5deff48aa1f', 'service_execute', true),
    jsonb_build_object('signature', 'public.fn_club_active_cashier_edges(uuid)',
      'hash', '7811cf9a95d7bc76037158c1285d4069', 'service_execute', true),
    -- Raw hierarchy predicates, private since 20261021183705; the caller-bound
    -- fn_club_viewer_* wrappers carry the browser and RLS contract instead.
    jsonb_build_object('signature', 'public.fn_club_bank_role(uuid,uuid)',
      'hash', 'a09db9468ed6160ddcc88c53d55f7c4a', 'service_execute', true),
    jsonb_build_object('signature', 'public.fn_club_is_in_downline(uuid,uuid,uuid)',
      'hash', 'bcfebe3728495bbe67afb93289137c36', 'service_execute', true),
    jsonb_build_object('signature', 'public.fn_club_cashier_can_transact(uuid,uuid,uuid)',
      'hash', 'a0cc4f8ffcd889e40a27053c60630f74', 'service_execute', true),
    jsonb_build_object('signature', 'public.fn_cashier_assert_active_actor(uuid)',
      'hash', 'fa89e518a9b123a7f3108a664f3a18dc', 'service_execute', false),
    jsonb_build_object('signature', 'public.fn_cashier_agent_status_mutex()',
      'hash', '5dee0639a212697d55abd89d9222ca9c', 'service_execute', false),
    jsonb_build_object('signature', 'public.fn_cashier_balance_actor_guard()',
      'hash', 'c40945eaa2dc22f9c12cf41a41583982', 'service_execute', false),
    jsonb_build_object('signature', 'public.fn_cashier_operation_mutex_guard()',
      'hash', '57750a582bad567907f62a2460cfc8c1', 'service_execute', false),
    jsonb_build_object('signature', 'public.fn_cashier_operation_intent_guard()',
      'hash', '4441e55c7f8b750b93b513c6e18f3f24', 'service_execute', false),
    jsonb_build_object('signature', 'public.fn_cashier_exact_intent_begin(text,uuid,uuid,jsonb)',
      -- 20261012181905 preserves completed receipts and refuses unfinished
      -- requests outside their original launch accounting boundary.
      'hash', '424fc2b2ee2ec319ecbbb7f267515f27', 'service_execute', false),
    jsonb_build_object('signature', 'public.fn_cashier_exact_intent_finish(uuid,jsonb)',
      'hash', 'cc05789c598b9b889a04f726b9b1e2ea', 'service_execute', false),
    jsonb_build_object('signature', 'public.fn_cashier_statement_downline(uuid,uuid)',
      'hash', 'bf72f0b13f26bf93b6a12aae579aa7d3', 'service_execute', false)
  );
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_private_contract)
  LOOP
    IF v_item ->> 'promo_successor_version' = '20261124004000' AND v_promo_all_sources_installed THEN
      v_item := jsonb_set(v_item, '{hash}', v_item -> 'promo_successor_hash');
    END IF;
    v_oid := to_regprocedure(v_item ->> 'signature');
    IF v_oid IS NULL THEN
      RAISE EXCEPTION 'private cashier function missing: %', v_item ->> 'signature';
    END IF;
    SELECT md5(prosrc) INTO v_actual_hash FROM pg_proc WHERE oid = v_oid;
    IF v_actual_hash <> v_item ->> 'hash' THEN
      RAISE EXCEPTION 'private cashier function drift: % expected %, got %',
        v_item ->> 'signature', v_item ->> 'hash', v_actual_hash;
    END IF;
    IF has_function_privilege('anon', v_oid, 'EXECUTE')
       OR has_function_privilege('authenticated', v_oid, 'EXECUTE')
       OR has_function_privilege('service_role', v_oid, 'EXECUTE')
          <> (v_item ->> 'service_execute')::boolean THEN
      RAISE EXCEPTION 'private cashier function ACL drift: %', v_item ->> 'signature';
    END IF;
  END LOOP;

  -- Renaming keeps the audited production bodies intact. Certify each private
  -- core by exact source, owner, definer/search-path posture and denied caller
  -- ACLs so a same-name replacement cannot hide behind the public wrapper.
  -- Bank cores retain the installed 20261021174527 bodies; club promo also
  -- includes the qualified 20261029065153 journal-source label.
  v_private_contract := jsonb_build_array(
    jsonb_build_object('signature', 'public.fn_club_bank_send_core_20261004(uuid,uuid,numeric,text,text,uuid)',
      'hash', '0b7684873b6cee74e2eafb2cf9cf604a'),
    jsonb_build_object('signature', 'public.fn_club_bank_claim_core_20261004(uuid,uuid,numeric,text,text,uuid)',
      -- Installed 160320 keeps promo claims in club promo and records that
      -- destination's balance. Native proof and live source agree exactly.
      'hash', 'fcfeeb86ff63e1a4e4c01315d851a1e8'),
    jsonb_build_object('signature', 'public.fn_club_bank_reverse_core_20261004(uuid,text,uuid)',
      'hash', '2a67b4b80c857356ef0eaca621b358c3',
      'promo_successor_version', '20261124004000',
      'promo_successor_hash', '32861dd6d55361fc1aed61336972c76e'),
    jsonb_build_object('signature', 'public.fn_admin_remove_chips_core_20261004(uuid,uuid,numeric,text,uuid)',
      'hash', 'ac293c1623da0db62d74f5e888c1011a'),
    jsonb_build_object('signature', 'public.fn_promo_wallet_send_core_20261004(uuid,uuid,numeric,text,text,uuid)',
      -- Qualified 20261112050118: shared 50-chip rolling recipient cap.
      -- Then World Hub 20261114174204 (PR #2841): one agent's 24-hour promo
      -- ceiling, inserted at the downline-limit anchor. Body derived from that
      -- source in tests/cashier-authority-exact-intent.test.ts; earlier pin
      -- 7087a67e16f6d7990c28fbb549464bef.
      'hash', 'be708b91a9ce7080e2826d2f53513cc5',
      'promo_successor_version', '20261124004000',
      'promo_successor_hash', '488d14c1a1db37cef0ff40a676ed9f5f'),
    jsonb_build_object('signature', 'public.fn_club_promo_send_core_20261004(uuid,uuid,numeric,text,text,uuid)',
      -- Derived from the protected source fixture and exact migration patch;
      -- the previous body omitted the payer's ledger source column.
      'hash', 'aa695a9cec9ffb9516cf329fcd04fcf9'),
    jsonb_build_object('signature', 'public.fn_agent_wallet_send_core_20261004(uuid,uuid,numeric,text,text,uuid)',
      'hash', '7a357ba95a8ca4eb13f00f798233d8d4'),
    jsonb_build_object('signature', 'public.fn_agent_wallet_claim_back_core_20261004(uuid,uuid,numeric,text,uuid)',
      'hash', 'cf7af5fd327c68c935a58e864537cc7a'),
    jsonb_build_object('signature', 'public.fn_request_chips_core_20261004(uuid,numeric,text,uuid)',
      -- 20261006022835 injects the approver notification into the retained
      -- private core. Pin that installed post-image, not its pre-notification
      -- body from 20260906093024.
      'hash', '1dce6c06306523ba83060f1546611648')
  );
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_private_contract)
  LOOP
    IF v_item ->> 'promo_successor_version' = '20261124004000' AND v_promo_all_sources_installed THEN
      v_item := jsonb_set(v_item, '{hash}', v_item -> 'promo_successor_hash');
    END IF;
    v_oid := to_regprocedure(v_item ->> 'signature');
    IF v_oid IS NULL THEN
      RAISE EXCEPTION 'private cashier core missing: %', v_item ->> 'signature';
    END IF;
    SELECT md5(prosrc), pg_get_userbyid(proowner), prosecdef,
           coalesce(proconfig @> ARRAY['search_path=public, pg_temp'], false)
      INTO v_actual_hash, v_actual_owner, v_security_definer, v_search_path_pinned
      FROM pg_proc WHERE oid = v_oid;
    IF v_actual_hash IS DISTINCT FROM v_item ->> 'hash'
       OR v_actual_owner IS DISTINCT FROM 'postgres'
       OR v_security_definer IS DISTINCT FROM true
       OR v_search_path_pinned IS DISTINCT FROM true
       OR has_function_privilege('anon', v_oid, 'EXECUTE')
       OR has_function_privilege('authenticated', v_oid, 'EXECUTE')
       OR has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION
        'private cashier core contract drift: % hash=% owner=% definer=% pinned=%',
        v_item ->> 'signature', v_actual_hash, v_actual_owner,
        v_security_definer, v_search_path_pinned;
    END IF;
  END LOOP;

  IF to_regclass('public.cashier_rpc_operation_intents') IS NULL
     OR NOT (SELECT relrowsecurity FROM pg_class
              WHERE oid = 'public.cashier_rpc_operation_intents'::regclass)
     OR has_table_privilege('anon', 'public.cashier_rpc_operation_intents', 'SELECT')
     OR has_table_privilege('authenticated', 'public.cashier_rpc_operation_intents', 'SELECT')
     OR has_table_privilege('authenticated', 'public.cashier_rpc_operation_intents', 'INSERT')
     OR has_table_privilege('authenticated', 'public.cashier_rpc_operation_intents', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.cashier_rpc_operation_intents', 'DELETE')
     OR NOT has_table_privilege('service_role', 'public.cashier_rpc_operation_intents', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.cashier_rpc_operation_intents', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.cashier_rpc_operation_intents', 'UPDATE')
     OR NOT has_table_privilege('service_role', 'public.cashier_rpc_operation_intents', 'DELETE') THEN
    RAISE EXCEPTION 'cashier exact-intent table RLS/ACL drift';
  END IF;
  SELECT array_agg(attname::text ORDER BY attnum) INTO v_columns
    FROM pg_attribute
   WHERE attrelid = 'public.cashier_rpc_operation_intents'::regclass
     AND attnum > 0 AND NOT attisdropped;
  IF v_columns IS DISTINCT FROM ARRAY[
    'operation_id','actor_user_id','action','club_id','operation_intent',
    'intent_fingerprint','receipt','created_at','completed_at'
  ]::text[] THEN
    RAISE EXCEPTION 'cashier exact-intent table columns drift: %', v_columns;
  END IF;

  IF (SELECT count(*) FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE NOT t.tgisinternal AND t.tgenabled <> 'D'
        AND p.proname = 'fn_cashier_balance_actor_guard'
        AND (c.relname, t.tgname) IN (
          ('clubs', 'cashier_club_balance_actor_guard'),
          ('club_members', 'cashier_member_balance_actor_guard'),
          ('agents', 'cashier_agent_balance_actor_guard')
        )) <> 3 THEN
    RAISE EXCEPTION 'cashier active-actor balance trigger drift';
  END IF;

  IF (SELECT count(*) FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE NOT t.tgisinternal AND t.tgenabled <> 'D'
        AND (
          (p.proname = 'fn_cashier_operation_mutex_guard' AND
            (c.relname, t.tgname) IN (
              ('clubs', 'cashier_club_operation_mutex'),
              ('club_members', 'cashier_member_operation_mutex'),
              ('agents', 'cashier_agent_operation_mutex')
            ))
          OR (p.proname = 'fn_cashier_agent_status_mutex' AND
            (c.relname, t.tgname) IN (
              ('agents', 'cashier_agent_status_mutex_update'),
              ('agents', 'cashier_agent_status_mutex_delete')
            ))
          OR (p.proname = 'fn_cashier_operation_intent_guard'
              AND c.relname = 'chip_transactions'
              AND t.tgname = 'cashier_operation_intent_guard')
        )) <> 6 THEN
    RAISE EXCEPTION 'cashier authority/retry serialization trigger drift';
  END IF;

  IF (SELECT count(*) FROM public.ca_declared_money_triggers d
      WHERE (d.table_name, d.trigger_name) IN (
        ('club_members', 'cashier_member_balance_actor_guard'),
        ('club_members', 'cashier_member_operation_mutex')
      )) <> 2 THEN
    RAISE EXCEPTION 'cashier club_members money-trigger declarations missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'club_members'
      AND policyname = 'cashier_downline_read' AND cmd = 'SELECT'
      AND roles @> ARRAY['authenticated']::name[]
      AND qual LIKE '%fn_club_viewer_can_transact(%'
  ) THEN
    RAISE EXCEPTION 'club_members cashier_downline_read policy drift';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'agents'
      AND policyname = 'agents_cashier_scoped_read' AND cmd = 'SELECT'
      AND roles @> ARRAY['authenticated']::name[]
      AND qual LIKE '%fn_club_viewer_can_transact(%'
  ) THEN
    RAISE EXCEPTION 'agents cashier-scoped policy drift';
  END IF;

  IF (SELECT count(*) FROM pg_trigger
      WHERE NOT tgisinternal AND tgenabled <> 'D'
        AND tgname IN (
          'trg_block_browser_balance_inserts',
          'trg_block_browser_balance_writes',
          'trg_block_browser_treasury_writes'
        )) <> 3 THEN
    RAISE EXCEPTION 'browser balance trigger contract drift';
  END IF;

  IF (SELECT count(*) FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      WHERE i.indisvalid AND i.indisready
        AND c.relname IN (
          'club_members_cashier_tree_idx',
          'chip_transactions_club_from_created_idx',
          'chip_transactions_club_to_created_idx'
        )) <> 3 THEN
    RAISE EXCEPTION 'cashier performance index contract drift';
  END IF;

  SELECT lower(prosrc)
    INTO v_request_source
    FROM pg_proc
   WHERE oid = to_regprocedure('public.fn_request_chips(uuid,numeric,text,uuid)');
  IF v_request_source IS NULL OR v_request_source NOT LIKE '%if p_op_id is null then%' THEN
    RAISE EXCEPTION 'cashier request idempotency contract drift';
  END IF;

  v_telemetry_oid := to_regprocedure(
    'public.fn_record_cashier_operation(uuid,text,text,integer,integer,integer,integer,integer,text)'
  );
  IF v_telemetry_oid IS NULL
     OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = v_telemetry_oid)
     OR NOT coalesce((SELECT proconfig @> ARRAY['search_path=public, pg_temp']
                      FROM pg_proc WHERE oid = v_telemetry_oid), false)
     OR has_function_privilege('anon', v_telemetry_oid, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_telemetry_oid, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_telemetry_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'cashier telemetry RPC contract drift';
  END IF;
  SELECT lower(prosrc) INTO v_telemetry_source FROM pg_proc WHERE oid = v_telemetry_oid;
  IF v_telemetry_source NOT LIKE '%auth.uid()%'
     OR v_telemetry_source NOT LIKE '%fn_club_cashier_scope%'
     OR v_telemetry_source NOT LIKE '%cashier_operation%' THEN
    RAISE EXCEPTION 'cashier telemetry identity/scope/rate contract drift';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE oid = 'public.cashier_operations'::regclass AND relrowsecurity
  ) OR EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'cashier_operations'
      AND cmd = 'INSERT'
  ) THEN
    RAISE EXCEPTION 'cashier telemetry RLS contract drift';
  END IF;

  IF has_table_privilege('authenticated', 'public.cashier_operations', 'INSERT')
     OR has_table_privilege('authenticated', 'public.cashier_operations', 'SELECT')
     OR has_sequence_privilege('authenticated', 'public.cashier_operations_id_seq', 'USAGE')
     OR NOT has_table_privilege('service_role', 'public.v_cashier_health_hourly', 'SELECT')
     OR has_table_privilege('authenticated', 'public.v_cashier_health_hourly', 'SELECT') THEN
    RAISE EXCEPTION 'cashier telemetry ACL drift';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'rate_limits'
      AND cmd IN ('INSERT', 'UPDATE', 'DELETE')
  ) OR has_table_privilege('anon', 'public.rate_limits', 'SELECT')
     OR has_table_privilege('anon', 'public.rate_limits', 'INSERT')
     OR has_table_privilege('anon', 'public.rate_limits', 'UPDATE')
     OR has_table_privilege('anon', 'public.rate_limits', 'DELETE')
     OR has_table_privilege('authenticated', 'public.rate_limits', 'SELECT')
     OR has_table_privilege('authenticated', 'public.rate_limits', 'INSERT')
     OR has_table_privilege('authenticated', 'public.rate_limits', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.rate_limits', 'DELETE') THEN
    RAISE EXCEPTION 'cashier limiter access boundary drift';
  END IF;

  -- Structural promo-wallet invariants (20261124042000): pin every promo
  -- allowance helper and agent-wallet send core, plus the DB-level chip_ledger
  -- promo-conservation guard and play-through exit lock guard so no future
  -- migration can silently re-open any promo bypass.
  IF v_promo_hardening_installed THEN
    v_private_contract := jsonb_build_array(
      jsonb_build_object('signature', 'public.fn_agent_wallet_send_core_20260830(uuid,uuid,numeric,text,text,uuid)',
        'hash', '0595ac89538448cc983f8ac942a3b170', 'service_execute', true),
      jsonb_build_object('signature', 'public.fn_ca_agent_promo_downline_sent_7d(uuid,uuid,timestamptz)',
        'hash', '6a68b134a7aea0f8ea709160a420647e', 'service_execute', true),
      jsonb_build_object('signature', 'public.fn_ca_agent_promo_daily_allowance(uuid,uuid,timestamptz)',
        'hash', '8596482922261059168d9034b5259f95', 'service_execute', true)
    );
    FOR v_item IN SELECT value FROM jsonb_array_elements(v_private_contract)
    LOOP
      v_oid := to_regprocedure(v_item ->> 'signature');
      IF v_oid IS NULL THEN
        RAISE EXCEPTION 'promo hardening function missing: %', v_item ->> 'signature';
      END IF;
      SELECT md5(prosrc), pg_get_userbyid(proowner), prosecdef,
             coalesce(proconfig @> ARRAY['search_path=public, pg_temp'], false)
        INTO v_actual_hash, v_actual_owner, v_security_definer, v_search_path_pinned
        FROM pg_proc WHERE oid = v_oid;
      IF v_actual_hash IS DISTINCT FROM v_item ->> 'hash'
         OR v_actual_owner IS DISTINCT FROM 'postgres'
         OR v_security_definer IS DISTINCT FROM true
         OR v_search_path_pinned IS DISTINCT FROM true
         OR has_function_privilege('anon', v_oid, 'EXECUTE')
         OR has_function_privilege('authenticated', v_oid, 'EXECUTE')
         OR has_function_privilege('service_role', v_oid, 'EXECUTE')
            <> (v_item ->> 'service_execute')::boolean THEN
        RAISE EXCEPTION
          'promo hardening function drift: % hash=% owner=% definer=% pinned=%',
          v_item ->> 'signature', v_actual_hash, v_actual_owner,
          v_security_definer, v_search_path_pinned;
      END IF;
    END LOOP;

    SELECT prosrc INTO v_funded_return_source
      FROM pg_proc
     WHERE oid = to_regprocedure('public.fn_ca_funded_chip_return_journal()');
    IF v_funded_return_source IS NULL
       OR position('promo_wallet_cannot_convert_to_non_promo' in v_funded_return_source) = 0
       OR NOT EXISTS (
         SELECT 1 FROM pg_trigger
          WHERE tgrelid = 'public.chip_ledger'::regclass
            AND tgname = 'zz_ca_funded_return_journal'
            AND NOT tgisinternal AND tgenabled <> 'D'
       ) THEN
      RAISE EXCEPTION 'promo ledger conservation guard drift';
    END IF;

    SELECT prosrc INTO v_promo_exit_source
      FROM pg_proc
     WHERE oid = to_regprocedure('public.fn_ca_promo_play_through_on_exit()');
    IF v_promo_exit_source IS NULL
       OR position('IN(''club_treasury'',''promo_wallet'',''union_wallet'')' in v_promo_exit_source) > 0
       OR position('NEW.to_entity_id=NEW.club_id' in v_promo_exit_source) = 0
       OR (SELECT count(*) FROM pg_trigger
            WHERE tgrelid = 'public.chip_ledger'::regclass
              AND tgname IN ('zz_ca_promo_play_through_exit', 'zz_ca_agent_promo_exit')
              AND NOT tgisinternal AND tgenabled <> 'D') <> 2 THEN
      RAISE EXCEPTION 'promo play-through exit lock guard drift';
    END IF;
  END IF;
END;
$cashier_contract$;

-- The report must bound journal I/O by the requested club and its baseline.
DO $cashier_club_cover$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
    WHERE i.indexrelid=to_regclass('public.idx_chip_ledger_club_player_legs_cover')
      AND i.indrelid='public.chip_ledger'::regclass
      AND i.indisvalid AND i.indisready AND i.indislive
      AND pg_get_indexdef(i.indexrelid) =
        'CREATE INDEX idx_chip_ledger_club_player_legs_cover ON public.chip_ledger USING btree (club_id, created_at) INCLUDE (to_type, from_type, to_entity_id, from_entity_id, amount) WHERE ((club_id IS NOT NULL) AND ((to_type = ''player_wallet''::text) OR (from_type = ''player_wallet''::text)))'
  ) THEN
    RAISE EXCEPTION 'cashier club journal covering index drift';
  END IF;
END;
$cashier_club_cover$;

SELECT 'cashier release contract: versions, hashes, ACLs, RLS, triggers and indexes verified' AS result;
ROLLBACK;
