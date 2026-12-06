CREATE SCHEMA fixture;
CREATE TABLE fixture.scenarios(case_name text PRIMARY KEY,club_id uuid,union_id uuid,owner_id uuid,player_id uuid,funder_id uuid,kind text,source_label text,ledger_id uuid,grant_id uuid,holder_wallet text);
CREATE FUNCTION fixture.new_grant(p_name text,p_sponsor text,p_holder text) RETURNS fixture.scenarios LANGUAGE plpgsql AS $f$
DECLARE x fixture.scenarios; orig text; phase uuid:=gen_random_uuid(); now_at timestamptz:=clock_timestamp();
BEGIN
 -- Fixtures alone create a synthetic starting inventory and a receipted 25-chip grant.
 -- Exercise the production row triggers on every return after the fixture is seeded.
 PERFORM set_config('session_replication_role','replica',true);
 x.case_name:=p_name;x.club_id:=gen_random_uuid();x.union_id:=gen_random_uuid();x.owner_id:=gen_random_uuid();x.player_id:=gen_random_uuid();
 x.ledger_id:=gen_random_uuid();x.grant_id:=gen_random_uuid();x.holder_wallet:=p_holder;
 x.funder_id:=CASE p_sponsor WHEN 'union' THEN x.union_id WHEN 'club' THEN x.club_id WHEN 'agent' THEN x.owner_id WHEN 'other_agent' THEN gen_random_uuid() END;
 x.kind:=CASE p_sponsor WHEN 'union' THEN 'union_wallet' ELSE 'promo_wallet' END;
 x.source_label:=CASE p_sponsor WHEN 'union' THEN 'union_wallets.promo_wallet' WHEN 'club' THEN 'clubs.promo_balance' ELSE 'agents.promo_wallet_balance' END;
 INSERT INTO public.profiles(id,display_name) VALUES(x.owner_id,'Fixture Owner'),(x.player_id,'Fixture Player');
 INSERT INTO public.unions(id,owner_id,name) VALUES(x.union_id,x.owner_id,'Fixture Union');
 INSERT INTO public.clubs(id,name,asset,owner_id,promo_balance,chip_treasury) VALUES(x.club_id,'Fixture Club','chips',x.owner_id,CASE WHEN p_sponsor='club' THEN 75 ELSE 400 END,200);
 INSERT INTO public.union_clubs(union_id,club_id) VALUES(x.union_id,x.club_id);
 INSERT INTO public.union_wallets(union_id,promo_wallet,chip_balance) VALUES(x.union_id,CASE WHEN p_sponsor='union' THEN 75 ELSE 400 END,250);
 INSERT INTO public.club_members(club_id,user_id,role,status,chip_balance,promo_balance,is_active) VALUES(x.club_id,x.owner_id,'owner','active',15,0,true),(x.club_id,x.player_id,CASE p_holder WHEN 'player_wallet' THEN 'member' ELSE 'agent' END,'active',CASE p_holder WHEN 'player_wallet' THEN 32 ELSE 7 END,0,true);
 INSERT INTO public.agents(club_id,user_id,agent_wallet_balance,promo_wallet_balance) VALUES(x.club_id,x.owner_id,0,CASE WHEN p_sponsor='agent' THEN 75 ELSE 400 END),(x.club_id,x.player_id,CASE p_holder WHEN 'agent_wallet' THEN 32 ELSE 0 END,0);
 IF p_sponsor='other_agent' THEN
  INSERT INTO public.profiles(id,display_name) VALUES(x.funder_id,'Fixture Issuing Agent');
  INSERT INTO public.club_members(club_id,user_id,role,status,chip_balance,promo_balance,is_active) VALUES(x.club_id,x.funder_id,'agent','active',0,0,true);
  INSERT INTO public.agents(club_id,user_id,agent_wallet_balance,promo_wallet_balance) VALUES(x.club_id,x.funder_id,0,75);
 END IF;
 INSERT INTO public.chip_ledger(id,performed_by,from_type,from_entity_id,from_label,to_type,to_entity_id,to_label,amount,category,club_id,union_id,description,status,pre_from_balance,post_from_balance,pre_to_balance,post_to_balance)
 VALUES(x.ledger_id,x.owner_id,x.kind,x.funder_id,x.source_label,p_holder,x.player_id,CASE p_holder WHEN 'player_wallet' THEN 'club_members.chip_balance' ELSE 'agents.agent_wallet_balance' END,25,'promo',x.club_id,x.union_id,'Fixture Promo Disbursement','posted',100,75,7,32);
 INSERT INTO public.ca_promo_play_through_grants(id,club_id,user_id,amount,remaining,multiplier,fee_target,source_kind,source_ref,source_ledger_id,funded_from_type,funded_from_id,cycle_started_at,granted_at,expires_at)
 VALUES(x.grant_id,x.club_id,x.player_id,25,25,2,50,CASE p_sponsor WHEN 'union' THEN 'union_promo' WHEN 'club' THEN 'club_promo' ELSE 'agent_promo' END,'chip_ledger:'||x.ledger_id,x.ledger_id,x.kind,x.funder_id,now_at,now_at,now_at+interval '30 days');
 INSERT INTO public.ca_promo_principal_custody(grant_id,kind,entity_id,amount) VALUES(x.grant_id,p_holder,x.player_id,25);
 INSERT INTO public.ca_promo_profit_gates(grant_id) VALUES(x.grant_id);
 INSERT INTO public.ca_promo_profit_fee_phases(id,grant_id,source_kind,source_id,activated_at) VALUES(phase,x.grant_id,'gift',x.grant_id,now_at);
 INSERT INTO fixture.scenarios SELECT x.*;
 PERFORM set_config('session_replication_role','origin',true);
 RETURN x;
