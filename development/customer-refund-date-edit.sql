create table private.bb_customer_refund_date_audit(
 edit_id bigint generated always as identity primary key,
 refund_id text not null references private.bb_customer_balance_refunds(refund_id) on delete restrict,
 old_date date not null,new_date date not null check(new_date<>old_date),
 reason text not null check(length(btrim(reason)) between 3 and 1000),
 edited_by uuid not null,edited_by_name text not null,edited_at timestamptz not null default now()
);
create index bb_customer_refund_date_audit_ref_idx on private.bb_customer_refund_date_audit(refund_id,edit_id);
alter table private.bb_customer_refund_date_audit enable row level security;
revoke all on private.bb_customer_refund_date_audit from public,anon,authenticated;
create or replace function public.bb_customer_balance_refund_edit_date_v1(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 v_actor uuid:=auth.uid();v_id text:=btrim(coalesce(p_payload->>'refundId',''));v_reason text:=btrim(coalesce(p_payload->>'reason',''));
 v_date date:=nullif(p_payload->>'refundDate','')::date;v_old date:=nullif(p_payload->>'expectedDate','')::date;
 d private.bb_customer_balance_refunds%rowtype; v_source record;v_min date;v_total numeric;
begin
 if v_actor is null or not public.bb_is_active_user() or not public.bb_is_admin() or not public.bb_has_module_access('accounts_receivable','edit') then raise exception 'Admin A/R edit permission required';end if;
 if v_date is null or v_old is null or v_date>(now() at time zone 'Asia/Phnom_Penh')::date or length(v_reason) not between 3 and 1000 then raise exception 'Valid refund date, previous date and reason required';end if;
 select * into d from private.bb_customer_balance_refunds where refund_id=v_id for update;
 if not found or not public.bb_has_location_access(d.location_code) then raise exception 'Refund not found or access denied';end if;
 if d.status<>'AVAILABLE' or d.close_id is not null then raise exception 'Only unsettled refunds can be edited';end if;
 if d.refund_date=v_date then return jsonb_build_object('success',true,'unchanged',true,'refundId',v_id,'refundDate',v_date);end if;
 if d.refund_date<>v_old then raise exception 'Refund date changed; refresh history';end if;
 for v_source in select distinct transaction_id from public.bb_bank_balance_allocations where payment_source='REFUND' and payment_id=v_id and reversed_at is null order by transaction_id loop
  perform pg_advisory_xact_lock(hashtext('BB_BANK_TX_'||v_source.transaction_id));
  perform 1 from public.bb_verified_bank_transactions where transaction_id=v_source.transaction_id for update;
 end loop;
 select max(coalesce(t.received_date,t.created_at::date)),coalesce(sum(a.applied_bank_amount),0) into v_min,v_total from public.bb_bank_balance_allocations a join public.bb_verified_bank_transactions t on t.transaction_id=a.transaction_id where a.payment_id=v_id and a.payment_source='REFUND' and a.reversed_at is null;
 if v_min is null or v_total<>d.amount then raise exception 'Original refund allocations do not reconcile';end if;
 if v_date<v_min then raise exception 'Refund date cannot precede original bank receipt date (%)',v_min;end if;
 insert into private.bb_customer_refund_date_audit(refund_id,old_date,new_date,reason,edited_by,edited_by_name) values(v_id,d.refund_date,v_date,v_reason,v_actor,coalesce(public.bb_actor_name(),v_actor::text));
 update private.bb_customer_balance_refunds set refund_date=v_date,updated_at=now() where refund_id=v_id;
 return jsonb_build_object('success',true,'refundId',v_id,'oldDate',d.refund_date,'refundDate',v_date);
end;$$;
revoke all on function public.bb_customer_balance_refund_edit_date_v1(jsonb) from public,anon;
grant execute on function public.bb_customer_balance_refund_edit_date_v1(jsonb) to authenticated;
CREATE OR REPLACE FUNCTION public.bb_customer_balance_refund_history_v1(p_query text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if auth.uid() is null or not public.bb_is_active_user() or not public.bb_is_admin() or not public.bb_has_module_access('accounts_receivable','view') then raise exception 'Admin A/R view permission required';end if;
 return coalesce((select jsonb_agg(to_jsonb(h) order by h."createdAt" desc,h."refundId" desc) from (
 select d.refund_id "refundId",d.customer_id "customerId",d.customer_name "customer",d.salesman_staff_id "salesmanStaffId",d.location_code "locationCode",d.refund_date "date",d.currency,d.amount,d.status,d.close_id "closeId",d.reason,d.created_at "createdAt",r.reason "reversalReason",r.reversed_at "reversedAt",
 coalesce((select jsonb_agg(jsonb_build_object('transactionId',a.transaction_id,'amount',a.applied_bank_amount,'reversedAt',a.reversed_at) order by a.transaction_id) from public.bb_bank_balance_allocations a where a.payment_id=d.refund_id and a.payment_source='REFUND'),'[]'::jsonb) sources,
 (d.status='AVAILABLE' and d.close_id is null and public.bb_has_module_access('accounts_receivable','edit')) "canReverse",
 (d.status='AVAILABLE' and d.close_id is null and public.bb_has_module_access('accounts_receivable','edit')) "canEditDate",
 (select max(coalesce(t.received_date,t.created_at::date)) from public.bb_bank_balance_allocations a join public.bb_verified_bank_transactions t on t.transaction_id=a.transaction_id where a.payment_id=d.refund_id and a.payment_source='REFUND' and a.reversed_at is null) "earliestDate",
 coalesce((select jsonb_agg(jsonb_build_object('oldDate',e.old_date,'newDate',e.new_date,'reason',e.reason,'editedAt',e.edited_at,'editedBy',e.edited_by_name) order by e.edit_id desc) from private.bb_customer_refund_date_audit e where e.refund_id=d.refund_id),'[]'::jsonb) "dateEdits"
 from private.bb_customer_balance_refunds d left join private.bb_customer_balance_refund_reversals r on r.refund_id=d.refund_id
 where public.bb_has_location_access(d.location_code) and (btrim(coalesce(p_query,''))='' or strpos(lower(d.refund_id||' '||d.customer_name||' '||d.customer_id||' '||d.location_code),lower(btrim(p_query)))>0)
 order by d.created_at desc,d.refund_id desc limit 100
 ) h),'[]'::jsonb);
end;$function$
;
