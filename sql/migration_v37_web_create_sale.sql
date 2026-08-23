-- =====================================================================
-- V37: atomic sale creation for browser (non-Electron) clients.
-- Additive only. Does not touch or replace any V1-V36 migration.
--
-- Why this exists: the Electron client wraps sale creation in one
-- SQLite transaction (electron/businessOperations.js createSale()).
-- The browser client has no local transactional database, so
-- src/lib/db/sales.js previously did the same job as several separate
-- Supabase calls (insert sale -> insert items -> record customer
-- purchase -> record payment), explicitly commented "development only".
-- That is not atomic (a mid-sequence failure leaves partial data) and
-- has no idempotency key (a retried call after a dropped response
-- creates a second invoice for the same cart).
--
-- web_create_sale() is the browser equivalent of createSale(): one
-- Postgres function call, one implicit transaction, replay-safe via a
-- client-generated sale id. It deliberately does NOT touch
-- customers.balance/total_purchases/visits_count directly -- those are
-- already recomputed from the ledger by
-- trg_reconcile_customer_ledger (migration_v35) whenever it sees a new
-- row in sales/customer_payments/sale_returns, so writing them here
-- too would just race that trigger.
--
-- Scope note (disclosed, not silently omitted): this function does not
-- yet replicate applyAvailableCreditToSales() (auto-applying a
-- customer's leftover credit from a previously cancelled invoice to a
-- brand-new one). That is a minor UX nicety, not a correctness issue --
-- the credit still exists on the customer's ledger and can be applied
-- manually via a payment allocation. Sale/purchase returns, payments,
-- stock adjust/transfer, and repairs are intentionally NOT ported in
-- this migration; those involve materially more intricate logic
-- (credit redistribution across invoices, cash-drawer state) that
-- should not be hand-ported without the ability to test against a
-- live database.
-- =====================================================================

create or replace function public.web_create_sale(p_payload jsonb)
returns public.sales
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sale_id uuid := coalesce(nullif(p_payload->>'sale_id','')::uuid, gen_random_uuid());
  v_branch_id uuid := (p_payload->>'branch_id')::uuid;
  v_cashier_id uuid := coalesce(nullif(p_payload->>'cashier_id','')::uuid, auth.uid());
  v_customer_id uuid := nullif(p_payload->>'customer_id','')::uuid;
  v_cart jsonb := coalesce(p_payload->'cart', '[]'::jsonb);
  v_item jsonb;
  v_subtotal numeric(12,2) := 0;
  v_discount numeric(12,2) := coalesce((p_payload->>'discount')::numeric, 0);
  v_tax numeric(12,2) := coalesce((p_payload->>'tax')::numeric, 0);
  v_total numeric(12,2);
  v_tendered numeric(12,2);
  v_paid numeric(12,2);
  v_change numeric(12,2);
  v_status text;
  v_now timestamptz := now();
  v_sale public.sales;
  v_existing public.sales;
  v_qty numeric(12,2);
  v_price numeric(12,2);
  v_line_total numeric(12,2);
  v_payment_id uuid;
