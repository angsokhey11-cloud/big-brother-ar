CREATE OR REPLACE FUNCTION public.bb_ar_receive_batch_registered_outlets_v1(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
 v_tx text:=upper(btrim(coalesce(p_payload->>'transactionId','')));
 v_bank text:=nullif(btrim(coalesce(p_payload->>'bankPayment','')),'');
 v_ids text[];
 v_inv public.invoices%ROWTYPE;
 v_reg public.bb_verified_bank_transactions%ROWTYPE;
 v_id text;
 v_date date:=coalesce(nullif(p_payload->>'paymentDate','')::date,(now() at time zone 'Asia/Phnom_Penh')::date);
 v_currency text;
 v_count int:=0;
 v_customer_count int:=0;
 v_total numeric:=0;
 v_global_remaining numeric;
 v_paid numeric;
 v_outstanding numeric;
 v_paid_ids jsonb:='[]'::jsonb;
 v_payment_id text;
 v_first_payment_id text;
 v_actor text:=public.bb_actor_name();
 v_staff_id text:=public.bb_actor_staff_id();
 v_require record;
 v_bank_rate numeric;
BEGIN
 IF NOT public.bb_is_admin() OR auth.uid() IS NULL
   OR NOT public.bb_has_module_access('accounts_receivable','edit') THEN
   RAISE EXCEPTION 'Admin A/R approval required for multi-outlet bank clearing';
 END IF;
 IF lower(trim(coalesce(p_payload->>'paymentMethod',''))) <> 'bank'
   OR v_bank IS NULL OR length(v_tx)<4 OR length(v_tx)>160
 THEN RAISE EXCEPTION 'Choose Bank, actual receiving bank, and registered transaction ID';END IF;
 IF v_date>(now() at time zone 'Asia/Phnom_Penh')::date OR v_date<DATE '2000-01-01'
 THEN RAISE EXCEPTION 'Payment date outside allowed range';END IF;
 IF jsonb_typeof(p_payload->'invoiceIds') IS DISTINCT FROM 'array'
   OR jsonb_array_length(p_payload->'invoiceIds') NOT BETWEEN 2 AND 60
 THEN RAISE EXCEPTION 'Select 2 to 60 A/R invoices';END IF;
 SELECT array_agg(DISTINCT btrim(value) ORDER BY btrim(value)) INTO v_ids
 FROM jsonb_array_elements_text(p_payload->'invoiceIds');
 IF cardinality(v_ids)<>jsonb_array_length(p_payload->'invoiceIds')
   OR EXISTS(SELECT 1 FROM unnest(v_ids) x WHERE x='') THEN
   RAISE EXCEPTION 'Duplicate or missing invoice ID in bank batch';END IF;
 -- Same lock as the existing bank wallet payment trigger and outlet-share editor.
 PERFORM pg_advisory_xact_lock(hashtext('BB_BANK_TX_'||v_tx));
 SELECT * INTO v_reg FROM public.bb_verified_bank_transactions
 WHERE upper(btrim(transaction_id))=v_tx FOR UPDATE;
 IF NOT FOUND OR v_reg.status<>'AVAILABLE' THEN
   RAISE EXCEPTION 'Select an available Admin-registered bank receipt';END IF;
 IF v_reg.bank_name IS NOT NULL AND lower(btrim(v_reg.bank_name))<>lower(v_bank)
 THEN RAISE EXCEPTION 'Selected receiving bank does not match verified bank receipt';END IF;
 v_bank_rate:=case when v_reg.approved_exchange_rate>1 then v_reg.approved_exchange_rate else round(nullif(p_payload->>'exchangeRate','')::numeric,6) end;
 if v_date<v_reg.received_date then raise exception 'Payment date precedes bank receipt';end if;
 -- Sorted invoice locking prevents two simultaneous batch clearances from silently overlapping.
 FOREACH v_id IN ARRAY v_ids LOOP
  SELECT * INTO v_inv FROM public.invoices i
  WHERE i.invoice_id=v_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice % does not exist',v_id;END IF;
  IF coalesce(v_inv.outstanding,0)<=0 THEN
    RAISE EXCEPTION 'Invoice % has already been cleared',v_inv.invoice_no;END IF;
  IF v_inv.customer_id IS NULL OR v_inv.customer_id=''
     OR NOT EXISTS(SELECT 1 FROM public.customers c
       WHERE c.customer_id=v_inv.customer_id AND coalesce(c.active,true))
  THEN RAISE EXCEPTION 'Invoice % has no active customer',v_inv.invoice_no;END IF;
  IF EXISTS(SELECT 1 FROM public.ar_request_allocations a
    JOIN public.ar_payment_requests r ON r.request_id=a.request_id
    WHERE a.invoice_id=v_inv.invoice_id AND lower(coalesce(r.status,''))='processing')
  THEN RAISE EXCEPTION 'Invoice % has a Processing A/R request',v_inv.invoice_no;END IF;
  IF v_currency IS NULL THEN v_currency:=upper(coalesce(v_inv.currency,'USD'));END IF;
  IF upper(coalesce(v_inv.currency,'USD'))<>v_currency
    OR v_currency NOT IN ('USD','KHR') THEN
    RAISE EXCEPTION 'Multi-outlet bank batch invoices must use the same currency';END IF;
  if v_reg.received_date is null or v_inv.invoice_date>v_reg.received_date or v_inv.invoice_date is null then raise exception 'Receipt predates invoice %',v_inv.invoice_no;end if;
  if v_reg.currency<>v_currency and (v_bank_rate is null or v_bank_rate<=1 or v_bank_rate>=1e12) then raise exception 'Enter valid KHR per USD';end if;
  if not exists(select from private.bb_wallet_choices b where b.transaction_id=v_tx and b.customer_id=v_inv.customer_id and b.remaining_amount>0) then raise exception 'Receipt does not cover this outlet';end if;
  v_total:=v_total+v_inv.outstanding;
  v_count:=v_count+1;
 END LOOP;
 SELECT count(DISTINCT i.customer_id) INTO v_customer_count
 FROM public.invoices i WHERE i.invoice_id=ANY(v_ids);
 IF v_customer_count<2 THEN
   RAISE EXCEPTION 'Multi-outlet clearing requires invoices from two or more customers';END IF;
 -- Check each outlet's share and aggregate receipt before posting any payment.
 FOR v_require IN
 SELECT i.customer_id,sum(i.outstanding) AS needed
 FROM public.invoices i WHERE i.invoice_id=ANY(v_ids)
 GROUP BY i.customer_id
 LOOP
  IF coalesce((SELECT b.remaining_amount FROM private.bb_wallet_choices b
    WHERE b.transaction_id=v_reg.transaction_id AND b.customer_id=v_require.customer_id
     AND b.status='AVAILABLE'),0)<(case when v_reg.currency=v_currency then v_require.needed when v_reg.currency='USD' then v_require.needed/v_bank_rate else v_require.needed*v_bank_rate end) THEN
    RAISE EXCEPTION 'Not enough allocated bank balance for outlet %; needs % %',
        v_require.customer_id,v_require.needed,v_currency;
  END IF;
 END LOOP;
 SELECT v_reg.amount-coalesce(sum(a.applied_bank_amount),0)
   INTO v_global_remaining
 FROM public.bb_bank_balance_allocations a
 WHERE a.transaction_id=v_reg.transaction_id AND a.reversed_at IS NULL;
 IF v_global_remaining<(case when v_reg.currency=v_currency then v_total when v_reg.currency='USD' then v_total/v_bank_rate else v_total*v_bank_rate end) THEN RAISE EXCEPTION 'One bank receipt has insufficient remaining balance';END IF;
 -- ONE physical bank receipt, but ONE customer-owned payment per invoice.
 -- The existing private bank guard atomically debits the correct customer share.
 FOREACH v_id IN ARRAY v_ids LOOP
  SELECT * INTO v_inv FROM public.invoices i WHERE i.invoice_id=v_id;
  v_payment_id:=public.bb_next_prefixed_id('public.payments'::regclass,'payment_id','PAY',4);
  IF v_first_payment_id IS NULL THEN v_first_payment_id:=v_payment_id;END IF;
  INSERT INTO public.payments(
   payment_id,invoice_id,invoice_no_snapshot,payment_date,customer_id,
   customer_name_snapshot,location_code,salesperson_staff_id,salesperson_name_snapshot,
   payment_method,bank_payment,bank_reference,currency,exchange_rate,amount,
   physical_cash_usd,physical_cash_khr,note,transaction_id,
   entered_by_staff_id,entered_by_name_snapshot,approved_by_name_snapshot,
   payment_source,entered_by_user_id,approved_by_user_id
  ) VALUES(
   v_payment_id,v_inv.invoice_id,v_inv.invoice_no,v_date,v_inv.customer_id,
   v_inv.customer_name_snapshot,v_inv.location_code,v_inv.salesperson_staff_id,v_inv.salesperson_name_snapshot,
   'Bank',v_bank,nullif(trim(coalesce(p_payload->>'bankReference','')),''),
   v_inv.currency,case when v_reg.currency=v_inv.currency then coalesce(v_inv.exchange_rate,1) else v_bank_rate end,
   v_inv.outstanding,0,0,
   'Multi-outlet bank payment. '||coalesce(p_payload->>'note',''),
   v_reg.transaction_id,v_staff_id,v_actor,v_actor,'Receivable',auth.uid(),auth.uid()
  );
  INSERT INTO public.payment_allocations(
    allocation_id,payment_id,invoice_id,invoice_no_snapshot,applied_amount,currency
  ) VALUES(v_payment_id||'-01',v_payment_id,v_inv.invoice_id,v_inv.invoice_no,v_inv.outstanding,v_inv.currency);
  UPDATE public.invoices SET amount_paid=grand_total,outstanding=0,credit_amount=0,status='Paid'
  WHERE invoice_id=v_inv.invoice_id;
  v_paid_ids:=v_paid_ids||jsonb_build_array(v_payment_id);
 END LOOP;
 IF (SELECT count(*) FROM public.bb_bank_balance_allocations a
     WHERE a.payment_id IN (SELECT value FROM jsonb_array_elements_text(v_paid_ids))
       AND a.transaction_id=v_reg.transaction_id AND a.reversed_at IS NULL)<>v_count
 THEN RAISE EXCEPTION 'Bank payment allocations did not match the selected A/R invoices';END IF;
 RETURN jsonb_build_object('success',true,'paymentId',v_first_payment_id,
   'paymentIds',v_paid_ids,'approvedBy',v_actor,'invoiceCount',v_count,
   'totalAmount',v_total,'currency',v_currency,'customerCount',v_customer_count,
   'multiOutletBank',true,'bankTransactionId',v_reg.transaction_id);
END $function$;

CREATE OR REPLACE FUNCTION public.bb_bank_register_wallet_page(p_search text DEFAULT ''::text, p_status text DEFAULT ''::text, p_offset integer DEFAULT 0, p_limit integer DEFAULT 30,p_type text DEFAULT '')
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_q text:=lower(btrim(coalesce(p_search,''))); v_status text:=upper(btrim(coalesce(p_status,''))); v_result jsonb;
begin
 if auth.uid() is null or not public.bb_is_admin() then raise exception 'Admin access required' using errcode='42501'; end if;
 if v_status not in ('','AVAILABLE','USED') or p_offset is null or p_offset<0 or p_limit is null or p_limit not between 1 and 200 or length(v_q)>256 then raise exception 'Invalid history search or page'; end if;
 with base as (
 select w.gid,g.name group_name,case when w.gid is not null then 'Group' when exists(select from public.bb_bank_outlet_shares z where z.transaction_id=t.transaction_id) then 'Allocated' else 'Individual' end wallet_type,
 (select sum(s.remaining_amount) from public.bb_bank_balance_snapshot s where s.transaction_id=t.transaction_id) remaining,t.transaction_id,t.customer_id,c.customer_name,t.amount,t.currency,t.bank_name,t.payer_identity_id,t.payer_name,t.status,t.received_date,t.created_at,t.used_payment_id,coalesce(t.invoice_currency,t.currency) invoice_currency,coalesce(t.approved_exchange_rate,1) approved_exchange_rate
 from public.bb_verified_bank_transactions t left join private.bb_wallet_receipts w using(transaction_id) left join private.bb_wallet_groups g on g.id=w.gid left join public.customers c on c.customer_id=t.customer_id
 where t.status in ('AVAILABLE','USED')
 ), matched as (
 select b.* from base b where (p_type='' or b.wallet_type=p_type) and (v_status='' or b.status=v_status)
 and (v_q='' or strpos(lower(concat_ws(' ',b.group_name,b.customer_name,b.customer_id,b.transaction_id,b.bank_name,b.payer_name,b.used_payment_id,b.received_date::text)),v_q)>0
 or exists(select 1 from public.bb_bank_outlet_shares s join public.customers oc on oc.customer_id=s.customer_id where s.transaction_id=b.transaction_id and strpos(lower(concat_ws(' ',oc.customer_name,oc.customer_id)),v_q)>0))
 ), page as (
 select * from matched order by received_date desc nulls last,created_at desc,transaction_id desc offset p_offset limit p_limit
 )
 select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(p) order by p.received_date desc nulls last,p.created_at desc,p.transaction_id desc) from page p),'[]'::jsonb),'total',(select count(*) from matched),'available',(select count(*) from base where status='AVAILABLE'),'used',(select count(*) from base where status='USED')) into v_result;
 return v_result;
