const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const root = path.resolve(__dirname, '..');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-transaction-e2e-'));
const resultPath = path.join(__dirname, 'offline-transaction-e2e.result.txt');
process.on('uncaughtException', (error) => fs.writeFileSync(resultPath, `FAIL\n${error.stack || error}`));
process.on('unhandledRejection', (error) => fs.writeFileSync(resultPath, `FAIL\n${error.stack || error}`));
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return { app: { getPath: () => userData } };
  return originalLoad.call(this, request, parent, isMain);
};

const Database = require(path.join(root, 'node_modules/better-sqlite3'));
const { migrate } = require(path.join(root, 'electron/db/localSchema'));
const { QueryEngine } = require(path.join(root, 'electron/db/queryEngine'));

const branchId = 'e2e-branch-0000-0000-000000000001';
const adminId = 'e2e-admin-0000-0000-000000000001';
const productId = 'e2e-product-0000-0000-000000000001';
const saleId = 'e2e-sale-0000-0000-000000000001';
const saleItemId = 'e2e-item-0000-0000-000000000001';
const movementId = 'e2e-move-0000-0000-000000000001';

function seed(db) {
  migrate(db);
  db.prepare(`INSERT OR IGNORE INTO profiles
    (id, full_name, username, role, is_active, is_owner_admin, created_at, updated_at, _sync_status, _dirty, _deleted)
    VALUES (?, ?, ?, 'admin', 1, 1, ?, ?, 'synced', 0, 0)`).run(adminId, 'E2E Admin', 'e2eadmin', new Date().toISOString(), new Date().toISOString());
  db.prepare(`INSERT OR IGNORE INTO branches (id, name, code, is_active, created_at, _sync_status, _dirty, _deleted)
    VALUES (?, ?, ?, 1, ?, 'synced', 0, 0)`).run(branchId, 'E2E Branch', 'E2E', new Date().toISOString());
}

function createSale(engine) {
  engine.execute({ table: 'products', action: 'insert', payload: {
    id: productId, name: 'E2E Offline Product', branch_id: branchId, price: 25, cost: 10,
    stock_quantity: 10, low_stock_threshold: 1, unit: 'piece', is_active: true
  }});
  engine.execute({ table: 'sales', action: 'insert', payload: {
    id: saleId, invoice_number: 'E2E-OFFLINE-1', branch_id: branchId, cashier_id: adminId,
    subtotal: 25, discount: 0, tax: 0, total: 25, paid_amount: 25, change_amount: 0,
    payment_method: 'cash', payment_status: 'paid', status: 'completed', customer_name: 'E2E'
  }});
  engine.execute({ table: 'sale_items', action: 'insert', payload: {
    id: saleItemId, sale_id: saleId, branch_id: branchId, product_id: productId,
    product_name: 'E2E Offline Product', quantity: 1, unit_price: 25, original_unit_price: 25,
    unit_cost: 10, discount: 0, total: 25
  }});
  engine.execute({ table: 'inventory_movements', action: 'insert', payload: {
    id: movementId, product_id: productId, branch_id: branchId, type: 'sale', quantity: -1,
    reason: 'E2E offline sale', created_by: adminId
  }});
}

let db = new Database(path.join(userData, 'pos-local.db'));
seed(db);
let engine = new QueryEngine(db);
engine.setContext({ id: adminId, role: 'admin', branch_id: null });
createSale(engine);

// Restart while offline: close/reopen the same SQLite file and retry the exact
// stable IDs, matching a renderer retry after a process restart.
db.close();
db = new Database(path.join(userData, 'pos-local.db'));
engine = new QueryEngine(db);
engine.setContext({ id: adminId, role: 'admin', branch_id: null });
createSale(engine);

const counts = {
  invoices: db.prepare('SELECT COUNT(*) AS c FROM sales WHERE id=? AND _deleted=0').get(saleId).c,
  items: db.prepare('SELECT COUNT(*) AS c FROM sale_items WHERE sale_id=? AND _deleted=0').get(saleId).c,
  movements: db.prepare('SELECT COUNT(*) AS c FROM inventory_movements WHERE id=? AND _deleted=0').get(movementId).c,
  stock: db.prepare('SELECT stock_quantity AS q FROM products WHERE id=?').get(productId).q,
  pending: ['sales','sale_items','inventory_movements'].reduce((n, table) => n + db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE _sync_status='pending'`).get().c, 0)
};
assert.deepStrictEqual(counts, { invoices: 1, items: 1, movements: 1, stock: 9, pending: 3 });
db.close();
fs.writeFileSync(resultPath, `PASS ${JSON.stringify(counts)}`);
console.log(`offline-transaction-e2e: PASS ${JSON.stringify(counts)}`);
