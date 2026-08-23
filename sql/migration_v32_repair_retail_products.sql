-- v32: allow ordinary retail products to be attached to maintenance invoices.
-- These products are deducted from normal stock and remain part of the repair
-- invoice total. Existing repair material rows stay 'material'.
begin;

alter table public.repair_parts_used
  add column if not exists line_type text not null default 'material';

create index if not exists idx_repair_parts_used_line_type
  on public.repair_parts_used(repair_id, line_type);

commit;
