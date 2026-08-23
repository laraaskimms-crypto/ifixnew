-- V35 accounting/inventory hardening
-- 1) Rebuild customer/supplier balances from immutable ledger rows on every
--    relevant cloud write. This prevents multi-device last-write-wins drift.
-- 2) Keep the stored aggregate fields useful for dashboard queries.

create or replace function public.reconcile_customer_ledger(p_customer_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sales numeric := 0;
  v_returns numeric := 0;
  v_payments numeric := 0;
  v_visits integer := 0;
begin
  select coalesce(sum(total),0), count(*) into v_sales, v_visits
  from public.sales
  where customer_id = p_customer_id and status = 'completed' and coalesce(deleted_at, null) is null;

  select coalesce(sum(r.total),0) into v_returns
  from public.sale_returns r
  join public.sales s on s.id = r.original_sale_id
  where r.customer_id = p_customer_id
    and r.status = 'completed'
    and coalesce(r.deleted_at, null) is null
    and s.status = 'completed'
    and coalesce(s.deleted_at, null) is null;

  select coalesce(sum(amount),0) into v_payments
  from public.customer_payments
  where customer_id = p_customer_id and coalesce(deleted_at, null) is null;

  update public.customers
  set balance = v_sales - v_returns - v_payments,
      total_purchases = greatest(v_sales - v_returns, 0),
      visits_count = v_visits,
      last_visit_at = (select max(created_at) from public.sales where customer_id = p_customer_id and status='completed' and coalesce(deleted_at,null) is null),
      updated_at = now()
  where id = p_customer_id;
end;
$$;

create or replace function public.trg_reconcile_customer_ledger()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if old.customer_id is not null then perform public.reconcile_customer_ledger(old.customer_id); end if;
    return old;
  end if;
  if tg_table_name = 'customer_payments' then
    if new.customer_id is not null then perform public.reconcile_customer_ledger(new.customer_id); end if;
  elsif tg_table_name = 'sale_returns' then
    if new.customer_id is not null then perform public.reconcile_customer_ledger(new.customer_id); end if;
  elsif new.customer_id is not null then
    perform public.reconcile_customer_ledger(new.customer_id);
  end if;
  if tg_op = 'UPDATE' and old.customer_id is distinct from new.customer_id and old.customer_id is not null then
    perform public.reconcile_customer_ledger(old.customer_id);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_reconcile_customer_sales on public.sales;
create trigger trg_reconcile_customer_sales after insert or update or delete on public.sales
for each row execute function public.trg_reconcile_customer_ledger();
drop trigger if exists trg_reconcile_customer_payments on public.customer_payments;
create trigger trg_reconcile_customer_payments after insert or update or delete on public.customer_payments
for each row execute function public.trg_reconcile_customer_ledger();
drop trigger if exists trg_reconcile_customer_returns on public.sale_returns;
create trigger trg_reconcile_customer_returns after insert or update or delete on public.sale_returns
for each row execute function public.trg_reconcile_customer_ledger();

create or replace function public.reconcile_supplier_ledger(p_supplier_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_opening numeric := 0;
  v_purchases numeric := 0;
  v_returns numeric := 0;
  v_paid_at_purchase numeric := 0;
  v_payments numeric := 0;
begin
  select coalesce(opening_balance,0) into v_opening from public.suppliers where id=p_supplier_id;
  select coalesce(sum(total),0), coalesce(sum(paid_amount),0) into v_purchases, v_paid_at_purchase
    from public.purchases where supplier_id=p_supplier_id and status='completed' and coalesce(deleted_at,null) is null;
  select coalesce(sum(r.total),0) into v_returns
    from public.purchase_returns r join public.purchases p on p.id=r.original_purchase_id
    where r.supplier_id=p_supplier_id and r.status='completed' and coalesce(r.deleted_at,null) is null
      and p.status='completed' and coalesce(p.deleted_at,null) is null;
  select coalesce(sum(amount),0) into v_payments from public.supplier_payments where supplier_id=p_supplier_id and coalesce(deleted_at,null) is null;
  update public.suppliers set balance=v_opening+v_purchases-v_returns-v_paid_at_purchase-v_payments, updated_at=now() where id=p_supplier_id;
end;
$$;

create or replace function public.trg_reconcile_supplier_ledger()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op='DELETE' then
    if tg_table_name='supplier_payments' and old.supplier_id is not null then perform public.reconcile_supplier_ledger(old.supplier_id);
    elsif tg_table_name='purchase_returns' and old.supplier_id is not null then perform public.reconcile_supplier_ledger(old.supplier_id);
    elsif old.supplier_id is not null then perform public.reconcile_supplier_ledger(old.supplier_id); end if;
    return old;
  end if;
  if new.supplier_id is not null then perform public.reconcile_supplier_ledger(new.supplier_id); end if;
  if tg_op='UPDATE' and old.supplier_id is distinct from new.supplier_id and old.supplier_id is not null then
    perform public.reconcile_supplier_ledger(old.supplier_id);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_reconcile_supplier_purchases on public.purchases;
create trigger trg_reconcile_supplier_purchases after insert or update or delete on public.purchases
for each row execute function public.trg_reconcile_supplier_ledger();
drop trigger if exists trg_reconcile_supplier_payments on public.supplier_payments;
create trigger trg_reconcile_supplier_payments after insert or update or delete on public.supplier_payments
for each row execute function public.trg_reconcile_supplier_ledger();
drop trigger if exists trg_reconcile_supplier_returns on public.purchase_returns;
create trigger trg_reconcile_supplier_returns after insert or update or delete on public.purchase_returns
for each row execute function public.trg_reconcile_supplier_ledger();

-- Harden cloud sale stock decrement: never permit a sale line to push stock below zero.
create or replace function public.handle_sale_item_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_changed integer;
begin
  if new.product_id is not null then
    update public.products
      set stock_quantity = stock_quantity - new.quantity
      where id = new.product_id and stock_quantity >= new.quantity;
    get diagnostics v_changed = row_count;
    if v_changed <> 1 then
      raise exception 'INSUFFICIENT_STOCK:%', new.product_id using errcode='P0001';
    end if;
    insert into public.inventory_movements(product_id,type,quantity,reason,created_by,branch_id)
    values(new.product_id,'sale',-new.quantity,'بيع - فاتورة',auth.uid(),new.branch_id);
  end if;
  return new;
end;
$$;

-- Recompute existing stored balances once when this migration is installed.
do $$
declare r record;
begin
  for r in select id from public.customers loop perform public.reconcile_customer_ledger(r.id); end loop;
  for r in select id from public.suppliers loop perform public.reconcile_supplier_ledger(r.id); end loop;
end $$;
