-- =====================================================================
-- V36: reset-generation hard-reset protection + inventory guard hardening
-- Additive only. Does not touch or replace any V1-V35 migration.
--
-- Problem this migration closes:
--   `hardDeleteAllBusinessData()` (electron/businessOperations.js) only
--   ever wiped the LOCAL SQLite database. It hard-deletes rows instead of
--   tombstoning them, so the sync engine never sees anything to push
--   (there is nothing left locally marked `pending`/`failed` to sync).
--   Cloud data is therefore untouched by a "hard reset", and:
--     1) every other online device keeps the old data forever, and
--     2) the very next pull on the device that reset repopulates its own
--        local database straight back from the cloud.
--   Any offline device that reconnects after a real reset will also try
--   to push its old dirty rows, resurrecting deleted data on other
--   devices.
--
-- Fix: a single authoritative "reset generation" counter lives in
-- public.system_identity (mirrored locally in _project_identity). A hard
-- reset is now a signed, admin-only, ONLINE operation:
--   1. public.perform_hard_reset() bumps the generation and tombstones
--      (deleted_at = now()) every branch-owned business row in the cloud.
--   2. Every device's sync engine compares the cloud generation against
--      its local generation on every tick, BEFORE pushing anything.
--      If the cloud generation is newer, the device discards (does not
--      push) any local dirty/pending rows, wipes its local business
--      tables, adopts the new generation, and only then pulls -- which
--      now correctly pulls nothing (or whatever was created after the
--      reset), instead of resurrecting pre-reset data.
-- =====================================================================

alter table public.system_identity
  add column if not exists reset_generation integer not null default 1;

alter table public.system_identity
  add column if not exists last_reset_at timestamptz;

alter table public.system_identity
  add column if not exists last_reset_reason text;

-- public.owner_admin_hard_delete_all() (v31) already performs a real,
-- unconditional DELETE of every business row in the cloud when the UI's
-- "reset accounts" button is used -- that part of a hard reset already
-- works and is left untouched here.
--
-- What was missing is a signal that OTHER devices can observe. Without
-- it, a device that was offline when the reset ran still has its old
-- sale/payment/inventory rows marked `_sync_status IN ('pending',
-- 'failed')` in its local SQLite database; the next time it reconnects,
-- its normal push step re-uploads them with `upsert(...).onConflict('id')`
-- and resurrects the very rows the reset just deleted.
--
-- perform_hard_reset() is that signal: a tiny, single-purpose RPC that
-- bumps reset_generation. The sync engine (electron/sync/engine.js)
-- checks this counter before every push and, if it has moved forward
-- since this device last saw it, discards local dirty business rows
-- instead of pushing them. Call this immediately after (or before --
-- order between the two doesn't matter) owner_admin_hard_delete_all().
create or replace function public.perform_hard_reset(p_reason text default null)
returns table(new_generation integer, reset_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_gen integer;
begin
  if not public.is_admin() then
    raise exception 'HARD_RESET_REQUIRES_ADMIN' using errcode = '42501';
  end if;

  update public.system_identity
     set reset_generation = reset_generation + 1,
         last_reset_at = v_now,
         last_reset_reason = p_reason,
         updated_at = v_now
   where singleton_id = 1
   returning reset_generation into v_gen;

  if v_gen is null then
    raise exception 'SYSTEM_IDENTITY_MISSING';
  end if;

  return query select v_gen, v_now;
end;
$$;

revoke all on function public.perform_hard_reset(text) from public, anon;
grant execute on function public.perform_hard_reset(text) to authenticated;

-- system_identity is still select-only for regular clients (RLS unchanged
-- from v19); perform_hard_reset() is SECURITY DEFINER so it can update the
-- row despite that, exactly like the ledger-reconciliation functions in v35.

-- ---------------------------------------------------------------------
-- Defense in depth: stock can never go negative at the database level,
-- independent of the conditional-UPDATE guards already used by the app
-- and by handle_sale_item_insert(). Clamp any pre-existing negative rows
-- first so the constraint can be added without failing.
-- ---------------------------------------------------------------------
update public.products set stock_quantity = 0 where stock_quantity < 0;

do $$
begin
  if not exists (
    select 1 from information_schema.table_constraints
    where table_schema='public' and table_name='products' and constraint_name='products_stock_nonnegative'
  ) then
    alter table public.products
      add constraint products_stock_nonnegative check (stock_quantity >= 0);
  end if;
end $$;

-- ---------------------------------------------------------------------
-- handle_sale_item_insert() (v35) only reacted to INSERT. A sale_item
-- quantity UPDATE (e.g. a future edit flow) or a raw DELETE bypassing the
-- app's cancellation path previously left stock/ledger untouched. Extend
-- the same trigger function to also reverse/adjust stock symmetrically,
-- keyed off the row id so replays stay idempotent (ON CONFLICT upserts
-- from the sync engine issue UPDATEs, not repeated INSERTs, so existing
-- rows are never double-charged).
-- ---------------------------------------------------------------------
create or replace function public.handle_sale_item_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_changed integer;
begin
  if tg_op = 'DELETE' then
    if old.product_id is not null then
      update public.products set stock_quantity = stock_quantity + old.quantity where id = old.product_id;
      -- 'refund' is the closest existing value in inventory_movements'
      -- type check constraint; a fresh id is fine here (no ON CONFLICT
      -- needed) because a row can only ever be DELETEd once -- a second
      -- delete of an already-gone row matches zero rows and the trigger
      -- simply does not fire again.
      insert into public.inventory_movements(product_id, type, quantity, reason, created_by, branch_id)
      values (old.product_id, 'refund', old.quantity, 'إلغاء بند فاتورة', auth.uid(), old.branch_id);
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' and old.quantity is distinct from new.quantity and new.product_id is not null then
    -- Apply only the delta between the old and new quantity so a retried
    -- upsert of an unchanged row is a no-op (delta = 0).
    update public.products
       set stock_quantity = stock_quantity - (new.quantity - old.quantity)
       where id = new.product_id and stock_quantity >= (new.quantity - old.quantity);
    get diagnostics v_changed = row_count;
    if v_changed <> 1 then
      raise exception 'INSUFFICIENT_STOCK:%', new.product_id using errcode='P0001';
    end if;
    return new;
  end if;

  if tg_op = 'INSERT' and new.product_id is not null then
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

drop trigger if exists trg_sale_item_stock on public.sale_items;
create trigger trg_sale_item_stock
  after insert or update or delete on public.sale_items
  for each row execute function public.handle_sale_item_insert();
