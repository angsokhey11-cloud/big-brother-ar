-- Guard every outlet and invoice, including single-customer batch allocations.
create function private.bb_ar_check_receipt_day() returns trigger language plpgsql security definer set search_path='' as $$
declare sale date; received date;
begin
 select i.invoice_date,b.received_date into sale,received from public.payments p
 join public.bb_verified_bank_transactions b on b.transaction_id=upper(btrim(p.transaction_id))
 join public.invoices i on i.invoice_id=new.invoice_id
 where p.payment_id=new.payment_id and p.payment_source='Receivable' and lower(p.payment_method)='bank';
 if found and (sale is null or received is null or received<sale) then
 raise exception 'Bank receipt dated % cannot clear invoice dated %',to_char(received,'DD-Mon-YYYY'),to_char(sale,'DD-Mon-YYYY');
 end if;
 return new;
end $$;
create trigger bb_ar_check_receipt_day before insert or update of payment_id,invoice_id on public.payment_allocations for each row execute function private.bb_ar_check_receipt_day();
