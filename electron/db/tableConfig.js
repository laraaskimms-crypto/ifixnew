// Single source of truth describing every mirrored table so the query engine
// and the sync engine both stay generic — no per-table business logic here,
// just column/relationship metadata.

const TABLES = {
  branches: {
    columns: ['id', 'name', 'code', 'address', 'phone', 'logo', 'tax_rate', 'printer_name', 'printer_config', 'label_printer_config', 'whatsapp_settings', 'is_active', 'created_at'],
    booleans: ['is_active'],
    relations: {}
  },
  profiles: {
    columns: ['id', 'full_name', 'username', 'auth_email', 'role', 'is_active', 'branch_id', 'last_login_at', 'is_owner_admin', 'allowed_routes', 'invoice_prefix', 'created_at', 'updated_at', 'deleted_at'],
    booleans: ['is_active', 'is_owner_admin'],
    relations: { branch_id: { table: 'branches', as: 'branches' } }
  },
  categories: {
    columns: ['id', 'name', 'name_en', 'color', 'icon', 'branch_id', 'created_at'],
    booleans: [],
    relations: { branch_id: { table: 'branches', as: 'branches' } },
    reverseRelations: { products: { table: 'products', fk: 'category_id', mode: 'count' } }
  },
  products: {
    columns: [
      'id', 'name', 'name_en', 'barcode', 'category_id', 'branch_id', 'price', 'cost',
      'stock_quantity', 'low_stock_threshold', 'unit', 'image_url', 'is_active', 'is_raw_material',
      'created_at', 'updated_at'
    ],
    booleans: ['is_active', 'is_raw_material'],
    relations: {
      category_id: { table: 'categories', as: 'categories' },
      branch_id: { table: 'branches', as: 'branches' }
    },
    touchUpdatedAt: true
  },
  customers: {
    columns: ['id', 'name', 'phone', 'repair_type', 'branch_id', 'total_purchases', 'balance', 'visits_count', 'last_visit_at', 'created_at', 'updated_at'],
    booleans: [],
    relations: { branch_id: { table: 'branches', as: 'branches' } },
    touchUpdatedAt: true
  },
  sales: {
    columns: [
      'id', 'invoice_number', 'branch_id', 'cashier_id', 'customer_id', 'employee_id', 'subtotal',
      'discount', 'tax', 'total', 'paid_amount', 'change_amount', 'payment_method', 'payment_status', 'status',
      'customer_name', 'notes', 'created_at', 'updated_at'
    ],
    booleans: [],
    relations: {
      cashier_id: { table: 'profiles', as: 'profiles' },
      branch_id: { table: 'branches', as: 'branches' }
    },
    touchUpdatedAt: true
  },
  sale_items: {
    columns: ['id', 'sale_id', 'branch_id', 'product_id', 'product_name', 'quantity', 'unit_price', 'original_unit_price', 'unit_cost', 'discount', 'total', 'created_at'],
    booleans: [],
    relations: {}
  },
  sale_returns: {
    columns: ['id', 'original_sale_id', 'branch_id', 'customer_id', 'total', 'refund_method', 'status', 'created_by', 'notes', 'created_at', 'updated_at', 'deleted_at'],
    booleans: [], relations: {}
  },
  sale_return_items: {
    columns: ['id', 'return_id', 'original_sale_id', 'original_sale_item_id', 'branch_id', 'product_id', 'quantity', 'unit_price', 'unit_cost', 'total', 'created_at', 'updated_at', 'deleted_at'],
    booleans: [], relations: {}
  },
  invoices: {
    columns: ['id', 'sale_id', 'invoice_number', 'printed_count', 'last_printed_at', 'created_at'],
    booleans: [],
    relations: {}
  },
  inventory_movements: {
    columns: ['id', 'product_id', 'branch_id', 'type', 'quantity', 'reason', 'created_by', 'created_at'],
    booleans: [],
    relations: {
      product_id: { table: 'products', as: 'products' },
      created_by: { table: 'profiles', as: 'profiles' },
      branch_id: { table: 'branches', as: 'branches' }
    }
  },
  transactions: {
    columns: ['id', 'type', 'branch_id', 'amount', 'category', 'description', 'txn_date', 'created_by', 'created_at'],
    booleans: [],
    relations: {
      created_by: { table: 'profiles', as: 'profiles' },
      branch_id: { table: 'branches', as: 'branches' }
    }
  },
  employees: {
    columns: ['id', 'name', 'phone', 'salary', 'default_commission_percent', 'is_active', 'notes', 'created_at'],
    booleans: ['is_active'],
    relations: {}
  },
  employee_branch_rates: {
    columns: ['id', 'employee_id', 'branch_id', 'commission_percent'],
    booleans: [],
    relations: { branch_id: { table: 'branches', as: 'branches' } }
  },
  employee_transactions: {
    columns: ['id', 'employee_id', 'type', 'amount', 'branch_id', 'sale_id', 'description', 'txn_date', 'created_by', 'created_at'],
    booleans: [],
    relations: { branch_id: { table: 'branches', as: 'branches' } }
  },
  stock_transfers: {
    columns: ['id', 'from_branch_id', 'to_branch_id', 'from_product_id', 'to_product_id', 'product_name', 'quantity', 'note', 'created_by', 'created_at'],
    booleans: [],
    relations: {
      from_branch_id: { table: 'branches', as: 'from_branch' },
      to_branch_id: { table: 'branches', as: 'to_branch' },
      created_by: { table: 'profiles', as: 'profiles' }
    }
  },
  suppliers: {
    columns: ['id', 'name', 'phone', 'address', 'notes', 'balance', 'opening_balance', 'branch_id', 'created_at', 'updated_at'],
    booleans: [],
    relations: { branch_id: { table: 'branches', as: 'branches' } },
    touchUpdatedAt: true
  },
  purchases: {
    columns: [
      'id', 'invoice_number', 'supplier_id', 'branch_id', 'subtotal', 'total',
      'paid_amount', 'status', 'notes', 'created_by', 'created_at', 'updated_at'
    ],
    booleans: [],
    relations: {
      supplier_id: { table: 'suppliers', as: 'suppliers' },
      branch_id: { table: 'branches', as: 'branches' },
      created_by: { table: 'profiles', as: 'profiles' }
    },
    touchUpdatedAt: true
  },
  purchase_items: {
    columns: ['id', 'purchase_id', 'branch_id', 'product_id', 'product_name', 'quantity', 'unit_cost', 'total', 'created_at'],
    booleans: [],
    relations: {}
  },
  purchase_returns: {
    columns: ['id', 'original_purchase_id', 'supplier_id', 'branch_id', 'total', 'status', 'created_by', 'notes', 'created_at', 'updated_at', 'deleted_at'],
    booleans: [], relations: {}
  },
  purchase_return_items: {
    columns: ['id', 'return_id', 'original_purchase_id', 'original_purchase_item_id', 'supplier_id', 'branch_id', 'product_id', 'quantity', 'unit_cost', 'total', 'created_at', 'updated_at', 'deleted_at'],
    booleans: [], relations: {}
  },
  supplier_payments: {
    columns: ['id', 'supplier_id', 'branch_id', 'amount', 'method', 'note', 'txn_date', 'created_by', 'created_at'],
    booleans: [],
    relations: {
      supplier_id: { table: 'suppliers', as: 'suppliers' },
      branch_id: { table: 'branches', as: 'branches' },
      created_by: { table: 'profiles', as: 'profiles' }
    }
  },
  cash_shifts: {
    columns: ['id', 'branch_id', 'opened_by', 'opened_at', 'opening_float', 'closed_by', 'closed_at', 'actual_cash_counted', 'expected_cash', 'difference', 'status', 'notes', 'created_at', 'updated_at'],
    booleans: [],
    relations: { branch_id: { table: 'branches', as: 'branches' }, opened_by: { table: 'profiles', as: 'opener' }, closed_by: { table: 'profiles', as: 'closer' } },
    touchUpdatedAt: true
  },
  cash_movements: {
    columns: ['id', 'shift_id', 'branch_id', 'type', 'amount', 'reason', 'created_by', 'created_at'],
    booleans: [],
    relations: { shift_id: { table: 'cash_shifts', as: 'cash_shifts' }, created_by: { table: 'profiles', as: 'profiles' } }
  },
  customer_payments: {
    columns: ['id', 'customer_id', 'branch_id', 'amount', 'payment_method', 'paid_at', 'received_by', 'notes', 'created_at'],
    booleans: [],
    relations: { customer_id: { table: 'customers', as: 'customers' }, received_by: { table: 'profiles', as: 'profiles' }, branch_id: { table: 'branches', as: 'branches' } }
  },
  customer_payment_allocations: {
    columns: ['id', 'payment_id', 'sale_id', 'amount', 'created_at'],
    booleans: [], relations: {}
  },

  // -------------------- PlayStation Repair module --------------------
  technicians: {
    columns: ['id', 'name', 'phone', 'specialty', 'commission_percent', 'is_active', 'branch_id', 'notes', 'created_at'],
    booleans: ['is_active'],
    relations: { branch_id: { table: 'branches', as: 'branches' } },
    reverseRelations: { repair_orders: { table: 'repair_orders', fk: 'technician_id', mode: 'count' } }
  },
  repair_orders: {
    columns: [
      'id', 'repair_number', 'branch_id', 'customer_id', 'customer_name', 'customer_phone',
      'device_type', 'device_model', 'serial_number', 'reported_issue', 'device_condition',
      'accessories_received', 'technician_id', 'status', 'diagnosis', 'required_parts_notes',
      'labor_cost', 'parts_cost', 'discount', 'estimated_total', 'total', 'deposit_amount',
      'paid_amount', 'remaining_amount', 'approval_status', 'approved_at', 'expected_delivery_date',
      'delivered_at', 'cancelled_reason', 'warranty_days', 'warranty_start_date', 'warranty_expiry_date',
      'is_warranty_claim', 'original_repair_id', 'notes', 'created_by', 'created_at'
    ],
    booleans: ['is_warranty_claim'],
    relations: {
      branch_id: { table: 'branches', as: 'branches' },
      customer_id: { table: 'customers', as: 'customers' },
      technician_id: { table: 'technicians', as: 'technicians' },
      created_by: { table: 'profiles', as: 'profiles' },
      original_repair_id: { table: 'repair_orders', as: 'original_repair' }
    },
    reverseRelations: {
      repair_status_history: { table: 'repair_status_history', fk: 'repair_id', mode: 'list' },
      repair_parts_used: { table: 'repair_parts_used', fk: 'repair_id', mode: 'list' },
      repair_payments: { table: 'repair_payments', fk: 'repair_id', mode: 'list' },
      repair_photos: { table: 'repair_photos', fk: 'repair_id', mode: 'list' }
    }
  },
  repair_status_history: {
    columns: ['id', 'repair_id', 'branch_id', 'status', 'notes', 'changed_by', 'created_at'],
    booleans: [],
    relations: {
      repair_id: { table: 'repair_orders', as: 'repair_orders' },
      changed_by: { table: 'profiles', as: 'profiles' }
    }
  },
  repair_parts_used: {
    columns: ['id', 'repair_id', 'branch_id', 'product_id', 'product_name', 'quantity', 'unit_cost', 'unit_price', 'total', 'stock_deducted', 'line_type', 'created_by', 'created_at'],
    booleans: ['stock_deducted'],
    relations: {
      repair_id: { table: 'repair_orders', as: 'repair_orders' },
      product_id: { table: 'products', as: 'products' },
      created_by: { table: 'profiles', as: 'profiles' }
    }
  },
  repair_payments: {
    columns: ['id', 'repair_id', 'branch_id', 'customer_id', 'amount', 'payment_method', 'payment_type', 'received_by', 'notes', 'created_at'],
    booleans: [],
    relations: {
      repair_id: { table: 'repair_orders', as: 'repair_orders' },
      customer_id: { table: 'customers', as: 'customers' },
      received_by: { table: 'profiles', as: 'profiles' }
    }
  },
  repair_photos: {
    columns: ['id', 'repair_id', 'branch_id', 'stage', 'file_path', 'caption', 'created_by', 'created_at'],
    booleans: [],
    relations: { repair_id: { table: 'repair_orders', as: 'repair_orders' } }
  },
  repair_notifications: {
    columns: ['id', 'repair_id', 'branch_id', 'event_type', 'channel', 'message', 'sent_by', 'created_at'],
    booleans: [],
    relations: { repair_id: { table: 'repair_orders', as: 'repair_orders' } }
  }
};

