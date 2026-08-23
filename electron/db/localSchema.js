// Local SQLite schema — mirrors the Supabase/Postgres schema table-for-table
// (see ../../sql/schema.sql + migrations) so every existing query pattern
// keeps working unchanged against the local cache. Each business table gets
// extra "_sync_*" bookkeeping columns; these never leak into data returned
// to the renderer (the query engine strips them before sending results).

const TABLES_SQL = `
create table if not exists branches (
  id text primary key,
  name text,
  code text,
  address text,
  phone text,
  logo text,
  tax_rate real default 0,
  printer_name text,
  printer_config text,
  label_printer_config text,
  is_active integer default 1,
  created_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists profiles (
  id text primary key,
  full_name text,
  username text,
  auth_email text,
  password_hash text,
  role text,
  is_active integer default 1,
  branch_id text,
  last_login_at text,
  is_owner_admin integer default 0,
  allowed_routes text,
  invoice_prefix text,
  created_at text,
  updated_at text,
  deleted_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists categories (
  id text primary key,
  name text,
  name_en text,
  color text,
  icon text,
  branch_id text,
  created_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists products (
  id text primary key,
  name text,
  name_en text,
  barcode text,
  category_id text,
  branch_id text,
  price real default 0,
  cost real default 0,
  stock_quantity real default 0,
  low_stock_threshold real default 5,
  unit text,
  image_url text,
  is_active integer default 1,
  is_raw_material integer default 0,
  created_at text,
  updated_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists customers (
  id text primary key,
  name text,
  phone text,
  repair_type text,
  branch_id text,
  total_purchases real default 0,
  balance real default 0,
  visits_count integer default 0,
  last_visit_at text,
  created_at text,
  updated_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists sales (
  id text primary key,
  invoice_number text,
  branch_id text,
  cashier_id text,
  customer_id text,
  employee_id text,
  subtotal real default 0,
  discount real default 0,
  tax real default 0,
  total real default 0,
  paid_amount real default 0,
  change_amount real default 0,
  payment_method text,
  payment_status text default 'paid',
  status text default 'completed',
  customer_name text,
  notes text,
  created_at text,
  updated_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists sale_items (
  id text primary key,
  sale_id text,
  branch_id text,
  product_id text,
  product_name text,
  quantity real default 1,
  unit_price real default 0,
  original_unit_price real,
  unit_cost real default 0,
  discount real default 0,
  total real default 0,
  created_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists sale_returns (
  id text primary key, original_sale_id text not null, branch_id text, customer_id text,
  total real default 0, refund_method text default 'cash', status text default 'completed',
  created_by text, notes text, created_at text, updated_at text, deleted_at text,
  _sync_status text default 'synced', _dirty integer default 0, _deleted integer default 0,
  _retry_count integer default 0, _last_error text, _local_updated_at text
);

create table if not exists sale_return_items (
  id text primary key, return_id text not null, original_sale_id text not null,
  original_sale_item_id text not null, branch_id text, product_id text,
  quantity real default 0, unit_price real default 0, unit_cost real default 0, total real default 0,
  created_at text, updated_at text, deleted_at text,
  _sync_status text default 'synced', _dirty integer default 0, _deleted integer default 0,
  _retry_count integer default 0, _last_error text, _local_updated_at text
);

create table if not exists invoices (
  id text primary key,
  sale_id text,
  invoice_number text,
  printed_count integer default 0,
  last_printed_at text,
  created_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists inventory_movements (
  id text primary key,
  product_id text,
  branch_id text,
  type text,
  quantity real default 0,
  reason text,
  created_by text,
  created_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists transactions (
  id text primary key,
  type text,
  branch_id text,
  amount real default 0,
  category text,
  description text,
  txn_date text,
  created_by text,
  created_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists employees (
  id text primary key,
  name text,
  phone text,
  salary real default 0,
  default_commission_percent real default 0,
  is_active integer default 1,
  notes text,
  created_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists employee_branch_rates (
  id text primary key,
  employee_id text,
  branch_id text,
  commission_percent real default 0,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists employee_transactions (
  id text primary key,
  employee_id text,
  type text,
  amount real default 0,
  branch_id text,
  sale_id text,
  description text,
  txn_date text,
  created_by text,
  created_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists stock_transfers (
  id text primary key,
  from_branch_id text,
  to_branch_id text,
  from_product_id text,
  to_product_id text,
  product_name text,
  quantity real default 0,
  note text,
  created_by text,
  created_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists suppliers (
  id text primary key,
  name text,
  phone text,
  address text,
  notes text,
  opening_balance real default 0,
  balance real default 0,
  branch_id text,
  created_at text,
  updated_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists purchases (
  id text primary key,
  invoice_number text,
  supplier_id text,
  branch_id text,
  subtotal real default 0,
  total real default 0,
  paid_amount real default 0,
  status text default 'completed',
  notes text,
  created_by text,
  created_at text,
  updated_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists purchase_items (
  id text primary key,
  purchase_id text,
  branch_id text,
  product_id text,
  product_name text,
  quantity real default 1,
  unit_cost real default 0,
  total real default 0,
  created_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists purchase_returns (
  id text primary key, original_purchase_id text not null, supplier_id text, branch_id text,
  total real default 0, status text default 'completed', created_by text, notes text,
  created_at text, updated_at text, deleted_at text,
  _sync_status text default 'synced', _dirty integer default 0, _deleted integer default 0,
  _retry_count integer default 0, _last_error text, _local_updated_at text
);
create table if not exists purchase_return_items (
  id text primary key, return_id text not null, original_purchase_id text not null,
  original_purchase_item_id text not null, supplier_id text, branch_id text, product_id text,
  quantity real default 0, unit_cost real default 0, total real default 0,
  created_at text, updated_at text, deleted_at text,
  _sync_status text default 'synced', _dirty integer default 0, _deleted integer default 0,
  _retry_count integer default 0, _last_error text, _local_updated_at text
);

create table if not exists supplier_payments (
  id text primary key,
  supplier_id text,
  branch_id text,
  amount real default 0,
  method text default 'cash',
  note text,
  txn_date text,
  created_by text,
  created_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists cash_shifts (
  id text primary key, branch_id text, opened_by text, opened_at text, opening_float real default 0,
  closed_by text, closed_at text, actual_cash_counted real, expected_cash real, difference real,
  status text default 'open', notes text, created_at text, updated_at text,
  _sync_status text default 'synced', _dirty integer default 0, _deleted integer default 0,
  _retry_count integer default 0, _last_error text, _local_updated_at text
);
create table if not exists cash_movements (
  id text primary key, shift_id text, branch_id text, type text, amount real default 0, reason text,
  created_by text, created_at text, _sync_status text default 'synced', _dirty integer default 0,
  _deleted integer default 0, _retry_count integer default 0, _last_error text, _local_updated_at text
);
create table if not exists customer_payments (
  id text primary key, customer_id text, branch_id text, amount real default 0, payment_method text,
  paid_at text, received_by text, notes text, created_at text,
  _sync_status text default 'synced', _dirty integer default 0, _deleted integer default 0,
  _retry_count integer default 0, _last_error text, _local_updated_at text
);
create table if not exists customer_payment_allocations (
  id text primary key, payment_id text, sale_id text, amount real default 0, created_at text,
  _sync_status text default 'synced', _dirty integer default 0, _deleted integer default 0,
  _retry_count integer default 0, _last_error text, _local_updated_at text
);

-- ============================================================
-- PlayStation Repair module — additive tables only. Nothing above
-- this line is touched. Same mirrored-table pattern as every other
-- business table: _sync_* bookkeeping columns, soft delete via
-- _deleted/deleted_at, updated_at watermark for incremental sync.
-- ============================================================

create table if not exists technicians (
  id text primary key,
  name text,
  phone text,
  specialty text,
  commission_percent real default 0,
  is_active integer default 1,
  branch_id text,
  notes text,
  created_at text,
  updated_at text,
  deleted_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists repair_orders (
  id text primary key,
  repair_number text,
  branch_id text,
  customer_id text,
  customer_name text,
  customer_phone text,
  device_type text,
  device_model text,
  serial_number text,
  reported_issue text,
  device_condition text,
  accessories_received text,
  technician_id text,
  status text default 'received',
  diagnosis text,
  required_parts_notes text,
  labor_cost real default 0,
  parts_cost real default 0,
  discount real default 0,
  estimated_total real default 0,
  total real default 0,
  deposit_amount real default 0,
  paid_amount real default 0,
  remaining_amount real default 0,
  approval_status text default 'pending',
  approved_at text,
  expected_delivery_date text,
  delivered_at text,
  cancelled_reason text,
  warranty_days integer default 0,
  warranty_start_date text,
  warranty_expiry_date text,
  is_warranty_claim integer default 0,
  original_repair_id text,
  notes text,
  created_by text,
  created_at text,
  updated_at text,
  deleted_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists repair_status_history (
  id text primary key,
  repair_id text,
  branch_id text,
  status text,
  notes text,
  changed_by text,
  created_at text,
  updated_at text,
  deleted_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists repair_parts_used (
  id text primary key,
  repair_id text,
  branch_id text,
  product_id text,
  product_name text,
  quantity real default 1,
  unit_cost real default 0,
  unit_price real default 0,
  total real default 0,
  stock_deducted integer default 0,
  line_type text default 'material',
  created_by text,
  created_at text,
  updated_at text,
  deleted_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists repair_payments (
  id text primary key,
  repair_id text,
  branch_id text,
  customer_id text,
  amount real default 0,
  payment_method text default 'cash',
  payment_type text default 'payment',
  received_by text,
  notes text,
  created_at text,
  updated_at text,
  deleted_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists repair_photos (
  id text primary key,
  repair_id text,
  branch_id text,
  stage text default 'before',
  file_path text,
  caption text,
  created_by text,
  created_at text,
  updated_at text,
  deleted_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create table if not exists repair_notifications (
  id text primary key,
  repair_id text,
  branch_id text,
  event_type text,
  channel text default 'whatsapp',
  message text,
  sent_by text,
  created_at text,
  updated_at text,
  deleted_at text,
  _sync_status text default 'synced',
  _dirty integer default 0,
  _deleted integer default 0,
  _retry_count integer default 0,
  _last_error text,
  _local_updated_at text
);

create index if not exists idx_technicians_branch on technicians(branch_id);
create index if not exists idx_repair_orders_branch on repair_orders(branch_id);
create index if not exists idx_repair_orders_status on repair_orders(status);
create index if not exists idx_repair_orders_serial on repair_orders(serial_number);
create index if not exists idx_repair_orders_customer on repair_orders(customer_id);
create index if not exists idx_repair_orders_technician on repair_orders(technician_id);
create index if not exists idx_repair_orders_number on repair_orders(repair_number);
create index if not exists idx_repair_status_history_repair on repair_status_history(repair_id);
create index if not exists idx_repair_parts_used_repair on repair_parts_used(repair_id);
create index if not exists idx_repair_parts_used_product on repair_parts_used(product_id);
create index if not exists idx_repair_payments_repair on repair_payments(repair_id);
create index if not exists idx_repair_photos_repair on repair_photos(repair_id);
create index if not exists idx_repair_notifications_repair on repair_notifications(repair_id);

create index if not exists idx_technicians_sync on technicians(_sync_status);
create index if not exists idx_repair_orders_sync on repair_orders(_sync_status);
create index if not exists idx_repair_status_history_sync on repair_status_history(_sync_status);
create index if not exists idx_repair_parts_used_sync on repair_parts_used(_sync_status);
create index if not exists idx_repair_payments_sync on repair_payments(_sync_status);
create index if not exists idx_repair_photos_sync on repair_photos(_sync_status);
create index if not exists idx_repair_notifications_sync on repair_notifications(_sync_status);

-- sync bookkeeping
create table if not exists _sync_meta (
  table_name text primary key,
  last_pulled_at text,
  last_pulled_id text
);

-- User provisioning is deliberately separate from the generic data queue.
-- It contains only encrypted password material and is consumed by a
-- server-side RPC; plaintext passwords never reach SQLite or Supabase.
create table if not exists _user_outbox (
  user_id text primary key,
  operation text not null check (operation in ('upsert', 'delete')),
  auth_email text,
  password_ciphertext text,
  full_name text,
  username text,
  role text,
  branch_id text,
  is_active integer default 1,
  is_owner_admin integer default 0,
  allowed_routes text,
  invoice_prefix text,
  created_at text not null,
  updated_at text not null,
  attempt_count integer default 0,
  last_error text
);

create table if not exists _sync_conflicts (
  id integer primary key autoincrement,
  table_name text not null,
  record_id text not null,
  local_updated_at text,
  remote_updated_at text,
  remote_payload text not null,
  created_at text not null,
  resolved_at text
);

create table if not exists _sync_log (
  id integer primary key autoincrement,
  table_name text not null,
  record_id text,
  operation text not null,
  attempt_count integer default 1,
  result text not null,
  error_reason text,
  occurred_at text not null
);

create index if not exists idx_products_branch on products(branch_id);
create index if not exists idx_sales_branch on sales(branch_id);
create index if not exists idx_sale_items_sale on sale_items(sale_id);
create index if not exists idx_sale_returns_sale on sale_returns(original_sale_id);
create index if not exists idx_sale_return_items_return on sale_return_items(return_id);
create index if not exists idx_sale_return_items_original on sale_return_items(original_sale_item_id);
create index if not exists idx_customers_branch on customers(branch_id);
create index if not exists idx_inventory_movements_product on inventory_movements(product_id);
create index if not exists idx_transactions_branch on transactions(branch_id);
create index if not exists idx_suppliers_branch on suppliers(branch_id);
create index if not exists idx_purchases_branch on purchases(branch_id);
create index if not exists idx_purchases_supplier on purchases(supplier_id);
create index if not exists idx_purchase_items_purchase on purchase_items(purchase_id);
create index if not exists idx_purchase_returns_supplier on purchase_returns(supplier_id);
create index if not exists idx_purchase_return_items_return on purchase_return_items(return_id);
create index if not exists idx_supplier_payments_supplier on supplier_payments(supplier_id);
create index if not exists idx_cash_shifts_branch on cash_shifts(branch_id);
create unique index if not exists idx_cash_shifts_one_open_per_branch on cash_shifts(branch_id) where status = 'open' and _deleted = 0;
create index if not exists idx_cash_movements_shift on cash_movements(shift_id);
create index if not exists idx_customer_payments_customer on customer_payments(customer_id);
create index if not exists idx_customer_payment_allocations_sale on customer_payment_allocations(sale_id);

-- generic "find anything pending/failed" index used heavily by the sync engine
create index if not exists idx_branches_sync on branches(_sync_status);
create index if not exists idx_profiles_sync on profiles(_sync_status);
create index if not exists idx_categories_sync on categories(_sync_status);
create index if not exists idx_products_sync on products(_sync_status);
create index if not exists idx_customers_sync on customers(_sync_status);
create index if not exists idx_sales_sync on sales(_sync_status);
create index if not exists idx_sale_items_sync on sale_items(_sync_status);
create index if not exists idx_invoices_sync on invoices(_sync_status);
create index if not exists idx_inventory_movements_sync on inventory_movements(_sync_status);
create index if not exists idx_transactions_sync on transactions(_sync_status);
create index if not exists idx_employees_sync on employees(_sync_status);
create index if not exists idx_employee_branch_rates_sync on employee_branch_rates(_sync_status);
create index if not exists idx_employee_transactions_sync on employee_transactions(_sync_status);
create index if not exists idx_stock_transfers_sync on stock_transfers(_sync_status);
create index if not exists idx_suppliers_sync on suppliers(_sync_status);
create index if not exists idx_purchases_sync on purchases(_sync_status);
create index if not exists idx_purchase_items_sync on purchase_items(_sync_status);
create index if not exists idx_supplier_payments_sync on supplier_payments(_sync_status);
create index if not exists idx_cash_shifts_sync on cash_shifts(_sync_status);
create index if not exists idx_cash_movements_sync on cash_movements(_sync_status);
create index if not exists idx_customer_payments_sync on customer_payments(_sync_status);
create index if not exists idx_customer_payment_allocations_sync on customer_payment_allocations(_sync_status);
create index if not exists idx_user_outbox_updated on _user_outbox(updated_at);
create index if not exists idx_sync_conflicts_record on _sync_conflicts(table_name, record_id, resolved_at);
create index if not exists idx_sync_log_record on _sync_log(table_name, record_id, occurred_at);
`;