begin
  if v_branch_id is null then raise exception 'BRANCH_REQUIRED'; end if;
  if not public.has_branch_access(v_branch_id) then
    raise exception 'branch-access-denied';
  end if;
  if jsonb_array_length(v_cart) = 0 then raise exception 'EMPTY_CART'; end if;

  -- Idempotent replay: a retried call with the same client-generated
  -- sale_id (crypto.randomUUID() on the browser side, generated once
  -- per user action) returns the row already committed by the first
  -- attempt instead of creating a duplicate invoice/stock deduction --
  -- the same guarantee createSale() gives the Electron client.
  select * into v_existing from public.sales where id = v_sale_id and deleted_at is null;
  if found then return v_existing; end if;

  for v_item in select * from jsonb_array_elements(v_cart) loop
    v_qty := (v_item->>'qty')::numeric;
    v_price := (v_item->>'price')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'INVALID_QUANTITY'; end if;
    if v_price is null or v_price < 0 then raise exception 'INVALID_PRICE'; end if;
    v_subtotal := v_subtotal + round(v_price * v_qty, 2);
  end loop;

  v_total := greatest(round(v_subtotal - v_discount + v_tax, 2), 0);
  v_tendered := coalesce((p_payload->>'paid_amount')::numeric, v_total);
  v_paid := least(greatest(v_tendered, 0), v_total);
  v_change := greatest(v_tendered - v_total, 0);
  v_status := case when v_paid <= 0 then 'unpaid' when v_paid < v_total then 'partial' else 'paid' end;

  if v_paid < v_total and v_customer_id is null then
    raise exception 'CUSTOMER_REQUIRED_FOR_CREDIT';
  end if;

  -- invoice_number is left to the column default (nextval('invoice_seq'),
  -- see sql/schema.sql) rather than replicating the Electron client's
  -- per-user-prefix numbering scheme (generateUserInvoiceNumber() in
  -- businessOperations.js). Both schemes rely on the same `unique not
  -- null` constraint as their real safety net; reusing the column
  -- default here is the one that's actually race-free (a single
  -- Postgres sequence), at the cost of web-created invoices looking
  -- different ("INV-20260823-00042") from desktop-created ones
  -- ("C00-000123"). Disclosed cosmetic difference, not a correctness
  -- gap.
  insert into public.sales(
    id, branch_id, cashier_id, customer_id, subtotal, discount, tax, total,
    paid_amount, change_amount, payment_method, payment_status, status,
    customer_name, notes, created_at, updated_at
  ) values (
    v_sale_id, v_branch_id, v_cashier_id, v_customer_id, v_subtotal, v_discount, v_tax, v_total,
    v_paid, v_change, coalesce(nullif(p_payload->>'payment_method',''), 'cash'), v_status, 'completed',
    nullif(p_payload->>'customer_name',''), nullif(p_payload->>'notes',''), v_now, v_now
  ) returning * into v_sale;

  for v_item in select * from jsonb_array_elements(v_cart) loop
    v_qty := (v_item->>'qty')::numeric;
    v_price := (v_item->>'price')::numeric;
    v_line_total := round(v_price * v_qty - coalesce((v_item->>'discount')::numeric, 0), 2);
    -- trg_sale_item_stock (AFTER INSERT on sale_items, migration_v36)
    -- performs the atomic, conditional stock decrement right here and
    -- raises INSUFFICIENT_STOCK itself if the row doesn't have enough
    -- stock -- that exception propagates out and rolls back this whole
    -- function, exactly like the Electron path's per-item UPDATE check.
    insert into public.sale_items(
      id, sale_id, branch_id, product_id, product_name, quantity, unit_price,
      original_unit_price, unit_cost, discount, total, created_at
    ) values (
      coalesce(nullif(v_item->>'item_id','')::uuid, gen_random_uuid()), v_sale_id, v_branch_id,
      (v_item->>'product_id')::uuid, v_item->>'name', v_qty, v_price,
      coalesce((v_item->>'default_price')::numeric, v_price), coalesce((v_item->>'cost')::numeric, 0),
      coalesce((v_item->>'discount')::numeric, 0), v_line_total, v_now
    );
  end loop;

  insert into public.invoices(id, sale_id, invoice_number, printed_count, created_at)
  values (gen_random_uuid(), v_sale_id, v_sale.invoice_number, 0, v_now);

  if v_customer_id is not null and v_paid > 0 then
    v_payment_id := gen_random_uuid();
    insert into public.customer_payments(id, customer_id, branch_id, amount, payment_method, paid_at, received_by, notes, created_at)
    values (v_payment_id, v_customer_id, v_branch_id, v_paid, coalesce(nullif(p_payload->>'payment_method',''), 'cash'), v_now, v_cashier_id, 'دفعة عند البيع', v_now);
    insert into public.customer_payment_allocations(id, payment_id, sale_id, amount, created_at)
    values (gen_random_uuid(), v_payment_id, v_sale_id, v_paid, v_now);
  end if;

  select * into v_sale from public.sales where id = v_sale_id;
  return v_sale;
end;
$$;

revoke all on function public.web_create_sale(jsonb) from public, anon;
grant execute on function public.web_create_sale(jsonb) to authenticated;