// Order matters: parents before children, so pushes/pulls satisfy FK expectations
// on the Supabase side (local SQLite itself doesn't enforce FKs — see localSchema.js).
const SYNC_ORDER = [
  'branches',
  'profiles',
  'categories',
  'products',
  'customers',
  'employees',
  'employee_branch_rates',
  'sales',
  'sale_items',
  'sale_returns',
  'sale_return_items',
  'purchase_returns',
  'purchase_return_items',
  'invoices',
  'inventory_movements',
  'transactions',
  'employee_transactions',
  'stock_transfers',
  'suppliers',
  'purchases',
  'purchase_items',
  'supplier_payments',
  'cash_shifts',
  'cash_movements'
  ,'customer_payments'
  ,'customer_payment_allocations'
  // Repair module — parents before children, same rule as above.
  ,'technicians'
  ,'repair_orders'
  ,'repair_status_history'
  ,'repair_parts_used'
  ,'repair_payments'
  ,'repair_photos'
  ,'repair_notifications'
];

// Small lookup-style tables are cheap to fully refresh every pull cycle.
// Larger append-mostly tables are pulled incrementally by watermark instead.
const FULL_REFRESH_TABLES = new Set(['branches', 'categories', 'profiles', 'employees', 'employee_branch_rates', 'technicians']);