function migrate(db) {
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = OFF'); // local cache favors availability over referential strictness
  db.exec(TABLES_SQL);

  // CREATE TABLE IF NOT EXISTS above never touches a table that already
  // exists — so an install that ran before categories gained branch_id
  // would otherwise be stuck forever with the old schema. Add the column
  // here, BEFORE creating any index that references it (the index used to
  // live inside TABLES_SQL above and ran too early on upgrades, failing
  // with "no such column: branch_id" on every single existing install).
  try {
    db.exec('ALTER TABLE categories ADD COLUMN branch_id text;');
    console.log('[db] migrated categories: added branch_id column');
  } catch (err) {
    if (!/duplicate column/i.test(err.message || '')) {
      console.error('[db] unexpected error adding categories.branch_id:', err.message);
      throw err; // surfaced to getDb(), which resets its cache so the next attempt can retry
    }
    /* otherwise: column already exists from a previous launch — nothing to do */
  }

  db.exec('create index if not exists idx_categories_branch on categories(branch_id);');

  try {
    db.exec('ALTER TABLE profiles ADD COLUMN last_login_at text;');
    console.log('[db] migrated profiles: added last_login_at column');
  } catch (err) {
    if (!/duplicate column/i.test(err.message || '')) {
      console.error('[db] unexpected error adding profiles.last_login_at:', err.message);
      throw err;
    }
  }

  for (const column of ['is_owner_admin integer default 0']) {
    try { db.exec(`ALTER TABLE profiles ADD COLUMN ${column};`); }
    catch (err) { if (!/duplicate column/i.test(err.message || '')) throw err; }
  }

  for (const column of ['auth_email text', 'password_hash text', 'allowed_routes text', 'invoice_prefix text', 'updated_at text', 'deleted_at text']) {
    try { db.exec(`ALTER TABLE profiles ADD COLUMN ${column};`); }
    catch (err) { if (!/duplicate column/i.test(err.message || '')) throw err; }
  }

  // v33: existing local databases may already have _user_outbox.
  // CREATE TABLE IF NOT EXISTS cannot add newly introduced columns, so
  // migrate the existing outbox explicitly before user management writes.
  for (const column of ['is_owner_admin integer default 0', 'allowed_routes text', 'invoice_prefix text']) {
    try { db.exec(`ALTER TABLE _user_outbox ADD COLUMN ${column};`);
      console.log(`[db] migrated _user_outbox: added ${column.split(' ')[0]} column`);
    } catch (err) { if (!/duplicate column/i.test(err.message || '')) throw err; }
  }

  // Sync cursor hardening: older installations only stored the timestamp.
  // Add the stable row-id cursor so equal-timestamp pages cannot skip rows.
  try {
    db.exec('ALTER TABLE _sync_meta ADD COLUMN last_pulled_id text;');
    console.log('[db] migrated _sync_meta: added last_pulled_id column');
  } catch (err) {
    if (!/duplicate column/i.test(err.message || '')) throw err;
  }

  // Older local databases predate the tombstone/version columns. Add them
  // table-by-table so upgrades remain additive and restart-safe.
  const mirroredTables = [
    'branches', 'categories', 'products', 'customers', 'sales', 'sale_items',
    'sale_returns', 'sale_return_items', 'purchase_returns', 'purchase_return_items',
    'invoices', 'inventory_movements', 'transactions', 'employees',
    'employee_branch_rates', 'employee_transactions', 'stock_transfers',
    'suppliers', 'purchases', 'purchase_items', 'supplier_payments',
    'cash_shifts', 'cash_movements', 'customer_payments',
    'customer_payment_allocations'
  ];
  for (const table of mirroredTables) {
    for (const column of ['updated_at text', 'deleted_at text']) {
      try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${column};`); }
      catch (err) { if (!/duplicate column/i.test(err.message || '')) throw err; }
    }
  }

  db.exec(`
    create table if not exists _user_outbox (
      user_id text primary key,
      operation text not null check (operation in ('upsert', 'delete')),
      auth_email text, password_ciphertext text, full_name text, username text,
      role text, branch_id text, is_active integer default 1,
      is_owner_admin integer default 0,
      allowed_routes text, invoice_prefix text,
      created_at text not null, updated_at text not null,
      attempt_count integer default 0, last_error text
    );
    create table if not exists _sync_conflicts (
      id integer primary key autoincrement, table_name text not null,
      record_id text not null, local_updated_at text, remote_updated_at text,
      remote_payload text not null, created_at text not null, resolved_at text
    );
    create table if not exists _sync_log (
      id integer primary key autoincrement, table_name text not null,
      record_id text, operation text not null, attempt_count integer default 1,
      result text not null, error_reason text, occurred_at text not null
    );
    create index if not exists idx_user_outbox_updated on _user_outbox(updated_at);
    create index if not exists idx_sync_conflicts_record on _sync_conflicts(table_name, record_id, resolved_at);
    create index if not exists idx_sync_log_record on _sync_log(table_name, record_id, occurred_at);
  `);

  for (const [table, column] of [['customers', 'balance real default 0'], ['sales', "payment_status text default 'paid'"], ['sale_items', 'original_unit_price real']]) {
    try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${column};`); }
    catch (err) { if (!/duplicate column/i.test(err.message || '')) throw err; }
  }

  for (const table of ['sale_returns', 'sale_return_items']) {
    for (const column of ['updated_at text', 'deleted_at text']) {
      try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${column};`); }
      catch (err) { if (!/duplicate column/i.test(err.message || '')) throw err; }
    }
  }
  for (const column of ['opening_balance real default 0']) {
    try { db.exec(`ALTER TABLE suppliers ADD COLUMN ${column};`); }
    catch (err) { if (!/duplicate column/i.test(err.message || '')) throw err; }
  }
  for (const table of ['purchase_returns', 'purchase_return_items']) {
    for (const column of ['updated_at text', 'deleted_at text']) {
      try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${column};`); }
      catch (err) { if (!/duplicate column/i.test(err.message || '')) throw err; }
    }
  }

  try {
    db.exec('ALTER TABLE products ADD COLUMN is_raw_material integer default 0;');
    console.log('[db] migrated products: added is_raw_material column');
  } catch (err) {
    if (!/duplicate column/i.test(err.message || '')) {
      console.error('[db] unexpected error adding products.is_raw_material:', err.message);
      throw err;
    }
  }

  // Repair materials planned during inspection (quotation) don't touch stock
  // until the repair is confirmed into 'in_repair' — this flag tells the two
  // apart on the same repair_parts_used row (see businessOperations.js).
  try {
    db.exec('ALTER TABLE repair_parts_used ADD COLUMN stock_deducted integer default 0;');
    console.log('[db] migrated repair_parts_used: added stock_deducted column');
  } catch (err) {
    if (!/duplicate column/i.test(err.message || '')) {
      console.error('[db] unexpected error adding repair_parts_used.stock_deducted:', err.message);
      throw err;
    }
  }

  // Per-branch settings (receipt logo/tax rate/printer) now live on the
  // branches row itself instead of a single shared localStorage entry.
  for (const column of ['logo text', 'tax_rate real default 0', 'printer_name text']) {
    try { db.exec(`ALTER TABLE branches ADD COLUMN ${column};`); }
    catch (err) { if (!/duplicate column/i.test(err.message || '')) throw err; }
  }

  // Thermal (ESC/POS) printing: each branch's receipt-printer connection
  // (transport, paper size, chars-per-line —
  // see src/lib/settings.js) are stored as JSON text on the branch row,
  // same pattern as the columns above. `printer_name` (added by the
  // migration right above this one) is repurposed to mean the A4/report
  // printer name only, now that thermal receipts use printer_config
  // instead — see src/lib/settings.js's reportPrinterName mapping.
  for (const column of ['printer_config text']) {
    try { db.exec(`ALTER TABLE branches ADD COLUMN ${column};`); }
    catch (err) { if (!/duplicate column/i.test(err.message || '')) throw err; }
  }


  for (const column of ['repair_type text']) {
    try { db.exec(`ALTER TABLE customers ADD COLUMN ${column};`); }
    catch (err) { if (!/duplicate column/i.test(err.message || '')) throw err; }
  }
  for (const column of ['whatsapp_settings text']) {
    try { db.exec(`ALTER TABLE branches ADD COLUMN ${column};`); }
    catch (err) { if (!/duplicate column/i.test(err.message || '')) throw err; }
  }

  // Purchase invoice cancellation (mirrors sales.status) — see
  // sql/migration_v16_invoice_cancellation.sql.
  try {
    db.exec("ALTER TABLE purchases ADD COLUMN status text default 'completed';");
    console.log('[db] migrated purchases: added status column');
  } catch (err) {
    if (!/duplicate column/i.test(err.message || '')) {
      console.error('[db] unexpected error adding purchases.status:', err.message);
      throw err;
    }
  }

  // Barcode/label printing: each branch's LABEL printer connection
  // (transport, label size, density, alignment, barcode type — see
  // src/lib/settings.js's emptyLabelPrinterConfig) is stored as its own
  // JSON column, same pattern as printer_config above — deliberately a
  // separate column/printer from the receipt printer (see
  // sql/migration_v32_label_printing.sql).
  for (const column of ['label_printer_config text']) {
    try { db.exec(`ALTER TABLE branches ADD COLUMN ${column};`); }
    catch (err) { if (!/duplicate column/i.test(err.message || '')) throw err; }
  }

  // v32: retail products attached to repair invoices.
  try { db.exec("ALTER TABLE repair_parts_used ADD COLUMN line_type text DEFAULT 'material';"); }
  catch (err) { if (!/duplicate column/i.test(err.message || '')) throw err; }

  // Older business-operation rows were created with created_at only. The
  // cloud schema requires updated_at for every mirrored row, so backfill the
  // local timestamp without changing business values or sync state. This
  // lets the normal retry path resubmit the existing failed rows safely.
  for (const table of mirroredTables) {
    try {
      db.exec(`UPDATE ${table} SET updated_at = COALESCE(updated_at, created_at, _local_updated_at, datetime('now')) WHERE updated_at IS NULL;`);
    } catch (err) {
      if (!/no such column|no such table/i.test(err.message || '')) throw err;
    }
  }

}

module.exports = { migrate };