end $function$;
create table private.bb_smart_runs(id uuid primary key, actor uuid not null, recorded timestamptz not null default now(), lines jsonb not null);
revoke all on private.bb_smart_runs from public,anon,authenticated;
create index bb_runs_actor on private.bb_smart_runs(actor,recorded desc);
create function public.bb_wallet_manage(p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare x jsonb;res jsonb;
begin
 if auth.uid() is null or public.bb_is_admin() is not true then raise exception 'Admin required';end if;
 if p->>'op'='bulk' then
 if coalesce(jsonb_array_length(p->'rows'),0)<1 then raise exception 'Select receipts';end if;
 perform pg_advisory_xact_lock(hashtext('BB_WALLET_MEMBERS'));
 for x in select value from jsonb_array_elements(p->'rows') order by value->>'tid' loop
 perform pg_advisory_xact_lock(hashtext('BB_BANK_TX_'||(x->>'tid')));
 perform 1 from public.bb_verified_bank_transactions where transaction_id=x->>'tid' for update;
 if not exists(select from public.bb_bank_balance_snapshot s where s.transaction_id=x->>'tid' and s.customer_id=x->>'customer' and s.remaining_amount=(x->>'remaining')::numeric and s.currency=x->>'currency' and s.remaining_amount>0) then raise exception 'Balance changed. Refresh';end if;
 perform public.bb_wallet_admin(jsonb_build_object('op','share','gid',p->>'gid','tid',x->>'tid','customer',x->>'customer'));
 end loop;
 return '{"success":true}';
 end if;
 res:=public.bb_wallet_admin('{"op":"list"}');
 return res||jsonb_build_object('balances',coalesce((select jsonb_agg(z) from (select w.gid,s.currency,sum(s.remaining_amount) amount from private.bb_wallet_receipts w join public.bb_bank_balance_snapshot s using(transaction_id) where s.remaining_amount>0 group by w.gid,s.currency) z),'[]'));
end $$;
create function public.bb_smart_ar(p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare w jsonb;i jsonb;x jsonb;r jsonb;j jsonb; a numeric;rate numeric;debit numeric;run uuid; paid jsonb:='[]'; tid text; ids text[]; inv text[];ad boolean:=public.bb_is_admin(); op text:=p->>'op';
begin
 if auth.uid() is null or public.bb_has_module_access('accounts_receivable','edit') is not true then raise exception 'A/R payment permission required';end if;
 if op='history' then return (select coalesce(jsonb_agg(h),'[]') from (select id,recorded,lines from private.bb_smart_runs where actor=auth.uid() or ad order by recorded desc limit 100) h);end if;
 if op='post' then
 run:=(p->>'id')::uuid;
 if run is null or coalesce(jsonb_array_length(p->'lines'),0) not between 1 and 500 then raise exception 'Approve 1 to 500 lines';end if;
 insert into private.bb_smart_runs values(run,auth.uid(),now(),'[]');
 select array_agg(distinct value#>>'{wallet,tid}' order by value#>>'{wallet,tid}'),array_agg(distinct value#>>'{invoice,id}') into ids,inv from jsonb_array_elements(p->'lines');
 foreach tid in array ids loop perform pg_advisory_xact_lock(hashtext('BB_BANK_TX_'||tid));end loop;
 perform 1 from public.bb_verified_bank_transactions where transaction_id=any(ids) order by transaction_id for update;
 perform 1 from public.invoices where invoice_id=any(inv) order by invoice_id for update;
 end if;
 select coalesce(jsonb_agg(z order by z.day,z.tid,z.owner),'[]') into w from (
 select s.transaction_id tid,s.customer_id owner,s.received_date as day,s.remaining_amount balance,s.currency cur,s.approved_exchange_rate fx,t.bank_name bank,t.payer_name payer,g.id gid,coalesce(g.name,c.customer_name) name,
 case when g.id is not null then 'Group' when exists(select from public.bb_bank_outlet_shares o where o.transaction_id=s.transaction_id) then 'Allocated' else 'Individual' end kind,
 array(select b.customer_id from private.bb_wallet_choices b join public.customers cc using(customer_id) where b.transaction_id=s.transaction_id and (g.id is not null or b.customer_id=s.customer_id) and cc.active and (ad or private.bb_ar_has_assigned_location(cc.location_code)) order by b.customer_id) members
 from public.bb_bank_balance_snapshot s join public.bb_verified_bank_transactions t using(transaction_id) join public.customers c on c.customer_id=s.customer_id left join private.bb_wallet_receipts wr using(transaction_id) left join private.bb_wallet_groups g on g.id=wr.gid
 where s.remaining_amount>0 and s.status='AVAILABLE' and s.received_date<=(now() at time zone 'Asia/Phnom_Penh')::date and (ids is null or s.transaction_id=any(ids))) z where cardinality(z.members)>0;
 select coalesce(jsonb_agg(z order by z.day,z.num,z.id),'[]') into i from (
 select v.invoice_id id,v.invoice_no num,v.invoice_date as day,v.customer_id cid,c.customer_name name,l.location_name loc,v.outstanding balance,v.currency cur
 from public.invoices v join public.customers c using(customer_id) left join public.locations l on l.location_code=v.location_code
 where (inv is null or v.invoice_id=any(inv)) and c.active and v.outstanding>0 and v.invoice_date is not null and lower(trim(v.payment_method)) in ('credit','partially paid in bank','partially paid in cash')
 and (ad or (private.bb_ar_has_assigned_location(c.location_code) and public.bb_has_location_access(v.location_code))) and public.bb_authorized('accounts_receivable','edit',v.location_code)
 and not exists(select from public.ar_request_allocations aa join public.ar_payment_requests rr using(request_id) where aa.invoice_id=v.invoice_id and lower(rr.status)='processing')) z;
 if op='list' then return jsonb_build_object('wallets',w,'invoices',i);end if;
 if op is distinct from 'post' then raise exception 'Unknown action';end if;
 for x in select value from jsonb_array_elements(p->'lines') loop
 r:=x->'wallet';j:=x->'invoice';
 if not exists(select from jsonb_array_elements(w) where value=r) or not exists(select from jsonb_array_elements(i) where value=j) or not ((r->'members') ? (j->>'cid')) or (j->>'day')::date>(r->>'day')::date then raise exception 'Stale or ineligible match. Recalculate';end if;
 a:=(x->>'amount')::numeric;rate:=case when r->>'cur'=j->>'cur' then 1 else (x->>'rate')::numeric end;
 if a is null or a<=0 or a>(j->>'balance')::numeric or a<>trunc(a,case when j->>'cur'='USD' then 2 else 0 end) or rate is null or (r->>'cur'<>j->>'cur' and (rate<=1 or rate>=1e12 or rate<>round(rate,6) or ((r->>'fx')::numeric>1 and rate<>(r->>'fx')::numeric))) then raise exception 'Invalid amount or rate';end if;
 debit:=round(case when rate=1 then a when r->>'cur'='USD' then a/rate else a*rate end,4);
 if debit<=0 or debit is distinct from (x->>'debit')::numeric or not exists(select from public.bb_bank_balance_snapshot s where s.transaction_id=r->>'tid' and s.customer_id=r->>'owner' and s.remaining_amount>=debit) then raise exception 'Insufficient wallet or different conversion. Recalculate';end if;
 x:=jsonb_build_object('wallet',r,'invoice',j,'amount',a,'rate',rate,'debit',debit,'approvedBy',public.bb_actor_name(),'payment',public.bb_ar_receive_payment_v2(jsonb_build_object('invoiceId',j->>'id','paymentMethod','Bank','amount',a,'bankPayment',coalesce(nullif(r->>'bank',''),'Bank'),'transactionId',r->>'tid','paymentDate',r->>'day','exchangeRate',rate,'note','Smart A/R '||run)));
 if not exists(select from public.bb_bank_balance_allocations b where b.payment_id=x#>>'{payment,paymentId}' and b.transaction_id=r->>'tid' and b.applied_bank_amount=debit and b.reversed_at is null) then raise exception 'Unexpected debit';end if;
 paid:=paid||jsonb_build_array(x);
 end loop;
 update private.bb_smart_runs set lines=paid where id=run;
 return jsonb_build_object('id',run,'count',jsonb_array_length(paid));
end $$;
revoke execute on function public.bb_wallet_manage(jsonb),public.bb_smart_ar(jsonb),public.bb_bank_register_wallet_page(text,text,integer,integer,text) from public,anon;
grant execute on function public.bb_wallet_manage(jsonb),public.bb_smart_ar(jsonb),public.bb_bank_register_wallet_page(text,text,integer,integer,text) to authenticated;
CREATE OR REPLACE FUNCTION public.bb_wallet_fifo(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare tid text:=p->>'tid'; b record; i record; fx numeric; rate numeric; avail numeric; amt numeric; debit numeric; plan jsonb:='[]'; pay jsonb:='[]'; item jsonb; result jsonb; d date; 
begin
if auth.uid() is null or public.bb_has_module_access('accounts_receivable','edit') is not true then raise exception 'A/R edit required';end if;
if tid is null then
 return (select coalesce(jsonb_agg(jsonb_build_object('tid',s.transaction_id,'name',g.name,'currency',s.currency,'remaining',s.remaining_amount,'received',s.received_date,'rate',s.approved_exchange_rate) order by s.received_date,s.transaction_id),'[]')
 from public.bb_bank_balance_snapshot s join private.bb_wallet_receipts w using(transaction_id) join private.bb_wallet_groups g on g.id=w.gid
 where s.remaining_amount>0 and s.status='AVAILABLE' and exists(select from private.bb_wallet_members m join public.customers c using(customer_id) where m.gid=w.gid and c.active and (public.bb_is_admin() or private.bb_ar_has_assigned_location(c.location_code))));
end if;
perform pg_advisory_xact_lock(hashtext('BB_BANK_TX_'||upper(trim(tid))));
perform 1 from public.bb_verified_bank_transactions where transaction_id=tid for update;
select s.*,t.bank_name,w.gid into b from public.bb_bank_balance_snapshot s join private.bb_wallet_receipts w using(transaction_id) join public.bb_verified_bank_transactions t using(transaction_id) where s.transaction_id=tid and s.status='AVAILABLE' and s.remaining_amount>0;
if not found or not exists(select 1 from private.bb_wallet_members m join public.customers c using(customer_id) where m.gid=b.gid and c.active and (public.bb_is_admin() or private.bb_ar_has_assigned_location(c.location_code))) then raise exception 'Shared balance unavailable';end if;
avail:=b.remaining_amount;
fx:=case when b.approved_exchange_rate>1 then b.approved_exchange_rate else nullif(p->>'rate','')::numeric end;
d:=coalesce(nullif(p->>'date','')::date,b.received_date);
if d is null or d<b.received_date or d>(now() at time zone 'Asia/Phnom_Penh')::date then raise exception 'Invalid payment date';end if;
for i in select inv.* from public.invoices inv join private.bb_wallet_members m on m.customer_id=inv.customer_id join public.customers c on c.customer_id=m.customer_id
 where m.gid=b.gid and inv.invoice_date<=b.received_date and c.active and inv.outstanding>0 and inv.currency in ('USD','KHR')
 and lower(trim(inv.payment_method)) in ('credit','partially paid in bank','partially paid in cash')
 and (public.bb_is_admin() or (private.bb_ar_has_assigned_location(c.location_code) and public.bb_has_location_access(inv.location_code)))
 and public.bb_authorized('accounts_receivable','edit',inv.location_code)
 and (not (p?'ids') or (p->'ids') ? inv.invoice_id)
 and not exists(select from public.ar_request_allocations a join public.ar_payment_requests r using(request_id) where a.invoice_id=inv.invoice_id and lower(r.status)='processing')
 order by inv.invoice_date,inv.invoice_no,inv.invoice_id for update of inv loop
 exit when avail<=0 or (avail<b.remaining_amount and avail<case when b.currency='USD' then 0.10 else 500 end);
 rate:=case when b.currency=i.currency then 1 else fx end;
 if b.currency<>i.currency and (rate is null or rate<=1 or rate::text in ('NaN','Infinity','-Infinity')) then raise exception 'Enter KHR per USD for mixed currencies';end if;
 amt:=least(i.outstanding,trunc(case when b.currency=i.currency then avail when b.currency='KHR' then avail/rate else avail*rate end,case when i.currency='USD' then 2 else 0 end));
 exit when amt<=0;
 debit:=round(case when b.currency=i.currency then amt when b.currency='KHR' then amt*rate else amt/rate end,4);
 if debit<=0 or debit>avail then raise exception 'Check exchange rate';end if;
 plan:=plan||jsonb_build_array(jsonb_build_object('id',i.invoice_id,'invoice',i.invoice_no,'customer',i.customer_name_snapshot,'date',i.invoice_date,'amount',amt,'outstanding',i.outstanding,'currency',i.currency,'debit',debit,'rate',rate));
 avail:=avail-debit;
end loop;
result:=jsonb_build_object('tid',tid,'date',d,'before',b.remaining_amount,'currency',b.currency,'lines',plan,'remaining',avail);
if p?'confirm' then
 if result is distinct from p->'confirm' or plan='[]' then raise exception 'Balances changed. Preview again';end if;
 for item in select value from jsonb_array_elements(plan) loop
 pay:=pay||jsonb_build_array(public.bb_ar_receive_payment_v2(jsonb_build_object('invoiceId',item->>'id','paymentMethod','Bank','paymentDate',d,'amount',item->'amount','bankPayment',coalesce(nullif(b.bank_name,''),'Bank'),'transactionId',tid,'exchangeRate',item->'rate','note','Group FIFO '||b.gid)));
 end loop;
 result:=result||jsonb_build_object('payments',pay);
end if;
return result;end $function$
;
