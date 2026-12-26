create table private.bb_wallet_groups(id uuid primary key default gen_random_uuid(),name text not null check(length(btrim(name)) between 1 and 100));
create unique index bb_wallet_group_name on private.bb_wallet_groups(lower(name));
create table private.bb_wallet_members(customer_id text primary key references public.customers(customer_id),gid uuid not null references private.bb_wallet_groups);
create index bb_wallet_members_gid on private.bb_wallet_members(gid);
create table private.bb_wallet_receipts(transaction_id text primary key references public.bb_verified_bank_transactions(transaction_id) on delete cascade,gid uuid not null references private.bb_wallet_groups);
create index bb_wallet_receipts_gid on private.bb_wallet_receipts(gid);
revoke all on private.bb_wallet_groups,private.bb_wallet_members,private.bb_wallet_receipts from public,anon,authenticated;
create function private.bb_wallet_eligible(tid text,cid text) returns boolean language sql stable set search_path='' as $$
select exists(select from private.bb_wallet_receipts r join private.bb_wallet_members m using(gid) join public.customers c on c.customer_id=m.customer_id where r.transaction_id=tid and m.customer_id=cid and c.active) $$;
create function private.bb_wallet_split_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
perform pg_advisory_xact_lock(hashtext('BB_BANK_TX_'||upper(trim(new.transaction_id))));
if exists(select from private.bb_wallet_receipts where transaction_id=new.transaction_id) then raise exception 'Shared wallet already assigned'; end if;
return new; end $$;
create trigger wallet_split_guard before insert or update on public.bb_bank_outlet_shares for each row execute function private.bb_wallet_split_guard();
create function public.bb_wallet_admin(p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare op text:=p->>'op'; g uuid:=nullif(p->>'gid','')::uuid; ids text[]; tid text:=upper(trim(p->>'tid')); t public.bb_verified_bank_transactions; oldids text[]; res jsonb; a jsonb:=p->'args'; oldname text;
begin
if auth.uid() is null or public.bb_is_admin() is not true then raise exception 'Admin required'; end if;
if op='list' then return jsonb_build_object('groups',coalesce((select jsonb_agg(jsonb_build_object('id',w.id,'name',w.name,'members',array(select customer_id from private.bb_wallet_members where gid=w.id order by customer_id)) order by w.name) from private.bb_wallet_groups w),'[]'),'receipts',coalesce((select jsonb_object_agg(r.transaction_id,r.gid) from private.bb_wallet_receipts r join public.bb_verified_bank_transactions b using(transaction_id) where b.status='AVAILABLE'),'{}'));end if;
perform pg_advisory_xact_lock(hashtext('BB_WALLET_MEMBERS'));
if op='save' then
select array_agg(x order by x) into ids from jsonb_array_elements_text(p->'members') x;
if coalesce(cardinality(ids),0)<2 or (select count(*) from public.customers where active and customer_id=any(ids))<>cardinality(ids) then raise exception 'Choose at least two distinct active outlets';end if;
if g is null then insert into private.bb_wallet_groups(name) values(trim(p->>'name')) returning id into g;
else
select name into oldname from private.bb_wallet_groups where id=g;
select array_agg(customer_id order by customer_id) into oldids from private.bb_wallet_members where gid=g;
if oldids is null or to_jsonb(oldids) is distinct from p->'previous' then raise exception 'Membership changed. Reload groups';end if;
if oldids is distinct from ids and exists(select from private.bb_wallet_receipts r join public.bb_verified_bank_transactions b using(transaction_id) where r.gid=g and b.status='AVAILABLE') then raise exception 'Membership locked while shared funds remain';end if;
update private.bb_wallet_groups set name=trim(p->>'name') where id=g;delete from private.bb_wallet_members where gid=g;
end if;
insert into private.bb_wallet_members select x,g from unnest(ids) x;
elsif op in ('share','register') then
if op='register' then
tid:=upper(trim(a->>'p_transaction_id'));
if a->>'p_payer_identity_id' is null then
res:=public.bb_bank_register_invoice_tx_no_directory(a->>'p_customer_id',tid,(a->>'p_amount')::numeric,a->>'p_currency',a->>'p_invoice_currency',(a->>'p_exchange_rate')::numeric,(a->>'p_received_date')::date,a->>'p_payer_name',a->>'p_bank_name');
else
res:=public.bb_bank_register_invoice_tx_v4(a->>'p_customer_id',tid,(a->>'p_amount')::numeric,a->>'p_currency',a->>'p_invoice_currency',(a->>'p_exchange_rate')::numeric,(a->>'p_received_date')::date,(a->>'p_payer_identity_id')::bigint,a->>'p_bank_name');
end if;
if res->>'success' is distinct from 'true' then raise exception 'Registration rejected';end if;
end if;
perform pg_advisory_xact_lock(hashtext('BB_BANK_TX_'||tid));
select * into t from public.bb_verified_bank_transactions where transaction_id=tid for update;
if not found or t.status<>'AVAILABLE' or t.customer_id is distinct from p->>'customer' or not exists(select from private.bb_wallet_members m join public.customers c using(customer_id) where m.customer_id=t.customer_id and m.gid=g and c.active)
or exists(select from public.bb_bank_outlet_shares where transaction_id=tid) or exists(select from private.bb_customer_balance_group_sources where transaction_id=tid)
then raise exception 'Check current membership, receipt status, split or consolidation'; end if;
insert into private.bb_wallet_receipts values(tid,g);
else raise exception 'Unknown wallet action';end if;
insert into public.system_activity_log(actor_user_id,actor_staff_id,actor_name,module_key,action,entity_type,entity_id,summary,metadata)
values(auth.uid(),public.bb_actor_staff_id(),public.bb_actor_name(),'admin_work','WALLET_'||upper(op),'wallet_group',g::text,'Customer wallet '||op,jsonb_build_object('previousMembers',oldids,'previousName',oldname,'members',ids,'name',p->>'name','transactionId',tid,'customer',t.customer_id));
return coalesce(res,jsonb_build_object('success',true,'gid',g));end $$;
revoke execute on function public.bb_wallet_admin(jsonb) from public,anon;
grant execute on function public.bb_wallet_admin(jsonb) to authenticated;

create function private.bb_wallet_review_check() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.status='registered' and new.review_decision='new_invoice' and old.status is distinct from new.status then
 if (new.review_payload->>'wallet_group')::uuid is distinct from (select gid from private.bb_wallet_receipts where transaction_id=new.registered_transaction_id) then raise exception 'Registered destination differs from approved wallet';end if;
 end if;
 return new;end $$;
create trigger wallet_review_check before update of status on public.bb_bank_new_invoice_review_drafts for each row execute function private.bb_wallet_review_check();
create trigger wallet_consolidation_guard before insert or update of transaction_id on private.bb_customer_balance_group_sources for each row execute function private.bb_wallet_split_guard();
create or replace view public.bb_bank_balance_snapshot as  WITH entitlements AS (
         SELECT t_1.transaction_id,
            t_1.customer_id,
            t_1.amount AS share_amount
           FROM bb_verified_bank_transactions t_1
          WHERE NOT (EXISTS ( SELECT 1
                   FROM bb_bank_outlet_shares s_1
                  WHERE s_1.transaction_id = t_1.transaction_id))
        UNION ALL
         SELECT s_1.transaction_id,
            s_1.customer_id,
            s_1.allocated_amount
           FROM bb_bank_outlet_shares s_1
        ), spent AS (
         SELECT a.transaction_id,
            case when w.gid is not null then t_1.customer_id else COALESCE(cr.customer_id,p.customer_id,t_1.customer_id) end AS customer_id,
            COALESCE(sum(a.applied_bank_amount), 0::numeric) AS spent
           FROM bb_bank_balance_allocations a
             JOIN bb_verified_bank_transactions t_1 ON t_1.transaction_id = a.transaction_id
             LEFT JOIN private.bb_wallet_receipts w on w.transaction_id=a.transaction_id LEFT JOIN payments p ON p.payment_id = a.payment_id
             LEFT JOIN private.bb_customer_balance_refunds cr ON a.payment_source = 'REFUND'::text AND cr.refund_id = a.payment_id
          WHERE a.reversed_at IS NULL
          GROUP BY a.transaction_id, (case when w.gid is not null then t_1.customer_id else COALESCE(cr.customer_id,p.customer_id,t_1.customer_id) end)
        )
 SELECT t.transaction_id,
    e.customer_id,
    t.currency,
    t.invoice_currency,
    t.approved_exchange_rate,
    t.received_date,
    e.share_amount::numeric(18,4) AS original_amount,
        CASE
            WHEN t.status = 'USED'::text THEN e.share_amount
            WHEN t.status = 'CANCELLED'::text THEN 0::numeric
            ELSE COALESCE(s.spent, 0::numeric)
        END AS used_amount,
        CASE
            WHEN t.status = 'AVAILABLE'::text THEN GREATEST(0::numeric, e.share_amount - COALESCE(s.spent, 0::numeric))
            ELSE 0::numeric
        END AS remaining_amount,
    t.status
   FROM entitlements e
     JOIN bb_verified_bank_transactions t ON t.transaction_id = e.transaction_id
     LEFT JOIN spent s ON s.transaction_id = e.transaction_id AND s.customer_id = e.customer_id;
create view private.bb_wallet_choices as
select b.transaction_id,coalesce(m.customer_id,b.customer_id) customer_id,b.currency,b.invoice_currency,b.approved_exchange_rate,b.received_date,b.original_amount,b.used_amount,b.remaining_amount,b.status
from public.bb_bank_balance_snapshot b left join private.bb_wallet_receipts w using(transaction_id) left join private.bb_wallet_members m on m.gid=w.gid
where w.gid is null or exists(select from public.customers c where c.customer_id=m.customer_id and active);
do $do$ declare src text;begin select pg_get_functiondef(oid) into strict src from pg_proc where proname='bb_sales_save_invoice_split_payment' and pronamespace='public'::regnamespace; if md5(src)<>'63810e3d31d41f5ea44d1b6882cfa684' then raise exception 'Unexpected revision bb_sales_save_invoice_split_payment';end if;execute replace(src,'public.bb_bank_balance_snapshot','private.bb_wallet_choices');end $do$;
do $do$ declare src text;begin select pg_get_functiondef(oid) into strict src from pg_proc where proname='bb_sales_save_invoice_bundle_core_v1' and pronamespace='public'::regnamespace; if md5(src)<>'a40d20265a80271162539bdadb65cd3d' then raise exception 'Unexpected revision bb_sales_save_invoice_bundle_core_v1';end if;execute replace(src,'public.bb_bank_balance_snapshot','private.bb_wallet_choices');end $do$;
do $do$ declare src text;begin select pg_get_functiondef(oid) into strict src from pg_proc where proname='bb_sales_history_update_invoice_registered_wallet_v1' and pronamespace='public'::regnamespace; if md5(src)<>'b8de41ee3499df9bc207261a146cc266' then raise exception 'Unexpected revision bb_sales_history_update_invoice_registered_wallet_v1';end if;execute replace(src,'public.bb_bank_balance_snapshot','private.bb_wallet_choices');end $do$;
do $do$ declare src text;begin select pg_get_functiondef(oid) into strict src from pg_proc where proname='bb_bank_customer_has_available' and pronamespace='public'::regnamespace; if md5(src)<>'888f0dda62995210860e483f28be3565' then raise exception 'Unexpected revision bb_bank_customer_has_available';end if;execute replace(src,'public.bb_bank_balance_snapshot','private.bb_wallet_choices');end $do$;
do $do$ declare src text;begin select pg_get_functiondef(oid) into strict src from pg_proc where proname='bb_bank_review_bulk_prepare_v3' and pronamespace='public'::regnamespace; if md5(src)<>'8306fd40e49221a585e1ceed88011e4f' then raise exception 'Unexpected revision bb_bank_review_bulk_prepare_v3';end if;execute overlay(src placing $new$(e->>'selected')::boolean and e->>'wallet_group' is not null then
 if jsonb_array_length(coalesce(e->'outlet_shares','[]'))>0 then raise exception 'Cannot split shared wallet';end if;
 update public.bb_bank_new_invoice_review_drafts set review_payload=review_payload||jsonb_build_object('wallet_group',(e->>'wallet_group')::uuid) where draft_id=(e->>'draft_id')::uuid and review_batch_id=p_batch_id and review_payload->>'customer_id'=e->>'customer_id';
 if not found then raise exception 'Reviewed customer changed';end if;
 end if;
 if $new$ from 618 for 0);end $do$;
do $do$ declare src text;begin select pg_get_functiondef(oid) into strict src from pg_proc where proname='bb_invoice_selected_customer_bank_v1' and pronamespace='public'::regnamespace; if md5(src)<>'55c06370cda47f94e1c00cdd60cc25ec' then raise exception 'Unexpected revision bb_invoice_selected_customer_bank_v1';end if;execute replace(src,'public.bb_bank_balance_snapshot','private.bb_wallet_choices');end $do$;
do $do$ declare src text;begin select pg_get_functiondef(oid) into strict src from pg_proc where proname='bb_sales_save_invoice_multi_bank_v1' and pronamespace='public'::regnamespace; if md5(src)<>'1c1647e9116a7fe69d3cc41ad3ec9d30' then raise exception 'Unexpected revision bb_sales_save_invoice_multi_bank_v1';end if;execute replace(src,'public.bb_bank_balance_snapshot','private.bb_wallet_choices');end $do$;
do $do$ declare src text;begin select pg_get_functiondef(oid) into strict src from pg_proc where proname='bb_customer_bank_balance_list' and pronamespace='public'::regnamespace; if md5(src)<>'c3586313fb3ed03c4e66265b5e8c3ea2' then raise exception 'Unexpected revision bb_customer_bank_balance_list';end if;execute replace(src,'public.bb_bank_balance_snapshot','private.bb_wallet_choices');end $do$;
do $do$ declare src text;begin select pg_get_functiondef(oid) into strict src from pg_proc where proname='bb_customer_bank_balance_list_v2' and pronamespace='public'::regnamespace; if md5(src)<>'b3dc639c2f05bb062306bd1da73dbca6' then raise exception 'Unexpected revision bb_customer_bank_balance_list_v2';end if;execute replace(src,'public.bb_bank_balance_snapshot','private.bb_wallet_choices');end $do$;
do $do$ declare src text;begin select pg_get_functiondef(oid) into strict src from pg_proc where proname='bb_bank_validate_invoice_input' and pronamespace='public'::regnamespace; if md5(src)<>'c00d7aa64a1ba39ee69d63f685068fc2' then raise exception 'Unexpected revision bb_bank_validate_invoice_input';end if;execute replace(src,'public.bb_bank_balance_snapshot','private.bb_wallet_choices');end $do$;
do $do$ declare src text;begin select pg_get_functiondef(oid) into strict src from pg_proc where proname='bb_bank_guard_payment' and pronamespace='private'::regnamespace; if md5(src)<>'314c2526385e61ac6af24e69d6a75b2f' then raise exception 'Unexpected revision bb_bank_guard_payment';end if;execute overlay(src placing $new$exists(select from private.bb_wallet_receipts where transaction_id=reg.transaction_id) then
 if auth.uid() is null or not private.bb_wallet_eligible(reg.transaction_id,new.customer_id) then raise exception 'Outside wallet group';end if;
 if new.amount::text in ('NaN','Infinity','-Infinity') or new.exchange_rate::text in ('NaN','Infinity','-Infinity') then raise exception 'Invalid amount or rate'; end if;
 elsif $new$ from 2565 for 0);end $do$;
do $do$ declare src text;begin select pg_get_functiondef(oid) into strict src from pg_proc where proname='bb_invoice_bank_bulk_sync' and pronamespace='public'::regnamespace; if md5(src)<>'8ece1390e3584c2ba2ef773a3b6d623a' then raise exception 'Unexpected revision bb_invoice_bank_bulk_sync';end if;execute replace(src,'public.bb_bank_balance_snapshot','private.bb_wallet_choices');end $do$;
do $do$ declare src text;begin select pg_get_functiondef(oid) into strict src from pg_proc where proname='bb_wallet_close_small_remainder_v1' and pronamespace='private'::regnamespace; if md5(src)<>'2b02a801083d7cb147399ee4f9604a08' then raise exception 'Unexpected revision bb_wallet_close_small_remainder_v1';end if;execute overlay(src placing $new$and not private.bb_wallet_eligible(t.transaction_id,v_owner) $new$ from 2262 for 0);end $do$;
do $do$ declare src text;begin select pg_get_functiondef(oid) into strict src from pg_proc where proname='bb_bank_customer_available_transactions' and pronamespace='public'::regnamespace; if md5(src)<>'e52df0e96a3ef76cdf4a9e9f379cd885' then raise exception 'Unexpected revision bb_bank_customer_available_transactions';end if;execute replace(src,'public.bb_bank_balance_snapshot','private.bb_wallet_choices');end $do$;
create function public.bb_wallet_fifo(p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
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
 where m.gid=b.gid and c.active and inv.outstanding>0 and inv.currency in ('USD','KHR')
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
return result;end $$;
revoke execute on function public.bb_wallet_fifo(jsonb) from public,anon;
grant execute on function public.bb_wallet_fifo(jsonb) to authenticated;