END $f$;
CREATE FUNCTION fixture.assert_balance(x fixture.scenarios,returned numeric,receipt_count int) RETURNS void LANGUAGE plpgsql AS $check$
DECLARE ordinary numeric;agent numeric;club_promo numeric;union_promo numeric;agent_promo numeric;locked numeric;held numeric; flags boolean; jcount int;ts int;
BEGIN
 SELECT chip_balance INTO ordinary FROM public.club_members WHERE club_id=x.club_id AND user_id=x.player_id;
 SELECT agent_wallet_balance INTO agent FROM public.agents WHERE club_id=x.club_id AND user_id=x.player_id;
 SELECT promo_balance INTO club_promo FROM public.clubs WHERE id=x.club_id;
 SELECT promo_wallet INTO union_promo FROM public.union_wallets WHERE union_id=x.union_id;
 SELECT promo_wallet_balance INTO agent_promo FROM public.agents WHERE club_id=x.club_id AND user_id=(CASE WHEN x.source_label='agents.promo_wallet_balance' THEN x.funder_id ELSE x.owner_id END);
 SELECT g.remaining,(g.closed_at IS NOT NULL) INTO locked,flags FROM public.ca_promo_play_through_grants g WHERE g.id=x.grant_id;
 SELECT amount INTO held FROM public.ca_promo_principal_custody WHERE grant_id=x.grant_id AND kind=x.holder_wallet AND entity_id=x.player_id;
 SELECT count(*) INTO jcount FROM public.chip_ledger l JOIN public.ca_promo_principal_return_receipts r ON r.ledger_id=l.id WHERE r.grant_id=x.grant_id AND l.from_type=x.holder_wallet AND l.from_entity_id=x.player_id AND l.to_type=x.kind AND l.to_label=x.source_label AND l.to_entity_id=x.funder_id AND l.amount=r.amount AND r.funded_from_id=x.funder_id AND l.category='reversal';
 SELECT count(*) INTO ts FROM public.chip_transactions t JOIN public.ca_promo_principal_return_receipts r ON r.ledger_id=(t.metadata->>'ledger_id')::uuid WHERE r.grant_id=x.grant_id AND t.transaction_type='promo_reversal' AND t.amount=r.amount AND t.from_user_id=x.player_id;
 IF (ordinary,agent) IS DISTINCT FROM (CASE x.holder_wallet WHEN 'player_wallet' THEN 32-returned ELSE 7 END,CASE x.holder_wallet WHEN 'agent_wallet' THEN 32-returned ELSE 0 END) OR (club_promo,union_promo,agent_promo) IS DISTINCT FROM (CASE WHEN x.source_label='clubs.promo_balance' THEN 75+returned ELSE 400 END,CASE WHEN x.source_label='union_wallets.promo_wallet' THEN 75+returned ELSE 400 END,CASE WHEN x.source_label='agents.promo_wallet_balance' THEN 75+returned ELSE 400 END) OR locked IS DISTINCT FROM 25-returned OR held IS DISTINCT FROM 25-returned OR flags IS DISTINCT FROM (returned=25) OR jcount<>receipt_count OR ts<>receipt_count OR (SELECT count(*) FROM public.chip_ledger WHERE club_id=x.club_id AND category='reversal')<>receipt_count OR (SELECT count(*) FROM public.union_wallet_transactions WHERE union_id=x.union_id AND tx_type='promo_reversal')<>(CASE x.kind WHEN 'union_wallet' THEN receipt_count ELSE 0 END) THEN RAISE EXCEPTION 'Conservation or receipt failure % % % % % % % % % %',x.case_name,ordinary,agent,club_promo,union_promo,agent_promo,locked,held,jcount,ts; END IF;
END $check$;