// Which timestamp column to use as the incremental watermark per table.
const WATERMARK_COLUMN = {
  products: 'updated_at',
  customers: 'updated_at',
  sales: 'updated_at',
  sale_items: 'created_at',
  sale_returns: 'updated_at',
  sale_return_items: 'created_at',
  purchase_returns: 'updated_at',
  purchase_return_items: 'created_at',
  invoices: 'created_at',
  inventory_movements: 'created_at',
  transactions: 'created_at',
  employee_transactions: 'created_at',
  stock_transfers: 'created_at',
  suppliers: 'updated_at',
  purchases: 'updated_at',
  purchase_items: 'created_at',
  supplier_payments: 'created_at',
  cash_shifts: 'updated_at',
  cash_movements: 'created_at'
  ,customer_payments: 'created_at'
  ,customer_payment_allocations: 'created_at'
};

// All mirrored rows participate in tombstone/versioned sync. Keeping these
// columns in one normalization pass prevents a future table from silently
// falling back to hard-delete semantics or a create-time-only watermark.
for (const [table, cfg] of Object.entries(TABLES)) {
  if (!cfg.columns.includes('updated_at')) cfg.columns.push('updated_at');
  if (!cfg.columns.includes('deleted_at')) cfg.columns.push('deleted_at');
  cfg.touchUpdatedAt = true;
  if (!FULL_REFRESH_TABLES.has(table)) WATERMARK_COLUMN[table] = 'updated_at';
}

for (const table of [
  'profiles','categories','products','customers','sales','sale_items','sale_returns','sale_return_items','purchase_returns','purchase_return_items',
  'inventory_movements','transactions','employee_transactions','suppliers',
  'purchases','purchase_items','supplier_payments','cash_shifts',
  'cash_movements','customer_payments','employee_branch_rates',
  'technicians','repair_orders','repair_status_history','repair_parts_used',
  'repair_payments','repair_photos','repair_notifications'
]) {
  if (TABLES[table]) TABLES[table].branchColumn = 'branch_id';
}

module.exports = { TABLES, SYNC_ORDER, FULL_REFRESH_TABLES, WATERMARK_COLUMN };
